import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const harnesses: Harness[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await teardownCompanionHarnesses(harnesses.splice(0));
});
const chat = (reply: string) => JSON.stringify({ kind: "chat", reply, memoryCandidates: [] });
const task = (naturalReply: string | null) =>
  JSON.stringify({
    kind: "start_task",
    naturalReply,
    task: { goal: "核实随身食物", allowedActions: ["get_state"], requestedLimits: {} },
    memoryCandidates: [],
  });
const result = (reply: string) =>
  JSON.stringify({ reply, status: "completed", memoryCandidates: [] });
const owner = (text: string) => ({ role: "owner", text });
const lily = (text: string) => ({ role: "companion", text });
async function setup(options: CompanionHarnessOptions = {}) {
  const value = await createCompanionHarness({
    intentResponses: [chat("在呢。"), chat("嗯。"), chat("好。")],
    ...options,
  });
  harnesses.push(value);
  await value.start();
  return value;
}
function recent(h: Harness, role: "intent" | "execution" = "intent", index = -1) {
  const prompt = h.codex.turnsFor(role).at(index)!.text;
  const found = /\nDIALOGUE\n([^\n]+)\nEND_DIALOGUE\n/u.exec(prompt);
  if (!found) throw new Error("No dialogue section");
  return JSON.parse(found[1]!).recent ?? [];
}

it.each(["get_inventory", "equip_item", "consume_item", "say"])(
  "a choice of taste cannot turn the conversation into a task with %s",
  async (action) => {
    const h = await setup({
      intentResponses: [
        chat("西瓜和苹果，你更喜欢哪种？"),
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: { goal: "准备苹果", allowedActions: [action], requestedLimits: {} },
          memoryCandidates: [],
        }),
      ],
    });
    await h.ownerSays("只聊口味，问我更喜欢西瓜还是苹果。");
    await h.ownerSays("苹果吧");
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
    expect(h.minecraft.chatLog.at(-1)).toContain("聊天");
    expect(h.codex.turnsFor("intent").at(-1)?.text).toContain("只在表达喜好");
  },
);

it("keeps an available food as the conversational subject when refusing a false handoff", async () => {
  const h = await setup({
    intentResponses: [
      chat("我有鱼和苹果，可以分你一点。"),
      chat("不知你想问什么。"),
      chat("我想去钓鱼。"),
      chat("我去看看天气。"),
    ],
  });
  h.minecraft.world.inventorySummary = [
    { name: "cooked_salmon", count: 3 },
    { name: "bread", count: 2 },
  ];
  await h.ownerSays("我肚子饿了，想吃你包里的东西。");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/熟鲑鱼.*没法/u);
  await h.ownerSays("你挑吧，随便。");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/推荐熟鲑鱼/u);
  await h.ownerSays("鱼吧。");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/熟鲑鱼.*核对/u);
  h.minecraft.world.inventorySummary = [{ name: "cooked_salmon", count: 1 }];
  await h.ownerSays("好啊");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/1 份熟鲑鱼/u);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.minecraft.chatLog.join("")).not.toMatch(/苹果|钓鱼|天气/u);
});

