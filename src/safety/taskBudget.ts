import { randomBytes } from "node:crypto";
import {
  TASK_LIMIT_CAPS,
  completeTaskLimitsSchema,
  taskLimitOverridesSchema,
} from "./taskLimitPreferences.js";

export interface TaskLimits {
  maxToolCalls: number;
  maxBlockChanges: number;
  maxHorizontalTravel: number;
  maxDurationMs: number;
  maxDangerousOperations: number;
}

export const HARD_TASK_LIMITS: Readonly<TaskLimits> = TASK_LIMIT_CAPS;

export type TaskStopReason =
  | "completed"
  | "failed"
  | "timeout"
  | "budget_exhausted"
  | "owner_stop"
  | "emergency_stop"
  | "disconnect"
  | "world_changed"
  | "owner_changed"
  | "model_unavailable"
  | "model_changed"
  | "process_exit";

export interface TaskLease {
  id: string;
  startedAt: number;
}

export interface TaskConsumption {
  lease: TaskLease;
  kind: string;
  now: number;
  blockChanges?: number;
  horizontalTravel?: number;
  dangerousOperations?: number;
}

export type TaskBudgetDecision =
  | { ok: true; snapshot: TaskBudgetSnapshot }
  | {
      ok: false;
      reason: "task lease is invalid" | "task duration exhausted" | "task budget exhausted";
    };

export interface TaskBudgetSnapshot {
  active: boolean;
  stopReason: TaskStopReason | null;
  limits: TaskLimits;
  toolCalls: number;
  blockChanges: number;
  horizontalTravel: number;
  dangerousOperations: number;
  startedAt: number | null;
}

export type TaskBudgetInvalidationListener = (reason: TaskStopReason) => void;

export function effectiveTaskLimits(requested: Partial<TaskLimits> = {}): TaskLimits {
  return {
    maxToolCalls: clampLimit(requested.maxToolCalls, HARD_TASK_LIMITS.maxToolCalls),
    maxBlockChanges: clampLimit(requested.maxBlockChanges, HARD_TASK_LIMITS.maxBlockChanges),
    maxHorizontalTravel: clampLimit(
      requested.maxHorizontalTravel,
      HARD_TASK_LIMITS.maxHorizontalTravel,
    ),
    maxDurationMs: clampLimit(requested.maxDurationMs, HARD_TASK_LIMITS.maxDurationMs),
    maxDangerousOperations: clampLimit(
      requested.maxDangerousOperations,
      HARD_TASK_LIMITS.maxDangerousOperations,
    ),
  };
}

export class TaskControllerBudget {
  private active = false;
  private stopReason: TaskStopReason | null = null;
  private limits: TaskLimits = { ...HARD_TASK_LIMITS };
  private toolCalls = 0;
  private blockChanges = 0;
  private horizontalTravel = 0;
  private confirmedHorizontalTravel = 0;
  private dangerousOperations = 0;
  private activeLease: TaskLease | undefined;
  private lastChargeOrAdjustmentAt = 0;
  private readonly invalidationListeners = new Set<TaskBudgetInvalidationListener>();

  constructor(
    private readonly dependencies: {
      now?: () => number;
      randomId?: () => string;
      onConsumed?: () => void;
    } = {},
  ) {}

  begin(requested: Partial<TaskLimits> = {}): TaskLease {
    if (this.active) throw new Error("task is already active");
    const startedAt = this.currentTime();
    if (!Number.isFinite(startedAt)) throw new Error("task start time is invalid");

    this.active = true;
    this.stopReason = null;
    this.limits = effectiveTaskLimits(requested);
    this.toolCalls = 0;
    this.blockChanges = 0;
    this.horizontalTravel = 0;
    this.confirmedHorizontalTravel = 0;
    this.dangerousOperations = 0;
    this.lastChargeOrAdjustmentAt = startedAt;
    this.activeLease = Object.freeze({ id: this.randomId(), startedAt });
    return { ...this.activeLease };
  }

