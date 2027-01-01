import { setTimeout as delay } from "node:timers/promises";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import {
  HOUSE_FREE_SLOT_REQUIRED,
  HOUSE_INVENTORY_CHANGED,
  HOUSE_PLAIN_PLANKS_REQUIRED,
} from "../minecraft/minecraftPort.js";
import {
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import { defaultSafetyLimits, type SafetyContext } from "../safety/safetyEngine.js";
import type { HouseVoxel } from "./houseDesign.js";
import { planHouseMaterials } from "./houseMaterials.js";
import { around, dryStand, planJourney, up, type Terrain } from "./journeyRoute.js";
import { publicItemLabel } from "./publicQueryReport.js";
import type { ScoutContext } from "./resourceExploration.js";

// Equipping the requested material is part of the adapter's placeBlock operation.
export const houseActions = ["get_state", "inspect_block", "move_to", "place_block"] as const;
type Action = Extract<GameAction, { kind: "move_to" | "place_block" }>;
type Target = { position: Vec3; block: string; closeFrom?: Vec3 };
type Work = { target: Target; support: Vec3 };
type Result = {
  status: "stopped" | "completed";
  reply: string;
  built: number;
  verifiedZero?: true;
  missingLogs?: number;
};

const materials = new Set([
  "oak_planks",
  "oak_log",
  "glass",
  "stone_bricks",
  "white_terracotta",
  "bricks",
  "dark_oak_planks",
  "shroomlight",
  "spruce_planks",
  "spruce_log",
  "cobblestone",
  "white_stained_glass",
  "snow_block",
  "birch_planks",
  "polished_deepslate",
  "polished_andesite",
  "white_concrete",
  "light_blue_stained_glass",
  "smooth_quartz",
  "sea_lantern",
  "cherry_planks",
  "cherry_log",
  "deepslate_tiles",
  "moss_block",
  "poppy",
  "oxeye_daisy",
  "mossy_cobblestone",
]);
const air = new Set(["air", "cave_air"]);
const terrain = new Set([
  "dirt",
  "grass_block",
  "coarse_dirt",
  "stone",
  "andesite",
  "granite",
  "diorite",
  "deepslate",
  "tuff",
  "calcite",
  "sand",
  "sandstone",
  "red_sand",
  "gravel",
  "podzol",
  "mycelium",
  "rooted_dirt",
  "terracotta",
  "clay",
  "bedrock",
]);
const key = (p: Vec3) => [p.x, p.y, p.z].join();
class Pause extends Error {}
const changed = "施工任务或游戏连接已变化，我先停下。";
const limit = "本段建造额度已用完，回复“继续建造”可从现场接着盖。";
const occupied = "有人在施工范围内，请先离开地板和屋内，避免被围住。";
const protectedArea = "施工范围在出生保护区内或出生点未知，请换个位置。";
const constructionLabels = new Map([
  ["sand", "沙子"],
  ["chest", "箱子"],
  ["trapped_chest", "陷阱箱"],
  ["ender_chest", "末影箱"],
  ["barrel", "木桶"],
  ["glass", "玻璃"],
  ["stone_bricks", "石砖"],
  ["white_terracotta", "白色陶瓦"],
  ["bricks", "红砖块"],
  ["shroomlight", "菌光体"],
  ["spruce_log", "云杉原木"],
  ["white_stained_glass", "白色染色玻璃"],
  ["polished_deepslate", "磨制深板岩"],
  ["polished_andesite", "磨制安山岩"],
  ["white_concrete", "白色混凝土"],
  ["light_blue_stained_glass", "淡蓝色染色玻璃"],
  ["smooth_quartz", "平滑石英块"],
  ["sea_lantern", "海晶灯"],
  ["cherry_log", "樱花原木"],
  ["deepslate_tiles", "深板岩瓦"],
  ["moss_block", "苔藓块"],
  ["poppy", "虞美人"],
  ["oxeye_daisy", "滨菊"],
  ["mossy_cobblestone", "苔石"],
]);
const blockLabel = (name: string) =>
  publicItemLabel(name) ?? constructionLabels.get(name.replace(/^minecraft:/u, "")) ?? "其他方块";
const unit = (name: string) =>
  name.endsWith("_log") ? "根" : name === "poppy" || name === "oxeye_daisy" ? "朵" : "块";
export const describeHouseObstacle = (p: Vec3, name?: string) =>
  "位置（" +
  key(p) +
  "）" +
  (name ? "有" + blockLabel(name) + "挡住了，我不会拆除它。" : "暂时看不清或有危险，我先停工。");

function targets(origin: Vec3, blocks: readonly HouseVoxel[]): Target[] {
  const invalid = "图纸包含重复、越界或不支持的方块，不能动工。";
  if (
    !blocks.length ||
    blocks.length > 25 * 25 * 20 ||
    ![origin.x, origin.y, origin.z].every(Number.isSafeInteger)
  )
    throw new Pause(invalid);
  const seen = new Set<string>();
  return blocks
    .map(({ x, y, z, block }) => {
      const position = { x: origin.x + x, y: origin.y + y, z: origin.z + z };
      if (
        ![x, y, z].every(Number.isSafeInteger) ||
        Math.min(x, y, z) < 0 ||
        x >= 25 ||
        z >= 25 ||
        y >= 20 ||
        !materials.has(block) ||
        position.y < -64 ||
        position.y >= 320 ||
        Math.max(Math.abs(position.x), Math.abs(position.z)) >= 30000000 ||
        seen.has(key(position))
      )
        throw new Pause(invalid);
      seen.add(key(position));
      return { position, block };
    })
    .sort((a, b) => a.position.y - b.position.y);
}

// An open window leaves a lintel one block lower than each adjacent post.
// Capping the two posts from the low span strands the builder between two
// double steps. For a gable with a continuous walk around three walls, step
// past each post before capping it, ending back on the reserved stair.
function orderOpenEaves(main: Target[], origin: Vec3, width: number, landing: Vec3) {
  const { x: west, y } = landing;
  const east = origin.x + width - 2;
  if (west !== origin.x + 1 || east - west < 6) return main;
  const band = main.filter((t) => t.position.y === y);
  const back = origin.z + 1;
  const front = Math.max(...band.map((t) => t.position.z));
  if (front <= landing.z) return main;
  const built = new Set(main.filter((t) => t.position.y < y).map((t) => key(t.position)));
  const at = (x: number, z: number) => ({ x, y, z });
  const has = (x: number, z: number, below: number) => built.has(key({ x, y: y - below, z }));
  const foot = (x: number, z: number) => up(at(x, z), has(x, z, 1) ? 0 : -1);
  // Require a walkable lintel around both gables and a two-block-wide eave.
  // No inference about solid blocks in window openings or unknown drawings.
  const strip = new Map(band.map((t) => [key(t.position), t]));
  let open = false;
  for (let z = back; z <= front; z++) {
    if (
      !has(east, z, 2) ||
      !strip.has(key(at(east, z))) ||
      !strip.has(key(at(east - 1, z))) ||
      !strip.has(key(at(west + 1, z))) ||
      (z > landing.z && !has(west, z, 2))
    )
      return main;
    if (!has(east, z, 1)) open = true;
  }
  if (!open) return main;
  for (const z of [back, front]) {
    for (let x = west; x <= east; x++) if (!has(x, z, 2)) return main;
  }
  const ordered: Target[] = [];
  function take(x: number, z: number, stand: Vec3) {
    const id = key(at(x, z));
    const target = strip.get(id);
    if (target) {
      ordered.push({ ...target, closeFrom: stand });
      strip.delete(id);
    }
  }
  for (let x = west + 2; x <= east - 2; x++) take(x, back, foot(x + 1, back));
  for (let z = back; z <= front; z++) {
    // Pass both blocks before sealing the corner above the front wall.
    const stand = z < front ? foot(east, z + 1) : foot(east - 2, front);
    take(east, z, stand);
    take(east - 1, z, stand);
  }
  for (let x = east - 2; x >= west + 2; x--) take(x, front, foot(x - 1, front));
  take(west, landing.z, at(west, landing.z - 1));
  for (const t of strip.values()) {
    if (t.position.x !== west && t.position.x !== west + 1) return main;
  }
  const start = main.indexOf(band[0]!);
  return main.slice(0, start).concat(ordered, [...strip.values()], main.slice(start + band.length));
}

// Optional placement preferences for a flat wooden lintel. Derive all
// groups from the full drawing, keeping plan, scan and closure order intact.
function postWalk(main: Target[], origin: Vec3, width: number, landing: Vec3, close: Target[]) {
  const { x: west, z: top } = landing;
  const y = landing.y - 1;
  const back = origin.z + 1;
  const east = origin.x + width - 2;
  const upper = main.filter((t) => t.position.y > y);
  const front = Math.max(...upper.filter((t) => t.position.y === y + 1).map((t) => t.position.z));
  if (front <= top + 1 || front - back < 4) return;
  const map = new Map(main.map((t) => [key(t.position), t]));
  const cell = (x: number, z: number, h = y) => map.get(key({ x, y: h, z }));
  const wood = (t?: Target) => t?.block === "oak_planks" || t?.block === "oak_log";
  for (let x = west; x <= east; x++)
    for (let z = back; z <= front; z++) if (cell(x, z, origin.y)?.block !== "oak_planks") return;
  const band = main.filter((t) => t.position.y === y);
  if (band.some((t) => t.closeFrom || !wood(t))) return;
  const wall = band.filter(({ position: p }) => p.x === west && p.z > back && p.z <= top);
  const gaps = close.filter((t) => t.position.y === y);
  if (!cell(west, top) || gaps.some((t) => !wood(t)) || wall.length + gaps.length !== top - back)
    return;
  for (let z = top + 1; z < front; z++) if (!wood(cell(west, z, y - 1)) || cell(west, z)) return;

  const posts = new Map<Target, Vec3>();
  // Each corner belongs to the outgoing leg. Pass a group before
  // filling it from far to near. Leave the last corner in front.
  function leg(length: number, at: (i: number) => Vec3, last = false) {
    const end = last ? length - 3 : length;
    let stand = 0;
    for (let i = 0; i < length; i++) {
      const { x, z } = at(i);
      if (!wood(cell(x, z, y - 1))) return false;
      const post = cell(x, z);
      if (!post) {
        if (!i) return false;
        continue;
      }
      if (post.block !== "oak_log" || i >= end) return false;
      if (stand <= i) stand = Math.min(end, i + 3);
      posts.set(post, at(stand));
    }
    return true;
  }
  const corner = cell(west, back);
  if (
    !leg(east - west, (i) => ({ x: west + i, y, z: front })) ||
    !leg(front - back, (i) => ({ x: east, y, z: front - i })) ||
    !leg(east - west, (i) => ({ x: east - i, y, z: back }), true) ||
    corner?.block !== "oak_log" ||
    !wood(cell(west, back, y - 1))
  )
    return;
  posts.set(corner, { x: west + 3, y, z: back });
  if (wall.length + posts.size !== band.length) return;

  return (todo: ReadonlySet<Target>, work: Work[]) => {
    if (upper.some((t) => !todo.has(t)) || close.some((t) => !todo.has(t))) return;
    const onWall = wall.some((t) => todo.has(t));
    let next: Target | undefined;
    for (const post of posts.keys()) {
      if (todo.has(post)) next ??= post;
      else if (next || onWall) return; // Earlier build used another order.
    }
    const jobs = work.filter((w) => (onWall ? wall.includes(w.target) : w.target === next));
    if (jobs.length) return { jobs, from: next && !onWall ? posts.get(next) : undefined };
  };
}

// Reserve a staircase in a continuous side wall. Each tread is part of the
// drawing. Leave three cells above it open for ascending jumps. The wall above
// the opening can grow sideways from its solid end column. Recompute the same
// order from the drawing on every resume, independent of the bot's position.
function reserveStaircase(plan: Target[], origin: Vec3, width: number, depth: number) {
  const solid = new Set(
    plan
      .filter((t) => t.block !== "poppy" && t.block !== "oxeye_daisy")
      .map((t) => key(t.position)),
  );
  for (const x of [origin.x + 1, origin.x + width - 2]) {
    const at = (step: number, y: number) => ({ x, y: origin.y + y, z: origin.z + 2 + step });
    const has = (step: number, y: number) => solid.has(key(at(step, y)));
    let height = 0;
    while (has(-1, height + 1)) height++;
    if (height < 6 || height + 2 >= depth) continue;
    const exit = { ...at(0, 1), x: x === origin.x + 1 ? x - 1 : x + 1 };
    if (!solid.has(key(up(exit, -1))) || solid.has(key(exit)) || solid.has(key(up(exit)))) continue;
    // A full landing at the high end and an unobstructed way off the low
    // end are both essential. Do not turn an arbitrary gap into a stair.
    const steps = Array.from({ length: height + 1 }, (_, i) => i);
    if (
      !steps.every(
        (i) => steps.every((y) => has(i, y)) && !has(i, height + 1) && !has(i, height + 2),
      )
    )
      continue;
    const deferred = new Map<string, Vec3>();
    for (let i = height - 1; i >= 0; i--) {
      const stand = i ? at(i - 1, i) : exit;
      for (let y = i + 1; y <= Math.min(height, i + 3); y++) deferred.set(key(at(i, y)), stand);
    }
    const close: Target[] = [];
    const flowers: Target[] = [];
    const main = plan.filter((t) => {
      // Flowers turn otherwise walkable garden cells into obstacles.
      if (t.block === "poppy" || t.block === "oxeye_daisy") {
        flowers.push(t);
        return false;
      }
      const stand = deferred.get(key(t.position));
      if (stand) close.push({ ...t, closeFrom: stand });
      return !stand;
    });
    // Fill each column bottom-up from the next lower tread, highest column first.
    close.sort((a, b) => b.position.z - a.position.z || a.position.y - b.position.y);
    const landing = at(height, height);
    const ordered = orderOpenEaves(main, origin, width, landing);
    const walk = ordered === main ? undefined : postWalk(ordered, origin, width, landing, close);
    return { plan: ordered.concat(close, flowers), walk, postLayer: landing.y - 1 };
  }
  return { plan, walk: undefined, postLayer: undefined };
}

// Match the SDK's actual reference selection. A different support is not interchangeable
// when the first clickable neighbor is a chest, a partial block, or an unloaded cell.
export function supportFor(read: Terrain, t: Target): Vec3 | undefined {
  const p = t.position;
  const refs = [
    up(p, -1),
    { ...p, x: p.x - 1 },
    { ...p, x: p.x + 1 },
    { ...p, z: p.z - 1 },
    { ...p, z: p.z + 1 },
    up(p),
  ];
  for (const q of refs) {
    const cell = read(q);
    if (!cell) return;
    if (!cell.ground) {
      if (!cell.clear && cell.name !== "poppy" && cell.name !== "oxeye_daisy") return;
      continue;
    }
    if (!materials.has(cell.name) && !terrain.has(cell.name)) return;
    if (
      (t.block === "poppy" || t.block === "oxeye_daisy") &&
      (cell.name !== "moss_block" || q.y !== p.y - 1)
    )
      return;
    return q;
  }
}
export function intersects(p: Vec3, body: Vec3) {
  return (
    Math.abs(body.x - p.x - 0.5) < 0.81 &&
    Math.abs(body.z - p.z - 0.5) < 0.81 &&
    body.y < p.y + 1 &&
    body.y + 1.8 > p.y
  );
}
const survivalReach = 4.5;
export function reachable(
  read: Terrain,
  body: Vec3,
  { target: { position: p, block }, support: s }: Work,
) {
  const eye = body.y + 1.62;
  if (
    // A single axis can rule a target out. Survivors still need both
    // full reach checks and an unobstructed ray to the support face.
    Math.abs(p.x + 0.5 - body.x) > survivalReach ||
    Math.abs(p.z + 0.5 - body.z) > survivalReach ||
    intersects(p, body) ||
    // Never plant the last exit shut while standing on the raised garden bed.
    ((block === "poppy" || block === "oxeye_daisy") && body.y > p.y) ||
    Math.hypot(p.x + 0.5 - body.x, p.y + 0.5 - eye, p.z + 0.5 - body.z) > survivalReach
  )
    return false;
  const dx = (s.x + p.x + 1) / 2 - body.x,
    dy = (s.y + p.y + 1) / 2 - eye,
    dz = (s.z + p.z + 1) / 2 - body.z;
  const distance = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(distance) || distance > survivalReach) return false;
  // Walk the open eye-to-face segment by voxel crossings. At a grid plane,
  // start in the cell entered by the ray. A stationary axis uses floor.
  const startCell = (v: number, d: number) => (d < 0 ? Math.ceil(v) - 1 : Math.floor(v));
  const crossing = (v: number, d: number, cell: number) =>
    d === 0 ? Infinity : (cell + (d > 0 ? 1 : 0) - v) / d;
  let x = startCell(body.x, dx);
  let y = startCell(eye, dy);
  let z = startCell(body.z, dz);
  // Each axis crosses at most five planes within 4.5 blocks. Fail closed
  // if malformed coordinates ever prevent progress.
  for (let i = 0; i < 16; i++) {
    const q = { x, y, z };
    if (!sameCell(q, s) && !sameCell(q, p) && !read(q)?.clear) return false;
    const tx = crossing(body.x, dx, x);
    const ty = crossing(eye, dy, y);
    const tz = crossing(body.z, dz, z);
    const next = Math.min(tx, ty, tz);
    if (next >= 1) return true;
    // Step tied axes together. A corner touch alone enters neither side cell.
    if (tx === next) x += Math.sign(dx);
    if (ty === next) y += Math.sign(dy);
    if (tz === next) z += Math.sign(dz);
  }
  return false;
}