it("uses current food after a promise to share an unnamed portion", async () => {
  const h = await setup({
    intentResponses: [
      chat("我这里有鱼肉和面包，可以分你一些吃。"),
      chat("我有南瓜派。"),
      chat("需要我钓鱼吗？"),
      chat("我还没数。"),
    ],
  });
  h.minecraft.world.inventorySummary = [{ name: "cooked_cod", count: 4 }];
  await h.ownerSays("我饿了，想从你背包里拿点东西吃。");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/熟鳕鱼.*没法/u);
  await h.ownerSays("随便吧，我都可以");
  expect(h.minecraft.chatLog.at(-1)).toContain("推荐熟鳕鱼");
  await h.ownerSays("鱼吧");
  expect(h.minecraft.chatLog.at(-1)).toMatch(/熟鳕鱼.*核对/u);
  await h.ownerSays("可以呀");
  expect(h.minecraft.chatLog.at(-1)).toContain("4 份熟鳕鱼");
  expect(h.minecraft.chatLog.join("")).not.toMatch(/分你|面包|南瓜派|钓鱼/u);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("does not repeat a food that has disappeared or replace an explicit new topic", async () => {
  const h = await setup({
    intentResponses: [chat("我可以给你一些面包。"), chat("我选择蓝莓。"), chat("晚安。")],
  });
  h.minecraft.world.inventorySummary = [{ name: "bread", count: 3 }];
  await h.ownerSays("有点饿了，给我点吃的吧。");
  h.minecraft.world.inventorySummary = [];
  await h.ownerSays("随便吧");
  expect(h.minecraft.chatLog.at(-1)).not.toMatch(/面包|蓝莓/u);
  await h.ownerSays("换个话题，晚安。");
  expect(h.minecraft.chatLog.at(-1)).toBe("晚安。");
});

const handoffExplanation = "我现在没法把物品直接交给你，拿在手上也不会进你的背包。";
it.each([
  "行，我这就把面包递给你。",
  "我已经把熟鳕鱼放进你的背包了。",
  "我马上把苹果扔给你。",
  "我刚把铁镐交给你了。",
  "饿了吧？我手上有 4 条熟鳕鱼，还热乎的，现在就拿在手上给你～ 想吃烤三文鱼或者面包我包里也有，直接跟我说。",
])(
  "keeps an impossible first-person handoff claim out of both public speech and the next prompt (%s)",
  async (claim) => {
    const h = await setup({ intentResponses: [chat(claim), chat("我能看自己的背包。")] });
    const request = "你能把东西给我吗？";
    await h.ownerSays(request);
    await h.ownerSays("怎么给？");
    expect(h.minecraft.chatLog[0]).toBe(handoffExplanation);
    expect(recent(h)).toEqual([owner(request), lily(handoffExplanation)]);
  },
);

it("checks initial task speech and the say tool without suppressing owner quotations", async () => {
  const start = JSON.stringify({
    kind: "start_task",
    naturalReply: "我马上把木棍递给你。",
    task: { goal: "说明背包情况", allowedActions: ["say"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await setup({ intentResponses: [start, chat("嗯。")], deferredTurns: [0] });
  const request = "我这就把木棍递给你。你背包里还有吗？";
  await h.emitOwnerText(request);
  await h.untilCodexTurns(1);
  const outcome = await h.executeRawTool("minecraft_say", {
    turnLease: h.budgetLeases[0],
    message: "我已经把面包交给你了。",
  });
  h.codex.releaseTurnResult(0, result(""));
  await h.untilExecutionSettled();
  // The first reply explains the limitation. The tool must reject a second false claim.
  expect(outcome.isError).toBe(true);
  expect(h.minecraft.chatLog).toEqual([handoffExplanation]);
  await h.ownerSays("然后呢？");
  expect(recent(h)[0]).toEqual(owner(request));
  expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("已经把面包交给你");
});
it.each([
  "我没法把面包递给你。",
  "我可以把面包拿在手里给你看。",
  "我现在手上有木棍。",
  "我把决定权交给你。",
  "如果我把面包递给你，你会吃吗？",
  "村民说：“我这就把面包交给你。”",
])("preserves a truthful limitation, offer, question or quote (%s)", async (reply) => {
  const h = await setup({ intentResponses: [chat(reply)] });
  await h.ownerSays("再说一遍。");
  expect(h.minecraft.chatLog).toEqual([reply]);
});

it("grounds short replies in the same visible conversation across desktop, game, intent and execution", async () => {
  const hungry = "有点饿了,你去找点东西吃呗";
  const question =
    "是您饿了想让我去弄点吃的给您，还是让我自己去吃点东西？想要哪种食物——我去弄条鱼，还是别的？";
  const any = "随便吧,我都可以";
  const ack = "行啊，我这就弄点吃的，你稍等。";
  const offer =
    "饿了吧？我手上有 4 条熟鳕鱼，还热乎的，现在就拿在手上给你～ 想吃烤三文鱼或者面包我包里也有，直接跟我说。";
  const pick = "鱼吧";
  const confirm = "就选这几条熟鳕鱼，可以吗？";
  const h = await setup({
    intentResponses: [
      JSON.stringify({ kind: "clarify", question }),
      task(ack),
      chat(confirm),
      task(null),
    ],
    executionResponses: [result("未公开的执行摘要"), result("那就选熟鳕鱼。")],
  });
  await h.ownerSays(hungry);
  expect(recent(h)).toEqual([]);
  expect(h.service.submitOwnerMessage(any)).toBe(true);
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.codex.turnsFor("intent")).toHaveLength(2));
  await h.untilTurnSettled();
  // Completed task JSON is private. The published offer comes through the say action.
  await h.executor.execute({ kind: "say", message: offer }, { owner: { x: 0, y: 64, z: 0 } });
  expect(h.minecraft.chatLog).toEqual([question, ack, offer]);
  const pair = [owner(hungry), lily(question)];
  expect(recent(h)).toEqual(pair);
  expect(recent(h, "execution")).toEqual(pair);
  await h.ownerSays(pick);
  const context = [...pair, owner(any), lily(ack), lily(offer)];
  expect(recent(h)).toEqual(context);
  await h.ownerSays("可以呀");
  for (const role of ["intent", "execution"] as const) {
    expect(recent(h, role)).toEqual([...context, owner(pick), lily(confirm)]);
    expect(
      h.codex
        .turnsFor(role)
        .at(-1)!
        .text.match(/可以呀/gu),
    ).toHaveLength(1);
  }
  expect(JSON.stringify(h.savedStates)).not.toContain(offer);
  expect(await h.memories.list()).toEqual([]);
});

it("preserves accepted merged lines individually, excluding bystanders, commands and late output from the current snapshot", async () => {
  const h = await setup();
  await h.ownerSays("想聊点什么");
  await h.ownerSays("!status");
  h.minecraft.emit({ kind: "chat", username: "Bystander", message: "旁人消息" });
  await h.executor.execute(
    { kind: "say", message: "你喜欢吃面包吗？" },
    { owner: { x: 0, y: 64, z: 0 } },
  );
  expect(h.service.submitOwnerMessage("面包")).toBe(true);
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "也可以" });
  h.fireMergeTimers();
  h.service.recordCompanionSay("稍后才送达");
  await h.untilChat("嗯。");
  const pair = [owner("想聊点什么"), lily("在呢。"), lily("你喜欢吃面包吗？")];
  expect(recent(h)).toEqual(pair);
  await h.ownerSays("刚才还说了什么？");
  const lines = recent(h);
  expect(lines).toEqual([
    ...pair,
    owner("面包"),
    owner("也可以"),
    lily("稍后才送达"),
    lily("嗯。"),
  ]);
});

it("includes only successful public speech, never a rejected message or the private model answer", async () => {
  const h = await setup({
    intentResponses: [
      chat("minecraft_get_state 返回了一个秘密。"),
      chat("未投递的选项"),
      chat("我在。"),
    ],
  });
  await h.ownerSays("看看附近");
  vi.spyOn(h.minecraft, "say").mockRejectedValueOnce(new Error("failed to publish"));
  await h.ownerSays("说点别的");
  await h.ownerSays("再试一次");
  expect(recent(h)).toEqual([owner("看看附近"), lily("好，我知道了。"), owner("说点别的")]);
});

it.each(["别采了", "附近有没有煤矿？"])(
  "does not treat a local interruption (%s) as acceptance of an earlier proposal",
  async (message) => {
    const proposal = "要我去采小麦吗？";
    const h = await setup({
      intentResponses: [JSON.stringify({ kind: "clarify", question: proposal }), chat("我在。")],
    });
    await h.ownerSays("想吃面包");
    expect(h.service.submitOwnerMessage(message)).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.service.recentTranscript().at(-1)?.role).toBe("companion"));
    await h.ownerSays("好吧");
    const next = h.codex.turnsFor("intent").at(-1)!.text;
    expect(next).not.toContain(proposal);
    expect(next).not.toContain("上回合只是在澄清");
    expect(next).not.toContain(message);
  },
);

