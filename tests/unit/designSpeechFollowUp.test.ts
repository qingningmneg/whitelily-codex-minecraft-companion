import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const offset = "On the long edge six blocks behind the door.";
const detail = "One blue block outward.";
const view = "Towards me?";
const plan = [
  [offset, "方案里，沿长边在门后方数六格。"],
  [detail, "方案里，蓝色方块向外伸出一格。"],
];
const withView = [...plan, [view, "指朝您那边吗？"]];
const guide = "只确认方案中的位置比原先更靠近门";

async function checkPosition(
  ownerMessage: string,
  turns: string[][],
  draft:
    | { question: string }
    | { reply: string }
    | { subject: string; description: string; links?: unknown },
  revisions: unknown[] = [],
) {
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language: "reply" in draft ? "en" : "zh-CN",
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
  const prompts: string[] = [];
  const complete = async (prompt: string) => {
    prompts.push(prompt);
    if (prompts.length > 1) return JSON.stringify(revisions[prompts.length - 2] ?? {});
    if ("subject" in draft) return JSON.stringify({ kind: "layout", ...draft });
    return JSON.stringify({ kind: "reply" in draft ? "chat" : "clarify", ...draft });
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(prompts.length).toBeGreaterThan(0);
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { result, prompts };
}

it("repeats the evidence format after a second error without accepting an invalid link", async () => {
  const previous = [
    ["The red block is on the left side of the blue tower", "你是指红色方块在蓝色塔的左侧吗？"],
  ];
  const reply = "方案里，红色方块在蓝色塔的右侧。";
  const links = {
    subject: ["red block", "红色方块"],
    relation: ["right", "右侧"],
    anchor: ["blue tower", "蓝色塔"],
    quantity: null,
    changed: "relation",
  };
  const first = {
    subject: "红色方块",
    description: reply,
    links: [
      {
        subject: ["红色方块"],
        anchor: ["蓝色塔"],
        relation: ["右侧"],
        quantity: null,
        changed: "none",
      },
    ],
  };
  const good = { kind: "chat", basis: "plan", topic: "方块位置", reply, links };
  const second = { ...good, links: { ...links, relation: ["on the right", "位于右侧"] } };
  const verify = (last: unknown) =>
    checkPosition("Oops, I meant right", previous, first, [second, last]);
  const { result, prompts } = await verify(good);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toContain("没有逐字引用最新消息");
  expect(prompts[2]).toContain('"links":{"subject":["原文","译文"]');
  expect(prompts[2]).toContain("reply 和各词对右侧必须用设置语言");
  expect(result).toEqual({ kind: "chat", reply, memoryCandidates: [] });
  for (const invalid of [
    second,
    { ...good, links: [links] },
    { ...good, links: { ...links, changed: "none" } },
    { ...good, links: { ...links, anchor: ["purple tower", "蓝色塔"] } },
    { ...good, kind: "start_task" },
  ]) {
    expect((await verify(invalid)).result.reply).toContain("没能把这次更正");
  }
});

it("keeps a prior distance out of the final correction and names the reply language", async () => {
  const turns = [
    ["Two blocks from the wall", "离墙两格。"],
    ["The blue block is on the left side of the red tower", "蓝色方块在红色塔的左侧吗？"],
  ];
  const reply = "方案里，蓝色方块在红色塔的右侧。";
  const links = {
    subject: ["blue block", "蓝色方块"],
    relation: ["right", "右侧"],
    anchor: ["red tower", "红色塔"],
    changed: "relation",
  };
  const revision = (quantity: unknown) => ({
    kind: "chat",
    basis: "plan",
    topic: "方块位置",
    reply,
    links: { ...links, quantity },
  });
  const verify = (quantity: unknown) =>
    checkPosition(
      "Oops, I meant right",
      turns,
      { subject: "蓝色方块", description: reply, links: [] },
      [revision(["Two blocks", "两格"]), revision(quantity)],
    );
  const { prompts, result } = await verify(null);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toContain('"quantity":null');
  expect(prompts[2]).toContain("reply 和各词对右侧必须用设置语言简体中文");
  expect(result).toEqual({ kind: "chat", reply, memoryCandidates: [] });
  const invalid = await verify([null, null]);
  expect(invalid.prompts).toHaveLength(3);
  expect(invalid.result.reply).toContain("没能把这次更正");
});

it("repairs facing alone for a counted layout increment", async () => {
  const { prompts, result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description: "方案里，一个蓝色方块朝外。",
  });
  expect(prompts[0]).toContain("区分伸出与方块自身的朝向");
  expect(result.kind).toBe("chat");
  expect(result.reply).toContain("长边");
  expect(result.reply).toContain("蓝色方块");
  expect(result.reply).toContain("向外延伸");
  expect(result.reply).not.toContain("六格");
});

