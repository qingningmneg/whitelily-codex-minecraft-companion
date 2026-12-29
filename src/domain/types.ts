export type CompanionMode = "friend" | "balanced" | "autonomous";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface WorldSnapshot {
  botPosition: Vec3;
  worldSpawn?: Vec3;
  botYaw?: number;
  botPitch?: number;
  /** Current pose's eye height above the feet, used to preserve pitch when turning. */
  botEyeHeight?: number;
  ownerPosition?: Vec3;
  /** Horizontal heading in Mineflayer radians for the currently tracked owner. */
  ownerYaw?: number;
  /** Search hint only when the owner is out of sight. Never authorizes follow_owner. */
  ownerLastSeenPosition?: Vec3;
  ownerLastSeenAt?: string;
  health: number;
  food: number;
  timeOfDay: number;
  weather: "clear" | "rain" | "thunder";
  inventorySummary: Array<{ name: string; count: number }>;
  nearbyBlocks?: Array<{ name: string; position: Vec3 }>;
  nearbyEntities?: Array<{ id: number; kind: string; position: Vec3 }>;
  nearbyHostiles: Array<{ entityId: number; kind: string; position: Vec3 }>;
}

export type GameAction =
  | { kind: "say"; message: string }
  | { kind: "move_to"; position: Vec3 }
  | { kind: "follow_owner"; distance: number }
  | { kind: "look_at"; position: Vec3 }
  | { kind: "jump" }
  | { kind: "dig_block"; position: Vec3; blockName: string }
  | { kind: "place_block"; position: Vec3; blockName: string }
  | { kind: "craft_item"; itemName: string; count: number }
  | { kind: "smelt_item"; itemName: string; count: number }
  | { kind: "collect_dropped"; entityId: number }
  | {
      kind: "equip_item";
      itemName: string;
      destination: "hand" | "head" | "torso" | "legs" | "feet";
    }
  | { kind: "attack_hostile"; entityId: number }
  | { kind: "approach_food_fish"; entityId: number }
  | { kind: "attack_food_fish"; entityId: number }
  | { kind: "wait"; milliseconds: number }
  | { kind: "fish" }
  | { kind: "consume_item"; itemName: string }
  /** Local only. The action carries no player name or authority to open arbitrary containers. */
  | {
      kind: "transfer_item";
      itemName: string;
      count: number;
      chest?: Vec3;
      furnace?: Vec3;
      barrel?: Vec3;
    }
  | { kind: "sleep_in_bed"; position: Vec3 }
  | { kind: "wake_up" }
  | { kind: "till_soil"; position: Vec3 }
  | { kind: "plant_crop"; position: Vec3; seedName: "wheat_seeds" }
  | { kind: "harvest_crop"; position: Vec3; cropName: "wheat" };

// Local transfers require the live owner callback and are never model tools.
type PublicGameActionKind = Exclude<GameAction["kind"], "transfer_item">;
function defineGameActionKinds<const Kinds extends readonly PublicGameActionKind[]>(
  kinds: Kinds &
    ([PublicGameActionKind] extends [Kinds[number]] ? unknown : ["missing game action kind"]),
): Kinds {
  return kinds;
}

export const GAME_ACTION_KINDS = defineGameActionKinds([
  "say",
  "move_to",
  "follow_owner",
  "look_at",
  "jump",
  "dig_block",
  "place_block",
  "craft_item",
  "smelt_item",
  "collect_dropped",
  "equip_item",
  "attack_hostile",
  "approach_food_fish",
  "attack_food_fish",
  "wait",
  "fish",
  "consume_item",
  "sleep_in_bed",
  "wake_up",
  "till_soil",
  "plant_crop",
  "harvest_crop",
] as const);

export type ConfirmableOperation =
  { kind: "game_action"; action: GameAction } | { kind: "memory_clear" };

export type SafetyDecision =
  | { kind: "allow" }
  | { kind: "deny"; reason: string }
  | { kind: "confirm"; reason: string; confirmationId: number; expiresAt: string };
