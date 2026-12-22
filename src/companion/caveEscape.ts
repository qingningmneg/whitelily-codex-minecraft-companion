import { setImmediate as yieldTurn } from "node:timers/promises";
import type { Vec3 } from "../domain/types.js";
import type { CutTarget } from "./loggingConsent.js";
import {
  around,
  dryStand,
  safeWork,
  surfaceLanding,
  up,
  type Terrain,
  type TerrainCell,
} from "./journeyRoute.js";

export type CaveStrategy = "fewest" | "fastest" | "none";
export type CaveCuts = CutTarget[][];
export type CaveEscapeOptions = {
  strategy: CaveStrategy;
  signal?: AbortSignal;
  pickaxe?: string;
  radius?: number;
  maxDig?: number;
  maxSteps?: number;
  maxCalls?: number;
  /** Only routes that actually cut a block need this extra tool action. */
  equipBeforeDig?: boolean;
  maxDurationMs?: number;
  maxNodes?: number;
  /** False forbids planning any cut here, even on an otherwise natural wall. */
  canDig?: (position: Vec3) => boolean;
  onProgress?: (expanded: number) => void;
};

type Scope = { radius: number; walkRadius: number; digRadius: number; expanded: number };
export type CaveEscapePlan = Scope & {
  ok: true;
  /** The search hit its expansion cap after finding a safe complete candidate. */
  bounded?: true;
  path: Vec3[];
  /** cuts[i] must be approved and verified before entering path[i]. */
  cuts: CaveCuts;
  steps: number;
  digCount: number;
  estimatedMs: number;
  /** Movement, mining and (if requested) the first tool switch. */
  calls: number;
  /** End of the first authorized leg, inclusive. The suffix is advisory only. */
  splitAt?: number;
  firstCalls?: number;
  secondCalls?: number;
};
type Failure = "start" | "no_route" | "budget" | "search_limit" | "cancelled";
export type CaveEscapeResult = CaveEscapePlan | (Scope & { ok: false; reason: Failure });

type Step = {
  p: Vec3;
  parent?: Step;
  cuts: CutTarget[];
  dir: number;
  run: number;
  digs: number;
  ms: number;
  steps: number;
  calls: number;
  priority: number;
  id: number;
  serial: number;
  stale?: boolean;
};

// Stable binary heap. No random tie breaks and no full-frontier scan on every step.
class Frontier {
  private heap: Step[] = [];
  constructor(private fewest: boolean) {}
  private before(a: Step, b: Step) {
    if (this.fewest && a.digs !== b.digs) return a.digs < b.digs;
    return (
      a.priority < b.priority ||
      (a.priority === b.priority && (a.digs < b.digs || (a.digs === b.digs && a.serial < b.serial)))
    );
  }
  push(next: Step) {
    let i = this.heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.before(next, this.heap[parent]!)) break;
      this.heap[i] = this.heap[parent]!;
      i = parent;
    }
    this.heap[i] = next;
  }
  pop() {
    const first = this.heap[0];
    const tail = this.heap.pop();
    if (tail && this.heap.length) {
      let i = 0;
      while (2 * i + 1 < this.heap.length) {
        let child = 2 * i + 1;
        if (child + 1 < this.heap.length && this.before(this.heap[child + 1]!, this.heap[child]!))
          child++;
        if (this.before(tail, this.heap[child]!)) break;
        this.heap[i] = this.heap[child]!;
        i = child;
      }
      this.heap[i] = tail;
    }
    return first;
  }
}

const speeds = new Map([
  ["wooden_pickaxe", 2],
  ["stone_pickaxe", 4],
  ["iron_pickaxe", 6],
  ["diamond_pickaxe", 8],
  ["netherite_pickaxe", 9],
  ["golden_pickaxe", 12],
]);
function breakMs(name: string, speed: number) {
  const soil = ["grass_block", "dirt", "coarse_dirt"].includes(name);
  const hardness = name === "deepslate" ? 3 : soil ? 0.6 : 1.5;
  // Base Java mining ticks plus target selection, swing, and a block change receipt.
  return 500 + 50 * Math.ceil((30 * hardness) / (soil ? 1 : speed));
}
// The overworld can have direct sky far below sea level at a ravine bottom.
const landingY = 62;
const rim: { x: number; z: number }[] = [];
for (let x = -12; x <= 12; x += 3)
  for (let z = -12; z <= 12; z += 3) {
    const r2 = x * x + z * z;
    if (r2 >= 25 && r2 <= 144) rim.push({ x, z });
  }

