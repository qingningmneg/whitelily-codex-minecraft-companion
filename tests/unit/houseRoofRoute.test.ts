import { expect, it } from "vitest";
import {
  approach,
  roofRidge,
  reachable,
  keepRoofFace,
} from "../../src/companion/houseConstruction.js";
import type { Terrain } from "../../src/companion/journeyRoute.js";
import type { Vec3 } from "../../src/domain/types.js";

const point = (x: number, z: number, y = 8): Vec3 => ({ x, y, z });
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const board = { name: "oak_planks", ground: true, clear: false, sky: 0 };
const air = { name: "air", ground: false, clear: true, sky: 15 };
const read = (p: Vec3) => (p.y === 7 ? board : air);
const tile = (x: number, z: number, y = 8) => ({
  target: { position: point(x, z, y), block: "oak_planks" },
  support: point(x, z, y - 1),
});
const row = Array.from({ length: 12 }, (_, z) => tile(1, z));
const start = point(2, 1);
const exit = point(-5, 7, 3);

it.each([1, -1])("keeps the ridge open for crossing to the stair side (%i)", (sign) => {
  const jobs = row.map((_, i) => tile(sign, i));
  const stairs = point(-5 * sign, 7, 3);
  const plan = roofRidge(read, point(sign * 2, 1), jobs, stairs);
  expect(plan).toBeDefined();
  const occupied = new Set<string>();
  const stands = new Set<string>();
  for (const { from, job } of plan!) {
    expect(from.x).toBe(-sign);
    expect(from.y).toBe(8);
    expect(jobs).toContain(job);
    stands.add(key(from));
    for (const x of [0.3, 0.5, 0.7])
      for (const z of [0.3, 0.5, 0.7]) {
        expect(
          reachable(
            (p) => (occupied.has(key(p)) ? board : read(p)),
            point(from.x + x, from.z + z),
            job,
          ),
        ).toBe(true);
      }
    occupied.add(key(job.target.position));
  }
  expect(occupied.size).toBe(12);
  expect(stands.size).toBe(2);
  expect(plan!.map((t) => t.from.z)).toEqual([1, 1, 1, 1, 1, 8, 8, 8, 8, 8, 8, 8]);
});

it("compares the finish stand with the stair, even when the far board is past it", () => {
  const plan = roofRidge(read, start, row, point(-5, 6, 3));
  expect(plan?.at(-1)?.from).toEqual(point(-1, 8));
  expect(roofRidge(read, start, row, point(-5, 2, 3))).toBeUndefined();
});

it("does not cross an obstructed bridge or plan through an unknown landing", () => {
  for (const q of [point(1, 1), point(-1, 4), point(-1, 8, 9), point(-1, 6, 7)]) {
    expect(
      roofRidge((p) => (key(p) === key(q) ? undefined : read(p)), start, row, exit),
    ).toBeUndefined();
  }
  expect(
    roofRidge((p) => (key(p) === key(point(-1, 4)) ? board : read(p)), start, row, exit),
  ).toBeUndefined();
});

it("declines gaps, wrong supports, partial runs, unsuitable heights and a blocked descent side", () => {
  expect(roofRidge(read, start, row.slice(1, 6), exit)).toBeUndefined();
  expect(
    roofRidge(
      read,
      start,
      row.filter((_, i) => i !== 4),
      exit,
    ),
  ).toBeUndefined();
  expect(
    roofRidge(read, start, [{ ...row[0]!, support: point(2, 0) }, ...row.slice(1)], exit),
  ).toBeUndefined();
  expect(roofRidge(read, point(2, 1, 9), row, exit)).toBeUndefined();
  expect(roofRidge(read, start, row, point(1, 5, 3))).toBeUndefined();
  expect(roofRidge(read, start, row, point(-5, 7, 8))).toBeUndefined();
  expect(roofRidge(read, point(2, 6), row, exit)).toBeUndefined();
});

it("keeps a clear upper corner face visible before placing the nearer plank", () => {
  const body = point(0.49, 0.5, 9);
  const near = tile(1, 1);
  const corner = tile(1, 2);
  expect(reachable(read, body, corner)).toBe(true);
  expect(
    reachable((p) => (key(p) === key(near.target.position) ? board : read(p)), body, corner),
  ).toBe(false);
  expect(keepRoofFace(read, body, [near, corner], near)).toBe(corner);
  expect(keepRoofFace(read, body, [corner, near], corner)).toBe(corner);
  expect(keepRoofFace(read, body, [near, tile(2, -1)], near)).toBe(near);
});

it("keeps the original order for closure, missing terrain or another material", () => {
  const body = point(0.49, 0.5, 9);
  const near = tile(1, 1);
  const corner = tile(1, 2);
  const close = { ...corner, target: { ...corner.target, closeFrom: point(1, 1) } };
  expect(keepRoofFace(read, body, [near, close], near)).toBe(near);
  expect(
    keepRoofFace(
      read,
      body,
      [near, { ...corner, target: { ...corner.target, block: "oak_log" } }],
      near,
    ),
  ).toBe(near);
  expect(keepRoofFace((p) => (p.y === 9 ? undefined : read(p)), body, [near, corner], near)).toBe(
    near,
  );
});

