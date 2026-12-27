import type { Bot } from "mineflayer";
import pathfinderPackage, { type Move, type Movements } from "mineflayer-pathfinder";
import { Vec3 as Pos } from "vec3";
import type { Vec3 } from "../domain/types.js";
import { floorCell, horizontal, sameCell, splitPath } from "../resources/explorationRoute.js";
import { isOreBlock } from "./oreGuard.js";

const { goals } = pathfinderPackage;
const air = new Set(["air", "cave_air", "void_air"]);
const unsafe = new Set([
  "fire",
  "soul_fire",
  "campfire",
  "soul_campfire",
  "water",
  "lava",
  "bubble_column",
  "cactus",
  "magma_block",
  "powder_snow",
  "sweet_berry_bush",
  "pointed_dripstone",
  "wither_rose",
]);
const pos = (p: Vec3) => new Pos(p.x, p.y, p.z);
const plainStep = (node: Move) => !node.toBreak?.length && !node.toPlace?.length && !node.parkour;

/** Pathfinder addresses paths and farmland by the cell above their 15/16 surface.
 * Physical interaction checks still use the original, unrounded position. */
export function dryFeetCell(bot: Bot, position: Vec3): Vec3 {
  const cell = floorCell(position);
  const entity = bot.entity;
  if (
    entity?.onGround !== true ||
    !sameCell(position, entity.position) ||
    ![cell.x, cell.y, cell.z].every(Number.isSafeInteger) ||
    position.y !== cell.y + 15 / 16 ||
    ("isInWater" in entity && entity.isInWater === true)
  )
    return cell;
  const support = bot.blockAt(pos(cell), false);
  if (
    !support ||
    !support.position ||
    !sameCell(support.position, cell) ||
    (support.name !== "dirt_path" && support.name !== "farmland") ||
    support.boundingBox !== "block" ||
    support.isWaterlogged ||
    support.shapes?.length !== 1
  )
    return cell;
  const shape = support.shapes[0];
  return shape &&
    shape[0] === 0 &&
    shape[1] === 0 &&
    shape[2] === 0 &&
    shape[3] === 1 &&
    shape[4] === 15 / 16 &&
    shape[5] === 1
    ? { ...cell, y: cell.y + 1 }
    : cell;
}

function clearAtFeet(block: NonNullable<ReturnType<Bot["blockAt"]>>): boolean {
  if (block.isWaterlogged) return false;
  if (air.has(block.name)) return true;
  // In Java 1.21.5 even stacked snow reports an empty boundingBox.
  // Check the state-specific collision shape and allow only dry ground cover.
  if (block.boundingBox !== "empty" || block.shapes?.length !== 0) return false;
  return (
    block.name === "short_grass" ||
    block.name === "leaf_litter" ||
    (block.name === "snow" && String(block.getProperties().layers) === "1")
  );
}

type NetworkColumn = Extract<
  ReturnType<Bot["world"]["getColumnAt"]>,
  { loadParsedLight?: unknown }
>;
type ColumnFactory = new (options: { minY: number; worldHeight: number }) => NetworkColumn;
type LightOrder = "native" | "reversed" | "unknown";
const lightOrders = new WeakMap<ColumnFactory, LightOrder>();

// Java sends adjacent X pairs as low/high nibbles. Some network decoders
// reverse the eight bytes in a row. Probe a disposable column, never the world.
function probeLightOrder(Column: ColumnFactory): LightOrder {
  try {
    const probe = new Column({ minY: 0, worldHeight: 16 });
    const data = Buffer.alloc(2048);
    for (let i = 0; i < 8; i++) data[i] = 2 * i + ((2 * i + 1) << 4);
    probe.loadParsedLight!([data], [], [[0, 2]], [[0, 0]], [[0, 0]], [[0, 0]]);
    const row = Array.from({ length: 16 }, (_, x) => probe.getSkyLight(new Pos(x, 0, 0)));
    if (row.every((value, x) => value === x)) return "native";
    if (row.every((value, x) => value === (x ^ 14))) return "reversed";
  } catch {
    // An incompatible decoder cannot establish that a landing is outdoors.
  }
  return "unknown";
}

function journeySky(bot: Bot, p: Pos, raw: number) {
  const column = bot.world?.getColumnAt?.(p);
  if (!column || !("loadParsedLight" in column) || !column.loadParsedLight) return raw;
  const Column = column.constructor as ColumnFactory;
  let order = lightOrders.get(Column);
  if (!order) {
    order = probeLightOrder(Column);
    lightOrders.set(Column, order);
  }
  if (order === "unknown") return;
  if (order === "native") return raw;
  // getSkyLight takes local X/Z and world Y. Only remap the light sample.
  return column.getSkyLight(new Pos((p.x & 15) ^ 14, p.y, p.z & 15));
}

