import { expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { houseActions, runHouseConstruction } from "../../src/companion/houseConstruction.js";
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

function setup(plan = house) {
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
      m.world.botPosition = { x: p.x + 0.5, z: p.z + 0.5, y: p.y };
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
  const progress = vi.fn(async (_count: number) => {});
  let spawn = point(-100, 0, -100);
  const run = async (blocks = 32, tools = 128) => {
    const task = tasks.start({
      goal: "按已确认的房屋图纸建造",
      expectedActions: [...houseActions],
      limits: { ...HARD_TASK_LIMITS, maxBlockChanges: blocks, maxToolCalls: tools },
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
      safetyContextProvider: async () => ({
        owner: m.world.ownerPosition!,
        spawn,
        botPosition: m.world.botPosition,
      }),
    };
    const result = await runHouseConstruction(ctx, origin, plan, progress);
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
    spawn: (p: Vec3) => {
      spawn = p;
    },
  };
}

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
