import type { ResourceEvidenceClient } from "../minecraft/resourceEvidenceClient.js";
import type {
  GoalEvidenceScope,
  ResourceEvidenceOwner,
} from "../minecraft/resourceEvidencePort.js";
import { resourceGoalSchema, resourceIdentifierSchema } from "./resourceTypes.js";

interface Binding {
  goal: ResourceEvidenceOwner["resourceGoal"];
  key: string;
  leaseId: string;
  startedAt: number;
  deadlineAt: number;
}
interface GoalState extends Binding {
  owner: ResourceEvidenceOwner;
  isLive: ResourceEvidenceOwner["isLive"];
  counts: Map<string, number>;
  revoked: boolean;
}
const failure = (code: string) => new Error(`RESOURCE_EVIDENCE_${code}`);
const canonical = (name: string) => (name.startsWith("minecraft:") ? name.slice(10) : name);

/** Only exact owned receipts for a previously claimed, still-current goal operation count. */
export class ResourceEvidenceLedger {
  private readonly states = new WeakMap<GoalEvidenceScope, GoalState>();
  private readonly accepted = new WeakMap<object, GoalEvidenceScope>();
  // Per-client lifetime only; retiring a goal must not renew its task budget.
  private readonly deadlines = new Map<string, number>();
  private current: GoalEvidenceScope | undefined;
  private claim: { scope: GoalEvidenceScope; operationId: string } | undefined;
  private lastOperation = 0n;
  private lifecycleRevision = 0;
  constructor(private readonly options: { client: ResourceEvidenceClient; now(): number }) {}

  private binding(owner: ResourceEvidenceOwner): Binding {
    const goal = resourceGoalSchema.parse(owner.resourceGoal);
    if (
      !owner.goalId ||
      typeof owner.goalId !== "string" ||
      !owner.taskLease?.id ||
      typeof owner.taskLease.id !== "string" ||
      !Number.isFinite(owner.taskLease.startedAt) ||
      owner.taskLease.startedAt < 0 ||
      !Number.isSafeInteger(owner.worldGeneration) ||
      owner.worldGeneration < 0 ||
      !Number.isSafeInteger(owner.ownerRevision) ||
      owner.ownerRevision < 0 ||
      !Number.isFinite(owner.deadlineAt) ||
      owner.deadlineAt <= owner.taskLease.startedAt ||
      typeof owner.isLive !== "function"
    )
      throw failure("STALE");
    return {
      goal,
      key: JSON.stringify([
        owner.goalId,
        owner.taskLease.id,
        owner.taskLease.startedAt,
        owner.worldGeneration,
        owner.ownerRevision,
        { ...goal, itemName: canonical(goal.itemName) },
      ]),
      leaseId: owner.taskLease.id,
      startedAt: owner.taskLease.startedAt,
      deadlineAt: owner.deadlineAt,
    };
  }
  private live(scope: GoalEvidenceScope): GoalState | undefined {
    const state = this.states.get(scope);
    if (!state || state.revoked || scope !== this.current) return undefined;
    try {
      // The trusted predicate can synchronously stop/replace a goal. Check all
      // captured identities and data after it returns, never lend its new scope.
      if (!state.isLive.call(state.owner)) throw failure("STALE");
      const now = this.options.now();
      const binding = this.binding(state.owner);
      if (
        !state.revoked &&
        scope === this.current &&
        this.options.client.isCurrentSession() &&
        Number.isFinite(now) &&
        now >= state.startedAt &&
        now < state.deadlineAt &&
        state.owner.isLive === state.isLive &&
        binding.key === state.key &&
        binding.deadlineAt === state.deadlineAt
      )
        return state;
    } catch {
      /* Unavailable authority is never live. */
    }
    this.retire(scope);
    return undefined;
  }
  bindGoal(owner: ResourceEvidenceOwner): GoalEvidenceScope {
    const revision = this.lifecycleRevision;
    const previousScope = this.current;
    const binding = this.binding(owner);
    const now = this.options.now();
    if (
      !this.options.client.isCurrentSession() ||
      !Number.isFinite(now) ||
      now < binding.startedAt ||
      now >= binding.deadlineAt ||
      !owner.isLive()
    )
      throw failure("STALE");
    if (this.current !== previousScope || this.lifecycleRevision !== revision)
      throw failure("STALE");
    const leaseKey = JSON.stringify([binding.leaseId, binding.startedAt]);
    const originalDeadline = this.deadlines.get(leaseKey);
    if (originalDeadline !== undefined && originalDeadline !== binding.deadlineAt)
      throw failure("OWNER_CHANGED");
    const previous = this.current && this.states.get(this.current);
    const previousLive = previousScope && this.live(previousScope);
    if (this.current !== previousScope || this.lifecycleRevision !== revision)
      throw failure("STALE");
    if (previousLive && previous?.key === binding.key) return previousScope!;
    this.deadlines.set(leaseKey, binding.deadlineAt);
    return this.install(binding, owner, owner.isLive, new Map());
  }
  private install(
    binding: Binding,
    owner: ResourceEvidenceOwner,
    isLive: ResourceEvidenceOwner["isLive"],
    counts: Map<string, number>,
  ): GoalEvidenceScope {
    if (this.current) this.retire(this.current);
    const scope = Object.freeze({}) as GoalEvidenceScope;
    this.states.set(scope, {
      ...binding,
      owner,
      isLive,
      counts,
      revoked: false,
    });
    this.current = scope;
    this.lifecycleRevision++;
    return scope;
  }

