import { describe, expect, it } from "vitest";
import {
  chooseRoute,
  splitPath,
  pathCharge,
  canLeave,
  type Route,
} from "../../src/resources/explorationRoute.js";
const point = (x: number, z = 0) => ({ x, y: 64, z });
function route(out: number, back: number, tool: Route["tool"] = "unknown"): Route {
  return {
    stand: point(out),
    out,
    back,
    outPath: [point(0), point(out)],
    backPath: [point(out), point(0)],
    tool,
  };
}
describe("dry exploration route accounting", () => {
  it("reserves the full return cost and a safety margin before ranking candidates", () => {
    const a = route(8, 18),
      b = route(10, 11);
    expect(chooseRoute([a, b], 30)).toBe(b);
    expect(chooseRoute([a, b], 28)).toBeNull();
  });
  it("prefers a usable tool only among affordable routes", () => {
    const a = route(5, 5, "missing"),
      b = route(8, 8, "ready");
    expect(chooseRoute([a, b], 24)).toBe(b);
    expect(chooseRoute([a, b], 23)).toBe(a);
    expect(chooseRoute([route(-1, 1)], 30)).toBeNull();
  });
  it("bills each physical diagonal leg separately and preserves both endpoints", () => {
    const points = Array.from({ length: 12 }, (_, x) => point(x, x));
    expect(splitPath(points)).toEqual([points.slice(0, 6), points.slice(5, 11), points.slice(10)]);
    expect(pathCharge(points)).toBe(18);
    expect(pathCharge([point(0)])).toBe(0);
    expect(() => splitPath([point(0), point(2)])).toThrow();
  });
  it("requires both calls and time for each outward and return leg plus settlement", () => {
    expect(canLeave(1, 1, 4, 65000)).toBe(true);
    expect(canLeave(1, 1, 3, 65000)).toBe(false);
    expect(canLeave(1, 1, 4, 64000)).toBe(false);
    expect(canLeave(1, 2, 6, 95000)).toBe(true);
    expect(canLeave(1, 2, 5, 95000)).toBe(false);
  });
});
