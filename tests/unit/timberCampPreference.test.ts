import { expect, it } from "vitest";
import { easeSouthReturn } from "../../src/minecraft/minecraftPort.js";
import {
  chooseTimberCamp,
  treeNearClearing,
  preferSouthEntry,
  overlapsPostTop,
} from "../../src/companion/timberCamp.js";
import type { Vec3 } from "../../src/domain/types.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";

const site = { x: 64, y: 65, z: 100, width: 15, depth: 16 };
const camp = { x: -25, y: 63, z: 3 };
const landing = { x: -24.53, y: 63, z: 3.32 };
const spare = { travel: 8, calls: 80, ms: 60000 };

it("eases the return only when the normal stop would discard the south offset", () => {
  const feet = { x: -24.51, y: 63, z: 4.355 };
  expect(easeSouthReturn(camp, feet)).toBe(true);
  for (const z of [3.5, 3.9, 4.3, 4.38, 4.5, 4.62, NaN])
    expect(easeSouthReturn(camp, { ...feet, z })).toBe(false);
  expect(easeSouthReturn(camp, { ...feet, x: -24.42 })).toBe(false);
  expect(easeSouthReturn(camp, { ...feet, y: 63.5 })).toBe(false);
});

it("identifies the overhanging drop on the south post instead of calling it a ground drop", () => {
  const base = { x: -25, y: 63, z: 4 };
  const overhang = { x: -25.02, y: 64, z: 4.98 };
  expect(overlapsPostTop(base, overhang)).toBe(true);
  expect(overlapsPostTop(base, { ...overhang, y: 63 })).toBe(false);
  expect(overlapsPostTop(base, { ...overhang, y: 64.04 })).toBe(false);
  expect(overlapsPostTop(base, { ...overhang, x: -25.125 })).toBe(false);
  expect(overlapsPostTop(base, { ...overhang, z: 5.125 })).toBe(false);
});

it("considers one south approach for a north-biased safe landing before enclosure", () => {
  expect(preferSouthEntry(camp, landing, 9500, spare)).toBe(true);
  for (const z of [3.25, 3.45, 3.5, 3.66, 4.3])
    expect(preferSouthEntry(camp, { ...landing, z }, 9500, spare)).toBe(false);
  expect(preferSouthEntry(camp, { ...landing, x: -24.1 }, 9500, spare)).toBe(false);
});
it("reserves the ten placements and the remaining wall clearance moves", () => {
  for (const low of [{ travel: 7 }, { calls: 64 }, { ms: 15000 }])
    expect(preferSouthEntry(camp, landing, 9500, { ...spare, ...low })).toBe(false);
  for (const t of [9000, 11000, 11599, NaN])
    expect(preferSouthEntry(camp, landing, t, spare)).toBe(false);
});
const trees = [
  { x: 94, y: 65, z: 100 },
  { x: 108, y: 65, z: 100 },
];

function terrain(timeOfDay: number) {
  const game = new FakeMinecraftPort();
  const world = game.world;
  world.botPosition = { x: 100.5, y: 65, z: 100.5 };
  world.ownerPosition = { x: 65.5, y: 65, z: 98.5 };
  world.worldSpawn = { x: 0, y: 65, z: 0 };
  world.health = 20;
  world.weather = "clear";
  world.timeOfDay = timeOfDay;
  world.nearbyHostiles = [];
  world.inventorySummary = [{ name: "oak_log", count: 30 }];
  let reads = 0;
  Object.assign(game, {
    journeyCell: ({ x, y, z }: Vec3) => {
      reads++;
      if (x < 111 || x > 117 || Math.abs(z - 100) > 4) return;
      return { name: y < 65 ? "dirt" : "air", clear: y >= 65, ground: y < 65, sky: 15 };
    },
  });
  return { game, world, reads: () => reads };
}

it.each([8000, 9199, 9200, 10399])("uses only a nearby tree as a hint at tick %i", (time) => {
  const { game, world, reads } = terrain(time);
  expect(treeNearClearing(game, world, site, trees)).toBe(trees[1]);
  expect(reads()).toBeLessThan(1500);
  // No site in the current ten-block range. The preference is not a destination.
  expect(chooseTimberCamp(game, world, site, [])).toEqual([]);
  world.botPosition = { x: 108.5, y: 65, z: 100.5 };
  const sites = chooseTimberCamp(game, world, site, []);
  if (time < 9200) expect(sites).toEqual([]);
  else expect(sites.length).toBeGreaterThan(0);
});

it("withholds the logging preference after cutoff and during threats or rain", () => {
  const { game, world, reads } = terrain(10400);
  expect(treeNearClearing(game, world, site, trees)).toBeUndefined();
  world.timeOfDay = 9900;
  world.weather = "rain";
  expect(treeNearClearing(game, world, site, trees)).toBeUndefined();
  world.weather = "clear";
  world.nearbyHostiles = [{ entityId: 7, kind: "creeper", position: { x: 105, y: 65, z: 100 } }];
  expect(treeNearClearing(game, world, site, trees)).toBeUndefined();
  expect(reads()).toBe(0);
});
