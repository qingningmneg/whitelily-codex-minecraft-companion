import { z } from "zod";
import type { CompanionTaskBudgetView } from "../companion/promptBuilder.js";

export interface HarvestPolicyInput {
  resourceKind: "wheat" | "ore";
  goalMode: "normal_harvest" | "clear_plot";
  observedSeeds: number;
  outstandingPlots: number;
  bootstrapAttempts: number;
  plantingAuthorized: boolean;
  remainingBudget: CompanionTaskBudgetView["remaining"];
}
export interface HarvestPolicyDecision {
  allowed: boolean;
  reasonCode: string | null;
  requiredRestoration: "replant" | "none";
  /** Policy floor only; the existing task budget charges actual actions exactly once. */
  reservedBlockChanges: number;
}
const count = z.number().nonnegative().int().safe();
const inputSchema = z.strictObject({
  resourceKind: z.enum(["wheat", "ore"]),
  goalMode: z.enum(["normal_harvest", "clear_plot"]),
  observedSeeds: count,
  outstandingPlots: count,
  bootstrapAttempts: count,
  plantingAuthorized: z.boolean(),
  remainingBudget: z.strictObject({
    toolCalls: count,
    blockChanges: count,
    horizontalTravel: z.number().nonnegative().finite(),
    durationMs: z.number().nonnegative().finite(),
    dangerousOperations: count,
  }),
});

/** Only trusted structured goal context may choose clear_plot; never interpret summary or chat. */
export function evaluateHarvestPolicy(raw: HarvestPolicyInput): HarvestPolicyDecision {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success)
    return {
      allowed: false,
      reasonCode: "RESOURCE_POLICY_INVALID",
      requiredRestoration: "none",
      reservedBlockChanges: 0,
    };
  const input = parsed.data;
  const restores = input.resourceKind === "wheat" && input.goalMode === "normal_harvest";
  const floor = restores ? 2 : 1;
  const result = (reasonCode: string | null): HarvestPolicyDecision => ({
    allowed: reasonCode === null,
    reasonCode,
    requiredRestoration: restores ? "replant" : "none",
    reservedBlockChanges: floor,
  });
  if (restores) {
    if (!input.plantingAuthorized) return result("RESOURCE_REPLANT_PERMISSION_REQUIRED");
    if (input.outstandingPlots > 0) return result("RESOURCE_RESTORATION_OUTSTANDING");
    if (input.observedSeeds === 0 && input.bootstrapAttempts >= 3)
      return result("RESOURCE_BOOTSTRAP_LIMIT");
  }
  if (
    input.remainingBudget.blockChanges < floor ||
    input.remainingBudget.toolCalls < floor ||
    input.remainingBudget.durationMs <= 0
  )
    return result("RESOURCE_BUDGET_INSUFFICIENT");
  return result(null);
}
