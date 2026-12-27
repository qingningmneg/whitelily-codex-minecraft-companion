import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import pathfinderPackage from "mineflayer-pathfinder";
import { Vec3 as Pos } from "vec3";
import { MineflayerResourceReader } from "../../src/minecraft/mineflayerResourceReader.js";
import { probePath, visibleTarget } from "../../src/minecraft/explorationNavigation.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ResourceLandmarkStore } from "../../src/memory/resourceLandmarks.js";
import { saveResourceScope } from "../../src/world/saveIdentity.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { TaskController } from "../../src/companion/taskController.js";
import {
  parseScout,
  scoutDisclosure,
  runExploration,
  type ScoutContext,
} from "../../src/companion/resourceExploration.js";
import type { Vec3 } from "../../src/domain/types.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import type { AcquisitionAssessment, ResourceReadPort } from "../../src/resources/resourceTypes.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { TaskControllerBudget, type TaskLimits } from "../../src/safety/taskBudget.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";
const point = (x: number, z = 8) => ({ x, y: 64, z });
const station = point(16),
  home = point(8),
  crop = point(17);
const hint = (position: Vec3) => ({
  position,
  blockName: "wheat",
  distance: Math.abs(position.x - home.x),
  requiresReobservation: true as const,
  observedAt: new Date().toISOString(),
});
function setup(limits: Partial<TaskLimits> = {}, allowInventory = false) {
  const f = loadedResourceFixture();
  f.columns[0]!.minY = 64;
  const mc = new FakeMinecraftPort();
  mc.ownerOnline = true;
  mc.world.botPosition = home;
  f.source.position = () => mc.world.botPosition;
  const q = new LoadedResourceQuery(f.source);
  const reader = {
    bindTurn: vi.fn(() => q.invalidate()),
    searchResources: vi.fn(q.searchResources.bind(q)),
    assertSearchPage: q.assertSearchPage.bind(q),
    capturedColumns: q.capturedColumns.bind(q),
    inspectCandidate: q.inspectCandidate.bind(q),
    assessResources: vi.fn(
      async (ids: readonly string[]): Promise<readonly AcquisitionAssessment[]> =>
        ids.map((candidateId) => ({
          candidateId,
          reachability: "unknown",
          reasonCode: null,
          estimatedHorizontalTravel: null,
          additionalBlockChanges: null,
          requiredTool: null,
          dangers: [],
          hazardsKnown: "unknown",
        })),
    ),
    inventory: vi.fn(async () => ({
      complete: true,
      items: [],
      equipment: [],
      observedAt: new Date().toISOString(),
    })),
    toolForBlock: vi.fn(() => "missing" as const),
    recipes: vi.fn(),
    craftingPlan: vi.fn(),
    invalidate: vi.fn(),
    close: vi.fn(),
  } satisfies ResourceReadPort;
  mc.resourceReader = reader;
  const probe = vi.fn(
    async (from: Vec3, to: Vec3): Promise<readonly Vec3[] | "blocked" | "unknown"> => {
      if (from.z !== 8 || to.z !== 8 || from.y !== 64 || to.y !== 64 || to.x < 8 || to.x > 16)
        return "blocked";
      return Array.from({ length: Math.abs(to.x - from.x) + 1 }, (_, i) =>
        point(from.x + i * Math.sign(to.x - from.x)),
      );
    },
  );
  const visible = vi.fn(() => true);
  Object.assign(mc, { probeDryPath: probe, canSeeTarget: visible });
  const walk = vi.spyOn(mc, "moveTo").mockImplementation(async (position) => {
    if (position.x === 16) f.columns.push({ x: 1, z: 0, minY: 64, height: 2, identity: {} });
    mc.world.botPosition = position;
  });
  vi.spyOn(mc, "inspectBlock").mockImplementation(async (position) => f.source.readBlock(position));
  const shared = new TaskControllerBudget();
  const taskController = new TaskController(shared),
    budget = new TurnToolBudget(shared);
  const task = taskController.start(scoutDisclosure(limits, allowInventory));
  after.push(() => taskController.stop("completed"));
  const confirmations = new ConfirmationStore();
  const executor = new ActionExecutor(
    mc,
    new SafetyEngine(confirmations),
    confirmations,
    () => "Owner",
    undefined,
    taskController,
  );
  const control = new AbortController();
  const nearby = vi.fn(async () => [hint(crop)]);
  const reobserveMany = vi.fn();
  const ctx: ScoutContext = {
    minecraft: mc,
    budget,
    executor,
    taskController,
    taskLease: task.lease,
    worldGeneration: 7,
    ownerUsername: "Owner",
    safetyContextProvider: async () => ({ owner: home }),
    isCurrent: () => true,
    signal: control.signal,
    resourceLandmarks: { nearby, reobserveMany, observe: vi.fn() },
  };
  const run = (s = "!scout wheat 48") => runExploration(parseScout(s)!, ctx);
  return {
    f,
    mc,
    reader,
    visible,
    probe,
    walk,
    taskController,
    budget,
    control,
    ctx,
    run,
    nearby,
    reobserveMany,
  };
}
function flatWorld(limits: Partial<TaskLimits> = {}) {
  const h = setup(limits);
  const origin = { x: 1.5, y: -60, z: 0.5 };
  h.mc.world.botPosition = origin;
  h.ctx.safetyContextProvider = async () => ({ owner: origin });
  h.nearby.mockResolvedValue([]);
  const names = h.f.source.registryNames();
  h.f.source.registryNames = () => new Set([...names, "oak_log"]);
  h.f.columns.length = 0;
  for (let x = -2; x <= 1; x++)
    for (let z = -2; z <= 1; z++) h.f.columns.push({ x, z, minY: -64, height: 8, identity: {} });
  h.probe.mockImplementation(async (from, to) => {
    if (from.y !== -60 || to.y !== -60) return "blocked";
    const path = [from];
    let p = from;
    while (p.x !== to.x || p.z !== to.z) {
      p = { x: p.x + Math.sign(to.x - p.x), y: p.y, z: p.z + Math.sign(to.z - p.z) };
      if (h.f.source.readBlock(p)?.name !== "air") return "blocked";
      path.push(p);
    }
    return path;
  });
  h.walk.mockImplementation(async (p) => {
    h.mc.world.botPosition = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
  });
  const target = { x: 0, y: -60, z: 8 };
  const direction = vi.fn((): Vec3 | null => target);
  Object.assign(h.reader, { resourceDirection: direction });
  return { ...h, target, direction };
}
const after: Array<() => void> = [];
afterEach(() => {
  while (after.length) after.pop()!();
});
describe("bounded local scout operation", () => {
  it.each([
    ["oak_log", "oak_log"],
    ["wheat", "wheat"],
    ["mature_wheat", "wheat"],
    ["iron_ore", "deepslate_iron_ore"],
    ["coal_ore", "deepslate_coal_ore"],
  ])(
    "follows an initial direction to %s, then rescans, verifies and returns",
    async (resource, name) => {
      const h = flatWorld();
      for (let i = 0; i < (name === "oak_log" ? 4 : 1); i++)
        h.f.put({ ...h.target, y: h.target.y + i }, name, name === "wheat" ? { age: 7 } : {});
      const command = "!scout " + resource + " 24";
      const result = await h.run(command);
      expect(h.walk.mock.calls.map(([p]) => p)).toEqual([
        { x: 1, y: -60, z: 8 },
        { x: 1, y: -60, z: 0 },
      ]);
      expect(result).toMatchObject({ found: true, returned: true, completed: true });
      expect(result.reply).not.toMatch(/\d/);
      expect(h.direction).toHaveBeenCalledExactlyOnceWith(
        parseScout(command)!.selector,
        24,
        h.control.signal,
      );
      expect(h.reader.searchResources.mock.calls.map(([input]) => input.radius)).toEqual([7, 7]);
      expect(h.mc.inspectBlock).toHaveBeenCalledWith(h.target);
      expect(h.visible).toHaveBeenCalledWith(h.target);
      expect(h.taskController.budgetSnapshot()).toMatchObject({
        toolCalls: 10,
        horizontalTravel: 16,
        blockChanges: 0,
        dangerousOperations: 0,
      });
    },
  );
  it("verifies a visible part of a four-block trunk with the actual 1.21.5 pathfinder and raycast", async () => {
    const h = flatWorld();
    const require = createRequire(import.meta.url);
    const version = "1.21.5";
    const registry = require("minecraft-data")(version);
    const world = new (require("prismarine-world")(version))().sync;
    const Chunk = require("prismarine-chunk")(version);
    for (const x of [-1, 0])
      for (const z of [-1, 0])
        world.setColumn(x, z, new Chunk({ minY: -64, worldHeight: 384 }), false);
    for (let x = -16; x < 16; x++)
      for (let z = -16; z < 16; z++)
        world.setBlockStateId(new Pos(x, -61, z), registry.blocksByName.stone.defaultState);
    for (let y = -60; y < -56; y++)
      world.setBlockStateId(new Pos(0, y, 8), registry.blocksByName.oak_log.defaultState);
    const bot = Object.assign(new EventEmitter(), {
      _client: new EventEmitter(),
      world,
      registry,
      entities: {},
      inventory: { items: () => [] },
      game: { minY: -64, height: 384 },
      entity: { position: new Pos(1.5, -60, 0.5), height: 1.8, onGround: true },
      clearControlStates: vi.fn(),
    }) as unknown as Bot;
    require("mineflayer/lib/plugins/blocks.js")(bot, { version });
    pathfinderPackage.pathfinder(bot);
    const reader = new MineflayerResourceReader(bot, () => true);
    h.mc.resourceReader = reader;
    h.probe.mockImplementation((from, to) =>
      probePath(
        bot,
        from,
        to,
        () =>
          Object.assign(new pathfinderPackage.Movements(bot), {
            canDig: false,
            allowParkour: false,
            scafoldingBlocks: [],
          }),
        () => {},
      ),
    );
    h.walk.mockImplementation(async (p) => {
      bot.entity.position = new Pos(p.x + 0.5, p.y, p.z + 0.5);
      h.mc.world.botPosition = bot.entity.position;
    });
    vi.spyOn(h.mc, "inspectBlock").mockImplementation(async (position) => {
      const block = bot.blockAt(new Pos(position.x, position.y, position.z));
      return block && { name: block.name, properties: block.getProperties(), position };
    });
    const visible = vi.fn((p: Vec3) => visibleTarget(bot, p));
    Object.assign(h.mc, { canSeeTarget: visible });
    try {
      const result = await h.run("!scout oak_log 24");
      expect(h.walk.mock.calls.map(([p]) => p)).toEqual([
        { x: 1, y: -60, z: 8 },
        { x: 1, y: -60, z: 0 },
      ]);
      expect(result).toMatchObject({ found: true, returned: true, completed: true });
      const upper = { ...h.target, y: -59 };
      expect(h.mc.inspectBlock).toHaveBeenCalledWith(upper);
      expect(visible).toHaveBeenCalledWith(upper);
      expect(visible).toHaveLastReturnedWith(true);
    } finally {
      reader.close();
    }
  });
  it.each(["obstructed", "unsafe", "changed", "reserved"])(
    "never confirms an %s neighbouring block on a second look",
    async (reason) => {
      const h = flatWorld(reason === "reserved" ? { maxToolCalls: 10 } : {});
      const upper = { ...h.target, y: h.target.y + 1 };
      h.f.put(h.target, "oak_log");
      h.f.put(upper, "oak_log");
      h.visible.mockReturnValueOnce(false).mockReturnValue(reason !== "obstructed");
      if (reason === "unsafe") {
        const assess = h.reader.assessResources.getMockImplementation()!;
        h.reader.assessResources.mockImplementation(async (ids) =>
          (await assess(ids)).map((assessment, index) =>
            index ? { ...assessment, dangers: ["lava"] } : assessment,
          ),
        );
      }
      if (reason === "changed") {
        vi.spyOn(h.mc, "inspectBlock").mockImplementation(async (p) =>
          p.y === upper.y ? { position: p, name: "air", properties: {} } : h.f.source.readBlock(p),
        );
      }
      const result = await h.run("!scout oak_log 24");
      expect(result).toMatchObject({ found: false, returned: true, completed: false });
      expect(h.mc.inspectBlock).toHaveBeenCalledTimes(
        reason === "unsafe" || reason === "reserved" ? 1 : 2,
      );
      expect(h.visible).toHaveBeenCalledTimes(reason === "obstructed" ? 2 : 1);
      expect(h.taskController.budgetSnapshot().toolCalls).toBe(
        reason === "unsafe" || reason === "reserved" ? 10 : 11,
      );
    },
  );
  it.each([
    ["known", true],
    ["unremembered", false],
    ["different-height", false],
    ["different-block", false],
    ["occluded", true],
    ["blocked", true],
  ] as const)(
    "only shortens the second station scan for a freshly matched historical point (%s)",
    async (variant, shortened) => {
      const h = flatWorld();
      for (const c of h.f.columns) c.height = 384;
      h.f.put(h.target, "wheat", { age: 7 });
      if (variant !== "unremembered")
        h.nearby.mockResolvedValue([
          {
            ...hint({ ...h.target, y: h.target.y + (variant === "different-height" ? 1 : 0) }),
            blockName: variant === "different-block" ? "iron_ore" : "wheat",
          },
        ]);
      if (variant === "occluded") h.visible.mockReturnValue(false);
      if (variant === "blocked") {
        const original = h.reader.assessResources.getMockImplementation()!;
        h.reader.assessResources.mockImplementation(async (ids) =>
          (await original(ids)).map((a) => ({ ...a, reachability: "no" as const })),
        );
      }
      const result = await h.run("!scout mature_wheat 24");
      const pages = h.reader.searchResources.mock.calls;
      expect(pages.filter(([i]) => i.cursor === null)).toHaveLength(2);
      const last = await h.reader.searchResources.mock.results.at(-1)!.value;
      expect(last.status).toBe(shortened ? "partial" : "ready");
      expect(pages).toHaveLength(shortened ? 7 : 9);
      expect(h.reader.assessResources).toHaveBeenCalledOnce();
      expect(result.returned).toBe(true);
      expect(result.found).toBe(variant !== "occluded" && variant !== "blocked");
      if (variant !== "blocked") {
        expect(h.mc.inspectBlock).toHaveBeenCalledWith(h.target);
        expect(h.visible).toHaveBeenCalledWith(h.target);
      }
    },
  );
  it("uses a single current direction over conflicting history until the local scan reaches it", async () => {
    const h = flatWorld();
    const distant = { ...h.target, z: 20 };
    h.f.put(distant, "wheat");
    h.direction.mockReturnValue(distant);
    h.nearby.mockResolvedValue([hint({ x: -12, y: -60, z: 0 })]);
    expect(await h.run("!scout wheat 24")).toMatchObject({ found: true, returned: true });
    expect(h.direction).toHaveBeenCalledOnce();
    expect(h.walk.mock.calls.slice(0, 2).map(([p]) => p)).toEqual([
      { x: 1, y: -60, z: 8 },
      { x: 1, y: -60, z: 16 },
    ]);
    expect(h.mc.inspectBlock).toHaveBeenCalledWith(distant);
  });
  it("does not publish, assess or verify a direction absent from the next local scan", async () => {
    const h = flatWorld();
    expect(await h.run("!scout oak_log 24")).toMatchObject({ found: false, returned: true });
    expect(h.direction).toHaveBeenCalledOnce();
    expect(h.walk.mock.calls[0]![0]).toEqual({ x: 1, y: -60, z: 8 });
    expect(h.reader.assessResources).not.toHaveBeenCalled();
    expect(h.mc.inspectBlock).not.toHaveBeenCalled();
    expect(h.ctx.resourceLandmarks!.observe).toHaveBeenCalledTimes(
      h.reader.searchResources.mock.calls.length,
    );
    expect(h.visible).not.toHaveBeenCalled();
  });
  it("ignores direction reads on local hits, incomplete scans, short radii and tight return reserves", async () => {
    const hit = flatWorld();
    hit.f.put({ ...hit.target, z: 0 }, "oak_log");
    expect((await hit.run("!scout oak_log 24")).found).toBe(true);
    const partial = flatWorld();
    partial.f.columns.find((c) => c.x === 0 && c.z === 0)!.height = 4096;
    expect((await partial.run("!scout oak_log 24")).reply).toContain("还没查完");
    const near = flatWorld();
    await near.run("!scout oak_log 7");
    const tight = flatWorld({ maxToolCalls: 6 });
    expect((await tight.run("!scout oak_log 24")).returned).toBe(true);
    expect(tight.walk).toHaveBeenCalledTimes(2);
    expect(tight.taskController.budgetSnapshot().toolCalls).toBe(6);
    for (const h of [hit, partial, near, tight]) expect(h.direction).not.toHaveBeenCalled();
  });
  it("retains ordinary landmark exploration when the optional direction is unavailable", async () => {
    const h = flatWorld();
    h.direction.mockReturnValue(null);
    h.nearby.mockResolvedValue([hint(h.target)]);
    h.f.put(h.target, "wheat");
    expect(await h.run("!scout wheat 24")).toMatchObject({ found: true, returned: true });
    expect(h.direction).toHaveBeenCalledOnce();
    expect(h.mc.inspectBlock).toHaveBeenCalledWith(h.target);
  });
  it("discards a direction if the world changes before departure", async () => {
    const h = flatWorld();
    h.direction.mockImplementation(() => {
      h.ctx.isCurrent = () => false;
      return h.target;
    });
    await expect(h.run("!scout oak_log 24")).rejects.toMatchObject({ name: "AbortError" });
    expect(h.walk).not.toHaveBeenCalled();
  });
  it("accepts only an explicit full command and clamps the disclosed task", () => {
    expect(parseScout("!scout oak_log 48")).toEqual({
      selector: { names: ["oak_log"] },
      radius: 48,
    });
    expect(parseScout("!scout mature_wheat 1")).toEqual({
      selector: { group: "mature_wheat" },
      radius: 1,
    });
    for (const input of [
      "!scout wheat",
      "!find wheat 48",
      "!scout wheat 49",
      "!scout wheat 0",
      "!scout wheat 4 harvest",
      "!scout wheat 4\n",
      "!scout wheat 4\n!stop",
      "!scout diamond 2",
    ])
      expect(parseScout(input)).toBeNull();
    expect(scoutDisclosure({ maxToolCalls: 80, maxHorizontalTravel: 256 }).limits).toEqual({
      maxToolCalls: 80,
      maxHorizontalTravel: 128,
      maxDurationMs: 300000,
      maxBlockChanges: 0,
      maxDangerousOperations: 0,
    });
  });
  it("uses the live path surface when starting a round trip from a village path", async () => {
    const h = setup();
    h.mc.world.botPosition = { ...home, y: 63.9375 };
    h.ctx.safetyContextProvider = async () => ({
      owner: home,
      botPosition: h.mc.world.botPosition,
    });
    Object.assign(h.mc, { dryFeetCell: (p: Vec3) => ({ ...p, y: 64 }) });
    h.f.put(crop, "wheat", { age: 7 });
    expect(await h.run()).toMatchObject({ found: true, completed: true, returned: true });
    expect(h.walk.mock.calls.map(([p]) => p)).toEqual([station, home]);
  });
  it("scans a newly received column, verifies the target, and returns on prepaid fixed paths without harvesting", async () => {
    const h = setup();
    h.f.put(crop, "wheat", { age: 7 });
    const result = await h.run();
    expect(result).toMatchObject({ found: true, completed: true, returned: true });
    expect(result.reply).toContain("小麦");
    expect(result.reply).not.toMatch(/\d/);
    expect(h.reader.searchResources).toHaveBeenCalledTimes(2);
    expect(h.reader.inventory).not.toHaveBeenCalled();
    expect(h.visible).toHaveBeenCalledWith(crop);
    expect(h.walk.mock.calls.map(([p]) => p)).toEqual([station, home]);
    expect(h.walk).toHaveBeenCalledWith(
      station,
      expect.any(AbortSignal),
      expect.arrayContaining([home, station]),
    );
    expect(h.mc.calls.filter((c) => c.method === "digBlock" || c.method === "harvestCrop")).toEqual(
      [],
    );
    expect(h.taskController.budgetSnapshot()).toMatchObject({
      horizontalTravel: 16,
      blockChanges: 0,
      dangerousOperations: 0,
    });
    expect(h.budget.snapshot().active).toBe(false);
    expect(new Set(h.reader.bindTurn.mock.calls.flat()).size).toBeGreaterThanOrEqual(2);
  });
  it.each([{ maxToolCalls: 5 }, { maxDurationMs: 64000 }, { maxHorizontalTravel: 23 }])(
    "refuses departure without return reserves %j",
    async (limits) => {
      const h = setup(limits);
      expect((await h.run()).found).toBe(false);
      expect(h.walk).not.toHaveBeenCalled();
    },
  );
  it("does not spend the reserved two calls on a scan at the next station", async () => {
    const h = setup({ maxToolCalls: 6 });
    expect(await h.run()).toMatchObject({ found: false, returned: true });
    expect(h.walk).toHaveBeenCalledTimes(2);
    expect(h.reader.searchResources).toHaveBeenCalledOnce();
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(6);
  });
  it("refuses a one-way drop and never claims to see a sealed ore", async () => {
    const h = setup();
    const original = h.probe.getMockImplementation()!;
    h.probe.mockImplementation(async (a, b) => (a.x > b.x ? "blocked" : original(a, b)));
    await h.run();
    expect(h.walk).not.toHaveBeenCalled();
    const j = setup();
    j.f.put(point(9), "iron_ore");
    j.visible.mockReturnValue(false);
    const result = await j.run("!scout iron_ore 48");
    expect(result.found).toBe(false);
    expect(result.reply).toMatch(/受阻|遮挡|隔/);
    expect(j.walk).not.toHaveBeenCalled();
  });
  it("checks inventory only when the task grants it and can still report a missing tool", async () => {
    const h = setup({}, true);
    h.f.put(point(9), "iron_ore");
    const result = await h.run("!scout iron_ore 48");
    expect(result.found).toBe(true);
    expect(result.reply).toContain("工具");
    expect(h.reader.toolForBlock).toHaveBeenCalledWith(
      "iron_ore",
      expect.objectContaining({ complete: true }),
    );
  });
  it("does not expand a partial scan or leave the requested radius", async () => {
    const h = setup();
    h.f.columns[0]!.height = 4096;
    expect((await h.run()).reply).toContain("还没查完");
    expect(h.walk).not.toHaveBeenCalled();
    const j = setup();
    await j.run("!scout wheat 7");
    expect(j.walk).not.toHaveBeenCalled();
  });
  it("uses a fresh observation for stale landmarks and preserves unloaded ones", async () => {
    const h = setup();
    h.nearby.mockResolvedValue([hint(point(9)), hint(point(10))]);
    vi.spyOn(h.mc, "inspectBlock").mockImplementation(async (p) =>
      p.x === 9 ? null : { name: "air", position: p, properties: {} },
    );
    await h.run("!scout wheat 4");
    expect(h.reobserveMany).toHaveBeenCalledWith(
      [{ name: "air", position: point(10), properties: {} }],
      expect.any(Number),
    );
  });
  it.each(["air", "unloaded", "wrong-cell", "reserved"] as const)(
    "rechecks the guiding landmark after finding another crop without risking the return (%s)",
    async (variant) => {
      const dir = await mkdtemp(join(tmpdir(), "whitelily-revisit-"));
      try {
        const path = join(dir, "map.json");
        const scope = {
          worldId: saveResourceScope("aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa", "overworld"),
          isCurrent: () => true,
        };
        const old = point(23);
        const seed = setup();
        seed.mc.world.botPosition = station;
        seed.f.columns[0]!.x = 1;
        seed.f.put(old, "wheat", { age: 7 });
        const page = await seed.reader.searchResources(
          { selector: { group: "wheat" }, scope: "loaded", radius: 7, maxResults: 8, cursor: null },
          seed.control.signal,
        );
        seed.reader.assertSearchPage(page);
        expect(await new ResourceLandmarkStore(path).observe(scope, page)).toBe(true);

        const h = setup(variant === "reserved" ? { maxToolCalls: 9 } : {});
        const store = new ResourceLandmarkStore(path);
        const suggestions = vi.fn((p: Vec3) => store.nearby(scope, p));
        h.ctx.resourceLandmarks = {
          nearby: suggestions,
          observe: (scan) => void store.observe(scope, scan),
          reobserveMany: (blocks, at) => store.reobserveMany(scope, blocks, at),
        };
        h.f.put(crop, "wheat", { age: 7 });
        const inspect = vi.spyOn(h.mc, "inspectBlock").mockImplementation(async (p) => {
          if (p.x === old.x && variant === "unloaded") return null;
          if (p.x === old.x && variant === "wrong-cell") return h.f.source.readBlock(point(22));
          return h.f.source.readBlock(p);
        });
        expect(await h.run()).toMatchObject({ found: true, returned: true, completed: true });
        const saved = await new ResourceLandmarkStore(path).nearby(scope, home);
        expect(saved.map((row) => row.position)).toEqual(variant === "air" ? [crop] : [crop, old]);
        expect(inspect.mock.calls.map(([p]) => p)).toEqual(
          variant === "reserved" ? [crop] : [crop, old],
        );
        expect(suggestions).toHaveBeenCalledOnce();
        expect(h.walk.mock.calls.map(([p]) => p)).toEqual([station, home]);
        expect(h.taskController.budgetSnapshot().toolCalls).toBe(variant === "reserved" ? 9 : 10);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
  it.each(["same", "rescanned", "distant", "current-direction", "read-only"] as const)(
    "skips redundant or unrelated landmark checks (%s)",
    async (variant) => {
      const h = setup();
      h.f.put(crop, "wheat", { age: 7 });
      const old = variant === "same" ? crop : point(variant === "distant" ? 24 : 18);
      h.nearby.mockResolvedValue([hint(old), hint(point(variant === "distant" ? 25 : 19))]);
      if (variant === "rescanned") h.f.put(old, "wheat", { age: 7 });
      if (variant === "read-only") delete h.ctx.resourceLandmarks!.reobserveMany;
      if (variant === "current-direction")
        Object.assign(h.reader, { resourceDirection: () => crop });
      expect(await h.run()).toMatchObject({ found: true, returned: true, completed: true });
      expect(h.mc.inspectBlock).toHaveBeenCalledExactlyOnceWith(crop);
      expect(h.nearby).toHaveBeenCalledOnce();
    },
  );
  it.each(["failed", "revoked"] as const)(
    "honours owner control when the selected landmark check is %s",
    async (variant) => {
      const h = setup();
      h.f.put(crop, "wheat", { age: 7 });
      const old = point(19);
      h.nearby.mockResolvedValue([hint(point(22)), hint(old)]);
      const inspect = vi.spyOn(h.mc, "inspectBlock").mockImplementation(async (p) => {
        if (p.x !== old.x) return h.f.source.readBlock(p);
        if (variant === "failed") throw new Error("unavailable");
        h.control.abort();
        return h.f.source.readBlock(p);
      });
      if (variant === "revoked")
        await expect(h.run()).rejects.toMatchObject({ name: "AbortError" });
      else expect(await h.run()).toMatchObject({ found: true, returned: true, completed: true });
      expect(inspect.mock.calls.map(([p]) => p)).toEqual([crop, old]);
      expect(h.reobserveMany).toHaveBeenCalledOnce();
      expect(h.walk).toHaveBeenCalledTimes(variant === "revoked" ? 1 : 2);
      expect(h.budget.snapshot().active).toBe(false);
    },
  );
  it("reopens a real landmark store, keeps unloaded points and retires only verified changes", async () => {
    const dir = await mkdtemp(join(tmpdir(), "whitelily-scout-"));
    try {
      const id = "aaaaaaaa-aaaa-8aaa-8aaa-aaaaaaaaaaaa",
        path = join(dir, "map.json");
      const scope = { worldId: saveResourceScope(id, "overworld"), isCurrent: () => true };
      const a = setup();
      a.f.put(point(9), "wheat", { age: 7 });
      const original = new ResourceLandmarkStore(path);
      const publications: Promise<boolean>[] = [];
      a.ctx.resourceLandmarks!.observe = (page) => {
        publications.push(original.observe(scope, page));
      };
      expect((await a.run("!scout wheat 4")).found).toBe(true);
      await Promise.all(publications);
      const first = new ResourceLandmarkStore(path);
      expect(await first.nearby(scope, home)).toHaveLength(1);
      expect(
        await first.nearby({ ...scope, worldId: saveResourceScope(id, "the_nether") }, home),
      ).toEqual([]);
      expect(
        await first.nearby(
          {
            ...scope,
            worldId: saveResourceScope("bbbbbbbb-bbbb-8bbb-bbbb-bbbbbbbbbbbb", "overworld"),
          },
          home,
        ),
      ).toEqual([]);
      for (const loaded of [false, true]) {
        const b = setup(),
          reopened = new ResourceLandmarkStore(path);
        b.ctx.resourceLandmarks = {
          nearby: (p) => reopened.nearby(scope, p),
          reobserveMany: (blocks, at) => reopened.reobserveMany(scope, blocks, at),
        };
        if (!loaded) vi.spyOn(b.mc, "inspectBlock").mockResolvedValue(null);
        await b.run("!scout wheat 4");
        expect(await new ResourceLandmarkStore(path).nearby(scope, home)).toHaveLength(
          loaded ? 0 : 1,
        );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("aborts a dispatched leg immediately, without a forced return", async () => {
    const h = setup();
    h.walk.mockImplementation(async (_, signal) => {
      h.control.abort();
      expect(signal.aborted).toBe(true);
    });
    await expect(h.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(h.walk).toHaveBeenCalledOnce();
    expect(h.mc.calls.some((c) => ["digBlock", "harvestCrop"].includes(c.method))).toBe(false);
    expect(h.budget.snapshot().active).toBe(false);
  });
  it("does not claim a return based on the last position if the arrival read fails", async () => {
    const h = setup();
    vi.spyOn(h.mc, "snapshot")
      .mockResolvedValueOnce(structuredClone(h.mc.world))
      .mockRejectedValue(new Error("disconnected"));
    expect(await h.run()).toMatchObject({ returned: false, completed: false });
    expect(h.walk).toHaveBeenCalledOnce();
  });
  it("cancels even if a landmark lookup never settles", async () => {
    const h = setup();
    h.nearby.mockImplementation(() => {
      h.control.abort();
      return new Promise<never>(() => {});
    });
    await expect(
      Promise.race([
        h.run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("did not stop")), 300)),
      ]),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(h.budget.snapshot().active).toBe(false);
  });
  it("will not retry a path across changed blocks without a fresh return probe", async () => {
    const h = setup();
    h.f.put(crop, "wheat", { age: 7 });
    const original = h.walk.getMockImplementation()!;
    h.walk.mockImplementationOnce(original).mockImplementationOnce(async () => {
      h.probe.mockResolvedValue("unknown");
      throw new Error("new lava");
    });
    expect(await h.run()).toMatchObject({ found: true, returned: false, completed: false });
    expect(h.walk).toHaveBeenCalledTimes(2);
  });
  it("refuses a late route after an owner or world change", async () => {
    const h = setup();
    h.ctx.safetyContextProvider = async () => {
      h.ctx.isCurrent = () => false;
      return { owner: home };
    };
    await expect(h.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(h.walk).not.toHaveBeenCalled();
  });
});
