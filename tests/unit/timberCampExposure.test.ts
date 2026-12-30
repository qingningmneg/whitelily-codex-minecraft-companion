import { expect, it } from "vitest";
import {
  campSurveyFields,
  chooseTimberCamp,
  treeNearClearing,
} from "../../src/companion/timberCamp.js";
import type { Vec3 } from "../../src/domain/types.js";
import type { MinecraftPort } from "../../src/minecraft/minecraftPort.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";

const site = { x: 65, y: 65, z: 100, width: 15, depth: 16 };
const west = { x: 94, y: 65, z: 100 };
const east = { x: 108, y: 65, z: 100 };

function banks(kind: "exposed" | "shade" | "missing" | "leaves" | "steep" | "high") {
  const game = new FakeMinecraftPort();
  const world = game.world;
  Object.assign(world, {
    botPosition: { x: 100.5, y: 65, z: 100.5 },
    ownerPosition: { x: 65.5, y: 65, z: 98.5 },
    worldSpawn: { x: 0, y: 65, z: 0 },
    weather: "clear",
    timeOfDay: 9500,
    health: 20,
    nearbyHostiles: [],
    inventorySummary: [{ name: "oak_log", count: 30 }],
  });
  let reads = 0;
  Object.assign(game, {
    journeyCell: ({ x, y, z }: Vec3) => {
      reads++;
      const centre = [west, east].some(
        (c) => Math.abs(x - c.x) + Math.abs(z - c.z) <= 1 || (x === c.x && z === 102),
      );
      // Both pads have full sky. Elsewhere the same bright sample at y=67
      // overlooks a lower bank. Only the western bank changes between cases.
      const risk = !centre && x < 100;
      const groundY = centre
        ? 64
        : risk && kind === "steep"
          ? 59
          : risk && kind === "high"
            ? 67
            : 60;
      if (risk && kind === "missing" && y <= 61) return;
      const ground = y <= groundY;
      return {
        name: ground ? (risk && kind === "leaves" ? "oak_leaves" : "dirt") : "air",
        ground,
        clear: !ground,
        sky: risk && kind === "shade" && y === 62 ? 13 : 15,
      };
    },
  });
  return { game, world, reads: () => reads };
}

it("uses the selected rank even after a rejected first choice without reading terrain again", () => {
  const f = banks("exposed");
  const options = chooseTimberCamp(f.game, f.world, site, []);
  const reads = f.reads();
  expect(options).toEqual([west, east]);
  const fields = campSurveyFields(options, options[1]!);
  expect(fields).toMatchObject({
    pickRank: 2,
    pickCrown: "clear",
    pickShade: 0,
    pickExitMask: 0,
    pickLevelMask: 0,
    pickFlank: 8,
    altARank: 1,
    altACrown: "clear",
    altADx: -14,
    altADy: 0,
    altADz: 0,
  });
  expect(fields).not.toHaveProperty("altBRank");
  expect(fields).not.toHaveProperty("pickDx");
  expect(campSurveyFields(options, { ...east })).toEqual({});
  expect(f.reads()).toBe(reads);
  expect(options).toEqual([west, east]);
});

it("retains the nearer site when both lower banks have exposed headroom", () => {
  const f = banks("exposed");
  expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual([west, east]);
});
it.each([
  ["sheep", 2.2, 0, 0.74, true],
  ["player", 2.2, 0, 0.74, true],
  ["player", 0.5, 2, 0.5, true],
  ["item", 2.2, 0, 0.74, false],
  ["sheep", 2.32, 0, 0.74, false],
  ["sheep", 2.2, 2, 0.74, false],
] as const)("screens the full camp against %s at offset %s/%s/%s", (kind, x, y, z, blocked) => {
  const f = banks("exposed");
  Object.assign(f.game, { currentBotEntityId: () => 9 });
  const position = { x: west.x + x, y: west.y + y, z: west.z + z };
  f.world.nearbyEntities = [
    { id: 9, kind: "player", position: west },
    { id: 8, kind, position },
  ];
  expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual(blocked ? [east] : [west, east]);
});
it.each([true, false])(
  "prefers a level north landing only with a connected return strip (%s)",
  (connected) => {
    const f = banks("exposed");
    const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
    Object.assign(f.game, {
      journeyCell: (p: Vec3) => {
        const dx = p.x - east.x,
          dz = p.z - east.z;
        if ((dx === 0 && dz === -2) || (connected && dx === 1 && (dz === -1 || dz === -2))) {
          const ground = p.y < 65;
          return { name: ground ? "dirt" : "air", ground, clear: !ground, sky: 15 };
        }
        return read(p);
      },
    });
    const options = chooseTimberCamp(f.game, f.world, site, []);
    expect(options.filter((p) => p.z === 100 && (p.x === east.x || p.x === west.x))).toEqual(
      connected ? [east, west] : [west, east],
    );
    expect(f.reads()).toBeLessThan(15000);
  },
);
it.each(["shade", "missing", "leaves", "steep", "high"] as const)(
  "ranks %s terrain below a dry exposed bank without adding sites",
  (kind) => {
    const f = banks(kind);
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual([east, west]);
    expect(f.reads()).toBeLessThan(15000);
  },
);
it("compares already screened logging roots by the light at actual head height", () => {
  const f = banks("shade");
  f.world.timeOfDay = 6500;
  expect(treeNearClearing(f.game, f.world, site, [west, east])).toBe(east);
  expect(f.reads()).toBeLessThan(1800);
  f.world.weather = "rain";
  expect(treeNearClearing(f.game, f.world, site, [west, east])).toBeUndefined();
});

