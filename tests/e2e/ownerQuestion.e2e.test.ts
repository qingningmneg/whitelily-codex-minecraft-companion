import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  try {
    await teardownCompanionHarnesses(harnesses.splice(0));
  } finally {
    vi.useRealTimers();
  }
});
const decision = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  task: {
    goal: "寻找资源",
    allowedActions: ["get_state", "ask_owner"],
    requestedLimits: { maxToolCalls: 128, maxDurationMs: 1200000 },
  },
  memoryCandidates: [],
});
const outcome = (status: string) =>
  JSON.stringify({ reply: "好的。", status, memoryCandidates: [] });

async function startQuestion(options: CompanionHarnessOptions = {}) {
  const h = await createCompanionHarness({
    intentResponses: [decision, JSON.stringify({ kind: "answer_question", reply: null })],
    executionResponses: [outcome("waiting_owner"), outcome("completed")],
    deferredTurns: [0, 1],
    farmingPreferenceStatus: "unknown",
    ...options,
  });
  harnesses.push(h);
  await h.start();
  expect("minecraft_ask_owner" in h.tools).toBe(true);
  await h.emitOwnerText("帮我找些资源，缺信息可以问我");
  await h.untilCodexTurns(1);
  const lease = h.budgetLeases[0];
  if (!lease) throw new Error("expected started tool lease");
  for (let i = 0; i < 20; i++) expect(h.budget.consume("get_state", lease).ok).toBe(true);
  const before = h.taskController.budgetSnapshot();
  const result = await h.executeRawTool("minecraft_ask_owner", {
    turnLease: lease,
    purpose: "location_hint",
    question: "你知道资源大致在哪一带吗？",
  });
  expect(result.isError).not.toBe(true);
  h.codex.releaseTurnResultFor("execution", 0);
  await h.untilExecutionSettled();
  return { h, lease, before };
}
describe("owner questions production task boundary (automated)", () => {
  it("does not invalidate a newer question when an old in-flight chat delivery fails", async () => {
    const h = await createCompanionHarness({
      intentResponses: [
        decision,
        JSON.stringify({ kind: "answer_question", reply: null }),
        JSON.stringify({ kind: "answer_question", reply: null }),
      ],
      executionResponses: [
        outcome("waiting_owner"),
        outcome("waiting_owner"),
        outcome("completed"),
      ],
      deferredTurns: [0, 1, 2],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    let fail!: (error: Error) => void;
    const delivery = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    const say = h.minecraft.say.bind(h.minecraft);
    h.minecraft.say = async (message) => {
      await say(message);
      if (message === "第一个位置在哪里？") await delivery;
    };
    const first = h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "location_hint",
      question: "第一个位置在哪里？",
    });
    try {
      await h.untilChat("第一个位置在哪里？");
      await h.emitOwnerText("在附近");
      await h.untilCodexTurns(2);
      expect(
        (
          await h.executeRawTool("minecraft_ask_owner", {
            turnLease: h.budgetLeases[1],
            purpose: "material_help",
            question: "能再给我一些材料吗？",
          })
        ).isError,
      ).not.toBe(true);
      fail(new Error("old delivery failed"));
      expect((await first).isError).toBe(true);
      await h.emitOwnerText("我把材料交给你了");
      await h.untilCodexTurns(3);
      expect(h.taskController.budgetSnapshot().toolCalls).toBe(2);
      h.codex.releaseTurnResultFor("execution", 2);
      await h.untilExecutionSettled();
    } finally {
      fail(new Error("fixture teardown"));
      await first;
      h.minecraft.say = say;
    }
  });
  it("does not open a second continuation for a duplicate answer to a consumed question", async () => {
    const { h } = await startQuestion({
      intentResponses: [
        decision,
        JSON.stringify({ kind: "answer_question", reply: null }),
        JSON.stringify({ kind: "answer_question", reply: null }),
      ],
    });
    await h.emitOwnerText("材料在附近");
    await h.untilCodexTurns(2);
    await h.emitOwnerText("材料在附近");
    await h.untilIntentSettled();
    expect(h.budgetLeases).toHaveLength(2);
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(21);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
  });
  it("cancels an active queued wait and all following physical work instead of replaying after an answer", async () => {
    const queuedDecision = JSON.stringify({
      kind: "start_task",
      naturalReply: null,
      task: {
        goal: "寻找资源",
        allowedActions: ["get_state", "ask_owner", "wait", "jump"],
        requestedLimits: {},
      },
      memoryCandidates: [],
    });
    const h = await createCompanionHarness({
      intentResponses: [queuedDecision, JSON.stringify({ kind: "answer_question", reply: null })],
      executionResponses: [outcome("waiting_owner"), outcome("active")],
      deferredTurns: [0, 1],
      activeMinecraftWait: true,
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    const lease = h.budgetLeases[0];
    expect(
      (
        await h.executeRawTool("minecraft_enqueue_actions", {
          turnLease: lease,
          actions: [
            { kind: "wait", milliseconds: 60000, summary: "短期动作" },
            { kind: "jump", summary: "后续动作" },
          ],
        })
      ).isError,
    ).not.toBe(true);
    await h.untilActiveWaitStarted();
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease: lease,
          purpose: "location_hint",
          question: "材料在哪里？",
        })
      ).isError,
    ).not.toBe(true);
    expect(h.activeWaitWasAborted()).toBe(true);
    expect(h.actionQueue.snapshot().items.map((item) => item.status)).toEqual([
      "cancelled",
      "cancelled",
    ]);
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    await h.emitOwnerText("在附近");
    await h.untilCodexTurns(2);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
    expect(h.minecraft.calls.filter((call) => call.method === "jump")).toEqual([]);
  });
  it("preserves twenty spent calls and ten seconds of elapsed goal time across a trusted answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000000);
    const { h, before } = await startQuestion();
    vi.setSystemTime(1010000);
    await h.emitOwnerText("在附近");
    await h.untilCodexTurns(2);
    const view = JSON.parse(
      h.codex
        .turnsFor("execution")[1]!
        .text.split("\nTASK_BUDGET\n")[1]!
        .split("\nEND_TASK_BUDGET")[0]!,
    );
    expect(view.consumed.toolCalls).toBe(21);
    expect(view.consumed.durationMs).toBe(10000);
    expect(view.remaining.durationMs).toBe(1190000);
    expect(h.taskController.budgetSnapshot().startedAt).toBe(before.startedAt);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
  });
  it("lets owner stop win over an already captured but unresolved information answer", async () => {
    const { h } = await startQuestion({ deferredIntentTurns: [1] });
    await h.emitOwnerText("材料在附近，继续找");
    await h.ownerSays("!stop");
    h.codex.releaseTurnResultFor("intent", 1);
    await h.untilIntentSettled();
    await h.untilExecutionSettled();
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.budgetLeases).toHaveLength(1);
  });
  it("replaces a waiting goal without letting a later answer revive its old task", async () => {
    const replacement = JSON.stringify({
      kind: "replace_task",
      naturalReply: null,
      task: { goal: "新目标", allowedActions: ["get_state"], requestedLimits: {} },
      memoryCandidates: [],
    });
    const { h } = await startQuestion({
      intentResponses: [
        decision,
        replacement,
        JSON.stringify({ kind: "answer_question", reply: null }),
      ],
      deferredTurns: [0],
    });
    const oldTaskId = h.taskController.current()!.id;
    await h.ownerSays("不找了，改做新目标");
    await h.emitOwnerText("刚才的材料在附近");
    await h.untilIntentSettled();
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
    expect(h.budgetTaskLeaseIds[1]).not.toBe(oldTaskId);
    expect(h.taskController.current()).toBeNull();
  });
  it.each(["world_changed", "disconnected", "owner_changed", "restart"] as const)(
    "rejects old answers after %s and keeps old actions terminal",
    async (transition) => {
      const { h } = await startQuestion({
        ownerIdentitySnapshot: {
          revision: 1,
          ownerUsername: "TestOwner",
          configured: true,
          presence: "online",
        },
      });
      if (transition === "owner_changed") {
        const identity = {
          revision: 2,
          ownerUsername: "TestOwner",
          configured: true,
          presence: "online" as const,
        };
        h.setOwnerIdentitySnapshot(identity);
        h.service.ownerIdentityChanged(identity);
      } else if (transition === "restart") await h.restart();
      else h.minecraft.emit({ kind: transition });
      await h.untilExecutionSettled();
      h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "材料在附近" });
      h.fireMergeTimers();
      await h.untilIntentSettled();
      await h.untilExecutionSettled();
      expect(h.taskController.current()).toBeNull();
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
      expect(h.actionQueue.snapshot().items).toEqual([]);
    },
  );
  it("does not grant planting permission or resume for ambiguous chat, then accepts actual information", async () => {
    const { h } = await startQuestion({
      intentResponses: [
        decision,
        JSON.stringify({ kind: "clarify", question: "你指的是位置还是材料？" }),
        JSON.stringify({ kind: "chat", reply: "好的。", memoryCandidates: [] }),
        JSON.stringify({ kind: "answer_question", reply: null }),
      ],
    });
    await h.emitOwnerText("好");
    await h.untilIntentSettled();
    await h.emitOwnerText("天气不错");
    await h.untilIntentSettled();
    expect(h.budgetLeases).toHaveLength(1);
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
    await h.emitOwnerText("材料在附近");
    await h.untilCodexTurns(2);
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
    expect(h.minecraft.chatLog.join("\n")).not.toMatch(
      /questionId|turnLease|minecraft_|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/iu,
    );
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
  });
  it("expires at the exact question deadline and a late information answer cannot resume", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1000000);
    const { h } = await startQuestion();
    const question = (
      h.service as unknown as {
        questions: { snapshot(): { openedAt: number; expiresAt: number } | null };
      }
    ).questions.snapshot()!;
    expect(question.expiresAt).toBe(question.openedAt + 300000);
    vi.setSystemTime(question.openedAt + 300000);
    await h.emitOwnerText("材料在附近");
    await h.untilIntentSettled();
    await h.untilExecutionSettled();
    expect(h.taskController.current()).toBeNull();
    expect(h.taskTerminalReasons).toContain("timeout");
    expect(h.budgetLeases).toHaveLength(1);
    expect(h.actionQueue.snapshot().items).toEqual([]);
  });
  it("rejects an old turn asking again while the published question stays live", async () => {
    const { h, lease } = await startQuestion();
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease: lease,
          purpose: "material_help",
          question: "又问一个问题",
        })
      ).isError,
    ).toBe(true);
    expect(h.minecraft.chatLog).not.toContain("又问一个问题");
    const raw = h.tools.minecraft_ask_owner.schema;
    expect(
      raw.safeParse({ turnLease: lease, purpose: "grant_permission", question: "好？" }).success,
    ).toBe(false);
    expect(
      raw.safeParse({ turnLease: lease, purpose: "material_help", question: "好？", trusted: true })
        .success,
    ).toBe(false);
    await h.emitOwnerText("材料在附近");
    await h.untilCodexTurns(2);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
  });
  it("accepts a captured trusted answer while the question chat send is still pending", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision, JSON.stringify({ kind: "answer_question", reply: null })],
      executionResponses: [outcome("waiting_owner"), outcome("completed")],
      deferredTurns: [0, 1],
      deferredIntentTurns: [1],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    let release!: () => void;
    const delivery = new Promise<void>((resolve) => {
      release = resolve;
    });
    const say = h.minecraft.say.bind(h.minecraft);
    h.minecraft.say = async (message) => {
      await say(message);
      if (message === "材料在哪里？") await delivery;
    };
    const asked = h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "location_hint",
      question: "材料在哪里？",
    });
    try {
      await h.untilChat("材料在哪里？");
      await h.emitOwnerText("在我附近");
      release();
      expect((await asked).isError).not.toBe(true);
      h.codex.releaseTurnResultFor("intent", 1);
      await h.untilCodexTurns(2);
      expect(h.taskController.budgetSnapshot().toolCalls).toBe(1);
      h.codex.releaseTurnResultFor("execution", 1);
      await h.untilExecutionSettled();
    } finally {
      release();
      await asked;
      h.minecraft.say = say;
    }
  });
  it("defers crop observation without opening a new physical-capable turn while waiting", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision, JSON.stringify({ kind: "answer_question", reply: null })],
      executionResponses: [outcome("waiting_owner"), outcome("active"), outcome("completed")],
      deferredTurns: [0],
      farmObservationNow: 0,
    });
    harnesses.push(h);
    h.service.setMemoryScope({ mode: "world", worldId: "question-fixture-world" });
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    h.service.observeImmatureWheat({ x: 4, y: 64, z: 1 });
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease: h.budgetLeases[0],
          purpose: "location_hint",
          question: "材料在哪里？",
        })
      ).isError,
    ).not.toBe(true);
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    h.setFarmObservationNow(60000);
    expect(await h.service.runDueFarmObservations(60000)).toBe(0);
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.budgetLeases).toHaveLength(1);
    expect(h.farmObservationTimerRecords().filter((timer) => !timer.cleared)).toEqual([]);
    expect(h.savedStates.at(-1)?.farmObservations).toHaveLength(1);
    await h.emitOwnerText("在我附近");
    await h.untilCodexTurns(2);
    await h.untilExecutionSettled();
    expect(h.farmObservationTimerRecords().filter((timer) => !timer.cleared)).toHaveLength(1);
    expect(await h.service.runDueFarmObservations(60000)).toBe(1);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(3);
    expect(h.actionQueue.snapshot().items).toEqual([]);
  });
  it("blocks scheduled replans during question preparation before a ticket exists", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision],
      executionResponses: [outcome("waiting_owner"), outcome("completed")],
      deferredTurns: [0],
      farmObservationNow: 0,
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    h.service.observeImmatureWheat({ x: 4, y: 64, z: 1 });
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      release = resolve;
    });
    Object.assign(h.minecraft, { cancelSleep: () => cleanup });
    const asked = h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "location_hint",
      question: "材料在哪里？",
    });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    try {
      expect(await h.service.runDueFarmObservations(60000)).toBe(0);
      expect(h.budgetLeases).toHaveLength(1);
      expect(h.minecraft.chatLog).not.toContain("材料在哪里？");
    } finally {
      release();
      await asked;
      Object.assign(h.minecraft, { cancelSleep: () => undefined });
    }
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
  });
  it("keeps the question alive without a schema-repair tool turn after malformed model output", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision],
      executionResponses: ["malformed output", outcome("completed")],
      deferredTurns: [0],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    const taskId = h.taskController.current()?.id;
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease: h.budgetLeases[0],
          purpose: "location_hint",
          question: "材料在哪里？",
        })
      ).isError,
    ).not.toBe(true);
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.budgetLeases).toHaveLength(1);
    expect(h.taskController.current()?.id).toBe(taskId);
  });
  it("refuses owner waiting when retained physical cleanup rejects", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision],
      executionResponses: [outcome("waiting_owner")],
      deferredTurns: [0],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    Object.assign(h.minecraft, { cancelSleep: () => Promise.reject(new Error("cleanup failed")) });
    const result = await h.executeRawTool("minecraft_ask_owner", {
      turnLease: h.budgetLeases[0],
      purpose: "material_help",
      question: "请给我一些种子。",
    });
    expect(result.isError).toBe(true);
    expect(h.minecraft.chatLog).not.toContain("请给我一些种子。");
    expect(
      h.savedStates.some(
        (state) => state.unfinishedTaskSummary === JSON.stringify({ goal: "寻找资源" }),
      ),
    ).toBe(false);
    Object.assign(h.minecraft, { cancelSleep: () => undefined });
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
  });
  it("serializes an immediate answer so the old turn cannot end the new tool lease", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision, JSON.stringify({ kind: "answer_question", reply: null })],
      executionResponses: [outcome("waiting_owner"), outcome("completed")],
      deferredTurns: [0, 1],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    const firstLease = h.budgetLeases[0];
    expect(
      (
        await h.executeRawTool("minecraft_ask_owner", {
          turnLease: firstLease,
          purpose: "location_hint",
          question: "材料在哪里？",
        })
      ).isError,
    ).not.toBe(true);
    await h.emitOwnerText("在我附近");
    await h.untilCodexTurns(2);
    const nextLease = h.budgetLeases[1];
    expect(nextLease).toBeDefined();
    h.codex.releaseTurnResultFor("execution", 0);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(h.budget.checkLease(nextLease).ok).toBe(true);
    h.codex.releaseTurnResultFor("execution", 1);
    await h.untilExecutionSettled();
  });
  it("does not enter owner waiting until retained sleep cleanup acknowledges", async () => {
    const h = await createCompanionHarness({
      intentResponses: [decision],
      executionResponses: [outcome("waiting_owner")],
      deferredTurns: [0],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("找资源");
    await h.untilCodexTurns(1);
    let release!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      release = resolve;
    });
    Object.assign(h.minecraft, { cancelSleep: () => cleanup });
    let settled = false;
    const asked = h
      .executeRawTool("minecraft_ask_owner", {
        turnLease: h.budgetLeases[0],
        purpose: "material_help",
        question: "请给我一些种子。",
      })
      .then((result) => {
        settled = true;
        return result;
      });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.executor.isBusy()).toBe(true);
    expect(settled).toBe(false);
    expect(
      h.savedStates.some(
        (state) => state.unfinishedTaskSummary === JSON.stringify({ goal: "寻找资源" }),
      ),
    ).toBe(false);
    expect(h.minecraft.chatLog).not.toContain("请给我一些种子。");
    release();
    expect((await asked).isError).not.toBe(true);
    expect(h.minecraft.chatLog).toContain("请给我一些种子。");
    Object.assign(h.minecraft, { cancelSleep: () => undefined });
    h.codex.releaseTurnResultFor("execution", 0);
    await h.untilExecutionSettled();
  });
  it("waits without physical actions and resumes the same budget and deadline", async () => {
    const { h, before, lease } = await startQuestion();
    const task = h.taskController.current();
    expect(task).not.toBeNull();
    expect(h.budget.consume("get_state", lease).ok).toBe(false);
    expect(h.actionQueue.snapshot().items).toEqual([]);
    expect(h.minecraft.calls.filter((call) => call.method === "wait")).toEqual([]);
    const answering = h.ownerSays("我附近有材料，我可以送给你");
    await h.untilCodexTurns(2);
    const resumed = h.taskController.budgetSnapshot();
    expect(resumed.toolCalls).toBe(21);
    expect(resumed.startedAt).toBe(before.startedAt);
    expect(resumed.limits.maxDurationMs).toBe(before.limits.maxDurationMs);
    expect(h.taskController.current()?.id).toBe(task!.id);
    expect(h.minecraft.calls.filter((call) => call.method === "craftItem")).toEqual([]);
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
    h.codex.releaseTurnResultFor("execution", 1);
    await answering;
  });
  it("invalidates the question on owner stop and never restores old physical work", async () => {
    const { h } = await startQuestion();
    await h.ownerSays("!stop");
    expect(h.taskController.current()).toBeNull();
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "材料在这里" });
    h.fireMergeTimers();
    await h.untilIntentSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.actionQueue.snapshot().items).toEqual([]);
  });
});
