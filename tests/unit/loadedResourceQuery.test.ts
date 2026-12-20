import { describe, expect, it } from "vitest";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { SearchResourcesInput } from "../../src/resources/resourceTypes.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";

const input: SearchResourcesInput = {
  selector: { group: "iron_ore" },
  scope: "loaded",
  radius: null,
  maxResults: 32,
  cursor: null,
};
const signal = () => new AbortController().signal;

describe("loaded resource scan", () => {
  it("does not revalidate every captured column for every block", async () => {
    const f = loadedResourceFixture();
    f.columns.splice(
      0,
      1,
      ...Array.from({ length: 20 }, (_, x) => ({ x, z: 0, minY: 0, height: 384, identity: {} })),
    );
    let columnChecks = 0;
    const original = f.source.isColumnCurrent;
    f.source.isColumnCurrent = (column) => {
      columnChecks++;
      return original(column);
    };
    const page = await new LoadedResourceQuery(f.source, { now: () => 0 }).searchResources(
      input,
      signal(),
    );
    expect(page.coverage.scannedBlocks).toBe(65536);
    expect(columnChecks).toBeLessThanOrEqual(66000);
  });
  it("uses the injected observation timestamp", async () => {
    const f = loadedResourceFixture();
    const page = await new LoadedResourceQuery(f.source, { now: () => 0 }).searchResources(
      input,
      signal(),
    );
    expect(page.observedAt).toBe("1970-01-01T00:00:00.000Z");
  });
  it("finds loaded resources beyond 64 including underground, never reads an unloaded column", async () => {
    const f = loadedResourceFixture();
    f.columns.splice(0, 1, { x: 5, z: -1, minY: -2, height: 2, identity: {} });
    f.put({ x: 80, y: -1, z: -16 });
    f.put({ x: 160, y: -1, z: 0 });
    const page = await new LoadedResourceQuery(f.source).searchResources(input, signal());
    expect(page.status).toBe("ready");
    expect(page.candidates.map((c) => c.position)).toEqual([{ x: 80, y: -1, z: -16 }]);
    expect(page.coverage.scannedBlocks).toBe(512);
    expect(f.reads()).toBe(512);
  });
  it("returns partial empty after 65536 scanned blocks and continues", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    const q = new LoadedResourceQuery(f.source);
    const first = await q.searchResources(input, signal());
    expect(first).toMatchObject({
      status: "partial",
      candidates: [],
      coverage: { scannedBlocks: 65536, complete: false },
    });
    expect(first.nextCursor).not.toBeNull();
    let page = first;
    while (page.nextCursor)
      page = await q.searchResources({ ...input, cursor: page.nextCursor }, signal());
    expect(page.status).toBe("ready");
    expect(f.reads()).toBe(204800);
  });
  it("invalidates references and cursors after relevant changes or unloading", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    f.put({ x: 0, y: 0, z: 0 });
    const q = new LoadedResourceQuery(f.source);
    const page = await q.searchResources({ ...input, maxResults: 1 }, signal());
    q.invalidate();
    expect(
      await q.searchResources({ ...input, maxResults: 1, cursor: page.nextCursor }, signal()),
    ).toMatchObject({ status: "stale", candidates: [] });
    await expect(q.inspectCandidate(page.candidates[0]!.candidateId, signal())).rejects.toThrow(
      "RESOURCE_REFERENCE_STALE",
    );
    const second = await q.searchResources({ ...input, maxResults: 1 }, signal());
    f.columns.length = 0;
    expect(
      await q.searchResources({ ...input, maxResults: 1, cursor: second.nextCursor }, signal()),
    ).toMatchObject({ status: "stale" });
  });
  it("rejects cross-query cursor use and replay of an already continued page", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    const q = new LoadedResourceQuery(f.source);
    const first = await q.searchResources(input, signal());
    await expect(
      q.searchResources(
        { ...input, selector: { group: "coal_ore" }, cursor: first.nextCursor },
        signal(),
      ),
    ).rejects.toThrow("RESOURCE_CURSOR_QUERY_MISMATCH");
    await q.searchResources({ ...input, cursor: first.nextCursor }, signal());
    expect(await q.searchResources({ ...input, cursor: first.nextCursor }, signal())).toMatchObject(
      { status: "stale" },
    );
  });
  it("expires at 60 seconds without sliding the deadline on continuation", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    let now = 0;
    const q = new LoadedResourceQuery(f.source, { now: () => now });
    const first = await q.searchResources(input, signal());
    now = 59000;
    const second = await q.searchResources({ ...input, cursor: first.nextCursor }, signal());
    now = 60000;
    expect(
      await q.searchResources({ ...input, cursor: second.nextCursor }, signal()),
    ).toMatchObject({ status: "stale" });
  });
  it("excludes newly loaded columns until a fresh query", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    const q = new LoadedResourceQuery(f.source);
    let page = await q.searchResources(input, signal());
    f.columns.push({ x: 5, z: 0, minY: 0, height: 2, identity: {} });
    f.put({ x: 80, y: 0, z: 0 });
    while (page.nextCursor)
      page = await q.searchResources({ ...input, cursor: page.nextCursor }, signal());
    expect(page.candidates).toEqual([]);
    expect(page.coverage.loadedColumnsAtStart).toBe(1);
    let fresh = await q.searchResources(input, signal());
    const candidates = [...fresh.candidates];
    while (fresh.nextCursor) {
      fresh = await q.searchResources({ ...input, cursor: fresh.nextCursor }, signal());
      candidates.push(...fresh.candidates);
    }
    expect(candidates).toHaveLength(1);
  });
  it("yields and releases the cancelled query, without releasing unrelated references", async () => {
    const f = loadedResourceFixture();
    f.columns[0]!.height = 800;
    const controller = new AbortController();
    let yields = 0;
    const q = new LoadedResourceQuery(f.source, {
      yieldControl: async () => {
        yields++;
        controller.abort();
      },
    });
    await expect(q.searchResources(input, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(yields).toBe(1);
    expect(f.reads()).toBe(4096);
    f.columns[0]!.height = 2;
    expect((await q.searchResources(input, signal())).status).toBe("ready");
  });
  it("filters maturity using observed age and enforces query/reference capacity", async () => {
    const f = loadedResourceFixture();
    f.put({ x: 0, y: 0, z: 0 }, "wheat", { age: 3 });
    f.put({ x: 0, y: 0, z: 1 }, "wheat", { age: 7 });
    const q = new LoadedResourceQuery(f.source);
    expect(
      (await q.searchResources({ ...input, selector: { group: "mature_wheat" } }, signal()))
        .candidates,
    ).toHaveLength(1);
    for (let i = 0; i < 3; i++) await q.searchResources(input, signal());
    await expect(q.searchResources(input, signal())).rejects.toThrow("QUERY_CAPACITY");
  });
  it("bounds wall time, and rejects stale or closed sessions", async () => {
    const f = loadedResourceFixture();
    let now = 0;
    const q = new LoadedResourceQuery(f.source, { now: () => (now += 500) });
    const page = await q.searchResources(input, signal());
    expect(page.status).toBe("partial");
    expect(page.coverage.scannedBlocks).toBeLessThan(512);
    f.disconnect();
    expect((await q.searchResources(input, signal())).status).toBe("stale");
    q.close();
    await expect(q.searchResources(input, signal())).rejects.toThrow("RESOURCE_QUERY_UNAVAILABLE");
  });
});