it.each([
  { from: 101.5, light: 13, first: east, second: west },
  { from: 101.5, light: 15, first: west, second: east },
  { from: 100.5, light: 13, first: west, second: east },
])(
  "uses flank light only to break a survey tie from $from at sky $light",
  ({ from, light, first, second }) => {
    const f = banks("exposed");
    f.world.botPosition = { x: from, y: 65, z: 100.5 };
    const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
    Object.assign(f.game, {
      journeyCell: (p: Vec3) => {
        const cell = read(p);
        // One step off the west-facing axis, outside the even-offset grid.
        if (p.x !== west.x - 2 || p.z !== west.z - 1) return cell;
        const ground = p.y < 65;
        return {
          name: ground ? "dirt" : "air",
          clear: !ground,
          ground,
          sky: p.y === 66 ? light : 15,
        };
      },
    });
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual([first, second]);
    expect(f.reads()).toBeLessThan(15000);
  },
);

// Check the bank beyond each potential post before placing the camp.
it.each([
  { dx: 2, dz: 0, top: 66, from: 101.5, preferred: true },
  { dx: -2, dz: 0, top: 66, from: 101.5, preferred: true },
  { dx: 0, dz: -2, top: 66, from: 101.5, preferred: true },
  { dx: 2, dz: 0, top: 65, from: 101.5, preferred: false },
  { dx: 2, dz: 0, top: 66, from: 100.5, preferred: false },
  { dx: 2, dz: 0, top: 67, from: 101.5, preferred: false },
  { dx: 2, dz: -1, top: 66, from: 101.5, preferred: false },
  { dx: 0, dz: 2, top: 66, from: 101.5, preferred: false },
])(
  "uses a two-high bank only on a survey tie at $dx,$dz up to $top from $from",
  ({ dx, dz, top, from, preferred }) => {
    const f = banks("exposed");
    f.world.botPosition = { x: from, y: 65, z: 100.5 };
    const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
    Object.assign(f.game, {
      journeyCell: (p: Vec3) => {
        if (p.x !== east.x + dx || p.z !== east.z + dz) return read(p);
        const ground = p.y <= top;
        return { name: ground ? "stone" : "air", ground, clear: !ground, sky: ground ? 0 : 15 };
      },
    });
    const sites = chooseTimberCamp(f.game, f.world, site, []);
    expect(sites).toEqual(dz === 2 ? [west] : preferred ? [east, west] : [west, east]);
    expect(f.reads()).toBeLessThan(15000);
  },
);

// Roof and near-canopy samples include offsets missed by the two-block shade grid.
it.each([
  { x: 2, z: 1, y: 2, other: "air", promote: true },
  { x: -2, z: -1, y: 2, other: "air", promote: true },
  { x: -1, z: 1, y: 3, other: "air", promote: true },
  { x: 2, z: 2, y: 4, other: "air", promote: true },
  { x: 2, z: 0, y: 2, other: "stone", promote: true },
  { x: 2, z: 1, y: 2, other: "unknown", promote: false },
  { x: 2, z: 1, y: 2, other: "birch_leaves", promote: false },
  { x: 2, z: 1, y: 5, other: "air", promote: false },
  { x: 3, z: 1, y: 2, other: "air", promote: false },
])(
  "checks the upper edge of both camps at $x,$y,$z with $other on the other bank",
  ({ x, y, z, other, promote }) => {
    const f = banks("exposed");
    const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
    Object.assign(f.game, {
      journeyCell: (p: Vec3) => {
        const base = read(p);
        if (p.y !== west.y + y || p.z !== west.z + z) return base;
        const solid = (name: string) => ({ name, ground: true, clear: false, sky: 0 });
        if (p.x === west.x + x) return solid("oak_leaves");
        if (p.x !== east.x - x || other === "air") return base;
        return other === "unknown" ? undefined : solid(other);
      },
    });
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual(
      promote ? [east, west] : [west, east],
    );
    expect(f.reads()).toBeLessThan(15000);
    f.world.weather = "rain";
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual([]);
    f.world.weather = "clear";
    f.world.timeOfDay = 11600;
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual([]);
  },
);

