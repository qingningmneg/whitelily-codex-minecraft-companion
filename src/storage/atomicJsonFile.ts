import { randomUUID } from "node:crypto";
import type { BigIntStats, Stats } from "node:fs";
import { link, lstat, mkdir, open, realpath, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export type AtomicJsonFileErrorCode =
  "ATOMIC_JSON_PATH" | "ATOMIC_JSON_INVALID" | "ATOMIC_JSON_RECOVERY_FAILED";

export class AtomicJsonFileError extends Error {
  constructor(
    readonly code: AtomicJsonFileErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options);
    this.name = "AtomicJsonFileError";
  }
}

// Native NTFS identifiers can exceed Number.MAX_SAFE_INTEGER. Keep exact
// identifiers from Node and still accept adapters that return numeric stats.
type AtomicStat = Stats | BigIntStats;

export interface AtomicJsonReadable {
  read(): Promise<string>;
  readBytes?(maxBytes: number): Promise<Uint8Array>;
  stat(): Promise<AtomicStat>;
  close(): Promise<void>;
}

export interface AtomicJsonWritable {
  write(contents: string): Promise<void>;
  writeBytes?(contents: Uint8Array): Promise<void>;
  flush(): Promise<void>;
  stat(): Promise<AtomicStat>;
  close(): Promise<void>;
}

export interface AtomicJsonFileIo {
  lstat(path: string): Promise<AtomicStat>;
  realpath(path: string): Promise<string>;
  mkdir(path: string): Promise<void>;
  openRead(path: string): Promise<AtomicJsonReadable>;
  open(path: string, flags: "wx"): Promise<AtomicJsonWritable>;
  link?(source: string, destination: string): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  rm(path: string): Promise<void>;
}

function wrapReadableHandle(handle: FileHandle): AtomicJsonReadable {
  return {
    read: () => handle.readFile({ encoding: "utf8" }),
    readBytes: async (maxBytes) => {
      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= maxBytes) {
        const chunk = Buffer.alloc(Math.min(65536, maxBytes + 1 - total));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        chunks.push(chunk.subarray(0, bytesRead));
        total += bytesRead;
      }
      return new Uint8Array(Buffer.concat(chunks, total));
    },
    stat: () => handle.stat({ bigint: true }),
    close: () => handle.close(),
  };
}

function wrapWritableHandle(handle: FileHandle): AtomicJsonWritable {
  return {
    write: async (contents) => {
      await handle.writeFile(contents, { encoding: "utf8" });
    },
    writeBytes: async (contents) => {
      await handle.writeFile(contents);
    },
    flush: async () => {
      await handle.sync();
    },
    stat: () => handle.stat({ bigint: true }),
    close: () => handle.close(),
  };
}

export const nodeAtomicJsonFileIo: AtomicJsonFileIo = {
  lstat: (path) => lstat(path, { bigint: true }),
  realpath,
  mkdir: async (path) => {
    await mkdir(path);
  },
  openRead: async (path) => wrapReadableHandle(await open(path, "r")),
  open: async (path, flags) => wrapWritableHandle(await open(path, flags, 0o600)),
  link,
  rename,
  rm: async (path) => {
    await rm(path, { force: true });
  },
};

export type AtomicJsonBoundaryContext =
  | { operation: "open-read"; path: string }
  | { operation: "open-temp"; path: string }
  | { operation: "link"; source: string; destination: string }
  | { operation: "rename"; source: string; destination: string };

export interface AtomicJsonFileOptions<T> {
  path: string;
  rootDirectory: string;
  validate(value: unknown): T;
  io?: AtomicJsonFileIo;
  randomId?: () => string;
  recoverFromBackup?: boolean;
  recoverFrom?: (error: AtomicJsonFileError) => boolean;
  beforeBoundary?: (context: AtomicJsonBoundaryContext) => void | Promise<void>;
  maxBytes?: number;
}

interface AtomicJsonRead<T> {
  found: boolean;
  value?: T;
}

