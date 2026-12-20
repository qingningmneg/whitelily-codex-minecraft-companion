import type { GameAction, Vec3 } from "../domain/types.js";
import type { SafetyContext } from "../safety/safetyEngine.js";

export interface TrustedPlanBlock {
  readonly name: string;
  readonly position: Vec3;
}

export interface BlockPlanValidationInput {
  readonly actions: readonly GameAction[];
  readonly allowedActions: readonly GameAction["kind"][];
  readonly allowedDigMaterials: readonly string[];
  readonly allowedPlaceMaterials: readonly string[];
  readonly trustedBlocks: readonly TrustedPlanBlock[];
  readonly snapshot: {
    readonly botPosition: Vec3;
    readonly ownerPosition?: Vec3;
    readonly nearbyEntities?: readonly {
      readonly id: number;
      readonly kind: string;
      readonly position: Vec3;
    }[];
  };
  readonly safetyContext: Pick<SafetyContext, "owner" | "spawn">;
  readonly authorization: {
    readonly center: Vec3;
    readonly maxHorizontalDistance: number;
    readonly minY: number;
    readonly maxY: number;
  };
  readonly maxBlockChanges?: number;
  readonly spawnProtectionRadius?: number;
}

export type BlockPlanDecision =
  | { readonly ok: true; readonly blockChanges: number }
  | { readonly ok: false; readonly reason: string };

const dangerousMaterials = new Set([
  "tnt",
  "underwater_tnt",
  "fire",
  "soul_fire",
  "lava",
  "flowing_lava",
  "nether_portal",
  "end_portal",
  "end_portal_frame",
  "end_gateway",
  "command_block",
  "chain_command_block",
  "repeating_command_block",
  "respawn_anchor",
  "structure_block",
  "jigsaw",
]);

const nonSupportingMaterials = new Set([
  "air",
  "cave_air",
  "void_air",
  "water",
  "lava",
  "flowing_lava",
  "fire",
  "soul_fire",
  "nether_portal",
  "end_portal",
]);

const replaceableMaterials = new Set([
  "air",
  "cave_air",
  "void_air",
  "water",
  "short_grass",
  "tall_grass",
  "fern",
  "large_fern",
  "dead_bush",
  "seagrass",
  "tall_seagrass",
  "vine",
  "glow_lichen",
  "hanging_roots",
]);

export function isReplaceableTarget(name: string): boolean {
  return replaceableMaterials.has(canonicalMaterial(name));
}

const adjacentOffsets = [
  { x: -1, y: 0, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: 0, z: -1 },
  { x: 0, y: 0, z: 1 },
] as const;

function canonicalMaterial(value: string): string {
  return value.replace(/^minecraft:/u, "");
}

function occupiedBy(position: Vec3, player: Vec3): boolean {
  const x = Math.floor(player.x);
  const y = Math.floor(player.y);
  const z = Math.floor(player.z);
  return (
    Math.floor(position.x) === x &&
    Math.floor(position.z) === z &&
    (position.y === y || position.y === y + 1)
  );
}

function positionKey(position: Vec3): string {
  return `${position.x},${position.y},${position.z}`;
}

function finiteBlockPosition(position: Vec3): boolean {
  return (
    Number.isSafeInteger(position.x) &&
    Number.isSafeInteger(position.y) &&
    Number.isSafeInteger(position.z)
  );
}

function withinAuthorization(
  position: Vec3,
  authorization: BlockPlanValidationInput["authorization"],
): boolean {
  return (
    Number.isFinite(authorization.maxHorizontalDistance) &&
    authorization.maxHorizontalDistance >= 0 &&
    position.y >= authorization.minY &&
    position.y <= authorization.maxY &&
    Math.hypot(position.x - authorization.center.x, position.z - authorization.center.z) <=
      authorization.maxHorizontalDistance
  );
}

function withinSpawnProtection(position: Vec3, spawn: Vec3, radius: number): boolean {
  return Math.hypot(position.x - spawn.x, position.z - spawn.z) <= radius;
}

function hasSupport(position: Vec3, solidBlocks: ReadonlySet<string>): boolean {
  return adjacentOffsets.some((offset) =>
    solidBlocks.has(
      positionKey({
        x: position.x + offset.x,
        y: position.y + offset.y,
        z: position.z + offset.z,
      }),
    ),
  );
}

