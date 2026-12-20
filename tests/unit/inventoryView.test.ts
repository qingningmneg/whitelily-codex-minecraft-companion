import { describe, expect, it } from "vitest";
import { createInventoryView } from "../../src/resources/recipeQuery.js";

function inventory() {
  return {
    type: "minecraft:inventory",
    slots: Array<unknown>(46).fill(null),
    inventoryStart: 9,
    inventoryEnd: 45,
    selectedItem: null,
  };
}
describe("complete usable inventory", () => {
  it("includes seeds after the eleventh stack and aggregates duplicate stacks", () => {
    const f = inventory();
    for (let i = 9; i < 20; i++) f.slots[i] = { name: "stone", count: 1 };
    f.slots[20] = { name: "wheat_seeds", count: 4 };
    f.slots[21] = { name: "stone", count: 32 };
    const view = createInventoryView(f);
    expect(view.complete).toBe(true);
    expect(view.items).toEqual([
      { name: "stone", count: 43 },
      { name: "wheat_seeds", count: 4 },
    ]);
  });
  it("separates equipment, offhand and crafting slots from spendable inventory", () => {
    const f = inventory();
    f.slots[5] = { name: "iron_helmet", count: 1 };
    f.slots[45] = { name: "wheat", count: 2 };
    f.slots[1] = { name: "wheat", count: 3 };
    f.slots[9] = { name: "wheat", count: 1 };
    const view = createInventoryView(f);
    expect(view.items).toEqual([{ name: "wheat", count: 1 }]);
    expect(view.equipment).toEqual([
      { name: "iron_helmet", count: 1, destination: "head" },
      { name: "wheat", count: 2, destination: "offhand" },
    ]);
    expect(view.complete).toBe(false);
  });
  it("marks unrecognized or truncated player slot layouts incomplete", () => {
    const f = inventory();
    f.slots[10] = { name: "wheat", count: -1 };
    expect(createInventoryView(f).complete).toBe(false);
    f.slots.length = 10;
    expect(createInventoryView(f).complete).toBe(false);
    const container = inventory();
    container.type = "minecraft:chest";
    container.slots[9] = { name: "wheat", count: 64 };
    expect(createInventoryView(container)).toMatchObject({
      complete: false,
      items: [],
      equipment: [],
    });
  });
});
