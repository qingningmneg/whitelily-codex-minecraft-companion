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
  draft: { question: string } | { reply: string },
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
    if (prompts.length > 1) return "{}";
    return JSON.stringify({ kind: "reply" in draft ? "chat" : "clarify", ...draft });
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(prompts.length).toBeGreaterThan(0);
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { result, prompts };
}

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
