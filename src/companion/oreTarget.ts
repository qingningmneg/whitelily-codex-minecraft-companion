import type { Vec3, WorldSnapshot } from "../domain/types.js";
import type { BreakTarget, InspectedBlock, MinecraftPort } from "../minecraft/minecraftPort.js";
import { floorCell, pathCharge, sameCell, walkingCell } from "../resources/explorationRoute.js";

export type OreKind =
  | "any"
  | "coal"
  | "iron"
  | "copper"
  | "gold"
  | "lapis"
  | "redstone"
  | "diamond"
  | "emerald"
  | "nether_gold"
  | "quartz"
  | "ancient_debris";
export interface OreTarget extends BreakTarget {
  readonly pickaxe: string;
  readonly label: string;
}
export interface OreTargetContext {
  minecraft: Pick<
    MinecraftPort,
    | "findBlocks"
    | "inspectBlock"
    | "probeDryPath"
    | "canSeeTarget"
    | "currentBotPosition"
    | "dryFeetCell"
  >;
  world: WorldSnapshot;
  kind: OreKind;
  signal: AbortSignal;
  readonly?: boolean;
  deepOnly?: boolean;
  charge(action: "find_blocks" | "inspect_block"): void;
  check(): void;
}
const reasons = {
  empty: "附近没找到你要的矿石。",
  tool: "我还没有能采下这种矿石的镐。",
  unsafe: "矿石旁边有危险，或有人站在上面，我先不挖。",
  hidden: "附近有矿石，但被挡住了。我不会挖穿挡路的方块。",
  path: "看到了矿石，但没找到能安全走近的落脚点。",
  unknown: "附近有些方块还看不清，暂时不能确认目标。",
  changed: "刚才那块矿石或我的位置变了，我先停下。",
  far: "还够不到刚才那块矿石。",
};
type Reason = keyof typeof reasons;
const none = (reason: Reason, reply: string = reasons[reason]) => ({
  status: "none" as const,
  reason,
  reply,
});
type Result = ReturnType<typeof none> | { status: "ready"; target: OreTarget };
type Selection = Result | { status: "approach"; target: OreTarget; path: Vec3[] };
type BatchSelection = ReturnType<typeof none> | { status: "batch"; targets: OreTarget[] };
// Exact vanilla Java 1.21.5 block IDs. The mining level of gold tools is wood.
type Ore = { kind: OreKind; label: string; tier: number };
const ores = new Map<string, Ore>();
for (const [kind, label, tier] of [
  ["coal", "煤矿石", 0],
  ["iron", "铁矿石", 1],
  ["copper", "铜矿石", 1],
  ["lapis", "青金石矿石", 1],
  ["redstone", "红石矿石", 2],
  ["gold", "金矿石", 2],
  ["diamond", "钻石矿石", 2],
  ["emerald", "绿宝石矿石", 2],
] as const) {
  ores.set(kind + "_ore", { kind, label, tier });
  ores.set("deepslate_" + kind + "_ore", { kind, label: "深层" + label, tier });
}
ores.set("nether_quartz_ore", { kind: "quartz", label: "下界石英矿石", tier: 0 });
ores.set("nether_gold_ore", { kind: "nether_gold", label: "下界金矿石", tier: 0 });
ores.set("ancient_debris", { kind: "ancient_debris", label: "远古残骸", tier: 3 });
const tools = [
  ["netherite_pickaxe", 4],
  ["diamond_pickaxe", 3],
  ["iron_pickaxe", 2],
  ["stone_pickaxe", 1],
  ["wooden_pickaxe", 0],
  ["golden_pickaxe", 0],
] as const;
const minimum = [
  "木镐或更好的镐",
  "石镐或更好的镐（金镐不行）",
  "铁镐或更好的镐",
  "钻石镐或下界合金镐",
];
const fits = (ctx: OreTargetContext, name: string, ore: Ore) =>
  (!ctx.deepOnly || name.startsWith("deepslate_")) && (ctx.kind === "any" || ore.kind === ctx.kind);
function toolFor(world: WorldSnapshot, ore: Ore, expected?: string) {
  return tools.find(
    ([name, tier]) =>
      tier >= ore.tier &&
      (!expected || name === expected) &&
      world.inventorySummary.some(
        (item) =>
          item.name.replace(/^minecraft:/u, "") === name &&
          Number.isSafeInteger(item.count) &&
          item.count > 0,
      ),
  )?.[0];
}
const air = new Set(["air", "cave_air", "void_air"]);
const hazard = new Set([
  "lava",
  "flowing_lava",
  "water",
  "flowing_water",
  "bubble_column",
  "fire",
  "soul_fire",
  "powder_snow",
  "magma_block",
  "campfire",
  "soul_campfire",
  "pointed_dripstone",
  "tnt",
]);
const falling =
  /^(?:gravel|sand|red_sand|suspicious_sand|suspicious_gravel|dragon_egg|(?:chipped_|damaged_)?anvil|.+_concrete_powder)$/u;
