import { expect, it } from "vitest";
import { designHouse } from "../../src/companion/houseDesign.js";
import { planHouseMaterials } from "../../src/companion/houseMaterials.js";

const origin = { x: -123, y: 76, z: 410 };
const air = () => ({ name: "air" });
const starter = designHouse({
  style: "starter",
  width: 7,
  depth: 7,
  height: 6,
  balcony: false,
  chimney: false,
  garden: false,
  skylight: false,
});

it("budgets oak for both framing and planks without assuming the starter glass exists", () => {
  const empty = planHouseMaterials(starter, [], origin, air);
  expect(empty.remaining).toEqual({ oak_log: 9, oak_planks: 90, glass: 10 });
  expect(empty.missing).toEqual(empty.remaining);
  expect(empty).toMatchObject({
    built: 0,
    ready: false,
    gatherOakLogs: 32,
    reserveOakLogs: 9,
    craftOakPlanks: 0,
  });
  const bag = [
    { name: "oak_log", count: 9 },
    { name: "oak_planks", count: 92 },
  ];
  const glazed = planHouseMaterials(starter, bag, origin, air);
  expect(glazed.missing).toEqual({ glass: 10 });
  expect(glazed.ready).toBe(false);
  expect(glazed.gatherOakLogs).toBe(0);
  expect(glazed.craftOakPlanks).toBe(0);
});

it("replans each output batch using only spare logs and stops with enough wood", () => {
  const wood = starter.filter((v) => v.block !== "glass");
  const plan = (logs: number, planks: number) =>
    planHouseMaterials(
      wood,
      [
        { name: "oak_log", count: logs },
        { name: "minecraft:oak_planks", count: planks },
      ],
      origin,
      air,
    );
  expect(plan(8, 0)).toMatchObject({ gatherOakLogs: 24, craftOakPlanks: 0 });
  expect(plan(9, 0)).toMatchObject({ gatherOakLogs: 23, craftOakPlanks: 0 });
  expect(plan(12, 1)).toMatchObject({ gatherOakLogs: 20, craftOakPlanks: 12 });
  expect(plan(32, 0)).toMatchObject({ ready: false, gatherOakLogs: 0, craftOakPlanks: 64 });
  expect(plan(16, 64)).toMatchObject({ ready: false, gatherOakLogs: 0, craftOakPlanks: 28 });
  expect(plan(9, 92)).toMatchObject({
    ready: true,
    missing: {},
    gatherOakLogs: 0,
    craftOakPlanks: 0,
  });
  expect(plan(30, 89)).toMatchObject({ ready: false, gatherOakLogs: 0, craftOakPlanks: 4 });
});

it("deducts matching world positions before counting split inventory stacks", () => {
  const part = [
    { x: 2, y: 0, z: 1, block: "oak_log" },
    { x: 4, y: 1, z: 0, block: "oak_log" },
    { x: 3, y: 0, z: 1, block: "oak_planks" },
    { x: 3, y: 1, z: 1, block: "oak_planks" },
  ];
  const inventory = Object.freeze([
    { name: "minecraft:oak_log", count: 1 },
    { name: "oak_log", count: 1 },
  ]);
  const r = planHouseMaterials(part, inventory, origin, ({ x, y, z }) => {
    if (x === -121 && y === 76 && z === 411) return { name: "minecraft:oak_log" };
    if (x === -120 && y === 77 && z === 411) return { name: "oak_planks" };
    return { name: "cave_air" };
  });
  expect(r).toEqual({
    built: 2,
    remaining: { oak_log: 1, oak_planks: 1 },
    missing: { oak_planks: 1 },
    gatherOakLogs: 0,
    reserveOakLogs: 1,
    craftOakPlanks: 4,
    ready: false,
  });
});

it.each(["short_grass", "chest", "water", undefined])("blocks preparation on %s", (name) => {
  const r = planHouseMaterials(starter, [{ name: "oak_log", count: 10 }], origin, () =>
    name === undefined ? undefined : { name },
  );
  expect(r).toMatchObject({ blocked: origin, ready: false, gatherOakLogs: 0, craftOakPlanks: 0 });
});

it("counts only usable stacks of the exact requested materials", () => {
  const inventory = [
    { name: "birch_log", count: 64 },
    { name: "dark_oak_log", count: 64 },
    { name: "test:oak_log", count: 64 },
    { name: "stripped_oak_log", count: 64 },
    { name: "oak_log", count: NaN },
    { name: "oak_log", count: 3.5 },
    { name: "oak_planks", count: -2 },
  ];
  expect(planHouseMaterials(starter, inventory, origin, air)).toMatchObject({
    missing: { oak_log: 9, oak_planks: 90, glass: 10 },
    gatherOakLogs: 32,
    craftOakPlanks: 0,
  });
});

it("keeps all eleven cottage deficits separate, including dark oak and the garden", () => {
  const cottage = designHouse({
    style: "cottage",
    width: 15,
    depth: 16,
    height: 12,
    balcony: false,
    chimney: false,
    garden: true,
    skylight: false,
  });
  const plan = planHouseMaterials(cottage, [], origin, air);
  expect(plan.missing).toEqual({
    oak_log: 96,
    oak_planks: 159,
    dark_oak_planks: 171,
    glass: 87,
    bricks: 177,
    moss_block: 27,
    oxeye_daisy: 6,
    poppy: 7,
    shroomlight: 7,
    stone_bricks: 104,
    white_terracotta: 64,
  });
  expect(plan.gatherOakLogs).toBe(136);
  expect(plan.reserveOakLogs).toBe(96);
  expect(plan.ready).toBe(false);
});
