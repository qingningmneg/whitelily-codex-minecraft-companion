import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, it, expect, vi } from "vitest";
import type { Bot } from "mineflayer";
import pathfinderPackage from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  probePath,
  campMovements,
  visibleTarget,
  corridorGoal,
  dryFeetCell,
} from "../../src/minecraft/explorationNavigation.js";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";

const require = createRequire(import.meta.url);
function fixture() {
  const version = "1.21.5",
    registry = require("minecraft-data")(version);
  const World = require("prismarine-world")(version),
    Chunk = require("prismarine-chunk")(version);
  const world = new World().sync;
  world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }), false);
  const set = (x: number, y: number, z: number, name: string) =>
    world.setBlockStateId(new Vec3(x, y, z), registry.blocksByName[name].defaultState);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) set(x, 63, z, "stone");
  const bot = Object.assign(new EventEmitter(), {
    _client: new EventEmitter(),
    world,
    registry,
    entities: {},
    inventory: { items: () => [] },
    game: { minY: -64, height: 384 },
    entity: { position: new Vec3(5.5, 64, 5.5), height: 1.8, onGround: true },
    blockAt: (p: Vec3) => world.getBlock(p),
    clearControlStates: vi.fn(),
  }) as unknown as Bot;
  pathfinderPackage.pathfinder(bot);
  const policy = () =>
    Object.assign(new pathfinderPackage.Movements(bot), {
      canDig: false,
      allowParkour: false,
      scafoldingBlocks: [],
    });
  return { bot, set, policy };
}
describe("installed Java 1.21.5 resource navigation dependencies", () => {
  it("finds a dry camp detour in one search when the shortest path crosses a fern", async () => {
    const { bot, set, policy } = fixture();
    const from = new Vec3(5, 64, 5),
      to = new Vec3(10, 64, 5);
    set(7, 64, 5, "fern");
    const reason = vi.fn(() => {
      throw Error("observer failed");
    });
    expect(await probePath(bot, from, to, policy(), () => {}, reason)).toBe("blocked");
    expect(reason).toHaveBeenCalledWith("dryRecheckBlocked");
    const search = vi.spyOn(bot.pathfinder, "getPathFromTo");
    const result = await probePath(
      bot,
      from,
      to,
      () => campMovements(bot, policy()),
      () => {},
    );
    expect(search).toHaveBeenCalledTimes(1);
    if (typeof result === "string") throw Error(result);
    expect(result.length).toBeLessThanOrEqual(11);
    expect(result.some((p) => p.z !== 5)).toBe(true);
    expect(corridorGoal(bot, to, result, policy()).isValid()).toBe(true);
    set(10, 64, 5, "water");
    expect(
      await probePath(
        bot,
        from,
        to,
        () => campMovements(bot, policy()),
        () => {},
      ),
    ).toBe("blocked");
    expect(search).toHaveBeenCalledTimes(1);
  });
  it("checks both corners before committing to a diagonal under a low canopy", async () => {
    const { bot, set, policy } = fixture();
    const from = new Vec3(5, 64, 5);
    const to = new Vec3(13, 64, 4);
    for (let x = 7; x <= 10; x++) set(x, 65, 5, "oak_leaves");
    const search = vi.spyOn(bot.pathfinder, "getPathFromTo");
    const result = await probePath(
      bot,
      from,
      to,
      () => campMovements(bot, policy()),
      () => {},
    );
    expect(search).toHaveBeenCalledTimes(1);
    if (typeof result === "string") throw Error(result);
    expect(result.length).toBeLessThanOrEqual(11);
    for (const [i, p] of result.entries()) {
      if (i === 0) continue;
      const previous = result[i - 1]!;
      bot.entity.position.set(previous.x + 0.5, previous.y, previous.z + 0.5);
      const goal = corridorGoal(bot, p, [previous, p], policy());
      expect(goal.isValid()).toBe(true);
      bot.entity.position.set(p.x + 0.5, p.y, p.z + 0.5);
      expect(goal.isValid()).toBe(true);
    }
  });
  it("keeps a checked ice-to-dirt_path corridor valid at the measured 15/16 foot height", async () => {
    const { bot, set, policy } = fixture();
    const route = [
      [5, 5],
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 9],
      [8, 10],
      [8, 11],
    ].map(([x, z]) => new Vec3(x!, 64, z!));
    route.forEach((p, i) => set(p.x, 63, p.z, i >= 1 && i <= 3 ? "dirt_path" : "ice"));
    const goal = corridorGoal(bot, route.at(-1)!, route, policy());
    bot.entity.position = new Vec3(5.6561566825589, 63.9375, 6.57395069902744);
    expect(goal.isValid()).toBe(true);
    const resumed = await probePath(
      bot,
      bot.entity.position.floored(),
      route.at(-1)!,
      policy,
      () => {},
    );
    if (typeof resumed === "string") throw new Error(resumed);
    expect(resumed[0]).toEqual({ ...route[1] });
    expect(corridorGoal(bot, route.at(-1)!, resumed, policy()).isValid()).toBe(true);
    for (let i = 2; i < route.length; ++i) {
      bot.entity.position = route[i]!.offset(0.5, i <= 3 ? -1 / 16 : 0, 0.5);
      expect(goal.isValid()).toBe(true);
    }
    set(6, 64, 7, "water");
    expect(goal.isValid()).toBe(false);
  });
  it("corrects only grounded live feet on the exact supported partial surface at a loaded chunk edge", () => {
    const { bot, set } = fixture();
    const at = new Vec3(15.99, 63.9375, 5.5);
    bot.entity.position = at;
    for (const name of ["dirt_path", "farmland"]) {
      set(15, 63, 5, name);
      expect(dryFeetCell(bot, { ...at })).toEqual({ x: 15, y: 64, z: 5 });
      expect(dryFeetCell(bot, at.offset(-0.01, 0, 0)).y).toBe(63);
      bot.entity.onGround = false;
      expect(dryFeetCell(bot, at).y).toBe(63);
      bot.entity.onGround = true;
      bot.entity.position = at.offset(0, -0.01, 0);
      expect(dryFeetCell(bot, bot.entity.position).y).toBe(63);
      bot.entity.position = at;
    }
    for (const name of ["grass_block", "stone_slab", "water", "air"]) {
      set(15, 63, 5, name);
      expect(dryFeetCell(bot, at).y).toBe(63);
    }
    bot.entity.position = new Vec3(16, 63.9375, 5.5);
    expect(dryFeetCell(bot, bot.entity.position)).toEqual({ x: 16, y: 63, z: 5 });
  });
  it("keeps the raw cell when the live support or collision shape cannot be verified", () => {
    const { bot, set } = fixture();
    set(5, 63, 5, "dirt_path");
    const entity = Object.assign(bot.entity, {
      position: new Vec3(5.5, 63.9375, 5.5),
      isInWater: true,
    });
    const read = () => dryFeetCell(bot, entity.position).y;
    expect(read()).toBe(63);
    entity.isInWater = false;
    const block = bot.blockAt(entity.position.floored())!;
    const lookup = vi.spyOn(bot, "blockAt").mockReturnValue(block);
    block.isWaterlogged = true;
    expect(read()).toBe(63);
    block.isWaterlogged = false;
    block.shapes = [[0, 0, 0, 1, 1, 1]];
    expect(read()).toBe(63);
    block.shapes = [[0, 0, 0, 1, 15 / 16, 1]];
    expect(read()).toBe(64);
    lookup.mockReturnValue(null);
    expect(read()).toBe(63);
  });
  it("walks between short grass and single snow layers without changing either block", async () => {
    const { bot, set, policy } = fixture();
    const from = new Vec3(5, 64, 5),
      to = new Vec3(8, 64, 5);
    set(5, 64, 5, "short_grass");
    set(6, 64, 5, "snow");
    set(7, 64, 5, "short_grass");
    set(8, 64, 5, "snow");
    const route = await probePath(bot, from, to, policy(), () => {});
    if (typeof route === "string") throw Error(route);
    expect(route).toHaveLength(4);
    const goal = corridorGoal(bot, to, route, policy());
    expect(goal.isValid()).toBe(true);
    expect(bot.blockAt(from)?.name).toBe("short_grass");
    expect(bot.blockAt(to)?.getProperties().layers).toBe("1");
    const snow = bot.blockAt(to)!;
    bot.world.setBlockStateId(to, snow.stateId + 1);
    // Prismarine reports the same empty boundingBox for *all* snow layers.
    expect(bot.blockAt(to)?.boundingBox).toBe("empty");
    expect(bot.blockAt(to)?.shapes).not.toHaveLength(0);
    expect(goal.isValid()).toBe(false);
    expect(await probePath(bot, from, to, policy(), () => {})).toBe("blocked");
  });
  it("does not infer dry footing from empty collision shapes alone", async () => {
    const { bot, set, policy } = fixture();
    const at = new Vec3(5, 64, 5);
    const probe = () => probePath(bot, at, at, policy, () => {});
    for (const name of [
      "water",
      "lava",
      "bubble_column",
      "powder_snow",
      "fire",
      "tall_grass",
      "wheat",
    ]) {
      set(5, 64, 5, name);
      expect(await probe(), name).toBe("blocked");
    }
    set(5, 64, 5, "short_grass");
    set(5, 65, 5, "short_grass");
    expect(await probe()).toBe("blocked");
    set(5, 65, 5, "air");
    set(5, 63, 5, "magma_block");
    expect(await probe()).toBe("blocked");
    set(5, 63, 5, "stone");
    const read = bot.blockAt.bind(bot);
    vi.spyOn(bot, "blockAt").mockImplementation((p) => {
      const block = read(p);
      if (block?.name === "short_grass") block.isWaterlogged = true;
      return block;
    });
    expect(await probe()).toBe("blocked");
  });
  it.each(["toBreak", "toPlace", "parkour"] as const)(
    "rejects a %s step even when both endpoints have passable ground cover",
    async (operation) => {
      const { bot, set, policy } = fixture();
      const from = new Vec3(5, 64, 5),
        to = new Vec3(6, 64, 5);
      set(5, 64, 5, "snow");
      set(6, 64, 5, "short_grass");
      const movements = policy();
      const neighbors = movements.getNeighbors.bind(movements);
      movements.getNeighbors = (node) =>
        neighbors(node).map((step) => {
          if (operation === "parkour") step.parkour = true;
          else step[operation].push(node);
          return step;
        });
      expect(await probePath(bot, from, to, movements, () => {})).toBe("blocked");
    },
  );
  it("uses the live A* generator and stops a previously approved corridor as soon as it becomes hazardous", async () => {
    const { bot, set, policy } = fixture();
    const from = new Vec3(5, 64, 5),
      to = new Vec3(9, 64, 5);
    const result = await probePath(bot, from, to, policy(), () => {});
    if (typeof result === "string") throw Error(result);
    expect(result).toHaveLength(5);
    expect(bot.pathfinder.goal).toBeNull();
    const goal = corridorGoal(bot, to, result, policy());
    expect(goal.isValid()).toBe(true);
    bot.entity.position = new Vec3(5.5, 64, 8.5);
    expect(goal.isValid()).toBe(false);
    bot.entity.position = from;
    set(7, 64, 5, "lava");
    expect(goal.isValid()).toBe(false);
  });
  it("checks the actual voxel raycast through air and behind an intervening wall", () => {
    const { bot, set } = fixture();
    const target = new Vec3(7, 64, 5);
    set(7, 64, 5, "iron_ore");
    expect(visibleTarget(bot, target)).toBe(true);
    set(6, 65, 5, "stone");
    expect(visibleTarget(bot, target)).toBe(false);
    set(6, 65, 5, "air");
    set(7, 64, 5, "wheat");
    expect(visibleTarget(bot, target)).toBe(true);
  });
  it("accepts any suitable harvest tool from the current registry only with a complete inventory", () => {
    const { bot } = fixture();
    const reader = new MineflayerResourceReader(bot, () => true);
    const inventory = {
      complete: true,
      items: [{ name: "diamond_pickaxe", count: 1 }],
      equipment: [],
      observedAt: new Date().toISOString(),
    };
    try {
      expect(reader.toolForBlock("iron_ore", inventory)).toBe("ready");
      expect(reader.toolForBlock("iron_ore", { ...inventory, complete: false })).toBe("unknown");
      expect(
        reader.toolForBlock("iron_ore", {
          ...inventory,
          items: [{ name: "wooden_pickaxe", count: 1 }],
        }),
      ).toBe("missing");
    } finally {
      reader.close();
    }
  });
});
