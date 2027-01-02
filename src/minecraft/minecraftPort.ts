import type { Vec3, WorldSnapshot } from "../domain/types.js";
import type { ResourceReadPort } from "../resources/resourceTypes.js";

export const FOOD_FISH_ATTACK_REACH = 3;
export const HOUSE_INVENTORY_CHANGED = "HOUSE_INVENTORY_CHANGED";
export const HOUSE_FREE_SLOT_REQUIRED = "HOUSE_FREE_SLOT_REQUIRED";
export const HOUSE_PLAIN_PLANKS_REQUIRED = "HOUSE_PLAIN_PLANKS_REQUIRED";
// Survey only. Reaching and breaking ore always use the shorter physical limits.
export const ORE_SURVEY_RADIUS = 6;

export type DryProbeFailure =
  "dryStartBlocked" | "dryEndBlocked" | "dryNoPath" | "dryInvalidPath" | "dryRecheckBlocked";

// Local to one already approved recovery step. The returned deadline is
// monotonic and shared with the normal post-arrival settling window.
export interface CampPickupStop {
  begin(): number;
  sample(): Vec3 | undefined;
  applied(): void;
}

/** A local, live veto on positioning inside a still sealed camp before the first cut. */
export interface CampPostStep {
  readonly origin: Vec3;
  safe(): boolean;
}

// The SDK ends a flat leg within 0.35 of centre and snaps offsets over
// 0.20 to zero. From rest on regular ground four normal ticks cover
// ~0.627 blocks. One crouched tick then four normal ticks cover ~0.689.
// Only prefer that cadence when it leaves 0.16–0.175 on the south side,
// inside the existing 0.19 placement margin. Arrival is still measured.
export function easeSouthReturn(c: Vec3, feet: Vec3) {
  const south = feet.z - (c.z + 0.5);
  return Math.abs(feet.x - c.x - 0.5) <= 0.02 && feet.y === c.y && south >= 0.849 && south <= 0.862;
}

export interface InspectedBlock {
  readonly name: string;
  readonly position: Vec3;
  readonly properties: Readonly<Record<string, string | number | boolean>>;
  /** Raw loaded-block light channels; absent or null channels are unknown, not zero. */
  readonly light?: {
    readonly block: number | null;
    readonly sky: number | null;
  };
}

export interface BlockSearchQuery {
  readonly names?: readonly string[];
  readonly tag?: "bed" | "water" | "mature_wheat";
  readonly maxDistance: number;
  readonly maxResults: number;
}

export interface BlockSearchResult {
  readonly blocks: readonly InspectedBlock[];
  readonly truncated: boolean;
}

export interface InventoryDelta {
  readonly added: readonly { readonly name: string; readonly count: number }[];
  readonly removed: readonly {
    readonly name: string;
    readonly count: number;
  }[];
}

export interface FoodDelta {
  readonly healthBefore: number;
  readonly healthAfter: number;
  readonly foodBefore: number;
  readonly foodAfter: number;
}

export interface FurnaceSnapshot {
  readonly position: Vec3;
  readonly input: { readonly name: string; readonly count: number } | null;
  readonly fuel: { readonly name: string; readonly count: number } | null;
  readonly output: { readonly name: string; readonly count: number } | null;
  readonly progress: number;
}

export type MinecraftEvent =
  | { kind: "connected" | "disconnected"; reason?: string }
  | {
      kind: "bridge_failed";
      code: "MINECRAFT_BRIDGE_REQUIRED" | "MINECRAFT_BRIDGE_REJECTED";
    }
  | {
      kind: "connection_failed";
      code: "MINECRAFT_RECONNECT_EXHAUSTED" | "MINECRAFT_TRANSPORT_FENCE_FAILED";
    }
  | { kind: "world_changed" }
  | { kind: "chat"; username: string; message: string }
  | { kind: "owner_online" | "owner_offline"; username: string }
  | { kind: "death" }
  | {
      kind: "hostile_nearby";
      entityId: number;
      entityKind: string;
      position: Vec3;
    }
  | {
      kind: "hostile_close";
      entityId: number;
      entityKind: string;
      position: Vec3;
    };

/** One furnace load. Each invocation owns a fresh, short Bridge operation. */
export type SmeltingOperation = (
  signal: AbortSignal,
  pauseAt: number,
) => Promise<"pending" | "complete">;

export interface BreakTarget {
  readonly position: Vec3;
  readonly blockName: string;
}

