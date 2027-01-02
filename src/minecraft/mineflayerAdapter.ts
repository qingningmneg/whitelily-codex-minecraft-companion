import { supportsJavaProtocol, supportsMinecraftVersion } from "./javaCompatibility.js";
import { createBot, type Bot, type Furnace } from "mineflayer";
import pathfinderPackage, { type goals as PathfinderGoals, type Move } from "mineflayer-pathfinder";
import { Vec3 as PrismarineVec3 } from "vec3";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import { isReplaceableTarget } from "../actions/blockPlanValidator.js";
import { OwnerSighting } from "./ownerSighting.js";
import { BreakPreviewChannel } from "./breakPreview.js";
import { connectJourney, locateVillage } from "./journey.js";
import { beginOreReview, type ReviewResult } from "./oreReview.js";
import type { OreReviewOptions } from "./orePreviewTiming.js";
import { isOreBlock, ORE_CONFIRM_REQUIRED, ORE_TOOL_REQUIRED } from "./oreGuard.js";
import {
  corridorGoal,
  noteCorridorReset,
  journeyCell,
  dryFeetCell,
  probePath,
  campMovements,
  visibleTarget,
  visibleTargetAim,
} from "./explorationNavigation.js";
import { floorCell, sameCell } from "../resources/explorationRoute.js";
import {
  MINECRAFT_JAVA_USERNAME_PATTERN,
  type OwnerIdentitySnapshot,
} from "../identity/ownerIdentity.js";
import { classifyActionRisk } from "../safety/actionRisk.js";
import { createBridgeProofIssuer, type BridgeProofIssuer } from "./bridgeProofIssuer.js";
import {
  MineflayerConnection,
  type MineflayerConnectionEvent,
  type MineflayerSession,
} from "./mineflayerConnection.js";
import {
  createInspectedBlock,
  createWorldSnapshot,
  selectSnapshotEntities,
} from "./mineflayerObservation.js";
import {
  easeSouthReturn,
  FOOD_FISH_ATTACK_REACH,
  HOUSE_FREE_SLOT_REQUIRED,
  HOUSE_INVENTORY_CHANGED,
  HOUSE_PLAIN_PLANKS_REQUIRED,
  ORE_SURVEY_RADIUS,
  type BlockSearchQuery,
  type BlockSearchResult,
  type BreakTarget,
  type CampPickupStop,
  type CampPostStep,
  type FoodDelta,
  type FurnaceSnapshot,
  type InspectedBlock,
  type InventoryDelta,
  type MinecraftEvent,
  type DryProbeFailure,
  type MinecraftPort,
  type SmeltingOperation,
} from "./minecraftPort.js";
import { smeltingFuelOutputCapacity } from "./smeltingFuel.js";
import { MineflayerResourceReader } from "./mineflayerResourceReader.js";
import { ServerInventoryMirror } from "./serverInventoryMirror.js";
import { OperationWriterFence } from "./operationWriterFence.js";
import { ScopedSdkCallbacks } from "./scopedSdkCallbacks.js";
import { ResourceEvidenceClient } from "./resourceEvidenceClient.js";
import type { SaveIdentityAuthority } from "./resourceEvidenceClient.js";
import { ResourceEvidenceCoordinator } from "./resourceEvidenceCoordinator.js";
import { ResourceEvidenceLedger } from "../resources/resourceEvidenceLedger.js";
import { trustedWheatAge } from "../resources/wheatAge.js";
import { assertFarmingReach } from "./farmingReach.js";
import { isPlainStack } from "./plainStack.js";
import { dropOneForOwner, isDeliverableStack } from "./ownerDrop.js";
import {
  findNearestContainer,
  depositIntoChest,
  depositIntoBarrel,
  depositIntoFurnace,
} from "./nearestChest.js";
import { quantity } from "../autonomy/survivalMeal.js";
import { hasMealReserve } from "../autonomy/survivalMeal.js";
import { RETREAT_RADIUS } from "../autonomy/survival.js";
import { retreatMovesAway } from "../autonomy/survivalRetreat.js";

const { goals, Movements, pathfinder } = pathfinderPackage;

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;
const MIN_SMELT_WAIT_TICKS = 20 * 60;
const SMELT_WAIT_TICKS_PER_ITEM = 200;
const SMELT_WAIT_TICKS_MARGIN = 400;
const SMELT_MAX_COUNT = 64;
const FISH_CAST_RADIUS = 16;
const FISH_SEARCH_RADIUS = 25;
const FISH_MAX_AIM_CHECKS = 256;
const FISH_BANK_PATH_PROBES = 3;
const FISH_PREFERRED_DISTANCE = 5;
const FISH_REEL_MARGIN = 3;
// Java 1.21.5 fishing tables include junk and treasure as well as fish.
const FISHING_LOOT = new Set([
  "cod",
  "salmon",
  "pufferfish",
  "tropical_fish",
  "bow",
  "enchanted_book",
  "fishing_rod",
  "name_tag",
  "nautilus_shell",
  "saddle",
  "bamboo",
  "bone",
  "bowl",
  "ink_sac",
  "leather",
  "leather_boots",
  "lily_pad",
  "potion",
  "rotten_flesh",
  "stick",
  "string",
  "tripwire_hook",
]);
const FISH_CATCH_CONFIRM_TIMEOUT_MS = 10_000;
const FISH_CATCH_POLL_INTERVAL_MS = 100;
const MEAL_CONFIRM_TIMEOUT_MS = 2_500;
const MEAL_CONFIRM_POLL_INTERVAL_MS = 50;
const FISH_BOBBER_DESTROYED_MESSAGE =
  'fishing cancelled before a bite: the bobber was destroyed (Mineflayer: "Fishing cancelled"); ' +
  "a bobber on ground is removed after 60s, so the cast most likely landed outside water";
const TILL_CONFIRM_POLL_INTERVAL_MS = 50;
const PLACEMENT_CONFIRM_TIMEOUT_MS = 1_000;
const PLACEMENT_CONFIRM_POLL_INTERVAL_MS = 100;
const HOSTILE_ATTACK_COOLDOWN_TICKS = 10;
const MAX_ENTITY_ATTACK_ATTEMPTS = 64;
const FOOD_FISH_DRY_APPROACH_RADIUS = 8;
const FOOD_FISH_DRY_WAIT_ATTEMPTS = 20;
const FOOD_FISH_PATH_PROBE_TIMEOUT_MS = 25;
const MAX_FOOD_FISH_SNAPSHOT_CANDIDATES = 8;
const OPERATION_CANCEL_TIMEOUT_MS = 1_000;
const WATER_BLOCKS = new Set([
  "water",
  "bubble_column",
  "seagrass",
  "tall_seagrass",
  "kelp",
  "kelp_plant",
]);
const WALK_LEG_PROGRESS = 16;
const WALK_FINAL_RANGE = 24;
const WALK_MAX_SIDEWAYS = 40;
const WALK_MAX_LEG_RADIUS = 56;
const MAX_KNOWN_HOSTILES = 64;
const HOSTILE_PROXIMITY_RADIUS_SQUARED = 16 ** 2;
/** Vanilla furnace fuels, in smelted items per unit; 0 means not a supported fuel. */
export function fuelOutputCapacity(name: string): number {
  if (name === "coal_block") return 80;
  if (name === "stick" || name.endsWith("_sapling")) return 0.5;
  if (name === "bamboo") return 0.25;
  if (
    name.endsWith("_planks") ||
    name.endsWith("_log") ||
    name.endsWith("_wood") ||
    name.endsWith("_stem") ||
    name.endsWith("_hyphae") ||
    name === "bamboo_block" ||
    name === "stripped_bamboo_block"
  ) {
    return 1.5;
  }
  return smeltingFuelOutputCapacity(name) ?? 0;
}

/**
 * Vanilla smelts one item per 200 ticks, so a fixed 60 s budget can never finish
 * a request larger than a handful of items. Keep the old 1200-tick floor for
 * small requests and scale with the bounded tool count (the MCP schemas cap
 * smelt_item at 64 items) plus a margin for the last item.
 */
export function smeltWaitTicks(count: number): number {
  const boundedCount = Number.isFinite(count)
    ? Math.min(SMELT_MAX_COUNT, Math.max(1, Math.floor(count)))
    : 1;
  return Math.max(
    MIN_SMELT_WAIT_TICKS,
    boundedCount * SMELT_WAIT_TICKS_PER_ITEM + SMELT_WAIT_TICKS_MARGIN,
  );
}
const TILL_CONFIRMATION_TIMEOUT_MS = 5_000;
const PLANT_CONFIRMATION_TIMEOUT_MS = 2_000;
const AIR_BLOCK_NAMES = new Set(["air", "cave_air", "void_air"]);
const SNOW_LAYER_BLOCK_NAMES = new Set(["snow", "snow_layer"]);
const COOKABLE_FOOD_FISH_NAMES = new Set(["cod", "salmon"]);
const UNSAFE_STANDING_SUPPORT_NAMES = new Set([
  "cactus",
  "campfire",
  "fire",
  "lava",
  "magma_block",
  "soul_campfire",
  "soul_fire",
]);
const HOE_ITEM_NAMES = new Set([
  "wooden_hoe",
  "stone_hoe",
  "iron_hoe",
  "golden_hoe",
  "diamond_hoe",
  "netherite_hoe",
]);

export interface MineflayerAdapterConfig {
  readonly basicJavaVersion?: string;
  readonly lanSessionFingerprint?: string;
  readonly currentOwner?: () => OwnerIdentitySnapshot;
  host: "127.0.0.1";
  port: number;
  botUsername: "WhiteLily";
  ownerUsername: string;
  dataRoot: string;
}

function abortError(): Error {
  const error = new Error("operation aborted");
  error.name = "AbortError";
  return error;
}

function hasReachedNavigationTarget(entity: Bot["entity"], target: Vec3, range: number): boolean {
  const { x, y, z } = entity.position;
  const grounded = entity.onGround === true;
  if (range < 0 || ![x, y, z, target.x, target.y, target.z, range].every(Number.isFinite)) {
    return false;
  }
  const dx = Math.floor(x) - Math.floor(target.x);
  const dz = Math.floor(z) - Math.floor(target.z);
  const dy = Math.floor(y) - Math.floor(target.y);
  if (dx * dx + dy * dy + dz * dz <= range * range) return true;
  // Bounded compatibility with the SDK's partial-block landing branch; this is
  // not a support-block proof. Never extend integer heights or airborne poses.
  if (!grounded || Number.isInteger(y)) return false;
  const supportedDy = Math.ceil(y) - Math.floor(target.y);
  return dx * dx + supportedDy * supportedDy + dz * dz <= range * range;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    ((typeof value === "object" && value !== null) || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function toVec3(position: { x: number; y: number; z: number }): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

function minecraftVec3(position: Vec3): PrismarineVec3 {
  return new PrismarineVec3(position.x, position.y, position.z);
}

function isHostile(entity: { type: string; name?: string }): boolean {
  return entity.type === "hostile";
}

function isDroppedItem(entity: { type: string; name?: string }): boolean {
  return entity.type === "other" && entity.name === "item";
}

function compensatedFishingAim(
  eyes: PrismarineVec3,
  center: PrismarineVec3,
): PrismarineVec3 | undefined {
  // Java 1.21.5 FishingHook starts 0.3 blocks ahead of the eyes. Its mean
  // launch velocity depends on pitch. Gravity acts before each move and
  // drag after it, so aiming straight at the surface lands short on ice.
  const range = Math.hypot(center.x - eyes.x, center.z - eyes.z);
  const flight = range - 0.3;
  if (!(flight > 0)) return undefined;
  const drag = 0.92;
  const gravity = 0.03;
  let slope = 0;
  for (let i = 0; i < 12; i++) {
    const speed = 0.5 + 0.6 / Math.hypot(1, slope);
    // Horizontal distance = speed * (1 - drag^ticks) / (1 - drag).
    const series = flight / speed;
    const ticks = Math.log1p(-(1 - drag) * series) / Math.log(drag);
    if (!(ticks > 0 && ticks <= 40)) return undefined;
    const drop = (gravity * (ticks - drag * series)) / (1 - drag);
    const next = (center.y + 1 - eyes.y + drop) / flight;
    if (Math.abs(next) > 5) return undefined;
    if (Math.abs(next - slope) < 0.0001)
      return new PrismarineVec3(center.x, eyes.y + next * range, center.z);
    slope = next;
  }
  return undefined;
}

function fishingAim(bot: Bot, feet: Vec3, center: PrismarineVec3): PrismarineVec3 | undefined {
  const eyeHeight = "eyeHeight" in bot.entity ? bot.entity.eyeHeight : undefined;
  const eyes = minecraftVec3(feet).offset(
    0,
    typeof eyeHeight === "number" && Number.isFinite(eyeHeight) ? eyeHeight : 1.62,
    0,
  );
  // The lip of an ice hole can hide the middle of a water block even though
  // the exposed top of that same block is visible from the angler's eyes.
  for (const height of [0.5, 0.9]) {
    const target = center.offset(0, height, 0);
    const direction = target.minus(eyes);
    const range = direction.norm();
    if (range > 0 && bot.world.raycast(eyes, direction.scaled(1 / range), range) === null)
      return compensatedFishingAim(eyes, center);
  }
  return undefined;
}

function isFishingBank(bot: Bot, feet: PrismarineVec3): boolean {
  const support = bot.blockAt(feet.offset(0, -1, 0), false);
  if (
    !support ||
    support.boundingBox !== "block" ||
    support.isWaterlogged ||
    UNSAFE_STANDING_SUPPORT_NAMES.has(support.name) ||
    support.name === "powder_snow" ||
    !support.shapes.some(
      ([x, , z, right, top, back]) => x === 0 && z === 0 && right === 1 && top === 1 && back === 1,
    )
  )
    return false;
  const lower = bot.blockAt(feet, false);
  if (
    !lower ||
    (!AIR_BLOCK_NAMES.has(lower.name) &&
      !(SNOW_LAYER_BLOCK_NAMES.has(lower.name) && lower.shapes.length === 0))
  )
    return false;
  return AIR_BLOCK_NAMES.has(bot.blockAt(feet.offset(0, 1, 0), false)?.name ?? "");
}

function fishingBankHint(bot: Bot, centers: PrismarineVec3[]): string {
  let remainingProbes = FISH_BANK_PATH_PROBES;
  const checked = new Set<string>();
  const origin = floorCell(bot.entity.position);
  for (const center of centers) {
    const water = center.floored();
    const candidates: DryStandingPosition[] = [];
    for (const radius of [FISH_PREFERRED_DISTANCE, 3, 2]) {
      for (const dx of [-radius, 0, radius]) {
        for (const dz of [-radius, 0, radius]) {
          if (!dx && !dz) continue;
          for (const dy of [1, 2, 3]) {
            const feet = water.offset(dx, dy, dz);
            if (
              distanceSquared(feet, origin) <= 1 ||
              checked.has(feet.toString()) ||
              !isFishingBank(bot, feet)
            )
              continue;
            const entity = feet.offset(0.5, 0, 0.5);
            if (fishingAim(bot, entity, center)) candidates.push({ block: feet, entity });
          }
        }
      }
    }
    candidates.sort(
      (a, b) =>
        distanceSquared(a.entity, bot.entity.position) -
        distanceSquared(b.entity, bot.entity.position),
    );
    for (const standing of candidates) {
      if (remainingProbes-- <= 0) return "no verified dry bank";
      checked.add(standing.block.toString());
      if (!hasSafeDryFoodFishPath(bot, standing)) continue;
      const { x, y, z } = standing.block;
      return `dry bank (${x},${y},${z}) near exposed water (${water.x},${water.y},${water.z}). Only move_to the bank if allowed, then observe again`;
    }
  }
  return "no verified dry bank";
}

function exposedFishingWater(bot: Bot, waterId: number): PrismarineVec3[] {
  // As with nearest-chest searches, read only loaded IDs in an exact sphere.
  // A capped findBlocks page can consist entirely of water below ice or deep
  // in a lake. Materialize only the block above each column of water.
  const origin = bot.entity.position;
  const base = floorCell(origin);
  const cell = new PrismarineVec3(0, 0, 0);
  const surface: PrismarineVec3[] = [];
  const radius = FISH_SEARCH_RADIUS;
  for (let dx = -radius; dx <= radius; dx++) {
    cell.x = base.x + dx;
    const x2 = (cell.x + 0.5 - origin.x) ** 2;
    for (let dz = -radius; dz <= radius; dz++) {
      cell.z = base.z + dz;
      const horizontal = x2 + (cell.z + 0.5 - origin.z) ** 2;
      if (horizontal > radius ** 2) continue;
      let waterAbove = false;
      for (let dy = radius; dy >= -radius; dy--) {
        cell.y = base.y + dy;
        if (horizontal + (cell.y + 0.5 - origin.y) ** 2 > radius ** 2) continue;
        const water = bot.world.getBlockType(cell) === waterId;
        if (water && !waterAbove) {
          const above = bot.blockAt(cell.offset(0, 1, 0), false);
          if (above && AIR_BLOCK_NAMES.has(above.name)) surface.push(cell.clone());
        }
        waterAbove = water;
      }
    }
  }
  return surface;
}

function fishingTarget(
  bot: Bot,
  waterId: number,
): { aim: PrismarineVec3; landing: PrismarineVec3 } {
  const surface = exposedFishingWater(bot, waterId);
  const open = new Set(surface.map(({ x, y, z }) => `${x},${y},${z}`));
  const origin = bot.entity.position;
  const ranked = surface.map(({ x, y, z }) => {
    // Prefer some room for the bobber to land, but leave an isolated shallow
    // pool usable when there is no larger unobstructed patch of water.
    let neighbors = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if ((dx || dz) && open.has(`${x + dx},${y},${z + dz}`)) neighbors++;
      }
    }
    const center = new PrismarineVec3(x + 0.5, y, z + 0.5);
    const distance = Math.hypot(center.x - origin.x, center.z - origin.z);
    const score =
      neighbors * 0.5 - Math.abs(distance - FISH_PREFERRED_DISTANCE) - Math.abs(y + 1 - origin.y);
    return { center, score };
  });
  ranked.sort((a, b) => b.score - a.score);
  let aimChecks = 0;
  for (const { center } of ranked) {
    if (distanceSquared(center.offset(0, 0.5, 0), origin) > FISH_CAST_RADIUS ** 2) continue;
    if (++aimChecks > FISH_MAX_AIM_CHECKS) break;
    const aim = fishingAim(bot, origin, center);
    if (aim) return { aim, landing: center.offset(0, 0.9, 0) };
  }
  const hint = ranked.length
    ? fishingBankHint(
        bot,
        ranked.slice(0, 8).map(({ center }) => center),
      )
    : `no exposed water observed within ${FISH_SEARCH_RADIUS} blocks`;
  throw new Error(
    `no suitable nearby water for fishing. Fishing rod equipped. ${hint}. Do not break ice or retry here.`,
  );
}

function rememberFishingDrops(bot: Bot, ids: Set<number>): void {
  for (const entity of Object.values(bot.entities)) {
    if (entity && isDroppedItem(entity) && Number.isSafeInteger(entity.id)) ids.add(entity.id);
  }
}

function hasFishingDrop(
  bot: Bot,
  previousDropIds: ReadonlySet<number>,
  target: PrismarineVec3,
): boolean {
  const origin = minecraftVec3(bot.entity.position);
  const cast = target.minus(origin);
  for (const entity of Object.values(bot.entities)) {
    if (
      !entity ||
      !Number.isSafeInteger(entity.id) ||
      previousDropIds.has(entity.id) ||
      !isDroppedItem(entity)
    )
      continue;
    if (!entity.position || !(distanceSquared(origin, entity.position) <= FISH_CAST_RADIUS ** 2))
      continue;
    // A catch travels from the bobber towards the angler. Allow some drift
    // along that segment, including a drop which never leaves the water.
    const offset = minecraftVec3(entity.position).minus(origin);
    const t = Math.min(1, Math.max(0, offset.dot(cast) / Math.max(1, cast.dot(cast))));
    if (offset.minus(cast.scaled(t)).norm() > FISH_REEL_MARGIN) continue;
    try {
      const stack = entity.getDroppedItem();
      if (stack && FISHING_LOOT.has(stack.name)) return true;
    } catch {
      // The spawn packet can precede item metadata. Retry on the next poll.
    }
  }
  return false;
}

function isCookableFoodFish(entity: { type: string; name?: string }): boolean {
  return (
    (entity.type === "mob" || entity.type === "water_creature") &&
    COOKABLE_FOOD_FISH_NAMES.has(entity.name ?? "")
  );
}

function distanceSquared(
  left: { x: number; y: number; z: number },
  right: { x: number; y: number; z: number },
): number {
  return (left.x - right.x) ** 2 + (left.y - right.y) ** 2 + (left.z - right.z) ** 2;
}

function hasClearLineOfSight(
  bot: Bot,
  targetPosition: Readonly<Vec3>,
  targetHeight: number,
): boolean {
  const botHeight = Number.isFinite(bot.entity.height) ? bot.entity.height : 1.62;
  const origin = minecraftVec3(bot.entity.position).offset(0, botHeight, 0);
  const target = minecraftVec3(targetPosition).offset(0, Math.max(0.1, targetHeight), 0);
  const direction = target.minus(origin);
  const range = direction.norm();
  if (range <= Number.EPSILON) return true;
  return bot.world.raycast(origin, direction.scaled(1 / range), range) === null;
}

function isFoodFishVisible(bot: Bot, entity: Bot["entity"]): boolean {
  const height = Number.isFinite(entity.height) ? entity.height / 2 : 0.2;
  return hasClearLineOfSight(bot, entity.position, height);
}

interface DryStandingPosition {
  readonly block: Vec3;
  readonly entity: Vec3;
}

function findDryFoodFishStandingPosition(
  bot: Bot,
  fishPosition: Readonly<Vec3>,
): DryStandingPosition | undefined {
  const candidates: DryStandingPosition[] = [];
  const horizontalRadius = FOOD_FISH_DRY_APPROACH_RADIUS;
  const verticalRadius = Math.ceil(FOOD_FISH_ATTACK_REACH);
  const baseX = Math.floor(fishPosition.x);
  const baseY = Math.floor(fishPosition.y);
  const baseZ = Math.floor(fishPosition.z);
  for (let y = baseY - verticalRadius; y <= baseY + verticalRadius; y += 1) {
    for (let x = baseX - horizontalRadius; x <= baseX + horizontalRadius; x += 1) {
      for (let z = baseZ - horizontalRadius; z <= baseZ + horizontalRadius; z += 1) {
        const entityPosition = { x: x + 0.5, y, z: z + 0.5 };
        if (distanceSquared(entityPosition, fishPosition) > FOOD_FISH_DRY_APPROACH_RADIUS ** 2) {
          continue;
        }
        const feet = bot.blockAt(minecraftVec3({ x, y, z }));
        const head = bot.blockAt(minecraftVec3({ x, y: y + 1, z }));
        const support = bot.blockAt(minecraftVec3({ x, y: y - 1, z }));
        if (!feet || !head || !support) continue;
        if (!AIR_BLOCK_NAMES.has(feet.name) || !AIR_BLOCK_NAMES.has(head.name)) continue;
        if (support.boundingBox !== "block" || UNSAFE_STANDING_SUPPORT_NAMES.has(support.name)) {
          continue;
        }
        candidates.push({ block: { x, y, z }, entity: entityPosition });
      }
    }
  }
  return candidates.sort((left, right) => {
    const fishDistance =
      distanceSquared(left.entity, fishPosition) - distanceSquared(right.entity, fishPosition);
    if (fishDistance !== 0) return fishDistance;
    const botDistance =
      distanceSquared(left.entity, bot.entity.position) -
      distanceSquared(right.entity, bot.entity.position);
    if (botDistance !== 0) return botDistance;
    return (
      left.block.x - right.block.x || left.block.y - right.block.y || left.block.z - right.block.z
    );
  })[0];
}

function walkingMovements(bot: Bot): InstanceType<typeof Movements> {
  const safeMovements = new Movements(bot);
  safeMovements.canDig = false;
  safeMovements.allow1by1towers = false;
  safeMovements.allowParkour = false;
  safeMovements.scafoldingBlocks = [];
  return safeMovements;
}

function dryWalkingMovements(bot: Bot): InstanceType<typeof Movements> {
  const safeMovements = walkingMovements(bot);
  for (const name of ["water", "bubble_column"]) {
    const block = bot.registry.blocksByName[name];
    if (block) safeMovements.blocksToAvoid.add(block.id);
  }
  return safeMovements;
}

function longWalkMovements(bot: Bot): InstanceType<typeof Movements> {
  const movements = dryWalkingMovements(bot);
  for (const name of ["kelp", "kelp_plant", "seagrass", "tall_seagrass"]) {
    const block = bot.registry.blocksByName[name];
    if (block) movements.blocksToAvoid.add(block.id);
  }
  // Leave room to brake on ice. Do not accept a deep drop into a liquid.
  movements.allowSprinting = false;
  movements.infiniteLiquidDropdownDistance = false;
  movements.maxDropDown = 2;
  const dry = (x: number, y: number, z: number) => {
    const block = bot.blockAt(new PrismarineVec3(x, y, z), false);
    return block !== null && !block.isWaterlogged && !movements.blocksToAvoid.has(block.type);
  };
  // A diagonal can clip an open-water corner even when both endpoints are ice.
  const neighbors = movements.getNeighbors.bind(movements);
  movements.getNeighbors = (node) =>
    neighbors(node).filter((next) => {
      if (!dry(next.x, next.y, next.z) || !dry(next.x, next.y - 1, next.z)) return false;
      if (node.x === next.x || node.z === next.z) return true;
      const y = Math.min(node.y, next.y);
      return (
        dry(node.x, y, next.z) &&
        dry(node.x, y - 1, next.z) &&
        dry(next.x, y, node.z) &&
        dry(next.x, y - 1, node.z)
      );
    });
  return movements;
}

function hasSafeDryFoodFishPath(bot: Bot, standing: DryStandingPosition): boolean {
  try {
    // getPathTo overwrites the SDK's active AStar context even for a read probe.
    // The generator keeps this bounded query local to its own safe Movements.
    const search = bot.pathfinder.getPathFromTo(
      dryWalkingMovements(bot),
      minecraftVec3(bot.entity.position),
      new goals.GoalBlock(standing.block.x, standing.block.y, standing.block.z),
      { timeout: FOOD_FISH_PATH_PROBE_TIMEOUT_MS },
    );
    try {
      const step = search.next();
      return !step.done && step.value.result.status === "success";
    } finally {
      search.return?.(undefined);
    }
  } catch {
    return false;
  }
}