  reviseGoalQuantity(
    scope: GoalEvidenceScope,
    owner: ResourceEvidenceOwner,
    isStillCurrent: () => boolean = () => true,
  ): GoalEvidenceScope {
    const previous = this.states.get(scope);
    if (!previous || previous.revoked || this.current !== scope) throw failure("STALE");
    if (this.claim) throw failure("ACTION_IN_PROGRESS");
    const revision = this.lifecycleRevision;
    const next = this.binding(owner);
    const isLive = owner.isLive;
    const goal = previous.goal;
    if (
      goal.origin !== "self_craft" ||
      next.goal.itemName !== goal.itemName ||
      next.goal.count === goal.count ||
      next.deadlineAt !== previous.deadlineAt ||
      this.binding({
        ...owner,
        resourceGoal: { ...next.goal, count: goal.count },
      }).key !== previous.key
    )
      throw failure("OWNER_CHANGED");

    // The caller checked the old predicate immediately before changing the count.
    // It is now false by design. Recheck both immutable bindings after the new probe.
    if (!isLive.call(owner) || !isStillCurrent() || !this.options.client.isCurrentSession())
      throw failure("STALE");
    const now = this.options.now();
    const unchanged = (bound: Binding, source: ResourceEvidenceOwner) => {
      const current = this.binding(source);
      return (
        current.key === bound.key &&
        current.deadlineAt === bound.deadlineAt &&
        current.goal.itemName === bound.goal.itemName
      );
    };
    if (
      !Number.isFinite(now) ||
      now < previous.startedAt ||
      now >= previous.deadlineAt ||
      !unchanged(previous, previous.owner) ||
      previous.owner.isLive !== previous.isLive ||
      !unchanged(next, owner) ||
      owner.isLive !== isLive ||
      previous.revoked ||
      this.current !== scope ||
      this.lifecycleRevision !== revision ||
      this.claim
    )
      throw failure("STALE");
    // Only the verified totals cross the boundary. Receipts stay owned by their original scope.
    return this.install(next, owner, isLive, new Map(previous.counts));
  }
  reserveOperation(scope: GoalEvidenceScope, operationId: string): void {
    if (
      !this.live(scope) ||
      !this.options.client.canBeginOperation(operationId) ||
      !/^[1-9][0-9]{0,18}$/.test(operationId) ||
      BigInt(operationId) > 9223372036854775807n ||
      BigInt(operationId) <= this.lastOperation
    )
      throw failure("STALE");
    if (this.claim) throw failure("ACTION_IN_PROGRESS");
    this.lastOperation = BigInt(operationId);
    this.claim = { scope, operationId };
  }
  discardOperation(operationId: string): void {
    if (this.claim?.operationId === operationId) this.claim = undefined;
  }
  accept(scope: GoalEvidenceScope, value: unknown): void {
    const state = this.live(scope);
    if (!state || !this.options.client.ownsSeal(value)) throw failure("STALE");
    const acceptedBy = this.accepted.get(value);
    if (acceptedBy === scope) return;
    if (acceptedBy || this.claim?.scope !== scope || this.claim.operationId !== value.operationId)
      throw failure("STALE");
    if (!value.craft.verified) throw new Error("RESOURCE_CRAFT_ORIGIN_UNVERIFIED");
    const counts = new Map(state.counts);
    for (const take of value.craft.takes) {
      const name = canonical(take.itemName);
      const count = (counts.get(name) ?? 0) + take.usableCount;
      if (!Number.isSafeInteger(count)) throw failure("LIMIT");
      counts.set(name, count);
    }
    state.counts = counts;
    this.accepted.set(value, scope);
    this.claim = undefined;
  }
  count(scope: GoalEvidenceScope, itemName: string): number {
    if (!resourceIdentifierSchema.safeParse(itemName).success) return 0;
    return this.live(scope)?.counts.get(canonical(itemName)) ?? 0;
  }
  isCurrentGoal(scope: GoalEvidenceScope): boolean {
    return this.live(scope) !== undefined;
  }
  invalidate(scope: GoalEvidenceScope): void {
    if (this.states.has(scope)) this.lifecycleRevision++;
    this.retire(scope);
  }
  private retire(scope: GoalEvidenceScope): void {
    const state = this.states.get(scope);
    if (state) {
      state.revoked = true;
      state.counts.clear();
    }
    if (this.claim?.scope === scope) this.claim = undefined;
  }
}
