import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResourceReadPort, ResourceSearchPage } from "../../src/resources/resourceTypes.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { landmarkSelector } from "../../src/companion/landmarkSelector.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(fixtures.splice(0));
});

async function setup(deferredTurns: number[] = []) {
  const observe = vi.fn();
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    deferredTurns,
    resourceLandmarks: { observe, nearby: async () => [], clear: async () => true },
  });
  fixtures.push(h);
  const candidate = {
    candidateId: "candidate-1",
    blockName: "wheat",
    position: { x: 3, y: 64, z: -2 },
    properties: { age: 7 },
    distance: 4,
    exposed: "yes" as const,
  };
  const page = (): ResourceSearchPage => ({
    status: "ready",
    candidates: [candidate],
    coverage: { loadedColumnsAtStart: 3, scannedBlocks: 100, complete: true },
    nextCursor: null,
    observedAt: new Date().toISOString(),
  });
  const search = vi.fn(async (_: unknown, _signal: AbortSignal) => page());
  h.minecraft.ownerOnline = true;
  h.minecraft.resourceReader = {
    bindTurn: vi.fn(),
    searchResources: search,
    assertSearchPage: vi.fn(),
    inspectCandidate: async () => candidate,
  } as unknown as ResourceReadPort;
  await h.start();
  return { h, observe, search, page };
}

describe("local resource search integration", () => {
  it("answers a read-only owner request and records genuine observations without a model turn or physical task", async () => {
    const { h, observe, search } = await setup();
    h.minecraft.emit({ kind: "chat", username: "Visitor", message: "!find wheat" });
    expect(h.pendingMergeTimers()).toBe(0);
    expect(
      h.service.submitOwnerMessage(
        "请用物资搜索查一下已加载区块里附近32格有没有小麦，找到一株就停。不要移动或采收，只说是否找到，不报坐标。",
      ),
    ).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("找到小麦"));
    expect(search).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(
      expect.objectContaining({ status: "ready" }),
      h.service.resourceWorldGeneration(),
    );
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
    expect(h.minecraft.chatLog.at(-1)).not.toMatch(/\d/u);
    expect(h.service.recentTranscript().at(-1)?.text).toBe(h.minecraft.chatLog.at(-1));
  });
  it("takes priority over an autonomous turn that is waiting for the provider", async () => {
    const { h, search } = await setup([0]);
    await h.ownerSays("!mode autonomous");
    const background = h.service.requestAutonomousTurn("autonomous_idle");
    await h.untilCodexTurns(1);
    const old = h.taskController.current()!;
    expect(old).toBeTruthy();
    expect(h.service.submitOwnerMessage("附近有没有小麦")).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    await background;
    expect(h.taskController.isLeaseLive(old.lease)).toBe(false);
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.minecraft.chatLog.at(-1)).toContain("找到小麦");
  });
  it("aborts an active search and never stores a late page across worlds", async () => {
    const { h, observe, search, page } = await setup();
    let release!: () => void;
    search.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return page();
    });
    h.service.submitOwnerMessage("!find wheat");
    h.fireMergeTimers();
    await vi.waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    h.minecraft.emit({ kind: "world_changed" });
    expect(search.mock.calls[0]?.[1].aborted).toBe(true);
    release();
    await vi.waitFor(() => expect(h.service.isBusyForAutonomy()).toBe(false));
    expect(observe).not.toHaveBeenCalled();
    expect(h.minecraft.chatLog.join("")).not.toContain("小麦");
  });
  it("prefers goal-specific hints and uses the general list for an unknown goal", () => {
    expect(landmarkSelector("找到一个矿洞", "minecraft:raw_iron")).toEqual({ group: "iron_ore" });
    expect(landmarkSelector("收割麦田")).toEqual({ group: "wheat" });
    expect(landmarkSelector("找煤炭")).toEqual({ group: "coal_ore" });
    expect(landmarkSelector("找钻石")).toEqual({ names: ["diamond_ore", "deepslate_diamond_ore"] });
    expect(landmarkSelector("木板", "spruce_planks")).toEqual({ names: ["spruce_log"] });
    expect(landmarkSelector("随便看看")).toBeUndefined();
  });
});
