import { setTimeout as sleep } from "node:timers/promises";
import type { Vec3, WorldSnapshot, GameAction } from "../domain/types.js";
import { loadedHostileWithin } from "../minecraft/mineflayerObservation.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { horizontal, walkingCell, sameCell, pathCharge } from "../resources/explorationRoute.js";
import { up, dryStand, type Terrain } from "./journeyRoute.js";
import { timberLegs } from "./ownerLogging.js";
import { supportFor, reachable, intersects } from "./houseConstruction.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { HouseWoodTools } from "./houseWoodTools.js";

type Phase = "raise" | "recover";
const oak = "oak_log",
  axe = "wooden_axe",
  air = "air";
const stock = (w: WorldSnapshot) =>
  w.inventorySummary.reduce((n, s) => n + (s.name === oak ? s.count : 0), 0);
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const center = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
const gap = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
const supported = new Set(["dirt", "grass_block", "coarse_dirt", "podzol", "stone"]);
function guard(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg);
}
const layout = (c: Vec3) => {
  const west = { ...c, x: c.x - 1 },
    east = { ...c, x: c.x + 1 },
    north = { ...c, z: c.z - 1 },
    south = { ...c, z: c.z + 1 };
  const pair = (p: Vec3) => [p, up(p)];
  // From inside a one-cell refuge the ray to a lower log first crosses
  // its upper neighbour. Never swing at the obscured cell.
  const open = (p: Vec3) => [up(p), p];
  // Keep a two-high south exit to the last pair. Dismantle south first.
  return {
    bases: [west, north, east, south],
    raise: [...pair(west), up(west, 2), ...pair(north), ...pair(east), up(c, 2), ...pair(south)],
    recover: [...open(south), up(c, 2), ...open(east), ...open(north), ...open(west), up(west, 2)],
  };
};
export function campDisclosure(phase: Phase, c: Vec3, remaining = 10, pickup = false) {
  guard(
    Number.isInteger(remaining) &&
      remaining > 0 &&
      remaining <= 10 &&
      (phase === "recover" || remaining === 10) &&
      (!pickup || (phase === "recover" && remaining < 10)),
    "掩体原木余量不符",
  );
  const goal =
    phase === "raise"
      ? "同意白百合在 " +
        key(c) +
        " 步行搭过夜掩体：暂用背包10根原木，四向双层、西侧加高一格和顶盖，南侧最后封，天亮再确认拆回"
      : remaining < 10
        ? "同意白百合在 " +
          key(c) +
          (pickup ? " 先走到原掉落点收回 1 根并返回中心，再" : " ") +
          "只拆这座过夜掩体剩余 " +
          remaining +
          " 根原木，核实每根掉落并收回，不动地形"
        : "同意白百合在 " +
          key(c) +
          " 白天拆回本次10根掩体原木：先开南口，核实每根掉落并收回，不动地形";
  return {
    goal,
    expectedActions: [
      "get_state",
      "inspect_block",
      "move_to",
      ...(phase === "raise" ? (["place_block"] as const) : (["equip_item", "dig_block"] as const)),
    ] as const,
    limits: {
      maxToolCalls: 128,
      maxBlockChanges: remaining,
      maxHorizontalTravel: 24,
      maxDurationMs: 90000,
      maxDangerousOperations: 0,
    },
    stopCondition: "完成本段、出现威胁、站位或方块变化、授权失效、额度不足",
  };
}
function free(read: Terrain, c: Vec3) {
  const bases = layout(c).bases;
  for (const p of [c, ...bases, { ...c, z: c.z + 2 }]) {
    const floor = read(up(p, -1));
    if (!floor?.ground || !supported.has(floor.name) || !dryStand(read, p) || read(p)?.sky !== 15)
      return false;
    for (let dy = 0; dy <= 4; dy++) if (read(up(p, dy))?.name !== air) return false;
  }
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++)
      for (let y = -1; y <= 1; y++) {
        const cell = read({ x: c.x + x, y: c.y + y, z: c.z + z });
        if (!cell || cell.name.endsWith("_leaves") || cell.name.endsWith("_log")) return false;
      }
  return true;
}
// Use the same 3-D threat radius while choosing, requesting approval
// and working. Horizontal distances still bound the authorized footprint.
export function campThreat(w: WorldSnapshot) {
  const owner = w.ownerPosition;
  if (!owner) return "目前看不到你";
  if (w.health !== 20) return "我的生命值还没恢复满";
  if (loadedHostileWithin(w, w.botPosition, 24)) return "我周围 24 格内有敌对生物";
  if (loadedHostileWithin(w, owner, 18)) return "你周围 18 格内有敌对生物";
}
const eligible = (w: WorldSnapshot, phase: Phase) =>
  !!(
    w.worldSpawn &&
    w.weather === "clear" &&
    (phase === "raise"
      ? w.timeOfDay >= 9200 && w.timeOfDay < 11600
      : w.timeOfDay >= 600 && w.timeOfDay < 6500) &&
    !campThreat(w)
  );