export function layerWork(
  read: Terrain,
  todo: ReadonlySet<Target>,
  count: (block: string) => number,
) {
  const firstTarget = todo.values().next().value!;
  const layer = firstTarget.position.y;
  const stand = firstTarget.closeFrom;
  const work: Work[] = [];
  // This synchronous pass uses one snapshot. Never carry stock across actions.
  const available = new Map<string, boolean>();
  let missing = false;
  for (const t of todo) {
    if (t.position.y !== layer || (t !== firstTarget && (stand || t.closeFrom))) break;
    const name = read(t.position)?.name;
    if (name === t.block) return { layer, stand, work, missing, matched: t };
    if (!name || !air.has(name)) throw new Pause(describeHouseObstacle(t.position, name));
    const support = supportFor(read, t);
    if (!support) continue;
    if (!available.has(t.block)) available.set(t.block, count(t.block) > 0);
    if (!available.get(t.block)) {
      missing = true;
      continue;
    }
    work.push({ target: t, support });
  }
  return { layer, stand, work, missing };
}

// The drawing may list the opposite end of each row first. On a level
// floor, keep placing from the same side of the stand while possible.
// Never move a closer tile in front of the original click ray.
function floorWork(read: Terrain, body: Vec3, work: Work[], floor: number, last?: Vec3) {
  const first = work.find((w) => reachable(read, body, w));
  if (!first || !last || body.y < floor + 1 || last.y !== floor) return first;
  const flat = (w: Work) =>
    !w.target.closeFrom &&
    w.target.position.y === floor &&
    w.target.block === "oak_planks" &&
    w.support.y === floor - 1;
  if (!flat(first)) return first;
  const dx = last.x + 0.5 - body.x;
  const dz = last.z + 0.5 - body.z;
  let best = first;
  let bestAngle = Math.PI;
  for (const w of work) {
    if (!flat(w)) continue;
    const p = w.target.position;
    const x = p.x + 0.5 - body.x;
    const z = p.z + 0.5 - body.z;
    if (Math.hypot(x, z) > survivalReach) continue;
    const angle = Math.atan2(Math.abs(x * dz - z * dx), x * dx + z * dz);
    if (angle >= bestAngle) continue;
    if (w !== first) {
      if (!reachable(read, body, w)) continue;
      if (!reachable((q) => (sameCell(q, p) ? undefined : read(q)), body, first)) continue;
    }
    bestAngle = angle;
    best = w;
  }
  return best;
}