export function journeyCell(bot: Bot, position: Vec3) {
  const p = pos(position);
  const b = bot.blockAt(p, false);
  if (!b || b.isWaterlogged || unsafe.has(b.name)) return;
  const sky = journeySky(bot, p, b.skyLight ?? 0);
  if (sky === undefined) return;
  const shape = b.shapes?.[0];
  const ground =
    b.boundingBox === "block" &&
    b.shapes.length === 1 &&
    !!shape &&
    shape[0] === 0 &&
    shape[1] === 0 &&
    shape[2] === 0 &&
    shape[3] === 1 &&
    (shape[4] === 1 || (shape[4] === 15 / 16 && b.name === "dirt_path")) &&
    shape[5] === 1;
  return { name: b.name, ground, clear: clearAtFeet(b), sky };
}

function standing(bot: Bot, p: Vec3): "dry" | "unknown" | "blocked" {
  const feet = pos(p);
  const support = bot.blockAt(feet.offset(0, -1, 0), false);
  const lower = bot.blockAt(feet, false);
  const upper = bot.blockAt(feet.offset(0, 1, 0), false);
  if (!lower || !upper || !support) return "unknown";
  if (
    support.boundingBox !== "block" ||
    unsafe.has(support.name) ||
    support.isWaterlogged ||
    !clearAtFeet(lower) ||
    upper.isWaterlogged ||
    !air.has(upper.name)
  )
    return "blocked";
  return "dry";
}

function validate(bot: Bot, path: readonly Vec3[]) {
  for (const [i, p] of path.entries()) {
    const state = standing(bot, p);
    if (state !== "dry") return state;
    const prev = path[i - 1];
    if (prev && prev.x !== p.x && prev.z !== p.z) {
      for (const corner of [
        { ...prev, x: p.x },
        { ...prev, z: p.z },
      ]) {
        const crossing = standing(bot, corner);
        if (crossing !== "dry") return crossing;
      }
    }
  }
  return "dry";
}

export async function probePath(
  bot: Bot,
  from: Vec3,
  to: Vec3,
  movements: Movements | (() => Movements),
  assertLive: () => void,
): Promise<readonly Vec3[] | "unknown" | "blocked"> {
  if (
    ![from, to].every((p) => [p.x, p.y, p.z].every(Number.isSafeInteger)) ||
    horizontal(from, to) > 128
  )
    return "blocked";
  // Only the live start can be a floored physical position. A remote probe
  // and its destination must keep the exact requested grid coordinates.
  if (bot.entity?.position && sameCell(from, floorCell(bot.entity.position)))
    from = dryFeetCell(bot, bot.entity.position);
  const start = standing(bot, from),
    end = standing(bot, to);
  if (start !== "dry") return start;
  if (end !== "dry") return end;
  if (sameCell(from, to)) return [floorCell(from)];
  const deadline = performance.now() + 200;
  const probe = bot.pathfinder.getPathFromTo(
    typeof movements === "function" ? movements() : movements,
    pos(from),
    new goals.GoalBlock(to.x, to.y, to.z),
    { optimizePath: false, timeout: 200, tickTimeout: 10 },
  );
  for (let i = 0; i < 32 && performance.now() < deadline; ++i) {
    assertLive();
    const step = probe.next();
    if (step.done || performance.now() > deadline) return "unknown";
    const { status, path }: { status: string; path: Move[] } = step.value.result;
    if (status === "partial") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      assertLive();
      continue;
    }
    if (status !== "success") return status === "noPath" ? "blocked" : "unknown";
    if (path.length > 128 || !path.every(plainStep)) return "blocked";
    const result = [floorCell(from), ...path.map(({ x, y, z }) => ({ x, y, z }))];
    if (!sameCell(result.at(-1)!, to)) return "blocked";
    try {
      splitPath(result);
    } catch {
      return "blocked";
    }
    const state = validate(bot, result);
    return state === "dry" ? result : state;
  }
  return "unknown";
}

