import type { GameAction, SafetyDecision, Vec3 } from "../domain/types.js";
import { isOreBlock, ORE_CONFIRM_REQUIRED } from "../minecraft/oreGuard.js";
import type {
  CampPickupStop,
  CampPostStep,
  FoodDelta,
  MinecraftPort,
  SmeltingOperation,
} from "../minecraft/minecraftPort.js";
import type { ConfirmationStore } from "../safety/confirmationStore.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import { WALK_TARGET_MISMATCH, type WalkRouteDecision } from "../safety/walkRoute.js";
import type { TaskBudgetDecision, TaskLease } from "../safety/taskBudget.js";

export interface ActionSafety {
  evaluate(action: GameAction, context: SafetyContext): SafetyDecision;
  evaluatePermanent(action: GameAction, context: SafetyContext): SafetyDecision;
}

export type ActionResult =
  | { status: "completed" }
  | { status: "cancelled" }
  | { status: "denied"; reason: string }
  | { status: "confirmation_required"; confirmationId: number; reason: string }
  | {
      status: "confirmation_invalid";
      reason: "missing" | "expired" | "wrong_operation" | "wrong_task";
    }
  | { status: "failed"; reason: string; worldMutated?: boolean };

export type ActionResultListener = (result: Readonly<ActionResult>) => void;

export interface AttributedActionResult {
  readonly action: GameAction;
  readonly taskLease?: TaskLease;
  readonly worldGeneration?: number;
  readonly result: ActionResult;
  readonly queueItemId?: string;
  readonly confirmationId?: number;
}

export interface ActionDispatchFence {
  /** Local stack preference only. Never part of a model action or confirmation. */
  readonly housePlanks?: true;
  /** Supplied only by the local timber routines, never by the model or a queued proposal. */
  readonly timberInventory?: true;
  /** A fixed endpoint for a single, budgeted leg of local owner following. */
  readonly ownerStep?: { bot: Vec3; owner: Vec3 };
  /** Only trusted local callers may constrain movement to a checked path. */
  readonly corridor?: readonly Vec3[];
  /** Local veto only for an ordinary, already authorized timber approach corridor. */
  readonly timberApproachSafe?: () => boolean;
  /** One cleared post, with a live local drop witness. Never taken from an action. */
  readonly campPickupStop?: CampPickupStop;
  /** A live veto for the approved south-to-centre camp return, never a new move. */
  readonly campEntrySafe?: () => boolean;
  readonly campPostStep?: CampPostStep;
  /** Never serialized. A queued, confirmed or model-supplied action alone cannot transfer items. */
  readonly ownerTransfer?: (signal: AbortSignal) => Promise<void>;
  /** Local, single-use capability bound to one target of the owner's approved preview. */
  readonly takeOrePickaxe?: (position: Vec3, blockName: string) => string | undefined;
  /** Re-read the local construction cell after Bridge preparation and before a block write. */
  readonly roadStillSafe?: () => boolean;
  /** Revocation only, while a local camp log dig is in flight. No new dispatch. */
  readonly campSwingSafe?: () => boolean;
  /** An escort can defend in place, never pursue a target off the checked path. */
  readonly guardInPlace?: boolean;
  readonly queueItemId?: string;
  isLive(): boolean;
}

export interface StopAllOptions {
  readonly preserveTask?: boolean;
}

/** Observes lines the companion sent through a `say` action (e.g. for the transcript). */
export type ActionSayListener = (message: string) => void;

export type ActionDispatchPreparation =
  | { readonly allowed: false; readonly reason: string }
  | {
      readonly allowed: true;
      /** Synchronous authority check at the last boundary before physical dispatch. */
      isApplicable?(): boolean;
      /** Last read-only precondition after the Bridge begins, before any SDK mutation. */
      beforeDispatch?(): Promise<void>;
      observeFoodDelta?(delta: FoodDelta): void;
      settle(result: ActionResult, dispatched: boolean): Promise<void>;
    };
/** Internal lifecycle only. It grants no action authority and is not model-visible. */
export interface ActionDispatchLifecycle {
  /** Read-only veto. An absent reason never replaces preparation or live dispatch checks. */
  preflightDenial?(action: GameAction, context: SafetyContext): string | undefined;
  prepare(
    action: GameAction,
    context: SafetyContext,
    signal: AbortSignal,
    isLive: () => boolean,
  ): Promise<ActionDispatchPreparation>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  settled: boolean;
}

// Mineflayer has its own 1 s cancellation/transport fence. Let it report first.
const CLEANUP_GRACE_MS = 1_500;
const CLEANUP_PENDING = "ACTION_CLEANUP_PENDING";
const TIMEOUT_REASON = "action timed out";
class WalkRouteDenied extends Error {}

interface ActionJob {
  observation: Omit<AttributedActionResult, "result">;
  action: GameAction;
  context: SafetyContext;
  confirmed: boolean;
  dispatchFence?: ActionDispatchFence;
  corridor?: readonly Vec3[];
  generation: number;
  result: Deferred<ActionResult>;
  pending: boolean;
  controller?: AbortController;
  timeout: ReturnType<typeof setTimeout> | undefined;
  timedOut: boolean;
  cleanupTimeout?: ReturnType<typeof setTimeout>;
  releases: Array<() => void>;
  taskLease?: TaskLease;
}

