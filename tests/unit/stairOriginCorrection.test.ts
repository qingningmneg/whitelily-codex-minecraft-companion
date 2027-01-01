import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

async function respond(
  ownerMessage: string,
  turns: string[][],
  draft: { kind: "clarify"; question: string } | { kind: "chat"; reply: string },
  language: "en" | "zh-CN" = "zh-CN",
) {
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language,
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
  const complete = async () =>
    JSON.stringify(
      calls++ === 0
        ? draft
        : {
            kind: "clarify",
            topic: "台阶",
            basis: "missing",
            reply: "您是说上一步我摆了台阶吗？",
          },
    );
  return JSON.parse(await follow(complete, complete));
}

const plan = [
  ["The porch has stairs.", "设计里的门廊有楼梯。"],
  ["Add another step backwards, away from me.", "方案里再加一级台阶，向后延伸，远离你。"],
];
const correction = "Actually, relative to the previous step you added.";
const question = { kind: "clarify" as const, question: "你说的是上一步的台阶吗？" };

it.each([
  question,
  { kind: "clarify" as const, question: "你指的是我刚刚放置的那级台阶吗？" },
  { kind: "chat" as const, reply: "上一步是台阶。" },
  { kind: "chat" as const, reply: "以上一步的操作为参照。" },
  { kind: "chat" as const, reply: "以上一级台阶为参照。我刚才放置了台阶。" },
])("keeps a corrected starting step instead of a procedural step for %j", async (draft) => {
  const result = await respond(correction, plan, draft);
  expect(result.kind).toBe("chat");
  expect(result.reply).toMatch(/上一级台阶.*参照/u);
  expect(result.reply).not.toMatch(/[？?]|我摆|我放|向右/u);
});

it("preserves an accurate description of the corrected origin and the owner's viewpoint", async () => {
  const reply = "方案里，从上一级台阶向后延伸，远离你。";
  const result = await respond(correction, plan, { kind: "chat", reply });
  expect(result).toMatchObject({ kind: "chat", reply });
});

it("uses the English design reference without reporting a placement", async () => {
  const result = await respond(
    "I meant starting at the previous step.",
    [["One additional step back away from you.", "The new step extends away from me."]],
    { kind: "clarify", question: "Did you mean the last step?" },
    "en",
  );
  expect(result.kind).toBe("chat");
  expect(result.reply).toMatch(/previous step.*reference/iu);
  expect(result.reply).not.toMatch(/\?|I placed/u);
});

it.each<[string, string]>([
  ["Walk another step away from me.", correction],
  ["The next step in this recipe is mixing.", correction],
  ["We should discuss the porch roof.", correction],
  [plan[1]![0]!, "Starting at the previous step?"],
])("does not impose a design origin after %s for %s", async (prior, message) => {
  const result = await respond(message, [[prior, "明白了。"]], question);
  expect(result.reply ?? "").not.toMatch(/上一级台阶.*参照/u);
});
