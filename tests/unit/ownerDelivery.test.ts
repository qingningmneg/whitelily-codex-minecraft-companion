import { expect, it } from "vitest";
import { GAME_ACTION_KINDS } from "../../src/domain/types.js";
import { TOOL_ACTION_KINDS } from "../../src/mcp/toolBudget.js";
import { queuedActionSpecSchema } from "../../src/mcp/queuedActionSchema.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { claimsItemHandoff } from "../../src/companion/heldItemReply.js";
import { findNearestContainer } from "../../src/minecraft/nearestChest.js";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
it("ranks matching containers in loaded terrain and respects live facing and occlusion", () => {
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: Math.PI },
    registry: { blocksByName: { furnace: { id: 1 }, chest: { id: 2 } } },
    world: {
      getBlockType: (p: Vec3) =>
        p.y === 64 && p.x === 0 ? ([-1, 3, 5].includes(p.z) ? 1 : p.z === 1 ? 2 : 0) : 0,
    },
    blockAt: (p: Vec3) => ({ position: p.clone() }),
    canSeeBlock: (b: { position: Vec3 }) => b.position.z !== 3,
  };
  const game = bot as unknown as Bot;
  expect(findNearestContainer(game, "furnace", false)).toEqual({ x: 0, y: 64, z: -1 });
  expect(findNearestContainer(game, "furnace", true)).toEqual({ x: 0, y: 64, z: 5 });
  expect(findNearestContainer(game, "chest", true)).toEqual({ x: 0, y: 64, z: 1 });
  bot.entity.yaw = 0;
  expect(findNearestContainer(game, "chest", true)).toBeNull();
  expect(findNearestContainer(game, "furnace", true)).toEqual({ x: 0, y: 64, z: -1 });
});
it("binds mixed assent to a matching single fish meal only", () => {
  const fish = { destination: "owner", meal: true, itemName: "cooked_salmon", count: 1 } as const;
  for (const other of [
    null,
    { ...fish, meal: false },
    { ...fish, count: 3 },
    { ...fish, itemName: "bread" },
    { ...fish, destination: "chest" as const },
  ]) {
    expect(interpretDelivery("可以呀，整点鱼吃", other).kind).toBe("meal");
  }
  for (const text of [
    "给我钓鱼",
    "他说可以呀,整点鱼吃",
    "可以呀，整点鱼吃，别丢",
    "可以呀\n整点鱼吃",
    "你去钓鱼吧",
    "我要去钓鱼",
  ]) {
    expect(interpretDelivery(text, fish).kind).toBe("none");
  }
  expect(interpretDelivery("干嘛干嘛,我就是饿了,整点东西吃呗", null)).toEqual({ kind: "meal" });
});
it("never gives a model queue or an ordinary task a transfer capability", () => {
  const action = { kind: "transfer_item" as const, itemName: "cooked_cod", count: 1 };
  expect(GAME_ACTION_KINDS).not.toContain(action.kind);
  expect(TOOL_ACTION_KINDS).not.toContain(action.kind);
  expect(queuedActionSpecSchema.safeParse(action).success).toBe(false);
  const engine = new SafetyEngine(new ConfirmationStore(), undefined, () => true);
  const ctx = { owner: { x: 2, y: 64, z: 0 }, taskLease: { id: "task", startedAt: 0 } };
  expect(engine.evaluate(action, ctx).kind).toBe("deny");
  expect(engine.evaluate({ ...action, count: 2 }, { ...ctx, ownerTransfer: true }).kind).toBe(
    "deny",
  );
  expect(
    engine.evaluate({ ...action, itemName: "tnt" }, { ...ctx, ownerTransfer: true }).kind,
  ).toBe("deny");
});
it("recognizes the guide's Chinese names and refuses unverifiable claims", () => {
  expect(interpretDelivery("把2块白色羊毛放在离她最近的那个箱子里", null)).toMatchObject({
    kind: "select",
    destination: "chest",
    name: "white_wool",
    count: 2,
  });
  expect(interpretDelivery("三文鱼吧", { ...request, meal: true })).toMatchObject({
    kind: "meal",
    choice: "cooked_salmon",
  });
  expect(interpretDelivery("给我三叉戟", null)).toMatchObject({
    kind: "select",
    name: "trident",
    count: null,
  });
  expect(interpretDelivery("给我一条", request)).toMatchObject({
    kind: "select",
    destination: "owner",
    count: 1,
  });
  expect(claimsItemHandoff("我已经把熟鳕鱼放进最近的箱子里了。")).toBe(true);
  expect(claimsItemHandoff("你捡到了两条熟鳕鱼。")).toBe(true);
});
import {
  interpretDelivery,
  resolveDelivery,
  deliveryReply,
} from "../../src/companion/ownerDelivery.js";
const bag = [
  { name: "cooked_cod", count: 4 },
  { name: "oak_log", count: 12 },
  { name: "iron_pickaxe", count: 1 },
];
const request = { destination: "owner", itemName: "cooked_cod", count: 2 } as const;
it.each([
  ["麻烦把一块羊肉放进炉子里", "furnace", "mutton", 1],
  ["请把一块生羊肉放入熔炉内吧，谢谢你", "furnace", "mutton", 1],
  ["帮我把两块面包放进离你最近的箱子里，谢谢", "chest", "bread", 2],
] as const)(
  "accepts polite, complete deposit instructions: %s",
  (text, destination, name, count) => {
    expect(interpretDelivery(text, null)).toEqual({ kind: "select", destination, name, count });
  },
);
it.each([
  ["两块就好", "chest", "bread", "bread", 2],
  ["面包，三块", "frontChest", undefined, "bread", 3],
  ["放两块面包吧", "barrel", undefined, "bread", 2],
  ["只放两条", "barrel", "cooked_cod", "cooked_cod", 2],
  ["一条就行", "frontBarrel", "cooked_salmon", "cooked_salmon", 1],
  ["生羊肉，两块", "furnace", undefined, "mutton", 2],
  ["一条三文鱼就够了", "owner", undefined, "cooked_salmon", 1],
  ["给我两块就好", "owner", "bread", "bread", 2],
] as const)(
  "keeps the destination and amount of a follow-up: %s",
  (text, destination, prior, name, count) => {
    const offer = { destination, ...(prior ? { itemName: prior } : {}) };
    expect(interpretDelivery(text, offer)).toEqual({ kind: "select", destination, name, count });
    expect(interpretDelivery(text, null).kind).not.toBe("request");
    expect(interpretDelivery(text, null).kind).not.toBe("select");
  },
);
it.each(["先别放了", "算了，别放了", "不用了", "先不放了", "先不存了", "不扔了"])(
  "acknowledges declining a pending handoff: %s",
  (text) => {
    expect(interpretDelivery(text, request).kind).toBe("cancel");
  },
);
it("handles a previous bread pickup as a receipt, not a new transfer", () => {
  expect(interpretDelivery("你刚才给了我几块？", null).kind).toBe("receipt");
});
it.each(["你刚给了我多少？", "我刚捡到啥？", "刚才你给我什么？", "我刚刚捡到了几条？"])(
  "treats a recent pickup question as a read, even with a pending offer: %s",
  (text) => {
    expect(interpretDelivery(text, null)).toEqual({ kind: "receipt" });
    expect(interpretDelivery(text, request)).toEqual({ kind: "receipt" });
  },
);
it.each(["你刚给了我多少？再来一块", "他说我刚捡到啥？", "刚给我一条鱼", "我刚给你什么？"])(
  "only accepts a whole pickup question: %s",
  (text) => {
    expect(interpretDelivery(text, null).kind).toBe("none");
  },
);
it.each(["把2块面包放进箱子，3", "把一条熟鳕鱼放入箱子，十", "把2条熟鲑鱼放进最近的箱子，1"])(
  "asks for one quantity instead of joining conflicting numbers in %s",
  (text) => {
    expect(interpretDelivery(text, null)).toMatchObject({ kind: "clarify", destination: "chest" });
  },
);
it("never joins two conflicting quantity fragments or splits a fish name into a number", () => {
  expect(interpretDelivery("2块，3", { destination: "chest", itemName: "bread" })).toMatchObject({
    kind: "clarify",
    destination: "chest",
  });
  expect(interpretDelivery("将三文鱼存到最近的箱子，2条", null)).toEqual({
    kind: "select",
    destination: "chest",
    name: "cooked_salmon",
    count: 2,
  });
});
it.each([
  "我说的是两条就好",
  "别放两条",
  "只放两条就好，先别动",
  "把两条熟鳕鱼放进箱子，谢谢，先别放",
  "麻烦不要把两条熟鳕鱼放进箱子，谢谢",
  "两条就够了吗？",
  "熟鳕鱼，两条？",
  "放两条，还是三条？",
  "一条熟鳕鱼，两条",
  "面包，三块，不用了",
  "你刚才说放两条就好。",
  "可以，谢谢",
  "先别放两条熟鳕鱼，谢谢",
  "熟鳕鱼，别放两条",
  "熟鳕鱼，放",
  "熟鳕鱼，只存",
  "两条就好\n三条",
])("does not turn a quote, question or conflicting reply into consent: %s", (text) => {
  for (const destination of ["owner", "chest", "frontFurnace", "barrel"] as const) {
    const offer = { destination, itemName: "cooked_cod" };
    expect(interpretDelivery(text, offer).kind).not.toMatch(/^(request|select)$/u);
    expect(interpretDelivery(text, { ...offer, count: 1 }).kind).not.toMatch(/^(request|select)$/u);
  }
});
it("does not turn storage wording into a drop or bypass confirmation for a valuable", () => {
  expect(interpretDelivery("放两条", request).kind).toBe("none");
  expect(interpretDelivery("只放两条熟鳕鱼", request).kind).toBe("none");
  expect(
    resolveDelivery(
      interpretDelivery("一把就好", { destination: "chest", itemName: "iron_pickaxe" }),
      bag,
    ),
  ).toMatchObject({
    kind: "request",
    itemName: "iron_pickaxe",
    count: 1,
    confirm: true,
  });
});
it.each([
  "给我两条熟鳕鱼",
  "我饿了，给我两条鱼",
  "把2条鳕鱼扔给我",
  "请给我 2 条熟鳕鱼吧",
  "丢给我两条鱼",
  "给我两条熟鳕鱼吃",
])("owner request %s", (text) => {
  expect(resolveDelivery(interpretDelivery(text, null), bag)).toMatchObject({
    kind: "request",
    ...request,
  });
});
it.each([
  "把两根橡木原木放在离你最近的箱子里",
  "将2个橡木原木存进最近的箱子",
  "帮我把两块橡木原木放到箱子里面",
  "存两根橡木原木到箱子里",
  "把橡木原木放进最近的箱子里，2个",
])("chest request %s", (text) => {
  expect(resolveDelivery(interpretDelivery(text, null), bag)).toMatchObject({
    kind: "request",
    destination: "chest",
    itemName: "oak_log",
    count: 2,
  });
});
it.each([
  "我给你两条鱼",
  "只聊口味，给我两条鱼",
  "他说给我两条鱼",
  "你能给我两条鱼吗？",
  "给我-1条鱼",
  "给我0条鱼",
  "先别给我两条鱼",
  "给我两条鱼并挖矿",
  "给我两条鱼\n把铁镐放进箱子",
  "给我三条鱼还是两条鱼",
  "可以呀",
  "鱼吧",
  "去钓两条鱼",
  "把鱼放进末影箱",
  "给我两条鱼，不要执行",
])("no authority from %s", (text) => {
  expect(resolveDelivery(interpretDelivery(text, null), bag).kind).not.toBe("request");
});
it("asks which item or how many, honours only an explicit live offer", () => {
  expect(
    resolveDelivery(interpretDelivery("把物品放到离你最近的箱子里面", null), bag),
  ).toMatchObject({ kind: "clarify", destination: "chest" });
  expect(resolveDelivery(interpretDelivery("把鱼存进箱子", null), bag)).toMatchObject({
    kind: "clarify",
    itemName: "cooked_cod",
  });
  expect(interpretDelivery("可以呀", request)).toMatchObject({ kind: "request", ...request });
  expect(interpretDelivery("给我两条鱼", null).kind).toBe("select");
  expect(
    resolveDelivery(interpretDelivery("给我两条鱼", null), [
      ...bag,
      { name: "cooked_salmon", count: 3 },
    ]).kind,
  ).toBe("clarify");
});
it("reports what actually happened", () => {
  expect(
    deliveryReply(request, {
      dropped: 1,
      ownerPicked: 0,
      unresolved: 1,
      otherPicked: 0,
      selfPicked: 0,
    }),
  ).toContain("没确认");
  expect(
    deliveryReply(request, {
      dropped: 2,
      ownerPicked: 2,
      unresolved: 0,
      otherPicked: 0,
      selfPicked: 0,
    }),
  ).toContain("捡到");
});
