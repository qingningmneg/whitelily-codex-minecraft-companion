import { describe, expect, it } from "vitest";
import { TOOL_ACTION_KINDS, TurnToolBudget } from "../../src/mcp/toolBudget.js";
import {
  HARD_TASK_LIMITS,
  TaskControllerBudget,
  type TaskConsumption,
  type TaskStopReason,
} from "../../src/safety/taskBudget.js";

describe("TaskControllerBudget", () => {
  it("charges crafting plans across turns against the original calls and deadline", () => {
    expect(TOOL_ACTION_KINDS).toContain("get_crafting_plan");
    let now = 0;
    const task = new TaskControllerBudget({ now: () => now });
    const lease = task.begin({ maxToolCalls: 2, maxDurationMs: 1000 });
    const turn = new TurnToolBudget(task);
    const first = turn.begin(lease, { allowedActions: ["get_crafting_plan"] });
    expect(turn.consume("get_crafting_plan", first).ok).toBe(true);
    turn.end();
    const second = turn.begin(lease, { allowedActions: ["get_crafting_plan"] });
    expect(turn.consume("get_crafting_plan", second).ok).toBe(true);
    expect(task.snapshot()).toMatchObject({ toolCalls: 2, blockChanges: 0, horizontalTravel: 0 });
    expect(turn.consume("get_crafting_plan", second).ok).toBe(false);
    const nextTask = task.begin({ maxDurationMs: 1000 });
    turn.end();
    const nextTurn = turn.begin(nextTask, { allowedActions: ["get_crafting_plan"] });
    now = 1000;
    expect(turn.consume("get_crafting_plan", nextTurn).ok).toBe(false);
  });
  describe("live limit changes", () => {
    it("keeps charges, travel approvals, and pending reservations on the original lease", () => {
      const budget = new TaskControllerBudget({ now: () => 100 });
      const lease = budget.begin({ maxHorizontalTravel: 10, maxToolCalls: 12 });
      budget.consume({ lease, kind: "move_to", now: 100, horizontalTravel: 3 });
      budget.consumeAdditionalTravel(lease, 100, 2);
      budget.consumeAdditionalTravel(lease, 100, 4.5, "queued");
      const prior = budget.snapshot();
      const next = budget.adjustLimits(lease, { maxHorizontalTravel: 20 });
      expect(next.limits.maxToolCalls).toBe(12);
      next.limits.maxToolCalls = 99;
      expect(budget.snapshot()).toEqual({
        ...prior,
        limits: { ...prior.limits, maxHorizontalTravel: 20 },
      });
      expect(budget.isLeaseActive(lease)).toBe(true);
      expect(budget.unconfirmedTravel()).toBe(4.5);
      expect(
        budget.refund({ lease, kind: "cancel_queued", now: 100, horizontalTravel: 4.5 }).ok,
      ).toBe(true);
      expect(budget.unconfirmedTravel()).toBe(0);
      expect(budget.snapshot()).toMatchObject({ horizontalTravel: 5, toolCalls: 1 });
    });

    it("rejects stale leases, malformed changes, and over-limit totals atomically", () => {
      const budget = new TaskControllerBudget({ now: () => 100 });
      const lease = budget.begin({ maxToolCalls: 5 });
      const prior = budget.snapshot();
      for (const patch of [
        {},
        { extra: 3 },
        { maxToolCalls: 0 },
        { maxToolCalls: undefined },
        { maxToolCalls: 129 },
        { maxBlockChanges: -1 },
        { maxBlockChanges: 257 },
        { maxHorizontalTravel: 2.5 },
        { maxHorizontalTravel: 1025 },
        { maxDangerousOperations: 9 },
        { maxDurationMs: 999 },
        { maxDurationMs: 1_200_001 },
        { maxToolCalls: NaN },
        { maxToolCalls: Infinity },
      ]) {
        expect(() =>
          budget.adjustLimits(lease, patch as Partial<typeof HARD_TASK_LIMITS>),
        ).toThrow();
      }
      for (const stale of [
        { ...lease, id: "stale" },
        { ...lease, startedAt: 101 },
      ]) {
        expect(() => budget.adjustLimits(stale, { maxToolCalls: 6 })).toThrow();
      }
      expect(budget.snapshot()).toEqual(prior);
      budget.invalidate("disconnect");
      expect(() => budget.adjustLimits(lease, { maxToolCalls: 6 })).toThrow();
      expect(budget.snapshot().limits).toEqual(prior.limits);
    });

    it("refuses to erase usage or shorten the duration to the elapsed time", () => {
      let now = 100;
      const budget = new TaskControllerBudget({ now: () => now });
      const lease = budget.begin({ maxDurationMs: 5000 });
      budget.consume({
        lease,
        kind: "enqueue_actions",
        now,
        blockChanges: 2,
        horizontalTravel: 4.2,
        dangerousOperations: 1,
      });
      budget.consume({ lease, kind: "get_state", now });
      const prior = budget.snapshot();
      now += 2000;
      for (const patch of [
        { maxToolCalls: 1 },
        { maxBlockChanges: 1 },
        { maxDangerousOperations: 0 },
        { maxHorizontalTravel: 4 },
        { maxDurationMs: 2000 },
      ]) {
        expect(() => budget.adjustLimits(lease, { maxToolCalls: 4, ...patch })).toThrow(
          "below usage",
        );
        expect(budget.snapshot()).toEqual(prior);
      }
      const next = budget.adjustLimits(lease, {
        maxToolCalls: 2,
        maxBlockChanges: 2,
        maxHorizontalTravel: 5,
        maxDangerousOperations: 1,
        maxDurationMs: 2001,
      });
      expect(next.remainingMs).toBe(1);
      expect(budget.consume({ lease, kind: "get_state", now })).toMatchObject({
        ok: false,
        reason: "task budget exhausted",
      });
    });

    it.each([Number.NaN, 99, 200, 2100])(
      "cannot extend a rolled-back or expired clock at %s",
      (nowAtEdit) => {
        let now = 100;
        const budget = new TaskControllerBudget({ now: () => now });
        const lease = budget.begin({ maxDurationMs: 2000 });
        now = 300;
        budget.consume({ lease, kind: "say", now });
        now = nowAtEdit;
        expect(() => budget.adjustLimits(lease, { maxDurationMs: 6000 })).toThrow(
          "duration exhausted",
        );
        expect(budget.snapshot()).toMatchObject({
          active: false,
          stopReason: "timeout",
          toolCalls: 1,
          limits: { maxDurationMs: 2000 },
        });
      },
    );
  });

  it("clamps every requested value to the immutable hard limit", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    budget.begin({
      maxToolCalls: 999,
      maxBlockChanges: 999,
      maxHorizontalTravel: 999_999,
      maxDurationMs: 999_999_999,
      maxDangerousOperations: 999,
    });
    expect(budget.snapshot().limits).toEqual(HARD_TASK_LIMITS);
  });

  it("invalidates the lease and refuses all later calls", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin();
    budget.invalidate("emergency_stop");
    expect(budget.consume({ lease, kind: "say", now: 1 })).toEqual({
      ok: false,
      reason: "task lease is invalid",
    });
  });

  it("allows a long living task 128 tool calls and stops the 129th", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin();
    for (let index = 0; index < 128; index += 1) {
      expect(budget.consume({ lease, kind: "say", now: 1 }).ok).toBe(true);
    }
    expect(budget.consume({ lease, kind: "say", now: 1 }).ok).toBe(false);
  });

  it.each([
    [
      "block changes",
      { kind: "dig_block", blockChanges: 256, horizontalTravel: 0, dangerousOperations: 0 },
      { kind: "dig_block", blockChanges: 1, horizontalTravel: 0, dangerousOperations: 0 },
    ],
    [
      "horizontal travel",
      { kind: "move_to", blockChanges: 0, horizontalTravel: 1_024, dangerousOperations: 0 },
      { kind: "move_to", blockChanges: 0, horizontalTravel: 1, dangerousOperations: 0 },
    ],
    [
      "dangerous operations",
      { kind: "place_block", blockChanges: 0, horizontalTravel: 0, dangerousOperations: 8 },
      { kind: "place_block", blockChanges: 0, horizontalTravel: 0, dangerousOperations: 1 },
    ],
  ] as const)("enforces %s independently", (_name, allowed, overflow) => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin();
    expect(budget.consume({ lease, now: 1, ...allowed }).ok).toBe(true);
    expect(budget.consume({ lease, now: 1, ...overflow })).toEqual({
      ok: false,
      reason: "task budget exhausted",
    });
  });

  it("charges only additional confirmed travel without adding a second tool call", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin({ maxHorizontalTravel: 400 });
    expect(budget.consume({ lease, kind: "move_to", now: 1, horizontalTravel: 300 }).ok).toBe(true);

    expect(budget.consumeAdditionalTravel(lease, 2, 100).ok).toBe(true);
    expect(budget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      horizontalTravel: 400,
    });
    expect(budget.consumeAdditionalTravel(lease, 3, 1)).toEqual({
      ok: false,
      reason: "task budget exhausted",
    });
    expect(budget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 1,
      horizontalTravel: 400,
    });
  });

  it("refunds released resource reservations without refunding the tool call", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin({
      maxBlockChanges: 1,
      maxHorizontalTravel: 4,
      maxDangerousOperations: 1,
    });
    expect(
      budget.consume({
        lease,
        kind: "enqueue_actions",
        now: 1,
        blockChanges: 1,
        horizontalTravel: 4,
        dangerousOperations: 1,
      }).ok,
    ).toBe(true);

    expect(
      budget.refund({
        lease,
        kind: "release_queued_actions",
        now: 2,
        blockChanges: 1,
        horizontalTravel: 4,
        dangerousOperations: 1,
      }),
    ).toMatchObject({ ok: true });
    expect(budget.snapshot()).toMatchObject({
      active: true,
      stopReason: null,
      toolCalls: 1,
      blockChanges: 0,
      horizontalTravel: 0,
      dangerousOperations: 0,
    });
    expect(
      budget.consume({
        lease,
        kind: "till_soil",
        now: 3,
        blockChanges: 1,
        horizontalTravel: 4,
        dangerousOperations: 1,
      }).ok,
    ).toBe(true);
  });

  it("refuses excessive or unauthorized refunds without changing counters", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin();
    expect(budget.consume({ lease, kind: "enqueue_actions", now: 1, blockChanges: 1 }).ok).toBe(
      true,
    );

    expect(
      budget.refund({ lease, kind: "release_queued_actions", now: 2, blockChanges: 2 }),
    ).toEqual({ ok: false, reason: "task budget exhausted" });
    expect(
      budget.refund({ lease, kind: "release_queued_actions", now: 2, blockChanges: -1 }),
    ).toEqual({ ok: false, reason: "task budget exhausted" });
    expect(
      budget.refund({
        lease: { ...lease, id: "stale-lease" },
        kind: "release_queued_actions",
        now: 2,
        blockChanges: 1,
      }),
    ).toEqual({ ok: false, reason: "task lease is invalid" });
    expect(budget.refund(undefined as unknown as TaskConsumption)).toEqual({
      ok: false,
      reason: "task lease is invalid",
    });
    expect(budget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 1,
    });

    budget.invalidate("owner_stop");
    expect(
      budget.refund({ lease, kind: "release_queued_actions", now: 3, blockChanges: 1 }),
    ).toEqual({ ok: false, reason: "task lease is invalid" });
    expect(budget.snapshot()).toMatchObject({ active: false, blockChanges: 1 });
  });

  it("rejects malformed consumption input as an invalid lease without throwing", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    budget.begin();

    for (const input of [undefined, null, {}, { lease: null }, { lease: {} }]) {
      expect(budget.consume(input as TaskConsumption)).toEqual({
        ok: false,
        reason: "task lease is invalid",
      });
    }
  });

  it("allows a long living task to run until the twenty-minute boundary", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    const lease = budget.begin();

    expect(budget.consume({ lease, kind: "say", now: 1_200_000 - 1 }).ok).toBe(true);
    expect(budget.consume({ lease, kind: "say", now: 1_200_000 })).toEqual({
      ok: false,
      reason: "task duration exhausted",
    });
    expect(budget.snapshot()).toMatchObject({ active: false, stopReason: "timeout" });
  });

  it("allows only one active task", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    budget.begin();

    expect(() => budget.begin()).toThrow("task is already active");
  });

  it.each([Number.NaN, Infinity, -1])(
    "rejects non-finite or negative consumption without changing counters: %s",
    (blockChanges) => {
      const budget = new TaskControllerBudget({ now: () => 0 });
      const lease = budget.begin();
      const before = budget.snapshot();

      expect(budget.consume({ lease, kind: "dig_block", now: 1, blockChanges })).toEqual({
        ok: false,
        reason: "task budget exhausted",
      });
      expect(budget.snapshot()).toMatchObject({
        toolCalls: before.toolCalls,
        blockChanges: before.blockChanges,
        horizontalTravel: before.horizontalTravel,
        dangerousOperations: before.dangerousOperations,
      });
    },
  );

  it("returns immutable snapshot copies", () => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    budget.begin();
    const snapshot = budget.snapshot();

    expect(() => {
      snapshot.toolCalls = 99;
    }).toThrow(TypeError);
    expect(() => {
      snapshot.limits.maxToolCalls = 99;
    }).toThrow(TypeError);
    expect(budget.snapshot().limits.maxToolCalls).toBe(HARD_TASK_LIMITS.maxToolCalls);
  });

  it.each([
    "completed",
    "failed",
    "timeout",
    "budget_exhausted",
    "owner_stop",
    "emergency_stop",
    "disconnect",
    "world_changed",
    "model_unavailable",
    "model_changed",
    "process_exit",
  ] as const)("records the %s stop reason", (reason: TaskStopReason) => {
    const budget = new TaskControllerBudget({ now: () => 0 });
    budget.begin();

    budget.invalidate(reason);

    expect(budget.snapshot()).toMatchObject({ active: false, stopReason: reason });
  });
});
