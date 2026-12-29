import { expect, it } from "vitest";
import { reachable } from "../../src/companion/houseConstruction.js";
import type { Vec3 } from "../../src/domain/types.js";

const air = { name: "air", clear: true, ground: false, sky: 15 };
const at = (x: number, y: number, z: number) => ({ x, y, z });
const floor = (x: number, z: number) => ({
  target: { position: at(x, 0, z), block: "oak_planks" },
  support: at(x, -1, z),
});

it("stops on an unobserved sliver while travelling toward negative x", () => {
  const body = at(-0.5, 0, -0.5);
  const work = floor(-5, -1);
  expect(reachable(() => air, body, work)).toBe(true);
  expect(
    reachable(({ x, y, z }) => (x === -3 && y === 1 && z === -1 ? undefined : air), body, work),
  ).toBe(false);
});

it("does not enter either side cell when crossing an exact x-z corner", () => {
  const body = at(0.5, 0, 0.5);
  const work = floor(2, 2);
  expect(reachable(({ x, z }) => (x === z ? air : undefined), body, work)).toBe(true);
  expect(reachable(({ x, z }) => (x === 1 && z === 1 ? undefined : air), body, work)).toBe(false);
});

it("starts on the inward side of a plane and stops at the shared face", () => {
  const body = at(0, 0, 0.5);
  const work = {
    target: { position: at(-3, 1, 0), block: "oak_planks" },
    support: at(-4, 1, 0),
  };
  const seen: Vec3[] = [];
  expect(
    reachable(
      (p) => {
        seen.push(p);
        return p.x === -1 || p.x === -2 ? air : undefined;
      },
      body,
      work,
    ),
  ).toBe(true);
  expect(seen).toEqual([at(-1, 1, 0), at(-2, 1, 0)]);
});

it("keeps the chosen support exemption when approaching the shared face from behind", () => {
  const work = {
    target: { position: at(1, 3, 0), block: "oak_planks" },
    support: at(1, 2, 0),
  };
  expect(reachable(({ x }) => (x === 0 ? air : undefined), at(0.5, 0, 0.5), work)).toBe(true);
});

it("rejects a non-finite ray before terrain access", () => {
  expect(reachable(() => air, at(NaN, 0, 0.5), floor(1, 0))).toBe(false);
});