it("keeps the owner's original constraints when a follow-up supersedes a pending memory read", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "lily-rapid-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  const h = await setup({ storageDirectory, scopedMemories: store });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = store.export.bind(store);
  vi.spyOn(store, "export").mockImplementationOnce(async () => {
    entered.resolve();
    await release.promise;
    return read();
  });
  const first = "帮我准备一份鱼，不要吃掉";
  const correction = "还是两份吧";
  try {
    expect(h.service.submitOwnerMessage(first)).toBe(true);
    h.fireMergeTimers();
    await entered.promise;
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: correction });
    h.fireMergeTimers();
  } finally {
    release.resolve();
  }
  await h.untilChat("在呢。");
  expect(h.codex.turnsFor("intent")).toHaveLength(1);
  expect(recent(h)).toEqual([owner(first)]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  await h.ownerSays("还有什么？");
  expect(recent(h)).toEqual([owner(first), owner(correction), lily("在呢。")]);
});

it.each(["chat", "say", "fallback"])(
  "retires a %s offer after a local search without replaying local details",
  async (source) => {
    const offer = "要我去采小麦吗？";
    const h = await setup({
      intentResponses: [
        ...(source === "fallback"
          ? ["bad", "bad"]
          : [chat(source === "chat" ? offer : "我看看。")]),
        chat("我在。"),
      ],
    });
    await h.ownerSays("想吃面包");
    if (source === "say") {
      await h.executor.execute({ kind: "say", message: offer }, { owner: { x: 0, y: 64, z: 0 } });
    }
    const published = h.minecraft.chatLog.at(-1)!;
    expect(published).toContain(source === "fallback" ? "格式无法识别" : offer);
    const query = "附近有没有煤矿？";
    expect(h.service.submitOwnerMessage(query)).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.service.recentTranscript().at(-1)?.role).toBe("companion"));
    await h.ownerSays("好吧");
    const next = h.codex.turnsFor("intent").at(-1)!.text;
    expect(next).not.toContain(published);
    expect(next).not.toContain(query);
    expect(next).not.toContain("上回合只是在澄清");
  },
);

