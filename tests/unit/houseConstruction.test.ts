import { expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import {
  houseActions,
  reachable,
  runHouseConstruction,
} from "../../src/companion/houseConstruction.js";
import { designHouse, type HouseVoxel } from "../../src/companion/houseDesign.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import { TaskController } from "../../src/companion/taskController.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { HARD_TASK_LIMITS, TaskControllerBudget } from "../../src/safety/taskBudget.js";

const origin = { x: 100, y: 64, z: 100 };
const point = (x: number, y: number, z: number) => ({
  x: origin.x + x,
  y: origin.y + y,
  z: origin.z + z,
});
const key = (p: Vec3) => [p.x, p.y, p.z].join();
const house = designHouse({
  width: 7,
  depth: 7,
  height: 6,
  style: "starter",
  balcony: false,
  garden: false,
  chimney: false,
  skylight: false,
});
const unit: HouseVoxel[] = [{ x: 0, y: 0, z: 0, block: "oak_planks" }];

function setup(plan = house, landingOffsetX = 0, timber = false) {
  const m = new FakeMinecraftPort(),
    cells = new Map<string, string>();
  m.world.ownerPosition = point(-4.5, 0, -4.5);
  m.world.botPosition = point(-1.5, 0, 3.5);
  const stock = new Map<string, number>();
  for (const v of plan) stock.set(v.block, (stock.get(v.block) ?? 0) + 1);
  m.world.inventorySummary = [...stock].map(([name, count]) => ({ name, count }));
  const read = (p: Vec3) => {
    const name = cells.get(key(p)) ?? (p.y < origin.y ? "grass_block" : "air");
    return { name, sky: 15, ground: name !== "air", clear: name === "air" };
  };
  const put = (p: Vec3, name: string) => cells.set(key(p), name);
  Object.assign(m, {
    journeyCell: read,
    followPositions: () => ({ owner: m.world.ownerPosition, bot: m.world.botPosition }),
  });
  vi.spyOn(m, "inspectBlock").mockImplementation(async (position) => ({
    name: read(position).name,
    position,
    properties: {},
  }));
  const move = vi
    .spyOn(m as ScoutContext["minecraft"], "moveTo")
    .mockImplementation(async (p, signal, corridor) => {
      expect(signal.aborted).toBe(false);
      expect(corridor?.length).toBeGreaterThan(1);
      for (const cell of corridor ?? []) {
        expect(read(cell).clear).toBe(true);
        expect(read({ ...cell, y: cell.y - 1 }).ground).toBe(true);
      }
      m.world.botPosition = { x: p.x + 0.5 + landingOffsetX, z: p.z + 0.5, y: p.y };
    });
  const place = vi.spyOn(m, "placeBlock").mockImplementation(async (p, name) => {
    const bot = m.world.botPosition;
    expect(read(p).name).toBe("air");
    expect(
      Math.hypot(bot.x - p.x - 0.5, bot.z - p.z - 0.5, bot.y + 1.62 - p.y - 0.5),
    ).toBeLessThanOrEqual(4.5);
    expect(plan.some((b) => key(point(b.x, b.y, b.z)) === key(p) && b.block === name)).toBe(true);
    const stack = m.world.inventorySummary.find((s) => s.name === name)!;
    expect(stack.count).toBeGreaterThan(0);
    stack.count--;
    put(p, name);
  });
  const budgetBase = new TaskControllerBudget(),
    tasks = new TaskController(budgetBase),
    budget = new TurnToolBudget(budgetBase);
  const store = new ConfirmationStore();
  const executor = new ActionExecutor(
    m,
    new SafetyEngine(store, undefined, (l) => tasks.isLeaseLive(l)),
    store,
    () => "TestOwner",
  );
  const controller = new AbortController();
  const trace = vi.fn();
  const progress = vi.fn(async (_count: number) => {});
  let spawn = point(-100, 0, -100);
  const run = async (blocks = 32, tools = 128, travel = HARD_TASK_LIMITS.maxHorizontalTravel) => {
    const task = tasks.start({
      goal: "按已确认的房屋图纸建造",
      expectedActions: [...houseActions],
      limits: {
        ...HARD_TASK_LIMITS,
        maxBlockChanges: blocks,
        maxToolCalls: tools,
        maxHorizontalTravel: travel,
      },
      stopCondition: "完工或停工",
    });
    const ctx: ScoutContext = {
      minecraft: m,
      executor,
      taskController: tasks,
      budget,
      ownerUsername: "TestOwner",
      worldGeneration: 1,
      taskLease: task.lease,
      isCurrent: () => true,
      signal: controller.signal,
      trace,
      safetyContextProvider: async () => ({
        owner: m.world.ownerPosition!,
        spawn,
        botPosition: m.world.botPosition,
      }),
    };
    const result = await runHouseConstruction(
      ctx,
      origin,
      plan,
      progress,
      timber ? async () => {} : undefined,
    );
    const audit = tasks.budgetSnapshot();
    tasks.stop("completed");
    expect(budget.snapshot().active).toBe(false);
    return { ...result, audit };
  };
  return {
    m,
    read,
    put,
    run,
    move,
    place,
    progress,
    controller,
    trace,
    spawn: (p: Vec3) => {
      spawn = p;
    },
  };
}

it("reports an already matching site without taking credit or consuming material", async () => {
  const f = setup(unit);
  f.put(origin, "oak_planks");
  const r = await f.run();
  expect(r).toMatchObject({ status: "completed", built: 1 });
  expect(r.reply).toContain("原本就");
  expect(r.reply).not.toContain("盖好啦");
  expect(r.audit.blockChanges).toBe(0);
  expect(f.place).not.toHaveBeenCalled();
});

const pair = [2, 3].map((z) => ({ ...unit[0]!, z }));

it.each(["oak_planks", "stone", "stale"])(
  "checks newly occupied cells after the previous placement debit (%s)",
  async (kind) => {
    const f = setup(pair, 0, true);
    const wait = vi.fn(async () => "timer" as const);
    Object.assign(f.m, { waitForPlacementInventory: wait });
    f.progress.mockImplementationOnce(async () => {
      for (const { z } of pair) {
        const p = point(0, 0, z);
        if (f.read(p).clear) f.put(p, kind === "stone" ? "stone" : "oak_planks");
      }
      if (kind === "stale") f.m.world.inventorySummary[0]!.count++;
    });
    const r = await f.run(1, 1);
    expect(f.place).toHaveBeenCalledTimes(1);
    expect(r.audit.blockChanges).toBe(1);
    expect(r.audit.toolCalls).toBe(1);
    if (kind === "oak_planks") {
      expect(r).toMatchObject({ status: "completed", built: 2 });
      expect(r.reply).toContain("本段只放置了 1 块");
      expect(f.m.world.inventorySummary[0]!.count).toBe(1);
    } else {
      expect(r).toMatchObject({ status: "stopped", built: 1 });
      expect(r.reply).toContain(kind === "stone" ? "挡住了" : "背包数量还没同步");
      expect(wait).toHaveBeenCalledTimes(kind === "stone" ? 0 : 24);
    }
  },
);

it.each(["match", "owner", "cancel", "health", "missing", "changed", "spawn", "unloaded"] as const)(
  "rechecks a matching inspection before reporting completion (%s)",
  async (kind) => {
    const f = setup(unit);
    vi.mocked(f.m.inspectBlock).mockImplementationOnce(async (position) => {
      if (kind === "unloaded") return null;
      if (kind !== "missing") f.put(position, "oak_planks");
      if (kind === "owner") f.m.world.ownerPosition = point(0.5, 1, 0.5);
      if (kind === "cancel") f.controller.abort();
      if (kind === "health") f.m.world.health = 8;
      if (kind === "spawn") f.spawn(origin);
      if (kind === "changed") {
        const snapshot = f.m.snapshot.bind(f.m);
        vi.spyOn(f.m, "snapshot").mockImplementationOnce(async (owner) => {
          f.put(position, "air");
          return snapshot(owner);
        });
      }
      return { position, name: "oak_planks", properties: {} };
    });
    const r = await f.run();
    expect(r.status).toBe(kind === "match" ? "completed" : "stopped");
    if (kind === "match") {
      expect(r.built).toBe(1);
      expect(r.reply).toContain("本段未放置");
      expect(r.reply).not.toContain("原本就");
    }
    if (kind === "changed") expect(r.built).toBe(0);
    if (r.built > 0) expect(r.verifiedZero).toBeUndefined();
    expect(f.place).not.toHaveBeenCalled();
    expect(f.m.inspectBlock).toHaveBeenCalledTimes(1);
    expect(r.audit.toolCalls).toBe(0);
  },
);

it("does not chase alternating matches or spend a placement on a retired cell", async () => {
  const f = setup(pair);
  let previous: Vec3 | undefined;
  vi.mocked(f.m.inspectBlock).mockImplementation(async (position) => {
    if (previous) f.put(previous, "air");
    f.put(position, "oak_planks");
    previous = position;
    return { position, name: "oak_planks", properties: {} };
  });
  const r = await f.run();
  expect(r).toMatchObject({ status: "stopped", built: 1 });
  expect(r.reply).toContain("复查");
  expect(f.m.inspectBlock).toHaveBeenCalledTimes(2);
  expect(f.place).not.toHaveBeenCalled();
  expect(r.audit.toolCalls).toBe(0);
});

it.each([0, 1])("rechecks the net oak bill after stock loss with %i spare logs", async (logs) => {
  const floor = Array.from({ length: 5 }, (_, x) => ({ x, y: 0, z: 0, block: "oak_planks" }));
  const f = setup(floor, 0, true);
  f.put(origin, "oak_planks");
  f.m.world.inventorySummary = logs ? [{ name: "oak_log", count: logs }] : [];
  const r = await f.run();
  expect(r).toMatchObject({ status: "stopped", built: 1 });
  expect(r.reply).toContain("1/5");
  expect(r.reply).toContain(logs ? "已有原木够制板" : "还差 1 根橡木原木");
  expect(r.reply).toContain("继续建造");
  expect(r.reply).not.toContain("补齐后");
  expect(r.audit.blockChanges).toBe(0);
  expect(f.place).not.toHaveBeenCalled();
});

it.each([
  ["HOUSE_PLAIN_PLANKS_REQUIRED", "普通橡木板"],
  ["HOUSE_FREE_SLOT_REQUIRED", "快捷栏"],
  ["HOUSE_INVENTORY_CHANGED", "背包"],
])("explains the specific plank selection pause for %s", async (reason, message) => {
  const f = setup(unit);
  f.place.mockRejectedValueOnce(new Error(reason));
  const result = await f.run();
  expect(result.status).toBe("stopped");
  expect(result.reply).toContain(message);
  expect(result.built).toBe(0);
  expect(f.place).toHaveBeenCalledTimes(1);
});

it("prefers one checked straight leg when the nearer click loses reach off centre", async () => {
  const f = setup([{ x: 0, y: 4, z: 1, block: "oak_planks" }], 0.16);
  for (let y = 0; y <= 4; y++) f.put(point(0, y, 0), "oak_planks");
  f.m.world.botPosition = point(4.5, 0, 2.5);
  const result = await f.run();
  expect(result.status, result.reply).toBe("completed");
  expect(f.place).toHaveBeenCalledTimes(1);
  expect(f.move).toHaveBeenCalledTimes(1);
  expect(f.move.mock.calls[0]![2]).toEqual([point(4, 0, 2), point(3, 0, 2), point(2, 0, 2)]);
});

it("keeps the nearer click when travel only covers a single step", async () => {
  const f = setup([{ x: 0, y: 4, z: 1, block: "oak_planks" }]);
  for (let y = 0; y <= 4; y++) f.put(point(0, y, 0), "oak_planks");
  f.m.world.botPosition = point(4.5, 0, 2.5);
  const result = await f.run(32, 128, 1);
  expect(result.status, result.reply).toBe("completed");
  expect(result.audit.horizontalTravel).toBe(1);
  expect(f.move.mock.calls[0]![2]).toEqual([point(4, 0, 2), point(3, 0, 2)]);
  expect(f.place).toHaveBeenCalledTimes(1);
});

it("builds a survival starter with the real executor in bounded, resumable batches", async () => {
  const f = setup();
  let result = await f.run();
  expect(result.built, result.reply).toBe(32);
  expect(result.audit.blockChanges).toBe(32);
  expect(result.status).toBe("stopped");
  for (let round = 0; round < 4 && result.status !== "completed"; round++) {
    const was = result.built;
    result = await f.run();
    expect(result.built, result.reply).toBeGreaterThan(was);
    expect(result.audit.blockChanges).toBeLessThanOrEqual(32);
  }
  expect(result.status, result.reply).toBe("completed");
  expect(result.built).toBe(house.length);
  expect(f.place).toHaveBeenCalledTimes(house.length);
  expect(f.move).toHaveBeenCalled();
  expect(f.progress).toHaveBeenLastCalledWith(house.length);
  expect(f.place.mock.calls.slice(0, 49).every(([p]) => p.y === origin.y)).toBe(true);
  for (const b of house) expect(f.read(point(b.x, b.y, b.z)).name).toBe(b.block);
  expect((await f.run()).audit.toolCalls).toBe(0);
});

it("keeps an open floor in view instead of turning west and straight back east", async () => {
  const plan: HouseVoxel[] = [
    { x: 3, y: 0, z: 3, block: "oak_planks" },
    { x: 5, y: 0, z: 3, block: "oak_planks" },
    { x: 1, y: 0, z: 3, block: "oak_planks" },
    { x: 5, y: 0, z: 5, block: "oak_planks" },
  ];
  const f = setup(plan);
  f.put(point(3, 0, 3), "oak_planks");
  f.m.world.botPosition = point(3.5, 1, 3.5);
  const result = await f.run();
  expect(result.status, result.reply).toBe("completed");
  expect(f.move).not.toHaveBeenCalled();
  expect(f.place.mock.calls.map(([p]) => p)).toEqual([
    point(5, 0, 3),
    point(5, 0, 5),
    point(1, 0, 3),
  ]);
});

it("observes the inventory once between progress and choosing the next tile", async () => {
  const f = setup([...unit, { ...unit[0]!, z: 2 }]);
  f.m.world.botPosition = point(-0.5, 0, 1.5);
  const reads = vi.spyOn(f.m, "snapshot");
  let afterPlacement: number | undefined;
  f.progress.mockImplementation(async (n) => {
    if (n === 1) afterPlacement = reads.mock.calls.length;
  });
  let beforeInspection: number | undefined;
  vi.spyOn(f.m, "inspectBlock").mockImplementation(async (pos) => {
    if (afterPlacement !== undefined) beforeInspection ??= reads.mock.calls.length;
    return { position: pos, name: f.read(pos).name, properties: {} };
  });
  expect(await f.run()).toMatchObject({ status: "completed", built: 2 });
  expect(f.move).not.toHaveBeenCalled();
  expect(afterPlacement).toBeDefined();
  expect(beforeInspection).toBe(afterPlacement! + 1);
});

it("waits on the block material and observes again even on the final tile", async () => {
  const f = setup(unit);
  const wait = vi.fn(async (name: string, before: number, signal: AbortSignal) => {
    expect([name, before, signal.aborted]).toEqual(["oak_planks", 1, false]);
    f.m.world.inventorySummary = [];
    return "hint" as const;
  });
  Object.assign(f.m, { waitForPlacementInventory: wait });
  f.progress.mockImplementation(async () => {
    f.m.world.inventorySummary = [{ name: "oak_planks", count: 1 }];
  });
  const result = await f.run();
  expect(result.status, result.reply).toBe("completed");
  expect(wait).toHaveBeenCalledTimes(1);
  expect(f.place).toHaveBeenCalledTimes(1);
  expect(f.trace).toHaveBeenCalledWith(
    "house_timing",
    expect.objectContaining({ placements: 1, immediate: 0, slotHints: 1, slotTimers: 0 }),
  );
});

it("keeps polling after a spurious inventory hint without rearming an immediate wake", async () => {
  const f = setup(unit);
  const wait = vi.fn(async () => "hint" as const);
  Object.assign(f.m, { waitForPlacementInventory: wait });
  let remaining = 0;
  f.progress.mockImplementation(async () => {
    f.m.world.inventorySummary = [{ name: "oak_planks", count: 1 }];
    remaining = 3;
  });
  const read = f.m.snapshot.bind(f.m);
  vi.spyOn(f.m, "snapshot").mockImplementation(async (owner) => {
    if (remaining > 0 && --remaining === 0) f.m.world.inventorySummary = [];
    return read(owner);
  });
  expect(await f.run()).toMatchObject({ status: "completed", built: 1 });
  expect(wait).toHaveBeenCalledTimes(1);
  expect(f.trace).toHaveBeenCalledWith(
    "house_timing",
    expect.objectContaining({ slotHints: 1, slotTimers: 1 }),
  );
});

it.each([true, false])(
  "preserves the last polling interval after a false debit (%s)",
  async (arrives) => {
    const f = setup(unit);
    let last = false;
    let observations = 0;
    const wait = vi.fn(async () => {
      last = wait.mock.calls.length === 24;
      return last ? ("hint" as const) : ("timer" as const);
    });
    Object.assign(f.m, { waitForPlacementInventory: wait });
    f.progress.mockImplementation(async () => {
      f.m.world.inventorySummary = [{ name: "oak_planks", count: 1 }];
    });
    const read = f.m.snapshot.bind(f.m);
    vi.spyOn(f.m, "snapshot").mockImplementation(async (owner) => {
      if (last && ++observations === 2 && arrives) f.m.world.inventorySummary = [];
      return read(owner);
    });
    const outcome = await f.run();
    expect(outcome.status).toBe(arrives ? "completed" : "stopped");
    // Completion performs one additional full safety observation and scan.
    expect(observations).toBe(arrives ? 3 : 2);
    expect(wait).toHaveBeenCalledTimes(24);
    expect(f.place).toHaveBeenCalledTimes(1);
    expect(f.trace).toHaveBeenCalledWith(
      "house_timing",
      expect.objectContaining({ slotHints: 1, slotTimers: 24 }),
    );
  },
);

it.each(["owner", "health", "cancel", "stale"] as const)(
  "does not trust a slot wake with %s during construction",
  async (reason) => {
    const f = setup([...unit, { ...unit[0]!, z: 1 }]);
    const wait = vi.fn(async () => {
      if (reason === "stale") return "timer" as const;
      f.m.world.inventorySummary[0]!.count--;
      if (reason === "owner") f.m.world.ownerPosition = point(0.5, 1, 0.5);
      if (reason === "health") f.m.world.health = 8;
      if (reason === "cancel") f.controller.abort();
      return "hint" as const;
    });
    Object.assign(f.m, { waitForPlacementInventory: wait });
    f.progress.mockImplementation(async () => {
      f.m.world.inventorySummary[0]!.count++;
    });
    const result = await f.run();
    expect(result.status, result.reply).toBe("stopped");
    expect(result.built).toBe(1);
    expect(result.audit.blockChanges).toBe(1);
    expect(f.place).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(reason === "stale" ? 24 : 1);
    if (reason === "stale") expect(result.reply).toContain("背包数量还没同步");
  },
);

it("does not wait on inventory already observed and ignores a failed timing sink", async () => {
  const f = setup(unit);
  const wait = vi.fn();
  Object.assign(f.m, { waitForPlacementInventory: wait });
  f.trace.mockImplementation(() => {
    throw Error("offline");
  });
  expect(await f.run()).toMatchObject({ status: "completed", built: 1 });
  expect(wait).not.toHaveBeenCalled();
  expect(f.trace).toHaveBeenCalledWith(
    "house_timing",
    expect.objectContaining({ immediate: 1, placements: 1, slotWaitMs: 0 }),
  );
});

it("keeps the farther tile first if the shorter turn would obstruct its support ray", async () => {
  const plan: HouseVoxel[] = [
    { x: 3, y: 0, z: 3, block: "oak_planks" },
    { x: 4, y: 0, z: 5, block: "oak_planks" },
    { x: 6, y: 0, z: 4, block: "oak_planks" },
    { x: 5, y: 0, z: 4, block: "oak_planks" },
  ];
  const f = setup(plan);
  f.put(point(3, 0, 3), "oak_planks");
  f.m.world.botPosition = point(3.5, 1, 3.5);
  const result = await f.run();
  expect(result.status, result.reply).toBe("completed");
  expect(f.move).not.toHaveBeenCalled();
  expect(f.place.mock.calls.map(([p]) => p)).toEqual([
    point(4, 0, 5),
    point(6, 0, 4),
    point(5, 0, 4),
  ]);
});

const cottage = designHouse({
  width: 15,
  depth: 16,
  height: 12,
  style: "cottage",
  balcony: false,
  chimney: false,
  garden: true,
  skylight: false,
});

it("uses the survival interaction range on the support face and walks for a farther block", async () => {
  const near = setup(unit);
  near.m.world.botPosition = point(0.5 - 4.17, 0, 0.5);
  expect((await near.run()).status).toBe("completed");
  expect(near.move).not.toHaveBeenCalled();
  const far = setup(unit);
  far.m.world.botPosition = point(0.5 - 4.22, 0, 0.5);
  expect((await far.run()).status).toBe("completed");
  expect(far.move).toHaveBeenCalled();
});

it("finishes the tall cottage from flat ground and walks back down without extra blocks", async () => {
  expect(cottage).toHaveLength(905);
  const f = setup(cottage);
  f.m.world.ownerPosition = point(12.5, 0, 21.5);
  let prior = 0;
  for (let i = 0; i < 20; i++) {
    const r = await f.run(128);
    expect(r.audit.toolCalls).toBeLessThanOrEqual(128);
    expect(r.audit.blockChanges).toBe(r.built - prior);
    expect(r.built, r.reply).toBeGreaterThan(prior);
    prior = r.built;
    if (r.status === "completed") break;
    expect(r.reply, String(prior)).toMatch(/额度/);
  }
  expect(prior).toBe(cottage.length);
  expect(f.place).toHaveBeenCalledTimes(cottage.length);
  for (const b of cottage) expect(f.read(point(b.x, b.y, b.z)).name).toBe(b.block);
  expect(f.m.world.botPosition.y).toBeLessThanOrEqual(origin.y + 1);
  expect((await f.run()).audit.toolCalls).toBe(0);
}, 90_000);

it("steps off the remaining treads and rechecks the owner before closing the wall", async () => {
  const f = setup(cottage);
  for (const v of cottage) {
    const step = v.z - 2;
    if (v.x === 1 && (step === 0 || step === 1) && v.y > step && v.y <= step + 3) continue;
    f.put(point(v.x, v.y, v.z), v.block);
  }
  f.m.world.botPosition = point(1.5, 2, 3.5);
  f.progress.mockImplementationOnce(async () => {
    f.m.world.ownerPosition = point(0.5, 1, 2.5);
  });
  expect(await f.run()).toMatchObject({ status: "stopped", built: 900 });
  expect(f.place).toHaveBeenCalledOnce();
  expect(f.m.world.botPosition).toEqual(point(1.5, 1, 2.5));
  expect(f.read(point(1, 1, 2)).clear).toBe(true);
  expect((await f.run()).audit.toolCalls).toBe(0);
  f.m.world.ownerPosition = point(-4.5, 0, -4.5);
  expect(await f.run()).toMatchObject({ status: "completed", built: 905 });
  expect(f.m.world.botPosition).toEqual(point(0.5, 1, 2.5));
  expect(f.place).toHaveBeenCalledTimes(6);
});

it("distinguishes a fully observed zero from unknown cells and skipped scans", async () => {
  const empty = setup(unit);
  empty.put(point(0, -1, 0), "air");
  expect(await empty.run()).toMatchObject({ status: "stopped", built: 0, verifiedZero: true });
  expect(empty.place).not.toHaveBeenCalled();

  for (const y of [0, -1]) {
    const unknown = setup(unit);
    Object.assign(unknown.m, {
      journeyCell: (p: Vec3) => (p.y === origin.y + y ? undefined : unknown.read(p)),
    });
    const result = await unknown.run();
    expect(result).toMatchObject({ status: "stopped", built: 0 });
    expect(result.verifiedZero).toBeUndefined();
  }

  const skipped = setup(unit);
  skipped.controller.abort();
  expect((await skipped.run()).verifiedZero).toBeUndefined();
});

it("respects the lease and tool limit and re-inspects matching blocks", async () => {
  const f = setup();
  f.put(origin, "oak_planks");
  const r = await f.run(32, 2);
  expect(r.audit.toolCalls).toBeLessThanOrEqual(2);
  expect(r.built).toBe(1 + r.audit.blockChanges);
  expect(r.reply).toMatch(/额度|上限/);
  expect(f.place.mock.calls.every(([p]) => key(p) !== key(origin))).toBe(true);
});

it.each(["主人", "玩家", "保护区", "方块", "材料", "危险", "取消"] as const)(
  "stops before any write for %s",
  async (kind) => {
    const f = setup();
    if (kind === "主人") f.m.world.ownerPosition = point(3.5, 1, 2.5);
    if (kind === "玩家")
      f.m.world.nearbyEntities = [{ id: 4, kind: "player", position: point(3, 1, 2) }];
    if (kind === "保护区") f.spawn(origin);
    if (kind === "方块") f.put(point(4, 0, 4), "chest");
    if (kind === "材料") f.m.world.inventorySummary = [];
    if (kind === "危险")
      f.m.world.nearbyHostiles = [
        { entityId: 1, kind: "creeper", position: f.m.world.botPosition },
      ];
    if (kind === "取消") f.controller.abort();
    const r = await f.run();
    expect(r.status).toBe("stopped");
    expect(f.place).not.toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
    expect(r.audit.blockChanges).toBe(0);
  },
);

it("never reports an unobserved placement or repeats a failed dispatch", async () => {
  const f = setup(unit);
  f.place.mockResolvedValueOnce();
  const result = await f.run();
  expect(result).toMatchObject({ status: "stopped", built: 0 });
  expect(result.verifiedZero).toBeUndefined();
  expect(f.place).toHaveBeenCalledOnce();
  expect(f.progress.mock.calls.some(([n]) => n > 0)).toBe(false);
});

it("stops when an owner walks into the site after an action", async () => {
  const f = setup();
  f.progress.mockImplementation(async (n) => {
    if (n === 1) f.m.world.ownerPosition = point(2, 0, 2);
  });
  expect(await f.run()).toMatchObject({ status: "stopped", built: 1 });
  expect(f.place).toHaveBeenCalledOnce();
});

it("never invents a supporting pillar for an unreachable roof", async () => {
  const f = setup([{ x: 0, y: 8, z: 0, block: "oak_planks" }]);
  f.put(point(0, 7, 0), "stone");
  const r = await f.run();
  expect(r.status).toBe("stopped");
  expect(f.place).not.toHaveBeenCalled();
});

it("waits for the server's slot update before reusing a material", async () => {
  const f = setup([...unit, { ...unit[0]!, z: 1 }]);
  const stock = f.m.world.inventorySummary[0]!;
  let pending = false;
  f.place.mockImplementationOnce(async (position, name) => {
    f.put(position, name);
    pending = true;
  });
  const snapshot = f.m.snapshot.bind(f.m);
  let staleReads = 0;
  vi.spyOn(f.m, "snapshot").mockImplementation(async (owner) => {
    if (pending && ++staleReads > 2) {
      pending = false;
      stock.count--;
    }
    return snapshot(owner);
  });
  f.place.mockImplementationOnce(async (position, name) => {
    expect(pending).toBe(false);
    f.put(position, name);
    stock.count--;
  });
  expect(await f.run()).toMatchObject({ status: "completed", built: 2 });
  expect(staleReads).toBe(3);
  expect(stock.count).toBe(0);
});

it("retains the count when a player or obstacle prevents resuming", async () => {
  const f = setup();
  f.put(point(6, 0, 6), "oak_planks");
  f.put(point(5, 0, 6), "oak_planks");
  f.put(origin, "chest");
  expect(await f.run()).toMatchObject({ status: "stopped", built: 2 });
  f.put(origin, "air");
  f.m.world.ownerPosition = point(2, 0, 1);
  expect(await f.run()).toMatchObject({ status: "stopped", built: 2 });
  expect(f.place).not.toHaveBeenCalled();
  expect(f.move).not.toHaveBeenCalled();
});

it.each([
  ["chest", "箱子"],
  ["minecraft:chest", "箱子"],
  ["minecraft:trapped_chest", "陷阱箱"],
  ["mod:private_obstacle", "方块"],
])("names a blocking %s in Chinese without authorizing a removal", async (name, label) => {
  const f = setup(unit);
  f.put(origin, name);
  const r = await f.run();
  expect(r).toMatchObject({ status: "stopped", built: 0 });
  expect(r.reply).toContain(label);
  expect(r.reply).not.toContain(name);
  expect(r.reply).toMatch(/位置（100,64,100）.*挡住.*不会拆/);
  expect(r.audit.blockChanges).toBe(0);
  expect(f.read(origin).name).toBe(name);
});

it("reports all short materials for the whole starter, including higher layers", async () => {
  const f = setup();
  f.m.world.inventorySummary = [];
  const r = await f.run();
  expect(r).toMatchObject({ status: "stopped", built: 0 });
  expect(r.reply).toMatch(/缺.*90 块橡木木板/);
  expect(r.reply).toContain("9 根橡木原木");
  expect(r.reply).toContain("10 块玻璃");
  expect(r.reply).not.toMatch(/[a-z_]/i);
  expect(r.reply).toContain("继续建造");
  expect(r.audit.blockChanges).toBe(0);
});

it("credits completed work and inventory stacks once, omitting supplied items", async () => {
  const f = setup();
  f.put(point(6, 0, 6), "oak_planks");
  f.m.world.inventorySummary = [
    { name: "oak_planks", count: 1 },
    { name: "minecraft:oak_log", count: 2 },
    { name: "oak_log", count: 3 },
    { name: "oak_log", count: -2 },
    { name: "glass", count: 11 },
  ];
  const r = await f.run();
  expect(r).toMatchObject({ status: "stopped", built: 2 });
  expect(r.audit.blockChanges).toBe(1);
  expect(r.reply).toContain("88 块橡木木板");
  expect(r.reply).toContain("4 根橡木原木");
  expect(r.reply).not.toMatch(/玻璃|glass/);
});

it("reports shortages for older wooden drawings without requiring glass", async () => {
  const f = setup(house.filter((v) => v.block !== "glass"));
  f.m.world.inventorySummary = [{ name: "oak_log", count: 9 }];
  const r = await f.run();
  expect(r.reply).toContain("90 块橡木木板");
  expect(r.reply).not.toMatch(/玻璃|原木|glass/);
});

it("uses Chinese labels for every material in a decorated cottage", async () => {
  const f = setup(cottage);
  f.m.world.inventorySummary = [];
  const r = await f.run();
  expect(r.reply).toContain("石砖");
  expect(r.reply).toContain("白色陶瓦");
  expect(r.reply).toContain("深色橡木木板");
  expect(r.reply).toContain("菌光体");
  expect(r.reply).not.toMatch(/其他方块|[a-z_]/i);
});

it.each([
  { title: "duplicate", plan: [...unit, ...unit] },
  { title: "out of bounds", plan: [{ ...unit[0]!, x: 25 }] },
  { title: "unsafe material", plan: [{ ...unit[0]!, block: "tnt" }] },
])("rejects a $title plan before spending the task budget", async ({ plan }) => {
  const f = setup(plan);
  const r = await f.run();
  expect(r.status).toBe("stopped");
  expect(r.audit.toolCalls).toBe(0);
  expect(f.move).not.toHaveBeenCalled();
  expect(f.place).not.toHaveBeenCalled();
});

it("checks each successive ray cell once and re-reads the same ray before a later action", () => {
  const body = point(0.5, 1, 0.5);
  const work = {
    target: { position: point(3, 1, 0), block: "oak_planks" },
    support: point(3, 0, 0),
  };
  const cells = [point(0, 2, 0), point(1, 2, 0), point(1, 1, 0), point(2, 1, 0)];
  const visited: Vec3[] = [];
  let blocked: Vec3 | undefined;
  const read = (p: Vec3) => {
    visited.push(p);
    if (blocked && key(p) === key(blocked)) return;
    return { ground: false, clear: true, name: "air", sky: 15 };
  };
  expect(reachable(read, body, work)).toBe(true);
  expect(visited).toEqual(cells);
  for (const [i, cell] of cells.entries()) {
    visited.length = 0;
    blocked = cell;
    expect(reachable(read, body, work)).toBe(false);
    expect(visited).toEqual(cells.slice(0, i + 1));
  }
  expect(reachable(() => ({ name: "stone", ground: true, clear: false, sky: 0 }), body, work)).toBe(
    false,
  );
});

// Synthetic open gable, with the wall and stair landing already built.
// Leave the staircase closures, posts and eaves for the normal executor.
function openGable(width: number) {
  const east = width - 2;
  const front = 11;
  const plan: HouseVoxel[] = [];
  const add = (x: number, y: number, z: number, block = "oak_planks") =>
    plan.push({ x, y, z, block });
  for (let x = 0; x < width; x++) for (let z = 0; z <= front; z++) add(x, 0, z);
  for (let z = 1; z <= front; z++) {
    for (let y = 1; y <= (z <= 9 ? 6 : 5); y++) {
      if (z === 1 && y === 6) continue;
      add(1, y, z);
    }
    add(east, 5, z);
    for (const x of [1, 2, east - 1, east]) add(x, 7, z);
  }
  for (const z of [1, front]) for (let x = 2; x < east; x++) add(x, 5, z);
  // Deliberately list the back first and the near post before the far one.
  for (const x of [1, east]) add(x, 6, 1, "oak_log");
  for (const x of [1, 6, 5, east]) add(x, 6, front, "oak_log");
  const f = setup(plan);
  for (const { x, y, z, block } of plan) {
    const step = z - 2;
    if (x === 1 && step >= 0 && step < 7 && y > step && y <= step + 3) continue;
    if (y < 6 || (y === 6 && block === "oak_planks")) f.put(point(x, y, z), block);
  }
  f.m.world.botPosition = point(1.5, 7, 9.5);
  return f;
}

it.each([13, 16])("passes the posts across resumed batches on width %i", async (width) => {
  const f = openGable(width);
  const east = width - 2;
  for (const [x, z] of [
    [1, 11],
    [5, 11],
    [6, 11],
    [east, 11],
    [east, 1],
    [1, 1],
  ] as const) {
    await f.run(1);
    expect(f.place.mock.calls.at(-1)?.[0]).toEqual(point(x, 6, z));
    if (z === 11 && x === 1) expect(f.m.world.botPosition).toEqual(point(4.5, 6, 11.5));
    if (z === 11 && (x === 5 || x === 6))
      expect(f.m.world.botPosition).toEqual(point(8.5, 6, 11.5));
  }
  expect(f.place).toHaveBeenCalledTimes(6);
});

it.each(["blocked", "out of order"])("keeps a reachable ordinary job when %s", async (reason) => {
  const f = openGable(14);
  if (reason === "blocked") f.put(point(4, 7, 11), "stone");
  else f.put(point(12, 6, 1), "oak_log");
  await f.run(1);
  expect(f.move).not.toHaveBeenCalled();
  expect(f.place.mock.calls[0]?.[0]).toEqual(point(1, 6, 11));
});

// A reachable first post must not lose the last available placement to a detour.
it.each([
  { tools: 1, travel: 32 },
  { tools: 32, travel: 1 },
])(
  "uses a reachable first post with $tools calls and $travel travel",
  async ({ tools, travel }) => {
    const f = openGable(14);
    const result = await f.run(1, tools, travel);
    expect(f.move).not.toHaveBeenCalled();
    expect(f.place.mock.calls[0]?.[0]).toEqual(point(1, 6, 11));
    expect(result.audit.blockChanges).toBe(1);
    expect(result.audit.horizontalTravel).toBe(0);
  },
);

// Characterize existing fallback. Do not turn a preference into a material lock.
it("keeps an ordinary job available when the west wall lacks planks", async () => {
  const f = openGable(14);
  f.put(point(1, 6, 2), "air");
  f.m.world.inventorySummary = f.m.world.inventorySummary.filter((s) => s.name === "oak_log");
  await f.run(1);
  expect(f.move).not.toHaveBeenCalled();
  expect(f.place.mock.calls[0]?.[0]).toEqual(point(1, 6, 11));
  expect(f.read(point(1, 6, 2)).name).toBe("air");
});
