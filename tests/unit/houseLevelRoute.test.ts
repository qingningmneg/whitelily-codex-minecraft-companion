import { expect, it, vi } from "vitest";
import { fewerLevelTurns } from "../../src/companion/houseConstruction.js";
import type { Vec3 } from "../../src/domain/types.js";

const p = (x: number, z: number, y = 0) => ({ x, y, z });
const cells = (...routes: Vec3[][]) =>
  new Set(routes.flat().map(({ x, y, z }) => [x, y, z].join()));
const zigzag = [p(0, 0), p(1, 0), p(1, 1), p(2, 1)];
const xFirst = [p(0, 0), p(1, 0), p(2, 0), p(2, 1)];
const zFirst = [p(0, 0), p(0, 1), p(1, 1), p(2, 1)];

it("removes a turn in either direction without changing the inputs", () => {
  for (const sign of [1, -1]) {
    const orient = ({ x, z }: Vec3) => p(3 + sign * x, 3 + sign * z);
    const route = zigzag.map(orient);
    const expected = xFirst.map(orient);
    const seen = cells(route, expected, zFirst.map(orient));
    const visited = cells([route[0]!]);
    const before = structuredClone({ route, seen, visited });
    expect(fewerLevelTurns(route, seen, visited, () => true)).toEqual(expected);
    expect({ route, seen, visited }).toEqual(before);
  }
});

it("tries the other corner when the first exceeds the walk budget", () => {
  const seen = cells(zigzag, xFirst, zFirst);
  const fits = vi.fn((path: Vec3[]) => path[1]!.x === 0);
  expect(fewerLevelTurns(zigzag, seen, cells(), fits)).toEqual(zFirst);
  expect(fits.mock.calls).toEqual([[xFirst], [zFirst]]);
  expect(fewerLevelTurns(zigzag, seen, cells(), () => false)).toEqual(zigzag);
});

it("skips unseen and previously visited cells before checking the budget", () => {
  const fits = vi.fn(() => true);
  const visited = cells([p(2, 0)]);
  expect(fewerLevelTurns(zigzag, cells(zigzag, xFirst), visited, fits)).toEqual(zigzag);
  expect(fits).not.toHaveBeenCalled();
  expect(fewerLevelTurns(zigzag, cells(zigzag, xFirst, zFirst), visited, fits)).toEqual(zFirst);
});

it("allows eight steps but leaves longer routes alone", () => {
  const tail = Array.from({ length: 5 }, (_, i) => p(2, i + 2));
  const route = [...zigzag, ...tail];
  const expected = [...xFirst, ...tail];
  const seen = cells(route, expected, [p(2, 7)]);
  expect(fewerLevelTurns(route, seen, cells(), () => true)).toEqual(expected);
  const longer = [...route, p(2, 7)];
  expect(fewerLevelTurns(longer, seen, cells(), () => true)).toEqual(longer);
});

it("keeps short routes, single turns, elevation changes and detours", () => {
  const fits = vi.fn(() => true);
  for (const route of [
    zigzag.slice(0, 3),
    zFirst,
    [p(0, 0), p(1, 0, 1), p(1, 1), p(2, 1)],
    [p(0, 0), p(0, -1), p(1, -1), p(1, 0), p(1, 1), p(2, 1)],
  ]) {
    expect(fewerLevelTurns(route, cells(route, xFirst, zFirst), cells(), fits)).toEqual(route);
  }
  expect(fits).not.toHaveBeenCalled();
});
