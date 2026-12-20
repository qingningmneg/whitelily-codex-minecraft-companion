import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(fixtures.splice(0));
});

async function setup() {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    intentResponses: [new Error("Codex app server exited")],
  });
  fixtures.push(h);
  const tp = vi.fn(async (_name: string, _signal: AbortSignal) => {});
  Object.assign(h.minecraft, { teleportToOwner: tp });
  await h.start();
  const chat = (message: string) =>
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message });
  await h.emitOwnerText("帮忙看看");
  await h.untilTurnSettled();
  expect(h.service.desktopRecoveryState()).toBe("failed");
  return { h, tp, chat };
}

describe("local owner operations while the model is unavailable", () => {
  it.each(["game", "desktop"])("recalls from %s without resuming the model", async (source) => {
    const { h, tp, chat } = await setup();
    const before = h.codex.turns.length;
    if (source === "game") chat("过来");
    else expect(h.service.submitOwnerMessage("!tp")).toBe(true);
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect([tp.mock.calls.length, h.codex.turns.length - before, h.mode.snapshot().paused]).toEqual(
      [1, 0, true],
    );
    expect(h.service.submitOwnerMessage("挖十个铁")).toBe(false);
    expect(h.service.submitOwnerMessage("!allow 1")).toBe(false);
  });
  it.each(["!tp", "附近有没有小麦"])(
    "explains delayed cleanup before %s without another action",
    async (message) => {
      const { h, tp, chat } = await setup();
      vi.spyOn(h.executor, "waitForIdle").mockRejectedValue(new Error("ACTION_CLEANUP_PENDING"));
      chat(message);
      h.fireMergeTimers();
      await h.untilTurnSettled();
      expect(h.minecraft.chatLog.at(-1)).toContain("上一个动作");
      expect(tp).not.toHaveBeenCalled();
    },
  );
  it("only reports a fresh loaded search in a model-only pause", async () => {
    const { h } = await setup();
    const searchResources = vi.fn(async () => ({
      status: "ready",
      candidates: [],
      coverage: { loadedColumnsAtStart: 1, scannedBlocks: 50, complete: true },
      nextCursor: null,
      observedAt: new Date().toISOString(),
    }));
    h.minecraft.resourceReader = {
      bindTurn: vi.fn(),
      assertSearchPage: vi.fn(),
      searchResources,
    } as unknown as ResourceReadPort;
    expect(h.service.submitOwnerMessage("附近有没有小麦")).toBe(true);
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(searchResources).toHaveBeenCalledOnce();
    expect(h.minecraft.chatLog.at(-1)).toContain("小麦");
    expect(h.mode.snapshot().paused).toBe(true);
  });
  it.each([
    "!stop",
    "!pause",
    "world_changed",
    "owner_offline",
    "action_unavailable",
    "disconnected",
  ])("does not survive %s", async (reason) => {
    const { h, tp, chat } = await setup();
    chat("回来");
    if (reason === "world_changed" || reason === "disconnected") h.minecraft.emit({ kind: reason });
    else if (reason === "owner_offline") h.minecraft.emit({ kind: reason, username: "TestOwner" });
    else if (reason === "action_unavailable") h.service.actionCapabilityLost();
    else chat(reason);
    h.fireMergeTimers();
    expect(h.service.submitOwnerMessage("!tp")).toBe(false);
    chat("回来");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(tp).not.toHaveBeenCalled();
  });
  it("rejects a merged negation and a guest", async () => {
    const { h, tp, chat } = await setup();
    h.minecraft.emit({ kind: "chat", username: "Guest", message: "过来" });
    chat("过来");
    chat("别传送");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(tp).not.toHaveBeenCalled();
  });
  it("does not suspend an owner task for a read-only interruption", async () => {
    const h = await createCompanionHarness({
      compatibilityVerified: true,
      safetyPresetAllows: true,
    });
    fixtures.push(h);
    await h.start();
    const task = h.taskController.start({
      goal: "走过去",
      expectedActions: ["move_to"],
      limits: {
        maxToolCalls: 8,
        maxBlockChanges: 0,
        maxHorizontalTravel: 20,
        maxDurationMs: 60000,
        maxDangerousOperations: 0,
      },
      stopCondition: "到达",
    });
    h.service.submitOwnerMessage("!find wheat");
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toMatch(/任务|忙/));
    expect(h.codex.turns).toHaveLength(0);
    expect(h.taskController.isLeaseLive(task.lease)).toBe(true);
  });
});
