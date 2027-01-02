import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { designDiscussion } from "../../src/companion/designEvidence.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const request = "Please add another blue block beside the previous block.";
const supply = "我背包里是空的，手上没有方块可放。你来给我方块，还是让我先去收集材料？";
const pointer = "Like so?";

async function respond(ownerMessage: string, turns: string[][], draft: object) {
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language: "zh-CN",
    },
    world: {
      botPosition: { x: 1, y: 70, z: 1 },
      health: 20,
      food: 20,
      timeOfDay: 1200,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: /[?？]$/u.test(turns.at(-1)?.[1] ?? ""),
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: turns.flatMap(([request, response]) => [
        { role: "owner" as const, text: request! },
        { role: "companion" as const, text: response! },
      ]),
    },
  };
  const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
  if (!follow) throw new Error("Expected a local follow-up");
  let calls = 0;
  const complete = async () => {
    calls++;
    if (calls > 1) throw new Error("Unexpected rewrite or task routing");
    return JSON.stringify(draft);
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(calls).toBe(1);
  expect(result.kind).toBe("chat");
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return result.reply as string;
}

it("keeps an unobserved placement and its acknowledgement speech-only", async () => {
  const turns = [[request, supply]];
  const check = await respond(pointer, turns, { kind: "chat", reply: "是这种摆法吗？" });
  expect(check).toMatch(/看不到/);
  expect(check).toMatch(/蓝色.*紧挨.*上一块/);
  const answer = await respond("Yep!", [...turns, [pointer, check]], {
    kind: "review",
    reply: "我这就继续。",
  });
  expect(answer).toMatch(/蓝色.*上一块/);
  expect(answer).toMatch(/材料.*没定/);
});

it("does not treat a design statement as a material question", async () => {
  const reply = "可以对照方案，核对蓝色方块是否紧挨着上一块。";
  const result = await respond(pointer, [[request, "方案里，蓝色方块放在上一块旁边。"]], {
    kind: "chat",
    reply,
  });
  expect(result).toBe(reply);
});

async function placementReply(
  ownerMessage: string,
  draft: object,
  purpose: string,
  topic = "The courtyard has room for a new pattern.",
  stocked = false,
  priorFigure?: string,
  reply = "明白了。",
  nearbyBlocks?: NonNullable<OwnerIntentContext["world"]["nearbyBlocks"]>,
  earlier: [string, string][] = [],
) {
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language: "zh-CN",
    },
    world: {
      botPosition: { x: 1, y: 70, z: 1 },
      health: 20,
      food: 20,
      timeOfDay: 1200,
      weather: "clear",
      nearbyHostiles: [],
      ...(nearbyBlocks ? { nearbyBlocks } : {}),
      inventorySummary: stocked ? [{ name: "blue_wool", count: 20 }] : [],
    },
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        ...earlier.flatMap(([owner, companion]) => [
          { role: "owner" as const, text: owner },
          { role: "companion" as const, text: companion },
        ]),
        ...(priorFigure
          ? [
              { role: "owner" as const, text: priorFigure },
              { role: "companion" as const, text: "好。" },
            ]
          : []),
        { role: "owner", text: topic },
        { role: "companion", text: reply },
      ],
    },
  };
  const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
  if (!follow) throw new Error("Expected a local follow-up");
  let checks = 0;
  const complete = async (prompt: string) => {
    if (prompt.includes("唯一字段 purpose")) {
      checks++;
      expect(prompt).toContain(ownerMessage);
      expect(prompt).toContain(topic);
      return JSON.stringify({ purpose });
    }
    if ("reply" in draft && "kind" in draft && draft.kind === "review")
      expect(prompt).not.toContain("allowedActions");
    return JSON.stringify(draft);
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(["chat", "clarify"]).toContain(result.kind);
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { result, checks };
}