// Test a short overhang in placement order. A side face can be visible
// from the cell centre but disappear if the walk lands a little short.
// The forecast is local to one decision. Never carry it across actions.
function eaveOrder(read: Terrain, stand: Vec3, work: Work[]) {
  if (work.length < 2 || work.length > 3 || !dryStand(read, stand)) return;
  const sides = work.filter((w) => w.support.y === w.target.position.y);
  if (sides.length !== 2) return;
  const deck = work.filter((w) => !sides.includes(w));
  if (deck.some((w) => !sameCell(w.support, up(w.target.position, -1)))) return;
  sides.sort((a, b) => horizontal(stand, b.target.position) - horizontal(stand, a.target.position));
  const order = [...deck, ...sides];
  const placed = new Set<string>();
  const view: Terrain = (p) =>
    placed.has(key(p)) ? { name: "oak_planks", ground: true, clear: false, sky: 0 } : read(p);
  for (const job of order) {
    const { target, support } = job;
    const p = target.position;
    if (
      target.closeFrom ||
      target.block !== "oak_planks" ||
      p.y !== stand.y - 1 ||
      !view(p)?.clear ||
      view(support)?.name !== "oak_planks"
    )
      return;
    const ref = supportFor(view, target);
    if (!ref || !sameCell(ref, support)) return;
    for (const dx of [0.3, 0.5, 0.7])
      for (const dz of [0.3, 0.5, 0.7])
        if (!reachable(view, { x: stand.x + dx, y: stand.y, z: stand.z + dz }, job)) return;
    placed.add(key(p));
  }
  return order;
}

