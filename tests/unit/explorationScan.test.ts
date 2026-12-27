import { describe, expect, it, vi } from "vitest";
import { scanHere } from "../../src/resources/explorationScan.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { ResourceReadPort, ResourceSearchPage } from "../../src/resources/resourceTypes.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";
function setup() {
  const f = loadedResourceFixture();
  const query = new LoadedResourceQuery(f.source);
  const reader = {
    searchResources: vi.fn(query.searchResources.bind(query)),
    assertSearchPage: vi.fn(query.assertSearchPage.bind(query)),
    capturedColumns: (raw: ResourceSearchPage) => query.capturedColumns(raw),
    inspectCandidate: vi.fn(query.inspectCandidate.bind(query)),
    invalidate: vi.fn(),
    close: vi.fn(),
    recipes: vi.fn(),
    inventory: vi.fn(),
    craftingPlan: vi.fn(),
    bindTurn: vi.fn(),
    assessResources: vi.fn(),
  } satisfies ResourceReadPort;
  const controller = new AbortController();
  const publish = vi.fn();
  const admit = vi.fn(() => true);
  const run = () => scanHere(reader, { group: "iron_ore" }, controller.signal, admit, publish);
  return { f, query, reader, controller, publish, admit, run };
}
describe("bounded exploration scan", () => {
  it("requires the original live page for its private column keys", async () => {
    const { reader, f } = setup();
    const page = await reader.searchResources(
      { cursor: null, selector: { group: "iron_ore" }, scope: "loaded", radius: 7, maxResults: 8 },
      new AbortController().signal,
    );
    expect(reader.capturedColumns(page)).toEqual(["0,0"]);
    expect(() => reader.capturedColumns(structuredClone(page))).toThrow();
    f.columns[0]!.identity = {};
    expect(() => reader.capturedColumns(page)).toThrow();
  });
  it("continues within the remaining candidate allowance and does not borrow newly loaded columns", async () => {
    const { f, reader, run, publish } = setup();
    f.columns[0]!.height = 384;
    f.columns.push({ x: -1, z: 0, height: 2, minY: 0, identity: {} });
    f.put({ x: 1, y: 0, z: 0 });
    f.put({ x: -1, y: 0, z: 0 });
    publish.mockImplementationOnce(() =>
      f.columns.push({ x: 0, z: -1, height: 2, minY: 0, identity: {} }),
    );
    const result = await run();
    expect(result).toMatchObject({ state: "found", complete: true, columns: ["0,0", "-1,0"] });
    expect(result.candidates).toHaveLength(2);
    expect(reader.searchResources.mock.calls.map(([input]) => input.maxResults)).toEqual([8, 7]);
    expect((await run()).columns).toContain("0,-1");
  });
  it("does not infer absence from eight partial pages", async () => {
    const { f, run, admit } = setup();
    f.columns[0]!.height = 4096;
    expect(await run()).toMatchObject({ state: "partial", complete: false });
    expect(admit).toHaveBeenCalledTimes(8);
  });
  it("does not return a complete miss if the original page is revoked", async () => {
    const { f, reader, run } = setup();
    f.columns[0]!.height = 384;
    const validate = reader.assertSearchPage.getMockImplementation()!;
    reader.assertSearchPage.mockImplementation((p) => {
      if (p.status === "ready") f.disconnect();
      validate(p);
    });
    expect((await run()).state).toBe("unknown");
  });
  it("confirms a loaded miss and never interprets an empty column set as complete", async () => {
    const { f, run } = setup();
    expect(await run()).toMatchObject({ state: "empty_loaded", complete: true, candidates: [] });
    f.columns.length = 0;
    expect((await run()).state).toBe("unknown");
  });
  it("rejects a repeated cursor before publishing the bad page", async () => {
    const { f, reader, publish, run } = setup();
    f.columns[0]!.height = 4096;
    const original = reader.searchResources.getMockImplementation()!;
    reader.searchResources.mockImplementation(async (input, signal) => {
      const p = await original(input, signal);
      if (input.cursor) return Object.assign(p, { nextCursor: input.cursor });
      return p;
    });
    expect((await run()).state).toBe("unknown");
    expect(publish).toHaveBeenCalledTimes(1);
  });
  it("does not publish a changed candidate or continue after cancellation", async () => {
    const { reader, f, publish, run, controller } = setup();
    f.put({ x: 0, y: 0, z: 0 });
    reader.inspectCandidate.mockResolvedValueOnce(null);
    expect((await run()).state).toBe("unknown");
    expect(publish).not.toHaveBeenCalled();
    reader.searchResources.mockImplementationOnce(async () => new Promise<never>(() => {}));
    const op = run();
    controller.abort();
    await expect(op).rejects.toMatchObject({ name: "AbortError" });
    expect(publish).not.toHaveBeenCalled();
  });
  it("stops on denied page budget and after a stalled reader's deadline", async () => {
    const { run, admit, reader, publish } = setup();
    admit.mockReturnValueOnce(false);
    expect((await run()).state).toBe("partial");
    expect(reader.searchResources).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      reader.searchResources.mockImplementationOnce(async () => new Promise<never>(() => {}));
      const pending = run();
      await vi.advanceTimersByTimeAsync(5001);
      expect((await pending).state).toBe("partial");
      expect(publish).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
