import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TaskController,
  type ActiveTask,
  type TaskAuditCallback,
  type TaskDisclosure,
} from "../../src/companion/taskController.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import {
  HARD_TASK_LIMITS,
  TaskControllerBudget,
  type TaskStopReason,
} from "../../src/safety/taskBudget.js";

const disclosure: TaskDisclosure = {
  goal: "collect four oak logs",
  expectedActions: ["get_state", "find_block", "move_to", "dig_block"],
  limits: { ...HARD_TASK_LIMITS },
  stopCondition: "four logs are collected or the owner stops the task",
};

const requestedLimitFields = [
  "maxToolCalls",
  "maxBlockChanges",
  "maxHorizontalTravel",
  "maxDurationMs",
  "maxDangerousOperations",
] as const;

const invalidRequestedLimitCases = requestedLimitFields.flatMap((field) => [
  { field, label: "NaN", value: Number.NaN },
  { field, label: "positive Infinity", value: Number.POSITIVE_INFINITY },
  { field, label: "negative Infinity", value: Number.NEGATIVE_INFINITY },
  { field, label: "negative value", value: -1 },
]);

function fixedController(audit?: TaskAuditCallback): TaskController {
  return new TaskController(
    new TaskControllerBudget({
      now: () => Date.parse("2026-07-27T08:00:00.000Z"),
      randomId: () => "task-lease-1",
    }),
    audit,
  );
}