const key = (p: Vec3) => [p.x, p.y, p.z].join(",");
const valid = (p: Vec3) => [p.x, p.y, p.z].every(Number.isSafeInteger);
const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const eyes = (p: Vec3) => ({ ...p, y: p.y + 1.62 });
const center = (p: Vec3) => ({ x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 });
const sides = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;
const adjacent = [[0, 1, 0], [0, -1, 0], ...sides.map(([x, z]) => [x, 0, z] as const)] as const;
const nearPlayer = (p: Vec3, players: Vec3[]) =>
  players.some(
    (a) =>
      Math.abs(p.x + 0.5 - a.x) < 0.81 &&
      Math.abs(p.z + 0.5 - a.z) < 0.81 &&
      p.y >= Math.floor(a.y) - 1 &&
      p.y <= Math.floor(a.y) + 1,
  );
const maxDistance = 16;
const reach = 4.5;
const approachReach = reach - 0.15;
const singleOffsets = [2, 3, 1].flatMap((gap) =>
  sides.map(([x, z]) => [x * gap, z * gap] as const),
);
// A high exposed face can be visible from three cells back but occluded by
// the row below at two. Include off-axis stands for edges of wide walls.
const batchOffsets: [number, number][] = [];
for (let x = -4; x <= 4; x++)
  for (let z = -4; z <= 4; z++)
    if ((x || z) && Math.hypot(x, z) <= approachReach) batchOffsets.push([x, z]);
type Read = (p: Vec3) => Promise<InspectedBlock | null>;

// The game port's exact raycast stops at five blocks. Beyond that, use
// only a fully known line of air as a hint. It never permits a block break.
async function clearLine(
  from: Vec3,
  to: Vec3,
  read: Read,
): Promise<"unknown" | "hidden" | undefined> {
  const cell = floorCell(from),
    end = center(to);
  const axes = ["x", "y", "z"] as const;
  for (let i = 0; i < 40; i++) {
    if (sameCell(cell, to)) return;
    const b = await read(cell);
    if (!b) return "unknown";
    if (!air.has(b.name)) return "hidden";
    let time = Infinity;
    const crossed: (keyof Vec3)[] = [];
    for (const k of axes) {
      const d = end[k] - from[k];
      if (d === 0) continue;
      const crossing = (cell[k] + (d > 0 ? 1 : 0) - from[k]) / d;
      if (crossing < time) {
        time = crossing;
        crossed.length = 0;
      }
      if (crossing === time) crossed.push(k);
    }
    // At a grid edge or corner, stepping several axes together would let
    // two touching walls masquerade as an opening. Require clear side cells.
    for (let mask = 1; mask < (1 << crossed.length) - 1; mask++) {
      const side = { ...cell };
      for (const [index, k] of crossed.entries())
        if (mask & (1 << index)) side[k] += Math.sign(end[k] - from[k]);
      const b = await read(side);
      if (!b) return "unknown";
      if (!air.has(b.name)) return "hidden";
    }
    for (const k of crossed) cell[k] += Math.sign(end[k] - from[k]);
  }
  return "unknown";
}

