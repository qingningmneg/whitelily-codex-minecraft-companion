import { expect, it, vi } from "vitest";
import { HouseWoodTools } from "../../src/companion/houseWoodTools.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import type { GameAction, Vec3 } from "../../src/domain/types.js";

vi.mock("node:timers/promises", async (load) => ({
  ...(await load<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined,
}));

interface Case {
  name: string;
  sticks: number;
  stickId?: number | null;
  tables?: number;
  noReceipt?: boolean;
  changedBench?: boolean;
  other?: "oak_log" | "oak_planks" | "wooden_axe" | "oak_door";
  success?: boolean;
}

const cases: Case[] = [
  { name: "ordinary recovery without the optional witness", sticks: 2, success: true },
  { name: "one separately witnessed extra stick", sticks: 3, stickId: 42, success: true },
  { name: "extra stick without a witness", sticks: 3 },
  { name: "two extra sticks", sticks: 4, stickId: 42 },
  { name: "missing stick", sticks: 1 },
  { name: "same entity as the table", sticks: 3, stickId: 41 },
  { name: "unsafe entity ID", sticks: 3, stickId: Number.MAX_SAFE_INTEGER + 1 },
  { name: "receipt without a stick increment", sticks: 2, stickId: 42 },
  { name: "ambiguous receipt before the inventory changes", sticks: 2, stickId: null },
  { name: "unverified table receipt", sticks: 3, stickId: 42, noReceipt: true },
  { name: "table not restored to air", sticks: 3, stickId: 42, changedBench: true },
  { name: "table missing from inventory", sticks: 3, stickId: 42, tables: 0 },
  { name: "duplicate table", sticks: 3, stickId: 42, tables: 2 },
  ...(["oak_log", "oak_planks", "wooden_axe", "oak_door"] as const).map((other) => ({
    name: "unexpected increment in " + other,
    sticks: 3,
    stickId: 42,
    other,
  })),
];

it.each(cases)("checks the complete bench recovery transaction: $name", async (test) => {
  const owner = { x: 20, y: 64, z: 20 };
  const spawn = { x: 0, y: 64, z: 0 };
  const at = { x: 41, y: 64, z: 40 };
  const bag = {
    oak_log: 10,
    oak_planks: 0,
    stick: 0,
    wooden_axe: 0,
    oak_door: 0,
    crafting_table: 0,
  };
  const cost = { oak_planks: 0, crafting_table: 4, stick: 6, wooden_axe: 3, oak_door: 6 };
  let state = "air";
  let held = 0;
  const actions: string[] = [];
  const monitor = {
    state: () => (test.changedBench && state === "removed" ? "changed" : state),
    dispose: vi.fn(),
  };
  const drop = {
    removed: vi.fn(),
    collectedId: () => 41,
    collected: (id: number) => id === 41 && !test.noReceipt,
    ...(test.stickId === undefined ? {} : { incidentalStickId: () => test.stickId }),
    liveDrop: () => undefined,
    dispose: vi.fn(),
  };
  const cell = (position: Vec3) => ({
    position,
    ground: position.y === 63,
    name: position.y === 63 ? "grass_block" : state === "placed" ? "crafting_table" : "air",
  });
  const minecraft = {
    snapshot: async () => ({
      health: 20,
      food: 20,
      worldSpawn: spawn,
      ownerPosition: owner,
      botPosition: { x: 40.5, y: 64, z: 40.5 },
      nearbyHostiles: [],
      nearbyEntities: [],
      inventorySummary: Object.entries(bag)
        .map(([name, count]) => ({ name, count }))
        .filter((s) => s.count),
    }),
    findBlocks: async () => ({ blocks: state === "placed" ? [cell(at)] : [], truncated: false }),
    journeyCell: cell,
    inspectBlock: async (p: Vec3) => cell(p),
    canSeeTarget: () => true,
    probeDryPath: vi.fn(),
    watchTimberBench: () => monitor,
    watchLogDrop: vi.fn(() => drop),
    woodenAxeUses: () => ({
      count: bag.wooden_axe,
      remaining: bag.wooden_axe * 59 - Number(state === "removed"),
      held,
    }),
  };
  const execute = async (a: GameAction) => {
    actions.push(a.kind === "craft_item" ? a.itemName : a.kind);
    if (a.kind === "craft_item") {
      const item = a.itemName as keyof typeof cost;
      bag[item] += a.count;
      bag.oak_planks -= cost[item];
      if (item === "oak_planks") bag.oak_log -= 8;
      if (item === "wooden_axe") bag.stick -= 2;
    } else if (a.kind === "place_block") {
      state = "placed";
      bag.crafting_table--;
    } else if (a.kind === "equip_item") held = 59;
    else if (a.kind === "dig_block") {
      state = "removed";
      held--;
      bag.crafting_table = test.tables ?? 1;
      bag.stick = test.sticks;
      if (test.other) bag[test.other]++;
    }
    return { status: "completed" };
  };
  let calls = 0;
  const ctx = {
    minecraft,
    isCurrent: () => true,
    signal: new AbortController().signal,
    executor: { execute, isBusy: () => false },
    safetyContextProvider: async () => ({ owner, spawn }),
    taskController: {
      isLeaseLive: () => true,
      allowsTaskAction: () => true,
      budgetSnapshot: () => ({
        limits: { maxToolCalls: 128, maxBlockChanges: 256, maxHorizontalTravel: 1024 },
        toolCalls: calls,
        blockChanges: 0,
        horizontalTravel: 0,
      }),
    },
    budget: {
      begin: () => ({}),
      snapshot: () => ({ active: false, attemptedDigCount: 0, attemptedPlaceCount: 0 }),
      checkLease: () => ({ ok: true }),
      consume: () => ({ ok: ++calls <= 128 }),
      unconfirmedTravel: () => 0,
      end: vi.fn(),
    },
  } as unknown as ScoutContext;
  const tools = new HouseWoodTools(
    async () => true,
    () => true,
    vi.fn(),
  );
  const message = await tools.prepare(ctx, { origin: owner, width: 8, depth: 8, radius: 80 });
  expect(actions).toEqual([
    "oak_planks",
    "crafting_table",
    "stick",
    "place_block",
    ...Array(5).fill("wooden_axe"),
    "oak_door",
    "equip_item",
    "dig_block",
  ]);
  expect(minecraft.watchLogDrop).toHaveBeenCalledWith(at, "crafting_table");
  expect(minecraft.probeDryPath).not.toHaveBeenCalled();
  expect(drop.removed).toHaveBeenCalledTimes(1);
  expect(drop.dispose).toHaveBeenCalledTimes(1);
  expect(monitor.dispose).toHaveBeenCalledTimes(1);
  if (test.success) expect(message).toBeUndefined();
  else expect(message).toMatch(/工作台|拆台|拾取|木棍|材料/);
  expect(tools.ready).toBe(!!test.success);
  expect(tools.active).toBe(!!test.success);
  expect(tools.remaining).toBe(test.success ? 294 : 0);
});
