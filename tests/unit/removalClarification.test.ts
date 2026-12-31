import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

async function clarify(
  ownerMessage: string,
  question: string,
  language: "zh-CN" | "en",
  review = false,
) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: { ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000022"), language },
    world: {
      botPosition: { x: 0, y: 72, z: 4 },
      health: 20,
      food: 20,
      timeOfDay: 1200,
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
        { role: "owner", text: "Place orange blocks between the green blocks." },
        { role: "companion", text: "OK." },
      ],
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected a conversation");
  let calls = 0;
  const complete = async () =>
    JSON.stringify(++calls === 1 && review ? { kind: "review" } : { kind: "clarify", question });
  const result = JSON.parse(await follow(complete, async () => "{}"));
  expect(calls).toBe(review ? 2 : 1);
  return result;
}

const choice = "Do you mean remove the green blocks or remove the orange blocks?";
it.each([false, true])(
  "limits removal alternatives to the current colour (review %s)",
  async (review) => {
    expect(
      await clarify(
        "Now delete the green blocks!",
        "你想拆掉绿色方块，还是拆掉绿色方块之间的橙色方块？",
        "zh-CN",
        review,
      ),
    ).toStrictEqual({ kind: "clarify", question: "你指的是哪些绿色方块？" });
    expect(await clarify("Please remove those green blocks.", choice, "en", review)).toStrictEqual({
      kind: "clarify",
      question: "Which green blocks do you mean?",
    });
  },
);

it.each([
  "Remove the green and orange blocks.",
  "Do not remove the green blocks.",
  "If possible, remove the green blocks.",
  "Delete the green blocks near the orange blocks.",
  "Remove the green blocks at the entrance.",
])("preserves the draft outside a bare target for %s", async (owner) => {
  expect(await clarify(owner, choice, "en")).toStrictEqual({ kind: "clarify", question: choice });
});

it("preserves a landmark in a question about the requested colour", async () => {
  const question = "Are the green blocks beside the orange blocks?";
  expect(await clarify("Remove the green blocks.", question, "en")).toStrictEqual({
    kind: "clarify",
    question,
  });
});

it.each([
  "Remove the green blocks or remove the green blocks by the orange blocks?",
  "拆掉绿色方块，还是拆掉橙色方块旁边的绿色方块？",
])("keeps a landmark even in a choice of locations for %s", async (question) => {
  expect(await clarify("Remove the green blocks.", question, "en")).toStrictEqual({
    kind: "clarify",
    question,
  });
});
