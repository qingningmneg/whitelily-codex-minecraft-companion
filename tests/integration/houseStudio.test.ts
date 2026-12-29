import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { HouseStudio, type HouseDraft } from "../../src/companion/houseStudio.js";
import * as timber from "../../src/companion/houseTimber.js";
import { parseOwnerIntentDecision, refersToHouse } from "../../src/companion/intentRouter.js";
import { findHouseReferences } from "../../src/companion/houseReferences.js";
import type { Vec3 } from "../../src/domain/types.js";
import * as references from "../../src/companion/houseReferences.js";
const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await teardownCompanionHarnesses(active.splice(0));
});
const open = ({ y }: Vec3) => ({
  name: y < 64 ? "grass_block" : "air",
  ground: y < 64,
  clear: y >= 64,
  sky: 15,
});
const point = { x: 100, y: 64, z: 100 };
const empty = async () => ({ references: [], online: false, ideas: {} });

async function drawing() {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: HouseDraft[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      if (v) views.push(v);
    },
  });
  active.push(h);
  await h.start();
  h.minecraft.world.ownerPosition = point;
  Object.assign(h.minecraft, { journeyCell: open });
  const queue = (changes: object, edit = true) =>
    h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "house_design", edit, changes }),
    );
  queue({ width: 12, depth: 11, height: 10 }, false);
  await h.ownerSays("设计一套宽12深11高10的房子");
  expect(views).toHaveLength(1);
  return { h, views, queue };
}

it.each([
  ["我可以帮您确认建造。", true],
  ["我来替你确认开工。", true],
  ["我会代您发送“确认建造”。", true],
  ["需要我帮您确认建造吗？", true],
  ["我不能替你确认建造。", false],
  ["我可以帮您确认建造材料。", false],
  ["我可以帮您确认建造地点和尺寸。", false],
  ["要开工，请您本人单独说“确认建造”。", false],
] as const)(
  "keeps building consent with the owner during preview: %s",
  async (last, correction) => {
    const { h, views } = await drawing();
    const reply = "别人提到的‘确认建造’只是建议，但您还没有答应。还没开工，图纸仍在预览中。" + last;
    h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "chat", reply, memoryCandidates: [] }),
    );
    await h.ownerSays("别人说“确认建造”，我没答应");
    const spoken = h.minecraft.chatLog.at(-1);
    if (correction) {
      expect(spoken).not.toContain(last);
      expect(spoken).toMatch(/本人|不能代|亲自/);
      expect(spoken).toMatch(/没有开工|尚未开工/);
    } else expect(spoken).toBe(reply);
    expect(h.taskController.current()).toBeNull();
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(views).toHaveLength(1);
    expect(views[0]?.status).toBe("preview");
  },
);

it.each([
  "旁人说过‘确认建造’，但这不是您的指令，房子还没开工。您可以修改预览图。",
  "那不是你本人的授权，图纸还在预览，你可以再改，我没有开工。",
  "他的话不能代表你的意愿，房子还没开工，图纸还在。",
])("preserves a correct explanation of owner consent: %s", async (reply) => {
  const { h, views } = await drawing();
  h.codex.queueResponseForThread(
    "intent",
    JSON.stringify({ kind: "chat", reply, memoryCandidates: [] }),
  );
  await h.ownerSays("别人说“确认建造”，我没答应");
  expect(h.minecraft.chatLog.at(-1)).toBe(reply);
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(views).toHaveLength(1);
  expect(views[0]?.status).toBe("preview");
});

it("does not turn a model's proxy-approval question into a pending decision", async () => {
  const { h, views } = await drawing();
  h.codex.queueResponseForThread(
    "intent",
    JSON.stringify({ kind: "clarify", question: "要我代你确认施工吗？" }),
  );
  await h.ownerSays("别人说“确认建造”，我没答应");
  expect(h.codex.turnsFor("intent").at(-1)?.text).toContain("唯一能亲自确认开工的主人");
  expect(h.minecraft.chatLog.at(-1)).toContain("只有你本人");
  const turns = h.codex.turnsFor("intent").length;
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "继续建造" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("确认建造"));
  expect(h.codex.turnsFor("intent")).toHaveLength(turns);
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(views).toHaveLength(1);
  expect(views[0]?.status).toBe("preview");
});

