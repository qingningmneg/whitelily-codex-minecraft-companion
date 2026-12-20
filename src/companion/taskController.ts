import {
  allowedByRestrictions,
  narrow,
  type Restrictions,
  type TaskConstraints,
} from "./taskCorrections.js";
import {
  effectiveTaskLimits,
  TaskControllerBudget,
  type TaskBudgetDecision,
  type TaskBudgetSnapshot,
  type TaskConsumption,
  type TaskLease,
  type TaskLimits,
  type TaskStopReason,
} from "../safety/taskBudget.js";
import { resourceGoalSchema, type ResourceGoal } from "../resources/resourceTypes.js";
import type { GameAction, Vec3 } from "../domain/types.js";
import { checkWalkRoute, type WalkRouteDecision } from "../safety/walkRoute.js";

export interface TaskDisclosure {
  goal: string;
  goalMode?: "normal_harvest" | "clear_plot";
  resourceGoal?: ResourceGoal;
  expectedActions: string[];
  limits: TaskLimits;
  stopCondition: string;
}

export interface ActiveTask {
  constraints?: TaskConstraints;
  id: string;
  lease: TaskLease;
  disclosure: TaskDisclosure;
  startedAt: string;
}

export interface CompletedTaskHandoff {
  readonly isCurrent: () => boolean;
}

export type TaskAuditEvent = "task_started" | "task_stopped";

interface TaskAuditSnapshot {
  startedAt: string;
  expectedActionCategoryCount: number;
  limits: TaskLimits;
}

export type TaskAuditData =
  (TaskAuditSnapshot & { reason?: never }) | (TaskAuditSnapshot & { reason: TaskStopReason });

export type TaskAuditCallback = (event: TaskAuditEvent, data: TaskAuditData) => void;

export interface TaskControllerDependencies {
  onLimitsChanged?: (task: ActiveTask) => void;
  onTerminal?: (reason: TaskStopReason, forceCleanup: boolean, task: ActiveTask) => void;
  ownerIdentityRevision?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

type TaskControllerConsumption = Omit<TaskConsumption, "lease"> & { leaseId: string };

const taskLimitKeys = [
  "maxToolCalls",
  "maxBlockChanges",
  "maxHorizontalTravel",
  "maxDurationMs",
  "maxDangerousOperations",
] as const;

const taskStopReasons = new Set<TaskStopReason>([
  "completed",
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
]);

export class TaskController {
  private authorityEpoch = {};
  private activeTask: ActiveTask | undefined;
  private completedTask:
    { readonly lease: Readonly<TaskLease>; readonly handoff: CompletedTaskHandoff } | undefined;
  private activeOwnerIdentityRevision: number | undefined;
  private inheritedBudget = false;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly terminalListeners = new Set<
    (reason: TaskStopReason, forceCleanup: boolean, task: ActiveTask) => void
  >();
  private readonly setTimer: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;

  constructor(
    private readonly budget = new TaskControllerBudget(),
    private readonly audit: TaskAuditCallback = () => undefined,
    private readonly dependencies: TaskControllerDependencies = {},
  ) {
    this.setTimer = dependencies.setTimer ?? setTimeout;
    this.clearTimer = dependencies.clearTimer ?? clearTimeout;
    this.budget.onInvalidated((reason) => this.finish(reason, true));
  }

  prepare(disclosure: TaskDisclosure, requested?: Partial<TaskLimits>): TaskDisclosure {
    const safeDisclosure = cloneAndValidateDisclosure(disclosure);
    const safeRequested = cloneAndValidateRequestedLimits(requested);
    return {
      ...safeDisclosure,
      limits: effectiveTaskLimits(safeRequested ?? safeDisclosure.limits),
    };
  }

