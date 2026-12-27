import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseLocalResourceSearch,
  searchLoadedResource,
  type LocalResourceSearch,
} from "../../src/companion/localResourceSearch.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type {
  ResourceReadPort,
  ResourceSearchPage,
  ResourceCandidate,
} from "../../src/resources/resourceTypes.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";

const original =
  "请用物资搜索查一下已加载区块里附近32格有没有小麦，找到一株就停。不要移动或采收，只说是否找到，不报坐标。";
const request: LocalResourceSearch = { group: "wheat", radius: 32 };
const candidate: ResourceCandidate = {
  candidateId: "local-private-candidate",
  blockName: "wheat",
  properties: { age: 7 },
  position: { x: 11, y: 65, z: 7 },
  distance: 15,
  exposed: "unknown",
};

function page(nextCursor: string | null = null, found = false): ResourceSearchPage {
  return {
    status: nextCursor === null ? "ready" : "partial",
    nextCursor,
    observedAt: new Date().toISOString(),
    candidates: found ? [candidate] : [],
    coverage: { loadedColumnsAtStart: 4, scannedBlocks: 1024, complete: nextCursor === null },
  };
}

function makeReader() {
  const fixture = loadedResourceFixture();
  const query = new LoadedResourceQuery(fixture.source);
  const controller = new AbortController();
  const onPage = vi.fn<(value: ResourceSearchPage) => void>();
  const reader = {
    bindTurn: vi.fn((_lease: string) => query.invalidate()),
    searchResources: vi.fn(query.searchResources.bind(query)),
    assertSearchPage: vi.fn(query.assertSearchPage.bind(query)),
    inspectCandidate: vi.fn(query.inspectCandidate.bind(query)),
    assessResources: vi.fn(),
    recipes: vi.fn(),
    craftingPlan: vi.fn(),
    inventory: vi.fn(),
    close: vi.fn(),
    invalidate: vi.fn(),
  } satisfies ResourceReadPort;
  const run = (input = request) => searchLoadedResource(input, reader, controller.signal, onPage);
  return { fixture, reader, controller, onPage, run };
}
function simulatedReader() {
  vi.useFakeTimers();
  const h = makeReader();
  h.reader.assertSearchPage.mockImplementation(() => {});
  h.reader.inspectCandidate.mockResolvedValue(candidate);
  return h;
}
afterEach(() => vi.useRealTimers());

describe("local loaded resource existence grammar", () => {
  it.each([
    [original, "wheat", 32],
    ["附近有没有小麦", "wheat", 32],
    ["白百合，请问周围 64 格内有成熟的小麦吗？", "mature_wheat", 64],
    ["已加载的区块里有没有铁矿石，不要移动。", "iron_ore", 32],
    ["这边有煤矿吗？", "coal_ore", 32],
    ["!find wheat", "wheat", 32],
    ["!find mature_wheat 1", "mature_wheat", 1],
    ["!find iron_ore 1024", "iron_ore", 1024],
    ["!find coal_ore 32", "coal_ore", 32],
  ])("recognizes the full read-only question %s", (text, group, radius) => {
    expect(parseLocalResourceSearch(String(text))).toEqual({ group, radius });
  });
  it.each([
    "附近有没有小麦，找到后采收",
    "附近有没有小麦，不要移动，然后挖掉",
    "附近有没有小麦？只说是否找到，顺便给我坐标。",
    "附近有没有小麦或者煤矿",
    "去附近看看有没有小麦",
    "附近有没有小麦？有就过来",
    "不要查附近有没有小麦",
    "附近有没有鱼",
    "附近有没有钻石剑",
    "你背包里有没有小麦",
    "附近有没有小麦种子",
    "!find wheat 0",
    "!find wheat 1025",
    "!find wheat 3.5",
    "!find wheat -1",
    "!find wheat 32 break",
    "!find __proto__",
    "!find wheat\n!stop",
    "附近3 2格有没有小麦",
    "!find wheat 32; /op someone",
    "附近有没有小麦，".repeat(100),
  ])("leaves unsafe, compound or ambiguous text to ordinary routing: %s", (text) => {
    expect(parseLocalResourceSearch(text)).toBeNull();
  });
});

