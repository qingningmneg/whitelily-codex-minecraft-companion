import { createHash } from "node:crypto";
import * as z from "zod/v4";
import { isWithinFarmingReach } from "../minecraft/farmingReach.js";
import type { ActionExecutor, ActionResult } from "../actions/actionExecutor.js";
import type { CompanionActionQueue, QueueAdmission } from "../actions/actionQueue.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import {
  FOOD_FISH_ATTACK_REACH,
  type BlockSearchResult,
  type FurnaceSnapshot,
  type InspectedBlock,
  type MinecraftPort,
} from "../minecraft/minecraftPort.js";
import { isOreBlock, ORE_CONFIRM_REQUIRED } from "../minecraft/oreGuard.js";
import { supportedSmeltingFuelInInventory } from "../minecraft/smeltingFuel.js";
import { classifyActionRisk } from "../safety/actionRisk.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import { WALK_TARGET_MISMATCH } from "../safety/walkRoute.js";
import type { TaskLease } from "../safety/taskBudget.js";
import {
  queuedActionSpecSchema,
  queuedActionSpecToGameAction,
  type QueuedActionSpec,
} from "./queuedActionSchema.js";
import { TurnToolBudget, type ToolActionKind, type TrustedToolConsumption } from "./toolBudget.js";
import { createResourceTools, RESOURCE_TOOL_NAMES } from "./resourceToolRegistry.js";
import { resourceSearchPageSchema, type ResourceSearchPage } from "../resources/resourceTypes.js";
import type { CraftingPlanRequest, CraftingPlanProgress } from "../resources/craftingPlan.js";
import { trustedWheatAge } from "../resources/wheatAge.js";
import { isBlockChangeKind } from "../actions/actionCosts.js";
import { questionPurposeSchema } from "../companion/questionCoordinator.js";
import { publicQueryFact, type PublicQueryFact } from "../companion/publicQueryReport.js";
import {
  publicModelSpeech,
  type PublicSpeechInput,
  type PublicSpeechPermit,
} from "../companion/publicModelSpeech.js";

export const MINECRAFT_TOOL_NAMES = Object.freeze([
  "minecraft_ask_owner",
  ...RESOURCE_TOOL_NAMES,
  "minecraft_get_state",
  "minecraft_find_block",
  "minecraft_inspect_block",
  "minecraft_find_blocks",
  "minecraft_get_furnace_state",
  "minecraft_say",
  "minecraft_move_to",
  "minecraft_follow_owner",
  "minecraft_look_at",
  "minecraft_jump",
  "minecraft_dig_block",
  "minecraft_place_block",
  "minecraft_craft_item",
  "minecraft_smelt_item",
  "minecraft_collect_dropped",
  "minecraft_equip_item",
  "minecraft_attack_hostile",
  "minecraft_wait",
  "minecraft_enqueue_actions",
  "minecraft_get_action_queue",
  "minecraft_cancel_queued_actions",
] as const);

export type MinecraftToolName = (typeof MINECRAFT_TOOL_NAMES)[number];

export const MINECRAFT_EXECUTION_TOOL_NAMES = Object.freeze([
  "minecraft_ask_owner",
  ...RESOURCE_TOOL_NAMES,
  "minecraft_get_state",
  "minecraft_find_block",
  "minecraft_inspect_block",
  "minecraft_find_blocks",
  "minecraft_get_furnace_state",
  "minecraft_say",
  "minecraft_enqueue_actions",
  "minecraft_get_action_queue",
  "minecraft_cancel_queued_actions",
] as const satisfies readonly MinecraftToolName[]);

export type MinecraftExecutionToolName = (typeof MINECRAFT_EXECUTION_TOOL_NAMES)[number];

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface ToolDefinition<TInput> {
  description: string;
  schema: z.ZodType<TInput>;
  execute(input: TInput): Promise<ToolResult>;
}

export interface ToolRegistryDependencies {
  craftingProgress?: (request: CraftingPlanRequest, turnLease: string) => CraftingPlanProgress;
  preparePublicSpeech?: (input: PublicSpeechInput) => PublicSpeechPermit | null;
  onQueryFact?: (input: {
    taskLease: import("../safety/taskBudget.js").TaskLease;
    worldGeneration: number;
    turnLease: string;
    fact: PublicQueryFact;
    isFresh(): boolean;
  }) => void;
  /** Private, best-effort observation of fresh loaded-block searches only. */
  onResourcePage?: (input: {
    page: ResourceSearchPage;
    worldGeneration: number;
  }) => void | Promise<unknown>;
  observeResourceBlocks?: (input: {
    blocks: readonly InspectedBlock[];
    /** These candidates are also reported through onResourcePage after page validation. */
    fromResourcePage?: true;
    worldGeneration: number;
    observedAt: number;
    isCurrent(): boolean;
  }) => Promise<void>;
  askOwner?: (input: {
    turnLease: string;
    purpose: import("../companion/questionCoordinator.js").QuestionInput["purpose"];
    question: string;
  }) => Promise<void>;
  minecraft: MinecraftPort;
  executor: ActionExecutor;
  budget: TurnToolBudget;
  safetyContextProvider: () => Promise<SafetyContext>;
  ownerUsername: () => string;
  latestSnapshot?: () => WorldSnapshot | undefined;
  observeSnapshot?: (snapshot: WorldSnapshot) => void;
  onImmatureWheatObserved?: (position: Vec3) => void;
  onMatureWheatSearch?: (observation: MatureWheatSearchObservation) => void;
  isActionAllowedForTimeoutFallback?: (input: {
    readonly taskLease: import("../safety/taskBudget.js").TaskLease;
    readonly worldGeneration: number;
    readonly action: GameAction;
  }) => boolean;
  isDirectActionAllowedForFarmingPermission?: (input: {
    readonly taskLease: import("../safety/taskBudget.js").TaskLease;
    readonly worldGeneration: number;
    readonly action: GameAction;
  }) => boolean;
  actionQueue: CompanionActionQueue;
  worldGeneration: () => number;
}

export interface MatureWheatSearchObservation {
  readonly taskLease: import("../safety/taskBudget.js").TaskLease;
  readonly worldGeneration: number;
}

export interface TrustedSnapshotStore {
  publish(snapshot: WorldSnapshot): void;
  latest(): WorldSnapshot | undefined;
}

export function createTrustedSnapshotStore(): TrustedSnapshotStore {
  let latestSnapshot: WorldSnapshot | undefined;
  return {
    publish(snapshot): void {
      latestSnapshot = structuredClone(snapshot);
    },
    latest(): WorldSnapshot | undefined {
      return latestSnapshot === undefined ? undefined : structuredClone(latestSnapshot);
    },
  };
}

const identifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_.:-]+$/);
const coordinate = z.number().finite();
const positionShape = { x: coordinate, y: coordinate, z: coordinate };
const turnLease = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "turn lease must be a 32-byte base64url token");
const leaseShape = { turnLease };
const positionSchema = z.object({ ...positionShape, ...leaseShape }).strict();
const emptySchema = z.object(leaseShape).strict();
const enqueueActionsSchema = z
  .object({ actions: z.array(queuedActionSpecSchema).min(1).max(64), ...leaseShape })
  .strict();
const findBlocksSchema = z.union([
  z
    .object({
      names: z.array(identifier).min(1).max(8),
      maxDistance: z.number().int().min(1).max(64),
      maxResults: z.number().int().min(1).max(32),
      ...leaseShape,
    })
    .strict(),
  z
    .object({
      tag: z.enum(["bed", "water", "mature_wheat"]),
      maxDistance: z.number().int().min(1).max(64),
      maxResults: z.number().int().min(1).max(32),
      ...leaseShape,
    })
    .strict(),
]);
const entityId = z.number().int().positive().safe();
const count = z.number().int().min(1).max(64);
const MAX_LOCAL_BLOCK_INSPECTION_DISTANCE = 8;

function stringify(value: unknown): string {
  return JSON.stringify(value);
}

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "operation failed";
  return message.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 240) || "operation failed";
}

function toToolResult(result: ActionResult): ToolResult {
  switch (result.status) {
    case "denied":
      return { text: stringify({ status: result.status, reason: result.reason }), isError: true };
    case "confirmation_required":
      return {
        text: stringify({
          status: result.status,
          confirmationId: result.confirmationId,
          reason: result.reason,
        }),
        isError: true,
      };
    case "cancelled":
      return { text: stringify({ status: result.status }), isError: true };
    case "confirmation_invalid":
    case "failed":
      return { text: stringify({ status: result.status, reason: result.reason }), isError: true };
    default:
      return { text: stringify({ status: result.status }) };
  }
}

function errorResult(message: string): ToolResult {
  return { text: stringify({ error: message }), isError: true };
}

function hasDroppedItem(snapshot: WorldSnapshot | undefined, entityId: number): boolean {
  return (
    snapshot?.nearbyEntities?.some((entity) => entity.id === entityId && entity.kind === "item") ??
    false
  );
}

