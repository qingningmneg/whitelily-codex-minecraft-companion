import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";

describe("implicit current-world memory commit fencing", () => {
  it.each(["add", "update"] as const)(
    "does not acknowledge %s as current after a completed rename loses authority",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "save-memory-after-commit-"));
      const path = join(root, "memory.json");
      const store = new ScopedMemoryStore(path);
      const initial = await store.add({
        category: "project",
        summary: "fixture existing memory",
        importance: 3,
        scope: "global",
      });
      const observed = await store.export();
      let live = true;
      let committed = false;
      const original = nodeAtomicJsonFileIo.rename;
      const spy = vi
        .spyOn(nodeAtomicJsonFileIo, "rename")
        .mockImplementation(async (source, destination) => {
          await original(source, destination);
          if (destination === path) {
            committed = true;
            live = false;
          }
        });
      const assertCurrent = () => {
        if (!live) throw new Error("SAVE_IDENTITY_STALE");
      };
      try {
        const pending =
          kind === "add"
            ? store.addAtRevision(
                observed.revision,
                {
                  category: "project",
                  summary: "fixture current world",
                  importance: 3,
                  scope: "world",
                  worldId: "world-a",
                },
                {},
                assertCurrent,
              )
            : store.updateAtRevision(
                observed.revision,
                initial.id,
                initial.revision,
                { scope: "world", worldId: "world-a" },
                {},
                assertCurrent,
              );
        await expect(pending).rejects.toThrow("SAVE_IDENTITY_STALE");
        expect(committed).toBe(true);
        const after = await new ScopedMemoryStore(path).export();
        expect(after.revision).toBe(observed.revision + 1);
        expect(
          after.records.some((row) => row.scope === "world" && row.worldId === "world-a"),
        ).toBe(true);
      } finally {
        spy.mockRestore();
      }
    },
  );
  it.each(["add", "update"] as const)(
    "does not commit %s after authority is revoked during native flush",
    async (kind) => {
      const root = await mkdtemp(join(tmpdir(), "save-memory-commit-"));
      const path = join(root, "memory.json");
      const store = new ScopedMemoryStore(path);
      const initial = await store.add({
        category: "project",
        summary: "fixture existing memory",
        importance: 3,
        scope: "global",
      });
      const before = await readFile(path);
      const observed = await store.export();
      let live = true;
      let flushes = 0;
      const original = nodeAtomicJsonFileIo.open;
      const spy = vi.spyOn(nodeAtomicJsonFileIo, "open").mockImplementation(async (path, flags) => {
        const file = await original(path, flags);
        return {
          ...file,
          flush: async () => {
            await file.flush();
            flushes++;
            live = false;
          },
        };
      });
      const assertCurrent = () => {
        if (!live) throw new Error("SAVE_IDENTITY_STALE");
      };
      try {
        const pending =
          kind === "add"
            ? store.addAtRevision(
                observed.revision,
                {
                  category: "project",
                  summary: "fixture current world",
                  importance: 3,
                  scope: "world",
                  worldId: "world-a",
                },
                {},
                assertCurrent,
              )
            : store.updateAtRevision(
                observed.revision,
                initial.id,
                initial.revision,
                { scope: "world", worldId: "world-a" },
                {},
                assertCurrent,
              );
        await expect(pending).rejects.toThrow("SAVE_IDENTITY_STALE");
        expect(flushes).toBeGreaterThan(0);
        expect(await readFile(path)).toEqual(before);
      } finally {
        spy.mockRestore();
      }
    },
  );
});