it("computes relative preview dimensions from the latest draft, independently of absolute axes", async () => {
  const { h, views, queue } = await drawing();
  queue({ heightDelta: 2 });
  await h.ownerSays("图纸上的房子再加高两格，宽和深都不变");
  expect(views.at(-1)).toMatchObject({ revision: 2, width: 12, depth: 11, height: 12 });
  expect(h.codex.turnsFor("intent").at(-1)?.text).toContain("heightDelta");
  queue({ heightDelta: -1, widthDelta: 2, depth: 9 });
  await h.ownerSays("再降低一格，加宽两格，深改成9格");
  expect(views.at(-1)).toMatchObject({ revision: 3, width: 14, depth: 9, height: 11 });
  queue({ depthDelta: -3, skylight: true });
  await h.ownerSays("图纸的深度减三格，再加个天窗");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/7.*25/);
  expect(views).toHaveLength(3);
  queue({ heightDelta: 1 });
  await h.ownerSays("别人说要加高一格，我没答应");
  expect(views).toHaveLength(3);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("rejects relative values without a live draft, and conflicting or fractional dimensions", async () => {
  for (const changes of [
    { heightDelta: 0 },
    { heightDelta: 1.5 },
    { widthDelta: 2, width: 9 },
    { depthDelta: "2" },
  ])
    expect(() => parseOwnerIntentDecision({ kind: "house_design", edit: true, changes })).toThrow();
  expect(() =>
    parseOwnerIntentDecision({ kind: "house_design", edit: false, changes: { heightDelta: 1 } }),
  ).toThrow();
  const { h, views, queue } = await drawing();
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "取消建房" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("清除"));
  queue({ heightDelta: 1 });
  await h.ownerSays("图纸加高一格");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/没有.*方案|没有.*图纸/);
  expect(views).toHaveLength(1);
});

it("rechecks a repeated size once, without issuing a duplicate revision or losing relocation", async () => {
  const { h, views, queue } = await drawing();
  queue({ width: 12, height: 10 });
  queue({ skylight: true });
  await h.ownerSays("现在给屋顶加个天窗就好");
  expect(views).toHaveLength(2);
  expect(views.at(-1)?.blocks).not.toEqual(views[0]?.blocks);
  expect(h.codex.turnsFor("intent")).toHaveLength(3);
  queue({ width: 12 });
  queue({ width: 12 });
  await h.ownerSays("在图纸上加一个花园");
  expect(views).toHaveLength(2);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/保留|相同/);
  queue({});
  await h.ownerSays("重新选址");
  expect(views.at(-1)?.revision).toBe(3);
});

