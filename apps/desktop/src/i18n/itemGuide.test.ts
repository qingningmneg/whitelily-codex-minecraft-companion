import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import {
  describeItem,
  labelForBackpackItem,
  resolveBackpackItem,
  backpackItemIds,
} from "../../../../src/runtime/itemGuide";

describe("backpack field guide", () => {
  it("resolves only exact, unambiguous Chinese labels from the locked game registry", () => {
    const registry: { name: string }[] = createRequire(import.meta.url)(
      "minecraft-data/minecraft-data/data/pc/1.21.5/items.json",
    );
    expect([...backpackItemIds].sort()).toEqual(registry.map(({ name }) => name).sort());
    for (const { name } of registry) {
      const label = labelForBackpackItem(name);
      expect(label, name).toBe(describeItem(name, "zh-CN").label);
      expect(resolveBackpackItem(label!), name).toBe(name);
    }
    expect(labelForBackpackItem("minecraft:bread")).toBe("面包");
    for (const unknown of [
      "橡木墙",
      "mod:bread",
      "木头",
      " 冒险 ",
      "白色床或红色床",
      "constructor",
    ]) {
      expect(labelForBackpackItem(unknown)).toBeUndefined();
      expect(resolveBackpackItem(unknown)).toBeUndefined();
    }
  });

  it("provides a Chinese name and a local usage note in each language for every Java 1.21.5 item", () => {
    const registry: { name: string }[] = createRequire(import.meta.url)(
      "minecraft-data/minecraft-data/data/pc/1.21.5/items.json",
    );
    const missing = registry.filter(({ name }) => {
      const zh = describeItem(name, "zh-CN");
      const en = describeItem(name, "en");
      return (
        !/\p{Script=Han}/u.test(zh.label) ||
        !/\p{Script=Han}/u.test(zh.description) ||
        !/[a-z]/iu.test(en.description) ||
        /\p{Script=Han}/u.test(en.label + en.description)
      );
    });
    expect(missing.slice(0, 10).map(({ name }) => name)).toEqual([]);
  });

  it.each([
    ["cooked_beef", "牛排", "Steak", /饥饿/],
    ["pufferfish", "河豚", "Pufferfish", /中毒/],
    ["coal", "煤炭", "Coal", /燃料/],
    ["iron_ingot", "铁锭", "Iron Ingot", /桶/],
    ["wheat_seeds", "小麦种子", "Wheat Seeds", /耕地/],
    ["red_bed", "红色床", "Red Bed", /爆炸/],
    ["fishing_rod", "钓鱼竿", "Fishing Rod", /水/],
    ["enchanted_book", "附魔书", "Enchanted Book", /铁砧/],
    ["ender_pearl", "末影珍珠", "Ender Pearl", /传送/],
    ["white_tulip", "白色郁金香", "White Tulip", /染料/],
    ["oak_wood", "橡木", "Oak Wood", /木板/],
    ["stripped_dark_oak_wood", "去皮深色橡木", "Stripped Dark Oak Wood", /木板/],
    ["bamboo_planks", "竹板", "Bamboo Planks", /工作台/],
  ] as const)("distinguishes the practical use of %s", (id, label, english, use) => {
    expect(describeItem(id, "zh-CN")).toMatchObject({
      label,
      description: expect.stringMatching(use),
    });
    expect(describeItem(id, "en").label).toBe(english);
  });
});
