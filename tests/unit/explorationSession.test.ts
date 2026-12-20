import { describe, expect, it } from "vitest";
import { ExplorationSession } from "../../src/resources/explorationSession.js";
import type { Route } from "../../src/resources/explorationRoute.js";
import type { Scan } from "../../src/resources/explorationScan.js";
const p = (x: number, z = 0) => ({ x, y: 64, z });
const empty: Scan = {
  state: "empty_loaded",
  complete: true,
  columns: ["-1,-1", "-1,0", "0,-1", "0,0"],
  candidates: [],
};
const path = (start: number, end: number) =>
  Array.from({ length: Math.abs(end - start) + 1 }, (_, i) =>
    p(start + i * Math.sign(end - start)),
  );
function route(at: number, stand: number): Route {
  return {
    stand: p(stand),
    outPath: path(at, stand),
    backPath: path(stand, 0),
    out: Math.abs(at - stand),
    back: Math.abs(stand),
    tool: "unknown",
  };
}
const hint = (x: number) => ({
  position: p(x),
  blockName: "wheat",
  distance: Math.abs(x),
  observedAt: new Date().toISOString(),
  requiresReobservation: true as const,
});
describe("task-local exploration coverage", () => {
  it("does not alternate between two visited stations", () => {
    const session = new ExplorationSession(p(0), 48);
    const b = route(0, 8);
    expect(session.next(p(0), empty, [], [b], 128)).toBe(b);
    expect(session.next(p(8), empty, [], [route(8, 0)], 120)).toBe("return");
  });
  it("chooses the nearest matching direction first, behind zero included", () => {
    const session = new ExplorationSession(p(0), 48);
    const west = route(0, -8),
      east = route(0, 8);
    expect(session.next(p(0), empty, [hint(-32), hint(20)], [west, east], 128)).toBe(east);
    expect(session.next(p(8), empty, [], [route(8, 16)], 120)).toMatchObject({ stand: p(16) });
    expect(new ExplorationSession(p(0), 48).next(p(0), empty, [hint(-20)], [east, west], 128)).toBe(
      west,
    );
  });
  it("allows only loaded stations and excludes paths that leave the radius", () => {
    const session = new ExplorationSession(p(0), 8);
    expect(
      session.next(
        p(0),
        empty,
        [],
        [{ ...route(0, 8), backPath: [p(8), p(9), ...path(8, 0)] }],
        128,
      ),
    ).toBe("stop");
    expect(session.next(p(0), empty, [], [route(0, -8)], 23)).toBe("stop");
  });
  it("never advances on incomplete or unknown coverage or a blocked candidate", () => {
    for (const state of ["partial", "unknown", "found"] as const) {
      expect(
        new ExplorationSession(p(0), 48).next(
          p(0),
          { ...empty, state, complete: false },
          [],
          [route(0, 8)],
          128,
        ),
      ).toBe("stop");
    }
  });
  it("checks negative sub-cell boundaries and avoids a failed approach", () => {
    const session = new ExplorationSession(p(0), 48);
    const minus = route(0, -1),
      plus = route(0, 1);
    expect(session.next(p(0), empty, [], [plus, minus], 128)).toBe(minus);
    session.failed(minus.stand);
    expect(session.next(p(0), empty, [], [minus, plus], 128)).toBe("stop");
  });
  it("returns after two full stations add no new coverage", () => {
    const session = new ExplorationSession(p(0), 48);
    const clipped = { ...empty, columns: ["0,0"] };
    expect(session.next(p(0), clipped, [], [route(0, 4)], 128)).toMatchObject({ stand: p(4) });
    const south = {
      ...route(4, 8),
      stand: p(4, -4),
      backPath: [p(4, -4), p(3, -3), p(2, -2), p(1, -1), p(0)],
      outPath: [p(4), p(4, -1), p(4, -2), p(4, -3), p(4, -4)],
    };
    expect(session.next(p(4), empty, [], [south], 124)).toBe(south);
    expect(
      session.next(
        p(4, -4),
        clipped,
        [],
        [{ ...route(4, 8), outPath: [p(4, -4), p(5, -3), p(6, -2), p(7, -1), p(8)] }],
        120,
      ),
    ).toMatchObject({ stand: p(8) });
    expect(session.next(p(8), { ...clipped, columns: ["-1,0"] }, [], [route(8, 12)], 112)).toBe(
      "return",
    );
  });
});