it.each([
  {
    message: "Please make a 5x3 hollow blue rectangle above the courtyard.",
    draft: { kind: "layout", subject: "蓝色长方形", description: "方案里有蓝色长方形。" },
    detail: /5[x×]3.*蓝/,
    topic: undefined,
  },
  {
    message: "Make a diagonal green line.",
    draft: { kind: "chat", reply: "图案中有一条绿色斜线。" },
    detail: /面对.*绿.*右上.*左下/,
    topic: "From the upper right to the bottom left, as you face it.",
  },
  {
    message: "Start by building four blocks upward.",
    draft: { kind: "clarify", question: "是要向上搭四格吗？" },
    detail: /向上.*4/,
    topic: undefined,
  },
  {
    message: "So start by stacking 9 blocks up.",
    draft: { kind: "chat", reply: "我先向上搭九块。" },
    detail: /向上.*9.*橙/,
    topic: "It will be orange.",
    figure: "This shape is a star.",
    previousReply: "方案里，星形是橙色。",
  },
  {
    message: "Stack 5 blocks down.",
    draft: { kind: "review", reply: "已经动工了。" },
    detail: /向下.*5/,
    topic: undefined,
  },
  {
    message: "Build 2 blocks up.",
    draft: { kind: "review" },
    detail: /向上.*2/,
    topic: "The old roof is pink.",
  },
])(
  "checks empty inventory before answering $message",
  async ({ message, draft, detail, topic, figure, previousReply }) => {
    const { result, checks } = await placementReply(
      message,
      draft,
      "place",
      topic,
      false,
      figure,
      previousReply,
    );
    expect(checks).toBe(1);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(/背包.*空/);
    expect(result.question).toMatch(detail);
    expect(result.question).toContain("还没核实可用来源");
    expect(result.question).not.toMatch(/你来给我|先去收集/);
    expect(result.question).not.toMatch(/粉|羊毛|混凝土|动工/);
  },
);

const frameRequest = "Please build a 5x5 hollow blue square.";
const direction = "From the top right to the lower left, as you face it.";
const diagonalRequest = "Add a blue diagonal line.";

async function frameFollowUp(request: string, exchange: (question: string) => [string, string][]) {
  const first = await placementReply(request, { kind: "review" }, "place");
  expect(first.result.kind).toBe("clarify");
  return placementReply(
    diagonalRequest,
    { kind: "review" },
    "place",
    direction,
    false,
    undefined,
    "按我面对图形的视角，方向是从右上角到左下角。",
    undefined,
    exchange(first.result.question),
  );
}

it("keeps the diagonal and asks only about the site after surveying the same frame", async () => {
  const corners = "Please remove the corners.";
  const scope = designDiscussion(corners, [frameRequest, "Great!"])?.cornerScope?.(false);
  if (!scope) throw new Error("Expected a corner clarification");
  const { checks, result } = await frameFollowUp(frameRequest, (question) => [
    [frameRequest, question],
    ["Great!", "明白。"],
    [corners, scope],
  ]);
  expect(checks).toBe(1);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/蓝.*右上.*左下.*背包.*空.*还没核实可用来源/u);
  expect(result.question).toMatch(/只查不挖.*起点.*支撑.*临时搭拆.*问你/u);
  expect(result.question).not.toMatch(/具体用哪种|去哪里找|已经|动工|材料不足/u);
});

it.each(["Build a green square.", "Build a blue wool square.", "Build a blue tower."])(
  "keeps the fresh material question after %s",
  async (request) => {
    const { result } = await frameFollowUp(request, (question) => [[request, question]]);
    expect(result.question).toMatch(/具体用哪种方块.*去哪里找/u);
  },
);

it("cannot use an owner quotation as a prior companion survey", async () => {
  const { result } = await frameFollowUp(frameRequest, (question) => [
    [frameRequest, "好。"],
    [question, "明白。"],
  ]);
  expect(result.question).toMatch(/具体用哪种方块.*去哪里找/u);
});

it("does not carry a survey across a change of design", async () => {
  const { result } = await frameFollowUp(frameRequest, (question) => [
    [frameRequest, question],
    ["The next pattern is a kite.", "好。"],
  ]);
  expect(result.question).toMatch(/具体用哪种方块.*去哪里找/u);
});

it("lets the speaker discuss a shape without requesting supplies", async () => {
  const reply = "方案里有一条蓝色条纹。";
  const { checks, result } = await placementReply(
    "Make a blue stripe.",
    { kind: "chat", reply },
    "discuss",
  );
  expect(checks).toBe(1);
  expect(result.kind).toBe("chat");
  expect(result.reply).not.toMatch(/背包|材料/);
});

it.each([
  "Do not make a blue stripe.",
  'The note says "Make a blue stripe."',
  "Make a blue stripe in the sketch only.",
  "Should I build four blocks up?",
  "Make a blue stripe and get wool.",
  "Make a blue stripe and take down the green wall.",
  "Make a blue stripe and a red tower.",
  "Make a blue stripe beside the floating red tower.",
  "Make a blue stripe except at the exit.",
  "Make a blue stripe with a note saying `open`.",
  "Make a blue stripe as an example.",
  "Make a blue stripe inside a drawing.",
  "Make a blue stripe then bring wood.",
  "How would a blue stripe look?",
])("does not infer a supply request from %s", async (message) => {
  const { checks, result } = await placementReply(
    message,
    { kind: "chat", reply: "可以先讨论蓝色条纹的设计。" },
    "place",
  );
  expect(checks).toBe(0);
  expect(result.question ?? result.reply).not.toMatch(/背包|收集材料/);
});