it.each([
  ["嗯，照你说的来。", task("我马上去。")],
  ["可以呀", JSON.stringify({ kind: "grant_farming_permission", scope: "global", reply: null })],
  ["随便吧，我都可以", task(null)],
  [
    "那就这样吧",
    JSON.stringify({
      kind: "chat",
      reply: "走啦",
      memoryCandidates: [{ category: "project", summary: "今后做桥", importance: 4 }],
    }),
  ],
])(
  "does not treat a context-free acknowledgement (%s) as a task, grant or durable fact",
  async (text, decision) => {
    const h = await setup({ intentResponses: [decision], executionResponses: [result("动作")] });
    await h.ownerSays(text);
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.minecraft.chatLog).toEqual(["你指的是哪件事？"]);
    expect(await h.memories.list()).toEqual([]);
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
  },
);

it.each([
  ["我只是转述别人说的话，别操作。", "有人问能不能替他收割小麦。", task(null)],
  [
    "帮我准备点材料",
    "要我帮你看一眼箱子旁边的东西吗？",
    JSON.stringify({ kind: "grant_farming_permission", scope: "global", reply: null }),
  ],
])(
  "does not turn a short agreement into unrequested authority after %s",
  async (text, offer, decision) => {
    const h = await setup({
      intentResponses: [chat(offer), decision],
      executionResponses: [result("动作")],
    });
    await h.ownerSays(text);
    await h.ownerSays("可以呀");
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
    expect(h.minecraft.chatLog.at(-1)).toContain("？");
  },
);

it.each([
  "行呀",
  "可以的",
  "行的呀",
  "嗯嗯，好呀",
  "好～",
  "好？",
  "嗯哼",
  "好嘞，没问题",
  "都行呀",
  "Sure, go ahead!",
])("does not promote a bare acknowledgement (%s) to an independent operation", async (text) => {
  const h = await setup({ intentResponses: [task(null)], executionResponses: [result("动作")] });
  await h.ownerSays(text);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.minecraft.chatLog).toEqual(["你指的是哪件事？"]);
});

