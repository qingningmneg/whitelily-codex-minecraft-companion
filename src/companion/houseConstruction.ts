import { setTimeout as delay } from "node:timers/promises";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import {
  horizontal,
  pathCharge,
  sameCell,
  splitPath,
  walkingCell,
} from "../resources/explorationRoute.js";
import { defaultSafetyLimits, type SafetyContext } from "../safety/safetyEngine.js";
import type { HouseVoxel } from "./houseDesign.js";
import { around, dryStand, planJourney, up, type Terrain } from "./journeyRoute.js";
import { publicItemLabel } from "./publicQueryReport.js";
import type { ScoutContext } from "./resourceExploration.js";

// Equipping the requested material is part of the adapter's placeBlock operation.
export const houseActions = ["get_state", "inspect_block", "move_to", "place_block"] as const;
type Action = Extract<GameAction, { kind: "move_to" | "place_block" }>;
type Target = { position: Vec3; block: string; closeFrom?: Vec3 };
type Work = { target: Target; support: Vec3 };
type Result = { status: "stopped" | "completed"; reply: string; built: number };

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
const obstacle = (p: Vec3, name?: string) =>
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
    return orderOpenEaves(main, origin, width, at(height, height)).concat(close, flowers);
  }
  return plan;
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
  if (distance > survivalReach) return false;
  // Stop at the clicked face or the reference itself. Never work through a wall.
  const steps = Math.ceil(distance * 12);
  for (let i = 1; i < steps; i++) {
    const q = {
      x: Math.floor(body.x + (dx * i) / steps),
      y: Math.floor(eye + (dy * i) / steps),
      z: Math.floor(body.z + (dz * i) / steps),
    };
    if (!sameCell(q, s) && !sameCell(q, p) && !read(q)?.clear) return false;
  }
  return true;
}

// Search dry, reversible steps. A player-provided stair is usable, but no temporary
// scaffold outside the approved drawing may be added or removed by this task.
function approach(
  source: Terrain,
  start: Vec3,
  work: Work[],
  owner: Vec3,
  visited: ReadonlySet<string>,
  stand?: Vec3,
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
  return best;
}

export async function runHouseConstruction(
  ctx: ScoutContext,
  origin: Vec3,
  blocks: readonly HouseVoxel[],
  progress: (count: number) => Promise<void>,
  returning?: (distance: number) => Promise<void>,
): Promise<Result> {
  const { minecraft: mc, taskController: tasks, taskLease, budget, executor } = ctx;
  let built = 0;
  const stopped = (reply: string): Result => ({ status: "stopped", reply, built });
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
    const plan = reserveStaircase(drawing, origin, width, depth);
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
      todo.clear();
      let reason: string | undefined;
      built = 0;
      for (const t of plan) {
        const cell = read(t.position);
        if (cell?.name === t.block) {
          built++;
          continue;
        }
        if (!cell || !air.has(cell.name)) reason ??= obstacle(t.position, cell?.name);
        if (t.position.y === origin.y && !read(up(t.position, -1))?.ground)
          reason ??= "地板下缺少稳固支撑，位置（" + key(t.position) + "）。";
        todo.add(t);
      }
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
            ...(corridor ? { corridor } : {}),
          },
        );
        check();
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
    if (returning && todo.size) {
      const from = walkingCell(mc, initial.botPosition);
      const gap = (p: Vec3) =>
        Math.hypot(
          Math.max(0, origin.x - p.x, p.x - origin.x - width + 1),
          Math.max(0, origin.z - p.z, p.z - origin.z - depth + 1),
        );
      if (gap(from) > 24) {
        await returning(Math.ceil(gap(from)));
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
          const valid = () => {
            const now = mc.followPositions?.(ctx.ownerUsername);
            return (
              !!now &&
              live() &&
              safe(world) &&
              sameCell(walkingCell(mc, now.bot), leg[0]!) &&
              leg.every((p) => !intersects(p, now.owner) && dryStand(read, p))
            );
          };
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
    const visited = new Set<string>();
    let movesWithoutProgress = 0;
    while (todo.size) {
      const world = await observe();
      const start = walkingCell(mc, world.botPosition);
      if (!dryStand(read, start)) throw new Pause("我脚下不稳定，站稳后再继续施工。");
      const firstTarget = todo.values().next().value!;
      const layer = firstTarget.position.y;
      const stand = firstTarget.closeFrom;
      const work: Work[] = [];
      let missing = false;
      for (const t of todo) {
        if (t.position.y !== layer || (t !== firstTarget && (stand || t.closeFrom))) break;
        const name = read(t.position)?.name;
        if (!name || !air.has(name)) throw new Pause(obstacle(t.position, name));
        const support = supportFor(read, t);
        if (!support) continue;
        if (!count(world, t.block)) {
          missing = true;
          continue;
        }
        work.push({ target: t, support });
      }
      if (!work.length) {
        if (missing) {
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
      const job =
        (!stand || sameCell(start, stand)) && work.find((t) => reachable(read, current.bot, t));
      if (!job) {
        // A checked cell centre can have a clear ray while the bot settles a few
        // centimetres to one side. Try another vantage point instead of oscillating.
        visited.add(key(start));
        const route = approach(read, start, work, current.owner, visited, stand);
        if (!route || ++movesWithoutProgress > 32)
          throw new Pause(
            "够不到第 " + (layer - origin.y + 1) + " 层，请在外侧留出通道或搭一段安全台阶再继续。",
          );
        // Mineflayer can cut the inside of a corner while landing a jump.
        // End each change of elevation on its own square and replan there.
        const segment = splitPath(route)[0]!;
        const leg = segment.slice(0, 2);
        const first = leg[1]!;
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
        const position = leg.at(-1)!;
        await execute(
          { kind: "move_to", position },
          safety,
          () => live() && safe(world) && leg.every((p) => dryStand(read, p)),
          leg,
        );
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
          await delay(60, undefined, { signal });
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
      if (!observed || !sameCell(observed.position, position) || !air.has(observed.name))
        throw new Pause(obstacle(position, observed?.name));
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
      await execute(action, safety, valid);
      if (read(position)?.name !== blockName)
        throw new Pause(
          "未能核实位置（" + key(position) + "）的" + blockLabel(blockName) + "，暂停施工。",
        );
      todo.delete(target);
      visited.clear();
      movesWithoutProgress = 0;
      built++;
      await progress(built);
      check();
      // The placed block can arrive a tick before the server updates its inventory slot.
      // Otherwise equip() can reselect an empty hand instead of opening the next stack.
      const previous = count(world, blockName);
      for (let attempt = 0; count(await observe(), blockName) >= previous; attempt++) {
        if (attempt >= 24) throw new Pause("方块已经放好，但背包数量还没同步，先暂停建造。");
        await delay(60, undefined, { signal });
      }
    }
    await observe();
    scan();
    if (todo.size) throw new Pause("复查时发现部分方块发生变化，请核对现场后继续建造。");
    return { status: "completed", built, reply: "小屋盖好啦，已逐块核对 " + built + " 个方块。" };
  } catch (error) {
    return stopped(
      error instanceof Pause ? error.message : "无法核实施工现场或任务状态，已暂停建造。",
    );
  } finally {
    signal.removeEventListener("abort", interrupt);
    off();
    if (budget.checkLease(lease).ok) budget.end();
  }
}
