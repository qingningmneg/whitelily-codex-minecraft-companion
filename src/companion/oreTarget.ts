import type { Vec3, WorldSnapshot } from "../domain/types.js";
import {
  ORE_SURVEY_RADIUS,
  type BreakTarget,
  type InspectedBlock,
  type MinecraftPort,
} from "../minecraft/minecraftPort.js";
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
    | "nearbyOreBlocks"
    | "inspectBlock"
    | "probeDryPath"
    | "canSeeTarget"
    | "currentBotPosition"
    | "currentBotEntityId"
    | "dryFeetCell"
  >;
  world: WorldSnapshot;
  kind: OreKind;
  signal: AbortSignal;
  readonly?: boolean;
  deepOnly?: boolean;
  /** Counts from a completed stationary batch scan, before any suggested repositioning. */
  onOreScan?(data: OreScanDiagnostics): void;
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
function newScanCounts() {
  return {
    pages: 0,
    truncatedPages: 0,
    pageCandidates: 0,
    supplemented: 0,
    deferred: 0,
    checked: 0,
    ready: 0,
    approach: 0,
    hidden: 0,
    waterAdjacent: 0,
    lavaAdjacent: 0,
    unsafe: 0,
    unknown: 0,
    path: 0,
    tool: 0,
    changed: 0,
    far: 0,
    empty: 0,
    probes: 0,
    blockedProbes: 0,
    unknownProbes: 0,
    probeLimit: 0,
    readLimit: 0,
  };
}
type ScanCounts = ReturnType<typeof newScanCounts>;
/** Counts and 0/1 budget flags only. No block, player, position or request data. */
export type OreScanDiagnostics = Readonly<ScanCounts>;
type Occupancy = { position: Vec3; self: boolean; owner: boolean };
const none = (reason: Reason, reply: string = reasons[reason], occupied?: Occupancy) => ({
  status: "none" as const,
  reason,
  reply,
  ...(occupied ? { occupied } : {}),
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
// Mineflayer includes the bot itself in the player list. Its previous feet can
// lie within the player margin of the first step. Keep the owner, anyone else
// sharing that position, and all entries whose identity cannot be verified.
function otherPlayers({ world, minecraft }: OreTargetContext) {
  const players = (world.nearbyEntities ?? []).filter(
    (e) => e.kind.replace(/^minecraft:/u, "") === "player",
  );
  const self = players.length ? minecraft.currentBotEntityId?.() : undefined;
  const positions = players
    .filter((e) => self === undefined || e.id !== self || !sameCell(e.position, world.botPosition))
    .map((e) => e.position);
  if (world.ownerPosition) positions.push(world.ownerPosition);
  return positions;
}
// Leave a margin under a player's feet, including both supports when
// straddling a seam. Mere contact with the vertical face of a wall is safe.
function occupiesOre(p: Vec3, a: Vec3) {
  if (p.y < Math.floor(a.y)) return nearPlayer(p, [a]);
  return (
    p.y <= Math.floor(a.y) + 1 &&
    Math.abs(p.x + 0.5 - a.x) < 0.8 - 1e-7 &&
    Math.abs(p.z + 0.5 - a.z) < 0.8 - 1e-7
  );
}

// This is only a walking suggestion. It carries no mining permission. Walk
// one or two level steps, never moving the owner or modifying the terrain.
export async function miningSidestep(
  ctx: OreTargetContext,
  support: Vec3,
): Promise<Vec3[] | undefined> {
  const mc = ctx.minecraft;
  if (ctx.readonly || !mc.probeDryPath) return;
  const origin = ctx.world.botPosition;
  const from = walkingCell(mc, origin);
  if (support.y !== from.y - 1 || !occupiesOre(support, origin)) return;
  const players = otherPlayers(ctx);
  for (const gap of [1, 2])
    for (const [dx, dz] of sides) {
      ctx.check();
      const to = { x: from.x + gap * dx, y: from.y, z: from.z + gap * dz };
      const feet = { ...center(to), y: to.y };
      if (
        occupiesOre(support, feet) ||
        players.some(
          (a) => Math.abs(feet.y - a.y) < 2 && Math.hypot(feet.x - a.x, feet.z - a.z) < 0.85,
        )
      )
        continue;
      const ground = { ...to, y: to.y - 1 };
      ctx.charge("inspect_block");
      const b = await mc.inspectBlock(ground);
      ctx.check();
      if (
        !b ||
        !sameCell(b.position, ground) ||
        ores.has(b.name) ||
        air.has(b.name) ||
        falling.test(b.name) ||
        hazard.has(b.name) ||
        String(b.properties.waterlogged) === "true"
      )
        continue;
      const route = await mc.probeDryPath(from, to, ctx.signal);
      ctx.check();
      if (
        typeof route === "string" ||
        route.length !== gap + 1 ||
        route.some(
          (step, i) =>
            !sameCell(step, { x: from.x + i * dx, y: from.y, z: from.z + i * dz }) ||
            (i > 0 &&
              players.some(
                (a) =>
                  Math.abs(step.y - a.y) < 2 &&
                  Math.hypot(step.x + 0.5 - a.x, step.z + 0.5 - a.z) < 0.75,
              )),
        )
      )
        continue;
      if (mc.currentBotPosition && distance(mc.currentBotPosition(), origin) > 0.1) return;
      return route.map((p) => ({ ...p }));
    }
}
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
async function rayToPoint(
  from: Vec3,
  to: Vec3,
  read: Read,
  end: Vec3,
): Promise<"unknown" | "hidden" | undefined> {
  const cell = floorCell(from);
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

// Only a hint for walking. Floor and ceiling deposits are often obscured
// at their centers even though a whole face is exposed. The actual dig
// always requires a new, exact first-hit world ray from the live eye.
async function clearLine(from: Vec3, to: Vec3, read: Read, sampleEdges = false) {
  const middle = center(to);
  const first = await rayToPoint(from, to, read, middle);
  if (!first) return;
  let unknown = first === "unknown";
  for (const [axis, u, v] of [
    ["y", "x", "z"],
    ["x", "y", "z"],
    ["z", "x", "y"],
  ] as const) {
    const d = from[axis] - middle[axis];
    if (Math.abs(d) <= 0.5) continue;
    const point = { ...middle, [axis]: middle[axis] + Math.sign(d) * 0.48 };
    const failure = await rayToPoint(from, to, read, point);
    if (!failure) return;
    if (failure === "unknown") unknown = true;
    // For the one owner landing only, match the offsets in visibleTargetAim.
    // This predicts a better view; the actual target list is rebuilt on arrival.
    if (sampleEdges) {
      for (const du of [0, -0.4, 0.4])
        for (const dv of [0, -0.4, 0.4]) {
          if (!du && !dv) continue;
          const edge = await rayToPoint(from, to, read, {
            ...point,
            [u]: point[u] + du,
            [v]: point[v] + dv,
          });
          if (!edge) return;
          if (edge === "unknown") unknown = true;
        }
    }
  }
  return unknown ? ("unknown" as const) : ("hidden" as const);
}

function inspectArea(
  ctx: OreTargetContext,
  mode: "single" | "batch" | "approach" = "single",
  counts?: ScanCounts,
) {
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
    if (cache.size >= maxReads) {
      if (counts) counts.readLimit = 1;
      return null;
    }
    ctx.charge("inspect_block");
    const block = await mc.inspectBlock({ ...p });
    check();
    const result = block && sameCell(block.position, p) ? block : null;
    cache.set(id, result);
    return result;
  };
  const world = ctx.world;
  const players = otherPlayers(ctx);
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
        if (attempts >= 12 || probes >= (mode === "batch" ? 48 : 12)) {
          if (counts) counts.probeLimit = 1;
          return;
        }
        attempts++;
        probes++;
        const route = await mc.probeDryPath(from, stand, ctx.signal);
        check();
        if (counts) {
          counts.probes++;
          if (route === "blocked") counts.blockedProbes++;
          if (route === "unknown") counts.unknownProbes++;
        }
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
          return none(
            "unsafe",
            dy === 1 && falling.test(b.name)
              ? "矿石上方有可能坠落的方块，我先不挖。"
              : b.name.includes("lava")
                ? "矿石紧挨着岩浆，我先不挖。"
                : b.name.includes("water") || String(b.properties.waterlogged) === "true"
                  ? "矿石紧挨着水，我先不挖。"
                  : "矿石旁边有危险方块，我先不挖。",
          );
        if (air.has(b.name)) exposed = true;
      }
      if (!exposed) return none("hidden");
      const self = occupiesOre(p, origin);
      const owner = !!world.ownerPosition && occupiesOre(p, world.ownerPosition);
      if (self || owner || players.some((a) => occupiesOre(p, a))) {
        const message = self
          ? "矿石就在我脚下，我还没找到安全的落脚点。"
          : owner
            ? "矿石就在你脚下。请往旁边的稳固地面挪一步，站稳后我再标记并问你。"
            : "有人站在矿石上，等那边让开我再检查。";
        return none("unsafe", message, { position: { ...p }, self, owner });
      }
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
  // A blocked ray can stop before the ordinary neighbor safety check. Count
  // only evidence already read, never consume a read or infer a dry block.
  function countCachedFluids(p: Vec3, counts: ScanCounts) {
    let water = false,
      lava = false;
    for (const [dx, dy, dz] of adjacent) {
      const b = cache.get(key({ x: p.x + dx, y: p.y + dy, z: p.z + dz }));
      if (!b) continue;
      water ||=
        b.name === "water" ||
        b.name === "flowing_water" ||
        b.name === "bubble_column" ||
        String(b.properties.waterlogged) === "true";
      lava ||= b.name === "lava" || b.name === "flowing_lava";
    }
    if (water) counts.waterAdjacent++;
    if (lava) counts.lavaAdjacent++;
  }
  return { verify, check, live, read, countCachedFluids, full: () => cache.size >= maxReads };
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
  return scanBatch(ctx, maximum ?? 0);
}

type Survey = {
  candidates?: InspectedBlock[];
  read?: Read;
  live?: () => boolean;
};

async function scanBatch(ctx: OreTargetContext, maximum: number, survey?: Survey) {
  if (!ctx.onOreScan) return scan(ctx, maximum, survey);
  const counts = newScanCounts();
  const group = await scan(ctx, maximum, survey, counts);
  try {
    void Promise.resolve(ctx.onOreScan({ ...counts })).catch(() => undefined);
  } catch {
    // Observers have no authority over the selection or its safety checks.
  }
  return group;
}

type View = { path: Vec3[] } | { owner: Vec3 };

// The broad block search is not proof that a block can be marked. Use
// exposed neighbors only to choose a better place to look, then rescan.
export async function scoutOreBatch(
  ctx: OreTargetContext,
  maximum: number,
): Promise<{ group: BatchSelection; view?: View }> {
  const survey: Survey = {};
  const group = await scanBatch(ctx, maximum, survey);
  const { candidates, read, live } = survey;
  const mc = ctx.minecraft;
  const owner = ctx.world.ownerPosition;
  const initial = group.status === "batch" ? group.targets : [];
  if (
    !owner ||
    !mc.probeDryPath ||
    !mc.canSeeTarget ||
    !read ||
    !live ||
    !candidates ||
    ctx.readonly ||
    initial.length >= maximum ||
    (group.status === "none" &&
      (group.occupied || group.reason === "changed" || group.reason === "tool"))
  )
    return { group };
  const origin = ctx.world.botPosition;
  const from = walkingCell(mc, origin);
  const near = candidates.filter(
    (b) => distance(center(b.position), eyes(origin)) <= ORE_SURVEY_RADIUS,
  );
  if (near.length <= initial.length) return { group };
  const possible = new Map<string, Vec3>();
  for (const b of near) {
    const p = b.position;
    const ore = ores.get(b.name);
    if (!ore || !toolFor(ctx.world, ore) || occupiesOre(p, owner)) continue;
    const current = await read(p);
    if (!current || current.name !== b.name) continue;
    let open = false,
      safe = true;
    for (const [dx, dy, dz] of adjacent) {
      const n = await read({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
      if (
        !n ||
        hazard.has(n.name) ||
        String(n.properties.waterlogged) === "true" ||
        (dy === 1 && falling.test(n.name))
      ) {
        safe = false;
        break;
      }
      if (air.has(n.name)) open = true;
    }
    if (safe && open) possible.set(key(p), p);
  }
  if (!live()) return { group: none("changed") };
  if (possible.size <= initial.length) return { group };
  const players = otherPlayers(ctx);
  const safeView = async (feet: Vec3, sampleEdges = false) => {
    const stand = floorCell(feet);
    const ground = await read({ ...stand, y: stand.y - 1 });
    if (
      !ground ||
      air.has(ground.name) ||
      hazard.has(ground.name) ||
      ores.has(ground.name) ||
      falling.test(ground.name) ||
      String(ground.properties.waterlogged) === "true"
    )
      return 0;
    for (const off of [0, 1]) {
      const space = await read({ ...stand, y: stand.y + off });
      if (!space || !air.has(space.name)) return 0;
    }
    const eye = eyes(feet);
    let count = 0;
    for (const p of possible.values()) {
      if (
        distance(eye, center(p)) <= approachReach &&
        !(await clearLine(eye, p, read, sampleEdges))
      )
        count++;
    }
    return count;
  };
  const ownerCount =
    distance(owner, origin) > 1.5 && distance(owner, origin) <= 6 ? await safeView(owner) : 0;
  const options: { at: Vec3; cost: number }[] = [];
  for (const [dx, dz] of batchOffsets)
    for (const dy of [0, -1, 1]) {
      if (dx * dx + dz * dz + dy * dy > 12) continue;
      const at = { x: from.x + dx, y: from.y + dy, z: from.z + dz };
      if (nearPlayer(at, players)) continue;
      const cost = distance(at, from) + distance(center(at), owner) * 0.25;
      options.push({ at, cost });
    }
  options.sort((a, b) => a.cost - b.cost);
  let best = initial.length,
    probes = 0;
  let path: Vec3[] | undefined;
  let blocked = false;
  for (const { at } of options) {
    if (!live() || probes >= 10) break;
    const count = await safeView({ ...center(at), y: at.y });
    if (count <= best) continue;
    probes++;
    const route = await mc.probeDryPath(from, at, ctx.signal);
    if (!live()) return { group: none("changed") };
    if (typeof route === "string") {
      if (route === "blocked") blocked = true;
      continue;
    }
    if (
      route.length < 2 ||
      !sameCell(route[0]!, from) ||
      !sameCell(route.at(-1)!, at) ||
      route.some((p, i) => i > 0 && nearPlayer(p, players))
    )
      continue;
    try {
      if (pathCharge(route) > 8) continue;
    } catch {
      continue;
    }
    best = count;
    path = route.map((p) => ({ ...p }));
    if (best >= Math.min(possible.size, maximum)) break;
  }
  if (!live()) return { group: none("changed") };
  if (path) return { group, view: { path } };
  if (
    blocked &&
    Number.isInteger(owner.y) &&
    distance(owner, origin) > 1.5 &&
    distance(owner, origin) <= 6 &&
    (ownerCount > best || (await safeView(owner, true)) > best)
  ) {
    if (!live()) return { group: none("changed") };
    const landing = floorCell(owner);
    const stand = await mc.probeDryPath(landing, landing, ctx.signal);
    if (!live()) return { group: none("changed") };
    if (typeof stand === "string" || stand.length !== 1 || !sameCell(stand[0]!, landing))
      return { group };
    const route = await mc.probeDryPath(from, landing, ctx.signal);
    if (!live()) return { group: none("changed") };
    if (route === "blocked") return { group, view: { owner: { ...owner } } };
  }
  return { group };
}

function scan(ctx: OreTargetContext): Promise<Selection>;
function scan(
  ctx: OreTargetContext,
  maximum: number,
  survey?: Survey,
  counts?: ScanCounts,
): Promise<BatchSelection>;
async function scan(
  ctx: OreTargetContext,
  maximum?: number,
  survey?: Survey,
  counts?: ScanCounts,
): Promise<Selection | BatchSelection> {
  const continuous = maximum !== undefined;
  const area = inspectArea(ctx, continuous ? "batch" : "single", counts);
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
  const saturated = new Set<string>();
  let partial = false;
  for (let i = 0; i < names.length; i += 8) {
    const batch = names.slice(i, i + 8);
    ctx.charge("find_blocks");
    const result = await ctx.minecraft.findBlocks({ names: batch, maxDistance, maxResults: 32 });
    area.check();
    partial ||= result.truncated;
    if (counts) {
      counts.pages++;
      if (result.truncated) counts.truncatedPages++;
    }
    if (result.truncated && continuous) for (const name of batch) saturated.add(name);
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
  if (counts) counts.pageCandidates = found.length;
  if (saturated.size && ctx.minecraft.nearbyOreBlocks) {
    const seen = new Set(found.map((b) => key(b.position)));
    for (const b of ctx.minecraft.nearbyOreBlocks()) {
      if (
        !saturated.has(b.name) ||
        !valid(b.position) ||
        distance(eye, center(b.position)) > ORE_SURVEY_RADIUS
      )
        continue;
      const id = key(b.position);
      if (seen.has(id)) continue;
      seen.add(id);
      found.push(b);
      if (counts) counts.supplemented++;
    }
    if (!area.live()) return none("changed");
  }
  if (survey) {
    survey.candidates = found;
    survey.read = area.read;
    survey.live = area.live;
  }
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
    if (counts) {
      counts.checked++;
      counts[result.status === "none" ? result.reason : result.status]++;
      area.countCachedFluids(b.position, counts);
    }
    if (continuous && !area.live()) return none("changed");
    if (result.status !== "none") {
      if (!continuous) return result;
      targets.set(id, result.target);
      if (targets.size >= Math.min(maximum, 30)) break;
    } else if (
      !failure ||
      priorities.indexOf(result.reason) < priorities.indexOf(failure.reason) ||
      (result.occupied &&
        failure.reason === "unsafe" &&
        (!failure.occupied || (result.occupied.self && !failure.occupied.self)))
    )
      failure = result;
    if (area.full()) {
      if (counts) counts.readLimit = 1;
      partial = true;
      break;
    }
  }
  if (targets.size) {
    const eligible = [...targets.values()];
    // Finish the nearby ore first. A separate distant pocket can require a
    // long walk, so give it its own preview. Keep adjoining cells together
    // across the survey boundary, preserving the checked order and the cap.
    const near = new Set(
      eligible.filter((t) => distance(eye, center(t.position)) <= ORE_SURVEY_RADIUS),
    );
    if (!near.size) return { status: "batch", targets: eligible };
    for (const { position: a } of near) {
      for (const t of eligible) {
        const b = t.position;
        if (Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)) <= 1)
          near.add(t);
      }
    }
    if (counts) counts.deferred = eligible.length - near.size;
    return { status: "batch", targets: eligible.filter((t) => near.has(t)) };
  }
  if (partial && !failure) return none("unknown");
  if (partial && failure?.reason === "hidden")
    return none("unknown", "这边的视线被挡住了，还没看清能安全开采的矿石。");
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