it.each([
  ["我来打个招呼。", "很高兴见到你。"],
  ["跟我讲个故事。", "我先从一个传说讲起，好吗？"],
  ["我这会儿只想聊会天，别动手。", "我可以先去看一下吗？"],
  ["我讲讲刚才发生的事。", "队友希望我马上去帮他收麦子。"],
  ["那个村民是怎么说的？", "他说：“我可以先去清点一下。”"],
  ["你的意见呢？", "我不建议去采矿。"],
  ["你喜欢什么颜色？", "要不选黄色或者蓝色？"],
  ["Let's just chat.", "I can check my inventory."],
  ["What's the plan?", "Another player asked me to gather wheat."],
])("keeps social or reported context without accepting a task after %s", async (request, prior) => {
  const h = await setup({
    intentResponses: [chat(prior), task(null)],
    executionResponses: [result("动作")],
  });
  await h.ownerSays(request);
  await h.ownerSays("好呀");
  expect(recent(h)).toEqual([owner(request), lily(prior)]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
});

it.each([
  "我可以先看看自己的背包。",
  "那我先帮你看看。",
  "先帮你清点一下背包吧。",
  "先清点吃的，还是先数工具？",
  "I can check my inventory first.",
  "主人说的“鱼吧”是想让我现在去钓鱼，还是在回应刚才聊到的什么？我还没有鱼竿，先按钓鱼来做吗？",
  "那我跟着你，保持两格距离。",
  "先跟上你，行吗？",
  "选择石镐或铁镐。",
  "要不要先清点一下背包？",
])("preserves a real offer or choice even without a question mark: %s", async (offer) => {
  const h = await setup({
    intentResponses: [chat(offer), task(null)],
    executionResponses: [result("动作")],
  });
  await h.ownerSays("想知道你带了些什么。");
  await h.ownerSays("好呀，听你的。");
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
});

const inventoryOffer = "要我只核对一下自己背包里还有多少吗？";
const publicInventoryOffer = "你想要面包呀。" + inventoryOffer;
it.each([
  ["你好吗？", "吃一块面包", ["consume_item"], false],
  ["您最近还好吗？", "去散步", ["move_to"], false],
  ["你好吗？", "检查背包", ["get_inventory"], false],
  [inventoryOffer, "吃一块面包", ["consume_item"], false],
  [publicInventoryOffer, "检查后吃掉面包", ["get_inventory", "consume_item"], false],
  ["要我只核对一下自己的背包吗？", "观察周围", ["get_state"], false],
  [inventoryOffer, "检查背包", ["get_inventory"], true],
  [publicInventoryOffer, "核对并报告面包数量", ["get_inventory", "say"], true],
  ["我可以只核对自己的背包。", "检查背包", ["get_inventory"], true],
  ["要我自己吃一块面包吗？", "吃一块面包", ["consume_item"], true],
  ["我跟着你走，好吗？", "跟着主人走", ["follow_owner"], true],
] as const)(
  "bounds a short reply to the actual offer %s before %s",
  async (offer, goal, allowedActions, permitted) => {
    const decision = JSON.stringify({
      kind: "start_task",
      naturalReply: null,
      task: { goal, allowedActions, requestedLimits: {} },
      memoryCandidates: [],
    });
    const h = await setup({
      intentResponses: [chat(offer), decision],
      executionResponses: [result("")],
    });
    const request = "你有什么建议？";
    await h.ownerSays(request);
    await h.ownerSays("好呀，听你的。");
    expect(recent(h)).toEqual([owner(request), lily(offer)]);
    expect(h.codex.turnsFor("intent")).toHaveLength(2);
    const execution = h.codex.turnsFor("execution");
    if (!permitted) {
      expect(execution).toHaveLength(0);
      expect(h.taskAuditEvents).toEqual([]);
      expect(h.budgetLeases).toHaveLength(0);
      expect(h.minecraft.chatLog.at(-1)).toContain("？");
      return;
    }
    expect(execution).toHaveLength(1);
    const plan = JSON.parse(execution[0]!.text.split("\nTASK_PLAN\n")[1]!.split("\n")[0]!);
    expect(plan.allowedActions).toEqual(allowedActions);
  },
);

it("allows a conversational answer without forcing a new clarification", async () => {
  const h = await setup({ intentResponses: [chat("要听故事吗？"), chat("村里有只黑猫。")] });
  await h.ownerSays("有点无聊。");
  await h.ownerSays("行呀");
  expect(h.minecraft.chatLog.at(-1)).toBe("村里有只黑猫。");
  expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("请只追问所指的事情");
});

const globalGrant = JSON.stringify({
  kind: "grant_farming_permission",
  scope: "global",
  reply: null,
});
it.each([
  "嗯嗯，好呀",
  "帮我种点小麦。",
  "以后你可以帮我看看天气。",
  "以后可以聊聊这种小麦。",
  "以后可以查天气。这次先种小麦。",
  "You can always check the weather. Plant wheat this time.",
  "我以后可以自己种小麦。",
  "他说以后允许你自己种小麦。",
  "以后不允许自己种小麦。",
  "以后可以自己种小麦吗？",
  "You may plant wheat this time.",
  "Do not grow wheat from now on.",
  "A friend said you can always grow wheat.",
])("requires direct evidence for a global farming grant even after repair: %s", async (message) => {
  const h = await setup({ intentResponses: ["malformed", globalGrant] });
  await h.ownerSays(message);
  expect(h.codex.turnsFor("intent")).toHaveLength(2);
  expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
  expect(h.minecraft.chatLog.at(-1)).toContain("？");
});

it.each([
  "以后可以自己种小麦",
  "可以，以后需要时也可以安全地种小麦",
  "我长期允许你自己种植小麦。",
  "今后你想种小麦就种，不用再问我。",
  "往后准你种点麦子。",
  "From now on you may plant wheat.",
  "You can grow wheat whenever you need to.",
  "I give you permanent permission to farm wheat.",
])("preserves explicit long-term wheat permission: %s", async (message) => {
  const h = await setup({ intentResponses: [globalGrant] });
  await h.ownerSays(message);
  expect(h.currentFarmingPreferenceStatus()).toBe("allowed");
});

it("never infers authority from a valid phrase when the model chose chat", async () => {
  const h = await setup({ intentResponses: [chat("明白了。")] });
  await h.ownerSays("以后可以自己种小麦");
  expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
});

it.each([
  ["你想吃点什么？", "get_inventory", true],
  ["希望我帮你选一种吗？", "get_inventory", true],
  ["要用什么材料呢？", "get_inventory", true],
  ["你想吃点什么？", "consume_item", false],
  ["你想听什么故事？", "get_inventory", false],
  ["他们说我该拿什么？", "get_inventory", false],
])("limits a reply to an open clarification (%s) before %s", async (question, action, allowed) => {
  const h = await setup({
    intentResponses: [
      JSON.stringify({ kind: "clarify", question }),
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: { goal: "核对物品", allowedActions: [action, "say"], requestedLimits: {} },
        memoryCandidates: [],
      }),
    ],
    executionResponses: [result("我知道了。")],
  });
  await h.ownerSays("帮我挑点东西");
  await h.ownerSays("随便吧，我都可以");
  expect(h.codex.turnsFor("execution")).toHaveLength(allowed ? 1 : 0);
});

