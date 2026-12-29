import { expect, it, vi } from "vitest";
import { remainingBlocks } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

function follow(ownerMessage: string, language: "zh-CN" | "en" = "en") {
  const ctx: OwnerIntentContext = {
    ownerMessage,
    mode: "friend",
    profile: { ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000001"), language },
    world: {
      botPosition: { x: 0, y: 64, z: 0 },
      health: 20,
      food: 20,
      timeOfDay: 1000,
      weather: "clear",
      inventorySummary: [],
      nearbyHostiles: [],
    },
    memories: [],
    activeTask: null,
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: "We could make a mosaic." },
        { role: "companion", text: "How many tiles are available?" },
      ],
    },
  };
  return buildLocalFollowUp(ctx, buildOwnerIntentTurn(ctx))!;
}

it.each([
  ["Nice, only six purple blocks remain.", "6 purple blocks"],
  ["There is one green block left over.", "1 green block"],
  ["Now 8 light grey blocks remaining", "8 light gray blocks"],
  ["目前剩下两块黄色方块。", "2 yellow blocks"],
  ["剩余６４个方块", "64 blocks"],
])("normalizes an explicit count in %s", (line, en) => {
  expect(remainingBlocks(line)).toMatchObject({ en, ambiguous: false });
});
it.each([
  "Slide 6 blocks left",
  "six blocks left of the doorway",
  "six blocks on the left",
  "six or seven blocks remain",
  "Are there six purple blocks left?",
  "65 green blocks remain",
  "0 blocks remaining",
  "Not six blocks left!",
  "向左六格",
  "左手边剩六个方块",
  "还剩六个方块吗？",
  "剩余65个方块",
  "剩下六块或七块方块",
])("rejects a direction, invalid range or qualified count in %s", (line) => {
  expect(remainingBlocks(line)).toBeUndefined();
});

it.each([
  { reply: "Only five purple blocks remain." },
  { reply: "Six yellow blocks remain." },
  { reply: "I have six purple blocks left." },
  { reply: "Six purple blocks remain. Slide them left." },
  { reply: "只剩六个紫色方块。" },
  { kind: "start_task", task: { goal: "Move a tile" } },
])("restores the stated count without accepting other claims %j", async (draft) => {
  const complete = vi.fn(async () => JSON.stringify(draft));
  expect(JSON.parse(await follow("Nice, only six purple blocks remain.")(complete))).toEqual({
    kind: "chat",
    reply: "Got it, 6 purple blocks remain.",
    memoryCandidates: [],
  });
  expect(complete).toHaveBeenCalledOnce();
});

it("accepts the same quantity and colour expressed in the reply language", async () => {
  const reply = "现在还剩四个绿色方块。";
  const result = await follow(
    "There are four green blocks left.",
    "zh-CN",
  )(async () => JSON.stringify({ reply }));
  expect(JSON.parse(result)).toEqual({ kind: "chat", reply, memoryCandidates: [] });
});

it("clarifies a bare distance without asking for an action", async () => {
  const complete = vi.fn(async () => "{}");
  expect(JSON.parse(await follow("8 blocks left")(complete))).toEqual({
    kind: "clarify",
    question: "Do you mean 8 blocks remaining or 8 spaces to the left?",
  });
  expect(complete).not.toHaveBeenCalled();
});
