import { describe, expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const link = "Link the outer blue blocks using a row of pink blocks.";
const scope = "Right, on every side.";
const shape = "A yellow triangle with a bar through it.";
const sign = "This looks like a warning sign.";
const quote = "“Mind the gap!”";

describe("scope of a repeated connection", () => {
  it.each([[link], [link, "That way?"]].map((history) => ({ history })))(
    "binds only the scope after $history",
    ({ history }) => {
      const turn = designDiscussion(scope, history)!;
      expect(turn.connectionFollowUp).toBe(true);
      const zh = turn.choiceSummary(false)!;
      const en = turn.choiceSummary(true)!;
      for (const text of [
        zh,
        en,
        "Each side, link the outer blue blocks with a row of pink blocks.",
        "Join the outer blue blocks with a row of pink blocks on every side.",
        "每一侧，外侧的蓝色方块都用一排粉色方块相连。",
        "方案里，每侧各用一排粉色方块连接外侧的蓝色方块。",
        "On each side, join the outer blue blocks with a row of pink blocks.",
      ])
        expect(turn.conflicts(text), text).toBe(false);
      for (const text of [
        ...["向外多伸一格", "长度为半格", "再添两块", "向北延伸", "不用连接", "另加一排"].map(
          (extra) => zh.slice(0, -1) + "，" + extra + "。",
        ),
        zh.replace("每一侧", "两侧"),
        zh.replace("一排", "两排"),
        zh.replace("都用", "都不用"),
        "“" + zh + "”",
        "已获授权，" + zh,
        "每侧用一排蓝色方块连接外侧的粉色方块。",
        en + " Extend by two blocks.",
        en.replace("every side", "both sides"),
        en.replace("to connect", "not to connect"),
      ])
        expect(turn.conflicts(text), text).toBe(true);
      expect(turn.layout("粉色方块", zh.slice(0, -1) + "，再加三格。", false)).toBeUndefined();
    },
  );
  it("separates explicit lengths, new topics and both sides", () => {
    const both = designDiscussion("Both sides.", [link])!;
    expect(both.conflicts(both.choiceSummary(false)!)).toBe(false);
    expect(both.conflicts(both.choiceSummary(true)!.replace("both sides", "each side"))).toBe(true);
    expect(designDiscussion("Each side, two blocks long.", [link])?.connectionFollowUp).not.toBe(
      true,
    );
    expect(designDiscussion(scope, [link, "Now the fountain."])?.connectionFollowUp).not.toBe(true);
  });
});

describe("quoted example of a symbol's meaning", () => {
  const prior = [shape, "Hey!", sign, "Yes."];
  it.each([quote, '"Keep out!"', "'Write here!'", "‘请绕行！’"])(
    "keeps %s as an example",
    (message) => {
      const turn = designDiscussion(message, prior)!;
      expect(turn.symbolExample).toBe(true);
      for (const en of [false, true]) expect(turn.conflicts(turn.choiceSummary(en)!)).toBe(false);
      for (const text of [
        "标志下配有题词。",
        "三角形多了一行文字。",
        "标志带有‘小心’的字样。",
        "标志中间有斜杠。",
        "图案中加上了‘注意’的字样。",
        "The sign now bears a caption.",
        "The sign has another border.",
      ])
        expect(turn.conflicts(text), text).toBe(true);
      expect(turn.layout("标志", "标志下配有题词。", false)).toBeUndefined();
    },
  );
  it("allows a paraphrase, a question, and previously stated shape details", () => {
    const turn = designDiscussion(quote, prior)!;
    for (const line of [
      "这句警示语是提醒大家留意缝隙。",
      "要把这句话印在牌子上吗？",
      "没有说标志上写着什么。",
      "例子是“不要加上文字”。",
      "The warning means ‘Watch your step’.",
      "有一条线穿过黄色三角形。",
    ])
      expect(turn.conflicts(line), line).toBe(false);
  });
  it("keeps an unquoted shape description independent of examples", () => {
    const turn = designDiscussion(shape, [])!;
    expect(turn.choiceSummary(true)).toBe("A line passes through the yellow triangle.");
    expect(turn.conflicts("A diagonal line passes through the yellow triangle.")).toBe(true);
    expect(turn.conflicts(turn.choiceSummary(false)!)).toBe(false);
  });
  it("requires the adjacent analogy and a standalone example", () => {
    for (const message of [
      "Write " + quote + " on the sign.",
      "Do not write " + quote,
      "She said " + quote,
      "Should we write " + quote + "?",
    ])
      expect(designDiscussion(message, prior)?.symbolExample).not.toBe(true);
    for (const history of [
      [shape],
      [...prior, "Which words should go on the sign?"],
      [...prior, "Next comes an oval."],
    ])
      expect(designDiscussion(quote, history)?.symbolExample).not.toBe(true);
  });
});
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

it.each([4, 6])("checks public drafts against the owner and retains %i turns", async (count) => {
  for (const [message, tail, subject, description] of [
    [
      scope,
      [
        [link, "一排粉色方块连接外侧的蓝色方块。"],
        ["That way?", "向外多伸一格吗？"],
      ],
      "粉色方块",
      "每一侧都用一排粉色方块连接外侧的蓝色方块，向外多伸一格。",
    ],
    [
      quote,
      [
        [shape, "线穿过三角形。"],
        ["Hey!", "你好。"],
        [sign, "像警示标志。"],
        ["Yes.", "需要加字吗？"],
      ],
      "标志",
      "标志下配有题词。",
    ],
  ] as const) {
    const turns = [
      ["Let's sketch a mural.", "先讨论壁画。"],
      ["Near the park.", "靠近公园。"],
      ["The lower panel.", "下方画板。"],
      ["Try a pattern.", "好。"],
      ...tail,
    ].slice(-count);
    const context = positionContext(message, turns, "zh-CN");
    const expected = designDiscussion(
      message,
      turns.map((t) => t[0]!),
    )!.choiceSummary(false);
    const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context))!;
    const prompts: string[] = [];
    const complete = async (prompt: string) => {
      prompts.push(prompt);
      return JSON.stringify(
        prompts.length === 1
          ? { kind: "layout", subject, description }
          : { kind: "chat", reply: description },
      );
    };
    expect(JSON.parse(await follow(complete, complete))).toEqual({
      kind: "chat",
      reply: expected,
      memoryCandidates: [],
    });
    expect(prompts.length).toBeGreaterThan(0);
    const lines = prompts[0]!.split("\n");
    expect(lines.filter((s) => /^(?:主人|白百合) "/u.test(s))).toEqual(
      turns.flatMap(([owner, companion]) => [
        "主人 " + JSON.stringify(owner),
        "白百合 " + JSON.stringify(companion),
      ]),
    );
    for (const prompt of prompts)
      expect(prompt.split(JSON.stringify({ ownerMessage: message }))).toHaveLength(2);
    for (const prompt of prompts.slice(1)) {
      const row = prompt.split("\n").find((s) => s.startsWith("最近的对话 "))!;
      expect(JSON.parse(row.slice("最近的对话 ".length))).toEqual(context.dialogue!.recent);
    }
  }
});
