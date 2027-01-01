import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp, unsupportedBuildReply } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

// Synthetic conversation only. The English follow-up can answer in either language.
type Draft = { kind: "chat"; reply: string } | { kind: "clarify"; question: string };
type Language = "zh-CN" | "en";

async function converse(
  ownerMessage: string,
  language: Language,
  draft: Draft | { kind: "review" },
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
  "I remove the blue block first.",
  "I removed the blue block. Which blue block should I remove first?",
  "Which blue block should I remove first? I will remove it.",
  "Which blue block should I remove first? I placed another.",
  "Which blue block should I remove first? I removed the others.",
] as const)("keeps blocking action claims in %s", (line) => {
  expect(unsupportedBuildReply(line)).toBe(true);
});

it.each([
  ["zh-CN", "Could you remove these blue blocks?", "要拆的是哪一块蓝色方块？", "哪些蓝色方块"],
  ["zh-CN", "Can you remove those red blocks?", "需要移除的是哪一块红色方块？", "哪些红色方块"],
  [
    "en",
    "Would you please remove those blue blocks?",
    "Which blue block should I remove?",
    "Which blue blocks",
  ],
] as const)(
  "preserves a plural removal question in %s: %s",
  async (language, owner, question, expected) => {
    const { result, calls } = await converse(
      owner,
      language,
      { kind: "clarify", question },
      undefined,
      undefined,
      ["Five blocks left.", "OK."],
    );
    expect(calls).toEqual(["complete"]);
    expect(result.kind).toBe("clarify");
    expect(result.question).toContain(expected);
    expect(result.question).not.toMatch(/5|five|all|全部|所有|五/iu);
  },
);

it.each([
  ["Could you remove that blue block?", "要拆的是哪一块蓝色方块？"],
  ["Could you remove these blue blocks?", "这些蓝色方块靠近哪一块白色方块？"],
  ["Which one of these blue blocks should I remove?", "要拆的是哪一块蓝色方块？"],
  ["Could you remove these blue blocks?", "这些蓝色方块在哪儿？"],
  ["Could you remove these blue blocks?", "要先拆掉哪一块蓝色方块？"],
] as const)("preserves the rest of the question for %s: %s", async (owner, question) => {
  const { result } = await converse(owner, "zh-CN", { kind: "clarify", question });
  expect(result).toStrictEqual({ kind: "clarify", question });
});

it.each([
  ["Five blocks left.", "Which blue block should I remove?", "Which blue blocks do you mean?"],
  ["Five blocks left.", "Which side do you mean?", "Where are the blue blocks you want to remove?"],
  ["Blue blocks are on both sides.", "Which side do you mean?", "Which side do you mean?"],
  [
    "Blue blocks are on both sides.",
    "Which blue block should I remove first?",
    "Which blue block should I remove first?",
  ],
] as const)("keeps the scope after review for %s and %s", async (history, question, expected) => {
  const { result, calls } = await converse(
    "Could you remove these blue blocks?",
    "en",
    { kind: "review" },
    { kind: "clarify", question },
    undefined,
    [history, "OK."],
  );
  expect(calls).toEqual(["complete", "complete"]);
  expect(result).toStrictEqual({ kind: "clarify", question: expected });
});

it("does not repeat a plural question when reviewing a removal request", async () => {
  const prior = "Which blue blocks do you mean?";
  const { line } = await converse(
    "Could you remove these blue blocks?",
    "en",
    { kind: "review" },
    { kind: "clarify", question: "Which blue block should I remove?" },
    undefined,
    ["I was thinking about the blue blocks.", prior],
  );
  expect(line).not.toBe(prior);
  expect(line).not.toContain("Which blue block should I remove?");
});

it.each(["en", "zh-CN"] as const)(
  "asks about the comparison after unsupported drafts in %s",
  async (language) => {
    const owner = "This looks like a kite.";
    const reply = language === "en" ? "It looks like a kite." : "看起来像一只风筝。";
    const { line, result, calls } = await converse(
      owner,
      language,
      { kind: "chat", reply },
      { kind: "chat", topic: owner, basis: "owner", reply },
      { reply },
    );
    expect(calls).toEqual(["complete", "complete", "repair"]);
    expect(result.kind).toBe("clarify");
    expect(line).toMatch(language === "en" ? /part|impression/iu : /哪.*像/u);
    expect(line).not.toMatch(/方块|位置|风筝|block|kite|place|reference/iu);
  },
);

it.each([
  ["That resembles a paper kite!", true],
  ["This looks like a good idea.", false],
  ["It looks like a short walk.", false],
] as const)("does not borrow the rejected subject for %s", async (owner, comparison) => {
  const reply = "It looks like a dragon.";
  const { line, result } = await converse(
    owner,
    "en",
    { kind: "chat", reply },
    { kind: "chat", topic: owner, basis: "owner", reply },
    { reply },
  );
  expect(line).not.toMatch(/dragon/iu);
  expect(/part|impression/iu.test(line)).toBe(comparison);
  if (comparison) {
    expect(result.kind).toBe("clarify");
    expect(line).not.toMatch(/block|place|reference/iu);
  }
});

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

it("preserves a design removal verb while dropping a different suggested target", async () => {
  const { result, calls } = await converse(
    "Delete the white blocks.",
    "en",
    { kind: "clarify", question: "Remove the white blocks or remove the black blocks?" },
    undefined,
    undefined,
    ["The design is a square frame with white blocks above black blocks.", "OK."],
  );
  expect(result).toStrictEqual({
    kind: "clarify",
    question: "Which white blocks do you want to remove?",
  });
  expect(calls).toEqual(["complete"]);
});

it("asks for a silhouette when a resemblance clarification merely echoes appearance", async () => {
  const { line } = await converse("Does this look like anything?", "en", {
    kind: "clarify",
    question: "Do you mean its appearance?",
  });
  expect(line).toMatch(/can't see.*outline/iu);
});

it("keeps a useful request for details", async () => {
  const question = "Can you describe the outline?";
  const { line } = await converse("Does that look like anything?", "en", {
    kind: "clarify",
    question,
  });
  expect(line).toBe(question);
});

it("asks for orientation when a view request is answered with position alone", async () => {
  const { line } = await converse(
    "Face the structure so the blue block is to the left of the yellow platform.",
    "zh-CN",
    { kind: "clarify", question: "蓝色方块在黄色平台的左侧吗？" },
    undefined,
    undefined,
    ["Place a blue block near the edge.", "方案里，蓝色方块在边缘附近。"],
  );
  expect(line).toMatch(/蓝色方块.*黄色平台.*左侧.*地标/u);
});

it("does not turn a position statement into a request to face a landmark", async () => {
  const { line } = await converse(
    "The blue block is to the left of the yellow platform.",
    "zh-CN",
    { kind: "clarify", question: "蓝色方块在黄色平台的左侧吗？" },
    undefined,
    undefined,
    ["Place a blue block near the edge.", "方案里，蓝色方块在边缘附近。"],
  );
  expect(line).not.toMatch(/地标/u);
});