describe("local loaded resource search", () => {
  it("uses real loaded columns, follows the cursor, verifies the original page and stops on one hit", async () => {
    const { reader, fixture, onPage, run } = makeReader();
    fixture.columns[0]!.height = 384;
    fixture.columns.push({ x: 1, z: 0, minY: 0, height: 384, identity: {} });
    fixture.put({ x: 16, y: 0, z: 0 }, "wheat", { age: 3 });
    expect(await run(parseLocalResourceSearch(original)!)).toBe("找到小麦了。");
    expect(reader.bindTurn).toHaveBeenCalledTimes(1);
    expect(reader.searchResources).toHaveBeenCalledTimes(2);
    const first = onPage.mock.calls[0]![0],
      hit = onPage.mock.calls[1]![0];
    expect(first.status).toBe("partial");
    expect(hit.candidates).toHaveLength(1);
    expect(reader.searchResources.mock.calls.map(([input]) => input)).toEqual(
      [null, first.nextCursor].map((cursor) => ({
        selector: { group: "wheat" },
        scope: "loaded",
        radius: 32,
        maxResults: 1,
        cursor,
      })),
    );
    expect(reader.assertSearchPage.mock.calls.some(([raw]) => raw === hit)).toBe(true);
    expect(reader.inspectCandidate).toHaveBeenCalledTimes(1);
    expect(reader.inventory).not.toHaveBeenCalled();
    expect(reader.assessResources).not.toHaveBeenCalled();
    expect(reader.close).not.toHaveBeenCalled();
  });

  it("distinguishes mature wheat, loaded-only misses and a fresh independent turn", async () => {
    const { fixture, reader, run } = makeReader();
    fixture.put({ x: 0, y: 0, z: 0 }, "wheat", { age: 3 });
    const mature = { group: "mature_wheat", radius: 10 } as const;
    expect(await run(mature)).toBe("附近已加载的区块里没找到成熟小麦。");
    fixture.put({ x: 0, y: 0, z: 0 }, "wheat", { age: "7" });
    expect(await run(mature)).toBe("找到成熟小麦了。");
    expect(reader.bindTurn.mock.calls[0]![0]).not.toEqual(reader.bindTurn.mock.calls[1]![0]);
    fixture.columns.splice(0);
    expect(await run(mature)).toContain("不能确定");
  });
  it("caps work at eight partial pages without claiming absence", async () => {
    const { reader, run, onPage } = simulatedReader();
    let index = 0;
    reader.searchResources.mockImplementation(async () => page("partial-" + ++index));
    expect(await run()).toBe("还没查完，暂时不能确定有没有小麦。");
    expect(reader.searchResources).toHaveBeenCalledTimes(8);
    expect(onPage).toHaveBeenCalledTimes(8);
  });
  it.each(["cursor", "shape", "stale", "future", "columns", "time", "empty", "old-page"])(
    "rejects a broken page chain (%s) without a false negative",
    async (issue) => {
      const { reader, run, onPage } = simulatedReader();
      const first = page("cursor");
      const next = page(issue === "cursor" ? "cursor" : null);
      if (issue === "shape") next.nextCursor = "unexpected";
      if (issue === "stale") {
        next.status = "stale";
        next.coverage.complete = false;
      }
      if (issue === "columns") next.coverage.loadedColumnsAtStart++;
      if (issue === "empty") next.coverage.scannedBlocks = 0;
      if (issue === "time" || issue === "future")
        next.observedAt = new Date(Date.now() + (issue === "time" ? -1000 : 1000)).toISOString();
      if (issue === "old-page") {
        let checks = 0;
        reader.assertSearchPage.mockImplementation((raw) => {
          if (raw === first && ++checks > 1) throw new Error("private stale reason");
        });
      }
      reader.searchResources.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
      expect(await run()).toBe("现在还不能确定附近有没有小麦。");
      expect(onPage.mock.calls[0]![0]).toBe(first);
      if (issue !== "old-page") expect(onPage).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["wrong block", "too far", "changed", "unripe", "duplicate", "invalidated"])(
    "never publishes a stale or out-of-scope candidate (%s)",
    async (issue) => {
      const { reader, run, onPage } = simulatedReader();
      const result = page(null, true);
      if (issue === "wrong block") result.candidates = [{ ...candidate, blockName: "coal_ore" }];
      if (issue === "too far") result.candidates = [{ ...candidate, distance: 33 }];
      if (issue === "changed")
        reader.inspectCandidate.mockResolvedValue({ ...candidate, distance: 1 });
      if (issue === "unripe") result.candidates = [{ ...candidate, properties: { age: 6 } }];
      if (issue === "duplicate") result.candidates = [candidate, candidate];
      if (issue === "invalidated")
        reader.assertSearchPage.mockImplementation(() => {
          throw new Error("private coordinates 11 65 7");
        });
      reader.searchResources.mockResolvedValue(result);
      expect(await run({ group: "mature_wheat", radius: 32 })).toBe(
        "现在还不能确定附近有没有成熟小麦。",
      );
      expect(onPage).not.toHaveBeenCalled();
    },
  );

  it.each(["abort", "timeout"])(
    "bounds an uncooperative reader on %s and suppresses late results",
    async (cause) => {
      const { reader, run, onPage, controller } = simulatedReader();
      let release!: (value: ResourceSearchPage) => void;
      reader.searchResources.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const pending = run();
      if (cause === "abort") {
        controller.abort(new Error("interrupted"));
        await expect(pending).rejects.toThrow("interrupted");
      } else {
        await vi.advanceTimersByTimeAsync(5000);
        await expect(pending).resolves.toContain("不能确定");
      }
      expect(reader.searchResources.mock.calls[0]![1].aborted).toBe(true);
      release(page(null, true));
      await vi.advanceTimersByTimeAsync(0);
      expect(onPage).not.toHaveBeenCalled();
      expect(reader.inspectCandidate).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("rejects invalid requests and prior cancellation before touching the live reader", async () => {
    const { reader, controller, run } = makeReader();
    expect(await run({ ...request, radius: 0 })).toContain("不明确");
    controller.abort();
    await expect(run()).rejects.toMatchObject({ name: "AbortError" });
    expect(reader.bindTurn).not.toHaveBeenCalled();
  });
});
