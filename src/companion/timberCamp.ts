import { setTimeout as sleep } from "node:timers/promises";
import type { Vec3, WorldSnapshot, GameAction } from "../domain/types.js";
import { loadedHostileWithin } from "../minecraft/mineflayerObservation.js";
import {
  easeSouthReturn,
  type CampPickupStop,
  type CampPostStep,
  type MinecraftPort,
} from "../minecraft/minecraftPort.js";
import { validateBlockPlan } from "../actions/blockPlanValidator.js";
import { horizontal, walkingCell, sameCell, pathCharge } from "../resources/explorationRoute.js";
import { up, dryStand, type Terrain } from "./journeyRoute.js";
import { timberLegs, type TimberRootSurvey } from "./ownerLogging.js";
import { supportFor, reachable, intersects } from "./houseConstruction.js";
import type { ScoutContext } from "./resourceExploration.js";
import type { HouseWoodTools } from "./houseWoodTools.js";

import type { DetourRequest } from "./loggingConsent.js";

type Phase = "raise" | "recover";
const oak = "oak_log",
  axe = "wooden_axe",
  air = "air";
const stock = (w: WorldSnapshot) =>
  w.inventorySummary.reduce((n, s) => n + (s.name === oak ? s.count : 0), 0);
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const center = (p: Vec3) => ({ ...p, x: p.x + 0.5, z: p.z + 0.5 });
// A diagonal may cross either cardinal cell. Check both without adding
// waypoints, travel charges or action permits. Keep the grid limits used by
// the route and sample threats at the physical centre of each crossing.
export function campCornersSafe(
  from: Vec3 | undefined,
  to: Vec3,
  w: WorldSnapshot,
  site: Vec3,
  owner: Vec3,
) {
  if (!from || from.x === to.x || from.z === to.z) return true;
  const spawn = w.worldSpawn;
  if (!spawn || from.y !== to.y) return false;
  const inRange = (p: Vec3) =>
    horizontal(p, site) < 80 && horizontal(p, owner) > 24 && horizontal(p, spawn) > 16;
  return [
    { ...from, x: to.x },
    { ...from, z: to.z },
  ].every((p) => {
    const at = center(p);
    return inRange(p) && inRange(at) && !loadedHostileWithin(w, at, 24);
  });
}
const gap = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
// An item is 0.25 blocks wide. Its centre can be just across a cell
// boundary even while the item's bounding box still rests on the post.
export function overlapsPostTop(side: Vec3, at: Vec3) {
  return (
    Math.abs(at.y - side.y - 1) <= 0.02 &&
    Math.abs(at.x - side.x - 0.5) < 0.625 &&
    Math.abs(at.z - side.z - 0.5) < 0.625
  );
}
// Even a short slide can cross a cell boundary.
function landingDirection(side: Vec3, previous: Vec3, at: Vec3) {
  const dx = Math.floor(at.x) - side.x;
  const dz = Math.floor(at.z) - side.z;
  const located =
    Math.abs(previous.y - side.y) <= 0.02 &&
    Math.abs(at.y - side.y) <= 0.02 &&
    Math.floor(previous.x) === Math.floor(at.x) &&
    Math.floor(previous.z) === Math.floor(at.z) &&
    Math.max(Math.abs(dx), Math.abs(dz)) === 1;
  if (!located) return "";
  return (dx < 0 ? "西" : dx > 0 ? "东" : "") + (dz < 0 ? "北" : dz > 0 ? "南" : "");
}
function landingHint(side: Vec3, previous: Vec3, at: Vec3) {
  const direction = landingDirection(side, previous, at);
  return direction ? "，最后见于柱脚" + direction + "侧相邻格" : "";
}
// For a diagonal landing, approach along one shared edge only. A dry,
// cardinal neighbour must bring the witnessed item within one block.
function pickupApproach(side: Vec3, cell: Vec3, at: Vec3, read: Terrain) {
  if (Math.abs(cell.x - side.x) !== 1 || Math.abs(cell.z - side.z) !== 1) return cell;
  const x = { ...side, x: cell.x };
  const z = { ...side, z: cell.z };
  // Select once, before any path probe. An obstructed near edge need
  // not rule out the other edge. Never try another step after moving.
  const edges = gap(at, center(x)) <= gap(at, center(z)) ? [x, z] : [z, x];
  return edges.find((p) => gap(at, center(p)) <= 1 && dryStand(read, p));
}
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
// The entity page is a snapshot, not permission to place. Keep the per-block
// clearance check, including the bot's actual position, at dispatch.
export function occupiedCampPost(c: Vec3, w: WorldSnapshot, botId?: number, placed = 0) {
  const entities = w.nearbyEntities;
  if (!entities?.length) return;
  const index = layout(c).raise.findIndex(
    (p, i) =>
      i >= placed &&
      entities.some((e) => e.kind !== "item" && e.id !== botId && intersects(p, e.position)),
  );
  return index < 0 ? undefined : index + 1;
}

export function reportCampObstruction(
  ctx: ScoutContext,
  stage: "survey" | "proposal" | "approval" | "arrival" | "placement",
  targetIndex: number,
  placed = 0,
) {
  try {
    ctx.trace?.("camp_obstruction", { stage, targetIndex, placed });
  } catch {
    // A missing diagnostic sink must never change a refusal.
  }
}

// On the first cut the south base occupies the only exit. A north-biased
// landing cannot reach even a log wholly on the far edge of that base
// (1.875 - 1.425 = 0.45). An approach is a preference, never pickup proof.
export function preferSouthEntry(
  c: Vec3,
  feet: Vec3,
  tick: number,
  spare: { travel: number; calls: number; ms: number },
) {
  return (
    tick >= 9200 &&
    tick < 11000 &&
    gap(feet, center(c)) < 0.31 &&
    Math.abs(feet.y - c.y) < 0.03 &&
    feet.z < c.z + 0.45 &&
    layout(c).raise.every((p) => !intersects(p, feet)) &&
    // One optional round trip, three possible clearance corrections,
    // the post-probe check, ten placements (four calls each), and margin.
    spare.travel >= 8 &&
    spare.calls >= 68 &&
    spare.ms >= 30000
  );
}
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
          " 白天拆回本次10根掩体原木：拆前视站位在中心格内向南侧柱脚靠一步，不离开这一格，先开南口，核实每根掉落并收回，不动地形";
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
function free(read: Terrain, c: Vec3, flankLight?: Map<Vec3, number>) {
  const bases = layout(c).bases;
  for (const p of [c, ...bases, { ...c, z: c.z + 2 }]) {
    const floor = read(up(p, -1));
    if (!floor?.ground || !supported.has(floor.name) || !dryStand(read, p) || read(p)?.sky !== 15)
      return false;
    for (let dy = 0; dy <= 4; dy++) if (read(up(p, dy))?.name !== air) return false;
  }
  let bright = 0;
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++)
      for (let y = -1; y <= 1; y++) {
        const cell = read({ x: c.x + x, y: c.y + y, z: c.z + z });
        if (!cell || cell.name.endsWith("_leaves") || cell.name.endsWith("_log")) return false;
        // The eight columns beside the two-step exits fall between shade samples.
        // Reuse the existing head checks, without extending the survey.
        if (flankLight && y === 1 && Math.abs(x * z) === 2 && cell.clear && cell.sky === 15)
          bright++;
      }
  flankLight?.set(c, bright);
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
// A watch lasts for one sealed recovery request. Keep entity identity in this
// closure only. Bands include off-page observations, motion never infers that
// two different entities (or two anonymous sightings) are the same.
export function campWatch(ctx: ScoutContext, c: Vec3) {
  const origin = center(c);
  let previous = new Map<number, number>();
  let closing = new Set<number>();
  let lastSwing = -1;
  return (
    w: WorldSnapshot,
    watchPhase: "survey" | "probe" | "consent" | "swing" | "halt",
    standing: number,
  ) => {
    if (watchPhase === "swing" && lastSwing === standing) return;
    if (watchPhase === "swing") lastSwing = standing;
    const band = (at: Vec3) =>
      loadedHostileWithin(w, at, 24)
        ? "inner"
        : loadedHostileWithin(w, at, 32)
          ? "near"
          : loadedHostileWithin(w, at, 40)
            ? "far"
            : "unseen";
    const botBand = band(w.botPosition),
      campBand = band(origin);
    const current = new Map<number, number>();
    const approaching = new Set<number>();
    let persistent = false,
      movingCloser = false,
      receding = false,
      comparable = false;
    for (const entity of w.nearbyHostiles) {
      const distance = gap(origin, entity.position);
      if (distance > 40) continue;
      current.set(entity.entityId, distance);
      const before = previous.get(entity.entityId);
      if (before === undefined) continue;
      comparable = true;
      if (before - distance >= 0.5) movingCloser = true;
      if (before - distance >= 0.5 && distance <= 32) {
        approaching.add(entity.entityId);
        if (closing.has(entity.entityId)) persistent = true;
      }
      if (distance - before >= 0.5) receding = true;
    }
    previous = current;
    closing = approaching;
    const motion = movingCloser
      ? "closing"
      : receding
        ? "receding"
        : comparable
          ? "steady"
          : "unknown";
    try {
      // Describe the loaded client snapshot only. Never infer server clearance.
      const owner = w.ownerPosition;
      const ownerBand =
        watchPhase !== "swing" && watchPhase !== "halt"
          ? undefined
          : !owner
            ? "missing"
            : loadedHostileWithin(w, owner, 18)
              ? "inner"
              : loadedHostileWithin(w, owner, 20)
                ? "margin"
                : "unseen";
      ctx.trace?.("camp_watch", {
        watchPhase,
        botBand,
        campBand,
        motion,
        standing,
        ...(ownerBand ? { ownerBand } : {}),
      });
    } catch {
      // An optional log sink cannot change a safety decision.
    }
    return {
      near: campBand === "near" || botBand === "near",
      closing: closing.size > 0,
      persistent,
    };
  };
}
const morningEnd = 6500;
// At 20 TPS a wooden axe, pickup delay and the independent collection
// witness can consume over 60 ticks. Include a final observation, a clock
// update and time to report. This is an admission check, never a deadline
// extension. Re-evaluate after consent and before every actual dispatch.
export function recoveryFits(time: number, blocks: number, pickup: boolean, asking = false) {
  return (
    Number.isFinite(time) &&
    time >= 600 &&
    Number.isInteger(blocks) &&
    blocks >= 0 &&
    blocks <= 10 &&
    morningEnd - time > 64 * blocks + (pickup ? 100 : 0) + 60 + (asking ? 40 : 0)
  );
}
const eligible = (w: WorldSnapshot, phase: Phase) =>
  !!(
    w.worldSpawn &&
    w.weather === "clear" &&
    (phase === "raise"
      ? w.timeOfDay >= 9200 && w.timeOfDay < 11600
      : w.timeOfDay >= 600 && w.timeOfDay < morningEnd) &&
    !campThreat(w)
  );
// A bright sample two blocks above a clearing can be above the canopy of
// a lower bank. Check down to four blocks below the candidate foot level.
// Absent cells include water and unloaded terrain. Never credit those,
// leaf tops or a blocked upper sample as an exposed place to stand.
function openColumn(read: Terrain, sample: Vec3) {
  const top = read(sample);
  if (!top?.clear || top.sky !== 15) return false;
  let feet = top;
  let head: ReturnType<Terrain>;
  for (let i = 1; i <= 7; i++) {
    const next = read(up(sample, -i));
    if (!next) return false;
    if (next.ground) {
      head ??= read(up(sample));
      return supported.has(next.name) && feet.clear && !!head?.clear && head.sky === 15;
    }
    if (!next.clear) return false;
    head = feet;
    feet = next;
  }
  return false;
}

