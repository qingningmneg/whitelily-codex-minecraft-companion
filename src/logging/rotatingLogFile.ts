import { lstat, mkdir, open, readdir, realpath, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, resolve } from "node:path";

const TOMBSTONE_SLOTS = 16;
const writeQueues = new Map<string, Promise<void>>();

interface LogFileOptions {
  maxBytes: number;
  retainedFiles: number;
  durable: boolean;
  appendLine?: ((path: string, line: string) => Promise<void>) | undefined;
}

// Both loggers use the same path queue, identity checks and bounded rotation.
// The caller is responsible for sanitizing each record before serialization.
export class RotatingLogFile {
  readonly #path: string;
  readonly #maxBytes: number;
  readonly #retainedFiles: number;
  readonly #durable: boolean;
  readonly #appendLine: LogFileOptions["appendLine"];
  constructor(path: string, options: LogFileOptions) {
    this.#path = resolve(path);
    this.#maxBytes = positiveInteger(options.maxBytes, "maxBytes");
    this.#retainedFiles = positiveInteger(options.retainedFiles, "retainedFiles");
    this.#durable = options.durable;
    this.#appendLine = options.appendLine;
  }

  append(serialize: () => string): Promise<void> {
    const key = normalizePath(this.#path);
    const previous = writeQueues.get(key) ?? Promise.resolve();
    const current = previous
      .catch(() => undefined)
      .then(async () => {
        const line = serialize();
        const bytes = Buffer.byteLength(line, "utf8");
        if (bytes > this.#maxBytes) throw new Error("log entry exceeds maximum file size");
        const parent = dirname(this.#path);
        await mkdir(parent, { recursive: true });
        const identity = await inspectTrustedDirectory(parent);
        const size = await trustedFileSize(this.#path, identity);
        if (size + bytes > this.#maxBytes)
          await rotateManagedFiles(this.#path, this.#retainedFiles, identity);
        if (!(await sameTrustedDirectory(identity)))
          throw new Error("log directory changed before append");
        if (this.#appendLine) await this.#appendLine(this.#path, line);
        else
          await appendTrustedLine(
            this.#path,
            line,
            identity,
            this.#durable,
            this.#maxBytes - bytes,
          );
      });
    writeQueues.set(key, current);
    return current.finally(() => {
      if (writeQueues.get(key) === current) writeQueues.delete(key);
    });
  }
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be positive`);
  return value;
}

interface TrustedDirectoryIdentity {
  path: string;
  canonicalPath: string;
  dev: number | bigint;
  ino: number | bigint;
}

interface TrustedFileIdentity {
  dev: number | bigint;
  ino: number | bigint;
  size: number;
}

interface RotationRecord {
  originalPath: string;
  currentPath: string;
  generation: number;
  identity: TrustedFileIdentity;
}

interface TombstoneRecord {
  path: string;
  slot: number;
  identity: TrustedFileIdentity;
}

async function inspectTrustedDirectory(path: string): Promise<TrustedDirectoryIdentity> {
  const value = await lstat(path);
  if (!value.isDirectory() || value.isSymbolicLink()) {
    throw new Error("log directory is not trusted");
  }
  const canonicalPath = await realpath(path);
  if (normalizePath(canonicalPath) !== normalizePath(path)) {
    throw new Error("log directory is not trusted");
  }
  return { path, canonicalPath, dev: value.dev, ino: value.ino };
}

async function sameTrustedDirectory(expected: TrustedDirectoryIdentity): Promise<boolean> {
  try {
    const actual = await inspectTrustedDirectory(expected.path);
    return (
      actual.dev === expected.dev &&
      actual.ino === expected.ino &&
      normalizePath(actual.canonicalPath) === normalizePath(expected.canonicalPath)
    );
  } catch {
    return false;
  }
}

async function trustedFileSize(
  path: string,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<number> {
  try {
    const value = await inspectTrustedFile(path, parentIdentity);
    return value.size;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
}

async function appendTrustedLine(
  path: string,
  line: string,
  parentIdentity: TrustedDirectoryIdentity,
  durable: boolean,
  maxPreviousSize: number,
): Promise<void> {
  const handle = await open(path, "a", 0o600);
  try {
    const opened = await handle.stat();
    const selected = await inspectTrustedFile(path, parentIdentity);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      opened.size > maxPreviousSize ||
      selected.size > maxPreviousSize ||
      opened.dev !== selected.dev ||
      opened.ino !== selected.ino ||
      !(await sameTrustedDirectory(parentIdentity))
    ) {
      throw new Error("log path is not trusted");
    }
    await handle.writeFile(line, { encoding: "utf8" });
    if (durable) await handle.sync();
  } finally {
    await handle.close();
  }
}

async function inspectTrustedFile(path: string, parentIdentity: TrustedDirectoryIdentity) {
  if (!(await sameTrustedDirectory(parentIdentity))) {
    throw new Error("log directory changed");
  }
  const value = await lstat(path);
  if (!value.isFile() || value.isSymbolicLink() || value.nlink !== 1) {
    throw new Error("log path is not a trusted regular file");
  }
  const canonicalPath = await realpath(path);
  if (normalizePath(canonicalPath) !== normalizePath(path)) {
    throw new Error("log path is not a trusted regular file");
  }
  return value;
}

async function rotateManagedFiles(
  path: string,
  retainedFiles: number,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<void> {
  const records = await listManagedFiles(path, parentIdentity);
  const tombstones = await listTombstones(path, parentIdentity);
  const discarded = records
    .filter((candidate) => candidate.generation + 1 >= retainedFiles)
    .sort((left, right) => left.generation - right.generation);
  const requiredTombstones = Math.max(0, discarded.length - 1);
  if (tombstones.length + requiredTombstones > TOMBSTONE_SLOTS) {
    throw new Error("log tombstone capacity exhausted");
  }
  const transactionId = randomUUID().replaceAll("-", "");
  try {
    let stageSequence = 0;
    for (const record of [...records].sort((left, right) => right.generation - left.generation)) {
      const stagingPath = `${path}.rotate-${transactionId}-${stageSequence}`;
      stageSequence += 1;
      await renameExpectedFile(record.currentPath, stagingPath, record.identity, parentIdentity);
      record.currentPath = stagingPath;
    }
  } catch (error) {
    await rollbackRotation(records, parentIdentity);
    throw error;
  }

  try {
    const retained = records
      .filter((candidate) => candidate.generation + 1 < retainedFiles)
      .sort((left, right) => right.generation - left.generation);
    for (const record of retained) {
      const destination = `${path}.${record.generation + 1}`;
      await renameExpectedFile(record.currentPath, destination, record.identity, parentIdentity);
      record.currentPath = destination;
    }
    const recycled = discarded[0];
    const usedSlots = new Set(tombstones.map((candidate) => candidate.slot));
    let nextSlot = 0;
    for (const record of discarded.slice(1)) {
      while (usedSlots.has(nextSlot)) nextSlot += 1;
      const destination = `${path}.tombstone.${nextSlot}`;
      await renameExpectedFile(record.currentPath, destination, record.identity, parentIdentity);
      record.currentPath = destination;
      usedSlots.add(nextSlot);
    }
    if (recycled) {
      await renameExpectedFile(recycled.currentPath, path, recycled.identity, parentIdentity);
      recycled.currentPath = path;
    }
  } catch (error) {
    await rollbackRotation(records, parentIdentity);
    throw error;
  }

  for (const record of discarded) {
    await zeroizeExpectedFile(record.currentPath, record.identity, parentIdentity);
  }
  for (const tombstone of tombstones) {
    await zeroizeExpectedFile(tombstone.path, tombstone.identity, parentIdentity);
  }
}

async function listManagedFiles(
  path: string,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<RotationRecord[]> {
  const parent = dirname(path);
  const activeName = basename(path);
  const suffixPattern = new RegExp(`^${escapeRegExp(activeName)}\\.(\\d+)$`, "u");
  const records: RotationRecord[] = [];
  for (const name of await readdir(parent)) {
    const generation =
      name === activeName
        ? 0
        : (() => {
            const match = suffixPattern.exec(name);
            if (!match) return undefined;
            const suffix = match[1]!;
            const parsed = Number.parseInt(suffix, 10);
            return /^[1-9]\d*$/u.test(suffix) &&
              Number.isSafeInteger(parsed) &&
              String(parsed) === suffix
              ? parsed
              : Number.MAX_SAFE_INTEGER;
          })();
    if (generation === undefined) continue;
    const filePath = resolve(parent, name);
    const value = await inspectTrustedFile(filePath, parentIdentity);
    records.push({
      originalPath: filePath,
      currentPath: filePath,
      generation,
      identity: { dev: value.dev, ino: value.ino, size: value.size },
    });
  }
  return records;
}

async function listTombstones(
  path: string,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<TombstoneRecord[]> {
  const parent = dirname(path);
  const activeName = basename(path);
  const tombstonePattern = new RegExp(`^${escapeRegExp(activeName)}\\.tombstone\\.(\\d+)$`, "u");
  const tombstones: TombstoneRecord[] = [];
  for (const name of await readdir(parent)) {
    const match = tombstonePattern.exec(name);
    if (!match) continue;
    const slot = Number.parseInt(match[1]!, 10);
    if (
      !Number.isSafeInteger(slot) ||
      slot < 0 ||
      slot >= TOMBSTONE_SLOTS ||
      String(slot) !== match[1]
    ) {
      continue;
    }
    const tombstonePath = resolve(parent, name);
    const value = await inspectTrustedFile(tombstonePath, parentIdentity);
    tombstones.push({
      path: tombstonePath,
      slot,
      identity: { dev: value.dev, ino: value.ino, size: value.size },
    });
  }
  return tombstones;
}

async function renameExpectedFile(
  from: string,
  to: string,
  expected: TrustedFileIdentity,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<void> {
  const before = await inspectTrustedFile(from, parentIdentity);
  if (!sameFileIdentity(before, expected)) throw new Error("log file identity changed");
  try {
    await lstat(to);
    throw new Error("log rotation target already exists");
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (!(await sameTrustedDirectory(parentIdentity))) {
    throw new Error("log directory changed before rotation");
  }
  await rename(from, to);
  try {
    const moved = await inspectTrustedFile(to, parentIdentity);
    if (sameFileIdentity(moved, expected)) return;
  } catch {
    // The operation may have crossed a parent replacement. Restore below.
  }
  try {
    await lstat(from);
  } catch (error) {
    if (isNotFound(error)) {
      await rename(to, from);
    }
  }
  throw new Error("log file identity changed during rotation");
}

async function zeroizeExpectedFile(
  path: string,
  expected: TrustedFileIdentity,
  parentIdentity: TrustedDirectoryIdentity,
): Promise<void> {
  const handle = await open(path, "r+");
  try {
    const opened = await handle.stat();
    const selected = await inspectTrustedFile(path, parentIdentity);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      !sameFileIdentity(opened, expected) ||
      !sameFileIdentity(selected, expected) ||
      !(await sameTrustedDirectory(parentIdentity))
    ) {
      throw new Error("log disposition identity changed");
    }
    await handle.truncate(0);
    await handle.sync();
    const zeroized = await handle.stat();
    if (!sameFileObjectIdentity(zeroized, expected) || zeroized.size !== 0) {
      throw new Error("log disposition failed");
    }
  } finally {
    await handle.close();
  }
}

async function rollbackRotation(
  records: readonly RotationRecord[],
  parentIdentity: TrustedDirectoryIdentity,
): Promise<void> {
  for (const record of [...records].sort((left, right) => left.generation - right.generation)) {
    if (record.currentPath === "" || record.currentPath === record.originalPath) continue;
    try {
      await renameExpectedFile(
        record.currentPath,
        record.originalPath,
        record.identity,
        parentIdentity,
      );
      record.currentPath = record.originalPath;
    } catch {
      // A replacement at the original path is preserved; recovery stays fail-closed.
    }
  }
}

function sameFileIdentity(
  value: { dev: number | bigint; ino: number | bigint; size: number },
  expected: TrustedFileIdentity,
): boolean {
  return sameFileObjectIdentity(value, expected) && value.size === expected.size;
}

function sameFileObjectIdentity(
  value: { dev: number | bigint; ino: number | bigint },
  expected: TrustedFileIdentity,
): boolean {
  return value.dev === expected.dev && value.ino === expected.ino;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizePath(path: string): string {
  return process.platform === "win32" ? resolve(path).toLocaleLowerCase("en-US") : resolve(path);
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