const rimJob = (z: number) => ({ target: tile(0, z).target, support: point(1, z) });
const cap = tile(1, 0);
const nearRim = rimJob(1);
const farRim = rimJob(2);
const rim = [cap, nearRim, farRim];
function eaves(p: Vec3) {
  if (p.y === 7 && p.x === 1) return board;
  if (p.y !== 8 || p.z < -2 || p.z > 2) return air;
  if (p.x === 0 && p.z <= 0) return board;
  return p.x === 1 && p.z !== 0 ? board : air;
}
const capped = (p: Vec3) => (key(p) === key(cap.target.position) ? board : eaves(p));
const from = point(0, -2, 9);
const midway = point(0, -1, 9);
const landing = point(0, 0, 9);
const away = point(20, 20, 9);

it("keeps all three aligned lower eave faces reachable from the same landing", () => {
  // Relative positions of calls 5, 6 and 13 from the landing after call 4.
  const body = point(0.5, 0.5, 9);
  const near = tile(1, 0);
  const far = tile(3, 0);
  const middle = tile(2, 0);
  const jobs = [near, far, tile(3, 1), tile(3, 2), middle];
  const placed = new Set([key(point(0, 0))]);
  const view = (p: Vec3) => {
    if (key(p) === key(middle.support)) return { ...board, name: "oak_log" };
    return placed.has(key(p)) ? board : read(p);
  };
  for (const expected of [far, middle, near]) {
    const selected = keepRoofFace(view, body, jobs, near, 2);
    expect(selected).toBe(expected);
    expect(reachable(view, body, selected)).toBe(true);
    placed.add(key(selected.target.position));
    jobs.splice(jobs.indexOf(selected), 1);
    expect(jobs.every((job) => reachable(view, body, job))).toBe(true);
  }
});

it("declines a lower eave swap for a closure, unknown support or changed side reference", () => {
  const body = point(0.5, 0.5, 9);
  const near = tile(1, 0);
  const far = tile(2, 0);
  const close = { ...far, target: { ...far.target, closeFrom: away } };
  const side = { target: tile(3, 0).target, support: point(3, 1) };
  const view = (p: Vec3) => {
    if (key(p) === key(side.support) || key(p) === key(point(0, 0))) return board;
    if (key(p) === key(point(3, 0, 7))) return air;
    return read(p);
  };
  const unknown = (p: Vec3) => (key(p) === key(far.support) ? undefined : view(p));
  expect(keepRoofFace(view, body, [near, close], near, 2)).toBe(near);
  expect(keepRoofFace(unknown, body, [near, far], near, 2)).toBe(near);
  expect(keepRoofFace(view, body, [near, far, side], near, 2)).toBe(near);
});

it("finishes a short run of side-supported eaves from one straight walk", () => {
  expect(approach(eaves, from, rim, away, new Set(), () => true, undefined, true, 0, true)).toEqual(
    [from, midway, landing],
  );
});

it("keeps the far side face clear when a short landing would hide it behind the near board", () => {
  const body = point(0.5, 0.3, 9);
  const nearFirst = (p: Vec3) => (key(p) === key(nearRim.target.position) ? board : capped(p));
  expect(reachable(capped, body, farRim)).toBe(true);
  expect(reachable(nearFirst, body, farRim)).toBe(false);
  expect(keepRoofFace(capped, body, [nearRim, farRim], nearRim, 2)).toBe(farRim);
});

it("checks the side supports and remaining rays again after each placement", () => {
  const body = point(0.5, 0.5, 9);
  const choose = (read: Terrain, work: Parameters<typeof keepRoofFace>[2] = [nearRim, farRim]) =>
    keepRoofFace(read, body, work, work[0]!, 2);
  expect(choose(eaves, [nearRim, cap, farRim])).toBe(cap);
  expect(choose(capped)).toBe(farRim);
  expect(choose((p) => (key(p) === key(farRim.support) ? air : capped(p)))).toBe(nearRim);
  expect(choose((p) => (key(p) === key(point(0, 1, 9)) ? board : capped(p)))).toBe(nearRim);
  expect(
    choose(capped, [nearRim, { ...farRim, target: { ...farRim.target, closeFrom: away } }]),
  ).toBe(nearRim);
  expect(
    choose(capped, [nearRim, { ...farRim, target: { ...farRim.target, block: "oak_log" } }]),
  ).toBe(nearRim);
});

it("never extends the roof walk over an occupied, visited, unverified or over-budget landing", () => {
  const route = (owner = away, seen = new Set<string>(), max = 8, read: Terrain = eaves) =>
    approach(read, from, rim, owner, seen, (path) => path.length <= max, undefined, true, 0, true);
  expect(route(point(0.5, 0.5, 9))).toEqual([from, midway]);
  expect(route(away, new Set([key(landing)]))).toEqual([from, midway]);
  expect(route(away, new Set(), 2)).toEqual([from, midway]);
  for (const cell of [board, undefined]) {
    const detour = route(away, new Set(), 8, (p) => (key(p) === key(landing) ? cell : eaves(p)));
    expect(detour).toBeDefined();
    expect(detour).not.toContainEqual(landing);
  }
  expect(approach(eaves, from, rim, away, new Set(), () => true, undefined, true, 0)).toEqual([
    from,
    midway,
  ]);
});