// The same candidate objects are handed to HouseNight. Do not retain a
// terrain reader, a route, or any coordinates in the diagnostic values.
const surveySignals = new WeakMap<Vec3, Record<string, number | string>>();

export function campSurveyFields(candidates: readonly Vec3[], selected: Vec3) {
  const fields: Record<string, number | string> = {};
  const rank = candidates.indexOf(selected);
  if (rank < 0 || !surveySignals.has(selected)) return fields;
  let alternatives = 0;
  for (const [i, c] of candidates.entries()) {
    const signals = surveySignals.get(c);
    if (!signals || (i !== rank && alternatives >= 2)) continue;
    const prefix = i === rank ? "pick" : ++alternatives === 1 ? "altA" : "altB";
    fields[prefix + "Rank"] = i + 1;
    for (const [name, value] of Object.entries(signals)) fields[prefix + name] = value;
    if (i !== rank) {
      fields[prefix + "Dx"] = c.x - selected.x;
      fields[prefix + "Dy"] = c.y - selected.y;
      fields[prefix + "Dz"] = c.z - selected.z;
    }
  }
  return fields;
}

// Daylight alone will not clear skeletons under dense canopy. Prefer dry
// clearings with several open approaches. This score only orders sites that
// already passed the structural and threat checks. It cannot authorize a route.
function rankClearings(
  read: Terrain,
  candidates: Vec3[],
  from: Vec3,
  visited: readonly Vec3[],
  flankLight?: ReadonlyMap<Vec3, number>,
) {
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
        if (!openColumn(cell, { x: c.x + x, y: c.y + 2, z: c.z + z }))
          shade += d2 <= 64 ? 4 : d2 <= 256 ? 2 : 1;
      }
    // Adjacent cells are occupied by the four pillars. Count dry ways out
    // beyond them, including the south side which is opened first at dawn.
    let exits = 0;
    let levelSides = 0;
    let exitMask = 0;
    let levelMask = 0;
    for (const v of [
      { x: 1, z: 0, bit: 1 },
      { x: -1, z: 0, bit: 2 },
      { x: 0, z: 1, bit: 8 },
      { x: 0, z: -1, bit: 4 },
    ]) {
      const open = [2, 3, 4].every((k) => {
        const q = { x: c.x + k * v.x, y: c.y, z: c.z + k * v.z };
        return dryStand(cell, q) && cell(up(q))?.sky === 15;
      });
      if (open) {
        exits += v.z === 1 ? 2 : 1;
        exitMask |= v.bit;
      }
      // A bright bank can be a block too low for a witnessed drop. Check
      // the landing and a connected two-cell approach at the original Y.
      // This is only a tie-breaker for the evening survey, not a path probe.
      if (flankLight) {
        const level = (out: number, lateral: number) =>
          dryStand(cell, {
            x: c.x + out * v.x - lateral * v.z,
            y: c.y,
            z: c.z + out * v.z + lateral * v.x,
          });
        if (level(2, 0) && [-1, 1].some((k) => level(1, k) && level(2, k))) {
          levelSides++;
          levelMask |= v.bit;
        }
      }
    }
    const distance = gap(c, from) + Math.min(8, ...visited.slice(-24).map((v) => gap(v, c)));
    return {
      c,
      shade,
      exits,
      exitMask,
      levelSides,
      levelMask,
      distance,
      score: shade + 20 * (5 - exits) + distance,
    };
  };
  const ranked = candidates.map(score).sort((a, b) => a.score - b.score);
  if (flankLight) {
    // Cache each bank by direction for both the survey tie and the canopy comparison.
    // The required south exit must remain clear, and a bank is not proof of pickup.
    const full = (p: Vec3) => {
      const block = cell(p);
      return block?.ground && supported.has(block.name);
    };
    const bank = (p: Vec3) => full(p) && full(up(p)) && openColumn(cell, up(p, 2));
    const banks = new Map<Vec3, number>();
    const bankMask = (c: Vec3) => {
      const cached = banks.get(c);
      if (cached !== undefined) return cached;
      const mask = [
        { ...c, x: c.x + 2 },
        { ...c, x: c.x - 2 },
        { ...c, z: c.z - 2 },
      ].reduce((bits, p, i) => (bank(p) ? bits | (1 << i) : bits), 0);
      banks.set(c, mask);
      return mask;
    };
    const backstops = (c: Vec3) => {
      const mask = bankMask(c);
      return (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1);
    };
    // Preserve the original positions of every (shade, exits) class.
    // Only reorder its own entries, keeping the shorter walk on a tie.
    const groups = new Map<string, number[]>();
    ranked.forEach(({ shade, exits }, i) => {
      const id = shade + "," + exits;
      const bucket = groups.get(id);
      if (bucket) bucket.push(i);
      else groups.set(id, [i]);
    });
    for (const slots of groups.values()) {
      if (slots.length < 2) continue;
      const preferred = slots
        .map((i) => ranked[i]!)
        .sort((a, b) => {
          // Preserve the stable distance order unless all previous criteria tie.
          if (a.levelSides !== b.levelSides) return b.levelSides - a.levelSides;
          if (a.distance !== b.distance) return a.distance - b.distance;
          const light = (flankLight.get(b.c) ?? 0) - (flankLight.get(a.c) ?? 0);
          return light || backstops(b.c) - backstops(a.c);
        });
      slots.forEach((slot, i) => {
        ranked[slot] = preferred[i]!;
      });
    }
    // Compare the same eight evening sites. Falling items from nearby leaves can
    // reach the player even after the camp is sealed. The coarse light grid misses
    // e.g. (+2,+2,+1). free() already cleared the cross and the south exit to +4.
    const top = ranked.slice(0, 8);
    let crowns: ReadonlyMap<Vec3, string> | undefined;
    const wingMasks = new Map<Vec3, number>();
    const crown = (c: Vec3) => {
      let unknown = false;
      for (let x = -2; x <= 2; x++)
        for (let z = -2; z <= 2; z++) {
          if (Math.abs(x) + Math.abs(z) <= 1 || (x === 0 && z === 2)) continue;
          for (let y = 2; y <= 4; y++) {
            const b = cell({ x: c.x + x, y: c.y + y, z: c.z + z });
            if (b?.name.endsWith("_leaves")) return "leaves";
            if (!b) unknown = true;
          }
        }
      return unknown ? "unknown" : "clear";
    };
    if (top.length > 1) {
      const risks = new Map(top.map(({ c }) => [c, crown(c)] as const));
      crowns = risks;
      // Only move a fully surveyed site past an exposed neighbour. Preserve
      // each usable bank direction and limit the extra direct walk to two cells.
      for (let i = 1; i < top.length; i++) {
        const next = top[i]!;
        if (risks.get(next.c) !== "clear") continue;
        for (let j = i; j > 0; j--) {
          const prev = top[j - 1]!;
          if (
            risks.get(prev.c) !== "leaves" ||
            next.shade > prev.shade ||
            next.exits < prev.exits ||
            next.levelSides < prev.levelSides ||
            (flankLight.get(next.c) ?? 0) < (flankLight.get(prev.c) ?? 0) ||
            gap(next.c, from) > gap(prev.c, from) + 2 ||
            next.distance > prev.distance + 2 ||
            (bankMask(prev.c) & ~bankMask(next.c)) !== 0
          )
            break;
          top[j] = prev;
          top[j - 1] = next;
        }
      }
      // An upper drop can cross the outer plane one cell off axis. Compare
      // contiguous extensions only on exact ties after the canopy pass.
      // A wall can limit drift, but never establishes pickup or a safe path.
      const wings = (c: Vec3) => {
        const mask = bankMask(c);
        let bits = 0;
        for (const k of [-1, 1]) {
          bits <<= 3;
          if (mask & 1 && bank({ ...c, x: c.x + 2, z: c.z + k })) bits |= 1;
          if (mask & 2 && bank({ ...c, x: c.x - 2, z: c.z + k })) bits |= 2;
          if (mask & 4 && bank({ ...c, x: c.x + k, z: c.z - 2 })) bits |= 4;
        }
        wingMasks.set(c, bits);
        return bits;
      };
      for (let i = 1; i < top.length; i++) {
        const next = top[i]!;
        if (risks.get(next.c) !== "clear" || !bankMask(next.c)) continue;
        for (let j = i; j > 0; j--) {
          const prev = top[j - 1]!;
          if (
            risks.get(prev.c) !== "clear" ||
            next.shade !== prev.shade ||
            next.exitMask !== prev.exitMask ||
            next.levelMask !== prev.levelMask ||
            next.distance !== prev.distance ||
            gap(next.c, from) !== gap(prev.c, from) ||
            flankLight.get(next.c) !== flankLight.get(prev.c) ||
            bankMask(next.c) !== bankMask(prev.c)
          )
            break;
          const before = wings(prev.c);
          const after = wings(next.c);
          if (before === after || (before & ~after) !== 0) break;
          top[j] = prev;
          top[j - 1] = next;
        }
      }
    }
    // Read caches only. A missing bank, wing or crown is unevaluated, not zero.
    for (const { c, shade, exits, exitMask, levelMask, distance } of top) {
      const signals: Record<string, number | string> = {
        Shade: shade,
        Exits: exits,
        ExitMask: exitMask,
        LevelMask: levelMask,
        DistanceMilli: Math.round(distance * 1000),
      };
      const light = flankLight.get(c);
      const risk = crowns?.get(c);
      const mask = banks.get(c);
      const wings = wingMasks.get(c);
      if (light !== undefined) signals.Flank = light;
      if (risk !== undefined) signals.Crown = risk;
      if (mask !== undefined) signals.BankMask = mask;
      if (wings !== undefined) signals.WingMask = wings;
      surveySignals.set(c, signals);
    }
    return top.map(({ c }) => c);
  }
  return ranked.slice(0, 8).map(({ c }) => c);
}

export function chooseTimberCamp(
  mc: MinecraftPort,
  w: WorldSnapshot,
  site: Vec3,
  visited: readonly Vec3[],
  onOccupied?: (index: number) => void,
) {
  return eligible(w, "raise") ? clearings(mc, w, site, visited, true, onOccupied) : [];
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
      samples.set(id, openColumn(read, p));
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
        if (exposed(head)) open += 2;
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
  survey?: TimberRootSurvey,
) {
  if (
    roots.length < 2 ||
    w.timeOfDay < 6000 ||
    w.timeOfDay >= 10400 ||
    w.weather !== "clear" ||
    campThreat(w)
  )
    return;
  const limit = Math.min(14, gap(center(roots[0]!), w.botPosition) + 4);
  const nearby = roots.filter((p) => gap(center(p), w.botPosition) <= limit);
  if (survey) survey.nearRoots = nearby.length;
  if (nearby.length < 2 || !mc.journeyCell) return;
  if (w.timeOfDay < 8000) {
    if (survey) survey.treeStage = "approach";
    return openApproach(mc, w, nearby);
  }
  // Compare screened trees before the first possible survey (9200) as
  // well as when that survey is deferred. Only return an existing root.
  // Never carry a site, route or approval forward.
  const preferred = rootWithOpenGround(mc, w, site, nearby);
  if (preferred) {
    if (survey) {
      survey.treeStage = "pads";
      survey.padRoots = preferred.count;
      survey.areaRank = roots.indexOf(preferred.area) + 1;
      survey.lightScore = preferred.light;
    }
    return preferred.root;
  }
  if (survey) survey.treeStage = "fallback";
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

function campGround(
  read: Terrain,
  w: WorldSnapshot,
  site: Vec3,
  c: Vec3,
  flankLight?: Map<Vec3, number>,
) {
  return !!(
    w.ownerPosition &&
    w.worldSpawn &&
    horizontal(c, w.ownerPosition) >= 26 &&
    horizontal(c, w.worldSpawn) >= 20 &&
    horizontal(c, site) <= 77 &&
    !(c.x >= site.x - 3 && c.x <= site.x + 17 && c.z >= site.z - 3 && c.z <= site.z + 18) &&
    !loadedHostileWithin(w, center(c), 27) &&
    free(read, c, flankLight)
  );
}

// Compare the surroundings of a suitable pad, not the sky above the
// trunk. Three rings inside the 24-block threat zone, eight directions
// each. As in the full survey, unknown columns earn no daylight credit.
// At most 12 * 24 * 9 extra terrain reads, only for competing roots.
function approachLight(read: Terrain, pad: Vec3) {
  let light = 0;
  for (const [radius, diagonal, weight] of [
    [8, 5, 4],
    [16, 11, 2],
    [24, 16, 1],
  ] as const) {
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1]) {
        if (!dx && !dz) continue;
        const step = dx && dz ? diagonal : radius;
        const p = { x: pad.x + dx * step, y: pad.y + 2, z: pad.z + dz * step };
        if (openColumn(read, p)) light += weight;
      }
  }
  return light;
}