function inspectArea(ctx: OreTargetContext, mode: "single" | "batch" | "approach" = "single") {
  const mc = ctx.minecraft;
  const continuous = mode !== "single";
  const maxReads = mode === "batch" ? 512 : continuous ? 128 : 56;
  const cache = new Map<string, InspectedBlock | null>();
  const check = () => {
    ctx.signal.throwIfAborted();
    ctx.check();
  };
  const read: Read = async (p) => {
    check();
    const id = key(p);
    if (cache.has(id)) return cache.get(id)!;
    if (cache.size >= maxReads) return null;
    ctx.charge("inspect_block");
    const block = await mc.inspectBlock({ ...p });
    check();
    const result = block && sameCell(block.position, p) ? block : null;
    cache.set(id, result);
    return result;
  };
  const world = ctx.world;
  const players = (world.nearbyEntities ?? [])
    .filter((e) => e.kind.replace(/^minecraft:/u, "") === "player")
    .map((e) => e.position);
  if (world.ownerPosition) players.push(world.ownerPosition);
  const origin = { ...world.botPosition };
  const live = () => {
    check();
    return !mc.currentBotPosition || distance(mc.currentBotPosition(), origin) <= 0.1;
  };
  let probes = 0;
  // Routes are only evidence for this one stationary scan. A new approach
  // reconstructs the path after the bot moves or any block is removed.
  const paths = new Map<string, readonly Vec3[] | null>();
  async function approach(target: Vec3) {
    const from = walkingCell(mc, origin);
    if (!mc.probeDryPath || !mc.canSeeTarget) return;
    const stands: { stand: Vec3; cost: number }[] = [];
    for (const y of new Set([from.y, target.y - 1, target.y, target.y + 1, target.y - 2])) {
      for (const [dx, dz] of continuous ? batchOffsets : singleOffsets) {
        const at = { x: target.x + dx, y, z: target.z + dz };
        if (
          sameCell(at, from) ||
          nearPlayer(at, players) ||
          distance(center(target), eyes({ ...center(at), y })) > (continuous ? approachReach : 4)
        )
          continue;
        const known = paths.get(key(at));
        if (known !== null) stands.push({ stand: at, cost: known ? -1 : distance(at, from) });
      }
    }
    stands.sort((a, b) => a.cost - b.cost);
    let attempts = 0;
    for (const { stand } of stands) {
      if (!live()) return;
      const id = key(stand);
      let path = paths.get(id);
      if (path === null) continue;
      const eye = eyes({ ...center(stand), y: stand.y });
      if (continuous && (await clearLine(eye, target, read))) continue;
      if (!path) {
        if (attempts >= 12 || probes >= (mode === "batch" ? 48 : 12)) return;
        attempts++;
        probes++;
        const route = await mc.probeDryPath(from, stand, ctx.signal);
        check();
        paths.set(id, null);
        if (
          typeof route === "string" ||
          route.length < 2 ||
          !sameCell(route[0]!, from) ||
          !sameCell(route.at(-1)!, stand)
        )
          continue;
        try {
          if (pathCharge(route) > 24) continue;
        } catch {
          continue;
        }
        path = route;
        paths.set(id, path);
      }
      if (
        path.some(
          (p, i) =>
            sameCell(p, target) ||
            sameCell({ ...p, y: p.y - 1 }, target) ||
            (i > 0 && nearPlayer(p, players)),
        )
      )
        continue;
      if (!continuous && (await clearLine(eye, target, read))) continue;
      return path.map((p) => ({ ...p }));
    }
  }
  async function verify(blockName: string, p: Vec3, locked?: OreTarget): Promise<Selection> {
    const ore = ores.get(blockName);
    if (!ore || !fits(ctx, blockName, ore) || !valid(p) || !live()) return none("changed");
    const gap = distance(eyes(origin), center(p));
    if (!ctx.readonly && nearPlayer(p, [...players, origin])) return none("unsafe");
    if (!ctx.readonly && locked && gap > reach && mode !== "approach") return none("far");
    if (!mc.canSeeTarget) return none("unknown");
    if (gap <= 5) {
      // For an existing lock inspect the exact block before attributing
      // a missing ray hit to an obstruction. Air can never be raycast.
      if (!locked && !mc.canSeeTarget(p)) return none("hidden");
    } else {
      if (distance(origin, p) > maxDistance) return none("far");
      const blocked = await clearLine(eyes(origin), p, read);
      if (blocked) return none(blocked);
    }
    const fresh = await read(p);
    if (!fresh) return none("unknown");
    if (fresh.name !== blockName) return none("changed");
    if (locked && gap <= 5 && !mc.canSeeTarget(p)) return none("hidden");
    const pickaxe = ctx.readonly ? "" : toolFor(world, ore, locked?.pickaxe);
    if (!ctx.readonly && (!pickaxe || (locked && !locked.pickaxe)))
      return none("tool", "采" + ore.label + "需要" + minimum[ore.tier] + "，我先不挖。");
    const target = { position: { ...p }, blockName, label: ore.label, pickaxe: pickaxe ?? "" };
    if (!ctx.readonly) {
      let exposed = false;
      for (const [dx, dy, dz] of adjacent) {
        const b = await read({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
        if (!b) return none("unknown");
        if (
          hazard.has(b.name) ||
          String(b.properties.waterlogged) === "true" ||
          (dy === 1 && falling.test(b.name))
        )
          return none("unsafe");
        if (air.has(b.name)) exposed = true;
      }
      if (!exposed) return none("hidden");
      if (gap > reach) {
        const path = await approach(p);
        if (!live()) return none("changed");
        if (!path) return none("path");
        if (continuous && gap <= 5 && !mc.canSeeTarget(p)) return none("hidden");
        return { status: "approach", target, path };
      }
    }
    if (!live()) return none("changed");
    if (gap <= 5 && !mc.canSeeTarget(p)) return none("hidden");
    return { status: "ready", target };
  }
  return { verify, check, live, full: () => cache.size >= maxReads };
}

/** Searches only the current client view. Neither status authorizes modifying blocks. */
export function selectOreTarget(ctx: OreTargetContext & { readonly: true }): Promise<Result>;
export function selectOreTarget(ctx: OreTargetContext): Promise<Selection>;
export async function selectOreTarget(ctx: OreTargetContext): Promise<Selection> {
  return scan(ctx);
}

/** Candidates only. Never reuse this scan as approval to walk or break a block. */
export async function selectOreBatch(
  ctx: OreTargetContext,
  maximum: number,
): Promise<BatchSelection> {
  return scan(ctx, maximum ?? 0);
}

function scan(ctx: OreTargetContext): Promise<Selection>;
function scan(ctx: OreTargetContext, maximum: number): Promise<BatchSelection>;
async function scan(ctx: OreTargetContext, maximum?: number): Promise<Selection | BatchSelection> {
  const continuous = maximum !== undefined;
  const area = inspectArea(ctx, continuous ? "batch" : "single");
  area.check();
  if (continuous && (ctx.readonly || !Number.isSafeInteger(maximum) || maximum <= 0))
    return none("unknown", "这次没有可用的采矿数量或许可，我先不挖。");
  if (
    ![ctx.world.botPosition.x, ctx.world.botPosition.y, ctx.world.botPosition.z].every(
      Number.isFinite,
    )
  )
    return none("unknown");
  const names = [...ores].filter(([name, o]) => fits(ctx, name, o)).map(([name]) => name);
  const found: InspectedBlock[] = [];
  let partial = false;
  for (let i = 0; i < names.length; i += 8) {
    const batch = names.slice(i, i + 8);
    ctx.charge("find_blocks");
    const result = await ctx.minecraft.findBlocks({ names: batch, maxDistance, maxResults: 32 });
    area.check();
    partial ||= result.truncated;
    for (const b of result.blocks.slice(0, 32)) {
      if (
        !batch.includes(b.name) ||
        !valid(b.position) ||
        distance(ctx.world.botPosition, b.position) > maxDistance
      ) {
        partial = true;
        continue;
      }
      found.push(b);
    }
  }
  const eye = eyes(ctx.world.botPosition);
  const order = (b: InspectedBlock) => distance(eye, center(b.position));
  found.sort(
    (a, b) =>
      order(a) - order(b) ||
      a.position.x - b.position.x ||
      a.position.y - b.position.y ||
      a.position.z - b.position.z,
  );
  let failure: ReturnType<typeof none> | undefined;
  const priorities: Reason[] = [
    "changed",
    "path",
    "unsafe",
    "tool",
    "unknown",
    "hidden",
    "far",
    "empty",
  ];
  const targets = new Map<string, OreTarget>();
  for (const b of found) {
    const id = key(b.position);
    if (targets.has(id)) continue;
    const result = await area.verify(b.name, b.position);
    area.check();
    if (continuous && !area.live()) return none("changed");
    if (result.status !== "none") {
      if (!continuous) return result;
      targets.set(id, result.target);
      if (targets.size >= Math.min(maximum, 30)) break;
    } else if (!failure || priorities.indexOf(result.reason) < priorities.indexOf(failure.reason))
      failure = result;
    if (area.full()) {
      partial = true;
      break;
    }
  }
  if (targets.size) return { status: "batch", targets: [...targets.values()] };
  if (partial && (!failure || failure.reason === "hidden")) return none("unknown");
  return failure ?? none("empty");
}

/** Re-observe only the locked position and pickaxe. Arrival still requires recheckOreTarget. */
export async function approachOreTarget(
  ctx: OreTargetContext,
  target: OreTarget,
): Promise<Selection> {
  const area = inspectArea(ctx, "approach");
  area.check();
  if (
    ctx.readonly ||
    !target.pickaxe ||
    !Number.isFinite(distance(ctx.world.botPosition, target.position))
  )
    return none("changed");
  const locked = { ...target, position: { ...target.position } };
  const result = await area.verify(locked.blockName, locked.position, locked);
  area.check();
  return result;
}

/** Fresh observations only. Never replace a previously approved block or pickaxe. */
export async function recheckOreTarget(ctx: OreTargetContext, target: OreTarget): Promise<Result> {
  const area = inspectArea(ctx);
  area.check();
  const result = await area.verify(target.blockName, target.position, target);
  area.check();
  return result.status === "approach" ? none("far") : result;
}
