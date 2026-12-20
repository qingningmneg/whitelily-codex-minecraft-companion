import { describe, expect, it } from "vitest";
import { GAME_ACTION_KINDS } from "../../src/domain/types.js";
import { TOOL_ACTION_KINDS, TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { TaskControllerBudget } from "../../src/safety/taskBudget.js";

describe("TurnToolBudget", () => {
  it("exposes every bounded living action and observation kind to task authorization", () => {
    expect(GAME_ACTION_KINDS).toEqual(
      expect.arrayContaining([
        "fish",
        "consume_item",
        "sleep_in_bed",
        "wake_up",
        "till_soil",
        "plant_crop",
        "harvest_crop",
      ]),
    );
    expect(TOOL_ACTION_KINDS).toEqual(expect.arrayContaining(["inspect_block", "find_blocks"]));
  });

  it("locally rejects actions outside a turn allowlist before spending task authority", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["get_state", "say", "look_at", "jump", "wait"],
    });

    expect(budget.consume("dig_block", turnLease)).toEqual({
      ok: false,
      reason: "tool action is not allowed",
    });
    expect(budget.consume("attack_hostile", turnLease)).toEqual({
      ok: false,
      reason: "tool action is not allowed",
    });
    expect(budget.snapshot().totalCalls).toBe(0);
    expect(taskBudget.snapshot()).toMatchObject({
      toolCalls: 0,
      blockChanges: 0,
      dangerousOperations: 0,
    });
    expect(budget.consume("say", turnLease).ok).toBe(true);
  });

  it("preflights an empty queued batch without mutating either budget", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);
    const beforeTurn = budget.snapshot();
    const beforeTask = taskBudget.snapshot();

    expect(budget.preflightQueuedActions([], turnLease)).toEqual({
      ok: false,
      reason: "tool action is not allowed",
    });
    expect(budget.snapshot()).toEqual(beforeTurn);
    expect(taskBudget.snapshot()).toEqual(beforeTask);
    expect(budget.consumeQueuedActions([], turnLease)).toEqual({
      ok: false,
      reason: "tool action is not allowed",
    });
    expect(budget.snapshot()).toEqual(beforeTurn);
    expect(taskBudget.snapshot()).toEqual(beforeTask);
  });

  it("matches aggregate queued budget rejection without mutating during preflight", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin({ maxBlockChanges: 1 });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, { allowedActions: ["dig_block"] });
    const beforeTurn = budget.snapshot();
    const beforeTask = taskBudget.snapshot();

    const input = {
      kinds: ["dig_block", "dig_block"] as const,
      trustedConsumption: { blockChanges: 2 },
    };
    expect(budget.preflightQueuedActions(input.kinds, turnLease, input.trustedConsumption)).toEqual(
      {
        ok: false,
        reason: "tool call budget exhausted",
      },
    );
    expect(budget.snapshot()).toEqual(beforeTurn);
    expect(taskBudget.snapshot()).toEqual(beforeTask);
    expect(budget.consumeQueuedActions(input.kinds, turnLease, input.trustedConsumption)).toEqual({
      ok: false,
      reason: "tool call budget exhausted",
    });
    expect(budget.snapshot()).toEqual(beforeTurn);
    expect(taskBudget.snapshot()).toMatchObject({
      active: false,
      stopReason: "budget_exhausted",
      toolCalls: 0,
      blockChanges: 0,
    });
  });

  it("refunds queued physical reservations after the model turn ends without refunding its call", () => {
    const taskBudget = new TaskControllerBudget({ now: () => 0 });
    const taskLease = taskBudget.begin({
      maxBlockChanges: 2,
      maxHorizontalTravel: 4,
      maxDangerousOperations: 1,
    });
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease, {
      allowedActions: ["till_soil", "plant_crop", "move_to"],
    });
    expect(
      budget.consumeQueuedActions(["till_soil", "plant_crop", "move_to"], turnLease, {
        blockChanges: 2,
        horizontalTravel: 4,
        dangerousOperations: 1,
      }).ok,
    ).toBe(true);
    expect(taskBudget.snapshot()).toMatchObject({
      toolCalls: 1,
      blockChanges: 2,
      horizontalTravel: 4,
      dangerousOperations: 1,
    });
    budget.end();

    expect(
      budget.refundQueuedActions(taskLease, {
        blockChanges: 2,
        horizontalTravel: 4,
        dangerousOperations: 1,
      }),
    ).toBe(true);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 0,
      horizontalTravel: 0,
      dangerousOperations: 0,
    });
    expect(budget.snapshot()).toMatchObject({
      active: false,
      ended: true,
      totalCalls: 1,
      cumulativeHorizontalTravel: 4,
    });

    expect(budget.refundQueuedActions(taskLease, { dangerousOperations: 1 })).toBe(false);
    expect(budget.refundQueuedActions({ ...taskLease, id: "stale" }, {})).toBe(false);
    expect(taskBudget.snapshot()).toMatchObject({
      active: true,
      toolCalls: 1,
      blockChanges: 0,
      dangerousOperations: 0,
    });
  });

  it("rejects every attempted call after the 128th with the legacy budget error", () => {
    const budget = new TurnToolBudget();
    const lease = budget.begin();

    for (let call = 0; call < 128; call += 1) expect(budget.consume("say", lease).ok).toBe(true);
    for (let call = 0; call < 2; call += 1) {
      expect(budget.consume("say", lease)).toEqual({
        ok: false,
        reason: "tool call budget exhausted",
      });
    }
  });

  it("tracks real attempted edits and saturates unsafe travel conservatively", () => {
    const budget = new TurnToolBudget();
    const lease = budget.begin();

    for (let call = 0; call < 32; call += 1) budget.consume("dig_block", lease);
    for (let call = 0; call < 32; call += 1) budget.consume("place_block", lease);
    budget.recordHorizontalTravel(Number.MAX_VALUE);
    budget.recordHorizontalTravel(Number.MAX_VALUE);

    expect(budget.snapshot()).toMatchObject({
      attemptedDigCount: 32,
      attemptedPlaceCount: 32,
      cumulativeHorizontalTravel: Infinity,
    });
  });

  it("rejects negative travel and saturates non-finite travel", () => {
    const budget = new TurnToolBudget();
    budget.begin();

    expect(() => budget.recordHorizontalTravel(-1)).toThrow("travel distance cannot be negative");
    budget.recordHorizontalTravel(Number.NaN);
    expect(budget.snapshot().cumulativeHorizontalTravel).toBe(Infinity);
  });

  it("refuses calls before begin and after end", () => {
    const budget = new TurnToolBudget();
    expect(budget.consume("say")).toEqual({ ok: false, reason: "tool turn has not begun" });
    budget.begin();
    budget.end();
    expect(budget.consume("say")).toEqual({ ok: false, reason: "tool turn has ended" });
  });

  it("rejects a canceled turn lease after a newer turn begins without spending the new budget", () => {
    const budget = new TurnToolBudget();
    const oldLease = budget.begin();
    expect(budget.consume("say", oldLease).ok).toBe(true);
    budget.end();

    const newLease = budget.begin();
    expect(newLease).not.toBe(oldLease);
    expect(budget.consume("say", oldLease)).toEqual({
      ok: false,
      reason: "tool turn lease is invalid",
    });
    expect(budget.snapshot().totalCalls).toBe(0);
    expect(budget.consume("say", newLease).ok).toBe(true);
  });

  it("checks turn authority without consuming either the turn or task budget", () => {
    const taskBudget = new TaskControllerBudget();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskBudget.begin());

    expect(budget.checkLease(turnLease).ok).toBe(true);
    expect(budget.checkLease("x".repeat(43))).toEqual({
      ok: false,
      reason: "tool turn lease is invalid",
    });
    expect(budget.snapshot().totalCalls).toBe(0);
    expect(taskBudget.snapshot().toolCalls).toBe(0);
  });

  it("exposes the live task capability only to its matching active turn", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);

    expect(budget.currentTaskLease(turnLease)).toEqual(taskLease);
    expect(budget.currentTaskLease("x".repeat(43))).toBeUndefined();
    taskBudget.invalidate("owner_stop");
    expect(budget.currentTaskLease(turnLease)).toBeUndefined();
  });

  it("delegates accepted calls to its supplied task lease", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);

    expect(budget.consume("say", turnLease).ok).toBe(true);
    expect(taskBudget.snapshot().toolCalls).toBe(1);
  });

  it("forwards trusted dangerous-operation consumption to its task lease", () => {
    const taskBudget = new TaskControllerBudget();
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);

    expect(budget.consume("place_block", turnLease, { dangerousOperations: 1 }).ok).toBe(true);
    expect(taskBudget.snapshot().dangerousOperations).toBe(1);
  });

  it("uses the task budget clock for supplied task leases", () => {
    let now = 0;
    const taskBudget = new TaskControllerBudget({ now: () => now });
    const taskLease = taskBudget.begin();
    const budget = new TurnToolBudget(taskBudget);
    const turnLease = budget.begin(taskLease);

    now = 1;
    expect(budget.consume("say", turnLease).ok).toBe(true);
  });
});