// If placing the first board hides a more distant top face, try that board
// now. It must leave every other current click and support available.
export function keepRoofFace(
  read: Terrain,
  body: Vec3,
  work: Work[],
  first: Work,
  belowRidge = 1,
): Work {
  if (belowRidge === 2) {
    const stand = { x: Math.floor(body.x), y: body.y, z: Math.floor(body.z) };
    const next = eaveOrder(read, stand, work)?.[0];
    if (next) return reachable(read, body, next) ? next : first;
    if (!dryStand(read, stand)) return first;
  }
  const plain = (w: Work) =>
    !w.target.closeFrom &&
    w.target.block === "oak_planks" &&
    sameCell(w.support, up(w.target.position, -1));
  if (!plain(first) || body.y !== first.target.position.y + 1) return first;
  const covered =
    (p: Vec3): Terrain =>
    (q) =>
      sameCell(p, q) ? undefined : read(q);
  const afterFirst = covered(first.target.position);
  const visible = work.filter((w) => reachable(read, body, w));
  if (belowRidge === 2) {
    // A middle plank can itself hide the last top face. Follow only
    // blocked faces, then replan from the real landing after one click.
    let candidate = first;
    const checked = new Set<Work>();
    while (!checked.has(candidate)) {
      checked.add(candidate);
      const p = candidate.target.position;
      const base = read(candidate.support);
      if (
        !read(p)?.clear ||
        !base?.ground ||
        (base.name !== "oak_planks" && base.name !== "oak_log")
      )
        return first;
      const after: Terrain = (q) =>
        sameCell(q, p) ? { name: "oak_planks", ground: true, clear: false, sky: 0 } : read(q);
      const hidden = visible.filter((w) => w !== candidate && !reachable(after, body, w));
      if (!hidden.length) {
        if (candidate === first) return first;
        for (const w of work) {
          if (plain(w) || horizontal(p, w.target.position) !== 1) continue;
          const ref = supportFor(after, w.target);
          if (!ref || !sameCell(ref, w.support)) return first;
        }
        return candidate;
      }
      const next = hidden.find((w) => plain(w) && w.target.position.y === p.y);
      if (!next) return first;
      candidate = next;
    }
    return first;
  }
  for (const w of visible) {
    const p = w.target.position;
    if (
      w === first ||
      !plain(w) ||
      p.y !== first.target.position.y ||
      reachable(afterFirst, body, w)
    )
      continue;
    const after = covered(p);
    if (visible.some((v) => v !== w && !reachable(after, body, v))) continue;
    // A side-supported board might pick a different reference next time.
    if (work.some((v) => !plain(v) && horizontal(p, v.target.position) === 1)) continue;
    return w;
  }
  return first;
}

type RidgeClick = { from: Vec3; job: Work };

// Cross a still open gable before its ridge divides the deck. Finish on
// the stair side. The route is a preference and never a movement permit.
export function roofRidge(
  read: Terrain,
  start: Vec3,
  work: Work[],
  exit: Vec3,
): RidgeClick[] | undefined {
  if (work.length < 8 || work.length > 14 || exit.y >= start.y) return;
  const row = [...work].sort((a, b) => a.target.position.z - b.target.position.z);
  const { x, y, z } = row[0]!.target.position;
  const side = Math.sign(exit.x - x);
  if (!side || y !== start.y || (start.x - x) * side >= 0 || Math.abs(exit.x - x) < 2) return;
  if (
    row.some(
      ({ target, support }, i) =>
        target.closeFrom ||
        target.block !== "oak_planks" ||
        !sameCell(target.position, { x, y, z: z + i }) ||
        !sameCell(support, up(target.position, -1)) ||
        read(support)?.name !== "oak_planks" ||
        !read(target.position)?.clear,
    )
  )
    return;

  // At a two-cell offset, three boards either way fit both reach tests
  // with 0.2 cells of landing error. Recheck each ray below.
  const end = z + row.length - 1;
  if (start.z < z || start.z > end) return;
  const sign = start.z - z < end - start.z ? 1 : -1;
  const far = sign === 1 ? end : z;
  const first = { x: x + side * 2, y, z: start.z };
  const last = { ...first, z: far - sign * 3 };
  if (Math.abs(last.z - exit.z) >= Math.abs(start.z - exit.z)) return;
  const traverse = Math.abs(first.x - start.x);
  const along = sign * (last.z - first.z);
  if (traverse > 8 || along < 1 || along > 7) return;
  const deck = (p: Vec3) => dryStand(read, p) && read(up(p, -1))?.name === "oak_planks";
  for (let i = 0; i <= traverse; i++) if (!deck({ ...start, x: start.x + side * i })) return;
  for (let i = 1; i <= along; i++) if (!deck({ ...first, z: first.z + sign * i })) return;

  const result: RidgeClick[] = [];
  const placed = new Set<string>();
  const view: Terrain = (p) => (placed.has(key(p)) ? undefined : read(p));
  for (const from of [first, last]) {
    const distance = (w: Work) => Math.abs(w.target.position.z - from.z);
    const batch = row
      .filter((w) => !placed.has(key(w.target.position)) && distance(w) <= 3)
      .sort((a, b) => distance(b) - distance(a));
    for (const job of batch) {
      for (const dx of [0.3, 0.5, 0.7])
        for (const dz of [0.3, 0.5, 0.7])
          if (!reachable(view, { x: from.x + dx, y, z: from.z + dz }, job)) return;
      result.push({ from, job });
      placed.add(key(job.target.position));
    }
  }
  return result.length === row.length ? result : undefined;
}

