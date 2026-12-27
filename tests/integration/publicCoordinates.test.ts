import { afterEach, expect, it } from "vitest";
import { publicModelSpeech } from "../../src/companion/publicModelSpeech.js";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  outcome,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
async function open(options: CompanionHarnessOptions) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    ...options,
  });
  active.push(h);
  await h.start();
  return h;
}
const acknowledgement = "好，我知道了。";
const position = "我的位置在 (-47, 68, 215)。";
const chat = (reply: string) => JSON.stringify({ kind: "chat", reply, memoryCandidates: [] });

it("blocks coordinate echo before any public chunk is emitted", () => {
  for (const text of [
    "我走到 -47 68 215 了。",
    "位置（-47，68，215）。",
    "目标是（－４７，６８，２１５）",
    "我在 X=-47.5 Y:68 Z=+215",
    "x：−47",
    "Y = 68",
    "坐标 -47.2 / 68 / 215.5",
    "位置 [ -47, 68, 215 ]",
    "X -47, Y 68, Z 215",
    "[-47,\n68, 215]",
    '{"x":-47,"y":68,"z":215}',
    "当前 4\u200b7,68,215",
    "我在 −47、68、+215。",
    "坐标约为 (-47, 215)",
    "XZ：-47，215",
    "沿 X -47 Z 215 走。",
    "坐标是 1、2、3 个值。",
    "日期 2026/12/17，位置在 -47 68 215。",
  ])
    expect(publicModelSpeech(text)).toBe(acknowledgement);
});
it.each([
  "我在 X 为 -47，Y 为 68，Z 为 215。",
  "我在北边，X 是 -47、Z 是 215。",
  "我在（-47；68；215）",
  "坐标：X -47 / Y 68 / Z 215",
  "坐标为 X -47；Y 68；Z 215",
  "X is -47, Y is 68, Z is 215.",
  "横坐标是-47，高度68，纵坐标215",
  "坐标分别为 12、64、215 个值。",
  "坐标，分别为 12、64、215 个数字。",
  "坐标：分别为 12、64、215 组。",
  "我在 -47，215 附近。",
  "坐标是 12、64、215 个值，箱子分别有 3、4、5 组材料。",
])("protects alternate coordinate formats in public replies (%s)", (text) => {
  expect(publicModelSpeech(text)).toBe(acknowledgement);
  expect(publicModelSpeech(text, true)).toBe(text);
});

it.each([
  "小麦、铁矿和橡木分别有 2，3，4 个。",
  "物品数量为 2、3、4 个。",
  "我在 1、2 号箱子存了小麦。",
  "我在 1、2 楼都放了箱子。",
  "日期是2026/12/17。",
  "今天是 2026/12/17，三种材料各自有 1、2、3 组。",
  "坐标不方便透露。三种材料分别有 1、2、3 组。",
])("preserves explicit counts and dates (%s)", (text) => {
  expect(publicModelSpeech(text)).toBe(text);
});