export function validateBlockPlan(input: BlockPlanValidationInput): BlockPlanDecision {
  const blockActions = input.actions.filter(
    (action) => action.kind === "dig_block" || action.kind === "place_block",
  );
  const maximumChanges = input.maxBlockChanges ?? 256;
  if (
    !Number.isSafeInteger(maximumChanges) ||
    maximumChanges < 0 ||
    blockActions.length > maximumChanges
  ) {
    return { ok: false, reason: "block plan exceeds change limit" };
  }

  const allowedActions = new Set(input.allowedActions);
  if (input.actions.some((action) => !allowedActions.has(action.kind))) {
    return { ok: false, reason: "tool action is not allowed" };
  }

  const blockPositions = blockActions.map((action) => action.position);
  if (blockPositions.some((position) => !finiteBlockPosition(position))) {
    return { ok: false, reason: "block plan coordinate is invalid" };
  }
  if (blockPositions.some((position) => !withinAuthorization(position, input.authorization))) {
    return { ok: false, reason: "block plan is outside authorized range" };
  }

  const allowedDigMaterials = new Set(input.allowedDigMaterials.map(canonicalMaterial));
  const allowedPlaceMaterials = new Set(input.allowedPlaceMaterials.map(canonicalMaterial));
  for (const action of blockActions) {
    if (dangerousMaterials.has(canonicalMaterial(action.blockName))) {
      return { ok: false, reason: "dangerous block material" };
    }
    if (
      action.kind === "place_block" &&
      !allowedPlaceMaterials.has(canonicalMaterial(action.blockName))
    ) {
      return { ok: false, reason: "block material is not allowed" };
    }
  }

  const spawn = input.safetyContext.spawn;
  if (!spawn) return { ok: false, reason: "world spawn is unavailable" };
  const spawnProtectionRadius = input.spawnProtectionRadius ?? 16;
  if (
    !Number.isFinite(spawnProtectionRadius) ||
    spawnProtectionRadius < 0 ||
    blockPositions.some((position) => withinSpawnProtection(position, spawn, spawnProtectionRadius))
  ) {
    return { ok: false, reason: "plan enters spawn protection" };
  }

  const ownerPositions = [input.safetyContext.owner, input.snapshot.ownerPosition].filter(
    (position): position is Vec3 => position !== undefined,
  );
  for (const action of blockActions) {
    if (ownerPositions.some((owner) => occupiedBy(action.position, owner))) {
      return { ok: false, reason: "plan collides with owner" };
    }
    if (
      input.snapshot.nearbyEntities?.some(
        (entity) =>
          canonicalMaterial(entity.kind) === "player" &&
          occupiedBy(action.position, entity.position),
      )
    ) {
      return { ok: false, reason: "plan collides with visible player" };
    }
  }

  const placedPositions = new Set<string>();
  for (const action of blockActions) {
    if (action.kind !== "place_block") continue;
    const key = positionKey(action.position);
    if (placedPositions.has(key)) return { ok: false, reason: "duplicate block placement" };
    placedPositions.add(key);
  }

  const trustedMaterials = new Map<string, string>();
  const solidBlocks = new Set<string>();
  for (const block of input.trustedBlocks) {
    if (!finiteBlockPosition(block.position)) continue;
    const material = canonicalMaterial(block.name);
    const key = positionKey(block.position);
    trustedMaterials.set(key, material);
    if (!nonSupportingMaterials.has(material) && !isReplaceableTarget(material))
      solidBlocks.add(key);
  }
  for (const action of blockActions) {
    const key = positionKey(action.position);
    const material = canonicalMaterial(action.blockName);
    if (action.kind === "dig_block") {
      const observedMaterial = trustedMaterials.get(key);
      if (observedMaterial === undefined) {
        return { ok: false, reason: "dig target was not observed" };
      }
      if (observedMaterial !== material) {
        return { ok: false, reason: "dig target material changed" };
      }
      if (!allowedDigMaterials.has(material)) {
        return { ok: false, reason: "block material is not allowed" };
      }
      solidBlocks.delete(key);
      trustedMaterials.delete(key);
      continue;
    }
    const target = trustedMaterials.get(key);
    if (target !== undefined && !isReplaceableTarget(target)) {
      return { ok: false, reason: "placement target is occupied" };
    }
    if (!hasSupport(action.position, solidBlocks)) {
      return {
        ok: false,
        reason:
          "block placement needs an observed adjacent solid support block. Use an authorized inspect_block or find_blocks query to observe the support first",
      };
    }
    if (!nonSupportingMaterials.has(material) && !isReplaceableTarget(material))
      solidBlocks.add(key);
  }
  return { ok: true, blockChanges: blockActions.length };
}