it("preserves a self-contained request after an acknowledgement", async () => {
  const h = await setup({ intentResponses: [task(null)], executionResponses: [result("已查看")] });
  await h.ownerSays("好呀，帮我看看自己还带着什么吃的。");
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
});

it.each([
  ["你想吃熟鳕鱼，\n还是面包？", "你想吃熟鳕鱼，还是面包？"],
  ["我在呢。\r\n  要听故事吗？", "我在呢。要听故事吗？"],
  ["A fox\rwent home.", "A fox went home."],
  ["我在呢。\u2028要听故事吗？", "我在呢。要听故事吗？"],
])(
  "delivers a wrapped reply once and quotes that exact line across channels (%j)",
  async (input, expected) => {
    const h = await setup({ intentResponses: [chat(input), chat("对。")] });
    const request = "你有想问我的吗？";
    expect(h.service.submitOwnerMessage(request)).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.codex.turnsFor("intent")).toHaveLength(1));
    await h.untilTurnSettled();
    expect(h.minecraft.chatLog).toEqual([expected]);
    await h.ownerSays("可以呀");
    expect(recent(h)).toEqual([owner(request), lily(expected)]);
    expect(h.codex.turnsFor("execution")).toEqual([]);
  },
);

it.each([
  "别担心。\n /say should-not-send",
  "你看。\r\n!allow 1234",
  "看好了。\n  ／say should-not-send",
  "甲".repeat(240) + "/say should-not-send",
  "甲".repeat(239) + "\n乙!survival off",
  "甲".repeat(240) + "\u200b  ／say should-not-send",
  "请看。\n123456",
  "我的密\n钥是隐藏内容",
  "这里是 turn\nLease 内容",
  "位置为 15 64\n18",
  "这里是 minecr\naft_get_state",
  "只有开头\n\u0000",
  "\n  \r\n",
])(
  "rejects the whole unsafe answer before publishing or quoting its prefix (%j)",
  async (input) => {
    const h = await setup({ intentResponses: [chat(input), chat("好。")] });
    const request = "想告诉我什么？";
    await h.ownerSays(request);
    expect(h.minecraft.chatLog).toHaveLength(1);
    const visible = h.minecraft.chatLog[0]!;
    expect([
      "回复分行后含有不适合公开发送的内容，我拦下了整段。可以让我只说明结论。",
      "这条回复可能被游戏识别成命令，我没有发送。可以让我用普通文字说明。",
      "好，我知道了。",
    ]).toContain(visible);
    await h.ownerSays("再说一遍");
    expect(recent(h)).toEqual([owner(request), lily(visible)]);
    expect(h.codex.turnsFor("execution")).toEqual([]);
  },
);

it("keeps handoff protection across wrapped replies", async () => {
  const h = await setup({ intentResponses: [chat("我可以分你一\n些吃。"), chat("好。")] });
  await h.ownerSays("能给我一点吗？");
  expect(h.minecraft.chatLog).toHaveLength(1);
  expect(h.minecraft.chatLog[0]).toContain("没法");
  await h.ownerSays("为什么");
  expect(recent(h).at(-1)).toEqual(lily(h.minecraft.chatLog[0]!));
});

it("keeps the story but retires a one-turn name in both chat and clarification across channels", async () => {
  const h = await setup({
    intentResponses: [
      chat("好的，队长。"),
      chat("平时叫你小雨。"),
      JSON.stringify({ kind: "clarify", question: "队长，你想听个故事吗？" }),
      chat("队长，从前有一只小松鼠。"),
      chat("小松鼠。"),
    ],
  });
  await h.ownerSays("这次叫我队长");
  await h.ownerSays("平时你怎么称呼我？");
  expect(h.service.submitOwnerMessage("想不想给我讲个故事？")).toBe(true);
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.codex.turnsFor("intent")).toHaveLength(3));
  await h.untilTurnSettled();
  await h.ownerSays("可以呀");
  await h.ownerSays("故事主角是谁？");
  expect(h.minecraft.chatLog).toEqual([
    "好的，队长。",
    "平时叫你小雨。",
    "你想听个故事吗？",
    "从前有一只小松鼠。",
    "小松鼠。",
  ]);
  expect(recent(h)).toEqual([
    owner("这次叫我队长"),
    lily("好的，队长。"),
    owner("平时你怎么称呼我？"),
    lily("平时叫你小雨。"),
    owner("想不想给我讲个故事？"),
    lily("你想听个故事吗？"),
    owner("可以呀"),
    lily("从前有一只小松鼠。"),
  ]);
  expect(h.codex.turnsFor("execution")).toEqual([]);
});

