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
  noteCorridorReset,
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
  describe("an SDK search reset during an approved dry walk", () => {
    function walking() {
      const { bot, policy, set } = fixture();
      // Two diagonals, with a straight step between them. The SDK must
      // rebuild Move objects when terrain changes during a walk.
      const route = [
        new Vec3(5, 64, 5),
        new Vec3(4, 64, 6),
        new Vec3(4, 64, 7),
        new Vec3(3, 64, 8),
      ];
      const moves = policy();
      const goal = corridorGoal(bot, route.at(-1)!, route, moves);
      bot.pathfinder.setGoal(goal);
      bot.on("path_reset", (reason) => noteCorridorReset(goal, reason));
      const search = () => bot.pathfinder.getPathTo(moves, goal);
      const initial = search();
      expect(initial.status).toBe("success");
      expect(initial.path).toHaveLength(3);
      const enter = (x: number, z: number) => {
        bot.entity.position = new Vec3(x + 0.5, 64, z + 0.5);
        expect(goal.isValid()).toBe(true);
      };
      return { bot, route, goal, moves, enter, search, set };
    }

    it("restarts from a diagonal crossing when the SDK itself invalidates a loaded path", () => {
      const { bot } = walking();
      Object.assign(bot, {
        version: "1.21.5",
        controlState: {},
        look: vi.fn(),
        setControlState: vi.fn(),
        physics: require("prismarine-physics").Physics(bot.registry, bot.world),
      });
      Object.assign(bot.inventory, { slots: [] });
      Object.assign(bot.entity, { velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, effects: {} });
      const updates: string[] = [];
      const resets: string[] = [];
      bot.on("path_update", (result) => updates.push(result.status + "/" + result.path.length));
      bot.on("path_reset", (reason) => resets.push(reason));
      bot.emit("physicsTick");
      expect(updates).toEqual(["success/3"]);
      bot.entity.position = new Vec3(5.08, 64, 6.12);
      bot.emit("chunkColumnLoad", new Vec3(16, 0, 0));
      expect(resets).toEqual(["chunk_loaded"]);
      bot.emit("physicsTick");
      expect(updates).toEqual(["success/3", "success/3"]);
    });

    it.each([
      [5, 6, 0],
      [4, 5, 0],
      [4, 6, 1],
    ] as const)("keeps only the remaining edges from live cell %s,%s", (x, z, progress) => {
      const { bot, route, enter, search } = walking();
      enter(x, z);
      bot.emit("path_reset", "chunk_loaded");
      const resumed = search();
      expect(resumed.status).toBe("success");
      expect(resumed.path.map((p) => [p.x, p.y, p.z])).toEqual(
        route.slice(progress + 1).map((p) => [p.x + 0.5, p.y, p.z + 0.5]),
      );
      expect(search().path).toHaveLength(0);
    });

    it("refuses a start from a different A* target even if its coordinates match", () => {
      const { bot, moves, enter } = walking();
      enter(4, 6);
      bot.emit("path_reset", "block_updated");
      const other = new pathfinderPackage.goals.GoalBlock(3, 64, 8);
      expect(bot.pathfinder.getPathTo(moves, other).path).toHaveLength(0);
    });

    it.each(["goal_updated", "movements_updated", "path_stop", "stop", "foreign_search"] as const)(
      "discards a pending restart on %s even after restoring the old walk",
      (event) => {
        const { bot, moves, enter, goal, search } = walking();
        enter(4, 6);
        bot.emit("path_reset", "chunk_loaded");
        noteCorridorReset(goal, event);
        bot.pathfinder.setGoal(null);
        bot.pathfinder.setMovements(moves);
        bot.pathfinder.setGoal(goal);
        expect(search().path).toHaveLength(0);
      },
    );

    it("retains the next checked endpoint if the SDK resets again on a later edge", () => {
      const { bot, enter, search } = walking();
      enter(4, 6);
      bot.emit("path_reset", "block_updated");
      expect(search().path).toHaveLength(2);
      enter(4, 7);
      enter(3, 7);
      bot.emit("path_reset", "chunk_loaded");
      const result = search();
      expect(result.status).toBe("success");
      expect(result.path.map((p) => [p.x, p.y, p.z])).toEqual([[3.5, 64, 8.5]]);
    });

    it.each([
      "noReset",
      "otherGoal",
      "offCourse",
      "jump",
      "wetCorner",
      "unsafe",
      "stuck",
      "policy",
      "airborne",
      "wrongCell",
      "tampered",
    ] as const)("does not adopt a restart under %s", (reason) => {
      const { bot, enter, search, goal, set, moves } = walking();
      if (reason === "offCourse") {
        bot.entity.position = new Vec3(10.5, 64, 10.5);
        expect(goal.isValid()).toBe(false);
      }
      if (reason === "jump") enter(4, 7);
      else enter(4, 6);
      if (reason !== "noReset")
        bot.emit("path_reset", reason === "stuck" ? "stuck" : "chunk_loaded");
      if (reason === "wetCorner") set(5, 64, 6, "water");
      if (reason === "unsafe") goal.isValid = () => false;
      if (reason === "otherGoal") bot.pathfinder.setGoal(null);
      if (reason === "policy") bot.pathfinder.setMovements(new pathfinderPackage.Movements(bot));
      if (reason === "airborne") bot.entity.onGround = false;
      if (reason === "wrongCell" || reason === "tampered") {
        const MoveClass = require("mineflayer-pathfinder/lib/move.js");
        const node = new MoveClass(4, 64, reason === "wrongCell" ? 7 : 6, 0, 0);
        goal.heuristic(node);
        if (reason === "tampered") node.toBreak.push(node);
        expect(moves.getNeighbors(node)).toHaveLength(0);
        return;
      }
      expect(search().path).toHaveLength(0);
    });
  });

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