describe("TaskController", () => {
  it("idle→task→idle cannot revive a captured epoch even when lease strings and time repeat", () => {
    const controller = fixedController();
    const before = controller.budgetSnapshot();
    const current = controller.captureAuthorityEpoch();
    expect(current()).toBe(true);
    expect(controller.budgetSnapshot()).toEqual(before);
    controller.start(disclosure);
    controller.stop("completed");
    expect(controller.current()).toBeNull();
    expect(current()).toBe(false);
    const after = controller.captureAuthorityEpoch();
    controller.start(disclosure);
    controller.stop("completed");
    expect(after()).toBe(false);
  });

  it.each(["stop", "failClosed"])(
    "idle %s revokes an epoch without beginning a lease or resetting any budget",
    (operation) => {
      const controller = fixedController();
      const before = controller.budgetSnapshot();
      const current = controller.captureAuthorityEpoch();
      if (operation === "stop") controller.stop("owner_stop");
      else controller.failClosed();
      expect(current()).toBe(false);
      expect(controller.current()).toBeNull();
      expect(controller.budgetSnapshot()).toEqual(before);
    },
  );
  describe("completed task handoff", () => {
    it("captures only the exact completed lease and retires its guard on a fresh start", () => {
      const controller = fixedController();
      const task = controller.start(disclosure);
      expect(controller.captureCompletedTaskHandoff(task.lease)).toBeUndefined();
      controller.stop("completed");
      expect(
        controller.captureCompletedTaskHandoff({ ...task.lease, id: "other-task" }),
      ).toBeUndefined();
      expect(
        controller.captureCompletedTaskHandoff({ ...task.lease, startedAt: 1 }),
      ).toBeUndefined();
      const handoff = controller.captureCompletedTaskHandoff(task.lease);
      expect(handoff?.isCurrent()).toBe(true);
      expect(controller.captureCompletedTaskHandoff(task.lease)).toBe(handoff);
      controller.start(disclosure);
      expect(handoff?.isCurrent()).toBe(false);
      controller.stop("completed");
      // Equal timestamp/id fixtures must not revive the old completion object.
      expect(handoff?.isCurrent()).toBe(false);
      expect(controller.captureCompletedTaskHandoff(task.lease)).not.toBe(handoff);
    });

    it.each<TaskStopReason>([
      "failed",
      "timeout",
      "budget_exhausted",
      "owner_stop",
      "emergency_stop",
      "disconnect",
      "world_changed",
      "owner_changed",
      "model_unavailable",
      "model_changed",
      "process_exit",
    ])("never offers a fresh handoff after %s", (reason) => {
      const controller = fixedController();
      const task = controller.start(disclosure);
      controller.stop(reason);
      expect(controller.captureCompletedTaskHandoff(task.lease)).toBeUndefined();
    });

    it.each(["stop", "failClosed", "invalid stop", "invalid start"])(
      "retires completion on an idle %s without emitting a fictitious terminal event",
      (operation) => {
        const audit = vi.fn();
        const controller = fixedController(audit);
        const task = controller.start(disclosure);
        controller.stop("completed");
        const handoff = controller.captureCompletedTaskHandoff(task.lease);
        if (operation === "stop") controller.stop("owner_stop");
        else if (operation === "failClosed") controller.failClosed();
        else if (operation === "invalid stop") {
          expect(() => controller.stop("unknown" as TaskStopReason)).toThrow();
        } else {
          expect(() => controller.start({ ...disclosure, goal: "" })).toThrow();
        }
        expect(handoff?.isCurrent()).toBe(false);
        expect(controller.captureCompletedTaskHandoff(task.lease)).toBeUndefined();
        expect(audit.mock.calls.map(([event]) => event)).toEqual(["task_started", "task_stopped"]);
      },
    );

    it("cannot resurrect completion after a synchronous terminal listener revokes it", () => {
      const controller = fixedController();
      controller.onTerminal(() => controller.stop("owner_stop"));
      const task = controller.start(disclosure);
      controller.stop("completed");
      expect(controller.captureCompletedTaskHandoff(task.lease)).toBeUndefined();
    });
  });

  it("retains only a validated high-level resource goal across disclosure clones", () => {
    const controller = fixedController();
    const resourceGoal = {
      itemName: "bread",
      count: 3,
      origin: "self_craft",
      maintenance: "restore_crop",
    } as const;
    const task = controller.start({
      ...disclosure,
      resourceGoal,
      expectedActions: ["get_inventory", "craft_item"],
    } as TaskDisclosure);
    expect(task.disclosure).toMatchObject({ resourceGoal });
    Object.assign(task.disclosure.resourceGoal!, { count: 4 });
    expect(controller.current()?.disclosure).toMatchObject({ resourceGoal: { count: 3 } });
    controller.stop("owner_stop");
    expect(() =>
      controller.start({
        ...disclosure,
        resourceGoal: { ...resourceGoal, action: "craft_item" },
      } as unknown as TaskDisclosure),
    ).toThrow();
  });
  it("preserves an internal clear_plot mode through validated disclosure clones", () => {
    const controller = fixedController();
    const active = controller.start({
      ...disclosure,
      expectedActions: ["harvest_crop"],
      goalMode: "clear_plot",
    } as TaskDisclosure);
    expect(active.disclosure).toMatchObject({ goalMode: "clear_plot" });
    expect(controller.current()?.disclosure).toMatchObject({ goalMode: "clear_plot" });
    controller.stop("owner_stop");
    expect(() =>
      controller.start({ ...disclosure, goalMode: "made-up" } as unknown as TaskDisclosure),
    ).toThrow();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("adjustTaskLimits", () => {
    it("updates an open tool turn and both projections without broadening the allowed actions", () => {
      const audit = vi.fn<TaskAuditCallback>();
      const budget = new TaskControllerBudget({ now: () => 100 });
      const observed = vi.fn();
      const onLimitsChanged = (task: ActiveTask) => {
        observed({ ...task.disclosure.limits }, budget.snapshot().limits);
        task.disclosure.limits.maxToolCalls = 88;
        throw new Error("observer failure");
      };
      const controller = new TaskController(budget, audit, { onLimitsChanged });
      const task = controller.start(disclosure, { maxToolCalls: 1, maxDurationMs: 3_000 });
      const policy = { noHarvest: true, walkOnly: true, walkDestination: { x: 1, y: 2, z: 3 } };
      const restricted = controller.restrict(task.lease, 7, policy);
      const turn = new TurnToolBudget(budget);
      const turnId = turn.begin(task.lease, { allowedActions: ["get_state"] });
      expect(turn.consume("get_state", turnId).ok).toBe(true);
      const limits = controller.adjustTaskLimits(task.id, {
        maxToolCalls: 2,
        maxDurationMs: 6_000,
      });
      const expected = { ...limits };
      limits.maxToolCalls = 99;
      expect(observed.mock.calls).toEqual([[expected, expected]]);
      expect(controller.current()).toEqual({
        ...restricted,
        disclosure: { ...restricted.disclosure, limits: expected },
        constraints: { ...restricted.constraints, expiresAt: 6_100, remaining: expected },
      });
      expect(controller.allowsTaskAction(task.lease, "dig_block")).toBe(false);
      expect(turn.consume("dig_block", turnId)).toEqual({
        ok: false,
        reason: "tool action is not allowed",
      });
      expect(turn.consume("get_state", turnId).ok).toBe(true);
      expect(turn.consume("get_state", turnId).ok).toBe(false);
      turn.end();
      expect(controller.current()).toBeNull();
      expect(audit.mock.calls.map(([event]) => event)).toEqual(["task_started", "task_stopped"]);
      expect(audit.mock.calls[1]?.[1]).toMatchObject({
        reason: "budget_exhausted",
        limits: expected,
      });
    });

    it("computes extended and shortened deadlines from the original start", () => {
      vi.useFakeTimers();
      const controller = new TaskController();
      const task = controller.start(disclosure, { maxDurationMs: 2000 });
      vi.advanceTimersByTime(1250);
      controller.adjustTaskLimits(task.id, { maxDurationMs: 4000 });
      vi.advanceTimersByTime(1000);
      expect(controller.isLeaseLive(task.lease)).toBe(true);
      controller.adjustTaskLimits(task.id, { maxDurationMs: 3000 });
      vi.advanceTimersByTime(749);
      expect(controller.isLeaseLive(task.lease)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(controller.current()).toBeNull();
      expect(controller.budgetSnapshot().stopReason).toBe("timeout");
    });

    it("refuses stale, changed-owner or terminated tasks without adjusting another lease", () => {
      let owner = 7;
      const onLimitsChanged = vi.fn();
      const controller = new TaskController(new TaskControllerBudget(), undefined, {
        ownerIdentityRevision: () => owner,
        onLimitsChanged,
      });
      const first = controller.start(disclosure);
      controller.stop("emergency_stop");
      expect(() => controller.adjustTaskLimits(first.id, { maxToolCalls: 20 })).toThrow();
      const next = controller.start(disclosure);
      expect(() => controller.adjustTaskLimits(first.id, { maxToolCalls: 20 })).toThrow();
      expect(controller.current()).toEqual(next);
      owner = 8;
      expect(() => controller.adjustTaskLimits(next.id, { maxToolCalls: 20 })).toThrow();
      expect(controller.budgetSnapshot().stopReason).toBe("owner_changed");
      expect(onLimitsChanged).not.toHaveBeenCalled();
    });

    it("cannot revive a task before a delayed timeout callback runs", () => {
      let now = 0;
      const onTerminal = vi.fn();
      const controller = new TaskController(
        new TaskControllerBudget({ now: () => now }),
        undefined,
        { onTerminal },
      );
      const task = controller.start(disclosure, { maxDurationMs: 1000 });
      now = 1000;
      expect(() => controller.adjustTaskLimits(task.id, { maxDurationMs: 2000 })).toThrow();
      expect(controller.current()).toBeNull();
      expect(onTerminal).toHaveBeenCalledTimes(1);
      expect(onTerminal).toHaveBeenCalledWith("timeout", false, task);
    });

    it("only narrows a resumed parent and never changes its original restrictions", () => {
      const controller = fixedController();
      const startedAt = Date.parse("2026-07-27T08:00:00.000Z");
      const inherited = {
        goalId: "transaction",
        sourceTurn: 3,
        noHarvest: true,
        walkOnly: true,
        remaining: { ...HARD_TASK_LIMITS, maxToolCalls: 3, maxDurationMs: 6000 },
        expiresAt: startedAt + 6000,
      };
      const task = controller.start(disclosure, undefined, inherited);
      for (const patch of [{ maxToolCalls: 4 }, { maxDurationMs: 7000 }]) {
        expect(() => controller.adjustTaskLimits(task.id, patch)).toThrow();
        expect(controller.current()).toEqual(task);
      }
      const remaining = controller.adjustTaskLimits(task.id, {
        maxToolCalls: 2,
        maxDurationMs: 4000,
      });
      expect(controller.current()?.constraints).toEqual({
        ...inherited,
        remaining,
        expiresAt: startedAt + 4000,
      });
      expect(controller.allowsTaskAction(task.lease, "dig_block")).toBe(false);
      controller.stop("owner_stop");
    });
  });

  it("allows only one active task", () => {
    const controller = fixedController();
    controller.start(disclosure);

    expect(() => controller.start(disclosure)).toThrow("a task is already active");
  });

  it("invalidates the active task when owner revision changes", () => {
    let identityRevision = 4;
    const audit = vi.fn<TaskAuditCallback>();
    const controller = new TaskController(
      new TaskControllerBudget({
        now: () => Date.parse("2026-07-27T08:00:00.000Z"),
        randomId: () => "task-lease-1",
      }),
      audit,
      { ownerIdentityRevision: () => identityRevision },
    );
    const active = controller.start(disclosure);

    identityRevision = 5;

    expect(controller.isLeaseLive(active.lease)).toBe(false);
    expect(controller.current()).toBeNull();
    expect(audit).toHaveBeenLastCalledWith(
      "task_stopped",
      expect.objectContaining({ reason: "owner_changed" }),
    );
  });

  it.each([
    "emergency_stop",
    "disconnect",
    "world_changed",
    "model_unavailable",
    "model_changed",
  ] as const)("invalidates tool work on %s", (reason) => {
    const controller = fixedController();
    const task = controller.start(disclosure);

    controller.stop(reason);

    expect(
      controller.consume({
        leaseId: task.lease.id,
        kind: "say",
        now: Date.parse("2026-07-27T08:00:01.000Z"),
      }),
    ).toEqual({ ok: false, reason: "task lease is invalid" });
    expect(controller.current()).toBeNull();
  });

  it("records model_changed as the final audit while revoking the active lease", () => {
    const audit = vi.fn<TaskAuditCallback>();
    const controller = fixedController(audit);
    const task = controller.start(disclosure);

    controller.stop("model_changed");

    expect(controller.isLeaseLive(task.lease)).toBe(false);
    expect(controller.current()).toBeNull();
    expect(audit).toHaveBeenLastCalledWith(
      "task_stopped",
      expect.objectContaining({ reason: "model_changed" }),
    );
  });

  it("matches only the complete currently live task capability", () => {
    const controller = fixedController();
    const task = controller.start(disclosure);

    expect(controller.isLeaseLive(task.lease)).toBe(true);
    expect(controller.isLeaseLive({ ...task.lease, startedAt: task.lease.startedAt + 1 })).toBe(
      false,
    );
    controller.stop("completed");
    expect(controller.isLeaseLive(task.lease)).toBe(false);
  });

  it("reserves additional confirmed travel against the same live task", () => {
    const controller = fixedController();
    const task = controller.start(disclosure, { maxHorizontalTravel: 5 });

    expect(controller.reserveAdditionalTravel(task.lease, 5).ok).toBe(true);
    expect(controller.reserveAdditionalTravel(task.lease, 1)).toEqual({
      ok: false,
      reason: "task budget exhausted",
    });
    expect(controller.current()).toBeNull();
  });

  it.each([
    [{ ...disclosure, goal: "" }, "task goal cannot be empty"],
    [{ ...disclosure, goal: " \t\n " }, "task goal cannot be empty"],
    [{ ...disclosure, stopCondition: "" }, "task stop condition cannot be empty"],
    [{ ...disclosure, stopCondition: " \t\n " }, "task stop condition cannot be empty"],
    [
      {
        ...disclosure,
        expectedActions: Array.from({ length: 17 }, (_, index) => `action-${index}`),
      },
      "task expected actions cannot exceed 16 labels",
    ],
    [
      { ...disclosure, expectedActions: ["get_state", " "] },
      "task expected action labels must be non-empty strings",
    ],
  ] as const)("rejects an ambiguous disclosure: %s", (invalid, message) => {
    const controller = fixedController();

    expect(() => controller.start(invalid as TaskDisclosure)).toThrow(message);
    expect(controller.current()).toBeNull();
  });

  it.each([
    [{ ...disclosure, expectedActions: "say" }, "task expected actions must be an array"],
    [
      { ...disclosure, limits: { ...disclosure.limits, maxToolCalls: Number.NaN } },
      "task limits are invalid",
    ],
    [{ ...disclosure, limits: null }, "task limits are invalid"],
  ])("rejects malformed disclosure structure before opening a lease", (invalid, message) => {
    const controller = fixedController();

    expect(() => controller.start(invalid as TaskDisclosure)).toThrow(message);
    expect(controller.current()).toBeNull();
  });

  it("rejects malformed requested limits before opening a lease", () => {
    const controller = fixedController();

    expect(() =>
      controller.start(disclosure, { maxToolCalls: "3" } as unknown as { maxToolCalls: number }),
    ).toThrow("requested task limits are invalid");
    expect(() =>
      controller.start(disclosure, { unknownLimit: 1 } as unknown as { maxToolCalls: number }),
    ).toThrow("requested task limits are invalid");
    expect(controller.current()).toBeNull();
  });

  it.each(invalidRequestedLimitCases)(
    "rejects $label for requested $field without opening or auditing a task",
    ({ field, value }) => {
      const events: string[] = [];
      const controller = new TaskController(
        new TaskControllerBudget({
          now: () => Date.parse("2026-07-27T08:00:00.000Z"),
          randomId: () => "task-lease-1",
        }),
        (event) => events.push(event),
      );

      expect(() => controller.start(disclosure, { [field]: value })).toThrow(
        "requested task limits are invalid",
      );
      expect(controller.current()).toBeNull();
      expect(events).toEqual([]);
    },
  );

  it("clones disclosure input and every active-task output", () => {
    const controller = fixedController();
    const input = structuredClone(disclosure);
    const started = controller.start(input, { maxToolCalls: 3 });

    input.goal = "mutated input";
    input.expectedActions.push("attack_hostile");
    input.limits.maxToolCalls = 999;
    started.disclosure.goal = "mutated started output";
    started.disclosure.expectedActions.push("place_block");
    started.disclosure.limits.maxToolCalls = 999;
    started.lease.id = "mutated lease";

    const firstCurrent = controller.current();
    expect(firstCurrent).toEqual({
      id: "task-lease-1",
      lease: {
        id: "task-lease-1",
        startedAt: Date.parse("2026-07-27T08:00:00.000Z"),
      },
      disclosure: {
        ...disclosure,
        expectedActions: [...disclosure.expectedActions],
        limits: { ...disclosure.limits, maxToolCalls: 3 },
      },
      startedAt: "2026-07-27T08:00:00.000Z",
    });

    if (!firstCurrent) throw new Error("expected an active task");
    firstCurrent.disclosure.goal = "mutated current output";
    firstCurrent.disclosure.expectedActions.splice(0);
    firstCurrent.disclosure.limits.maxDurationMs = 0;
    firstCurrent.lease.id = "mutated current lease";

    expect(controller.current()).toEqual({
      id: "task-lease-1",
      lease: {
        id: "task-lease-1",
        startedAt: Date.parse("2026-07-27T08:00:00.000Z"),
      },
      disclosure: {
        ...disclosure,
        expectedActions: [...disclosure.expectedActions],
        limits: { ...disclosure.limits, maxToolCalls: 3 },
      },
      startedAt: "2026-07-27T08:00:00.000Z",
    });
  });

  it("audits actual transitions once with reason and defensive data", () => {
    const events: Array<{ event: string; data: unknown }> = [];
    const observedLimits: number[] = [];
    const controller = fixedController((event, data) => {
      events.push({ event, data });
      observedLimits.push(data.limits.maxToolCalls);
      data.limits.maxToolCalls = 0;
    });

    const started = controller.start(disclosure);
    controller.stop("owner_stop");
    controller.stop("disconnect");

    expect(started.id).toBe("task-lease-1");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event: "task_started",
      data: {
        startedAt: "2026-07-27T08:00:00.000Z",
        expectedActionCategoryCount: 4,
        limits: { maxToolCalls: 0 },
      },
    });
    expect(events[1]).toMatchObject({
      event: "task_stopped",
      data: {
        startedAt: "2026-07-27T08:00:00.000Z",
        expectedActionCategoryCount: 4,
        limits: { maxToolCalls: 0 },
        reason: "owner_stop",
      },
    });
    expect(started).toMatchObject({
      id: "task-lease-1",
      lease: { id: "task-lease-1" },
      disclosure: { goal: disclosure.goal },
    });
    expect(observedLimits).toEqual([128, 128]);
  });

  it("keeps audit callback payloads free of task authority and private task text", () => {
    const records: Array<{ event: string; data: unknown }> = [];
    const controller = fixedController((event, data) => {
      records.push({ event, data: structuredClone(data) });
    });

    controller.start(disclosure, { maxToolCalls: 3 });
    controller.stop("owner_stop");

    expect(records).toEqual([
      {
        event: "task_started",
        data: {
          startedAt: "2026-07-27T08:00:00.000Z",
          expectedActionCategoryCount: 4,
          limits: { ...HARD_TASK_LIMITS, maxToolCalls: 3 },
        },
      },
      {
        event: "task_stopped",
        data: {
          startedAt: "2026-07-27T08:00:00.000Z",
          expectedActionCategoryCount: 4,
          limits: { ...HARD_TASK_LIMITS, maxToolCalls: 3 },
          reason: "owner_stop",
        },
      },
    ]);
    expect(JSON.stringify(records)).not.toMatch(
      /task-lease-1|collect four oak logs|stopCondition|expectedActions|"(?:task|lease|id)"\s*:/iu,
    );
  });

  it("fails closed on an invalid stop reason without letting audit errors escape", () => {
    const events: string[] = [];
    const controller = fixedController((event) => {
      events.push(event);
      throw new Error("audit sink failed");
    });
    const task = controller.start(disclosure);

    expect(() => controller.stop("ambiguous" as never)).toThrow("task stop reason is invalid");
    expect(controller.current()).toBeNull();
    expect(
      controller.consume({
        leaseId: task.lease.id,
        kind: "say",
        now: Date.parse("2026-07-27T08:00:01.000Z"),
      }),
    ).toEqual({ ok: false, reason: "task lease is invalid" });
    expect(events).toEqual(["task_started", "task_stopped"]);
  });

  it("audits budget exhaustion as the single stopping transition", () => {
    const events: string[] = [];
    const controller = fixedController((event) => events.push(event));
    const task = controller.start(disclosure, { maxToolCalls: 0 });

    expect(
      controller.consume({
        leaseId: task.lease.id,
        kind: "get_state",
        now: Date.parse("2026-07-27T08:00:01.000Z"),
      }),
    ).toEqual({ ok: false, reason: "task budget exhausted" });
    controller.stop("failed");

    expect(events).toEqual(["task_started", "task_stopped"]);
    expect(controller.current()).toBeNull();
  });

  it("invalidates state and completes synchronous cleanup before the stopped audit", () => {
    const order: string[] = [];
    let cleanupComplete = false;
    const budget = new TaskControllerBudget({
      now: () => Date.parse("2026-07-27T08:00:00.000Z"),
      randomId: () => "task-lease-1",
    });
    let controller!: TaskController;
    controller = new TaskController(budget, (event, data) => {
      if (event !== "task_stopped" || !("reason" in data)) return;
      order.push(
        `audit:${data.reason}:${cleanupComplete}:${budget.snapshot().active}:${controller.current() === null}`,
      );
    });
    controller.onTerminal((reason) => {
      order.push(`cleanup:${reason}`);
      cleanupComplete = true;
      controller.stop("owner_stop");
    });
    controller.start(disclosure);

    controller.stop("timeout");

    expect(order).toEqual(["cleanup:timeout", "audit:timeout:true:false:true"]);
  });

  it("provides a dedicated fail-closed capability without changing ordinary failed stops", () => {
    const forcedCleanup: boolean[] = [];
    const controller = fixedController();
    controller.onTerminal((_reason, forced) => forcedCleanup.push(forced));

    controller.start(disclosure);
    controller.stop("failed");
    controller.start(disclosure);
    controller.failClosed();

    expect(forcedCleanup).toEqual([false, true]);
    expect(controller.current()).toBeNull();
  });

  it("fires the deadline terminal hook without another consume call", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-27T08:00:00.000Z"));
    const events: string[] = [];
    const terminalReasons: string[] = [];
    const budget = new TaskControllerBudget({
      now: () => Date.now(),
      randomId: () => "task-lease-1",
    });
    const controller = new TaskController(
      budget,
      (event, data) => {
        events.push("reason" in data ? `${event}:${data.reason}` : event);
      },
      {
        onTerminal: (reason: string) => terminalReasons.push(reason),
      },
    );
    controller.start(disclosure, { maxDurationMs: 1_000 });

    await vi.advanceTimersByTimeAsync(1_000);

    expect(controller.current()).toBeNull();
    expect(budget.snapshot()).toMatchObject({ active: false, stopReason: "timeout" });
    expect(events).toEqual(["task_started", "task_stopped:timeout"]);
    expect(terminalReasons).toEqual(["timeout"]);
  });

  it.each(["completed", "owner_stop"] as const)(
    "clears the deadline after %s and ignores its stale callback during a later task",
    (reason) => {
      const callbacks = new Map<number, () => void>();
      const clearedTimers: number[] = [];
      let nextTimer = 1;
      let nextLease = 1;
      const budget = new TaskControllerBudget({
        now: () => Date.parse("2026-07-27T08:00:00.000Z"),
        randomId: () => `task-lease-${nextLease++}`,
      });
      const controller = new TaskController(budget, () => undefined, {
        setTimer: (callback) => {
          const timer = nextTimer++;
          callbacks.set(timer, callback);
          return timer as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: (timer) => {
          const id = timer as unknown as number;
          clearedTimers.push(id);
          callbacks.delete(id);
        },
      });
      const first = controller.start(disclosure, { maxDurationMs: 1_000 });
      const staleDeadline = callbacks.get(1);
      if (!staleDeadline) throw new Error("expected the first deadline callback");

      controller.stop(reason);
      const second = controller.start(disclosure, { maxDurationMs: 1_000 });
      staleDeadline();

      expect(clearedTimers).toContain(1);
      expect(controller.current()?.id).toBe(second.id);
      expect(controller.current()?.id).not.toBe(first.id);
      controller.stop("completed");
      expect(clearedTimers).toEqual([1, 2]);
    },
  );

  it("unrefs the production deadline handle", () => {
    const unref = vi.fn();
    const timer = { unref } as unknown as ReturnType<typeof setTimeout>;
    const controller = new TaskController(
      new TaskControllerBudget({
        now: () => Date.parse("2026-07-27T08:00:00.000Z"),
        randomId: () => "task-lease-1",
      }),
      () => undefined,
      {
        setTimer: () => timer,
        clearTimer: () => undefined,
      },
    );

    controller.start(disclosure);

    expect(unref).toHaveBeenCalledTimes(1);
    controller.stop("completed");
  });

  it("reconciles exhaustion consumed directly by the shared turn budget", () => {
    const events: Array<{ event: string; reason?: string }> = [];
    const taskBudget = new TaskControllerBudget({
      now: () => Date.parse("2026-07-27T08:00:00.000Z"),
      randomId: () => "task-lease-1",
    });
    const controller = new TaskController(taskBudget, (event, data) => {
      events.push({ event, ...("reason" in data ? { reason: data.reason } : {}) });
    });
    const turnBudget = new TurnToolBudget(taskBudget);
    const task = controller.start(disclosure, { maxToolCalls: 0 });
    const turnLease = turnBudget.begin(task.lease);

    expect(turnBudget.consume("get_state", turnLease)).toEqual({
      ok: false,
      reason: "tool call budget exhausted",
    });
    expect(events).toEqual([
      { event: "task_started" },
      { event: "task_stopped", reason: "budget_exhausted" },
    ]);
    expect(controller.current()).toBeNull();
    controller.stop("completed");
    expect(events).toHaveLength(2);
  });

  it("rejects malformed consumption without spending the active budget", () => {
    const controller = fixedController();
    const task = controller.start(disclosure, { maxToolCalls: 1 });

    expect(
      controller.consume({
        leaseId: "",
        kind: "say",
        now: Date.parse("2026-07-27T08:00:01.000Z"),
      }),
    ).toEqual({ ok: false, reason: "task lease is invalid" });
    expect(
      controller.consume({
        leaseId: task.lease.id,
        kind: "say",
        now: Date.parse("2026-07-27T08:00:01.000Z"),
      }).ok,
    ).toBe(true);
  });
});
