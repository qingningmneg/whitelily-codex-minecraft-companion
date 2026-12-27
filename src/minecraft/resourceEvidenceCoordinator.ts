import type { GameAction } from "../domain/types.js";
import type { ResourceEvidenceLedger } from "../resources/resourceEvidenceLedger.js";
import type { ResourceEvidenceClient } from "./resourceEvidenceClient.js";
import type { OperationWriterFence } from "./operationWriterFence.js";
import type { WriterCapability } from "./operationWriterFence.js";
import { nextEvidenceCounter } from "./resourceEvidenceProtocol.js";
import type {
  EvidenceActionAuthority,
  GoalEvidenceScope,
  ResourceEvidenceOwner,
  ResourceEvidencePort,
} from "./resourceEvidencePort.js";

interface Options {
  client: ResourceEvidenceClient;
  writers: OperationWriterFence;
  ledger: ResourceEvidenceLedger;
  isSessionCurrent(): boolean;
  now(): number;
  assertActionReady?(action: GameAction): void;
}
const operations = new WeakMap<OperationWriterFence, string>();
const failure = (code: string) => new Error(`RESOURCE_EVIDENCE_${code}`);
const canonical = (name: string) => (name.startsWith("minecraft:") ? name.slice(10) : name);
function needsEvidence(action: GameAction): boolean {
  return ![
    "say",
    "move_to",
    "follow_owner",
    "look_at",
    "jump",
    "wait",
    "approach_food_fish",
    "wake_up",
    "sleep_in_bed",
    "transfer_item",
  ].includes(action.kind);
}
export class ResourceEvidenceCoordinator implements ResourceEvidencePort {
  private goal: { scope: GoalEvidenceScope; owner: ResourceEvidenceOwner } | undefined;
  private busy = false;
  private closed = false;
  private abortActive: (() => void) | undefined;
  private activeScope: GoalEvidenceScope | undefined;
  constructor(private readonly options: Options) {}
  bindGoal(owner: ResourceEvidenceOwner): GoalEvidenceScope {
    if (this.closed) throw failure("STALE");
    const scope = this.options.ledger.bindGoal(owner);
    if (this.closed) {
      this.options.ledger.invalidate(scope);
      throw failure("STALE");
    }
    if (scope !== this.goal?.scope) {
      const previous = this.goal?.scope;
      this.goal = { scope, owner };
      if (previous && this.activeScope === previous) this.abortActive?.();
    }
    return scope;
  }
  reviseGoalQuantity(scope: GoalEvidenceScope, owner: ResourceEvidenceOwner): GoalEvidenceScope {
    if (this.closed || this.goal?.scope !== scope) throw failure("STALE");
    if (this.busy) throw failure("ACTION_IN_PROGRESS");
    this.busy = true;
    try {
      if (!this.options.isSessionCurrent()) throw failure("STALE");
      const next = this.options.ledger.reviseGoalQuantity(
        scope,
        owner,
        () => this.options.isSessionCurrent() && !this.closed && this.goal?.scope === scope,
      );
      this.goal = { scope: next, owner };
      return next;
    } finally {
      this.busy = false;
    }
  }
  invalidateGoal(scope: GoalEvidenceScope): void {
    this.options.ledger.invalidate(scope);
    if (this.goal?.scope === scope) this.goal = undefined;
    if (this.activeScope === scope) this.abortActive?.();
  }
  confirmedCraftCount(scope: GoalEvidenceScope, itemName: string): number {
    return this.options.ledger.count(scope, itemName);
  }
  isCurrentGoal(scope: GoalEvidenceScope): boolean {
    return !this.closed && this.goal?.scope === scope && this.options.ledger.isCurrentGoal(scope);
  }
  /** Adapter-owned generation cleanup; never closes a borrowed client/transport. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.goal) this.invalidateGoal(this.goal.scope);
    this.abortActive?.();
  }
  async runAction(
    action: GameAction,
    authority: EvidenceActionAuthority,
    signal: AbortSignal,
    dispatch: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    const lease = authority.taskLease;
    const leaseId = lease?.id;
    const startedAt = lease?.startedAt;
    const world = authority.worldGeneration;
    const actionDeadline = authority.actionDeadlineAt;
    const live = authority.isLive;
    const goal = this.goal;
    const scope =
      goal &&
      lease &&
      goal.owner.taskLease.id === leaseId &&
      goal.owner.taskLease.startedAt === startedAt &&
      goal.owner.worldGeneration === world
        ? goal.scope
        : undefined;
    const budget = scope ? Math.min(actionDeadline, goal!.owner.deadlineAt) : actionDeadline;
    // The 0.2.1 Bridge expires each operation after 90 s. Even if the server
    // stops sending ticks, revoke this writer before that hard limit.
    const deadline =
      action.kind === "smelt_item" ? Math.min(budget, this.options.now() + 85_000) : budget;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (
        !live.call(authority) ||
        this.closed ||
        authority.isLive !== live ||
        authority.taskLease !== lease ||
        lease?.id !== leaseId ||
        lease?.startedAt !== startedAt ||
        authority.worldGeneration !== world ||
        authority.actionDeadlineAt !== actionDeadline ||
        !Number.isSafeInteger(world) ||
        world < 0 ||
        !Number.isFinite(actionDeadline) ||
        !Number.isFinite(deadline) ||
        !Number.isFinite(this.options.now()) ||
        this.options.now() >= deadline ||
        !this.options.isSessionCurrent() ||
        !this.options.client.isCurrentSession()
      )
        throw failure("STALE");
      if (scope && (this.goal !== goal || !this.options.ledger.isCurrentGoal(scope)))
        throw failure("STALE");
    };
    assertCurrent();
    this.options.assertActionReady?.(action);
    const evidenceAction = needsEvidence(action);
    // Owner-directed inventory transfers require their own live before/after snapshots.
    // A craft operation would lock the snapshot channel until its seal.
    const writerAction =
      evidenceAction || action.kind === "sleep_in_bed" || action.kind === "transfer_item";
    if (this.busy) throw failure("ACTION_IN_PROGRESS");
    this.busy = true;
    let op: string | undefined;
    let cap: WriterCapability | undefined;
    const bounded = new AbortController();
    const cancel = () => {
      if (cap) this.options.writers.revoke(cap);
      bounded.abort(signal.aborted ? signal.reason : failure("TIMEOUT"));
      if (op) this.options.client.cancel(op);
    };
    const timer = setTimeout(cancel, Math.max(0, deadline - this.options.now()));
    signal.addEventListener("abort", cancel, { once: true });
    this.abortActive = cancel;
    this.activeScope = scope;
    try {
      if (!writerAction) {
        await dispatch(bounded.signal);
        assertCurrent();
        bounded.signal.throwIfAborted();
        return;
      }
      try {
        op = nextEvidenceCounter(operations.get(this.options.writers) ?? "0");
      } catch (error) {
        this.options.client.close();
        throw error;
      }
      operations.set(this.options.writers, op);
      if (evidenceAction) {
        if (scope) this.options.ledger.reserveOperation(scope, op);
        await this.options.client.hello(bounded.signal);
        await this.options.client.waitForActionWindow(bounded.signal, deadline);
        assertCurrent();
        this.options.assertActionReady?.(action);
        bounded.signal.throwIfAborted();
        await this.options.client.begin(op, bounded.signal, deadline);
        assertCurrent();
        bounded.signal.throwIfAborted();
      }
      cap = this.options.writers.open(
        {
          ...authority,
          actionDeadlineAt: deadline,
          isLive: () => {
            try {
              assertCurrent();
              bounded.signal.throwIfAborted();
              // Runs again at the exact related SDK write, after any lookAt await.
              this.options.assertActionReady?.(action);
              return true;
            } catch {
              return false;
            }
          },
        },
        op,
      );
      const captured = cap;
      await this.options.writers.run(captured, () => {
        try {
          return dispatch(bounded.signal).then(
            () => {
              this.options.writers.revoke(captured);
            },
            (error: unknown) => {
              this.options.writers.revoke(captured);
              throw error;
            },
          );
        } catch (error) {
          this.options.writers.revoke(captured);
          throw error;
        }
      });
      assertCurrent();
      bounded.signal.throwIfAborted();
      if (!evidenceAction) return;
      const receipt = await this.options.client.seal(
        op,
        this.options.writers.revision(),
        bounded.signal,
        deadline,
      );
      assertCurrent();
      bounded.signal.throwIfAborted();
      if (receipt.craft.verified && scope) this.options.ledger.accept(scope, receipt);
      if (action.kind === "craft_item") {
        if (!receipt.craft.verified) throw new Error("RESOURCE_CRAFT_ORIGIN_UNVERIFIED");
        const made = receipt.craft.takes.reduce(
          (count, take) =>
            count +
            (canonical(take.itemName) === canonical(action.itemName) ? take.usableCount : 0),
          0,
        );
        if (!Number.isSafeInteger(made)) throw failure("LIMIT");
        if (made < action.count) throw new Error("RESOURCE_CRAFT_OUTPUT_SHORT");
        if (!receipt.inventory.complete) throw failure("INVENTORY_INCOMPLETE");
      }
    } catch (error) {
      if (cap) this.options.writers.revoke(cap);
      if (op) this.options.client.cancel(op);
      if (
        !signal.aborted &&
        bounded.signal.aborted &&
        this.options.now() >= deadline &&
        !(error instanceof Error && error.name === "MineflayerTransportFenceError")
      )
        throw failure("TIMEOUT");
      throw error;
    } finally {
      if (cap) this.options.writers.revoke(cap);
      if (op) this.options.ledger.discardOperation(op);
      signal.removeEventListener("abort", cancel);
      if (this.abortActive === cancel) {
        this.abortActive = undefined;
        this.activeScope = undefined;
      }
      clearTimeout(timer);
      this.busy = false;
    }
  }
}
