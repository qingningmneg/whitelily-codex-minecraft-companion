import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

async function respond(
  ownerMessage: string,
  turns: string[][],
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
  const complete = async () =>
    JSON.stringify({ kind: "chat", reply: "你是指图形的位置需要调整吗？" });
  const revise = async () =>
    JSON.stringify({
      topic: "朝蓝色图形右侧靠近四格",
      basis: "owner",
      kind: "chat",
      reply: "我的意思是，朝蓝色图形右侧靠近四格。",
    });
  let calls = 0;
  const next = () => (calls++ === 0 ? complete() : revise());
  return JSON.parse(await follow(next, next));
}

const prior = ["Three blocks nearer to the blue figure.", "方案里，箭头要向蓝色图形靠近三格吗？"];
const pause = ["Oops, sorry!", "没关系，您继续。"];
const last = [
  "And four blocks closer to the right side of the blue",
  "方案里，箭头要向蓝色图形的右侧靠近四格吗？",
];

it("checks both offsets without adding or certifying either", async () => {
  for (const turns of [
    [prior, last],
    [prior, pause, last],
  ]) {
    const result = await respond("Here?", turns);
    expect(result.kind).toBe("chat");
    expect(result.reply).toMatch(/看不到.*蓝色图形靠近3格.*是否仍适用.*右侧靠近4格.*起点/u);
    expect(result.reply).not.toMatch(/已完成|已移动|7格|七格|间距/u);
  }
});

it.each(["shape", "figure", "object"])("retains the two distances for a named %s", async (noun) => {
  const result = await respond("Here?", [prior, [last[0] + " " + noun + ".", last[1]!]]);
  expect(result.reply).toMatch(/看不到.*蓝色图形靠近3格.*是否仍适用.*右侧靠近4格.*起点/u);
});

it("does not carry over a different landmark, a cancellation or a companion-only shift", async () => {
  for (const turns of [
    [["Three blocks nearer to the green shape.", prior[1]!], last],
    [prior, ["Ignore the previous change.", "好的。"], last],
    [["Okay.", prior[1]!], last],
    [prior, [last[0]!.slice(4), last[1]!]],
  ]) {
    const result = await respond("Here?", turns);
    expect(result.reply ?? result.question).not.toMatch(/3格|三格|仍适用/u);
  }
});
