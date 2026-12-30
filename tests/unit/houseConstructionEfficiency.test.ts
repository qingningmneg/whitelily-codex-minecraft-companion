import { expect, it, vi } from "vitest";
import { approach, layerWork, reachable } from "../../src/companion/houseConstruction.js";
import type { Vec3 } from "../../src/domain/types.js";

const p = (x: number, y = 0, z = 0) => ({ x, y, z });
const flat = ({ y }: Vec3) =>
  y < 0
    ? { name: "stone", ground: true, clear: false, sky: 0 }
    : { name: "air", ground: false, clear: true, sky: 15 };
const job = (x: number) => ({
  target: { position: p(x, 1), block: "oak_planks" },
  support: p(x - 1, 1),
});

it.each([3, 10])("ends the search after scoring the sole fixed stand for x=%i", (x) => {
  const read = vi.fn(flat);
  const path = approach(read, p(0), [job(x)], p(30), new Set(), () => true, p(1));
  expect(path).toEqual(x === 3 ? [p(0), p(1)] : undefined);
  // The fixed stand is the first neighbor. No subsequent frontier is needed.
  expect(read.mock.calls.some(([q]) => q.x < -1 || Math.abs(q.z) > 1)).toBe(false);
});

it("never selects an already visited or unknown fixed stand", () => {
  const read = (q: Vec3) => (Math.abs(q.x) + Math.abs(q.z) <= 2 ? flat(q) : undefined);
  for (const stand of [p(1), p(3)]) {
    expect(
      approach(read, p(0), [job(4)], p(30), new Set(["1,0,0"]), () => true, stand),
    ).toBeUndefined();
  }
});

it("keeps exact eye and face reach limits and rejects blocked rays", () => {
  const body = p(0, -0.12, 0.5);
  expect(reachable(flat, body, job(4))).toBe(true);
  expect(reachable(flat, { ...body, x: -0.00001 }, job(4))).toBe(false);
  expect(reachable(flat, { ...body, z: 0.51 }, job(4))).toBe(false);
  expect(reachable(flat, body, { ...job(4), support: p(5, 1) })).toBe(false);
  expect(reachable((q) => (q.x === 2 ? undefined : flat(q)), body, job(4))).toBe(false);
});

it("rejects distant rows and columns before evaluating Euclidean distance", () => {
  const hypot = vi.spyOn(Math, "hypot");
  const results = [p(6), p(-6), p(0, 0, 6), p(0, 0, -6)].map((body) =>
    reachable(flat, body, job(0)),
  );
  const calls = hypot.mock.calls.length;
  hypot.mockRestore();
  expect(results).toEqual([false, false, false, false]);
  expect(calls).toBe(0);
});

it("counts each supported material once per pass, including empty stock, and refreshes immediately", () => {
  const targets = ["oak_log", "oak_planks", "oak_log", "oak_planks"].map((block, x) => ({
    position: p(x),
    block,
  }));
  const todo = new Set(targets);
  for (const available of ["oak_log", "oak_planks", "oak_log"]) {
    const count = vi.fn((block: string) => Number(block === available));
    const { work, missing } = layerWork(flat, todo, count);
    expect(work.map((w) => w.target)).toEqual(targets.filter((t) => t.block === available));
    expect(missing).toBe(true);
    expect(count.mock.calls).toEqual([["oak_log"], ["oak_planks"]]);
  }
});
