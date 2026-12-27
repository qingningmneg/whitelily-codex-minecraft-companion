import type { Vec3, WorldSnapshot } from "../domain/types.js";
import { RETREAT_RADIUS } from "./survival.js";
import { canonical } from "./survivalMeal.js";
import type { SurvivalWork } from "./survivalSupply.js";

const nearest = (point: Vec3, world: WorldSnapshot) => closest(point, world.nearbyHostiles);
const same = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
const cell = ({ x, y, z }: Vec3) => ({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
const unsafe = new Set([
  "water",
  "lava",
  "fire",
  "soul_fire",
  "magma_block",
  "campfire",
  "soul_campfire",
  "powder_snow",
  "cactus",
  "sweet_berry_bush",
  "air",
  "cave_air",
  "void_air",
]);

type Threats = readonly { position: Vec3 }[];
const separation = (p: Vec3, enemy: Vec3) =>
  Math.hypot(p.x - enemy.x, p.y - enemy.y, p.z - enemy.z);

function closest(p: Vec3, threats: Threats) {
  let distance = Infinity;
  for (const enemy of threats) {
    if (!enemy.position) return NaN;
    distance = Math.min(distance, separation(p, enemy.position));
  }
  return distance;
}

// Pathfinder walks to cell centres. A hostile between two safe-looking endpoints
// can still be closer than the nearest threat at the start of that step.
export function retreatMovesAway(
  path: readonly Vec3[],
  feet: Vec3,
  threats: Threats,
  walking = false,
): boolean {
  if (path.length < 2 || path.length > 5) return false;
  const current = cell(feet);
  let travel = 0;
  for (let i = 1; i < path.length; i++) {
    const p = path[i]!,
      previous = path[i - 1]!;
    const step = Math.hypot(p.x - previous.x, p.z - previous.z);
    travel += step;
    if (
      !Number.isSafeInteger(p.x) ||
      !Number.isSafeInteger(p.z) ||
      p.y !== current.y ||
      step < 1 ||
      step > Math.SQRT2 ||
      travel > 4
    )
      return false;
  }
  const index = path.findIndex((p) => same(p, current));
  if (index < 0 || (!walking && index !== 0)) return false;
  const before = closest(feet, threats);
  if (!Number.isFinite(before) || (!walking && before > RETREAT_RADIUS)) return false;
  if (index === path.length - 1) return walking;
  let from = feet;
  let distance = before;
  for (let i = index + 1; i < path.length; i++) {
    const { x, y, z } = path[i]!;
    const to = { x: x + 0.5, y, z: z + 0.5 };
    const dx = to.x - from.x,
      dy = to.y - from.y,
      dz = to.z - from.z;
    const length2 = dx * dx + dy * dy + dz * dz;
    if (!(length2 > 0)) return false;
    for (const { position: enemy } of threats) {
      const dot = (enemy.x - from.x) * dx + (enemy.y - from.y) * dy + (enemy.z - from.z) * dz;
      if (dot <= 0) continue;
      const t = Math.min(1, dot / length2);
      const point = { x: from.x + t * dx, y: from.y + t * dy, z: from.z + t * dz };
      if (separation(point, enemy) < distance) return false;
    }
    from = to;
    distance = closest(to, threats);
  }
  return distance > before;
}

/** Probe a short, level escape. The adapter validates the same corridor while walking. */
export async function chooseRetreat(
  work: SurvivalWork,
  world: WorldSnapshot,
): Promise<readonly Vec3[] | null> {
  const { game, signal } = work;
  if (!game.probeDryPath) return null;
  const from = cell(world.botPosition);
  const candidates: Vec3[] = [];
  for (const steps of [4, 3, 2, 1]) {
    for (const [x, z] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const)
      candidates.push({ x: from.x + x * steps, y: from.y, z: from.z + z * steps });
  }
  const ranked = candidates
    .filter((to) => nearest(to, world) > nearest(world.botPosition, world))
    .sort((a, b) => nearest(b, world) - nearest(a, world));
  for (const to of ranked.slice(0, 6)) {
    const path = await work.read("probe_dry_path", () => game.probeDryPath!(from, to, signal));
    if (
      typeof path === "string" ||
      !retreatMovesAway(path, world.botPosition, world.nearbyHostiles) ||
      !same(path.at(-1)!, to)
    )
      continue;
    let safe = true;
    for (const p of path.slice(1)) {
      const blocks = await work.read("inspect_block", () =>
        Promise.all([-1, 0, 1].map((dy) => game.inspectBlock({ ...p, y: p.y + dy }))),
      );
      if (
        blocks.some(
          (block, index) =>
            !block ||
            !same(block.position, { ...p, y: p.y + index - 1 }) ||
            block.properties.waterlogged === true ||
            (index === 0
              ? unsafe.has(canonical(block.name))
              : !["air", "cave_air"].includes(canonical(block.name))),
        )
      ) {
        safe = false;
        break;
      }
    }
    if (safe) return path;
  }
  return null;
}
export async function retreat(work: SurvivalWork, world: WorldSnapshot): Promise<boolean> {
  const path = await chooseRetreat(work, world);
  if (!path) return false;
  const fresh = await work.snapshot();
  const target = path.at(-1)!;
  const before = nearest(fresh.botPosition, fresh);
  if (!retreatMovesAway(path, fresh.botPosition, fresh.nearbyHostiles)) return false;
  await work.dispatch({ kind: "move_to", position: target }, path);
  const after = await work.snapshot();
  return (
    same(cell(after.botPosition), target) &&
    after.nearbyHostiles.some((enemy) =>
      fresh.nearbyHostiles.some((old) => old.entityId === enemy.entityId),
    ) &&
    nearest(after.botPosition, after) > before
  );
}
