import type { Vec3 } from "../domain/types.js";
import type { HouseVoxel } from "./houseDesign.js";

export interface HouseMaterials {
  built: number;
  /** Unfinished voxels, before applying inventory. */
  remaining: Record<string, number>;
  /** Positive inventory deficits. No credit for future crafts. */
  missing: Record<string, number>;
  /** Logs still required as blocks, including those not gathered yet. */
  reserveOakLogs: number;
  /** Additional logs required for construction and plank crafting together. */
  gatherOakLogs: number;
  /** Output count for the next craft_item call using the current stock only. */
  craftOakPlanks: number;
  ready: boolean;
  blocked?: Vec3;
  /** Name observed at the first blocked cell, if readable and safe to inspect. */
  blockedName?: string;
}

const canonical = (name: string) => name.replace(/^minecraft:/u, "");

/** Keep a small cabin local. Quote the actual outer search bound in the preview. */
export function timberRadius(blocks: readonly HouseVoxel[]): number {
  const logCost = blocks.reduce(
    (sum, b) => sum + (b.block === "oak_log" ? 1 : b.block === "oak_planks" ? 0.25 : 0),
    0,
  );
  return logCost > 32 ? 80 : 32;
}

/** Recompute from an approved drawing and a fresh observation before each supply step. */
export function planHouseMaterials(
  blocks: readonly HouseVoxel[],
  inventory: readonly { name: string; count: number }[],
  origin: Vec3,
  read: (position: Vec3) => { name: string } | undefined,
): HouseMaterials {
  const needs = new Map<string, number>();
  let built = 0;
  let blocked: Vec3 | undefined;
  let blockedName: string | undefined;
  for (const { x, y, z, block } of blocks) {
    const position = { x: origin.x + x, y: origin.y + y, z: origin.z + z };
    const cell = read(position);
    const name = cell && canonical(cell.name);
    if (name === block) {
      built++;
      continue;
    }
    if (!blocked && name !== "air" && name !== "cave_air") {
      blocked = position;
      blockedName = name;
    }
    needs.set(block, (needs.get(block) ?? 0) + 1);
  }
  const stock = new Map<string, number>();
  for (const item of inventory) {
    if (!Number.isSafeInteger(item.count) || item.count <= 0) continue;
    const name = canonical(item.name);
    stock.set(name, (stock.get(name) ?? 0) + item.count);
  }
  const deficits = new Map<string, number>();
  for (const [name, count] of needs) {
    const shortage = count - (stock.get(name) ?? 0);
    if (shortage > 0) deficits.set(name, shortage);
  }

  // Oak crafting consumes one log per four planks. Keep every frame log
  // untouched and cap a single craft_item request at one output stack.
  const reserveOakLogs = needs.get("oak_log") ?? 0;
  const freeLogs = (stock.get("oak_log") ?? 0) - reserveOakLogs;
  const batches = Math.ceil((deficits.get("oak_planks") ?? 0) / 4);
  return {
    built,
    remaining: Object.fromEntries(needs),
    missing: Object.fromEntries(deficits),
    reserveOakLogs,
    gatherOakLogs: blocked ? 0 : Math.max(0, batches - freeLogs),
    craftOakPlanks: blocked ? 0 : Math.min(16, batches, Math.max(0, freeLogs)) * 4,
    ready: blocks.length > 0 && !blocked && !deficits.size,
    ...(blocked ? { blocked } : {}),
    ...(blockedName ? { blockedName } : {}),
  };
}
