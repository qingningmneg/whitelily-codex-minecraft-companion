import { expect, it, vi } from "vitest";
import { arrived, destination } from "../../src/companion/journeyDestination.js";
import {
  openSurface,
  surfaceLanding,
  planJourney,
  type Terrain,
} from "../../src/companion/journeyRoute.js";
import type { Vec3 } from "../../src/domain/types.js";
import type { MinecraftPort } from "../../src/minecraft/minecraftPort.js";

const start = { x: 0, y: 56, z: 0 };
const target = { x: 0, z: 0, surfaceOnly: true } as const;
const mouth = { x: -7, y: 61, z: 0 };
const outside = { x: -8, y: 61, z: 0 };
const block = { name: "stone", clear: false, ground: true, sky: 0 };
const air = (sky: number) => ({ name: "air", clear: true, ground: false, sky });
const tunnel: Terrain = (p) => {
  if (p.z !== 0 || p.x > 0) return block;
  const y = start.y + Math.min(5, Math.max(0, -2 - p.x));
  if (p.y < y) return block;
  if (p.x <= mouth.x) return air(15);
  return p.y > y + 2 ? block : air(Math.max(0, 15 - (p.x - mouth.x)));
};

it("uses the actual open-air exit, never a fixed altitude or a village locator", async () => {
  const locateVillage = vi.fn();
  const mc = { locateVillage } as unknown as MinecraftPort;
  const search = vi.fn(async () => ({ blocks: [], truncated: false }));
  const goal = await destination(
    { kind: "surface" },
    start,
    tunnel,
    mc,
    new AbortController().signal,
    search,
    () => {},
    0,
  );
  expect(goal).toEqual({ target, label: "地表" });
  for (const p of [start, { x: -6, y: 60, z: 0 }]) {
    expect(await arrived(goal, p, tunnel, search, mc)).toBe(false);
  }
  expect(await arrived(goal, outside, tunnel, search, mc)).toBe(true);
  expect(locateVillage).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
});

it.each(["high", "standard", "low"] as const)(
  "uses the open stairs before construction in %s",
  (mode) => {
    const route = planJourney(tunnel, start, target, mode);
    expect(route?.path.at(-1)).toEqual(mouth);
    expect(route?.work).toBeUndefined();
    // The owner is still on the last covered stair. One more step must lead away from the cave.
    const onward = planJourney(tunnel, mouth, target, mode, new Set(["-7,61,0"]));
    expect(onward).toEqual({ path: [mouth, outside], work: undefined });
  },
);

it("never leads back underground or digs when the only way forward is a drop", () => {
  const cliff: Terrain = (p) => (p.x < mouth.x ? air(15) : tunnel(p));
  expect(planJourney(cliff, mouth, target, "low")).toBeUndefined();
});

it("walks through a one-column skylight to a real two-person landing", async () => {
  const shaft = { x: -3, y: 57, z: 0 };
  const lit: Terrain = (p) =>
    p.x === shaft.x && p.z === 0 && p.y >= shaft.y ? air(15) : tunnel(p);
  const search = vi.fn(async () => ({ blocks: [], truncated: false }));
  expect(await arrived({ target, label: "地表" }, shaft, lit, search, {} as MinecraftPort)).toBe(
    false,
  );
  expect(planJourney(lit, shaft, target, "high")?.path.at(-1)).toEqual(mouth);
  expect(search).not.toHaveBeenCalled();
});

it("does not mistake a skylit shaft, unknown overhead or a floating position for arrival", () => {
  for (const read of [
    () => air(15),
    (p: Vec3) => (p.y === outside.y + 10 ? undefined : tunnel(p)),
    (p: Vec3) => (p.y === outside.y + 7 ? block : tunnel(p)),
    (p: Vec3) => (p.y === outside.y + 1 ? air(14) : tunnel(p)),
  ])
    expect(openSurface(read, outside)).toBe(false);
  expect(openSurface(tunnel, outside)).toBe(true);
});

it("does not suggest digging in high mode or through hazardous rock", () => {
  const sealed: Terrain = (p) =>
    p.x === 0 && p.z === 0 && p.y >= start.y && p.y < start.y + 2 ? air(0) : block;
  expect(planJourney(sealed, start, target, "high")).toBeUndefined();
  const dangerous: Terrain = (p) => (p.y === start.y + 2 ? undefined : sealed(p));
  expect(planJourney(dangerous, start, target, "low")).toBeUndefined();
  expect(planJourney(sealed, start, target, "standard")?.work?.to.y).toBe(start.y + 1);
});

it("continues up a roofless stairwell to a two-person landing", () => {
  const stairs: Terrain = (p) => {
    const floor = 58 + Math.min(8, Math.floor(Math.max(0, p.z) / 2));
    if (p.x < 0 || p.x > 1 || p.z < 0 || p.y < floor) return block;
    if (p.z < 4 && p.y > floor + 2) return block;
    return air(p.z < 4 ? 10 : 15);
  };
  for (let z = 4; z < 14; z++) {
    const feet = { x: 0, y: 58 + Math.floor(z / 2), z };
    expect(openSurface(stairs, feet)).toBe(true);
    expect(surfaceLanding(stairs, feet)).toBe(false);
  }
  const route = planJourney(stairs, { x: 0, y: 58, z: 0 }, target, "standard");
  expect(route?.path.at(-1)?.y).toBeGreaterThanOrEqual(65);
  expect(route?.work).toBeUndefined();
});
