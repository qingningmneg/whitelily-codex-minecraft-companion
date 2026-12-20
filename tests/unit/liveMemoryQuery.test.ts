import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";
import { searchLiveMemories } from "../../src/world/liveMemoryQuery.js";

describe("automatic world memory liveness", () => {
  it("does not reuse a late memory read after an A to B to A association replacement", async () => {
    const root = await mkdtemp(join(tmpdir(), "live-memory-aba-"));
    const store = new ScopedMemoryStore(join(root, "memory.json"));
    await store.add({
      category: "project",
      summary: "fixture global memory",
      importance: 3,
      scope: "global",
    });
    await store.add({
      category: "project",
      summary: "fixture old A memory",
      importance: 3,
      scope: "world",
      worldId: "world-a",
    });
    let association = {};
    const original = nodeAtomicJsonFileIo.openRead;
    const spy = vi.spyOn(nodeAtomicJsonFileIo, "openRead").mockImplementation(async (path) => {
      const file = await original(path);
      return {
        ...file,
        read: async () => {
          const text = await file.read();
          association = {};
          return text;
        },
      };
    });
    try {
      const result = await searchLiveMemories(
        store,
        "fixture",
        { mode: "layered", worldId: "world-a" },
        () => {
          const captured = association;
          return () => captured === association;
        },
      );
      expect(result.map((row) => row.summary)).toEqual(["fixture global memory"]);
    } finally {
      spy.mockRestore();
    }
  });
  it.each(["before", "during"] as const)(
    "excludes world memory if the exact client is lost %s the real read",
    async (when) => {
      const root = await mkdtemp(join(tmpdir(), "live-memory-read-"));
      const store = new ScopedMemoryStore(join(root, "memory.json"));
      await store.add({
        category: "project",
        summary: "fixture global memory",
        importance: 3,
        scope: "global",
      });
      await store.add({
        category: "project",
        summary: "fixture world memory",
        importance: 3,
        scope: "world",
        worldId: "world-a",
      });
      let live = when === "during";
      const original = nodeAtomicJsonFileIo.openRead;
      const spy = vi.spyOn(nodeAtomicJsonFileIo, "openRead").mockImplementation(async (path) => {
        const file = await original(path);
        return {
          ...file,
          read: async () => {
            const text = await file.read();
            live = false;
            return text;
          },
        };
      });
      try {
        const result = await searchLiveMemories(
          store,
          "fixture",
          { mode: "layered", worldId: "world-a" },
          () => () => live,
        );
        expect(result.map((row) => row.summary)).toEqual(["fixture global memory"]);
      } finally {
        spy.mockRestore();
      }
    },
  );
});