export interface BreakPreview {
  refresh(): boolean;
  clear(): void;
}

export interface MinecraftPort {
  readonly supportsCampPostStep?: true;
  journeyCell?(position: Vec3): import("../companion/journeyRoute.js").TerrainCell | undefined;
  connectJourney?(signal: AbortSignal): Promise<import("./journey.js").JourneyResult>;
  locateVillage?(signal: AbortSignal): Promise<import("./journey.js").VillageResult>;
  beginOreReview?(
    blocks: readonly BreakTarget[],
    timing: number | undefined,
    options: import("./orePreviewTiming.js").OreReviewOptions,
    signal: AbortSignal,
  ): Promise<import("./oreReview.js").ReviewResult>;
  /** Temporary visual hint only. It cannot approve an action or modify blocks. */
  beginBreakPreview?(
    blocks: readonly BreakTarget[],
    oreRevealTenths?: number,
  ): BreakPreview | undefined;
  getResourceEvidence?(): import("./resourceEvidencePort.js").ResourceEvidencePort | undefined;
  getResourceDimension?(): string;
  getResourceReader?(): ResourceReadPort;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onEvent(listener: (event: MinecraftEvent) => void): () => void;
  isOwnerOnline(username: string): Promise<boolean>;
  snapshot(
    ownerUsername: string,
    options?: { readonly observePlacement?: boolean },
  ): Promise<WorldSnapshot>;
  /** Live camp dispatch check only. Pass the original snapshot to loadedHostileWithin. */
  campSafetySnapshot?(ownerUsername: string): WorldSnapshot;
  /** Synchronous dispatch check without refreshing entity or search authority. */
  currentBotPosition?(): Vec3;
  /** Only the live, registered bot entity can identify its own snapshot entry. */
  currentBotEntityId?(): number | undefined;
  /** Check that a cancelled view change has stopped being sent in this session. */
  awaitViewStop?(): Promise<boolean>;
  findBlock(blockName: string, maxDistance: number): Promise<Vec3 | null>;
  inspectBlock(position: Vec3): Promise<InspectedBlock | null>;
  /** Loaded state for a synchronous veto, never a substitute for the original inspection. */
  currentLoadedBlock?(position: Vec3): InspectedBlock | null;
  findBlocks(query: BlockSearchQuery): Promise<BlockSearchResult>;
  /** Loaded ore within the local survey radius. No visibility or permission implied. */
  nearbyOreBlocks?(): readonly InspectedBlock[];
  furnaceSnapshot(position: Vec3, isCurrent?: () => boolean): Promise<FurnaceSnapshot>;
  say(message: string): Promise<void>;
  teleportToOwner?(username: string, signal: AbortSignal): Promise<void>;
  /** Pathfinding cell of the bot's measured feet. Never use for other entities or block targets. */
  dryFeetCell?(position: Vec3): Vec3;
  probeDryPath?(
    from: Vec3,
    to: Vec3,
    signal: AbortSignal,
    purpose?: "camp",
    onBlocked?: (reason: DryProbeFailure) => void,
  ): Promise<readonly Vec3[] | "blocked" | "unknown">;
  canSeeTarget?(target: Vec3): boolean;
  moveTo(
    position: Vec3,
    signal: AbortSignal,
    corridor?: readonly Vec3[],
    purpose?: "retreat" | "camp_entry" | "camp_post",
    timberApproachSafe?: () => boolean,
    campPickupStop?: CampPickupStop,
    campPostStep?: CampPostStep,
  ): Promise<void>;
  followPositions?(username: string): { bot: Vec3; owner: Vec3 } | undefined;
  watchOwnerSafety?(username: string, stop: (reason: "hurt" | "lost") => void): () => void;
  followOwner(
    username: string,
    distance: number,
    signal: AbortSignal,
    step?: { bot: Vec3; owner: Vec3 },
  ): Promise<void>;
  faceOwner?(
    username: string,
    signal: AbortSignal,
  ): Promise<"aligned" | "missing" | "overlap" | "unconfirmed">;
  lookAt(position: Vec3, signal: AbortSignal): Promise<void>;
  jump(signal: AbortSignal): Promise<void>;
  currentMainHand?(): string | undefined;
  /** Local observations for a separately approved, temporary timber workshop. */
  captureWorkshopSession?(): (() => boolean) | undefined;
  woodenAxeUses?(): { count: number; remaining: number; held: number };
  watchTimberBench?(at: Vec3): {
    state(): "air" | "placed" | "removed" | "invalid";
    dispose(): void;
  };
  digBlock(
    position: Vec3,
    expectedBlockName: string,
    signal: AbortSignal,
    approvedPickaxe?: string,
    swingStartSafe?: () => boolean,
  ): Promise<void>;
  placeBlock(
    position: Vec3,
    blockName: string,
    signal: AbortSignal,
    placement?: "house",
  ): Promise<void>;
  /** Wake a placement recheck only. Both outcomes require a fresh full snapshot. */
  waitForPlacementInventory?(
    name: string,
    before: number,
    signal: AbortSignal,
  ): Promise<"hint" | "timer">;
  craftItem(itemName: string, count: number, signal: AbortSignal, mode?: "timber"): Promise<void>;
  smeltItem(itemName: string, count: number, signal: AbortSignal): Promise<void>;
  createSmeltingOperation?(itemName: string, count: number): SmeltingOperation;
  /** Read-only local logging observation. Does not authorize collecting an entity. */
  currentDroppedLogs?(name: string): Array<{ id: number; position: Vec3 }>;
  /** Observe one approved cut. No inventory, motion or collection authority. */
  watchLogDrop?(
    block: Vec3,
    name: string,
  ): {
    removed(): void;
    matches(id: number): boolean;
    collected(id: number): boolean;
    collectedId?(): number | undefined;
    /** Passive bench pickup. Undefined when absent, null when the receipt is ambiguous. */
    incidentalStickId?(): number | null | undefined;
    liveDrop?(): { id: number; position: Vec3 } | undefined;
    /** Detach across a grant. Reattach only to the exact same surviving entity. */
    suspend?(): boolean;
    resume?(): boolean;
    dispose(): void;
  };
  collectDropped(entityId: number, signal: AbortSignal): Promise<void>;
  equipItem(
    itemName: string,
    destination: "hand" | "head" | "torso" | "legs" | "feet",
    signal: AbortSignal,
    mode?: "timber",
  ): Promise<void>;
  visibleHostile?(entityId: number): boolean;
  attackHostile(entityId: number, signal: AbortSignal, guard?: () => boolean): Promise<void>;
  approachFoodFish(entityId: number, signal: AbortSignal): Promise<void>;
  attackFoodFish(entityId: number, signal: AbortSignal): Promise<void>;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  fish(signal: AbortSignal): Promise<InventoryDelta>;
  /** Null indicates at least one ambiguous or customized stack. */
  plainInventoryCount?(name: string): number | null;
  deliveryCount?(itemName: string, signal: AbortSignal): Promise<number | null>;
  nearestChest?(front?: boolean): Vec3 | null;
  nearestBarrel?(front: boolean): Vec3 | null;
  depositIntoBarrel?: MinecraftPort["depositIntoChest"];
  nearestFurnace?(front: boolean): Vec3 | null;
  depositIntoFurnace?(
    itemName: string,
    count: number,
    position: Vec3,
    signal: AbortSignal,
    assertCurrent: () => void,
    expectedStock: number,
    slot: "input" | "fuel",
  ): Promise<import("./nearestChest.js").FurnaceDepositResult>;
  dropOneForOwner?(
    itemName: string,
    owner: string,
    signal: AbortSignal,
    assertCurrent: () => void,
    expectedStock: number,
  ): Promise<import("./ownerDrop.js").DropOutcome>;
  depositIntoChest?(
    itemName: string,
    count: number,
    position: Vec3,
    signal: AbortSignal,
    assertCurrent: () => void,
    expectedStock: number,
  ): Promise<import("./nearestChest.js").ChestDepositResult>;
  consumeItem(itemName: string, signal: AbortSignal, plainOnly?: boolean): Promise<FoodDelta>;
  sleepInBed(position: Vec3, signal: AbortSignal): Promise<void>;
  /** Cancel a retained sleep in its captured world/session; absent when no sleep is owned. */
  cancelSleep?(): Promise<void> | undefined;
  wakeUp(signal: AbortSignal): Promise<void>;
  tillSoil(position: Vec3, signal: AbortSignal): Promise<void>;
  plantCrop(position: Vec3, seedName: "wheat_seeds", signal: AbortSignal): Promise<void>;
  harvestCrop(position: Vec3, cropName: "wheat", signal: AbortSignal): Promise<void>;
}
