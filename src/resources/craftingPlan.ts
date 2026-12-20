import { z } from "zod";
import { queryRecipes, type RecipeQuerySource } from "./recipeQuery.js";
import {
  inventoryViewSchema,
  resourceIdentifierSchema,
  resourceReferenceSchema,
  type InventoryView,
  type RecipeOption,
  type RecipeQueryResult,
} from "./resourceTypes.js";

export interface CraftingPlanRequest {
  itemName: string;
  count: number;
  origin: "have" | "self_craft";
}
export interface CraftingPlanProgress {
  confirmedCraftCount: number | null;
}
export interface CraftingPlanStep {
  recipeId: string;
  itemName: string;
  craftCount: number;
  producedCount: number;
  ingredients: readonly { name: string; count: number }[];
  requiresTable: boolean;
  source: "sdk_registry" | "server_confirmed";
  serverVerified: boolean;
}
export interface CraftingPlanResult {
  status: "planned" | "partial" | "unavailable";
  steps: readonly CraftingPlanStep[];
  missing: readonly { name: string; count: number }[];
  reasons: readonly string[];
  inventoryObservedAt: string;
  additionalOutputRequired: number | null;
}

const quantity = z.number().int().nonnegative().safe();
const positiveQuantity = z.number().int().positive().safe();
const itemAmount = z.strictObject({ name: resourceIdentifierSchema, count: positiveQuantity });
const planReasonSchema = z.enum([
  "RESOURCE_PLAN_CYCLE",
  "RESOURCE_PLAN_DEPTH_LIMIT",
  "RESOURCE_PLAN_NODE_LIMIT",
  "RESOURCE_PLAN_STEP_LIMIT",
  "RESOURCE_PLAN_QUANTITY_OVERFLOW",
  "RESOURCE_PLAN_INVENTORY_PARTIAL",
  "RESOURCE_PLAN_PROGRESS_UNAVAILABLE",
  "RESOURCE_PLAN_GOAL_MISMATCH",
  "RESOURCE_PLAN_RECIPES_PARTIAL",
  "RESOURCE_PLAN_RECIPE_UNAVAILABLE",
  "RESOURCE_PLAN_INVALID_INPUT",
]);
type PlanReason = z.infer<typeof planReasonSchema>;

export const craftingPlanRequestSchema = z.strictObject({
  itemName: resourceIdentifierSchema,
  count: z.number().int().min(1).max(64),
  origin: z.enum(["have", "self_craft"]),
});
export const craftingPlanResultSchema = z.strictObject({
  status: z.enum(["planned", "partial", "unavailable"]),
  steps: z
    .array(
      z
        .strictObject({
          recipeId: resourceReferenceSchema,
          itemName: resourceIdentifierSchema,
          craftCount: positiveQuantity,
          producedCount: positiveQuantity,
          ingredients: z.array(itemAmount).readonly(),
          requiresTable: z.boolean(),
          source: z.enum(["sdk_registry", "server_confirmed"]),
          serverVerified: z.boolean(),
        })
        .refine((step) => step.serverVerified === (step.source === "server_confirmed")),
    )
    .max(64)
    .readonly(),
  missing: z.array(itemAmount).readonly(),
  reasons: z.array(planReasonSchema).max(11).readonly(),
  inventoryObservedAt: z.iso.datetime(),
  additionalOutputRequired: quantity.nullable(),
});

interface PlanningState {
  stock: Map<string, number>;
  missing: Map<string, number>;
  steps: CraftingPlanStep[];
  reasons: Set<PlanReason>;
}

function checkedQuantity(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("RESOURCE_PLAN_QUANTITY_OVERFLOW");
  }
  return value;
}

function addQuantity(counts: Map<string, number>, name: string, count: number): void {
  counts.set(name, checkedQuantity((counts.get(name) ?? 0) + count));
}

function copyState(state: PlanningState): PlanningState {
  return {
    stock: new Map(state.stock),
    missing: new Map(state.missing),
    steps: [...state.steps],
    reasons: new Set(state.reasons),
  };
}

function missingTotal(state: PlanningState): number {
  let total = 0;
  for (const count of state.missing.values()) total = checkedQuantity(total + count);
  return total;
}