it.each(["flank", "bank", "distance", "unknown", "partial"] as const)(
  "retains survey protections when comparing leaf exposure (%s)",
  (condition) => {
    const f = banks("exposed");
    if (condition === "distance") f.world.botPosition = { x: 99.5, y: 65, z: 100.5 };
    const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
    Object.assign(f.game, {
      journeyCell: (p: Vec3) => {
        if (p.y === 67 && p.x === west.x + 2 && p.z === west.z + 1)
          return { name: "oak_leaves", ground: true, clear: false, sky: 0 };
        if (condition === "flank" && p.x === east.x + 2 && p.z === east.z + 1 && p.y === 66)
          return { name: "air", ground: false, clear: true, sky: 12 };
        if (condition === "bank" && p.x === west.x - 2 && p.z === west.z && p.y <= 66)
          return { name: "stone", ground: true, clear: false, sky: 0 };
        if (
          p.y === 67 &&
          p.z === west.z - 1 &&
          ((condition === "unknown" && p.x === east.x - 2) ||
            (condition === "partial" && p.x === west.x - 2))
        )
          return;
        return read(p);
      },
    });
    expect(chooseTimberCamp(f.game, f.world, site, [])).toEqual(
      condition === "partial" ? [east, west] : [west, east],
    );
  },
);

// Same axial bank and same head-height light loss on both pads. The west
// extension has no lower block, so it cannot contain a drop at foot height.
it.each([
  { dx: 2, dz: -1, kind: "full", promote: true },
  { dx: -2, dz: 1, kind: "full", promote: true },
  { dx: -1, dz: -2, kind: "full", promote: true },
  { dx: 1, dz: -2, kind: "path", promote: false },
  { dx: 2, dz: 1, kind: "partial", promote: false },
  { dx: 2, dz: 1, kind: "unknown", promote: false },
  { dx: 2, dz: 1, kind: "leaves", promote: false },
  { dx: 2, dz: 1, kind: "isolated", promote: false },
  { dx: 2, dz: 1, kind: "farther", promote: false },
  { dx: 2, dz: 1, kind: "swap", promote: false },
])("compares $kind extensions at $dx,$dz only on survey ties", ({ dx, dz, kind, promote }) => {
  const f = banks("exposed");
  const from = { x: kind === "farther" ? 100 : 101, y: 65, z: 100 };
  f.world.botPosition = { ...from, x: from.x + 0.5, z: 100.5 };
  const read = (f.game as MinecraftPort).journeyCell!.bind(f.game);
  Object.assign(f.game, {
    journeyCell: (p: Vec3) => {
      const c = p.x < 101 ? west : east;
      const x = p.x - c.x;
      const z = p.z - c.z;
      const axis = Math.abs(dx) === 2 ? x === dx && !z : !x && z === dz;
      const stone = { name: "stone", ground: true, clear: false, sky: 0 };
      if (kind !== "isolated" && axis && p.y <= 66) return stone;
      const opposite = kind === "swap" && x === dx && z === -dz;
      if (!opposite && !(x === dx && z === dz)) return read(p);
      if (p.y === 66) return stone;
      if (opposite ? c !== west : c !== east) return read(p);
      if (p.y === 67 && kind === "unknown") return;
      if (p.y === 67 && kind === "leaves") return { ...stone, name: "oak_leaves" };
      if (p.y > 66) return read(p);
      if (kind === "path") return { ...stone, name: "dirt_path" };
      if (kind === "partial") return { ...stone, ground: false };
      return stone;
    },
  });
  expect(chooseTimberCamp(f.game, f.world, site, [from])).toEqual(
    promote ? [east, west] : [west, east],
  );
  expect(f.reads()).toBeLessThan(15000);
});
