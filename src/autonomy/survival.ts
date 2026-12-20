import type { WorldSnapshot } from "../domain/types.js";

export const RETREAT_RADIUS = 8;

export type SurvivalPriority = "nearby_threat" | "low_health" | "hungry" | "food_shortage";

// A positive hint in the snapshot only. Raw ingredients and unsafe or unknown
// items never imply a ready meal, and a missing hint cannot prove an empty bag.
const readyFood = new Set([
  "bread",
  "apple",
  "carrot",
  "baked_potato",
  "beetroot",
  "melon_slice",
  "sweet_berries",
  "glow_berries",
  "dried_kelp",
  "cookie",
  "pumpkin_pie",
  "cooked_beef",
  "cooked_porkchop",
  "cooked_chicken",
  "cooked_mutton",
  "cooked_rabbit",
  "cooked_cod",
  "cooked_salmon",
  "mushroom_stew",
  "beetroot_soup",
  "rabbit_stew",
  "golden_carrot",
]);

export function seesReadyFood(world: WorldSnapshot): boolean {
  return world.inventorySummary.some(
    ({ name, count }) =>
      Number.isSafeInteger(count) && count > 0 && readyFood.has(name.replace(/^minecraft:/, "")),
  );
}

/** Rank observations only. No action or permission is inferred from a need. */
export function survivalPriority(world: WorldSnapshot): SurvivalPriority | null {
  if (
    world.nearbyHostiles.some(
      ({ position }) =>
        Math.hypot(
          position.x - world.botPosition.x,
          position.y - world.botPosition.y,
          position.z - world.botPosition.z,
        ) <= RETREAT_RADIUS,
    )
  )
    return "nearby_threat";
  if (world.health > 0 && world.health <= 8) return "low_health";
  if (!Number.isFinite(world.food) || world.food < 0) return null;
  if (world.food <= 10) return "hungry";
  if (world.food <= 16 && !seesReadyFood(world)) return "food_shortage";
  return null;
}