type HouseStack = NonNullable<Bot["heldItem"]>;

function housePlanks(bot: Bot, id: number) {
  const bag = bot.inventory;
  const selected = bot.quickBarSlot;
  if (
    bot.currentWindow ||
    bag.selectedItem ||
    bag.inventoryStart !== 9 ||
    bag.inventoryEnd !== 45 ||
    bag.hotbarStart !== 36 ||
    !Number.isInteger(selected) ||
    selected < 0 ||
    selected > 8 ||
    bag.slots[36 + selected] !== bot.heldItem
  )
    throw new Error(HOUSE_INVENTORY_CHANGED);
  let hand: HouseStack | undefined;
  let hot: HouseStack | undefined;
  let main: HouseStack | undefined;
  let special = false;
  let specialHot = false;
  for (const stack of bag.items()) {
    if (stack.name !== "oak_planks") continue;
    const slot = stack.slot;
    if (!Number.isInteger(slot) || slot < 9 || slot >= 45 || bag.slots[slot] !== stack)
      throw new Error(HOUSE_INVENTORY_CHANGED);
    if (
      stack.type !== id ||
      stack.stackId !== null ||
      stack.stackSize !== 64 ||
      stack.count > 64 ||
      !isPlainStack(stack)
    ) {
      special = true;
      if (slot >= 36) specialHot = true;
      continue;
    }
    if (slot === 36 + selected) hand = stack;
    else if (slot >= 36) hot ??= stack;
    else if (!main || stack.count > main.count) main = stack;
  }
  if (hand || hot) return hand ?? hot;
  if (!main && special) throw new Error(HOUSE_PLAIN_PLANKS_REQUIRED);
  // Mineflayer uses an empty slot first. Only a full bar risks silently
  // merging into a component-bearing stack during automatic replacement.
  if (main && specialHot && !bag.slots.slice(36, 45).includes(null))
    throw new Error(HOUSE_FREE_SLOT_REQUIRED);
  return main;
}

function inventoryCounts(bot: Bot): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of bot.inventory.items()) {
    if (typeof item.name !== "string" || item.name.length === 0 || item.name.length > 64) continue;
    if (!Number.isSafeInteger(item.count) || item.count <= 0) continue;
    counts.set(item.name, (counts.get(item.name) ?? 0) + item.count);
  }
  return counts;
}

function inventoryDelta(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>) {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  const added: Array<{ name: string; count: number }> = [];
  const removed: Array<{ name: string; count: number }> = [];
  for (const name of names) {
    const difference = (after.get(name) ?? 0) - (before.get(name) ?? 0);
    if (difference > 0 && added.length < 32) added.push({ name, count: difference });
    if (difference < 0 && removed.length < 32) removed.push({ name, count: -difference });
  }
  return { added, removed } satisfies InventoryDelta;
}

function furnaceItemSnapshot(item: { name: string; count: number } | null) {
  if (!item) return null;
  if (typeof item.name !== "string" || item.name.length < 1 || item.name.length > 64) {
    throw new Error("furnace item name is invalid");
  }
  if (!Number.isSafeInteger(item.count) || item.count <= 0) {
    throw new Error("furnace item count is invalid");
  }
  return { name: item.name, count: item.count };
}

type MinecraftBlock = NonNullable<ReturnType<Bot["blockAt"]>>;

function placementSupport(
  bot: Bot,
  target: Vec3,
): { reference: MinecraftBlock; face: PrismarineVec3 } {
  // Prefer the existing floor placement; otherwise click a loaded adjacent solid face.
  const faces = [
    { x: 0, y: 1, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 },
    { x: 0, y: -1, z: 0 },
  ];
  for (const face of faces) {
    const reference = bot.blockAt(
      minecraftVec3({
        x: target.x - face.x,
        y: target.y - face.y,
        z: target.z - face.z,
      }),
    );
    if (reference?.boundingBox === "block") {
      const cell = bot.blockAt(minecraftVec3(target));
      if (!cell) throw new Error("placement target is not loaded");
      if (!isReplaceableTarget(cell.name)) throw new Error("placement target is occupied");
      return { reference, face: new PrismarineVec3(face.x, face.y, face.z) };
    }
  }
  throw new Error("no supporting block at placement position");
}

const PLACEMENT_CHECK_NEIGHBORS = [
  ["down", 0, -1, 0],
  ["up", 0, 1, 0],
  ["north", 0, 0, -1],
  ["south", 0, 0, 1],
  ["west", -1, 0, 0],
  ["east", 1, 0, 0],
] as const;

function isMissedPlacementUpdate(error: Error, target: PrismarineVec3): boolean {
  return (
    error.message.startsWith(`Event blockUpdate:${target} did not fire within timeout of `) &&
    error.message.endsWith("ms")
  );
}

function describeUnconfirmedPlacement(bot: Bot, target: PrismarineVec3, blockName: string): string {
  const nameAt = (x: number, y: number, z: number) =>
    bot.blockAt(minecraftVec3({ x, y, z }))?.name ?? "unknown";
  const neighbors = PLACEMENT_CHECK_NEIGHBORS.map(
    ([label, dx, dy, dz]) => `${label}=${nameAt(target.x + dx, target.y + dy, target.z + dz)}`,
  ).join(", ");
  return `expected ${blockName} at ${target} but found ${nameAt(target.x, target.y, target.z)}; neighbors: ${neighbors}`;
}

function isMatureWheat(block: MinecraftBlock): boolean {
  if (block.name !== "wheat") return false;
  const age = block.getProperties().age;
  return age === 7 || age === "7";
}

function compareBlockDistance(
  origin: { x: number; y: number; z: number },
  left: MinecraftBlock,
  right: MinecraftBlock,
): number {
  const distance = distanceSquared(left.position, origin) - distanceSquared(right.position, origin);
  if (distance !== 0) return distance;
  return (
    left.position.x - right.position.x ||
    left.position.y - right.position.y ||
    left.position.z - right.position.z
  );
}

function findBlocksWithinDistance(
  bot: Bot,
  matching: number | number[] | ((block: MinecraftBlock) => boolean),
  maxDistance: number,
  maxResults: number,
): BlockSearchResult {
  const origin = toVec3(bot.entity.position);
  if (![origin.x, origin.y, origin.z, maxDistance].every(Number.isFinite)) {
    throw new Error("block search origin is unavailable");
  }
  // Mineflayer floors its origin. Cover the exact sphere internally, then
  // apply the original exact radius before publishing any candidates.
  const floorOffset = Math.hypot(
    origin.x - Math.floor(origin.x),
    origin.y - Math.floor(origin.y),
    origin.z - Math.floor(origin.z),
  );
  const candidateLimit = maxResults + 1;
  const found = bot.findBlocks({
    matching,
    maxDistance: Math.ceil(maxDistance + floorOffset),
    count: candidateLimit,
  });
  const blocks = found
    .map((position) => bot.blockAt(position))
    .filter(
      (block): block is MinecraftBlock =>
        block !== null &&
        Math.hypot(
          block.position.x - origin.x,
          block.position.y - origin.y,
          block.position.z - origin.z,
        ) <= maxDistance,
    )
    .sort((left, right) => compareBlockDistance(origin, left, right));
  return {
    blocks: blocks.slice(0, maxResults).map((block) => createInspectedBlock(block)),
    // Filtering a saturated SDK page cannot establish that no valid block
    // exists later in the search, even when every returned match was outside.
    truncated: found.length >= candidateLimit,
  };
}

function packetSpawnPosition(bot: Bot, packet: unknown): Vec3 | undefined {
  if (packet === null || typeof packet !== "object") return undefined;
  const record = packet as Record<string, unknown>;
  const candidate = bot.supportFeature("spawnPositionIsGlobal")
    ? (record.globalPos as { location?: unknown } | undefined)?.location
    : record.location;
  if (candidate === null || typeof candidate !== "object") return undefined;
  const position = candidate as Record<string, unknown>;
  return typeof position.x === "number" &&
    Number.isFinite(position.x) &&
    typeof position.y === "number" &&
    Number.isFinite(position.y) &&
    typeof position.z === "number" &&
    Number.isFinite(position.z)
    ? { x: position.x, y: position.y, z: position.z }
    : undefined;
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function packetOverworldBedCapability(packet: unknown): boolean | undefined {
  const registry = objectRecord(packet);
  if (registry?.id !== "minecraft:dimension_type") return undefined;
  if (!Array.isArray(registry.entries)) return false;
  const overworld = registry.entries.filter((entry: unknown) => {
    const key = objectRecord(entry)?.key;
    return key === "minecraft:overworld" || key === "overworld";
  });
  if (overworld.length !== 1) return false;
  const nbt = objectRecord(objectRecord(overworld[0])?.value);
  if (nbt?.type !== "compound") return false;
  const bedWorks = objectRecord(objectRecord(nbt.value)?.bed_works);
  return bedWorks?.type === "byte" && bedWorks.value === 1;
}

// Per-corridor diagnostics only. Never retain SDK results, invoke counter getters,
// or use these observations to decide ownership, arrival or movement.
function corridorTrace(bot: Bot, route: readonly Vec3[]) {
  function feet() {
    try {
      // Raw floored feet at event time, without probing blocks or calling goal.isValid().
      const p = floorCell(bot.entity.position);
      if (![p.x, p.y, p.z].every(Number.isSafeInteger)) return "unknown";
      if (sameCell(p, route[0]!)) return "start";
      if (sameCell(p, route.at(-1)!)) return "end";
      if (route.some((q) => sameCell(p, q))) return "waypoint";
      for (let i = 1; i < route.length; i++) {
        const a = route[i - 1]!,
          b = route[i]!;
        if (p.y < Math.min(a.y, b.y) || p.y > Math.max(a.y, b.y) + 1) continue;
        if (
          a.x !== b.x &&
          a.z !== b.z &&
          ((p.x === a.x && p.z === b.z) || (p.x === b.x && p.z === a.z))
        )
          return "corner";
        if ((p.x === a.x && p.z === a.z) || (p.x === b.x && p.z === b.z)) return "vertical";
      }
      return "outside";
    } catch {
      return "unknown";
    }
  }
  function count(result: unknown, key: string) {
    try {
      const n: unknown = Object.getOwnPropertyDescriptor(result, key)?.value;
      if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000) return n;
    } catch {
      // Missing or inaccessible telemetry is not zero.
    }
    return null;
  }
  const reasons = new Set([
    "goal_updated",
    "movements_updated",
    "block_updated",
    "chunk_loaded",
    "goal_moved",
    "dig_error",
    "no_scaffolding_blocks",
    "place_error",
    "stuck",
  ]);
  const resets = new Map<string, number>();
  const contexts = new WeakSet<object>();
  const increment = (n: number) => Math.min(1_000_000, n + 1);
  let searches = 0,
    updates = 0;
  let first: object | undefined, last: object | undefined, lastReset: object | undefined;
  return {
    update(result: unknown, status: string, nodes: number | "unknown", search: unknown) {
      const known = search !== null && typeof search === "object";
      if (known && !contexts.has(search)) {
        contexts.add(search);
        searches = increment(searches);
      }
      updates = increment(updates);
      last = {
        status,
        nodes,
        feet: feet(),
        visitedNodes: count(result, "visitedNodes"),
        generatedNodes: count(result, "generatedNodes"),
        contextKnown: known,
      };
      first ??= last;
    },
    reset(value: unknown) {
      const reason = typeof value === "string" && reasons.has(value) ? value : "unknown";
      resets.set(reason, increment(resets.get(reason) ?? 0));
      lastReset = { reason, afterUpdates: updates, feet: feet() };
    },
    summary() {
      return JSON.stringify({
        updates,
        searches,
        first,
        last,
        resets: Object.fromEntries(resets),
        lastReset,
      });
    },
  };
}

// Protocol 770 registers mining efficiency at 19, movement speed at 21.
// The bundled decoder labels them generic.movement_speed and generic.scale.
// Inspect its actual mapper before interpreting either name. Never change the
// attributes Mineflayer exposes or the values prismarine-physics uses.
function campSpeedMapping(bot: Bot) {
  const registry = bot.registry;
  if (
    bot.version !== "1.21.5" ||
    registry.version?.version !== 770 ||
    registry.attributesArray?.[19]?.resource !== "minecraft:mining_efficiency" ||
    registry.attributesArray?.[21]?.resource !== "minecraft:movement_speed"
  )
    return false;
  let value: unknown = registry.protocol;
  for (const part of [
    "play",
    "toClient",
    "types",
    "packet_entity_update_attributes",
    1,
    1,
    "type",
    1,
    "type",
    1,
    0,
    "type",
    1,
    "mappings",
  ]) {
    if (!value || typeof value !== "object") return false;
    value = Reflect.get(value, part);
  }
  const names = objectRecord(value);
  return names?.[19] === "generic.movement_speed" && names[21] === "generic.scale";
}

// prismarine-physics 1.11.0 advances 0.0294 on the first crouched tick.
// With friction 0.546 the entire glide is <0.065, including that tick.
function campFooting(bot: Bot, target: Vec3, entering = false) {
  const entity = bot.entity as Bot["entity"] & {
    isInWater?: boolean;
    isInLava?: boolean;
    isInWeb?: boolean;
    isCollidedHorizontally?: boolean;
    attributes?: Record<string, { value: number; modifiers: unknown[] }>;
  };
  const physics = bot.physics as Bot["physics"] & {
    movementSpeedAttribute?: string;
    playerSpeed?: number;
    defaultSlipperiness?: number;
    sneakSpeed?: number;
    playerHalfWidth?: number;
  };
  const key = physics?.movementSpeedAttribute;
  const direct = key && entity.attributes?.[key];
  const speed =
    key === "minecraft:movement_speed" && bot.version === "1.21.5"
      ? campSpeedMapping(bot) &&
        !direct &&
        physics.playerSpeed === 0.1 &&
        entity.attributes?.["generic.scale"]
      : !(key === "minecraft:movement_speed" && entity.attributes?.["generic.movement_speed"]) &&
        direct;
  const feet = minecraftVec3(target);
  const support = bot.blockAt(feet.offset(0, -1, 0), false);
  const finder = bot.pathfinder;
  return (
    (entering || (finder.goal === null && finder.isMoving?.() === false)) &&
    finder.isMining?.() === false &&
    finder.isBuilding?.() === false &&
    bot.physicsEnabled === true &&
    bot.game.gameMode === "survival" &&
    !bot.isSleeping &&
    !entity.vehicle &&
    !entity.elytraFlying &&
    "jumpQueued" in bot &&
    bot.jumpQueued === false &&
    entity.onGround === true &&
    entity.isInWater === false &&
    entity.isInLava === false &&
    !entity.isInWeb &&
    entity.isCollidedHorizontally === false &&
    entity.width === 0.6 &&
    entity.position.y === target.y &&
    Math.abs(entity.position.x - target.x - 0.5) <= 0.2 &&
    Math.abs(entity.position.z - target.z - 0.5) <= 0.2 &&
    entity.velocity?.y >= -0.08 &&
    entity.velocity.y <= 0 &&
    Object.keys(entity.effects ?? {}).length === 0 &&
    physics.defaultSlipperiness === 0.6 &&
    physics.sneakSpeed === 0.3 &&
    physics.playerHalfWidth === 0.3 &&
    speed &&
    Number.isFinite(speed.value) &&
    Math.abs(speed.value - 0.1) <= 1e-8 &&
    Array.isArray(speed.modifiers) &&
    speed.modifiers.length === 0 &&
    support &&
    ["stone", "dirt", "grass_block", "coarse_dirt", "podzol"].includes(support.name) &&
    bot.blockAt(feet, false)?.name === "air" &&
    bot.blockAt(feet.offset(0, 1, 0), false)?.name === "air"
  );
}

function canStartPickup(bot: Bot, from: Vec3, to: Vec3, item: Vec3) {
  const { position, velocity, yaw } = bot.entity;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const along = (item.x - position.x) * dx + (item.z - position.z) * dz;
  const across = (item.x - position.x) * dz - (item.z - position.z) * dx;
  const center = (to.x + 0.5 - position.x) * dx + (to.z + 0.5 - position.z) * dz;
  return (
    campFooting(bot, to) &&
    velocity.x === 0 &&
    velocity.z === 0 &&
    // At cos >= 0.98 the first tick gains >0.028 along the corridor.
    // Total lateral drift is <0.014, even before velocity truncation.
    -Math.sin(yaw) * dx - Math.cos(yaw) * dz >= 0.98 &&
    Math.abs((to.x + 0.5 - position.x) * dz - (to.z + 0.5 - position.z) * dx) <= 0.185 &&
    center >= 0.08 &&
    Math.floor(item.y) === to.y &&
    along > 1.425 &&
    along <= 1.445 &&
    Math.abs(across) <= 1.39 &&
    (["forward", "back", "left", "right", "jump", "sprint", "sneak"] as const).every(
      (key) => bot.getControlState?.(key) === false,
    )
  );
}

export class MineflayerAdapter implements MinecraftPort {
  readonly supportsCampPostStep = true as const;
  private readonly breakPreviews = new BreakPreviewChannel();
  private resourceReader: MineflayerResourceReader | undefined;
  private readonly connection: MineflayerConnection;
  private readonly ownerSighting: OwnerSighting;
  private readonly inventoryMirrors = new WeakMap<Bot, ServerInventoryMirror>();
  private readonly operationWriters = new WeakMap<Bot, OperationWriterFence>();
  private readonly pendingViews = new WeakMap<Bot, { yaw: number; pitch: number }>();
  private readonly viewWrites = new WeakMap<Bot, number>();
  private readonly startingOreDig = new WeakSet<Bot>();
  private readonly evidenceClients = new WeakMap<Bot, ResourceEvidenceClient>();
  private readonly evidenceCoordinators = new WeakMap<Bot, ResourceEvidenceCoordinator>();
  private inventoryMirror: ServerInventoryMirror | undefined;
  private inventoryEvidence: ResourceEvidenceClient | undefined;
  private readonly proofIssuer: BridgeProofIssuer;
  private saveRespawnHandler: (() => Promise<void>) | undefined;
  private saveReconnect: { handler: () => Promise<void>; world: string | undefined } | undefined;
  // From the first outage through verification, no owner events or actions cross transports.
  private reconnectGate: "waiting" | "blocked" | symbol | undefined;
  private readonly listeners = new Set<(event: MinecraftEvent) => void>();
  private readonly hostileEntityIds = new Set<number>();
  private readonly authorizedHostileEntities = new Map<number, Bot["entity"]>();
  private readonly droppedItemEntityIds = new Set<number>();
  private readonly foodFishEntityIds = new Set<number>();
  private readonly authorizedFoodFishEntities = new Map<number, Bot["entity"]>();
  private readonly knownHostileEntities = new Map<number, Bot["entity"]>();
  private readonly hostileProximity = new Map<number, "nearby" | "close">();
  private readonly placementInvalidators = new Set<(bot?: Bot) => void>();
  private readonly sleepWorldInvalidators = new Set<() => void>();
  private readonly bedWorkingOverworldBots = new WeakSet<Bot>();
  private sleepCancellation: (() => Promise<void>) | undefined;
  private worldSpawn: Vec3 | undefined;
  private flotation?: ReturnType<MineflayerAdapter["startIdleFlotation"]>;

  private readonly teleportOwner: () => OwnerIdentitySnapshot;
  private readonly teleportPort: number | undefined;
  private teleportPending = false;
  private teleportPermit: ((bot: Bot, username: string) => boolean) | undefined;

  private readonly basicJavaVersion?: string;
  private basicConnected = false;