  /** Replace totals in place. The turn lease and all outstanding reservations survive. */
  adjustLimits(
    lease: TaskLease,
    changes: Partial<TaskLimits>,
    allowIncrease = true,
  ): { limits: TaskLimits; remainingMs: number } {
    const patch = taskLimitOverridesSchema.parse(changes);
    if (!this.isLeaseActive(lease)) throw new Error("task lease is invalid");
    if (Object.keys(patch).length === 0) throw new Error("task limits are empty");
    const now = this.currentTime();
    const elapsed = now - lease.startedAt;
    if (
      !Number.isFinite(now) ||
      now < this.lastChargeOrAdjustmentAt ||
      elapsed >= this.limits.maxDurationMs
    ) {
      this.invalidate("timeout");
      throw new Error("task duration exhausted");
    }
    const next = { ...this.limits };
    for (const key of Object.keys(patch) as (keyof TaskLimits)[]) {
      const value = patch[key];
      if (value === undefined || (!allowIncrease && value > this.limits[key]))
        throw new Error("task limit change is invalid");
      next[key] = value;
    }
    completeTaskLimitsSchema.parse(next);
    if (
      next.maxDurationMs <= elapsed ||
      next.maxToolCalls < this.toolCalls ||
      next.maxBlockChanges < this.blockChanges ||
      next.maxHorizontalTravel < this.horizontalTravel ||
      next.maxDangerousOperations < this.dangerousOperations
    )
      throw new Error("task limits below usage");
    this.limits = next;
    this.lastChargeOrAdjustmentAt = now;
    return { limits: { ...next }, remainingMs: next.maxDurationMs - elapsed };
  }

  consume(input: TaskConsumption): TaskBudgetDecision {
    return this.evaluateConsumption(input, true);
  }

  preflight(input: TaskConsumption): TaskBudgetDecision {
    return this.evaluateConsumption(input, false);
  }

  /**
   * Releases resource consumption reserved for work that was cancelled before it began.
   * Tool calls remain charged, and a refund can never take a counter below zero.
   */
  refund(input: TaskConsumption): TaskBudgetDecision {
    if (!isTaskConsumptionShape(input)) return { ok: false, reason: "task lease is invalid" };
    const activeLease = this.activeLease;
    if (
      !this.active ||
      activeLease === undefined ||
      input.lease.id !== activeLease.id ||
      input.lease.startedAt !== activeLease.startedAt
    ) {
      return { ok: false, reason: "task lease is invalid" };
    }
    const blockChanges = consumptionValue(input.blockChanges);
    const horizontalTravel = consumptionValue(input.horizontalTravel);
    const dangerousOperations = consumptionValue(input.dangerousOperations);
    if (
      blockChanges === undefined ||
      horizontalTravel === undefined ||
      dangerousOperations === undefined ||
      blockChanges > this.blockChanges ||
      dangerousOperations > this.dangerousOperations ||
      horizontalTravel > this.horizontalTravel + 1e-9
    ) {
      return { ok: false, reason: "task budget exhausted" };
    }
    this.blockChanges -= blockChanges;
    this.horizontalTravel = Math.max(0, this.horizontalTravel - horizontalTravel);
    this.confirmedHorizontalTravel = Math.min(
      this.confirmedHorizontalTravel,
      this.horizontalTravel,
    );
    this.dangerousOperations -= dangerousOperations;
    this.notifyConsumed();
    return { ok: true, snapshot: this.snapshot() };
  }

  private evaluateConsumption(input: TaskConsumption, commit: boolean): TaskBudgetDecision {
    if (!isTaskConsumptionShape(input)) return { ok: false, reason: "task lease is invalid" };
    const activeLease = this.activeLease;
    if (
      !this.active ||
      activeLease === undefined ||
      input.lease.id !== activeLease.id ||
      input.lease.startedAt !== activeLease.startedAt
    ) {
      return { ok: false, reason: "task lease is invalid" };
    }
    if (!Number.isFinite(input.now) || input.now < activeLease.startedAt) {
      if (commit) this.invalidate("timeout");
      return { ok: false, reason: "task duration exhausted" };
    }
    if (input.now - activeLease.startedAt >= this.limits.maxDurationMs) {
      if (commit) this.invalidate("timeout");
      return { ok: false, reason: "task duration exhausted" };
    }

    const blockChanges = consumptionValue(input.blockChanges);
    const horizontalTravel = consumptionValue(input.horizontalTravel);
    const dangerousOperations = consumptionValue(input.dangerousOperations);
    if (
      blockChanges === undefined ||
      horizontalTravel === undefined ||
      dangerousOperations === undefined ||
      this.toolCalls + 1 > this.limits.maxToolCalls ||
      this.blockChanges + blockChanges > this.limits.maxBlockChanges ||
      this.horizontalTravel + horizontalTravel > this.limits.maxHorizontalTravel ||
      this.dangerousOperations + dangerousOperations > this.limits.maxDangerousOperations
    ) {
      if (commit) this.invalidate("budget_exhausted");
      return { ok: false, reason: "task budget exhausted" };
    }

    if (commit) {
      this.lastChargeOrAdjustmentAt = Math.max(this.lastChargeOrAdjustmentAt, input.now);
      this.toolCalls += 1;
      this.blockChanges += blockChanges;
      this.horizontalTravel += horizontalTravel;
      this.dangerousOperations += dangerousOperations;
      this.notifyConsumed();
    }
    return { ok: true, snapshot: this.snapshot() };
  }

