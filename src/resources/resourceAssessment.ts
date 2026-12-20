import { performance } from "node:perf_hooks";
import type { Vec3 } from "../domain/types.js";
import type { AcquisitionAssessment, ResourceCandidate } from "./resourceTypes.js";

export interface ResourceAssessmentSource {
  position(): Vec3;
  readBlock(position: Vec3): { name: string; solid: boolean } | null;
  requiredTool(blockName: string): string | null;
  isCurrent(): boolean;
}
const air = new Set(["air", "cave_air", "void_air"]);
const dangers = new Set([
  "lava",
  "fire",
  "soul_fire",
  "cactus",
  "magma_block",
  "campfire",
  "soul_campfire",
]);
const offsets = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

/** A deliberately limited dry-walking probe; it never plans digging or edits pathfinder state. */
export function assessResource(
  candidate: ResourceCandidate,
  source: ResourceAssessmentSource,
  signal: AbortSignal,
  options: { now?: () => number; maxNodes?: number } = {},
): AcquisitionAssessment {
  signal.throwIfAborted();
  if (!source.isCurrent()) throw new Error("RESOURCE_REFERENCE_STALE");
  const now = options.now ?? (() => performance.now());
  const started = now();
  const maxNodes = Math.max(1, Math.min(2000, options.maxNodes ?? 2000));
  const hazards = new Set<string>();
  const read = (p: Vec3) => {
    const block = source.readBlock(p);
    if (block && dangers.has(block.name)) hazards.add(block.name);
    return block;
  };
  for (const offset of [...offsets, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }])
    read({
      x: candidate.position.x + offset.x,
      y: candidate.position.y + offset.y,
      z: candidate.position.z + offset.z,
    });
  const finish = (travel: number | null, reasonCode: string | null): AcquisitionAssessment => {
    if (!source.isCurrent()) throw new Error("RESOURCE_REFERENCE_STALE");
    return {
      candidateId: candidate.candidateId,
      reachability: travel === null ? "unknown" : "yes",
      reasonCode,
      estimatedHorizontalTravel: travel,
      additionalBlockChanges: travel === null ? null : 0,
      requiredTool: source.requiredTool(candidate.blockName),
      dangers: [...hazards].sort(),
      hazardsKnown: "unknown",
    };
  };
  const origin = source.position();
  const start = { x: Math.floor(origin.x), y: Math.floor(origin.y), z: Math.floor(origin.z) };
  if (![start.x, start.y, start.z].every(Number.isSafeInteger))
    throw new Error("RESOURCE_QUERY_UNAVAILABLE");
  const walkable = (p: Vec3): boolean => {
    const feet = read(p),
      head = read({ ...p, y: p.y + 1 }),
      support = read({ ...p, y: p.y - 1 });
    return (
      feet !== null &&
      head !== null &&
      support !== null &&
      air.has(feet.name) &&
      air.has(head.name) &&
      support.solid &&
      !dangers.has(support.name)
    );
  };
  if (!walkable(start)) return finish(null, "NO_DRY_PATH");
  const queue = [{ p: start, distance: 0 }];
  const visited = new Set([`${start.x},${start.y},${start.z}`]);
  let index = 0;
  while (index < queue.length) {
    signal.throwIfAborted();
    if (!source.isCurrent()) throw new Error("RESOURCE_REFERENCE_STALE");
    if (index >= maxNodes || now() - started >= 200) return finish(null, "PATH_BOUND");
    const node = queue[index++]!;
    if (
      Math.abs(node.p.x - candidate.position.x) +
        Math.abs(node.p.y - candidate.position.y) +
        Math.abs(node.p.z - candidate.position.z) <=
      1
    )
      return finish(node.distance, null);
    for (const offset of offsets) {
      for (const dy of [0, 1, -1]) {
        const p = { x: node.p.x + offset.x, y: node.p.y + dy, z: node.p.z + offset.z };
        const key = `${p.x},${p.y},${p.z}`;
        if (visited.has(key)) continue;
        visited.add(key);
        // A step-up also requires head clearance over the current standing cell.
        if (dy === 1 && !air.has(read({ ...node.p, y: node.p.y + 2 })?.name ?? "")) continue;
        if (dy === -1 && !air.has(read({ ...p, y: node.p.y + 1 })?.name ?? "")) continue;
        if (walkable(p)) queue.push({ p, distance: node.distance + 1 });
      }
    }
  }
  return finish(null, "NO_DRY_PATH");
}