/** Shared by planning, the initial position check and the final two-player check. */
export function isCaveSurface(read: Terrain, p: Vec3): boolean {
  if (p.y < landingY || p.y > 318 || !surfaceLanding(read, p)) return false;
  // Approximate the lower quartile of the surrounding terrain without scanning
  // 40 full columns. Unknown blocks do not count as evidence of a low rim.
  let low = 0;
  for (const d of rim) {
    const cell = read({ x: p.x + d.x, z: p.z + d.z, y: Math.min(p.y + 10, 319) });
    if (cell?.clear && cell.sky === 15 && ++low >= rim.length / 4) break;
  }
  if (low < rim.length / 4) return false;
  // A skylit shaft with a tiny floor is still a dead end. Count only cells
  // reachable on foot under direct daylight, with headroom on every rise.
  const queue = [{ at: p, steps: 0 }];
  const id = (q: Vec3) => (q.x - p.x + 12) * 25 + q.z - p.z + 12;
  const seen = new Set([id(p)]);
  for (const { at, steps } of queue) {
    if (steps === 8 && seen.size < 16) return false;
    if (steps === 12 || seen.size >= 32) break;
    for (const q of around(at)) {
      const k = id(q);
      if (seen.has(k)) continue;
      for (const dy of [0, 1, -1]) {
        const next = up(q, dy);
        if (read(up(next))?.sky !== 15 || !dryStand(read, next)) continue;
        if (dy && !read(up(dy > 0 ? at : next, 2))?.clear) continue;
        seen.add(k);
        queue.push({ at: next, steps: steps + 1 });
        break;
      }
    }
  }
  if (seen.size < 32) return false;
  for (let y = p.y + 2; y <= 319; y++) if (!read({ ...p, y })?.clear) return false;
  return true;
}
// A four-block flat action averages 380 ms per block. A separate ascent
// takes about 1.5 seconds including the check that the follower has landed.
const walkMs = 340,
  riseMs = 1000,
  descentMs = 700,
  turnMs = 180,
  actionMs = 160;
const neverCut: CutTarget[] = [];
const bound = (n: number | undefined, fallback: number, max: number) =>
  n === undefined ? fallback : Number.isFinite(n) ? Math.max(0, Math.min(Math.floor(n), max)) : 0;

/** A read-only proposal. Execution must recheck permissions, visibility, footing and each target. */
export async function planCaveEscape(
  source: Terrain,
  from: Vec3,
  options: CaveEscapeOptions,
): Promise<CaveEscapeResult> {
  return planExit(source, from, options, false);
}

/**
 * Optional second attempt after a single trip runs out of actions. Both legs
 * must fit independently. Release at splitAt and wait for a new request to
 * replan from the actual position. This proposal never extends a task lease.
 */
export async function planSegmentedCaveEscape(
  source: Terrain,
  from: Vec3,
  options: CaveEscapeOptions,
): Promise<CaveEscapeResult> {
  return planExit(source, from, options, true);
}