  start(
    disclosure: TaskDisclosure,
    requested?: Partial<TaskLimits>,
    inherited?: TaskConstraints,
  ): ActiveTask {
    this.authorityEpoch = {};
    this.completedTask = undefined;
    this.reconcileBudget();
    if (this.activeTask) throw new Error("a task is already active");
    const safeDisclosure = this.prepare(disclosure, requested);
    if (inherited) {
      const left = inherited.expiresAt - this.budget.currentTime();
      if (left <= 0 || inherited.remaining.maxToolCalls <= 0) throw new Error("Task expired");
      for (const key of taskLimitKeys)
        safeDisclosure.limits[key] = Math.min(safeDisclosure.limits[key], inherited.remaining[key]);
      safeDisclosure.limits.maxDurationMs = Math.min(safeDisclosure.limits.maxDurationMs, left);
      safeDisclosure.expectedActions = safeDisclosure.expectedActions.filter((kind) =>
        allowedByRestrictions(kind, inherited),
      );
    }
    const lease = this.budget.begin(safeDisclosure.limits);
    try {
      if (lease.id.trim().length === 0) throw new Error("task lease id is invalid");
      const startedAt = new Date(lease.startedAt);
      if (Number.isNaN(startedAt.getTime())) throw new Error("task start time is invalid");
      const active: ActiveTask = {
        id: lease.id,
        lease: { ...lease },
        disclosure: {
          ...safeDisclosure,
          limits: { ...this.budget.snapshot().limits },
        },
        startedAt: startedAt.toISOString(),
      };
      if (inherited)
        active.constraints = { ...inherited, remaining: { ...active.disclosure.limits } };
      this.activeTask = active;
      this.inheritedBudget = inherited !== undefined;
      this.activeOwnerIdentityRevision = this.dependencies.ownerIdentityRevision?.();
      this.emitAudit("task_started", createTaskAuditData(active));
      this.scheduleDeadline(active);
      return cloneActiveTask(active);
    } catch (error) {
      this.budget.invalidate("failed");
      throw error;
    }
  }

  /** Owner-only update to a live task. The caller has already verified the world and public ID. */
  adjustTaskLimits(taskId: string, changes: Partial<TaskLimits>): TaskLimits {
    this.reconcileBudget();
    const active = this.activeTask;
    if (!active || active.id !== taskId) throw new Error("task lease is invalid");
    const previous = active.disclosure.limits;
    const { limits, remainingMs } = this.budget.adjustLimits(
      active.lease,
      changes,
      !this.inheritedBudget,
    );
    active.disclosure.limits = limits;
    if (active.constraints) {
      // Even an ordinary task carries a policy. Keep its action restrictions and scope;
      // a resumed parent can only narrow the remainder inherited from the prior lease.
      const updated = {
        ...active.constraints,
        expiresAt: active.lease.startedAt + limits.maxDurationMs,
        remaining: { ...limits },
      };
      active.constraints = this.inheritedBudget ? narrow(active.constraints, updated) : updated;
    }
    if (limits.maxDurationMs !== previous.maxDurationMs) {
      try {
        this.clearDeadline();
        this.scheduleDeadline(active, remainingMs);
      } catch (error) {
        this.finish("failed", false, true);
        throw error;
      }
    }
    try {
      this.dependencies.onLimitsChanged?.(cloneActiveTask(active));
    } catch {
      // Projection and logging callbacks cannot revoke an accepted adjustment.
    }
    return { ...limits };
  }

  consume(input: Omit<TaskConsumption, "lease"> & { leaseId: string }): TaskBudgetDecision {
    this.reconcileBudget();
    const active = this.activeTask;
    if (!active || !isConsumptionInput(input) || input.leaseId !== active.lease.id) {
      return { ok: false, reason: "task lease is invalid" };
    }
    const result = this.budget.consume({
      lease: { ...active.lease },
      kind: input.kind,
      now: input.now,
      ...(input.blockChanges === undefined ? {} : { blockChanges: input.blockChanges }),
      ...(input.horizontalTravel === undefined ? {} : { horizontalTravel: input.horizontalTravel }),
      ...(input.dangerousOperations === undefined
        ? {}
        : { dangerousOperations: input.dangerousOperations }),
    });
    const snapshot = this.budget.snapshot();
    if (!snapshot.active) this.finish(snapshot.stopReason ?? "failed", true);
    return result;
  }