function foodFishTarget(snapshot: WorldSnapshot, entityId: number) {
  return snapshot.nearbyEntities?.find(
    (entity) => entity.id === entityId && (entity.kind === "cod" || entity.kind === "salmon"),
  );
}

function actionContext(
  base: SafetyContext,
  action: GameAction,
  budget: TurnToolBudget,
): SafetyContext {
  const {
    estimatedBreakCount: _estimatedBreakCount,
    estimatedPlaceCount: _estimatedPlaceCount,
    estimatedTravelDistance: _estimatedTravelDistance,
    ...stable
  } = base;
  const totals = budget.snapshot();
  if (action.kind === "dig_block")
    return { ...stable, estimatedBreakCount: totals.attemptedDigCount };
  if (action.kind === "place_block")
    return { ...stable, estimatedPlaceCount: totals.attemptedPlaceCount };
  if (action.kind === "move_to") {
    return { ...stable, estimatedTravelDistance: budget.unconfirmedTravel() };
  }
  return stable;
}

function trustedTravel(start: Vec3, destination: Vec3): number {
  return Math.hypot(destination.x - start.x, destination.z - start.z);
}

function isTrustedPosition(position: unknown): position is Vec3 {
  if (typeof position !== "object" || position === null || Array.isArray(position)) return false;
  const candidate = position as Record<string, unknown>;
  return (
    Number.isFinite(candidate.x) && Number.isFinite(candidate.y) && Number.isFinite(candidate.z)
  );
}

function positionKey(position: Vec3): string {
  return `${position.x},${position.y},${position.z}`;
}

function samePosition(left: Vec3, right: Vec3): boolean {
  return left.x === right.x && left.y === right.y && left.z === right.z;
}

function hasExactlyKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function isBoundedIdentifier(value: unknown): value is string {
  return identifier.safeParse(value).success;
}

function parseStrictPosition(value: unknown): Vec3 | undefined {
  if (!isRecord(value) || !hasExactlyKeys(value, ["x", "y", "z"])) return undefined;
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.z)) {
    return undefined;
  }
  return { x: value.x as number, y: value.y as number, z: value.z as number };
}

function parseInspectedBlock(value: unknown): InspectedBlock | undefined {
  if (!isRecord(value)) return undefined;
  const hasLight = Object.hasOwn(value, "light");
  if (!hasExactlyKeys(value, ["name", "position", "properties", ...(hasLight ? ["light"] : [])])) {
    return undefined;
  }
  const position = parseStrictPosition(value.position);
  if (!isBoundedIdentifier(value.name) || !position) return undefined;
  if (!isRecord(value.properties) || Object.keys(value.properties).length > 32) return undefined;
  const properties: Record<string, string | number | boolean> = {};
  for (const [key, property] of Object.entries(value.properties)) {
    if (
      !isBoundedIdentifier(key) ||
      !(
        (typeof property === "string" && property.length <= 64) ||
        (typeof property === "number" && Number.isFinite(property)) ||
        typeof property === "boolean"
      )
    ) {
      return undefined;
    }
    properties[key] = property as string | number | boolean;
  }
  let light: InspectedBlock["light"];
  if (hasLight) {
    const channels = value.light;
    if (
      !isRecord(channels) ||
      !hasExactlyKeys(channels, ["block", "sky"]) ||
      ![channels.block, channels.sky].every(
        (channel) =>
          channel === null ||
          (typeof channel === "number" &&
            Number.isInteger(channel) &&
            channel >= 0 &&
            channel <= 15),
      )
    )
      return undefined;
    light = { block: channels.block as number | null, sky: channels.sky as number | null };
  }
  return { name: value.name, position, properties, ...(light === undefined ? {} : { light }) };
}

function parseBlockSearchResult(value: unknown, maxResults: number): BlockSearchResult | undefined {
  if (
    !isRecord(value) ||
    !hasExactlyKeys(value, ["blocks", "truncated"]) ||
    !Array.isArray(value.blocks) ||
    value.blocks.length > maxResults ||
    typeof value.truncated !== "boolean"
  ) {
    return undefined;
  }
  const blocks: InspectedBlock[] = [];
  for (const valueBlock of value.blocks) {
    const block = parseInspectedBlock(valueBlock);
    if (!block) return undefined;
    blocks.push(block);
  }
  return { blocks, truncated: value.truncated };
}

function parseFurnaceItem(
  value: unknown,
): { readonly name: string; readonly count: number } | null | undefined {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !hasExactlyKeys(value, ["name", "count"]) ||
    !isBoundedIdentifier(value.name) ||
    !Number.isSafeInteger(value.count) ||
    (value.count as number) < 1 ||
    (value.count as number) > 64
  ) {
    return undefined;
  }
  return { name: value.name, count: value.count as number };
}

function parseFurnaceSnapshot(value: unknown): FurnaceSnapshot | undefined {
  if (
    !isRecord(value) ||
    !hasExactlyKeys(value, ["position", "input", "fuel", "output", "progress"])
  ) {
    return undefined;
  }
  const position = parseStrictPosition(value.position);
  const input = parseFurnaceItem(value.input);
  const fuel = parseFurnaceItem(value.fuel);
  const output = parseFurnaceItem(value.output);
  if (
    !position ||
    input === undefined ||
    fuel === undefined ||
    output === undefined ||
    typeof value.progress !== "number" ||
    !Number.isFinite(value.progress) ||
    value.progress < 0 ||
    value.progress > 1
  ) {
    return undefined;
  }
  return { position, input, fuel, output, progress: value.progress };
}

function canonicalIdentifier(value: string): string {
  return value.replace(/^minecraft:/, "");
}

// Only the local mining routine can bind a marked target to live owner approval.
function isOreDig(action: GameAction): boolean {
  return action.kind === "dig_block" && isOreBlock(action.blockName);
}

function canonicalizeActionIdentifiers(action: GameAction): GameAction {
  switch (action.kind) {
    case "dig_block":
    case "place_block":
      return { ...action, blockName: canonicalIdentifier(action.blockName) };
    case "craft_item":
    case "smelt_item":
    case "equip_item":
    case "consume_item":
      return { ...action, itemName: canonicalIdentifier(action.itemName) };
    default:
      return action;
  }
}

function blockMatchesSearch(
  block: InspectedBlock,
  query: z.infer<typeof findBlocksSchema>,
): boolean {
  const name = canonicalIdentifier(block.name);
  if ("names" in query) {
    return query.names.some((candidate) => canonicalIdentifier(candidate) === name);
  }
  switch (query.tag) {
    case "bed":
      return name === "bed" || name.endsWith("_bed");
    case "water":
      return name === "water";
    case "mature_wheat":
      return name === "wheat" && trustedWheatAge(block.properties.age) === 7;
  }
}

function isImmatureWheat(block: InspectedBlock): boolean {
  const age = trustedWheatAge(block.properties.age);
  return canonicalIdentifier(block.name) === "wheat" && age !== undefined && age < 7;
}

function positionIsWithinDistance(position: Vec3, origin: Vec3, maxDistance: number): boolean {
  return (
    Math.hypot(position.x - origin.x, position.y - origin.y, position.z - origin.z) <= maxDistance
  );
}

