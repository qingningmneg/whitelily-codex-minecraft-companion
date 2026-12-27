import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCompanionHarness,
  outcome,
  teardownCompanionHarnesses,
} from "../support/companionHarness.js";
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

describe("owner recovery hints in Minecraft", () => {
  it.each(["required", "failed"] as const)(
    "explains %s recovery without disclosing or replaying owner messages",
    async (state) => {
      const h = await createCompanionHarness({
        persistedState: {
          lastMode: "friend",
          paused: true,
          unfinishedTaskSummary: '{"goal":"private fixture"}',
        },
        executionResponses: state === "failed" ? ["invalid", "invalid", outcome()] : [outcome()],
      });
      fixtures.push(h);
      await h.start();
      if (state === "failed") {
        const prior = h.minecraft.chatLog.length;
        expect(h.service.requestDesktopRecovery()).toBe(true);
        h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "恢复好了吗" });
        expect(h.minecraft.chatLog).toHaveLength(prior);
        await vi.waitFor(() => expect(h.service.desktopRecoveryState()).toBe("failed"));
      }
      expect(h.service.desktopRecoveryState()).toBe(state);
      const turns = h.codex.turns.length;
      const chats = h.minecraft.chatLog.length;
      const calls = h.minecraft.calls.length;
      const message = "帮我挖三块铁矿石";
      const tell = (username: string) => h.minecraft.emit({ kind: "chat", username, message });
      tell("Guest");
      expect(h.service.submitOwnerMessage(message)).toBe(false);
      expect(h.minecraft.chatLog).toHaveLength(chats);
      tell("TestOwner");
      await h.untilTurnSettled();
      expect(h.minecraft.chatLog).toHaveLength(chats + 1);
      const hint = h.minecraft.chatLog.at(-1)!;
      expect(hint).toContain("!resume");
      expect(hint).toContain("恢复对话");
      expect(hint).toContain(state === "failed" ? "恢复失败" : "未完成");
      expect(hint).not.toContain(message);
      expect(hint).not.toContain("private fixture");
      expect(h.service.desktopRecoveryState()).toBe(state);
      expect(h.mode.snapshot().paused).toBe(true);
      expect(h.codex.turns).toHaveLength(turns);
      expect(h.minecraft.calls).toHaveLength(calls);
      expect(h.pendingMergeTimers()).toBe(0);
      await h.ownerSays("!resume");
      await h.untilChat("已恢复。");
      await h.untilTurnSettled();
      expect(h.mode.snapshot().paused).toBe(false);
      expect(h.codex.turnsFor("intent")).toEqual([]);
      expect(h.taskAuditEvents).toEqual([]);
      expect(h.minecraft.calls.some((call) => call.method === "digBlock")).toBe(false);
    },
  );

  it("limits model outage reminders to one every 20 seconds, including simultaneous chat", async () => {
    const { h, chat, tp } = await setup();
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      const count = h.minecraft.chatLog.length;
      const turns = h.codex.turns.length;
      chat("你还在吗");
      chat("帮我挖矿");
      clock.mockReturnValue(start + 19_999);
      chat("在吗");
      expect(h.minecraft.chatLog).toHaveLength(count + 1);
      clock.mockReturnValue(start + 20_000);
      chat("怎么不说话");
      expect(h.minecraft.chatLog).toHaveLength(count + 2);
      expect(h.minecraft.chatLog.at(-1)).toMatch(/模型.*!resume/u);
      expect(h.codex.turns).toHaveLength(turns);
      expect(tp).not.toHaveBeenCalled();
      expect(h.mode.snapshot().paused).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["!stop", "!pause", "world_changed"])("stays silent after %s", async (event) => {
    const { h, chat } = await setup();
    if (event === "world_changed") h.minecraft.emit({ kind: event });
    else await h.ownerSays(event);
    const count = h.minecraft.chatLog.length;
    chat("你在吗");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(h.minecraft.chatLog).toHaveLength(count);
    expect(h.mode.snapshot().paused).toBe(true);
  });
});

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
