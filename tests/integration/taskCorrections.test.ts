import { describe, expect, it, afterEach, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { narrow, revisedCount, remainingConstraints } from "../../src/companion/taskCorrections.js";
import { effectiveTaskLimits } from "../../src/safety/taskBudget.js";
import { parseOwnerIntentDecision } from "../../src/companion/intentRouter.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(fixtures.splice(0));
});
const goal = { itemName: "raw_iron", count: 6, origin: "have", maintenance: "none" };
const task = {
  goal: "寻找铁矿",
  resourceGoal: goal,
  allowedActions: ["get_inventory", "dig_block", "move_to", "harvest_crop"],
  requestedLimits: {},
};
function decision(kind: string, input: object = task) {
  return JSON.stringify({ kind, naturalReply: null, task: input, memoryCandidates: [] });
}
function observeTwoRawIron(h: Harness) {
  h.minecraft.resourceReader = {
    inventory: async () => ({
      items: [{ name: "raw_iron", count: 2 }],
      equipment: [],
      complete: true,
      observedAt: new Date().toISOString(),
    }),
  } as unknown as ResourceReadPort;
}
async function setup(second: string, first = decision("start_task")) {
  const h = await createCompanionHarness({
    deferredTurns: [0, 1, 2],
    intentResponses: [first, second],
  });
  fixtures.push(h);
  await h.start();
  return h;
}
const completed = JSON.stringify({ status: "completed", reply: "看完了。", memoryCandidates: [] });
const priority = decision("priority_task", {
  goal: "看背包",
  allowedActions: ["get_inventory"],
  requestedLimits: {},
});
describe("goal-bound task corrections", () => {
  it("keeps the original deadline and consumed budget across insertion", () => {
    const remaining = effectiveTaskLimits({ maxDurationMs: 2000, maxBlockChanges: 8 });
    const a = {
      goalId: "a",
      sourceTurn: 1,
      remaining,
      expiresAt: 3000,
      walkOnly: true,
      noHarvest: false,
    };
    const b = { ...a, sourceTurn: 2, walkOnly: false, noHarvest: true, expiresAt: 4000 };
    expect(narrow(a, b)).toMatchObject({ walkOnly: true, noHarvest: true, expiresAt: 3000 });
    expect(() => narrow(a, { ...b, goalId: "other" })).toThrow();
    const snapshot = {
      limits: remaining,
      startedAt: 1000,
      active: true,
      stopReason: null,
      toolCalls: 5,
      horizontalTravel: 2,
      dangerousOperations: 1,
      blockChanges: 3,
    };
    expect(remainingConstraints(a, snapshot, 2500)?.remaining).toMatchObject({
      maxDurationMs: 500,
      maxBlockChanges: 5,
      maxToolCalls: 123,
    });
    expect(remainingConstraints(a, snapshot, 3000)).toBeNull();
  });
  it("accepts only narrowing proposal fields from a model", () => {
    const input = JSON.parse(
      decision("continue_task", { ...task, constraints: { walkOnly: true, noHarvest: true } }),
    );
    expect(parseOwnerIntentDecision(input)).toMatchObject({
      task: { constraints: { walkOnly: true, noHarvest: true } },
    });
    expect(() =>
      parseOwnerIntentDecision({ ...input, task: { ...task, constraints: { goalId: "forged" } } }),
    ).toThrow();
  });
  it("invalidates an already queued replacement before its first intent token", async () => {
    const h = await setup(
      decision("replace_task"),
      decision("start_task", {
        goal: "看背包",
        allowedActions: ["get_inventory"],
        requestedLimits: {},
      }),
    );
    await h.emitOwnerText("看看背包");
    await h.untilCodexTurns(1);
    expect(h.service.submitOwnerMessage("改成采铁矿")).toBe(true);
    h.fireMergeTimers();
    expect(h.service.submitOwnerMessage("别采了")).toBe(true);
    h.codex.releaseTurnResult(0, completed);
    await (h.service as unknown as { intentTurnTail: Promise<void> }).intentTurnTail;
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
    await h.untilTurnSettled();
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
  });
  it("ignores a late decision proposing a harvest after the owner revoked it", async () => {
    const h = await createCompanionHarness({
      deferredIntentTurns: [0],
      intentResponses: [decision("start_task")],
    });
    fixtures.push(h);
    await h.start();
    await h.emitOwnerText("找六个铁矿");
    expect(h.service.submitOwnerMessage("别采了")).toBe(true);
    h.codex.releaseTurnResultFor("intent", 0);
    await (h.service as unknown as { intentTurnTail: Promise<void> }).intentTurnTail;
    expect(h.taskAuditEvents).toEqual([]);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
  });
  it("stops a manual harvest without asking a model or replaying a late completion", async () => {
    const h = await setup(decision("start_task"));
    await h.emitOwnerText("找六个铁矿");
    await h.untilCodexTurns(1);
    const lease = h.taskController.current()!.lease;
    expect(h.service.submitOwnerMessage("别采了")).toBe(true);
    expect(h.taskController.isLeaseLive(lease)).toBe(false);
    h.codex.releaseTurnResult(0, completed);
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
  });
  it("discards a suspended harvesting goal but lets its unrelated inventory check finish", async () => {
    const h = await setup(priority);
    await h.emitOwnerText("找六个铁矿");
    await h.untilCodexTurns(1);
    await h.emitOwnerText("先帮我看背包");
    await h.untilCodexTurns(2);
    const lease = h.taskController.current()!.lease;
    expect(h.service.submitOwnerMessage("停止采集")).toBe(true);
    expect(h.taskController.isLeaseLive(lease)).toBe(true);
    h.fireMergeTimers();
    h.codex.releaseTurnResult(1, completed);
    await h.untilTurnSettled();
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
    expect(h.codex.turnsFor("intent")).toHaveLength(2);
  });
  it("restores walk and harvest limits but never replays the prior lease", async () => {
    const h = await setup(priority);
    await h.emitOwnerText("只走过去，别采");
    await h.untilCodexTurns(1);
    const old = h.taskController.current()!;
    expect(old.disclosure.expectedActions).not.toContain("dig_block");
    await h.emitOwnerText("先帮我看背包");
    await h.untilCodexTurns(2);
    h.codex.releaseTurnResult(1, completed);
    await h.untilCodexTurns(3);
    const restored = h.taskController.current()!;
    expect(restored.constraints).toMatchObject({
      goalId: old.constraints!.goalId,
      noHarvest: true,
      walkOnly: true,
      expiresAt: old.constraints!.expiresAt,
    });
    expect(h.taskController.allowsTaskAction(old.lease, "move_to")).toBe(false);
    expect(h.taskController.allowsTaskAction(restored.lease, "harvest_crop")).toBe(false);
    expect(h.taskController.allowsTaskAction(restored.lease, "dig_block")).toBe(false);
    expect(h.taskController.allowsTaskAction(restored.lease, "move_to")).toBe(true);
    const tp = vi.fn();
    Object.assign(h.minecraft, { teleportToOwner: tp });
    vi.spyOn(h.minecraft, "moveTo").mockRejectedValue(
      Object.assign(new Error("No path to the goal!"), { name: "NoPath" }),
    );
    for (let i = 0; i < 2; i++)
      await h.executeRawTool("minecraft_move_to", {
        turnLease: h.budgetLeases[2],
        x: 2,
        y: 64,
        z: 1,
      });
    expect(tp).not.toHaveBeenCalled();
  });
  it("accepts a verified quantity edit within the existing lease, without extending its deadline", async () => {
    const h = await setup(
      decision("continue_task", { ...task, resourceGoal: { ...goal, count: 3 } }),
    );
    observeTwoRawIron(h);
    await h.emitOwnerText("找六个铁矿");
    await h.untilCodexTurns(1);
    const old = h.taskController.current()!;
    await h.emitOwnerText("改成总共三个");
    await h.untilIntentSettled();
    await h.untilCodexTurns(2);
    expect(h.taskController.current()).toMatchObject({
      lease: old.lease,
      disclosure: { resourceGoal: { count: 3 } },
    });
    const prompt = h.codex.turnsFor("execution")[1]!.text;
    expect(prompt).toContain("还需 1");
    const plan = JSON.parse(prompt.split("\nTASK_PLAN\n")[1]!.split("\n")[0]!);
    expect(plan).toMatchObject({ goal: "raw_iron × 3", resourceGoal: { count: 3 } });
  });
  it("recovers the corrected quantity if disconnected before the new plan returns", async () => {
    const original = { ...task, goal: "寻找六个粗铁", allowedActions: ["get_inventory", "wait"] };
    const h = await createCompanionHarness({
      activeMinecraftWait: true,
      deferredTurns: [0, 1],
      intentResponses: [
        decision("start_task", original),
        decision("continue_task", { ...original, resourceGoal: { ...goal, count: 3 } }),
      ],
    });
    fixtures.push(h);
    observeTwoRawIron(h);
    await h.start();
    await h.emitOwnerText("寻找六个粗铁");
    await h.untilCodexTurns(1);
    const { lease } = h.taskController.current()!;
    h.actionQueue.enqueue({
      taskLease: lease,
      worldGeneration: 0,
      action: { kind: "wait", milliseconds: 10_000 },
      summary: "等待观察",
      trustedObservationKey: "before-quantity-edit",
    });
    await h.untilActiveWaitStarted();
    h.codex.releaseTurnResult(
      0,
      JSON.stringify({ status: "active", reply: "", memoryCandidates: [] }),
    );
    await h.untilExecutionSettled();
    expect((await h.state.load()).unfinishedTaskSummary).toBe(
      JSON.stringify({ goal: original.goal }),
    );

    await h.emitOwnerText("改成总共三个");
    await h.untilCodexTurns(2);
    const revised = h.taskController.current()!;
    expect(revised).toMatchObject({ lease, disclosure: { resourceGoal: { count: 3 } } });
    const summary = JSON.stringify({ goal: "raw_iron × 3" });
    expect(h.mode.snapshot().taskId).toBe(revised.disclosure.goal);
    expect((await h.state.load()).unfinishedTaskSummary).toBe(summary);

    h.minecraft.emit({ kind: "disconnected" });
    await h.untilState((state) => state.paused);
    expect((await h.state.load()).unfinishedTaskSummary).toBe(summary);
    h.minecraft.emit({ kind: "connected" });
    await h.ownerSays("!resume");
    expect(h.codex.turnsFor("execution")[2]!.text).toContain(JSON.stringify(summary));
    expect(h.taskController.current()).toBeNull();
  });
  it("distinguishes a total from additional units, refusing uncertain progress", () => {
    expect(revisedCount("改成总共三个", 3, 2)).toEqual({ total: 3, additionalCount: 1 });
    expect(revisedCount("再要三个", 3, 2)).toEqual({ total: 5, additionalCount: 3 });
    expect(revisedCount("改三个", 3, undefined)).toBeNull();
    expect(revisedCount("改三个", 4, 2)).toBeNull();
    expect(revisedCount("不是说改三个吗？", 3, 2)).toBeNull();
  });
  it("does not continue harvesting with an unavailable inventory or revive it after stop", async () => {
    const h = await setup(
      decision("continue_task", { ...task, resourceGoal: { ...goal, count: 3 } }),
    );
    await h.emitOwnerText("找六个铁矿");
    await h.untilCodexTurns(1);
    await h.emitOwnerText("改三个");
    await h.untilIntentSettled();
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
  });
});