async function planExit(
  source: Terrain,
  from: Vec3,
  options: CaveEscapeOptions,
  segmented: boolean,
): Promise<CaveEscapeResult> {
  const walkRadius = bound(options.radius, 192, 192);
  let radius = walkRadius;
  const maxNodes = bound(options.maxNodes, 420000, 600000);
  const maxSteps = bound(options.maxSteps, 1024, 1024);
  const allowance = bound(options.maxCalls, segmented ? 127 : 4096, 4096);
  // Leave room for defence, another tool swap or a short adjustment on landing.
  const perLeg = allowance - Math.min(8, Math.floor(allowance / 12));
  const maxCalls = segmented ? 2 * perLeg : allowance;
  const maxMs = bound(options.maxDurationMs, 1200000, 1200000);
  const speed = speeds.get((options.pickaxe ?? "iron_pickaxe").replace(/^minecraft:/u, ""));
  const maxDig = options.strategy === "none" || !speed ? 0 : bound(options.maxDig, 32, 32);

  const canExcavate = options.strategy !== "none" && !!speed && (maxDig > 0 || !!options.pickaxe);
  const digRadius = canExcavate ? Math.min(walkRadius, 96) : 0;
  let expanded = 0,
    serial = 0;
  const fail = (reason: Failure): CaveEscapeResult => ({
    ok: false,
    reason,
    radius,
    walkRadius,
    digRadius,
    expanded,
  });
  if (options.signal?.aborted) return fail("cancelled");
  if (
    ![from.x, from.y, from.z].every(Number.isSafeInteger) ||
    from.y < -63 ||
    from.y > 318 ||
    Math.max(Math.abs(from.x), Math.abs(from.z)) >= 30000000
  )
    return fail("start");
  // Local integer IDs include the four-block landing check, safely inside 512 columns.
  const key = ({ x, y, z }: Vec3) => ((x - from.x + 256) * 512 + z - from.z + 256) * 512 + y + 64;
  const cells = new Map<number, TerrainCell | null>();
  const read: Terrain = (p) => {
    if (
      p.y < -64 ||
      p.y > 319 ||
      Math.abs(p.x - from.x) > radius ||
      Math.abs(p.z - from.z) > radius
    )
      return;
    const k = key(p),
      existing = cells.get(k);
    if (existing !== undefined) return existing ?? undefined;
    const cell = source(p);
    cells.set(k, cell ?? null);
    return cell;
  };
  if (!dryStand(read, from)) return fail("start");
  const legal = new Map<number, boolean>();
  const canCut = (p: Vec3) => {
    const k = key(p);
    if (!legal.has(k)) legal.set(k, safeWork(read, p, "dig") && (options.canDig?.(p) ?? true));
    return legal.get(k);
  };
  const daylight = new Map<number, boolean>();
  function exposed(p: Vec3) {
    if (p.y < landingY || read(up(p))?.sky !== 15) return false;
    const k = key(p);
    if (!daylight.has(k)) daylight.set(k, isCaveSurface(read, p));
    return daylight.get(k)!;
  }
  const remaining = (y: number) => Math.max(0, landingY - y) * (walkMs + riseMs + actionMs);
  let nextYield = performance.now() + 8;
  async function search(
    fewest: boolean,
    limit: number,
    digging: boolean,
    incumbent?: CaveEscapePlan,
    compact = false,
  ): Promise<CaveEscapeResult> {
    let limited = false;
    const queue = new Frontier(fewest);
    // Compare complete suffix costs. Different incoming headings can save one
    // turn, and the unspent portion of a flat run can save one movement call.
    // A label is pruned only if neither saving could make it competitive.
    const labels = new Map<number, Step[]>();
    function dominates(a: Step, b: Step) {
      if (compact) return fewest ? a.digs <= b.digs && a.calls <= b.calls : a.ms <= b.ms;
      if (a.digs > b.digs || (maxSteps < 4 * maxCalls && a.steps > b.steps)) return false;
      const different = a.dir !== b.dir;
      const extra = b.run !== 0 && (different || a.run === 0 || a.run > b.run) ? 1 : 0;
      if (a.calls + extra > b.calls) return false;
      const penalty = (different && a.dir >= 0 ? turnMs : 0) + extra * actionMs;
      return a.ms + penalty <= b.ms;
    }
    function push(step: Step) {
      const previous = labels.get(step.id);
      if (previous) {
        for (const old of previous) if (dominates(old, step)) return;
        let n = 0;
        for (const old of previous) {
          if (dominates(step, old)) old.stale = true;
          else previous[n++] = old;
        }
        previous.length = n;
        previous.push(step);
      } else labels.set(step.id, [step]);
      queue.push(step);
    }
    push({
      p: from,
      cuts: neverCut,
      dir: -1,
      run: 0,
      digs: 0,
      ms: 0,
      steps: 0,
      calls: 0,
      priority: remaining(from.y),
      id: key(from) * 2,
      serial: serial++,
    });
    function finish(node: Step): CaveEscapePlan | undefined {
      const path: Vec3[] = [],
        cuts: CaveCuts = [];
      let stop: Step | undefined;
      for (let n: Step | undefined = node; n; n = n.parent) {
        path.push(n.p);
        cuts.push(n.cuts.slice());
        // Never split a merged movement: the next step must begin a fresh
        // action. Stop on an existing level pair with no work underfoot.
        const at = n.parent;
        if (
          segmented &&
          at?.parent &&
          n !== node &&
          n.calls > at.calls &&
          at.calls <= perLeg &&
          node.calls - at.calls <= perLeg &&
          at.p.y === at.parent.p.y &&
          !at.cuts.length &&
          !at.parent.cuts.length &&
          (!stop || Math.abs(2 * at.calls - node.calls) < Math.abs(2 * stop.calls - node.calls))
        )
          stop = at;
      }
      if (segmented && !stop) return;
      path.reverse();
      cuts.reverse();
      // A later switchback may rely on a floor removed earlier in the same proposal.
      const removed = new Set<number>();
      const after: Terrain = (p) =>
        removed.has(key(p)) ? { name: "air", ground: false, clear: true, sky: 0 } : read(p);
      for (let i = 1; i < path.length; i++) {
        for (const target of cuts[i]!) {
          if (!safeWork(after, target.position, "dig")) return;
          removed.add(key(target.position));
        }
        if (!dryStand(after, path[i - 1]!) || !dryStand(after, path[i]!)) return;
      }
      if (removed.size && !path.slice(-2).every((p) => isCaveSurface(after, p))) return;
      return {
        ok: true,
        path,
        cuts,
        steps: node.steps,
        digCount: node.digs,
        estimatedMs: node.ms,
        calls: node.calls,
        ...(stop
          ? { splitAt: stop.steps, firstCalls: stop.calls, secondCalls: node.calls - stop.calls }
          : {}),
        radius,
        walkRadius,
        digRadius,
        expanded,
      };
    }
    for (let node = queue.pop(); node; node = queue.pop()) {
      if (performance.now() >= nextYield) {
        options.onProgress?.(expanded);
        await yieldTurn();
        nextYield = performance.now() + 8;
      }
      if (options.signal?.aborted) return fail("cancelled");
      if (node.stale) continue;
      if (incumbent && node.priority >= incumbent.estimatedMs) return { ...incumbent, expanded };
      if (expanded >= limit)
        return incumbent ? { ...incumbent, bounded: true, expanded } : fail("search_limit");
      expanded++;
      const here = node.p;
      if (node.id % 2 === 1) {
        const result = finish(node);
        if (result) return result;
      }
      if (node.steps >= maxSteps) {
        limited = true;
        continue;
      }
      const next = around(here);
      for (let dir = 0; dir < next.length; dir++) {
        if (node.dir >= 0 && (node.dir ^ 1) === dir) continue;
        const column = next[dir]!;
        for (const dy of [1, 0, -1]) {
          const p = up(column, dy),
            floor = up(p, -1);
          if (!read(floor)?.ground) continue;
          let cuts = neverCut;
          const head = up(p);
          const clearance =
            dy === 1 ? [up(here, 2), p, head] : dy === -1 ? [up(p, 2), head, p] : [head, p];
          let blocked = false;
          for (const q of clearance) {
            const cell = read(q);
            if (cell?.clear) continue;
            if (!cell || !digging || !canCut(q)) {
              blocked = true;
              break;
            }
            if (cuts === neverCut) cuts = [];
            cuts.push({ position: q, blockName: cell.name });
          }
          if (blocked) continue;
          const digs = node.digs + cuts.length;
          const turn = node.dir !== -1 && node.dir !== dir;
          const merge = !turn && dy === 0 && node.run > 0 && node.run < 4 && !cuts.length;
          // A slope or a complete four-cell run ends a movement call. Preserve
          // direction in both cases because the next turn still costs time.
          const run = dy !== 0 ? 0 : merge ? (node.run + 1) % 4 : 1;
          const switchTool = !!options.equipBeforeDig && !node.digs && digs > 0;
          const calls = node.calls + cuts.length + Number(!merge) + Number(switchTool);
          let ms =
            node.ms +
            walkMs +
            (dy === 1 ? riseMs : dy === -1 ? descentMs : 0) +
            (turn ? turnMs : 0) +
            (merge ? 0 : actionMs) +
            (switchTool ? actionMs : 0);
          for (const target of cuts) ms += breakMs(target.blockName, speed ?? 1);
          if (
            digs > maxDig ||
            calls + (!digging ? 0 : Math.max(0, landingY - p.y) + Number(p.y < landingY)) >
              maxCalls ||
            ms + remaining(p.y) > maxMs
          ) {
            limited = true;
            continue;
          }
          // An arrival with space for the follower cannot be displaced by a
          // cheaper label reaching this same cell from a lower or covered step.
          const id = key(p) * 2 + Number(dy === 0 && exposed(here) && exposed(p));
          push({
            p,
            parent: node,
            cuts,
            dir,
            run,
            digs,
            ms,
            steps: node.steps + 1,
            calls,
            priority: ms + remaining(p.y),
            id,
            serial: serial++,
          });
        }
      }
    }
    return incumbent ? { ...incumbent, expanded } : fail(limited ? "budget" : "no_route");
  }
  // Dry passages are sparse. Follow them farther without widening the
  // construction area, generating chunks or walking into unobserved terrain.
  // All searches share the same terrain snapshot, yield schedule and node cap.
  if (!canExcavate) return search(true, maxNodes, false);
  const dryLimit = Math.min(Math.ceil(maxNodes / 3), 90000);
  const walk = await search(true, dryLimit, false);
  if (options.signal?.aborted) return fail("cancelled");
  if (walk.ok && options.strategy === "fewest") return walk;
  radius = digRadius;
  daylight.clear();
  let candidate = walk.ok ? walk : undefined;
  const incompleteWalk = !walk.ok && walk.reason === "search_limit";
  if (!candidate && options.strategy === "fastest" && maxNodes >= 4096) {
    // Longer two-leg searches can spend the entire cap comparing alternatives
    // in the first chamber. Seed with a time-ranked candidate, then refine.
    const first = await search(
      !segmented,
      Math.min(
        expanded + Math.floor(maxNodes / (segmented ? 3 : 4)),
        expanded + (segmented ? 120000 : 90000),
        maxNodes,
      ),
      true,
      undefined,
      segmented,
    );
    if (first.ok) candidate = first;
    else if (first.reason === "cancelled") return first;
    else if (!segmented && first.reason !== "search_limit") {
      if (incompleteWalk) return fail("search_limit");
      return !walk.ok && walk.reason === "budget" ? fail("budget") : first;
    }
  }
  // Deep caves can exhaust the node cap comparing turn and timing variants
  // of the same tunnel. Reserve part of that cap for a second fewest-cuts
  // pass that keeps only excavation and call alternatives. It still checks
  // every limit and replays the full path, but cannot certify optimality.
  const fewest = options.strategy === "fewest";
  const reserve = fewest && maxNodes >= 4096 ? Math.floor(maxNodes / 4) : 0;
  const result = await search(fewest, maxNodes - reserve, true, candidate);
  if (result.ok) return incompleteWalk ? { ...result, bounded: true } : result;
  if (reserve && result.reason === "search_limit") {
    const fallback = await search(true, maxNodes, true, undefined, true);
    if (fallback.ok) return { ...fallback, bounded: true };
    return fallback.reason === "cancelled" ? fallback : fail("search_limit");
  }
  if (result.reason === "cancelled") return result;
  if (incompleteWalk) return fail("search_limit");
  return result.reason === "no_route" && !walk.ok && walk.reason === "budget"
    ? fail("budget")
    : result;
}