describe("an issued one-block ascent reset at the lip of its landing", () => {
  function ascent(dx = 1, dz = 0) {
    const { bot, set, policy } = fixture();
    const from = bot.entity.position.floored();
    const to = from.offset(dx, 1, dz);
    set(to.x, to.y - 1, to.z, "stone");
    Object.assign(bot, {
      version: "1.21.5",
      controlState: {},
      look: vi.fn(),
      setControlState: vi.fn(),
      physics: require("prismarine-physics").Physics(bot.registry, bot.world),
    });
    Object.assign(bot.inventory, { slots: [] });
    Object.assign(bot.entity, {
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      effects: {},
      width: 0.6,
    });
    const moves = policy();
    let forbidden: "toBreak" | "toPlace" | "parkour" | undefined;
    const sdkNeighbors = moves.getNeighbors.bind(moves);
    moves.getNeighbors = (node) => {
      const steps = sdkNeighbors(node);
      for (const step of steps) {
        if (step.x !== to.x || step.y !== to.y || step.z !== to.z) continue;
        if (forbidden === "parkour") step.parkour = true;
        else if (forbidden) step[forbidden].push(node);
      }
      return steps;
    };
    const goal = corridorGoal(bot, to, [from, to], moves);
    bot.pathfinder.setGoal(goal);
    const resets: string[] = [];
    bot.on("path_reset", (reason) => {
      resets.push(reason);
      noteCorridorReset(goal, reason);
    });
    // Snapshot coordinates before the SDK consumes the path or centers the neighbors.
    const updates: unknown[] = [];
    bot.on("path_update", ({ status, path }) => {
      updates.push([
        status,
        path.map((p) => [p.x, p.y, p.z, p.toBreak.length, p.toPlace.length, p.parkour]),
      ]);
    });
    const expected = ["success", [[to.x + 0.5, to.y, to.z + 0.5, 0, 0, false]]];
    const issue = () => {
      bot.emit("physicsTick");
      expect(updates).toEqual([expected]);
    };
    const land = (gap = 0.125) => {
      bot.entity.onGround = true;
      bot.entity.position = from.offset(0.5 + dx * (0.5 - gap), 1, 0.5 + dz * (0.5 - gap));
      expect(bot.entity.position.floored()).toEqual(from.offset(0, 1, 0));
    };
    const reset = () => {
      // Change an adjacent block without changing either checked column.
      const p = to.offset(-dz, -1, dx);
      const oldBlock = bot.blockAt(p)!;
      set(p.x, p.y, p.z, "dirt");
      bot.emit("blockUpdate", oldBlock, bot.blockAt(p)!);
      expect(resets).toEqual(["block_updated"]);
    };
    const search = () => bot.pathfinder.getPathTo(moves, goal);
    const corrupt = (op: NonNullable<typeof forbidden>) => {
      forbidden = op;
    };
    return {
      bot,
      set,
      from,
      to,
      moves,
      goal,
      issue,
      land,
      reset,
      search,
      corrupt,
      updates,
      expected,
    };
  }

  it.each([
    [1, 0, 0.299, true],
    [-1, 0, 0.125, false],
    [0, 1, 0.125, true],
    [0, -1, 0.299, false],
  ] as const)("continues only the issued endpoint toward %s,%s", (dx, dz, gap, airborne) => {
    const { bot, from, to, moves, goal, issue, land, reset, search, updates, expected } = ascent(
      dx,
      dz,
    );
    issue();
    if (airborne) {
      bot.entity.onGround = false;
      bot.entity.position = from.offset(0.5 + dx * 0.25, 1.125, 0.5 + dz * 0.25);
      expect(goal.isValid()).toBe(true);
    }
    land(gap);
    reset();
    const expand = moves.getNeighbors.bind(moves);
    const offered: number[][] = [];
    moves.getNeighbors = (node) => {
      const steps = expand(node);
      for (const p of steps) offered.push([p.x, p.y, p.z]);
      return steps;
    };
    bot.emit("physicsTick");
    expect(updates).toEqual([expected, expected]);
    expect(offered).toEqual([[to.x, to.y, to.z]]);
    expect(search().path).toHaveLength(0);
  });

  it.each([
    "no reset",
    "chunk reset",
    "airborne",
    "no overlap",
    "wrong edge",
    "above landing",
    "off course",
    "takeoff head",
    "overhanging side",
    "wrong width",
    "at boundary",
    "missing support",
    "slab",
    "low ceiling",
    "water",
    "submerged",
    "foreign search",
    "replaced goal",
    "replaced movements",
    "toBreak",
    "toPlace",
    "parkour",
  ] as const)("denies an ascent restart with %s", (reason) => {
    const { bot, set, to, moves, issue, land, reset, search, corrupt, goal } = ascent();
    issue();
    land(reason === "no overlap" ? 0.301 : reason === "at boundary" ? 0.3 : 0.125);
    if (reason === "chunk reset") bot.emit("path_reset", "chunk_loaded");
    else if (reason !== "no reset") reset();
    if (reason === "takeoff head") set(to.x - 1, to.y + 1, to.z, "stone");
    if (reason === "overhanging side") bot.entity.position.z += 0.25;
    if (reason === "wrong width") bot.entity.width = 0.5;
    if (reason === "airborne") bot.entity.onGround = false;
    if (reason === "wrong edge") bot.entity.position.x -= 0.75;
    if (reason === "above landing") bot.entity.position.y += 0.125;
    if (reason === "off course") {
      bot.entity.position.z++;
      expect(goal.isValid()).toBe(false);
      land();
    }
    if (reason === "missing support") set(to.x, to.y - 1, to.z, "air");
    if (reason === "slab") set(to.x, to.y - 1, to.z, "stone_slab");
    if (reason === "low ceiling") set(to.x, to.y + 1, to.z, "stone");
    if (reason === "water") set(to.x, to.y, to.z, "water");
    if (reason === "submerged") Object.assign(bot.entity, { isInWater: true });
    if (reason === "foreign search" || reason === "replaced goal") {
      const other = new pathfinderPackage.goals.GoalBlock(to.x, to.y, to.z);
      if (reason === "foreign search") {
        expect(bot.pathfinder.getPathTo(moves, other).path).toHaveLength(0);
        return;
      }
      bot.pathfinder.setGoal(other);
    }
    if (reason === "replaced movements")
      bot.pathfinder.setMovements(new pathfinderPackage.Movements(bot));
    if (reason === "toBreak" || reason === "toPlace" || reason === "parkour") corrupt(reason);
    expect(search().path).toHaveLength(0);
  });

  it("cannot invent the first ascent from a reset before the SDK issued it", () => {
    const { bot, land, search } = ascent();
    land();
    bot.emit("path_reset", "block_updated");
    expect(search().path).toHaveLength(0);
  });
});
