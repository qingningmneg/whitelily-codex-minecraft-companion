import { z } from "zod";
import {
  inventoryViewSchema,
  resourceGoalSchema,
  type InventoryView,
  type ResourceGoal,
} from "../resources/resourceTypes.js";

export interface GoalEvidenceInput {
  resourceGoal: ResourceGoal | null;
  currentWorldGeneration: number;
  inventoryWorldGeneration: number;
  inventory: InventoryView;
  /** Independently server-attributed output under this exact goal; SDK success is insufficient. */
  confirmedCraftCount: number;
  outstandingPlots: number;
  maintenanceAvailable: boolean;
  /** Captured before the fresh read; cached observations cannot pass this boundary. */
  observationStartedAt: number;
  now: number;
}
export interface GoalVerification {
  verifiedCount?: number;
  status: "completed" | "partial" | "unverified";
  itemGoalMet: boolean;
  maintenanceGoalMet: boolean;
  reasonCodes: readonly string[];
}
const count = z.number().nonnegative().int().safe();
const evidenceSchema = z
  .strictObject({
    resourceGoal: resourceGoalSchema,
    currentWorldGeneration: count,
    inventoryWorldGeneration: count,
    inventory: inventoryViewSchema,
    confirmedCraftCount: count,
    outstandingPlots: count.max(256),
    maintenanceAvailable: z.boolean(),
    observationStartedAt: count,
    now: count,
  })
  .refine((input) => input.observationStartedAt <= input.now);
const canonical = (name: string) => name.replace(/^minecraft:/, "");
const unknown = (reason: string): GoalVerification => ({
  status: "unverified",
  itemGoalMet: false,
  maintenanceGoalMet: false,
  reasonCodes: [reason],
});

/** Pure postcondition check. Model status, promises and persistent old actions are not evidence. */
export function verifyGoalEvidence(raw: GoalEvidenceInput): GoalVerification {
  const parsed = evidenceSchema.safeParse(raw);
  if (!parsed.success) return unknown("RESOURCE_GOAL_EVIDENCE_INVALID");
  const input = parsed.data;
  const observedAt = Date.parse(input.inventory.observedAt);
  if (
    !input.inventory.complete ||
    input.currentWorldGeneration !== input.inventoryWorldGeneration ||
    observedAt < input.observationStartedAt ||
    observedAt > input.now
  )
    return unknown("RESOURCE_INVENTORY_UNVERIFIED");
  const held = input.inventory.items
    .filter((item) => canonical(item.name) === canonical(input.resourceGoal.itemName))
    .reduce((total, item) => total + item.count, 0);
  if (!Number.isSafeInteger(held)) return unknown("RESOURCE_INVENTORY_UNVERIFIED");
  const reasons: string[] = [];
  const quantityMet = held >= input.resourceGoal.count;
  const originMet =
    input.resourceGoal.origin === "have" || input.confirmedCraftCount >= input.resourceGoal.count;
  if (!quantityMet) reasons.push("RESOURCE_ITEM_GOAL_UNMET");
  if (!originMet) reasons.push("RESOURCE_CRAFT_ORIGIN_UNVERIFIED");
  const itemGoalMet = quantityMet && originMet;
  // An item-goal field cannot erase obligations created by real prior crop mutations.
  const maintenanceGoalMet = input.maintenanceAvailable && input.outstandingPlots === 0;
  if (!input.maintenanceAvailable) reasons.push("RESOURCE_MAINTENANCE_UNAVAILABLE");
  else if (input.outstandingPlots > 0) reasons.push("RESOURCE_RESTORATION_OUTSTANDING");
  return {
    verifiedCount:
      input.resourceGoal.origin === "have" ? held : Math.min(held, input.confirmedCraftCount),
    status: itemGoalMet ? (maintenanceGoalMet ? "completed" : "partial") : "unverified",
    itemGoalMet,
    maintenanceGoalMet,
    reasonCodes: reasons,
  };
}
