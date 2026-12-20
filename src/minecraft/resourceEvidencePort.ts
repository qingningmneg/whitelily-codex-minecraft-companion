import type { GameAction } from "../domain/types.js";
import type { ResourceGoal } from "../resources/resourceTypes.js";
import type { TaskLease } from "../safety/taskBudget.js";
import type { EvidenceActionAuthority } from "./operationWriterFence.js";
export type { EvidenceActionAuthority } from "./operationWriterFence.js";

declare const goalEvidenceScope: unique symbol;
export interface GoalEvidenceScope {
  readonly [goalEvidenceScope]: true;
}
export interface ResourceEvidenceOwner {
  goalId: string;
  taskLease: TaskLease;
  worldGeneration: number;
  ownerRevision: number;
  deadlineAt: number;
  resourceGoal: ResourceGoal;
  isLive(): boolean;
}
/** Internal execution proof only; never model input, persistence or permission. */
export interface ResourceEvidencePort {
  bindGoal(owner: ResourceEvidenceOwner): GoalEvidenceScope;
  /** Check isCurrentGoal immediately before synchronously revising a live self-craft total. */
  reviseGoalQuantity?(scope: GoalEvidenceScope, owner: ResourceEvidenceOwner): GoalEvidenceScope;
  invalidateGoal(scope: GoalEvidenceScope): void;
  confirmedCraftCount(scope: GoalEvidenceScope, itemName: string): number;
  isCurrentGoal(scope: GoalEvidenceScope): boolean;
  runAction(
    action: GameAction,
    authority: EvidenceActionAuthority,
    signal: AbortSignal,
    dispatch: (signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
}