  // The approval threshold follows the task through replans. A confirmed
  // segment starts a new window but does not replenish the hard task budget.
  unconfirmedTravel(): number {
    return this.horizontalTravel - this.confirmedHorizontalTravel;
  }

  consumeAdditionalTravel(
    lease: TaskLease,
    now: number,
    horizontalTravel: number,
    source: "confirmation" | "queued" = "confirmation",
  ): TaskBudgetDecision {
    if (!this.isLeaseActive(lease)) return { ok: false, reason: "task lease is invalid" };
    const activeLease = this.activeLease!;
    if (!Number.isFinite(now) || now < activeLease.startedAt) {
      this.invalidate("timeout");
      return { ok: false, reason: "task duration exhausted" };
    }
    if (now - activeLease.startedAt >= this.limits.maxDurationMs) {
      this.invalidate("timeout");
      return { ok: false, reason: "task duration exhausted" };
    }
    const additionalTravel = consumptionValue(horizontalTravel);
    if (
      additionalTravel === undefined ||
      this.horizontalTravel + additionalTravel > this.limits.maxHorizontalTravel
    ) {
      // The runner can still refund an undispatched reservation and replan.
      if (source === "confirmation") this.invalidate("budget_exhausted");
      return { ok: false, reason: "task budget exhausted" };
    }
    this.lastChargeOrAdjustmentAt = Math.max(this.lastChargeOrAdjustmentAt, now);
    this.horizontalTravel += additionalTravel;
    if (source === "confirmation") this.confirmedHorizontalTravel = this.horizontalTravel;
    if (additionalTravel > 0) this.notifyConsumed();
    return { ok: true, snapshot: this.snapshot() };
  }

  isLeaseActive(lease: TaskLease): boolean {
    const activeLease = this.activeLease;
    return (
      this.active &&
      activeLease !== undefined &&
      lease.id === activeLease.id &&
      lease.startedAt === activeLease.startedAt
    );
  }

  invalidate(reason: TaskStopReason): void {
    if (!this.active) return;
    this.active = false;
    this.stopReason = reason;
    this.activeLease = undefined;
    for (const listener of this.invalidationListeners) {
      try {
        listener(reason);
      } catch {
        // Invalidating a task lease must not depend on lifecycle observers.
      }
    }
  }

  onInvalidated(listener: TaskBudgetInvalidationListener): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  snapshot(): TaskBudgetSnapshot {
    return Object.freeze({
      active: this.active,
      stopReason: this.stopReason,
      limits: Object.freeze({ ...this.limits }),
      toolCalls: this.toolCalls,
      blockChanges: this.blockChanges,
      horizontalTravel: this.horizontalTravel,
      dangerousOperations: this.dangerousOperations,
      startedAt: this.activeLease?.startedAt ?? null,
    });
  }

  currentTime(): number {
    return (this.dependencies.now ?? Date.now)();
  }

  private randomId(): string {
    return (this.dependencies.randomId ?? (() => randomBytes(32).toString("base64url")))();
  }

  private notifyConsumed(): void {
    try {
      this.dependencies.onConsumed?.();
    } catch {
      // Budget accounting cannot depend on runtime projection observers.
    }
  }
}

function clampLimit(requested: number | undefined, hardLimit: number): number {
  if (requested === undefined) return hardLimit;
  if (Number.isNaN(requested)) return 0;
  if (requested === Infinity) return hardLimit;
  if (!Number.isFinite(requested)) return 0;
  return Math.min(Math.max(requested, 0), hardLimit);
}

function consumptionValue(value: number | undefined): number | undefined {
  if (value === undefined) return 0;
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function isTaskConsumptionShape(input: unknown): input is TaskConsumption {
  if (typeof input !== "object" || input === null) return false;
  const candidate = input as Record<string, unknown>;
  if (typeof candidate.kind !== "string" || typeof candidate.now !== "number") return false;
  if (typeof candidate.lease !== "object" || candidate.lease === null) return false;
  const lease = candidate.lease as Record<string, unknown>;
  return typeof lease.id === "string" && Number.isFinite(lease.startedAt);
}
