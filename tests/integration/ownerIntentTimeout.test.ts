import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await teardownCompanionHarnesses(fixtures.splice(0));
});
const start = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  memoryCandidates: [],
  task: {
    goal: "检查环境并等待下一步",
    allowedActions: ["get_state", "wait", "move_to", "follow_owner", "ask_owner"],
    requestedLimits: { maxDurationMs: 600000 },
  },
});
const chat = (reply: string) => JSON.stringify({ kind: "chat", reply, memoryCandidates: [] });
async function setup(repair = false) {
  const h = await createCompanionHarness({
    deferredTurns: [0],
    deferredIntentTurns: [repair ? 2 : 1],
    activeMinecraftWait: true,
    intentResponses: repair ? [start, "invalid"] : [start],
  });
  fixtures.push(h);
  await h.start();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await h.emitOwnerText("帮我检查一下环境");
  await h.untilCodexTurns(1);
  const task = h.taskController.current()!;
  function enqueue() {
    h.actionQueue.enqueue({
      taskLease: task.lease,
      worldGeneration: 0,
      action: { kind: "move_to", position: { x: 2, y: 64, z: 1 } },
      summary: "移动测试",
      trustedObservationKey: "first",
    });
  }
  return { h, task, enqueue };
}
describe("pending owner intent deadlines", () => {
  it.each([false, true])(
    "retires the suspended task on a real timeout, including late queued moves (repair %s)",
    async (repair) => {
      const { h, task, enqueue } = await setup(repair);
      h.actionQueue.enqueue({
        taskLease: task.lease,
        worldGeneration: 0,
        action: { kind: "wait", milliseconds: 10000 },
        summary: "等待",
        trustedObservationKey: "wait",
      });
      await h.untilActiveWaitStarted();
      await h.emitOwnerText("我改主意了，私有提示内容");
      expect(h.actionQueue.snapshot().items[0]).toMatchObject({
        status: "suspended",
        reason: "owner_message",
      });
      enqueue();
      expect(h.actionQueue.snapshot().items[1]?.status).toBe("waiting");
      await vi.advanceTimersByTimeAsync(19999);
      expect(h.taskTerminalReasons).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.taskTerminalReasons).toEqual(["timeout"]);
      await h.untilTurnSettled();
      expect(h.actionQueue.snapshot().items.map((a) => [a.status, a.reason])).toEqual([
        ["cancelled", "timeout"],
        ["cancelled", "timeout"],
      ]);
      expect(h.budget.snapshot().active).toBe(false);
      const expiredTool = await h.executeRawTool("minecraft_get_state", {
        turnLease: h.budgetLeases[0],
      });
      expect(expiredTool.isError).toBe(true);
      expect(h.taskController.current()).toBeNull();
      expect(h.mode.snapshot()).toMatchObject({ paused: false, taskId: null });
      expect(h.codex.interruptions).toHaveLength(2);
      expect(h.minecraft.chatLog.filter((t) => t.includes("超时"))).toHaveLength(1);
      expect(h.minecraft.chatLog.at(-1)).toMatch(/已停止.*重发/);
      expect(JSON.stringify([h.minecraft.chatLog, h.diagnostics, h.errors])).not.toContain(
        "私有提示内容",
      );
      h.codex.releaseTurnResultFor("intent", repair ? 2 : 1, chat("过期意图"));
      h.codex.releaseTurnResult(
        0,
        JSON.stringify({ reply: "过期回复", status: "active", memoryCandidates: [] }),
      );
      h.codex.queueResponseForThread("intent", chat("可以继续聊天。"));
      await h.ownerSays("你还在吗");
      expect(h.minecraft.chatLog.at(-1)).toBe("可以继续聊天。");
      expect(h.minecraft.chatLog.join("")).not.toContain("过期");
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
    },
  );
  it.each(["task", "message"])(
    "suppresses the old notice when a new %s arrives during terminal cleanup",
    async (next) => {
      const { h, task } = await setup();
      await h.emitOwnerText("看看另一边行吗");
      const stop = h.taskController.stop.bind(h.taskController);
      vi.spyOn(h.taskController, "stop").mockImplementationOnce((reason) => {
        stop(reason);
        if (next === "task") h.taskController.start(task.disclosure, task.disclosure.limits);
        else h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "改看右边吧" });
      });
      await vi.advanceTimersByTimeAsync(20000);
      expect(h.taskTerminalReasons).toEqual(["timeout"]);
      if (next === "task") {
        expect(h.taskController.current()).not.toBeNull();
        expect(h.taskController.current()?.lease).not.toEqual(task.lease);
      } else expect(h.pendingMergeTimers()).toBe(1);
      expect(h.minecraft.chatLog).toEqual([]);
    },
  );
  it("preserves a live question and does not claim the task was stopped", async () => {
    const { h, task } = await setup();
    const asked = await h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "location_hint",
      question: "看哪一边？",
    });
    expect(asked.isError).not.toBe(true);
    await h.emitOwnerText("左边的洞穴");
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.minecraft.chatLog.at(-1)).not.toMatch(/已停止.*重发/);
  });
  it("preserves a confirmation opened while the intent is in flight", async () => {
    const { h, task } = await setup();
    await h.emitOwnerText("等一下，我再想想");
    const pending = h.confirmations.createGameAction(
      "决策测试",
      { kind: "look_at", position: { x: 1, y: 64, z: 0 } },
      task.lease,
    );
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.confirmations.get(pending.id)).toBeDefined();
    expect(h.taskTerminalReasons).toEqual([]);
  });
  it("does not touch an unrelated replacement task or announce its cancellation", async () => {
    const { h, task } = await setup();
    await h.emitOwnerText("看看另一边行吗");
    h.taskController.stop("owner_stop");
    const replacement = h.taskController.start(task.disclosure, task.disclosure.limits);
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.taskController.current()?.lease).toEqual(replacement.lease);
    expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
    expect(h.minecraft.chatLog.join("")).not.toContain("超时");
  });
  it.each(["检查那边", "取消原来的任务"])(
    "keeps a replacement during the merge window for %s",
    async (message) => {
      const { h, task } = await setup();
      h.minecraft.emit({ kind: "chat", username: "TestOwner", message });
      h.taskController.stop("owner_stop");
      const replacement = h.taskController.start(task.disclosure, task.disclosure.limits);
      h.fireMergeTimers();
      await vi.waitFor(() => expect(h.codex.turnsFor("intent")).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(20000);
      expect(h.taskController.current()?.lease).toEqual(replacement.lease);
      expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
      expect(h.minecraft.chatLog.join("")).not.toContain("超时");
    },
  );
  it("cannot acquire cancellation authority by clearing an existing confirmation", async () => {
    const { h, task } = await setup();
    h.confirmations.createGameAction(
      "确认转头",
      { kind: "look_at", position: { x: 1, y: 64, z: 0 } },
      task.lease,
    );
    await h.emitOwnerText("还是看原来的方向吧");
    h.confirmations.clear();
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.minecraft.chatLog.at(-1)).toContain("超时");
  });
  it("rechecks message identity after interruption can synchronously trigger new owner input", async () => {
    const { h, task } = await setup();
    await h.emitOwnerText("看看另一边行吗");
    const interrupt = h.codex.interrupt.bind(h.codex);
    vi.spyOn(h.codex, "interrupt").mockImplementationOnce((threadId, turnId) => {
      h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "我想看右边" });
      return interrupt(threadId, turnId);
    });
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.pendingMergeTimers()).toBe(1);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.minecraft.chatLog.join("")).not.toContain("超时");
  });
  it("keeps a newer owner message even when its merge timer has not fired", async () => {
    const { h, task } = await setup();
    await h.emitOwnerText("看看另一边行吗");
    await vi.advanceTimersByTimeAsync(19999);
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "改看右边吧" });
    await vi.advanceTimersByTimeAsync(1);
    expect(h.pendingMergeTimers()).toBe(1);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.taskTerminalReasons).toEqual([]);
    expect(h.minecraft.chatLog.join("")).not.toContain("超时");
  });
  it("a clarification is not a timeout and cannot retire a live task", async () => {
    const { h, task } = await setup();
    await h.emitOwnerText("换一边呢");
    h.codex.releaseTurnResultFor(
      "intent",
      1,
      JSON.stringify({ kind: "clarify", question: "你指哪边？" }),
    );
    await h.untilChat("你指哪边？");
    await vi.advanceTimersByTimeAsync(20001);
    expect(h.taskController.current()?.lease).toEqual(task.lease);
    expect(h.taskTerminalReasons).toEqual([]);
  });
});
