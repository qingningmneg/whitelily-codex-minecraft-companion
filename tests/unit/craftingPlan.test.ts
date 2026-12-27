import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { planCrafting } from "../../src/resources/craftingPlan.js";
import type { RecipeQuerySource } from "../../src/resources/recipeQuery.js";
import type { InventoryView } from "../../src/resources/resourceTypes.js";

interface RecipeFixture {
  output: string;
  count: number;
  inputs: Record<string, number>;
  table?: boolean;
}

function sourceFor(recipes: readonly RecipeFixture[]): RecipeQuerySource {
  const names = [
    ...new Set(recipes.flatMap((recipe) => [recipe.output, ...Object.keys(recipe.inputs)])),
  ];
  return {
    itemByName: (name) => {
      const id = names.indexOf(name);
      return id < 0 ? undefined : { id };
    },
    itemName: (id) => names[id],
    recipesAll: (id) =>
      recipes
        .filter((recipe) => recipe.output === names[id])
        .map((recipe) => ({
          result: { id, count: recipe.count },
          inShape: null,
          ingredients: Object.entries(recipe.inputs).map(([name, count]) => ({
            id: names.indexOf(name),
            count: -count,
          })),
          requiresTable: recipe.table ?? false,
        })),
  };
}

function inventory(items: Record<string, number>, complete = true): InventoryView {
  return {
    items: Object.entries(items).map(([name, count]) => ({ name, count })),
    equipment: [],
    complete,
    observedAt: "2026-11-03T00:00:00.000Z",
  };
}

const woodRecipes: readonly RecipeFixture[] = [
  { output: "oak_planks", count: 4, inputs: { oak_log: 1 } },
  { output: "stick", count: 4, inputs: { oak_planks: 2 } },
  { output: "wooden_pickaxe", count: 1, inputs: { oak_planks: 3, stick: 2 }, table: true },
];
const breadSource = sourceFor([{ output: "bread", count: 1, inputs: { wheat: 3 }, table: true }]);
const signal = () => new AbortController().signal;

function vanillaSource(): RecipeQuerySource {
  const require = createRequire(import.meta.url);
  const data = require("minecraft-data")("1.21.5");
  const Recipe = require("prismarine-recipe")("1.21.5").Recipe;
  return {
    itemByName: (name) => data.itemsByName[name],
    itemName: (id) => data.items[id]?.name,
    recipesAll: (id) => Recipe.find(id, null),
  };
}

