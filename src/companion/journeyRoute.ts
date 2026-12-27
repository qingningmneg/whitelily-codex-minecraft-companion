import type { Vec3 } from "../domain/types.js";
import type { JourneyOptions } from "../safety/journeyOptions.js";
import { sameCell } from "../resources/explorationRoute.js";
import type { CutTarget } from "./loggingConsent.js";

import type { CaveStrategy } from "./caveEscape.js";

export type JourneyRequest =
  | { kind: "point"; point: Vec3 }
  | { kind: "surface"; strategy?: CaveStrategy }
  | { kind: "village" | "walk" | "scenic" | "cherry" | "shore" | "flowers" };
export function journeyRequest(text: string): JourneyRequest | undefined {
  if (text.length > 80 || /[\p{Cc}\u2028\u2029]/u.test(text)) return;
  const raw = text
    .trim()
    .replace(/^(?:白百合|WhiteLily)[，, ]*/iu, "")
    .replace(/^(?:请你?|麻烦你|你)?(?:现在)?(?:从矿洞里?(?:出来)?[，, ]*)?/u, "")
    .replace(/[呀啊吧呗]?[。!！]*$/u, "");
  const point =
    /^(?:牵着我(?:的手)?[，, ]*)?带我(?:去|到)\s*(?:坐标)?\s*[（(]?\s*(-?\d{1,8})[ ,，]+(-?\d{1,3})[ ,，]+(-?\d{1,8})\s*[）)]?$/u.exec(
      raw,
    );
  if (point) {
    const x = Number(point[1]),
      y = Number(point[2]),
      z = Number(point[3]);
    if (y >= -63 && y <= 318 && Math.max(Math.abs(x), Math.abs(z)) < 30_000_000)
      return { kind: "point", point: { x, y, z } };
    return;
  }
  const line = raw.replace(/ /gu, "");
  // A question about scenery only opens a local invitation. A separate owner
  // reply is required before either player can move.
  if (
    /^(?:那[，,]?)?(?:这|我们|咱们)?附近有(?:没有)?什么(?:好看|漂亮|风景好)的(?:地方|景点|位置)(?:呢|吗|么)?[?？]?$/u.test(
      line,
    )
  )
    return { kind: "scenic" };
  // Require a complete directive, including the request to leave. A wish
  // such as “我想去村庄了” on its own doesn't authorize moving the player.
  const lead = line.replace(/^(?:那[，,]?)?(?:牵|拉)着?我(?:的?手)?[，,]?/u, "");
  const depart =
    /^(?:带我|领我|(?:那[，,]?)?(?:咱们|我们)(?:一起)?)(?:先)?(?:离开这(?:里|儿)|走?出(?:这个)?(?:矿洞|山洞|洞)|出(?:去|来))吧?[，,]?(?:我想|咱们|我们|再)?去(?:附近的|最近的)?(?:村庄|村子|村里)了?$/u;
  if (depart.test(lead)) return { kind: "village" };
  const ascend =
    /^(?:先)?(?:上去|往上走|回到?(?:地表|地面)|上到?(?:地表|地面)|去(?:地表|地面)|走?出(?:这个)?(?:矿洞|山洞|洞))$/u;
  // Accept one explicit policy only. A quotation, negative command, question,
  // or conflicting second policy must never start a physical action.
  const policy =
    /^(?:用|按|以)?(尽量少挖|尽量少破坏|少挖|少破坏|最少挖掘|最少破坏|破坏最少|挖最少|最快速度|最快|尽快|零破坏|不挖|不能挖|不许挖|不破坏|不要破坏|不允许破坏)(?:任何)?(?:方块|石头)?(?:的?(?:方式|方法|路线|路径))?[，,]?/u;
  const directive = /^(?:牵|拉)着?我(?:的?手)?[，,]?|^(?:带我|领我|咱们|我们)(?:一起)?/u;
  const trip = line.replace(/^(?:那[，,]?)?(?:请)?/u, "");
  const suffix = /[，,](.+)$/u.exec(trip);
  if (suffix) {
    const end = policy.exec(suffix[1]!);
    const start = trip.slice(0, suffix.index);
    if (
      end &&
      end[0] === suffix[1] &&
      directive.test(start) &&
      ascend.test(start.replace(directive, ""))
    )
      return journeyRequest(end[0] + start);
  }
  const first = policy.exec(trip);
  const noLeader = trip.replace(directive, "");
  const second = noLeader !== trip ? policy.exec(noLeader) : null;
  const match = first ?? second;
  if (match) {
    const rest = (first ? trip : noLeader).slice(match[0].length);
    const action = rest.replace(directive, "").replace(/^(?:带我|领我)/u, "");
    if ((second || action !== rest) && ascend.test(action)) {
      const strategy = /^(?:零|不)/u.test(match[1]!)
        ? "none"
        : match[1]!.includes("快")
          ? "fastest"
          : "fewest";
      return { kind: "surface", strategy };
    }
    return;
  }
  const together = /^(?:那[，,]?)?(?:咱们|我们)(?:一起)?|^(?:带我|领我)/u;
  if ((lead !== line || together.test(lead)) && ascend.test(lead.replace(together, "")))
    return { kind: "surface" };
  if (/^(?:(?:牵|拉)着?我(?:的?手)?|牵手)(?:一起)?(?:走路|走走|走一走|散步|走)?$/u.test(line))
    return { kind: "walk" };
  const m =
    /^(?:(?:牵|拉)着?我(?:的?手)?[，,]?|牵手[，,]?)?(?:带我|领我)?(?:从矿洞里?)?(?:去|到)(?:一?个|附近的?|最近的?)?(.+?)$/u.exec(
      line,
    );
  if (!m || !/^(?:带我|领我|牵|拉)/u.test(line)) return;
  switch (m[1]) {
    case "村庄":
    case "村子":
    case "村里":
      return { kind: "village" };
    case "樱花林":
    case "樱花树林":
    case "看樱花":
      return { kind: "cherry" };
    case "水边":
    case "湖边":
    case "河边":
      return { kind: "shore" };
    case "花海":
    case "看花":
      return { kind: "flowers" };
    case "看风景":
    case "好看的地方":
    case "漂亮的地方":
    case "风景好的地方":
    case "好看的位置":
      return { kind: "scenic" };
  }
}

