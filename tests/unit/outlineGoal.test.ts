import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";

import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const clue = "A purple row of blocks bends here so it looks like a V.";
const future = "Will that become a rectangle?";
const detail = "Yeah, and add some orange at the centre.";

it.each([
  ["rectangle", "长方形"],
  ["square", "正方形"],
] as const)("distinguishes the present outline and the conditions for a %s", (shape, zh) => {
  const question = future.replace("rectangle", shape);
  const planning = designDiscussion(question, [clue])!;
  const agreed = designDiscussion(detail, [clue, question])!;
  for (const english of [false, true]) {
    const forecast = planning.choiceSummary(english)!;
    expect(forecast).toContain(english ? shape : zh);
    expect(forecast).toMatch(english ? /could if|depends on/iu : /能否|要看/u);
    expect(forecast).toMatch(english ? /right angles/iu : /直角/u);
    expect(/equal sides|等长/iu.test(forecast)).toBe(shape === "square");
    expect(planning.conflicts(forecast)).toBe(false);
    const plan = agreed.choiceSummary(english)!;
    expect(plan).toContain(english ? shape : zh);
    expect(plan).toContain(english ? "orange" : "橙色");
    expect(agreed.conflicts(plan)).toBe(false);
  }
  expect(agreed.conflicts("最后要围成" + zh + "，中间有一些橙色。")).toBe(false);
  expect(
    agreed.conflicts(
      "The goal is a " + shape + ", with some orange in the middle. It is not finished yet.",
    ),
  ).toBe(false);
  expect(agreed.conflicts("目标是" + zh + "，中间有一些橙色，还没有完成。")).toBe(false);
  expect(
    agreed.conflicts("The goal might be a " + shape + " with some orange in the middle."),
  ).toBe(true);
  expect(agreed.conflicts("The design includes some orange in the middle.")).toBe(true);
  expect(
    agreed.conflicts("The goal is a " + shape + " with three orange blocks in the middle."),
  ).toBe(true);
  expect(
    agreed.conflicts("The " + shape + " is already finished with some orange in the middle."),
  ).toBe(true);
  expect(
    agreed.conflicts("The goal is not a " + shape + ". There is some orange in the middle."),
  ).toBe(true);
});

it.each([
  [detail, [clue, future, "Take a break."]],
  ["Add some orange at the centre.", [clue, future]],
  ["Ok, add some orange at the centre.", [clue, future]],
  [detail, [clue, "Does it form a rectangle?"]],
  [detail, [clue, "Would that make a rectangle?"]],
  [detail, ["Is that a V?", future]],
  [detail, ["It might be a V.", future]],
] as const)("does not silently decide the target on %s with %j", (turn, owners) => {
  expect(designDiscussion(turn, owners)?.choiceSummary(true) ?? "").not.toContain("rectangle");
});

it("keeps a present-tense question about the open outline separate", () => {
  const now = designDiscussion("Does it form a rectangle?", [clue])!;
  expect(now.choiceSummary(true)).not.toMatch(/could if|right angles/iu);
  expect(now.conflicts("This V needs three more blocks to form a rectangle.")).toBe(true);
  expect(now.conflicts("The V is already a rectangle.")).toBe(true);
});

async function discussPlan(turn: string, history: [string, string][], draft: unknown) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage: turn,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000011"),
      language: "zh-CN",
    },
    world: {
      botPosition: { x: 7, y: 66, z: 1 },
      health: 20,
      food: 20,
      timeOfDay: 1950,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: /[?？]$/u.test(history.at(-1)?.[1] ?? ""),
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: history.flatMap(([text, reply]) => [
        { role: "owner" as const, text },
        { role: "companion" as const, text: reply },
      ]),
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected design speech");
  let calls = 0;
  const complete = async () => JSON.stringify(++calls === 1 ? draft : {});
  const result = JSON.parse(await follow(complete, complete));
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { text: result.reply ?? result.question, calls };
}

const present = "按你的描述，目前是 V 形，还没围成长方形。";
const previous: [string, string] = [clue, "你提到的是紫色方块组成的 V 形。"];
it.each([
  { kind: "clarify", question: "是要改成方形吗？" },
  { kind: "chat", reply: present },
])("answers a future outline question without a second request for %j", async (draft) => {
  const { text, calls } = await discussPlan(future, [previous], draft);
  expect(text).toMatch(/V.*长方形.*闭合.*直角/u);
  expect(calls).toBe(1);
});

it.each([
  { kind: "chat", reply: "设计里，中间有一些橙色。" },
  { kind: "layout", subject: "橙色方块", description: "方案里中间有些橙色方块，紧靠紫色方块。" },
])("carries a confirmed goal into a colour edit without an extra request for %j", async (draft) => {
  const { text, calls } = await discussPlan(detail, [previous, [future, present]], draft);
  expect(text).toMatch(/长方形.*中间.*橙色/u);
  expect(text).not.toMatch(/紧靠|完成|已经/u);
  expect(calls).toBe(1);
});

it("does not take an answer to another question as agreement on the shape", async () => {
  const { text } = await discussPlan(detail, [previous, [future, "先谈谈颜色吗？"]], {
    kind: "chat",
    reply: "中间有一些橙色。",
  });
  expect(text).not.toMatch(/长方形/u);
});
