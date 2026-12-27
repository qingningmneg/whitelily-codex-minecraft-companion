import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { RuntimeFacade } from "../../src/runtime/runtimeFacade.js";
import { TaskController } from "../../src/companion/taskController.js";
import { TaskControllerBudget } from "../../src/safety/taskBudget.js";
import { TaskLimitPreferenceStore } from "../../src/safety/taskLimitPreferenceStore.js";
import { taskLimitOverridesSchema } from "../../src/safety/taskLimitPreferences.js";

const suggested = {
  maxToolCalls: 64,
  maxBlockChanges: 32,
  maxHorizontalTravel: 96,
  maxDurationMs: 300_000,
  maxDangerousOperations: 4,
};

describe("desktop task limit controls", () => {
  it("persists just the owner's explicit fields and restores automatic values after restart", async () => {
    const root = await mkdtemp(join(tmpdir(), "wl-task-defaults-"));
    try {
      const store = new TaskLimitPreferenceStore(root);
      expect(await store.read()).toEqual({});
      const saved = await store.save({ maxToolCalls: 96, maxDangerousOperations: 0 });
      saved.maxToolCalls = 1;
      const next = new TaskLimitPreferenceStore(root);
      expect(await next.read()).toEqual({ maxToolCalls: 96, maxDangerousOperations: 0 });
      await expect(next.save({ maxToolCalls: 129 })).rejects.toThrow();
      expect((await next.read()).maxToolCalls).toBe(96);
      await next.save({});
      expect(await new TaskLimitPreferenceStore(root).read()).toEqual({});
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    { maxDurationMs: 999 },
    { maxDurationMs: 1_200_001 },
    { maxToolCalls: 0 },
    { maxToolCalls: 2.5 },
    { maxToolCalls: undefined },
    { maxBlockChanges: 257 },
    { maxHorizontalTravel: -1 },
    { maxDangerousOperations: 9 },
    { allowedActions: ["dig_block"] },
  ])("rejects malformed or out of range fields %j", (input) => {
    expect(taskLimitOverridesSchema.safeParse(input).success).toBe(false);
  });

  it("moves from 4/64 to 4/96 for the same lease and actually permits exactly 92 further calls", async () => {
    const budget = new TaskControllerBudget();
    let notify = () => {};
    const controller = new TaskController(budget, undefined, { onLimitsChanged: () => notify() });
    const change = vi.fn(controller.adjustTaskLimits.bind(controller));
    let waiting = false;
    const facade = new RuntimeFacade({
      lifecycle: { start: async () => {}, stop: async () => {} },
      task: {
        current: () => controller.current(),
        budget: () => controller.budgetSnapshot(),
        stop: (reason) => controller.stop(reason),
        status: () => (waiting ? "waiting_confirmation" : "running"),
        subscribe: (listener) => {
          notify = listener;
          return () => {
            notify = () => {};
          };
        },
        adjustLimits: change,
      },
    });
    await facade.start();
    const start = () =>
      controller.start({
        goal: "Collect food",
        expectedActions: ["get_state", "fish"],
        limits: suggested,
        stopCondition: "Stop after delivery",
      });
    try {
      const active = start();
      controller.restrict(active.lease, 1, { noHarvest: true, walkOnly: false });
      const consume = () =>
        controller.consume({ leaseId: active.id, kind: "get_state", now: Date.now() });
      for (let i = 0; i < 4; i++) expect(consume().ok).toBe(true);
      const task = facade.snapshot().task!;
      expect(task.budget.toolCalls).toBe(4);
      expect(task.id).not.toBe(active.id);
      const patch = { taskId: task.id, limits: { maxToolCalls: 96 } };
      waiting = true;
      expect(() => facade.adjustTaskLimits(patch)).toThrow();
      waiting = false;
      expect(() => facade.adjustTaskLimits({ ...patch, taskId: "task_old" })).toThrow();
      expect(change).not.toHaveBeenCalled();
      const events: string[] = [];
      const release = facade.subscribe((event) => {
        if (event.kind === "task") events.push(JSON.stringify(event));
      });
      expect(facade.adjustTaskLimits(patch)).toEqual({ ...suggested, maxToolCalls: 96 });
      release();
      expect(events).toHaveLength(1);
      expect(events[0]).not.toContain(active.id);
      expect(facade.snapshot().task).toMatchObject({
        id: task.id,
        startedAt: task.startedAt,
        effectiveLimits: { maxToolCalls: 96 },
        budget: { toolCalls: 4, limits: { maxToolCalls: 96 } },
      });
      expect(controller.current()?.constraints?.noHarvest).toBe(true);
      for (let i = 0; i < 92; i++) expect(consume().ok).toBe(true);
      expect(consume().ok).toBe(false);
      expect(budget.snapshot().stopReason).toBe("budget_exhausted");
      const replacement = start();
      expect(() => facade.adjustTaskLimits(patch)).toThrow();
      expect(controller.current()?.id).toBe(replacement.id);
      expect(budget.snapshot().limits).toEqual(suggested);
    } finally {
      controller.stop("owner_stop");
      await facade.stop("process_exit");
    }
  });
});
