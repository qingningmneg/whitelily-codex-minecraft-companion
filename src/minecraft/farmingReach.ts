import type { Vec3 } from "../domain/types.js";

/** Conservative program policy, not Minecraft's attribute/pose-dependent maximum reach. */
export function isWithinFarmingReach(feet: Vec3 | null | undefined, target: Vec3): boolean {
  if (
    !feet ||
    ![feet.x, feet.y, feet.z].every(Number.isFinite) ||
    ![target.x, target.y, target.z].every(Number.isSafeInteger)
  )
    return false;
  return Math.hypot(target.x + 0.5 - feet.x, target.y + 0.5 - feet.y, target.z + 0.5 - feet.z) <= 3;
}

export function assertFarmingReach(feet: Vec3 | null | undefined, target: Vec3): void {
  if (!isWithinFarmingReach(feet, target)) throw new Error("FARMING_TARGET_OUT_OF_REACH");
}
