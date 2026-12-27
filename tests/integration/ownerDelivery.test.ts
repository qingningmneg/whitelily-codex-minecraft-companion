import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { DeliveryAccess } from "../../src/companion/ownerDeliveryController.js";
import type { ResourceEvidencePort } from "../../src/minecraft/resourceEvidencePort.js";
const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(active.splice(0));
});
async function setup(standard = true, captureLocalWorld = () => () => true) {
  const ledger = {
    beginEffect: vi.fn(async () => "id"),
    settleEffect: vi.fn(async () => {}),
    pending: vi.fn(async () => []),
  };
  const delivery: DeliveryAccess = {
    ledger,
    scope: () => ({
      saveId: "test",
      character: "Lily",
      dimension: "overworld",
      owner: "TestOwner",
    }),
  };
  const runAction: ResourceEvidencePort["runAction"] = async (_, authority, signal, dispatch) => {
    expect(authority.isLive()).toBe(true);
    await dispatch(signal);
  };
  const h = await createCompanionHarness({
    localActions: { delivery, captureLocalWorld },
    safetyPresetAllows: standard,
    compatibilityVerified: true,
    resourceEvidence: { runAction } as ResourceEvidencePort,
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  game.world.ownerPosition = { x: 2, y: 64, z: 0 };
  game.world.inventorySummary = [{ name: "cooked_cod", count: 4 }];
  let left = 4;
  const drop = vi.fn(async () => {
    left--;
    return {
      sent: true,
      removed: 1 as const,
      picked: "owner" as "owner" | "other" | "unknown" | "self",
    };
  });
  const deposit = vi.fn(async (name: string, n: number) => {
    left -= n;
    return "deposited";
  });
  const chest = vi.fn(() => ({ x: 2, y: 64, z: 1 }));
  Object.assign(game, {
    deliveryCount: async () => left,
    dropOneForOwner: drop,
    nearestChest: chest,
    depositIntoChest: deposit,
  });
  async function say(text: string, desktop = false) {
    if (desktop) await h.service.submitOwnerMessage(text);
    else game.emit({ kind: "chat", username: "TestOwner", message: text });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.service.isBusyForAutonomy()).toBe(false), {
      timeout: 1800,
      interval: 15,
    });
    return game.chatLog.at(-1);
  }
  return { h, game, say, drop, deposit, chest, left: () => left, ledger };
}
it("retires a pending deposit when the owner says not to put anything away", async () => {
  const t = await setup();
  expect(await t.say("把熟鳕鱼放进箱子里")).toMatch(/几|数量|多少/u);
  expect(await t.say("先不放了", true)).toMatch(/停止|取消/u);
  await t.say("两条");
  await vi.waitFor(() => expect(t.game.chatLog.at(-1)).toContain("两条"));
  const late = t.game.chatLog.at(-1);
  expect(late).toMatch(/两条.*取消/u);
  expect(late).not.toMatch(/几条|多少/u);
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(t.deposit).not.toHaveBeenCalled();
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(await t.say("把熟鳕鱼放进箱子里")).toMatch(/几|数量|多少/u);
  await t.say("两条就好");
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(t.left()).toBe(2);
});
it("does not interpret a bare quantity after a new topic as a cancelled delivery", async () => {
  const t = await setup();
  await t.say("把熟鳕鱼放进箱子里");
  await t.say("先不放了");
  for (const line of ["我在数河里的鱼", "两条"]) {
    t.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "chat", reply: "嗯，河里的鱼。", memoryCandidates: [] }),
    );
    await t.h.ownerSays(line);
    expect(t.game.chatLog.at(-1)).toBe("嗯，河里的鱼。");
  }
  expect(t.h.codex.turnsFor("intent")).toHaveLength(2);
  expect(t.deposit).not.toHaveBeenCalled();
});
it.each([
  ["把羊肉放炉子里", "mutton", 1, false, "input"],
  ["把两个生羊肉放进面前的熔炉里", "mutton", 2, true, "input"],
  ["把两个生羊肉放进最近的熔炉", "mutton", 2, false, "input"],
  ["请帮我把3个粗铁放在你眼前的炉子里面", "raw_iron", 3, true, "input"],
  ["把背包里的两块煤炭放到熔炉中", "coal", 2, false, "fuel"],
] as const)(
  "stores only the requested slot via the local route: %s",
  async (line, item, n, front, slot) => {
    const t = await setup();
    const target = { x: 2, y: 64, z: 1 };
    t.game.world.inventorySummary = [{ name: item, count: 4 }];
    const nearestFurnace = vi.fn(() => target);
    const depositIntoFurnace = vi.fn(async () => "deposited");
    Object.assign(t.game, { nearestFurnace, depositIntoFurnace });
    expect(await t.say(line)).toContain("核对过熔炉和背包");
    expect(nearestFurnace).toHaveBeenCalledWith(front);
    expect(depositIntoFurnace).toHaveBeenCalledWith(
      item,
      n,
      target,
      expect.any(AbortSignal),
      expect.any(Function),
      4,
      slot,
    );
    expect(t.ledger.settleEffect).toHaveBeenCalledWith("id", "verified");
    expect(t.deposit).not.toHaveBeenCalled();
    expect(t.drop).not.toHaveBeenCalled();
    expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
  },
);
it("never falls back to a chest, smelting or dropping when the requested furnace is missing", async () => {
  const t = await setup();
  t.game.world.inventorySummary = [{ name: "mutton", count: 4 }];
  const depositIntoFurnace = vi.fn();
  Object.assign(t.game, { nearestFurnace: () => null, depositIntoFurnace });
  expect(await t.say("把羊肉放进熔炉")).toContain("没找到");
  expect(depositIntoFurnace).not.toHaveBeenCalled();
  expect(t.deposit).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("keeps a furnace destination over a clarification and declines unsuitable input", async () => {
  const t = await setup();
  const depositIntoFurnace = vi.fn();
  Object.assign(t.game, { nearestFurnace: () => ({ x: 2, y: 64, z: 1 }), depositIntoFurnace });
  expect(await t.say("把东西放进你面前的炉子里")).toContain("哪种");
  expect(await t.say("两条熟鳕鱼")).toContain("不能");
  expect(depositIntoFurnace).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it("honors the front chest instead of silently picking the nearest one", async () => {
  const t = await setup();
  expect(await t.say("把两条熟鳕鱼放到你面前的箱子里面")).toContain("面前的箱子");
  expect(t.chest).toHaveBeenCalledWith(true);
  expect(t.deposit.mock.calls[0]?.slice(0, 2)).toEqual(["cooked_cod", 2]);
});
it("handles a short quantity reply just once, even across game and desktop", async () => {
  const t = await setup();
  expect(await t.say("把熟鳕鱼放进你面前的箱子里")).toContain("多少");
  expect(await t.say("两条就好", true)).toContain("核对过箱子");
  expect(t.chest).toHaveBeenCalledWith(true);
  expect(t.deposit.mock.calls[0]?.slice(0, 2)).toEqual(["cooked_cod", 2]);
  await t.say("两条就好");
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(t.drop).not.toHaveBeenCalled();
});
it("keeps short 刚 questions read-only across repeated game and desktop pickup checks", async () => {
  const t = await setup();
  expect(await t.say("我刚捡到啥？")).toContain("没有能核实");
  expect(await t.say("给我一条熟鳕鱼")).toContain("捡到了 1 条熟鳕鱼");
  expect(await t.say("你刚给了我多少？", true)).toContain("捡到了 1 条熟鳕鱼");
  expect(await t.say("我刚捡到啥？")).toContain("捡到了 1 条熟鳕鱼");
  expect(t.drop).toHaveBeenCalledTimes(1);
  expect(t.ledger.beginEffect).toHaveBeenCalledTimes(1);
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("does not open a chest when the owner corrects a quantity mid-sentence", async () => {
  const t = await setup();
  expect(await t.say("把2条熟鳕鱼存进箱子，3")).toContain("数量");
  expect(t.chest).not.toHaveBeenCalled();
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(await t.say("三条熟鳕鱼")).toContain("核对过箱子");
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(t.deposit.mock.calls[0]?.slice(0, 2)).toEqual(["cooked_cod", 3]);
});
it("accepts a food then quantity clarification and keeps the furnace input slot", async () => {
  const t = await setup();
  t.game.world.inventorySummary = [{ name: "mutton", count: 4 }];
  const depositIntoFurnace = vi.fn(async () => "deposited");
  const position = { x: 2, y: 64, z: 1 };
  Object.assign(t.game, { nearestFurnace: () => position, depositIntoFurnace });
  expect(await t.say("把东西放进熔炉里")).toContain("哪种");
  expect(await t.say("羊肉，两块")).toContain("核对过熔炉");
  expect(depositIntoFurnace).toHaveBeenCalledWith(
    "mutton",
    2,
    position,
    expect.any(AbortSignal),
    expect.any(Function),
    4,
    "input",
  );
  expect(t.deposit).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it("deposits in the requested barrel and keeps the target over a quantity follow-up", async () => {
  const t = await setup();
  const nearestBarrel = vi.fn(() => ({ x: 3, y: 64, z: 1 }));
  const depositIntoBarrel = vi.fn(async () => "deposited");
  Object.assign(t.game, { nearestBarrel, depositIntoBarrel });
  expect(await t.say("把熟鳕鱼装进你面前的木桶里")).toContain("多少");
  expect(await t.say("2条")).toContain("核对过木桶和背包");
  expect(nearestBarrel).toHaveBeenCalledWith(true);
  expect(depositIntoBarrel).toHaveBeenCalledTimes(1);
  expect(t.deposit).not.toHaveBeenCalled();
  expect(t.drop).not.toHaveBeenCalled();
});
it.each(["陷阱箱", "末影箱", "高炉", "烟熏炉", "潜影盒"])(
  "does not redirect a request for %s",
  async (box) => {
    const t = await setup();
    expect(await t.say("把两条熟鳕鱼放进" + box + "里")).toContain("暂不支持");
    expect(t.drop).not.toHaveBeenCalled();
    expect(t.deposit).not.toHaveBeenCalled();
    expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
  },
);
it.each([
  ["你附近不是就有熔炉吗?", "nearestFurnace", false],
  ["你面前有没有炉子？", "nearestFurnace", true],
  ["找一下你前面的箱子", "nearestChest", true],
  ["最近的木桶在哪？", "nearestBarrel", false],
] as const)(
  "answers a location query without opening or moving anything: %s",
  async (line, method, front) => {
    const t = await setup();
    const locate = vi.fn(() => ({ x: 9, y: 64, z: -3 }));
    Object.assign(t.game, { [method]: locate });
    expect(await t.say(line)).toContain("9, 64, -3");
    expect(locate).toHaveBeenCalledWith(front);
    expect(t.ledger.beginEffect).not.toHaveBeenCalled();
    expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
    expect(t.h.taskController.current()).toBeNull();
    expect(t.h.budget.snapshot().active).toBe(false);
  },
);
it("keeps a one-use concrete meal proposal across both chat channels", async () => {
  const t = await setup();
  const offers = new Set<string>();
  for (const [s, desktop] of [
    ["我饿了", true],
    ["随便吧", false],
    ["鱼吧", true],
  ] as const) {
    const reply = await t.say(s, desktop);
    expect(reply).toContain("熟鳕鱼");
    expect(reply).toContain("丢给你");
    offers.add(reply!);
    expect(t.drop).not.toHaveBeenCalled();
  }
  expect(offers.size).toBe(3);
  await t.say("可以呀");
  expect(t.drop).toHaveBeenCalledTimes(1);
  await t.say("可以呀", true);
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("delivers one confirmed cooked fish after the real hunger exchange and never repeats on a reminder", async () => {
  const t = await setup();
  expect(await t.say("有点饿了耶")).toMatch(/熟鳕鱼.*丢给你.*1/u);
  expect(t.left()).toBe(4);
  expect(await t.say("可以呀,整点鱼吃", true)).toContain("捡到了 1");
  expect(t.left()).toBe(3);
  expect(await t.say("之前说要给我找吃的")).toContain("丢给你");
  expect(t.left()).toBe(3);
});
it("answers the actual pickup follow-up from the confirmed receipt without another task or model call", async () => {
  const t = await setup();
  await t.say("有点饿了耶", true);
  await t.say("可以呀,整点鱼吃", true);
  expect(await t.say("我刚才捡到了什么？有多少？只回答问题就好。", true)).toMatch(
    /刚才.*1 条熟鳕鱼/u,
  );
  expect(await t.say("刚才你给了我什么？")).toMatch(/1 条熟鳕鱼/u);
  expect(t.drop).toHaveBeenCalledTimes(1);
  expect(t.ledger.beginEffect).toHaveBeenCalledTimes(1);
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("verifies the container internally without announcing its coordinates in chat", async () => {
  const t = await setup();
  const reply = await t.say("把2条熟鳕鱼存入最近的箱子");
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(reply).toContain("存入最近的箱子");
  expect(reply).not.toContain("2, 64, 1");
});
it("checks transferable stock without promising unavailable items or reporting a stale pickup", async () => {
  const t = await setup();
  await t.say("给我一条熟鳕鱼");
  t.game.world.inventorySummary = [];
  const count = vi.fn(async () => 0);
  Object.assign(t.game, { deliveryCount: count });
  const start = t.game.chatLog.length;
  expect(await t.say("给我一条熟鳕鱼")).toMatch(/只有 0 条.*不够/);
  expect(t.game.chatLog.slice(start).join("")).not.toContain("再当面丢给你");
  expect(count).toHaveBeenCalled();
  expect(await t.say("我刚刚捡到了什么？")).toContain("没有能核实");
  expect(t.drop).toHaveBeenCalledTimes(1);
  expect(t.ledger.beginEffect).toHaveBeenCalledTimes(1);
});
it("does not carry a confirmed pickup forward after an unverified attempt", async () => {
  const t = await setup();
  await t.say("给我一条熟鳕鱼");
  t.drop.mockResolvedValueOnce({ sent: true, removed: 1, picked: "unknown" });
  await t.say("给我一条熟鳕鱼");
  expect(await t.say("我刚刚捡到了什么？")).toContain("没有能核实");
  expect(t.drop).toHaveBeenCalledTimes(2);
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("cannot reuse the pickup when the save binding changes", async () => {
  let binding = 1;
  const t = await setup(true, () => {
    const start = binding;
    return () => start === binding;
  });
  await t.say("给我一条熟鳕鱼");
  binding++;
  expect(await t.say("刚才我捡到了什么？")).toContain("没有能核实");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("answers a progress question while the same transfer finishes", async () => {
  const t = await setup();
  const gate = Promise.withResolvers<void>();
  const drop = t.drop.getMockImplementation()!;
  t.drop.mockImplementationOnce(async () => {
    await gate.promise;
    return drop();
  });
  const sending = t.say("给我一条熟鳕鱼");
  try {
    await vi.waitFor(() => expect(t.drop).toHaveBeenCalledTimes(1));
    t.game.emit({ kind: "chat", username: "TestOwner", message: "我刚才捡到了什么？" });
    t.h.fireMergeTimers();
    await vi.waitFor(() => expect(t.game.chatLog.at(-1)).toContain("还在核对"));
  } finally {
    gate.resolve();
  }
  expect(await sending).toContain("捡到了 1");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("expires a pickup receipt after the recent dialogue window", async () => {
  const t = await setup();
  await t.say("给我两条熟鳕鱼");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 16 * 60_000);
  try {
    expect(await t.say("你刚才给了我多少？")).toContain("没有能核实");
  } finally {
    clock.mockRestore();
  }
  expect(t.drop).toHaveBeenCalledTimes(2);
});
it("offers available fish before fishing, including when the conversation starts with a food request", async () => {
  const t = await setup();
  expect(await t.say("整点鱼吧")).toMatch(/1.*熟鳕鱼.*丢给你/u);
  expect(t.left()).toBe(4);
  expect(await t.say("可以呀")).toContain("捡到了 1");
  expect(t.left()).toBe(3);
});
it("keeps the owner's exact '随便吧' turn and then binds the named fish", async () => {
  const t = await setup();
  expect(await t.say("有点饿了,你去收集一些东西吃呗")).toContain("熟鳕鱼");
  expect(await t.say("随便吧,我都可以")).toContain("先丢给你");
  expect(await t.say("鱼吧")).toContain("熟鳕鱼");
  expect(t.left()).toBe(4);
  expect(await t.say("可以呀")).toContain("捡到了 1");
});
it("offers an actionable choice if cooked fish are missing", async () => {
  const t = await setup();
  t.game.world.inventorySummary = [
    { name: "bread", count: 3 },
    { name: "fishing_rod", count: 1 },
  ];
  expect(await t.say("整点鱼吧")).toMatch(/熟鱼.*钓鱼/u);
  expect(t.left()).toBe(4);
});
it("stops an active cast without claiming an item was thrown or reporting late loot", async () => {
  const t = await setup();
  t.game.world.inventorySummary.push({ name: "fishing_rod", count: 1 });
  const hook = Promise.withResolvers<void>();
  const cast = vi.spyOn(t.game, "fish").mockImplementation(async () => {
    await hook.promise;
    return { added: [], removed: [] };
  });
  try {
    t.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "rod_fishing", recipient: "bag" }),
    );
    t.game.emit({ kind: "chat", username: "TestOwner", message: "帮我钓鱼" });
    t.h.fireMergeTimers();
    await vi.waitFor(() => expect(cast).toHaveBeenCalledTimes(1));
    t.game.emit({ kind: "chat", username: "TestOwner", message: "停下" });
    t.h.fireMergeTimers();
  } finally {
    hook.resolve();
  }
  await vi.waitFor(() => expect(t.game.chatLog.at(-1)).toMatch(/停止.*钓鱼/u), { timeout: 1300 });
  await t.h.untilExecutionSettled();
  expect(t.h.taskController.current()).toBeNull();
  expect(t.game.chatLog.join("")).not.toMatch(/丢出|钓到|捡到/u);
});
it("rejects ambiguous multiline and third party direction", async () => {
  const t = await setup();
  expect(t.h.service.submitOwnerMessage("给我\n两条鱼")).toBe(false);
  t.game.emit({ kind: "chat", username: "SomeoneElse", message: "给我两条鱼" });
  t.h.fireMergeTimers();
  expect(t.drop).not.toHaveBeenCalled();
});
it("explicitly requests confirmation for all matching items before storing", async () => {
  const t = await setup();
  expect(await t.say("把背包里的鱼都放进离她最近的箱子里")).toContain("4 条熟鳕鱼");
  expect(t.deposit).not.toHaveBeenCalled();
  await t.say("可以呀");
  expect(t.deposit.mock.calls[0]?.slice(0, 2)).toEqual(["cooked_cod", 4]);
});
it("does not throw at last seen coordinates", async () => {
  const t = await setup();
  t.game.world.ownerLastSeenPosition = t.game.world.ownerPosition!;
  delete t.game.world.ownerPosition;
  expect(await t.say("给我两条熟鳕鱼")).toContain("看不到");
  expect(t.drop).not.toHaveBeenCalled();
});
it("can start a delivery on a village path and cross another lowered step between legs", async () => {
  const t = await setup();
  t.game.world.botPosition = { x: 0.5, y: 63.9375, z: 0.5 };
  t.game.world.ownerPosition = { x: 12.5, y: 64, z: 0.5 };
  const probe = vi.fn(
    async (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) => {
      if (from.y !== 64 || to.x !== 10 || to.z !== 0) return "blocked";
      return Array.from({ length: 11 }, (_, x) => ({ x, y: 64, z: 0 }));
    },
  );
  Object.assign(t.game, {
    probeDryPath: probe,
    dryFeetCell: (p: { x: number; y: number; z: number }) => ({
      x: Math.floor(p.x),
      y: p.y === 63.9375 ? 64 : Math.floor(p.y),
      z: Math.floor(p.z),
    }),
  });
  const move = vi.spyOn(t.game, "moveTo").mockImplementation(async (p) => {
    t.game.world.botPosition = { x: p.x + 0.5, y: p.x === 8 ? 63.9375 : 64, z: p.z + 0.5 };
  });
  const reply = await t.say("给我一条熟鳕鱼");
  expect(probe.mock.calls[0]?.[0]).toEqual({ x: 0, y: 64, z: 0 });
  expect(move.mock.calls.map(([p]) => p.x)).toEqual([8, 10]);
  expect(reply).toContain("捡到了 1");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("suggests the owner's recall command on a blocked route, leaving the food untouched", async () => {
  const t = await setup();
  t.game.world.ownerPosition = { x: 22, y: 64, z: 0 };
  Object.assign(t.game, { probeDryPath: async () => "blocked" });
  expect(await t.say("给我一条熟鳕鱼")).toContain("过来");
  expect(t.left()).toBe(4);
});
it("chooses a two-block stand when the owner and companion are on the same spot", async () => {
  const t = await setup();
  t.game.world.botPosition = { x: 20.638, y: 64, z: 20.456 };
  t.game.world.ownerPosition = { ...t.game.world.botPosition };
  const probe = vi.fn(
    async (_from: { x: number; y: number; z: number }, _to: { x: number; y: number; z: number }) =>
      "blocked",
  );
  Object.assign(t.game, { probeDryPath: probe });
  await t.say("给我一条熟鳕鱼");
  const stand = probe.mock.calls[0]![1];
  expect(Math.hypot(stand.x + 0.5 - 20.638, stand.z + 0.5 - 20.456)).toBeGreaterThan(1.7);
  expect(t.left()).toBe(4);
});
it("does not repeat an uncertain dispatch", async () => {
  const t = await setup();
  t.drop.mockResolvedValueOnce({ sent: true, removed: null as never, picked: "unknown" });
  expect(await t.say("给我两条鱼")).toContain("核实");
  expect(t.drop).toHaveBeenCalledTimes(1);
  expect(t.ledger.settleEffect).toHaveBeenCalledWith("id", "unknown");
});
it("stops near a new threat while ignoring distant creatures", async () => {
  const t = await setup();
  t.game.world.nearbyHostiles = [{ kind: "zombie", entityId: 2, position: { x: 1, y: 30, z: 1 } }];
  t.drop.mockImplementationOnce(async () => {
    t.game.world.nearbyHostiles[0]!.position.y = 64;
    return { sent: true, removed: 1, picked: "owner" };
  });
  await t.say("给我两条鱼");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("subtracts the first dispatched item when the owner lowers the total", async () => {
  const t = await setup();
  t.drop.mockImplementationOnce(async () => {
    t.game.emit({ kind: "chat", username: "TestOwner", message: "改成总共一条" });
    t.h.fireMergeTimers();
    return { sent: true, removed: 1, picked: "owner" };
  });
  await t.say("给我两条鱼");
  expect(t.drop).toHaveBeenCalledTimes(1);
  expect(t.game.chatLog.at(-1)).toContain("不能收回");
});
it("doesn't let a later chat message or a different question confirm an offer", async () => {
  const t = await setup();
  await t.say("有点饿了,你去找点东西吃呗");
  t.h.service.recordCompanionSay("你要我清点数量吗？");
  await t.say("可以呀");
  expect(t.drop).not.toHaveBeenCalled();
});
it("handles a moved chest quantity as unverified and retains the audit entry", async () => {
  const t = await setup();
  t.deposit.mockResolvedValueOnce("uncertain");
  expect(await t.say("把2条熟鳕鱼放进最近的箱子")).toContain("核实");
  expect(t.ledger.settleEffect).toHaveBeenCalledWith("id", "unknown");
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(t.drop).not.toHaveBeenCalled();
});
it("drops exactly two, then reports only verified pickup", async () => {
  const t = await setup();
  expect(await t.say("我饿了，给我两条鱼")).toContain("捡到了 2");
  expect([t.left(), t.drop.mock.calls.length]).toEqual([2, 2]);
  expect(t.ledger.beginEffect).toHaveBeenCalledTimes(2);
  expect(t.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("sends the selected quantity to the pinned nearest chest, never to a player", async () => {
  const t = await setup();
  expect(await t.say("把2条熟鳕鱼放进离你最近的箱子里面")).toContain("存入");
  expect(t.deposit.mock.calls[0]?.slice(0, 2)).toEqual(["cooked_cod", 2]);
  expect(t.left()).toBe(2);
  expect(t.drop).not.toHaveBeenCalled();
});
it("keeps a chest clarification across game and desktop", async () => {
  const t = await setup();
  expect(await t.say("把物品放到最近的箱子里面")).toContain("哪种");
  await t.say("两条熟鳕鱼", true);
  expect(t.deposit).toHaveBeenCalledTimes(1);
  expect(t.drop).not.toHaveBeenCalled();
});
it("marks the action failed as well as the task when a container is full", async () => {
  const t = await setup();
  t.deposit.mockResolvedValueOnce("no_space");
  const execute = vi.spyOn(t.h.executor, "execute");
  expect(await t.say("把2条熟鳕鱼存入最近的箱子")).toContain("空间不够");
  expect(t.ledger.settleEffect).toHaveBeenCalledWith("id", "not_applied");
  expect((await execute.mock.results.at(-1)?.value).status).toBe("failed");
});
it("does not substitute a floor drop when there is no chest", async () => {
  const t = await setup();
  t.chest.mockReturnValue(null as never);
  expect(await t.say("把2条熟鳕鱼存入箱子")).toContain("箱子");
  expect(t.drop).not.toHaveBeenCalled();
  expect(t.deposit).not.toHaveBeenCalled();
});
it("stops after one uncertain pickup", async () => {
  const t = await setup();
  t.drop.mockResolvedValue({ sent: true, removed: 1, picked: "unknown" });
  expect(await t.say("给我两条鱼")).toContain("没确认");
  expect(t.drop).toHaveBeenCalledTimes(1);
});
it("blocks when permission is unavailable", async () => {
  const t = await setup(false);
  await t.say("给我两条鱼");
  expect(t.drop).not.toHaveBeenCalled();
  expect(t.ledger.beginEffect).not.toHaveBeenCalled();
});
it("sends no partial order on low stock", async () => {
  const t = await setup();
  await t.say("给我五条熟鳕鱼");
  expect(t.drop).not.toHaveBeenCalled();
});
it("a stop during the first dispatch never throws another item", async () => {
  const t = await setup();
  t.drop.mockImplementationOnce(async () => {
    t.game.emit({ kind: "chat", username: "TestOwner", message: "!stop" });
    return { sent: true, removed: 1, picked: "owner" };
  });
  await t.say("给我两条鱼");
  expect(t.drop).toHaveBeenCalledTimes(1);
});

it.each(["帮我钓个鱼上来", "我说钓鱼给我吃,你个笨蛋", "钓鱼给我吃"])(
  "checks the rod and reports actual shortages before making a promise for %s",
  async (text) => {
    const t = await setup();
    t.game.world.inventorySummary = [{ name: "stick", count: 3 }];
    t.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "rod_fishing", recipient: "owner" }),
    );
    await t.say(text);
    await vi.waitFor(() => expect(t.game.chatLog.length).toBeGreaterThan(0));
    expect(t.game.chatLog.join("")).toMatch(/鱼竿.*2 根线/);
    expect(t.game.chatLog).toHaveLength(1);
    expect(t.h.codex.turnsFor("execution")).toHaveLength(0);
    expect(
      t.game.calls.some((c) =>
        ["fish", "moveTo", "approachFoodFish", "attackFoodFish"].includes(c.method),
      ),
    ).toBe(false);
  },
);

it.each(["owner", "other"] as const)(
  "replaces the old pickup only when the new catch is verified, collector %s",
  async (picked) => {
    let binding = 1;
    const t = await setup(true, () => {
      const start = binding;
      return () => start === binding;
    });
    await t.say("给我一条熟鳕鱼");
    expect(await t.say("刚才你给了我什么？")).toMatch(/1 条熟鳕鱼/u);
    t.drop.mockClear().mockImplementationOnce(async () => {
      t.game.emit({ kind: "chat", username: "TestOwner", message: "刚才我捡到了什么？" });
      t.h.fireMergeTimers();
      return { sent: true, removed: 1, picked };
    });
    t.ledger.settleEffect.mockClear();
    t.game.world.inventorySummary = [{ name: "fishing_rod", count: 1 }];
    Object.assign(t.game, { deliveryCount: async () => 1 });
    const cast = vi.spyOn(t.game, "fish").mockImplementation(async () => {
      t.game.world.inventorySummary.push({ name: "cod", count: 1 });
      return { added: [{ name: "cod", count: 1 }], removed: [] };
    });
    t.h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "rod_fishing", recipient: "owner" }),
    );
    await t.h.ownerSays("帮忙甩一竿，钓到的给我吃");
    expect(cast).toHaveBeenCalledTimes(1);
    expect(t.drop).toHaveBeenCalledTimes(1);
    expect(t.ledger.settleEffect).toHaveBeenCalledWith("id", "verified");
    expect(t.game.chatLog.at(-2)).toMatch(/还在核实这次鱼获/u);
    expect(t.game.chatLog.at(-1)).toMatch(
      picked === "owner" ? /鳕鱼.*你捡到了 1 条生鳕鱼/u : /被别人捡走/u,
    );
    expect(await t.say("刚才我捡到了什么？", true)).toMatch(
      picked === "owner" ? /刚才.*1 条生鳕鱼/u : /没有能核实/u,
    );
    binding++;
    expect(await t.say("我刚刚捡到了什么？")).toContain("没有能核实");
    expect(t.drop).toHaveBeenCalledTimes(1);
    expect(t.h.codex.turnsFor("intent")).toHaveLength(1);
    expect(t.h.codex.turnsFor("execution")).toHaveLength(0);
  },
);
