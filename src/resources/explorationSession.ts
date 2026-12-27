import type { Vec3 } from "../domain/types.js";
import type { ResourceLandmarkHint } from "../memory/resourceLandmarks.js";
import { SCAN_RADIUS, type Scan } from "./explorationScan.js";
import {
  chooseRoute,
  compareRoutes,
  horizontal,
  sameCell,
  splitPath,
  type Route,
} from "./explorationRoute.js";

function grid(p: Vec3): string {
  return [Math.floor(p.x / 4), Math.floor(p.z / 4)].join(",");
}
function centers(at: Vec3, columns?: readonly string[]): string[] {
  const keys: string[] = [];
  for (let i = -2; i <= 2; i++)
    for (let j = -2; j <= 2; j++) {
      const x = (Math.floor(at.x / 4) + i) * 4 + 2,
        z = (Math.floor(at.z / 4) + j) * 4 + 2;
      if (Math.hypot(x - at.x, z - at.z) > SCAN_RADIUS) continue;
      if (columns && !columns.includes([Math.floor(x / 16), Math.floor(z / 16)].join(",")))
        continue;
      keys.push(grid({ x, y: at.y, z }));
    }
  return keys;
}

/** All fields belong to a single owner task. No paths, references or progress are persisted. */
export class ExplorationSession {
  private readonly coverage = new Set<string>();
  private readonly visited = new Set<string>();
  private readonly edges = new Set<string>();
  private readonly failedStations = new Set<string>();
  private noGain = 0;
  private legs = 0;
  private direction: Vec3 | undefined;
  private readonly followedHints: Vec3[] = [];
  constructor(
    private readonly home: Vec3,
    private readonly radius: number,
  ) {}

  /** An initial loaded-resource hint ranks safe paths only until a local scan reaches it. */
  guide(position: Vec3): void {
    if (
      [position.x, position.y, position.z].every(Number.isSafeInteger) &&
      horizontal(this.home, position) <= this.radius &&
      Math.abs(this.home.y - position.y) <= SCAN_RADIUS
    )
      this.direction = { ...position };
  }

  /** Only history used to rank a chosen leg, excluding freshly re-read candidates. */
  unverifiedHints(at: Vec3, scan: Scan): readonly Vec3[] {
    return this.followedHints.filter(
      (p) =>
        horizontal(at, p) <= SCAN_RADIUS && !scan.candidates.some((c) => sameCell(c.position, p)),
    );
  }

  failed(stand: Vec3): void {
    this.failedStations.add(grid(stand));
  }

  next(
    at: Vec3,
    scan: Scan,
    hints: readonly ResourceLandmarkHint[],
    routes: readonly Route[],
    remaining: number,
  ): Route | "return" | "stop" {
    const finish = at.y === this.home.y && horizontal(this.home, at) <= 1 ? "stop" : "return";
    const current = grid(at);
    this.visited.add(current);
    const before = this.coverage.size;
    if (scan.complete) {
      for (const key of centers(at, scan.columns)) this.coverage.add(key);
      this.noGain = this.coverage.size === before ? this.noGain + 1 : 0;
    }
    const found = scan.state === "found";
    if (!found && (scan.state !== "empty_loaded" || !scan.complete || !scan.columns.length))
      return finish;
    if (!found && (this.noGain >= 2 || this.legs >= 6)) return finish;
    const inRange = (p: Vec3) => horizontal(this.home, p) <= this.radius;
    const eligible = routes.filter((r) => {
      if (
        !chooseRoute([r], remaining) ||
        !r.outPath.every(inRange) ||
        !r.backPath.every(inRange) ||
        !inRange(r.stand) ||
        this.failedStations.has(grid(r.stand))
      )
        return false;
      const legs = splitPath(r.outPath);
      if (this.legs + legs.length > 6) return false;
      if (found) return !!r.target && scan.candidates.some((c) => sameCell(c.position, r.target!));
      const to = grid(legs[0]?.at(-1) ?? at);
      return (
        !r.target &&
        !this.visited.has(to) &&
        !this.visited.has(grid(r.stand)) &&
        !this.edges.has(to + ">" + current)
      );
    });
    if (this.direction && horizontal(at, this.direction) <= SCAN_RADIUS) this.direction = undefined;
    const hint =
      this.direction ??
      hints
        .filter((h) => inRange(h.position) && horizontal(at, h.position) > SCAN_RADIUS)
        .sort((a, b) => horizontal(at, a.position) - horizontal(at, b.position))[0]?.position;
    const gain = (r: Route) => centers(r.stand).filter((key) => !this.coverage.has(key)).length;
    const choice = found
      ? chooseRoute(eligible, remaining)
      : eligible.sort(
          (a, b) =>
            (hint ? horizontal(a.stand, hint) - horizontal(b.stand, hint) : 0) ||
            gain(b) - gain(a) ||
            compareRoutes(a, b),
        )[0];
    if (!choice) return finish;
    const end = splitPath(choice.outPath)[0]?.at(-1);
    if (end) {
      if (!found && !this.direction && hint) this.followedHints.push({ ...hint });
      this.edges.add(current + ">" + grid(end));
      this.legs++;
    }
    return choice;
  }
}