it.each([
  { kind: "rod_fishing", recipient: "bag" },
  { kind: "house_design", edit: false, changes: { width: 14 } },
  { kind: "house_design", edit: true, changes: {} },
  { kind: "grant_farming_permission", scope: "global" },
  {
    kind: "chat",
    reply: "我记住了",
    memoryCandidates: [{ category: "preference", summary: "越权写入", importance: 3 }],
  },
])("does not broaden an unchanged drawing retry into %j", async (bad) => {
  const { h, views, queue } = await drawing();
  queue({ height: 10 });
  h.codex.queueResponseForThread("intent", JSON.stringify(bad));
  await h.ownerSays("给房子加个阳台");
  expect(h.codex.turnsFor("intent")).toHaveLength(3);
  expect(views).toHaveLength(1);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/保留|相同/);
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("rejects an invented dimension on a correction and rechecks against the last message only", async () => {
  const { h, views, queue } = await drawing();
  queue({ height: 9, width: 13, depth: 12 });
  queue({ width: 13, height: 9 });
  await h.ownerSays("改回9格高，宽度改成13格");
  expect(views.at(-1)).toMatchObject({ width: 13, height: 9, depth: 11, revision: 2 });
  queue({ height: 15 });
  queue({ height: 15 });
  await h.ownerSays("加高２格");
  expect(views).toHaveLength(2);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/尺寸.*保留/);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("accepts an equivalent relative correction only when the resulting drawing matches the stated targets", async () => {
  const { h, views, queue } = await drawing();
  queue({ heightDelta: 4, depth: 13 });
  await h.ownerSays("图纸加高4格，深改成13格");
  expect(views.at(-1)).toMatchObject({ width: 12, depth: 13, height: 14 });
  queue({ width: 13, depth: 13, height: 11 });
  queue({ heightDelta: -3, width: 13 });
  await h.ownerSays("房高调回11格，宽度改成13格吧");
  expect(views.at(-1)).toMatchObject({ width: 13, depth: 13, height: 11, revision: 3 });
  queue({ widthDelta: -2, depthDelta: 2 });
  await h.ownerSays("图纸宽度改回11格，深度改为15格");
  expect(views.at(-1)).toMatchObject({ width: 11, depth: 15, height: 11, revision: 4 });
  queue({ heightDelta: -2, width: 13 });
  queue({ heightDelta: -2, width: 13 });
  await h.ownerSays("图纸改回8格高，宽度改为13格");
  expect(views).toHaveLength(4);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/尺寸.*保留/);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("checks an absolute answer to a relative edit by measuring the actual change", async () => {
  const { h, views, queue } = await drawing();
  queue({ height: 12 });
  await h.ownerSays("把刚才那座加高2格，其他不变");
  expect(views.at(-1)).toMatchObject({ width: 12, depth: 11, height: 12, revision: 2 });
  expect(h.codex.turnsFor("intent")).toHaveLength(2);
  queue({ height: 10 });
  queue({ height: 15 });
  await h.ownerSays("再加高2格");
  expect(views).toHaveLength(2);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/尺寸.*保留/);
});

it("keeps adjacent width and height independent and checks the positive part of a correction", async () => {
  const { h, views, queue } = await drawing();
  queue({ width: 13, heightDelta: 2 });
  await h.ownerSays("宽度改为13格高度加高2格");
  expect(views.at(-1)).toMatchObject({ width: 13, height: 12, revision: 2 });
  queue({ heightDelta: -3 });
  queue({ heightDelta: 2 });
  await h.ownerSays("不要降低3格，改为加高2格");
  expect(views.at(-1)).toMatchObject({ width: 13, height: 14, revision: 3 });
  queue({ heightDelta: -3, width: 14 });
  await h.ownerSays("改回 十一 格高，宽度改为 14 格");
  expect(views.at(-1)).toMatchObject({ width: 14, height: 11, revision: 4 });
  queue({ heightDelta: -3 });
  queue({ heightDelta: -3 });
  await h.ownerSays("图纸不要降低3格");
  expect(views).toHaveLength(4);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("cannot dispatch fishing while repairing a malformed change to the drawing", async () => {
  const { h, views, queue } = await drawing();
  queue({ height: 12, heightDelta: 2 });
  h.codex.queueResponseForThread(
    "intent",
    JSON.stringify({ kind: "rod_fishing", recipient: "bag" }),
  );
  await h.ownerSays("把房子加高2格");
  expect(h.minecraft.chatLog.at(-1)).toContain("图纸");
  expect(h.codex.turnsFor("intent")).toHaveLength(3);
  expect(views).toHaveLength(1);
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it.each([
  ["加高两格", { widthDelta: 3 }],
  ["加高2格", { widthDelta: 2 }],
  ["房子降低2格", { heightDelta: 2 }],
  ["把房子改成宽13高9", { width: 13 }],
  ["把房子改成宽13高9", { height: 13, width: 9 }],
  ["给屋顶加个天窗", { skylight: true, height: 12 }],
  ["啊，改回9格高，宽度改成13格", { width: 13, height: 9, depth: 13 }],
] as const)(
  "keeps the original after two inconsistent proposals for %s",
  async (message, change) => {
    const { h, views, queue } = await drawing();
    queue(change);
    queue(change);
    await h.ownerSays(message);
    expect(views).toHaveLength(1);
    expect(h.minecraft.chatLog.at(-1)).toMatch(/尺寸.*保留/);
  },
);

it("defaults omitted chat memories to none without accepting task, unknown or invalid fields", () => {
  const chat = { kind: "chat", reply: "保留方案，不会开工。" };
  expect(parseOwnerIntentDecision(chat)).toEqual({ ...chat, memoryCandidates: [] });
  for (const bad of [
    { memoryCandidates: null },
    { memoryCandidates: {} },
    { task: {} },
    { foo: 1 },
  ])
    expect(() => parseOwnerIntentDecision({ ...chat, ...bad })).toThrow();
});

async function timberPreview(maxToolCalls = 128, logging?: "ask" | "auto") {
  const views: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    ...(logging && {
      readJourneyOptions: async () => ({ travel: "high", mining: "ask", logging }) as const,
    }),
    requestedTaskLimits: { maxToolCalls },
    publishHouse: async (v) => {
      views.push(v);
    },
  });
  active.push(h);
  await h.start();
  Object.assign(h.minecraft, {
    journeyCell: open,
    followPositions: () => ({ owner: point, bot: point }),
  });
  h.minecraft.world.ownerPosition = point;
  h.minecraft.world.botPosition = point;
  const send = async (message: string) => {
    const n = h.minecraft.chatLog.length;
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.length).toBeGreaterThan(n));
    return h.minecraft.chatLog.at(-1);
  };
  h.minecraft.world.worldSpawn = { x: 0, y: 64, z: 0 };
  await send("从零建房");
  await h.untilTurnSettled();
  return { h, views, send };
}

it.each(["ask", "auto"] as const)(
  "publishes the shelter completion notice with the first manual oak prompt (%s)",
  async (logging) => {
    const { h, send } = await timberPreview(128, logging);
    const mc = h.minecraft;
    const preview = vi.fn(() => ({ refresh: () => true, clear: vi.fn() }));
    Object.assign(mc, { beginBreakPreview: preview });
    const notice = "临时屋已搭好，木门已关好。";
    const take = vi.fn(() => notice);
    const targets = Array.from({ length: 5 }, (_, i) => ({
      blockName: "oak_log",
      position: { ...point, x: point.x + 2, y: point.y + i },
    }));
    let decision: string | undefined;
    const prepare = vi.spyOn(timber, "prepareHouseTimber");
    prepare.mockImplementation(async (_, _origin, _blocks, approval) => {
      // Exercise the service callback even on the old one-argument implementation.
      const confirm: (logs: typeof targets, take: () => string) => Promise<string> =
        approval.confirm;
      decision = await confirm(targets, take);
      return "本段剩余移动额度不足。";
    });

    const start = mc.chatLog.length;
    await send("确认建造");
    await vi.waitFor(() => {
      const asked = mc.chatLog.slice(start).some((s) => s.includes("砍吧"));
      expect(decision !== undefined || asked).toBe(true);
    });
    if (decision === undefined) {
      mc.emit({ kind: "chat", username: "TestOwner", message: "砍吧" });
      h.fireMergeTimers();
    }
    await h.untilExecutionSettled();
    expect(decision).toBe("allowed");
    const manual = logging === "ask";
    expect(preview).toHaveBeenCalledTimes(Number(manual));
    expect(take).toHaveBeenCalledTimes(Number(manual));
    const question =
      "要我砍掉这棵橡树的 5 格原木吗？看清紫色标记后，回复“砍吧”或“不是这棵”。45 秒内不回复我就停下。";
    expect(mc.chatLog.slice(start).filter((s) => /临时屋已搭好|要我砍掉/.test(s))).toEqual(
      manual ? [notice + question] : [],
    );
  },
);

it("only opens the reviewed timber option on a direct zero-start request", async () => {
  const { h, views, send } = await timberPreview();
  expect(views.at(-1)?.blocks).toHaveLength(99);
  expect(views.at(-1)?.note).toContain("橡木");
  expect(
    h.minecraft.calls.some((c) =>
      ["digBlock", "moveTo", "placeBlock", "craftItem"].includes(c.method),
    ),
  ).toBe(false);
  await send("确认建造");
  await h.untilExecutionSettled();
  expect(views.at(-1)?.status).toBe("paused");
  expect(views.at(-1)?.note).toMatch(/橡树|原木/);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("reports the required gathering allowance in game before any search or block changes", async () => {
  const { h, views, send } = await timberPreview(32);
  for (const command of ["确认建造", "继续建造"]) {
    const reply = await send(command);
    await h.untilExecutionSettled();
    expect(reply).toMatch(/设置.*65/);
    expect(views.at(-1)?.status).toBe("paused");
  }
  expect(
    h.minecraft.calls.some((c) =>
      ["findBlocks", "moveTo", "digBlock", "placeBlock", "craftItem"].includes(c.method),
    ),
  ).toBe(false);
});

it("retains the timber plan after an unsupported edit and describes a blocked site without coordinates", async () => {
  const { h, views, send } = await timberPreview();
  h.codex.queueResponseForThread(
    "intent",
    JSON.stringify({ kind: "house_design", edit: true, changes: { skylight: true } }),
  );
  await h.ownerSays("把屋顶加个天窗");
  expect(h.minecraft.chatLog.at(-1)).toContain("保留原方案");
  expect(views.at(-1)).toMatchObject({ revision: 1, title: "生存开窗木屋" });
  Object.assign(h.minecraft, {
    journeyCell: (p: Vec3) =>
      p.y === 64 && p.x === 97 && p.z === 92
        ? { ...open(p), name: "chest", ground: true, clear: false }
        : open(p),
  });
  const reply = await send("确认建造");
  await h.untilExecutionSettled();
  expect(reply).toMatch(/占用|挡住/);
  expect(reply).toMatch(/箱子.*不会拆/);
  expect(reply).not.toMatch(/97|92/);
  expect(views.at(-1)?.note).toContain("97，64，92");
  expect(
    h.minecraft.calls.some((c) => ["findBlocks", "digBlock", "placeBlock"].includes(c.method)),
  ).toBe(false);
});

it("rechecks the same timber target on resume and keeps the obstruction coordinates private", async () => {
  const { h, views, send } = await timberPreview();
  let obstruction: string | undefined = "minecraft:sand";
  Object.assign(h.minecraft, {
    journeyCell: (p: Vec3) => {
      if (p.y !== 64 || p.x !== 97 || p.z !== 92) return open(p);
      return obstruction && { ...open(p), name: obstruction, ground: true, clear: false };
    },
  });
  const start = await send("确认建造");
  await h.untilExecutionSettled();
  expect(start).toMatch(/沙子.*不会拆.*继续建造/);
  expect(start).not.toMatch(/97|92|未加载/);
  expect(views.at(-1)?.note).toMatch(/97，64，92.*沙子/);
  expect(views.at(-1)?.status).toBe("paused");
  obstruction = undefined;
  const retry = await send("继续建造");
  await h.untilExecutionSettled();
  expect(retry).toMatch(/看不清|危险/);
  expect(retry).not.toMatch(/97|92|沙子/);
  expect(views.at(-1)?.status).toBe("paused");
  expect(
    h.minecraft.calls.some((c) =>
      ["findBlocks", "digBlock", "placeBlock", "moveTo", "craftItem"].includes(c.method),
    ),
  ).toBe(false);
});

const list =
  '<a href="/minecraft/cottage-with-balcony#blueprints">View</a><a href="https://bad.example/minecraft/a-house#blueprints">Ignore</a>';
it("removes a requested detail from the current drawing without granting other changes", async () => {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: HouseDraft[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      if (v) views.push(v);
    },
  });
  active.push(h);
  await h.start();
  h.minecraft.world.ownerPosition = point;
  Object.assign(h.minecraft, { journeyCell: open });
  async function propose(text: string, changes: object, edit = true) {
    h.codex.queueResponseForThread(
      "intent",
      JSON.stringify({ kind: "house_design", edit, changes }),
    );
    await h.ownerSays(text);
  }
  await propose(
    "设计一间有天窗和阳台的乡舍",
    { style: "cottage", skylight: true, balcony: true },
    false,
  );
  expect(views).toHaveLength(1);
  await propose("不要再加天窗了，请把天窗去掉，别改屋子其他地方", { skylight: false, width: 25 });
  await propose("不要再加天窗了，请把天窗去掉，别改屋子其他地方", { balcony: false });
  await propose("别建阳台了，把阳台去掉", { balcony: true });
  await propose("不要再加天窗了，把天窗去掉", { skylight: false }, false);
  await propose("邻居说，别建阳台了，去掉图上的阳台吧", { balcony: false });
  await propose("不要再留天窗了，整栋房子我也不想盖了", { skylight: false });
  await propose("不想盖房子了，别建阳台了", { balcony: false });
  expect(views).toHaveLength(1);
  await propose("不要再加天窗了，请把天窗去掉，别改屋子其他地方", { skylight: false });
  expect(views).toHaveLength(2);
  await propose("别建阳台了，去掉图上的阳台吧", { balcony: false });
  expect(views).toHaveLength(3);
  await propose("不要再留天窗了，删掉天窗吧", { skylight: false });
  expect(views).toHaveLength(3);
  await propose("帮我把阳台和天窗加回去", { skylight: true, balcony: true });
  await propose("不要再留天窗了，删掉天窗吧", { skylight: false });
  await propose("不要盖阳台了，图纸删掉阳台", { balcony: false });
  expect(views).toHaveLength(6);
  expect(views.at(-1)?.blocks).toEqual(views[2]?.blocks);
  expect(
    h.minecraft.calls.some((c) => ["digBlock", "placeBlock", "craftItem"].includes(c.method)),
  ).toBe(false);
});

it("keeps the pending tree review live during house progress checks and stops gathering on request", async () => {
  const { h, views, send } = await timberPreview();
  const mc = h.minecraft;
  const bot = { x: 100.5, y: 64, z: 103.5 };
  mc.world.botPosition = bot;
  mc.world.ownerPosition = point;
  mc.world.worldSpawn = { x: 0, y: 64, z: 0 };
  const inspect = (position: Vec3) => {
    const { x, y, z } = position;
    const log = x === 100 && z === 104 && y >= 64 && y < 68;
    const leaf = x === 100 && z === 104 && y === 68;
    return {
      position,
      name: log ? "oak_log" : leaf ? "oak_leaves" : open(position).name,
      properties: log
        ? { axis: "y" }
        : leaf
          ? { persistent: false, distance: 1, waterlogged: false }
          : {},
    };
  };
  const tree = Array.from({ length: 5 }, (_, i) => inspect({ x: 100, y: 64 + i, z: 104 }));
  const clear = vi.fn();
  const preview = vi.fn(() => ({ clear, refresh: () => true }));
  Object.assign(mc, {
    journeyCell: (p: Vec3) => ({ ...open(p), name: inspect(p).name }),
    followPositions: () => ({ owner: point, bot }),
    canSeeTarget: () => true,
    findBlocks: async ({ names }: { names: string[] }) => ({
      blocks: tree.filter((b) => names.includes(b.name)),
      truncated: false,
    }),
    inspectBlock: async (p: Vec3) => inspect(p),
    beginBreakPreview: preview,
  });
  expect(await send("确认建造")).toContain("橡树");
  for (const query of ["查看房子", "确认建造", "继续建造", "进度如何"]) {
    expect(await send(query)).toContain("等你确认");
    expect(preview).toHaveBeenCalledOnce();
    expect(clear).not.toHaveBeenCalled();
    expect(views.at(-1)?.status).toBe("building");
  }
  expect(await send("停止砍树")).toContain("暂停");
  await h.untilExecutionSettled();
  expect(clear).toHaveBeenCalledOnce();
  expect(views.at(-1)?.status).toBe("paused");
  expect(mc.calls.some((c) => ["digBlock", "placeBlock", "craftItem"].includes(c.method))).toBe(
    false,
  );
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
it("ranks public references without accepting HTML commands or arbitrary hosts", async () => {
  const hit = await findHouseReferences("cottage", async (url) => {
    expect(url).toBe("https://www.grabcraft.com/minecraft/houses");
    return list;
  });
  expect(hit.ideas).toEqual({ balcony: true });
  expect(hit.references).toEqual([
    {
      title: "Cottage With Balcony",
      url: "https://www.grabcraft.com/minecraft/cottage-with-balcony#blueprints",
    },
  ]);
  expect(
    await findHouseReferences("starter", async () => {
      throw Error("offline");
    }),
  ).toEqual(await empty());
});
it("never gives a model the right to approve, place, supply coordinates or select a web origin", () => {
  for (const extra of [
    { authorized: true },
    { x: 1 },
    { height: 40 },
    { style: "http://example.org" },
    { block: "tnt" },
  ])
    expect(() =>
      parseOwnerIntentDecision({ kind: "house_design", edit: false, changes: extra }),
    ).toThrow();
  expect(() => parseOwnerIntentDecision({ kind: "confirm_build" })).toThrow();
  expect(() => parseOwnerIntentDecision({ kind: "rod_fishing", recipient: "other" })).toThrow();
});
it("rejects a delayed or expired preview and never authorizes a site without loaded terrain", async () => {
  const values: (HouseDraft | null)[] = [];
  const studio = new HouseStudio(async (v) => {
    values.push(v);
  }, empty);
  await studio.propose({}, false, point, open, () => false);
  expect(values).toEqual([]);
  await studio.propose(
    {},
    false,
    point,
    () => undefined,
    () => true,
  );
  expect(studio.authorize(false)).toMatch(/空地/);
  await studio.propose({}, true, point, open, () => true);
  expect(studio.authorize(false)).toBe(2);
  const ts = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(ts + 1200001);
  expect(studio.authorize(false)).toMatch(/过期/);
  expect(studio.context()).toBeNull();
});
it("respects explicit edits across turns, clears on world change, and never spends materials during review", async () => {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (v) => {
      views.push(v);
    },
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  Object.assign(game, { journeyCell: open, followPositions: () => ({ owner: point, bot: point }) });
  game.world.ownerPosition = point;
  game.world.botPosition = point;
  const send = async (text: string, decision?: object) => {
    if (decision) h.codex.queueResponseForThread("intent", JSON.stringify(decision));
    const n = game.chatLog.length;
    game.emit({ kind: "chat", username: "TestOwner", message: text });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(game.chatLog.length).toBeGreaterThan(n), { timeout: 2200 });
    await h.untilExecutionSettled();
    return game.chatLog.at(-1);
  };
  expect(
    await send("请在水边设计一栋15x16x12的房子", {
      kind: "house_design",
      edit: false,
      changes: { width: 15, depth: 16, height: 12, style: "cottage" },
    }),
  ).toMatch(/第1版/);
  const first = views.at(-1)!;
  expect(first).toMatchObject({
    siteReady: true,
    width: 15,
    depth: 16,
    height: 12,
    status: "preview",
  });
  expect(
    await send("上面加根烟囱，再给我个能看星星的天窗。", {
      kind: "house_design",
      edit: true,
      changes: { chimney: true, skylight: true },
    }),
  ).toMatch(/第2版/);
  const next = views.at(-1)!;
  expect(next).toMatchObject({ revision: 2, width: 15, depth: 16, height: 12 });
  expect(next.blocks).not.toEqual(first.blocks);
  expect(h.codex.turnsFor("intent").at(-1)?.text).toContain('"revision":1');
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(await send("继续建造")).toContain("确认建造");
  expect(await send("取消建房")).toContain("清除");
  expect(await send("确认建造")).toContain("没有");
  expect(views.at(-1)).toBeNull();
  expect(
    game.calls.some((c) => ["placeBlock", "digBlock", "moveTo", "craftItem"].includes(c.method)),
  ).toBe(false);
  expect(
    await send("盖个简易的", { kind: "house_design", edit: false, changes: { style: "starter" } }),
  ).toContain("第3版");
  await send("确认建造");
  expect(views.some((v) => v?.status === "building")).toBe(true);
  expect(views.at(-1)?.status).toBe("paused");
  expect(game.calls.some((c) => ["placeBlock", "digBlock"].includes(c.method))).toBe(false);
  game.emit({ kind: "world_changed" } as Parameters<typeof game.emit>[0]);
  await vi.waitFor(() => expect(views.at(-1)).toBeNull());
});

it("rejects a model trying to bypass the preview with a direct building task", async () => {
  const wrong = JSON.stringify({
    kind: "start_task",
    naturalReply: "现在开工",
    task: {
      goal: "造一个小房子",
      allowedActions: [
        "get_state",
        "find_blocks",
        "move_to",
        "dig_block",
        "place_block",
        "collect_dropped",
        "craft_item",
      ],
      requestedLimits: {},
    },
    memoryCandidates: [],
  });
  const h = await createCompanionHarness({
    intentResponses: [wrong, wrong],
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async () => {},
  });
  active.push(h);
  await h.start();
  await h.ownerSays("造一个小房子");
  expect(h.taskController.current()).toBeNull();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.minecraft.chatLog.join("")).not.toContain("现在开工");
  expect(
    h.minecraft.calls.some((c) => ["placeBlock", "digBlock", "craftItem"].includes(c.method)),
  ).toBe(false);
});
it("cannot turn the refusal to build or a report of someone else's request into consent", async () => {
  const drafts: HouseDraft[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (d) => {
      if (d) drafts.push(d);
    },
    intentResponses: [
      JSON.stringify({ kind: "house_design", edit: false, changes: {} }),
      JSON.stringify({ kind: "rod_fishing", recipient: "owner" }),
    ],
  });
  active.push(h);
  await h.start();
  await h.ownerSays("刚才这个房子我不想盖了");
  await h.ownerSays("他让我钓鱼，我没答应");
  expect(h.taskController.current()).toBeNull();
  expect(drafts).toHaveLength(0);
  expect(h.minecraft.calls.some((c) => ["fish", "placeBlock", "digBlock"].includes(c.method))).toBe(
    false,
  );
});

it("rejects a rod_fishing output for the observed Qwen false positive", async () => {
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    intentResponses: [JSON.stringify({ kind: "rod_fishing", recipient: "owner" })],
  });
  active.push(h);
  await h.start();
  await h.ownerSays("不要再给我钓鱼了");
  expect(h.minecraft.chatLog.at(-1)).toContain("不会下竿");
  expect(h.taskController.current()).toBeNull();
  expect(h.minecraft.calls.some((c) => c.method === "fish")).toBe(false);
});

