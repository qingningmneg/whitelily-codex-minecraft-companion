import { expect, it } from "vitest";
import { roofRidge, reachable, keepRoofFace } from "../../src/companion/houseConstruction.js";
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