// Bounded read-only sampling of already loaded terrain. A nearby clearing
// is only a preference: the actual survey still starts at the bot's feet,
// within ten blocks, with a fresh path probe and all normal safeguards.
function rootWithOpenGround(
  mc: MinecraftPort,
  w: WorldSnapshot,
  site: Vec3 & { width: number; depth: number },
  roots: readonly Vec3[],
) {
  if (stock(w) < 10 || !mc.journeyCell || !w.ownerPosition || !w.worldSpawn) return;
  const read = mc.journeyCell.bind(mc);
  const checked = new Map<string, number>();
  const flankLight = new Map<Vec3, number>();
  const options: { root: Vec3; pad: Vec3; score: number }[] = [];
  for (const root of roots.slice(0, 12)) {
    let score = 0;
    let pad: Vec3 | undefined;
    let bright = -1;
    let nearest = Infinity;
    for (const offset of [3, 5, 7])
      for (const dx of [-offset, 0, offset])
        for (const dz of [-offset, 0, offset]) {
          const distance = Math.hypot(dx, dz);
          if (!distance || distance > 8) continue;
          for (const dy of [0, 1, -1, 2, -2]) {
            const c = { x: root.x + dx, y: root.y + dy, z: root.z + dz };
            const id = key(c);
            if (!checked.has(id)) {
              const outside =
                c.x < site.x - 3 ||
                c.x > site.x + site.width + 2 ||
                c.z < site.z - 3 ||
                c.z > site.z + site.depth + 2;
              const suitable = outside && campGround(read, w, site, c, flankLight);
              checked.set(id, suitable ? (flankLight.get(c) ?? 0) : -1);
            }
            const sides = checked.get(id)!;
            if (sides < 0) continue;
            // Reuse the eight flank readings already taken by free().
            // On a tie, sample the nearest pad to this root.
            if (sides > bright || (sides === bright && distance < nearest)) {
              pad = c;
              bright = sides;
              nearest = distance;
            }
            score += distance <= 5 ? 2 : 1;
            break;
          }
        }
    if (pad) options.push({ root, pad, score });
  }
  if (!options.length) return;
  const area = options.reduce((a, b) => (b.score > a.score ? b : a)).root;
  const count = options.length;
  if (count === 1) return { root: area, area, count, light: 0 };
  // Prefer a supported ring only when both camp criteria tie. This
  // cannot predict drop velocity and grants no permission to move.
  function levelRing(root: Vec3) {
    for (const dx of [-1, 0, 1])
      for (const dz of [-1, 0, 1]) {
        if (!dx && !dz) continue;
        const floor = read({ x: root.x + dx, y: root.y - 1, z: root.z + dz });
        if (!floor?.ground || !supported.has(floor.name)) return false;
      }
    return true;
  }
  const ranked = options
    .map(({ root, pad, score }) => ({ root, score, light: approachLight(read, pad) }))
    .sort((a, b) => b.light - a.light || b.score - a.score);
  const first = ranked[0]!;
  const tied = ranked.filter((c) => c.light === first.light && c.score === first.score);
  const best = tied.length > 1 ? (tied.find((c) => levelRing(c.root)) ?? first) : first;
  return { root: best.root, area, count, light: best.light };
}

function clearings(
  mc: MinecraftPort,
  w: WorldSnapshot,
  site: Vec3,
  visited: readonly Vec3[],
  surveying = false,
  onOccupied?: (index: number) => void,
) {
  if (stock(w) < 10 || !mc.journeyCell || !w.worldSpawn || !w.ownerPosition) return [];
  const from = walkingCell(mc, w.botPosition),
    read: Terrain = (p) => mc.journeyCell?.(p);
  const candidates: Vec3[] = [];
  const flankLight = surveying ? new Map<Vec3, number>() : undefined;
  const botId = surveying ? mc.currentBotEntityId?.() : undefined;
  for (let dx = -10; dx <= 10; dx++)
    for (let dz = -10; dz <= 10; dz++)
      for (const dy of [0, 1, -1, 2, -2]) {
        const c = { x: from.x + dx, y: from.y + dy, z: from.z + dz };
        if (horizontal(c, from) > 10 || !campGround(read, w, site, c, flankLight)) continue;
        if (surveying) {
          const occupied = occupiedCampPost(c, w, botId);
          if (occupied) {
            onOccupied?.(occupied);
            continue;
          }
        }
        candidates.push(c);
      }
  return rankClearings(read, candidates, from, visited, flankLight);
}

type Watch = ReturnType<NonNullable<MinecraftPort["watchLogDrop"]>>;
type Loose = { watch: Watch; id: number; side: Vec3; at: Vec3; source: Vec3 };

type ColumnDrop = { witness: Watch; id: number; position: Vec3 };

