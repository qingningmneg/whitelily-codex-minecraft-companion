import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

function positionContext(
  ownerMessage: string,
  turns: readonly (readonly string[])[],
  language: "en" | "zh-CN",
): OwnerIntentContext {
  return {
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
}

const agreement = ["Please describe the blocks from my perspective.", "Okay."];
const offer = ["Could I shift points of views to that side?", "You can try another angle."];
const ack = ["Okay.", "Sounds good."];
it.each([
  { turns: [agreement, ack], active: true },
  { turns: [agreement, offer, ack], active: false },
  { turns: [agreement, ["Should I look from another angle?", "Sure."], ack], active: false },
  { turns: [offer, ack, agreement], active: true },
])("respects the last explicit frame after $turns", async ({ turns, active }) => {
  const context = positionContext("The green block is behind the first yellow block.", turns, "en");
  const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
  if (!follow) throw new Error("Expected a local follow-up");
  const prompts: string[] = [];
  const complete = async (prompt: string) => {
    prompts.push(prompt);
    return JSON.stringify({ kind: "clarify", question: "Which landmark should I use?" });
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(result).not.toHaveProperty("task");
  expect(prompts.length).toBeGreaterThan(0);
  const guide = prompts.join("\n");
  expect(guide.includes("主人要求按主人视角描述方案")).toBe(active);
  if (active) {
    expect(guide).toContain(
      '"subject":"green","relation":"behind","reference":"yellow","ordinal":1',
    );
  }
});