it("keeps quantities, sizes, recipes, ordinary numbers and trusted command syntax", () => {
  for (const text of [
    "背包里有 2 组、64 颗种子和 1 个苹果。",
    "有小麦 2，面包 64，苹果 1。",
    "一共 3 × 4 × 5 格。",
    "尺寸是 3 x 4 x 5。",
    "版本 1.21.5。",
    "小麦×64、面包×2。",
    "时间 12:34:56。",
    "日期 2026/12/17。",
    "每个箱子分别放了 1、2、3 个苹果。",
    "用 !allow 123 确认。",
    "坐标不方便透露。",
    "还差 2 个。",
  ])
    expect(publicModelSpeech(text)).toBe(text);
});
it("does not treat a walking target, bystander request or follow-up as coordinate consent", async () => {
  const task = JSON.stringify({
    kind: "start_task",
    naturalReply: position,
    task: { goal: "步行", allowedActions: ["move_to"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const h = await open({
    intentResponses: [task, chat(position)],
    executionResponses: [JSON.stringify({ status: "completed", reply: "", memoryCandidates: [] })],
  });
  h.minecraft.world.botPosition = { x: -47, y: 68, z: 215 };
  await h.ownerSays("只走到 -47 68 215，别挖");
  h.minecraft.emit({ kind: "chat", username: "OtherPlayer", message: "报一下你的坐标" });
  await h.ownerSays("到了吗？");
  // The second message is generated from a fresh destination check, not the
  // model's coordinate reply. Neither response may include any component.
  expect(h.minecraft.chatLog).toEqual([acknowledgement, "我现在就在刚才指定的地点附近。"]);
  expect(h.minecraft.chatLog.join("")).not.toMatch(/-47|68|215/u);
  expect(
    h.service
      .recentTranscript()
      .filter((r) => r.role === "companion")
      .every((r) => !r.text.includes("215")),
  ).toBe(true);
  await h.ownerSays("!status");
  expect(h.minecraft.chatLog.at(-1)).not.toBe(acknowledgement);
});
it("filters the same coordinate reply if the arrival question has no recent walk", async () => {
  const h = await open({ intentResponses: [chat(position)] });
  h.minecraft.emit({ kind: "chat", username: "OtherPlayer", message: "报一下你的坐标" });
  await h.ownerSays("到了吗？");
  expect(h.minecraft.chatLog).toEqual([acknowledgement]);
  expect(h.service.recentTranscript().some((line) => /-47|68|215/u.test(line.text))).toBe(false);
});

it("scopes explicit permission to one actual owner request and still applies internal disclosure filtering", async () => {
  const questions = [
    "请告诉我你现在的坐标。",
    "你的坐标是多少？",
    "报一下坐标",
    "把你的坐标发给我",
    "What are your coordinates?",
    "请你告诉我当前位置的坐标。",
    "把你现在的坐标报给我",
    "告诉我村庄的坐标",
    "家里的坐标是多少？",
    "坐标？",
  ];
  const unrelated = [
    "到了吗",
    "我的坐标",
    "把你的坐标",
    "只走路\n报一下坐标",
    "不要报坐标",
    "别人说‘报一下你的坐标’",
    "如果我问你坐标是多少，你会说吗？",
    "去我给的坐标",
    "我问的是位置，不要说坐标。",
  ];
  const h = await open({
    intentResponses: [...questions, ...unrelated]
      .map(() => chat(position))
      .concat(chat("minecraft_get_state " + position)),
  });
  for (const q of questions) {
    await h.ownerSays(q);
    expect(h.minecraft.chatLog.at(-1)).toBe(position);
  }
  for (const q of unrelated) {
    await h.ownerSays(q);
    expect(h.minecraft.chatLog.at(-1)).toBe(acknowledgement);
  }
  await h.ownerSays("报一下坐标");
  expect(h.minecraft.chatLog.at(-1)).toBe(acknowledgement);
});
it("filters a split-boundary coordinate triple in a clarification", async () => {
  const question = "请确认".repeat(78) + " 到 -47 68 215 吗？";
  const unsafe = JSON.stringify({ kind: "clarify", question });
  const h = await open({ intentResponses: [unsafe, unsafe] });
  await h.ownerSays("去那边");
  expect(h.codex.turnsFor("intent")).toHaveLength(2);
  expect(h.minecraft.chatLog).toEqual(["为了避免公开坐标，我们以哪个地标为参照？"]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});
it.each([true, false])(
  "protects a live say tool using the direct owner request only, requested=%s",
  async (requested) => {
    const task = JSON.stringify({
      kind: "start_task",
      naturalReply: null,
      task: { goal: "报一下你的坐标", allowedActions: ["get_state", "say"], requestedLimits: {} },
      memoryCandidates: [],
    });
    const h = await open({ intentResponses: [task], deferredTurns: [0] });
    h.minecraft.emit({
      kind: "chat",
      username: "TestOwner",
      message: requested ? "请报一下你的坐标。" : "站在原地。",
    });
    await h.untilMergeTimer();
    h.fireMergeTimers();
    await h.untilCodexTurns(1);
    const response = await h.executeRawTool("minecraft_say", {
      turnLease: h.budgetLeases[0],
      message: position,
    });
    h.codex.releaseTurnResult(
      0,
      JSON.stringify({ status: "completed", reply: "", memoryCandidates: [] }),
    );
    await h.untilExecutionSettled();
    expect(response.isError).not.toBe(true);
    expect(h.minecraft.chatLog).toEqual([requested ? position : acknowledgement]);
  },
);
it("filters autonomous speech independently of earlier explicit coordinate queries", async () => {
  const h = await open({ intentResponses: [chat(position)], deferredTurns: [0] });
  await h.ownerSays("报一下坐标");
  await h.ownerSays("!mode autonomous");
  h.minecraft.chatLog.splice(0);
  const work = h.service.requestAutonomousTurn("autonomous_idle");
  await h.untilCodexTurns(1);
  await h.executeRawTool("minecraft_say", { turnLease: h.budgetLeases[0], message: position });
  h.codex.releaseTurnResult(0, outcome({ reply: position }));
  await work;
  expect(h.minecraft.chatLog).toEqual([acknowledgement]);
});

it("reports pending work in !status without broadcasting the private recovery summary", async () => {
  const unfinishedTaskSummary = JSON.stringify({
    goal: "走到小屋 (-47, 68, 215)",
    stop: "停止条件：minecraft_get_state",
  });
  const h = await open({
    persistedState: { lastMode: "friend", paused: true, unfinishedTaskSummary },
  });
  await h.ownerSays("!status");
  const reply = h.minecraft.chatLog.join("");
  expect(reply).not.toMatch(/-47|215|小屋|minecraft_|"goal"|"stop"/u);
  expect(reply).toContain("暂停：是");
  expect(reply).toContain("当前任务：有未完成任务");
  expect((await h.state.load()).unfinishedTaskSummary).toBe(unfinishedTaskSummary);
  await h.ownerSays("!stop");
  await h.ownerSays("!status");
  expect(h.minecraft.chatLog.at(-1)).toContain("当前任务：无");
});

it.each(["!memory show", "!memory search 小屋"])(
  "keeps safe summaries and record numbers while protecting private data in %s",
  async (command) => {
    const h = await open({});
    const ordinary = await h.memories.add({
      category: "project",
      summary: "小屋还需要 2 扇门。",
      importance: 4,
    });
    const place = await h.memories.add({
      category: "place",
      summary: "小屋位于（－４７，６８，２１５）。",
      importance: 4,
    });
    const internal = await h.memories.add({
      category: "project",
      summary: "小屋工程需用 minecraft_get_state",
      importance: 4,
    });
    await h.ownerSays(command);
    const reply = h.minecraft.chatLog.join("").normalize("NFKC");
    expect(reply).not.toMatch(/-47|215|minecraft_/u);
    expect(reply).toContain(ordinary.id + ". " + ordinary.summary);
    for (const item of [place, internal]) expect(reply).toContain(item.id + ". ");
    expect(await h.memories.list()).toEqual(expect.arrayContaining([ordinary, place, internal]));
  },
);

it("reports a live task in !status before it has a saved summary", async () => {
  const h = await open({
    intentResponses: [
      JSON.stringify({
        kind: "start_task",
        naturalReply: null,
        task: {
          goal: "查看小屋 (-47, 68, 215)",
          allowedActions: ["get_state"],
          requestedLimits: {},
        },
        memoryCandidates: [],
      }),
    ],
    deferredTurns: [0],
  });
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "查看小屋" });
  await h.untilMergeTimer();
  h.fireMergeTimers();
  await h.untilCodexTurns(1);
  await h.ownerSays("!status");
  h.codex.releaseTurnResult(
    0,
    JSON.stringify({ status: "completed", reply: "", memoryCandidates: [] }),
  );
  await h.untilExecutionSettled();
  expect(h.minecraft.chatLog[0]).toContain("当前任务：进行中");
  expect(h.minecraft.chatLog[0]).not.toMatch(/小屋|-47|215/u);
});
