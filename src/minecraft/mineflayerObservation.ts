import type { Bot } from "mineflayer";
import type { Vec3, WorldSnapshot } from "../domain/types.js";
import type { InspectedBlock } from "./minecraftPort.js";

const MAX_SNAPSHOT_ENTITIES = 64;
const MAX_INVENTORY_ITEMS = 36;
const MAX_KNOWN_HOSTILES = 64;

export interface EntityTracking {
  readonly observePlacement?: boolean;
  readonly worldSpawn?: Readonly<Vec3>;
  readonly hostileEntityIds: ReadonlySet<number>;
  readonly droppedItemEntityIds: ReadonlySet<number>;
}

function toVec3(position: { x: number; y: number; z: number }): Vec3 {
  return { x: position.x, y: position.y, z: position.z };
}

function distanceSquared(
  left: { x: number; y: number; z: number },
  right: { x: number; y: number; z: number },
): number {
  return (left.x - right.x) ** 2 + (left.y - right.y) ** 2 + (left.z - right.z) ** 2;
}

function snapshotEntityKind(entity: Bot["entity"]): string | undefined {
  const candidate = entity as unknown as { readonly name?: unknown; readonly type?: unknown };
  const kind = candidate.name ?? candidate.type;
  return typeof kind === "string" ? kind : undefined;
}

function isSnapshotEntity(entity: Bot["entity"]): boolean {
  const candidate = entity as unknown as {
    readonly id?: unknown;
    readonly position?: { readonly x?: unknown; readonly y?: unknown; readonly z?: unknown };
  };
  return (
    Number.isSafeInteger(candidate.id) &&
    snapshotEntityKind(entity) !== undefined &&
    Number.isFinite(candidate.position?.x) &&
    Number.isFinite(candidate.position?.y) &&
    Number.isFinite(candidate.position?.z)
  );
}

type MinecraftBlock = NonNullable<ReturnType<Bot["blockAt"]>>;

function boundedLight(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 15
    ? value
    : null;
}

export function createInspectedBlock(block: MinecraftBlock): InspectedBlock {
  if (typeof block.name !== "string" || block.name.length === 0 || block.name.length > 64) {
    throw new Error("block name is invalid");
  }
  const properties: Record<string, string | number | boolean> = {};
  const source = block.getProperties();
  for (const [rawKey, rawValue] of Object.entries(source).sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    if (Object.keys(properties).length >= 16) break;
    if (rawKey.length === 0) continue;
    const key = rawKey.slice(0, 64);
    if (Object.hasOwn(properties, key)) continue;
    if (typeof rawValue === "string") properties[key] = rawValue.slice(0, 64);
    else if (typeof rawValue === "boolean") properties[key] = rawValue;
    else if (typeof rawValue === "number" && Number.isFinite(rawValue)) properties[key] = rawValue;
  }
  return {
    name: block.name,
    position: toVec3(block.position),
    properties,
    light: { block: boundedLight(block.light), sky: boundedLight(block.skyLight) },
  };
}

export function selectSnapshotEntities(bot: Bot): Bot["entity"][] {
  return Object.values(bot.entities)
    .filter(isSnapshotEntity)
    .sort(
      (left, right) =>
        distanceSquared(left.position, bot.entity.position) -
        distanceSquared(right.position, bot.entity.position),
    )
    .slice(0, MAX_SNAPSHOT_ENTITIES);
}

// The ordinary entity page is also an attack/drop authorization boundary.
// Keep unlisted hostiles local to this observation. No IDs, types or extra
// snapshot fields are exposed to model, diagnostics or action dispatch.
const outsidePage = new WeakMap<WorldSnapshot, readonly Vec3[]>();

export function loadedHostileWithin(
  w: WorldSnapshot,
  at: Vec3,
  radius: number,
  maxHeightDifference = Infinity,
): boolean {
  const near = (p: Vec3) =>
    Math.abs(at.y - p.y) <= maxHeightDifference && distanceSquared(p, at) <= radius * radius;
  return w.nearbyHostiles.some((t) => near(t.position)) || !!outsidePage.get(w)?.some(near);
}

// A dialogue landmark must never become tool evidence. Retain it only for
// this snapshot, outside the serialized state and the shared nearbyBlocks.
const landmarks = new WeakMap<WorldSnapshot, { name: string; position: Vec3 }>();

export function placementLandmarks(world: WorldSnapshot) {
  const hit = landmarks.get(world);
  return world.nearbyBlocks ?? (hit ? [hit] : undefined);
}