const canonicalName = (name: string) => name.replace(/^minecraft:/, "");

export function planCrafting(
  request: CraftingPlanRequest,
  inventory: InventoryView,
  source: RecipeQuerySource,
  progress: CraftingPlanProgress,
  signal: AbortSignal,
): CraftingPlanResult {
  signal.throwIfAborted();
  const parsedInventory = inventoryViewSchema.safeParse(inventory);
  const parsedRequest = craftingPlanRequestSchema.safeParse(request);
  const parsedProgress = z
    .strictObject({ confirmedCraftCount: quantity.nullable() })
    .safeParse(progress);
  const empty: CraftingPlanResult = {
    status: "unavailable",
    steps: [],
    missing: [],
    reasons: [],
    inventoryObservedAt: parsedInventory.success
      ? parsedInventory.data.observedAt
      : "1970-01-01T00:00:00.000Z",
    additionalOutputRequired: null,
  };
  if (!parsedRequest.success || !parsedInventory.success || !parsedProgress.success) {
    return { ...empty, reasons: ["RESOURCE_PLAN_INVALID_INPUT"] };
  }
  if (!parsedInventory.data.complete) {
    return { ...empty, status: "partial", reasons: ["RESOURCE_PLAN_INVENTORY_PARTIAL"] };
  }
  if (request.origin === "self_craft" && progress.confirmedCraftCount === null) {
    return { ...empty, status: "partial", reasons: ["RESOURCE_PLAN_PROGRESS_UNAVAILABLE"] };
  }

  let state: PlanningState = {
    stock: new Map(),
    missing: new Map(),
    steps: [],
    reasons: new Set(),
  };
  let additionalOutputRequired: number | null = null;
  let expandedNodes = 0;
  let nodeLimitReached = false;
  const recipeCache = new Map<string, { result: RecipeQueryResult; rawCount: number }>();

  function readRecipes(name: string): { result: RecipeQueryResult; rawCount: number } {
    signal.throwIfAborted();
    const cached = recipeCache.get(name);
    if (cached) return cached;
    let rawCount = 0;
    const result = queryRecipes(name, 1, parsedInventory.data!, {
      itemByName: (item) => source.itemByName(item),
      itemName: (id) => source.itemName(id),
      recipesAll: (id) => {
        const recipes = source.recipesAll(id);
        rawCount = recipes.length;
        return recipes;
      },
    });
    signal.throwIfAborted();
    const read = { result, rawCount };
    recipeCache.set(name, read);
    return read;
  }

  function fulfill(
    name: string,
    amount: number,
    current: PlanningState,
    ancestors: ReadonlySet<string>,
    depth: number,
    isRoot = false,
  ): boolean {
    signal.throwIfAborted();
    let needed = checkedQuantity(amount);
    if (!isRoot) {
      const held = current.stock.get(name) ?? 0;
      const consumed = Math.min(held, needed);
      current.stock.set(name, held - consumed);
      needed -= consumed;
    }
    if (needed === 0) return true;
    if (ancestors.has(name)) {
      current.reasons.add("RESOURCE_PLAN_CYCLE");
      return false;
    }
    if (depth > 12) {
      current.reasons.add("RESOURCE_PLAN_DEPTH_LIMIT");
      return false;
    }
    const { result, rawCount } = readRecipes(name);
    if (
      result.status === "partial" ||
      result.truncated ||
      (rawCount > 0 && !result.options.length)
    ) {
      current.reasons.add("RESOURCE_PLAN_RECIPES_PARTIAL");
    }
    if (!result.options.length) {
      addQuantity(current.missing, name, needed);
      if (isRoot) current.reasons.add("RESOURCE_PLAN_RECIPE_UNAVAILABLE");
      return !isRoot && rawCount === 0;
    }
    const path = new Set(ancestors).add(name);
    let best: { state: PlanningState; fulfilled: boolean; missing: number } | undefined;
    const options = [...result.options].sort((left, right) =>
      left.recipeId.localeCompare(right.recipeId),
    );
    for (const option of options) {
      signal.throwIfAborted();
      if (expandedNodes >= 256) {
        nodeLimitReached = true;
        current.reasons.add("RESOURCE_PLAN_NODE_LIMIT");
        break;
      }
      expandedNodes += 1;
      const branch = copyState(current);
      const fulfilled = expandRecipe(option, needed, branch, path, depth);
      const missing = missingTotal(branch);
      if (
        !best ||
        (fulfilled && !best.fulfilled) ||
        (fulfilled === best.fulfilled && missing < best.missing)
      ) {
        best = { state: branch, fulfilled, missing };
      }
      // A deterministic fully supplied branch needs no further alternatives.
      if (fulfilled && missing === missingTotal(current)) break;
    }
    if (!best) return false;
    if (!isRoot && !best.fulfilled && best.state.reasons.has("RESOURCE_PLAN_CYCLE")) {
      // Reversible compression cannot supply absent materials. Report this
      // dependency's deficit without committing its speculative recipe branch.
      for (const reason of best.state.reasons) current.reasons.add(reason);
      addQuantity(current.missing, name, needed);
      return false;
    }
    current.stock = best.state.stock;
    current.missing = best.state.missing;
    current.steps = best.state.steps;
    current.reasons = best.state.reasons;
    return best.fulfilled;
  }

  function expandRecipe(
    option: RecipeOption,
    needed: number,
    current: PlanningState,
    path: ReadonlySet<string>,
    depth: number,
  ): boolean {
    const craftCount = checkedQuantity(Math.ceil(needed / option.outputPerCraft));
    const producedCount = checkedQuantity(craftCount * option.outputPerCraft);
    const ingredients = option.ingredients.map((ingredient) => ({
      name: canonicalName(ingredient.name),
      count: checkedQuantity(ingredient.required * craftCount),
    }));
    for (const ingredient of ingredients) {
      if (!fulfill(ingredient.name, ingredient.count, current, path, depth + 1)) return false;
    }
    if (current.steps.length >= 64) {
      current.reasons.add("RESOURCE_PLAN_STEP_LIMIT");
      return false;
    }
    current.steps.push({
      recipeId: option.recipeId,
      itemName: canonicalName(option.resultName),
      craftCount,
      producedCount,
      ingredients,
      requiresTable: option.requiresTable,
      source: option.source,
      serverVerified: option.serverVerified,
    });
    addQuantity(current.stock, canonicalName(option.resultName), producedCount - needed);
    return true;
  }

  try {
    for (const item of parsedInventory.data.items)
      addQuantity(state.stock, canonicalName(item.name), item.count);
    const target = canonicalName(request.itemName);
    const held = state.stock.get(target) ?? 0;
    additionalOutputRequired = Math.max(0, request.count - held);
    if (request.origin === "self_craft") {
      additionalOutputRequired = Math.max(
        additionalOutputRequired,
        request.count - progress.confirmedCraftCount!,
      );
    }
    // Keep the held portion of the final goal outside the ingredient ledger.
    // Stock beyond that reserve can still participate in reversible recipes.
    const reserved = Math.min(held, Math.max(0, request.count - additionalOutputRequired));
    state.stock.set(target, held - reserved);
    if (additionalOutputRequired > 0)
      fulfill(target, additionalOutputRequired, state, new Set(), 1, true);
    signal.throwIfAborted();
    if (nodeLimitReached) state.reasons.add("RESOURCE_PLAN_NODE_LIMIT");
    let status: CraftingPlanResult["status"] = state.reasons.size ? "partial" : "planned";
    if (state.reasons.has("RESOURCE_PLAN_RECIPE_UNAVAILABLE")) status = "unavailable";
    return craftingPlanResultSchema.parse({
      status,
      steps: state.steps,
      missing: [...state.missing]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([name, count]) => ({ name, count })),
      reasons: [...state.reasons].sort(),
      inventoryObservedAt: inventory.observedAt,
      additionalOutputRequired,
    });
  } catch (error) {
    signal.throwIfAborted();
    const reason =
      error instanceof Error && error.message === "RESOURCE_PLAN_QUANTITY_OVERFLOW"
        ? "RESOURCE_PLAN_QUANTITY_OVERFLOW"
        : "RESOURCE_PLAN_RECIPES_PARTIAL";
    return { ...empty, status: "partial", additionalOutputRequired, reasons: [reason] };
  }
}
