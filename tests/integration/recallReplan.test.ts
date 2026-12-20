import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
const noPath = "NoPath: No path to the goal!";
const active = JSON.stringify({ status: "active", reply: "仍在寻找", memoryCandidates: [] });

afterEach(async () => {
  await teardownCompanionHarnesses(fixtures.splice(0));
});

async function setup() {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    deferredTurns: [0, 1, 2],
    intentResponses: [
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: {
          goal: "寻找小麦",
          allowedActions: ["get_state", "move_to", "search_resources"],
          requestedLimits: { maxToolCalls: 12, maxHorizontalTravel: 1024, maxDurationMs: 600_000 },
        },
        memoryCandidates: [],
      }),
      JSON.stringify({ kind: "chat", reply: "好的，我知道了。", memoryCandidates: [] }),
    ],
  });
  fixtures.push(h);
  const atTeleport: { idle: boolean; hasTask: boolean }[] = [];
  const tp = vi.fn(async (_name: string, _signal: AbortSignal) => {
    atTeleport.push({ idle: !h.executor.isBusy(), hasTask: h.taskController.current() !== null });
  });
  Object.assign(h.minecraft, { teleportToOwner: tp });
  const walk = vi
    .spyOn(h.minecraft, "moveTo")
    .mockRejectedValue(Object.assign(new Error("No path to the goal!"), { name: "NoPath" }));
  await h.start();
  h.minecraft.emit({ kind: "connected" });
  // A missing generation must not pass just because both mocks default to zero.
  expect(h.service.resourceWorldGeneration()).toBeGreaterThan(0);
  return { h, tp, walk, atTeleport };
}

async function begin(text = "去找小麦") {
  const fixture = await setup();
  const { h } = fixture;
  await h.emitOwnerText(text);
  await h.untilCodexTurns(1);
  const context = h.service.queueExecutionContext()!;
  expect(context.worldGeneration).toBeGreaterThan(0);
  const observed: (typeof context)[] = [];
  h.executor.onActionResult((event) => {
    if (event.action.kind === "move_to" && event.result.status === "failed") {
      observed.push({ taskLease: event.taskLease!, worldGeneration: event.worldGeneration! });
    }
  });
  return { ...fixture, context, observed };
}

async function direct(h: Harness, turn: number) {
  const result = await h.executeRawTool("minecraft_move_to", {
    turnLease: h.budgetLeases[turn],
    x: 2,
    y: 64,
    z: 1,
  });
  expect(JSON.parse(result.text)).toMatchObject({ status: "failed", reason: noPath });
}

async function queue(h: Harness, turn: number, x: number) {
  const result = await h.executeRawTool("minecraft_enqueue_actions", {
    turnLease: h.budgetLeases[turn],
    actions: [{ kind: "move_to", x, y: 64, z: 1, summary: "寻找小麦" }],
  });
  expect(JSON.parse(result.text)).toMatchObject({ status: "queued", count: 1 });
  await h.actionRunner.waitForIdle();
}

async function expectRecall(f: Awaited<ReturnType<typeof begin>>) {
  const { h, context, observed, walk, tp, atTeleport } = f;
  await vi.waitFor(() => expect(h.minecraft.chatLog.join("")).toContain("停止原任务"), {
    timeout: 2_000,
  });
  expect(walk).toHaveBeenCalledTimes(2);
  expect(observed).toEqual([context, context]);
  expect(tp).toHaveBeenCalledExactlyOnceWith("TestOwner", expect.any(AbortSignal));
  expect(atTeleport).toEqual([{ idle: true, hasTask: false }]);
  expect(h.taskTerminalReasons).toEqual(["failed"]);
  expect(h.taskController.current()).toBeNull();
  expect(h.minecraft.chatLog.filter((message) => message.includes("停止原任务"))).toHaveLength(1);
  expect(h.minecraft.chatLog.join("")).not.toContain("确认动作未能执行");
}

