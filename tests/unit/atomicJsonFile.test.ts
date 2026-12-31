import {
  access,
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AtomicJsonFile,
  AtomicJsonFileError,
  nodeAtomicJsonFileIo,
  type AtomicJsonBoundaryContext,
  type AtomicJsonFileIo,
  type AtomicJsonFileOptions,
} from "../../src/storage/atomicJsonFile.js";

const cleanups: Array<() => Promise<void>> = [];
const valueSchema = z.object({ nested: z.object({ count: z.number().int() }).strict() }).strict();

async function fixture() {
  const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-"));
  cleanups.push(() => rm(rootDirectory, { recursive: true, force: true }));
  const path = join(rootDirectory, "settings.json");
  const firstTempPath = resolve(rootDirectory, `.settings.json.${fixtureId(1)}.tmp`);
  return { rootDirectory, path, firstTempPath };
}

function fixtureId(sequence: number) {
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

function createFile(
  path: string,
  rootDirectory: string,
  io: AtomicJsonFileIo = nodeAtomicJsonFileIo,
  beforeBoundary?: (context: AtomicJsonBoundaryContext) => void | Promise<void>,
) {
  let sequence = 0;
  return new AtomicJsonFile({
    path,
    rootDirectory,
    validate: (value) => valueSchema.parse(value),
    io,
    randomId: () => fixtureId(++sequence),
    ...(beforeBoundary === undefined ? {} : { beforeBoundary }),
  } as AtomicJsonFileOptions<z.infer<typeof valueSchema>> & {
    beforeBoundary?: (context: AtomicJsonBoundaryContext) => void | Promise<void>;
  });
}

it("keeps native file identifiers exact on paths and both open handles", async () => {
  const { path } = await fixture();
  const writer = await nodeAtomicJsonFileIo.open(path, "wx");
  try {
    const identity = await lstat(path, { bigint: true });
    const expected = { dev: identity.dev, ino: identity.ino };
    expect(await nodeAtomicJsonFileIo.lstat(path)).toMatchObject(expected);
    expect(await writer.stat()).toMatchObject(expected);
    const reader = await nodeAtomicJsonFileIo.openRead(path);
    try {
      expect(await reader.stat()).toMatchObject(expected);
    } finally {
      await reader.close();
    }
  } finally {
    await writer.close();
  }
});

it("leaves a replacement alone if the temp path changes before the first identity check", async () => {
  const { path, rootDirectory } = await fixture();
  let replaced: string | undefined;
  const io: AtomicJsonFileIo = {
    ...nodeAtomicJsonFileIo,
    async open(candidate, flags) {
      const handle = await nodeAtomicJsonFileIo.open(candidate, flags);
      try {
        await rename(candidate, join(rootDirectory, "moved"));
        await writeFile(candidate, "other writer", { flag: "wx" });
        replaced = candidate;
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
  };
  await expect(
    createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
  ).rejects.toMatchObject({
    code: "ATOMIC_JSON_PATH",
  });
  expect(replaced).toBeDefined();
  await expect(readFile(replaced!, "utf8")).resolves.toBe("other writer");
});

function wrapIo(
  transform: (
    handle: Awaited<ReturnType<AtomicJsonFileIo["open"]>>,
    path: string,
  ) => Awaited<ReturnType<AtomicJsonFileIo["open"]>>,
): AtomicJsonFileIo {
  return {
    ...nodeAtomicJsonFileIo,
    open: async (path, flags) => transform(await nodeAtomicJsonFileIo.open(path, flags), path),
  };
}

afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map((cleanup) => cleanup()));
});

