import type { GameAction } from "../domain/types.js";

export interface ActionPrepaidCosts {
  readonly toolCalls: number;
  readonly blockChanges: number;
}

/** The same physical-change cost is used by admission and trusted dispatch metadata. */
export function isBlockChangeKind(kind: string): kind is GameAction["kind"] {
  return ["dig_block", "place_block", "till_soil", "plant_crop", "harvest_crop"].includes(kind);
}