describe("navigation failures through the live tool and queue boundaries", () => {
  it("recalls once after two direct physical failures with a live task and nonzero world generation", async () => {
    const f = await begin();
    await direct(f.h, 0);
    expect(f.tp).not.toHaveBeenCalled();
    await direct(f.h, 0);
    await expectRecall(f);
  });

  it("stops a second failed direct move before a concurrently claimed queue item can run", async () => {
    const f = await begin();
    const { h, walk } = f;
    await direct(h, 0);
    const gate = Promise.withResolvers<void>();
    walk
      .mockImplementationOnce(async () => {
        await gate.promise;
        throw Object.assign(new Error("No path to the goal!"), { name: "NoPath" });
      })
      .mockResolvedValueOnce(undefined);
    const second = direct(h, 0);
    try {
      await vi.waitFor(() => expect(walk).toHaveBeenCalledTimes(2));
      const result = await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease: h.budgetLeases[0],
        actions: [{ kind: "move_to", x: 5, y: 64, z: 1, summary: "检查另一块麦田" }],
      });
      expect(JSON.parse(result.text)).toMatchObject({ status: "queued", count: 1 });
      await vi.waitFor(() => expect(h.actionQueue.snapshot().items.at(-1)?.status).toBe("running"));
    } finally {
      gate.resolve();
      await second;
    }
    await h.actionRunner.waitForIdle();
    await expectRecall(f);
    expect(h.actionQueue.snapshot().items).toMatchObject([{ status: "cancelled" }]);
  });

  it.each([2, 350])(
    "retains both NoPath failures across replanning for %i-block moves",
    async (x) => {
      const f = await begin();
      const { h, walk, tp } = f;
      for (const turn of [0, 1]) {
        await queue(h, turn, x);
        if (x === 350) {
          expect(h.actionQueue.snapshot().items.at(-1)?.status).toBe("waiting_permission");
          expect(walk).toHaveBeenCalledTimes(turn);
          h.codex.releaseTurnResult(turn, active);
          await h.untilExecutionSettled();
          const prompt = h.service
            .recentTranscript()
            .findLast((line) => line.text.includes("!allow "));
          const id = /!allow (\d+)/u.exec(prompt?.text ?? "")?.[1];
          expect(id).toBeDefined();
          expect(h.service.submitDesktopConfirmation("!allow " + id)).toBe(true);
        }
        if (turn === 0) {
          await h.untilCodexTurns(2);
          expect(walk).toHaveBeenCalledTimes(1);
          expect(tp).not.toHaveBeenCalled();
        }
      }
      await expectRecall(f);
      expect(h.actionQueue.snapshot().items).toMatchObject([
        { kind: "move_to", status: "failed", reason: noPath },
        { kind: "move_to", status: "failed", reason: noPath },
      ]);
      expect(h.codex.turnsFor("execution")).toHaveLength(2);
    },
  );

  it.each(["不可以传送，去找小麦", "走着去找小麦"])(
    "honors %s even when the normalized goal omits the restriction",
    async (text) => {
      const { h, context, observed, tp } = await begin(text);
      await direct(h, 0);
      await direct(h, 0);
      expect(observed).toEqual([context, context]);
      expect(h.taskController.isLeaseLive(context.taskLease)).toBe(true);
      expect(tp).not.toHaveBeenCalled();
    },
  );

  it("preserves a no-teleport instruction routed as chat between failed moves", async () => {
    const { h, context, observed, tp } = await begin();
    await direct(h, 0);
    await h.emitOwnerText("别传送");
    await h.untilCodexTurns(2);
    expect(h.minecraft.chatLog).toContain("好的，我知道了。");
    await direct(h, 1);
    expect(observed).toEqual([context, context]);
    expect(h.taskController.isLeaseLive(context.taskLease)).toBe(true);
    expect(tp).not.toHaveBeenCalled();
  });

  it("explains how to resume after a world change without teleporting or asking the model", async () => {
    const { h, tp } = await setup();
    h.minecraft.emit({ kind: "world_changed" });
    expect(h.service.submitOwnerMessage("过来")).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(
      () =>
        expect(h.service.recentTranscript()).toContainEqual(
          expect.objectContaining({ role: "companion", text: expect.stringContaining("恢复") }),
        ),
      { timeout: 2_000 },
    );
    expect(tp).not.toHaveBeenCalled();
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
  });
});