  stop(reason: TaskStopReason): void {
    this.authorityEpoch = {};
    // Even an idle revocation must retire an earlier completion's handoff.
    this.completedTask = undefined;
    this.reconcileBudget();
    if (!taskStopReasons.has(reason)) {
      this.finish("failed");
      throw new Error("task stop reason is invalid");
    }
    this.finish(reason);
  }

  failClosed(): void {
    this.authorityEpoch = {};
    this.completedTask = undefined;
    this.reconcileBudget();
    this.finish("failed", false, true);
  }

  current(): ActiveTask | null {
    this.reconcileBudget();
    return this.activeTask ? cloneActiveTask(this.activeTask) : null;
  }

  /** Observes revocation even while idle; never creates a lease or resets a budget. */
  captureAuthorityEpoch(): () => boolean {
    this.reconcileBudget();
    const captured = this.authorityEpoch;
    return () => {
      this.reconcileBudget();
      return this.authorityEpoch === captured;
    };
  }

  captureCompletedTaskHandoff(lease: Readonly<TaskLease>): CompletedTaskHandoff | undefined {
    this.reconcileBudget();
    const completed = this.completedTask;
    if (
      this.activeTask ||
      !completed ||
      completed.lease.id !== lease.id ||
      completed.lease.startedAt !== lease.startedAt
    ) {
      return undefined;
    }
    return completed.handoff;
  }

  budgetSnapshot(): TaskBudgetSnapshot {
    return this.budget.snapshot();
  }

  isLeaseLive(lease: TaskLease): boolean {
    this.reconcileBudget();
    const active = this.activeTask;
    return (
      active !== undefined &&
      active.lease.id === lease.id &&
      active.lease.startedAt === lease.startedAt &&
      this.budget.isLeaseActive(lease)
    );
  }

  restrict(
    lease: TaskLease,
    sourceTurn: number,
    policy: Restrictions,
    newTotal?: number,
  ): ActiveTask {
    if (!this.isLeaseLive(lease)) throw new Error("Task lease is stale");
    const active = this.activeTask!;
    const constraints: TaskConstraints = {
      goalId: active.constraints?.goalId ?? JSON.stringify([lease.id, lease.startedAt]),
      sourceTurn,
      ...policy,
      expiresAt: lease.startedAt + active.disclosure.limits.maxDurationMs,
      remaining: { ...active.disclosure.limits },
    };
    active.constraints = active.constraints ? narrow(active.constraints, constraints) : constraints;
    active.disclosure.expectedActions = active.disclosure.expectedActions.filter((kind) =>
      allowedByRestrictions(kind, active.constraints),
    );
    if (newTotal !== undefined) {
      const original = active.disclosure.resourceGoal;
      if (!original) throw new Error("Missing original resource goal");
      active.disclosure.resourceGoal = resourceGoalSchema.parse({ ...original, count: newTotal });
      active.disclosure.goal = original.itemName + " × " + newTotal;
    }
    return cloneActiveTask(active);
  }

  walkRoute(lease: TaskLease, action: GameAction, origin?: Vec3): WalkRouteDecision {
    const destination = this.activeTask?.constraints?.walkDestination;
    if (!destination) return "unrestricted";
    return this.isLeaseLive(lease) ? checkWalkRoute(destination, action, origin) : "denied";
  }

  allowsTaskAction(lease: TaskLease, kind: string): boolean {
    return this.isLeaseLive(lease) && allowedByRestrictions(kind, this.activeTask?.constraints);
  }

  reserveAdditionalTravel(lease: TaskLease, horizontalTravel: number): TaskBudgetDecision {
    this.reconcileBudget();
    if (!this.isLeaseLive(lease)) return { ok: false, reason: "task lease is invalid" };
    const result = this.budget.consumeAdditionalTravel(
      { ...lease },
      this.budget.currentTime(),
      horizontalTravel,
    );
    const snapshot = this.budget.snapshot();
    if (!snapshot.active) this.finish(snapshot.stopReason ?? "failed", true);
    return result;
  }