// Search dry, reversible steps. A player-provided stair is usable, but no temporary
// scaffold outside the approved drawing may be added or removed by this task.
export function approach(
  source: Terrain,
  start: Vec3,
  work: Work[],
  owner: Vec3,
  visited: ReadonlySet<string>,
  fitsWalk: (route: Vec3[]) => boolean,
  stand?: Vec3,
  ordinary = true,
  floorY = start.y,
  eaves = false,
): Vec3[] | undefined {
  const cached = new Map<string, ReturnType<Terrain>>();
  const read: Terrain = (p) => {
    const id = key(p);
    if (!cached.has(id)) cached.set(id, source(p));
    return cached.get(id);
  };
  const queue = [{ p: start, path: [start] }],
    seen = new Set([key(start)]);
  let best: Vec3[] | undefined,
    score = 0,
    stop = 65;
  for (const { p, path } of queue) {
    if (path.length > stop || seen.size > 4096) break;
    if (path.length > 1 && !visited.has(key(p)) && (!stand || sameCell(p, stand))) {
      const body = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
      let count = 0;
      for (const w of work) if (reachable(read, body, w)) count++;
      // Each stand is enqueued once. With a fixed destination, no other
      // cell can improve this result, even if every click is blocked.
      if (stand) return count ? path : undefined;
      if (count) {
        stop = Math.min(stop, path.length + 3);
        const rating = count / (1 + path.length * 0.18);
        if (rating > score) {
          score = rating;
          best = path;
        }
      }
    }
    if (path.length >= stop) continue;
    for (const dy of [0, 1, -1])
      for (const q of around(p)) {
        const to = up(q, dy),
          id = key(to);
        if (
          seen.has(id) ||
          horizontal(to, start) > 38 ||
          Math.abs(to.y - start.y) > 20 ||
          intersects(to, owner) ||
          !dryStand(read, to) ||
          (dy !== 0 && !read(up(dy > 0 ? p : to, 2))?.clear)
        )
          continue;
        seen.add(id);
        queue.push({ p: to, path: [...path, to] });
      }
  }
  // A level approach can settle short of the cell centre. Prefer the next
  // checked stand on that same leg only when every click at the nearer one
  // is fragile and all of them survive the same offset at the next stand.
  if (!best || stand) return best;
  if (constructionLeg(best).length !== best.length)
    return ordinary ? fewerLevelTurns(best, seen, visited, fitsWalk) : best;
  const end = best.at(-1)!;
  if (end.y !== start.y) return best;
  const dx = end.x - best.at(-2)!.x;
  const dz = end.z - best.at(-2)!.z;
  const feet = (p: Vec3, short: number) => ({
    x: p.x + 0.5 - dx * short,
    y: p.y,
    z: p.z + 0.5 - dz * short,
  });
  // A straight walk can reach beyond the local BFS scoring window. For
  // ordinary ground work only, prefer a strict superset of the old clicks
  // at both landing offsets. Extra distance is still charged in full.
  if (
    ordinary &&
    end.y === floorY &&
    best.length < 9 &&
    work.every(
      ({ target, support }) =>
        !target.closeFrom &&
        target.position.y === end.y &&
        support.y === end.y - 1 &&
        (target.block === "oak_planks" || target.block === "oak_log"),
    )
  ) {
    const original = work.filter((w) => reachable(read, feet(end, 0), w));
    if (original.length < work.length) {
      const extension = [...best];
      let improved: Vec3[] | undefined;
      let coverage = original.length;
      while (extension.length < 9) {
        const last = extension.at(-1)!;
        const cell = { ...last, x: last.x + dx, z: last.z + dz };
        if (
          visited.has(key(cell)) ||
          intersects(cell, owner) ||
          !dryStand(read, cell) ||
          work.some((w) => sameCell(w.target.position, cell))
        )
          break;
        extension.push(cell);
        if (constructionLeg(extension).length !== extension.length || !fitsWalk(extension)) break;
        const center = feet(cell, 0),
          short = feet(cell, 0.2);
        const robust = (w: Work) => reachable(read, center, w) && reachable(read, short, w);
        if (!original.every(robust)) continue;
        const count = work.filter(robust).length;
        if (count > coverage) {
          coverage = count;
          improved = [...extension];
          if (coverage === work.length) break;
        }
      }
      if (improved) return improved;
    }
  }
  const next = { x: end.x + dx, y: end.y, z: end.z + dz };
  if (!seen.has(key(next)) || visited.has(key(next)) || sameCell(start, next)) return best;
  const longer = [...best, next];
  if (constructionLeg(longer).length !== longer.length || !fitsWalk(longer)) return best;
  // Spend the extra block of walking only if the next landing can
  // finish this entire edge and the old landing cannot do so reliably.
  if (
    ordinary &&
    eaves &&
    !intersects(next, owner) &&
    eaveOrder(read, next, work) &&
    !eaveOrder(read, end, work)
  )
    return longer;
  for (const job of work) {
    if (!reachable(read, feet(end, 0), job)) continue;
    if (
      reachable(read, feet(end, 0.2), job) ||
      !reachable(read, feet(next, 0), job) ||
      !reachable(read, feet(next, 0.2), job)
    )
      return best;
  }
  return longer;
}

function constructionLeg(route: readonly Vec3[]) {
  // Mineflayer can cut the inside of a corner while landing a jump.
  // End each change of elevation on its own square and replan there.
  const segment = splitPath(route)[0]!;
  const leg = segment.slice(0, 2);
  const start = leg[0]!,
    first = leg[1]!;
  if (first.y === start.y)
    for (const next of segment.slice(2)) {
      const prev = leg.at(-1)!;
      if (
        next.y !== start.y ||
        next.x - prev.x !== first.x - start.x ||
        next.z - prev.z !== first.z - start.z
      )
        break;
      leg.push(next);
    }
  return leg;
}

// The breadth-first search keeps the first path to each stand. Among equally
// short level paths to that same stand, a second turn costs an extra move.
// Only consider cells already checked by this search. We still dispatch one
// straight leg and observe the world again before taking another step.
export function fewerLevelTurns(
  route: Vec3[],
  seen: ReadonlySet<string>,
  visited: ReadonlySet<string>,
  fitsWalk: (route: Vec3[]) => boolean,
): Vec3[] {
  // At most eight steps plus the start, within one splitPath distance window.
  if (route.length < 4 || route.length > 9) return route;
  const start = route[0]!;
  const end = route.at(-1)!;
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  if (
    !dx ||
    !dz ||
    Math.abs(dx) + Math.abs(dz) !== route.length - 1 ||
    route.some((p) => p.y !== start.y)
  )
    return route;
  const rest = route.slice(constructionLeg(route).length - 1);
  if (rest.length <= 1 || constructionLeg(rest).length === rest.length) return route;
  for (const first of ["x", "z"] as const) {
    const alternative = [start];
    let p = start;
    for (const axis of [first, first === "x" ? "z" : "x"] as const) {
      const step = Math.sign(end[axis] - start[axis]);
      for (let i = 0; i < Math.abs(end[axis] - start[axis]); i++) {
        p = { ...p, [axis]: p[axis] + step };
        alternative.push(p);
      }
    }
    if (
      alternative.slice(1).every((cell) => seen.has(key(cell)) && !visited.has(key(cell))) &&
      fitsWalk(alternative)
    )
      return alternative;
  }
  return route;
}