  constructor(config: MineflayerAdapterConfig) {
    if (config.basicJavaVersion !== undefined) {
      if (
        !supportsMinecraftVersion(config.basicJavaVersion) ||
        config.basicJavaVersion === "1.21.5"
      )
        throw new Error("MINECRAFT_VERSION_UNVERIFIED");
      this.basicJavaVersion = config.basicJavaVersion;
    }
    const { ownerUsername, lanSessionFingerprint } = config;
    this.teleportOwner =
      config.currentOwner ??
      (() => ({
        configured: true,
        ownerUsername,
        presence: "unknown",
        revision: 0,
      }));
    this.teleportPort =
      config.host === "127.0.0.1" &&
      config.botUsername === "WhiteLily" &&
      lanSessionFingerprint &&
      /^[A-Za-z0-9_-]{43}$/u.test(lanSessionFingerprint)
        ? config.port
        : undefined;
    this.ownerSighting = new OwnerSighting(config.dataRoot, config.lanSessionFingerprint);
    this.proofIssuer = createBridgeProofIssuer({ dataRoot: config.dataRoot });
    this.connection = new MineflayerConnection({
      config: {
        host: config.host,
        port: config.port,
        botUsername: config.botUsername,
      },
      prepareAttempt: (port) => this.proofIssuer.issue(port),
      createBot,
      setupBot: (bot, session) => {
        const client = bot._client;
        const callbacks = new ScopedSdkCallbacks();
        const writers = new OperationWriterFence(client, {
          now: () => Date.now(),
          isSessionCurrent: () =>
            bot._client === client && this.connection.isCurrentSession(session),
          onViewWritten: (yaw, pitch) => {
            if (bot._client !== client) return;
            this.viewWrites.set(bot, (this.viewWrites.get(bot) ?? 0) + 1);
            const view = this.pendingViews.get(bot);
            if (!view) return;
            view.yaw = Math.PI - (yaw * Math.PI) / 180;
            view.pitch = (-pitch * Math.PI) / 180;
          },
          consumeOwnerTeleport: (username) => {
            const permit = this.teleportPermit;
            this.teleportPermit = undefined;
            return permit?.(bot, username) === true;
          },
          onRejectedWrite: (event) => {
            if (event.operationId === null) this.connection.rejectUnownedWriter(bot);
          },
        });
        let mirror: ServerInventoryMirror | undefined;
        let evidence: ResourceEvidenceClient | undefined;
        let evidenceGeneration = 0;
        let disposed = false;
        const renewEvidence = () => {
          const generation = ++evidenceGeneration;
          this.evidenceCoordinators.get(bot)?.close();
          this.closeResourceObservers(false);
          // Old observers are already generation-fenced, even if removal fails.
          for (const close of [() => mirror?.close(), () => evidence?.close()]) {
            try {
              close();
            } catch {
              /* Continue exact world invalidation. */
            }
          }
          this.inventoryMirrors.delete(bot);
          this.evidenceClients.delete(bot);
          this.evidenceCoordinators.delete(bot);
          // Cancelling the old SDK can synchronously fence this exact bot and
          // reenter setup cleanup. Never resurrect observers on its dead transport.
          if (disposed || evidenceGeneration !== generation || bot._client !== client) return;
          evidence = new ResourceEvidenceClient(client, {
            now: Date.now,
            revision: () => writers.revision(),
            isCurrent: () =>
              !disposed &&
              evidenceGeneration === generation &&
              bot._client === client &&
              this.connection.isCurrentSession(session),
          });
          mirror = new ServerInventoryMirror(bot, writers, evidence);
          this.inventoryMirror = mirror;
          this.inventoryEvidence = evidence;
          this.inventoryMirrors.set(bot, mirror);
          this.evidenceClients.set(bot, evidence);
          const capturedEvidence = evidence;
          this.evidenceCoordinators.set(
            bot,
            new ResourceEvidenceCoordinator({
              client: capturedEvidence,
              writers,
              ledger: new ResourceEvidenceLedger({
                client: capturedEvidence,
                now: Date.now,
              }),
              isSessionCurrent: () => capturedEvidence.isCurrentSession(),
              now: Date.now,
              assertActionReady: (action) => {
                if (action.kind === "till_soil" || action.kind === "plant_crop")
                  assertFarmingReach(bot.entity?.position, action.position);
              },
            }),
          );
        };
        let awaitingSpawn = false;
        // The pinned Mineflayer client never sends the 1.21.5 load acknowledgement.
        // Vanilla ignores block interactions until it arrives or 60 server ticks
        // elapse. physicsTick requires both a real position and a loaded chunk.
        let announcedGeneration = -1;
        const announceLoaded = () => {
          if (disposed || bot._client !== client || !this.connection.isCurrentSession(session))
            return;
          bot.removeListener("physicsTick", announceLoaded);
          if (announcedGeneration === evidenceGeneration || awaitingSpawn) return;
          announcedGeneration = evidenceGeneration;
          try {
            client.write("player_loaded", {});
          } catch {
            // The server still has the normal load timeout. Do not replay.
          }
        };
        const onSpawn = () => {
          if (!disposed && bot.version === "1.21.5" && announcedGeneration !== evidenceGeneration) {
            bot.removeListener("physicsTick", announceLoaded);
            bot.on("physicsTick", announceLoaded);
          }
          if (!awaitingSpawn) return;
          awaitingSpawn = false;
          if (this.reconnectGate) {
            if (this.connection.isCurrentSession(session)) void this.admitReconnect(session);
            return;
          }
          const generation = evidenceGeneration;
          const handler = this.saveRespawnHandler;
          if (!handler) return;
          const current = () =>
            !disposed &&
            generation === evidenceGeneration &&
            handler === this.saveRespawnHandler &&
            this.connection.isCurrentSession(session);
          // A raw reset retires evidence immediately. Wait for a living entity before
          // asking for fresh proof. A late failure cannot revoke a replacement session.
          void Promise.resolve()
            .then(() => (current() ? handler() : undefined))
            .catch(() => {
              if (current()) this.handleConnectionEvent({ kind: "world_changed" });
            });
        };
        const onRespawn = () => {
          if (disposed) return;
          for (const invalidate of [...this.placementInvalidators]) invalidate(bot);
          try {
            renewEvidence();
            awaitingSpawn = true;
            if (this.reconnectGate && this.reconnectGate !== "blocked")
              this.reconnectGate = "waiting";
          } catch {
            try {
              this.connection.fenceActiveSession(session, "RESOURCE_EVIDENCE_RESET_FAILED");
            } catch {
              // Connection already records/reports terminal fence failure. Keep
              // delivering this raw lifecycle event; never turn failure into retry.
            }
          }
        };
        const cleanup = () => {
          disposed = true;
          for (const invalidate of [...this.placementInvalidators]) invalidate(bot);
          evidenceGeneration++;
          const errors: unknown[] = [];
          for (const close of [
            () => this.evidenceCoordinators.get(bot)?.close(),
            () => client.removeListener("respawn", onRespawn),
            () => bot.removeListener("spawn", onSpawn),
            () => bot.removeListener("physicsTick", announceLoaded),
            () => mirror?.close(),
            () => evidence?.close(),
            () => callbacks.close(),
            () => writers.close(),
          ]) {
            try {
              close();
            } catch (error) {
              errors.push(error);
            }
          }
          this.inventoryMirrors.delete(bot);
          this.operationWriters.delete(bot);
          this.evidenceClients.delete(bot);
          this.evidenceCoordinators.delete(bot);
          if (this.inventoryMirror === mirror) this.inventoryMirror = undefined;
          if (this.inventoryEvidence === evidence) this.inventoryEvidence = undefined;
          if (errors.length > 0)
            throw new AggregateError(errors, "RESOURCE_OBSERVER_CLEANUP_FAILED");
        };
        try {
          callbacks.track(bot);
          this.inventoryMirror?.close();
          this.inventoryEvidence?.close();
          if (!this.basicJavaVersion) {
            renewEvidence();
            client.on("respawn", onRespawn);
            bot.on("spawn", onSpawn);
          }
          this.operationWriters.set(bot, writers);
        } catch (error) {
          try {
            cleanup();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "RESOURCE_OBSERVER_SETUP_FAILED");
          }
          throw error;
        }
        return cleanup;
      },
      plugin: pathfinder,
      // Without a save proof a replacement transport needs a fresh LAN confirmation.
      retryDelaysMs: this.basicJavaVersion ? [] : RETRY_DELAYS_MS,
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    });
    this.connection.onEvent((event) => this.handleConnectionEvent(event));
  }

  async connect(): Promise<void> {
    if (!this.basicJavaVersion) {
      await Promise.all([this.connection.connect(), this.ownerSighting.restore()]);
      return;
    }
    await this.connection.connect();
    const session = this.connection.currentSession();
    if (
      !session ||
      !supportsJavaProtocol(this.basicJavaVersion, session.bot.protocolVersion) ||
      !supportsJavaProtocol(session.bot.version, session.bot.protocolVersion)
    ) {
      await this.disconnect();
      throw new Error("MINECRAFT_VERSION_UNVERIFIED");
    }
    this.basicConnected = true;
    this.emit({ kind: "connected" });
  }

  /** Private save authority handoff. Revalidating a save never resumes a task. */
  onSaveRespawn(handler: () => Promise<void>): () => void {
    this.saveRespawnHandler = handler;
    return () => {
      if (this.saveRespawnHandler === handler) this.saveRespawnHandler = undefined;
    };
  }

  /** Installed only after the initial startup handoff. A new transport must prove that same world. */
  onSaveReconnect(handler: () => Promise<void>): () => void {
    const registration = {
      handler,
      world: this.connection.currentWorldIdentity(),
    };
    this.saveReconnect = registration;
    return () => {
      if (this.saveReconnect !== registration) return;
      this.saveReconnect = undefined;
      if (this.reconnectGate) this.reconnectGate = "blocked";
    };
  }

  async getSaveIdentity(signal: AbortSignal): Promise<SaveIdentityAuthority> {
    const session = this.requireTransportSession();
    const admission = this.reconnectGate;
    if (admission === "waiting") throw new Error("SAVE_IDENTITY_UNAVAILABLE");
    const client = this.evidenceClients.get(session.bot);
    if (!client) throw new Error("SAVE_IDENTITY_UNAVAILABLE");
    await client.hello(signal);
    const identity = await client.identity(signal);
    const isSessionCurrent = () =>
      (this.reconnectGate === undefined || this.reconnectGate === admission) &&
      this.connection.isCurrentSession(session) &&
      this.evidenceClients.get(session.bot) === client &&
      client.isIdentitySessionCurrent(identity);
    const assertFresh = () => {
      signal.throwIfAborted();
      if (!isSessionCurrent() || !client.ownsIdentity(identity))
        throw new Error("SAVE_IDENTITY_STALE");
    };
    assertFresh();
    return Object.freeze({ identity, assertFresh, isSessionCurrent });
  }

  getResourceEvidence(): ResourceEvidenceCoordinator {
    const evidence = this.evidenceCoordinators.get(this.requireSession().bot);
    if (!evidence) throw new Error("RESOURCE_EVIDENCE_UNSUPPORTED");
    return evidence;
  }

  getResourceReader(): MineflayerResourceReader {
    if (!this.resourceReader) {
      const session = this.requireSession();
      this.resourceReader = new MineflayerResourceReader(
        session.bot,
        () => this.connection.isCurrentSession(session),
        this.inventoryMirrors.get(session.bot),
        this.evidenceClients.get(session.bot),
      );
    }
    return this.resourceReader;
  }

  async disconnect(): Promise<void> {
    this.saveReconnect = undefined;
    if (this.reconnectGate) this.reconnectGate = "blocked";
    this.flotation?.dispose();
    const reader = this.resourceReader;
    this.resourceReader = undefined;
    try {
      reader?.close();
    } finally {
      try {
        await this.connection.disconnect();
      } finally {
        await Promise.all([this.proofIssuer.close(), this.ownerSighting.flush()]);
      }
    }
  }

  onEvent(listener: (event: MinecraftEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async isOwnerOnline(username: string): Promise<boolean> {
    return this.requireTransportSession().bot.players[username] !== undefined;
  }

  currentBotPosition(): Vec3 {
    const { x, y, z } = this.requireBot().entity.position;
    return { x, y, z };
  }

  currentBotEntityId(): number | undefined {
    const { entity, entities } = this.requireBot();
    return entity.type === "player" &&
      Number.isSafeInteger(entity.id) &&
      entities[entity.id] === entity
      ? entity.id
      : undefined;
  }

  dryFeetCell(position: Vec3): Vec3 {
    return dryFeetCell(this.requireBot(), position);
  }

  campSafetySnapshot(ownerUsername: string): WorldSnapshot {
    const bot = this.requireBot();
    // Local IDs keep this check independent of the last tool snapshot. The
    // observation also retains positions of hostiles beyond its entity page.
    const hostiles = Object.values(bot.entities).filter(isHostile);
    return createWorldSnapshot(bot, ownerUsername, {
      ...(this.worldSpawn ? { worldSpawn: this.worldSpawn } : {}),
      hostileEntityIds: new Set(hostiles.map((entity) => entity.id)),
      droppedItemEntityIds: new Set(),
    });
  }

  async snapshot(
    ownerUsername: string,
    options?: { readonly observePlacement?: boolean },
  ): Promise<WorldSnapshot> {
    const bot = this.requireBot();
    const entities = selectSnapshotEntities(bot);
    const hostiles = entities.filter(isHostile);
    const drops = entities.filter(isDroppedItem);
    const foodFishCandidates = entities.filter(isCookableFoodFish);
    const foodFish = foodFishCandidates
      .slice(0, MAX_FOOD_FISH_SNAPSHOT_CANDIDATES)
      .filter((entity) => {
        if (!isFoodFishVisible(bot, entity)) return false;
        if (distanceSquared(bot.entity.position, entity.position) <= FOOD_FISH_ATTACK_REACH ** 2) {
          return true;
        }
        const standing = findDryFoodFishStandingPosition(bot, entity.position);
        return (
          standing !== undefined &&
          hasClearLineOfSight(bot, standing.entity, 1.62) &&
          hasSafeDryFoodFishPath(bot, standing)
        );
      });
    const hiddenFoodFishEntityIds = new Set(
      foodFishCandidates.filter((entity) => !foodFish.includes(entity)).map((entity) => entity.id),
    );
    this.hostileEntityIds.clear();
    this.authorizedHostileEntities.clear();
    this.droppedItemEntityIds.clear();
    this.foodFishEntityIds.clear();
    this.authorizedFoodFishEntities.clear();
    for (const entity of hostiles) {
      this.hostileEntityIds.add(entity.id);
      this.authorizedHostileEntities.set(entity.id, entity);
    }
    for (const entity of drops) this.droppedItemEntityIds.add(entity.id);
    for (const entity of foodFish) {
      this.foodFishEntityIds.add(entity.id);
      this.authorizedFoodFishEntities.set(entity.id, entity);
    }

    const snapshot = createWorldSnapshot(bot, ownerUsername, {
      observePlacement: options?.observePlacement === true,
      ...(this.worldSpawn ? { worldSpawn: this.worldSpawn } : {}),
      hostileEntityIds: this.hostileEntityIds,
      droppedItemEntityIds: this.droppedItemEntityIds,
    });
    if (!this.basicJavaVersion)
      this.ownerSighting.observe(snapshot, ownerUsername, this.connection.currentWorldIdentity());
    if (snapshot.nearbyEntities) {
      snapshot.nearbyEntities = snapshot.nearbyEntities.filter(
        (entity) => !hiddenFoodFishEntityIds.has(entity.id),
      );
    }
    return snapshot;
  }

  async findBlock(blockName: string, maxDistance: number): Promise<Vec3 | null> {
    const bot = this.requireBot();
    const block = this.requireBlock(bot, blockName);
    const radius = Math.max(0, Math.min(64, Math.floor(maxDistance)));
    const result = findBlocksWithinDistance(bot, block.id, radius, 1);
    if (result.blocks[0]) return result.blocks[0].position;
    if (result.truncated) throw new Error("block search coverage is incomplete");
    return null;
  }

  async inspectBlock(position: Vec3): Promise<InspectedBlock | null> {
    return this.currentLoadedBlock(position);
  }

  currentLoadedBlock(position: Vec3): InspectedBlock | null {
    const block = this.requireBot().blockAt(minecraftVec3(position));
    return block ? createInspectedBlock(block) : null;
  }

  journeyCell(position: Vec3) {
    return journeyCell(this.requireBot(), position);
  }
  private journeyConnection() {
    const session = this.connection.currentSession();
    if (!session || this.reconnectGate) return;
    const { bot } = session;
    const identity = this.connection.currentWorldIdentity();
    const epoch = this.evidenceClients.get(bot);
    if (!identity || !epoch) return;
    return {
      bot,
      current: () =>
        !this.reconnectGate &&
        this.connection.isCurrentSession(session) &&
        this.connection.currentWorldIdentity() === identity &&
        this.evidenceClients.get(bot) === epoch,
    };
  }
  async connectJourney(signal: AbortSignal) {
    const c = this.journeyConnection();
    return c ? connectJourney(c.bot, signal, c.current) : { status: "lost" as const };
  }
  async locateVillage(signal: AbortSignal) {
    const c = this.journeyConnection();
    return c ? locateVillage(c.bot, signal, c.current) : { status: "lost" as const };
  }
  async beginOreReview(
    blocks: readonly BreakTarget[],
    timing: number | undefined,
    options: OreReviewOptions,
    signal: AbortSignal,
  ): Promise<ReviewResult> {
    const session = this.connection.currentSession();
    if (!session || this.reconnectGate) return { status: "lost" };
    const { bot } = session;
    const identity = this.connection.currentWorldIdentity();
    const epoch = this.evidenceClients.get(bot);
    if (!identity || !epoch) return { status: "lost" };
    return beginOreReview(
      bot,
      blocks,
      timing,
      options,
      signal,
      () =>
        !this.reconnectGate &&
        this.connection.isCurrentSession(session) &&
        this.connection.currentWorldIdentity() === identity &&
        this.evidenceClients.get(bot) === epoch,
    );
  }

  beginBreakPreview(blocks: readonly BreakTarget[], oreRevealTenths?: number) {
    try {
      const session = this.connection.currentSession();
      if (!session || this.reconnectGate) return;
      const { bot } = session;
      const identity = this.connection.currentWorldIdentity();
      // Evidence is replaced even on a respawn in the very same dimension.
      const epoch = this.evidenceClients.get(bot);
      if (!identity || !epoch) return;
      return this.breakPreviews.begin(
        bot,
        blocks,
        () =>
          !this.reconnectGate &&
          this.connection.isCurrentSession(session) &&
          this.connection.currentWorldIdentity() === identity &&
          this.evidenceClients.get(bot) === epoch,
        oreRevealTenths,
      );
    } catch {
      // Optional display must never disrupt a pending owner decision.
      return;
    }
  }

  captureWorkshopSession() {
    const session = this.connection.currentSession();
    if (!session || this.reconnectGate) return;
    const { bot } = session;
    const identity = this.connection.currentWorldIdentity();
    const epoch = this.evidenceClients.get(bot);
    const world = bot.world;
    const dimension: string = bot.game.dimension;
    if (
      !identity ||
      !epoch ||
      !world ||
      (dimension !== "overworld" && dimension !== "minecraft:overworld")
    )
      return;
    return () =>
      !this.reconnectGate &&
      this.connection.isCurrentSession(session) &&
      this.connection.currentWorldIdentity() === identity &&
      this.evidenceClients.get(bot) === epoch &&
      bot.game.dimension === dimension &&
      bot.world === world;
  }

  getResourceDimension(): string {
    const value: unknown = this.requireTransportSession().bot.game.dimension;
    if (typeof value !== "string") throw new Error("RESOURCE_WORLD_DIMENSION_UNAVAILABLE");
    const dimension = value;
    if (
      dimension.length < 1 ||
      dimension.length > 64 ||
      !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/u.test(dimension)
    )
      throw new Error("RESOURCE_WORLD_DIMENSION_UNAVAILABLE");
    return dimension.startsWith("minecraft:") ? dimension.slice(10) : dimension;
  }

  async findBlocks(query: BlockSearchQuery): Promise<BlockSearchResult> {
    const bot = this.requireBot();
    if (
      !Number.isSafeInteger(query.maxDistance) ||
      query.maxDistance < 1 ||
      query.maxDistance > 64
    ) {
      throw new Error("block search distance is invalid");
    }
    if (!Number.isSafeInteger(query.maxResults) || query.maxResults < 1 || query.maxResults > 32) {
      throw new Error("block search result limit is invalid");
    }
    if (query.names !== undefined && query.tag !== undefined) {
      throw new Error("block search must use exact names or one supported tag");
    }

    let matching: number[] | ((block: MinecraftBlock) => boolean);
    if (query.names !== undefined) {
      if (
        query.names.length < 1 ||
        query.names.length > 8 ||
        new Set(query.names).size !== query.names.length
      ) {
        throw new Error("block search names are invalid");
      }
      matching = query.names.map((name) => {
        if (name.length < 1 || name.length > 64) throw new Error("block search name is invalid");
        return this.requireBlock(bot, name).id;
      });
    } else {
      switch (query.tag as string | undefined) {
        case "bed":
          matching = (block) => bot.isABed(block);
          break;
        case "water":
          matching = [this.requireBlock(bot, "water").id];
          break;
        case "mature_wheat":
          matching = isMatureWheat;
          break;
        default:
          throw new Error("unsupported block search tag");
      }
    }

    return findBlocksWithinDistance(bot, matching, query.maxDistance, query.maxResults);
  }

  // A saturated SDK page can contain only buried ore, including across a
  // section boundary. Check the small eye sphere in loaded chunks directly.
  nearbyOreBlocks(): readonly InspectedBlock[] {
    const bot = this.requireBot();
    const eye = bot.entity.position.offset(0, 1.62, 0);
    const base = eye.floored();
    const result: InspectedBlock[] = [];
    if (![base.x, base.y, base.z].every(Number.isSafeInteger)) return result;
    const radius = ORE_SURVEY_RADIUS;
    for (let x = -radius; x <= radius; x++)
      for (let y = -radius; y <= radius; y++)
        for (let z = -radius; z <= radius; z++) {
          const p = base.offset(x, y, z);
          if (distanceSquared(eye, p.offset(0.5, 0.5, 0.5)) > radius * radius) continue;
          const block = bot.blockAt(p, false);
          if (block && sameCell(block.position, p) && isOreBlock(block.name))
            result.push(createInspectedBlock(block));
        }
    return result;
  }

  async furnaceSnapshot(position: Vec3, isCurrent = () => true): Promise<FurnaceSnapshot> {
    const session = this.requireSession();
    const { bot } = session;
    const target = minecraftVec3(position);
    const block = bot.blockAt(target);
    if (!block || !["furnace", "blast_furnace", "smoker"].includes(block.name)) {
      throw new Error("target block is not a furnace");
    }
    const writers = this.operationWriters.get(bot);
    const evidence = this.evidenceClients.get(bot);
    const current = () => evidence?.isCurrentSession() === true && !this.reconnectGate;
    const canOpen = () => {
      const observed = bot.blockAt(target);
      return (
        current() &&
        isCurrent() &&
        !bot.currentWindow &&
        !bot.usingHeldItem &&
        !bot.getControlState?.("sneak") &&
        !bot.inventory.selectedItem &&
        observed?.name === block.name &&
        distanceSquared(observed.position, target) === 0 &&
        distanceSquared(bot.entity.position, target.offset(0.5, 0.5, 0.5)) <= 4.5 ** 2 &&
        (!bot.canSeeBlock || !!bot.canSeeBlock(observed))
      );
    };
    if (!writers || !canOpen()) throw new Error("furnace is unavailable or out of reach");

    // The SDK performs a physical interaction even for a read-only query. It
    // awaits lookAt before sending the packet, so recheck authority at the write.
    const timeoutMs = 4_000;
    const deadline = Date.now() + timeoutMs;
    let closing: number | undefined;
    return await writers.readFurnace(
      target,
      deadline,
      current,
      canOpen,
      () => closing,
      async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let unregister = () => {};
        try {
          const expired = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("furnace inspection timed out")), timeoutMs);
            unregister = this.connection.registerActiveOperation(() => reject(abortError()));
          });
          const window = await Promise.race([bot.openFurnace(block), expired]);
          if (!current() || bot.currentWindow !== window)
            throw new Error("furnace inspection expired");
          try {
            if (!isCurrent() || Date.now() >= deadline)
              throw new Error("furnace inspection expired");
            const progress = window.progress ?? 0;
            if (!Number.isFinite(progress) || progress < 0 || progress > 1)
              throw new Error("furnace progress is invalid");
            return {
              position: toVec3(block.position),
              input: furnaceItemSnapshot(window.inputItem()),
              fuel: furnaceItemSnapshot(window.fuelItem()),
              output: furnaceItemSnapshot(window.outputItem()),
              progress,
            };
          } finally {
            if (current() && bot.currentWindow === window) {
              closing = window.id;
              window.close();
            }
          }
        } finally {
          clearTimeout(timer);
          unregister();
        }
      },
    );
  }

  async say(message: string): Promise<void> {
    // Mineflayer splits lines and 256-character chunks into independent sends.
    if (message.length > 256 || /[\r\n]/u.test(message) || message.trimStart().startsWith("/")) {
      throw new Error("Minecraft commands are not permitted");
    }
    this.requireBot().chat(message);
  }

  /** Owner-only LAN recall. No command string or destination comes from a model. */
  async teleportToOwner(username: string, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const unavailable = () => new Error("OWNER_TELEPORT_UNAVAILABLE");
    if (this.reconnectGate) throw unavailable();
    const stale = () => new Error("OWNER_TELEPORT_STALE");
    const offline = () => new Error("OWNER_TELEPORT_OFFLINE");
    const unconfirmed = () => new Error("OWNER_TELEPORT_UNCONFIRMED");
    const owner = this.teleportOwner();
    const session = this.connection.currentSession();
    const world = this.connection.currentWorldIdentity();
    if (
      !session ||
      !world ||
      !this.teleportPort ||
      this.teleportPending ||
      !owner.configured ||
      owner.ownerUsername !== username ||
      typeof username !== "string" ||
      !MINECRAFT_JAVA_USERNAME_PATTERN.test(username) ||
      ["whitelily", "yourmcname"].includes(username.toLowerCase())
    )
      throw unavailable();
    const { bot } = session;
    const client = bot._client;
    const socket = client.socket;
    const self = bot.entity;
    const revision = owner.revision;
    const validConnection = () =>
      !this.reconnectGate &&
      this.connection.isCurrentSession(session) &&
      this.connection.currentWorldIdentity() === world &&
      bot._client === client &&
      client.socket === socket &&
      socket &&
      !socket.destroyed &&
      (socket.remoteAddress === "127.0.0.1" || socket.remoteAddress === "::ffff:127.0.0.1") &&
      socket.remotePort === this.teleportPort &&
      bot.version === "1.21.5" &&
      client.username === "WhiteLily" &&
      bot.username === "WhiteLily" &&
      bot.entity === self &&
      self?.username === "WhiteLily" &&
      self.isValid &&
      bot.health > 0 &&
      bot.entities[self.id] === self;
    if (!validConnection()) throw unavailable();
    const player = Object.hasOwn(bot.players, username) ? bot.players[username] : undefined;
    if (!player || owner.presence === "offline") throw offline();
    const playerId = player.uuid;
    if (!playerId || playerId === client.uuid || player.username !== username) throw unavailable();

    this.teleportPending = true;
    const started = Date.now();
    try {
      // A fresh 0.2.1 identity is issued only to the authenticated WhiteLily
      // profile on the currently published integrated server. No inventory op.
      let proof: SaveIdentityAuthority;
      try {
        proof = await this.getSaveIdentity(signal);
      } catch {
        this.assertNotAborted(signal);
        if (!validConnection()) throw stale();
        throw unavailable();
      }
      if (client.uuid !== proof.identity.actorId) throw unavailable();
      const check = () => {
        this.assertNotAborted(signal);
        const now = Date.now();
        if (now < started || now >= started + 8_000) throw unconfirmed();
        const live = this.teleportOwner();
        if (
          !validConnection() ||
          !proof.isSessionCurrent() ||
          client.uuid !== proof.identity.actorId ||
          !live.configured ||
          live.revision !== revision ||
          live.ownerUsername !== username
        )
          throw stale();
        if (!Object.hasOwn(bot.players, username) || live.presence === "offline") throw offline();
        if (
          bot.players[username] !== player ||
          player.username !== username ||
          player.uuid !== playerId ||
          Object.keys(bot.players).some(
            (name) => name !== username && name.toLowerCase() === username.toLowerCase(),
          )
        )
          throw stale();
      };
      check();
      let arrival: Vec3 | undefined;
      const arrived = () => {
        const entity = player.entity;
        if (!arrival || !entity) return false;
        if (
          entity === self ||
          entity.type !== "player" ||
          entity.username !== username ||
          entity.uuid !== playerId ||
          !entity.isValid ||
          bot.entities[entity.id] !== entity
        )
          throw stale();
        return (
          distanceSquared(arrival, entity.position) <= 16 &&
          distanceSquared(self.position, entity.position) <= 16
        );
      };
      await new Promise<void>((resolve, reject) => {
        let sent = false;
        let settled = false;
        let timer: ReturnType<typeof setInterval>;
        const finish = (error?: Error) => {
          if (settled) return;
          settled = true;
          clearInterval(timer);
          unregister();
          signal.removeEventListener("abort", abort);
          for (const remove of [
            () => client.removeListener("position", position),
            () => bot.removeListener("message", message),
          ]) {
            try {
              remove();
            } catch {
              error ??= unconfirmed();
            }
          }
          if (error) reject(error);
          else resolve();
        };
        const abort = () => finish(abortError());
        const unregister = this.connection.registerActiveOperation(() => finish(stale()));
        const position = (
          packet: Vec3 & {
            teleportId: number;
            flags?: { x: boolean; y: boolean; z: boolean };
          },
        ) => {
          // 1.21.5 /tp to an entity sends absolute coordinates. The SDK's
          // physics plugin applies the packet before this per-call observer.
          if (
            !sent ||
            settled ||
            !Number.isSafeInteger(packet.teleportId) ||
            packet.flags?.x ||
            packet.flags?.y ||
            packet.flags?.z ||
            !(distanceSquared(packet, self.position) <= 0.000001)
          )
            return;
          arrival = { x: packet.x, y: packet.y, z: packet.z };
        };
        const message = (
          msg: { translate?: string; extra?: { translate?: string }[] },
          kind: string,
        ) => {
          if (!sent || settled || kind !== "system") return;
          for (const entry of [msg, ...(msg.extra ?? [])]) {
            const key = entry.translate;
            if (key === "argument.entity.notfound.player") return finish(offline());
            if (
              key &&
              [
                "command.unknown.command",
                "command.unknown.argument",
                "commands.generic.permission",
                "commands.help.failed",
                "command.failed",
                "commands.teleport.invalidPosition",
              ].includes(key)
            )
              return finish(new Error("OWNER_TELEPORT_DENIED"));
          }
        };
        const poll = () => {
          if (settled) return;
          try {
            check();
            if (sent && arrived()) finish();
          } catch (error) {
            finish(asError(error));
          }
        };
        timer = setInterval(poll, 50);
        try {
          client.on("position", position);
          bot.on("message", message);
          signal.addEventListener("abort", abort, { once: true });
          check();
          this.teleportPermit = (source, name) => {
            if (settled || sent || source !== bot || name !== username) return false;
            check();
            proof.assertFresh();
            sent = true;
            return true;
          };
          // In 1.21.5 the unsigned command only carries its command string.
          // minecraft-protocol's chat helper consumes pending chat receipts
          // even though the server never receives them on that packet. Keep
          // them for the next reply. Both paths still use the one-shot fence.
          const chat = client as typeof client & {
            profileKeys?: unknown;
            _session?: unknown;
          };
          if (chat.profileKeys && chat._session) bot.chat(`/tp ${username}`);
          else client.write("chat_command", { command: `tp ${username}` });
          if (!sent) finish(unavailable());
        } catch {
          finish(signal.aborted ? abortError() : sent ? unconfirmed() : unavailable());
        } finally {
          // Mineflayer encodes both signed and unsigned commands synchronously.
          this.teleportPermit = undefined;
        }
      });
      check();
      if (!arrived()) throw unconfirmed();
    } finally {
      this.teleportPending = false;
    }
  }

  async probeDryPath(
    from: Vec3,
    to: Vec3,
    signal: AbortSignal,
    purpose?: "camp",
    onBlocked?: (reason: DryProbeFailure) => void,
  ): Promise<readonly Vec3[] | "blocked" | "unknown"> {
    const session = this.requireSession();
    const live = () => this.assertActive(session, signal);
    live();
    const result = await probePath(
      session.bot,
      from,
      to,
      () => {
        const moves = longWalkMovements(session.bot);
        return purpose === "camp" ? campMovements(session.bot, moves) : moves;
      },
      live,
      onBlocked,
    );
    live();
    return result;
  }

  canSeeTarget(target: Vec3): boolean {
    return visibleTarget(this.requireBot(), target);
  }

  // On normal ground three crouched physics ticks plus coasting move about
  // 0.1885 blocks. The south post is still intact. No goal, jump, teleport
  // or position write is involved. Treat a poor landing as a veto on digging.
  private async positionInsideCamp(
    session: MineflayerSession,
    signal: AbortSignal,
    cell: Vec3,
    step: CampPostStep,
  ) {
    const { bot } = session;
    const self = bot.entity;
    const origin = { ...step.origin };
    const sameStart = () => distanceSquared(self.position, origin) < 1e-8;
    const live = () =>
      !signal.aborted &&
      this.connection.isCurrentSession(session) &&
      bot.entity === self &&
      step.safe();
    const atRest = () => self.velocity.x === 0 && self.velocity.z === 0;
    const clear = () =>
      (["back", "left", "right", "jump", "sprint"] as const).every(
        (key) => bot.getControlState?.(key) === false,
      );
    const sealed = () =>
      (bot.physics as { negligeableVelocity?: number } | undefined)?.negligeableVelocity ===
        0.003 &&
      campFooting(bot, cell) &&
      bot.blockAt(minecraftVec3(cell).offset(0, 0, 1), false)?.name === "oak_log" &&
      bot.blockAt(minecraftVec3(cell).offset(0, 1, 1), false)?.name === "oak_log";
    const failure = () => new Error("掩体内站位、许可或移动条件变化，未确认南侧落脚位置");
    if (
      !live() ||
      !sameStart() ||
      ![cell.x, cell.y, cell.z].every(Number.isSafeInteger) ||
      origin.y !== cell.y ||
      Math.abs(origin.x - cell.x - 0.5) > 0.18 ||
      origin.z - cell.z - 0.5 < -0.03 ||
      origin.z - cell.z - 0.5 > 0.00025
    )
      throw failure();
    // The cell is already occupied. A centre-cell arrival alone cannot prove this step.
    if (
      !sealed() ||
      !atRest() ||
      !clear() ||
      bot.getControlState("forward") ||
      bot.getControlState("sneak")
    )
      throw failure();
    let dispose = () => {};
    await this.abortable(
      signal,
      session,
      "motion",
      async () => {
        if (!live() || !sameStart() || !sealed()) throw failure();
        await bot.look(Math.PI, 0, true);
        this.assertActive(session, signal);
        const valid = () =>
          live() &&
          sealed() &&
          clear() &&
          Math.cos(self.yaw) < -0.99999 &&
          Math.abs(self.position.x - origin.x) <= 0.005 &&
          self.position.z >= origin.z - 0.001 &&
          self.position.z - cell.z - 0.5 <= 0.1899;
        if (
          !valid() ||
          !atRest() ||
          !sameStart() ||
          bot.getControlState("forward") ||
          bot.getControlState("sneak")
        )
          throw failure();
        await new Promise<void>((resolve, reject) => {
          let ticks = 0;
          let done = false;
          const pressed = new Set<"forward" | "sneak">();
          const set = (key: "forward" | "sneak", down: boolean) => {
            if (down) pressed.add(key);
            bot.setControlState(key, down);
            if (!down) pressed.delete(key);
          };
          const stop = (error?: Error) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try {
              bot.removeListener("physicsTick", tick);
            } catch (cause) {
              error ??= asError(cause);
            }
            // Catch-up ticks may run before abortable's promise cleanup. Release
            // only our own controls on the captured entity in this same stack.
            for (const key of ["forward", "sneak"] as const) {
              try {
                if (
                  pressed.has(key) &&
                  this.connection.isCurrentSession(session) &&
                  bot.entity === self
                )
                  set(key, false);
              } catch (cause) {
                error ??= asError(cause);
              }
            }
            if (error) reject(error);
            else resolve();
          };
          const tick = () => {
            if (done) return;
            try {
              const pushing = ++ticks <= 3;
              if (
                !valid() ||
                ticks > 12 ||
                bot.getControlState("forward") !== pushing ||
                bot.getControlState("sneak") !== true
              )
                throw failure();
              if (ticks === 3) set("forward", false);
              if (ticks > 3 && atRest()) {
                if (self.position.z - cell.z - 0.5 < 0.14) throw failure();
                stop();
              }
            } catch (error) {
              stop(asError(error));
            }
          };
          const timer = setTimeout(() => stop(failure()), 1500);
          dispose = () => stop(abortError());
          try {
            bot.on("physicsTick", tick);
            if (done) {
              bot.removeListener("physicsTick", tick);
              return;
            }
            if (!valid() || done) throw failure();
            set("sneak", true);
            if (done) return;
            if (!valid() || done || !bot.getControlState("sneak")) throw failure();
            set("forward", true);
          } catch (error) {
            stop(asError(error));
          }
        });
        if (!valid() || !atRest()) throw failure();
      },
      () => dispose(),
      true,
    );
  }

  async moveTo(
    position: Vec3,
    signal: AbortSignal,
    corridor?: readonly Vec3[],
    purpose?: "retreat" | "camp_entry" | "camp_post",
    timberApproachSafe?: () => boolean,
    campPickupStop?: CampPickupStop,
    campPostStep?: CampPostStep,
  ): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const { bot } = session;
    if (purpose === "camp_post" || campPostStep) {
      if (
        purpose !== "camp_post" ||
        !campPostStep ||
        timberApproachSafe ||
        campPickupStop ||
        corridor?.length !== 1 ||
        !sameCell(position, corridor[0]!)
      )
        throw new Error("Missing single-cell camp positioning authority");
      return this.positionInsideCamp(session, signal, position, campPostStep);
    }
    if (purpose === "retreat" && !corridor) throw new Error("Missing retreat corridor");
    if (
      purpose === "camp_entry" &&
      (!timberApproachSafe ||
        campPickupStop ||
        corridor?.length !== 2 ||
        corridor[0]!.x !== position.x ||
        corridor[0]!.y !== position.y ||
        corridor[0]!.z !== position.z + 1 ||
        !sameCell(corridor[1]!, position))
    )
      throw new Error("Missing approved south camp return");
    if (corridor) {
      const goal = corridorGoal(bot, position, corridor, longWalkMovements(bot));
      if (purpose === "retreat") {
        // Bridge preparation can outlive a snapshot. Check the live entities now
        // and on each physics tick, including enemies already inside the radius.
        const safe = (walking: boolean) =>
          retreatMovesAway(
            corridor,
            bot.entity.position,
            Object.values(bot.entities).filter(isHostile),
            walking,
          );
        if (!safe(false)) throw new Error("Retreat route no longer safe");
        const valid = goal.isValid.bind(goal);
        let stopped = false;
        goal.isValid = () => {
          if (!stopped && (!valid() || !safe(true))) stopped = true;
          return !stopped;
        };
      } else if (timberApproachSafe) {
        const valid = goal.isValid.bind(goal);
        let stopped = false;
        goal.isValid = () => {
          if (stopped) return false;
          try {
            stopped = !valid() || timberApproachSafe() !== true;
          } catch {
            // A failed live observation must not escape the SDK physics tick.
            stopped = true;
          }
          return !stopped;
        };
        if (!goal.isValid()) throw new Error("Timber approach no longer safe");
      }
      const [from, to] = corridor;
      const allowPickup =
        campPickupStop &&
        !purpose &&
        !timberApproachSafe &&
        corridor.length === 2 &&
        from &&
        to &&
        to.y === from.y &&
        Math.abs(to.x - from.x) + Math.abs(to.z - from.z) === 1;
      await this.walkToGoal(session, signal, goal, {
        dry: true,
        corridor,
        ...(allowPickup ? { campPickupStop } : {}),
        ...(purpose === "camp_entry" ? { campEntryFrom: from! } : {}),
        hasArrived: () =>
          goal.isValid() && sameCell(dryFeetCell(bot, bot.entity.position), position),
      });
      return;
    }
    const target = minecraftVec3(position).floored();
    const start = minecraftVec3(bot.entity.position).floored();
    const distance = Math.hypot(target.x - start.x, target.z - start.z);
    if (distance > WALK_FINAL_RANGE) {
      // This is still the same authorized move, under its original abort signal
      // and deadline. No intermediate destination is exposed as a completed action.
      await this.walkAcrossChunks(session, signal, start, target, distance);
      return;
    }
    bot.pathfinder.setMovements(walkingMovements(bot));
    const goal = this.moveGoal(bot, position);
    await this.walkToGoal(session, signal, goal);
  }

  private async walkAcrossChunks(
    session: MineflayerSession,
    signal: AbortSignal,
    start: PrismarineVec3,
    target: PrismarineVec3,
    distance: number,
  ): Promise<void> {
    const { bot } = session;
    const movements = longWalkMovements(bot);
    const neighbors = movements.getNeighbors.bind(movements);
    let legStart = start;
    const ux = (target.x - start.x) / distance;
    const uz = (target.z - start.z) / distance;
    // Bound the actual A* search, including detours between intermediate goals.
    const inBounds = (node: Vec3) => {
      const dx = node.x - start.x;
      const dz = node.z - start.z;
      const along = Math.max(0, Math.min(distance, dx * ux + dz * uz));
      return (
        Math.hypot(dx - along * ux, dz - along * uz) <= WALK_MAX_SIDEWAYS &&
        Math.hypot(node.x - legStart.x, node.z - legStart.z) <= WALK_MAX_LEG_RADIUS
      );
    };
    movements.getNeighbors = (node) => neighbors(node).filter(inBounds);
    bot.pathfinder.setMovements(movements);
    let remaining = distance;
    while (
      remaining > WALK_FINAL_RANGE &&
      (remaining > WALK_MAX_LEG_RADIUS || !bot.blockAt(target, false))
    ) {
      this.assertActive(session, signal);
      // Seek any reachable node closer in X/Z. The pathfinder checks loaded
      // blocks and footing, so no guessed intermediate elevation is required.
      const leg = new goals.GoalNearXZ(target.x, target.z, remaining - WALK_LEG_PROGRESS);
      await this.walkToGoal(session, signal, leg, { dry: true });
      this.assertActive(session, signal);
      const current = minecraftVec3(bot.entity.position).floored();
      const next = Math.hypot(target.x - current.x, target.z - current.z);
      if (!inBounds(current) || !(next <= remaining - WALK_LEG_PROGRESS / 2)) {
        throw new Error("route left the permitted corridor or made no progress");
      }
      remaining = next;
      legStart = current;
    }

    // Only now can a solid target be distinguished from a point in open air.
    // Give the nearby column time to arrive without waiting for a whole view.
    for (let attempt = 0; !bot.blockAt(target, false); attempt += 1) {
      if (attempt >= 8) throw new Error("destination chunk is still not loaded");
      await this.abortable(signal, session, "motion", () => bot.waitForTicks(5));
      this.assertActive(session, signal);
    }
    await this.walkToGoal(session, signal, this.moveGoal(bot, target), {
      dry: true,
    });
  }

  private async walkToGoal(
    session: MineflayerSession,
    signal: AbortSignal,
    goal: PathfinderGoals.Goal,
    options: {
      dry?: boolean;
      hasArrived?: () => boolean;
      corridor?: readonly Vec3[];
      campPickupStop?: CampPickupStop;
      campEntryFrom?: Vec3;
    } = {},
  ): Promise<void> {
    const { bot } = session;
    const inWater = () => options.dry && "isInWater" in bot.entity && bot.entity.isInWater === true;
    if (options.dry) {
      // Pathfinder checks this on each physics tick. Stop on an unplanned slip
      // instead of letting the current route keep swimming toward its target.
      const valid = goal.isValid.bind(goal);
      goal.isValid = () => valid() && !inWater();
    }
    if (inWater()) throw new Error("long walk requires a dry starting point");
    try {
      // Keep ownership of the SDK's partial searches and movement cleanup on
      // each leg. A successful goto alone does not establish arrival.
      await this.gotoWithArrival(
        session,
        signal,
        goal,
        () => {
          if (inWater()) throw new Error("long walk entered water");
          if (options.hasArrived) return options.hasArrived();
          const { x, y, z } = bot.entity.position;
          if (![x, y, z].every(Number.isFinite)) return false;
          const feet = minecraftVec3({ x, y, z }).floored();
          const reached = (node: PrismarineVec3) => goal.isEnd(node as PrismarineVec3 & Move);
          const onPartialBlock = bot.entity.onGround === true && y > feet.y;
          return reached(feet) || (onPartialBlock && reached(feet.offset(0, 1, 0)));
        },
        options.corridor,
        options.campPickupStop,
        options.campEntryFrom,
      );
    } catch (error) {
      if (!signal.aborted && this.connection.isCurrentSession(session)) {
        if (inWater())
          throw new Error("long walk stopped: entered water; use a short move to reach shore", {
            cause: error,
          });
        if (options.dry && error instanceof Error && error.name === "NoPath") {
          throw new Error("no dry walking route within the allowed detour", {
            cause: error,
          });
        }
      }
      throw error;
    }
  }

  /**
   * GoalNear(x, y, z, 1) only requires the bot's feet to be within one block of
   * the target point; it may stop on top of the block, below it, or beside a face
   * that is not actually visible, which makes a following furnace interaction
   * unreliable. When the target position holds a solid block (for example the
   * furnace a model asked to walk up to), stop on a node whose raycast reaches a
   * face of that block. Plain coordinate targets (air or non-solid blocks) keep
   * the original GoalNear semantics.
   */
  private moveGoal(bot: Bot, position: Vec3) {
    const block = bot.blockAt(
      minecraftVec3({
        x: Math.floor(position.x),
        y: Math.floor(position.y),
        z: Math.floor(position.z),
      }),
    );
    if (
      block &&
      block.boundingBox !== "empty" &&
      block.position &&
      !AIR_BLOCK_NAMES.has(block.name)
    ) {
      return new goals.GoalLookAtBlock(block.position, bot.world);
    }
    return new goals.GoalNear(position.x, position.y, position.z, 1);
  }

  private liveOwner(bot: Bot, username: string) {
    const player = Object.hasOwn(bot.players, username) ? bot.players[username] : undefined;
    const owner = player?.entity;
    if (
      !player ||
      player.username !== username ||
      player.gamemode === 3 ||
      !owner ||
      owner === bot.entity ||
      owner.type !== "player" ||
      !owner.isValid ||
      owner.username !== username ||
      !player.uuid ||
      owner.uuid !== player.uuid ||
      bot.entities[owner.id] !== owner ||
      !(bot.health > 0)
    )
      return;
    return owner;
  }

  watchOwnerSafety(username: string, stop: (reason: "hurt" | "lost") => void) {
    const bot = this.requireBot();
    const owner = this.liveOwner(bot, username);
    if (!owner) {
      stop("lost");
      return () => {};
    }
    // Bind to the actual session entity, not a reused id or another player's hit.
    const hit = (entity: Bot["entity"]) => {
      if (entity === owner) stop("hurt");
    };
    const lost = (entity: Bot["entity"]) => {
      if (entity === owner) stop("lost");
    };
    bot.on("entityHurt", hit);
    bot.on("entityDead", lost);
    bot.on("entityGone", lost);
    return () => {
      bot.removeListener("entityHurt", hit);
      bot.removeListener("entityDead", lost);
      bot.removeListener("entityGone", lost);
    };
  }

  followPositions(username: string) {
    const bot = this.requireBot();
    const owner = this.liveOwner(bot, username);
    if (!owner) return;
    const copy = ({ x, y, z }: Vec3) => ({ x, y, z });
    return { bot: copy(bot.entity.position), owner: copy(owner.position) };
  }

  async followOwner(
    username: string,
    distance: number,
    signal: AbortSignal,
    step?: { bot: Vec3; owner: Vec3 },
  ): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const entity = bot.players[username]?.entity;
    if (!entity) throw new Error(`owner ${username} is not online`);
    if (step) {
      // A local follow session measures each leg separately. The SDK's mutable
      // GoalFollow could chase a moving player well beyond that reservation.
      const current = () => this.liveOwner(bot, username) === entity;
      if (!current()) throw new Error("owner no longer visible");
      const movements = longWalkMovements(bot);
      const floor = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0), false);
      movements.allowSprinting = !!floor && !floor.name.endsWith("ice");
      bot.pathfinder.setMovements(movements);
      const goal = new goals.GoalNear(
        Math.floor(step.owner.x),
        Math.floor(step.owner.y),
        Math.floor(step.owner.z),
        distance,
      );
      goal.isValid = current;
      await this.walkToGoal(session, signal, goal, {
        dry: true,
        hasArrived: () => current() && hasReachedNavigationTarget(bot.entity, step.owner, distance),
      });
      return;
    }
    // GoalFollow caches the owner's old coordinates until they move by more
    // than the follow radius. Check live visibility and range again on arrival.
    const dry =
      Math.hypot(
        entity.position.x - bot.entity.position.x,
        entity.position.z - bot.entity.position.z,
      ) > WALK_FINAL_RANGE;
    bot.pathfinder.setMovements(dry ? longWalkMovements(bot) : walkingMovements(bot));
    await this.walkToGoal(session, signal, new goals.GoalFollow(entity, distance), {
      dry,
      hasArrived: () =>
        bot.players[username]?.entity === entity &&
        entity.isValid !== false &&
        hasReachedNavigationTarget(bot.entity, entity.position, distance),
    });
  }

  /** Use only the live player entity. The owner may move or crouch between updates. */
  async faceOwner(
    username: string,
    signal: AbortSignal,
  ): Promise<"aligned" | "missing" | "overlap" | "unconfirmed"> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const self = bot.entity;
    const owner = this.liveOwner(bot, username);
    if (!owner) return "missing";
    const eye = (entity: typeof self) => {
      const height = "eyeHeight" in entity ? entity.eyeHeight : undefined;
      return minecraftVec3(entity.position).offset(
        0,
        typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 1.62,
        0,
      );
    };
    const target = eye(owner);
    const delta = target.minus(eye(self));
    const horizontal = Math.hypot(delta.x, delta.z);
    if (![horizontal, delta.y, self.yaw, self.pitch].every(Number.isFinite)) return "unconfirmed";
    if (horizontal < 0.2 && Math.abs(owner.position.y - self.position.y) < 0.5) return "overlap";
    const yaw = Math.atan2(-delta.x, -delta.z);
    const pitch = Math.atan2(delta.y, horizontal);
    const aligned = () => {
      const diff = self.yaw - yaw;
      return (
        Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))) < 0.006 &&
        Math.abs(self.pitch - pitch) < 0.006
      );
    };
    // Skip stationary targets. Force commits both angles together on the next physics
    // update, including pitch-only turns after aiming at the ground.
    if (!aligned()) {
      this.assertActive(session, signal);
      await bot.lookAt(target, true);
      this.assertActive(session, signal);
      if (
        bot.entity !== self ||
        bot.players[username]?.entity !== owner ||
        !owner.isValid ||
        bot.entities[owner.id] !== owner
      )
        return "missing";
    }
    return aligned() ? "aligned" : "unconfirmed";
  }

  async lookAt(position: Vec3, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const self = bot.entity;
    const evidence = this.evidenceClients.get(bot);
    // Mineflayer sets entity.yaw immediately, then its physics loop streams
    // intermediate headings. Clearing the movement keys cannot stop that loop.
    const view = { yaw: self.yaw, pitch: self.pitch };
    let issued: { yaw: number; pitch: number } | undefined;
    try {
      await this.abortable(
        signal,
        session,
        "motion",
        () => {
          this.pendingViews.set(bot, view);
          const result = bot.lookAt(minecraftVec3(position));
          issued = { yaw: self.yaw, pitch: self.pitch };
          return result;
        },
        () => {
          if (
            !issued ||
            this.pendingViews.get(bot) !== view ||
            !this.connection.isCurrentSession(session) ||
            !evidence?.isCurrentSession() ||
            this.evidenceClients.get(bot) !== evidence ||
            bot.entity !== self ||
            self.yaw !== issued.yaw ||
            self.pitch !== issued.pitch ||
            !Number.isFinite(view.yaw) ||
            !Number.isFinite(view.pitch)
          )
            return;
          // Pin the SDK target to the last transmitted camera angle, only
          // while this very call still owns the same entity and world.
          void bot.look(view.yaw, view.pitch, true).catch(() => undefined);
        },
      );
    } finally {
      if (this.pendingViews.get(bot) === view) this.pendingViews.delete(bot);
    }
  }

  async awaitViewStop(): Promise<boolean> {
    const session = this.requireSession();
    const { bot } = session;
    const { entity, _client: client } = bot;
    const evidence = this.evidenceClients.get(bot);
    const { socket } = client;
    if (bot.version !== "1.21.5" || !socket || !evidence) return false;
    const current = () =>
      this.connection.isCurrentSession(session) &&
      this.evidenceClients.get(bot) === evidence &&
      evidence.isCurrentSession() &&
      bot.entity === entity &&
      bot._client === client &&
      client.socket === socket &&
      socket.writable &&
      !socket.destroyed &&
      !this.pendingViews.has(bot);
    type Stage = { readableLength: number; writableLength: number; destroyed: boolean };
    const pipeline = client as typeof client & {
      framer?: Stage;
      compressor?: Stage;
      cipher?: Stage;
    };
    const drained = () =>
      !!pipeline.framer &&
      socket.writableLength === 0 &&
      [client.serializer, pipeline.compressor, pipeline.framer, pipeline.cipher].every(
        (stage) =>
          !stage || (!stage.destroyed && stage.readableLength === 0 && stage.writableLength === 0),
      );
    let revision = this.viewWrites.get(bot);
    let quiet = 0;
    for (let tick = 0; tick < 12 && quiet < 2; tick++) {
      if (!current()) return false;
      await bot.waitForTicks(1);
      if (!current()) return false;
      const next = this.viewWrites.get(bot);
      quiet = next === revision && drained() ? quiet + 1 : 0;
      revision = next;
    }
    if (quiet < 2 || !current()) return false;
    // Vanilla 1.21.5 echoes this opaque id on the same ordered transport.
    // It proves transport delivery, not server simulation or a specific yaw.
    const id = process.hrtime.bigint();
    const echoed = await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        client.removeListener("ping_response", onPing);
        client.removeListener("end", onEnd);
        resolve(ok);
      };
      const onEnd = () => finish(false);
      const onPing = (packet: { id?: unknown }) => {
        if (packet?.id?.toString() === id.toString()) finish(true);
      };
      const timer = setTimeout(onEnd, 1500);
      try {
        client.on("ping_response", onPing);
        client.on("end", onEnd);
        if (!current() || this.viewWrites.get(bot) !== revision) return finish(false);
        client.write("ping_request", { id });
      } catch {
        finish(false);
      }
    });
    if (!echoed || !current()) return false;
    await bot.waitForTicks(1);
    return current() && drained() && this.viewWrites.get(bot) === revision;
  }

  async jump(signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    await this.abortable(signal, session, "motion", async () => {
      this.flotation?.release();
      bot.setControlState("jump", true);
      try {
        await bot.waitForTicks(1);
      } finally {
        bot.setControlState("jump", false);
      }
    });
  }

  currentMainHand(): string | undefined {
    return this.requireBot().heldItem?.name;
  }

  woodenAxeUses() {
    const bot = this.requireBot();
    const axes = bot.inventory.items().filter((item) => item.name === "wooden_axe");
    const uses = (item: NonNullable<typeof bot.heldItem>) => {
      const damage = item.durabilityUsed;
      if (
        item.count !== 1 ||
        item.maxDurability !== 59 ||
        !Number.isInteger(damage) ||
        damage < 0 ||
        damage >= 59 ||
        item.customName != null ||
        item.enchants.length
      )
        throw new Error("不能确认普通木斧的耐久。");
      return 59 - damage;
    };
    return {
      count: axes.length,
      remaining: axes.reduce((n, a) => n + uses(a), 0),
      held: bot.heldItem?.name === "wooden_axe" ? uses(bot.heldItem) : 0,
    };
  }

  // Only this session's air -> crafting table -> air sequence is valid.
  watchTimberBench(at: Vec3) {
    const session = this.requireSession(),
      bot = session.bot,
      world = bot.world;
    const dim = bot.game.dimension,
      p = minecraftVec3(at);
    type State = "air" | "placed" | "removed" | "invalid";
    let phase: State = bot.blockAt(p)?.name === "air" ? "air" : "invalid";
    const update = (old: MinecraftBlock | null, next: MinecraftBlock | null) => {
      if (!sameCell((next ?? old)?.position ?? { x: NaN, y: NaN, z: NaN }, at)) return;
      // Mineflayer predicts air when it finishes a dig. The server can
      // acknowledge that exact air state on the following packet.
      if (old && next && old.stateId === next.stateId) return;
      if (phase === "air" && old?.name === "air" && next?.name === "crafting_table")
        phase = "placed";
      else if (phase === "placed" && old?.name === "crafting_table" && next?.name === "air")
        phase = "removed";
      else phase = "invalid";
    };
    bot.on("blockUpdate", update);
    return {
      state: (): State =>
        !this.reconnectGate &&
        this.connection.isCurrentSession(session) &&
        bot.world === world &&
        bot.game.dimension === dim &&
        bot.blockAt(p)?.name === (phase === "placed" ? "crafting_table" : "air")
          ? phase
          : "invalid",
      dispose: () => {
        phase = "invalid";
        bot.removeListener("blockUpdate", update);
      },
    };
  }

  async digBlock(
    position: Vec3,
    expectedBlockName: string,
    signal: AbortSignal,
    approvedPickaxe?: string,
    swingStartSafe?: () => boolean,
  ): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const ore = isOreBlock(expectedBlockName);
    if (ore && !approvedPickaxe) throw new Error(ORE_CONFIRM_REQUIRED);
    const name = ore ? expectedBlockName.replace(/^minecraft:/u, "") : expectedBlockName;
    const expected = this.requireBlock(bot, name);
    const pos = minecraftVec3(position);
    const block = bot.blockAt(pos);
    if (!block || block.name !== name) {
      throw new Error("block at position does not match expected block name");
    }
    if ((name === "oak_log" || name.endsWith("_leaves")) && swingStartSafe) {
      const { world, _client: client } = bot;
      const dimension = bot.game.dimension;
      const stateId = block.stateId;
      return this.abortable(signal, session, "dig", async () => {
        // A cancelled look must never start a late SDK timer or stop a successor.
        await bot.lookAt(pos.offset(0.5, 0.5, 0.5));
        this.assertActive(session, signal);
        if (bot.world !== world || bot._client !== client || bot.game.dimension !== dimension)
          throw abortError();
        const current = bot.blockAt(pos, false);
        if (
          !current ||
          current.type !== expected.id ||
          current.name !== name ||
          current.stateId !== stateId ||
          !sameCell(current.position, pos) ||
          !bot.canDigBlock(current) ||
          bot.targetDigBlock ||
          !swingStartSafe()
        )
          throw abortError();
        this.assertActive(session, signal);
        // Reuse ore's synchronous START reentry protection.
        this.startingOreDig.add(bot);
        try {
          return bot.dig(current, "ignore");
        } finally {
          this.startingOreDig.delete(bot);
        }
      });
    }
    if (!ore) return this.abortable(signal, session, "dig", () => bot.dig(block));

    const { world, _client: client } = bot;
    const dimension = bot.game.dimension;
    const stateId = block.stateId;
    const slot = bot.quickBarSlot;
    const toolReady = () => {
      const held = bot.heldItem;
      return (
        Number.isInteger(slot) &&
        slot >= 0 &&
        slot < 9 &&
        bot.quickBarSlot === slot &&
        !bot.currentWindow &&
        !bot.inventory.selectedItem &&
        !bot.usingHeldItem &&
        !!held &&
        held === bot.inventory.slots[bot.inventory.hotbarStart + slot] &&
        held.count === 1 &&
        held.name === approvedPickaxe &&
        /^(?:wooden|golden|stone|iron|diamond|netherite)_pickaxe$/u.test(held.name) &&
        bot.registry.itemsByName[held.name]?.id === held.type &&
        block.harvestTools?.[held.type] === true &&
        block.canHarvest(held.type)
      );
    };
    const verify = (locked?: PrismarineVec3) => {
      this.assertActive(session, signal);
      if (bot._client !== client || bot.world !== world || bot.game.dimension !== dimension)
        throw abortError();
      const current = bot.blockAt(pos, false);
      if (
        !current ||
        current.type !== expected.id ||
        current.name !== name ||
        current.stateId !== stateId ||
        !sameCell(current.position, pos) ||
        !bot.canDigBlock(current)
      )
        throw new Error("ore target changed or is out of reach");
      const aim = visibleTargetAim(bot, pos, locked);
      if (!aim) throw new Error("ore target changed or is out of reach");
      if (!toolReady()) throw new Error(ORE_TOOL_REQUIRED);
      return { current, aim };
    };
    await this.abortable(signal, session, "dig", async () => {
      const { aim } = verify();
      await bot.lookAt(aim);
      verify(aim);
      // Mineflayer's equip skips same-slot selections. Reassert the validated slot
      // on the same ordered connection before START_DESTROY_BLOCK.
      const writers = this.operationWriters.get(bot);
      if (!writers) throw new Error(ORE_TOOL_REQUIRED);
      const rejected = writers.rejectionRevision();
      client.write("held_item_slot", { slotId: slot });
      if (writers.rejectionRevision() !== rejected) throw new Error(ORE_TOOL_REQUIRED);
      const changed = Promise.withResolvers<boolean>();
      let target: MinecraftBlock | undefined;
      const onHand = () => {
        if (target && bot.targetDigBlock === target && !toolReady()) changed.resolve(true);
      };
      bot.on("heldItemChanged", onHand);
      try {
        // "ignore" suppresses the SDK's second asynchronous look. The final
        // validation and the SDK start packet now run on one synchronous turn.
        target = verify(aim).current;
        // Some 1.21.5 registry entries expose a tool exclusion tag as the
        // material. Restore pickaxe speed only for this verified harvest. The
        // SDK still calculates hardness, enchantments, effects and penalties.
        const toolId = bot.heldItem!.type;
        const materials = bot.registry.materials;
        if (
          target.material === "incorrect_for_wooden_tool" &&
          !materials[target.material]?.[toolId] &&
          materials["mineable/pickaxe"]?.[toolId]
        ) {
          target = Object.assign(
            Object.create(Object.getPrototypeOf(target)) as MinecraftBlock,
            target,
            {
              material: "mineable/pickaxe",
            },
          );
        }
        let digging: Promise<void>;
        this.startingOreDig.add(bot);
        try {
          digging = bot.dig(target, "ignore");
        } finally {
          this.startingOreDig.delete(bot);
        }
        // A hand change can fire during the first swing, just before the SDK
        // installs stopDigging. Cancel from this operation, never its emitter.
        if (await Promise.race([changed.promise, digging.then(() => false)])) {
          this.assertActive(session, signal);
          if (bot.targetDigBlock === target) await bot.stopDigging();
          throw new Error(ORE_TOOL_REQUIRED);
        }
      } finally {
        bot.removeListener("heldItemChanged", onHand);
      }
    });
  }

  // A local inventory change can only shorten the current 60 ms poll.
  // It neither confirms a placement nor replaces the caller's fresh observation.
  async waitForPlacementInventory(
    name: string,
    before: number,
    signal: AbortSignal,
  ): Promise<"hint" | "timer"> {
    this.assertNotAborted(signal);
    const target = name.replace(/^minecraft:/u, "");
    if (!target || !Number.isSafeInteger(before) || before <= 0)
      throw new RangeError("invalid placement inventory baseline");
    const session = this.requireSession();
    const { bot } = session;
    const { inventory, _client: client } = bot;
    const epoch = this.evidenceClients.get(bot);
    const world = this.connection.currentWorldIdentity();
    return new Promise<"hint" | "timer">((resolve, reject) => {
      let done = false;
      let queued = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (outcome: "hint" | "timer" | "error", cause?: unknown) => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearTimeout(timer);
        this.placementInvalidators.delete(invalidate);
        try {
          try {
            signal.removeEventListener("abort", cancel);
          } finally {
            inventory.removeListener("updateSlot", changed);
          }
        } catch (error) {
          reject(error);
          return;
        }
        if (outcome === "error") reject(cause);
        else resolve(outcome);
      };
      const cancel = () => finish("error", abortError());
      const invalidate = (old?: Bot) => {
        if (!old || old === bot) cancel();
      };
      const current = () =>
        !signal.aborted &&
        !this.reconnectGate &&
        this.connection.isCurrentSession(session) &&
        bot.inventory === inventory &&
        bot._client === client &&
        this.evidenceClients.get(bot) === epoch &&
        this.connection.currentWorldIdentity() === world;
      const check = (timeout = false) => {
        queued = false;
        if (done) return;
        try {
          if (!current()) return cancel();
          if (timeout) return finish("timer");
          let total = 0;
          for (const item of inventory.items()) {
            if (item.name.replace(/^minecraft:/u, "") !== target) continue;
            if (!Number.isSafeInteger(item.count) || item.count <= 0)
              throw new Error("invalid placement inventory count");
            total += item.count;
          }
          if (!current()) return cancel();
          if (total < before) finish("hint");
        } catch (error) {
          finish("error", error);
        }
      };
      const changed = (
        _slot: number,
        old: { name: string } | null,
        next: { name: string } | null,
      ) => {
        if (done || queued) return;
        try {
          if (![old, next].some((item) => item?.name.replace(/^minecraft:/u, "") === target))
            return;
          // A move or window sync can update multiple slots in one synchronous batch.
          queued = true;
          queueMicrotask(check);
        } catch (error) {
          finish("error", error);
        }
      };
      try {
        timer = setTimeout(() => check(true), 60);
        inventory.on("updateSlot", changed);
        this.placementInvalidators.add(invalidate);
        signal.addEventListener("abort", cancel, { once: true });
        check(); // Subscribe first, then catch a debit already visible after the last snapshot.
      } catch (error) {
        finish("error", error);
      }
    });
  }

  async placeBlock(
    position: Vec3,
    blockName: string,
    signal: AbortSignal,
    placement?: "house",
  ): Promise<void> {
    this.assertNotAborted(signal);
    this.assertSafeAction({ kind: "place_block", position, blockName });
    const session = this.requireSession();
    const bot = session.bot;
    this.requireBlock(bot, blockName);
    const item = this.requireItem(bot, blockName);
    const house = placement === "house" && blockName === "oak_planks" && bot.version === "1.21.5";
    const held = house
      ? housePlanks(bot, item.id)
      : bot.inventory.items().find((candidate) => candidate.name === item.name);
    if (!held) throw new Error(`missing ${blockName} in inventory`);
    placementSupport(bot, position);
    await this.abortable(signal, session, "fence", async () => {
      await bot.equip(held, "hand");
      this.assertActive(session, signal);
      if (house && (!bot.heldItem || housePlanks(bot, item.id) !== bot.heldItem))
        throw new Error(HOUSE_INVENTORY_CHANGED);
      const { reference, face } = placementSupport(bot, position);
      try {
        await bot.placeBlock(reference, face);
      } catch (cause) {
        this.assertActive(session, signal);
        const error = asError(cause);
        const target = minecraftVec3(position);
        if (!isMissedPlacementUpdate(error, target)) throw error;
        // Mineflayer gives up waiting for the blockUpdate event after 5s even
        // when the server has accepted the placement or the local world simply
        // catches up later. Re-read the world for a short grace period and only
        // treat the placement as done when the expected block is there.
        // Both halves of a bed keep the bed's block name (only `part` differs),
        // so the target check covers either half without accepting a bed that
        // landed only next to the requested cell.
        if (!(await this.waitForPlacedBlock(bot, target, blockName, signal, session))) {
          throw new Error(
            `${error.message}; placement was not confirmed in the world within ${PLACEMENT_CONFIRM_TIMEOUT_MS}ms: ${describeUnconfirmedPlacement(bot, target, blockName)}`,
          );
        }
      }
    });
  }

  private async waitForPlacedBlock(
    bot: Bot,
    target: PrismarineVec3,
    blockName: string,
    signal: AbortSignal,
    session: MineflayerSession,
  ): Promise<boolean> {
    const remainingPolls = Math.ceil(
      PLACEMENT_CONFIRM_TIMEOUT_MS / PLACEMENT_CONFIRM_POLL_INTERVAL_MS,
    );
    for (let poll = 0; ; poll += 1) {
      this.assertActive(session, signal);
      if (bot.blockAt(target)?.name === blockName) return true;
      if (poll >= remainingPolls) return false;
      await this.wait(PLACEMENT_CONFIRM_POLL_INTERVAL_MS, signal);
    }
  }

  async craftItem(
    itemName: string,
    count: number,
    signal: AbortSignal,
    mode?: "timber",
  ): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const item = this.requireItem(bot, itemName);
    let craftingTable: MinecraftBlock | null = null;
    let recipe = bot.recipesFor(item.id, null, count, null)[0];
    if (!recipe) {
      craftingTable = bot.findBlock({
        matching: this.requireBlock(bot, "crafting_table").id,
        maxDistance: 4,
      });
      if (craftingTable) recipe = bot.recipesFor(item.id, null, count, craftingTable)[0];
    }
    if (!recipe) throw new Error(`no craftable recipe for ${itemName}`);
    const craftCount = Math.ceil(count / recipe.result.count);
    if (mode === "timber" && itemName === "oak_planks") {
      if (
        craftingTable ||
        recipe.result.count !== 4 ||
        !Number.isSafeInteger(count) ||
        count < 4 ||
        count > 64 ||
        count % 4 !== 0
      )
        throw Error("OAK_RECIPE_MISMATCH");
      return this.abortable(signal, session, "fence", async () => {
        // A batch is exactly one ordinary 2x2 conversion per input log.
        // Keep its output together. Never put a result on a 61–63 plank stack.
        // The trusted server seal still verifies the complete requested increase.
        const inv = bot.inventory;
        const active = () => {
          this.assertActive(session, signal);
          if (
            bot.currentWindow ||
            bot.inventory !== inv ||
            inv.id !== 0 ||
            inv.inventoryStart !== 9 ||
            inv.inventoryEnd !== 45
          )
            throw Error("OAK_WINDOW_CHANGED");
        };
        const click = async (slot: number, button: 0 | 1) => {
          active();
          await bot.clickWindow(slot, button, 0);
          active();
        };
        const total = (id: string) =>
          inv.items().reduce((n, i) => n + (i.name === id ? i.count : 0), 0);
        const held = (name: string, n: number) =>
          n === 0
            ? !inv.selectedItem
            : inv.selectedItem?.name === name && inv.selectedItem.count === n;
        const at = (slot: number, name: string, n: number) =>
          n === 0
            ? !inv.slots[slot]
            : inv.slots[slot]?.name === name && inv.slots[slot]?.count === n;
        const clean = () => !inv.selectedItem && !inv.slots.slice(0, 5).some(Boolean);
        for (let i = 0; i < craftCount; i++) {
          active();
          const logs = total("oak_log"),
            planks = total(itemName);
          const input = inv.items().find((t) => t.name === "oak_log");
          const output = inv
            .items()
            .find((t) => t.name === itemName && t.stackSize === 64 && t.count <= 60);
          const target = output?.slot ?? inv.firstEmptyInventorySlot();
          if (
            !input ||
            logs < craftCount - i ||
            !clean() ||
            target === null ||
            target < 9 ||
            target >= 45
          )
            throw Error("OAK_SLOT_UNAVAILABLE");
          const n = input.count,
            src = input.slot,
            base = output?.count ?? 0;
          await click(src, 0);
          if (!held("oak_log", n) || inv.slots[src]) throw Error("OAK_INGREDIENT_CHANGED");
          // Mineflayer already awaits the authoritative output update on input clicks.
          await click(1, 1);
          if (!at(0, itemName, 4) || !at(1, "oak_log", 1) || !held("oak_log", n - 1))
            throw Error("OAK_RECIPE_OUTPUT_CHANGED");
          if (n > 1) await click(src, 0);
          if (
            inv.selectedItem ||
            !at(src, "oak_log", n - 1) ||
            !at(target, itemName, base) ||
            !at(0, itemName, 4)
          )
            throw Error("OAK_TARGET_CHANGED");
          await click(0, 0);
          if (!held(itemName, 4) || !at(target, itemName, base)) throw Error("OAK_CURSOR_CHANGED");
          await click(target, 0);
          // Wait for vanilla to clear consumed input. No speculative local
          // slot writes and no retry if the cursor or totals fail to clear.
          for (let tries = 0; tries < 20; tries++) {
            if (
              clean() &&
              at(target, itemName, base + 4) &&
              total("oak_log") === logs - 1 &&
              total(itemName) === planks + 4
            )
              break;
            await this.wait(50, signal);
          }
          active();
          if (
            !clean() ||
            !at(target, itemName, base + 4) ||
            total("oak_log") !== logs - 1 ||
            total(itemName) !== planks + 4
          )
            throw Error("OAK_INVENTORY_UNCONFIRMED");
        }
      });
    }
    await this.abortable(signal, session, "fence", () =>
      bot.craft(recipe, craftCount, craftingTable ?? undefined),
    );
  }

  async smeltItem(itemName: string, count: number, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    await this.createSmeltingOperation(itemName, count)(signal, Infinity);
  }

  createSmeltingOperation(itemName: string, count: number): SmeltingOperation {
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error("smelt count must be positive");
    const session = this.requireSession();
    const bot = session.bot;
    const item = this.requireItem(bot, itemName);
    const furnace = bot.findBlock({
      matching: this.requireBlock(bot, "furnace").id,
      maxDistance: 16,
    });
    if (!furnace) throw new Error("no nearby furnace");
    const position = minecraftVec3(furnace.position);
    const dimension = bot.game.dimension;
    const world = bot.world;
    const waitTicks = smeltWaitTicks(count);
    let tick = 0;
    let previous: { name: string; count: number } | undefined;
    let loaded = 0;
    let chosenFuel = "none";
    let missingFuelOutput = 0;
    let originalFuel = "none";
    let available = true;
    return async (signal, pauseAt) => {
      if (!available) throw new Error("smelting operation is no longer available");
      available = false;
      this.assertActive(session, signal);
      if (bot.world !== world || bot.game.dimension !== dimension)
        throw new Error("smelting world changed");
      // Resume only the original furnace. A nearby replacement cannot inherit
      // this load, and subsequent evidence windows must never add input or fuel.
      const block = previous ? bot.blockAt(position, false) : furnace;
      if (
        !block ||
        (previous && (block.name !== "furnace" || distanceSquared(block.position, position) !== 0))
      )
        throw new Error("smelting furnace changed");
      let pending = false;
      let window: Furnace | undefined;
      let closed = false;
      const closeWindow = () => {
        if (!window || closed) return;
        closed = true;
        window.close();
      };
      await this.abortable(
        signal,
        session,
        "fence",
        async () => {
          window = await bot.openFurnace(block);
          try {
            this.assertActive(session, signal);
            if (bot.world !== world || bot.game.dimension !== dimension)
              throw new Error("smelting world changed");
            const existingInput = window.inputItem();
            const existingOutput = window.outputItem();
            const existingFuel = window.fuelItem();
            if (existingInput && existingInput.name !== itemName) {
              throw new Error("furnace input is incompatible");
            }
            const representedOutput = existingOutput?.count ?? 0;
            const representedInput = existingInput?.count ?? 0;
            if (previous) {
              if (
                existingOutput?.name !== previous.name ||
                representedOutput < previous.count ||
                representedOutput + representedInput !== loaded
              )
                throw new Error("smelting load changed between evidence windows");
            } else {
              if (existingOutput && !existingInput) {
                throw new Error("furnace output compatibility cannot be verified");
              }
              if (existingOutput && existingInput?.name !== itemName) {
                throw new Error("furnace output is incompatible");
              }
              if (existingOutput && existingOutput.count >= count) {
                await window.takeOutput();
                return;
              }
              const missingInputCount = Math.max(0, count - representedOutput - representedInput);
              loaded = representedOutput + representedInput + missingInputCount;
              originalFuel = existingFuel?.name ?? "none";
              if (missingInputCount > 0) {
                const input = bot.inventory
                  .items()
                  .find(
                    (candidate) =>
                      candidate.name === item.name && candidate.count >= missingInputCount,
                  );
                if (!input) {
                  throw new Error(
                    `missing ${itemName} in inventory (furnace input=${existingInput?.name ?? "none"}x${existingInput?.count ?? 0}, ` +
                      `output=${existingOutput?.name ?? "none"}x${existingOutput?.count ?? 0}, fuel=${existingFuel?.name ?? "none"}x${existingFuel?.count ?? 0})`,
                  );
                }
                await window.putInput(input.type, null, missingInputCount);
                this.assertActive(session, signal);
              }
              const existingFuelCapacity = existingFuel
                ? fuelOutputCapacity(existingFuel.name) * existingFuel.count
                : 0;
              if (existingFuel && existingFuelCapacity === 0) {
                throw new Error("furnace fuel is incompatible");
              }
              missingFuelOutput = Math.max(0, count - representedOutput - existingFuelCapacity);
              if (missingFuelOutput > 0) {
                const fuel = this.findFuel(bot, missingFuelOutput);
                chosenFuel = `${fuel.name}x${fuel.count}`;
                await window.putFuel(fuel.type, null, fuel.count);
                this.assertActive(session, signal);
              }
            }
            for (; tick < waitTicks; tick += 1) {
              const output = window.outputItem();
              if (output && existingOutput && output.name !== existingOutput.name)
                throw new Error("smelting output changed");
              if (output && output.count >= count) {
                await window.takeOutput();
                return;
              }
              if (Date.now() >= pauseAt) {
                // A stalled furnace must fail in this window, never spin through
                // repeated begin/open/close/seal cycles without making progress.
                if (!output || output.count <= representedOutput)
                  throw new Error("smelting made no progress during evidence window");
                const input = window.inputItem();
                if (
                  (input && input.name !== itemName) ||
                  output.count + (input?.count ?? 0) !== loaded
                )
                  throw new Error("smelting load changed before closing furnace");
                previous = { name: output.name, count: output.count };
                pending = true;
                return;
              }
              await bot.waitForTicks(1);
              this.assertActive(session, signal);
            }
            const finalInput = window.inputItem();
            const finalFuel = window.fuelItem();
            const finalOutput = window.outputItem();
            const finalProgress = window.progress;
            throw new Error(
              `smelting timed out after ${waitTicks} ticks (want=${count}, input=${finalInput?.name ?? "none"}x${finalInput?.count ?? 0}, ` +
                `fuel=${finalFuel?.name ?? "none"}x${finalFuel?.count ?? 0}, output=${finalOutput?.name ?? "none"}x${finalOutput?.count ?? 0}, ` +
                `progress=${typeof finalProgress === "number" && Number.isFinite(finalProgress) ? finalProgress : "unknown"}, ` +
                `put=${chosenFuel}, missingFuelOutput=${missingFuelOutput}, existingFuel=${originalFuel})`,
            );
          } finally {
            closeWindow();
          }
        },
        closeWindow,
      );
      available = pending;
      return pending ? "pending" : "complete";
    };
  }

  watchLogDrop(block: Vec3, name: string) {
    const session = this.requireSession();
    const { bot } = session;
    const world = bot.world;
    const dimension = bot.game.dimension;
    const current = () =>
      !closed &&
      !this.reconnectGate &&
      this.connection.isCurrentSession(session) &&
      bot.world === world &&
      bot.game.dimension === dimension;
    let closed = false;
    let suspended = false;
    let removedAt: number | undefined;
    let birth: { item: Bot["entity"]; at: number } | undefined;
    let ambiguous = false;
    let collected = false;
    const previous = new Set(Object.keys(bot.entities));
    const alone = () =>
      !Object.values(bot.entities).some(
        (other) =>
          other !== bot.entity &&
          other.type === "player" &&
          other.isValid &&
          (!other.position || distanceSquared(other.position, block) <= 5 ** 2),
      );
    const spawn = (item: Bot["entity"]) => {
      if (
        !current() ||
        !isDroppedItem(item) ||
        !Number.isSafeInteger(item.id) ||
        !item.position ||
        !sameCell(floorCell(item.position), block)
      )
        return;
      // Keep the actual entity instance from its birth packet. Its stack
      // metadata may arrive later. Any second candidate invalidates this cut.
      if (birth || previous.has(String(item.id)) || !alone()) ambiguous = true;
      else birth = { item, at: performance.now() };
    };
    const verified = (id: number) => {
      if (
        !current() ||
        ambiguous ||
        !birth ||
        birth.item.id !== id ||
        removedAt === undefined ||
        Math.abs(birth.at - removedAt) > 400
      )
        return false;
      const { item } = birth;
      if (bot.entities[id] !== item || !item.isValid || !isDroppedItem(item) || !alone())
        return false;
      try {
        const stack = item.getDroppedItem();
        return !!stack && stack.name === name && stack.count === 1 && isPlainStack(stack);
      } catch {
        return false;
      }
    };
    // A decaying leaf can drop a stick while the bench is being broken.
    // Keep its receipt separate. It cannot become a cut witness or a target.
    let stickId: number | undefined;
    let stickConflict = false;
    const collect = (who: Bot["entity"], item: Bot["entity"]) => {
      if (birth?.item !== item) {
        if (name !== "crafting_table" || who !== bot.entity || !current() || !isDroppedItem(item))
          return;
        try {
          const stack = item.getDroppedItem();
          if (stack?.name !== "stick") return;
          if (
            stickId !== undefined ||
            !Number.isSafeInteger(item.id) ||
            item.id <= 0 ||
            previous.has(String(item.id)) ||
            bot.entities[item.id] !== item ||
            !item.isValid ||
            !item.position ||
            !(distanceSquared(item.position, bot.entity.position) <= 9) ||
            !alone() ||
            stack.count !== 1 ||
            !isPlainStack(stack)
          ) {
            stickConflict = true;
          } else stickId = item.id;
        } catch {
          stickConflict = true;
        }
        return;
      }
      if (who === bot.entity && verified(item.id)) collected = true;
      else ambiguous = true;
    };
    const detach = () => {
      bot.removeListener("entitySpawn", spawn);
      bot.removeListener("playerCollect", collect);
    };
    bot.on("entitySpawn", spawn);
    bot.on("playerCollect", collect);
    return {
      suspend() {
        if (suspended || collected || !birth || !verified(birth.item.id)) return false;
        detach();
        suspended = true;
        return true;
      },
      resume() {
        if (!suspended || collected || !birth || !verified(birth.item.id)) return false;
        suspended = false;
        bot.on("entitySpawn", spawn);
        bot.on("playerCollect", collect);
        return true;
      },
      removed() {
        removedAt ??= performance.now();
      },
      matches: (id: number) => !collected && verified(id),
      collected: (id: number) => current() && !ambiguous && collected && birth?.item.id === id,
      collectedId: () => (current() && !ambiguous && collected ? birth?.item.id : undefined),
      incidentalStickId: () => {
        if (!current() || name !== "crafting_table") return undefined;
        if (stickConflict || (stickId !== undefined && stickId === birth?.item.id)) return null;
        return stickId;
      },
      liveDrop: () =>
        !collected && birth && verified(birth.item.id)
          ? { id: birth.item.id, position: toVec3(birth.item.position) }
          : undefined,
      dispose() {
        closed = true;
        detach();
      },
    };
  }

  currentDroppedLogs(name: string): Array<{ id: number; position: Vec3 }> {
    if (!/^[a-z_]{1,32}_log$/u.test(name)) return [];
    const bot = this.requireBot();
    const result: Array<{ id: number; position: Vec3 }> = [];
    for (const entity of Object.values(bot.entities)) {
      if (
        !entity ||
        !entity.isValid ||
        !isDroppedItem(entity) ||
        !Number.isSafeInteger(entity.id) ||
        bot.entities[entity.id] !== entity ||
        !entity.position ||
        !(distanceSquared(bot.entity.position, entity.position) <= 8 ** 2)
      )
        continue;
      try {
        const stack = entity.getDroppedItem();
        if (!stack || stack.name !== name || !Number.isSafeInteger(stack.count) || stack.count < 1)
          continue;
        const { x, y, z } = entity.position;
        result.push({ id: entity.id, position: { x, y, z } });
      } catch {
        // A spawn packet can precede the item metadata. Do not infer its type.
      }
    }
    return result;
  }

  async collectDropped(entityId: number, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    if (!this.droppedItemEntityIds.has(entityId)) {
      throw new Error("dropped entity ID was not authorized by the latest snapshot");
    }
    const entity = bot.entities[String(entityId)];
    if (!entity || !isDroppedItem(entity)) throw new Error("dropped item is no longer available");
    const destination = { ...entity.position };
    await this.gotoWithArrival(
      session,
      signal,
      new goals.GoalNear(destination.x, destination.y, destination.z, 1),
      () => hasReachedNavigationTarget(bot.entity, destination, 1),
    );
  }

  async equipItem(
    itemName: string,
    destination: "hand" | "head" | "torso" | "legs" | "feet",
    signal: AbortSignal,
    mode?: "timber",
  ): Promise<void> {
    this.assertNotAborted(signal);
    this.assertSafeAction({ kind: "equip_item", itemName, destination });
    const session = this.requireSession();
    const bot = session.bot;
    const item = this.requireItem(bot, itemName);
    const choices = bot.inventory.items().filter((candidate) => candidate.name === item.name);
    if (mode === "timber" && item.name === "wooden_axe" && destination === "hand") {
      // Placing a door switches hands. Prefer the partially worn axe we just
      // put away so the next break frees a slot and leaves spares untouched.
      this.woodenAxeUses();
      choices.sort((a, b) => b.durabilityUsed - a.durabilityUsed);
    }
    const held = choices[0];
    if (!held) throw new Error(`missing ${itemName} in inventory`);
    await this.abortable(signal, session, "fence", () => bot.equip(held, destination));
  }

  visibleHostile(entityId: number): boolean {
    const bot = this.requireBot();
    const mob = this.authorizedHostileEntities.get(entityId);
    return (
      !!mob &&
      bot.entities[String(entityId)] === mob &&
      isHostile(mob) &&
      hasClearLineOfSight(bot, mob.position, Number.isFinite(mob.height) ? mob.height / 2 : 0.9)
    );
  }

  async attackHostile(entityId: number, signal: AbortSignal, guard?: () => boolean): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    if (!this.hostileEntityIds.has(entityId)) {
      throw new Error("hostile entity ID was not authorized by the latest snapshot");
    }
    const entity = this.authorizedHostileEntities.get(entityId);
    if (bot.entities[String(entityId)] !== entity || !entity || !isHostile(entity)) {
      throw new Error("hostile is no longer available");
    }
    await this.attackUntilEntityDead(
      signal,
      session,
      entity,
      "hostile disappeared without confirmed death",
      "hostile survived attack limit",
      () => {
        if (!isHostile(entity)) throw new Error("hostile is no longer available");
        if (guard) {
          if (!guard() || bot.health <= 8 || !this.visibleHostile(entityId))
            throw new Error("escort guard lost contact");
          return distanceSquared(bot.entity.position, entity.position) <= 2.95 ** 2;
        }
      },
    );
  }

  async approachFoodFish(entityId: number, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    if (!this.foodFishEntityIds.has(entityId)) {
      throw new Error("food fish entity ID was not authorized by the latest snapshot");
    }
    const entity = this.authorizedFoodFishEntities.get(entityId);
    if (bot.entities[String(entityId)] !== entity || !entity || !isCookableFoodFish(entity)) {
      throw new Error("food fish is no longer available");
    }
    if (!isFoodFishVisible(bot, entity)) {
      throw new Error("food fish is no longer visible");
    }
    const standing = findDryFoodFishStandingPosition(bot, entity.position);
    if (!standing || !hasClearLineOfSight(bot, standing.entity, 1.62)) {
      throw new Error("food fish has no dry supported position within reach");
    }
    const previousMovements = bot.pathfinder.movements;
    const safeMovements = dryWalkingMovements(bot);
    bot.pathfinder.setMovements(safeMovements);
    try {
      await this.gotoWithArrival(
        session,
        signal,
        new goals.GoalBlock(standing.block.x, standing.block.y, standing.block.z),
        () => hasReachedNavigationTarget(bot.entity, standing.block, 0),
      );
    } finally {
      bot.pathfinder.setMovements(previousMovements);
    }
    this.assertActive(session, signal);
    if (bot.entities[String(entityId)] !== entity || !isCookableFoodFish(entity)) {
      throw new Error("food fish is no longer available");
    }
    for (let attempt = 0; ; attempt += 1) {
      this.assertActive(session, signal);
      if (bot.entities[String(entityId)] !== entity || !isCookableFoodFish(entity)) {
        throw new Error("food fish is no longer available");
      }
      if (!isFoodFishVisible(bot, entity)) {
        throw new Error("food fish is no longer visible");
      }
      if (distanceSquared(bot.entity.position, entity.position) <= FOOD_FISH_ATTACK_REACH ** 2) {
        return;
      }
      if (attempt >= FOOD_FISH_DRY_WAIT_ATTEMPTS) {
        throw new Error("food fish is out of reach after approach");
      }
      await this.waitForHostileTick(signal, session);
    }
  }

  async attackFoodFish(entityId: number, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    if (!this.foodFishEntityIds.has(entityId)) {
      throw new Error("food fish entity ID was not authorized by the latest snapshot");
    }
    const entity = this.authorizedFoodFishEntities.get(entityId);
    if (bot.entities[String(entityId)] !== entity || !entity || !isCookableFoodFish(entity)) {
      throw new Error("food fish is no longer available");
    }
    await this.attackUntilEntityDead(
      signal,
      session,
      entity,
      "food fish disappeared without confirmed death",
      "food fish survived attack limit",
      () => {
        if (!isCookableFoodFish(entity)) throw new Error("food fish is no longer available");
        if (!isFoodFishVisible(bot, entity)) {
          throw new Error("food fish is no longer visible");
        }
        if (distanceSquared(bot.entity.position, entity.position) > FOOD_FISH_ATTACK_REACH ** 2) {
          throw new Error("food fish is out of reach");
        }
      },
    );
  }

  async wait(milliseconds: number, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    if (this.reconnectGate) throw new Error("Minecraft bot is not connected");
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      let settled = false;
      let stop: () => void;
      let unregister: () => void = () => undefined;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        unregister();
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => done(abortError());
      stop = () => onAbort();
      timer = setTimeout(done, Math.max(0, milliseconds));
      unregister = this.connection.registerActiveOperation(stop);
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  async fish(signal: AbortSignal): Promise<InventoryDelta> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    if (bot.heldItem?.name !== "fishing_rod") {
      const fishingRod = bot.inventory.items().find((item) => item.name === "fishing_rod");
      if (!fishingRod) throw new Error("missing fishing_rod in inventory");
      throw new Error("fishing rod is not equipped");
    }
    const { aim, landing } = fishingTarget(bot, this.requireBlock(bot, "water").id);
    await this.abortable(signal, session, "fence", () => bot.lookAt(aim, true));
    this.assertActive(session, signal);
    const before = inventoryCounts(bot);
    const existingDropIds = new Set<number>();
    rememberFishingDrops(bot, existingDropIds);
    return await this.abortableItemUse(
      signal,
      session,
      async () => {
        try {
          await this.castAndReel(session, signal);
        } catch (error) {
          // Mineflayer has no timeout of its own: a "Fishing cancelled" error
          // means the server removed the bobber entity (entity_destroy), most
          // often because it sat on ground and vanilla despawned it after 60 s.
          if (error instanceof Error && error.message === "Fishing cancelled") {
            throw new Error(FISH_BOBBER_DESTROYED_MESSAGE, { cause: error });
          }
          throw error;
        }
        // Mineflayer resolves when it sends the reel request. Exclude items
        // that appeared during the wait for a bite, before the server replies.
        this.assertActive(session, signal);
        rememberFishingDrops(bot, existingDropIds);
        return await this.waitForFishingCatch(
          bot,
          before,
          existingDropIds,
          landing,
          signal,
          session,
        );
      },
      () => {
        // A rod is toggled, not held. The 1.21.5 cast handler owns any reel.
        if (!bot.supportFeature("updatedParticlesPacket")) bot.deactivateItem();
      },
    );
  }

  private castAndReel(session: MineflayerSession, signal: AbortSignal): Promise<void> {
    const { bot } = session;
    // Mineflayer's permanent particle listener predates the action and cannot
    // own the reel write. Bind the 1.21.5 bite detector to this cast instead.
    if (!bot.supportFeature("updatedParticlesPacket")) return bot.fish();
    const bobberType = bot.registry.entitiesByName.fishing_bobber?.id;
    if (bobberType === undefined) throw new Error("unsupported fishing bobber");
    const client = bot._client;
    const movement = [
      "rel_entity_move",
      "entity_move_look",
      "entity_look",
      "sync_entity_position",
    ] as const;
    return new Promise<void>((resolve, reject) => {
      let bobber: Bot["entity"] | undefined;
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        unregister();
        signal.removeEventListener("abort", abort);
        for (const [event, handler] of [
          ["spawn_entity", spawned],
          ["world_particles", particles],
          ["entity_destroy", destroyed],
          ...movement.map((event) => [event, grounded] as const),
        ] as const) {
          try {
            client.removeListener(event, handler);
          } catch (cause) {
            // A retained listener stays inert after settlement.
            error ??= asError(cause);
          }
        }
        if (error) reject(error);
        else resolve();
      };
      const evidence = this.evidenceClients.get(bot);
      const owner = bot.entity;
      const toggleRod = () => {
        bot.activateItem();
        // This SDK sets the continuous-use flag for every activation. A rod
        // toggles instantly and never receives a release-use acknowledgement.
        if (bot.entity === owner && bot.heldItem?.name === "fishing_rod") bot.usingHeldItem = false;
      };
      const cancelCast = this.operationWriters
        .get(bot)
        ?.captureFishingReel(
          () =>
            signal.aborted &&
            !settled &&
            !!bobber &&
            bot.entities[bobber.id] === bobber &&
            bot.entity === owner &&
            bot.heldItem?.name === "fishing_rod" &&
            evidence?.isCurrentSession() === true &&
            !this.reconnectGate,
          toggleRod,
        );
      const abort = () => {
        try {
          cancelCast?.();
          finish(abortError());
        } catch (error) {
          finish(asError(error));
        }
      };
      const unregister = this.connection.registerActiveOperation(abort);
      const spawned = (packet: { type: number; objectData: number; entityId: number }) => {
        if (
          !settled &&
          !bobber &&
          packet.type === bobberType &&
          packet.objectData === bot.entity.id
        )
          bobber = bot.entities[packet.entityId];
      };
      const destroyed = (packet: { entityIds: number[] }) => {
        if (!settled && bobber && packet.entityIds.includes(bobber.id))
          finish(new Error("Fishing cancelled"));
      };
      const useRod = () => {
        this.assertActive(session, signal);
        if (bot.heldItem?.name !== "fishing_rod") throw new Error("fishing rod is not equipped");
        toggleRod();
      };
      const reel = (error?: Error) => {
        bobber = undefined;
        try {
          useRod();
          finish(error);
        } catch (cause) {
          finish(asError(cause));
        }
      };
      const grounded = (packet: { entityId: number; onGround: boolean }) => {
        if (settled || !bobber || packet.entityId !== bobber.id || packet.onGround !== true) return;
        if (bot.entities[bobber.id] !== bobber) return finish(new Error("Fishing cancelled"));
        reel(
          new Error(
            "fishing bobber landed on dry ground. Fishing rod equipped. Reel requested. Do not repeat here.",
          ),
        );
      };
      const particles = (packet: {
        particle: { type: string };
        amount: number;
        x: number;
        z: number;
      }) => {
        if (
          settled ||
          !bobber ||
          packet.amount !== 6 ||
          (packet.particle?.type !== "fishing" && packet.particle?.type !== "bubble")
        )
          return;
        if (bot.entities[bobber.id] !== bobber) return finish(new Error("Fishing cancelled"));
        const { x, z } = bobber.position;
        if (!(Math.hypot(packet.x - x, packet.z - z) <= 1.23)) return;
        reel();
      };
      try {
        client.on("spawn_entity", spawned);
        client.on("world_particles", particles);
        client.on("entity_destroy", destroyed);
        for (const event of movement) client.on(event, grounded);
        signal.addEventListener("abort", abort, { once: true });
        useRod();
      } catch (error) {
        finish(asError(error));
      }
    });
  }

  private async waitForFishingCatch(
    bot: Bot,
    before: ReadonlyMap<string, number>,
    existingDropIds: ReadonlySet<number>,
    target: PrismarineVec3,
    signal: AbortSignal,
    session: MineflayerSession,
  ): Promise<InventoryDelta> {
    this.assertActive(session, signal);
    const fishingDelta = (): InventoryDelta => {
      const { added, removed } = inventoryDelta(before, inventoryCounts(bot));
      return {
        added: added.filter((item) => FISHING_LOOT.has(item.name)),
        removed,
      };
    };
    const immediate = fishingDelta();
    if (immediate.added.length > 0) return immediate;
    return await new Promise<InventoryDelta>((resolve, reject) => {
      let settled = false;
      let remainingPolls = Math.ceil(FISH_CATCH_CONFIRM_TIMEOUT_MS / FISH_CATCH_POLL_INTERVAL_MS);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unregister: () => void = () => undefined;
      const finish = (result: { delta: InventoryDelta } | { error: Error }) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        signal.removeEventListener("abort", onAbort);
        bot.removeListener("playerCollect", onCollect);
        unregister();
        if ("error" in result) reject(result.error);
        else resolve(result.delta);
      };
      const detectCatch = () => {
        const delta = fishingDelta();
        if (delta.added.length > 0) {
          finish({ delta });
          return true;
        }
        // The caught item may land at the bobber instead of reaching the bot.
        // Accept a freshly spawned dropped-item entity: the next snapshot then
        // offers it to the planner for a collect_dropped action.
        if (hasFishingDrop(bot, existingDropIds, target)) {
          finish({ delta });
          return true;
        }
        return false;
      };
      const onAbort = () => finish({ error: abortError() });
      const onCollect = (collector: unknown) => {
        if (collector !== bot.entity) return;
        try {
          this.assertActive(session, signal);
        } catch (error) {
          finish({ error: asError(error) });
          return;
        }
        // The slot update may arrive after the collect packet. Recheck now and
        // leave the next poll armed for a late inventory sync.
        detectCatch();
      };
      const schedulePoll = () => {
        timer = setTimeout(() => {
          timer = undefined;
          if (settled) return;
          try {
            this.assertActive(session, signal);
          } catch (error) {
            finish({ error: asError(error) });
            return;
          }
          remainingPolls -= 1;
          if (detectCatch()) return;
          if (remainingPolls <= 0) {
            finish({
              error: new Error(
                `fishing was reeled in but no catch reached the inventory or appeared as a dropped item nearby within ${FISH_CATCH_CONFIRM_TIMEOUT_MS}ms`,
              ),
            });
            return;
          }
          schedulePoll();
        }, FISH_CATCH_POLL_INTERVAL_MS);
        timer.unref?.();
      };

      unregister = this.connection.registerActiveOperation(onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      bot.on("playerCollect", onCollect);
      schedulePoll();
    });
  }

  desktopInventory(): readonly { name: string; count: number }[] {
    const bot = this.requireBot();
    if (bot.currentWindow || bot.inventory.selectedItem) throw new Error("INVENTORY_IN_TRANSIT");
    return bot.inventory.items().map(({ name, count }) => ({ name, count }));
  }

  nearestChest(front = false): Vec3 | null {
    return findNearestContainer(this.requireBot(), "chest", front);
  }

  nearestFurnace(front: boolean): Vec3 | null {
    return findNearestContainer(this.requireBot(), "furnace", front);
  }

  nearestBarrel(front: boolean): Vec3 | null {
    return findNearestContainer(this.requireBot(), "barrel", front);
  }

  async deliveryCount(itemName: string, signal: AbortSignal): Promise<number | null> {
    return (await this.deliveryStock(itemName, signal))?.usable ?? null;
  }
  private async deliveryStock(itemName: string, signal: AbortSignal) {
    const session = this.requireSession();
    const bot = session.bot;
    const view = await this.getResourceReader().inventory(signal);
    this.assertActive(session, signal);
    if (
      !view.complete ||
      bot.currentWindow ||
      bot.inventory.selectedItem ||
      !this.inventoryMirrors.get(bot)?.matchesPlayerSlots(bot.inventory.slots)
    )
      return null;
    const total = quantity(view, itemName);
    let seen = 0,
      usable = 0;
    for (let slot = 9; slot <= 44; slot++) {
      const item = bot.inventory.slots[slot];
      if (!item || item.name !== itemName) continue;
      seen += item.count;
      if (isDeliverableStack(item, itemName, slot, bot.quickBarSlot)) usable += item.count;
    }
    return total === seen ? { total, usable } : null;
  }

  private deliveryContext(
    itemName: string,
    signal: AbortSignal,
    check: () => void,
    expectedStock: number,
  ) {
    const session = this.requireSession();
    const assertCurrent = () => {
      check();
      this.assertActive(session, signal);
    };
    let excluded: number | undefined;
    return {
      bot: session.bot,
      itemName,
      signal,
      assertCurrent,
      refreshCount: async () => {
        assertCurrent();
        const result = await this.deliveryStock(itemName, signal);
        assertCurrent();
        if (!result || (excluded === undefined && result.usable !== expectedStock)) return null;
        // Losing a usable stack to a hotbar change or rename is not evidence of a transfer.
        excluded ??= result.total - result.usable;
        return result.total - result.usable === excluded ? result.usable : null;
      },
    };
  }
  async dropOneForOwner(
    itemName: string,
    ownerUsername: string,
    signal: AbortSignal,
    check: () => void,
    expectedStock: number,
  ) {
    return dropOneForOwner({
      ...this.deliveryContext(itemName, signal, check, expectedStock),
      ownerUsername,
    });
  }
  async depositIntoChest(
    itemName: string,
    count: number,
    position: Vec3,
    signal: AbortSignal,
    check: () => void,
    expectedStock: number,
  ) {
    const session = this.requireSession();
    return depositIntoChest({
      ...this.deliveryContext(itemName, signal, check, expectedStock),
      count,
      position,
      retireWindowSession: () =>
        this.connection.fenceActiveSession(session, "chest window state uncertain"),
    });
  }

  async depositIntoBarrel(
    itemName: string,
    count: number,
    position: Vec3,
    signal: AbortSignal,
    check: () => void,
    expectedStock: number,
  ) {
    const session = this.requireSession();
    return depositIntoBarrel({
      ...this.deliveryContext(itemName, signal, check, expectedStock),
      count,
      position,
      retireWindowSession: () =>
        this.connection.fenceActiveSession(session, "barrel window state uncertain"),
    });
  }

  async depositIntoFurnace(
    itemName: string,
    count: number,
    position: Vec3,
    signal: AbortSignal,
    check: () => void,
    expectedStock: number,
    slot: "input" | "fuel",
  ) {
    const session = this.requireSession();
    return depositIntoFurnace(
      {
        ...this.deliveryContext(itemName, signal, check, expectedStock),
        count,
        position,
        retireWindowSession: () =>
          this.connection.fenceActiveSession(session, "furnace window state uncertain"),
      },
      slot,
    );
  }

  plainInventoryCount(name: string): number | null {
    let count = 0;
    for (const item of this.requireBot().inventory.items()) {
      if (item.name !== name) continue;
      if (!isPlainStack(item)) return null;
      count += item.count;
    }
    return count;
  }

  async consumeItem(itemName: string, signal: AbortSignal, plainOnly = false): Promise<FoodDelta> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    const food = bot.registry.foodsByName[itemName];
    if (!food || !Number.isFinite(food.foodPoints) || food.foodPoints <= 0) {
      throw new Error("item is not edible");
    }
    const item = this.requireItem(bot, itemName);
    const held = bot.inventory.items().find((candidate) => candidate.name === item.name);
    if (!held) throw new Error(`missing ${itemName} in inventory`);
    const countBefore = plainOnly ? this.plainInventoryCount(itemName) : undefined;
    if (plainOnly && (!isPlainStack(held) || !countBefore)) {
      throw new Error("SURVIVAL_STACK_UNVERIFIED");
    }
    const healthBefore = bot.health;
    const foodBefore = bot.food;
    await this.abortableItemUse(
      signal,
      session,
      async () => {
        await bot.equip(held, "hand");
        this.assertActive(session, signal);
        if (
          plainOnly &&
          (!bot.heldItem ||
            bot.heldItem.name !== itemName ||
            !isPlainStack(bot.heldItem) ||
            this.plainInventoryCount(itemName) !== countBefore ||
            !hasMealReserve(this) ||
            bot.food !== foodBefore ||
            !(bot.food <= 10))
        ) {
          throw new Error("SURVIVAL_STACK_CHANGED");
        }
        // Do not add a second timeout to Mineflayer's 2.5s use window.
        const deadline = performance.now() + MEAL_CONFIRM_TIMEOUT_MS;
        await bot.consume();
        if (!countBefore) return;
        // A late equip packet may resolve consume() even before eating ends.
        // Keep cancellation armed while observing both updates. Never retry use.
        for (;;) {
          this.assertActive(session, signal);
          const count = this.plainInventoryCount(itemName);
          const remaining = deadline - performance.now();
          const ateOne = count === countBefore - 1;
          if (ateOne && bot.food > foodBefore && bot.food <= 20 && remaining >= 0) return;
          if (remaining <= 0 || (!ateOne && count !== countBefore)) {
            throw new Error("SURVIVAL_MEAL_UNVERIFIED");
          }
          await this.wait(Math.min(remaining, MEAL_CONFIRM_POLL_INTERVAL_MS), signal);
        }
      },
      () => bot.deactivateItem(),
    );
    const values = [healthBefore, bot.health, foodBefore, bot.food];
    if (values.some((value) => !Number.isFinite(value))) {
      throw new Error("food state is invalid");
    }
    return {
      healthBefore,
      healthAfter: bot.health,
      foodBefore,
      foodAfter: bot.food,
    };
  }

  async sleepInBed(position: Vec3, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    this.assertBedSleepDimension(bot);
    if (this.sleepCancellation || bot.isSleeping) throw new Error("sleep is already active");
    const bed = bot.blockAt(minecraftVec3(position));
    if (!bed || !bot.isABed(bed)) throw new Error("target block is not a bed");
    if (bed.getProperties().occupied === true) throw new Error("bed is occupied");
    if (!bot.canDigBlock(bed)) throw new Error("bed is not reachable");
    const canSleepNow =
      (bot.time.timeOfDay >= 12_541 && bot.time.timeOfDay <= 23_458) ||
      (bot.isRaining && bot.thunderState > 0);
    if (!canSleepNow) throw new Error("sleeping is not allowed now");
    await this.abortableSleep(signal, session, bed);
  }

  cancelSleep(): Promise<void> | undefined {
    return this.sleepCancellation?.();
  }

  async wakeUp(signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    if (!session.bot.isSleeping) return;
    await this.abortableItemUse(
      signal,
      session,
      () => session.bot.wake(),
      () => undefined,
    );
  }

  async tillSoil(position: Vec3, signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    const session = this.requireSession();
    const bot = session.bot;
    assertFarmingReach(bot.entity?.position, position);
    const soilPosition = minecraftVec3(position);
    const soil = bot.blockAt(soilPosition);
    const abovePosition = minecraftVec3({
      x: position.x,
      y: position.y + 1,
      z: position.z,
    });
    let above = bot.blockAt(abovePosition);
    if (!soil || (soil.name !== "dirt" && soil.name !== "grass_block")) {
      throw new Error("target block cannot be tilled");
    }
    const snowLayer = above && SNOW_LAYER_BLOCK_NAMES.has(above.name) ? above : null;
    if (!snowLayer && (!above || !AIR_BLOCK_NAMES.has(above.name))) {
      throw new Error(`space above soil is blocked by ${above?.name ?? "an unknown block"}`);
    }
    const hoe = bot.inventory.items().find((item) => HOE_ITEM_NAMES.has(item.name));
    if (!hoe) throw new Error("missing hoe");
    if (snowLayer) {
      await this.abortable(signal, session, "dig", () => bot.dig(snowLayer));
      above = bot.blockAt(abovePosition);
      if (!above || !AIR_BLOCK_NAMES.has(above.name)) {
        throw new Error(
          `space above soil is still blocked by ${above?.name ?? "an unknown block"}`,
        );
      }
    }
    await this.abortable(signal, session, "fence", async () => {
      await bot.equip(hoe, "hand");
      this.assertActive(session, signal);
      assertFarmingReach(bot.entity?.position, position);
      const currentSoil = bot.blockAt(minecraftVec3(position));
      const currentAbove = bot.blockAt(minecraftVec3({ ...position, y: position.y + 1 }));
      if (
        !currentSoil ||
        (currentSoil.name !== "dirt" && currentSoil.name !== "grass_block") ||
        !currentAbove ||
        !AIR_BLOCK_NAMES.has(currentAbove.name)
      )
        throw new Error("RESOURCE_PLOT_REPLACED");
      await this.activateAndConfirmTilledSoil(position, currentSoil, signal, session);
    });
  }

  async plantCrop(position: Vec3, seedName: "wheat_seeds", signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    if (seedName !== "wheat_seeds") throw new Error("unsupported crop seed");
    const session = this.requireSession();
    const bot = session.bot;
    assertFarmingReach(bot.entity?.position, position);
    const farmland = bot.blockAt(minecraftVec3(position));
    const above = bot.blockAt(minecraftVec3({ x: position.x, y: position.y + 1, z: position.z }));
    if (!farmland || farmland.name !== "farmland") {
      throw new Error("target block is not farmland");
    }
    if (!above || !AIR_BLOCK_NAMES.has(above.name)) {
      throw new Error("space above farmland is blocked");
    }
    // prismarine-block stores block light (torches, lava) in `light` and raw
    // sky light in `skyLight`; `light` alone is 0 on an unlit outdoor field.
    // Vanilla CropBlock#hasSufficientLight checks
    // `level.getRawBrightness(pos, 0) >= 8`, which is max(blockLight, skyLight)
    // with no time-of-day or weather darkening, so open-sky farmland is lit
    // even at night or while snowing/raining, and clearing the snow layer does
    // not change the sky light stored at the air block above the farmland.
    if (
      !Number.isFinite(above.light) ||
      !Number.isFinite(above.skyLight) ||
      Math.max(above.light, above.skyLight) < 8
    ) {
      throw new Error("insufficient light for wheat");
    }
    const seeds = bot.inventory.items().find((item) => item.name === seedName && item.count > 0);
    if (!seeds) throw new Error("missing wheat_seeds in inventory");
    await this.abortable(signal, session, "fence", async () => {
      await bot.equip(seeds, "hand");
    });
    this.assertActive(session, signal);
    assertFarmingReach(bot.entity?.position, position);
    const currentFarmland = bot.blockAt(minecraftVec3(position));
    const currentAbove = bot.blockAt(minecraftVec3({ ...position, y: position.y + 1 }));
    if (
      !currentFarmland ||
      currentFarmland.name !== "farmland" ||
      !currentAbove ||
      !AIR_BLOCK_NAMES.has(currentAbove.name)
    )
      throw new Error("RESOURCE_PLOT_REPLACED");
    if (
      !Number.isFinite(currentAbove.light) ||
      !Number.isFinite(currentAbove.skyLight) ||
      Math.max(currentAbove.light, currentAbove.skyLight) < 8 ||
      !bot.inventory.items().some((item) => item.name === seedName && item.count > 0)
    )
      throw new Error("RESOURCE_PLANT_PREREQUISITE_CHANGED");
    await this.placeAndConfirmWheat(position, currentFarmland, signal, session);
  }

  async harvestCrop(position: Vec3, cropName: "wheat", signal: AbortSignal): Promise<void> {
    this.assertNotAborted(signal);
    if (cropName !== "wheat") throw new Error("unsupported crop");
    const session = this.requireSession();
    const block = session.bot.blockAt(minecraftVec3(position));
    if (!block || block.name !== "wheat") throw new Error("target block is not wheat");
    if (!isMatureWheat(block)) throw new Error("crop is not mature");
    await this.abortable(signal, session, "dig", () => session.bot.dig(block));
  }

  private startIdleFlotation(session: MineflayerSession) {
    const { bot } = session;
    let spawned = true;
    let holding = false;
    const release = () => {
      if (!holding) return;
      holding = false;
      try {
        if (bot.getControlState("jump")) bot.setControlState("jump", false);
      } catch {
        // Control state can disappear during transport teardown.
      }
    };
    const suspend = () => {
      spawned = false;
      release();
    };
    const resume = () => {
      spawned = true;
    };
    const tick = () => {
      if (!spawned || !this.connection.isCurrentSession(session)) return;
      try {
        // Pathfinder resets controls on setGoal and owns them for the entire route.
        if (bot.pathfinder.goal || bot.pathfinder.isMoving()) {
          holding = false;
          return;
        }
        const { entity } = bot;
        if (
          !(bot.health > 0) ||
          bot.isSleeping ||
          entity.vehicle ||
          !("isInWater" in entity) ||
          entity.isInWater !== true
        ) {
          release();
          return;
        }
        if (!bot.getControlState("jump")) holding = false;
        else if (!holding) return;
        // Check chest depth even when standing on the lake floor. Release a bit
        // higher to avoid toggling on every tick as the surface bobs past us.
        const probe = minecraftVec3(entity.position).offset(0, holding ? 0.85 : 1.25, 0);
        const block = bot.blockAt(probe.floored(), false);
        if (!block || !(block.isWaterlogged || WATER_BLOCKS.has(block.name))) {
          release();
        } else if (!holding) {
          bot.setControlState("jump", true);
          holding = true;
        }
      } catch {
        release();
      }
    };
    bot.on("physicsTick", tick);
    bot.on("respawn", suspend);
    bot.on("spawn", resume);
    return {
      release,
      suspend,
      dispose: () => {
        suspend();
        for (const [event, handler] of [
          ["physicsTick", tick],
          ["respawn", suspend],
          ["spawn", resume],
        ] as const) {
          try {
            bot.removeListener(event, handler);
          } catch {
            // A broken observer must not prevent transport or evidence cleanup.
          }
        }
      },
    };
  }

  private closeResourceObservers(includeMirror: boolean): void {
    const reader = this.resourceReader;
    const mirror = this.inventoryMirror;
    const evidence = this.inventoryEvidence;
    this.resourceReader = undefined;
    for (const close of [
      () => reader?.close(),
      () => {
        if (includeMirror) mirror?.close();
      },
      () => {
        if (includeMirror) evidence?.close();
      },
    ]) {
      try {
        close();
      } catch {
        /* Observers cannot suppress world invalidation or transport loss. */
      }
    }
  }

  private publishConnection(session: MineflayerSession) {
    session.bot.pathfinder.setMovements(walkingMovements(session.bot));
    this.flotation?.dispose();
    this.flotation = this.startIdleFlotation(session);
    this.reconnectGate = undefined;
    this.emit({ kind: "connected" });
  }

  private async admitReconnect(session: MineflayerSession) {
    const registration = this.saveReconnect;
    if (!registration || this.reconnectGate !== "waiting") return;
    const attempt = Symbol();
    this.reconnectGate = attempt;
    const current = () =>
      this.reconnectGate === attempt &&
      this.saveReconnect === registration &&
      this.connection.isCurrentSession(session);
    const sameWorld = () =>
      !!registration.world && registration.world === this.connection.currentWorldIdentity();
    try {
      if (!sameWorld()) throw new Error("SAVE_IDENTITY_STALE");
      await registration.handler();
      if (!current()) return;
      if (!sameWorld()) throw new Error("SAVE_IDENTITY_STALE");
      this.publishConnection(session);
    } catch {
      if (current()) this.handleConnectionEvent({ kind: "world_changed" });
    }
  }

  private handleConnectionEvent(event: MineflayerConnectionEvent): void {
    if (this.basicJavaVersion && !this.basicConnected) return;
    switch (event.kind) {
      case "connected": {
        if (this.basicJavaVersion || this.reconnectGate === "blocked") return;
        const session = this.requireTransportSession();
        if (this.reconnectGate) void this.admitReconnect(session);
        else this.publishConnection(session);
        return;
      }
      case "outage":
        if (this.saveReconnect && this.reconnectGate !== "blocked") this.reconnectGate = "waiting";
        this.flotation?.dispose();
        this.closeResourceObservers(true);
        this.clearSnapshotAuthorizations();
        this.clearHostileProximity();
        this.emit({ kind: "disconnected", reason: event.reason });
        return;
      case "bridge_failed":
        this.flotation?.dispose();
        this.closeResourceObservers(true);
        this.clearSnapshotAuthorizations();
        this.clearHostileProximity();
        this.emit(event);
        return;
      case "connection_failed":
        this.flotation?.dispose();
        this.closeResourceObservers(true);
        this.clearSnapshotAuthorizations();
        this.clearHostileProximity();
        this.emit({ kind: "connection_failed", code: event.code });
        return;
      case "world_changed":
        for (const invalidate of [...this.placementInvalidators]) invalidate();
        if (this.saveReconnect) this.reconnectGate = "blocked";
        this.flotation?.suspend();
        this.closeResourceObservers(false);
        for (const invalidate of [...this.sleepWorldInvalidators]) invalidate();
        this.clearSnapshotAuthorizations();
        this.clearHostileProximity();
        this.emit({ kind: "world_changed" });
        return;
      case "death":
        if (this.reconnectGate && this.reconnectGate !== "blocked") this.reconnectGate = "waiting";
        this.flotation?.suspend();
        this.emit(event);
        return;
      case "chat":
      case "owner_online":
      case "owner_offline":
        if (this.reconnectGate) return;
        this.emit(event);
        return;
      case "entity_spawn":
      case "entity_moved":
        if (this.reconnectGate) return;
        this.observeHostile(event.bot, event.entity);
        return;
      case "entity_gone":
        if (this.connection.currentBot() === event.bot) this.forgetHostile(event.entity.id);
        return;
      case "move":
      case "forced_move":
        if (this.reconnectGate) return;
        this.reevaluateKnownHostiles(event.bot);
        return;
      case "spawn_position": {
        if (this.connection.currentBot() !== event.bot) return;
        const position = packetSpawnPosition(event.bot, event.packet);
        if (position) this.worldSpawn = position;
        return;
      }
      case "dimension_registry": {
        if (this.connection.currentBot() !== event.bot) return;
        const bedsWork = packetOverworldBedCapability(event.packet);
        if (bedsWork === undefined) return;
        this.bedWorkingOverworldBots.delete(event.bot);
        if (bedsWork) this.bedWorkingOverworldBots.add(event.bot);
        else {
          // The SDK may still be awaiting lookAt before its bed click. Treat
          // capability loss like a world invalidation and fence captured sleep.
          for (const invalidate of [...this.sleepWorldInvalidators]) invalidate();
        }
        return;
      }
    }
  }

  private emit(event: MinecraftEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private requireBot(): Bot {
    if (this.reconnectGate) throw new Error("Minecraft bot is not connected");
    const bot = this.connection.currentBot();
    if (!bot) throw new Error("Minecraft bot is not connected");
    return bot;
  }

  private requireSession(): MineflayerSession {
    if (this.reconnectGate) throw new Error("Minecraft bot is not connected");
    return this.requireTransportSession();
  }

  private requireTransportSession(): MineflayerSession {
    if (this.reconnectGate === "blocked") throw new Error("Minecraft bot is not connected");
    const session = this.connection.currentSession();
    if (!session) throw new Error("Minecraft bot is not connected");
    return session;
  }

  private requireBlock(bot: Bot, name: string) {
    const block = bot.registry.blocksByName[name];
    if (!block) throw new Error(`unknown block: ${name}`);
    return block;
  }

  private requireItem(bot: Bot, name: string) {
    const item = bot.registry.itemsByName[name];
    if (!item) throw new Error(`unknown item: ${name}`);
    return item;
  }

  private findFuel(bot: Bot, outputCount: number) {
    for (const item of bot.inventory.items()) {
      const capacity = fuelOutputCapacity(item.name);
      if (!capacity) continue;
      const required = Math.ceil(outputCount / capacity);
      if (item.count >= required) return { type: item.type, count: required, name: item.name };
    }
    throw new Error("missing supported fuel for smelting");
  }

  private clearSnapshotAuthorizations(): void {
    this.ownerSighting.endSession();
    this.hostileEntityIds.clear();
    this.authorizedHostileEntities.clear();
    this.droppedItemEntityIds.clear();
    this.foodFishEntityIds.clear();
    this.authorizedFoodFishEntities.clear();
    this.worldSpawn = undefined;
  }

  private clearHostileProximity(): void {
    this.knownHostileEntities.clear();
    this.hostileProximity.clear();
  }

  private observeHostile(bot: Bot, entity: Bot["entity"]): void {
    if (this.connection.currentBot() !== bot) return;
    if (!isHostile(entity)) {
      this.forgetHostile(entity.id);
      return;
    }
    if (!this.knownHostileEntities.has(entity.id)) {
      if (this.knownHostileEntities.size >= MAX_KNOWN_HOSTILES) {
        const farthest = this.farthestKnownHostile(bot);
        if (
          !farthest ||
          distanceSquared(entity.position, bot.entity.position) >= farthest.distanceSquared
        ) {
          return;
        }
        this.forgetHostile(farthest.entityId);
      }
    }
    this.knownHostileEntities.set(entity.id, entity);
    this.updateTrackedHostileProximity(bot, entity);
  }

  private reevaluateKnownHostiles(bot: Bot): void {
    if (this.connection.currentBot() !== bot) return;
    for (const entity of [...this.knownHostileEntities.values()]) {
      if (!isHostile(entity)) {
        this.forgetHostile(entity.id);
        continue;
      }
      this.updateTrackedHostileProximity(bot, entity);
    }
  }

  private updateTrackedHostileProximity(bot: Bot, entity: Bot["entity"]): void {
    const squared = distanceSquared(entity.position, bot.entity.position);
    if (!(squared <= HOSTILE_PROXIMITY_RADIUS_SQUARED)) {
      this.hostileProximity.delete(entity.id);
      return;
    }
    const previous = this.hostileProximity.get(entity.id);
    const zone = squared <= RETREAT_RADIUS ** 2 ? "close" : "nearby";
    if (zone === previous) return;
    this.hostileProximity.set(entity.id, zone);
    // First sightings always interrupt, including a spawn directly within eight blocks.
    // Moving back out of the inner zone only re-arms the next inward crossing.
    if (previous === "close") return;
    this.emit({
      kind: previous === "nearby" ? "hostile_close" : "hostile_nearby",
      entityId: entity.id,
      entityKind: entity.name ?? entity.type,
      position: toVec3(entity.position),
    });
  }

  private farthestKnownHostile(
    bot: Bot,
  ): { entityId: number; distanceSquared: number } | undefined {
    let farthest: { entityId: number; distanceSquared: number } | undefined;
    for (const entity of this.knownHostileEntities.values()) {
      const candidateDistance = distanceSquared(entity.position, bot.entity.position);
      if (!farthest || candidateDistance > farthest.distanceSquared) {
        farthest = { entityId: entity.id, distanceSquared: candidateDistance };
      }
    }
    return farthest;
  }

  private forgetHostile(entityId: number): void {
    this.knownHostileEntities.delete(entityId);
    this.hostileProximity.delete(entityId);
  }

  private assertNotAborted(signal: AbortSignal): void {
    if (signal.aborted) throw abortError();
  }

  private assertActive(session: MineflayerSession, signal: AbortSignal): void {
    this.assertNotAborted(signal);
    if (!this.connection.isCurrentSession(session)) throw abortError();
  }

  private assertBedSleepDimension(bot: Bot): void {
    // Bed activation explodes in the Nether/End. Unknown/custom dimensions
    // are not a safe substitute for the vanilla overworld.
    const dimension: unknown = bot.game?.dimension;
    if (
      (dimension !== "overworld" && dimension !== "minecraft:overworld") ||
      !this.bedWorkingOverworldBots.has(bot)
    ) {
      throw new Error("sleeping is unsafe in this dimension");
    }
  }

  private async placeAndConfirmWheat(
    position: Vec3,
    farmland: MinecraftBlock,
    signal: AbortSignal,
    session: MineflayerSession,
  ): Promise<void> {
    this.assertActive(session, signal);
    const bot = session.bot;
    const plot = { ...position, y: position.y + 1 };
    const youngWheat = (block: MinecraftBlock | null) => {
      if (!block || block.name !== "wheat") return false;
      const age = trustedWheatAge(block.getProperties().age);
      return age !== undefined && age < 7;
    };
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let started = false;
      let interactionComplete = false;
      let wheatObserved = false;
      let fencing = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unregister: () => void = () => undefined;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        bot.removeListener("blockUpdate", onBlockUpdate);
        unregister();
        if (error) reject(error);
        else resolve();
      };
      const completeIfObserved = () => {
        if (settled || !interactionComplete || !wheatObserved) return;
        try {
          this.assertActive(session, signal);
          if (youngWheat(bot.blockAt(minecraftVec3(plot)))) finish();
          else finish(new Error("RESOURCE_PLOT_REPLACED"));
        } catch (error) {
          finish(asError(error));
        }
      };
      const onAbort = () => {
        if (settled || fencing) return;
        if (started && !interactionComplete) {
          fencing = true;
          try {
            this.connection.fenceActiveSession(session, "planting cancelled");
          } catch (error) {
            finish(asError(error));
            return;
          } finally {
            fencing = false;
          }
        }
        finish(abortError());
      };
      const onBlockUpdate = (_old: MinecraftBlock | null, next: MinecraftBlock | null) => {
        if (
          settled ||
          !started ||
          !next ||
          next.position.x !== plot.x ||
          next.position.y !== plot.y ||
          next.position.z !== plot.z
        )
          return;
        try {
          this.assertActive(session, signal);
          if (youngWheat(next) && youngWheat(bot.blockAt(minecraftVec3(plot)))) {
            wheatObserved = true;
            completeIfObserved();
          }
        } catch (error) {
          finish(asError(error));
        }
      };
      try {
        bot.on("blockUpdate", onBlockUpdate);
        unregister = this.connection.registerActiveOperation(onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
        this.assertActive(session, signal);
        started = true;
        timer = setTimeout(() => {
          if (settled) return;
          // SDK placeBlock may still be awaiting lookAt/transport. Do not release a late writer.
          if (!interactionComplete) {
            fencing = true;
            try {
              this.connection.fenceActiveSession(session, "plant confirmation timed out");
            } catch (error) {
              finish(asError(error));
              return;
            } finally {
              fencing = false;
            }
          }
          finish(new Error("RESOURCE_PLANT_NOT_CONFIRMED"));
        }, PLANT_CONFIRMATION_TIMEOUT_MS);
        timer.unref?.();
        Promise.resolve(bot.placeBlock(farmland, new PrismarineVec3(0, 1, 0))).then(
          () => {
            if (settled) return;
            interactionComplete = true;
            completeIfObserved();
          },
          (error: unknown) => finish(asError(error)),
        );
      } catch (error) {
        finish(asError(error));
      }
    });
  }

  private async activateAndConfirmTilledSoil(
    position: Vec3,
    soil: MinecraftBlock,
    signal: AbortSignal,
    session: MineflayerSession,
  ): Promise<void> {
    this.assertActive(session, signal);
    const bot = session.bot;
    const target = minecraftVec3(position);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let interactionComplete = false;
      let farmlandObserved = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let unregister: () => void = () => undefined;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        signal.removeEventListener("abort", onAbort);
        bot.removeListener("blockUpdate", onBlockUpdate);
        unregister();
        if (error) reject(error);
        else resolve();
      };
      const finishForCurrentSession = (error?: Error) => {
        try {
          this.assertActive(session, signal);
          if (!error && bot.blockAt(target)?.name !== "farmland") {
            throw new Error("RESOURCE_PLOT_REPLACED");
          }
          finish(error);
        } catch (sessionError) {
          finish(asError(sessionError));
        }
      };
      const onAbort = () => finish(abortError());
      const onBlockUpdate = (_oldBlock: MinecraftBlock | null, newBlock: MinecraftBlock) => {
        if (
          newBlock.position.x !== position.x ||
          newBlock.position.y !== position.y ||
          newBlock.position.z !== position.z ||
          newBlock.name !== "farmland" ||
          bot.blockAt(target)?.name !== "farmland"
        ) {
          return;
        }
        farmlandObserved = true;
        if (interactionComplete) finishForCurrentSession();
      };

      try {
        bot.on("blockUpdate", onBlockUpdate);
        unregister = this.connection.registerActiveOperation(onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
      } catch (error) {
        finish(asError(error));
        return;
      }

      Promise.resolve()
        .then(async () => {
          this.assertActive(session, signal);
          await bot.activateBlock(soil);
          this.assertActive(session, signal);
          interactionComplete = true;
          farmlandObserved = farmlandObserved || bot.blockAt(target)?.name === "farmland";
          if (farmlandObserved) {
            finishForCurrentSession();
            return;
          }
          // The SDK can miss the event while still updating its local column.
          // Re-read the exact cell under the same cancellation and session fence.
          let remaining = Math.ceil(TILL_CONFIRMATION_TIMEOUT_MS / TILL_CONFIRM_POLL_INTERVAL_MS);
          const poll = () => {
            if (settled) return;
            try {
              this.assertActive(session, signal);
              const current = bot.blockAt(target);
              if (current?.name === "farmland") return finishForCurrentSession();
              if (--remaining <= 0)
                return finishForCurrentSession(
                  new Error(
                    `tilling was not confirmed as farmland within ${TILL_CONFIRMATION_TIMEOUT_MS}ms (current block is ${current?.name ?? "unknown"})`,
                  ),
                );
              timer = setTimeout(poll, TILL_CONFIRM_POLL_INTERVAL_MS);
              timer.unref?.();
            } catch (error) {
              finish(asError(error));
            }
          };
          timer = setTimeout(poll, TILL_CONFIRM_POLL_INTERVAL_MS);
          timer.unref?.();
        })
        .catch((error: unknown) => finish(asError(error)));
    });
  }

  private async attackUntilEntityDead(
    signal: AbortSignal,
    session: MineflayerSession,
    entity: Bot["entity"],
    disappearedReason: string,
    survivedReason: string,
    validateTarget: () => void | boolean,
  ): Promise<void> {
    this.assertActive(session, signal);
    const bot = session.bot;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let unregister: () => void = () => undefined;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        bot.removeListener("entityDead", onEntityDead);
        bot.removeListener("entityGone", onEntityGone);
        unregister();
        if (error) reject(error);
        else resolve();
      };
      const finishForCurrentSession = (error?: Error) => {
        try {
          this.assertActive(session, signal);
          finish(error);
        } catch (sessionError) {
          finish(asError(sessionError));
        }
      };
      const onAbort = () => finish(abortError());
      const onEntityDead = (candidate: Bot["entity"]) => {
        if (candidate === entity) finishForCurrentSession();
      };
      const onEntityGone = (candidate: Bot["entity"]) => {
        if (candidate === entity) finishForCurrentSession(new Error(disappearedReason));
      };

      try {
        bot.on("entityDead", onEntityDead);
        bot.on("entityGone", onEntityGone);
        unregister = this.connection.registerActiveOperation(onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
      } catch (error) {
        finish(asError(error));
        return;
      }

      void (async () => {
        for (let attempt = 0; attempt < MAX_ENTITY_ATTACK_ATTEMPTS; attempt += 1) {
          if (settled) return;
          this.assertActive(session, signal);
          if (bot.entities[String(entity.id)] !== entity) {
            throw new Error(disappearedReason);
          }
          const inReach = validateTarget();
          if (inReach !== false) bot.attack(entity);
          if (settled) return;
          // A pickaxe needs a full cooldown. While the target is out of
          // reach, observe without swinging or following it off the route.
          await this.waitForHostileTick(
            signal,
            session,
            inReach === false ? 2 : inReach === true ? 17 : HOSTILE_ATTACK_COOLDOWN_TICKS,
          );
        }
        if (!settled) throw new Error(survivedReason);
      })().then(
        () => undefined,
        (error: unknown) => finish(asError(error)),
      );
    });
  }

  private async waitForHostileTick(
    signal: AbortSignal,
    session: MineflayerSession,
    ticks = HOSTILE_ATTACK_COOLDOWN_TICKS,
  ): Promise<void> {
    this.assertActive(session, signal);
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let unregister: () => void = () => undefined;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        unregister();
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => finish(abortError());

      unregister = this.connection.registerActiveOperation(onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => {
          this.assertActive(session, signal);
          return session.bot.waitForTicks(ticks);
        })
        .then(
          () => {
            try {
              this.assertActive(session, signal);
              finish();
            } catch (error) {
              finish(asError(error));
            }
          },
          (error: unknown) => finish(asError(error)),
        );
    });
  }

  private assertSafeAction(action: GameAction): void {
    if (
      classifyActionRisk(action, {
        owner: { x: 0, y: 0, z: 0 },
      }).level === "dangerous"
    ) {
      throw new Error("dangerous item is permanently forbidden");
    }
  }

  private gotoWithArrival(
    session: MineflayerSession,
    signal: AbortSignal,
    goal: Parameters<Bot["pathfinder"]["goto"]>[0],
    hasArrived: () => boolean,
    corridor?: readonly Vec3[],
    pickup?: CampPickupStop,
    campEntryFrom?: Vec3,
  ): Promise<void> {
    const trace = corridor ? corridorTrace(session.bot, corridor) : undefined;
    let pathStatus = "unobserved";
    let pathNodes: number | "unknown" = "unknown";
    let observing = false;
    let detaching = false;
    let sawEmptyPartial = false;
    let ownsSearch = false;
    let ownsPartial = false;
    const searchContexts = new WeakSet<object>();
    let continuationFailure: Error | undefined;
    const resetGuardRestorers: Array<() => void> = [];
    let checkContinuation: (() => void) | undefined;
    let cancelContinuation: (() => void) | undefined;
    let reached = false;
    let onPickupMove: (() => void) | undefined;
    let onPickupTick: (() => void) | undefined;
    // Pathfinder sets its own heading and forward key on physicsTick. On
    // a level south return only, slow the first forward tick it requests.
    // Never start movement or write position, yaw, velocity or the goal.
    let entryPending = campEntryFrom;
    let easing = false;
    const releaseEntry = () => {
      if (!easing) return;
      easing = false;
      if (this.connection.isCurrentSession(session)) session.bot.setControlState("sneak", false);
    };
    const cancelEntry = () => {
      entryPending = undefined;
      try {
        releaseEntry();
      } catch (error) {
        continuationFailure ??= asError(error);
      }
    };
    const easeEntry = () => {
      const { bot } = session;
      if (easing) return releaseEntry();
      if (
        !entryPending ||
        !observing ||
        signal.aborted ||
        !this.connection.isCurrentSession(session)
      )
        return;
      if (bot.pathfinder.goal !== goal || bot.getControlState?.("forward") !== true) return;
      const from = entryPending;
      entryPending = undefined;
      // The SDK may have pressed forward immediately before this listener.
      // A late safety veto must also stop that input before the next step.
      if (!goal.isValid()) {
        continuationFailure ??= arrivalError();
        if (observing && this.connection.isCurrentSession(session) && bot.pathfinder.goal === goal)
          this.safelyStopBot(bot);
        return;
      }
      const { position: p, velocity: v, yaw } = bot.entity;
      if (
        !campFooting(bot, from, true) ||
        v.x !== 0 ||
        v.z !== 0 ||
        !(Math.cos(yaw) >= 0.999) ||
        !easeSouthReturn({ ...from, z: from.z - 1 }, p) ||
        !(["back", "left", "right", "jump", "sprint", "sneak"] as const).every(
          (k) => bot.getControlState(k) === false,
        ) ||
        bot.pathfinder.goal !== goal ||
        signal.aborted ||
        !observing ||
        !this.connection.isCurrentSession(session)
      )
        return;
      easing = true;
      bot.setControlState("sneak", true);
    };
    const onContinuationTick = () => {
      if (entryPending || easing) {
        try {
          easeEntry();
        } catch (error) {
          cancelEntry();
          continuationFailure ??= asError(error);
        }
      }
      checkContinuation?.();
      onPickupTick?.();
    };
    const arrivalError = () => {
      const error = new Error(
        "navigation completed without a confirmed arrival " +
          `(sdk_path_status=${pathStatus}; sdk_path_nodes=${pathNodes})`,
        trace ? { cause: trace.summary() } : undefined,
      );
      error.name = "NavigationArrivalNotConfirmed";
      return error;
    };
    const invalidatePickup = () => {
      if (!reached) return;
      reached = false;
      if (onPickupTick) {
        continuationFailure ??= arrivalError();
        cancelContinuation?.();
      }
    };
    const invalidateContinuation = () => {
      invalidatePickup();
      if (observing && sawEmptyPartial) {
        continuationFailure ??= arrivalError();
        checkContinuation?.();
      }
    };
    // SDK setGoal resets AStar even when the caller reuses the exact goal object.
    // The initial goto event precedes partial0 and cannot invalidate continuation.
    let entryGoalSeen = false;
    const onGoalUpdated = (value?: unknown) => {
      if (entryGoalSeen || value !== goal || easing) cancelEntry();
      entryGoalSeen = true;
      if (corridor) noteCorridorReset(goal, "goal_updated");
      ownsPartial = false;
      invalidateContinuation();
    };
    const onPathStopped = () => {
      cancelEntry();
      if (corridor) noteCorridorReset(goal, "path_stop");
      invalidateContinuation();
      if (!observing || !ownsPartial) return;
      ownsPartial = false;
      // Pathfinder 2.4.5 drops the goal on stop but may resume a partial A*
      // later in this very tick. Reset it without changing the goal or waiting
      // for goto's deferred rejection. Never touch a replacement goal/session.
      const finder = session.bot.pathfinder;
      try {
        if (this.connection.isCurrentSession(session) && finder.goal === null)
          finder.setMovements(finder.movements);
      } catch {
        continuationFailure ??= arrivalError();
        // Keep plugin exceptions out of the physics loop. Normal motion release
        // still verifies cleanup and fences the session if it cannot be stopped.
        try {
          if (this.connection.isCurrentSession(session) && finder.goal === null)
            this.safelyStopBot(session.bot);
        } catch {
          // Session or SDK already unavailable.
        }
      }
    };
    const guardSearchReset = (owner: object, name: string, onlyWhenChanged = false) => {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name);
      const original: unknown = Reflect.get(owner, name);
      if (typeof original !== "function") {
        // Immutable SDK goals may omit a dynamic-change hook; reset APIs may not.
        if (onlyWhenChanged) return;
        throw new Error("navigation search reset API unavailable");
      }
      const guarded = function (this: unknown, ...args: unknown[]) {
        if (!observing) throw abortError();
        if (!onlyWhenChanged) {
          if (
            corridor &&
            (name !== "getPathTo" ||
              args[1] !== goal ||
              args[0] !== session.bot.pathfinder.movements)
          )
            noteCorridorReset(goal, "reset");
          invalidateContinuation();
        }
        const result: unknown = Reflect.apply(original, this, args);
        if (onlyWhenChanged && result === true) {
          if (corridor) noteCorridorReset(goal, "goal_moved");
          invalidateContinuation();
        }
        return result;
      };
      resetGuardRestorers.push(() => {
        const current = Object.getOwnPropertyDescriptor(owner, name);
        if (current?.value !== guarded) {
          // Failed installation or an already restored property needs no write.
          // A foreign replacement must never be clobbered by this operation.
          if (
            current?.value === descriptor?.value &&
            current?.get === descriptor?.get &&
            current?.set === descriptor?.set &&
            current?.writable === descriptor?.writable &&
            current?.enumerable === descriptor?.enumerable &&
            current?.configurable === descriptor?.configurable
          )
            return;
          throw new Error("navigation search reset guard changed");
        }
        if (descriptor) Object.defineProperty(owner, name, descriptor);
        else if (!Reflect.deleteProperty(owner, name))
          throw new Error("navigation search reset guard removal failed");
      });
      Object.defineProperty(owner, name, {
        value: guarded,
        configurable: true,
        writable: true,
        enumerable: descriptor?.enumerable ?? false,
      });
    };
    const onPathUpdate = (value: unknown) => {
      if (!observing) return;
      invalidatePickup();
      // Keep only classifications, a bounded count and weak search identity;
      // never retain path nodes, positions or arbitrary SDK-provided strings.
      pathStatus = "unknown";
      pathNodes = "unknown";
      ownsSearch = false;
      ownsPartial = false;
      let search: unknown;
      try {
        if (value === null || typeof value !== "object") return;
        const result = value as {
          status?: unknown;
          path?: unknown;
          context?: unknown;
        };
        const status = result.status;
        if (
          status === "success" ||
          status === "partial" ||
          status === "noPath" ||
          status === "timeout"
        )
          pathStatus = status;
        const path = result.path;
        if (Array.isArray(path)) {
          const length: unknown = path.length;
          if (
            typeof length === "number" &&
            Number.isSafeInteger(length) &&
            length >= 0 &&
            length <= 1_000_000
          )
            pathNodes = length;
        }
        const context = result.context;
        search = context;
        // A non-empty partial also retains a live search. ownsSearch only
        // tracks the special empty-path continuation below.
        ownsPartial =
          pathStatus === "partial" &&
          context !== null &&
          typeof context === "object" &&
          "goal" in context &&
          context.goal === goal &&
          session.bot.pathfinder.goal === goal;
        if (pathStatus === "partial" && pathNodes === 0 && !sawEmptyPartial) {
          sawEmptyPartial = true;
          if (context !== null && typeof context === "object") searchContexts.add(context);
        }
        ownsSearch = context !== null && typeof context === "object" && searchContexts.has(context);
      } catch {
        pathStatus = "unknown";
        pathNodes = "unknown";
        ownsSearch = false;
      } finally {
        trace?.update(value, pathStatus, pathNodes, search);
        if (
          !ownsSearch ||
          typeof pathNodes !== "number" ||
          (pathStatus !== "partial" && pathStatus !== "success") ||
          (pathStatus === "success" && pathNodes === 0)
        )
          invalidateContinuation();
        // A terminal/context change must settle now, not be hidden by the next
        // path_update before physicsTick. Promise cleanup still runs off-stack.
        checkContinuation?.();
      }
    };
    const observers: Array<{
      event:
        | "path_update"
        | "goal_reached"
        | "move"
        | "physicsTick"
        | "goal_updated"
        | "path_reset"
        | "path_stop"
        | "chunkColumnLoad";
      listener: (value?: unknown) => void;
      attempted: boolean;
    }> = [
      { event: "path_update", listener: onPathUpdate, attempted: false },
      { event: "physicsTick", listener: onContinuationTick, attempted: false },
      { event: "goal_updated", listener: onGoalUpdated, attempted: false },
      {
        event: "path_reset",
        listener: (reason) => {
          cancelEntry();
          if (observing && corridor) {
            noteCorridorReset(goal, reason);
            trace?.reset(reason);
          }
          invalidateContinuation();
        },
        attempted: false,
      },
      {
        event: "path_stop",
        listener: onPathStopped,
        attempted: false,
      },
      // SDK may silently clear a partial0 context on chunk load. Conservatively
      // retire this continuation rather than adopt a potentially new search.
      {
        event: "chunkColumnLoad",
        listener: invalidateContinuation,
        attempted: false,
      },
    ];
    if (pickup) {
      observers.push(
        {
          event: "goal_reached",
          listener: (value) => {
            if (onPickupTick) invalidatePickup();
            else reached = value === goal && session.bot.pathfinder.goal === goal;
          },
          attempted: false,
        },
        { event: "move", listener: () => onPickupMove?.(), attempted: false },
      );
    }
    const stopObserving = () => {
      if (corridor) noteCorridorReset(goal, "released");
      observing = false;
      if (detaching) return;
      detaching = true;
      try {
        cancelContinuation?.();
        cancelEntry();
        let removalFailed = false;
        let removalError: unknown;
        for (const observer of observers) {
          if (!observer.attempted) continue;
          try {
            session.bot.removeListener(observer.event, observer.listener);
          } catch (error) {
            removalFailed = true;
            removalError ??= error;
          }
        }
        for (const restore of [...resetGuardRestorers].reverse()) {
          try {
            restore();
          } catch (error) {
            removalFailed = true;
            removalError ??= error;
          }
        }
        if (removalFailed) throw removalError;
      } finally {
        detaching = false;
      }
    };
    return this.abortable(
      signal,
      session,
      "motion",
      async () => {
        observing = true;
        // Register before the first await so abortable owns registration reentry too.
        for (const observer of observers) {
          observer.attempted = true;
          session.bot.on(observer.event, observer.listener);
          this.assertActive(session, signal);
        }
        // These entry points silently reset/replace AStar even for an empty path.
        // Forward exactly; invalidate ownership before someone starts a new search.
        for (const name of ["getPathTo", "setMovements", "stop"]) {
          guardSearchReset(session.bot.pathfinder, name);
          this.assertActive(session, signal);
        }
        guardSearchReset(goal, "hasChanged", true);
        this.assertActive(session, signal);
        await session.bot.pathfinder.goto(goal);
        this.assertActive(session, signal);
        if (continuationFailure) throw continuationFailure;
        let arrived = hasArrived();
        this.assertActive(session, signal);
        if (
          !arrived &&
          pathStatus === "partial" &&
          pathNodes === 0 &&
          ownsSearch &&
          session.bot.pathfinder.goal === goal
        ) {
          // SDK goto can resolve an intermediate empty partial while its original
          // search is still running. Consume that search, never issue another goto.
          // Its terminal statuses and the existing action/task AbortSignal bound us.
          await new Promise<void>((resolve, reject) => {
            let finished = false;
            const finish = (error?: Error) => {
              if (finished) return;
              finished = true;
              checkContinuation = undefined;
              cancelContinuation = undefined;
              if (error) reject(error);
              else resolve();
            };
            cancelContinuation = () => finish(abortError());
            checkContinuation = () => {
              if (finished) return;
              try {
                this.assertActive(session, signal);
                if (continuationFailure) throw continuationFailure;
                const currentGoal = session.bot.pathfinder.goal;
                if (!ownsSearch || (currentGoal !== goal && currentGoal !== null))
                  throw arrivalError();
                const currentArrival = hasArrived();
                this.assertActive(session, signal);
                if (currentArrival) finish();
                else if (
                  currentGoal !== goal ||
                  (pathStatus !== "partial" && pathStatus !== "success") ||
                  (pathStatus === "success" && pathNodes === 0)
                )
                  finish(arrivalError());
              } catch (error) {
                finish(asError(error));
              }
            };
            checkContinuation();
          });
          this.assertActive(session, signal);
          arrived = hasArrived();
          this.assertActive(session, signal);
        }
        if (continuationFailure) throw continuationFailure;
        if (!arrived) {
          throw arrivalError();
        }
        const { bot } = session;
        if (!pickup || !corridor || !reached || ownsPartial || bot.pathfinder.goal !== null) return;
        const from = corridor[0]!;
        const to = corridor[1]!;
        const deadline = Math.min(performance.now() + 245, pickup.begin());
        this.assertActive(session, signal);
        const item = pickup.sample();
        this.assertActive(session, signal);
        if (
          !item ||
          !canStartPickup(bot, from, to, item) ||
          !reached ||
          !(deadline - performance.now() >= 200)
        )
          return;

        // Reuse the original observers, cancellation hook and motion ownership.
        // physicsTick follows simulation but precedes the position packet. Drop
        // forward synchronously, then release sneak on the corresponding move.
        const start = { ...bot.entity.position };
        await new Promise<void>((resolve, reject) => {
          let finished = false;
          let stepped = false;
          let finishAfterMove = false;
          let timer: ReturnType<typeof setTimeout>;
          const finish = (error?: Error) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            cancelContinuation = onPickupTick = onPickupMove = undefined;
            if (this.connection.isCurrentSession(session)) {
              try {
                bot.setControlState("forward", false);
                bot.setControlState("sneak", false);
              } catch (cause) {
                error ??= asError(cause);
              }
            }
            if (error) reject(error);
            else resolve();
          };
          cancelContinuation = () => finish(continuationFailure ?? abortError());
          onPickupMove = () => {
            if (!stepped || finished) return;
            try {
              this.assertActive(session, signal);
              const p = bot.entity.position;
              if (p.x !== start.x || p.z !== start.z) {
                onPickupMove = undefined;
                bot.setControlState("sneak", false);
                if (finishAfterMove) finish();
              }
            } catch (error) {
              finish(asError(error));
            }
          };
          onPickupTick = () => {
            if (finished) return;
            try {
              this.assertActive(session, signal);
              if (!stepped) {
                stepped = true;
                bot.setControlState("forward", false);
                pickup.applied();
              } else if (onPickupMove) {
                onPickupMove = undefined;
                bot.setControlState("sneak", false);
              }
              if (continuationFailure) throw continuationFailure;
              const p = bot.entity.position;
              if (
                !hasArrived() ||
                !campFooting(bot, to) ||
                Math.hypot(p.x - start.x, p.z - start.z) > 0.066
              )
                throw arrivalError();
              const pending = pickup.sample();
              this.assertActive(session, signal);
              if (!pending && onPickupMove) finishAfterMove = true;
              if ((!pending && !onPickupMove) || performance.now() >= deadline) finish();
            } catch (error) {
              finish(asError(error));
            }
          };
          timer = setTimeout(() => finish(), deadline - performance.now());
          try {
            this.assertActive(session, signal);
            bot.setControlState("sneak", true);
            this.assertActive(session, signal);
            if (
              finished ||
              stepped ||
              !reached ||
              bot.pathfinder.goal !== null ||
              !bot.getControlState("sneak") ||
              deadline - performance.now() < 200
            )
              return finish();
            bot.setControlState("forward", true);
          } catch (error) {
            finish(asError(error));
          }
        });
        this.assertActive(session, signal);
      },
      stopObserving,
      true,
      () => continuationFailure,
    );
  }

  private async abortable(
    signal: AbortSignal,
    session: MineflayerSession,
    cancellation: "motion" | "dig" | "fence",
    operation: () => Promise<void> | void,
    abortCleanup?: () => void,
    quiesceMotionOnSuccess = false,
    getMotionFailure?: () => Error | undefined,
  ): Promise<void> {
    if (signal.aborted) throw abortError();
    const evidence = this.evidenceClients.get(session.bot);
    const cancelDig =
      cancellation === "dig"
        ? this.operationWriters.get(session.bot)?.captureDigCancellation(
            () =>
              evidence?.isCurrentSession() === true &&
              this.evidenceClients.get(session.bot) === evidence,
            () => session.bot.targetDigBlock?.position,
          )
        : undefined;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let started = false;
      let aborted = false;
      let guardingMotion = false;
      let cancelTimer: ReturnType<typeof setTimeout> | undefined;
      let unregister: () => void = () => undefined;
      const finishAfterFence = (reason: string) => {
        try {
          this.connection.fenceActiveSession(session, reason);
          finish(abortError());
        } catch (error) {
          finish(asError(error));
        }
      };
      const startFenceTimer = (reason: string) => {
        cancelTimer = setTimeout(() => {
          cancelTimer = undefined;
          finishAfterFence(reason);
        }, OPERATION_CANCEL_TIMEOUT_MS);
        cancelTimer.unref?.();
      };
      const onAbort = () => {
        // Cleanup/fencing must keep ownership through synchronous cancellation reentry.
        if (settled) return;
        if (guardingMotion) {
          aborted = true;
          return;
        }
        if (aborted) {
          if (!this.connection.isCurrentSession(session)) finish(abortError());
          return;
        }
        aborted = true;
        const motionStopped = this.safelyStopBot(session.bot);
        try {
          abortCleanup?.();
        } catch {
          finishAfterFence("operation cleanup failed");
          return;
        }
        if (!started || !this.connection.isCurrentSession(session)) {
          finish(abortError());
          return;
        }
        if (cancellation === "dig") {
          const writers = this.operationWriters.get(session.bot);
          const rejectedBefore = writers?.rejectionRevision();
          const completeCancellation = () => {
            if (!writers || writers.rejectionRevision() !== rejectedBefore)
              finishAfterFence("dig cancellation write rejected");
            else finish(abortError());
          };
          let cancellationResult: unknown;
          try {
            const stop = () =>
              cancelDig ? cancelDig(() => session.bot.stopDigging()) : session.bot.stopDigging();
            // SDK installs stopDigging after sending START and swinging. A stop
            // re-entering either callback must wait for that same stack to finish.
            cancellationResult = this.startingOreDig.has(session.bot)
              ? Promise.resolve().then(stop)
              : stop();
          } catch {
            finishAfterFence("dig cancellation failed");
            return;
          }
          if (isThenable(cancellationResult)) {
            startFenceTimer("dig cancellation timed out");
            Promise.resolve(cancellationResult).then(completeCancellation, () =>
              finishAfterFence("dig cancellation acknowledgement failed"),
            );
          } else {
            completeCancellation();
          }
          return;
        }
        if (cancellation === "fence") {
          finishAfterFence("operation cancelled");
          return;
        }
        if (motionStopped) {
          finish(abortError());
          return;
        }
        startFenceTimer("motion cancellation timed out");
      };
      const cancel = () => onAbort();
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        cancelTimer = undefined;
        signal.removeEventListener("abort", onAbort);
        unregister();
        if (error) reject(error);
        else resolve();
      };

      const releaseMotion = (error?: Error) => {
        if (settled) return;
        guardingMotion = true;
        try {
          // Keep observed search invalidations authoritative across the promise
          // handoff from the final arrival read to this owned release boundary.
          error ??= getMotionFailure?.();
          let observerCleanupFailed = false;
          if (quiesceMotionOnSuccess) {
            try {
              abortCleanup?.();
            } catch {
              observerCleanupFailed = true;
            }
          }
          // Discard old observers even after the captured session was retired,
          // but never stop a replacement bot or lose an already observed error.
          if (!this.connection.isCurrentSession(session)) {
            finish(error ?? abortError());
            return;
          }
          // SDK resolution/rejection does not prove its goal and controls were cleared.
          const stopped = this.safelyStopBot(session.bot);
          if (observerCleanupFailed || !stopped) {
            this.connection.fenceActiveSession(session, "motion release cleanup failed");
            const cleanupError = new Error("navigation control cleanup failed");
            cleanupError.name = "NavigationCleanupFailed";
            finish(error ?? cleanupError);
          } else if (error) {
            // Cleanup-triggered abort must not replace the already observed failure.
            finish(error);
          } else {
            this.assertActive(session, signal);
            finish(aborted ? abortError() : undefined);
          }
        } catch (fenceError) {
          finish(asError(fenceError));
        } finally {
          guardingMotion = false;
        }
      };

      unregister = this.connection.registerActiveOperation(cancel);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => {
          if (aborted || settled) return;
          this.assertActive(session, signal);
          started = true;
          if (!quiesceMotionOnSuccess || cancellation !== "motion") return operation();
          // EventEmitter newListener runs BEFORE insertion. Hold ownership until
          // synchronous registration returns, then process any deferred cancel.
          guardingMotion = true;
          try {
            return operation();
          } finally {
            guardingMotion = false;
            if (aborted && !settled) {
              aborted = false;
              onAbort();
            }
          }
        })
        .then(() => {
          if (settled) return;
          if (quiesceMotionOnSuccess && cancellation === "motion") {
            releaseMotion(aborted ? abortError() : undefined);
            return;
          }
          if (!aborted) finish();
          else if (cancellation === "motion") finish(abortError());
        })
        .catch((error: unknown) => {
          if (settled) return;
          if (aborted) {
            if (cancellation === "motion") {
              if (quiesceMotionOnSuccess) releaseMotion(abortError());
              else finish(abortError());
            }
            return;
          }
          if (cancellation !== "motion" || !started) {
            finish(asError(error));
            return;
          }
          releaseMotion(asError(error));
        });
    });
  }

  private async abortableSleep(
    signal: AbortSignal,
    session: MineflayerSession,
    bed: MinecraftBlock,
  ): Promise<void> {
    this.assertActive(session, signal);
    const bot = session.bot;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let actionFinished = false;
      let started = false;
      let cancelling = false;
      let fencing = false;
      let worldValid = true;
      let sleepConfirmed = false;
      let wakeRequested = false;
      let wakeSucceeded = false;
      let wakeAcknowledged = false;
      let cancelTimer: ReturnType<typeof setTimeout> | undefined;
      let unregister: () => void = () => undefined;
      let resolveCancellation!: () => void;
      let rejectCancellation!: (error: Error) => void;
      const cancellation = new Promise<void>((resolve, reject) => {
        resolveCancellation = resolve;
        rejectCancellation = reject;
      });
      // The action may fail before an explicit stop ever consumes its cleanup promise.
      void cancellation.catch(() => undefined);
      const requestCancellation = () => {
        onAbort();
        return cancellation;
      };
      const isLive = () => worldValid && this.connection.isCurrentSession(session);
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (cancelTimer !== undefined) clearTimeout(cancelTimer);
        signal.removeEventListener("abort", onAbort);
        bot.removeListener("sleep", onSleep);
        bot.removeListener("wake", onWake);
        this.sleepWorldInvalidators.delete(onWorldChange);
        if (this.sleepCancellation === requestCancellation) this.sleepCancellation = undefined;
        unregister();
        if (error && error.name !== "AbortError") rejectCancellation(error);
        else resolveCancellation();
        if (!actionFinished) {
          actionFinished = true;
          if (error) reject(error);
          else resolve();
        }
      };
      const fence = (reason: string) => {
        if (settled || fencing) return;
        // Transport teardown can synchronously invoke this operation's cancel callback.
        fencing = true;
        try {
          this.connection.fenceActiveSession(session, reason);
          finish(abortError());
        } catch (error) {
          finish(asError(error));
        } finally {
          fencing = false;
        }
      };
      const cancelSleep = () => {
        if (settled || fencing || !cancelling) return;
        if (!this.connection.isCurrentSession(session)) {
          finish(abortError());
          return;
        }
        if (!worldValid) {
          fence("sleep world changed");
          return;
        }
        if (!sleepConfirmed) return;
        if (wakeAcknowledged && !bot.isSleeping) {
          if (!wakeRequested || wakeSucceeded) finish(abortError());
          return;
        }
        if (!bot.isSleeping || wakeRequested) return;
        wakeRequested = true;
        // The listener is already installed: wake() may acknowledge synchronously,
        // but its returned promise only proves the request was submitted.
        let request: Promise<void>;
        try {
          request = bot.wake();
        } catch {
          fence("sleep wake request failed");
          return;
        }
        Promise.resolve(request).then(
          () => {
            if (settled) return;
            wakeSucceeded = true;
            cancelSleep();
          },
          () => fence("sleep wake request failed"),
        );
      };
      const onAbort = () => {
        if (settled || fencing) return;
        cancelling = true;
        if (!started || !this.connection.isCurrentSession(session)) {
          finish(abortError());
          return;
        }
        if (cancelTimer === undefined) {
          // One total grace period, shared by late sleep and wake acknowledgement.
          cancelTimer = setTimeout(
            () => fence("sleep cancellation timed out"),
            OPERATION_CANCEL_TIMEOUT_MS,
          );
          cancelTimer.unref?.();
        }
        if (bot.isSleeping) sleepConfirmed = true;
        cancelSleep();
      };
      const onSleep = () => {
        if (settled || !started || !isLive() || !bot.isSleeping) return;
        sleepConfirmed = true;
        wakeAcknowledged = false;
        cancelSleep();
      };
      const onWake = () => {
        if (settled || !started || !isLive() || !sleepConfirmed || bot.isSleeping) return;
        wakeAcknowledged = true;
        if (actionFinished && !cancelling) finish();
        else cancelSleep();
      };
      const onWorldChange = () => {
        worldValid = false;
        onAbort();
      };
      try {
        bot.on("sleep", onSleep);
        bot.on("wake", onWake);
        this.sleepWorldInvalidators.add(onWorldChange);
        this.sleepCancellation = requestCancellation;
        unregister = this.connection.registerActiveOperation(onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
      } catch (error) {
        finish(asError(error));
        return;
      }
      Promise.resolve()
        .then(() => {
          if (settled || cancelling) return;
          this.assertActive(session, signal);
          this.assertBedSleepDimension(bot);
          started = true;
          return bot.sleep(bed);
        })
        .then(
          () => {
            if (settled) return;
            if (cancelling) {
              sleepConfirmed = true;
              cancelSleep();
            } else {
              try {
                this.assertActive(session, signal);
                // sleep() completes on entry, not on waking. Retain cancellation
                // ownership after the action result until wake acknowledgement.
                sleepConfirmed = true;
                actionFinished = true;
                resolve();
                if (!bot.isSleeping) finish();
              } catch (error) {
                finish(asError(error));
              }
            }
          },
          (error: unknown) => {
            if (cancelling) fence("sleep cancellation result unknown");
            else finish(asError(error));
          },
        );
    });
  }

  private async abortableItemUse<T>(
    signal: AbortSignal,
    session: MineflayerSession,
    operation: () => Promise<T> | T,
    abortCleanup: () => Promise<void> | void,
  ): Promise<T> {
    this.assertActive(session, signal);
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      let cancelling = false;
      let unregister: () => void = () => undefined;
      const finish = (result: { value: T } | { error: Error }) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        unregister();
        if ("error" in result) reject(result.error);
        else resolve(result.value);
      };
      const onAbort = () => {
        if (settled || cancelling) return;
        cancelling = true;
        const writers = this.operationWriters.get(session.bot);
        const revision = writers?.rejectionRevision();
        Promise.resolve()
          .then(() => abortCleanup())
          .then(
            () => {
              try {
                // A void SDK cleanup can have been rejected by the revoked
                // writer. Do not treat its local return as a remote stop ACK.
                if (!writers || writers.rejectionRevision() !== revision)
                  this.connection.fenceActiveSession(session, "item use cancellation unverified");
                finish({ error: abortError() });
              } catch (error) {
                finish({ error: asError(error) });
              }
            },
            (error: unknown) => {
              try {
                this.connection.fenceActiveSession(session, "item use cleanup failed");
                finish({ error: asError(error) });
              } catch (fenceError) {
                finish({ error: asError(fenceError) });
              }
            },
          );
      };
      unregister = this.connection.registerActiveOperation(onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      Promise.resolve()
        .then(() => {
          this.assertActive(session, signal);
          return operation();
        })
        .then(
          (value) => {
            if (cancelling) return;
            try {
              this.assertActive(session, signal);
              finish({ value });
            } catch (error) {
              finish({ error: asError(error) });
            }
          },
          (error: unknown) => {
            if (!cancelling) finish({ error: asError(error) });
          },
        );
    });
  }

  private safelyStopBot(bot: Bot): boolean {
    let stopped = true;
    try {
      bot.pathfinder.stop();
    } catch {
      // A partial Mineflayer bot may not have installed pathfinder yet.
      stopped = false;
    }
    try {
      bot.pathfinder.setGoal(null);
    } catch {
      // Clearing the goal releases Mineflayer's synchronous stop latch.
      stopped = false;
    }
    try {
      bot.clearControlStates();
    } catch {
      // Control state cleanup is best effort during failure paths.
      stopped = false;
    }
    return stopped;
  }
}