function observeLandmark(bot: Bot, world: WorldSnapshot) {
  const { botPosition: p, botEyeHeight: height, botYaw: yaw, botPitch: pitch } = world;
  if (
    world.inventorySummary.length ||
    height === undefined ||
    yaw === undefined ||
    pitch === undefined ||
    ![p.x, p.y, p.z, height, yaw, pitch].every(Number.isFinite) ||
    height <= 0 ||
    height > 3 ||
    Math.abs(pitch) > Math.PI / 2
  )
    return;
  // Walk one eye ray, stopping on the first non-air cell, even for
  // transparent blocks. An unloaded cell is unknown, never empty space.
  const eye = bot.entity.position.offset(0, height, 0);
  const cell = eye.floored();
  const delta = {
    x: -Math.sin(yaw) * Math.cos(pitch),
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * Math.cos(pitch),
  };
  const axes = ["x", "y", "z"] as const;
  // A ray lying exactly on a voxel boundary has two possible neighbors.
  if (axes.some((a) => Math.abs(delta[a]) < 1e-12 && Number.isInteger(eye[a]))) return;
  for (let i = 0; i < 18; i++) {
    const block = bot.blockAt(cell.clone(), false);
    if (
      !block ||
      !axes.every((a) => Number.isSafeInteger(cell[a]) && block.position[a] === cell[a])
    )
      return;
    if (!["air", "cave_air", "void_air"].includes(block.name)) {
      if (
        i &&
        distanceSquared(cell, p) <= 64 &&
        /^(?:stone|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_(?:wool|concrete))$/u.test(
          block.name,
        )
      )
        landmarks.set(world, { name: block.name, position: toVec3(cell) });
      return;
    }
    let next: (typeof axes)[number] | undefined;
    let distance = Infinity;
    for (const a of axes) {
      if (Math.abs(delta[a]) < 1e-12) continue;
      const t = (cell[a] + Number(delta[a] > 0) - eye[a]) / delta[a];
      if (Math.abs(t - distance) < 1e-10) return;
      if (t < distance) {
        distance = t;
        next = a;
      }
    }
    if (!next || distance > 8) return;
    cell[next] += Math.sign(delta[next]);
  }
}

export function createWorldSnapshot(
  bot: Bot,
  ownerUsername: string,
  tracking: EntityTracking,
): WorldSnapshot {
  const entities = selectSnapshotEntities(bot);
  const owner = bot.players[ownerUsername]?.entity;
  const ownerPosition =
    owner &&
    owner !== bot.entity &&
    owner.isValid !== false &&
    owner.type === "player" &&
    isSnapshotEntity(owner)
      ? owner.position
      : undefined;
  const hostiles = entities
    .filter((entity) => entity.type === "hostile" && tracking.hostileEntityIds.has(entity.id))
    .slice(0, MAX_KNOWN_HOSTILES);

  const snapshot: WorldSnapshot = {
    botPosition: toVec3(bot.entity.position),
    ...(tracking.worldSpawn ? { worldSpawn: toVec3(tracking.worldSpawn) } : {}),
    botYaw: bot.entity.yaw,
    botPitch: bot.entity.pitch,
    ...("eyeHeight" in bot.entity &&
    typeof bot.entity.eyeHeight === "number" &&
    Number.isFinite(bot.entity.eyeHeight)
      ? { botEyeHeight: bot.entity.eyeHeight }
      : {}),
    ...(ownerPosition ? { ownerPosition: toVec3(ownerPosition) } : {}),
    ...(ownerPosition && owner && Number.isFinite(owner.yaw) ? { ownerYaw: owner.yaw } : {}),
    health: bot.health,
    food: bot.food,
    timeOfDay: bot.time.timeOfDay,
    weather: bot.thunderState > 0 ? "thunder" : bot.isRaining ? "rain" : "clear",
    inventorySummary: bot.inventory
      .items()
      .slice(0, MAX_INVENTORY_ITEMS)
      .map((item) => ({ name: item.name, count: item.count })),
    nearbyEntities: entities.map((entity) => ({
      id: entity.id,
      kind: snapshotEntityKind(entity)!,
      position: toVec3(entity.position),
    })),
    nearbyHostiles: hostiles.map((entity) => ({
      entityId: entity.id,
      kind: snapshotEntityKind(entity)!,
      position: toVec3(entity.position),
    })),
  };
  if (entities.length === MAX_SNAPSHOT_ENTITIES) {
    const page = new Set(entities);
    const extra: Vec3[] = [];
    for (const entity of Object.values(bot.entities)) {
      if (
        entity.type === "hostile" &&
        entity.isValid !== false &&
        !page.has(entity) &&
        isSnapshotEntity(entity)
      )
        extra.push(toVec3(entity.position));
    }
    if (extra.length) outsidePage.set(snapshot, extra);
  }
  try {
    if (tracking.observePlacement) observeLandmark(bot, snapshot);
  } catch {
    // A missing optional landmark must not interrupt the snapshot.
  }
  return snapshot;
}