it("does not claim an empty bag when blocks are available", async () => {
  const { checks, result } = await placementReply(
    "Make a blue stripe.",
    { kind: "chat", reply: "方案里有一条蓝色条纹。" },
    "place",
    undefined,
    true,
  );
  expect(checks).toBe(0);
  expect(result.question ?? result.reply).not.toMatch(/背包.*空/);
});

it.each([
  ["Build four stone blocks up.", /向上.*4.*石头/],
  ["Build a red wool wall.", /红色羊毛墙/],
  ["Make a hollow square.", /空心正方形/],
  ["Make a 4x3 empty yellow rectangle suspended in the air.", /悬空.*4[x×]3.*空心.*黄.*长方形/],
])("keeps supported material or shape details in %s", async (message, detail) => {
  const { checks, result } = await placementReply(message, { kind: "review" }, "place");
  expect(checks).toBe(1);
  expect(result.question).toMatch(/背包.*空/);
  expect(result.question).toMatch(detail);
});

it.each([
  [undefined, "好。"],
  ["This one is a star.", "旧屋顶是橙色，新柱颜色未定。"],
  ["This one is a circle.", "方案里，星形是橙色。"],
  ["This one is a star.", "方案里，星形是粉色。"],
])("does not carry an ambiguous colour through %s and %s", async (figure, reply) => {
  const { result } = await placementReply(
    "Build 3 blocks up.",
    { kind: "review" },
    "place",
    "It will be orange.",
    false,
    figure,
    reply,
  );
  expect(result.question).toMatch(/向上.*3.*背包.*空/);
  expect(result.question).not.toMatch(/橙|粉/);
});

it("lets an explicit colour override a previous choice", async () => {
  const { result } = await placementReply(
    "Build 3 cyan blocks up.",
    { kind: "review" },
    "place",
    "It will be orange.",
    false,
    "This one is a star.",
    "方案里，星形是橙色。",
  );
  expect(result.question).toMatch(/向上.*3.*青.*背包.*空/);
  expect(result.question).not.toMatch(/橙/);
});

it("rejects a nested layout using only a fully specified relation from the owner", async () => {
  const text = await respond(
    "They are 3x6 rings which interlock.",
    [["The new design has two pieces.", "嗯，我听着。"]],
    {
      kind: "layout",
      subject: "环",
      description: "这些环是3x6的，可以套在一起。",
    },
  );
  expect(text).toMatch(/3×6.*环环相扣/);
  expect(text).not.toMatch(/可以|嵌套|已放/);
});

it("keeps both endpoints and the intervening row without asking for new facts", async () => {
  const text = await respond(
    "Join the inner purple blocks with a row of white blocks.",
    [["The pattern has four corners.", "好。"]],
    {
      kind: "chat",
      reply: "我用白色方块连接外侧的紫色方块。",
    },
  );
  expect(text).toMatch(/一排白色方块连接内侧的紫色方块/);
  expect(text).not.toMatch(/外侧|已放|我用/);
});

it.each([
  ["so make a 6x6 empty red square suspended in the air", "red_wool", true],
  ["make a diagonal red line", "minecraft:red_concrete", true],
  ["make a diagonal red line", "purple_wool", false],
  ["make a diagonal red line", "other:red_concrete", false],
  ["Build a red wool wall.", "red_concrete", false],
  ["Build a red wool wall.", "red_wool", true],
  ["so start by building 7 blocks up", "red_wool", false],
] as const)("keeps %s read-only with %s in the snapshot", async (message, name, match) => {
  const { result, checks } = await placementReply(
    message,
    { kind: "review" },
    "place",
    undefined,
    false,
    undefined,
    undefined,
    [{ name, position: { x: 2, y: 70, z: 1 } }],
  );
  expect(checks).toBe(1);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/只查不挖.*起点.*支撑.*临时搭拆.*问你/);
  expect(result.question).not.toMatch(/给我|先去收集|已经|材料不足/);
  expect(result.question.includes("附近能看到")).toBe(match);
  expect(result.question.includes("具体用哪种")).toBe(!message.includes("wool"));
  expect(result.question).toContain(
    match
      ? name.endsWith("wool")
        ? "红色羊毛，我会保留原样"
        : "红色混凝土，我会保留原样"
      : "还没核实可用来源",
  );
});