interface PathIdentity {
  canonicalPath: string;
  operationPath: string;
  device: number | bigint;
  inode: number | bigint;
}

interface TrustedDirectory extends PathIdentity {
  exists: true;
}

interface MissingDirectory {
  canonicalPath: string;
  operationPath: string;
  exists: false;
}

type DirectoryResolution = TrustedDirectory | MissingDirectory;

interface TrustedFile extends PathIdentity {
  parent: TrustedDirectory;
}

interface PreparedTemp extends TrustedFile {}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "EEXIST";
}

function isWithin(root: string, candidate: string): boolean {
  const child = relative(root, candidate);
  return child.length > 0 && !child.startsWith(`..${sep}`) && child !== ".." && !isAbsolute(child);
}

function normalizePathIdentity(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
}

function sameIdentity(left: PathIdentity, right: PathIdentity): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    normalizePathIdentity(left.canonicalPath) === normalizePathIdentity(right.canonicalPath)
  );
}

export class AtomicJsonFile<T> {
  readonly #rootDirectory: string;
  readonly #path: string;
  readonly #backupPath: string;
  readonly #directory: string;
  readonly #validate: (value: unknown) => T;
  readonly #io: AtomicJsonFileIo;
  readonly #randomId: () => string;
  readonly #recoverFromBackup: boolean;
  readonly #recoverFrom: (error: AtomicJsonFileError) => boolean;
  readonly #beforeBoundary: (context: AtomicJsonBoundaryContext) => Promise<void>;
  readonly #maxBytes: number | undefined;

  constructor(options: AtomicJsonFileOptions<T>) {
    const rootDirectory = resolve(options.rootDirectory);
    const path = resolve(options.path);
    if (!isWithin(rootDirectory, path)) {
      throw new AtomicJsonFileError(
        "ATOMIC_JSON_PATH",
        "atomic JSON target must stay within its verified root",
      );
    }
    const directory = dirname(path);
    if (!isWithin(rootDirectory, directory) && directory !== rootDirectory) {
      throw new AtomicJsonFileError(
        "ATOMIC_JSON_PATH",
        "atomic JSON parent must stay within its verified root",
      );
    }
    this.#rootDirectory = rootDirectory;
    this.#path = path;
    this.#backupPath = `${path}.backup`;
    this.#directory = directory;
    this.#validate = options.validate;
    this.#maxBytes = options.maxBytes;
    if (this.#maxBytes !== undefined) this.#assertByteLimit(this.#maxBytes);
    this.#io = options.io ?? nodeAtomicJsonFileIo;
    this.#randomId = options.randomId ?? randomUUID;
    this.#recoverFromBackup = options.recoverFromBackup ?? true;
    this.#recoverFrom = options.recoverFrom ?? (() => true);
    this.#beforeBoundary = async (context) => {
      await options.beforeBoundary?.(context);
    };
  }

