import { expect, it } from "vitest";
import { placementReference, sideAfterOpenHeight } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const design = [
  ["Put a yellow block on top of that.", "方案里，黄色方块放在上面吗？"],
  ["Add a yellow block right of that.", "方案里，再在右边加一块黄色方块吗？"],
] as const;
const unresolved = [...design, ["And below.", "你指的是哪一块的下方？"]] as const;
type History = readonly (readonly [string, string])[];

async function route(
  ownerMessage: string,
  history: History,
  draft: unknown,
  language: "en" | "zh-CN" = "zh-CN",
) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: { ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000001"), language },
    world: {
      botPosition: { x: 1, y: 68, z: 1 },
      health: 20,
      food: 20,
      timeOfDay: 1000,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: /[?？]$/u.test(history.at(-1)?.[1] ?? ""),
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: history.flatMap(([text, reply]) => [
        { role: "owner" as const, text },
        { role: "companion" as const, text: reply },
      ]),
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected a local follow-up");
  let calls = 0;
  const complete = async () => {
    calls++;
    return JSON.stringify(draft);
  };
  const result = JSON.parse(await follow(complete));
  expect(calls).toBeGreaterThan(0);
  expect(calls).toBeLessThanOrEqual(2);
  return result;
}

it.each([
  ["Add a green block left of that one.", "zh-CN", /绿色方块.*哪一?块.*左侧/u],
  [
    "Then put one orange block to the right of it.",
    "en",
    /which block.*orange block.*right of\?/iu,
  ],
] as const)(
  "does not skip over an unanswered height question for %s",
  async (message, language, pattern) => {
    const result = await route(
      message,
      unresolved,
      { kind: "clarify", question: "要检查哪块黄色方块？" },
      language,
    );
    expect(result).toEqual({ kind: "clarify", question: expect.stringMatching(pattern) });
    expect(result.question).not.toMatch(/黄色|yellow|已经|检查/iu);
  },
);

it("keeps a useful open question without choosing the previous colour", async () => {
  const question = "新的紫色方块应该放在哪一块右侧？";
  const result = await route("Put a purple block right of that.", unresolved, {
    kind: "clarify",
    question,
  });
  expect(result).toEqual({ kind: "clarify", question });
});

it.each([
  ["Add two green blocks to the left of that one.", "And below.", "你指的是哪一块的下方？"],
  ["Add a green block left of the yellow block.", "And below.", "你指的是哪一块的下方？"],
  ["Do not add a green block left of it.", "And below.", "你指的是哪一块的下方？"],
  ["Add a green block left of it.", "Below the blue one.", "你指的是哪一块的下方？"],
  ["Add a green block left of it.", "And below.", "你是说黄色方块下方吗？"],
  ["Add a green block left of it.", "And below.", "你要我现在去采木吗？"],
])("does not reuse an unrelated landmark or change the scope of %s", (source, prior, reply) => {
  expect(sideAfterOpenHeight(source, prior, reply, false)).toBeUndefined();
});

it("keeps the new block distinct from the missing reference in an English question", () => {
  const side = sideAfterOpenHeight(
    "Put a green block right of it.",
    "Then above.",
    "Above which block?",
    true,
  )!;
  expect(side.keeps("Which block should the new green block go to the right of?")).toBe(true);
  expect(side.keeps("Should the new green block go to the left of which block?")).toBe(false);
  expect(side.keeps("Should the new yellow block go to the right of which block?")).toBe(false);
  expect(side.keeps("Which green block is on the right of which block?")).toBe(false);
});

const path = "Walk to that green block and put a yellow block behind it.";
it.each([
  { kind: "clarify", question: "黄色方块在原来那块绿色方块后方，按谁的视角看？" },
  { kind: "start_task", task: { goal: "Walk to green", allowedActions: ["move_to"] } },
  {
    kind: "start_task",
    task: { goal: "Walk and place", allowedActions: ["move_to", "place_block"] },
  },
  { kind: "continue_task", task: { allowedActions: ["move_to"] } },
])("requires the actual destination before walking or placing, draft %j", async (draft) => {
  const result = await route(path, design, draft);
  expect(result).toEqual({ kind: "clarify", question: expect.any(String) });
  expect(result.question).toMatch(/走到.*绿色方块.*黄色方块.*后方/u);
  expect(result.question).toMatch(/地标|坐标|在哪里/u);
  expect(result.question).toMatch(/视角|朝向/u);
  expect(result.question).not.toMatch(/已经|我会|放好了/u);
});

it.each([
  "你想让我先走到原来的绿色方块旁，但不要把新的黄色方块放在它后方。原方块在哪？按谁的视角算？",
  "You want me to walk to the original green block, then not put a yellow block behind it. Where is the original block? Whose view should I use?",
  "You don't want me to walk to the original green block, then put a yellow block behind it. Where is the original block? Whose view should I use?",
])("rejects a negated walking or placement instruction in a clarification: %s", (line) => {
  expect(placementReference(path, [])!.keeps(line)).toBe(false);
});

it.each([
  ["你想让我走到", true],
  ["你希望我走到", true],
  ["我走到", false],
  ["我已经走到", false],
  ["你不想让我走到", false],
] as const)("distinguishes a requested walk from a claimed action: %s", (lead, expected) => {
  const rest = "原来的绿色方块旁，再把黄色方块放在它后方。附近有什么地标？后方按谁的视角算？";
  expect(placementReference(path, [])!.keeps(lead + rest)).toBe(expected);
});

it.each(["你想让我走到", "您希望我走到"])(
  "keeps a requested walk in a full clarification: %s",
  async (lead) => {
    const question =
      lead +
      "原来的绿色方块旁，再把黄色方块放在它后方。原来的绿色方块附近有什么地标？后方按谁的视角算？";
    const draft = { kind: "clarify", question };
    expect(await route(path, design, draft)).toEqual(draft);
    const claim = question + "我已经走到了。";
    expect((await route(path, design, { ...draft, question: claim })).question).not.toContain(
      "已经走到",
    );
  },
);

it("asks for the destination even with an agreed view", () => {
  const placement = placementReference(path, ["Use my perspective."])!;
  const line = placement.fallback(true).question!;
  expect(placement.keeps(line)).toBe(true);
  expect(line).toMatch(/walk to .*green block.*yellow block behind/iu);
  expect(line).toMatch(/landmark|coordinates|where/iu);
  expect(line).not.toMatch(/whose|viewpoint/iu);
});

it.each([
  [
    "You want me to walk to the original green block, then put a yellow block behind it.",
    "Where is the original block?",
    "From your perspective, where is the original block?",
    "Whose view should I use?",
    "Where is the original block, and should I use your perspective or mine?",
  ],
  [
    "你想让我先走到原来的绿色方块旁，再把新的黄色方块放在它后方。",
    "原来那块附近有什么地标？",
    "按你的视角看，原来那块附近有什么地标？",
    "后方按谁的视角算？",
    "原来那块附近有什么地标，按你的视角还是我的？",
  ],
])(
  "asks only for the missing information after a view is agreed: %s",
  (move, where, stated, view, both) => {
    const known = placementReference(path, ["Use my perspective."])!;
    expect(known.keeps(move + " " + where)).toBe(true);
    expect(known.keeps(move + " " + stated)).toBe(true);
    expect(known.keeps(move + " " + where + " " + view)).toBe(false);
    expect(known.keeps(move + " " + both)).toBe(false);
    const withdrawn = placementReference(path, ["Use my perspective.", "Forget that."])!;
    expect(withdrawn.keeps(move + " " + where + " " + view)).toBe(true);
    expect(withdrawn.keeps(move + " " + both)).toBe(true);
    expect(withdrawn.keeps(move + " " + stated)).toBe(false);
  },
);

it.each([
  ["en", "Use my perspective.", "What landmark is visible from your viewpoint?", "Whose view?"],
  ["zh-CN", "按我的视角。", "按你的视角能看到哪个地标？", "按谁的视角看？"],
] as const)(
  "uses the last owner's answer in the %s follow-up",
  async (language, agreement, where, view) => {
    const history = [...design, [agreement, "OK."]] as const;
    const placement = placementReference(path, [agreement])!;
    const question = placement.fallback(language === "en").question!;
    expect(question).not.toMatch(/谁|whose/iu);
    expect(placement.keeps(question.replace(/[^。.]+[?？]$/u, where))).toBe(true);
    const result = await route(
      path,
      history,
      { kind: "clarify", question: question + " " + view },
      language,
    );
    expect(result).toEqual({ kind: "clarify", question });
  },
);

it.each([
  ["Where is the original block? Use your viewpoint, right?", true],
  ["Where is the original block? Do we use your perspective?", true],
  ["What landmark do you see from your perspective?", false],
  ["原来那块附近有什么地标？用你的视角，对吗？", true],
  ["原来那块附近有什么地标？按你的视角来吗？", true],
  ["原来那块附近有什么地标？按你的视角能看到它吗？", false],
] as const)("distinguishes confirming a view from locating a block: %s", (query, asksView) => {
  const draft =
    "You want me to walk to the original green block, then put a yellow block behind it. " + query;
  expect(placementReference(path, [])!.keeps(draft)).toBe(asksView);
  expect(placementReference(path, ["Use my perspective."])!.keeps(draft)).toBe(!asksView);
});

it("does not confuse behind the player with behind the landmark", () => {
  const placement = placementReference(
    "Move to the blue block and put one orange block behind me.",
    [],
  )!;
  const line = placement.fallback(true).question!;
  expect(placement.keeps(line)).toBe(true);
  expect(line).toMatch(/walk to .*blue block.*orange block behind you/iu);
  expect(line).not.toMatch(/behind it|whose/iu);
});

it.each([
  "Walk to the green block and place a yellow block behind it.",
  "Walk to the yellow block and put a green block behind it.",
  "Walk to the green block and place a yellow block behind me.",
])("preserves both original roles without manufacturing a destination: %s", (source) => {
  const placement = placementReference(source, [])!;
  for (const en of [true, false]) {
    for (const alternate of [true, false]) {
      expect(placement.keeps(placement.fallback(en, alternate).question!)).toBe(true);
    }
  }
});

it.each([
  "I'll walk to the original green block and place a new yellow block behind it. Where is it, and whose view?",
  "You want me to walk to the original green block and place a yellow block behind it. Is that the correct direction for the nearby block?",
  "You want me to walk to the yellow block and put a green block behind it. Where is it, and whose view?",
  "You want me to walk to the green block and put a yellow block behind it on the right. Where is it? Use your viewpoint, right?",
  "你想让我先走到原来的绿色方块旁，再把新的黄色方块放在它后方。按谁的视角算？",
])("rejects an unsupported promise, missing landmark question, or reversed roles: %s", (line) => {
  expect(placementReference(path, [])!.keeps(line)).toBe(false);
});

it("keeps the owner's self-check separate from instructions to walk", () => {
  const report = placementReference(
    "I walked to the gray block and placed a pink block behind it. What went wrong?",
    [],
  )!;
  const answer = report.fallback(false);
  expect(answer.kind).toBe("chat");
  expect(report.keeps(answer.reply!)).toBe(true);
  expect(answer.reply).toMatch(/统一朝向.*粉色方块.*灰色方块后方/u);
});

it.each([
  "Go to the purple block.",
  "Walk to 45 68 25.",
  "Do not walk to the green block and put a yellow block behind it.",
  "Go to the red or blue block and place a cyan block behind it.",
  "Walk to the green block and put two yellow blocks behind it.",
])("keeps unrelated or ambiguous routes out of the compound rule: %s", (message) => {
  expect(placementReference(message, [])).toBeUndefined();
});
