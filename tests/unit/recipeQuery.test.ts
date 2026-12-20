import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { queryRecipes } from "../../src/resources/recipeQuery.js";
import type { InventoryView } from "../../src/resources/resourceTypes.js";
const require = createRequire(import.meta.url);
const registry = require("minecraft-data")("1.21.5");
const Recipe = require("prismarine-recipe")("1.21.5").Recipe;
const inventory: InventoryView = {
  items: [{ name: "wheat", count: 2 }],
  equipment: [],
  complete: true,
  observedAt: "2026-10-15T00:00:00.000Z",
};
const source = {
  itemByName: (name: string) => registry.itemsByName[name],
  itemName: (id: number) => registry.items[id]?.name,
  recipesAll: (id: number) => Recipe.find(id, null),
};
describe("registry recipes and material deficits", () => {
  it("accepts the vanilla namespace without inventing custom namespaces", () => {
    expect(queryRecipes("minecraft:bread", 2, inventory, source).options[0]?.ingredients).toEqual([
      { name: "wheat", required: 6, available: 2, missing: 4 },
    ]);
    expect(queryRecipes("mod:bread", 2, inventory, source).status).toBe("unavailable");
  });
  it("finds real bread recipe despite missing ingredients, with accurate combined deficits", () => {
    const result = queryRecipes("bread", 2, inventory, source);
    expect(result.status).toBe("ready");
    expect(result.options[0]).toMatchObject({
      source: "sdk_registry",
      serverVerified: false,
      requiresTable: true,
      outputPerCraft: 1,
      craftCount: 2,
      ingredients: [{ name: "wheat", required: 6, available: 2, missing: 4 }],
    });
  });
  it("converts requested output to crafts using actual recipe multiplicity", () => {
    const result = queryRecipes("oak_planks", 5, inventory, source);
    expect(result.options[0]).toMatchObject({
      outputPerCraft: 4,
      craftCount: 2,
      ingredients: [{ name: "oak_log", required: 2, available: 0, missing: 2 }],
    });
  });
  it("does not invent custom or smelting recipes", () => {
    expect(queryRecipes("unknown_custom_bread", 1, inventory, source).status).toBe("unavailable");
    expect(queryRecipes("cooked_cod", 1, inventory, source).status).toBe("unavailable");
  });
  it("aggregates duplicate inputs before spending and limits options to eight", () => {
    const fakeSource = {
      ...source,
      recipesAll: () =>
        Array(10).fill({
          result: { id: registry.itemsByName.bread.id, count: 1 },
          ingredients: [
            { id: registry.itemsByName.wheat.id, count: 1 },
            { id: registry.itemsByName.wheat.id, count: 1 },
          ],
          requiresTable: false,
        }),
    };
    const result = queryRecipes("bread", 2, inventory, fakeSource);
    expect(result.options).toHaveLength(8);
    expect(result.truncated).toBe(true);
    expect(result.options[0]!.ingredients).toEqual([
      { name: "wheat", required: 4, available: 2, missing: 2 },
    ]);
  });
  it("fails closed on malformed recipe fields or incomplete usable inventory", () => {
    const malformed = {
      ...source,
      recipesAll: () => [
        {
          result: { id: registry.itemsByName.bread.id, count: 0 },
          ingredients: [],
          requiresTable: false,
        },
      ],
    };
    expect(queryRecipes("bread", 1, inventory, malformed).status).toBe("unavailable");
    expect(queryRecipes("bread", 1, { ...inventory, complete: false }, source).status).toBe(
      "partial",
    );
    expect(() => queryRecipes("bread", 65, inventory, source)).toThrow();
  });
});
