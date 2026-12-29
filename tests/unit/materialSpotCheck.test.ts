import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const request = "Please add another blue block beside the previous block.";
const supply = "我背包里是空的，手上没有方块可放。你来给我方块，还是让我先去收集材料？";
const pointer = "Like so?";

async function respond(ownerMessage: string, turns: string[][], draft: object) {
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language: "zh-CN",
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
  const complete = async () => {
    calls++;
    if (calls > 1) throw new Error("Unexpected rewrite or task routing");
    return JSON.stringify(draft);
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(calls).toBe(1);
  expect(result.kind).toBe("chat");
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return result.reply as string;
}

it("keeps an unobserved placement and its acknowledgement speech-only", async () => {
  const turns = [[request, supply]];
  const check = await respond(pointer, turns, { kind: "chat", reply: "是这种摆法吗？" });
  expect(check).toMatch(/看不到/);
  expect(check).toMatch(/蓝色.*紧挨.*上一块/);
  const answer = await respond("Yep!", [...turns, [pointer, check]], {
    kind: "review",
    reply: "我这就继续。",
  });
  expect(answer).toMatch(/蓝色.*上一块/);
  expect(answer).toMatch(/材料.*没定/);
});

it("does not treat a design statement as a material question", async () => {
  const reply = "可以对照方案，核对蓝色方块是否紧挨着上一块。";
  const result = await respond(pointer, [[request, "方案里，蓝色方块放在上一块旁边。"]], {
    kind: "chat",
    reply,
  });
  expect(result).toBe(reply);
});
