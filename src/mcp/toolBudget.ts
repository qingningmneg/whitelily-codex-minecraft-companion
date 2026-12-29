import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { GAME_ACTION_KINDS } from "../domain/types.js";
import {
  TaskControllerBudget,
  type TaskBudgetDecision,
  type TaskLease,
} from "../safety/taskBudget.js";

export const TOOL_ACTION_KINDS = [
  ...GAME_ACTION_KINDS,
  "get_state",
  "find_block",
  "inspect_block",
  "find_blocks",
  "get_furnace_state",
  "search_resources",
  "assess_resources",
  "get_inventory",
  "get_recipe",
  "get_crafting_plan",
  "ask_owner",
] as const;
export type ToolActionKind = (typeof TOOL_ACTION_KINDS)[number] | "transfer_item";

export interface TrustedToolConsumption {
  blockChanges?: 0 | 1;
  horizontalTravel?: number;
  dangerousOperations?: 0 | 1;
}

export interface TurnToolAuthorization {
  readonly allowedActions?: readonly ToolActionKind[];
  /** Optional filter on a read-only query. Never grants permission for a tool. */
  readonly singleBlock?: string;
}

export interface TurnToolBudgetSnapshot {
  active: boolean;
  ended: boolean;
  totalCalls: number;
  attemptedDigCount: number;
  attemptedPlaceCount: number;
  cumulativeHorizontalTravel: number;
}

export type BudgetConsumeResult =
  | { ok: true; snapshot: TurnToolBudgetSnapshot }
  | {
      ok: false;
      reason:
        | "tool turn has not begun"
        | "tool turn has ended"
        | "tool turn lease is invalid"
        | "tool action is not allowed"
        | "tool call budget exhausted";
    };

export class TurnToolBudget {
  private activity?: { lease: string; enter: () => () => void } | undefined;
  observeTools(lease: string, enter: () => () => void): () => void {
    const observer = { lease, enter };
    this.activity = observer;
    return () => {
      if (this.activity === observer) this.activity = undefined;
    };
  }
  // A transport request is not itself permission to pause model waiting. Share
  // this scope only across the async chain of its own admission and dispatch.
  private readonly calls = new AsyncLocalStorage<{
    lease: string;
    exit?: () => void;
    closed: boolean;
  }>();
  async runTool<T>(lease: string, operation: () => Promise<T>): Promise<T> {
    const call: { lease: string; exit?: () => void; closed: boolean } = { lease, closed: false };
    return this.calls.run(call, async () => {
      try {
        return await operation();
      } finally {
        call.closed = true;
        call.exit?.();
      }
    });
  }
  /** A trusted caller starts timing only after its authorization succeeds. */
  enterTool(lease: string): () => void {
    return this.activity?.lease === lease && this.currentTaskLease(lease)
      ? this.activity.enter()
      : () => {};
  }
  admitTool(lease?: string): void {
    const call = this.calls.getStore();
    if (!call || call.closed || call.exit || call.lease !== lease) return;
    call.exit = this.enterTool(call.lease);
  }

  private readonly endListeners = new Set<() => void>();
  onInvalidated(listener: () => void): () => void {
    this.endListeners.add(listener);
    const unsubscribeTask = this.taskBudget.onInvalidated(listener);
    return () => {
      this.endListeners.delete(listener);
      unsubscribeTask();
    };
  }
  private active = false;
  private ended = false;
  private totalCalls = 0;
  private attemptedDigCount = 0;
  private attemptedPlaceCount = 0;
  private cumulativeHorizontalTravel = 0;
  private activeLease: string | undefined;
  private taskLease: TaskLease | undefined;
  private ownsTaskLease = false;
  private allowedActions: ReadonlySet<ToolActionKind> | undefined;
  private singleBlock: string | undefined;

  constructor(private readonly taskBudget = new TaskControllerBudget()) {}

  begin(taskLease?: TaskLease, authorization: TurnToolAuthorization = {}): string {
    if (this.active) throw new Error("tool turn is already active");
    this.active = true;
    this.ended = false;
    this.totalCalls = 0;
    this.attemptedDigCount = 0;
    this.attemptedPlaceCount = 0;
    this.cumulativeHorizontalTravel = 0;
    this.taskLease = taskLease ?? this.taskBudget.begin();
    this.ownsTaskLease = taskLease === undefined;
    this.singleBlock = authorization.singleBlock;
    if (authorization.allowedActions === undefined) {
      this.allowedActions = undefined;
    } else {
      const allowedActions = new Set<ToolActionKind>(authorization.allowedActions);
      if (allowedActions.has("find_blocks")) allowedActions.add("find_block");
      this.allowedActions = allowedActions;
    }
    this.activeLease = randomBytes(32).toString("base64url");
    return this.activeLease;
  }