export interface ConfirmedActionAuthority {
  isLeaseLive(lease: TaskLease): boolean;
  allowsTaskAction?(lease: TaskLease, kind: GameAction["kind"]): boolean;
  walkRoute?(lease: TaskLease, action: GameAction, origin?: Vec3): WalkRouteDecision;
  reserveAdditionalTravel(lease: TaskLease, horizontalTravel: number): TaskBudgetDecision;
}

const noConfirmedActionAuthority: ConfirmedActionAuthority = {
  isLeaseLive: () => false,
  reserveAdditionalTravel: () => ({ ok: false, reason: "task lease is invalid" }),
};

function deferred<T>(): Deferred<T> {
  let resolvePromise!: (value: T) => void;
  const result: Deferred<T> = {
    promise: new Promise<T>((resolve) => {
      resolvePromise = resolve;
    }),
    resolve(value: T): void {
      if (result.settled) return;
      result.settled = true;
      resolvePromise(value);
    },
    settled: false,
  };
  return result;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isTransportFenceError(error: unknown): boolean {
  return error instanceof Error && error.name === "MineflayerTransportFenceError";
}

function isLivingAction(action: GameAction): boolean {
  return (
    action.kind === "fish" ||
    action.kind === "attack_food_fish" ||
    action.kind === "consume_item" ||
    action.kind === "sleep_in_bed" ||
    action.kind === "wake_up" ||
    action.kind === "till_soil" ||
    action.kind === "plant_crop" ||
    action.kind === "harvest_crop"
  );
}

function explicitlyProvesNoWorldMutation(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as Error & { readonly worldMutated?: unknown }).worldMutated === false
  );
}

export class ActionExecutor {
  private current: ActionJob | null = null;
  private gate = Promise.resolve();
  private generation = 0;
  private pending = 0;
  private readonly jobs = new Set<ActionJob>();
  private readonly sleepInterruptions = new Set<Promise<void>>();
  private readonly overdueCleanups = new Set<ActionJob | Promise<void>>();
  private readonly idleWaiters = new Set<Deferred<void>>();
  private sleepCleanupGeneration = 0;
  private sleepCleanupResult: { ok: true } | { ok: false; error: unknown } = { ok: true };
  private readonly resultListeners = new Set<ActionResultListener>();
  private readonly runningListeners = new Set<(lease: TaskLease) => void | (() => void)>();
  private readonly actionResultListeners = new Set<(event: AttributedActionResult) => void>();

  constructor(
    private readonly minecraft: MinecraftPort,
    private readonly safety: ActionSafety,
    private readonly confirmations: ConfirmationStore,
    private readonly ownerUsername: () => string,
    private readonly beforeStopAll: () => void = () => undefined,
    private readonly confirmedActionAuthority: ConfirmedActionAuthority = noConfirmedActionAuthority,
    private readonly dispatchLifecycle?: ActionDispatchLifecycle,
    private readonly onSay: ActionSayListener = () => undefined,
  ) {}

  execute(
    action: GameAction,
    context: SafetyContext,
    dispatchFence?: ActionDispatchFence,
  ): Promise<ActionResult> {
    return this.enqueue(action, context, false, undefined, dispatchFence);
  }

  walkRoute(lease: TaskLease, action: GameAction, origin?: Vec3): WalkRouteDecision {
    return this.confirmedActionAuthority.walkRoute?.(lease, action, origin) ?? "unrestricted";
  }

  executeConfirmed(
    confirmationId: number,
    context: SafetyContext,
    taskLease?: TaskLease,
    additionalHorizontalTravel = 0,
  ): Promise<ActionResult> {
    try {
      if (!taskLease || !this.confirmedActionAuthority.isLeaseLive(taskLease)) {
        return Promise.resolve({ status: "confirmation_invalid", reason: "wrong_task" });
      }
      const approved = this.confirmations.allowGameAction(confirmationId, taskLease);
      if (!approved.ok) {
        return Promise.resolve({ status: "confirmation_invalid", reason: approved.reason });
      }
      if (
        !this.confirmedActionAuthority.isLeaseLive(taskLease) ||
        this.confirmedActionAuthority.allowsTaskAction?.(taskLease, approved.action.kind) === false
      ) {
        return Promise.resolve({ status: "confirmation_invalid", reason: "wrong_task" });
      }
      // A ticket is single-use. Its original route may no longer be forward
      // from the owner's approval-time observation. Never charge or replay it.
      if (this.walkRoute(taskLease, approved.action, context.botPosition) === "denied")
        return Promise.resolve({ status: "denied", reason: WALK_TARGET_MISMATCH });
      if (additionalHorizontalTravel > 0) {
        const reserved = this.confirmedActionAuthority.reserveAdditionalTravel(
          taskLease,
          additionalHorizontalTravel,
        );
        if (!reserved.ok) {
          const result = { status: "failed" as const, reason: reserved.reason };
          this.publishResult(result);
          return Promise.resolve(result);
        }
      }
      return this.enqueue(
        approved.action,
        {
          ...context,
          taskLease: { ...taskLease },
          // Only the one consumed task-bound ticket can restore prior admission credit.
          prepaidActionCosts: approved.prepaidActionCosts ?? { toolCalls: 0, blockChanges: 0 },
        },
        true,
        taskLease,
        undefined,
        confirmationId,
      );
    } catch (error) {
      const result = { status: "failed" as const, reason: String(error) };
      this.publishResult(result);
      return Promise.resolve(result);
    }
  }