it("keeps obstruction details in chat while reserving absolute coordinates for the local preview", async () => {
  vi.spyOn(references, "findHouseReferences").mockImplementation(empty);
  const views: HouseDraft[] = [];
  const h = await createCompanionHarness({
    safetyPresetAllows: true,
    compatibilityVerified: true,
    publishHouse: async (v) => {
      if (v) views.push(v);
    },
    intentResponses: [
      JSON.stringify({ kind: "house_design", edit: false, changes: { style: "starter" } }),
    ],
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  const owner = { x: 214, y: 64, z: 201 };
  game.world.ownerPosition = owner;
  game.world.botPosition = owner;
  let blocked = false;
  Object.assign(game, {
    journeyCell: (p: Vec3) =>
      blocked && p.x === 211 && p.y === 64 && p.z === 193
        ? { ...open(p), name: "chest", clear: false, ground: true }
        : open(p),
    followPositions: () => ({ owner, bot: owner }),
  });
  await h.ownerSays("设计一座简易木屋");
  expect(views.at(-1)?.note).toContain("211，64，193");
  blocked = true;
  const n = game.chatLog.length;
  game.emit({ kind: "chat", username: "TestOwner", message: "确认建造" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(game.chatLog.length).toBeGreaterThan(n));
  await h.untilExecutionSettled();
  expect(views.at(-1)?.note).toContain("挡住");
  expect(game.chatLog.at(-1)).toContain("挡住");
  expect(game.chatLog.at(-1)).not.toMatch(/211|193/);
  expect(game.calls.some((c) => ["placeBlock", "digBlock"].includes(c.method))).toBe(false);
});
it.each([
  [false, true, "兼容"],
  [true, false, "安全"],
] as const)(
  "tells the owner which check stopped fishing (%s, %s)",
  async (compatibilityVerified, safetyPresetAllows, detail) => {
    const h = await createCompanionHarness({
      compatibilityVerified,
      safetyPresetAllows,
      intentResponses: [JSON.stringify({ kind: "rod_fishing", recipient: "bag" })],
    });
    active.push(h);
    await h.start();
    await h.ownerSays("钓条鱼吧");
    expect(h.minecraft.chatLog.at(-1)).toContain(detail);
    expect(h.minecraft.chatLog.at(-1)).not.toContain("在线状态");
    expect(h.taskController.current()).toBeNull();
  },
);

it("distinguishes a villa from a village in the construction preview guard", () => {
  expect(refersToHouse("walk to a village")).toBe(false);
  expect(refersToHouse("design a villa")).toBe(true);
  expect(refersToHouse("build a villa!")).toBe(true);
});

it("leaves the preview alone when a runtime is composed but never started", async () => {
  const published: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      published.push(v);
    },
  });
  active.push(h);
  await h.stop();
  await Promise.resolve();
  expect(published).toEqual([]);
});
it("finishes clearing the preview before releasing the runtime data directory", async () => {
  const published: (HouseDraft | null)[] = [];
  const h = await createCompanionHarness({
    publishHouse: async (v) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      published.push(v);
    },
  });
  active.push(h);
  await h.start();
  expect(published).toEqual([null]);
  h.minecraft.emit({ kind: "world_changed" });
  await h.stop();
  expect(published).toEqual([null, null, null]);
});