// A log can be picked up between probes, or while preparing a move. Count
// only a receipt from the same watcher that identified the original drop.
function columnAccountedFor(
  expected: ColumnDrop[],
  pending: ColumnDrop[],
  missing: number,
  seen: Set<number>,
): boolean {
  if (!expected.length || pending.length !== missing || pending.length > expected.length)
    return false;
  const ids = new Set<number>();
  const live = new Map(pending.map((d) => [d.witness, d.id]));
  if (live.size !== pending.length) return false;
  for (const { witness, id } of expected) {
    if (!Number.isSafeInteger(id) || seen.has(id) || ids.has(id)) return false;
    ids.add(id);
    if (live.has(witness)) {
      if (live.get(witness) !== id) return false;
      live.delete(witness);
    } else if (witness.collectedId?.() !== id || !witness.collected(id)) return false;
  }
  return live.size === 0;
}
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
    // Set at the grant boundary, never inferred from a clear path.
    private readonly pickupScope: "cleared-column" | "surveyed-route",
  ) {}
  // A proposal can be discarded before dispatch. run() still verifies both
  // conditions independently once execution begins.
  raiseIssue(mc: MinecraftPort, w: WorldSnapshot) {
    if (!(stock(w) >= 10)) return "背包里未能确认有 10 根原木";
    if (!free((p) => mc.journeyCell?.(p), this.c)) return "无法确认原定空地仍适合搭掩体";
    return undefined;
  }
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
  async run(
    ctx: ScoutContext,
    phase: Phase,
    site: Vec3,
    watch?: ReturnType<typeof campWatch>,
    askDetour?: DetourRequest,
  ) {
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
    const expired = new Error("已超出掩体回收时段");
    const insufficient = new Error("剩余时间不足以完成拆除和拾取核对");
    let late: WorldSnapshot | undefined;
    const checkScene = (w: WorldSnapshot) => {
      if (!raising && !(w.timeOfDay >= 600 && w.timeOfDay < morningEnd)) {
        late = w;
        throw expired;
      }
      guard(w.weather === "clear", "天气变化，掩体操作要求晴天");
      const threat = campThreat(w);
      if (
        !raising &&
        w.ownerPosition &&
        w.health === 20 &&
        (threat || loadedHostileWithin(w, center(c), 24))
      ) {
        watch?.(w, "halt", this.installed.size);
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
    const observe = async () => {
      charge("get_state");
      return checkScene(await mc.snapshot(ownerUsername));
    };
    const checkRemainingPosts = (w: WorldSnapshot) => {
      const placed = this.installed.size;
      const index = occupiedCampPost(c, w, mc.currentBotEntityId?.(), placed);
      if (!index) return;
      reportCampObstruction(ctx, placed ? "placement" : "arrival", index, placed);
      this.interruption =
        "第 " + index + " 格的安全间距被其他实体占用，已放置 " + placed + " 根原木";
      throw Error(this.interruption);
    };
    const execute = async (
      w: WorldSnapshot,
      a: CampAction,
      pre: (current: WorldSnapshot) => boolean,
      corridor?: Vec3[],
      campPickupStop?: CampPickupStop,
      campEntrySafe?: () => boolean,
      campPostStep?: CampPostStep,
    ) => {
      const travel = campPostStep ? 1 : corridor ? pathCharge(corridor) : 0;
      const estimatedTravelDistance = budget.unconfirmedTravel() + travel;
      guard(
        ok() && intact() && pre(w) && estimatedTravelDistance <= 24,
        "掩体、站位或路线发生变化",
      );
      let refusal: Error | undefined;
      let revoked: string | undefined;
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
          ...(!raising && a.kind === "dig_block"
            ? {
                campSwingSafe: () => {
                  // Never reuse checkScene here. A dispatched swing can race the
                  // server and cannot be treated as an untouched checkpoint.
                  if (revoked) return false;
                  try {
                    const current = mc.campSafetySnapshot?.(ownerUsername);
                    if (!current) revoked = "无法实时核实掩体周围环境";
                    else {
                      const danger = campThreat(current);
                      if (danger) revoked = danger;
                      else if (loadedHostileWithin(current, center(c), 24))
                        revoked = "掩体周围 24 格内有敌对生物";
                      else if (current.weather !== "clear") revoked = "天气变化，拆除需要晴天";
                      else if (!(current.timeOfDay >= 600 && current.timeOfDay < morningEnd))
                        revoked = "已超出掩体回收时段";
                      else if (
                        !eligible(current, "recover") ||
                        !sameCell(current.worldSpawn!, w.worldSpawn!) ||
                        !(
                          horizontal(c, current.worldSpawn!) > 18 &&
                          horizontal(c, current.ownerPosition!) > 24
                        )
                      )
                        revoked = "出生点或你和掩体之间的安全距离发生了变化";
                      if (revoked) watch?.(current, "halt", this.installed.size);
                    }
                  } catch {
                    revoked ??= "无法实时核实掩体周围环境";
                  }
                  return !revoked;
                },
              }
            : {}),
          roadStillSafe: () => {
            try {
              guard(ok() && mc.campSafetySnapshot, "无法实时复核掩体周围环境");
              const current = checkScene(mc.campSafetySnapshot(ownerUsername));
              if (a.kind === "dig_block") watch?.(current, "swing", this.installed.size);
              if (
                !raising &&
                !recoveryFits(current.timeOfDay, this.installed.size, a.kind === "move_to")
              )
                throw insufficient;
              return intact() && sameCell(current.worldSpawn!, w.worldSpawn!) && pre(current);
            } catch (err) {
              refusal = err instanceof Error ? err : new Error("无法实时复核掩体周围环境");
              return false;
            }
          },
          ...(corridor ? { corridor } : {}),
          ...(campPickupStop ? { campPickupStop } : {}),
          ...(campEntrySafe ? { campEntrySafe } : {}),
          ...(campPostStep ? { campPostStep } : {}),
        },
      );
      if (refusal) {
        // A rejected swing has no corresponding block change or drop.
        if (a.kind === "dig_block") watches.pop()?.dispose();
        throw refusal;
      }
      if (!raising && a.kind === "dig_block" && result.status === "cancelled") {
        this.interruption =
          (revoked ? revoked + "。" : "") + "已请求停止拆除，最后一刀是否生效和掉落物尚未核实";
        throw Error(this.interruption);
      }
      guard(
        result.status === "completed" && ok(),
        "掩体动作未确认：" + a.kind + " " + result.status,
      );
    };
    let adjustmentPending = false;
    const traceStop = (adjustment: "eligible" | "applied" | "collected" | "unconfirmed") => {
      try {
        ctx.trace?.("camp_pickup", { adjustment });
      } catch {
        // A diagnostic cannot change the control state or prove collection.
      }
    };
    const ownerSafe = () => mc.followPositions?.(ownerUsername);
    const seen = this.recovered;
    const watches: Watch[] = [];
    const sources = new Map<Watch, Vec3>();
    // A playerCollect packet can arrive between the post-cut snapshot
    // and the next loop iteration. Never infer the entity from stock.
    const upperDrops = new WeakMap<Watch, { id: number; position: Vec3 }>();
    // A single sortie consumes the column exit for this loose item, even
    // if a threat is first observed on the step back into the centre.
    const attempted = new Set<Watch>();
    // Keep at most one column's drop listeners alive. Retain the identities
    // of verified pickups, never an unverified inventory count.
    const finishColumn = () => {
      for (const witness of watches) {
        const id = witness.collectedId?.();
        const upper = upperDrops.get(witness);
        guard(
          id !== undefined &&
            witness.collected(id) &&
            !seen.has(id) &&
            (!upper || (upper.id === id && !witness.liveDrop?.())),
          "没有独立核实所有掩体原木的真实拾取",
        );
        seen.add(id);
      }
      for (const witness of watches) witness.dispose();
      watches.length = 0;
    };
    try {
      this.interruption = undefined;
      guard(
        mc.probeDryPath &&
          mc.followPositions &&
          mc.woodenAxeUses &&
          mc.watchLogDrop &&
          mc.canSeeTarget,
        "缺少探路、工具或掉落证明",
      );
      let w = await observe();
      const move = async (
        path: Vec3[],
        permitted: (snapshot: WorldSnapshot) => boolean = () => true,
        atPost?: (snapshot: WorldSnapshot) => Vec3 | undefined,
        southReturn = false,
      ) => {
        const from = path[0]!,
          to = path.at(-1)!;
        const safeAt = (current: WorldSnapshot, feet: Vec3) => {
          const pair = ownerSafe();
          return !!(
            pair &&
            sameCell(walkingCell(mc, pair.bot), feet) &&
            path.every(
              (p, i) =>
                campCornersSafe(path[i - 1], p, current, site, pair.owner) &&
                dryStand(read, p) &&
                horizontal(p, site) < 80 &&
                horizontal(p, pair.owner) > 24 &&
                horizontal(p, current.worldSpawn!) > 16 &&
                !loadedHostileWithin(current, center(p), 24),
            )
          );
        };
        const pre = (current: WorldSnapshot) => permitted(current) && safeAt(current, from);
        guard(pre(w), "过夜路线不是空旷干路");
        // This is the original settling window, shared with the in-cell stop.
        // pre() intentionally applies to the departure cell only.
        const spawn = w.worldSpawn!;
        let until: number | undefined;
        let active = true;
        const stop: CampPickupStop | undefined = atPost
          ? {
              begin: () => {
                guard(active && ok(), "掩体回收授权已失效");
                if (until === undefined) {
                  until = performance.now() + 245;
                  traceStop("eligible");
                }
                const b = tasks.budgetSnapshot();
                guard(b.active && b.startedAt !== null, "掩体回收额度已失效");
                return Math.min(
                  until,
                  performance.now() + (b.startedAt + b.limits.maxDurationMs - Date.now()),
                );
              },
              sample: () => {
                guard(active && ok() && mc.campSafetySnapshot, "无法复核回收落脚点");
                const current = checkScene(mc.campSafetySnapshot(ownerUsername));
                guard(
                  intact() &&
                    safeAt(current, to) &&
                    sameCell(current.worldSpawn!, spawn) &&
                    sameCell(walkingCell(mc, current.botPosition), to) &&
                    Math.abs(current.botPosition.y - to.y) < 0.03 &&
                    recoveryFits(current.timeOfDay, this.installed.size, true),
                  "掩体回收落脚点或时段发生变化",
                );
                return atPost(current);
              },
              applied: () => {
                if (active && !adjustmentPending) {
                  adjustmentPending = true;
                  traceStop("applied");
                }
              },
            }
          : undefined;
        // Only the already approved return from the south. No extra
        // movement, no change to the pickup path or the placement checks.
        const entry =
          southReturn &&
          raising &&
          !stop &&
          mc.campSafetySnapshot &&
          easeSouthReturn(c, w.botPosition)
            ? () => {
                if (!active || !ok() || !intact() || this.installed.size !== 0) return false;
                const current = checkScene(mc.campSafetySnapshot!(ownerUsername));
                const feet = walkingCell(mc, current.botPosition);
                return (
                  (sameCell(feet, from) || sameCell(feet, to)) &&
                  safeAt(current, feet) &&
                  sameCell(current.worldSpawn!, spawn) &&
                  permitted(current) &&
                  stock(current) >= 10
                );
              }
            : undefined;
        try {
          await execute(w, { kind: "move_to", position: to }, pre, path, stop, entry);
        } finally {
          active = false;
        }
        const settle = until === undefined ? 245 : until - performance.now();
        if (settle > 0) await sleep(settle, undefined, { signal });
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
        const path = await mc.probeDryPath(from, c, signal, "camp");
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
        const south = plan.bases.at(-1)!;
        const approachClear = (s: WorldSnapshot) =>
          !!(
            s.ownerPosition &&
            s.worldSpawn &&
            s.nearbyEntities &&
            horizontal(south, site) < 80 &&
            horizontal(south, s.ownerPosition) > 24 &&
            horizontal(south, s.worldSpawn) > 16 &&
            !loadedHostileWithin(s, center(south), 24) &&
            !s.nearbyEntities.some(
              (e) =>
                e.id !== mc.currentBotEntityId?.() &&
                (e.kind === "player" || e.kind === "item") &&
                [c, south].some(
                  (p) =>
                    horizontal(center(p), e.position) < 2 && Math.abs(e.position.y - p.y) < 2.5,
                ),
            )
          );
        const preferEntry = () => {
          const b = tasks.budgetSnapshot();
          return (
            b.active &&
            b.startedAt !== null &&
            b.limits.maxBlockChanges - b.blockChanges >= 10 &&
            preferSouthEntry(c, w.botPosition, w.timeOfDay, {
              travel: Math.min(24, b.limits.maxHorizontalTravel) - b.horizontalTravel,
              calls: b.limits.maxToolCalls - b.toolCalls,
              ms: b.startedAt + b.limits.maxDurationMs - Date.now(),
            }) &&
            approachClear(w) &&
            free(read, c) &&
            stock(w) >= 10
          );
        };
        for (const side of plan.bases.slice().reverse()) {
          if (ready()) {
            if (side !== south || !preferEntry()) break;
            const direct = async (a: Vec3, b: Vec3) => {
              charge("inspect_block");
              const probe = await mc.probeDryPath!(a, b, signal);
              return (
                typeof probe !== "string" &&
                probe.length === 2 &&
                sameCell(probe[0]!, a) &&
                sameCell(probe[1]!, b)
              );
            };
            const clear = (await direct(c, south)) && (await direct(south, c));
            w = await observe();
            guard(intact() && ready() && ok(), "探路后掩体站位或空地发生变化");
            if (!clear || !preferEntry()) break;
            const before = { ...w.botPosition };
            await move([c, south], approachClear);
            await move([south, c], approachClear, undefined, true);
            this.note({
              event: "recenter",
              reason: "south-entry",
              side,
              before,
              position: w.botPosition,
              ready: ready(),
              travel: tasks.budgetSnapshot().horizontalTravel,
              calls: tasks.budgetSnapshot().toolCalls,
            });
            continue;
          }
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
        checkRemainingPosts(w);
        this.before = stock(w);
      } else guard(this.canRecover(mc, w), "掩体或隔夜库存已变");
      const centred = () => {
        const pair = ownerSafe();
        return !!pair && gap(pair.bot, center(c)) < 0.31 && horizontal(pair.owner, c) > 24;
      };
      guard(centred() && intact(), "没有安全站在掩体中央");
      this.note({ event: "begin", phase, c, stock: stock(w), time: w.timeOfDay });
      // Only the first sealed recovery may adjust its stance, before any
      // cut or drop witness. A one-cell corridor still costs one travel unit.
      if (
        !raising &&
        this.sealedRecord &&
        this.pickupScope === "cleared-column" &&
        mc.supportsCampPostStep === true &&
        mc.campSafetySnapshot
      ) {
        const origin = Object.freeze({ ...w.botPosition });
        const middle = center(c);
        const axeUses = this.kit.remaining;
        const spawn = w.worldSpawn!;
        const owner = w.ownerPosition!;
        const ready = (s: WorldSnapshot) => {
          const feet = s.botPosition;
          return !!(
            ok() &&
            tasks.current()?.disclosure.goal === disclosure.goal &&
            this.sealedRecord &&
            this.kit.remaining === axeUses &&
            this.canRecover(mc, s) &&
            centred() &&
            sameCell(s.worldSpawn!, spawn) &&
            sameCell(s.ownerPosition!, owner) &&
            recoveryFits(s.timeOfDay, 10, true) &&
            Math.abs(feet.y - c.y) < 0.01 &&
            Math.abs(feet.x - origin.x) <= 0.01 &&
            feet.z >= origin.z - 0.001 &&
            feet.z - middle.z <= 0.1899 &&
            plan.raise.every((p) => !intersects(p, feet)) &&
            s.nearbyEntities &&
            !s.nearbyEntities.some(
              (e) =>
                e.id !== mc.currentBotEntityId?.() &&
                horizontal(feet, e.position) < 2 &&
                Math.abs(feet.y - e.position.y) < 2.5,
            )
          );
        };
        const b = tasks.budgetSnapshot();
        if (
          Math.abs(origin.x - middle.x) <= 0.18 &&
          origin.z - middle.z >= -0.03 &&
          origin.z - middle.z <= 0.00025 &&
          b.active &&
          b.startedAt !== null &&
          b.startedAt + b.limits.maxDurationMs - Date.now() >= 40000 &&
          b.limits.maxBlockChanges - b.blockChanges >= 10 &&
          b.limits.maxToolCalls - b.toolCalls >= 68 &&
          b.horizontalTravel + 1 <= Math.min(24, b.limits.maxHorizontalTravel) &&
          budget.unconfirmedTravel() + 1 <= 24 &&
          ready(w)
        ) {
          let active = true;
          const safe = () => {
            if (!active || !ok()) return false;
            try {
              return ready(checkScene(mc.campSafetySnapshot!(ownerUsername)));
            } catch {
              return false;
            }
          };
          try {
            await execute(w, { kind: "move_to", position: c }, ready, [c], undefined, undefined, {
              origin,
              safe,
            });
          } finally {
            active = false;
          }
          // A locally settled pose can still be corrected by the server.
          // Wait through several normal ticks before taking a fresh snapshot.
          await sleep(150, undefined, { signal });
          guard(ok(), "复核南侧站位前授权已失效，尚未动斧");
          w = await observe();
          guard(
            ready(w) && intact() && w.botPosition.z - middle.z >= 0.14,
            "未核实南侧站位或完整掩体，尚未动斧",
          );
        }
      }
      // A log from two blocks overhead can still be airborne in the last
      // entity update when the ordinary pickup delay ends. Spend at most
      // four extra observations per grant, never a movement or a new cut,
      // waiting for the original witnesses to settle or report collection.
      let settlingChecks = 4;
      const probe = async (a: Vec3, b: Vec3, reason = "侧柱回收没有安全单步") => {
        charge("inspect_block");
        const path = await mc.probeDryPath!(a, b, signal);
        guard(
          typeof path !== "string" &&
            path.length === 2 &&
            sameCell(path[0]!, a) &&
            sameCell(path[1]!, b),
          reason,
        );
      };
      // A second cut can merge the upper log into the new lower drop.
      // Recover the original entity from a neighbouring corner before
      // removing its support. Never walk onto the occupied base.
      const recoverUpper = async (side: Vec3, watch: Watch) => {
        const wanted = this.before - this.installed.size;
        const bound = upperDrops.get(watch);
        const live = watch.liveDrop?.();
        const pending = !!bound && !live;
        if (bound) {
          guard(
            live
              ? live.id === bound.id && watch.matches(bound.id) && stock(w) === wanted - 1
              : watch.collectedId?.() === bound.id && watch.collected(bound.id),
            "上层原木的实体编号或拾取凭据已变化，保留下层",
          );
        }
        if (stock(w) === wanted) {
          finishColumn();
          return;
        }
        const first = live ?? bound;
        guard(
          first &&
            Number.isSafeInteger(first.id) &&
            !seen.has(first.id) &&
            (pending || watch.matches(first.id)) &&
            stock(w) === wanted - 1,
          "上层原木的掉落凭据或数量未核实，保留下层",
        );
        const id = first.id;
        let at = { ...first.position };
        let previousSample = at;
        const received = (s: WorldSnapshot) =>
          stock(s) === wanted &&
          watch.collectedId?.() === id &&
          watch.collected(id) &&
          !watch.liveDrop?.();
        const behind = { x: 2 * side.x - c.x, y: c.y, z: 2 * side.z - c.z };
        // One supported rise at the far end of the existing back strip.
        // A raised landing must be the witnessed cell, never a nearby ledge.
        const bank = (p: Vec3) => {
          if (overlapsPostTop(side, p)) return;
          const end = { x: Math.floor(p.x), y: c.y + 1, z: Math.floor(p.z) };
          if (
            Math.abs(p.y - end.y) <= 0.02 &&
            gap(p, center(side)) <= 1.75 &&
            Math.abs(end.x - side.x) === 1 &&
            Math.abs(end.z - side.z) === 1 &&
            Math.abs(end.x - behind.x) + Math.abs(end.z - behind.z) === 1 &&
            dryStand(read, end) &&
            supported.has(read(up(end, -1))?.name ?? "")
          )
            return end;
        };
        const same = (s: WorldSnapshot, settled = true) => {
          const d = watch.liveDrop?.();
          if (
            !d ||
            d.id !== id ||
            !watch.matches(id) ||
            (settled && !(gap(at, d.position) <= 0.04)) ||
            stock(s) !== wanted - 1 ||
            read(side)?.name !== oak ||
            gap(d.position, center(side)) > 1.75
          )
            return false;
          const top = overlapsPostTop(side, d.position);
          const ground =
            Math.abs(d.position.y - side.y) <= 0.02 &&
            dryStand(read, { x: Math.floor(d.position.x), y: side.y, z: Math.floor(d.position.z) });
          const landing = bank(d.position);
          const previous = bank(at);
          if (previous || landing) return !!(previous && landing && sameCell(previous, landing));
          return top || ground;
        };
        const aloneAtCentre = (s: WorldSnapshot) =>
          s.nearbyEntities &&
          !s.nearbyEntities.some(
            (e) =>
              e.id !== id &&
              e.id !== mc.currentBotEntityId?.() &&
              (e.kind === "item" || e.kind === "player") &&
              horizontal(s.botPosition, e.position) < 2 &&
              Math.abs(e.position.y - s.botPosition.y) < 2.5,
          );
        const checkPendingStock = () => {
          const spare = tasks.budgetSnapshot();
          guard(
            stock(w) === wanted - 1 &&
              aloneAtCentre(w) &&
              settlingChecks > 0 &&
              spare.toolCalls + 1 <= spare.limits.maxToolCalls &&
              recoveryFits(w.timeOfDay + 6, this.installed.size, false),
            "未能核实上层原木的原始拾取凭据和背包增量，保留下层",
          );
        };
        let awaitingStock = pending;
        if (pending) checkPendingStock();
        // On a bank the first sample may still be sliding. Re-sample only
        // the same single grounded item, sharing the existing per-grant cap.
        for (;;) {
          if (settlingChecks <= 0) {
            this.interruption = "没能确认上层原木停稳，已保留下层，避免两根合堆";
            throw Error("未核实上层原木停稳");
          }
          settlingChecks--;
          await sleep(275, undefined, { signal });
          w = await observe();
          guard(ok() && centred() && intact(), "核对上层原木时站位或掩体已变");
          // playerCollect can precede the inventory packet. After that receipt,
          // wait only for the same log at the centre, using the shared checks.
          if (awaitingStock) guard(aloneAtCentre(w), "原位核对拾取时周围出现其他物品或玩家");
          if (received(w)) {
            finishColumn();
            return;
          }
          const drop = watch.liveDrop?.();
          if (
            this.pickupScope === "cleared-column" &&
            !drop &&
            watch.collectedId?.() === id &&
            watch.collected(id)
          ) {
            checkPendingStock();
            awaitingStock = true;
            continue;
          }
          guard(!awaitingStock, "上层原木的拾取凭据发生变化，保留下层");
          if (!drop || !same(w, false) || !(gap(at, center(side)) <= 1.75)) {
            if (
              drop &&
              drop.id === id &&
              watch.matches(id) &&
              stock(w) === wanted - 1 &&
              read(side)?.name === oak &&
              Math.abs(drop.position.y - side.y + 1) <= 0.02 &&
              Math.abs(at.y - drop.position.y) <= 0.02 &&
              gap(drop.position, at) <= 0.04 &&
              read({
                x: Math.floor(drop.position.x),
                y: side.y - 2,
                z: Math.floor(drop.position.z),
              })?.ground
            ) {
              this.interruption =
                "上层原木停在低一格的地面，现有路线不能安全下去拾取，已保留下层以防合堆";
              throw Error("上层原木的落点或凭据未核实");
            }
            const why = !drop
              ? "还没找到上层原木，也没有核实它已入包"
              : drop.id !== id || !watch.matches(id)
                ? "无法确认眼前的掉落物就是刚才拆下的那根原木"
                : stock(w) !== wanted - 1
                  ? "背包里的原木数量与拆除进度不符"
                  : read(side)?.name !== oak
                    ? "没能确认柱脚的原木还在原位"
                    : gap(drop.position, center(side)) > 1.75 || gap(at, center(side)) > 1.75
                      ? "上层原木曾离开柱脚中心 1.75 格的拾取范围"
                      : Math.abs(drop.position.y - side.y - 1) <= 0.02
                        ? "原木在高一格的位置，还没能确认可以安全落脚"
                        : "未能核实上层原木的落点高度和支撑";
            this.interruption = why + "，已保留下层";
            throw Error("上层原木的落点或凭据未核实");
          }
          const stable = gap(at, drop.position) <= 0.04;
          previousSample = at;
          at = { ...drop.position };
          if (!stable) continue;
          // An item already overlapping the player's pickup box can reach
          // inventory a tick after it stops moving. Use the shared settling
          // allowance, never a second swing or a different exit to obtain it.
          const feet = w.botPosition;
          if (
            this.pickupScope !== "surveyed-route" &&
            settlingChecks > 0 &&
            Math.abs(at.x - feet.x) < 1.425 &&
            Math.abs(at.z - feet.z) < 1.425 &&
            at.y >= feet.y - 0.05 &&
            at.y <= feet.y + 1.05 &&
            aloneAtCentre(w) &&
            recoveryFits(w.timeOfDay + 6, this.installed.size, false)
          ) {
            const remaining = tasks.budgetSnapshot();
            if (remaining.toolCalls + 1 <= remaining.limits.maxToolCalls) continue;
          }
          break;
        }
        const clearEdge = (via: Vec3, end: Vec3) =>
          dryStand(read, via) &&
          dryStand(read, end) &&
          horizontal(center(end), at) <= 1 &&
          (end.y === via.y ||
            (end.y === via.y + 1 &&
              Math.abs(at.y - end.y) <= 0.02 &&
              !!read(up(via, 2))?.clear &&
              supported.has(read(up(end, -1))?.name ?? "")));
        const turns = [-1, 1].flatMap((k) => {
          const dx = (side.z - c.z) * k,
            dz = (side.x - c.x) * k;
          const via = { ...c, x: c.x + dx, z: c.z + dz };
          const corner = { ...side, x: side.x + dx, z: side.z + dz };
          return [[via, corner] as const, [via, up(corner)] as const];
        });
        const raised = bank(at);
        // Keep the actual drop cell in the request even if the edge of the
        // pickup box could reach it earlier from a neighbouring corner.
        const behindPost =
          Math.floor(at.x) === behind.x &&
          Math.floor(at.z) === behind.z &&
          Math.abs(at.y - c.y) <= 0.02;
        const landing = { x: Math.floor(at.x), y: c.y, z: Math.floor(at.z) };
        const sameLanding = (p: Vec3) =>
          Math.abs(p.y - c.y) <= 0.02 &&
          Math.floor(p.x) === landing.x &&
          Math.floor(p.z) === landing.z;
        const diagonal =
          !!askDetour &&
          !raising &&
          this.pickupScope === "cleared-column" &&
          Math.abs(landing.x - side.x) === 1 &&
          Math.abs(landing.z - side.z) === 1 &&
          Math.abs(landing.x - behind.x) + Math.abs(landing.z - behind.z) === 1 &&
          sameLanding(previousSample) &&
          sameLanding(at);
        // The pickup box is axis aligned. Require a full 0.425-block margin
        // on both horizontal axes from the centre of the last dry cell.
        // A reachable position is never evidence of a successful pickup.
        const withinRear = (p: Vec3) =>
          sameLanding(p) &&
          Math.abs(p.x - behind.x - 0.5) <= 1 &&
          Math.abs(p.z - behind.z - 0.5) <= 1;
        // A second standing post can close the exit next to a lateral drop.
        // The far exit may still reach the rear cell in four dry steps.
        const blockedExit = turns.find(([, corner]) => sameCell(corner, landing))?.[0];
        const lateralRear =
          !!askDetour &&
          !raising &&
          this.pickupScope === "cleared-column" &&
          !!blockedExit &&
          this.installed.has(key(blockedExit)) &&
          read(blockedExit)?.name === oak &&
          withinRear(previousSample) &&
          withinRear(at);
        const near =
          raised || diagonal || (askDetour && this.pickupScope === "cleared-column" && behindPost)
            ? undefined
            : turns
                .filter(([via, end]) => clearEdge(via, end))
                .sort((a, b) => horizontal(center(a[1]), at) - horizontal(center(b[1]), at))[0];
        // A loose log can slide behind its still-standing base. In that
        // case keep the strip level until the final, independently probed edge.
        const flat = (p: Vec3) => p.y === c.y && dryStand(read, p);
        const stripClear = (route: Vec3[]) =>
          raised
            ? route.length === 6 &&
              sameCell(route[4]!, behind) &&
              sameCell(route[5]!, raised) &&
              route.slice(0, -1).every(flat) &&
              clearEdge(behind, raised)
            : route.every(flat);
        const around = () => {
          if (!raised && Math.abs(at.y - c.y) > 0.02) return;
          const goal = { x: Math.floor(at.x), y: c.y, z: Math.floor(at.z) };
          const routes: Vec3[][] = [];
          for (const [via, corner] of turns) {
            if (corner.y !== c.y) continue;
            const dx = via.x - c.x,
              dz = via.z - c.z;
            const strip = [
              corner,
              { ...behind, x: behind.x + dx, z: behind.z + dz },
              behind,
              { ...behind, x: behind.x - dx, z: behind.z - dz },
            ];
            const last = strip.findIndex((p) => sameCell(p, goal));
            if (lateralRear && landing.x === side.x - dx && landing.z === side.z - dz) {
              const route = [c, via, corner, strip[1]!, behind];
              if (route.every(flat)) routes.push(route);
              continue;
            }
            if (last < 1) continue;
            // With only the opposite exit open, the fifth cell is outside
            // the permit. Ask to stop on the fourth cell only when both
            // observations put the same log within reach across that edge.
            const sharedEdge =
              diagonal && last === 3 && withinRear(previousSample) && withinRear(at);
            const route = [c, via, ...strip.slice(0, sharedEdge ? last : last + 1)];
            if (raised) route[route.length - 1] = raised;
            if (stripClear(route) && horizontal(center(goal), at) <= 1) routes.push(route);
          }
          return routes.sort((a, b) => a.length - b.length)[0];
        };
        const cells = near ? [c, ...near] : around();
        if (!cells) {
          // The first opening has no side exit yet. Report only the witnessed
          // drop and still-installed blocks. Never clear the base to chase it.
          const closed =
            side.z === c.z + 1 &&
            side.x === c.x &&
            this.installed.size === 9 &&
            seen.size === 0 &&
            turns.every(([via]) => this.installed.has(key(via)) && read(via)?.name === oak);
          const outside =
            Math.floor(at.x) === behind.x &&
            Math.floor(at.z) === behind.z &&
            Math.abs(at.y - c.y) <= 0.02;
          const location = raised
            ? "柱外高一格的地面"
            : overlapsPostTop(side, at)
              ? "下层原木顶面"
              : outside
                ? "柱外"
                : "柱旁";
          this.interruption = closed
            ? "南柱上层有 1 根原木落在" +
              location +
              landingHint(side, previousSample, at) +
              "，东西两侧仍封着。为防掉落物合堆，我保留了下层，还有 " +
              this.installed.size +
              " 根未拆"
            : "上层原木掉在" + location + "，没有能安全往返的绕行路线，已保留下层";
          // No upper route. Use only the settled sample and the existing
          // decision. A drop within the column radius need not be reachable.
          try {
            const radius = gap(at, center(side));
            if (Number.isFinite(radius) && radius <= 1.75) {
              const dx = Math.abs(at.x - w.botPosition.x);
              const dz = Math.abs(at.z - w.botPosition.z);
              ctx.trace?.("camp_pickup", {
                status: "stopped",
                reason: closed ? "blocked" : "path",
                dropState: "in_range",
                count: 1,
                dropHeightMilli: Math.round(1000 * Math.abs(at.y - side.y)),
                dropRadiusMilli: Math.round(1000 * radius),
                settleLeft: settlingChecks,
                // Axis overlap alone does not establish pickup or a safe route.
                ...(closed && Number.isFinite(dx) && Number.isFinite(dz)
                  ? {
                      feetDxMilli: Math.round(1000 * dx),
                      feetDzMilli: Math.round(1000 * dz),
                      pickupXInside: dx < 1.425,
                      pickupZInside: dz < 1.425,
                      dropSameCellXZ:
                        Math.floor(previousSample.x) === Math.floor(at.x) &&
                        Math.floor(previousSample.z) === Math.floor(at.z),
                    }
                  : {}),
              });
            }
          } catch {
            // A diagnostic failure must not replace the original stop.
          }
          throw Error("没有安全的上层原木回收路线");
        }
        const steps = cells.length - 1;
        // Re-read the original budget across a human decision. No new lease.
        const enoughTime = (edges: number) => {
          const { active, startedAt, limits } = tasks.budgetSnapshot();
          const now = Date.now();
          // Allow for slow starts and a full retrace on the existing lease.
          return (
            active &&
            startedAt !== null &&
            now >= startedAt &&
            startedAt + limits.maxDurationMs - now >= 2000 + edges * 1500
          );
        };
        const fits = (s: WorldSnapshot, asking = false) => {
          const spare = tasks.budgetSnapshot();
          return (
            (this.pickupScope === "surveyed-route" || enoughTime(2 * steps)) &&
            spare.horizontalTravel + 2 * steps <= Math.min(24, spare.limits.maxHorizontalTravel) &&
            spare.toolCalls + 6 * steps + 4 <= spare.limits.maxToolCalls &&
            recoveryFits(
              s.timeOfDay + Math.max(0, steps - 2) * 40,
              this.installed.size,
              true,
              asking,
            )
          );
        };
        if (this.pickupScope === "surveyed-route")
          guard(fits(w), "没有足够的时间或额度绕行拾取并返回中心");
        // Report the first failing predicate from this same snapshot. Later
        // probes and dispatch fences must still take their own fresh samples.
        const descriptions = {
          missing_owner: "缺少你的位置",
          missing_spawn: "缺少出生点位置",
          missing_entities: "缺少附近实体记录",
          route: "落脚点、支撑或通行空间已变化",
          footing: "没有安全干燥的落脚点",
          site: "超出工地范围",
          owner: "离你太近",
          spawn: "离出生点太近",
          hostile: "附近有敌对生物",
          player: "附近有其他玩家",
          item: "附近有其他物品",
        } as const;
        const failure = (
          s: WorldSnapshot,
        ): { reason: keyof typeof descriptions; index?: number } | undefined => {
          if (!s.ownerPosition) return { reason: "missing_owner" };
          if (!s.worldSpawn) return { reason: "missing_spawn" };
          if (!s.nearbyEntities) return { reason: "missing_entities" };
          if (!(near ? clearEdge(near[0], near[1]) : stripClear(cells))) return { reason: "route" };
          for (const [index, p] of cells.entries()) {
            if (!dryStand(read, p)) return { reason: "footing", index };
            if (!(horizontal(p, site) < 80)) return { reason: "site", index };
            if (!(horizontal(p, s.ownerPosition) > 24)) return { reason: "owner", index };
            if (!(horizontal(p, s.worldSpawn) > 16)) return { reason: "spawn", index };
            if (loadedHostileWithin(s, center(p), 24)) return { reason: "hostile", index };
          }
          for (const e of s.nearbyEntities) {
            if (
              e.id === id ||
              e.id === mc.currentBotEntityId?.() ||
              (e.kind !== "item" && e.kind !== "player")
            )
              continue;
            const index = cells.findIndex(
              (p) => horizontal(center(p), e.position) < 2 && Math.abs(e.position.y - p.y) < 2.5,
            );
            if (index >= 0) return { reason: e.kind, index };
          }
        };
        const clear = (s: WorldSnapshot) => failure(s) === undefined;
        const blocked = failure(w);
        // The original permit never grants a detour. Bind an additional
        // decision to this single drop and a level strip. A log resting on
        // the edge of the post can be picked up from the clear corner below.
        // No lower cut, alternative exit, persistent flag or extra budget.
        const target = cells[steps]!;
        const postTop =
          !!near &&
          target.y === c.y &&
          overlapsPostTop(side, previousSample) &&
          overlapsPostTop(side, at) &&
          (Math.abs(at.x - w.botPosition.x) >= 1.425 || Math.abs(at.z - w.botPosition.z) >= 1.425);
        const fromRear = (diagonal || lateralRear) && steps === 4 && sameCell(behind, target);
        const pickupPosition = (p: Vec3) =>
          fromRear
            ? withinRear(p)
            : postTop
              ? overlapsPostTop(side, p) && horizontal(center(target), p) <= 1
              : Math.abs(p.y - c.y) <= 0.02 &&
                Math.floor(p.x) === target.x &&
                Math.floor(p.z) === target.z;
        const canRequest =
          postTop ||
          sameCell(behind, target) ||
          (diagonal && steps === 3 && sameCell(landing, target));
        const witnessed = (s: WorldSnapshot) => {
          const item = watch.liveDrop?.();
          return (
            !!item && same(s) && pickupPosition(item.position) && clear(s) && intact() && centred()
          );
        };
        const current = () => {
          try {
            if (!ok() || !mc.campSafetySnapshot) return false;
            const s = checkScene(mc.campSafetySnapshot(ownerUsername));
            return witnessed(s) && fits(s);
          } catch {
            return false;
          }
        };
        const request =
          !blocked &&
          !raising &&
          this.pickupScope === "cleared-column" &&
          steps <= 4 &&
          cells.every(flat) &&
          canRequest &&
          witnessed(w) &&
          fits(w, true) &&
          current()
            ? askDetour
            : undefined;
        if (request) {
          const stopHere = (reason: string): never => {
            this.interruption = reason + "，已保留柱脚，还有 " + this.installed.size + " 根未拆";
            throw Error(this.interruption);
          };
          const decision = await request({ ...target }, current).catch(
            () => "unavailable" as const,
          );
          if (decision === "denied") stopHere("你取消了绕行拾取");
          if (decision === "timeout") stopHere("45 秒内没有收到绕行拾取许可");
          if (decision === "unavailable") stopHere("未能发出绕行拾取请求");
          if (!enoughTime(2 * steps)) stopHere("任务剩余时间不够安全往返");
          if (decision !== "allowed" || !current())
            stopHere("绕行许可已失效，原木、路线或任务条件发生变化");
          w = await observe();
          if (!ok() || !witnessed(w) || !fits(w)) stopHere("出发前掉落、路线或可用额度已变化");
        } else if (blocked || this.pickupScope !== "surveyed-route") {
          const index = blocked?.index;
          const where =
            index === undefined ? "计划路线" : index === 0 ? "营心" : "计划路线第 " + index + " 格";
          const pillar = side.x < c.x ? "西" : side.x > c.x ? "东" : side.z < c.z ? "北" : "南";
          if (blocked) {
            this.interruption = where + descriptions[blocked.reason] + "，已保留下层";
          } else if (askDetour && canRequest && !fits(w, true)) {
            this.interruption =
              "没有足够的时间或额度绕行拾取并返回中心，已保留柱脚，还有 " +
              this.installed.size +
              " 根未拆";
          } else {
            this.interruption =
              pillar +
              "柱上层原木未收回" +
              landingHint(side, previousSample, at) +
              "。本次未授权从其他柱位绕行。为防合堆，保留下层，还有 " +
              this.installed.size +
              " 根未拆";
          }
          try {
            ctx.trace?.("camp_pickup", {
              status: "stopped",
              reason: blocked?.reason ?? "column",
              ...(index === undefined ? {} : { index }),
            });
          } catch {
            // A broken trace sink cannot grant movement or hide a stop.
          }
          throw Error(this.interruption);
        }
        for (let i = 1; i <= steps; i++)
          await probe(cells[i - 1]!, cells[i]!, "上层原木去程有一步无法安全通过，已保留下层");
        for (let i = steps; i > 0; i--)
          await probe(cells[i]!, cells[i - 1]!, "上层原木回程有一步无法安全通过，已保留下层");
        w = await observe();
        guard(ok() && centred() && intact() && clear(w), "探路后站位或掩体发生变化");
        if (received(w)) {
          finishColumn();
          return;
        }
        let reached = 0;
        const outward = (s: WorldSnapshot) => {
          if (!clear(s) || !same(s)) return false;
          if (!request) return true;
          if (!enoughTime(2 * steps - reached)) return false;
          const item = watch.liveDrop?.();
          return !!item && pickupPosition(item.position);
        };
        const returning = (s: WorldSnapshot) => clear(s) && received(s);
        guard(outward(w), "上层原木探路期间发生了变化，保留下层");
        this.note({ event: "upper-pickup", phase, id, side, steps });
        while (reached < steps && !received(w)) {
          await move([cells[reached]!, cells[reached + 1]!], outward);
          reached++;
          // Entity collection can arrive before the matching inventory update.
          // Never step past it. Share the original four observations and
          // reserve both the motion and the snapshot for each return edge.
          if (request && watch.collectedId?.() === id && !received(w)) {
            const holding = () =>
              ok() &&
              intact() &&
              clear(w) &&
              stock(w) === wanted - 1 &&
              watch.collectedId?.() === id &&
              watch.collected(id) &&
              !watch.liveDrop?.() &&
              sameCell(walkingCell(mc, w.botPosition), cells[reached]!) &&
              Math.abs(w.botPosition.y - c.y) < 0.03;
            while (settlingChecks > 0 && holding()) {
              const spare = tasks.budgetSnapshot();
              if (
                spare.toolCalls + 1 + 2 * reached > spare.limits.maxToolCalls ||
                !recoveryFits(w.timeOfDay + 6, this.installed.size, true)
              )
                break;
              settlingChecks--;
              await sleep(275, undefined, { signal });
              w = await observe();
            }
            guard(received(w), "未能核实上层原木的原始拾取凭据和背包增量，保留下层");
          }
        }
        guard(received(w), "未能核实上层原木的原始拾取凭据和背包增量，保留下层");
        guard(clear(w), "取回上层原木的返程出现物品、玩家或危险");
        while (reached > 0) {
          await move([cells[reached]!, cells[reached - 1]!], returning);
          reached--;
        }
        guard(centred() && intact() && received(w), "取回上层原木后未能核实返回掩体中心，保留下层");
        finishColumn();
        this.note({ event: "upper-returned", phase, id, stock: stock(w), side });
      };
      const gather = async (side: Vec3, prior?: Loose) => {
        const wanted = this.before - this.installed.size;
        const drops = (): ColumnDrop[] =>
          watches.flatMap((witness) => {
            const d = witness.liveDrop?.();
            return d ? [{ witness, id: d.id, position: { ...d.position } }] : [];
          });
        const landed = (position: Vec3) => Math.abs(position.y - side.y) <= 0.05;
        const readyToCollect = (pending: ReturnType<typeof drops>) =>
          pending.length === wanted - stock(w) && pending.every((d) => landed(d.position));
        let previous: ColumnDrop | undefined;
        while (!prior && stock(w) < wanted) {
          const pending = drops();
          if (readyToCollect(pending) || settlingChecks <= 0) break;
          previous = pending.length === 1 ? pending[0] : undefined;
          guard(ok() && intact() && centred(), "等待掉落时站位或掩体发生变化");
          settlingChecks--;
          await sleep(275, undefined, { signal });
          w = await observe();
          guard(ok() && intact() && centred(), "等待掉落时站位或掩体发生变化");
        }
        if (stock(w) < wanted && !sameCell(c, side)) {
          const unclaimed = drops();
          const missing = wanted - stock(w);
          const sameLevel = unclaimed.every((d) => landed(d.position));
          const within = unclaimed.every((d) => gap(d.position, center(side)) <= 1.75);
          // Record the exact decision sample rather than a later position
          // from the save. Distances are unsigned thousandths of a block.
          const single = unclaimed.length === 1 ? unclaimed[0]!.position : undefined;
          const dropState =
            unclaimed.length !== missing
              ? "count_mismatch"
              : !sameLevel
                ? "height_unconfirmed"
                : !within
                  ? "out_of_range"
                  : "in_range";
          try {
            ctx.trace?.("camp_pickup", {
              dropState,
              count: unclaimed.length,
              settleLeft: settlingChecks,
              ...(single && Number.isFinite(gap(single, center(side)))
                ? {
                    dropHeightMilli: Math.round(1000 * Math.abs(single.y - side.y)),
                    dropRadiusMilli: Math.round(1000 * gap(single, center(side))),
                  }
                : {}),
            });
          } catch {
            // Observations never grant permission or change the pickup decision.
          }
          guard(unclaimed.length === missing, "地上原木的拾取记录与背包缺额不符");
          if (!this.installed.size && single && missing === 1) {
            if (!sameLevel) {
              this.interruption = "背包还缺 1 根，暂时无法确认它是否已落到与我同层的地面";
              // Describe a supported upper landing using two existing observations.
              // It remains outside the same-level permit, even if it looks close.
              const last = unclaimed[0]!;
              const source = sources.get(last.witness);
              if (
                previous &&
                previous.witness === last.witness &&
                previous.id === last.id &&
                Number.isSafeInteger(last.id) &&
                !seen.has(last.id) &&
                source &&
                sameCell(source, up(side, 2)) &&
                side.x === c.x - 1 &&
                side.z === c.z &&
                gap(previous.position, single) <= 0.04
              ) {
                const direction = landingDirection(up(side), previous.position, single);
                const ground = { x: Math.floor(single.x), y: side.y, z: Math.floor(single.z) };
                try {
                  if (
                    direction &&
                    last.witness.matches(last.id) &&
                    supported.has(read(ground)?.name ?? "") &&
                    dryStand(read, up(ground))
                  ) {
                    this.interruption =
                      "掩体已拆完，背包还缺 1 根。我最后在西柱脚" +
                      direction +
                      "侧高一格的地面上看到了它。这次只能在同层拾取，我还在原地";
                  }
                } catch {
                  // An unavailable witness or terrain sample cannot establish a location.
                }
              }
            } else if (!within)
              this.interruption = "背包还缺 1 根，原木离侧柱中心超过 1.75 格，不能安全拾取";
          }
          // A fully cleared column can leave more than one item. Describe
          // only this sample. Never issue another move or extend the grant.
          if (!this.installed.size && missing > 1 && (!sameLevel || !within)) {
            const shortage = "背包还缺 " + missing + " 根，";
            this.interruption =
              shortage +
              (sameLevel ? "有原木超出侧柱的安全拾取范围" : "未能确认掉落的原木在同一高度");
            if (sameLevel && missing === 2) {
              try {
                const witnesses = new Set<Watch>();
                const unique = new Set(unclaimed.map((drop) => drop.id));
                const witnessed =
                  unique.size === missing &&
                  unclaimed.every(({ id, position: at }) => {
                    if (
                      !Number.isSafeInteger(id) ||
                      seen.has(id) ||
                      !Number.isFinite(gap(at, center(side)))
                    )
                      return false;
                    const matches = watches.filter((watch) => watch.matches(id));
                    if (matches.length !== 1 || witnesses.has(matches[0]!)) return false;
                    witnesses.add(matches[0]!);
                    return true;
                  });
                if (witnessed) {
                  const pillar =
                    side.x < c.x ? "西" : side.x > c.x ? "东" : side.z < c.z ? "北" : "南";
                  const locations = unclaimed.map(({ position: at }) => {
                    const x = Math.floor(at.x) - side.x;
                    const z = Math.floor(at.z) - side.z;
                    const direction =
                      (x < 0 ? "西" : x > 0 ? "东" : "") + (z < 0 ? "北" : z > 0 ? "南" : "");
                    return direction ? direction + "侧" : "原位";
                  });
                  const beyond = unclaimed.filter(
                    (drop) => gap(drop.position, center(side)) > 1.75,
                  );
                  const where =
                    locations[0] === locations[1]
                      ? "都在" + locations[0]
                      : "分别在" + locations.join("和");
                  this.interruption =
                    shortage +
                    "以" +
                    pillar +
                    "柱脚为准，最后看到它们" +
                    where +
                    "，其中 " +
                    beyond.length +
                    " 根超过 1.75 格的安全拾取范围";
                }
              } catch {
                // A missing witness must not reveal a guessed location.
              }
            }
          }
          guard(sameLevel, "未能确认原木落在同一高度的地面上");
          guard(within, "掉落的原木超出侧柱的安全拾取范围");
          guard(dryStand(read, side), "拆掉侧柱后没有安全的落脚点");
          await probe(c, side);
          // A path search can outlive the last safe snapshot. Recheck
          // threats and the drop before dispatching any optional step.
          w = await observe();
          if (stock(w) < wanted) {
            const afterProbe = drops();
            guard(
              columnAccountedFor(unclaimed, afterProbe, wanted - stock(w), seen) &&
                afterProbe.every(
                  (d) => landed(d.position) && gap(d.position, center(side)) <= 1.75,
                ),
              "侧柱外掉落物已变化",
            );
            // Only a single known log just beyond the far diagonal of this
            // cleared post can benefit from stopping closer to its centre.
            // No new destination, extra leg or change to the return check.
            const original = unclaimed.length === 1 ? unclaimed[0] : undefined;
            const matchesOriginal = (d: ColumnDrop) => {
              if (
                !original ||
                d.witness !== original.witness ||
                d.id !== original.id ||
                !d.witness.matches(d.id) ||
                seen.has(d.id)
              )
                return false;
              const pos = d.position;
              return (
                landed(pos) &&
                gap(pos, center(side)) <= 1.75 &&
                Math.abs(Math.floor(pos.x) - side.x) === 1 &&
                Math.abs(Math.floor(pos.z) - side.z) === 1 &&
                Math.floor(pos.x) === Math.floor(original.position.x) &&
                Math.floor(pos.z) === Math.floor(original.position.z) &&
                gap(pos, original.position) <= 0.04
              );
            };
            let atPost: ((current: WorldSnapshot) => Vec3 | undefined) | undefined;
            const drop = afterProbe.length === 1 ? afterProbe[0] : undefined;
            if (
              this.pickupScope === "cleared-column" &&
              !prior &&
              drop &&
              missing === 1 &&
              horizontal(c, side) === 1 &&
              matchesOriginal(drop)
            ) {
              const along =
                (drop.position.x - side.x - 0.5) * (side.x - c.x) +
                (drop.position.z - side.z - 0.5) * (side.z - c.z);
              const spare = tasks.budgetSnapshot();
              if (
                along > 1.22 &&
                along < 1.37 &&
                spare.active &&
                spare.startedAt !== null &&
                spare.startedAt + spare.limits.maxDurationMs - Date.now() > 3000 &&
                spare.toolCalls + 10 + 6 * this.installed.size <= spare.limits.maxToolCalls &&
                spare.horizontalTravel + 2 <= Math.min(24, spare.limits.maxHorizontalTravel) &&
                recoveryFits(w.timeOfDay + 20, this.installed.size, true)
              ) {
                await probe(side, c);
                w = await observe();
                atPost = (current) => {
                  const pending = drops();
                  // The inventory packet may trail the pickup event. Stop
                  // input immediately, then require both in the normal check.
                  if (
                    !pending.length &&
                    drop.witness.collectedId?.() === drop.id &&
                    drop.witness.collected(drop.id)
                  )
                    return;
                  const now = pending[0];
                  guard(
                    now &&
                      pending.length === 1 &&
                      stock(current) === wanted - 1 &&
                      matchesOriginal(now) &&
                      gap(now.position, drop.position) <= 0.04,
                    "原木拾取凭据、位置或库存已变化",
                  );
                  return now.position;
                };
              }
            }
            // The executor can await preparation between the probe and dispatch.
            // Reuse the live inventory and our own witnesses for each outward
            // step. Return legs do not require a drop to still exist.
            const approach = async (
              from: Vec3,
              to: Vec3,
              expected: ColumnDrop[],
              extra?: {
                witness: Watch;
                id: number;
                stillThere: (pending: ColumnDrop[]) => boolean;
              },
            ) => {
              const received = new Error("出发前已核实目标原木入包");
              const permitted = (current: WorldSnapshot) => {
                const pending = drops();
                const verified = columnAccountedFor(
                  expected,
                  pending,
                  wanted - stock(current),
                  seen,
                );
                const accounted =
                  verified &&
                  pending.every(({ id, position }) => {
                    const start = expected.find((d) => d.id === id)?.position;
                    return (
                      start !== undefined &&
                      landed(position) &&
                      Math.floor(position.x) === Math.floor(start.x) &&
                      Math.floor(position.z) === Math.floor(start.z) &&
                      gap(position, start) <= 0.04 &&
                      gap(position, center(side)) <= 1.75
                    );
                  });
                // The extra step addresses just one log. If we received that
                // log, return by the checked route even if another is pending.
                // The final inventory and receipt checks still require both.
                const targetReceived =
                  extra &&
                  !prior &&
                  expected.some((d) => d.witness === extra.witness && d.id === extra.id) &&
                  !pending.some((d) => d.witness === extra.witness);
                if (
                  accounted &&
                  (!pending.length || targetReceived) &&
                  ok() &&
                  sameCell(walkingCell(mc, current.botPosition), from)
                ) {
                  w = current;
                  throw received;
                }
                const unchanged =
                  accounted &&
                  pending.length > 0 &&
                  (!prior || this.sameDrop(read, prior)) &&
                  (!extra || extra.stillThere(pending));
                if (!unchanged)
                  this.interruption = "原木掉落凭据、位置或背包数量已变化，已停止靠近";
                return unchanged;
              };
              try {
                await move([from, to], permitted, extra ? undefined : atPost);
                return true;
              } catch (error) {
                // Only the exact pre-dispatch refusal can skip an outward
                // step. An ambiguous movement failure must not start a return.
                if (error !== received || !ok()) throw error;
                return false;
              }
            };
            for (const witness of watches) attempted.add(witness);
            if (!(await approach(c, side, afterProbe))) {
              guard(centred(), "原木已收回，但未核实站在掩体中心");
              finishColumn();
              return;
            }
            // A drop from the upper log may slide past the pillar. Take one
            // extra cardinal step only toward a witnessed item on dry ground.
            // Verify both directions first. Never chase a moving or merged item.
            if (stock(w) < wanted) {
              for (const watch of watches) {
                const drop = watch.liveDrop?.();
                if (!drop || !unclaimed.some((d) => d.id === drop.id)) continue;
                const cell = {
                  x: Math.floor(drop.position.x),
                  y: side.y,
                  z: Math.floor(drop.position.z),
                };
                // Only a witnessed neighbouring cell is a valid extra step
                // under the house permit. Never walk to an empty proxy cell.
                if (this.pickupScope !== "surveyed-route" && horizontal(cell, side) !== 1) {
                  if (Math.abs(cell.x - side.x) === 1 && Math.abs(cell.z - side.z) === 1)
                    this.interruption = "原木落在柱脚斜角，不能走到空的相邻格代捡";
                  continue;
                }
                const to = pickupApproach(side, cell, drop.position, read);
                if (!to) continue;
                const stillThere = (pending: ColumnDrop[]) => {
                  const current = pending.find((item) => item.id === drop.id);
                  return !!(
                    current &&
                    current.witness === watch &&
                    Math.abs(current.position.y - to.y) <= 0.05 &&
                    Math.floor(current.position.x) === cell.x &&
                    Math.floor(current.position.z) === cell.z &&
                    gap(current.position, drop.position) <= 0.04 &&
                    (sameCell(cell, to) ||
                      (!prior && gap(current.position, center(to)) <= 1 && dryStand(read, cell))) &&
                    gap(current.position, center(side)) <= 1.75
                  );
                };
                if (
                  sameCell(to, c) ||
                  horizontal(side, to) !== 1 ||
                  !dryStand(read, to) ||
                  !stillThere(drops())
                )
                  continue;
                guard(
                  tasks.budgetSnapshot().horizontalTravel + 3 <= 24,
                  "剩余移动额度不够再走一步拾取并原路返回",
                );
                await probe(side, to);
                await probe(to, side);
                w = await observe();
                const beforeStep = drops();
                if (stock(w) >= wanted || !stillThere(beforeStep)) break;
                guard(!prior || this.sameDrop(read, prior), "已经确认的掉落物发生变化");
                if (
                  !columnAccountedFor(afterProbe, beforeStep, wanted - stock(w), seen) ||
                  !beforeStep.every(
                    (d) => landed(d.position) && gap(d.position, center(side)) <= 1.75,
                  )
                )
                  break;
                this.note({ event: "pickup-step", phase, id: drop.id, side, to });
                if (
                  await approach(side, to, beforeStep, { witness: watch, id: drop.id, stillThere })
                )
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
        if (adjustmentPending) {
          adjustmentPending = false;
          traceStop("collected");
        }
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
          // The previous upper log can slide outside reach before the lower cut.
          // Reuse the grant's settling allowance only for a witnessed overshoot.
          const watch = watches[0];
          const source = watch && sources.get(watch);
          if (watch && source && watches.length === 1 && sameCell(source, up(p)) && p.y === c.y) {
            const outside = () => {
              const d = watch.liveDrop?.();
              if (
                !d ||
                !Number.isSafeInteger(d.id) ||
                !watch.matches(d.id) ||
                seen.has(d.id) ||
                stock(w) !== this.before - this.installed.size - 1 ||
                !(Math.abs(d.position.y - p.y) <= 0.05 && horizontal(d.position, center(p)) > 1.75)
              )
                return;
              const cell = { x: Math.floor(d.position.x), y: p.y, z: Math.floor(d.position.z) };
              if (dryStand(read, cell)) return { id: d.id, at: { ...d.position }, cell };
            };
            let prior = outside();
            for (let i = 0; prior && i < 2 && settlingChecks > 0; i++) {
              settlingChecks--;
              await sleep(275, undefined, { signal });
              w = await observe();
              guard(ok() && intact() && centred(), "等待掉落时站位或掩体发生变化");
              const next = outside();
              if (!next || next.id !== prior.id) break;
              if (sameCell(prior.cell, next.cell) && gap(prior.at, next.at) <= 0.04) {
                const pillar = p.x < c.x ? "西" : p.x > c.x ? "东" : p.z < c.z ? "北" : "南";
                const direction =
                  (next.cell.x < p.x ? "西" : next.cell.x > p.x ? "东" : "") +
                  (next.cell.z < p.z ? "北" : next.cell.z > p.z ? "南" : "");
                this.interruption =
                  pillar +
                  "柱上层原木落在该柱" +
                  direction +
                  "方，超出柱心 1.75 格安全范围，还有 " +
                  this.installed.size +
                  " 根未拆";
                throw Error("掉落的原木超出侧柱的安全拾取范围");
              }
              prior = next;
            }
            await recoverUpper(p, watch);
          }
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
        const pre = (current: WorldSnapshot) => {
          if (raising) checkRemainingPosts(current);
          const pair = ownerSafe();
          return !!(
            centred() &&
            pair &&
            !intersects(p, pair.bot) &&
            !intersects(p, pair.owner) &&
            !current.nearbyEntities?.some((e) => e.kind !== "item" && intersects(p, e.position)) &&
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
        guard(pre(w), "掩体支撑、身体间距或手持物已变化 " + key(p));
        if (!raising) {
          // inspectBlock may yield while a hostile crosses the boundary. A
          // refusal inside the executor is already a submitted action. Check
          // before subscribing to a drop that might never exist.
          const beforeCut = () => {
            guard(ok() && mc.campSafetySnapshot, "无法实时复核掩体周围环境");
            const current = checkScene(mc.campSafetySnapshot(ownerUsername));
            if (!recoveryFits(current.timeOfDay, this.installed.size, false)) throw insufficient;
            guard(
              sameCell(current.worldSpawn!, w.worldSpawn!) &&
                gap(current.botPosition, center(c)) < 0.31 &&
                intact() &&
                pre(current),
              "拆除前掩体、站位或手持物发生变化",
            );
            return current;
          };
          let current = beforeCut();
          // Give one nearby entity update time to arrive. This outer band
          // only requests a second look. It never changes the danger radii.
          if (
            loadedHostileWithin(current, current.ownerPosition!, 19) ||
            loadedHostileWithin(current, current.botPosition, 25) ||
            loadedHostileWithin(current, center(c), 25)
          ) {
            await sleep(200, undefined, { signal });
            current = beforeCut();
          }
          w = current;
        }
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
        // The final high log has no lower post to stop its fall. In the
        // last cut only, sample a little later inside the existing deadline.
        // Still take exactly one charged observation and recheck the scene.
        const freeFall = !raising && this.installed.size === 0 && p.y === c.y + 2;
        await sleep(raising ? 90 : freeFall ? 1065 : 790, undefined, { signal });
        w = await observe();
        guard(
          intact() && mc.woodenAxeUses().remaining === this.kit.remaining,
          "掩体位置或工具损耗未能核实",
        );
        if (raising) guard(stock(w) === this.before - this.installed.size, "暂用原木库存变动不符");
        this.note({ event: "block", phase, p, stock: stock(w), remaining: this.installed.size });
        if (!raising) {
          const side = { ...p, y: c.y };
          if (!sameCell(c, side) && (read(side)?.name === oak || read(up(side, 2))?.name === oak)) {
            if (
              this.pickupScope === "cleared-column" &&
              p.y === c.y + 1 &&
              read(side)?.name === oak &&
              watches.length === 1 &&
              witness &&
              stock(w) === this.before - this.installed.size - 1
            ) {
              const drop = witness.liveDrop?.();
              if (
                drop &&
                Number.isSafeInteger(drop.id) &&
                !seen.has(drop.id) &&
                witness.matches(drop.id)
              )
                upperDrops.set(witness, { id: drop.id, position: { ...drop.position } });
            }
            continue;
          }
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
      // Only fixed controller messages may reach public chat. Adapter
      // exceptions, absolute positions and entity ids stay out of it.
      if (
        !raising &&
        e instanceof Error &&
        [
          "上层原木去程有一步无法安全通过，已保留下层",
          "上层原木回程有一步无法安全通过，已保留下层",
          "上层原木的掉落凭据或数量未核实，保留下层",
          "取回上层原木的路上有其他物品、玩家或危险",
          "取回上层原木的返程出现物品、玩家或危险",
          "未能核实上层原木的原始拾取凭据和背包增量，保留下层",
          "上层原木探路期间发生了变化，保留下层",
          "没有足够的时间或额度绕行拾取并返回中心",
          "取回上层原木后未能核实返回掩体中心，保留下层",
        ].includes(e.message)
      )
        this.interruption = e.message;
      if (e === insufficient) {
        this.interruption = insufficient.message + "，已停止操作";
      }
      if (e === expired && late) {
        // Account for a swing already dispatched in daylight. This branch
        // cannot move, collect, grant a checkpoint or mark the camp finished.
        this.interruption = expired.message + "，未能在时限内核实全部回收";
        try {
          const ids = new Set(seen);
          for (const watch of watches) {
            const id = watch.collectedId?.();
            if (id !== undefined && watch.collected(id)) ids.add(id);
          }
          if (
            intact() &&
            gap(late.botPosition, center(c)) < 0.31 &&
            mc.woodenAxeUses?.().remaining === this.kit.remaining &&
            ids.size + this.installed.size === 10 &&
            stock(late) === this.before - this.installed.size
          ) {
            this.interruption =
              expired.message +
              "，事后核实已收回 " +
              ids.size +
              " 根，原址还剩 " +
              this.installed.size +
              " 根，背包共 " +
              stock(late) +
              " 根原木";
          }
        } catch {
          // Keep the unverified message if even one local witness is stale.
        }
      }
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
              open.length === 1 &&
                watch &&
                !attempted.has(watch) &&
                source &&
                drop &&
                Number.isSafeInteger(drop.id),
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
      if (adjustmentPending) traceStop("unconfirmed");
      for (const watch of watches) watch.dispose();
      if (budget.checkLease(lease).ok) budget.end();
    }
  }
}