  end(): void {
    if (!this.active) return;
    this.active = false;
    this.activity = undefined;
    this.ended = true;
    this.activeLease = undefined;
    this.singleBlock = undefined;
    for (const listener of [...this.endListeners]) listener();
    if (this.ownsTaskLease) this.taskBudget.invalidate("completed");
    this.taskLease = undefined;
    this.ownsTaskLease = false;
    this.allowedActions = undefined;
  }

  checkLease(lease?: string): BudgetConsumeResult {
    if (!this.active) {
      return { ok: false, reason: this.ended ? "tool turn has ended" : "tool turn has not begun" };
    }
    if (lease === undefined || lease !== this.activeLease || this.taskLease === undefined) {
      return { ok: false, reason: "tool turn lease is invalid" };
    }
    return { ok: true, snapshot: this.snapshot() };
  }

  currentTaskLease(lease?: string): TaskLease | undefined {
    if (!this.checkLease(lease).ok || !this.taskLease) return undefined;
    return this.taskBudget.isLeaseActive(this.taskLease) ? { ...this.taskLease } : undefined;
  }

  authorizedActions(lease?: string): readonly ToolActionKind[] {
    if (!this.checkLease(lease).ok) return [];
    return this.allowedActions === undefined ? [...TOOL_ACTION_KINDS] : [...this.allowedActions];
  }

  queryBlockFilter(lease: string): string | undefined {
    return this.singleBlock && this.currentTaskLease(lease) ? this.singleBlock : undefined;
  }

  consume(
    kind: ToolActionKind,
    lease?: string,
    trustedConsumption: TrustedToolConsumption = {},
  ): BudgetConsumeResult {
    const authorization = this.checkLease(lease);
    if (!authorization.ok) return authorization;
    if (this.allowedActions !== undefined && !this.allowedActions.has(kind)) {
      return { ok: false, reason: "tool action is not allowed" };
    }
    const taskLease = this.taskLease;
    if (!taskLease) return { ok: false, reason: "tool turn lease is invalid" };
    const taskResult = this.taskBudget.consume({
      lease: taskLease,
      kind,
      now: this.taskBudget.currentTime(),
      ...(trustedConsumption.blockChanges === undefined
        ? {}
        : { blockChanges: trustedConsumption.blockChanges }),
      ...(trustedConsumption.horizontalTravel === undefined
        ? {}
        : { horizontalTravel: trustedConsumption.horizontalTravel }),
      ...(trustedConsumption.dangerousOperations === undefined
        ? {}
        : { dangerousOperations: trustedConsumption.dangerousOperations }),
    });
    if (!taskResult.ok) {
      return {
        ok: false,
        reason:
          taskResult.reason === "task lease is invalid" &&
          this.taskBudget.snapshot().stopReason !== "budget_exhausted"
            ? "tool turn lease is invalid"
            : "tool call budget exhausted",
      };
    }

    this.admitTool(lease);
    this.totalCalls += 1;
    if (kind === "dig_block") this.attemptedDigCount += 1;
    if (kind === "place_block") this.attemptedPlaceCount += 1;
    return { ok: true, snapshot: this.snapshot() };
  }

  consumeQueuedActions(
    kinds: readonly ToolActionKind[],
    lease?: string,
    trustedConsumption: {
      blockChanges?: number;
      horizontalTravel?: number;
      dangerousOperations?: number;
    } = {},
  ): BudgetConsumeResult {
    return this.evaluateQueuedActions(kinds, lease, trustedConsumption, true);
  }

  preflightQueuedActions(
    kinds: readonly ToolActionKind[],
    lease?: string,
    trustedConsumption: {
      blockChanges?: number;
      horizontalTravel?: number;
      dangerousOperations?: number;
    } = {},
  ): BudgetConsumeResult {
    return this.evaluateQueuedActions(kinds, lease, trustedConsumption, false);
  }

