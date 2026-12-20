import { z } from "zod";
import type { Vec3 } from "../domain/types.js";
import type {
  CraftingPlanRequest,
  CraftingPlanProgress,
  CraftingPlanResult,
} from "./craftingPlan.js";

export const resourceIdentifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_.:-]+$/);
export const resourceReferenceSchema = z.string().min(1).max(128);
export const triStateSchema = z.enum(["yes", "no", "unknown"]);
export const knowledgeStatusSchema = z.enum(["ready", "partial", "unavailable", "stale"]);
export const resourceGroupSchema = z.enum(["wheat", "mature_wheat", "iron_ore", "coal_ore"]);
export const resourceSelectorSchema = z.union([
  z.strictObject({
    names: z
      .array(resourceIdentifierSchema)
      .min(1)
      .max(8)
      .refine((names) => new Set(names).size === names.length)
      .readonly(),
  }),
  z.strictObject({ group: resourceGroupSchema }),
]);
const count = z.number().int().nonnegative();
const positiveCount = z.number().int().positive();
const blockPosition = z.strictObject({
  x: z.number().int().safe(),
  y: z.number().int().safe(),
  z: z.number().int().safe(),
});
const observedAt = z.iso.datetime();

export const searchResourcesInputSchema = z.strictObject({
  selector: resourceSelectorSchema,
  scope: z.literal("loaded"),
  radius: z.number().int().min(1).max(1024).nullable(),
  maxResults: z.number().int().min(1).max(32),
  cursor: resourceReferenceSchema.nullable(),
});
export const resourceCandidateSchema = z.strictObject({
  candidateId: resourceReferenceSchema,
  blockName: resourceIdentifierSchema,
  position: blockPosition,
  properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).readonly(),
  distance: z.number().nonnegative(),
  exposed: triStateSchema,
});
export const resourceSearchPageSchema = z
  .strictObject({
    status: knowledgeStatusSchema,
    candidates: z.array(resourceCandidateSchema).max(32).readonly(),
    coverage: z.strictObject({
      loadedColumnsAtStart: count,
      scannedBlocks: count.max(65536),
      complete: z.boolean(),
    }),
    nextCursor: resourceReferenceSchema.nullable(),
    observedAt,
  })
  .refine((page) =>
    page.status === "ready"
      ? page.coverage.complete && page.nextCursor === null
      : !page.coverage.complete && (page.status !== "partial" || page.nextCursor !== null),
  );
export const acquisitionAssessmentSchema = z.strictObject({
  candidateId: resourceReferenceSchema,
  reachability: triStateSchema,
  reasonCode: resourceIdentifierSchema.nullable().or(
    z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Z0-9_]+$/),
  ),
  estimatedHorizontalTravel: z.number().nonnegative().nullable(),
  additionalBlockChanges: count.nullable(),
  requiredTool: resourceIdentifierSchema.nullable(),
  dangers: z.array(resourceIdentifierSchema).max(16).readonly(),
  hazardsKnown: triStateSchema,
});
const inventoryItem = z.strictObject({ name: resourceIdentifierSchema, count: positiveCount });
export const inventoryViewSchema = z.strictObject({
  items: z.array(inventoryItem).readonly(),
  equipment: z.array(inventoryItem.extend({ destination: resourceIdentifierSchema })).readonly(),
  complete: z.boolean(),
  observedAt,
});
export const recipeOptionSchema = z
  .strictObject({
    recipeId: resourceReferenceSchema,
    source: z.enum(["sdk_registry", "server_confirmed"]),
    serverVerified: z.boolean(),
    resultName: resourceIdentifierSchema,
    outputPerCraft: positiveCount,
    craftCount: positiveCount,
    requiresTable: z.boolean(),
    ingredients: z
      .array(
        z
          .strictObject({
            name: resourceIdentifierSchema,
            required: count,
            available: count,
            missing: count,
          })
          .refine((row) => row.missing === Math.max(0, row.required - row.available)),
      )
      .readonly(),
  })
  .refine((option) => option.serverVerified === (option.source === "server_confirmed"));
export const recipeQueryResultSchema = z.strictObject({
  status: knowledgeStatusSchema,
  options: z.array(recipeOptionSchema).max(8).readonly(),
  truncated: z.boolean(),
});
export const resourceGoalSchema = z.strictObject({
  itemName: resourceIdentifierSchema,
  count: z.number().int().min(1).max(64),
  origin: z.enum(["have", "self_craft"]),
  maintenance: z.enum(["restore_crop", "none"]),
});

export type TriState = z.infer<typeof triStateSchema>;
export type KnowledgeStatus = z.infer<typeof knowledgeStatusSchema>;
export type ResourceGroup = z.infer<typeof resourceGroupSchema>;
export type ResourceSelector = z.infer<typeof resourceSelectorSchema>;
export type SearchResourcesInput = z.infer<typeof searchResourcesInputSchema>;
export type ResourceCandidate = z.infer<typeof resourceCandidateSchema>;
export type ResourceSearchPage = z.infer<typeof resourceSearchPageSchema>;
export type AcquisitionAssessment = z.infer<typeof acquisitionAssessmentSchema>;
export type InventoryView = z.infer<typeof inventoryViewSchema>;
export type RecipeOption = z.infer<typeof recipeOptionSchema>;
export type RecipeQueryResult = z.infer<typeof recipeQueryResultSchema>;
export type ResourceGoal = z.infer<typeof resourceGoalSchema>;

export interface ResourceReadPort {
  /** Bind references to a validated tool turn; repeated binds of the same turn preserve paging. */
  bindTurn(turnLease: string): void;
  /** Internal synchronous fence for the exact page object returned by this reader. */
  assertSearchPage(page: ResourceSearchPage): void;
  /** Private scan geometry. Never serialized into an MCP response. */
  capturedColumns?(page: ResourceSearchPage): readonly string[];
  /** Private loaded-resource search for route ranking only. Never issues a candidate reference. */
  resourceDirection?(selector: ResourceSelector, radius: number, signal: AbortSignal): Vec3 | null;
  searchResources(input: SearchResourcesInput, signal: AbortSignal): Promise<ResourceSearchPage>;
  inspectCandidate(candidateId: string, signal: AbortSignal): Promise<ResourceCandidate | null>;
  assessResources(
    candidateIds: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly AcquisitionAssessment[]>;
  inventory(signal: AbortSignal): Promise<InventoryView>;
  /** Local route ranking only. Never grants permission to query inventory or harvest. */
  toolForBlock?(name: string, inventory: InventoryView): "ready" | "missing" | "unknown";
  craftingPlan(
    request: CraftingPlanRequest,
    progress: CraftingPlanProgress,
    signal: AbortSignal,
  ): Promise<CraftingPlanResult>;
  recipes(
    itemName: string,
    requestedOutput: number,
    signal: AbortSignal,
  ): Promise<RecipeQueryResult>;
  invalidate(): void;
  close(): void;
}