  onTerminal(
    listener: (reason: TaskStopReason, forceCleanup: boolean, task: ActiveTask) => void,
  ): () => void {
    this.terminalListeners.add(listener);
    return () => this.terminalListeners.delete(listener);
  }

  private reconcileBudget(): void {
    if (!this.activeTask) return;
    if (this.activeOwnerIdentityRevision !== this.dependencies.ownerIdentityRevision?.()) {
      this.finish("owner_changed", false, true);
      return;
    }
    const snapshot = this.budget.snapshot();
    if (!snapshot.active) this.finish(snapshot.stopReason ?? "failed", true);
  }

  private finish(
    reason: TaskStopReason,
    budgetAlreadyStopped = false,
    forceTerminalCleanup = false,
  ): void {
    const active = this.activeTask;
    if (!active) return;
    this.authorityEpoch = {};
    this.activeTask = undefined;
    this.activeOwnerIdentityRevision = undefined;
    this.inheritedBudget = false;
    this.completedTask = undefined;
    if (reason === "completed") {
      const completed = Object.freeze({
        lease: Object.freeze({ ...active.lease }),
        handoff: Object.freeze({
          isCurrent: () => this.completedTask === completed && this.activeTask === undefined,
        }),
      });
      // Publish before any reentrant terminal observer; never restore it afterwards.
      this.completedTask = completed;
    }
    this.clearDeadline();
    if (!budgetAlreadyStopped) this.budget.invalidate(reason);
    try {
      this.dependencies.onTerminal?.(reason, forceTerminalCleanup, cloneActiveTask(active));
    } catch {
      // Terminal observers cannot affect task lifecycle or lease invalidation.
    }
    for (const listener of this.terminalListeners) {
      try {
        listener(reason, forceTerminalCleanup, cloneActiveTask(active));
      } catch {
        // Terminal observers cannot affect task lifecycle or lease invalidation.
      }
    }
    this.emitAudit("task_stopped", createTaskAuditData(active, reason));
  }

