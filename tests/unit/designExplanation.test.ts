import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp, repeatsSpeech } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

// Synthetic dialogue. Only the two public lines may establish a placement.
const request = "Below the blue blocks, make a row of 3 blue blocks.";
const prior = "方案里，在刚才提到的蓝色方块下方，放置一行 3 个蓝色方块。";
const repeat = "我指的是刚才提到的蓝色方块下方，放置一行 3 个蓝色方块。";
const question = "您是指刚才提到的蓝色方块下方放置一行3个蓝色方块吗？";
const explanation = "我的意思是，设计中这 3 个蓝色方块排成一排，位置在刚才提到的蓝色方块下方。";
const ask = "Could you explain that?";
const again = { kind: "clarify", topic: ask, basis: "owner", reply: question };

async function speak(first: unknown, second: unknown, previous = prior, source = request) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage: ask,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000020"),
      language: "zh-CN",
    },
    world: {
      botPosition: { x: 5, y: 72, z: 6 },
      health: 20,
      food: 20,
      timeOfDay: 2100,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: false,
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: source },
        { role: "companion", text: previous },
      ],
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected local speech");
  let calls = 0;
  const complete = async () => JSON.stringify(++calls === 1 ? first : second);
  const result = JSON.parse(await follow(complete, async () => "{}"));
  if (result.kind === "chat")
    expect(result).toStrictEqual({ kind: "chat", reply: expect.any(String), memoryCandidates: [] });
  else expect(result).toStrictEqual({ kind: "clarify", question: expect.any(String) });
  return { result, calls };
}

it.each([
  ["Below", "下方", "placed"],
  ["Above", "上方", "just put"],
])("separates the reference from the new row %s it", async (direction, position, verb) => {
  const source = `${direction} the blue blocks you ${verb}, add a row of 3 blue blocks.`;
  const previous = prior.replace("下方", position);
  const draft = { kind: "clarify", question: question.replace("下方", position) };
  const { result } = await speak(draft, {}, previous, source);
  expect(result.kind).toBe("chat");
  expect(result.reply).toContain("蓝色方块是参照");
  expect(result.reply).toContain(`3 个蓝色方块在它们${position}另排成一排`);
  expect(result.reply).toContain("只算新增的这一排");
  expect(result.reply).not.toMatch(/已经|施工|我会/u);
});

it("unpacks a count-first row description without folding in the reference blocks", async () => {
  const source = "Above the blue blocks you placed, make a row of 3 blue blocks.";
  const previous = "按方案，在刚才提到的蓝色方块上方，做一个3个蓝色方块的行。";
  const { result } = await speak({ kind: "clarify", question }, {}, previous, source);
  expect(result.reply).toContain("蓝色方块上方");
  expect(result.reply).toContain("3 个蓝色方块排成一排");
  expect(result.reply).toContain("只算新增的这一排");
  expect(result.reply).not.toMatch(/已放|施工|已经/u);
});

it("does not resolve a retrospective reference with a conflicting count", async () => {
  const source = "Below the blue blocks you just placed, add a row of 6 blue blocks.";
  const { result } = await speak({ kind: "clarify", question }, again, prior, source);
  expect(result.reply ?? result.question).not.toContain("只算新增的这一排");
});

it("explains a verified row when a repeated draft is revised into a question", async () => {
  const history = [{ role: "companion" as const, text: prior }];
  expect(repeatsSpeech(repeat, history)).toBe(true);
  expect(repeatsSpeech(question, history)).toBe(false);
  const { result, calls } = await speak({ kind: "chat", reply: repeat }, again);
  expect(calls).toBe(2);
  expect(result.reply).toBe(explanation);
});

it.each(["放置一行 3 个蓝色方块", "做一个3个蓝色方块的行", "放置一排 3 个蓝色方块"])(
  "handles a first-draft question after %s",
  async (layout) => {
    const previous = prior.replace("放置一行 3 个蓝色方块", layout);
    const { result, calls } = await speak({ kind: "clarify", question }, {}, previous);
    expect(calls).toBe(1);
    expect(result.reply).toBe(explanation);
  },
);

it("leaves a valid first explanation intact", async () => {
  const text = "我的意思是，设计里这 3 个蓝色方块在蓝色方块下方排成一排。";
  const { result, calls } = await speak({ kind: "chat", reply: text }, again);
  expect(calls).toBe(1);
  expect(result.reply).toBe(text);
});

it("keeps a valid revised explanation instead of replacing it", async () => {
  const text = "我的意思是，设计里这 3 个蓝色方块在蓝色方块下方排成一排。";
  const { result } = await speak(
    { kind: "chat", reply: repeat },
    {
      kind: "chat",
      topic: "3 个蓝色方块",
      basis: "owner",
      reply: text,
    },
  );
  expect(result.reply).toBe(text);
});

it.each([
  [prior.replace("3", "5"), request],
  [prior.replace("下方", "上方"), request],
  [prior.replace("一行", "一列"), request],
  [prior.replace("一行", "第二行"), request],
  [prior, request.replace("3", "5")],
  [prior, request.replace("row", "column")],
  [prior, request.replace("3", "two or three")],
  [prior, request.replace("3", "about three")],
  [prior, request.replace("3", "three per side, three")],
  [prior, "Which material should I use?"],
])("never reconstructs an unverified row from %s and %s", async (previous, source) => {
  for (const draft of [
    { kind: "clarify", question },
    { kind: "chat", reply: repeat },
  ]) {
    const { result } = await speak(draft, again, previous, source);
    expect(result.reply ?? result.question).not.toMatch(/我的意思.*方块排成一[排列]/u);
  }
});

it("reads a single explicit English number word", async () => {
  const { result } = await speak(
    { kind: "clarify", question },
    {},
    prior,
    request.replace("3", "three"),
  );
  expect(result.reply).toBe(explanation);
});

it.each(["要放置", "需要摆"])(
  "explains a planned row after the previous reply used %s",
  async (verb) => {
    const { result } = await speak(
      { kind: "clarify", question: "需要我再解释一下怎样连接吗？" },
      {},
      prior.replace("放置", verb),
    );
    expect(result.kind).toBe("chat");
    expect(result.reply).toMatch(/3 个蓝色方块.*排.*蓝色方块下方/u);
    expect(result.reply).not.toMatch(/连接|施工|已经/u);
  },
);

it.each(["不要放置", "不需要摆", "已经放置", "可能要放置"])(
  "does not treat %s as an agreed plan",
  async (verb) => {
    const { result } = await speak(
      { kind: "clarify", question: "需要我再解释一下怎样连接吗？" },
      {},
      prior.replace("放置", verb),
    );
    expect(result.reply ?? result.question).not.toMatch(/我的意思.*方块排成一[排列]/u);
  },
);
