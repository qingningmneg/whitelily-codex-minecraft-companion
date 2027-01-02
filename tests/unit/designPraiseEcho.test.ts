import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const body = "这 3 个蓝色方块排成一排，位置在黄色方块上方。";

const reference =
  "设计里，刚才提到的黄色方块是参照。这 3 个蓝色方块在它们上方另排成一排，只算新增的这一排。";
const paraphrase = "新加的蓝色方块在作为参照的黄色方块上方，另排成一排。";

async function answer(
  prefix: string,
  detail = body,
  anchored = false,
  ownerMessage = "That is great!",
) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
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
        {
          role: "owner",
          text: anchored
            ? "Above the yellow blocks you placed, add a row of 3 blue blocks."
            : "Above the yellow blocks, make a row of three blue blocks.",
        },
        { role: "companion", text: "方案里，在黄色方块上方，放置一行 3 个蓝色方块。" },
        { role: "owner", text: "Could you explain?" },
        { role: "companion", text: anchored ? reference : "我的意思是，设计中" + body },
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

it("acknowledges praise when a row paraphrase omits the count", async () => {
  expect(await answer("", paraphrase, true)).toStrictEqual({
    kind: "chat",
    reply: "你满意就好。",
    memoryCandidates: [],
  });
});

it("keeps a new question after a paraphrase", async () => {
  const result = await answer("", paraphrase + "两端要对齐吗？", true);
  expect(result.reply ?? result.question).toContain("对齐");
});

it("preserves an additional design question", async () => {
  const result = await answer("明白，", body + "要居中吗？");
  expect(result.reply ?? result.question).toContain("居中");
});

const shortened = "黄色方块上方的蓝色方块排成一行。";

it("acknowledges a compliment after an explanation even if the draft omits the count", async () => {
  expect(await answer("", shortened)).toStrictEqual({
    kind: "chat",
    reply: "你满意就好。",
    memoryCandidates: [],
  });
});

it("keeps a follow-up after a shorter description", async () => {
  const result = await answer("", shortened + "两端要对齐吗？");
  expect(result.reply ?? result.question).toContain("对齐");
});

it("does not treat a new request for an explanation as praise", async () => {
  const result = await answer("", body, false, "Great! Could you explain that?");
  expect(result.reply ?? result.question).toContain("蓝色方块");
});

it("preserves new information appended to a shortened explanation", async () => {
  const result = await answer("", "黄色方块上方的蓝色方块排成一行，旁边还要留出入口。");
  expect(result.reply ?? result.question).toContain("入口");
});

it("recognizes a separate row described with an explicit reference", async () => {
  const echo = "这排新增的蓝色方块在参照的黄色方块上方，单独排成一行。";
  expect((await answer("", echo, true)).reply).toBe("你满意就好。");
});

it("does not dismiss reversed block roles as a shorter explanation", async () => {
  const reply = await answer("", "蓝色方块上方的黄色方块排成一行。");
  expect(reply.reply).not.toBe("你满意就好。");
});