  private scheduleDeadline(
    active: ActiveTask,
    remainingMs = active.disclosure.limits.maxDurationMs,
  ): void {
    const leaseId = active.lease.id;
    const timer = this.setTimer(() => {
      if (this.deadlineTimer !== timer) return;
      this.deadlineTimer = undefined;
      if (this.activeTask?.lease.id !== leaseId) return;
      this.finish("timeout");
    }, remainingMs);
    this.deadlineTimer = timer;
    (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  }

  private clearDeadline(): void {
    const timer = this.deadlineTimer;
    this.deadlineTimer = undefined;
    if (timer !== undefined) this.clearTimer(timer);
  }

  private emitAudit(event: TaskAuditEvent, data: TaskAuditData): void {
    try {
      this.audit(event, cloneAuditData(data));
    } catch {
      // Audit observers cannot affect task lifecycle or lease invalidation.
    }
  }
}

function cloneAndValidateDisclosure(input: TaskDisclosure): TaskDisclosure {
  if (typeof input !== "object" || input === null) throw new Error("task disclosure is invalid");
  const candidate = input as unknown as Record<string, unknown>;
  const goal = candidate.goal;
  const stopCondition = candidate.stopCondition;
  const actionInput = candidate.expectedActions;
  if (typeof goal !== "string" || goal.trim().length === 0)
    throw new Error("task goal cannot be empty");
  if (typeof stopCondition !== "string" || stopCondition.trim().length === 0)
    throw new Error("task stop condition cannot be empty");
  if (!Array.isArray(actionInput)) throw new Error("task expected actions must be an array");
  const expectedActions = [...actionInput] as unknown[];
  if (expectedActions.length > 16) throw new Error("task expected actions cannot exceed 16 labels");
  if (expectedActions.some((label) => typeof label !== "string" || label.trim().length === 0)) {
    throw new Error("task expected action labels must be non-empty strings");
  }
  const limits = cloneAndValidateLimits(candidate.limits as TaskLimits);
  const resourceGoal =
    candidate.resourceGoal === undefined
      ? undefined
      : resourceGoalSchema.parse(candidate.resourceGoal);
  if (
    resourceGoal &&
    (!expectedActions.includes("get_inventory") ||
      (resourceGoal.origin === "self_craft" && !expectedActions.includes("craft_item")))
  )
    throw new Error("resource goal authority is invalid");
  if (
    candidate.goalMode !== undefined &&
    candidate.goalMode !== "normal_harvest" &&
    candidate.goalMode !== "clear_plot"
  )
    throw new Error("task goal mode is invalid");
  return {
    goal,
    ...(resourceGoal === undefined ? {} : { resourceGoal }),
    ...(candidate.goalMode === undefined ? {} : { goalMode: candidate.goalMode }),
    expectedActions: expectedActions as string[],
    limits,
    stopCondition,
  };
}

function cloneAndValidateLimits(input: TaskLimits): TaskLimits {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error("task limits are invalid");
  const candidate = input as unknown as Record<string, unknown>;
  const cloned: Record<string, number> = {};
  for (const key of taskLimitKeys) {
    const value = candidate[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error("task limits are invalid");
    cloned[key] = value;
  }
  return {
    maxToolCalls: cloned.maxToolCalls!,
    maxBlockChanges: cloned.maxBlockChanges!,
    maxHorizontalTravel: cloned.maxHorizontalTravel!,
    maxDurationMs: cloned.maxDurationMs!,
    maxDangerousOperations: cloned.maxDangerousOperations!,
  };
}

function cloneAndValidateRequestedLimits(
  input: Partial<TaskLimits> | undefined,
): Partial<TaskLimits> | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error("requested task limits are invalid");
  const values = input as Record<string, unknown>;
  const requested: Partial<Record<(typeof taskLimitKeys)[number], number>> = {};
  for (const key of Object.keys(values)) {
    if (!taskLimitKeys.includes(key as (typeof taskLimitKeys)[number]))
      throw new Error("requested task limits are invalid");
    const value = values[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
      throw new Error("requested task limits are invalid");
    requested[key as (typeof taskLimitKeys)[number]] = value;
  }
  return requested;
}

function isConsumptionInput(input: unknown): input is TaskControllerConsumption {
  if (typeof input !== "object" || input === null) return false;
  const candidate = input as Record<string, unknown>;
  return (
    typeof candidate.leaseId === "string" &&
    candidate.leaseId.trim().length > 0 &&
    typeof candidate.kind === "string" &&
    candidate.kind.trim().length > 0 &&
    typeof candidate.now === "number" &&
    Number.isFinite(candidate.now)
  );
}

function cloneActiveTask(task: ActiveTask): ActiveTask {
  return {
    id: task.id,
    ...(task.constraints ? { constraints: structuredClone(task.constraints) } : {}),
    lease: { ...task.lease },
    disclosure: {
      goal: task.disclosure.goal,
      ...(task.disclosure.resourceGoal === undefined
        ? {}
        : { resourceGoal: { ...task.disclosure.resourceGoal } }),
      ...(task.disclosure.goalMode === undefined ? {} : { goalMode: task.disclosure.goalMode }),
      expectedActions: [...task.disclosure.expectedActions],
      limits: { ...task.disclosure.limits },
      stopCondition: task.disclosure.stopCondition,
    },
    startedAt: task.startedAt,
  };
}

function cloneAuditData(data: TaskAuditData): TaskAuditData {
  const snapshot = {
    startedAt: data.startedAt,
    expectedActionCategoryCount: data.expectedActionCategoryCount,
    limits: { ...data.limits },
  };
  if ("reason" in data) return { ...snapshot, reason: data.reason };
  return snapshot;
}

function createTaskAuditData(task: ActiveTask, reason?: TaskStopReason): TaskAuditData {
  const snapshot = {
    startedAt: task.startedAt,
    expectedActionCategoryCount: task.disclosure.expectedActions.length,
    limits: { ...task.disclosure.limits },
  };
  return reason === undefined ? snapshot : { ...snapshot, reason };
}
