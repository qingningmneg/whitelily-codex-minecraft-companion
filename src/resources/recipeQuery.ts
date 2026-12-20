import { createHash } from "node:crypto";
import { z } from "zod";
import {
  inventoryViewSchema,
  recipeQueryResultSchema,
  resourceIdentifierSchema,
  type InventoryView,
  type RecipeOption,
  type RecipeQueryResult,
} from "./resourceTypes.js";

export interface PlayerInventoryData {
  type: string | number;
  slots: readonly unknown[];
  inventoryStart: number;
  inventoryEnd: number;
  selectedItem: unknown;
}
const itemSchema = z.object({
  name: resourceIdentifierSchema,
  count: z.number().int().positive().safe(),
});

export function createInventoryView(
  inventory: PlayerInventoryData,
  now: () => number = Date.now,
): InventoryView {
  if (
    inventory.type !== "minecraft:inventory" ||
    inventory.inventoryStart !== 9 ||
    inventory.inventoryEnd !== 45 ||
    inventory.slots.length !== 46
  ) {
    return { items: [], equipment: [], complete: false, observedAt: new Date(now()).toISOString() };
  }
  const counts = new Map<string, number>();
  const equipment: { name: string; count: number; destination: string }[] = [];
  let complete =
    inventory.type === "minecraft:inventory" &&
    inventory.inventoryStart === 9 &&
    inventory.inventoryEnd === 45 &&
    inventory.slots.length === 46 &&
    inventory.selectedItem === null;
  const equipmentSlots: Readonly<Record<number, string>> = {
    5: "head",
    6: "torso",
    7: "legs",
    8: "feet",
    45: "offhand",
  };
  for (let slot = 0; slot < 46; slot++) {
    const raw = inventory.slots[slot];
    if (raw === null) continue;
    const parsed = itemSchema.safeParse(raw);
    if (!parsed.success) {
      complete = false;
      continue;
    }
    const item = parsed.data;
    if (slot >= 9 && slot < 45) counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
    else if (equipmentSlots[slot]) equipment.push({ ...item, destination: equipmentSlots[slot]! });
    else complete = false;
  }
  return inventoryViewSchema.parse({
    items: [...counts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, count]) => ({ name, count })),
    equipment,
    complete,
    observedAt: new Date(now()).toISOString(),
  });
}

export interface RecipeQuerySource {
  itemByName(name: string): { id: number } | undefined;
  itemName(id: number): string | undefined;
  recipesAll(id: number): readonly unknown[];
}
const recipeItem = z.object({ id: z.number().int().safe(), count: z.number().int().safe() });
const recipe = z.object({
  result: recipeItem,
  inShape: z.array(z.array(recipeItem)).nullable().optional(),
  ingredients: z.array(recipeItem).nullable().optional(),
  requiresTable: z.boolean(),
});

export function queryRecipes(
  itemName: string,
  requestedOutput: number,
  inventory: InventoryView,
  source: RecipeQuerySource,
): RecipeQueryResult {
  resourceIdentifierSchema.parse(itemName);
  if (itemName.startsWith("minecraft:")) itemName = itemName.slice("minecraft:".length);
  z.number().int().min(1).max(64).parse(requestedOutput);
  const resultItem = source.itemByName(itemName);
  if (!resultItem) return { status: "unavailable", options: [], truncated: false };
  const rawRecipes = source.recipesAll(resultItem.id);
  const options: RecipeOption[] = [];
  let malformed = false;
  for (const raw of rawRecipes.slice(0, 8)) {
    const parsed = recipe.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.result.count <= 0 ||
      parsed.data.result.id !== resultItem.id
    ) {
      malformed = true;
      continue;
    }
    const value = parsed.data;
    const inputs = [...(value.inShape?.flat() ?? []), ...(value.ingredients ?? [])];
    const amounts = new Map<string, number>();
    let valid = inputs.length > 0;
    for (const ingredient of inputs) {
      if (ingredient.id === -1) continue;
      const name = source.itemName(ingredient.id);
      if (!name || ingredient.count === 0) {
        valid = false;
        break;
      }
      // Prismarine shaped inputs have positive counts; shapeless inputs
      // use negative delta counts in the same RecipeItem field.
      amounts.set(name, (amounts.get(name) ?? 0) + Math.abs(ingredient.count));
    }
    if (!valid || !amounts.size) {
      malformed = true;
      continue;
    }
    const craftCount = Math.ceil(requestedOutput / value.result.count);
    const ingredients = [...amounts]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, perCraft]) => {
        const required = perCraft * craftCount;
        const available = inventory.items
          .filter((item) => item.name === name)
          .reduce((sum, item) => sum + item.count, 0);
        return { name, required, available, missing: Math.max(0, required - available) };
      });
    options.push({
      recipeId: createHash("sha256").update(JSON.stringify(value)).digest("hex"),
      source: "sdk_registry",
      serverVerified: false,
      resultName: itemName,
      outputPerCraft: value.result.count,
      craftCount,
      requiresTable: value.requiresTable,
      ingredients,
    });
  }
  return recipeQueryResultSchema.parse({
    status:
      options.length === 0 ? "unavailable" : inventory.complete && !malformed ? "ready" : "partial",
    options,
    truncated: rawRecipes.length > 8,
  });
}
