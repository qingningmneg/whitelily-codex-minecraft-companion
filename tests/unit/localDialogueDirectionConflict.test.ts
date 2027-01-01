import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const plan = [
  ["On the short edge three blocks behind the door.", "方案里，在短边上门后方三格。"],
  ["One blue block outward.", "从短边上刚才说的位置向外伸出一个蓝色方块。"],
];
const pending = [...plan, ["Toward me?", "是从参照方块朝您这边延伸吗？"]];
const shifted = [...pending, ["Nearer to the door.", "明白了，更靠近门一些。"]];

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
  const reply = language === "en" ? "Understood, towards me." : "明白了，朝我这边延伸。";
  const complete = async () => JSON.stringify({ kind: "chat", reply });
  return JSON.parse(await follow(complete, complete));
}

it("checks a changed target after a shift without restoring the old offset", async () => {
  const result = await respond("But yes, towards you.", shifted);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/短边.*蓝色.*[您你].*我.*？$/u);
  expect(result.question).not.toMatch(/三|3/u);
});

it("checks a conflicting confirmation immediately after a direction question", async () => {
  const result = await respond("Yep, toward you!", pending, "en");
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/short edge.*blue block.*you.*me.*\?$/iu);
});

it("also checks a switch from the companion to the owner", async () => {
  const result = await respond("Yeah, toward me.", [
    ...plan,
    ["Towards you?", "是朝我这边延伸吗？"],
  ]);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/短边.*蓝色.*我.*您.*？$/u);
});

it.each([
  { message: "Yes, towards me.", turns: shifted },
  { message: "No, towards you instead.", turns: shifted },
  { message: "Yes, move the block towards you.", turns: shifted },
  { message: "Yes, towards you.", turns: plan },
  { message: "Yes, towards you.", turns: [...pending, ["Now the roof.", "接着讨论屋顶。"]] },
  { message: "Yes, towards you.", turns: [...pending, ["Yes.", "好，朝您这边延伸。"]] },
  { message: "Yes, towards you.", turns: [...plan, ["Towards me?", "要靠近门吗？"]] },
])("does not reopen the old choice for $message ($turns)", async ({ message, turns }) => {
  const result = await respond(message, turns);
  expect(result.question ?? "").not.toMatch(/短边.*蓝色.*[您你].*我/u);
});
