import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { isOwnerRecall, NavigationFailures } from "../../src/companion/ownerRecall.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(fixtures.splice(0));
});

async function setup(options: Parameters<typeof createCompanionHarness>[0] = {}) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    ...options,
  });
  fixtures.push(h);
  const tp = vi.fn(async (_owner: string, _signal: AbortSignal) => {});
  Object.assign(h.minecraft, { teleportToOwner: tp });
  await h.start();
  return { h, tp };
}

describe("owner-only recall", () => {
  it.each([
    "过来",
    "白百合，快过来！",
    "来我身边吧",
    "传送到我身边",
    "脱困",
    "!tp",
    "你快回来",
    "直接tp到我这里",
  ])("recognizes %s", (text) => expect(isOwnerRecall(text)).toBe(true));
  it.each([
    "别过来",
    "你能过来吗？",
    "主人说过来",
    "!tp NotOwner",
    "/tp @a",
    "过来\n不要传送",
    "走过来",
    "过来挖矿",
    "把我传送到你那里",
    "传送我",
    "过来看看农田",
  ])("does not treat %s as recall", (text) => expect(isOwnerRecall(text)).toBe(false));
  it("takes a desktop summon without a visible owner directly to the configured player", async () => {
    const { h, tp } = await setup();
    expect(h.service.submitOwnerMessage("过来")).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("到你身边"));
    expect(tp).toHaveBeenCalledExactlyOnceWith("TestOwner", expect.any(AbortSignal));
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.service.recentTranscript().at(-1)?.text).toContain("到你身边");
  });
  it("ignores guests, never grants arbitrary destinations, and reports a refused command", async () => {
    const { h, tp } = await setup();
    h.minecraft.emit({ kind: "chat", username: "Visitor", message: "!tp" });
    expect(h.pendingMergeTimers()).toBe(0);
    tp.mockRejectedValueOnce(new Error("OWNER_TELEPORT_DENIED"));
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "!tp" });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("权限"));
    expect(tp).toHaveBeenCalledTimes(1);
    expect(h.minecraft.chatLog.join("")).not.toContain("已到");
  });
  it.each(["world_changed", "death", "disconnected", "stop"] as const)(
    "invalidates an in-flight recall on %s",
    async (kind) => {
      const { h, tp } = await setup();
      let release!: () => void;
      tp.mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            release = done;
          }),
      );
      h.service.submitOwnerMessage("脱困");
      h.fireMergeTimers();
      await vi.waitFor(() => expect(tp).toHaveBeenCalledTimes(1));
      if (kind === "stop")
        h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "!stop" });
      else h.minecraft.emit({ kind });
      const aborted = tp.mock.calls[0]![1].aborted;
      release();
      expect(aborted).toBe(true);
      await vi.waitFor(() => expect(h.service.isBusyForAutonomy()).toBe(false));
      expect(h.minecraft.chatLog.join("")).not.toContain("到你身边");
    },
  );
  it("stops an active task before the physical recall", async () => {
    const { h, tp } = await setup();
    const task = h.taskController.start({
      goal: "找矿",
      expectedActions: ["move_to"],
      limits: {
        maxToolCalls: 8,
        maxBlockChanges: 0,
        maxHorizontalTravel: 160,
        maxDurationMs: 60000,
        maxDangerousOperations: 0,
      },
      stopCondition: "抵达",
    });
    tp.mockImplementationOnce(async () => {
      expect(h.taskController.isLeaseLive(task.lease)).toBe(false);
      expect(h.executor.isBusy()).toBe(false);
    });
    h.service.submitOwnerMessage("回来");
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("到你身边"));
    expect(h.taskController.current()).toBeNull();
  });
  it.each([
    ["去找小麦", true, true],
    ["步行去找小麦", true, false],
    ["去找小麦，别传送", true, false],
    ["去找小麦", false, false],
  ] as const)(
    "handles two failed physical moves for %s with standard preset %s",
    async (text, standard, shouldRecall) => {
      const nearby = vi.fn(async () => [
        {
          blockName: "wheat",
          position: { x: 24, y: 64, z: 23 },
          observedAt: "2026-12-17T13:00:00Z",
          distance: 21,
          requiresReobservation: true as const,
        },
      ]);
      const { h, tp } = await setup({
        safetyPresetAllows: standard,
        resourceLandmarks: { nearby, clear: async () => true },
        intentResponses: [
          JSON.stringify({
            kind: "start_task",
            naturalReply: null,
            task: {
              goal: "寻找小麦",
              allowedActions: ["get_state", "move_to", "search_resources"],
              requestedLimits: {},
            },
            memoryCandidates: [],
          }),
        ],
        deferredTurns: [0],
      });
      await h.emitOwnerText(text);
      await h.untilCodexTurns(1);
      const prompt = h.codex.turnsFor("execution")[0]!.text;
      expect(nearby).toHaveBeenCalledWith(expect.anything(), { group: "wheat" });
      expect(prompt).toContain("RESOURCE_LANDMARKS");
      const context = h.service.queueExecutionContext()!;
      vi.spyOn(h.minecraft, "moveTo").mockRejectedValue(
        Object.assign(new Error("No path to the goal!"), { name: "NoPath" }),
      );
      const move = () =>
        h.executor.execute(
          { kind: "move_to", position: { x: 2, y: 64, z: 1 } },
          { owner: { x: 0, y: 64, z: 0 }, spawn: { x: 0, y: 64, z: 0 }, ...context },
        );
      expect(await move()).toMatchObject({
        status: "failed",
        reason: "NoPath: No path to the goal!",
      });
      expect(tp).not.toHaveBeenCalled();
      expect(await move()).toMatchObject({ status: "failed" });
      if (shouldRecall || !standard) {
        await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("停止原任务"));
        expect(h.taskTerminalReasons).toContain("failed");
        expect(h.taskController.current()).toBeNull();
      } else {
        expect(h.taskController.isLeaseLive(context.taskLease)).toBe(true);
      }
      expect(tp).toHaveBeenCalledTimes(Number(shouldRecall));
      h.codex.releaseTurnResult(
        0,
        JSON.stringify({ reply: "原任务已完成", status: "completed", memoryCandidates: [] }),
      );
      if (shouldRecall) {
        await vi.waitFor(() => expect(h.service.isBusyForAutonomy()).toBe(false));
        expect(h.minecraft.chatLog.join("")).not.toContain("原任务已完成");
      }
    },
  );
  it("requires two actual path failures within the same live task, clearing success and refusal", () => {
    const f = new NavigationFailures();
    const failed = { status: "failed" as const, reason: "NoPath: No path to the goal!" };
    expect(f.observe("a", failed)).toBe(false);
    expect(f.observe("b", failed)).toBe(false);
    expect(f.observe("b", { status: "completed" })).toBe(false);
    expect(f.observe("b", failed)).toBe(false);
    expect(f.observe("b", { status: "denied", reason: "not allowed" })).toBe(false);
    expect(f.observe("b", failed)).toBe(false);
    expect(f.observe("b", { status: "failed", reason: "RESOURCE_TASK_AUTHORITY_REQUIRED" })).toBe(
      false,
    );
    expect(f.observe("b", failed)).toBe(false);
    expect(
      f.observe("b", {
        status: "failed",
        reason: "Error: no dry walking route within the allowed detour",
      }),
    ).toBe(true);
  });
});
