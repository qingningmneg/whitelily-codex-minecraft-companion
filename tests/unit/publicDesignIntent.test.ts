import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

type Scene = {
  prior: string;
  answer: string;
  current: string;
  purpose: "discuss" | "place";
  draft: object;
  repair?: object;
  earlier?: { role: "owner" | "companion"; text: string }[];
};

async function simulate(scene: Scene) {
  const input: OwnerIntentContext = {
    ownerMessage: scene.current,
    mode: "friend",
    profile: {
      ...createDefaultCompanionProfile("13131313-1313-4313-8313-131313131313"),
      language: "zh-CN",
    },
    activeTask: null,
    memories: [],
    followsClarification: /[?？]$/u.test(scene.answer),
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        ...(scene.earlier ?? []),
        { role: "owner", text: "The sketch uses blocks." },
        { role: "companion", text: "我们在讨论草图。" },
        { role: "owner", text: scene.prior },
        { role: "companion", text: scene.answer },
      ],
    },
    world: {
      inventorySummary: [],
      nearbyHostiles: [],
      weather: "clear",
      botPosition: { x: 14, y: 75, z: -8 },
      food: 18,
      health: 19,
      timeOfDay: 800,
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Missing dialogue handler");
  let checked = false;
  let drafted = false;
  const respond = async (prompt: string) => {
    if (/\bpurpose\b/u.test(prompt) && /\bdiscuss\b/u.test(prompt) && /\bgather\b/u.test(prompt)) {
      if (scene.earlier) {
        const record = JSON.parse(prompt.split("\n").at(-1)!);
        expect(record.recent).toEqual(input.dialogue?.recent?.slice(-12));
        expect(record.ownerMessage).toBe(scene.current);
      }
      checked = true;
      return JSON.stringify({ purpose: scene.purpose });
    }
    if (!drafted) {
      drafted = true;
      return JSON.stringify(scene.draft);
    }
    if (scene.repair && /\btopic\b/u.test(prompt) && /\bbasis\b/u.test(prompt)) {
      expect(prompt).toContain(scene.prior);
      return JSON.stringify(scene.repair);
    }
    throw new Error("Unexpected dialogue request");
  };
  const result = JSON.parse(await follow(respond, respond));
  expect(result).not.toHaveProperty("task");
  return { result, checked };
}

it.each([
  ["short", "door", "短边", "门", 5],
  ["long", "post", "长边", "柱", 7],
] as const)(
  "checks the actual choice of %s edge for the %s",
  async (edge, part, side, label, n) => {
    const scene = {
      prior: `Select either ${edge} side for a ${part}.`,
      answer: `I designate the ${edge} side for a ${part}.`,
      current: `Build ${n} blocks up.`,
      purpose: "discuss" as const,
      draft: { kind: "review" },
    };
    const { result } = await simulate(scene);
    expect(result.kind).toBe("chat");
    for (const fact of [side, label, String(n), "向上"]) expect(result.reply).toContain(fact);
    expect(result.reply).not.toMatch(/背包|材料|已经|动工/u);

    const mismatch = await simulate({ ...scene, answer: scene.answer.replace(part, "tail") });
    expect(mismatch.result.kind).toBe("clarify");
    expect(mismatch.result.question).toMatch(/哪.*边/u);
    expect(mismatch.result.question).not.toMatch(/背包|材料|选定的/u);
  },
);

const diagonal = {
  prior: "From bottom right to top left.",
  current: "Add a diagonal purple line.",
  draft: { kind: "layout", subject: "紫色斜线", description: "图中有一条紫色斜线。" },
  repair: {
    topic: "从右下角到左上角的紫色斜线",
    basis: "plan",
    kind: "chat",
    reply: "按方案，紫色线条从右下角斜向左上角。",
  },
};

it.each(["place", "discuss"] as const)("keeps the directed diagonal for %s", async (purpose) => {
  const { result, checked } = await simulate({
    ...diagonal,
    answer: "还缺线条的颜色。",
    purpose,
  });
  const placing = purpose === "place";
  expect(result.kind).toBe(placing ? "clarify" : "chat");
  const line = placing ? result.question : result.reply;
  expect(line).toMatch(/右下.*左上/u);
  expect(line).toMatch(/紫/u);
  expect(line).not.toMatch(/已放|放好|动工|左上.*右下/u);
  if (placing) {
    expect(checked).toBe(true);
    expect(line).toMatch(/背包.*空/u);
    expect(line).toMatch(/具体用哪种方块.*去哪里找.*只查不挖/u);
    expect(line).not.toMatch(/给我|先去收集|材料不足/u);
  } else {
    expect(line).not.toMatch(/背包|材料|收集/u);
  }
});

it.each(["指的是哪两个角？", "Which corners do you mean?"])(
  "keeps a follow-up to an open design question about endpoints: %s",
  async (answer) => {
    const { result, checked } = await simulate({ ...diagonal, answer, purpose: "discuss" });
    expect(checked).toBe(false);
    expect(result.kind).toBe("chat");
    expect(result.reply).toMatch(/紫.*右下.*左上/u);
  },
);

it.each(["Which corner should I build from?", "你想让我从哪个角开始搭？", "从右下到左上，对吗？"])(
  "still checks an empty bag when the last reply asks about placing or confirming: %s",
  async (answer) => {
    const { result, checked } = await simulate({ ...diagonal, answer, purpose: "place" });
    expect(checked).toBe(true);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(/右下.*左上.*背包.*空/u);
  },
);

it("checks a placement proposal even when a corner question is pending", async () => {
  const { result, checked } = await simulate({
    ...diagonal,
    answer: "Which corners do you mean?",
    purpose: "place",
    draft: { kind: "review" },
  });
  expect(checked).toBe(true);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/右下.*左上.*背包.*空/u);
});

it("keeps the same six turns when checking who should place blocks", async () => {
  const earlier = Array.from({ length: 5 }, (_, i) => [
    { role: "owner" as const, text: "Detail " + i },
    { role: "companion" as const, text: "Part " + i },
  ]).flat();
  const { checked, result } = await simulate({
    ...diagonal,
    earlier,
    answer: "Which corners do you mean?",
    purpose: "place",
    draft: { kind: "review" },
  });
  expect(checked).toBe(true);
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/背包.*空/u);
});

it("clarifies whether an aligned colour change means stacking or replacing", () => {
  const d = designDiscussion("Same spot?", ["A row of six blocks.", "Next blue."]);
  const zh = d?.choiceSummary(false);
  const en = d?.choiceSummary(true);
  expect(zh).toMatch(/蓝色.*上方.*替换.*？$/u);
  expect(en).toMatch(/blue.*above.*replace.*[?]$/u);
  for (const line of [zh, en]) expect(d?.conflicts(line!)).toBe(false);
  expect(
    designDiscussion("Same spot?", ["Walk to the gate.", "Next blue."])?.choiceSummary(false) ?? "",
  ).not.toContain("替换");
});
