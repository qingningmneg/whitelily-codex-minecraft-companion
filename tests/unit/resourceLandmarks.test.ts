import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ResourceLandmarkStore,
  type ResourceLandmarkScope,
} from "../../src/memory/resourceLandmarks.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { ResourceCandidate, ResourceSearchPage } from "../../src/resources/resourceTypes.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";
import { saveResourceScope } from "../../src/world/saveIdentity.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";

const start = Date.parse("2026-12-17T00:00:00.000Z");
const origin = { x: 0, y: 64, z: 0 };
const profile = "aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa";
function scope(id = profile, dimension = "overworld"): ResourceLandmarkScope {
  return { worldId: saveResourceScope(id, dimension), isCurrent: () => true };
}
function ore(x: number, blockName = "iron_ore"): ResourceCandidate {
  return {
    candidateId: "opaque-reference-" + x,
    blockName,
    position: { ...origin, x },
    distance: 999,
    exposed: "unknown",
    properties: { note: "never-copy-properties" },
  };
}
function page(candidates: ResourceCandidate[], at = start): ResourceSearchPage {
  return {
    status: "ready",
    candidates,
    observedAt: new Date(at).toISOString(),
    coverage: { loadedColumnsAtStart: 1, scannedBlocks: 512, complete: true },
    nextCursor: null,
  };
}
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "whitelily-landmarks-"));
  roots.push(root);
  const path = join(root, "resource-landmarks.json");
  const clock = { now: start };
  const options = { now: () => clock.now };
  return { root, path, options, clock, store: new ResourceLandmarkStore(path, options) };
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("resource landmark hints", () => {
  it("retains a real loaded search across restart, without page capabilities, player data or read-time writes", async () => {
    const f = await fixture();
    const world = scope();
    expect(await f.store.nearby(world, origin)).toEqual([]);
    expect(await readdir(f.root)).toEqual([]);
    const source = loadedResourceFixture();
    source.columns.splice(0, 1, { x: 5, z: -1, minY: -2, height: 2, identity: {} });
    const position = { x: 80, y: -1, z: -16 };
    source.put(position);
    const reader = new LoadedResourceQuery(source.source, f.options);
    const found = await reader.searchResources(
      {
        selector: { group: "iron_ore" },
        scope: "loaded",
        radius: null,
        maxResults: 32,
        cursor: null,
      },
      new AbortController().signal,
    );
    reader.assertSearchPage(found);
    expect(await f.store.observe(world, found)).toBe(true);
    reader.close();
    const before = await readFile(f.path, "utf8");
    const restarted = new ResourceLandmarkStore(f.path, f.options);
    const hints = await restarted.nearby(world, { x: 83, y: 3, z: -16 }, { radius: 5 });
    expect(hints).toEqual([
      {
        blockName: "iron_ore",
        position,
        observedAt: found.observedAt,
        distance: 5,
        requiresReobservation: true,
      },
    ]);
    expect(before).not.toContain(found.candidates[0]!.candidateId);
    expect(before).not.toContain(world.worldId);
    expect(before).not.toMatch(
      /candidateId|turnLease|properties|cursor|exposed|distance|owner|authority/i,
    );
    hints[0]!.position.x = 999;
    expect((await restarted.nearby(world, position))[0]?.position).toEqual(position);
    expect(await readFile(f.path, "utf8")).toBe(before);
  });

  it("isolates scopes across worlds and dimensions and clears only the requested scope without a resurrectable backup", async () => {
    const { store, root, path, options } = await fixture();
    const a = scope();
    const b = scope(profile, "the_nether");
    const c = scope("bbbbbbbb-bbbb-8bbb-bbbb-bbbbbbbbbbbb");
    await Promise.all([
      store.observe(a, page([ore(1)])),
      new ResourceLandmarkStore(path, options).observe(b, page([ore(2, "ancient_debris")])),
      store.observe(c, page([ore(3, "coal_ore")])),
    ]);
    expect((await store.nearby(a, origin)).map((hint) => hint.position.x)).toEqual([1]);
    expect(await store.clear(a)).toBe(true);
    const restarted = new ResourceLandmarkStore(path, options);
    expect(await restarted.nearby(a, origin)).toEqual([]);
    expect((await restarted.nearby(b, origin))[0]?.blockName).toBe("ancient_debris");
    expect((await restarted.nearby(c, origin))[0]?.blockName).toBe("coal_ore");
    expect(await readdir(root)).toEqual(["resource-landmarks.json"]);
    expect(await readFile(path, "utf8")).not.toContain("iron_ore");
  });

  it("keeps positive partial observations only, canonicalizes vanilla names and filters unrelated blocks", async () => {
    const { store, path } = await fixture();
    const world = scope();
    const partial = {
      ...page([
        ore(8, "minecraft:deepslate_iron_ore"),
        ore(2, "stone"),
        ore(4, "oak_log"),
        ore(1, "other:iron_ore"),
        ore(3, "air"),
        ore(9, "command_block"),
      ]),
      status: "partial" as const,
      coverage: { loadedColumnsAtStart: 2, scannedBlocks: 65536, complete: false },
      nextCursor: "private-cursor",
    };
    expect(await store.observe(world, partial)).toBe(true);
    await store.observe(world, { ...partial, candidates: [] });
    const names = (await store.nearby(world, origin)).map((hint) => hint.blockName);
    expect(names).toEqual(["oak_log", "deepslate_iron_ore"]);
    expect(await store.nearby(world, origin, { selector: { group: "iron_ore" } })).toMatchObject([
      { blockName: "deepslate_iron_ore" },
    ]);
    expect(
      await store.nearby(world, origin, { selector: { names: ["minecraft:oak_log"] } }),
    ).toMatchObject([{ blockName: "oak_log" }]);
    expect(await readFile(path, "utf8")).not.toMatch(
      /private-cursor|opaque-reference|never-copy-properties|other:|command_block/,
    );
  });

  it("ignores invalid scopes, stale pages, impossible blocks and unproved statements", async () => {
    const { store, root } = await fixture();
    const world = scope();
    for (const worldId of ["", profile, "global", "save-v1:bad:overworld"]) {
      expect(await store.observe({ ...world, worldId }, page([ore(1)]))).toBe(false);
    }
    for (const invalid of [
      { kind: "search_resources", text: "I saw diamonds" },
      {
        ...page([ore(1)]),
        status: "stale",
        coverage: { loadedColumnsAtStart: 1, scannedBlocks: 0, complete: false },
      },
      page([ore(1)], start + 1),
      page([ore(1)], start - 60_000),
      page([ore(30_000_001)]),
      page([ore(2.5)]),
      { ...page([ore(1)]), forged: true },
    ])
      expect(await store.observe(world, invalid as ResourceSearchPage)).toBe(false);
    expect(await store.nearby(world, origin)).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it("deduplicates observations and respects newer facts when replacing or invalidating a point", async () => {
    const { clock, store } = await fixture();
    const world = scope();
    const point = ore(3);
    const original = page([point]);
    await store.observe(world, original);
    await store.observe(world, original);
    expect(await store.nearby(world, origin)).toHaveLength(1);
    clock.now += 10;
    await store.observe(world, page([ore(3, "coal_ore")], clock.now));
    await store.observe(world, original);
    await store.invalidate(world, point.position, start);
    await store.reobserve(world, { name: "minecraft:coal_ore", position: point.position });
    expect(await store.nearby(world, origin)).toMatchObject([{ blockName: "coal_ore" }]);
    await store.reobserve(world, { name: "air", position: point.position });
    expect(await store.nearby(world, origin)).toEqual([]);
    await store.observe(world, original);
    expect(await store.nearby(world, origin)).toEqual([]);
    clock.now++;
    await store.observe(world, page([point], clock.now));
    expect(await store.invalidate(world, point.position)).toBe(true);
    expect(await store.nearby(world, origin)).toEqual([]);
  });

  it("rechecks a full batch with one disk read and at most one publication", async () => {
    const f = await fixture();
    const world = scope();
    const points = Array.from({ length: 32 }, (_, x) => ore(x));
    points[0] = { ...ore(0, "wheat"), properties: { age: 7 } };
    points[1] = { ...ore(1, "wheat"), properties: { age: 7 } };
    const original = page(points);
    await f.store.observe(world, original);
    f.clock.now += 20;
    await f.store.observe(world, page([ore(3, "coal_ore")], f.clock.now));
    let reads = 0;
    let writes = 0;
    const store = new ResourceLandmarkStore(f.path, {
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        openRead: async (path) => {
          reads++;
          return nodeAtomicJsonFileIo.openRead(path);
        },
        rename: async (from, to) => {
          writes++;
          return nodeAtomicJsonFileIo.rename(from, to);
        },
      },
    });
    const blocks = points.map(({ position }, index) => ({
      name: index < 2 ? "wheat" : index === 2 ? "minecraft:iron_ore" : "air",
      position,
      properties: index === 0 ? { age: "1" } : {},
    }));
    expect(await store.reobserveMany(world, [], start + 1)).toBe(true);
    expect(reads).toBe(0);
    expect(await store.reobserveMany(world, blocks, start + 1)).toBe(true);
    expect({ reads, writes }).toEqual({ reads: 1, writes: 1 });
    expect(await store.reobserveMany(world, blocks, start + 1)).toBe(true);
    expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
    await f.store.observe(world, original);
    expect(await f.store.nearby(world, origin)).toMatchObject([
      { position: { x: 1 }, blockName: "wheat" },
      { position: { x: 2 }, blockName: "iron_ore" },
      { position: { x: 3 }, blockName: "coal_ore" },
    ]);
  });

  it("discards the whole recheck if one block is malformed, time is invalid or the world changes", async () => {
    const f = await fixture();
    const world = scope();
    const points = [ore(1), ore(2)];
    await f.store.observe(world, page(points));
    const blocks = points.map(({ position }) => ({ name: "air", position, properties: {} }));
    const before = await readFile(f.path, "utf8");
    expect(
      await f.store.reobserveMany(
        world,
        [...blocks, { name: "air", position: { ...origin, x: 1.5 }, properties: {} }],
        start,
      ),
    ).toBe(false);
    expect(await f.store.reobserveMany(world, blocks, start + 1)).toBe(false);
    let current = true;
    const store = new ResourceLandmarkStore(f.path, {
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        openRead: async (path) => {
          current = false;
          return nodeAtomicJsonFileIo.openRead(path);
        },
      },
    });
    expect(await store.reobserveMany({ ...world, isCurrent: () => current }, blocks, start)).toBe(
      false,
    );
    expect(await readFile(f.path, "utf8")).toBe(before);
  });
  it("limits prompt size, recalculates nearest distance and expires hints even without further writes", async () => {
    const { store, clock } = await fixture();
    const world = scope();
    for (let batch = 0; batch < 5; batch++) {
      await store.observe(
        world,
        page(
          Array.from({ length: 32 }, (_, i) => ore(batch * 32 + i)),
          clock.now++,
        ),
      );
    }
    expect(await store.nearby(world, origin, { radius: 1 })).toEqual([]);
    const shifted = { ...origin, x: 155.25 };
    const hints = await store.nearby(world, shifted, { radius: 2, limit: 2 });
    expect(hints.map((hint) => hint.position.x)).toEqual([155, 156]);
    expect(hints[0]?.distance).toBe(0.25);
    expect(await store.nearby(world, { ...origin, x: Number.NaN })).toEqual([]);
    expect((await store.nearby(world, origin)).length).toBeLessThanOrEqual(6);
    clock.now += 7 * 24 * 60 * 60 * 1000;
    expect(await store.nearby(world, origin)).toEqual([]);
  });

  it("preserves only historical wheat maturity for selector matching and expires crops early", async () => {
    const { store, clock } = await fixture();
    const world = scope();
    await store.observe(
      world,
      page([
        { ...ore(1, "wheat"), properties: { age: 4 } },
        { ...ore(2, "wheat"), properties: { age: "7" } },
        ore(3, "iron_ore"),
      ]),
    );
    expect(
      await store.nearby(world, origin, { selector: { group: "mature_wheat" } }),
    ).toMatchObject([{ position: { x: 2 } }]);
    expect(await store.nearby(world, origin, { selector: { group: "wheat" } })).toHaveLength(2);
    clock.now += 24 * 60 * 60 * 1000;
    expect(await store.nearby(world, origin)).toMatchObject([{ blockName: "iron_ore" }]);
  });

  it("drops revoked results after reading and refuses publication if authority is lost during a write", async () => {
    const f = await fixture();
    let live = true;
    const world = { ...scope(), isCurrent: () => live };
    const io = {
      ...nodeAtomicJsonFileIo,
      openRead: async (path: string) => {
        const handle = await nodeAtomicJsonFileIo.openRead(path);
        live = false;
        return handle;
      },
    };
    await f.store.observe(world, page([ore(1)]));
    const reading = new ResourceLandmarkStore(f.path, { ...f.options, fileIo: io });
    expect(await reading.nearby(world, origin)).toEqual([]);
    expect(await f.store.clear(world)).toBe(false);
    live = true;
    const writing = new ResourceLandmarkStore(f.path, {
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async (path, flags) => {
          const handle = await nodeAtomicJsonFileIo.open(path, flags);
          live = false;
          return handle;
        },
      },
    });
    expect(await writing.observe(world, page([ore(2)]))).toBe(false);
    expect(await f.store.nearby(scope(), origin)).toMatchObject([{ position: { x: 1 } }]);
  });

  it("keeps corrupt data, disk failures and throwing authority checks out of the tool path", async () => {
    const f = await fixture();
    const world = scope();
    const broken = new ResourceLandmarkStore(f.path, {
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        rename: async () => {
          throw new Error("disk full");
        },
      },
    });
    expect(await broken.observe(world, page([ore(1)]))).toBe(false);
    await writeFile(f.path, "malformed data");
    expect(await f.store.nearby(world, origin)).toEqual([]);
    expect(await readFile(f.path, "utf8")).toBe("malformed data");
    const revoked = {
      ...world,
      isCurrent: () => {
        throw new Error("revoked");
      },
    };
    expect(await f.store.observe(revoked, page([ore(2)]))).toBe(false);
    expect(await f.store.nearby(revoked, origin)).toEqual([]);
  });

  it("reserves room for distinct resources when nearer blocks belong to one patch", async () => {
    const { store } = await fixture();
    const world = scope();
    await store.observe(
      world,
      page([
        ore(1, "water"),
        ore(2, "water"),
        ore(3, "water"),
        ore(4, "water"),
        ore(12, "furnace"),
        ore(13, "wheat"),
      ]),
    );
    const hints = await store.nearby(world, origin, { limit: 3 });
    expect(hints.map(({ blockName }) => blockName)).toEqual(["water", "furnace", "wheat"]);
  });

  it("cannot resurrect a cleared scope or harvested point from a delayed earlier page", async () => {
    const f = await fixture();
    const world = scope();
    f.clock.now += 10;
    await f.store.invalidate(world, ore(3).position);
    await f.store.observe(world, page([ore(3), ore(4)]));
    expect(await f.store.nearby(world, origin)).toMatchObject([{ position: { x: 4 } }]);
    await f.store.clear(world);
    const restarted = new ResourceLandmarkStore(f.path, f.options);
    await restarted.observe(world, page([ore(4)]));
    expect(await restarted.nearby(world, origin)).toEqual([]);
    f.clock.now++;
    await restarted.observe(world, page([ore(4)], f.clock.now));
    expect(await restarted.nearby(world, origin)).toMatchObject([{ position: { x: 4 } }]);
  });

  it("allows new observations to repair torn JSON without overwriting a future cache format", async () => {
    const f = await fixture();
    const world = scope();
    await writeFile(f.path, "{");
    expect(await f.store.nearby(world, origin)).toEqual([]);
    expect(await readFile(f.path, "utf8")).toBe("{");
    expect(await f.store.observe(world, page([ore(3)]))).toBe(true);
    expect(await f.store.nearby(world, origin)).toMatchObject([{ position: { x: 3 } }]);
    const future = JSON.stringify({ version: 2, records: [] });
    await writeFile(f.path, future);
    expect(await f.store.observe(world, page([ore(4)]))).toBe(false);
    expect(await readFile(f.path, "utf8")).toBe(future);
  });
});