  /** Pause a turn only while its caller is waiting for an active action. */
  observeRunning(listener: (lease: TaskLease) => void | (() => void)): () => void {
    this.runningListeners.add(listener);
    return () => this.runningListeners.delete(listener);
  }

  onResult(listener: ActionResultListener): () => void {
    this.resultListeners.add(listener);
    return () => this.resultListeners.delete(listener);
  }

  /** Internal attribution only. Observers cannot alter dispatch or its result. */
  onActionResult(listener: (event: AttributedActionResult) => void): () => void {
    this.actionResultListeners.add(listener);
    return () => this.actionResultListeners.delete(listener);
  }

  stopAll(options: StopAllOptions = {}): void {
    const cleanupGeneration = ++this.sleepCleanupGeneration;
    let releaseCleanupGate: () => void = () => undefined;
    if (this.minecraft.cancelSleep) {
      const cleanupGate = new Promise<void>((resolve) => {
        releaseCleanupGate = resolve;
      });
      // Reserve before any result/stop callback can reenter and enqueue new work.
      this.gate = this.gate.then(
        () => cleanupGate,
        () => cleanupGate,
      );
    }
    let cleanupAttached = false;
    try {
      if (!options.preserveTask) this.beforeStopAll();
      const stoppedGeneration = this.generation;
      const activeSleepReportsFailure =
        this.current?.action.kind === "sleep_in_bed" && !this.current.result.settled;
      this.generation += 1;
      for (const job of this.jobs) {
        if (job.generation === stoppedGeneration && job !== this.current) {
          this.finishUser(job, { status: "cancelled" });
        }
      }
      if (this.current?.generation === stoppedGeneration) {
        this.abortJob(this.current);
      }
      let cancellation: Promise<void> | undefined;
      try {
        // Capture the retained sleep now, never query a replacement world later.
        cancellation = this.minecraft.cancelSleep?.();
      } catch (error) {
        cancellation = Promise.reject(error);
      }
      if (!cancellation) {
        if (this.sleepCleanupGeneration === cleanupGeneration)
          this.sleepCleanupResult = { ok: true };
        return;
      }
      const alreadyAttached = this.sleepInterruptions.has(cancellation);
      this.sleepInterruptions.add(cancellation);
      const cleanupTimeout = alreadyAttached ? undefined : this.watchCleanup(cancellation);
      cleanupAttached = true;
      const finishCleanup = (result: { ok: true } | { ok: false; error: unknown }) => {
        try {
          if (this.sleepCleanupGeneration !== cleanupGeneration) return;
          this.sleepCleanupResult = result;
          if (!result.ok && !activeSleepReportsFailure) {
            this.publishResult(
              this.failedAction({ kind: "wake_up" }, String(result.error), result.error),
            );
          }
        } finally {
          if (cleanupTimeout !== undefined) clearTimeout(cleanupTimeout);
          this.overdueCleanups.delete(cancellation);
          this.sleepInterruptions.delete(cancellation);
          releaseCleanupGate();
        }
      };
      void cancellation.then(
        () => finishCleanup({ ok: true }),
        (error: unknown) => finishCleanup({ ok: false, error }),
      );
    } finally {
      if (!cleanupAttached) releaseCleanupGate();
    }
  }

  pendingCount(): number {
    return this.pending;
  }

  isBusy(): boolean {
    return this.jobs.size > 0 || this.sleepInterruptions.size > 0;
  }
  /** Reject on overdue cleanup. Only the physical gate can establish idleness. */
  async waitForIdle(): Promise<void> {
    if (this.overdueCleanups.size) throw new Error(CLEANUP_PENDING);
    const interrupted = deferred<void>();
    this.idleWaiters.add(interrupted);
    try {
      let observed: Promise<void>;
      do {
        observed = this.gate;
        await Promise.race([observed, interrupted.promise]);
        if (interrupted.settled) throw new Error(CLEANUP_PENDING);
      } while (observed !== this.gate);
      if (!this.sleepCleanupResult.ok) throw this.sleepCleanupResult.error;
    } finally {
      this.idleWaiters.delete(interrupted);
    }
  }

  private abortJob(job: ActionJob): void {
    this.clearTimeout(job);
    if (!job.result.settled) job.cleanupTimeout ??= this.watchCleanup(job);
    job.controller?.abort();
  }

