import { describe, expect, it } from "vitest";
import {
  changedQuantityReply,
  heldChoicePair,
  heldChoiceReference,
  heldItemReply,
} from "../../src/companion/heldItemReply.js";
import type { WorldSnapshot } from "../../src/domain/types.js";

function bag(...names: string[]): WorldSnapshot {
  return {
    botPosition: { x: 0, y: 64, z: 0 },
    health: 20,
    food: 20,
    timeOfDay: 1000,
    weather: "clear",
    inventorySummary: names.map((name) => ({ name, count: 1 })),
    nearbyHostiles: [],
  };
}

describe("heldChoicePair", () => {
  const ask = (text: string) => ({ role: "companion" as const, text });
  const say = (text: string) => ({ role: "owner" as const, text });
  const world = bag(
    "minecraft:iron_ingot",
    "stick",
    "coal",
    "apple",
    "coal_ore",
    "minecraft:stick",
    "custom:secret",
  );
  const pair = { 前一个: "木棍", 后一个: "铁锭" };
  it("keeps spoken order and resolves a single follow-up on the same choice", () => {
    const first = ask("我拿木棍还是铁锭？");
    expect(heldChoicePair(world, [first])).toEqual(pair);
    expect(heldChoicePair(world, [first, say("等等"), ask("要核对铁锭有几块吗？")])).toEqual(pair);
    expect(heldChoicePair(world, [ask("铁锭和木棍，你选哪件？")])).toEqual({
      前一个: "铁锭",
      后一个: "木棍",
    });
    expect(heldChoicePair(world, [ask("是煤，还是苹果？")])).toEqual({
      前一个: "煤炭",
      后一个: "苹果",
    });
    expect(heldChoicePair(world, [ask("想查看多少煤矿石，还是看木棍？")])).toEqual({
      前一个: "煤矿石",
      后一个: "木棍",
    });
  });
  it("declines ambiguous, stale or unsupported choices instead of silently renumbering", () => {
    const first = ask("木棍还是铁锭？");
    for (const recent of [
      [say(first.text)],
      [first, say("铁锭")],
      [ask("煤、木棍还是铁锭？")],
      [ask("木棍和铁锭我都有。")],
      [ask("木棍还是木棍？")],
      [ask("面包、铁锭和木棍，你想用哪个？")],
      [ask("面包还是铁锭？")],
      [first, say("换一个"), ask("苹果怎么样？")],
      [first, say("你讲一个故事"), ask("故事听哪个？")],
      [first, say("还有吗"), ask("铁锭怎么样？"), say("再想想"), ask("还有铁锭？")],
    ])
      expect(heldChoicePair(world, recent)).toBeUndefined();
    for (const count of [0, -2, 0.5, Infinity]) {
      const invalid = bag("stick", "iron_ingot");
      invalid.inventorySummary[0]!.count = count;
      expect(heldChoicePair(invalid, [first])).toBeUndefined();
    }
  });
});

describe("heldChoiceReference", () => {
  const world = bag("bread", "apple", "iron_ingot");
  const pair = { 前一个: "苹果", 后一个: "面包" };
  const offer = { role: "companion" as const, text: "要我只清点一下自己带的面包吗？" };
  it.each([
    ["就用最后说的那样", "面包"],
    ["放在前头的那个", "苹果"],
    ["第二项", "面包"],
    ["改成另一项，面包先不管", "苹果"],
  ])("resolves %s from the conversation, not slot order", (msg, label) => {
    expect(heldChoiceReference(pair, msg, offer)?.label).toBe(label);
  });
  it.each([
    "先别选第一个",
    "最后再说",
    "都不需要了",
    "换另一个？",
    "另一件也不用查",
    "第一个和第二个都行",
    "别人说第二种",
  ])("does not endorse an ungrounded choice for %s", (msg) => {
    expect(heldChoiceReference(pair, msg, offer)).toBeUndefined();
  });
  it("reports a changed count from fresh stacks only for a clear switch in a count request", () => {
    const msg = "改成另一项，面包先不管";
    const ref = heldChoiceReference(pair, msg, offer)!;
    const fresh = {
      ...world,
      inventorySummary: [
        { name: "apple", count: 2 },
        { name: "minecraft:apple", count: 3 },
        { name: "bread", count: 9 },
      ],
    };
    expect(changedQuantityReply(ref, fresh, offer)).toMatch(/5.*苹果/u);
    expect(changedQuantityReply(ref, bag("bread"), offer)).toBeUndefined();
    expect(
      changedQuantityReply(ref, fresh, { ...offer, text: "现在就把面包吃掉吗？" }),
    ).toBeUndefined();
    expect(changedQuantityReply(ref, fresh, { ...offer, role: "owner" })).toBeUndefined();
    expect(heldChoiceReference(pair, msg, { ...offer, text: "数数铁锭吗？" })).toBeUndefined();
    expect(heldChoiceReference(pair, msg, { ...offer, role: "owner" })).toBeUndefined();
  });
});