it.each(["schema", "malformed", "transport"] as const)(
  "a background %s error cannot interrupt an owner exchange or become the next proposal",
  async (fault) => {
    const problem = Object.assign(new Error("private details"), {
      name: "CodexInvalidStructureError",
    });
    const errors = vi.fn(async () => {});
    const bad = fault === "schema" ? '{"reply":"private incomplete output"}' : "not JSON";
    const h = await setup({
      compatibilityVerified: true,
      safetyPresetAllows: true,
      intentResponses: [chat("想听个小故事吗？"), chat("小猫回家了。")],
      executionResponses: fault === "transport" ? [problem] : [bad, bad],
      logger: { error: errors },
    });
    await h.ownerSays("!mode autonomous");
    await h.ownerSays("问我想不想听故事");
    const prior = [...h.minecraft.chatLog];
    expect(prior.at(-1)).toBe("想听个小故事吗？");
    await h.service.requestAutonomousTurn("autonomous_idle");
    expect(errors).toHaveBeenCalledWith("codex_task_failed", {
      code: "CodexInvalidStructureError",
    });
    expect(h.taskController.budgetSnapshot()).toMatchObject({
      active: false,
      stopReason: "failed",
    });
    expect(h.mode.snapshot().paused).toBe(false);
    expect(h.minecraft.chatLog).toEqual(prior);
    await h.ownerSays("可以呀");
    expect(h.minecraft.chatLog.at(-1)).toBe("小猫回家了。");
    expect(recent(h).slice(-2)).toEqual([owner("问我想不想听故事"), lily("想听个小故事吗？")]);
    expect(h.codex.turnsFor("execution")).toHaveLength(fault === "transport" ? 1 : 2);
  },
);

it("still announces a service-wide outage detected in the background", async () => {
  const h = await setup({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    executionResponses: [new Error("ChatGPT authentication is required")],
  });
  await h.ownerSays("!mode autonomous");
  await h.service.requestAutonomousTurn("autonomous_idle");
  expect(h.mode.snapshot().paused).toBe(true);
  expect(h.minecraft.chatLog.at(-1)).toContain("暂时不可用");
});

it("still delivers a direct owner's model structure failure on the next turn", async () => {
  const error = Object.assign(new Error("not public"), { name: "CodexInvalidStructureError" });
  const h = await setup({ intentResponses: [error, chat("在呢。")] });
  await h.ownerSays("在吗？");
  const failure = "ChatGPT 回复格式异常，请重试。";
  expect(h.minecraft.chatLog).toEqual([failure]);
  await h.ownerSays("再试一次");
  expect(recent(h)).toEqual([owner("在吗？"), lily(failure)]);
});