export async function runHouseConstruction(
  ctx: ScoutContext,
  origin: Vec3,
  blocks: readonly HouseVoxel[],
  progress: (count: number) => Promise<void>,
  timberReturn?: (distance: number) => Promise<void>,
): Promise<Result> {
  const { minecraft: mc, taskController: tasks, taskLease, budget, executor } = ctx;
  let built = 0;
  let verifiedZero = false;
  const stopped = (reply: string): Result => ({
    status: "stopped",
    reply,
    built,
    ...(verifiedZero ? { verifiedZero: true as const } : {}),
  });
  const task = tasks.current();
  if (
    !task ||
    !ctx.isCurrent() ||
    ctx.signal.aborted ||
    !tasks.isLeaseLive(taskLease) ||
    executor.isBusy() ||
    budget.snapshot().active ||
    task.constraints?.walkDestination ||
    task.disclosure.resourceGoal ||
    !houseActions.every(
      (a) => task.disclosure.expectedActions.includes(a) && tasks.allowsTaskAction(taskLease, a),
    )
  )
    return stopped(changed);
  if (!mc.journeyCell || !mc.followPositions)
    return stopped("无法核实地形和玩家位置，我不会动工。");
  const read: Terrain = (p) => mc.journeyCell?.(p);
  const lease = budget.begin(taskLease, { allowedActions: houseActions });
  const invalid = new AbortController();
  const off = budget.onInvalidated(() => invalid.abort());
  const signal = AbortSignal.any([invalid.signal, ctx.signal]);
  const live = () =>
    !signal.aborted &&
    ctx.isCurrent() &&
    tasks.isLeaseLive(taskLease) &&
    budget.checkLease(lease).ok;
  const check = () => {
    if (!live()) throw new Pause(changed);
  };
  // Counters are scoped to one lease. Never send items, positions or task IDs.
  const timing = {
    placements: 0,
    immediate: 0,
    slotHints: 0,
    slotTimers: 0,
    slotWaitMs: 0,
    standChecks: 0,
    standWaitMs: 0,
  };
  let moving = false;
  const interrupt = () => {
    if (moving && tasks.isLeaseLive(taskLease)) executor.stopAll({ preserveTask: true });
  };
  signal.addEventListener("abort", interrupt);
  try {
    const drawing = targets(origin, blocks);
    const width = Math.max(...drawing.map((t) => t.position.x)) - origin.x + 1;
    const depth = Math.max(...drawing.map((t) => t.position.z)) - origin.z + 1;
    const top = drawing.at(-1)!.position.y;
    const { plan, walk, postLayer } = reserveStaircase(drawing, origin, width, depth);
    let useWalk = !!walk;
    const descent = plan.find((t) => t.closeFrom)?.closeFrom;
    const ridgeLength = plan.filter((t) => t.position.y === top).length;
    let ridge: RidgeClick[] | undefined;
    let checkedRidge = false;
    const inside = (q: Vec3) =>
      q.x > origin.x - 0.31 &&
      q.x < origin.x + width + 0.31 &&
      q.z > origin.z - 0.31 &&
      q.z < origin.z + depth + 0.31 &&
      q.y >= origin.y - 1 &&
      q.y < top + 2;
    const safe = (world: WorldSnapshot) => {
      const pair = mc.followPositions?.(ctx.ownerUsername);
      // Mineflayer can include its own entity in nearbyEntities. Exclude at most
      // one exact match, never another player merely sharing the same cell.
      let ownEntity = false;
      return (
        !!pair &&
        !inside(pair.owner) &&
        !!world.ownerPosition &&
        !inside(world.ownerPosition) &&
        !world.nearbyEntities?.some((e) => {
          if (e.kind !== "player" && e.kind !== "minecraft:player") return false;
          if (!ownEntity && sameCell(e.position, world.botPosition)) {
            ownEntity = true;
            return false;
          }
          return inside(e.position);
        })
      );
    };
    function walkReady(world: WorldSnapshot, leg: readonly Vec3[]) {
      const now = mc.followPositions?.(ctx.ownerUsername);
      return (
        !!now &&
        live() &&
        safe(world) &&
        sameCell(walkingCell(mc, now.bot), leg[0]!) &&
        leg.every((p) => !intersects(p, now.owner) && dryStand(read, p))
      );
    }
    async function observe() {
      check();
      const world = await mc.snapshot(ctx.ownerUsername);
      check();
      if (!world.ownerPosition || !mc.followPositions?.(ctx.ownerUsername))
        throw new Pause("我暂时看不到你，无法确认施工区安全。");
      if (!safe(world)) throw new Pause(occupied);
      if (!(world.health > 8) || survivalPriority(world) === "nearby_threat")
        throw new Pause("附近有危险或我的生命值太低，先暂停施工。");
      return world;
    }
    const count = (w: WorldSnapshot, name: string) =>
      w.inventorySummary.reduce(
        (n, i) =>
          n +
          (i.name.replace(/^minecraft:/u, "") === name &&
          Number.isSafeInteger(i.count) &&
          i.count > 0
            ? i.count
            : 0),
        0,
      );
    function verifyZone(safety: SafetyContext) {
      const spawn = safety.spawn;
      if (
        !spawn ||
        !Number.isFinite(spawn.x) ||
        !Number.isFinite(spawn.z) ||
        plan.some((t) => horizontal(spawn, t.position) <= defaultSafetyLimits.spawnProtectionRadius)
      )
        throw new Pause(protectedArea);
      if (inside(safety.owner)) throw new Pause(occupied);
    }
    const todo = new Set<Target>();
    const scan = () => {
      verifiedZero = false;
      let known = true;
      todo.clear();
      let reason: string | undefined;
      built = 0;
      for (const t of plan) {
        const cell = read(t.position);
        if (!cell) known = false;
        if (cell?.name === t.block) {
          built++;
          continue;
        }
        if (!cell || !air.has(cell.name)) reason ??= describeHouseObstacle(t.position, cell?.name);
        if (t.position.y === origin.y) {
          const below = read(up(t.position, -1));
          if (!below) known = false;
          if (!below?.ground) reason ??= "地板下缺少稳固支撑，位置（" + key(t.position) + "）。";
        }
        todo.add(t);
      }
      // A known obstruction can stop a full scan with no matching blocks.
      verifiedZero = known && built === 0;
      if (reason) throw new Pause(reason);
    };
    async function execute(
      action: Action,
      safety: SafetyContext,
      valid: () => boolean,
      corridor?: Vec3[],
    ) {
      check();
      const blockChanges = action.kind === "place_block" ? 1 : 0;
      const travel = corridor ? pathCharge(corridor) : 0;
      const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
      const b = tasks.budgetSnapshot();
      if (!valid() || !tasks.allowsTaskAction(taskLease, action.kind)) throw new Pause(changed);
      if (
        b.toolCalls >= b.limits.maxToolCalls ||
        b.blockChanges >= b.limits.maxBlockChanges ||
        b.horizontalTravel + travel > b.limits.maxHorizontalTravel ||
        estimatedTravelDistance > defaultSafetyLimits.travelConfirmationDistance ||
        budget.snapshot().attemptedPlaceCount >= defaultSafetyLimits.placeConfirmationThreshold ||
        !budget.consume(action.kind, lease, { blockChanges, horizontalTravel: travel }).ok
      )
        throw new Pause(limit);
      if (travel) budget.recordHorizontalTravel(travel);
      moving = true;
      try {
        const result = await executor.execute(
          action,
          {
            ...safety,
            taskLease,
            worldGeneration: ctx.worldGeneration,
            prepaidActionCosts: { toolCalls: 1, blockChanges },
            estimatedPlaceCount: budget.snapshot().attemptedPlaceCount,
            estimatedTravelDistance,
            reservedHorizontalTravel: travel,
          },
          {
            isLive: () => moving && live(),
            roadStillSafe: valid,
            ...(action.kind === "place_block" && action.blockName === "oak_planks"
              ? { housePlanks: true as const }
              : {}),
            ...(corridor ? { corridor } : {}),
          },
        );
        check();
        if (
          result.status === "failed" &&
          action.kind === "place_block" &&
          action.blockName === "oak_planks"
        ) {
          switch (result.reason) {
            case "Error: " + HOUSE_FREE_SLOT_REQUIRED:
              throw new Pause("快捷栏已满，换木板时可能混入特殊木板。请腾出一格快捷栏再继续。");
            case "Error: " + HOUSE_PLAIN_PLANKS_REQUIRED:
              throw new Pause(
                "没找到能安全使用的普通橡木板。请把未改名、没有附加属性的橡木板放到快捷栏。",
              );
            case "Error: " + HOUSE_INVENTORY_CHANGED:
              throw new Pause("拿木板时背包状态有变化。请关掉容器，检查手上的木板后再继续。");
          }
        }
        if (result.status !== "completed")
          throw new Pause(
            result.status === "confirmation_required"
              ? limit
              : action.kind === "move_to"
                ? "走不到安全的施工站位，请留出通道。"
                : "位置（" + key(action.position) + "）放置失败，请检查障碍物、材料或领地权限。",
          );
      } finally {
        moving = false;
      }
    }
    check();
    scan();
    const initial = await observe();
    verifyZone(await ctx.safetyContextProvider());
    check();
    // A timber run can end well beyond the local construction search. Keep
    // this walk outside the 32 failed work-stand attempts, but on the same
    // task lease, movement budget, cancellation signal and dispatch fence.
    if (timberReturn && todo.size) {
      const from = walkingCell(mc, initial.botPosition);
      const gap = (p: Vec3) =>
        Math.hypot(
          Math.max(0, origin.x - p.x, p.x - origin.x - width + 1),
          Math.max(0, origin.z - p.z, p.z - origin.z - depth + 1),
        );
      if (gap(from) > 24) {
        await timberReturn(Math.ceil(gap(from)));
        check();
        const pair = mc.followPositions?.(ctx.ownerUsername);
        if (!pair || !safe(initial)) throw new Pause(occupied);
        const dry: Terrain = (p) => (intersects(p, pair.owner) ? undefined : read(p));
        const floors = plan
          .filter((t) => t.position.y === origin.y)
          .map(({ position: p }) => (read(p)?.ground ? up(p) : p))
          .filter((p) => dryStand(dry, p))
          .sort((a, b) => horizontal(a, from) - horizontal(b, from));
        let path: Vec3[] | undefined;
        for (const goal of floors.slice(0, 3)) {
          const route = planJourney(dry, from, goal, "high", undefined, "timber");
          // A partial A* result is not a verified path back to the site.
          if (route && !route.work && sameCell(route.path.at(-1)!, goal)) {
            path = route.path;
            break;
          }
        }
        if (!path) throw new Pause("材料已齐，找不到回工地的安全步行路线，请留出干燥通道。");
        for (let i = 0; i < path.length - 1 && gap(path[i]!) > 8;) {
          const world = await observe();
          const safety = await ctx.safetyContextProvider();
          check();
          verifyZone(safety);
          const b = tasks.budgetSnapshot();
          // planJourney uses cardinal steps. Even a short remaining travel
          // allowance may advance part of a leg before the next resume.
          const steps = Math.floor(
            Math.min(
              8,
              b.limits.maxHorizontalTravel - b.horizontalTravel,
              defaultSafetyLimits.travelConfirmationDistance - budget.unconfirmedTravel(),
            ),
          );
          if (steps < 1) throw new Pause(limit);
          const leg = path.slice(i, i + steps + 1);
          const position = leg.at(-1)!;
          const valid = () => walkReady(world, leg);
          if (!valid()) throw new Pause("回工地的道路或玩家位置发生变化，请重新确认通道。");
          await execute({ kind: "move_to", position }, safety, valid, leg);
          const arrived = mc.followPositions?.(ctx.ownerUsername);
          if (!arrived || !sameCell(walkingCell(mc, arrived.bot), position))
            throw new Pause("没有到达预定的返程落脚点，已暂停施工。");
          i += leg.length - 1;
        }
        check();
        scan();
      }
    }
    // Estimate only. Dispatch still validates and charges each actual leg.
    function fitsWalk(route: Vec3[]) {
      const b = tasks.budgetSnapshot();
      let calls = 1; // Reserve a placement after the walk.
      let travel = 0;
      while (route.length > 1) {
        const leg = constructionLeg(route);
        calls++;
        travel += pathCharge(leg);
        route = route.slice(leg.length - 1);
      }
      return (
        b.toolCalls + calls <= b.limits.maxToolCalls &&
        b.horizontalTravel + travel <= b.limits.maxHorizontalTravel &&
        budget.unconfirmedTravel() + travel <= defaultSafetyLimits.travelConfirmationDistance
      );
    }
    const visited = new Set<string>();
    let movesWithoutProgress = 0;
    let lastFloor: Vec3 | undefined;
    let pendingSlot: { item: string; before: number } | undefined;
    // Retire each late match once. Never reopen it in this lease, even if the
    // cell changes again. The final scan catches removals without another write.
    let lateMatches = 0;
    function retireMatch(target: Target) {
      verifiedZero = false;
      todo.delete(target);
      built++;
      lateMatches++;
    }
    while (todo.size || pendingSlot) {
      let world = await observe();
      // The block update may precede the slot update. Use the successful
      // full safety snapshot to select the next tile, without a second
      // identical read. After any wait we always observe again.
      if (pendingSlot) {
        if (count(world, pendingSlot.item) < pendingSlot.before) timing.immediate++;
        let hinted = false;
        for (let attempt = 0; count(world, pendingSlot.item) >= pendingSlot.before; attempt++) {
          if (attempt >= 24) throw new Pause("方块已经放好，但背包数量还没同步，先暂停建造。");
          // The hint merely wakes the existing poll. Only a fresh, safe world
          // snapshot can confirm consumption, including after the final tile.
          const startWait = performance.now();
          const wake =
            !hinted && mc.waitForPlacementInventory
              ? await mc.waitForPlacementInventory(pendingSlot.item, pendingSlot.before, signal)
              : await delay(60, "timer" as const, { signal });
          timing.slotWaitMs += performance.now() - startWait;
          if (wake === "hint") {
            // A transient slot rearrangement must not spin through 24 polls.
            hinted = true;
            timing.slotHints++;
          } else timing.slotTimers++;
          world = await observe();
          if (wake === "hint" && count(world, pendingSlot.item) >= pendingSlot.before) {
            // A transient debit must not shorten the last poll. Finish this
            // same interval, even if there are no more attempts available.
            const resumed = performance.now();
            const remaining = Math.ceil(60 - (resumed - startWait));
            if (remaining > 0) {
              await delay(remaining, undefined, { signal });
              timing.slotWaitMs += performance.now() - resumed;
              timing.slotTimers++;
              world = await observe();
            }
          }
        }
        pendingSlot = undefined;
        if (!todo.size) break;
      }
      const start = walkingCell(mc, world.botPosition);
      if (!dryStand(read, start)) throw new Pause("我脚下不稳定，站稳后再继续施工。");
      const { layer, stand, work, missing, matched } = layerWork(read, todo, (block) =>
        count(world, block),
      );
      if (matched) {
        retireMatch(matched);
        continue;
      }
      if (!work.length) {
        if (missing) {
          // Only the self-gathering oak workflow returns from a timber trip.
          // Reprice the site here, but leave crafting and logging to a fresh
          // approved supply step. A placement lease grants neither action.
          if (
            timberReturn &&
            blocks.every((b) => b.block === "oak_log" || b.block === "oak_planks")
          ) {
            const bill = planHouseMaterials(blocks, world.inventorySummary, origin, read);
            if (bill.blocked)
              throw new Pause(describeHouseObstacle(bill.blocked, bill.blockedName));
            built = bill.built;
            verifiedZero = built === 0;
            const need = bill.gatherOakLogs
              ? `正屋还差 ${bill.gatherOakLogs} 根橡木原木。说“继续建造”后我会先找能安全采伐的橡树。`
              : bill.craftOakPlanks
                ? "已有原木够制板。说“继续建造”后我会预留梁柱用料，再合成木板。"
                : "现场已有变化。说“继续建造”后我会重新核对原图纸。";
            return {
              ...stopped(`已核实 ${built}/${blocks.length} 块，` + need),
              missingLogs: bill.gatherOakLogs,
            };
          }
          // The initial scan excludes matching blocks. Each verified placement
          // also leaves todo before the next inventory snapshot.
          const remaining = new Map<string, number>();
          for (const { block } of todo) remaining.set(block, (remaining.get(block) ?? 0) + 1);
          const shortages: string[] = [];
          for (const [block, required] of remaining) {
            const deficit = required - count(world, block);
            if (deficit > 0) shortages.push(`${deficit} ${unit(block)}${blockLabel(block)}`);
          }
          throw new Pause("盖完这栋房子还缺 " + shortages.join("、") + "。补齐后说“继续建造”。");
        }
        throw new Pause("第 " + (layer - origin.y + 1) + " 层缺少可安全点击的相邻支撑，先停工。");
      }
      const safety = await ctx.safetyContextProvider();
      check();
      verifyZone(safety);
      const current = mc.followPositions?.(ctx.ownerUsername);
      if (!current || !safe(world)) throw new Pause(occupied);
      // Try a preference only while the original unrestricted work list
      // remains available. A failed route or an offset landing falls back
      // immediately, with the original visited cells and movement budget.
      if (!checkedRidge && descent && !stand && layer === top) {
        checkedRidge = true;
        if (work.length === ridgeLength && count(world, "oak_planks") >= ridgeLength)
          ridge = roofRidge(read, start, work, descent);
      }
      // Only reuse the target identity and the intended stand. The current
      // layer scan supplies the actual job, inventory and reference block.
      const click = ridge?.find((entry) => todo.has(entry.job.target));
      const currentJob = click && work.find((w) => w.target === click.job.target);
      const ridgeHint =
        click && currentJob && sameCell(currentJob.support, click.job.support)
          ? { from: click.from, jobs: [currentJob] }
          : undefined;
      if (!ridgeHint) ridge = undefined;
      const hint =
        ridgeHint ?? (useWalk && !stand && layer === postLayer ? walk?.(todo, work) : undefined);
      const preferred =
        hint && (!hint.from || sameCell(start, hint.from))
          ? floorWork(read, current.bot, hint.jobs, origin.y, lastFloor)
          : undefined;
      let path =
        hint && !preferred && !(hint.from && sameCell(start, hint.from))
          ? approach(read, start, hint.jobs, current.owner, visited, fitsWalk, hint.from, false)
          : undefined;
      if (path && ridgeHint && (constructionLeg(path).length !== path.length || !fitsWalk(path)))
        path = undefined;
      if (path && !fitsWalk(path) && floorWork(read, current.bot, work, origin.y, lastFloor))
        path = undefined;
      if (hint && !preferred && !path) {
        if (ridgeHint) ridge = undefined;
        else useWalk = false;
      }
      const selected =
        preferred ??
        (!path &&
          (!stand || sameCell(start, stand)) &&
          floorWork(read, current.bot, work, origin.y, lastFloor));
      const eaves = !!descent && !stand && layer === top - 2;
      const job =
        selected && !preferred && !stand && descent && (layer === top - 1 || eaves)
          ? keepRoofFace(read, current.bot, work, selected, top - layer)
          : selected;
      if (!job) {
        // A checked cell centre can have a clear ray while the bot settles a few
        // centimetres to one side. Try another vantage point instead of oscillating.
        lastFloor = undefined;
        visited.add(key(start));
        const route =
          path ??
          approach(
            read,
            start,
            work,
            current.owner,
            visited,
            fitsWalk,
            stand,
            true,
            origin.y,
            eaves,
          );
        if (!route || ++movesWithoutProgress > 32)
          throw new Pause(
            "够不到第 " + (layer - origin.y + 1) + " 层，请在外侧留出通道或搭一段安全台阶再继续。",
          );
        const leg = constructionLeg(route);
        const position = leg.at(-1)!;
        await execute({ kind: "move_to", position }, safety, () => walkReady(world, leg), leg);
        let previousFeet: Vec3 | undefined;
        for (let i = 0; i < 15; i++) {
          check();
          const p = mc.followPositions?.(ctx.ownerUsername)?.bot;
          if (
            p &&
            Math.abs(p.y - position.y) < 0.01 &&
            previousFeet &&
            horizontal(previousFeet, p) < 0.01 &&
            Math.abs(p.y - previousFeet.y) < 0.01
          )
            break;
          previousFeet = p;
          const startWait = performance.now();
          await delay(60, undefined, { signal });
          timing.standWaitMs += performance.now() - startWait;
          timing.standChecks++;
        }
        const pair = mc.followPositions?.(ctx.ownerUsername);
        if (!pair || !sameCell(walkingCell(mc, pair.bot), position))
          throw new Pause("未到达预定施工站位，先停下检查。");
        continue;
      }
      const { target, support } = job;
      const { position, block: blockName } = target;
      const observed = await mc.inspectBlock(position);
      check();
      if (observed && sameCell(observed.position, position) && observed.name === blockName) {
        if (read(position)?.name !== blockName)
          throw new Pause("施工位置的两次核对结果不一致，请核对现场后继续建造。");
        retireMatch(target);
        continue;
      }
      if (!observed || !sameCell(observed.position, position) || !air.has(observed.name))
        throw new Pause(describeHouseObstacle(position, observed?.name));
      const ref = read(support);
      if (!ref?.ground) throw new Pause("支撑方块发生变化，已停工。");
      const action = { kind: "place_block", position, blockName } as const;
      const validation = validateBlockPlan({
        actions: [action],
        allowedActions: ["place_block"],
        allowedDigMaterials: [],
        allowedPlaceMaterials: [blockName],
        trustedBlocks: [observed, { position: support, name: ref.name }],
        snapshot: world,
        safetyContext: safety,
        authorization: {
          center: position,
          maxHorizontalDistance: 0,
          minY: position.y,
          maxY: position.y,
        },
        maxBlockChanges: 1,
      });
      if (!validation.ok)
        throw new Pause(
          validation.reason.includes("spawn") ? protectedArea : "施工位置被占用或支撑不安全。",
        );
      const valid = () => {
        if (!live() || !safe(world)) return false;
        const pair = mc.followPositions?.(ctx.ownerUsername),
          now = supportFor(read, target);
        return (
          !!pair &&
          (!stand || sameCell(walkingCell(mc, pair.bot), stand)) &&
          !!now &&
          sameCell(now, support) &&
          read(support)?.name === ref.name &&
          read(position)?.name === observed.name &&
          reachable(read, pair.bot, job) &&
          !world.nearbyEntities?.some((e) => intersects(position, e.position) && e.kind !== "item")
        );
      };
      // Once dispatched, even a failed placement could have changed the site.
      verifiedZero = false;
      await execute(action, safety, valid);
      if (read(position)?.name !== blockName)
        throw new Pause(
          "未能核实位置（" + key(position) + "）的" + blockLabel(blockName) + "，暂停施工。",
        );
      lastFloor =
        layer === origin.y && !stand && support.y < layer && blockName === "oak_planks"
          ? position
          : undefined;
      todo.delete(target);
      visited.clear();
      movesWithoutProgress = 0;
      built++;
      timing.placements++;
      await progress(built);
      check();
      pendingSlot = { item: blockName, before: count(world, blockName) };
    }
    if (lateMatches) {
      verifyZone(await ctx.safetyContextProvider());
      check();
    }
    await observe();
    scan();
    if (todo.size) throw new Pause("复查时发现部分方块发生变化，请核对现场后继续建造。");
    if (lateMatches) {
      const placed = timing.placements ? `本段只放置了 ${timing.placements} 块` : "本段未放置方块";
      return {
        status: "completed",
        built,
        reply: `已逐块核对 ${built} 个方块，全部符合图纸。施工时发现 ${lateMatches} 块已经就位，我${placed}。`,
      };
    }
    if (!timing.placements)
      return {
        status: "completed",
        built,
        reply: `已逐块核对 ${built} 个方块，现场原本就符合图纸，这次没有放置方块。`,
      };
    return { status: "completed", built, reply: "小屋盖好啦，已逐块核对 " + built + " 个方块。" };
  } catch (error) {
    return stopped(
      error instanceof Pause ? error.message : "无法核实施工现场或任务状态，已暂停建造。",
    );
  } finally {
    signal.removeEventListener("abort", interrupt);
    off();
    if (budget.checkLease(lease).ok) budget.end();
    if (timing.placements || timing.standChecks) {
      try {
        ctx.trace?.("house_timing", {
          ...timing,
          slotWaitMs: Math.round(timing.slotWaitMs),
          standWaitMs: Math.round(timing.standWaitMs),
        });
      } catch {
        // Diagnostics cannot turn a pause into a success or alter construction.
      }
    }
  }
}