export function corridorGoal(bot: Bot, target: Vec3, route: readonly Vec3[], movements: Movements) {
  // During a diagonal step the player's centre may briefly cross either checked
  // corner. A shove into any other cell invalidates the goal on the same tick.
  const valid = () => {
    const feet = dryFeetCell(bot, bot.entity.position);
    const onCourse = route.some((step, i) => {
      const last = route[i - 1] ?? step;
      return (
        (feet.x === step.x || feet.x === last.x) &&
        (feet.z === step.z || feet.z === last.z) &&
        feet.y >= Math.min(step.y, last.y) &&
        feet.y <= Math.max(step.y, last.y) + 1
      );
    });
    return onCourse && validate(bot, route) === "dry";
  };
  if (
    splitPath(route).length !== 1 ||
    !sameCell(route[0]!, dryFeetCell(bot, bot.entity.position)) ||
    !sameCell(route.at(-1)!, target) ||
    !valid()
  )
    throw new Error("Dry corridor changed");
  // Pathfinder skips straight-line shortcuts when a policy has step exclusions.
  // Its shortcut optimizer would otherwise be free to cut across checked corners.
  movements.exclusionAreasStep?.push(() => 0);
  const neighbors = movements.getNeighbors.bind(movements);
  movements.getNeighbors = (node) => {
    const i = route.findIndex((p) => sameCell(p, node));
    const allowed = i >= 0 ? route[i + 1] : undefined;
    return allowed && valid()
      ? neighbors(node).filter((next) => sameCell(next, allowed) && plainStep(next))
      : [];
  };
  const goal = new goals.GoalBlock(target.x, target.y, target.z);
  goal.isValid = valid;
  bot.pathfinder.setMovements(movements);
  return goal;
}

// WorldSync skips missing chunks. Check every crossed cell for a successful
// hit, including narrow crossings that fixed 0.2-block samples could miss.
function loadedRay(bot: Bot, eyes: Pos, direction: Pos, target: Vec3): boolean {
  const cell = eyes.floored();
  const step = (v: number) => (v === 0 ? Infinity : Math.abs(1 / v));
  const first = (v: number, d: number) =>
    d === 0 ? Infinity : (Math.floor(v) + (d > 0 ? 1 : 0) - v) / d;
  let x = first(eyes.x, direction.x);
  let y = first(eyes.y, direction.y);
  let z = first(eyes.z, direction.z);
  // At most ceil(5 * sqrt(3)) + 3 cells. Match Prismarine's tie order.
  for (let i = 0; i < 12; ++i) {
    if (sameCell(cell, target)) return true; // already read by the caller
    if (!bot.blockAt(cell, false)) return false;
    if (x < y && x < z) {
      cell.x += Math.sign(direction.x);
      x += step(direction.x);
    } else if (y < z) {
      cell.y += Math.sign(direction.y);
      y += step(direction.y);
    } else {
      cell.z += Math.sign(direction.z);
      z += step(direction.z);
    }
  }
  return false;
}

const faceAxes = [
  ["x", "y", "z"],
  ["y", "x", "z"],
  ["z", "x", "y"],
] as const;
const samples = [0, -0.4, 0.4] as const;

export function visibleTargetAim(bot: Bot, target: Vec3, locked?: Pos): Pos | undefined {
  const block = bot.blockAt(pos(target), false);
  if (!block || air.has(block.name)) return;
  const eyes = pos(bot.entity.position).offset(
    0,
    bot.entity.height ? bot.entity.height * 0.9 : 1.62,
    0,
  );
  const center = pos(target).offset(0.5, 0.5, 0.5);
  const distance = center.distanceTo(eyes);
  if (!distance || distance > 5) return;
  const reaches = (point: Pos) => {
    const delta = point.minus(eyes);
    const range = delta.norm();
    if (!range || range > 5) return false;
    const direction = delta.scaled(1 / range);
    const hit = bot.world.raycast(eyes, direction, range);
    // WorldSync currently returns a Block, while its declarations model a voxel.
    if (
      hit ? !sameCell((hit as { position?: Vec3 }).position ?? hit, target) : block.name !== "wheat"
    )
      return false;
    return loadedRay(bot, eyes, direction, target);
  };
  if (locked) return sameCell(locked.floored(), target) && reaches(locked) ? locked : undefined;
  if (reaches(center)) return center;
  if (!isOreBlock(block.name)) return;
  // Center first, then the facing surfaces. Try their edges and corners
  // only if every midpoint missed. At most 1 + 3 * 9 rays for a hidden ore.
  const faces: { point: Pos; u: keyof Vec3; v: keyof Vec3 }[] = [];
  for (const [axis, u, v] of faceAxes) {
    const offset = eyes[axis] - center[axis];
    if (Math.abs(offset) <= 0.5) continue;
    const face = center.clone();
    face[axis] += Math.sign(offset) * 0.48;
    if (reaches(face)) return face;
    faces.push({ point: face, u, v });
  }
  for (const { point, u, v } of faces) {
    for (const du of samples)
      for (const dv of samples) {
        if (!du && !dv) continue;
        const aim = point.clone();
        aim[u] += du;
        aim[v] += dv;
        if (reaches(aim)) return aim;
      }
  }
}

export function visibleTarget(bot: Bot, target: Vec3): boolean {
  return !!visibleTargetAim(bot, target);
}
