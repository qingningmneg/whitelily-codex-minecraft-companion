import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { ModelTransportError } from "../../src/codex/modelIssue.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const task = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  task: {
    goal: "PRIVATE_TASK",
    allowedActions: ["get_state", "move_to", "jump"],
    requestedLimits: {},
  },
  memoryCandidates: [],
});
const stop = JSON.stringify({ status: "stopped", reply: "PRIVATE_REPLY", memoryCandidates: [] });
async function open() {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    intentResponses: [task, task],
    executionResponses: [stop, stop],
    deferredTurns: [0],
  });
  active.push(h);
  await h.start();
  await h.emitOwnerText("前面有个台阶，试试看能不能过去");
  await h.untilCodexTurns(1);
  const current = h.taskController.current()!;
  const context = {
    owner: { x: 0, y: 64, z: 0 },
    worldGeneration: h.service.queueExecutionContext()!.worldGeneration,
    taskLease: current.lease,
  };
  const finish = async () => {
    h.codex.releaseTurnResultFor("execution", 0, stop);
    await h.untilExecutionSettled();
    return h.minecraft.chatLog.at(-1)!;
  };
  return { h, context, finish };
}
it("publishes verified movement and the actual failed step, carries it through one why, then forgets it for another task", async () => {
  const { h, context, finish } = await open();
  const position = { x: 23, y: 64, z: 41 };
  Object.assign(h.minecraft, { currentBotPosition: () => ({ ...position, x: 23.5, z: 41.5 }) });
  await h.executor.execute({ kind: "move_to", position }, context);
  vi.spyOn(h.minecraft, "jump").mockRejectedValue(
    new Error("PRIVATE_ERROR sk-private https://localhost/private"),
  );
  expect((await h.executor.execute({ kind: "jump" }, context)).status).toBe("failed");
  const line = await finish();
  expect(line).toContain("已核实到达 1 个移动落点");
  expect(line).toContain("“跳跃”没有成功");
  expect(line).toContain("头顶有空间");
  expect(line).not.toMatch(/PRIVATE|sk-private|23|41|64|localhost/u);
  expect(h.service.recentTranscript().at(-1)?.text).toBe(line);
  const prior = h.minecraft.chatLog.length;
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "为什么没完成呀" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.minecraft.chatLog).toHaveLength(prior + 1));
  expect(h.minecraft.chatLog.at(-1)).toBe(line);
  expect(h.codex.turnsFor("intent")).toHaveLength(1);
  await h.ownerSays("换个地方再试一下");
  expect(h.minecraft.chatLog.at(-1)).not.toContain("已核实到达");
  expect(h.minecraft.chatLog.at(-1)).not.toContain("跳跃”没有成功");
});
it.each(["absent", "different", "unreadable"])(
  "does not infer progress from a move reply with %s feet",
  async (source) => {
    const { h, context, finish } = await open();
    if (source === "different")
      Object.assign(h.minecraft, { currentBotPosition: () => ({ x: 0, y: 64, z: 0 }) });
    if (source === "unreadable")
      Object.assign(h.minecraft, {
        currentBotPosition: () => {
          throw Error("PRIVATE_EXPECTED");
        },
      });
    await h.executor.execute({ kind: "move_to", position: { x: 23, y: 64, z: 41 } }, context);
    const line = await finish();
    expect(line).toContain("“移动”这一步已经执行，但还没核实整个目标");
    expect(line).not.toMatch(/PRIVATE|已核实到达|23|41/u);
  },
);
it("ignores an old world result even when it has the same task lease", async () => {
  const { h, context, finish } = await open();
  await h.executor.execute(
    { kind: "jump" },
    { ...context, worldGeneration: context.worldGeneration + 1 },
  );
  expect(await finish()).toContain("没有收到");
});
it("preserves a known model cause and never sends exception content", async () => {
  const h = await createCompanionHarness({ intentResponses: [new ModelTransportError("dns")] });
  active.push(h);
  await h.start();
  await h.ownerSays("最近怎么样了");
  expect(h.minecraft.chatLog.at(-1)).toContain("ChatGPT 域名解析失败");
  expect(h.minecraft.chatLog.at(-1)).not.toMatch(/transport|rejected/u);
});
it("reports an unreadable memory revision before preparing a turn and accepts a fresh retry", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "whitelily-intent-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  const h = await createCompanionHarness({
    storageDirectory,
    scopedMemories: store,
    intentResponses: [JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] })],
  });
  active.push(h);
  await h.start();
  vi.spyOn(store, "export").mockRejectedValueOnce(new Error("PRIVATE_MEMORY"));
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "还在吗" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("本地记忆"));
  expect(h.minecraft.chatLog.join("")).not.toMatch(/ChatGPT|PRIVATE_MEMORY/u);
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  await h.ownerSays("刚才没听清，再说一次吧");
  expect(h.minecraft.chatLog.at(-1)).toBe("我在。");
});
it.each(["world", "memory"] as const)(
  "preserves the suspended task and identifies a local %s failure before calling the model",
  async (stage) => {
    const { h, context, finish } = await open();
    const error = new Error("PRIVATE_ERROR sk-test https://localhost/private");
    if (stage === "world") vi.spyOn(h.minecraft, "snapshot").mockRejectedValueOnce(error);
    else vi.spyOn(h.memories, "search").mockRejectedValueOnce(error);
    try {
      h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "顺便聊聊今天的天气" });
      h.fireMergeTimers();
      await vi.waitFor(() => expect(h.minecraft.chatLog.length).toBeGreaterThan(0));
      const reply = h.minecraft.chatLog.at(-1)!;
      expect(reply).toContain(stage === "world" ? "游戏状态" : "本地记忆");
      expect(reply).not.toMatch(/ChatGPT|DeepSeek|Qwen|PRIVATE|sk-test|localhost/u);
      expect(h.taskController.isLeaseLive(context.taskLease)).toBe(true);
      expect(h.codex.turnsFor("intent")).toHaveLength(1);
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
    } finally {
      await finish();
    }
  },
);
