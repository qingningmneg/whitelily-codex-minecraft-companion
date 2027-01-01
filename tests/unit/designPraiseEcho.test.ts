import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const body = "这 3 个蓝色方块排成一排，位置在黄色方块上方。";

async function answer(prefix: string, detail = body) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage: "That is great!",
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
        { role: "owner", text: "Above the yellow blocks, make a row of three blue blocks." },
        { role: "companion", text: "方案里，在黄色方块上方，放置一行 3 个蓝色方块。" },
        { role: "owner", text: "Could you explain?" },
        { role: "companion", text: "我的意思是，设计中" + body },
      ],
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected local speech");
  const complete = async () => JSON.stringify({ kind: "chat", reply: prefix + "设计中" + detail });
  return JSON.parse(await follow(complete, async () => "{}"));
}

it.each(["明白，", "明白, ", "明白。", "明白了，", "好的，"])(
  "acknowledges praise without echoing the design after %s",
  async (prefix) => {
    expect(await answer(prefix)).toStrictEqual({
      kind: "chat",
      reply: "你满意就好。",
      memoryCandidates: [],
    });
  },
);

it("preserves an additional design question", async () => {
  const result = await answer("明白，", body + "要居中吗？");
  expect(result.reply ?? result.question).toContain("居中");
});