  /** Bound callers' waits without settling the port, its evidence or its ledger. */
  private watchCleanup(work: ActionJob | Promise<void>): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      this.overdueCleanups.add(work);
      for (const waiter of this.idleWaiters) waiter.resolve();
      if (work === this.current) this.finishUser(work, { status: "cancelled" });
      // Do not replay stale requests when the original physical work finally drains.
      for (const job of this.jobs) {
        if (job !== this.current) this.finishUser(job, { status: "cancelled" });
      }
    }, CLEANUP_GRACE_MS);
  }

  private enqueue(
    action: GameAction,
    context: SafetyContext,
    confirmed: boolean,
    taskLease?: TaskLease,
    dispatchFence?: ActionDispatchFence,
    confirmationId?: number,
  ): Promise<ActionResult> {
    const capturedAction = structuredClone(action);
    const capturedContext = structuredClone(context);
    const observedLease = taskLease ?? capturedContext.taskLease;
    const job: ActionJob = {
      observation: {
        action: capturedAction,
        ...(dispatchFence?.queueItemId ? { queueItemId: dispatchFence.queueItemId } : {}),
        ...(confirmationId === undefined ? {} : { confirmationId }),
        ...(observedLease === undefined ? {} : { taskLease: { ...observedLease } }),
        ...(capturedContext.worldGeneration === undefined
          ? {}
          : { worldGeneration: capturedContext.worldGeneration }),
      },
      action: capturedAction,
      context: capturedContext,
      confirmed,
      ...(dispatchFence === undefined ? {} : { dispatchFence }),
      ...(dispatchFence?.corridor ? { corridor: structuredClone(dispatchFence.corridor) } : {}),
      generation: this.generation,
      result: deferred<ActionResult>(),
      pending: true,
      timeout: undefined,
      timedOut: false,
      releases: [],
      ...(taskLease === undefined ? {} : { taskLease: { ...taskLease } }),
    };
    this.pending += 1;
    if (this.overdueCleanups.size) {
      // Keep result notifications asynchronous even when there is no gate to join.
      void Promise.resolve().then(() =>
        this.finishUser(job, { status: "denied", reason: CLEANUP_PENDING }),
      );
      return job.result.promise;
    }
    this.jobs.add(job);
    this.gate = this.gate.then(
      () => this.run(job),
      () => this.run(job),
    );
    return job.result.promise;
  }

  private async run(job: ActionJob): Promise<void> {
    try {
      if (job.result.settled || job.generation !== this.generation) {
        this.finishUser(job, { status: "cancelled" });
        return;
      }
      if (job.dispatchFence && !job.dispatchFence.isLive()) {
        this.finishUser(job, { status: "cancelled" });
        return;
      }
      if (
        job.action.kind === "dig_block" &&
        isOreBlock(job.action.blockName) &&
        (!job.context.taskLease || !job.dispatchFence?.takeOrePickaxe || job.confirmed)
      ) {
        this.finishUser(job, { status: "denied", reason: ORE_CONFIRM_REQUIRED });
        return;
      }
      const restrictionAllows = () =>
        !job.observation.taskLease ||
        this.confirmedActionAuthority.allowsTaskAction?.(
          job.observation.taskLease,
          job.action.kind,
        ) !== false;
      const preflightDenial = this.dispatchLifecycle?.preflightDenial?.(job.action, job.context);
      if (preflightDenial !== undefined || !restrictionAllows()) {
        const decision = this.safety.evaluatePermanent(job.action, job.context);
        const reason = decision.kind === "deny" ? decision.reason : preflightDenial;
        this.finishUser(
          job,
          reason === undefined ? { status: "cancelled" } : { status: "denied", reason },
        );
        return;
      }
      if (job.taskLease && !this.confirmedActionAuthority.isLeaseLive(job.taskLease)) {
        this.finishUser(job, { status: "cancelled" });
        return;
      }
      const route = job.observation.taskLease
        ? this.walkRoute(job.observation.taskLease, job.action, job.context.botPosition)
        : "unrestricted";
      if (route === "denied") {
        this.finishUser(job, { status: "denied", reason: WALK_TARGET_MISMATCH });
        return;
      }
      const decision = job.confirmed
        ? this.safety.evaluatePermanent(job.action, job.context)
        : this.safety.evaluate(job.action, job.context);
      if (decision.kind === "deny") {
        this.finishUser(job, { status: "denied", reason: decision.reason });
        return;
      }
      if (decision.kind === "confirm") {
        this.finishUser(job, {
          status: "confirmation_required",
          confirmationId: decision.confirmationId,
          reason: decision.reason,
        });
        return;
      }

      job.controller = new AbortController();
      this.current = job;
      const timeout = this.timeoutFor(job.action, job.context);
      const actionDeadlineAt = Date.now() + timeout;
      const evidenceLease = job.taskLease ?? job.context.taskLease ?? null;
      const capturedLease = evidenceLease ? Object.freeze({ ...evidenceLease }) : null;
      const worldGeneration = job.context.worldGeneration ?? 0;
      job.timeout = setTimeout(() => {
        job.timedOut = true;
        this.abortJob(job);
      }, timeout);
      if (job.observation.taskLease)
        for (const observe of this.runningListeners) {
          const release = observe({ ...job.observation.taskLease });
          if (release) job.releases.push(release);
        }
      let preparation: ActionDispatchPreparation | undefined;
      let dispatched = false;
      try {
        const isLive = () =>
          job.generation === this.generation &&
          !job.controller!.signal.aborted &&
          (!job.dispatchFence || job.dispatchFence.isLive()) &&
          restrictionAllows() &&
          (!job.taskLease || this.confirmedActionAuthority.isLeaseLive(job.taskLease));
        if (this.dispatchLifecycle)
          preparation = await this.dispatchLifecycle.prepare(
            job.action,
            job.context,
            job.controller.signal,
            isLive,
          );
        if (!isLive()) {
          if (preparation?.allowed) await preparation.settle({ status: "cancelled" }, false);
          this.finishUser(job, { status: "cancelled" });
          return;
        }
        if (preparation && !preparation.allowed) {
          this.finishUser(job, { status: "denied", reason: preparation.reason });
          return;
        }
        if (preparation?.allowed && preparation.isApplicable && !preparation.isApplicable()) {
          await preparation.settle(
            { status: "denied", reason: "RESOURCE_ACTION_AUTHORITY_CHANGED" },
            false,
          );
          this.finishUser(
            job,
            job.controller.signal.aborted
              ? { status: "cancelled" }
              : { status: "denied", reason: "RESOURCE_ACTION_AUTHORITY_CHANGED" },
          );
          return;
        }
        let result: ActionResult;
        try {
          const applicable = () =>
            !preparation?.allowed || !preparation.isApplicable || preparation.isApplicable();
          const evidence = this.minecraft.getResourceEvidence?.();
          let smelting: SmeltingOperation | undefined;
          let pending = false;
          let pauseAt = 0;
          const dispatch = async (signal: AbortSignal = job.controller!.signal) => {
            if (preparation?.allowed && preparation.beforeDispatch) {
              signal.throwIfAborted();
              if (!isLive()) throw this.abortError();
              await preparation.beforeDispatch();
            }
            signal.throwIfAborted();
            if (!isLive()) throw this.abortError();
            if (!applicable()) throw new Error("RESOURCE_ACTION_AUTHORITY_CHANGED");
            if (job.dispatchFence?.roadStillSafe && !job.dispatchFence.roadStillSafe())
              throw new Error("ROAD_CONDITIONS_CHANGED");
            if (route === "waypoint" || route === "destination") {
              // Preparation and the Bridge may both have awaited I/O. Read the
              // actual feet now and dispatch without another asynchronous gap.
              const origin = this.minecraft.currentBotPosition?.();
              const chargedFrom = job.context.botPosition;
              if (
                !capturedLease ||
                !origin ||
                !chargedFrom ||
                job.action.kind !== "move_to" ||
                this.walkRoute(capturedLease, job.action, origin) !== route
              )
                throw new WalkRouteDenied(WALK_TARGET_MISMATCH);
              const { x, z } = job.action.position;
              // Never silently turn the reserved leg into a longer, unapproved move.
              if (
                Math.hypot(x - origin.x, z - origin.z) >
                Math.hypot(x - chargedFrom.x, z - chargedFrom.z)
              )
                throw new WalkRouteDenied(WALK_TARGET_MISMATCH);
            }
            dispatched = true;
            if (job.dispatchFence?.campPostStep) {
              const fence = job.dispatchFence;
              const step = fence.campPostStep!;
              const cell = job.corridor?.[0];
              if (
                job.action.kind !== "move_to" ||
                this.minecraft.supportsCampPostStep !== true ||
                job.confirmed ||
                !capturedLease ||
                job.context.autonomousSurvival ||
                job.context.reservedHorizontalTravel !== 1 ||
                !fence.timberInventory ||
                !fence.roadStillSafe ||
                fence.campEntrySafe ||
                fence.campPickupStop ||
                fence.timberApproachSafe ||
                !cell ||
                job.corridor?.length !== 1 ||
                cell.x !== job.action.position.x ||
                cell.y !== job.action.position.y ||
                cell.z !== job.action.position.z
              )
                throw new Error("Missing sealed camp positioning authority");
              const active = () =>
                !signal.aborted && isLive() && applicable() && Date.now() < actionDeadlineAt;
              const safe = () => active() && step.safe() && active();
              if (!safe()) throw this.abortError();
              await this.minecraft.moveTo(
                job.action.position,
                signal,
                job.corridor,
                "camp_post",
                undefined,
                undefined,
                {
                  origin: { ...step.origin },
                  safe,
                },
              );
              if (!safe()) throw this.abortError();
              return;
            }
            if (job.action.kind === "transfer_item") {
              if (
                !evidence ||
                !job.dispatchFence?.ownerTransfer ||
                !job.context.ownerTransfer ||
                !capturedLease
              )
                throw new Error("MISSING_DELIVERY_AUTHORITY");
              await job.dispatchFence.ownerTransfer(signal);
              return;
            }
            if (job.action.kind === "consume_item") {
              const delta = job.context.autonomousSurvival
                ? await this.minecraft.consumeItem(job.action.itemName, signal, true)
                : await this.minecraft.consumeItem(job.action.itemName, signal);
              if (preparation?.allowed && isLive()) preparation.observeFoodDelta?.(delta);
              return;
            }
            if (
              evidence &&
              job.action.kind === "smelt_item" &&
              job.action.count >= 6 &&
              this.minecraft.createSmeltingOperation
            ) {
              smelting ??= this.minecraft.createSmeltingOperation(
                job.action.itemName,
                job.action.count,
              );
              pending = (await smelting(signal, pauseAt)) === "pending";
            } else if (job.action.kind === "move_to" && job.context.autonomousSurvival) {
              if (!job.corridor) throw new Error("Missing retreat corridor");
              await this.minecraft.moveTo(job.action.position, signal, job.corridor, "retreat");
            } else if (
              job.action.kind === "move_to" &&
              job.corridor &&
              job.dispatchFence?.timberApproachSafe
            ) {
              if (signal.aborted) throw this.abortError();
              await this.minecraft.moveTo(
                job.action.position,
                signal,
                job.corridor,
                undefined,
                job.dispatchFence.timberApproachSafe,
              );
            } else if (
              job.action.kind === "move_to" &&
              job.corridor?.length === 2 &&
              job.dispatchFence?.timberInventory &&
              job.dispatchFence.roadStillSafe &&
              job.dispatchFence.campPickupStop
            ) {
              const stop = job.dispatchFence.campPickupStop;
              const live = () => {
                if (signal.aborted || !isLive() || !applicable() || Date.now() >= actionDeadlineAt)
                  throw this.abortError();
              };
              await this.minecraft.moveTo(
                job.action.position,
                signal,
                job.corridor,
                undefined,
                undefined,
                {
                  begin: () => {
                    live();
                    return Math.min(
                      stop.begin(),
                      performance.now() + (actionDeadlineAt - Date.now()),
                    );
                  },
                  sample: () => {
                    live();
                    return stop.sample();
                  },
                  applied: () => stop.applied(),
                },
              );
            } else if (
              job.action.kind === "move_to" &&
              job.corridor?.length === 2 &&
              job.dispatchFence?.timberInventory &&
              job.dispatchFence.roadStillSafe &&
              job.dispatchFence.campEntrySafe &&
              job.corridor[0]!.x === job.action.position.x &&
              job.corridor[0]!.y === job.action.position.y &&
              job.corridor[0]!.z === job.action.position.z + 1
            ) {
              const check = job.dispatchFence.campEntrySafe;
              const active = () =>
                !signal.aborted && isLive() && applicable() && Date.now() < actionDeadlineAt;
              await this.minecraft.moveTo(
                job.action.position,
                signal,
                job.corridor,
                "camp_entry",
                () => active() && check(),
              );
              if (!active()) throw this.abortError();
            } else if (job.action.kind === "attack_hostile" && job.dispatchFence?.guardInPlace) {
              await this.minecraft.attackHostile(job.action.entityId, signal, isLive);
            } else if (job.action.kind === "follow_owner" && job.dispatchFence?.ownerStep) {
              await this.minecraft.followOwner(
                this.ownerUsername(),
                job.action.distance,
                signal,
                job.dispatchFence.ownerStep,
              );
            } else if (job.action.kind === "dig_block" && isOreBlock(job.action.blockName)) {
              const { position, blockName } = job.action;
              const tool = job.dispatchFence?.takeOrePickaxe?.(position, blockName);
              if (!tool || !isLive()) throw new Error(ORE_CONFIRM_REQUIRED);
              await this.minecraft.digBlock(position, blockName, signal, tool);
            } else if (
              job.dispatchFence?.timberInventory &&
              ((job.action.kind === "craft_item" && job.action.itemName === "oak_planks") ||
                (job.action.kind === "equip_item" &&
                  job.action.itemName === "wooden_axe" &&
                  job.action.destination === "hand"))
            ) {
              if (job.confirmed || !job.context.taskLease || !isLive()) throw this.abortError();
              if (job.action.kind === "craft_item")
                await this.minecraft.craftItem(
                  job.action.itemName,
                  job.action.count,
                  signal,
                  "timber",
                );
              else
                await this.minecraft.equipItem(
                  job.action.itemName,
                  job.action.destination,
                  signal,
                  "timber",
                );
            } else if (
              job.action.kind === "dig_block" &&
              job.action.blockName === "oak_log" &&
              job.dispatchFence?.timberInventory &&
              job.dispatchFence.campSwingSafe
            ) {
              const safe = job.dispatchFence.campSwingSafe;
              const stop = () => clearInterval(poll);
              const poll = setInterval(() => {
                if (signal.aborted || job.controller?.signal.aborted) return stop();
                try {
                  if (isLive() && safe()) return;
                } catch {
                  // A missing live snapshot cannot authorize a continued swing.
                }
                stop();
                this.abortJob(job);
              }, 50);
              signal.addEventListener("abort", stop, { once: true });
              try {
                await this.minecraft.digBlock(
                  job.action.position,
                  job.action.blockName,
                  signal,
                  undefined,
                  () => isLive() && applicable() && safe(),
                );
              } finally {
                stop();
                signal.removeEventListener("abort", stop);
              }
            } else if (
              job.action.kind === "dig_block" &&
              job.action.blockName.endsWith("_leaves") &&
              job.dispatchFence?.roadStillSafe
            ) {
              // A look can outlive the evidence for the approved leaf column.
              const safe = job.dispatchFence.roadStillSafe;
              await this.minecraft.digBlock(
                job.action.position,
                job.action.blockName,
                signal,
                undefined,
                () => isLive() && applicable() && safe(),
              );
            } else {
              await this.dispatch(
                job.action,
                signal,
                job.corridor,
                job.dispatchFence?.housePlanks === true && !!job.dispatchFence.roadStillSafe,
              );
            }
            if (job.action.kind === "say") {
              try {
                if (isLive()) this.onSay(job.action.message);
              } catch {
                // Transcript observers cannot change the outcome of an already-sent line.
              }
            }
          };
          if (evidence) {
            const authority = {
              taskLease: capturedLease,
              worldGeneration,
              actionDeadlineAt,
              isLive: () =>
                isLive() &&
                applicable() &&
                (evidenceLease?.id ?? null) === (capturedLease?.id ?? null) &&
                (evidenceLease?.startedAt ?? null) === (capturedLease?.startedAt ?? null) &&
                (job.context.worldGeneration ?? 0) === worldGeneration,
            };
            // Bridge 0.2.1 expires each begin after 90 s. Close the furnace
            // before sealing, leaving time for ticks, window traffic and the ACK.
            // Every continuation keeps the original job, lease and absolute deadline.
            do {
              pending = false;
              pauseAt = Math.min(actionDeadlineAt, Date.now() + 60_000);
              await evidence.runAction(job.action, authority, job.controller.signal, dispatch);
              if (pending) {
                if (!isLive()) throw this.abortError();
                if (!authority.isLive()) throw new Error("RESOURCE_ACTION_AUTHORITY_CHANGED");
                if (Date.now() >= actionDeadlineAt) {
                  job.timedOut = true;
                  throw this.abortError();
                }
              }
            } while (pending);
          } else await dispatch();
          result = job.timedOut
            ? this.failedAction(job.action, TIMEOUT_REASON)
            : job.controller.signal.aborted
              ? { status: "cancelled" }
              : { status: "completed" };
        } catch (error) {
          result =
            error instanceof WalkRouteDenied
              ? { status: "denied", reason: WALK_TARGET_MISMATCH }
              : isTransportFenceError(error)
                ? this.failedAction(job.action, String(error), error)
                : job.timedOut
                  ? this.failedAction(job.action, TIMEOUT_REASON)
                  : job.controller.signal.aborted || isAbortError(error)
                    ? { status: "cancelled" }
                    : this.failedAction(job.action, String(error), error);
          if (result.status === "failed" && !dispatched)
            result = { ...result, worldMutated: false };
        }
        if (preparation?.allowed) await preparation.settle(result, dispatched);
        if (result.status === "completed" && job.controller.signal.aborted)
          result = { status: "cancelled" };
        this.finishUser(job, result);
      } catch (error) {
        if (this.dispatchLifecycle && !dispatched) {
          this.finishUser(
            job,
            job.controller.signal.aborted
              ? { status: "cancelled" }
              : { status: "failed", reason: String(error), worldMutated: false },
          );
        } else if (this.dispatchLifecycle && dispatched) {
          this.finishUser(job, {
            status: "failed",
            reason: "RESOURCE_MAINTENANCE_UPDATE_FAILED",
            worldMutated: true,
          });
        } else if (isTransportFenceError(error)) {
          this.finishUser(job, this.failedAction(job.action, String(error), error));
        } else if (job.timedOut) {
          this.finishUser(job, this.failedAction(job.action, TIMEOUT_REASON));
        } else if (job.controller.signal.aborted || isAbortError(error)) {
          this.finishUser(job, { status: "cancelled" });
        } else {
          this.finishUser(job, this.failedAction(job.action, String(error), error));
        }
      }
    } catch (error) {
      this.finishUser(job, this.failedAction(job.action, String(error), error));
    } finally {
      this.clearTimeout(job);
      if (job.cleanupTimeout !== undefined) clearTimeout(job.cleanupTimeout);
      this.overdueCleanups.delete(job);
      if (this.current === job) this.current = null;
      this.jobs.delete(job);
    }
  }

  private finishUser(job: ActionJob, result: ActionResult): void {
    if (job.result.settled) return;
    // Preparation and accounting may observe only an aborted signal. Preserve
    // the deadline cause, unless stopAll has already retired this generation.
    if (job.timedOut) {
      if (job.generation === this.generation && result.status === "cancelled")
        result = this.failedAction(job.action, TIMEOUT_REASON);
      else if (
        job.generation !== this.generation &&
        result.status === "failed" &&
        result.reason === TIMEOUT_REASON
      )
        result = { status: "cancelled" };
    }
    job.result.resolve(result);
    if (job.pending) {
      job.pending = false;
      this.pending -= 1;
    }
    for (const listener of this.actionResultListeners) {
      try {
        listener(structuredClone({ ...job.observation, result }));
      } catch {
        // A detached lifecycle observer cannot affect action completion.
      }
    }
    this.publishResult(result);
    for (const release of job.releases.splice(0)) {
      try {
        release();
      } catch {
        // A detached timer observer must not leave another turn paused.
      }
    }
  }

  private publishResult(result: ActionResult): void {
    for (const listener of this.resultListeners) {
      try {
        listener(Object.freeze({ ...result }) as ActionResult);
      } catch {
        // Observers are diagnostic/lifecycle notifications and cannot affect action results.
      }
    }
  }

  private clearTimeout(job: ActionJob): void {
    if (job.timeout !== undefined) clearTimeout(job.timeout);
    job.timeout = undefined;
  }

  private timeoutFor(action: GameAction, context: SafetyContext): number {
    if (action.kind === "move_to" || action.kind === "follow_owner") {
      const start = context.botPosition;
      const end = action.kind === "move_to" ? action.position : context.owner;
      if (!start) return 30_000;
      // Allow for detours and chunk loading while retaining the task deadline.
      const distance = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
      return Number.isFinite(distance)
        ? Math.min(300_000, Math.max(30_000, 10_000 + Math.ceil(distance * 500)))
        : 30_000;
    }
    if (action.kind === "craft_item") return 20_000;
    if (action.kind === "smelt_item") {
      // One item takes 10 s in a vanilla furnace. Keep the 70 s single-item
      // budget and scale with the requested count plus 30 s for opening the
      // furnace and writing input/fuel. The MCP/queue schemas cap count at 64.
      const boundedCount = Number.isFinite(action.count)
        ? Math.min(64, Math.max(1, Math.floor(action.count)))
        : 1;
      return Math.max(70_000, boundedCount * 10_000 + 30_000);
    }
    if (action.kind === "fish") {
      // Vanilla waits 5-30 s per bite (twice that without open sky), then adds
      // 1-4 s of bite particles and the adapter's 10 s catch-confirmation
      // window (inventory update or a newly spawned dropped-item entity). A
      // bobber left on ground is despawned by the server after 60 s, which the
      // adapter reports earlier as "Fishing cancelled"; 90 s still covers the
      // longest valid in-water bite plus the confirmation window.
      return 90_000;
    }
    if (action.kind === "sleep_in_bed" || action.kind === "transfer_item") return 20_000;
    if (action.kind === "wait") return Math.min(action.milliseconds + 1_000, 11_000);
    if (action.kind === "dig_block") {
      // Vanilla break time for a block the held tool cannot harvest is
      // hardness * 5 s. Cobweb has hardness 4 and only swords/shears harvest
      // it, so bare hands or a wooden pickaxe take 20 s; the old 15 s limit
      // aborted a legal dig through Mineflayer's stopDigging. Keep a 10 s
      // margin over the vanilla 20 s for network and look-at latency.
      return 30_000;
    }
    if (
      action.kind === "place_block" ||
      action.kind === "till_soil" ||
      action.kind === "plant_crop" ||
      action.kind === "harvest_crop"
    )
      return 15_000;
    return 10_000;
  }

  private failedAction(action: GameAction, reason: string, error?: unknown): ActionResult {
    if (!isLivingAction(action)) return { status: "failed", reason };
    return {
      status: "failed",
      reason,
      worldMutated: explicitlyProvesNoWorldMutation(error) ? false : true,
    };
  }

  private async dispatch(
    action: Exclude<GameAction, { kind: "consume_item" | "transfer_item" }>,
    signal: AbortSignal,
    corridor?: readonly Vec3[],
    housePlanks = false,
  ): Promise<void> {
    if (signal.aborted) throw this.abortError();
    switch (action.kind) {
      case "say":
        await this.minecraft.say(action.message);
        return;
      case "move_to":
        if (corridor) await this.minecraft.moveTo(action.position, signal, corridor);
        else await this.minecraft.moveTo(action.position, signal);
        return;
      case "follow_owner":
        await this.minecraft.followOwner(this.ownerUsername(), action.distance, signal);
        return;
      case "look_at":
        await this.minecraft.lookAt(action.position, signal);
        return;
      case "jump":
        await this.minecraft.jump(signal);
        return;
      case "dig_block":
        await this.minecraft.digBlock(action.position, action.blockName, signal);
        return;
      case "place_block":
        if (housePlanks && action.blockName === "oak_planks")
          await this.minecraft.placeBlock(action.position, action.blockName, signal, "house");
        else await this.minecraft.placeBlock(action.position, action.blockName, signal);
        return;
      case "craft_item":
        await this.minecraft.craftItem(action.itemName, action.count, signal);
        return;
      case "smelt_item":
        await this.minecraft.smeltItem(action.itemName, action.count, signal);
        return;
      case "collect_dropped":
        await this.minecraft.collectDropped(action.entityId, signal);
        return;
      case "equip_item":
        await this.minecraft.equipItem(action.itemName, action.destination, signal);
        return;
      case "attack_hostile":
        await this.minecraft.attackHostile(action.entityId, signal);
        return;
      case "approach_food_fish":
        await this.minecraft.approachFoodFish(action.entityId, signal);
        return;
      case "attack_food_fish":
        await this.minecraft.attackFoodFish(action.entityId, signal);
        return;
      case "wait":
        await this.minecraft.wait(action.milliseconds, signal);
        return;
      case "fish":
        await this.minecraft.fish(signal);
        return;
      case "sleep_in_bed":
        await this.minecraft.sleepInBed(action.position, signal);
        return;
      case "wake_up":
        await this.minecraft.wakeUp(signal);
        return;
      case "till_soil":
        await this.minecraft.tillSoil(action.position, signal);
        return;
      case "plant_crop":
        await this.minecraft.plantCrop(action.position, action.seedName, signal);
        return;
      case "harvest_crop":
        await this.minecraft.harvestCrop(action.position, action.cropName, signal);
        return;
      default: {
        const exhaustive: never = action;
        throw new Error(`Unhandled action: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  private abortError(): Error {
    const error = new Error("aborted");
    error.name = "AbortError";
    return error;
  }
}
