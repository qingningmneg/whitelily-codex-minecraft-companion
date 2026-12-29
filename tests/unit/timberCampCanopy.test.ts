import { expect, it } from "vitest";
import { chooseTimberCamp, treeNearClearing } from "../../src/companion/timberCamp.js";
import type { Vec3 } from "../../src/domain/types.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";

const site = { x: 60, y: 65, z: 100, width: 15, depth: 16 };
const west = { x: 90, y: 65, z: 100 };
const east = { x: 110, y: 65, z: 100 };
const westPad = { ...west, x: 93 };
const extraWestPad = { ...westPad, z: 97 };
const eastPad = { ...east, x: 107 };

function forest(
  timeOfDay: number,
  pads: Vec3[],
  shadedWest: boolean | "unloaded" = true,
  bank?: "level" | "unknown" | "lower",
) {
  const game = new FakeMinecraftPort();
  const world = game.world;
  Object.assign(world, {
    botPosition: { x: 100.5, y: 65, z: 100.5 },
    ownerPosition: { x: 60.5, y: 65, z: 98.5 },
    worldSpawn: { x: 0, y: 65, z: 0 },
    weather: "clear",
    timeOfDay,
    health: 20,
    nearbyHostiles: [],
    inventorySummary: [{ name: "oak_log", count: 30 }],
  });
  Object.assign(game, {
    journeyCell: ({ x, y, z }: Vec3) => {
      if (bank && Math.max(Math.abs(x - east.x), Math.abs(z - east.z)) === 1 && y === 64) {
        if (x === east.x + 1 && z === east.z + 1 && bank !== "level") {
          if (bank === "unknown") return;
          return { name: "leaf_litter", ground: false, clear: true, sky: 15 };
        }
        return { name: "grass_block", ground: true, clear: false, sky: 0 };
      }
      const raised =
        (x === 100 && z === 100) ||
        pads.some(
          (p) => Math.abs(x - p.x) + Math.abs(z - p.z) <= 1 || (x === p.x && z === p.z + 2),
        );
      // Every pad and its flanks see full sky. The bank is four blocks lower,
      // so a reading at pad height misses the shade at a mob's head.
      const ground = y <= (raised ? 64 : 60);
      if (shadedWest === "unloaded" && !raised && x < 100 && y <= 62) return;
      const shade = shadedWest && !raised && x < 100 && y === 62;
      return { name: ground ? "dirt" : "air", ground, clear: !ground, sky: shade ? 13 : 15 };
    },
  });
  return { game, world };
}

it.each([8000, 9199])("prefers the exposed bank over two sheltered pads at tick %i", (time) => {
  const pads = [westPad, extraWestPad, eastPad];
  const { game, world } = forest(time, pads);
  const survey = {
    treeStage: "skip" as const,
    nearRoots: 0,
    padRoots: 0,
    areaRank: 0,
    lightScore: 0,
  };
  expect(treeNearClearing(game, world, site, [west, east], survey)).toBe(east);
  expect(survey).toMatchObject({ treeStage: "pads", nearRoots: 2, padRoots: 2, areaRank: 1 });
  expect(survey.lightScore).toBeGreaterThan(0);
  expect(survey.lightScore).toBeLessThanOrEqual(56);
  expect(chooseTimberCamp(game, world, site, [])).toEqual([]);

  world.timeOfDay = 9200;
  expect(chooseTimberCamp(game, world, site, [])).toEqual(expect.arrayContaining(pads));
});

it("does not credit an unknown bank or use filtered indices as original ranks", () => {
  const { game, world } = forest(10399, [westPad, extraWestPad, eastPad], "unloaded");
  const far = { x: 116, y: 65, z: 100 };
  const stats = {
    treeStage: "skip" as const,
    nearRoots: 0,
    padRoots: 0,
    areaRank: 0,
    lightScore: 0,
  };
  expect(treeNearClearing(game, world, site, [far, west, east], stats)).toBe(east);
  expect(stats).toMatchObject({ nearRoots: 2, padRoots: 2, areaRank: 2, treeStage: "pads" });
});

it("uses the number of suitable pads when both banks are exposed", () => {
  const { game, world } = forest(8000, [westPad, extraWestPad, eastPad], false);
  expect(treeNearClearing(game, world, site, [east, west])).toBe(west);
});

it("keeps the input order when both banks and pads are equally exposed", () => {
  const { game, world } = forest(9199, [westPad, eastPad], false);
  expect(treeNearClearing(game, world, site, [east, west])).toBe(east);
  expect(treeNearClearing(game, world, site, [west, east])).toBe(west);
});

it.each(["level", "unknown", "lower"] as const)("breaks pad ties with %s footing", (bank) => {
  const { game, world } = forest(9173, [westPad, eastPad], false, bank);
  expect(treeNearClearing(game, world, site, [west, east])).toBe(bank === "level" ? east : west);
});

it("keeps the higher pad score ahead of a level ring", () => {
  const { game, world } = forest(9173, [westPad, extraWestPad, eastPad], false, "level");
  const previous = (game as unknown as { journeyCell: (p: Vec3) => unknown }).journeyCell.bind(
    game,
  );
  const samples: Vec3[] = [];
  Object.assign(game, {
    journeyCell: (p: Vec3) => {
      if (p.x === east.x + 1 && p.z === east.z + 1 && p.y === 64) samples.push(p);
      return previous(p);
    },
  });
  expect(treeNearClearing(game, world, site, [east, west])).toBe(west);
  expect(samples).toHaveLength(0);
});

it("retains the only suitable pad even when its surrounding bank is shaded", () => {
  const { game, world } = forest(10399, [westPad]);
  expect(treeNearClearing(game, world, site, [east, west])).toBe(west);
});
