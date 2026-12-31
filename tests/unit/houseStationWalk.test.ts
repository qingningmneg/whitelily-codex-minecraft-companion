import { expect, it } from "vitest";
import { approach, reachable } from "../../src/companion/houseConstruction.js";
import type { Vec3 } from "../../src/domain/types.js";

const p = (x: number, z = 0, y = 0) => ({ x, y, z });
const ground = ({ y }: Vec3) =>
  y < 0
    ? { name: "stone", ground: true, clear: false, sky: 0 }
    : { name: "air", ground: false, clear: true, sky: 15 };
const row = Array.from({ length: 6 }, (_, i) => ({
  target: { position: p(i + 6, 2), block: "oak_planks" },
  support: p(i + 6, 2, -1),
}));

it("sees the whole unbuilt row on one straight walk even when landing 0.2 short", () => {
  const route = approach(ground, p(0), row, p(30), new Set(), () => true)!;
  const end = route.at(-1)!;
  for (const offset of [0, 0.2]) {
    const body = p(end.x + 0.5 - offset, end.z + 0.5);
    expect(row.filter((job) => reachable(ground, body, job))).toHaveLength(6);
  }
  expect(route).toEqual(Array.from({ length: 9 }, (_, i) => p(i)));
});

it.each([0, 0.2])("saves a walk with successive solid placements at offset %f", (offset) => {
  function build(ordinary: boolean) {
    const placed = new Set<number>();
    const read = (q: Vec3) =>
      q.y === 0 && q.z === 2 && placed.has(q.x)
        ? { name: "oak_planks", ground: true, clear: false, sky: 0 }
        : ground(q);
    let start = p(0);
    const walks = [];
    while (placed.size < row.length) {
      const jobs = row.filter((job) => !placed.has(job.target.position.x));
      const route = approach(read, start, jobs, p(30), new Set(), () => true, undefined, ordinary)!;
      const end = route.at(-1)!;
      const body = p(end.x + 0.5 - Math.sign(end.x - start.x) * offset, end.z + 0.5);
      expect(route.every((cell) => cell.z === 0 && cell.y === 0)).toBe(true);
      expect(route.length).toBeLessThanOrEqual(9);
      walks.push(end);
      const before = placed.size;
      for (const job of jobs) {
        if (reachable(read, body, job)) placed.add(job.target.position.x);
      }
      expect(placed.size).toBeGreaterThan(before);
      start = end;
    }
    return walks;
  }
  expect(build(false)).toHaveLength(3);
  expect(build(true)).toEqual([p(8), p(offset ? 9 : 10)]);
});

it("honors travel, visited cells, owner, unknown ground and fixed stands", () => {
  const fallback = approach(ground, p(0), row, p(30), new Set(), () => true, undefined, false);
  for (const route of [
    approach(ground, p(0), row, p(30), new Set(), (r) => r.length <= 7),
    approach(ground, p(0), row, p(30), new Set(["7,0,0"]), () => true),
    approach(ground, p(0), row, p(7.5, 0.5), new Set(), () => true),
    approach(
      (q) => (q.x === 7 && q.z === 0 && q.y === -1 ? undefined : ground(q)),
      p(0),
      row,
      p(30),
      new Set(),
      () => true,
    ),
    approach(ground, p(0), row, p(30), new Set(), () => true, p(6)),
  ])
    expect(route).toEqual(fallback);
});
it("does not extend a roof, mixed planting or reserved closure route", () => {
  const fallback = approach(ground, p(0), row, p(30), new Set(), () => true, undefined, false);
  expect(approach(ground, p(0), row, p(30), new Set(), () => true, undefined, true, -4)).toEqual(
    fallback,
  );
  for (const change of [{ block: "poppy" }, { closeFrom: p(6) }]) {
    const jobs = row.map((w) => ({ ...w, target: { ...w.target, ...change } }));
    expect(approach(ground, p(0), jobs, p(30), new Set(), () => true)).toEqual(fallback);
  }
});