describe("bounded crafting plans", () => {
  it("expands a pickaxe without spending the same four planks in both branches", () => {
    const result = planCrafting(
      { itemName: "wooden_pickaxe", count: 1, origin: "self_craft" },
      inventory({ oak_log: 1 }),
      sourceFor(woodRecipes),
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(result.status).toBe("planned");
    expect(result.additionalOutputRequired).toBe(1);
    expect(result.missing).toEqual([{ name: "oak_log", count: 1 }]);
    expect(result.steps.at(-1)).toMatchObject({
      itemName: "wooden_pickaxe",
      producedCount: 1,
      requiresTable: true,
      source: "sdk_registry",
      serverVerified: false,
    });
    expect(
      result.steps
        .filter((step) => step.itemName === "oak_planks")
        .reduce((sum, step) => sum + step.producedCount, 0),
    ).toBe(8);
  });

  it("reuses batch surplus across later ingredients", () => {
    const result = planCrafting(
      { itemName: "kit", count: 1, origin: "have" },
      inventory({ oak_log: 2 }),
      sourceFor([
        ...woodRecipes,
        {
          output: "kit",
          count: 1,
          inputs: { wooden_pickaxe: 1, stick: 2, oak_planks: 3 },
        },
      ]),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("planned");
    expect(result.missing).toEqual([]);
    expect(result.steps.filter((step) => step.itemName === "stick")).toHaveLength(1);
    expect(result.steps.at(-1)?.itemName).toBe("kit");
  });

  it("distinguishes held products from newly attributed products", () => {
    const held = inventory({ bread: 4, wheat: 12 });
    const have = planCrafting(
      { itemName: "bread", count: 4, origin: "have" },
      held,
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    const own = planCrafting(
      { itemName: "bread", count: 4, origin: "self_craft" },
      held,
      breadSource,
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(have.steps).toEqual([]);
    expect(have.additionalOutputRequired).toBe(0);
    expect(own.additionalOutputRequired).toBe(4);
    expect(own.steps.at(-1)?.producedCount).toBe(4);
  });

  it.each([
    { held: 2, confirmed: 2, remaining: 2 },
    { held: 1, confirmed: 4, remaining: 3 },
    { held: 4, confirmed: 4, remaining: 0 },
  ])(
    "replans the remaining output from trusted progress $held/$confirmed",
    ({ held, confirmed, remaining }) => {
      const result = planCrafting(
        { itemName: "bread", count: 4, origin: "self_craft" },
        inventory({ bread: held, wheat: 12 }),
        breadSource,
        { confirmedCraftCount: confirmed },
        signal(),
      );
      expect(result.additionalOutputRequired).toBe(remaining);
      expect(result.steps.reduce((total, step) => total + step.producedCount, 0)).toBe(remaining);
      expect(result.missing).toEqual([]);
    },
  );

  it("keeps unknown progress and incomplete inventory explicit", () => {
    const unknown = planCrafting(
      { itemName: "bread", count: 4, origin: "self_craft" },
      inventory({ wheat: 12 }),
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    expect(unknown).toMatchObject({ status: "partial", additionalOutputRequired: null, steps: [] });
    expect(unknown.reasons).toContain("RESOURCE_PLAN_PROGRESS_UNAVAILABLE");
    const partial = planCrafting(
      { itemName: "bread", count: 4, origin: "have" },
      inventory({ bread: 4 }, false),
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    expect(partial).toMatchObject({ status: "partial", additionalOutputRequired: null, steps: [] });
    expect(partial.reasons).toContain("RESOURCE_PLAN_INVENTORY_PARTIAL");
  });

  it("isolates alternative branches and chooses a supplied material", () => {
    const stock = inventory({ birch_log: 1 });
    const before = structuredClone(stock);
    const result = planCrafting(
      { itemName: "planks", count: 4, origin: "have" },
      stock,
      sourceFor([
        { output: "planks", count: 4, inputs: { oak_log: 1 } },
        { output: "planks", count: 4, inputs: { birch_log: 1 } },
      ]),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.missing).toEqual([]);
    expect(result.steps[0]?.ingredients).toEqual([{ name: "birch_log", count: 1 }]);
    expect(stock).toEqual(before);
  });

  it("aggregates canonical inventory names and handles large intermediate demand", () => {
    const result = planCrafting(
      { itemName: "minecraft:bread", count: 64, origin: "self_craft" },
      inventory({ "minecraft:wheat": 128, wheat: 64 }),
      breadSource,
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(result.status).toBe("planned");
    expect(result.missing).toEqual([]);
    expect(result.steps[0]).toMatchObject({
      craftCount: 64,
      producedCount: 64,
      ingredients: [{ name: "wheat", count: 192 }],
    });
  });

  it("reports an external raw-material leaf and an unavailable root distinctly", () => {
    const leaf = planCrafting(
      { itemName: "bread", count: 1, origin: "have" },
      inventory({}),
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    expect(leaf.status).toBe("planned");
    expect(leaf.missing).toEqual([{ name: "wheat", count: 3 }]);
    const root = planCrafting(
      { itemName: "wheat", count: 1, origin: "have" },
      inventory({}),
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    expect(root.status).toBe("unavailable");
    expect(root.missing).toEqual([{ name: "wheat", count: 1 }]);
    expect(root.reasons).toContain("RESOURCE_PLAN_RECIPE_UNAVAILABLE");
  });

  it("returns a bounded partial result for cyclic recipes", () => {
    const result = planCrafting(
      { itemName: "a", count: 1, origin: "have" },
      inventory({}),
      sourceFor([
        { output: "a", count: 1, inputs: { b: 1 } },
        { output: "b", count: 1, inputs: { a: 1 } },
      ]),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_CYCLE");
    expect(result.steps.length).toBeLessThanOrEqual(64);
  });

  it("checks cancellation before using the recipe source", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() =>
      planCrafting(
        { itemName: "bread", count: 1, origin: "have" },
        inventory({}),
        breadSource,
        { confirmedCraftCount: null },
        controller.signal,
      ),
    ).toThrow();
  });

  it("stops before the thirteenth recursive recipe level", () => {
    const recipes = Array.from({ length: 13 }, (_, index) => ({
      output: `part_${index}`,
      count: 1,
      inputs: { [`part_${index + 1}`]: 1 },
    }));
    const result = planCrafting(
      { itemName: "part_0", count: 1, origin: "have" },
      inventory({}),
      sourceFor(recipes),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_DEPTH_LIMIT");
  });

  it("caps steps at 64 when a wide dependency tree needs more", () => {
    const recipes: RecipeFixture[] = Array.from({ length: 65 }, (_, index) => ({
      output: `part_${index}`,
      count: 1,
      inputs: { raw: 1 },
    }));
    recipes.push({
      output: "wide",
      count: 1,
      inputs: Object.fromEntries(recipes.map((recipe) => [recipe.output, 1])),
    });
    const result = planCrafting(
      { itemName: "wide", count: 1, origin: "have" },
      inventory({ raw: 65 }),
      sourceFor(recipes),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_STEP_LIMIT");
    expect(result.steps.length).toBeLessThanOrEqual(64);
  });

  it("bounds alternative search to 256 expanded recipe nodes", () => {
    const recipes = Array.from({ length: 5 }, (_, depth) =>
      Array.from({ length: 8 }, (_, option) => ({
        output: `part_${depth}`,
        count: 1,
        inputs: { [`part_${depth + 1}`]: 1, [`extra_${option}`]: 1 },
      })),
    ).flat();
    const result = planCrafting(
      { itemName: "part_0", count: 1, origin: "have" },
      inventory({}),
      sourceFor(recipes),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_NODE_LIMIT");
    expect(result.steps.length).toBeLessThanOrEqual(64);
  });

  it("discloses truncated recipe choices even when one visible recipe is feasible", () => {
    const recipes = Array.from({ length: 9 }, (_, index) => ({
      output: "result",
      count: 1,
      inputs: { [`raw_${index}`]: 1 },
    }));
    const result = planCrafting(
      { itemName: "result", count: 1, origin: "have" },
      inventory({ raw_0: 1 }),
      sourceFor(recipes),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_RECIPES_PARTIAL");
  });

  it("rejects unsafe intermediate arithmetic instead of rounding quantities", () => {
    const result = planCrafting(
      { itemName: "result", count: 64, origin: "have" },
      inventory({}),
      sourceFor([{ output: "result", count: 1, inputs: { raw: Number.MAX_SAFE_INTEGER } }]),
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_QUANTITY_OVERFLOW");
  });

  it.each([0, 65, 1.5, Number.NaN])("rejects invalid requested count %s", (count) => {
    const result = planCrafting(
      { itemName: "bread", count, origin: "have" },
      inventory({}),
      breadSource,
      { confirmedCraftCount: null },
      signal(),
    );
    expect(result.status).toBe("unavailable");
    expect(result.reasons).toContain("RESOURCE_PLAN_INVALID_INPUT");
    expect(result.steps).toEqual([]);
  });

  it("reports the actual missing wheat when real compression recipes form a cycle", () => {
    const source = vanillaSource();
    const result = planCrafting(
      { itemName: "bread", count: 1, origin: "self_craft" },
      inventory({ wheat: 2 }),
      source,
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(result.status).toBe("partial");
    expect(result.reasons).toContain("RESOURCE_PLAN_CYCLE");
    expect(result.missing).toEqual([{ name: "wheat", count: 1 }]);
    expect(result.steps).toEqual([]);
    const supplied = planCrafting(
      { itemName: "bread", count: 1, origin: "self_craft" },
      inventory({ hay_block: 1 }),
      source,
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(supplied.status).toBe("planned");
    expect(supplied.missing).toEqual([]);
    expect(supplied.steps.map((step) => step.itemName)).toEqual(["wheat", "bread"]);
  });

  it.each(["have", "self_craft"] as const)(
    "reserves the held goal quantity when replanning %s through reversible recipes",
    (origin) => {
      const result = planCrafting(
        { itemName: "wheat", count: 10, origin },
        inventory({ wheat: 9 }),
        vanillaSource(),
        { confirmedCraftCount: 10 },
        signal(),
      );
      expect(result.additionalOutputRequired).toBe(1);
      expect(result.status).toBe("partial");
      expect(result.reasons).toContain("RESOURCE_PLAN_CYCLE");
      expect(result.missing.length).toBeGreaterThan(0);
      expect(result.steps).toEqual([]);
    },
  );

  it("can reuse target stock when new output alone satisfies the final held quantity", () => {
    const result = planCrafting(
      { itemName: "wheat", count: 9, origin: "self_craft" },
      inventory({ wheat: 9 }),
      vanillaSource(),
      { confirmedCraftCount: 0 },
      signal(),
    );
    expect(result.status).toBe("planned");
    expect(result.missing).toEqual([]);
    expect(result.steps.map((step) => step.itemName)).toEqual(["hay_block", "wheat"]);
    expect(result.steps.at(-1)?.producedCount).toBe(9);
  });

  it("rolls back shared stock and steps after a first alternative hits a cycle", () => {
    const source = sourceFor([
      { output: "result", count: 1, inputs: { a_shared: 1, z_loop: 1 }, table: true },
      { output: "result", count: 1, inputs: { a_shared: 1 } },
      { output: "z_loop", count: 1, inputs: { z_loop: 1 } },
    ]);
    const read: string[] = [];
    const result = planCrafting(
      { itemName: "result", count: 1, origin: "have" },
      inventory({ a_shared: 1 }),
      {
        ...source,
        recipesAll: (id) => {
          read.push(source.itemName(id)!);
          return source.recipesAll(id);
        },
      },
      { confirmedCraftCount: null },
      signal(),
    );
    // A successful fully supplied branch ends the search, so this read proves
    // that the failing branch was attempted before the selected alternative.
    expect(read).toContain("z_loop");
    expect(result.status).toBe("planned");
    expect(result.missing).toEqual([]);
    expect(result.reasons).toEqual([]);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.ingredients).toEqual([{ name: "a_shared", count: 1 }]);
  });
});