  private evaluateQueuedActions(
    kinds: readonly ToolActionKind[],
    lease: string | undefined,
    trustedConsumption: {
      blockChanges?: number;
      horizontalTravel?: number;
      dangerousOperations?: number;
    },
    commit: boolean,
  ): BudgetConsumeResult {
    const authorization = this.checkLease(lease);
    if (!authorization.ok) return authorization;
    if (kinds.length === 0) return { ok: false, reason: "tool action is not allowed" };
    if (
      this.allowedActions !== undefined &&
      kinds.some((kind) => !this.allowedActions!.has(kind))
    ) {
      return { ok: false, reason: "tool action is not allowed" };
    }
    const taskLease = this.taskLease;
    if (!taskLease) return { ok: false, reason: "tool turn lease is invalid" };
    const taskInput = {
      lease: taskLease,
      kind: "enqueue_actions",
      now: this.taskBudget.currentTime(),
      ...(trustedConsumption.blockChanges === undefined
        ? {}
        : { blockChanges: trustedConsumption.blockChanges }),
      ...(trustedConsumption.horizontalTravel === undefined
        ? {}
        : { horizontalTravel: trustedConsumption.horizontalTravel }),
      ...(trustedConsumption.dangerousOperations === undefined
        ? {}
        : { dangerousOperations: trustedConsumption.dangerousOperations }),
    };
    const taskResult = commit
      ? this.taskBudget.consume(taskInput)
      : this.taskBudget.preflight(taskInput);
    if (!taskResult.ok) return { ok: false, reason: "tool call budget exhausted" };
    this.admitTool(lease);
    if (commit) {
      this.totalCalls += 1;
      this.attemptedDigCount += kinds.filter((kind) => kind === "dig_block").length;
      this.attemptedPlaceCount += kinds.filter((kind) => kind === "place_block").length;
      if (trustedConsumption.horizontalTravel !== undefined) {
        this.recordHorizontalTravel(trustedConsumption.horizontalTravel);
      }
    }
    return { ok: true, snapshot: this.snapshot() };
  }

  unconfirmedTravel(): number {
    return this.taskBudget.unconfirmedTravel();
  }

  reserveExtraQueuedTravel(
    taskLease: TaskLease,
    originatingTurn: string,
    extra: number,
  ): TaskBudgetDecision {
    const result = this.taskBudget.consumeAdditionalTravel(
      taskLease,
      this.taskBudget.currentTime(),
      extra,
      "queued",
    );
    if (result.ok && this.activeLease === originatingTurn) this.recordHorizontalTravel(extra);
    return result;
  }

  /**
   * Release unused physical reservations. A queued action may outlive its turn,
   * so refund the task under its original lease and only adjust the originating
   * turn if still active. Calls and attempted edits remain charged.
   */
  refundQueuedActions(
    taskLease: TaskLease,
    trustedConsumption: {
      blockChanges?: number;
      horizontalTravel?: number;
      dangerousOperations?: number;
    } = {},
    originatingTurn?: string,
  ): boolean {
    const result = this.taskBudget.refund({
      lease: taskLease,
      kind: "release_queued_actions",
      now: this.taskBudget.currentTime(),
      ...(trustedConsumption.blockChanges === undefined
        ? {}
        : { blockChanges: trustedConsumption.blockChanges }),
      ...(trustedConsumption.horizontalTravel === undefined
        ? {}
        : { horizontalTravel: trustedConsumption.horizontalTravel }),
      ...(trustedConsumption.dangerousOperations === undefined
        ? {}
        : { dangerousOperations: trustedConsumption.dangerousOperations }),
    });
    if (result.ok && originatingTurn !== undefined && this.activeLease === originatingTurn) {
      this.cumulativeHorizontalTravel = Math.max(
        0,
        this.cumulativeHorizontalTravel - (trustedConsumption.horizontalTravel ?? 0),
      );
    }
    return result.ok;
  }

  consumeQueueControl(lease?: string): BudgetConsumeResult {
    const authorization = this.checkLease(lease);
    if (!authorization.ok) return authorization;
    const taskLease = this.taskLease;
    if (!taskLease) return { ok: false, reason: "tool turn lease is invalid" };
    const taskResult = this.taskBudget.consume({
      lease: taskLease,
      kind: "queue_control",
      now: this.taskBudget.currentTime(),
    });
    if (!taskResult.ok) return { ok: false, reason: "tool call budget exhausted" };
    this.admitTool(lease);
    this.totalCalls += 1;
    return { ok: true, snapshot: this.snapshot() };
  }

  recordHorizontalTravel(distance: number): void {
    if (!this.active) return;
    if (distance < 0) throw new Error("travel distance cannot be negative");
    if (!Number.isFinite(distance)) {
      this.cumulativeHorizontalTravel = Infinity;
      return;
    }
    const total = this.cumulativeHorizontalTravel + distance;
    this.cumulativeHorizontalTravel = Number.isFinite(total) ? total : Infinity;
  }

  snapshot(): TurnToolBudgetSnapshot {
    return {
      active: this.active,
      ended: this.ended,
      totalCalls: this.totalCalls,
      attemptedDigCount: this.attemptedDigCount,
      attemptedPlaceCount: this.attemptedPlaceCount,
      cumulativeHorizontalTravel: this.cumulativeHorizontalTravel,
    };
  }
}