it("remembers the public failure when the owner asks to retry, without quoting errors", async () => {
  const h = await setup({
    intentResponses: [new Error("private transport diagnostic"), chat("好。")],
  });
  await h.ownerSays("你包里还有面包吗？");
  const failure = "ChatGPT 没有返回可用的答复。请在软件的模型设置里检查连接。";
  expect(h.minecraft.chatLog.at(-1)).toBe(failure);
  await h.ownerSays("再试一次吧");
  expect(recent(h)).toEqual([owner("你包里还有面包吗？"), lily(failure)]);
  expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("private transport diagnostic");
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("retains the public format diagnostic after two invalid responses", async () => {
  const h = await setup({ intentResponses: ["bad", "bad", chat("好的。")] });
  await h.ownerSays("你怎么看？");
  const question = h.minecraft.chatLog.at(-1)!;
  expect(question).toContain("格式无法识别");
  await h.ownerSays("上一句怎么了");
  expect(recent(h)).toEqual([owner("你怎么看？"), lily(question)]);
});

it("retains ordinary conversation when switching modes within the same service", async () => {
  const h = await setup();
  await h.ownerSays("还在吗");
  await h.service.switchModel(
    { modelId: "gpt-5.6-luna", reasoningEffort: "medium" },
    async () => {},
  );
  await h.ownerSays("刚刚说了什么");
  expect(recent(h)).toEqual([owner("还在吗"), lily("在呢。")]);
});

it.each(["erase", "scope", "owner", "reconnect", "restart"] as const)(
  "forgets conversational text across %s even when the UI still displays it",
  async (boundary) => {
    const storageDirectory = await mkdtemp(join(tmpdir(), "lily-short-"));
    const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
    const id = {
      ownerUsername: "TestOwner",
      revision: 1,
      configured: true,
      presence: "online",
    } as const;
    const h = await setup({ storageDirectory, scopedMemories: store, ownerIdentitySnapshot: id });
    await h.ownerSays("不要跨会话复述的小暗号");
    if (boundary === "erase") await store.clear();
    else if (boundary === "scope") h.service.setMemoryScope({ mode: "world", worldId: "second" });
    else if (boundary === "owner") {
      const next = { ...id, revision: 2 };
      h.setOwnerIdentitySnapshot(next);
      h.service.ownerIdentityChanged(next);
      await h.ownerSays("!resume");
    } else if (boundary === "reconnect") {
      h.minecraft.emit({ kind: "disconnected", reason: "lost connection" });
      h.minecraft.emit({ kind: "connected" });
    } else await h.restart();
    await h.ownerSays("还记得吗");
    const [before, after] = h.codex.turnsFor("intent");
    expect(after!.text).not.toContain("不要跨会话复述的小暗号");
    expect(after!.threadId).not.toBe(before!.threadId);
    expect(recent(h)).toEqual([]);
  },
);

it("keeps the topic through a first-time style preference but clears it on deletion", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "lily-style-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  const question = "面包还是鱼？";
  const h = await setup({
    storageDirectory,
    scopedMemories: store,
    intentResponses: [chat(question), chat("嗯。"), chat("好的。"), chat("还在。")],
  });
  const original = "帮我挑一种吃的";
  await h.ownerSays(original);
  await h.ownerSays("以后全局回复简短点");
  await h.ownerSays("第二种吧");
  expect(recent(h).slice(0, 2)).toEqual([owner(original), lily(question)]);
  expect(h.codex.turnsFor("intent").at(-1)?.text).toContain('"verbosity":"brief"');
  await store.forget(1);
  await h.ownerSays("在吗");
  expect(recent(h)).toEqual([]);
});

it("drops a reserved proposal when survival is revoked during the merge window", async () => {
  const proposal = "要我补充口粮吗？";
  const h = await setup({ intentResponses: [chat(proposal), chat("在呢。")] });
  await h.ownerSays("要不要吃点东西？");
  expect(h.service.submitOwnerMessage("可以呀")).toBe(true);
  expect(h.service.submitOwnerMessage("!survival off")).toBe(true);
  h.fireMergeTimers();
  await h.untilChat("在呢。");
  expect(recent(h)).toEqual([]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("passes the published query answer to the next turn without tool payloads or entity ids", async () => {
  const h = await setup({
    deferredTurns: [0],
    intentResponses: [task(null), chat("鲑鱼。")],
    executionResponses: [result("这是私有工具摘要。")],
  });
  h.minecraft.world.nearbyEntities = [
    { id: 17001, kind: "salmon", position: { x: 777, y: 83, z: 555 } },
  ];
  const question = "周围有什么鱼？";
  await h.emitOwnerText(question);
  await h.untilCodexTurns(1);
  const answer = await h.executeRawTool("minecraft_get_state", { turnLease: h.budgetLeases[0] });
  expect(answer.isError).not.toBe(true);
  h.codex.releaseTurnResult(0);
  await h.untilTurnSettled();
  const report = h.minecraft.chatLog.at(-1)!;
  expect(report).toContain("鲑鱼×1");
  await h.ownerSays("你刚才看到的是哪种？");
  expect(recent(h)).toEqual([owner(question), lily(report)]);
  expect(JSON.stringify(recent(h))).not.toMatch(/17001|777|555|私有工具摘要|turnLease/u);
});

it("never reintroduces a deleted preference from a batch waiting to merge", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "lily-erase-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  await store.applyPreference(
    { ownerKey: "testowner", sourceTurn: 1, key: "address", value: "小柠", scope: "global" },
    0,
  );
  const h = await setup({
    storageDirectory,
    scopedMemories: store,
    intentResponses: [chat("知道啦，小柠。"), chat("我在。")],
  });
  await h.ownerSays("还记得小柠吗");
  expect(h.service.submitOwnerMessage("在吗")).toBe(true);
  await store.forget(1);
  h.fireMergeTimers();
  await h.untilChat("我在。");
  expect(h.codex.turnsFor("intent").at(-1)!.text).not.toContain("小柠");
});