  async coordinatorKey(): Promise<string> {
    const directory = await this.#resolveDirectory(this.#directory, false);
    const canonicalDocumentPath = join(directory.canonicalPath, basename(this.#path));
    if (directory.exists) {
      const existing = await this.#resolveFile(this.#path, true);
      if (existing !== undefined) {
        return normalizePathIdentity(existing.canonicalPath);
      }
    }
    return normalizePathIdentity(canonicalDocumentPath);
  }

  async read(): Promise<T | undefined> {
    let primaryMissing = false;
    let primaryError: unknown;
    try {
      const primary = await this.#readPath(this.#path);
      if (primary.found) return this.#clone(primary.value as T);
      primaryMissing = true;
    } catch (error) {
      if (
        !(error instanceof AtomicJsonFileError) ||
        error.code !== "ATOMIC_JSON_INVALID" ||
        !this.#recoverFromBackup ||
        !this.#recoverFrom(error)
      ) {
        throw error;
      }
      primaryError = error;
    }

    if (!this.#recoverFromBackup) {
      const backup = await this.#resolveFile(this.#backupPath, true);
      if (backup !== undefined) {
        throw new AtomicJsonFileError(
          "ATOMIC_JSON_RECOVERY_FAILED",
          "atomic JSON backup recovery is disabled",
        );
      }
      return undefined;
    }

    let backup: T;
    try {
      const recovered = await this.#readPath(this.#backupPath);
      if (!recovered.found) {
        if (primaryMissing) return undefined;
        throw primaryError;
      }
      backup = recovered.value as T;
    } catch (backupError) {
      if (primaryError instanceof AtomicJsonFileError) throw primaryError;
      if (backupError instanceof AtomicJsonFileError) throw backupError;
      throw backupError;
    }

    try {
      await this.#publish(this.#serialize(backup), this.#path);
    } catch (error) {
      throw new AtomicJsonFileError(
        "ATOMIC_JSON_RECOVERY_FAILED",
        "validated atomic JSON backup could not be recovered",
        { cause: error },
      );
    }
    return this.#clone(backup);
  }

  async write(value: T, beforeCommit?: () => void): Promise<T> {
    const normalized = this.#normalize(value);
    const contents = this.#serialize(normalized);
    const directory = await this.#trustedDirectory(true);
    let targetTemp: PreparedTemp | undefined;
    let backupTemp: PreparedTemp | undefined;
    try {
      targetTemp = await this.#prepareTemp(contents, directory);
      const current = await this.#readPrimary();
      if (current !== undefined) {
        backupTemp = await this.#prepareTemp(this.#serialize(current), directory);
        await this.#renameTemp(backupTemp, this.#backupPath, directory);
        backupTemp = undefined;
      }
      await this.#renameTemp(targetTemp, this.#path, directory, beforeCommit);
      targetTemp = undefined;
      return this.#clone(normalized);
    } finally {
      await Promise.allSettled(
        [targetTemp, backupTemp]
          .filter((temp): temp is PreparedTemp => temp !== undefined)
          .map((temp) => this.#removeTemp(temp)),
      );
    }
  }

  /** For replaceable caches only. Publish a verified value without retaining stale data. */
  async replaceCache(value: T): Promise<void> {
    if (this.#recoverFromBackup)
      throw new Error("cache replacement requires backup recovery disabled");
    await this.#publish(this.#serialize(this.#normalize(value)), this.#path);
  }

  async writeIfAbsent(value: T, beforeCommit?: () => void): Promise<T> {
    const normalized = this.#normalize(value);
    const contents = this.#serialize(normalized);
    const directory = await this.#trustedDirectory(true);
    let targetTemp: PreparedTemp | undefined;
    try {
      targetTemp = await this.#prepareTemp(contents, directory);
      await this.#linkTempIfMissing(targetTemp, this.#path, directory, beforeCommit);
    } finally {
      if (targetTemp !== undefined) await this.#removeTemp(targetTemp).catch(() => undefined);
    }
    const winner = await this.read();
    if (winner === undefined) {
      throw this.#pathError("atomic JSON create-if-absent winner is missing");
    }
    return winner;
  }

  /** Exact bounded bytes, without JSON parsing or backup recovery. */
  async readVerifiedBytes(maxBytes: number): Promise<Uint8Array | undefined> {
    this.#assertByteLimit(maxBytes);
    const limit = Math.min(maxBytes, this.#maxBytes ?? maxBytes);
    const contents = await this.#readContents(this.#path, limit);
    return contents === undefined ? undefined : new Uint8Array(contents as Uint8Array);
  }

  /** Immutable raw-byte publication using the same verified no-clobber boundary. */
  async writeBytesIfAbsent(bytes: Uint8Array, beforeCommit?: () => void): Promise<Uint8Array> {
    const contents = new Uint8Array(bytes);
    this.#checkSize(contents.byteLength);
    const directory = await this.#trustedDirectory(true);
    let targetTemp: PreparedTemp | undefined;
    try {
      targetTemp = await this.#prepareTemp(contents, directory);
      await this.#linkTempIfMissing(targetTemp, this.#path, directory, beforeCommit);
    } finally {
      if (targetTemp !== undefined) await this.#removeTemp(targetTemp).catch(() => undefined);
    }
    const winner = await this.readVerifiedBytes(this.#maxBytes ?? Math.max(1, contents.byteLength));
    if (winner === undefined) throw this.#pathError("atomic byte create winner is missing");
    return winner;
  }

  async #readPrimary(): Promise<T | undefined> {
    const primary = await this.#readPath(this.#path);
    return primary.found ? (primary.value as T) : undefined;
  }

  async #publish(contents: string, destination: string): Promise<void> {
    const directory = await this.#trustedDirectory(true);
    let temp: PreparedTemp | undefined;
    try {
      temp = await this.#prepareTemp(contents, directory);
      await this.#renameTemp(temp, destination, directory);
      temp = undefined;
    } finally {
      if (temp !== undefined) await this.#removeTemp(temp).catch(() => undefined);
    }
  }

  async #prepareTemp(
    contents: string | Uint8Array,
    directory: TrustedDirectory,
  ): Promise<PreparedTemp> {
    const randomId = this.#randomId();
    if (!/^[A-Za-z0-9-]{1,128}$/u.test(randomId)) {
      throw new AtomicJsonFileError("ATOMIC_JSON_PATH", "atomic JSON random id is invalid");
    }
    const tempPath = resolve(directory.operationPath, `.${basename(this.#path)}.${randomId}.tmp`);
    if (
      normalizePathIdentity(dirname(tempPath)) !== normalizePathIdentity(directory.operationPath)
    ) {
      throw new AtomicJsonFileError("ATOMIC_JSON_PATH", "atomic JSON temp path escaped");
    }
    await this.#beforeBoundary({ operation: "open-temp", path: tempPath });
    // Node exposes no reliable O_NOFOLLOW equivalent on Windows. Recheck the
    // path identities immediately around each syscall and fail closed on drift.
    const recheckedDirectory = await this.#trustedDirectory(false);
    this.#assertSameIdentity(directory, recheckedDirectory, "atomic JSON parent changed");

    let handle: AtomicJsonWritable | undefined;
    let handleStat: AtomicStat | undefined;
    let opened: TrustedFile | undefined;
    let failure: unknown;
    try {
      handle = await this.#io.open(tempPath, "wx");
      handleStat = await handle.stat();
      this.#assertRegularStat(handleStat, "atomic JSON temp handle is not a regular file");
      const candidate = await this.#requireFile(tempPath);
      this.#assertHandleIdentity(handleStat, candidate, "atomic JSON temp changed during open");
      this.#assertSameIdentity(
        directory,
        candidate.parent,
        "atomic JSON parent changed during temp open",
      );
      // A path is a cleanup target only after it matches the created handle.
      opened = candidate;
      if (typeof contents === "string") await handle.write(contents);
      else {
        if (handle.writeBytes === undefined)
          throw this.#pathError("bounded byte writer unavailable");
        await handle.writeBytes(contents);
      }
      await handle.flush();
    } catch (error) {
      failure = error;
    } finally {
      if (handle !== undefined) {
        if (handleStat === undefined) {
          try {
            const cleanupStat = await handle.stat();
            this.#assertRegularStat(cleanupStat, "atomic JSON temp handle is not a regular file");
            handleStat = cleanupStat;
          } catch {
            // Without handle identity, pathname cleanup could delete an unrelated replacement.
          }
        }
        try {
          await handle.close();
        } catch (error) {
          failure ??= error;
        }
      }
    }
    if (failure !== undefined || opened === undefined) {
      if (opened !== undefined) {
        await this.#removeTemp(opened).catch(() => undefined);
      } else if (handleStat !== undefined) {
        await this.#removeCreatedTemp(tempPath, handleStat, directory).catch(() => undefined);
      }
      throw failure ?? this.#pathError("atomic JSON temp could not be verified");
    }
    try {
      const closed = await this.#requireFile(tempPath);
      this.#assertSameIdentity(opened, closed, "atomic JSON temp changed before publish");
      this.#assertSameIdentity(
        directory,
        closed.parent,
        "atomic JSON parent changed before publish",
      );
      return closed;
    } catch (error) {
      await this.#removeTemp(opened).catch(() => undefined);
      throw error;
    }
  }

  async #renameTemp(
    temp: PreparedTemp,
    destination: string,
    directory: TrustedDirectory,
    beforeCommit?: () => void,
  ): Promise<void> {
    await this.#beforeBoundary({
      operation: "rename",
      source: temp.operationPath,
      destination,
    });
    const source = await this.#requireFile(temp.operationPath);
    this.#assertSameIdentity(temp, source, "atomic JSON temp changed at publish");
    this.#assertSameIdentity(directory, source.parent, "atomic JSON parent changed at publish");
    const destinationParent = await this.#trustedDirectory(false);
    this.#assertSameIdentity(
      directory,
      destinationParent,
      "atomic JSON destination parent changed at publish",
    );
    const existingDestination = await this.#resolveFile(destination, true);
    if (existingDestination !== undefined) {
      this.#assertSameIdentity(
        directory,
        existingDestination.parent,
        "atomic JSON destination parent changed at publish",
      );
    }
    const trustedDestination = join(directory.operationPath, basename(destination));
    beforeCommit?.();
    await this.#io.rename(source.operationPath, trustedDestination);
    const published = await this.#requireFile(trustedDestination);
    this.#assertSameIdentity(directory, published.parent, "atomic JSON publish escaped its parent");
    this.#assertFileIdentity(temp, published, "atomic JSON published file changed after rename");
  }

  async #linkTempIfMissing(
    temp: PreparedTemp,
    destination: string,
    directory: TrustedDirectory,
    beforeCommit?: () => void,
  ): Promise<void> {
    const linkFile = this.#io.link;
    if (linkFile === undefined) {
      throw this.#pathError("atomic JSON no-clobber publication is unavailable");
    }
    await this.#beforeBoundary({
      operation: "link",
      source: temp.operationPath,
      destination,
    });
    const source = await this.#requireFile(temp.operationPath);
    this.#assertSameIdentity(temp, source, "atomic JSON temp changed at no-clobber publish");
    this.#assertSameIdentity(
      directory,
      source.parent,
      "atomic JSON parent changed at no-clobber publish",
    );
    const destinationParent = await this.#trustedDirectory(false);
    this.#assertSameIdentity(
      directory,
      destinationParent,
      "atomic JSON destination parent changed at no-clobber publish",
    );
    const trustedDestination = join(directory.operationPath, basename(destination));
    beforeCommit?.();
    try {
      await linkFile(source.operationPath, trustedDestination);
    } catch (error) {
      if (isAlreadyExists(error)) return;
      throw error;
    }
    const published = await this.#requireFile(trustedDestination);
    this.#assertSameIdentity(
      directory,
      published.parent,
      "atomic JSON no-clobber publish escaped its parent",
    );
    this.#assertFileIdentity(temp, published, "atomic JSON no-clobber target changed after link");
  }

  async #removeCreatedTemp(
    tempPath: string,
    handleStat: AtomicStat,
    directory: TrustedDirectory,
  ): Promise<void> {
    let current: TrustedFile | undefined;
    try {
      current = await this.#resolveFile(tempPath, true);
    } catch {
      return;
    }
    if (
      current === undefined ||
      !this.#hasHandleIdentity(handleStat, current) ||
      !sameIdentity(directory, current.parent)
    ) {
      return;
    }
    await this.#io.rm(current.operationPath);
  }

  async #removeTemp(temp: TrustedFile): Promise<void> {
    let current: TrustedFile | undefined;
    try {
      current = await this.#resolveFile(temp.operationPath, true);
    } catch {
      return;
    }
    if (current === undefined || !sameIdentity(temp, current)) return;
    await this.#io.rm(current.operationPath);
  }

  async #readPath(path: string): Promise<AtomicJsonRead<T>> {
    const contents = await this.#readContents(path, this.#maxBytes);
    return contents === undefined
      ? { found: false }
      : {
          found: true,
          value: this.#parse(
            typeof contents === "string" ? contents : Buffer.from(contents).toString("utf8"),
          ),
        };
  }

  async #readContents(path: string, maxBytes?: number): Promise<string | Uint8Array | undefined> {
    const initial = await this.#resolveFile(path, true);
    if (initial === undefined) return undefined;
    await this.#beforeBoundary({ operation: "open-read", path: initial.operationPath });
    const rechecked = await this.#requireFile(path);
    this.#assertSameIdentity(initial, rechecked, "atomic JSON document changed before read");

    let handle: AtomicJsonReadable | undefined;
    let contents: string | Uint8Array;
    try {
      handle = await this.#io.openRead(rechecked.operationPath);
      const handleStat = await handle.stat();
      this.#assertRegularStat(handleStat, "atomic JSON read handle is not a regular file");
      const opened = await this.#requireFile(path);
      this.#assertHandleIdentity(handleStat, opened, "atomic JSON document changed during open");
      this.#assertSameIdentity(rechecked, opened, "atomic JSON document replaced while opening");
      this.#assertSameIdentity(
        rechecked.parent,
        opened.parent,
        "atomic JSON parent changed during read",
      );
      if (maxBytes === undefined) contents = await handle.read();
      else {
        this.#checkSize(handleStat.size, maxBytes);
        if (handle.readBytes === undefined)
          throw this.#pathError("bounded byte reader unavailable");
        contents = await handle.readBytes(maxBytes);
        this.#checkSize(contents.byteLength, maxBytes);
      }
      const finalStat = await handle.stat();
      this.#assertHandleIdentity(finalStat, opened, "atomic JSON document changed during read");
      const named = await this.#requireFile(path);
      this.#assertSameIdentity(opened, named, "atomic document replaced during read");
      this.#assertSameIdentity(
        opened.parent,
        named.parent,
        "atomic document parent replaced during read",
      );
      if (maxBytes !== undefined) {
        const length =
          typeof contents === "string" ? Buffer.byteLength(contents) : contents.byteLength;
        if (
          handleStat.size !== finalStat.size ||
          ("mtimeNs" in handleStat ? handleStat.mtimeNs : handleStat.mtimeMs) !==
            ("mtimeNs" in finalStat ? finalStat.mtimeNs : finalStat.mtimeMs) ||
          ("ctimeNs" in handleStat ? handleStat.ctimeNs : handleStat.ctimeMs) !==
            ("ctimeNs" in finalStat ? finalStat.ctimeNs : finalStat.ctimeMs) ||
          finalStat.size !== (typeof finalStat.size === "bigint" ? BigInt(length) : length)
        )
          throw this.#pathError("atomic byte document modified during read");
      }
    } finally {
      await handle?.close();
    }
    return contents;
  }

  async #resolveFile(path: string, allowMissing: boolean): Promise<TrustedFile | undefined> {
    const parent = await this.#resolveDirectory(dirname(path), false);
    if (!parent.exists) {
      if (allowMissing) return undefined;
      throw this.#pathError("atomic JSON verified parent does not exist");
    }
    const candidate = join(parent.operationPath, basename(path));
    let stats: AtomicStat;
    try {
      stats = await this.#io.lstat(candidate);
    } catch (error) {
      if (allowMissing && isMissing(error)) return undefined;
      throw error;
    }
    this.#assertRegularStat(stats, "atomic JSON document is not a regular file");
    const canonicalPath = await this.#io.realpath(candidate);
    const expectedCanonicalPath = join(parent.canonicalPath, basename(path));
    if (normalizePathIdentity(expectedCanonicalPath) !== normalizePathIdentity(canonicalPath)) {
      throw this.#pathError("atomic JSON document uses a reparse alias");
    }
    const recheckedParent = await this.#trustedDirectory(false);
    this.#assertSameIdentity(parent, recheckedParent, "atomic JSON parent changed");
    return this.#identity(canonicalPath, stats, candidate, parent);
  }

  async #requireFile(path: string): Promise<TrustedFile> {
    const file = await this.#resolveFile(path, false);
    if (file === undefined) {
      throw this.#pathError("atomic JSON verified file does not exist");
    }
    return file;
  }

  async #trustedDirectory(create: boolean): Promise<TrustedDirectory> {
    const directory = await this.#resolveDirectory(this.#directory, create);
    if (!directory.exists) {
      throw this.#pathError("atomic JSON verified parent does not exist");
    }
    const root = await this.#resolveDirectory(this.#rootDirectory, false);
    if (!root.exists) {
      throw this.#pathError("atomic JSON verified root does not exist");
    }
    if (
      normalizePathIdentity(directory.canonicalPath) !==
        normalizePathIdentity(root.canonicalPath) &&
      !isWithin(root.canonicalPath, directory.canonicalPath)
    ) {
      throw this.#pathError("atomic JSON parent escaped its verified root");
    }
    return directory;
  }

  async #resolveDirectory(path: string, create: boolean): Promise<DirectoryResolution> {
    const absolute = resolve(path);
    const volumeRoot = parse(absolute).root;
    const parts = relative(volumeRoot, absolute).split(sep).filter(Boolean);
    const rootParts = relative(volumeRoot, this.#rootDirectory).split(sep).filter(Boolean);
    let currentPath = volumeRoot;
    let current = await this.#inspectExistingDirectory(currentPath);

    for (let index = 0; index < parts.length; index += 1) {
      const candidate = join(current.operationPath, parts[index]!);
      let stats: AtomicStat;
      try {
        stats = await this.#io.lstat(candidate);
      } catch (error) {
        if (!isMissing(error)) throw error;
        if (!create) {
          return {
            exists: false,
            canonicalPath: join(current.canonicalPath, ...parts.slice(index)),
            operationPath: join(current.operationPath, ...parts.slice(index)),
          };
        }
        const parentBeforeCreate = await this.#reinspectDirectory(current);
        this.#assertSameIdentity(current, parentBeforeCreate, "atomic JSON parent changed");
        try {
          await this.#io.mkdir(candidate);
        } catch (mkdirError) {
          if (!isAlreadyExists(mkdirError)) throw mkdirError;
        }
        stats = await this.#io.lstat(candidate);
      }
      const canonicalPath = await this.#io.realpath(candidate);
      const expectedCanonicalPath = join(current.canonicalPath, parts[index]!);
      const introducesAlias =
        normalizePathIdentity(expectedCanonicalPath) !== normalizePathIdentity(canonicalPath);
      const isAncestorAboveVerifiedRoot = index < rootParts.length - 1;
      let identityStats = stats;
      if (isAncestorAboveVerifiedRoot && (stats.isSymbolicLink() || introducesAlias)) {
        identityStats = await this.#io.lstat(canonicalPath);
        this.#assertDirectoryStat(
          identityStats,
          "atomic JSON ancestor alias does not resolve to a safe directory",
        );
      } else {
        this.#assertDirectoryStat(stats, "atomic JSON path component is not a safe directory");
      }
      if (!isAncestorAboveVerifiedRoot && introducesAlias) {
        throw this.#pathError("atomic JSON path component uses a reparse alias");
      }
      const parentAfterLookup = await this.#reinspectDirectory(current);
      this.#assertSameIdentity(current, parentAfterLookup, "atomic JSON parent changed");
      currentPath = canonicalPath;
      current = { ...this.#identity(currentPath, identityStats, candidate), exists: true };
    }
    return { ...current, exists: true };
  }

  async #reinspectDirectory(directory: TrustedDirectory): Promise<TrustedDirectory> {
    const stats = await this.#io.lstat(directory.operationPath);
    const canonicalPath = await this.#io.realpath(directory.operationPath);
    let identityStats = stats;
    if (
      stats.isSymbolicLink() ||
      normalizePathIdentity(directory.operationPath) !== normalizePathIdentity(canonicalPath)
    ) {
      identityStats = await this.#io.lstat(canonicalPath);
    }
    this.#assertDirectoryStat(identityStats, "atomic JSON path component is not a safe directory");
    return {
      ...this.#identity(canonicalPath, identityStats, directory.operationPath),
      exists: true,
    };
  }

  async #inspectExistingDirectory(path: string): Promise<TrustedDirectory> {
    const stats = await this.#io.lstat(path);
    this.#assertDirectoryStat(stats, "atomic JSON path component is not a safe directory");
    const canonicalPath = await this.#io.realpath(path);
    if (normalizePathIdentity(path) !== normalizePathIdentity(canonicalPath)) {
      throw this.#pathError("atomic JSON path component uses a reparse alias");
    }
    return { ...this.#identity(canonicalPath, stats, path), exists: true };
  }

  #identity(
    canonicalPath: string,
    stats: AtomicStat,
    operationPath: string,
    parent: TrustedDirectory,
  ): TrustedFile;
  #identity(canonicalPath: string, stats: AtomicStat, operationPath: string): PathIdentity;
  #identity(
    canonicalPath: string,
    stats: AtomicStat,
    operationPath: string,
    parent?: TrustedDirectory,
  ): PathIdentity | TrustedFile {
    const identity: PathIdentity = {
      canonicalPath,
      operationPath,
      device: stats.dev,
      inode: stats.ino,
    };
    return parent === undefined ? identity : { ...identity, parent };
  }

  #assertRegularStat(stats: AtomicStat, message: string): void {
    if (stats.isSymbolicLink() || !stats.isFile()) throw this.#pathError(message);
  }

  #assertDirectoryStat(stats: AtomicStat, message: string): void {
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw this.#pathError(message);
  }

  #assertHandleIdentity(stats: AtomicStat, file: TrustedFile, message: string): void {
    if (!this.#hasHandleIdentity(stats, file)) throw this.#pathError(message);
  }

  #hasHandleIdentity(stats: AtomicStat, file: TrustedFile): boolean {
    return (
      !stats.isSymbolicLink() &&
      stats.isFile() &&
      stats.dev === file.device &&
      stats.ino === file.inode
    );
  }

  #assertFileIdentity(left: TrustedFile, right: TrustedFile, message: string): void {
    if (left.device !== right.device || left.inode !== right.inode) {
      throw this.#pathError(message);
    }
  }

  #assertSameIdentity(left: PathIdentity, right: PathIdentity, message: string): void {
    if (!sameIdentity(left, right)) throw this.#pathError(message);
  }

  #pathError(message: string, cause?: unknown): AtomicJsonFileError {
    return new AtomicJsonFileError("ATOMIC_JSON_PATH", message, { ...(cause ? { cause } : {}) });
  }

  #parse(contents: string): T {
    try {
      return this.#normalize(JSON.parse(contents) as unknown);
    } catch (error) {
      throw new AtomicJsonFileError("ATOMIC_JSON_INVALID", "atomic JSON document is invalid", {
        cause: error,
      });
    }
  }

  #normalize(value: unknown): T {
    return this.#validate(structuredClone(value));
  }

  #serialize(value: T): string {
    const serialized = JSON.stringify(value, null, 2);
    if (serialized === undefined) {
      throw new AtomicJsonFileError("ATOMIC_JSON_INVALID", "atomic JSON value is not serializable");
    }
    this.#parse(serialized);
    const contents = `${serialized}\n`;
    this.#checkSize(Buffer.byteLength(contents));
    return contents;
  }

  #assertByteLimit(limit: number): void {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit === Number.MAX_SAFE_INTEGER)
      throw new AtomicJsonFileError("ATOMIC_JSON_INVALID", "atomic byte limit is invalid");
  }

  #checkSize(size: number | bigint, limit = this.#maxBytes): void {
    if (limit !== undefined && size > limit)
      throw new AtomicJsonFileError("ATOMIC_JSON_INVALID", "atomic document exceeds byte limit");
  }

  #clone(value: T): T {
    return structuredClone(value);
  }
}