// Daylight alone will not clear skeletons under dense canopy. Prefer dry
// clearings with several open approaches. This score only orders sites that
// already passed the structural and threat checks. It cannot authorize a route.
function rankClearings(read: Terrain, candidates: Vec3[], from: Vec3, visited: readonly Vec3[]) {
  const seen = new Map<string, ReturnType<Terrain>>();
  const cell: Terrain = (p) => {
    const id = key(p);
    if (!seen.has(id)) seen.set(id, read(p));
    return seen.get(id);
  };
  const score = (c: Vec3) => {
    let shade = 0;
    // Sample every other column to the edge of the 24-block threat zone.
    // A low light reading, a raised bank or an unknown column can hide mobs.
    // Give near approaches more weight than the edge of the clearing.
    for (let x = -24; x <= 24; x += 2)
      for (let z = -24; z <= 24; z += 2) {
        const d2 = x * x + z * z;
        if (!d2 || d2 > 24 * 24) continue;
        const view = cell({ x: c.x + x, y: c.y + 2, z: c.z + z });
        if (!view?.clear || view.sky !== 15) shade += d2 <= 64 ? 4 : d2 <= 256 ? 2 : 1;
      }
    // Adjacent cells are occupied by the four pillars. Count dry ways out
    // beyond them, including the south side which is opened first at dawn.
    let exits = 0;
    for (const v of [
      { x: 1, z: 0 },
      { x: -1, z: 0 },
      { x: 0, z: 1 },
      { x: 0, z: -1 },
    ]) {
      const open = [2, 3, 4].every((k) => {
        const q = { x: c.x + k * v.x, y: c.y, z: c.z + k * v.z };
        return dryStand(cell, q) && cell(up(q))?.sky === 15;
      });
      if (open) exits += v.z === 1 ? 2 : 1;
    }
    const distance = gap(c, from) + Math.min(8, ...visited.slice(-24).map((v) => gap(v, c)));
    return shade + 20 * (5 - exits) + distance;
  };
  return candidates
    .map((c) => ({ c, score: score(c) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 8)
    .map(({ c }) => c);
}

export function chooseTimberCamp(
  mc: MinecraftPort,
  w: WorldSnapshot,
  site: Vec3,
  visited: readonly Vec3[],
) {
  return eligible(w, "raise") ? clearings(mc, w, site, visited) : [];
}

// This is a preference among already screened trees, not a destination.
// Re-read the terrain on each search. No position or grant survives until dusk.
function openApproach(mc: MinecraftPort, w: WorldSnapshot, roots: Vec3[]) {
  if (!mc.journeyCell || roots.length < 2) return;
  // A small bare patch in a forest can have sky light 15 at the centre,
  // yet retain night mobs under surrounding trees throughout the morning.
  // Compare the approaches to the next few trunks while we still have
  // several harvesting turns to reach the edge of the canopy.
  const read = mc.journeyCell.bind(mc);
  const samples = new Map<string, boolean>();
  function exposed(p: Vec3) {
    const id = key(p);
    if (!samples.has(id)) {
      const cell = read(p);
      samples.set(id, !!cell?.clear && cell.sky === 15);
    }
    return samples.get(id);
  }
  function score(root: Vec3) {
    let open = 0;
    for (let x = -24; x <= 24; x += 4)
      for (let z = -24; z <= 24; z += 4) {
        const d = x * x + z * z;
        if (!d || d > 24 * 24) continue;
        const head = { x: root.x + x, y: root.y + 1, z: root.z + z };
        if (!exposed(head)) continue;
        // Top-of-canopy air alone is weak evidence on a hillside.
        const below = read(up(head, -2));
        if (below?.ground && !below.name.endsWith("_leaves") && !below.name.endsWith("_log"))
          open += 2;
        else if (below?.clear && below.sky === 15) open++;
      }
    return open - 3 * gap(center(root), w.botPosition);
  }
  return roots.map((root) => ({ root, score: score(root) })).sort((a, b) => b.score - a.score)[0]
    ?.root;
}

export function treeNearClearing(
  mc: MinecraftPort,
  w: WorldSnapshot,
  site: Vec3 & { width: number; depth: number },
  roots: readonly Vec3[],
) {
  if (
    roots.length < 2 ||
    w.timeOfDay < 6000 ||
    w.timeOfDay >= 9200 ||
    w.weather !== "clear" ||
    campThreat(w)
  )
    return;
  const limit = Math.min(14, gap(center(roots[0]!), w.botPosition) + 4);
  const nearby = roots.filter((p) => gap(center(p), w.botPosition) <= limit);
  if (nearby.length < 2) return;
  if (w.timeOfDay < 8000) return openApproach(mc, w, nearby);
  for (const c of clearings(mc, w, site, [])) {
    if (
      c.x >= site.x - 3 &&
      c.x <= site.x + site.width + 2 &&
      c.z >= site.z - 3 &&
      c.z <= site.z + site.depth + 2
    )
      continue;
    const root = nearby.find((p) => horizontal(p, c) <= 8 && Math.abs(p.y - c.y) <= 2);
    if (root) return root;
  }
  return openApproach(mc, w, nearby);
}

function clearings(mc: MinecraftPort, w: WorldSnapshot, site: Vec3, visited: readonly Vec3[]) {
  if (stock(w) < 10 || !mc.journeyCell || !w.worldSpawn || !w.ownerPosition) return [];
  const from = walkingCell(mc, w.botPosition),
    read: Terrain = (p) => mc.journeyCell?.(p);
  const candidates: Vec3[] = [];
  for (let dx = -10; dx <= 10; dx++)
    for (let dz = -10; dz <= 10; dz++)
      for (const dy of [0, 1, -1, 2, -2]) {
        const c = { x: from.x + dx, y: from.y + dy, z: from.z + dz };
        if (
          horizontal(c, from) > 10 ||
          horizontal(c, w.ownerPosition) < 26 ||
          horizontal(c, w.worldSpawn) < 20 ||
          horizontal(c, site) > 77 ||
          (c.x >= site.x - 3 && c.x <= site.x + 17 && c.z >= site.z - 3 && c.z <= site.z + 18) ||
          loadedHostileWithin(w, center(c), 27) ||
          !free(read, c)
        )
          continue;
        candidates.push(c);
      }
  return rankClearings(read, candidates, from, visited);
}

type Watch = ReturnType<NonNullable<MinecraftPort["watchLogDrop"]>>;
type Loose = { watch: Watch; id: number; side: Vec3; at: Vec3; source: Vec3 };
type CampAction = Extract<
  GameAction,
  { kind: "move_to" | "dig_block" | "place_block" | "equip_item" }
>;
// Independent grant for the exact coordinates and phase. Never count the same
// ten logs as newly harvested timber. Daylight, inventory, live drops and the
// original empty footprint must all be restored before gathering resumes.
export class TimberCamp {
  private installed = new Map<string, Vec3>();
  private recovered = new Set<number>();
  private interruption: string | undefined;
  get pauseMessage() {
    return this.interruption;
  }
  private loose: Loose | undefined;
  // Historical evidence only. A sealed record never replaces canRecover().
  get sealedRecord() {
    return (
      this.before >= 10 &&
      this.installed.size === 10 &&
      this.recovered.size === 0 &&
      !this.loose &&
      !this.finished &&
      !this.stopped
    );
  }
  // Explain a rejected check only. The acceptance test remains canRecover().
  sealFailure(mc: MinecraftPort, w: WorldSnapshot) {
    if (stock(w) !== this.before - 10) return "原木库存与封好掩体时的记录不符";
    if (this.kit.remaining < 10 || mc.woodenAxeUses?.().remaining !== this.kit.remaining)
      return "木斧的剩余耐久不足或与记录不符";
    if (!(gap(w.botPosition, center(this.c)) < 0.31)) return "我已偏离掩体中心";
    return "无法核实原掩体的 10 根原木或内部落脚点";
  }
  get pickupRequired() {
    return !!this.loose;
  }
  get remaining() {
    return 10 - this.recovered.size - (this.loose ? 1 : 0);
  }
  private sameDrop(read: Terrain, ticket: Loose) {
    const d = ticket.watch.liveDrop?.(),
      side = ticket.side,
      at = ticket.at;
    const cell = { x: Math.floor(at.x), y: side.y, z: Math.floor(at.z) };
    return !!(
      d &&
      d.id === ticket.id &&
      ticket.watch.matches(d.id) &&
      !this.recovered.has(d.id) &&
      gap(d.position, at) <= 0.04 &&
      Math.floor(d.position.x) === cell.x &&
      Math.floor(d.position.z) === cell.z &&
      Math.abs(d.position.y - side.y) <= 0.05 &&
      gap(d.position, center(side)) <= 1.75 &&
      horizontal(side, this.c) === 1 &&
      !sameCell(cell, this.c) &&
      (sameCell(cell, side) || horizontal(side, cell) === 1) &&
      dryStand(read, side) &&
      dryStand(read, cell) &&
      read(up(side, 2))?.name !== oak
    );
  }
  private before = 0;
  private finished = false;
  private stopped = false;
  constructor(
    readonly c: Vec3,
    private readonly kit: HouseWoodTools,
    private readonly consent: (phase: Phase) => boolean,
    private readonly note: (e: Record<string, unknown>) => void,
  ) {}
  intact(mc: MinecraftPort, feet: Vec3) {
    const read: Terrain = (p) => mc.journeyCell?.(p);
    return (
      !this.stopped &&
      this.installed.size === 10 &&
      gap(feet, center(this.c)) < 0.31 &&
      layout(this.c).raise.every((p) => read(p)?.name === oak) &&
      dryStand(read, this.c) &&
      read(this.c)?.name === air &&
      read(up(this.c))?.name === air
    );
  }
  // One detached witness may cross the grant. It is not a pickup receipt.
  // Inventory and remaining footprint must match independently.
  canRecover(mc: MinecraftPort, w: WorldSnapshot) {
    const read: Terrain = (p) => mc.journeyCell?.(p);
    return (
      !this.stopped &&
      !this.finished &&
      this.remaining > 0 &&
      this.installed.size === this.remaining &&
      stock(w) === this.before - (10 - this.recovered.size) &&
      (!this.loose || this.sameDrop(read, this.loose)) &&
      this.kit.remaining >= this.remaining &&
      mc.woodenAxeUses?.().remaining === this.kit.remaining &&
      gap(w.botPosition, center(this.c)) < 0.31 &&
      dryStand(read, this.c) &&
      read(this.c)?.name === air &&
      read(up(this.c))?.name === air &&
      layout(this.c).recover.every((p, i) => {
        const standing = i >= 10 - this.remaining;
        return this.installed.has(key(p)) === standing && read(p)?.name === (standing ? oak : air);
      })
    );
  }
  async run(ctx: ScoutContext, phase: Phase, site: Vec3) {
    const {
      minecraft: mc,
      taskController: tasks,
      taskLease,
      budget,
      executor,
      signal,
      ownerUsername,
    } = ctx;
    const c = this.c,
      plan = layout(c),
      raising = phase === "raise";
    const live = () =>
      !this.stopped &&
      !this.finished &&
      this.kit.isCurrent() &&
      this.consent(phase) &&
      ctx.isCurrent() &&
      !signal.aborted &&
      tasks.isLeaseLive(taskLease);
    const disclosure = campDisclosure(phase, c, this.remaining, this.pickupRequired);
    guard(
      live() &&
        tasks.current()?.disclosure.goal === disclosure.goal &&
        !budget.snapshot().active &&
        !executor.isBusy() &&
        disclosure.expectedActions.every((k) => tasks.allowsTaskAction(taskLease, k)) &&
        this.installed.size === (raising ? 0 : this.remaining),
      "过夜任务范围或授权不符",
    );
    const lease = budget.begin(taskLease, {
      allowedActions: raising
        ? ["get_state", "inspect_block", "move_to", "place_block"]
        : ["get_state", "inspect_block", "move_to", "dig_block", "equip_item"],
    });
    const ok = () => live() && budget.checkLease(lease).ok;
    const read: Terrain = (p) => mc.journeyCell?.(p);
    const charge = (kind: CampAction["kind"] | "get_state" | "inspect_block", travel = 0) => {
      guard(
        ok() &&
          tasks.allowsTaskAction(taskLease, kind) &&
          budget.consume(kind, lease, {
            blockChanges: kind === "dig_block" || kind === "place_block" ? 1 : 0,
            horizontalTravel: travel,
          }).ok,
        "过夜任务额度或权限不足",
      );
      if (travel) budget.recordHorizontalTravel(travel);
    };
    const intact = () =>
      plan.raise.every((p) => read(p)?.name === (this.installed.has(key(p)) ? oak : air)) &&
      dryStand(read, c);
    const interruptedByHostile = new Error("掩体警戒范围内发现敌对生物");
    let interruptedAt: WorldSnapshot | undefined;
    const observe = async () => {
      charge("get_state");
      const w = await mc.snapshot(ownerUsername);
      const threat = campThreat(w);
      if (
        !raising &&
        w.ownerPosition &&
        w.health === 20 &&
        (threat || loadedHostileWithin(w, center(c), 24))
      ) {
        interruptedAt = w;
        throw interruptedByHostile;
      }
      if (threat) throw Error(threat);
      guard(
        ok() &&
          eligible(w, phase) &&
          horizontal(c, w.worldSpawn!) > 18 &&
          horizontal(c, w.ownerPosition!) > 24 &&
          horizontal(c, site) < 78 &&
          !loadedHostileWithin(w, center(c), 24),
        "天色、站位或周围威胁变化，停止操作掩体",
      );
      return w;
    };
    const execute = async (
      w: WorldSnapshot,
      a: CampAction,
      pre: () => boolean,
      corridor?: Vec3[],
    ) => {
      const travel = corridor ? pathCharge(corridor) : 0;
      const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
      guard(ok() && intact() && pre() && estimatedTravelDistance <= 24, "掩体、站位或路线发生变化");
      charge(a.kind, travel);
      const result = await executor.execute(
        a,
        {
          taskLease,
          worldGeneration: ctx.worldGeneration,
          spawn: w.worldSpawn!,
          owner: w.ownerPosition!,
          botPosition: w.botPosition,
          prepaidActionCosts: {
            toolCalls: 1,
            blockChanges: a.kind === "place_block" || a.kind === "dig_block" ? 1 : 0,
          },
          estimatedTravelDistance,
          estimatedBreakCount: budget.snapshot().attemptedDigCount,
          estimatedPlaceCount: budget.snapshot().attemptedPlaceCount,
          reservedHorizontalTravel: travel,
        },
        {
          isLive: ok,
          timberInventory: true,
          roadStillSafe: () => ok() && intact() && pre(),
          ...(corridor ? { corridor } : {}),
        },
      );
      guard(
        result.status === "completed" && ok(),
        "掩体动作未确认：" + a.kind + " " + result.status,
      );
    };
    const ownerSafe = () => mc.followPositions?.(ownerUsername);
    const seen = this.recovered;
    const watches: Watch[] = [];
    const sources = new Map<Watch, Vec3>();
    // Keep at most one column's drop listeners alive. Retain the identities
    // of verified pickups, never an unverified inventory count.
    const finishColumn = () => {
      for (const witness of watches) {
        const id = witness.collectedId?.();
        guard(
          id !== undefined && witness.collected(id) && !seen.has(id),
          "没有独立核实所有掩体原木的真实拾取",
        );
        seen.add(id);
      }
      for (const witness of watches) witness.dispose();
      watches.length = 0;
    };
    try {
      guard(
        mc.probeDryPath &&
          mc.followPositions &&
          mc.woodenAxeUses &&
          mc.watchLogDrop &&
          mc.canSeeTarget,
        "缺少探路、工具或掉落证明",
      );
      this.interruption = undefined;
      let w = await observe();
      const move = async (path: Vec3[], permitted = () => true) => {
        const from = path[0]!,
          to = path.at(-1)!;
        const pre = () => {
          const pair = ownerSafe();
          return !!(
            pair &&
            permitted() &&
            sameCell(walkingCell(mc, pair.bot), from) &&
            path.every(
              (p) =>
                dryStand(read, p) &&
                horizontal(p, site) < 80 &&
                horizontal(p, pair.owner) > 24 &&
                horizontal(p, w.worldSpawn!) > 16 &&
                !loadedHostileWithin(w, center(p), 24),
            )
          );
        };
        guard(pre(), "过夜路线不是空旷干路");
        await execute(w, { kind: "move_to", position: to }, pre, path);
        await sleep(245, undefined, { signal });
        w = await observe();
        guard(
          sameCell(walkingCell(mc, w.botPosition), to) && Math.abs(w.botPosition.y - to.y) < 0.03,
          "没有到达过夜计划的落脚点",
        );
      };
      if (raising) {
        guard(this.before === 0 && free(read, c) && stock(w) >= 10, "空地或原木不足");
        const from = walkingCell(mc, w.botPosition);
        charge("inspect_block");
        const path = await mc.probeDryPath(from, c, signal);
        guard(
          typeof path !== "string" &&
            path.length &&
            sameCell(path[0]!, from) &&
            sameCell(path.at(-1)!, c) &&
            pathCharge(path) <= 16,
          "找不到足够短的过夜干路",
        );
        for (const leg of timberLegs(path))
          for (let i = 1; i < leg.length; i++) await move(leg.slice(i - 1, i + 1));
        // A diagonal landing can be within the cell yet intersect a future
        // wall's clearance margin. Before placing anything, step out and
        // re-enter across an actual dry cardinal edge. Never relax intersects.
        const ready = () => plan.raise.every((p) => !intersects(p, w.botPosition));
        for (const side of plan.bases.slice().reverse()) {
          if (ready()) break;
          if (tasks.budgetSnapshot().horizontalTravel + 2 > 24) break;
          for (const [from, to] of [
            [c, side],
            [side, c],
          ] as const) {
            charge("inspect_block");
            const probe = await mc.probeDryPath(from, to, signal);
            guard(
              typeof probe !== "string" &&
                probe.length === 2 &&
                sameCell(probe[0]!, from) &&
                sameCell(probe[1]!, to),
              "过夜点侧向通道受阻",
            );
            await move([from, to]);
          }
          this.note({ event: "recenter", side, position: w.botPosition, ready: ready() });
        }
        guard(ready(), "没有能避开四面墙的安全站位，尚未用料");
        guard(free(read, c) && stock(w) >= 10, "过夜空地或原木有变化");
        this.before = stock(w);
      } else guard(this.canRecover(mc, w), "掩体或隔夜库存已变");
      const centred = () => {
        const pair = ownerSafe();
        return !!pair && gap(pair.bot, center(c)) < 0.31 && horizontal(pair.owner, c) > 24;
      };
      guard(centred() && intact(), "没有安全站在掩体中央");
      this.note({ event: "begin", phase, c, stock: stock(w), time: w.timeOfDay });
      // A log from two blocks overhead can still be airborne in the last
      // entity update when the ordinary pickup delay ends. Spend at most
      // four extra observations per grant, never a movement or a new cut,
      // waiting for the original witnesses to settle or report collection.
      let settlingChecks = 4;
      const gather = async (side: Vec3, prior?: Loose) => {
        const wanted = this.before - this.installed.size;
        const drops = () => watches.flatMap((watch) => watch.liveDrop?.() ?? []);
        const landed = (position: Vec3) => Math.abs(position.y - side.y) <= 0.05;
        const readyToCollect = (pending: ReturnType<typeof drops>) =>
          pending.length === wanted - stock(w) && pending.every((d) => landed(d.position));
        while (!prior && stock(w) < wanted && !readyToCollect(drops()) && settlingChecks > 0) {
          guard(ok() && intact() && centred(), "等待掉落时站位或掩体发生变化");
          settlingChecks--;
          await sleep(275, undefined, { signal });
          w = await observe();
          guard(ok() && intact() && centred(), "等待掉落时站位或掩体发生变化");
        }
        if (stock(w) < wanted && !sameCell(c, side)) {
          const unclaimed = drops();
          guard(unclaimed.length === wanted - stock(w), "地上原木的拾取记录与背包缺额不符");
          guard(
            unclaimed.every((d) => landed(d.position)),
            "未能确认原木落在同一高度的地面上",
          );
          guard(
            unclaimed.every((d) => gap(d.position, center(side)) <= 1.75),
            "掉落的原木超出侧柱的安全拾取范围",
          );
          guard(dryStand(read, side), "拆掉侧柱后没有安全的落脚点");
          const probe = async (a: Vec3, b: Vec3) => {
            charge("inspect_block");
            const path = await mc.probeDryPath!(a, b, signal);
            guard(
              typeof path !== "string" &&
                path.length === 2 &&
                sameCell(path[0]!, a) &&
                sameCell(path[1]!, b),
              "侧柱回收没有安全单步",
            );
          };
          await probe(c, side);
          // A path search can outlive the last safe snapshot. Recheck
          // threats and the drop before dispatching any optional step.
          w = await observe();
          if (stock(w) < wanted) {
            const afterProbe = drops();
            guard(
              readyToCollect(afterProbe) &&
                afterProbe.every(
                  (current) =>
                    unclaimed.some((d) => d.id === current.id) &&
                    gap(current.position, center(side)) <= 1.75,
                ),
              "侧柱外掉落物已变化",
            );
            await move([c, side], () => !prior || this.sameDrop(read, prior));
            // A drop from the upper log may slide past the pillar. Take one
            // extra cardinal step only for a witnessed item on that dry cell.
            // Verify both directions first. Never chase a moving or merged item.
            if (stock(w) < wanted) {
              for (const watch of watches) {
                const drop = watch.liveDrop?.();
                if (!drop || !unclaimed.some((d) => d.id === drop.id)) continue;
                const to = {
                  x: Math.floor(drop.position.x),
                  y: side.y,
                  z: Math.floor(drop.position.z),
                };
                const stillThere = () => {
                  const current = watch.liveDrop?.();
                  return !!(
                    current &&
                    current.id === drop.id &&
                    Math.abs(current.position.y - to.y) <= 0.05 &&
                    Math.floor(current.position.x) === to.x &&
                    Math.floor(current.position.z) === to.z &&
                    gap(current.position, center(side)) <= 1.75
                  );
                };
                if (
                  sameCell(to, c) ||
                  horizontal(side, to) !== 1 ||
                  !dryStand(read, to) ||
                  !stillThere()
                )
                  continue;
                guard(
                  tasks.budgetSnapshot().horizontalTravel + 3 <= 24,
                  "剩余移动额度不够再走一步拾取并原路返回",
                );
                await probe(side, to);
                await probe(to, side);
                w = await observe();
                if (stock(w) >= wanted || !stillThere()) break;
                guard(!prior || this.sameDrop(read, prior), "已经确认的掉落物发生变化");
                this.note({ event: "pickup-step", phase, id: drop.id, side, to });
                await move(
                  [side, to],
                  () => stillThere() && (!prior || this.sameDrop(read, prior)),
                );
                await move([to, side]);
                break;
              }
            }
            await probe(side, c);
            w = await observe();
            await move([side, c]);
          }
        }
        guard(stock(w) === this.before - this.installed.size && centred(), "掩体原木未收齐");
        finishColumn();
      };
      if (!raising && this.loose) {
        const prior = this.loose;
        guard(this.sameDrop(read, prior) && prior.watch.resume?.(), "原掉落物已变化，不能接续拾取");
        watches.push(prior.watch);
        sources.set(prior.watch, prior.source);
        this.loose = undefined;
        w = await observe();
        await gather(prior.side, prior);
        guard(seen.has(prior.id) && this.canRecover(mc, w), "原掉落物的拾取或库存未核实");
      }
      for (const p of plan[phase].slice(raising ? 0 : seen.size)) {
        w = await observe();
        guard(centred() && intact() && this.kit.remaining >= 1, "脚下、余量或掩体变化");
        if (!raising) {
          const tools = mc.woodenAxeUses();
          guard(tools.remaining === this.kit.remaining, "斧头剩余耐久不符");
          if (!tools.held) {
            await execute(w, { kind: "equip_item", itemName: axe, destination: "hand" }, centred);
            w = await observe();
          }
          guard(
            mc.currentMainHand?.() === axe &&
              mc.woodenAxeUses().held === ((this.kit.remaining - 1) % 59) + 1,
            "无法确认主手木斧",
          );
        }
        charge("inspect_block");
        const actual = await mc.inspectBlock(p);
        guard(
          actual && sameCell(p, actual.position) && actual.name === (raising ? air : oak),
          "掩体位置已经变化",
        );
        const job = { position: p, block: oak };
        const support = raising ? supportFor(read, job) : undefined;
        const action = {
          kind: raising ? "place_block" : "dig_block",
          position: p,
          blockName: oak,
        } as const;
        const pre = () => {
          const pair = ownerSafe();
          return !!(
            centred() &&
            pair &&
            !intersects(p, pair.bot) &&
            !intersects(p, pair.owner) &&
            !w.nearbyEntities?.some((e) => e.kind !== "item" && intersects(p, e.position)) &&
            (raising
              ? support &&
                read(support)?.ground &&
                reachable(read, pair.bot, { target: job, support })
              : this.installed.has(key(p)) &&
                mc.canSeeTarget?.(p) &&
                mc.currentMainHand?.() === axe)
          );
        };
        const validation = validateBlockPlan({
          actions: [action],
          allowedActions: [action.kind],
          allowedPlaceMaterials: raising ? [oak] : [],
          allowedDigMaterials: raising ? [] : [oak],
          trustedBlocks: [
            actual,
            ...(support ? [{ name: read(support)!.name, position: support }] : []),
          ],
          snapshot: w,
          safetyContext: { owner: w.ownerPosition!, spawn: w.worldSpawn! },
          authorization: { center: p, maxHorizontalDistance: 0, minY: p.y, maxY: p.y },
          maxBlockChanges: 1,
        });
        if (!validation.ok)
          throw Error("掩体方块授权或保护检查未通过 " + key(p) + " " + validation.reason);
        if (!raising && !mc.canSeeTarget(p)) throw Error("当前站位看不见掩体原木中心 " + key(p));
        guard(pre(), "掩体支撑、身体间距或手持物已变化 " + key(p));
        const witness = raising ? undefined : mc.watchLogDrop(p, oak);
        if (witness) {
          watches.push(witness);
          sources.set(witness, p);
        }
        await execute(w, action, pre);
        if (raising) this.installed.set(key(p), p);
        else {
          this.installed.delete(key(p));
          this.kit.usedOne();
          witness!.removed();
        }
        await sleep(raising ? 90 : 790, undefined, { signal });
        w = await observe();
        guard(
          intact() && mc.woodenAxeUses().remaining === this.kit.remaining,
          "掩体位置或工具损耗未能核实",
        );
        if (raising) guard(stock(w) === this.before - this.installed.size, "暂用原木库存变动不符");
        this.note({ event: "block", phase, p, stock: stock(w), remaining: this.installed.size });
        if (!raising) {
          const side = { ...p, y: c.y };
          if (!sameCell(c, side) && (read(side)?.name === oak || read(up(side, 2))?.name === oak))
            continue;
          await gather(side);
        }
      }
      if (!raising) {
        guard(watches.length === 0, "仍有未核实的掩体掉落");
        guard(seen.size === 10 && stock(w) === this.before && intact(), "掩体回收总量不符");
        this.finished = true;
      } else guard(this.intact(mc, w.botPosition), "掩体未闭合");
      this.note({ event: "done", phase, stock: stock(w), time: w.timeOfDay, ids: [...seen] });
      return true;
    } catch (e) {
      if (e === interruptedByHostile && interruptedAt && ok()) {
        const w = interruptedAt;
        // Do not walk, swing, chase a drop or wait for one under threat.
        // A sealed checkpoint may retain exactly one detached, stationary
        // loose item on the cleared side. Never infer its identity from stock.
        try {
          guard(
            intact() &&
              mc.woodenAxeUses?.().remaining === this.kit.remaining &&
              gap(w.botPosition, center(c)) < 0.31 &&
              !!w.ownerPosition &&
              horizontal(w.ownerPosition, c) > 24 &&
              seen.size + watches.length + this.installed.size + (this.loose ? 1 : 0) === 10,
            "掩体回收状态未核实",
          );
          const short = this.before - this.installed.size - stock(w);
          if (short === 1 && !this.loose && this.installed.size > 0) {
            const open = watches.filter((t) => !t.collectedId?.());
            const watch = open[0],
              source = watch && sources.get(watch),
              drop = watch?.liveDrop?.();
            guard(
              open.length === 1 && watch && source && drop && Number.isSafeInteger(drop.id),
              "唯一掉落物未核实",
            );
            const ticket = {
              watch,
              source,
              id: drop.id,
              at: { ...drop.position },
              side: { ...source, y: c.y },
            };
            guard(this.sameDrop(read, ticket) && watch.suspend?.(), "原掉落物的位置或身份未核实");
            this.loose = ticket;
            watches.splice(watches.indexOf(watch), 1);
          }
          guard(short === (this.loose ? 1 : 0), "库存与已核实的掉落物不符");
          finishColumn();
          if (!this.remaining && !this.installed.size && seen.size === 10) {
            this.finished = true;
            this.note({ event: "done", phase, stock: stock(w), time: w.timeOfDay, ids: [...seen] });
            return true;
          }
          guard(this.canRecover(mc, w) && ok(), "掩体剩余位置未核实");
          const reason = campThreat(w) ?? "掩体周围 24 格内有敌对生物";
          this.interruption =
            "掩体回收已暂停，" +
            reason +
            "。已收回 " +
            seen.size +
            (this.loose ? " 根，原地有 1 根掉落，剩余 " : " 根，剩余 ") +
            this.remaining +
            (this.loose
              ? " 根未拆。等安全后说“继续建造”，我会重新询问拾取和拆除许可。"
              : " 根。等安全后说“继续建造”，我会重新询问拆除许可。");
          this.note({
            event: "checkpoint",
            phase,
            reason,
            stock: stock(w),
            remaining: this.remaining,
            ids: [...seen],
            ...(this.loose ? { pendingDrop: this.loose.id } : {}),
          });
          return false;
        } catch {
          this.interruption = undefined;
          e = new Error("敌对生物出现，掩体或掉落物未核实");
        }
      }
      this.loose?.watch.dispose();
      this.loose = undefined;
      this.stopped = true;
      this.note({
        event: "stopped",
        phase,
        reason: e instanceof Error ? e.message.slice(0, 110) : "过夜任务未完成",
      });
      return false;
    } finally {
      for (const watch of watches) watch.dispose();
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
}