function blockIsWithinDistance(block: InspectedBlock, origin: Vec3, maxDistance: number): boolean {
  return positionIsWithinDistance(block.position, origin, maxDistance);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalValue(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function observationKey(snapshot: WorldSnapshot, worldGeneration: number): string {
  return createHash("sha256")
    .update(canonicalValue({ snapshot, worldGeneration }), "utf8")
    .digest("base64url");
}

function isTrustedWorldSnapshot(snapshot: unknown): snapshot is WorldSnapshot {
  if (!isRecord(snapshot)) return false;
  if (!isTrustedPosition(snapshot.botPosition)) return false;
  if (snapshot.ownerPosition !== undefined && !isTrustedPosition(snapshot.ownerPosition))
    return false;
  if (snapshot.worldSpawn !== undefined && !isTrustedPosition(snapshot.worldSpawn)) return false;
  if (snapshot.botYaw !== undefined && !Number.isFinite(snapshot.botYaw)) return false;
  if (snapshot.botPitch !== undefined && !Number.isFinite(snapshot.botPitch)) return false;
  if (
    !Number.isFinite(snapshot.health) ||
    !Number.isFinite(snapshot.food) ||
    !Number.isFinite(snapshot.timeOfDay) ||
    (snapshot.weather !== "clear" &&
      snapshot.weather !== "rain" &&
      snapshot.weather !== "thunder") ||
    !Array.isArray(snapshot.inventorySummary) ||
    !Array.isArray(snapshot.nearbyHostiles)
  ) {
    return false;
  }
  if (
    snapshot.inventorySummary.some(
      (entry) =>
        !isRecord(entry) || typeof entry.name !== "string" || !Number.isFinite(entry.count),
    ) ||
    snapshot.nearbyHostiles.some(
      (entry) =>
        !isRecord(entry) ||
        !Number.isSafeInteger(entry.entityId) ||
        typeof entry.kind !== "string" ||
        !isTrustedPosition(entry.position),
    )
  ) {
    return false;
  }
  if (
    snapshot.nearbyBlocks !== undefined &&
    (!Array.isArray(snapshot.nearbyBlocks) ||
      snapshot.nearbyBlocks.some(
        (entry) =>
          !isRecord(entry) || typeof entry.name !== "string" || !isTrustedPosition(entry.position),
      ))
  ) {
    return false;
  }
  if (
    snapshot.nearbyEntities !== undefined &&
    (!Array.isArray(snapshot.nearbyEntities) ||
      snapshot.nearbyEntities.some(
        (entry) =>
          !isRecord(entry) ||
          !Number.isFinite(entry.id) ||
          typeof entry.kind !== "string" ||
          !isTrustedPosition(entry.position),
      ))
  ) {
    return false;
  }
  return true;
}

function snapshotPosition(snapshot: unknown, key: "botPosition" | "ownerPosition"): unknown {
  return isRecord(snapshot) ? snapshot[key] : undefined;
}

interface TrustedObservationToken {
  readonly epoch: bigint;
  readonly worldGeneration: number;
}
interface TrustedResourceObservationToken extends TrustedObservationToken {
  readonly turnLease: string;
  readonly taskId: string;
  readonly observedAt: number;
}
export interface TrustedResourceObservationBoundary {
  capture(turnLease: string): TrustedResourceObservationToken;
  assertCurrent(token: TrustedResourceObservationToken): void;
  rememberCandidates(token: TrustedResourceObservationToken, page: ResourceSearchPage): void;
  reportMatureWheatSearch(token: TrustedResourceObservationToken): void;
  observeCandidates?(
    token: TrustedResourceObservationToken,
    page: ResourceSearchPage,
  ): Promise<void>;
}

interface QueuedBudgetReservation {
  readonly taskLease: TaskLease;
  readonly turnLease: string;
  readonly consumption: TrustedToolConsumption;
  travelPrepared?: boolean;
}

export function createToolRegistry(dependencies: ToolRegistryDependencies) {
  const queuedReservations = new Map<string, QueuedBudgetReservation>();
  // Admission can happen while an older batch is still walking. Recheck the
  // trusted starting position before dispatch without charging a tool call.
  const prepareTravel = (id: string, actual: number): number | string => {
    const reservation = queuedReservations.get(id);
    if (!reservation) return "travel reservation is unavailable";
    const { taskLease, turnLease, consumption } = reservation;
    const reserved = consumption.horizontalTravel ?? 0;
    const extra = Math.max(0, actual - reserved);
    const result = dependencies.budget.reserveExtraQueuedTravel(taskLease, turnLease, extra);
    if (!result.ok) return result.reason;
    if (!queuedReservations.has(id)) {
      // A synchronous budget observer cancelled while the extra charge was
      // being published. The cancellation already refunded the original leg.
      if (extra > 0)
        dependencies.budget.refundQueuedActions(taskLease, { horizontalTravel: extra }, turnLease);
      return "travel reservation was cancelled";
    }
    reservation.travelPrepared = true;
    consumption.horizontalTravel = reserved + extra;
    // Future legs reserve capacity but cannot trigger this leg's confirmation.
    let travel = dependencies.budget.unconfirmedTravel();
    for (const sibling of queuedReservations.values()) {
      if (
        sibling !== reservation &&
        sibling.taskLease.id === taskLease.id &&
        sibling.taskLease.startedAt === taskLease.startedAt
      ) {
        travel -= sibling.consumption.horizontalTravel ?? 0;
      }
    }
    return Math.max(consumption.horizontalTravel, travel);
  };
  dependencies.actionQueue.subscribe((event) => {
    const item = event.item;
    const reservation = queuedReservations.get(item.id);
    if (!reservation) return;
    // "running" means claimed, not dispatched. Only explicit pre-dispatch
    // outcomes may release travel. A timeout or interruption can follow real movement.
    const beforeMovement =
      (item.kind === "move_to" || item.kind === "follow_owner") && !reservation.travelPrepared;
    // A suspended claim is discarded on resume. A suspended waiting item
    // may still run, so keep its reservation until explicitly cancelled.
    const interruptedBeforeDispatch =
      item.status === "suspended" && item.startedAt !== undefined && beforeMovement;
    if (
      item.status === "waiting" ||
      item.status === "running" ||
      (item.status === "suspended" && !interruptedBeforeDispatch)
    )
      return;
    queuedReservations.delete(item.id);
    const { taskLease, turnLease, consumption } = reservation;
    if (
      interruptedBeforeDispatch ||
      (item.status === "cancelled" && (item.startedAt === undefined || beforeMovement))
    ) {
      dependencies.budget.refundQueuedActions(taskLease, consumption, turnLease);
    } else if (
      (event.notDispatched || item.status === "waiting_permission") &&
      consumption.horizontalTravel
    ) {
      dependencies.budget.refundQueuedActions(
        taskLease,
        { horizontalTravel: consumption.horizontalTravel },
        turnLease,
      );
    }
  });
  let observedSnapshot: WorldSnapshot | undefined;
  let observedBlockGeneration: number | undefined;
  let observedBlockTurnLease: string | undefined;
  let trustedObservationEpoch = 0n;
  const observedBlocks = new Map<string, InspectedBlock>();
  const rotateTrustedObservationEpoch = (): void => {
    trustedObservationEpoch += 1n;
    observedBlocks.clear();
    observedSnapshot = undefined;
  };
  const beginObservationEpoch = (lease: string): void => {
    if (observedBlockTurnLease === lease) return;
    observedBlockTurnLease = lease;
    rotateTrustedObservationEpoch();
    try {
      dependencies.minecraft.getResourceReader?.().bindTurn(lease);
    } catch {
      /* Optional/not connected readers grant no observations. */
    }
  };
  const currentWorldGeneration = (): number => {
    const generation = dependencies.worldGeneration();
    if (!Number.isSafeInteger(generation) || generation < 0) {
      throw new Error("trusted world generation is unavailable");
    }
    if (observedBlockGeneration !== generation) {
      observedBlockGeneration = generation;
      rotateTrustedObservationEpoch();
    }
    return generation;
  };
  const captureTrustedObservation = (): TrustedObservationToken => {
    const worldGeneration = currentWorldGeneration();
    return { epoch: trustedObservationEpoch, worldGeneration };
  };
  const assertTrustedObservation = (
    token: TrustedObservationToken,
    worldChangedMessage: string,
  ): void => {
    if (currentWorldGeneration() !== token.worldGeneration) {
      throw new Error(worldChangedMessage);
    }
    if (trustedObservationEpoch !== token.epoch) {
      throw new Error("trusted observation expired");
    }
  };
  const rememberObservedBlocks = (
    blocks:
      | readonly {
          readonly name: string;
          readonly position: Vec3;
          readonly properties?: Readonly<Record<string, string | number | boolean>>;
        }[]
      | undefined,
    token: TrustedObservationToken,
    worldChangedMessage: string,
  ): void => {
    assertTrustedObservation(token, worldChangedMessage);
    for (const block of blocks ?? []) {
      observedBlocks.set(positionKey(block.position), {
        name: block.name,
        position: structuredClone(block.position),
        properties: structuredClone(block.properties ?? {}),
      });
    }
  };
  const blockObservationIsFresh = (token: TrustedObservationToken) => () => {
    try {
      assertTrustedObservation(token, "world changed during block report");
      return true;
    } catch {
      return false;
    }
  };
  const observeSnapshot = (
    snapshot: WorldSnapshot,
    token: TrustedObservationToken,
  ): WorldSnapshot => {
    assertTrustedObservation(token, "world changed during trusted snapshot");
    const trusted = structuredClone(snapshot);
    observedSnapshot = trusted;
    rememberObservedBlocks(trusted.nearbyBlocks, token, "world changed during trusted snapshot");
    dependencies.observeSnapshot?.(structuredClone(trusted));
    return trusted;
  };
  const readSnapshot = async (worldGeneration: number): Promise<WorldSnapshot> => {
    const snapshot: unknown = await dependencies.minecraft.snapshot(dependencies.ownerUsername());
    if (currentWorldGeneration() !== worldGeneration) {
      throw new Error("world changed during trusted snapshot");
    }
    if (!isTrustedWorldSnapshot(snapshot)) throw new Error("trusted snapshot is unavailable");
    return structuredClone(snapshot);
  };
  const takeSnapshot = async (token: TrustedObservationToken): Promise<WorldSnapshot> => {
    assertTrustedObservation(token, "world changed during trusted snapshot");
    const snapshot = await readSnapshot(token.worldGeneration);
    assertTrustedObservation(token, "world changed during trusted snapshot");
    return observeSnapshot(snapshot, token);
  };
  const currentSnapshot = (token: TrustedObservationToken): WorldSnapshot | undefined => {
    assertTrustedObservation(token, "world changed during trusted observation");
    const snapshot = dependencies.latestSnapshot?.() ?? observedSnapshot;
    if (snapshot === undefined) return undefined;
    return structuredClone(snapshot);
  };
  const isObservedBlockPosition = (position: Vec3, token: TrustedObservationToken): boolean => {
    assertTrustedObservation(token, "world changed during block observation");
    return observedBlocks.has(positionKey(position));
  };
  const scheduleImmatureWheatObservations = (blocks: readonly InspectedBlock[]): boolean => {
    if (dependencies.onImmatureWheatObserved === undefined) return false;
    const immature = blocks.filter(isImmatureWheat);
    for (const block of immature) {
      dependencies.onImmatureWheatObserved(structuredClone(block.position));
    }
    return immature.length > 0;
  };

  const consume = (
    kind: ToolActionKind,
    lease: string,
    trustedConsumption: TrustedToolConsumption = {},
  ): ToolResult | undefined => {
    const result = dependencies.budget.consume(kind, lease, trustedConsumption);
    if (!result.ok) return errorResult(result.reason);
    beginObservationEpoch(lease);
    return undefined;
  };
  const consumeQueueControl = (lease: string): ToolResult | undefined => {
    const result = dependencies.budget.consumeQueueControl(lease);
    if (!result.ok) return errorResult(result.reason);
    beginObservationEpoch(lease);
    return undefined;
  };
  // Charge the admitted call first. A mismatch produces neither a game request
  // nor an observation. Only the model may issue a corrected call under this lease.
  const checkBlockFilter = (lease: string, names?: readonly string[]): ToolResult | undefined => {
    const expected = dependencies.budget.queryBlockFilter(lease);
    if (expected && (names?.length !== 1 || canonicalIdentifier(names[0]!) !== expected)) {
      return errorResult(
        `BLOCK_QUERY_MISMATCH: 本次只查 ${expected}，尚未执行查询。请按当前原话核对种类与距离，在剩余额度内重新选择参数。之前的结果不能证明本次有无。`,
      );
    }
    return undefined;
  };
  const checkLease = (
    lease: string,
    requiredActions: readonly ToolActionKind[],
  ): ToolResult | undefined => {
    const result = dependencies.budget.checkLease(lease);
    if (!result.ok) return errorResult(result.reason);
    const authorized = new Set(dependencies.budget.authorizedActions(lease));
    if (requiredActions.some((action) => !authorized.has(action))) {
      return errorResult("tool action is not allowed");
    }
    beginObservationEpoch(lease);
    return undefined;
  };
  const validateDirectActionAdmission = (
    action: GameAction,
    lease: string,
    initialWorldGeneration?: number,
  ):
    | {
        readonly taskLease: import("../safety/taskBudget.js").TaskLease;
        readonly worldGeneration: number;
      }
    | ToolResult => {
    const invalidLease = checkLease(lease, [action.kind]);
    if (invalidLease) return invalidLease;
    const taskLease = dependencies.budget.currentTaskLease(lease);
    if (!taskLease) return errorResult("tool turn lease is invalid");
    let worldGeneration: number;
    try {
      worldGeneration = currentWorldGeneration();
    } catch (error) {
      return errorResult(safeMessage(error));
    }
    if (initialWorldGeneration !== undefined && worldGeneration !== initialWorldGeneration) {
      return errorResult("world changed during direct action admission");
    }
    if (
      dependencies.isDirectActionAllowedForFarmingPermission?.({
        taskLease,
        worldGeneration,
        action,
      }) === false
    ) {
      return errorResult("action is not permitted during farming permission flow");
    }
    // The initial admission covers safety and position reads before the final
    // cost is known. Later checks and charges share the same timed request.
    dependencies.budget.admitTool(lease);
    return { taskLease, worldGeneration };
  };
  const runAction = async (inputAction: GameAction, lease: string): Promise<ToolResult> => {
    const action = canonicalizeActionIdentifiers(
      inputAction.kind === "say"
        ? { ...inputAction, message: publicModelSpeech(inputAction.message) }
        : inputAction,
    );
    const initialAdmission = validateDirectActionAdmission(action, lease);
    if ("text" in initialAdmission) return initialAdmission;
    const finalAdmission = () =>
      validateDirectActionAdmission(action, lease, initialAdmission.worldGeneration);
    const failAttempt = (message: string): ToolResult =>
      consume(action.kind, lease) ?? errorResult(message);
    if (isOreDig(action)) return failAttempt(ORE_CONFIRM_REQUIRED);
    let speechPermit: PublicSpeechPermit | undefined;
    if (inputAction.kind === "say" && dependencies.preparePublicSpeech) {
      try {
        const permit = dependencies.preparePublicSpeech({
          ...initialAdmission,
          turnLease: lease,
          message: inputAction.message,
        });
        if (!permit || !permit.isLive()) return failAttempt("public speech is not permitted");
        speechPermit = permit;
        if (permit.coordinatesRequested && action.kind === "say") {
          action.message = publicModelSpeech(inputAction.message, true);
        }
      } catch {
        return failAttempt("public speech is not permitted");
      }
    }
    let observation: TrustedObservationToken | undefined;
    let baseContext: SafetyContext;
    try {
      observation =
        action.kind === "move_to" || action.kind === "follow_owner"
          ? captureTrustedObservation()
          : undefined;
      baseContext = await dependencies.safetyContextProvider();
      if (observation) {
        assertTrustedObservation(observation, "world changed during trusted observation");
      }
    } catch (error) {
      const admission = finalAdmission();
      if ("text" in admission) return admission;
      return failAttempt(safeMessage(error));
    }
    const initialContext = actionContext(baseContext, action, dependencies.budget);
    let horizontalTravel: number | undefined;
    let finalAdmissionResult: ReturnType<typeof finalAdmission> | undefined;
    if (action.kind === "move_to" || action.kind === "follow_owner") {
      let snapshot: WorldSnapshot;
      try {
        if (!observation) throw new Error("trusted observation is unavailable");
        snapshot = await takeSnapshot(observation);
        assertTrustedObservation(observation, "world changed during trusted snapshot");
      } catch (error) {
        const admission = finalAdmission();
        if ("text" in admission) return admission;
        return failAttempt(safeMessage(error));
      }
      finalAdmissionResult = finalAdmission();
      if ("text" in finalAdmissionResult) return finalAdmissionResult;
      const botPosition = snapshotPosition(snapshot, "botPosition");
      const destination =
        action.kind === "move_to" ? action.position : snapshotPosition(snapshot, "ownerPosition");
      if (!isTrustedPosition(botPosition) || !isTrustedPosition(destination)) {
        return failAttempt("trusted movement distance is unavailable");
      }
      baseContext = { ...baseContext, botPosition };
      horizontalTravel = trustedTravel(botPosition, destination);
      if (!Number.isFinite(horizontalTravel)) {
        return failAttempt("trusted movement distance is unavailable");
      }
    }
    const admission = finalAdmissionResult ?? finalAdmission();
    if ("text" in admission) return admission;
    if (
      dependencies.executor.walkRoute(admission.taskLease, action, baseContext.botPosition) ===
      "denied"
    )
      return failAttempt(WALK_TARGET_MISMATCH);
    const exhausted = consume(action.kind, lease, {
      ...(isBlockChangeKind(action.kind) ? { blockChanges: 1 as const } : {}),
      ...(horizontalTravel === undefined ? {} : { horizontalTravel }),
      dangerousOperations: classifyActionRisk(action, initialContext).dangerousOperations,
    });
    if (exhausted) return exhausted;
    if (horizontalTravel !== undefined)
      dependencies.budget.recordHorizontalTravel(horizontalTravel);
    try {
      const context = {
        ...actionContext(baseContext, action, dependencies.budget),
        taskLease: admission.taskLease,
        worldGeneration: admission.worldGeneration,
        prepaidActionCosts: { toolCalls: 1, blockChanges: isBlockChangeKind(action.kind) ? 1 : 0 },
        // A pending confirmation releases this reservation. Approval charges
        // the full distance from the bot's then-current position.
        ...(horizontalTravel === undefined ? {} : { reservedHorizontalTravel: 0 }),
      };
      const result = await dependencies.executor.execute(
        action,
        context,
        action.kind === "say"
          ? {
              isLive: () => !("text" in finalAdmission()) && (speechPermit?.isLive() ?? true),
            }
          : undefined,
      );
      if (
        horizontalTravel !== undefined &&
        (result.status === "denied" ||
          result.status === "confirmation_required" ||
          result.status === "confirmation_invalid")
      ) {
        dependencies.budget.refundQueuedActions(admission.taskLease, { horizontalTravel }, lease);
      }
      if (result.status === "completed" && speechPermit) {
        try {
          if (speechPermit.isLive()) speechPermit.onSent();
        } catch {
          /* A completed publication must not become a retryable tool failure. */
        }
      }
      return toToolResult(result);
    } catch (error) {
      return errorResult(safeMessage(error));
    }
  };

  const enqueueActions = async (
    specs: readonly QueuedActionSpec[],
    lease: string,
  ): Promise<ToolResult> => {
    const actionKinds = specs.map((spec) => spec.kind);
    const taskLease = dependencies.budget.currentTaskLease(lease);
    const failAttempt = (message: string): ToolResult =>
      consumeQueueControl(lease) ?? errorResult(message);
    if (taskLease && dependencies.actionQueue.hasPendingConfirmation(taskLease)) {
      return failAttempt("waiting for owner confirmation");
    }
    const minimumConsumption = {
      blockChanges: actionKinds.filter(isBlockChangeKind).length,
    };
    const lowerBound = dependencies.budget.preflightQueuedActions(
      actionKinds,
      lease,
      minimumConsumption,
    );
    if (!lowerBound.ok) {
      if (lowerBound.reason !== "tool call budget exhausted") {
        return errorResult(lowerBound.reason);
      }
      const reserved = dependencies.budget.consumeQueuedActions(
        actionKinds,
        lease,
        minimumConsumption,
      );
      return errorResult(reserved.ok ? lowerBound.reason : reserved.reason);
    }
    if (!taskLease) return errorResult("tool turn lease is invalid");
    const actions = specs.map((spec) =>
      canonicalizeActionIdentifiers(queuedActionSpecToGameAction(spec)),
    );
    if (actions.some(isOreDig)) return failAttempt(ORE_CONFIRM_REQUIRED);
    // A future harvest is not evidence that the crop space is empty now.
    if (
      specs.some(
        (plant) =>
          plant.kind === "plant_crop" &&
          specs.some(
            (harvest) =>
              (harvest.kind === "harvest_crop" ||
                (harvest.kind === "dig_block" &&
                  canonicalIdentifier(harvest.blockName) === "wheat")) &&
              harvest.x === plant.x &&
              harvest.y === plant.y + 1 &&
              harvest.z === plant.z,
          ),
      )
    )
      return failAttempt("RESOURCE_REOBSERVE_BEFORE_REPLANT");
    let preflightObservation: TrustedObservationToken;
    let snapshot: WorldSnapshot;
    let baseContext: SafetyContext;
    let worldGeneration: number;
    try {
      preflightObservation = captureTrustedObservation();
      snapshot = await readSnapshot(preflightObservation.worldGeneration);
      assertTrustedObservation(preflightObservation, "world changed during trusted snapshot");
      baseContext = await dependencies.safetyContextProvider();
      assertTrustedObservation(preflightObservation, "world changed during trusted observation");
      worldGeneration = preflightObservation.worldGeneration;
    } catch (error) {
      return failAttempt(safeMessage(error));
    }
    // A previous batch may have reached confirmation while the snapshot was read.
    if (dependencies.actionQueue.hasPendingConfirmation(taskLease)) {
      return failAttempt("waiting for owner confirmation");
    }
    const trustedBlocksByPosition = new Map<string, InspectedBlock>();
    if (observedBlockTurnLease === lease) {
      for (const block of observedBlocks.values()) {
        trustedBlocksByPosition.set(positionKey(block.position), structuredClone(block));
      }
    }
    for (const block of snapshot.nearbyBlocks ?? []) {
      trustedBlocksByPosition.set(positionKey(block.position), {
        name: block.name,
        position: structuredClone(block.position),
        properties: {},
      });
    }
    const trustedBlocks = [...trustedBlocksByPosition.values()];
    const trustedObservationKey = observationKey(snapshot, worldGeneration);
    if (
      actions.some(
        (action) =>
          dependencies.isActionAllowedForTimeoutFallback?.({
            taskLease,
            worldGeneration,
            action,
          }) === false,
      )
    ) {
      return failAttempt("action is not permitted during farming permission timeout fallback");
    }
    if (
      baseContext.wheatFarmingAllowed !== true &&
      actions.some((action) => action.kind === "till_soil" || action.kind === "plant_crop")
    ) {
      return failAttempt("Wheat farming permission is required");
    }
    const admissions: QueueAdmission[] = [];
    const priorTaskTravel = dependencies.budget.unconfirmedTravel();
    if (
      actions.some(
        (action) =>
          (action.kind === "till_soil" || action.kind === "plant_crop") &&
          !isWithinFarmingReach(snapshot.botPosition, action.position),
      )
    )
      return failAttempt("FARMING_TARGET_OUT_OF_REACH");

    let simulatedPosition = structuredClone(snapshot.botPosition);
    let horizontalTravel = 0;
    let blockChanges = 0;
    let dangerousOperations = 0;
    const itemConsumptions: TrustedToolConsumption[] = [];
    for (const [index, action] of actions.entries()) {
      if (dependencies.executor.walkRoute(taskLease, action, simulatedPosition) === "denied")
        return failAttempt(WALK_TARGET_MISMATCH);
      let itemTravel = 0;
      const itemBlockChanges: 0 | 1 = isBlockChangeKind(action.kind) ? 1 : 0;
      blockChanges += itemBlockChanges;
      if (action.kind === "move_to" || action.kind === "follow_owner") {
        const destination =
          action.kind === "move_to" ? action.position : snapshotPosition(snapshot, "ownerPosition");
        if (!isTrustedPosition(destination)) {
          return failAttempt("trusted movement distance is unavailable");
        }
        const distance = trustedTravel(simulatedPosition, destination);
        if (!Number.isFinite(distance)) {
          return failAttempt("trusted movement distance is unavailable");
        }
        itemTravel += distance;
        horizontalTravel += distance;
        simulatedPosition = { ...destination };
      }
      if (action.kind === "approach_food_fish") {
        const target = foodFishTarget(snapshot, action.entityId);
        if (!target) {
          return failAttempt("food fish entity ID is not present in the latest snapshot");
        }
        const distance = trustedTravel(simulatedPosition, target.position);
        if (!Number.isFinite(distance)) {
          return failAttempt("trusted movement distance is unavailable");
        }
        itemTravel += distance;
        horizontalTravel += distance;
        simulatedPosition = { ...target.position };
      }
      if (action.kind === "collect_dropped" && !hasDroppedItem(snapshot, action.entityId)) {
        return failAttempt("dropped entity ID is not present in the latest snapshot");
      }
      if (action.kind === "attack_food_fish") {
        const target = foodFishTarget(snapshot, action.entityId);
        if (!target) {
          return failAttempt("food fish entity ID is not present in the latest snapshot");
        }
        if (
          Math.hypot(
            target.position.x - simulatedPosition.x,
            target.position.y - simulatedPosition.y,
            target.position.z - simulatedPosition.z,
          ) > FOOD_FISH_ATTACK_REACH
        ) {
          return failAttempt("food fish is out of reach in the latest snapshot");
        }
      }
      const itemDangerousOperations = classifyActionRisk(
        action,
        actionContext(baseContext, action, dependencies.budget),
      ).dangerousOperations;
      dangerousOperations += itemDangerousOperations;
      admissions.push({
        taskLease,
        worldGeneration,
        action,
        summary: specs[index]!.summary,
        trustedObservationKey,
        ...(action.kind === "move_to" || action.kind === "follow_owner"
          ? {
              travel: {
                prepareTravel,
                reservedHorizontalTravel: itemTravel,
                estimatedTravelDistance: priorTaskTravel + horizontalTravel,
              },
            }
          : {}),
      });
      itemConsumptions.push({
        blockChanges: itemBlockChanges,
        horizontalTravel: itemTravel,
        dangerousOperations: itemDangerousOperations,
      });
    }
    const trustedConsumption = { blockChanges, horizontalTravel, dangerousOperations };
    const preflight = dependencies.budget.preflightQueuedActions(
      actionKinds,
      lease,
      trustedConsumption,
    );
    if (!preflight.ok) {
      if (preflight.reason !== "tool call budget exhausted") {
        return errorResult(preflight.reason);
      }
      const reserved = dependencies.budget.consumeQueuedActions(
        actionKinds,
        lease,
        trustedConsumption,
      );
      return errorResult(reserved.ok ? preflight.reason : reserved.reason);
    }

    if (actions.some((action) => action.kind === "dig_block" || action.kind === "place_block")) {
      const decision = validateBlockPlan({
        actions,
        allowedActions: actionKinds,
        allowedDigMaterials: trustedBlocks.map((block) => block.name),
        allowedPlaceMaterials: snapshot.inventorySummary
          .filter((item) => item.count > 0)
          .map((item) => item.name),
        trustedBlocks,
        snapshot,
        safetyContext: {
          owner: baseContext.owner,
          ...(baseContext.spawn === undefined ? {} : { spawn: baseContext.spawn }),
        },
        authorization: {
          center: snapshot.botPosition,
          maxHorizontalDistance: 64,
          minY: -64,
          maxY: 319,
        },
      });
      if (!decision.ok) return errorResult(decision.reason);
    }

    try {
      dependencies.actionQueue.assertBatchCanEnqueue(admissions);
    } catch (error) {
      return errorResult(safeMessage(error));
    }
    const reserved = dependencies.budget.consumeQueuedActions(
      actionKinds,
      lease,
      trustedConsumption,
    );
    if (!reserved.ok) return errorResult(reserved.reason);
    beginObservationEpoch(lease);
    try {
      const observation = captureTrustedObservation();
      if (observation.worldGeneration !== worldGeneration) {
        throw new Error("world changed during trusted snapshot");
      }
      observeSnapshot(snapshot, observation);
      const queued = dependencies.actionQueue.enqueueBatch(admissions, (ids) => {
        ids.forEach((id, index) => {
          queuedReservations.set(id, {
            taskLease: { ...taskLease },
            turnLease: lease,
            consumption: itemConsumptions[index]!,
          });
        });
      });
      return { text: stringify({ status: "queued", count: queued.length }) };
    } catch (error) {
      // Observation and batch admission are atomic with respect to physical work.
      dependencies.budget.refundQueuedActions(taskLease, trustedConsumption, lease);
      return errorResult(safeMessage(error));
    }
  };

  const observeMaintenance = async (
    blocks: readonly InspectedBlock[],
    token: TrustedObservationToken,
    observedAt: number,
    lease: string,
    source?: "resource_page",
  ): Promise<void> => {
    if (!dependencies.observeResourceBlocks) return;
    const taskId = dependencies.budget.currentTaskLease(lease)?.id;
    const isCurrent = () => {
      try {
        assertTrustedObservation(token, "RESOURCE_REFERENCE_STALE");
        return taskId !== undefined && dependencies.budget.currentTaskLease(lease)?.id === taskId;
      } catch {
        return false;
      }
    };
    if (!isCurrent()) throw new Error("RESOURCE_REFERENCE_STALE");
    await dependencies.observeResourceBlocks({
      blocks,
      ...(source === "resource_page" ? { fromResourcePage: true as const } : {}),
      observedAt,
      worldGeneration: token.worldGeneration,
      isCurrent,
    });
    if (!isCurrent()) throw new Error("RESOURCE_REFERENCE_STALE");
  };
  const reportQuery = (
    kind: string,
    args: unknown,
    result: unknown,
    lease: string,
    isFresh = () => true,
  ): void => {
    const taskLease = dependencies.budget.currentTaskLease(lease);
    if (!taskLease) return;
    const fact = publicQueryFact(kind, args, result);
    const onPage = kind === "minecraft_search_resources" ? dependencies.onResourcePage : undefined;
    if (!fact && !onPage) return;
    const worldGeneration = currentWorldGeneration();
    if (fact)
      dependencies.onQueryFact?.({
        taskLease,
        worldGeneration,
        turnLease: lease,
        fact,
        isFresh,
      });
    if (!onPage) return;
    try {
      // The reader already verified each candidate. Recheck the exact page after
      // other observers and pass a separate parsed copy to the optional cache.
      const page = resourceSearchPageSchema.safeParse(result);
      if (
        !page.success ||
        (page.data.status !== "ready" && page.data.status !== "partial") ||
        !isFresh()
      )
        return;
      const current = dependencies.budget.currentTaskLease(lease);
      if (
        !current ||
        current.id !== taskLease.id ||
        current.startedAt !== taskLease.startedAt ||
        currentWorldGeneration() !== worldGeneration
      )
        return;
      void Promise.resolve(onPage({ page: page.data, worldGeneration })).catch(() => undefined);
    } catch {
      // Landmark persistence cannot change an already verified tool result.
    }
  };
  const resourceTools = createResourceTools({
    ...(dependencies.craftingProgress ? { craftingProgress: dependencies.craftingProgress } : {}),
    reportQuery,
    budget: dependencies.budget,
    reader: () => {
      const reader = dependencies.minecraft.getResourceReader?.();
      if (!reader) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
      return reader;
    },
    observeTrusted: {
      capture: (lease) => {
        beginObservationEpoch(lease);
        const task = dependencies.budget.currentTaskLease(lease);
        if (!task) throw new Error("RESOURCE_REFERENCE_STALE");
        return {
          ...captureTrustedObservation(),
          turnLease: lease,
          taskId: task.id,
          observedAt: Date.now(),
        };
      },
      assertCurrent: (token) => {
        assertTrustedObservation(token, "RESOURCE_REFERENCE_STALE");
        if (dependencies.budget.currentTaskLease(token.turnLease)?.id !== token.taskId)
          throw new Error("RESOURCE_REFERENCE_STALE");
      },
      rememberCandidates: (token, page) => {
        if (dependencies.budget.currentTaskLease(token.turnLease)?.id !== token.taskId)
          throw new Error("RESOURCE_REFERENCE_STALE");
        rememberObservedBlocks(
          page.candidates.map((candidate) => ({
            name: candidate.blockName,
            position: candidate.position,
            properties: candidate.properties,
          })),
          token,
          "RESOURCE_REFERENCE_STALE",
        );
        scheduleImmatureWheatObservations(
          page.candidates.map((candidate) => ({
            name: candidate.blockName,
            position: candidate.position,
            properties: candidate.properties,
          })),
        );
      },
      observeCandidates: (token, page) =>
        observeMaintenance(
          page.candidates.map((candidate) => ({
            name: candidate.blockName,
            position: candidate.position,
            properties: candidate.properties,
          })),
          token,
          token.observedAt,
          token.turnLease,
          "resource_page",
        ),
      reportMatureWheatSearch: (token) => {
        assertTrustedObservation(token, "RESOURCE_REFERENCE_STALE");
        const taskLease = dependencies.budget.currentTaskLease(token.turnLease);
        if (taskLease?.id !== token.taskId) throw new Error("RESOURCE_REFERENCE_STALE");
        dependencies.onMatureWheatSearch?.({ taskLease, worldGeneration: token.worldGeneration });
      },
    },
  });
  const registry = {
    ...resourceTools,
    minecraft_ask_owner: {
      description:
        "Ask the current trusted owner one concise question for a location hint, material help or goal clarification. Sends owner chat, cancels remaining physical work and ends this tool turn after cleanup. It does not grant permission, authenticate a world or prove promised materials were received. Resume only after a fresh trusted answer and new observation; original task costs and deadline remain.",
      schema: z.strictObject({
        ...leaseShape,
        purpose: questionPurposeSchema,
        question: z.string().min(1).max(240),
      }),
      execute: async (input: {
        turnLease: string;
        purpose: import("../companion/questionCoordinator.js").QuestionInput["purpose"];
        question: string;
      }): Promise<ToolResult> => {
        const invalid = consume("ask_owner", input.turnLease);
        if (invalid) return invalid;
        if (!dependencies.askOwner) return errorResult("RESOURCE_QUESTION_UNAVAILABLE");
        try {
          await dependencies.askOwner(input);
          return { text: stringify({ status: "waiting_owner" }) };
        } catch {
          return errorResult("RESOURCE_QUESTION_UNAVAILABLE");
        }
      },
    },
    minecraft_get_state: {
      description:
        "Read the current bounded Minecraft state, including currently tracked entities such as cod/salmon. This is not an exhaustive loaded-chunk entity search; missing or empty entities do not prove global absence. Read only, with no movement or new physical authority.",
      schema: emptySchema,
      execute: async ({ turnLease: lease }: { turnLease: string }): Promise<ToolResult> => {
        const exhausted = consume("get_state", lease);
        if (exhausted) return exhausted;
        try {
          const observation = captureTrustedObservation();
          const snapshot = await takeSnapshot(observation);
          assertTrustedObservation(observation, "world changed during trusted snapshot");
          reportQuery("minecraft_get_state", {}, snapshot, lease, () => {
            try {
              assertTrustedObservation(observation, "world changed during query report");
              return true;
            } catch {
              return false;
            }
          });
          return { text: stringify(snapshot) };
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_find_block: {
      description:
        "Find one loaded block by its exact Minecraft identifier within maxDistance from the exact current bot position. Use the bare registry name for vanilla blocks, with no category prefix. An incomplete search error is not proof of absence; use a bounded plural query for truncated coverage.",
      schema: z
        .object({
          blockName: identifier,
          maxDistance: z.number().int().min(1).max(64),
          ...leaseShape,
        })
        .strict(),
      execute: async ({
        blockName,
        maxDistance,
        turnLease: lease,
      }: {
        blockName: string;
        maxDistance: number;
        turnLease: string;
      }): Promise<ToolResult> => {
        const exhausted = consume("find_block", lease);
        if (exhausted) return exhausted;
        const mismatch = checkBlockFilter(lease, [blockName]);
        if (mismatch) return mismatch;
        try {
          const observation = captureTrustedObservation();
          const snapshot = await takeSnapshot(observation);
          assertTrustedObservation(observation, "world changed during block observation");
          const canonicalBlockName = canonicalIdentifier(blockName);
          const rawPosition: unknown = await dependencies.minecraft.findBlock(
            canonicalBlockName,
            maxDistance,
          );
          assertTrustedObservation(observation, "world changed during block observation");
          if (rawPosition === null) {
            reportQuery(
              "minecraft_find_block",
              { blockName, maxDistance },
              { position: null },
              lease,
              blockObservationIsFresh(observation),
            );
            return { text: stringify({ position: null }) };
          }
          const position = parseStrictPosition(rawPosition);
          if (!position || !positionIsWithinDistance(position, snapshot.botPosition, maxDistance)) {
            return errorResult("trusted block search is unavailable");
          }
          rememberObservedBlocks(
            [{ name: canonicalBlockName, position, properties: {} }],
            observation,
            "world changed during block observation",
          );
          reportQuery(
            "minecraft_find_block",
            { blockName, maxDistance },
            { position },
            lease,
            blockObservationIsFresh(observation),
          );
          return { text: stringify({ position }) };
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_inspect_block: {
      description:
        "Inspect one exact block position already observed or within 8 blocks of the current bot position. Result light.block and light.sky are raw loaded-block light integers 0..15; null or missing means unknown, not darkness. Cached channels do not prove lighting packets are complete. These are current query facts, not permission or proof of successful planting. Inspect the intended plot's y+1 block for wheat light.",
      schema: positionSchema,
      execute: async ({
        x,
        y,
        z,
        turnLease: lease,
      }: Vec3 & { turnLease: string }): Promise<ToolResult> => {
        const exhausted = consume("inspect_block", lease);
        if (exhausted) return exhausted;
        const position = { x, y, z };
        try {
          const observation = captureTrustedObservation();
          const snapshot = await takeSnapshot(observation);
          assertTrustedObservation(observation, "world changed during block observation");
          if (
            !isObservedBlockPosition(position, observation) &&
            !positionIsWithinDistance(
              position,
              snapshot.botPosition,
              MAX_LOCAL_BLOCK_INSPECTION_DISTANCE,
            )
          ) {
            return errorResult("block position is outside local inspection range");
          }
          const observedAt = Date.now();
          const rawBlock: unknown = await dependencies.minecraft.inspectBlock(position);
          assertTrustedObservation(observation, "world changed during block observation");
          const block = rawBlock === null ? null : parseInspectedBlock(rawBlock);
          if (block === undefined || (block !== null && !samePosition(block.position, position))) {
            return errorResult("trusted block inspection is unavailable");
          }
          if (block !== null) {
            await observeMaintenance([block], observation, observedAt, lease);
            rememberObservedBlocks([block], observation, "world changed during block observation");
          }
          const farmObservationScheduled =
            block !== null && scheduleImmatureWheatObservations([block]);
          assertTrustedObservation(observation, "world changed during block observation");
          reportQuery(
            "minecraft_inspect_block",
            {},
            { block },
            lease,
            blockObservationIsFresh(observation),
          );
          return {
            text: stringify({
              block,
              ...(farmObservationScheduled ? { farmObservationScheduled: true } : {}),
            }),
          };
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_find_blocks: {
      description:
        "Find 1 to 32 loaded blocks by 1 to 8 exact identifiers or one supported narrow tag. For vanilla names use bare registry IDs. Colours are part of the ID (e.g. red_concrete), never a namespace. maxDistance is three-dimensional Euclidean distance from the exact current bot position. truncated:true means candidate coverage is incomplete, even if blocks is empty; it is not proof of absence. No unloaded chunks are read.",
      schema: findBlocksSchema,
      execute: async (input: z.infer<typeof findBlocksSchema>): Promise<ToolResult> => {
        const { maxDistance, maxResults, turnLease: lease } = input;
        const exhausted = consume("find_blocks", lease);
        if (exhausted) return exhausted;
        const mismatch = checkBlockFilter(lease, "names" in input ? input.names : undefined);
        if (mismatch) return mismatch;
        const query =
          "names" in input
            ? { names: input.names.map(canonicalIdentifier), maxDistance, maxResults }
            : { tag: input.tag, maxDistance, maxResults };
        try {
          const observation = captureTrustedObservation();
          const snapshot = await takeSnapshot(observation);
          assertTrustedObservation(observation, "world changed during block observation");
          const observedAt = Date.now();
          const rawResult: unknown = await dependencies.minecraft.findBlocks(query);
          assertTrustedObservation(observation, "world changed during block observation");
          const result = parseBlockSearchResult(rawResult, maxResults);
          if (
            !result ||
            result.blocks.some(
              (block) =>
                !blockMatchesSearch(block, input) ||
                !blockIsWithinDistance(block, snapshot.botPosition, maxDistance),
            )
          ) {
            return errorResult("trusted block search is unavailable");
          }
          await observeMaintenance(result.blocks, observation, observedAt, lease);
          rememberObservedBlocks(
            result.blocks,
            observation,
            "world changed during block observation",
          );
          if ("tag" in input && input.tag === "mature_wheat") {
            const taskLease = dependencies.budget.currentTaskLease(lease);
            if (taskLease) {
              dependencies.onMatureWheatSearch?.({
                taskLease,
                worldGeneration: observation.worldGeneration,
              });
            }
          }
          const farmObservationScheduled = scheduleImmatureWheatObservations(result.blocks);
          assertTrustedObservation(observation, "world changed during block observation");
          reportQuery(
            "minecraft_find_blocks",
            input,
            result,
            lease,
            blockObservationIsFresh(observation),
          );
          return {
            text: stringify({
              ...result,
              ...(farmObservationScheduled ? { farmObservationScheduled: true } : {}),
            }),
          };
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_get_furnace_state: {
      description:
        "Read one observed furnace's bounded input, fuel, output, progress, and supported inventory fuel. An empty furnace fuel slot does not mean the inventory lacks fuel; check supportedInventoryFuel.",
      schema: positionSchema,
      execute: async ({
        x,
        y,
        z,
        turnLease: lease,
      }: Vec3 & { turnLease: string }): Promise<ToolResult> => {
        const exhausted = consume("get_furnace_state", lease);
        if (exhausted) return exhausted;
        const position = { x, y, z };
        try {
          const observation = captureTrustedObservation();
          const snapshot = await takeSnapshot(observation);
          assertTrustedObservation(observation, "world changed during block observation");
          if (!isObservedBlockPosition(position, observation)) {
            return errorResult("block position was not observed");
          }
          const rawFurnace: unknown = await dependencies.minecraft.furnaceSnapshot(position, () => {
            assertTrustedObservation(observation, "world changed during block observation");
            return dependencies.budget.currentTaskLease(lease) !== undefined;
          });
          assertTrustedObservation(observation, "world changed during block observation");
          if (!dependencies.budget.currentTaskLease(lease))
            return errorResult("tool turn has ended");
          const furnace = parseFurnaceSnapshot(rawFurnace);
          if (!furnace || !samePosition(furnace.position, position)) {
            return errorResult("trusted furnace state is unavailable");
          }
          return {
            text: stringify({
              furnace,
              supportedInventoryFuel: supportedSmeltingFuelInInventory(snapshot.inventorySummary),
            }),
          };
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_say: {
      description: "Send a short non-command chat message.",
      schema: z
        .object({
          message: z
            .string()
            .min(1)
            .max(240)
            .refine(
              (message) => !message.trimStart().startsWith("/"),
              "Minecraft commands are not permitted",
            )
            .refine(
              (message) => !/[\u0000-\u001f\u007f]/.test(message),
              "control characters are not permitted",
            ),
          ...leaseShape,
        })
        .strict(),
      execute: async ({
        message,
        turnLease: lease,
      }: {
        message: string;
        turnLease: string;
      }): Promise<ToolResult> => runAction({ kind: "say", message }, lease),
    },
    minecraft_enqueue_actions: {
      description:
        'Atomically append 1 to 64 explicit physical actions to the current private task queue. Never queue ore digs. Only local mining can request owner approval. A queued receipt confirms admission, not physical completion. While valid work remains in progress with no independently verified goal completion or stop condition, return status:"active" and yield; completed/stopped cancels unfinished work. Do not poll, add waits, reissue actions or extend the deadline. Independent stops remain mandatory. Harvest and replant of the same plot require separate batches with fresh observation between them; a future harvest is not a current planting prerequisite. till_soil and plant_crop require current feet-to-target-block-center distance <=3 and integer targets; move closer and observe again in a separate batch. This is a conservative program cap, not vanilla maximum reach. move_to uses a radius-1 block-cell goal, not an exact endpoint; planned horizontalTravel is not proof of actual displacement. After movement, re-observe position and interaction prerequisites.',
      schema: enqueueActionsSchema,
      execute: async ({
        actions,
        turnLease: lease,
      }: {
        actions: QueuedActionSpec[];
        turnLease: string;
      }): Promise<ToolResult> => enqueueActions(actions, lease),
    },
    minecraft_get_action_queue: {
      description:
        'Read the redacted private action queue projection for planning; waiting/running is in progress, not failure. While valid work remains and no independently verified goal completion or stop condition applies, return status:"active" to yield until the existing runner triggers re-observation; do not busy-poll, enqueue waits, reissue actions, or reset the original deadline. Independent stop and safety conditions still apply. Re-observe actual world results after terminal queue status; status alone is not goal proof.',
      schema: emptySchema,
      execute: async ({ turnLease: lease }: { turnLease: string }): Promise<ToolResult> => {
        const exhausted = consumeQueueControl(lease);
        if (exhausted) return exhausted;
        return { text: stringify(dependencies.actionQueue.snapshot()) };
      },
    },
    minecraft_cancel_queued_actions: {
      description: "Cancel only not-yet-started actions owned by the current task lease.",
      schema: emptySchema,
      execute: async ({ turnLease: lease }: { turnLease: string }): Promise<ToolResult> => {
        const exhausted = consumeQueueControl(lease);
        if (exhausted) return exhausted;
        const taskLease = dependencies.budget.currentTaskLease(lease);
        if (!taskLease) return errorResult("tool turn lease is invalid");
        const cancelled = dependencies.actionQueue.cancelWaiting(taskLease, "model_replanned");
        return { text: stringify({ status: "cancelled", count: cancelled }) };
      },
    },
    minecraft_move_to: {
      description:
        "Move WhiteLily using a radius-1 block-cell goal, not an exact endpoint, through the local safety gate. Planned horizontalTravel is not proof of actual displacement; after movement, re-observe position and interaction prerequisites.",
      schema: positionSchema,
      execute: async ({
        x,
        y,
        z,
        turnLease: lease,
      }: Vec3 & { turnLease: string }): Promise<ToolResult> =>
        runAction({ kind: "move_to", position: { x, y, z } }, lease),
    },
    minecraft_follow_owner: {
      description:
        "Follow the configured owner with a gap of 2 to 16 blocks. The distance is the owner gap, not a travel budget. Use 2 when the owner asks WhiteLily to come beside them without specifying a gap.",
      schema: z.object({ distance: z.number().int().min(2).max(16), ...leaseShape }).strict(),
      execute: async ({
        distance,
        turnLease: lease,
      }: {
        distance: number;
        turnLease: string;
      }): Promise<ToolResult> => runAction({ kind: "follow_owner", distance }, lease),
    },
    minecraft_look_at: {
      description: "Turn to exact coordinates.",
      schema: positionSchema,
      execute: async ({
        x,
        y,
        z,
        turnLease: lease,
      }: Vec3 & { turnLease: string }): Promise<ToolResult> =>
        runAction({ kind: "look_at", position: { x, y, z } }, lease),
    },
    minecraft_jump: {
      description: "Perform one jump.",
      schema: emptySchema,
      execute: async ({ turnLease: lease }: { turnLease: string }): Promise<ToolResult> =>
        runAction({ kind: "jump" }, lease),
    },
    minecraft_dig_block: {
      description: "Dig one non-ore block. Ores require local mining preview and owner approval.",
      schema: z.object({ ...positionShape, blockName: identifier, ...leaseShape }).strict(),
      execute: async ({
        x,
        y,
        z,
        blockName,
        turnLease: lease,
      }: {
        x: number;
        y: number;
        z: number;
        blockName: string;
        turnLease: string;
      }): Promise<ToolResult> =>
        runAction({ kind: "dig_block", position: { x, y, z }, blockName }, lease),
    },
    minecraft_place_block: {
      description: "Place one block through the local safety gate.",
      schema: z.object({ ...positionShape, blockName: identifier, ...leaseShape }).strict(),
      execute: async ({
        x,
        y,
        z,
        blockName,
        turnLease: lease,
      }: {
        x: number;
        y: number;
        z: number;
        blockName: string;
        turnLease: string;
      }): Promise<ToolResult> =>
        runAction({ kind: "place_block", position: { x, y, z }, blockName }, lease),
    },
    minecraft_craft_item: {
      description: "Craft a bounded item count.",
      schema: z.object({ itemName: identifier, count, ...leaseShape }).strict(),
      execute: async ({
        itemName,
        count: itemCount,
        turnLease: lease,
      }: {
        itemName: string;
        count: number;
        turnLease: string;
      }): Promise<ToolResult> =>
        runAction({ kind: "craft_item", itemName, count: itemCount }, lease),
    },
    minecraft_smelt_item: {
      description:
        "Smelt a bounded item count and automatically insert the minimum supported fuel from inventory.",
      schema: z.object({ itemName: identifier, count, ...leaseShape }).strict(),
      execute: async ({
        itemName,
        count: itemCount,
        turnLease: lease,
      }: {
        itemName: string;
        count: number;
        turnLease: string;
      }): Promise<ToolResult> =>
        runAction({ kind: "smelt_item", itemName, count: itemCount }, lease),
    },
    minecraft_collect_dropped: {
      description: "Collect one item entity authorized by the latest snapshot.",
      schema: z.object({ entityId, ...leaseShape }).strict(),
      execute: async ({
        entityId: droppedId,
        turnLease: lease,
      }: {
        entityId: number;
        turnLease: string;
      }): Promise<ToolResult> => {
        const action: GameAction = { kind: "collect_dropped", entityId: droppedId };
        const initialAdmission = validateDirectActionAdmission(action, lease);
        if ("text" in initialAdmission) return initialAdmission;
        const finalAdmission = () =>
          validateDirectActionAdmission(action, lease, initialAdmission.worldGeneration);
        const failAttempt = (message: string): ToolResult =>
          consume(action.kind, lease) ?? errorResult(message);
        let observation: TrustedObservationToken;
        let context: SafetyContext;
        try {
          observation = captureTrustedObservation();
          context = actionContext(
            await dependencies.safetyContextProvider(),
            action,
            dependencies.budget,
          );
          assertTrustedObservation(observation, "world changed during trusted observation");
        } catch (error) {
          const admission = finalAdmission();
          if ("text" in admission) return admission;
          return failAttempt(safeMessage(error));
        }
        const admission = finalAdmission();
        if ("text" in admission) return admission;
        const exhausted = consume(action.kind, lease, {
          dangerousOperations: classifyActionRisk(action, context).dangerousOperations,
        });
        if (exhausted) return exhausted;
        try {
          if (!hasDroppedItem(currentSnapshot(observation), droppedId))
            return errorResult("dropped entity ID is not present in the latest snapshot");
        } catch (error) {
          return errorResult(safeMessage(error));
        }
        try {
          return toToolResult(
            await dependencies.executor.execute(action, {
              ...context,
              taskLease: initialAdmission.taskLease,
            }),
          );
        } catch (error) {
          return errorResult(safeMessage(error));
        }
      },
    },
    minecraft_equip_item: {
      description: "Equip one inventory item to a bounded destination.",
      schema: z
        .object({
          itemName: identifier,
          destination: z.enum(["hand", "head", "torso", "legs", "feet"]),
          ...leaseShape,
        })
        .strict(),
      execute: async ({
        itemName,
        destination,
        turnLease: lease,
      }: {
        itemName: string;
        destination: "hand" | "head" | "torso" | "legs" | "feet";
        turnLease: string;
      }): Promise<ToolResult> => runAction({ kind: "equip_item", itemName, destination }, lease),
    },
    minecraft_attack_hostile: {
      description: "Attack one hostile entity authorized by Minecraft.",
      schema: z.object({ entityId, ...leaseShape }).strict(),
      execute: async ({
        entityId: hostileId,
        turnLease: lease,
      }: {
        entityId: number;
        turnLease: string;
      }): Promise<ToolResult> => runAction({ kind: "attack_hostile", entityId: hostileId }, lease),
    },
    minecraft_wait: {
      description: "Wait for a bounded duration.",
      schema: z
        .object({ milliseconds: z.number().int().min(100).max(10_000), ...leaseShape })
        .strict(),
      execute: async ({
        milliseconds,
        turnLease: lease,
      }: {
        milliseconds: number;
        turnLease: string;
      }): Promise<ToolResult> => runAction({ kind: "wait", milliseconds }, lease),
    },
  } satisfies Record<MinecraftToolName, unknown>;
  // The transport may be MCP or a dynamic tool. Both pass this single boundary.
  return Object.fromEntries(
    MINECRAFT_TOOL_NAMES.map((name) => {
      const tool = registry[name];
      return [
        name,
        {
          ...tool,
          execute: (input: { turnLease: string }) =>
            dependencies.budget.runTool(input.turnLease, () => tool.execute(input as never)),
        },
      ];
    }),
  ) as unknown as {
    [Name in MinecraftToolName]: (typeof registry)[Name];
  };
}