describe("AtomicJsonFile", () => {
  it("returns undefined for a missing document without creating it", async () => {
    const { rootDirectory, path } = await fixture();

    await expect(createFile(path, rootDirectory).read()).resolves.toBeUndefined();
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("returns undefined without creating a verified root that does not exist yet", async () => {
    const { rootDirectory } = await fixture();
    const missingRoot = join(rootDirectory, "not-created");
    const path = join(missingRoot, "settings.json");

    await expect(createFile(path, missingRoot).read()).resolves.toBeUndefined();
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("publishes valid JSON through a random sibling temp and returns detached values", async () => {
    const { rootDirectory, path } = await fixture();
    const openedPaths: string[] = [];
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      open: async (candidate, flags) => {
        openedPaths.push(candidate);
        return nodeAtomicJsonFileIo.open(candidate, flags);
      },
    };
    const file = createFile(path, rootDirectory, io);

    const written = await file.write({ nested: { count: 1 } });
    written.nested.count = 99;
    const firstRead = await file.read();
    firstRead!.nested.count = 77;

    await expect(file.read()).resolves.toEqual({ nested: { count: 1 } });
    await expect(readFile(path, "utf8")).resolves.toBe(
      '{\n  "nested": {\n    "count": 1\n  }\n}\n',
    );
    expect(openedPaths).toHaveLength(1);
    expect(dirname(openedPaths[0]!)).toBe(rootDirectory);
    expect(openedPaths[0]).toMatch(/\.settings\.json\.00000000-0000-4000-8000-000000000001\.tmp$/u);
  });

  it("creates a missing document without clobbering an existing winner", async () => {
    const { rootDirectory, path } = await fixture();
    const file = createFile(path, rootDirectory);

    await expect(file.writeIfAbsent({ nested: { count: 1 } })).resolves.toEqual({
      nested: { count: 1 },
    });
    await expect(file.writeIfAbsent({ nested: { count: 2 } })).resolves.toEqual({
      nested: { count: 1 },
    });
    await expect(file.read()).resolves.toEqual({ nested: { count: 1 } });
    expect((await readdir(rootDirectory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("checks create authority after the final asynchronous path inspection and before link", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    let current = true;
    let linked = false;
    let guardCalls = 0;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      realpath: async (candidate) => {
        const result = await nodeAtomicJsonFileIo.realpath(candidate);
        if (candidate === firstTempPath) current = false;
        return result;
      },
      link: async (source, destination) => {
        linked = true;
        await nodeAtomicJsonFileIo.link!(source, destination);
      },
    };
    const file = createFile(path, rootDirectory, io);
    const guardedCreate = file.writeIfAbsent.bind(file) as (
      value: z.infer<typeof valueSchema>,
      beforeCommit: () => void,
    ) => Promise<z.infer<typeof valueSchema>>;

    await expect(
      guardedCreate({ nested: { count: 1 } }, () => {
        guardCalls++;
        if (!current) throw new Error("authority expired before create link");
      }),
    ).rejects.toThrow("authority expired before create link");
    expect(guardCalls).toBe(1);
    expect(linked).toBe(false);
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("does not swallow a final create guard error whose code happens to be EEXIST", async () => {
    const { rootDirectory, path } = await fixture();
    const error = Object.assign(new Error("guard refused publication"), { code: "EEXIST" });
    const file = createFile(path, rootDirectory);
    const guardedCreate = file.writeIfAbsent.bind(file) as (
      value: z.infer<typeof valueSchema>,
      beforeCommit: () => void,
    ) => Promise<z.infer<typeof valueSchema>>;

    await expect(
      guardedCreate({ nested: { count: 1 } }, () => {
        throw error;
      }),
    ).rejects.toBe(error);
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("preserves non-JSON snapshot bytes exactly and never clobbers the first byte winner", async () => {
    const { rootDirectory, path } = await fixture();
    const file = new AtomicJsonFile({
      path,
      rootDirectory,
      validate: (value) => value,
      recoverFromBackup: false,
      maxBytes: 8,
    });
    const bytes = new Uint8Array([0xff, 0x00, 0x0d, 0x0a, 0x80, 0x7b, 0x7d, 0x20]);

    await expect(file.readVerifiedBytes(8)).resolves.toBeUndefined();
    await expect(file.writeBytesIfAbsent(bytes)).resolves.toEqual(bytes);
    bytes[0] = 0;
    await expect(file.writeBytesIfAbsent(new Uint8Array([1]))).resolves.toEqual(
      new Uint8Array([0xff, 0x00, 0x0d, 0x0a, 0x80, 0x7b, 0x7d, 0x20]),
    );
    expect(new Uint8Array(await readFile(path))).toEqual(
      new Uint8Array([0xff, 0x00, 0x0d, 0x0a, 0x80, 0x7b, 0x7d, 0x20]),
    );
  });

  it("rejects an oversized JSON file before invoking an unbounded reader", async () => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, '{"nested":{"count":1}}');
    let unboundedReads = 0;
    const file = new AtomicJsonFile({
      path,
      rootDirectory,
      validate: (value) => valueSchema.parse(value),
      recoverFromBackup: false,
      maxBytes: 8,
      io: {
        ...nodeAtomicJsonFileIo,
        openRead: async (candidate) => {
          const handle = await nodeAtomicJsonFileIo.openRead(candidate);
          return {
            ...handle,
            read: async () => {
              unboundedReads++;
              return handle.read();
            },
          };
        },
      },
    });
    await expect(file.read()).rejects.toMatchObject({ code: "ATOMIC_JSON_INVALID" });
    expect(unboundedReads).toBe(0);
    await expect(readFile(path, "utf8")).resolves.toBe('{"nested":{"count":1}}');
  });

  it("rejects oversized output before creating any temp or parent", async () => {
    const { rootDirectory } = await fixture();
    const file = new AtomicJsonFile({
      path: join(rootDirectory, "missing", "settings.json"),
      rootDirectory,
      validate: (value) => value,
      maxBytes: 8,
    });
    await expect(file.write({ tooLong: "123456789" })).rejects.toMatchObject({
      code: "ATOMIC_JSON_INVALID",
    });
    await expect(file.writeBytesIfAbsent(new Uint8Array(9))).rejects.toMatchObject({
      code: "ATOMIC_JSON_INVALID",
    });
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("bounded native reads reject growth after stat, reading at most limit plus one", async () => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, new Uint8Array(8));
    let returnedBytes = 0;
    const file = new AtomicJsonFile({
      path,
      rootDirectory,
      validate: (value) => value,
      maxBytes: 8,
      io: {
        ...nodeAtomicJsonFileIo,
        openRead: async (candidate) => {
          const handle = await nodeAtomicJsonFileIo.openRead(candidate);
          return {
            ...handle,
            readBytes: async (limit) => {
              await appendFile(path, new Uint8Array(65536));
              const bytes = await handle.readBytes!(limit);
              returnedBytes = bytes.byteLength;
              return bytes;
            },
          };
        },
      },
    });
    await expect(file.readVerifiedBytes(8)).rejects.toMatchObject({ code: "ATOMIC_JSON_INVALID" });
    expect(returnedBytes).toBe(9);
  });

  it("raw create checks final authority after flush and before any link", async () => {
    const { rootDirectory, path } = await fixture();
    let current = true;
    const file = new AtomicJsonFile({
      path,
      rootDirectory,
      validate: (value) => value,
      maxBytes: 8,
      io: wrapIo((handle) => ({
        ...handle,
        flush: async () => {
          await handle.flush();
          current = false;
        },
      })),
    });
    await expect(
      file.writeBytesIfAbsent(new Uint8Array([1, 2]), () => {
        if (!current) throw new Error("raw authority expired");
      }),
    ).rejects.toThrow("raw authority expired");
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it.each(["json", "bytes"])("detects replacement while opening a %s file", async (mode) => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, '{"nested":{"count":1}}');
    const replacement = '{"nested":{"count":2}}';
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      async openRead(candidate) {
        await rename(candidate, join(rootDirectory, "previous"));
        await writeFile(candidate, replacement, { flag: "wx" });
        return nodeAtomicJsonFileIo.openRead(candidate);
      },
    };
    const file = createFile(path, rootDirectory, io);
    const read = mode === "json" ? file.read() : file.readVerifiedBytes(128);
    await expect(read).rejects.toMatchObject({ code: "ATOMIC_JSON_PATH" });
    expect(await readFile(path, "utf8")).toBe(replacement);
  });

  it("checks the named file at the end of a JSON read, even without a byte limit", async () => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, '{"nested":{"count":1}}');
    const replacement = '{"nested":{"count":2}}';
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      async openRead(candidate) {
        const handle = await nodeAtomicJsonFileIo.openRead(candidate);
        return {
          ...handle,
          async read() {
            const text = await handle.read();
            await rename(candidate, join(rootDirectory, "original"));
            await writeFile(candidate, replacement, { flag: "wx" });
            return text;
          },
        };
      },
    };
    await expect(createFile(path, rootDirectory, io).read()).rejects.toMatchObject({
      code: "ATOMIC_JSON_PATH",
    });
    expect(await readFile(path, "utf8")).toBe(replacement);
  });

  it("a named-path replacement during a raw read is refused and not deleted", async () => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, new Uint8Array([1, 2, 3]));
    const replacement = new Uint8Array([4, 5, 6]);
    const file = new AtomicJsonFile({
      path,
      rootDirectory,
      validate: (value) => value,
      io: {
        ...nodeAtomicJsonFileIo,
        openRead: async (candidate) => {
          const handle = await nodeAtomicJsonFileIo.openRead(candidate);
          return {
            ...handle,
            readBytes: async (limit) => {
              const bytes = await handle.readBytes!(limit);
              await rm(candidate);
              await writeFile(candidate, replacement);
              return bytes;
            },
          };
        },
      },
    });
    await expect(file.readVerifiedBytes(8)).rejects.toMatchObject({ code: "ATOMIC_JSON_PATH" });
    expect(new Uint8Array(await readFile(path))).toEqual(replacement);
  });

  it.each([0, -1, NaN, Number.MAX_SAFE_INTEGER])(
    "rejects invalid raw byte limit %s before IO",
    async (limit) => {
      const { rootDirectory, path } = await fixture();
      const file = createFile(path, rootDirectory);
      await expect(file.readVerifiedBytes(limit)).rejects.toMatchObject({
        code: "ATOMIC_JSON_INVALID",
      });
      await expect(readdir(rootDirectory)).resolves.toEqual([]);
    },
  );

  it("preserves and validates a document created at the no-clobber link boundary", async () => {
    const { rootDirectory, path } = await fixture();
    let inserted = false;
    const file = createFile(path, rootDirectory, nodeAtomicJsonFileIo, async (context) => {
      if (context.operation !== "link" || inserted) return;
      inserted = true;
      await writeFile(path, '{"nested":{"count":7}}\n', { encoding: "utf8", flag: "wx" });
    });

    await expect(file.writeIfAbsent({ nested: { count: 1 } })).resolves.toEqual({
      nested: { count: 7 },
    });
    expect(inserted).toBe(true);
    await expect(readFile(path, "utf8")).resolves.toBe('{"nested":{"count":7}}\n');
    expect((await readdir(rootDirectory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects a post-link target replacement without deleting it", async () => {
    const { rootDirectory, path } = await fixture();
    const unrelated = '{"nested":{"count":999}}\n';
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      link: async (source, destination) => {
        await nodeAtomicJsonFileIo.link!(source, destination);
        await rm(destination);
        await writeFile(destination, unrelated, "utf8");
      },
    };

    await expect(
      createFile(path, rootDirectory, io).writeIfAbsent({ nested: { count: 1 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    await expect(readFile(path, "utf8")).resolves.toBe(unrelated);
    expect((await readdir(rootDirectory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects a target outside the verified root before touching the filesystem", async () => {
    const { rootDirectory } = await fixture();

    expect(() => createFile(resolve(rootDirectory, "..", "escaped.json"), rootDirectory)).toThrow(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
  });

  it("allows a verified root below an ancestor directory junction", async () => {
    const actualParent = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-actual-parent-"));
    const aliasContainer = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-alias-parent-"));
    const aliasParent = join(aliasContainer, "runner-work");
    cleanups.push(async () => {
      await rm(aliasParent, { force: true });
      await rm(aliasContainer, { recursive: true, force: true });
      await rm(actualParent, { recursive: true, force: true });
    });
    await symlink(actualParent, aliasParent, "junction");
    const rootDirectory = join(aliasParent, "WhiteLily", "data");
    const actualRoot = join(actualParent, "WhiteLily", "data");
    const path = join(rootDirectory, "settings.json");
    await mkdir(rootDirectory, { recursive: true });
    const openedPaths: string[] = [];
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      open: async (candidate, flags) => {
        openedPaths.push(candidate);
        return nodeAtomicJsonFileIo.open(candidate, flags);
      },
    };

    const file = createFile(path, rootDirectory, io);
    await expect(file.write({ nested: { count: 7 } })).resolves.toEqual({
      nested: { count: 7 },
    });
    await expect(file.read()).resolves.toEqual({ nested: { count: 7 } });
    await expect(readFile(join(actualRoot, "settings.json"), "utf8")).resolves.toContain(
      '"count": 7',
    );
    expect(openedPaths).toHaveLength(1);
    expect(dirname(openedPaths[0]!)).toBe(rootDirectory);
  });

  it("still rejects a verified root that is itself a directory junction", async () => {
    const actualRoot = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-actual-root-"));
    const aliasContainer = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-alias-root-"));
    const aliasRoot = join(aliasContainer, "data");
    cleanups.push(async () => {
      await rm(aliasRoot, { force: true });
      await rm(aliasContainer, { recursive: true, force: true });
      await rm(actualRoot, { recursive: true, force: true });
    });
    await symlink(actualRoot, aliasRoot, "junction");

    await expect(createFile(join(aliasRoot, "settings.json"), aliasRoot).read()).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
  });

  it("refuses to follow a directory junction outside the verified root", async () => {
    const { rootDirectory } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const outsidePath = join(outsideDirectory, "outside.json");
    const linkedDirectory = join(rootDirectory, "linked");
    const path = join(linkedDirectory, "outside.json");
    await writeFile(outsidePath, '{"nested":{"count":42}}\n', "utf8");
    await symlink(outsideDirectory, linkedDirectory, "junction");

    await expect(createFile(path, rootDirectory).read()).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
  });

  it("does not create a missing descendant through an existing junction outside the root", async () => {
    const { rootDirectory } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const linkedDirectory = join(rootDirectory, "linked");
    const outsideDescendant = join(outsideDirectory, "created-outside", "nested");
    const path = join(linkedDirectory, "created-outside", "nested", "settings.json");
    await symlink(outsideDirectory, linkedDirectory, "junction");

    await expect(createFile(path, rootDirectory).write({ nested: { count: 1 } })).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    await expect(access(outsideDescendant)).rejects.toThrow();
    await expect(readdir(outsideDirectory)).resolves.toEqual([]);
  });

  it("rejects an in-root junction alias instead of treating it as a second safe path", async () => {
    const { rootDirectory } = await fixture();
    const actualDirectory = join(rootDirectory, "actual");
    const aliasDirectory = join(rootDirectory, "alias");
    await mkdir(actualDirectory);
    await writeFile(join(actualDirectory, "settings.json"), '{"nested":{"count":42}}\n', "utf8");
    await symlink(actualDirectory, aliasDirectory, "junction");

    await expect(
      createFile(join(aliasDirectory, "settings.json"), rootDirectory).read(),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
  });

  it("rechecks the target at the read-open boundary after an injected file swap", async () => {
    const { rootDirectory, path } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const outsidePath = join(outsideDirectory, "outside.json");
    const outsideContents = '{"nested":{"count":42}}\n';
    await writeFile(path, '{"nested":{"count":1}}\n', "utf8");
    await writeFile(outsidePath, outsideContents, "utf8");
    let swapped = false;

    await expect(
      createFile(path, rootDirectory, nodeAtomicJsonFileIo, async ({ operation }) => {
        if (operation !== "open-read" || swapped) return;
        swapped = true;
        await rm(path);
        await symlink(outsideDirectory, path, "junction");
      }).read(),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    expect(swapped).toBe(true);
    await expect(readFile(outsidePath, "utf8")).resolves.toBe(outsideContents);
  });

  it("rechecks the verified parent before temp open after an injected directory swap", async () => {
    const { rootDirectory } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const directory = join(rootDirectory, "safe");
    const heldDirectory = join(rootDirectory, "held");
    const path = join(directory, "settings.json");
    await mkdir(directory);
    let swapped = false;

    await expect(
      createFile(path, rootDirectory, nodeAtomicJsonFileIo, async ({ operation }) => {
        if (operation !== "open-temp" || swapped) return;
        swapped = true;
        await rename(directory, heldDirectory);
        await symlink(outsideDirectory, directory, "junction");
      }).write({ nested: { count: 1 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    expect(swapped).toBe(true);
    await expect(readdir(outsideDirectory)).resolves.toEqual([]);
  });

  it("rechecks the destination at the rename boundary after an injected target swap", async () => {
    const { rootDirectory, path } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const outsidePath = join(outsideDirectory, "outside.json");
    const outsideContents = '{"nested":{"count":42}}\n';
    await createFile(path, rootDirectory).write({ nested: { count: 1 } });
    await writeFile(outsidePath, outsideContents, "utf8");
    let swapped = false;

    await expect(
      createFile(path, rootDirectory, nodeAtomicJsonFileIo, async (context) => {
        if (
          context.operation !== "rename" ||
          context.destination.toLowerCase() !== path.toLowerCase() ||
          swapped
        ) {
          return;
        }
        swapped = true;
        await rm(path);
        await symlink(outsideDirectory, path, "junction");
      }).write({ nested: { count: 2 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    expect(swapped).toBe(true);
    await expect(readFile(outsidePath, "utf8")).resolves.toBe(outsideContents);
  });

  it("rechecks that the temp source is a regular file at the rename boundary", async () => {
    const { rootDirectory, path } = await fixture();
    const outsideDirectory = await mkdtemp(join(tmpdir(), "whitelily-atomic-json-outside-"));
    cleanups.push(() => rm(outsideDirectory, { recursive: true, force: true }));
    const outsidePath = join(outsideDirectory, "outside.json");
    const outsideContents = '{"nested":{"count":42}}\n';
    await writeFile(outsidePath, outsideContents, "utf8");
    let swapped = false;

    await expect(
      createFile(path, rootDirectory, nodeAtomicJsonFileIo, async (context) => {
        if (
          context.operation !== "rename" ||
          context.destination.toLowerCase() !== path.toLowerCase() ||
          swapped
        ) {
          return;
        }
        swapped = true;
        await rm(context.source);
        await symlink(outsideDirectory, context.source, "junction");
      }).write({ nested: { count: 1 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    expect(swapped).toBe(true);
    await expect(access(path)).rejects.toThrow();
    await expect(readFile(outsidePath, "utf8")).resolves.toBe(outsideContents);
  });

  it("rejects when the published primary is replaced after rename without deleting the replacement", async () => {
    const { rootDirectory, path } = await fixture();
    const unrelated = '{"nested":{"count":999}}\n';
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      rename: async (source, destination) => {
        await nodeAtomicJsonFileIo.rename(source, destination);
        if (destination.toLowerCase() !== path.toLowerCase()) return;
        await rm(destination);
        await writeFile(destination, unrelated, "utf8");
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    await expect(readFile(path, "utf8")).resolves.toBe(unrelated);
    expect((await readdir(rootDirectory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("rejects when the published backup is replaced after rename and leaves the primary untouched", async () => {
    const { rootDirectory, path } = await fixture();
    const original = '{\n  "nested": {\n    "count": 1\n  }\n}\n';
    const unrelated = '{"nested":{"count":999}}\n';
    await createFile(path, rootDirectory).write({ nested: { count: 1 } });
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      rename: async (source, destination) => {
        await nodeAtomicJsonFileIo.rename(source, destination);
        if (destination.toLowerCase() !== `${path}.backup`.toLowerCase()) return;
        await rm(destination);
        await writeFile(destination, unrelated, "utf8");
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 2 } }),
    ).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_PATH" }),
    );
    await expect(readFile(path, "utf8")).resolves.toBe(original);
    await expect(readFile(`${path}.backup`, "utf8")).resolves.toBe(unrelated);
    expect((await readdir(rootDirectory)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("cleans the created temp after the first writable-handle stat fails", async () => {
    const { rootDirectory, path } = await fixture();
    const io = wrapIo((handle) => {
      let first = true;
      return {
        ...handle,
        stat: async () => {
          if (first) {
            first = false;
            throw new Error("injected first handle stat failure");
          }
          return handle.stat();
        },
      };
    });

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected first handle stat failure");
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("cleans the created temp after the first pathname identity verification fails", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    let failed = false;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      lstat: async (candidate) => {
        if (!failed && candidate === firstTempPath) {
          failed = true;
          throw new Error("injected first pathname verification failure");
        }
        return nodeAtomicJsonFileIo.lstat(candidate);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected first pathname verification failure");
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("does not delete an unrelated temp-path replacement after writable-handle stat fails", async () => {
    const { rootDirectory, path } = await fixture();
    const unrelated = '{"unrelated":"handle-stat-replacement"}\n';
    let replacementPath: string | undefined;
    const io = wrapIo((handle, candidate) => {
      let first = true;
      return {
        ...handle,
        stat: async () => {
          if (!first) return handle.stat();
          first = false;
          replacementPath = candidate;
          await rm(candidate);
          await writeFile(candidate, unrelated, "utf8");
          throw new Error("injected replaced handle stat failure");
        },
      };
    });

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected replaced handle stat failure");
    expect(replacementPath).toBeDefined();
    await expect(readFile(replacementPath!, "utf8")).resolves.toBe(unrelated);
  });

  it("does not delete an unrelated temp-path replacement after pathname verification fails", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    const unrelated = '{"unrelated":"pathname-replacement"}\n';
    let replacementPath: string | undefined;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      lstat: async (candidate) => {
        if (replacementPath === undefined && candidate === firstTempPath) {
          replacementPath = candidate;
          await rm(candidate);
          await writeFile(candidate, unrelated, "utf8");
          throw new Error("injected replaced pathname verification failure");
        }
        return nodeAtomicJsonFileIo.lstat(candidate);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected replaced pathname verification failure");
    expect(replacementPath).toBeDefined();
    await expect(readFile(replacementPath!, "utf8")).resolves.toBe(unrelated);
  });

  it("cleans the original temp when final closed-path verification fails", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    let tempLookups = 0;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      lstat: async (candidate) => {
        if (candidate === firstTempPath) {
          tempLookups += 1;
          if (tempLookups === 2) {
            throw new Error("injected final closed temp verification failure");
          }
        }
        return nodeAtomicJsonFileIo.lstat(candidate);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected final closed temp verification failure");
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("preserves an unrelated temp replacement when final closed-path verification fails", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    const unrelated = '{"unrelated":"final-closed-replacement"}\n';
    let replacementPath: string | undefined;
    let tempLookups = 0;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      lstat: async (candidate) => {
        if (candidate === firstTempPath) {
          tempLookups += 1;
          if (tempLookups === 2) {
            replacementPath = candidate;
            await rm(candidate);
            await writeFile(candidate, unrelated, "utf8");
            throw new Error("injected replaced final closed verification failure");
          }
        }
        return nodeAtomicJsonFileIo.lstat(candidate);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected replaced final closed verification failure");
    expect(replacementPath).toBeDefined();
    await expect(readFile(replacementPath!, "utf8")).resolves.toBe(unrelated);
  });

  it("keeps the final verification error when identity-safe cleanup also fails", async () => {
    const { rootDirectory, path, firstTempPath } = await fixture();
    let tempLookups = 0;
    let cleanupAttempted = false;
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      lstat: async (candidate) => {
        if (candidate === firstTempPath) {
          tempLookups += 1;
          if (tempLookups === 2) {
            throw new Error("injected final verification priority failure");
          }
        }
        return nodeAtomicJsonFileIo.lstat(candidate);
      },
      rm: async (candidate) => {
        if (candidate === firstTempPath) {
          cleanupAttempted = true;
          throw new Error("injected cleanup failure");
        }
        await nodeAtomicJsonFileIo.rm(candidate);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 1 } }),
    ).rejects.toThrow("injected final verification priority failure");
    expect(cleanupAttempted).toBe(true);
  });

  it.each([
    {
      name: "temp write",
      io: () =>
        wrapIo((handle) => ({
          ...handle,
          write: async () => {
            throw new Error("injected temp write failure");
          },
        })),
    },
    {
      name: "flush",
      io: () =>
        wrapIo((handle) => ({
          ...handle,
          flush: async () => {
            throw new Error("injected flush failure");
          },
        })),
    },
    {
      name: "close",
      io: () =>
        wrapIo((handle) => ({
          ...handle,
          close: async () => {
            await handle.close();
            throw new Error("injected close failure");
          },
        })),
    },
  ])("does not publish or retain a temp file when $name fails", async ({ name, io }) => {
    const { rootDirectory, path } = await fixture();

    await expect(
      createFile(path, rootDirectory, io()).write({ nested: { count: 1 } }),
    ).rejects.toThrow(`injected ${name} failure`);
    await expect(readdir(rootDirectory)).resolves.toEqual([]);
  });

  it("preserves the committed target when atomic replacement fails", async () => {
    const { rootDirectory, path } = await fixture();
    await createFile(path, rootDirectory).write({ nested: { count: 1 } });
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      rename: async (source, destination) => {
        if (destination === path) throw new Error("injected replace failure");
        await nodeAtomicJsonFileIo.rename(source, destination);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 2 } }),
    ).rejects.toThrow("injected replace failure");
    await expect(createFile(path, rootDirectory).read()).resolves.toEqual({
      nested: { count: 1 },
    });
    expect((await readdir(rootDirectory)).every((name) => !name.endsWith(".tmp"))).toBe(true);
  });

  it("does not publish a replacement when the recoverable backup cannot be committed", async () => {
    const { rootDirectory, path } = await fixture();
    await createFile(path, rootDirectory).write({ nested: { count: 1 } });
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      rename: async (source, destination) => {
        if (destination.endsWith(".backup")) throw new Error("injected backup failure");
        await nodeAtomicJsonFileIo.rename(source, destination);
      },
    };

    await expect(
      createFile(path, rootDirectory, io).write({ nested: { count: 2 } }),
    ).rejects.toThrow("injected backup failure");
    await expect(createFile(path, rootDirectory).read()).resolves.toEqual({
      nested: { count: 1 },
    });
  });

  it("recovers a corrupt target only from a validated backup", async () => {
    const { rootDirectory, path } = await fixture();
    const file = createFile(path, rootDirectory);
    await file.write({ nested: { count: 1 } });
    await file.write({ nested: { count: 2 } });
    await writeFile(path, '{"nested":{"count":"corrupt"}}\n', "utf8");

    await expect(file.read()).resolves.toEqual({ nested: { count: 1 } });
    await expect(file.read()).resolves.toEqual({ nested: { count: 1 } });
    await expect(readFile(`${path}.backup`, "utf8")).resolves.toContain('"count": 1');
  });

  it("fails closed without modifying either file when the backup is also corrupt", async () => {
    const { rootDirectory, path } = await fixture();
    await writeFile(path, '{"nested":{"count":"target-corrupt"}}\n', "utf8");
    await writeFile(`${path}.backup`, '{"nested":{"count":"backup-corrupt"}}\n', "utf8");
    const beforeTarget = await readFile(path, "utf8");
    const beforeBackup = await readFile(`${path}.backup`, "utf8");

    await expect(createFile(path, rootDirectory).read()).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({ code: "ATOMIC_JSON_INVALID" }),
    );
    await expect(readFile(path, "utf8")).resolves.toBe(beforeTarget);
    await expect(readFile(`${path}.backup`, "utf8")).resolves.toBe(beforeBackup);
  });

  it("reports recovery failure and leaves the corrupt target unpublished", async () => {
    const { rootDirectory, path } = await fixture();
    const file = createFile(path, rootDirectory);
    await file.write({ nested: { count: 1 } });
    await file.write({ nested: { count: 2 } });
    const corrupt = '{"nested":{"count":"corrupt"}}\n';
    await writeFile(path, corrupt, "utf8");
    const io: AtomicJsonFileIo = {
      ...nodeAtomicJsonFileIo,
      rename: async (source, destination) => {
        if (destination === path) throw new Error("injected recovery replace failure");
        await nodeAtomicJsonFileIo.rename(source, destination);
      },
    };

    await expect(createFile(path, rootDirectory, io).read()).rejects.toEqual(
      expect.objectContaining<Partial<AtomicJsonFileError>>({
        code: "ATOMIC_JSON_RECOVERY_FAILED",
      }),
    );
    await expect(readFile(path, "utf8")).resolves.toBe(corrupt);
  });
});