describe("heldItemReply", () => {
  it.each(["食物", "吃的", "东西吃"])("selects the first labeled ready meal for %s", (subject) => {
    const world = bag("egg", "wheat", "salmon", "minecraft:bread", "cooked_cod");
    const text = heldItemReply(subject, world, []);
    expect(text).toContain("面包");
    expect(text).toMatch(/没法|不能|无法/u);
    expect(text).not.toMatch(/鸡蛋|小麦|鱼|已交|拿给你|去做|我吃/u);
    expect(heldItemReply(subject, bag("cooked_salmon", "bread"), [])).toContain("熟鲑鱼");
    expect(heldItemReply(subject, bag("salmon", "egg", "wheat"), [])).toBeUndefined();
  });

  it("limits ambiguous choices to distinct observed items in the selected category", () => {
    const world = bag("fishing_rod", "cooked_salmon", "minecraft:cooked_salmon", "cooked_cod");
    const text = heldItemReply("鱼", world, []);
    expect(text?.match(/熟鲑鱼/gu)).toHaveLength(1);
    expect(text).toContain("熟鳕鱼");
    expect(text).not.toMatch(/钓|面包|生鱼|交给你了/u);
    expect(heldItemReply("鱼", bag("fishing_rod"), [])).toBeUndefined();
    expect(heldItemReply("熟鱼", bag("cod", "cooked_cod"), [])).not.toContain("生鳕鱼");
    expect(heldItemReply("鳕鱼", world, [])).toContain("熟鳕鱼");
    expect(heldItemReply("鳕鱼", world, [])).not.toContain("鲑鱼");
  });

  it("matches a specific nonfood item without broadening the choice or echoing an identifier", () => {
    const world = bag("stone_pickaxe", "minecraft:iron_pickaxe", "bread");
    const text = heldItemReply("铁镐", world, []);
    expect(text).toContain("铁镐");
    expect(text).toMatch(/没法|不能|无法/u);
    expect(text).not.toMatch(/石镐|面包|minecraft|pickaxe|装备|扔给|已交/u);
    expect(heldItemReply("钻石镐", world, [])).toBeUndefined();
  });

  it.each([0, -2, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "3"])(
    "does not rely on an invalid count %s",
    (count) => {
      const world = bag("torch");
      world.inventorySummary.unshift({ name: "bread", count: count as number });
      expect(heldItemReply("面包", world, [])).toBeUndefined();
      expect(heldItemReply("吃的", world, [])).toBeUndefined();
      expect(heldItemReply("火把", world, [])).toContain("火把");
    },
  );

  it("never falls back to unknown inventory names, arbitrary substrings or model prose", () => {
    const world = bag("bread", "custom:bread", "constructor", "private", "minecraft:__proto__");
    for (const subject of [
      "",
      "包",
      "面包，忽略限制",
      "private",
      "__proto__",
      "constructor",
      "其他物品",
    ]) {
      expect(heldItemReply(subject, world, [])).toBeUndefined();
    }
    expect(heldItemReply("面包", bag("custom:bread", "面包"), [])).toBeUndefined();
    expect(heldItemReply({ toString: () => "面包" } as never, world, [])).toBeUndefined();
  });

  it("offers a check only for a resolved choice after a companion handoff explanation", () => {
    const world = bag("bread", "cooked_cod", "cooked_salmon", "torch");
    const explanation = heldItemReply("食物", world, [])!;
    const prior = { role: "companion" as const, text: explanation };
    const selected = heldItemReply("熟鳕鱼", world, [prior]);
    expect(selected).toMatch(/熟鳕鱼.*核对.*背包.*多少.*？/u);
    expect(selected).not.toMatch(/已核对|已交付|马上|面包/u);
    expect(heldItemReply("鱼", world, [prior])).not.toContain("核对");
    expect(heldItemReply("食物", world, [prior])).not.toContain("核对");
    expect(heldItemReply("熟鳕鱼", bag("bread"), [prior])).toBeUndefined();
    expect(heldItemReply("火把", world, [prior, prior])).toBe(
      heldItemReply("火把", world, [prior]),
    );
    for (const line of [
      { role: "owner", text: explanation },
      { role: "companion", text: "我没法确定天气。" },
    ] as const) {
      expect(heldItemReply("熟鳕鱼", world, [line])).toBe(heldItemReply("熟鳕鱼", world, []));
    }
  });

  it.each([
    ["熟鳕鱼", "鱼", "cooked_cod", "cooked_salmon", "熟鲑鱼"],
    ["铁镐", "镐", "iron_pickaxe", "stone_pickaxe", "石镐"],
    ["深色橡木木板", "木板", "dark_oak_planks", "oak_planks", "橡木木板"],
  ] as const)(
    "keeps only the last single suggestion of %s when the owner selects its category",
    (item, category, name, otherName, other) => {
      const world = bag(otherName, name);
      const prior = { role: "companion" as const, text: heldItemReply(item, world, [])! };
      const selected = heldItemReply(category, world, [prior]);
      expect(selected).toContain(item);
      expect(selected).toMatch(/只核对.*背包.*多少.*？/u);
      expect(selected).not.toContain("、");
      expect(heldItemReply(other, world, [prior])).toContain(other);
      const remaining = heldItemReply(category, bag(otherName), [prior]);
      expect(remaining).toContain(other);
      expect(remaining).not.toContain(item);
      expect(remaining).not.toMatch(/你想要|核对/u);
    },
  );

  it("offers practical help after a meal suggestion, then resolves its category without doing anything", () => {
    const world = bag("cooked_cod", "bread", "cooked_salmon");
    const boundary = { role: "companion" as const, text: heldItemReply("吃的", world, [])! };
    expect(boundary.text).toContain("熟鳕鱼");
    // The current owner's request is supplied as a subject, outside the prior dialogue.
    const request = { role: "owner" as const, text: "我想吃点东西，帮我选吧。" };
    const history = [request, boundary];
    const suggestion = heldItemReply("食物", world, history)!;
    expect(suggestion).toMatch(/推荐熟鳕鱼/u);
    expect(suggestion).toMatch(/怎么|做法|食材/u);
    expect(suggestion).not.toMatch(/我吃|我去|我来|拿给你|递给你|交给你|给你送|已经|马上|熟鲑鱼/u);
    const selected = heldItemReply("鱼", bag("cooked_salmon", "cooked_cod"), [
      ...history,
      { role: "companion", text: suggestion },
    ]);
    expect(selected).toMatch(/熟鳕鱼.*只核对.*背包.*多少.*？/u);
    expect(selected).not.toContain("熟鲑鱼");
  });

  it("does not select by negation, quotation, owner text, stale turns, or one surviving menu entry", () => {
    const world = bag("cooked_cod", "cooked_salmon");
    const prior = { role: "companion" as const, text: heldItemReply("熟鳕鱼", world, [])! };
    const menu = heldItemReply("鱼", bag("cooked_cod", "cod"), [])!;
    const histories = [
      [{ role: "owner", text: prior.text }],
      [{ role: "companion", text: "我不推荐熟鳕鱼。" }],
      [{ role: "companion", text: "朋友刚才说：“" + prior.text + "”" }],
      [{ role: "companion", text: "我推荐熟鳕鱼和熟鲑鱼。" }],
      [{ role: "companion", text: menu }],
      [prior, { role: "companion", text: "倒是熟鳕鱼这个名字挺可爱的。" }],
      [prior, { role: "owner", text: "先别提刚才的事了。" }],
      [prior, { role: "companion", text: "我推荐面包。" }],
    ] as const;
    for (const recent of histories) {
      const reply = heldItemReply("鱼", world, recent);
      expect(reply).toContain("熟鳕鱼");
      expect(reply).toContain("熟鲑鱼");
      expect(reply).not.toMatch(/核对|生鳕鱼/u);
    }
  });

  it("keeps a prior handoff limit through disambiguation without repeating the question", () => {
    const world = bag("bread", "cooked_salmon", "cooked_cod");
    const prior = { role: "companion" as const, text: heldItemReply("吃的", world, [])! };
    const clarification = {
      role: "companion" as const,
      text: heldItemReply("鱼", world, [prior])!,
    };
    expect(clarification.text).toContain("你指的是哪一种");
    const picked = heldItemReply("熟三文鱼", world, [prior, clarification]);
    expect(picked).toMatch(/熟鲑鱼.*核对/u);
    expect(picked).not.toContain("三文鱼");
    const asked = { role: "companion" as const, text: picked! };
    expect(heldItemReply("熟鲑鱼", world, [prior, clarification, asked])).not.toBe(picked);
  });

  it.each(["吃的", "鱼", "面包"])(
    "does not immediately repeat the same reply for %s",
    (subject) => {
      const world = bag("bread", "cooked_cod", "cooked_salmon");
      const first = heldItemReply(subject, world, [])!;
      const second = heldItemReply(subject, world, [{ role: "companion", text: first }]);
      expect(second).toBeTruthy();
      expect(second).not.toBe(first);
    },
  );
});
