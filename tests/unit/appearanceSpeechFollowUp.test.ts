import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

// Synthetic conversation only. The English follow-up can answer in either language.
type Draft = { kind: "chat"; reply: string } | { kind: "clarify"; question: string };
type Language = "zh-CN" | "en";

async function converse(
  ownerMessage: string,
  language: Language,
  draft: Draft,
  revision?: unknown,
  retry?: unknown,
  prior?: [string, string],
) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000019"),
      language,
    },
    world: {
      botPosition: { x: 12, y: 76, z: -8 },
      health: 20,
      food: 20,
      timeOfDay: 1600,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: false,
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: prior
        ? [
            { role: "owner", text: prior[0] },
            { role: "companion", text: prior[1] },
          ]
        : [],
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected a local conversation");
  const calls: string[] = [];
  const complete = async () => {
    calls.push("complete");
    return JSON.stringify(calls.length === 1 ? draft : (revision ?? {}));
  };
  const repair = async () => {
    calls.push("repair");
    return JSON.stringify(retry ?? {});
  };
  const result = JSON.parse(await follow(complete, repair));
  // Allow only a public utterance, including on exhausted retries.
  if (result.kind === "chat") {
    expect(result).toStrictEqual({ kind: "chat", reply: expect.any(String), memoryCandidates: [] });
  } else {
    expect(result).toStrictEqual({ kind: "clarify", question: expect.any(String) });
  }
  const line: string = result.reply ?? result.question;
  expect(line.trim()).not.toBe("");
  return { result, line, calls };
}

const shell = "The canopy reminds me of a seashell.";

it.each([
  ["zh-CN", shell, "没错，看上去很像一枚贝壳。", "你觉得它像一枚贝壳。"],
  ["en", shell, "Yes, it resembles a seashell.", "You think it resembles a seashell."],
  ["zh-CN", "That reminds me of a kite.", "这确实像风筝。", "你想到了风筝。"],
  ["en", "The motif reminds me of 47.", "It looks like 47.", "Your comparison is to 47."],
  ["zh-CN", shell, "你说它像一枚贝壳，确实看起来像一枚贝壳。", "你把它比作贝壳。"],
  [
    "en",
    shell,
    "You said it looks like a seashell. It really does resemble a shell.",
    "You compared it to a seashell.",
  ],
] as const)(
  "rewrites an unsupported comparison in %s for %s (%s)",
  async (language, owner, reply, safe) => {
    const { result, calls } = await converse(
      owner,
      language,
      { kind: "chat", reply },
      { kind: "chat", topic: owner, basis: "owner", reply: safe },
    );
    expect(result).toMatchObject({ kind: "chat", reply: safe });
    expect(calls).toEqual(["complete", "complete"]);
  },
);

it("does not treat an earlier companion impression as an observation", async () => {
  const safe = "You compared it to a jellyfish.";
  const { line, calls } = await converse(
    "It reminds me of a jellyfish.",
    "en",
    { kind: "chat", reply: "Yes, it looks like a jellyfish." },
    { kind: "chat", topic: "jellyfish", basis: "owner", reply: safe },
    undefined,
    ["I like this canopy.", "It resembles a jellyfish."],
  );
  expect(line).toBe(safe);
  expect(calls).toEqual(["complete", "complete"]);
});

it.each([
  ["zh-CN", shell, "你觉得它看起来像一枚贝壳。"],
  ["zh-CN", shell, "你说它像贝壳，也像花瓣。"],
  ["en", shell, "It resembles a shell, according to you."],
  ["en", "The river is just around the corner.", "Looks like a short walk."],
  ["en", "Do you like our design?", "By design it looks like a seashell."],
  ["en", shell, "It looks like a seashell to you."],
  ["zh-CN", shell, "如果看起来像一枚贝壳，可以叫它海湾。"],
  ["en", shell, "If it looks like a seashell, Bay might be a fitting name."],
  ["zh-CN", "I like this idea.", "听起来像个好主意。"],
  ["en", "We could name it Drift.", "That looks like a good idea."],
  ["zh-CN", "The motif reminds me of 47.", "你觉得这个图案看起来像数字47。"],
  ["en", "The motif reminds me of 47.", "You think the pattern looks like 47."],
] as const)(
  "keeps supported or nonvisual speech in %s for %s (%s)",
  async (language, owner, reply) => {
    const { line, calls } = await converse(owner, language, { kind: "chat", reply });
    expect(line).toBe(reply);
    expect(calls).toEqual(["complete"]);
  },
);

it.each([
  ["zh-CN", "是轮廓看起来像一枚贝壳吗？"],
  ["en", "Does the outline look like a seashell?"],
] as const)("preserves a genuine %s question", async (language, question) => {
  const { result, calls } = await converse(shell, language, { kind: "clarify", question });
  expect(result).toEqual({ kind: "clarify", question });
  expect(calls).toEqual(["complete"]);
});

it.each(["owner", "plan"])("checks both rewrites even with a %s label", async (basis) => {
  const { line, calls } = await converse(
    shell,
    "en",
    { kind: "chat", reply: "It looks like a seashell." },
    { kind: "chat", topic: "seashell", basis, reply: "It resembles a seashell." },
    { reply: "Yes, it looks just like a seashell." },
  );
  expect(calls).toEqual(["complete", "complete", "repair"]);
  expect(line).not.toMatch(/seashell/iu);
});

it("checks new visual claims introduced during ordinary speech repair", async () => {
  const { line, calls } = await converse(
    "I like the name Drift.",
    "zh-CN",
    { kind: "chat", reply: "我看到了那只水母。" },
    { kind: "chat", topic: "名字", basis: "owner", reply: "看起来像一把雨伞。" },
    { reply: "你喜欢漂流这个名字。" },
  );
  expect(calls).toEqual(["complete", "complete", "repair"]);
  expect(line).toBe("你喜欢漂流这个名字。");
});

it("does not let a follow-up question excuse an earlier assertion", async () => {
  const safe = "What reminded you of a seashell?";
  const { result, calls } = await converse(
    shell,
    "en",
    { kind: "clarify", question: "It resembles a seashell. Which part do you mean?" },
    { kind: "clarify", topic: "seashell", basis: "owner", reply: safe },
  );
  expect(result).toStrictEqual({ kind: "clarify", question: safe });
  expect(calls).toEqual(["complete", "complete"]);
});

it("never restores an unsupported draft when repairs are malformed", async () => {
  const { line, calls } = await converse(
    shell,
    "zh-CN",
    { kind: "chat", reply: "看上去像一枚贝壳。" },
    { kind: "chat", basis: "owner" },
    { reply: 8 },
  );
  expect(line).not.toContain("贝壳");
  expect(calls).toEqual(["complete", "complete", "repair"]);
});
