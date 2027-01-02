import { expect, it } from "vitest";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const plan = [
  ["Put a yellow block here.", "先讨论黄色方块的位置。"],
  ["Put a green block above it.", "方案里，绿色方块在黄色方块上方吗？"],
  ["Add another green block right of it.", "在刚提到的绿色方块右侧再加一块绿色方块吗？"],
] as const;
const stack = "Put a green block on top of it.";

async function ask(
  question: string | { kind: "layout"; subject: string; description: string },
  history: readonly (readonly [string, string])[] = plan,
  ownerMessage = stack,
  language: "zh-CN" | "en" = "zh-CN",
) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000001"),
      language,
    },
    world: {
      botPosition: { x: 0, y: 72, z: 0 },
      health: 20,
      food: 20,
      timeOfDay: 1700,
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
  if (!follow) throw new Error("Expected a design follow-up");
  let calls = 0;
  const complete = async () =>
    JSON.stringify(
      ++calls === 1
        ? typeof question === "string"
          ? { kind: "clarify", question }
          : question
        : {},
    );
  const result = JSON.parse(await follow(complete, complete));
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { result, calls };
}

it.each(["您说的是哪块上面？", "您指的是哪个方块的上方？"])(
  "offers the adjacent proposal for a generic vertical question %s",
  async (draft) => {
    const { result, calls } = await ask(draft);
    expect(calls).toBe(1);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(/方案.*新.*绿色方块.*刚.*绿色方块.*正上方.*？$/u);
    expect(result.question).not.toMatch(/黄色|右侧|已经|我会|放好/u);
  },
);

it.each(["zh-CN", "en"] as const)(
  "checks an updated support in %s without authorizing work",
  async (language) => {
    const history = [
      ["Above the left-most red block, put a blue one.", "方案里，蓝色方块放在红色方块上方。"],
      ["To the right of that, add another blue block.", "另一块蓝色方块在右边。"],
      ["Four more blue on top of the right one.", "在右边的蓝色方块上加 4 个蓝色方块。"],
    ] as const;
    const { result } = await ask(
      language === "en" ? "Do you mean the right block?" : "是指右边的吗？",
      history,
      "Actually, above the other blue block.",
      language,
    );
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(
      language === "en"
        ? /4 blue blocks above the left-hand blue block/
        : /左边那块蓝色方块.*4 个蓝色方块/u,
    );
  },
);

it("keeps a grounded design question as written", async () => {
  const question = "方案里，新的绿色方块要放在刚提到的绿色方块正上方吗？";
  const { result } = await ask(question);
  expect(result.question).toBe(question);
});

it("leaves a choice between two candidates open", async () => {
  const history = [
    plan[0],
    plan[1],
    ["Put two green blocks right of it.", "两块绿色方块都放在右侧吗？"],
  ] as const;
  const { result } = await ask("您指的是哪个方块的上方？", history);
  expect(result.question).toMatch(/哪/u);
  expect(result.question).not.toContain("刚提到的绿色方块正上方");
});

it("retains the proposed roles in English without claiming a placement", async () => {
  const { result, calls } = await ask("Which block should it go above?", plan, stack, "en");
  expect(calls).toBe(1);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/design.*new green block.*on top of.*green block.*mentioned/i);
});

it.each([
  "是靠门的绿色方块，还是靠窗的绿色方块？",
  "先谈谈屋顶吗？",
  "刚才说的绿色方块左侧再加一块绿色方块吗？",
  "不在绿色方块右侧再加一块绿色方块吗？",
])("does not select a single anchor after %s", async (reply) => {
  const history = [plan[0], plan[1], [plan[2][0], reply]] as const;
  const { result } = await ask("您指的是哪个方块的上方？", history);
  expect(result.question).toContain("哪");
  expect(result.question).not.toContain("刚提到的绿色方块正上方");
});

it.each([
  "方案里，你是指在刚才提到的绿色方块右侧再加1个绿色方块吗？",
  "In the design, do you mean another green block right of the green block you last mentioned?",
])("accepts an unambiguous matching addition in either language: %s", async (reply) => {
  const history = [plan[0], plan[1], [plan[2][0], reply]] as const;
  const { result, calls } = await ask("您说的是哪块上面？", history);
  expect(result.question).toContain("刚提到的绿色方块正上方");
  expect(calls).toBe(1);
});

const compared = [
  [
    "The green block is in front of the first green block from my perspective. Please give instructions from my viewpoint.",
    "新的绿色方块在第一块绿色方块前面吗？",
  ],
  ["Oops! Sorry I missed that.", "没关系，需要我帮忙检查吗？"],
] as const;
const aboveReport = "Put a green block on top of the block you just placed.";
const reportedLayout = {
  kind: "layout" as const,
  subject: "绿色方块",
  description: "将绿色方块放在你刚放置的绿色方块上方。",
};

it.each(["zh-CN", "en"] as const)(
  "offers the compared block only as a candidate in %s",
  async (language) => {
    const { result } = await ask(reportedLayout, compared, aboveReport, language);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(
      language === "en"
        ? /new green block.*on top of.*first green block\?$/u
        : /新的绿色方块.*第一块绿色方块.*正上方吗？$/u,
    );
    if (language === "zh-CN") expect(result.question).toMatch(/绿色方块.*哪一块.*上方/u);
    expect(result.question).not.toMatch(/已经|我刚|你刚|视角|placed|perspective/iu);
  },
);

it.each([
  ["Ignore that.", compared[0][0]],
  ["Sorry, I meant a different one.", compared[0][0]],
  ["Sorry!", "The green block might be behind the first green block."],
  ["Sorry!", "The green block is behind the first blue block."],
  ["Sorry!", "The green block is behind the first green block. Move it."],
])("keeps support open after %s and %s", async (aside, source) => {
  const { result } = await ask(
    reportedLayout,
    [
      [source, compared[0][1]],
      [aside, compared[1][1]],
    ],
    aboveReport,
  );
  expect(result.question).toContain("哪一块正上方");
});
