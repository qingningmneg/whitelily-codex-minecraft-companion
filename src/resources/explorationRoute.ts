import type { Vec3 } from "../domain/types.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";

export interface Route {
  stand: Vec3;
  target?: Vec3;
  outPath: readonly Vec3[];
  backPath: readonly Vec3[];
  out: number;
  back: number;
  tool: "ready" | "missing" | "unknown";
}

export const sameCell = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z;
export const floorCell = ({ x, y, z }: Vec3): Vec3 => ({
  x: Math.floor(x),
  y: Math.floor(y),
  z: Math.floor(z),
});
/** Only route comparisons use the walking cell. Reach and safety checks need the original coordinates. */
export function walkingCell(game: Pick<MinecraftPort, "dryFeetCell">, position: Vec3): Vec3 {
  return game.dryFeetCell?.(position) ?? floorCell(position);
}
export const horizontal = (a: Pick<Vec3, "x" | "z">, b: Pick<Vec3, "x" | "z">) =>
  Math.hypot(a.x - b.x, a.z - b.z);

export function splitPath(path: readonly Vec3[]): Vec3[][] {
  if (
    !path.length ||
    path.length > 129 ||
    path.some((p) => ![p.x, p.y, p.z].every(Number.isSafeInteger))
  )
    throw new Error("Invalid walking path");
  const legs: Vec3[][] = [];
  let leg = [path[0]!],
    distance = 0;
  for (const next of path.slice(1)) {
    const last = leg.at(-1)!;
    const delta = horizontal(last, next);
    if (delta === 0 || delta > Math.SQRT2 || Math.abs(last.y - next.y) > 1)
      throw new Error("Invalid walking step");
    if (distance + delta > 8) {
      legs.push(leg);
      leg = [last];
      distance = 0;
    }
    leg.push(next);
    distance += delta;
  }
  if (leg.length > 1) legs.push(leg);
  return legs;
}

export function pathCharge(path: readonly Vec3[]): number {
  return splitPath(path).reduce(
    (total, leg) =>
      total + Math.ceil(leg.slice(1).reduce((n, p, i) => n + horizontal(p, leg[i]!), 0)),
    0,
  );
}

export function canLeave(
  outLegCount: number,
  backLegCount: number,
  remainingCalls: number,
  remainingMs: number,
): boolean {
  const legs = outLegCount + backLegCount;
  return remainingCalls >= 2 * legs && remainingMs >= 30_000 * legs + 5_000;
}

export function compareRoutes(a: Route, b: Route): number {
  return (
    Number(b.tool === "ready") - Number(a.tool === "ready") ||
    a.out + a.back - b.out - b.back ||
    a.out - b.out ||
    a.stand.x - b.stand.x ||
    a.stand.y - b.stand.y ||
    a.stand.z - b.stand.z
  );
}

export function chooseRoute(options: readonly Route[], remaining: number): Route | null {
  return (
    options
      .filter(
        (r) =>
          [r.out, r.back].every((n) => Number.isSafeInteger(n) && n >= 0) &&
          r.out + r.back + 8 <= remaining,
      )
      .sort(compareRoutes)[0] ?? null
  );
}
