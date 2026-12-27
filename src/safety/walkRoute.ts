import type { GameAction, Vec3 } from "../domain/types.js";

export const WALK_TARGET_MISMATCH = "WALK_TARGET_MISMATCH";
export type WalkRouteDecision = "unrestricted" | "destination" | "waypoint" | "denied";

// Same outer coordinate envelope as trusted player sightings. Dimension-specific
// pathfinding, terrain safety, confirmations and travel budgets still apply.
function valid(p: Readonly<Vec3> | undefined): p is Readonly<Vec3> {
  return (
    !!p &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    Number.isFinite(p.z) &&
    Math.abs(p.x) < 30_000_000 &&
    Math.abs(p.z) < 30_000_000 &&
    Math.abs(p.y) < 2_048
  );
}

function cell(p: Readonly<Vec3>): Vec3 {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

function between(value: number, start: number, end: number): boolean {
  return value >= Math.min(start, end) && value <= Math.max(start, end);
}

/** A model may propose a leg, never change the owner's privately recorded endpoint. */
export function checkWalkRoute(
  destination: Readonly<Vec3>,
  action: GameAction,
  origin: Readonly<Vec3> | undefined,
): WalkRouteDecision {
  if (action.kind !== "move_to") {
    // These actions navigate to a live entity instead of a fixed, verifiable cell.
    return action.kind === "follow_owner" ||
      action.kind === "approach_food_fish" ||
      action.kind === "collect_dropped"
      ? "denied"
      : "unrestricted";
  }
  const point = action.position;
  if (!valid(origin) || !valid(destination) || !valid(point)) return "denied";
  if (point.x === destination.x && point.y === destination.y && point.z === destination.z)
    return "destination";

  const a = cell(origin),
    b = cell(destination),
    p = cell(point);
  if (!between(p.x, a.x, b.x) || !between(p.z, a.z, b.z)) return "denied";
  const dx = b.x - a.x,
    dz = b.z - a.z;
  const px = p.x - a.x,
    pz = p.z - a.z;
  const length = Math.hypot(dx, dz);
  const remaining = Math.hypot(b.x - p.x, b.z - p.z);
  // GoalNear accepts a radius of one block. Neither a motionless first leg nor
  // a stand-in endpoint is a waypoint. Require progress even at that radius.
  if (remaining < 2 || length - remaining <= 1) return "denied";
  const fraction = (px * dx + pz * dz) / (length * length);
  if (!(fraction > 0 && fraction < 1)) return "denied";
  // Flooring the two horizontal axes introduces at most one cell diagonal
  // of transverse error. A vertical cell contributes at most one block.
  const sideways = Math.abs(px * dz - pz * dx) / length;
  const height = a.y + (b.y - a.y) * fraction;
  return sideways <= Math.SQRT2 && Math.abs(p.y - height) <= 1 ? "waypoint" : "denied";
}
