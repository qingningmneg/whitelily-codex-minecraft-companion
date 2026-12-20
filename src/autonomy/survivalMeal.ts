import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import type { FoodDelta } from "../minecraft/minecraftPort.js";
import type { InventoryView } from "../resources/resourceTypes.js";

const foodNames = ["bread", "cooked_cod", "cooked_salmon"] as const;
export const canonical = (name: string) => name.replace(/^minecraft:/, "");
export function quantity(view: InventoryView, name: string): number {
  if (!view.complete) throw new Error("INVENTORY_INCOMPLETE");
  const count = view.items.reduce(
    (sum, item) => (canonical(item.name) === canonical(name) ? sum + item.count : sum),
    0,
  );
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("INVENTORY_INVALID");
  return count;
}
export function plainMeals(view: InventoryView, game: MinecraftPort) {
  let total = 0;
  const names: string[] = [];
  for (const name of foodNames) {
    const count = quantity(view, name);
    if (count > 0 && game.plainInventoryCount?.(name) === count) {
      total += count;
      names.push(name);
    }
  }
  return { total, names };
}
// During equip the server snapshot can become stale. Count only currently
// usable stacks, including a spare of a different eligible food type.
export function hasMealReserve(game: MinecraftPort): boolean {
  return foodNames.reduce((sum, name) => sum + (game.plainInventoryCount?.(name) ?? 0), 0) >= 2;
}

export function supplyNeeds(view: InventoryView, game: MinecraftPort) {
  const bread = Math.max(0, 2 - plainMeals(view, game).total);
  return { bread, shortOfWheat: quantity(view, "wheat") < 3 * bread };
}

// A newly supplied food may be absent from the last server snapshot entirely.
export function supplyStockMatches(view: InventoryView, game: MinecraftPort) {
  if (game.plainInventoryCount?.("wheat") !== quantity(view, "wheat")) return false;
  return foodNames.every((name) => {
    const count = game.plainInventoryCount?.(name);
    // Ignore an ineligible fish class. Bread is the planned output and must be verifiable.
    return (name !== "bread" && count === null) || count === quantity(view, name);
  });
}

export function verifyMeal(
  delta: FoodDelta | undefined,
  before: { count: number; food?: number | undefined },
  count: number,
  food: number,
) {
  return (
    delta !== undefined &&
    before.food !== undefined &&
    delta.foodBefore === before.food &&
    delta.foodAfter > delta.foodBefore &&
    food === delta.foodAfter &&
    food <= 20 &&
    count === before.count - 1
  );
}