it("uses the same increment evidence for English speech", async () => {
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    reply: "One blue block faces outward.",
  });
  expect(result.kind).toBe("chat");
  expect(result.reply).toContain("extends outward");
  expect(result.reply).toContain("blue block");
});

it("preserves an explicit projection", async () => {
  const description = "方案里，从该位置向外伸出一个蓝色方块。";
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description,
  });
  expect(result.reply).toBe(description);
});

it("does not infer a projection from unrelated words in another clause", async () => {
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description: "放心，方案里一个蓝色方块朝外。",
  });
  expect(result.reply).toContain("向外延伸");
});

it("does not infer a projection from a separate facing instruction", async () => {
  const { prompts } = await checkPosition("The door faces outward.", plan.slice(0, 1), {
    reply: "The door faces outward.",
  });
  expect(prompts.join("")).not.toContain("区分伸出与方块自身的朝向");
});

it.each([
  "还是在门后方六格吗？",
  "要更靠近门三格吗？",
  "要更接近柱子吗？",
  "需要离门远一点吗？",
  "更靠近门并朝我这边吗？",
])("removes unsupported position details from %s", async (question) => {
  const { prompts, result } = await checkPosition("Closer to the door!", withView, { question });
  expect(prompts[0]).toContain(guide);
  expect(result).toMatchObject({ kind: "chat", reply: "方案里，位置要更靠近门。" });
});

it("keeps a question that only confirms the comparison", async () => {
  const question = "位置要更靠近门一点吗？";
  const { result } = await checkPosition("Nearer to the door.", withView, { question });
  expect(result.question ?? result.reply).toBe(question);
});

it("preserves the landmark without an intervening viewpoint question", async () => {
  const { result } = await checkPosition("Nearer to the door.", plan, {
    reply: "The position should be closer to you.",
  });
  expect(result.reply).toBe("In the design, the position should be closer to the door.");
});

it.each([
  "Not nearer to the door",
  "Closer to the door?",
  "Closer to the pillar",
  "Closer to the door or the tower",
  "Three blocks closer to the door",
  "One more closer to the door",
])("skips the bare comparison rule for %s", async (message) => {
  const { prompts } = await checkPosition(message, withView, { question: "能说明参照物吗？" });
  expect(prompts.join("")).not.toContain("只确认方案中的位置比原先更靠近");
});

it("requires an uninterrupted exchange and an owner-supplied landmark", async () => {
  for (const turns of [
    [[offset.replace("door", "pillar"), "沿长边从门往后数六格。"], ...withView.slice(1)],
    [...withView, ["Now the roof", "下一项是屋顶。"]],
  ]) {
    const { prompts } = await checkPosition("Closer to the door.", turns, {
      question: "您想调整哪一处？",
    });
    expect(prompts.join("")).not.toContain(guide);
  }
});

it.each([
  ["It reminds me of a sail.", "Your sail idea would work with a sloped outline."],
  ["The roof looks like a wave.", "Your wave comparison suggests a curved roof."],
])(
  "attributes a visual impression to its speaker on the first turn: %s",
  async (message, reply) => {
    const { prompts } = await checkPosition(message, [], { reply });
    expect(prompts[0]).toContain("对方的印象");
    expect(prompts[0]).toContain("没有现场画面");
    expect(prompts[0]).toContain(JSON.stringify({ ownerMessage: message }));
  },
);