export function cavePolicy(text: string) {
  const trip = journeyRequest(text);
  return trip?.kind === "surface" ? trip.strategy : undefined;
}

export type TerrainCell = { name: string; ground: boolean; clear: boolean; sky: number };
export type Terrain = (p: Vec3) => TerrainCell | undefined;
export type Destination = Pick<Vec3, "x" | "z"> & { y?: number; surfaceOnly?: true };
export type RoadWork = { to: Vec3; dig: CutTarget[]; place?: Vec3 };
export const fill = [
  "cobblestone",
  "cobbled_deepslate",
  "dirt",
  "stone",
  "andesite",
  "granite",
  "diorite",
  "tuff",
  "deepslate",
];
const rock = new Set([
  "stone",
  "andesite",
  "granite",
  "diorite",
  "deepslate",
  "tuff",
  "dirt",
  "grass_block",
  "coarse_dirt",
]);
const air = new Set(["air", "cave_air"]);
const natural = new Set([
  ...rock,
  ...air,
  "short_grass",
  "moss_block",
  "clay",
  "calcite",
  "bedrock",
  "dripstone_block",
  "snow",
  "glow_lichen",
]);
export const up = (p: Vec3, y = 1) => ({ ...p, y: p.y + y });
export const around = (p: Vec3) => [
  { ...p, x: p.x + 1 },
  { ...p, x: p.x - 1 },
  { ...p, z: p.z + 1 },
  { ...p, z: p.z - 1 },
];
export const adjacent = (p: Vec3) => [...around(p), up(p), up(p, -1)];
// Relative entity positions are quantized to 1/4096 block. Only a verified
// solid wall or ceiling can safely disambiguate a near-touching player.
// Keep the original margin below the feet (support) and when placing.
export function clearOfWork(p: Vec3, q: Vec3, solidDig: boolean) {
  const quantum = 1 / 4096;
  const gap = Math.max(Math.abs(q.x - p.x - 0.5), Math.abs(q.z - p.z - 0.5));
  if (gap > 0.8) return true;
  if (!solidDig) return p.y < Math.floor(q.y) - 1;
  return p.y + quantum >= q.y + 2 || (p.y + quantum >= q.y && gap + quantum >= 0.8);
}
// Unknown chunks, flowing fluids, unstable ceilings, ore and manufactured blocks
// all veto a cut. Never infer permission to dismantle a built structure.
export function safeWork(read: Terrain, p: Vec3, kind: "dig" | "place") {
  const cell = read(p);
  if (!cell || !(kind === "dig" ? rock : air).has(cell.name)) return false;
  return adjacent(p).every((q) => {
    const neighbor = read(q);
    return (
      !!neighbor &&
      (natural.has(neighbor.name) || (kind === "place" && fill.includes(neighbor.name)))
    );
  });
}
export function dryStand(read: Terrain, p: Vec3) {
  return !!(read(up(p, -1))?.ground && read(p)?.clear && read(up(p))?.clear);
}
export function surface(read: Terrain, p: Vec3) {
  if (p.y < 45 || (read(up(p))?.sky ?? 0) < 14) return false;
  // Skylight spills horizontally through cave mouths. Require open headroom
  // above the landing as well as daylight before calling it the surface.
  for (let n = 2; n <= 10 && p.y + n <= 319; n++) {
    const b = read(up(p, n));
    if (!b || (!b.clear && !b.name.endsWith("_leaves"))) return false;
  }
  return true;
}
// Direct skylight, not light spilling sideways from the next column.
export function openSurface(read: Terrain, p: Vec3) {
  return read(up(p))?.sky === 15 && dryStand(read, p) && surface(read, p);
}
export function surfaceLanding(read: Terrain, p: Vec3) {
  if (!openSurface(read, p) || !around(p).some((q) => openSurface(read, q))) return false;
  // A cut through a hillside can be open to the sky for most of its length.
  // Follow a continuous run of dry rising steps to its landing, not the first
  // skylit step. A lone ledge alongside an otherwise flat exit is fine.
  for (const next of around(p)) {
    const dx = next.x - p.x,
      dz = next.z - p.z;
    let at = p;
    for (let step = 0; step < 4; step++) {
      const ahead = { x: at.x + dx, y: at.y, z: at.z + dz };
      if (openSurface(read, ahead)) at = ahead;
      else if (openSurface(read, up(ahead))) at = up(ahead);
      else break;
      if (at.y >= p.y + 2) return false;
    }
  }
  return true;
}
const key = (p: Vec3) => [p.x, p.y, p.z].join();
type Step = { p: Vec3; parent?: Step; work?: RoadWork; cost: number; score: number; depth: number };
function route(node: Step) {
  const steps: Step[] = [];
  for (let step: Step | undefined = node; step; step = step.parent) steps.unshift(step);
  const path: Vec3[] = [];
  for (const step of steps) {
    if (step.work) return { path, work: step.work };
    path.push(step.p);
  }
  return { path, work: undefined };
}
// Cave exits often begin in the opposite direction to the destination. Explore
// already-open passages first, without assigning any cost to turning away.
function caveExit(read: Terrain, start: Step, avoid: ReadonlySet<string>, exit: typeof surface) {
  const queue = [start],
    seen = new Set([key(start.p)]);
  let highest = start;
  const weight = (s: Step) => s.p.y + 0.6 * (read(up(s.p))?.sky ?? 0) - s.depth * 0.025;
  for (let i = 0; i < queue.length && i < 1000; i++) {
    const node = queue[i]!;
    if (exit(read, node.p)) return node;
    if (!avoid.has(key(node.p)) && weight(node) > weight(highest)) highest = node;
    if (node.depth >= 48) continue;
    for (const forward of around(node.p)) {
      for (const dy of [1, 0, -1]) {
        const p = up(forward, dy);
        if (seen.has(key(p)) || !dryStand(read, p)) continue;
        if (dy !== 0 && !read(up(dy === 1 ? node.p : p, 2))?.clear) continue;
        seen.add(key(p));
        queue.push({ p, depth: node.depth + 1, parent: node, cost: node.cost + 1, score: 0 });
      }
    }
  }
  if (highest !== start) return highest;
}
// Read-only local A*. Return just the dry prefix and the first construction
// boundary. No speculative edit is ever passed to the walking pathfinder.
export function planJourney(
  source: Terrain,
  from: Vec3,
  goal: Destination,
  mode: JourneyOptions["travel"],
  avoid: ReadonlySet<string> = new Set(),
  purpose?: "timber",
) {
  // Timber trips may need a longer detour around water or a tree line.
  // Never enlarge the search for a route that permits digging or bridging.
  const timber =
    purpose === "timber" && mode === "high" && goal.y !== undefined && !goal.surfaceOnly;
  const cells = new Map<string, TerrainCell | undefined>();
  const read: Terrain = (p) => {
    const id = key(p);
    if (!cells.has(id)) cells.set(id, source(p));
    return cells.get(id);
  };
  if (!dryStand(read, from)) return;
  const exit = goal.surfaceOnly ? surfaceLanding : surface;
  if (goal.surfaceOnly && surfaceLanding(read, from)) {
    // The leader is in daylight but the owner may still be on the last stair.
    // Step out onto known dry ground. Never retrace the cave or cut a new path here.
    const next = around(from).find((p) => !avoid.has(key(p)) && openSurface(read, p));
    if (next) return { path: [from, next], work: undefined };
    return;
  }
  const climbing = goal.y === undefined && !exit(read, from);
  const distance = (p: Vec3) =>
    goal.surfaceOnly ? 0 : Math.abs(p.x - goal.x) + Math.abs(p.z - goal.z);
  const estimate = (p: Vec3) =>
    climbing
      ? exit(read, p)
        ? -100
        : (from.y - p.y) * 2.8 + 0.15 * distance(p) - 0.6 * (read(up(p))?.sky ?? 0)
      : distance(p) + Math.abs(p.y - (goal.y ?? p.y)) * 0.7;
  const start: Step = { p: from, cost: 0, score: estimate(from), depth: 0 };
  if (climbing) {
    const passage = caveExit(read, start, avoid, exit);
    if (passage) return route(passage);
    // A lone skylight above a cliff is not an invitation to dig a new staircase.
    if (goal.surfaceOnly && openSurface(read, from)) return;
  }
  const open = [start],
    best = new Map<string, number>([[key(from), 0]]);
  let closest = start;
  const merit = (s: Step) => estimate(s.p) + s.cost * 0.17;
  for (let count = 0; open.length && count < (timber ? 2200 : 550); count++) {
    let idx = 0;
    for (let i = 1; i < open.length; i++) if (open[i]!.score < open[idx]!.score) idx = i;
    const node = open.splice(idx, 1)[0]!;
    const p = node.p;
    if (best.get(key(p)) !== node.cost) continue;
    if (
      (climbing && exit(read, p)) ||
      (!climbing && distance(p) === 0 && (goal.y === undefined || goal.y === p.y))
    )
      return route(node);
    if (merit(node) < merit(closest)) closest = node;
    if (node.depth >= (timber ? 128 : 22)) continue;
    for (const forward of around(p)) {
      for (const dy of climbing ? [1, 0, -1] : [0, 1, -1]) {
        const to = up(forward, dy),
          id = key(to);
        const base = node.cost + 1 + Math.abs(dy) * 0.25 + (avoid.has(id) ? 6 : 0);
        if ((best.get(id) ?? Infinity) <= base || to.y < -63 || to.y > 318) continue;
        const floor = up(to, -1);
        const ground = read(floor);
        if (!ground) continue;
        const gap = !ground.ground;
        if (gap && (mode === "high" || dy !== 0 || !safeWork(read, floor, "place"))) continue;
        const dig: CutTarget[] = [];
        const clearance =
          dy === 1 ? [up(p, 2), to, up(to)] : dy === -1 ? [up(to, 2), up(to), to] : [up(to), to];
        if (
          !clearance.every((position) => {
            const cell = read(position);
            if (cell?.clear) return true;
            if (!cell || mode === "high" || !safeWork(read, position, "dig")) return false;
            dig.push({ position, blockName: cell.name });
            return true;
          })
        )
          continue;
        if (gap && dig.length) continue;
        const cost = base + (gap ? 5 : 0) + dig.length * (climbing ? 2 : 4);
        if ((best.get(id) ?? Infinity) <= cost) continue;
        best.set(id, cost);
        const work = dig.length || gap ? { to, dig, ...(gap ? { place: floor } : {}) } : undefined;
        open.push({
          p: to,
          cost,
          score: cost + estimate(to) * 1.25,
          depth: node.depth + 1,
          parent: node,
          ...(work ? { work } : {}),
        });
      }
    }
  }
  if (!sameCell(closest.p, from)) return route(closest);
  // A level tunnel may need a few dry steps before the first ascent.
  if (climbing) {
    const upward = open.filter((s) => s.p.y > from.y).sort((a, b) => a.score - b.score)[0];
    if (upward) return route(upward);
  }
}
