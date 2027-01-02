import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp, designModifier } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

const offset = "On the long edge six blocks behind the door.";
const detail = "One blue block outward.";
const view = "Towards me?";
const plan = [
  [offset, "方案里，沿长边在门后方数六格。"],
  [detail, "方案里，蓝色方块向外伸出一格。"],
];
const withView = [...plan, [view, "指朝您那边吗？"]];
const guide = "只确认方案中的位置比原先更靠近门";

it.each([
  ["From this angle the red block is to the left of the blue platform.", true],
  ["From that angle, the red block is to the left of the blue platform.", true],
  ["From the same angle the red block is to the left of the blue platform.", true],
  ["The red block is to the left of the blue platform.", false],
  ["From this angle the blue platform is to the left of the red block.", false],
  ["From this angle the red block is to the right of the blue platform.", false],
  ["From this angle it is not true that the red block is to the left of the blue platform.", false],
] as const)("checks the viewing angle and both landmarks in %s", (reply, expected) => {
  const view = designModifier(
    "Face this so that the red block is left of the blue platform.",
    "",
    true,
  )!;
  expect(view.keeps(reply)).toBe(expected);
});

it("retains an unnamed part of an outline without assigning it a shape or position", () => {
  const base = "That looks like a blue T";
  const turn = (tail: string) => designDiscussion(base + tail, ["Hello!"])!;
  const plain = turn(".");
  const plus = turn(" and something else.");
  const next = turn(", and then something else!");
  expect(plain.choiceSummary(true)).toMatch(/blue T\.$/u);
  expect(plus.choiceSummary(false)).toContain("还有一部分");
  expect(next.choiceSummary(true)).toContain("followed by something else");
  expect(next.notes.join(" ")).toContain("先后");
  for (const en of [false, true]) {
    for (const fact of [plain, plus, next])
      for (const draft of [plain, plus, next])
        expect(fact.conflicts(draft.choiceSummary(en)!)).toBe(draft !== fact);
  }
  expect(plus.conflicts("你说它像蓝色的 T，还有其他部分。")).toBe(false);
  expect(next.conflicts("You said it resembles a blue T and then something else.")).toBe(false);
  expect(next.conflicts("你说它像蓝色的 T，然后还有一部分没说是什么。")).toBe(false);
  expect(
    next.conflicts("You said it looks like a blue T, then something else you didn’t describe."),
  ).toBe(false);
  expect(
    plus.conflicts("You said it looks like a blue T and something else that wasn't specified."),
  ).toBe(false);
  for (const phrase of [
    "You said it looks like a blue T, followed by something else on the right.",
    "You said it looks like a blue T and nothing else.",
    "你说它像蓝色的 T，旁边还有一部分。",
    "你说它像蓝色的 T，接着还有一部分是台阶。",
    "我看到它像蓝色的 T，接着还有一部分。",
    "你说右边那部分是台阶，整体像蓝色的 T，接着还有一部分。",
    "It has a staircase on the right. You said it resembles a blue T and then something else.",
  ]) {
    expect(plus.conflicts(phrase), phrase).toBe(true);
    expect(next.conflicts(phrase), phrase).toBe(true);
  }
});

it.each(["en", "zh-CN"] as const)(
  "keeps the unknown part after rejected drafts in %s",
  async (language) => {
    const msg = "It looks like an orange R and then something else.";
    const partial = language === "en" ? "You said it resembles an orange R." : "你说它像橙色的 R。";
    const ctx = positionContext(msg, [["Hi!", "Hello!"]], language);
    const follow = buildLocalFollowUp(ctx, buildOwnerIntentTurn(ctx))!;
    const incomplete = async () =>
      JSON.stringify({ kind: "chat", reply: partial, topic: msg, basis: "owner" });
    const output = JSON.parse(await follow(incomplete, incomplete));
    expect(output).toStrictEqual({
      kind: "chat",
      memoryCandidates: [],
      reply: designDiscussion(msg, ["Hi!"])!.choiceSummary(language === "en"),
    });
    expect(output.reply).toMatch(
      language === "en" ? /orange R.+something else/u : /橙色.+R.+接着/u,
    );
  },
);

it.each(["en", "zh-CN"] as const)(
  "asks for a missing removal count instead of repeating the middle selection in %s",
  async (language) => {
    const msg = "Please remove the central blocks from the lower row of green blocks.";
    const previous = "The top row has seven green blocks.";
    const turn = designDiscussion(msg, [previous])!;
    const en = language === "en";
    const vague = en
      ? "Which green blocks should we remove from the middle of the bottom row?"
      : "底排中间要移除哪些绿色方块？";
    const ctx = positionContext(msg, [[previous, "OK."]], language);
    const follow = buildLocalFollowUp(ctx, buildOwnerIntentTurn(ctx))!;
    const draft = async () => JSON.stringify({ kind: "clarify", question: vague });
    const output = JSON.parse(await follow(draft, draft));
    const question = turn.choiceSummary(en)!;
    expect(question).toMatch(
      en
        ? /how many green blocks.+remove.+middle.+bottom row.*\?$/iu
        : /底排中间.+几个绿色方块？$/u,
    );
    expect(output.question ?? output.reply).toBe(question);
    expect(turn.asksMiddleSelection!(question)).toBe(true);
    expect(turn.conflicts(question)).toBe(false);
    expect(turn.asksMiddleSelection!(vague)).toBe(false);
  },
);

it("accepts prospective count questions only for the specified row, centre and colour", () => {
  const turn = designDiscussion("Delete the middle blocks in the upper row of blue.", [
    "Let's design a wall.",
  ])!;
  const accepts = (line: string) => turn.asksMiddleSelection!(line) && !turn.conflicts(line);
  expect(accepts("顶排中间需要删除多少蓝色方块？")).toBe(true);
  expect(accepts("How many blue blocks should I delete from the center of the top row?")).toBe(
    true,
  );
  for (const line of [
    "底排中间要删除几块蓝色方块？",
    "顶排中间要删除几块黄色方块？",
    "顶排要删除几块蓝色方块？",
    "顶排中间已经删除了多少蓝色方块？",
    "顶排中间要删除几个蓝色方块，三个吗？",
    "How many blue blocks did I remove from the middle of the top row?",
    "How many blue blocks should I remove from the middle of the top row, three?",
    "How many blue blocks should remain in the middle of the top row after I removed some?",
    "How many of the two blue blocks in the middle of the top row should I remove?",
  ])
    expect(accepts(line), line).toBe(false);
});

it("leaves the colour open when only the row was given", () => {
  const turn = designDiscussion("Remove the middle blocks of the bottom row.", [
    "Let's design a wall.",
  ])!;
  for (const line of [
    "底排中间要去掉几块？",
    "How many blocks should be removed from the middle of the bottom row?",
  ]) {
    expect(turn.asksMiddleSelection!(line), line).toBe(true);
    expect(turn.conflicts(line), line).toBe(false);
  }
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

for (const language of ["en", "zh-CN"] as const) {
  const en = language === "en";
  const rowQuestion = en
    ? "In the design, does a row of 3 blue blocks go between the yellow blocks?"
    : "方案里，3 个蓝色方块排成一排，位于黄色方块之间，对吗？";
  async function pointedRow(
    reply: string,
    firstReply = rowQuestion,
    prior = rowQuestion,
    pointer = "Like that?",
  ) {
    const input = positionContext(
      pointer,
      [["Please start by placing a row of 3 blue blocks between the yellow blocks.", prior]],
      language,
    );
    const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input))!;
    const first = async () => JSON.stringify({ kind: "chat", reply: firstReply });
    const repair = async () =>
      JSON.stringify({
        kind: "chat",
        topic: en
          ? "a row of three blue blocks between yellow blocks"
          : "主人要求在黄色方块之间摆一排三个蓝色方块",
        basis: "owner",
        reply,
      });
    let calls = 0;
    const next = () => {
      if (calls >= 2) throw new Error("Unexpected third draft for an explicit row");
      return calls++ === 0 ? first() : repair();
    };
    const result = JSON.parse(await follow(next, next));
    expect(result).toEqual({ kind: "chat", reply: expect.any(String), memoryCandidates: [] });
    return result.reply as string;
  }

  it("distinguishes a pointed row from a paraphrase of the plan in " + language, async () => {
    const line = await pointedRow(
      en
        ? "The plan has three blue blocks in a row between the yellow blocks."
        : "方案中有三个蓝色方块排成一排，位于黄色方块之间",
    );
    expect(line).toMatch(en ? /can't see|cannot see/iu : /看不到|看不见/u);
    expect(line).toMatch(
      en
        ? /check.*row of (?:three|3) blue blocks between the yellow blocks/iu
        : /核对黄色方块之间.*[三3]\s*个蓝色方块排成一排/u,
    );
  });

  it("rejects a false sight claim about a pointed row in " + language, async () => {
    const claim = en
      ? "I can see three blue blocks in a row between the yellow blocks."
      : "我看到三个蓝色方块排成一排，位于黄色方块之间。";
    const line = await pointedRow(claim, claim);
    expect(line).toMatch(en ? /can't see|cannot see/iu : /看不到|看不见/u);
    expect(line).not.toMatch(/I can see|我看到/u);
  });

  it("retains a grounded pointed row check in " + language, async () => {
    const valid = en
      ? "I can't see your placement. Check for a row of three blue blocks between the yellow blocks."
      : "我看不见你指的地方。请检查三个蓝色方块是否排成一排，位于黄色方块之间。";
    expect(await pointedRow(valid)).toBe(valid);
  });

  // Only supply bad drafts. No answer, action or state is injected by the stub.
  async function publicLine(message: string, turns: string[][], stale: string) {
    const input = positionContext(message, turns, language);
    const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
    if (!follow) throw new Error("Expected a design follow-up");
    const draft = async () => JSON.stringify({ kind: "clarify", question: stale });
    const result = JSON.parse(await follow(draft, draft));
    expect(["chat", "clarify"]).toContain(result.kind);
    expect(result.memoryCandidates ?? []).toEqual([]);
    expect(result).not.toHaveProperty("task");
    expect(result).not.toHaveProperty("actions");
    const line: string = result.kind === "clarify" ? result.question : result.reply;
    expect(line).toMatch(/\S/u);
    expect(line).not.toMatch(
      /I (?:can see|saw|measured|placed|built)|already placed|我看见|我看到|量过|实测|已经放|放好了|建好了/iu,
    );
    return line;
  }

  it("checks the same row after a reworded question in " + language, async () => {
    const restatement = en
      ? "The plan has three blue blocks in a row between the yellow blocks."
      : "方案中有三个蓝色方块排成一排，位于黄色方块之间";
    for (const prior of [
      rowQuestion.replace(/[?？]$/u, en ? " ？" : "?"),
      en
        ? "Should a row of three blue blocks go between yellow blocks?"
        : "三个蓝色方块摆成一排，在黄色方块中间吗？",
    ]) {
      const line = await pointedRow(restatement, restatement, prior);
      expect(line).toMatch(en ? /can't see|cannot see/iu : /看不到|看不见/u);
      expect(line).toMatch(
        en ? /check.*blue blocks between the yellow blocks/iu : /核对黄色方块之间.*蓝色方块/u,
      );
    }
    const wide = await pointedRow(restatement, restatement, rowQuestion, "Like this？");
    expect(wide).toMatch(en ? /can't see|cannot see/iu : /看不到|看不见/u);
  });

  it("does not bind a changed or unrelated question to the row in " + language, async () => {
    for (const prior of [
      rowQuestion.replace("3", "4"),
      rowQuestion.replace(/[?？]$/u, "."),
      en
        ? "Should a row of three yellow blocks go between blue blocks?"
        : "三个黄色方块摆成一排，在蓝色方块中间吗？",
      en
        ? "Should we remove a row of three blue blocks between yellow blocks?"
        : "要移除黄色方块之间的一排三个蓝色方块吗？",
    ]) {
      const line = await publicLine(
        "Like that?",
        [["Please start by placing a row of 3 blue blocks between the yellow blocks.", prior]],
        prior,
      );
      expect(line).not.toMatch(en ? /check for a row of 3 blue blocks/iu : /请核对黄色方块之间/u);
    }
  });

  const model = [
    ["The toy looks like a tower.", en ? "Which part?" : "哪一部分？"],
    ["How much room?", en ? "Which part of the tower?" : "你指塔的哪一部分？"],
  ];

  it("keeps an ordered size when the part is unresolved in " + language, async () => {
    const line = await publicLine(
      "7x5",
      model,
      en ? "Which block should I inspect?" : "要检查哪个方块？",
    );
    expect(line).toMatch(/7\s*(?:x|×|by)\s*5/iu);
    expect(line).toMatch(en ? /which part|what part|whole|entire/iu : /哪.*部分|整座|整体|全部/u);
    expect(line).toMatch(/[?？]$/u);
    expect(line).not.toMatch(/inspect|reference block|检查|参照物/iu);
  });

  it("does not transfer a tower question to a new toy in " + language, async () => {
    const line = await publicLine(
      "The toy boat is 8x3.",
      model,
      en ? "Which part of the tower is 8x3?" : "塔的哪部分是8×3？",
    );
    expect(line).not.toMatch(/tower|塔/iu);
    expect(line).toMatch(/8\s*(?:x|×|by)\s*3/iu);
  });

  const oldPlan = [
    [
      "Put a row of three green blocks between the yellow blocks.",
      en ? "Between the yellow blocks?" : "在黄色方块之间吗？",
    ],
    ["Is that right?", en ? "In the gap between them." : "在它们之间的空隙里。"],
  ];
  it("preserves a grounded size question after a topic change in " + language, async () => {
    const draft = en ? "Is 8 by 3 the size of the whole toy boat?" : "8×3 是整艘小船的尺寸吗？";
    const line = await publicLine("The toy boat is 8x3.", model, draft);
    expect(line).toBe(draft);
  });

  it("retains a valid size question labeled as chat on the first pass in " + language, async () => {
    const message = en ? "Which part is 7x5?" : "你说的哪部分是 7×5 呢？";
    const input = positionContext("7x5", model, language);
    const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input))!;
    let calls = 0;
    const complete = async () => {
      calls++;
      return JSON.stringify({ kind: "chat", reply: message });
    };
    const result = JSON.parse(await follow(complete, complete));
    expect(result).toStrictEqual({ kind: "clarify", question: message });
    expect(calls).toBe(1);
  });

  it("compares both complete dimensions in " + language, async () => {
    const line = await publicLine(
      "7x5",
      model,
      en ? "Is 17×50 the size of the whole design?" : "17×50 是整体的尺寸吗？",
    );
    expect(line.match(/\d+/gu)).toEqual(["7", "5"]);
  });

  it("does not return to blocks after a new location question in " + language, async () => {
    const route = [...oldPlan, ["Where should we meet?", en ? "By the lake?" : "在湖边吗？"]];
    const line = await publicLine(
      "No, not there.",
      route,
      en ? "Should we meet by the path?" : "我们在小路旁见面吗？",
    );
    expect(line).not.toMatch(/blocks?|方块/iu);
  });

  const change = "No! At the opposite end put three green blocks.";
  const oldQuestion = en
    ? "Should three green blocks stay between the yellow blocks?"
    : "三个绿色方块还要留在黄色方块之间吗？";

  function checkObject(line: string) {
    expect(line).toMatch(en ? /(?:three|3) green blocks/iu : /[三3]\s*[个块]?\s*绿(?:色)?方块/u);
    expect(line).not.toMatch(/yellow|between|in a row|黄色|之间|一排/iu);
  }

  it("replaces a rejected landmark without adding a copy in " + language, async () => {
    const line = await publicLine(change, oldPlan, oldQuestion);
    checkObject(line);
    expect(line).toMatch(en ? /(?:other|opposite) end/iu : /另一端|另一头|另一个端/u);
    expect(line).not.toMatch(/also|repeat|as well|both ends|也放|也摆|再放|重复|两端/u);
  });

  it("carries only the corrected object to a subsequent repeat in " + language, async () => {
    const line = await publicLine(
      "Please repeat it on the opposite far side.",
      [...oldPlan, [change, en ? "OK." : "好的。"]],
      oldQuestion,
    );
    checkObject(line);
    expect(line).toMatch(en ? /opposite far side/iu : /另一远端|另一远侧|另一远边/u);
  });

  it("does not infer a destination from rejection alone in " + language, async () => {
    const line = await publicLine(
      "No, not there.",
      oldPlan,
      en ? "Should the blocks go on the opposite end?" : "方块要放在另一端吗？",
    );
    expect(line).not.toMatch(/(?:opposite|other) end|另一端|另一头/iu);
  });
}

async function checkPosition(
  ownerMessage: string,
  turns: readonly (readonly string[])[],
  draft:
    | { question: string }
    | { reply: string }
    | { subject: string; description: string; links?: unknown },
  revisions: unknown[] = [],
) {
  const context = positionContext(ownerMessage, turns, "reply" in draft ? "en" : "zh-CN");
  const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
  if (!follow) throw new Error("Expected a local follow-up");
  const prompts: string[] = [];
  const complete = async (prompt: string) => {
    prompts.push(prompt);
    if (prompts.length > 1) return JSON.stringify(revisions[prompts.length - 2] ?? {});
    if ("subject" in draft) return JSON.stringify({ kind: "layout", ...draft });
    return JSON.stringify({ kind: "reply" in draft ? "chat" : "clarify", ...draft });
  };
  const result = JSON.parse(await follow(complete, complete));
  expect(prompts.length).toBeGreaterThan(0);
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return { result, prompts };
}

const postPlan = [
  ["Please select either long end for a post.", "设计中，我选一条长边作为柱子的起点。"],
  ["Extend five blocks up.", "设计中，柱子向上延伸五格。"],
  ["1 post outwards!", "柱子朝向外侧。"],
];
const coverageQuery = "Entire long end?";
const approval = "Nope, it is fine!";

const uncertainEdit = [
  ["One blue block outward.", "蓝色块向外。"],
  ["Nearer to the tower.", "要更靠近塔吗？"],
  ["One more nearer to the tower.", "是再加一个蓝色方块，更靠近塔一些吗？"],
];
const mirror = "The same on the opposite side?";

it.each([
  "是再加一个蓝色方块，更靠近塔一些吗？",
  "把原来的方块移近一格吗？",
  "要再加一个蓝色方块，还是把原块挪近一格？",
])("advises on symmetry after an unresolved edit question %s", async (prior) => {
  const turns = [...uncertainEdit.slice(0, 2), [uncertainEdit[2]![0]!, prior]];
  const { result } = await checkPosition(mirror, turns, { question: "另一侧也这样处理吗？" });
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/另一侧.*建议.*对称。.*蓝色方块.*还是.*原块.*一格/u);
});

it("answers a symmetry question without deciding which edit to make", async () => {
  const { result } = await checkPosition(mirror, uncertainEdit, {
    reply: "Should the other side be the same?",
  });
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/other side.*balance.*one blue block or moving the original/u);
});

it.each([
  ["Nearer to the bridge.", "One more nearer to the tower.", "再加一个蓝色方块吗？"],
  ["Nearer to the tower.", "Move it closer.", "再加一个蓝色方块吗？"],
  ["Nearer to the tower.", "One more nearer to the tower.", "你想钓鱼吗？"],
])(
  "does not manufacture a design choice across a change of focus %s %s %s",
  async (focus, change, prior) => {
    const turns = [uncertainEdit[0]!, [focus, "是这个位置吗？"], [change, prior]];
    const { result } = await checkPosition(mirror, turns, { question: "另一侧也这样处理吗？" });
    expect(result.question ?? result.reply).not.toContain("把原块挪近一格");
  },
);

it("keeps both owner choices when a layout draft is revised into a direction question", async () => {
  const turns = [
    uncertainEdit[0]!,
    ["Toward me?", "朝您这边吗？"],
    uncertainEdit[1]!,
    ["Yes, toward you.", "蓝色方块是朝您这边还是朝我这边？"],
  ];
  const { result } = await checkPosition(
    uncertainEdit[2]![0]!,
    turns,
    {
      subject: "蓝色方块",
      description: "设计里，从短边上刚才提过的位置向外延伸 1 个蓝色方块，更靠近塔。",
    },
    [
      {
        kind: "clarify",
        basis: "owner",
        topic: "向塔再加一个蓝色方块。",
        reply: "方案里的蓝色方块是朝您这边延伸吗？",
      },
    ],
  );
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/加.*蓝色方块.*还是.*原块.*一格/u);
});

it("keeps an edit open after a direction question and through a mirror request", async () => {
  const turns = [
    uncertainEdit[0]!,
    ["Toward me?", "朝您这边吗？"],
    uncertainEdit[1]!,
    ["Yes, toward you.", "蓝色方块是朝您这边还是朝我这边？"],
  ];
  const change = uncertainEdit[2]![0]!;
  const direction = "蓝色方块是朝您这边延伸吗？";
  const { result } = await checkPosition(change, turns, { question: direction });
  expect(result.question).toMatch(/加.*蓝色方块.*还是.*原块.*一格/u);
  for (const prior of [direction, result.question]) {
    const follow = await checkPosition(mirror, [...turns, [change, prior]], {
      question: "另一侧也放一个蓝色方块吗？",
    });
    expect(follow.result.question).toMatch(/另一侧.*建议.*对称。.*蓝色方块.*还是.*原块.*一格/u);
  }
});

it.each(["红色方块朝我吗？", "红色方块朝我移动吗？", "再加红色方块吗？"])(
  "does not carry a question about another colour into a mirror edit %s",
  async (prior) => {
    const turns = [...uncertainEdit.slice(0, 2), [uncertainEdit[2]![0]!, prior]];
    const { result } = await checkPosition(mirror, turns, { question: "另一侧也这样处理吗？" });
    expect(result.question ?? result.reply).not.toContain("把原块挪近一格");
  },
);

it("keeps the landmark in complete edit questions which omit the known colour", async () => {
  const change = uncertainEdit[2]![0]!;
  const turns = uncertainEdit.slice(0, 2);
  const question = "是再加一个方块，还是把原块向塔挪近一格？";
  const first = await checkPosition(change, turns, { question });
  expect(first.result.question).toBe(question);
  const next = await checkPosition(mirror, [...turns, [change, "把原来的方块移近一格吗？"]], {
    question: "另一侧" + question,
  });
  expect(next.result.question).toBe("另一侧" + question);
});

it.each([
  "要再加蓝色方块，还是不移动原块？",
  "要再加红色方块，还是移动原块？",
  "是再加一个蓝色方块，还是把原块向桥挪近一格？",
  "Do you mean adding a blue block or moving the original closer to the bridge?",
])("replaces a misleading edit choice %s", async (question) => {
  const { result } = await checkPosition(uncertainEdit[2]![0]!, uncertainEdit.slice(0, 2), {
    question,
  });
  expect(result.question).not.toBe(question);
  expect(result.question).toMatch(/加.*蓝色方块.*还是.*原块.*一格/u);
});

const upright = [
  ["Place a pink block by the orange wall.", "粉色方块在橙色墙旁。"],
  ["Add two more pink blocks on top of it.", "两个粉色方块在原有方块上方吗？"],
];

it("does not complete missing or conflicting floor instructions from history", () => {
  const head = "On the floor, five more red blocks ";
  const tail = "to the right of the bottom block, forming a 'P'.";
  for (const text of [
    head + "to the left or " + tail,
    head + "to my left, forming a 'P'.",
    head + "to the right, forming a 'P'.",
    head + "to the left of the bottom block.",
    head + tail + " Actually, two more blue blocks.",
    "Do not put " + head + tail,
    head + tail.replace("bottom", "top"),
    head + tail.replace("'P'", "'P' or 'D'"),
  ]) {
    expect(designDiscussion(text, [head + tail])?.floorQuestion, text).toBeUndefined();
  }
});

it("uses the owner's letter case and direction when asking in English", async () => {
  const message =
    "On the floor, five more red blocks going to the left of the bottom block, so it looks like a 'b'.";
  const { result } = await checkPosition(
    message,
    upright,
    {
      reply: "The pink blocks are next to the orange wall.",
    },
    [{}, { question: "Is it on the right?" }],
  );
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/add 5 red blocks.*ground.*left of the bottom block.*'b'/u);
});

it.each([
  [
    "On the floor, two more pink blocks extending to the left of the bottom block, forming a 'T'.",
    "左",
    "T",
  ],
  [
    "On the ground, four more pink blocks going to the right of the bottom block, so it looks like a 'J'",
    "右",
    "J",
  ],
])(
  "recovers only the stated ground-level addition after bad citations %s",
  async (message, side, glyph) => {
    const { result, prompts } = await checkPosition(
      message,
      upright,
      {
        subject: "pink blocks",
        description: "粉色方块在所指物体的旁边。",
        links: { subject: [["pink blocks"], ["粉色方块"]] },
      },
      [
        { topic: "上方", basis: "plan", kind: "chat", reply: "粉色方块仍在墙上方。" },
        { question: "粉色方块在橙色墙旁吗？" },
      ],
    );
    expect(prompts).toHaveLength(3);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(/地面|贴地|地板/u);
    expect(result.question).toContain("底部方块");
    expect(result.question).toContain(side);
    expect(result.question).toContain(glyph);
    expect(result.question).toMatch(
      side === "左" ? /(?:2|两|二)\s*个粉色方块/u : /(?:4|四)\s*个粉色方块/u,
    );
    expect(result.question).not.toMatch(/橙色|上方|完成|已经|我会|检查/u);
  },
);

it.each([
  ["蓝色方块在地面，看起来像一个字母。", true],
  ["我看到蓝色方块在地面，看起来像一个字母。", false],
] as const)("checks the owner's floor design after discarding %s", async (description, recover) => {
  const message =
    "On the floor, six more blue blocks to the left of the bottom block, forming a 'V'.";
  const { result, prompts } = await checkPosition(
    message,
    upright,
    {
      subject: "six more blue blocks",
      description,
      links: { subject: [["blue blocks"], ["蓝色方块"]] },
    },
    [
      { topic: "墙", basis: "plan", kind: "chat", reply: "粉色方块在墙上方。" },
      { question: "蓝色方块在墙的右边吗？" },
    ],
  );
  expect(prompts).toHaveLength(3);
  const text = result.question ?? result.reply;
  expect(text).not.toMatch(/我看到|看起来|粉色|墙|右边|上方|已经|我会/u);
  if (recover) {
    expect(result.kind).toBe("clarify");
    expect(text).toMatch(/地面.*底部方块.*左侧.*(?:6|六)\s*个蓝色方块.*V/u);
  } else {
    expect(text).not.toMatch(/再加|底部方块/u);
  }
});

it("answers coverage and keeps the plan without projecting or placing a post", async () => {
  const history = [...postPlan, [coverageQuery, "长边上有一个柱子朝外，覆盖范围还没定。"]];
  for (const draft of ["好的，保持原方案。", "我会向外放五格。", "柱子占满整条长边。"]) {
    const context = positionContext(approval, history, "zh-CN");
    const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context))!;
    const complete = async () => JSON.stringify({ kind: "chat", reply: draft });
    const result = JSON.parse(await follow(complete, complete));
    expect(result).toEqual({
      kind: "chat",
      reply: "好，柱子不占满整条长边，就维持当前方案。",
      memoryCandidates: [],
    });
  }
});

it("keeps both meanings in English when the model only acknowledges the plan", async () => {
  const prior = "One post faces outward on the long edge. Its width isn't specified.";
  const { result } = await checkPosition(approval, [...postPlan, [coverageQuery, prior]], {
    reply: "Sounds good.",
  });
  expect(result.kind).toBe("chat");
  expect(result.reply).toBe(
    "The post doesn't span the whole long edge. Let's keep the current plan.",
  );
});

it.each([
  "Do you mean its height?",
  "Should it extend by a block?",
  "One post faces outward on the short edge. Its width isn't specified.",
  "One post faces outward on the long edge. Its width isn't specified. Is it tall?",
])("keeps a neutral acknowledgement after a competing reference %s", async (prior) => {
  const { result } = await checkPosition(approval, [...postPlan, [coverageQuery, prior]], {
    reply: "Sounds good.",
  });
  expect(result.reply).toBe("Sounds good.");
});

it("repeats the evidence format after a second error without accepting an invalid link", async () => {
  const previous = [
    ["The red block is on the left side of the blue tower", "你是指红色方块在蓝色塔的左侧吗？"],
  ];
  const reply = "方案里，红色方块在蓝色塔的右侧。";
  const links = {
    subject: ["red block", "红色方块"],
    relation: ["right", "右侧"],
    anchor: ["blue tower", "蓝色塔"],
    quantity: null,
    changed: "relation",
  };
  const first = {
    subject: "红色方块",
    description: reply,
    links: [
      {
        subject: ["红色方块"],
        anchor: ["蓝色塔"],
        relation: ["右侧"],
        quantity: null,
        changed: "none",
      },
    ],
  };
  const good = { kind: "chat", basis: "plan", topic: "方块位置", reply, links };
  const second = { ...good, links: { ...links, relation: ["on the right", "位于右侧"] } };
  const verify = (last: unknown) =>
    checkPosition("Oops, I meant right", previous, first, [second, last]);
  const { result, prompts } = await verify(good);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toContain(previous[0]![1]!);
  expect(prompts[2]).toContain(reply);
  expect(prompts[2]).toContain("单独更正左右方向只摘最短方位词");
  expect(prompts[2]).toContain("没有逐字引用最新消息");
  expect(prompts[2]).toContain('"links":{"subject":["原文","译文"]');
  expect(prompts[2]).toContain("reply 和各词对右侧必须用设置语言");
  expect(result).toEqual({ kind: "chat", reply, memoryCandidates: [] });
  for (const invalid of [
    second,
    { ...good, links: [links] },
    { ...good, links: { ...links, changed: "none" } },
    { ...good, links: { ...links, anchor: ["purple tower", "蓝色塔"] } },
    { ...good, kind: "start_task" },
  ]) {
    expect((await verify(invalid)).result.reply).toContain("没能把这次更正");
  }
});

it("keeps a prior distance out of the final correction and names the reply language", async () => {
  const turns = [
    ["Two blocks from the wall", "离墙两格。"],
    ["The blue block is on the left side of the red tower", "蓝色方块在红色塔的左侧吗？"],
  ];
  const reply = "方案里，蓝色方块在红色塔的右侧。";
  const links = {
    subject: ["blue block", "蓝色方块"],
    relation: ["right", "右侧"],
    anchor: ["red tower", "红色塔"],
    changed: "relation",
  };
  const revision = (quantity: unknown) => ({
    kind: "chat",
    basis: "plan",
    topic: "方块位置",
    reply,
    links: { ...links, quantity },
  });
  const verify = (quantity: unknown) =>
    checkPosition(
      "Oops, I meant right",
      turns,
      { subject: "蓝色方块", description: reply, links: [] },
      [revision(["Two blocks", "两格"]), revision(quantity)],
    );
  const { prompts, result } = await verify(null);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toContain('"quantity":null');
  expect(prompts[2]).toContain("reply 和各词对右侧必须用设置语言简体中文");
  expect(result).toEqual({ kind: "chat", reply, memoryCandidates: [] });
  const invalid = await verify([null, null]);
  expect(invalid.prompts).toHaveLength(3);
  expect(invalid.result.reply).toContain("没能把这次更正");
});

it("repairs facing alone for a counted layout increment", async () => {
  const { prompts, result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description: "方案里，一个蓝色方块朝外。",
  });
  expect(prompts[0]).toContain("区分伸出与方块自身的朝向");
  expect(result.kind).toBe("chat");
  expect(result.reply).toContain("长边");
  expect(result.reply).toContain("蓝色方块");
  expect(result.reply).toContain("向外延伸");
  expect(result.reply).not.toContain("六格");
});

it("uses the same increment evidence for English speech", async () => {
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    reply: "One blue block faces outward.",
  });
  expect(result.kind).toBe("chat");
  expect(result.reply).toContain("extends outward");
  expect(result.reply).toContain("blue block");
});

it("preserves an explicit projection", async () => {
  const description = "方案里，从该位置向外伸出一个蓝色方块。";
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description,
  });
  expect(result.reply).toBe(description);
});

it("does not infer a projection from unrelated words in another clause", async () => {
  const { result } = await checkPosition(detail, plan.slice(0, 1), {
    subject: "蓝色方块",
    description: "放心，方案里一个蓝色方块朝外。",
  });
  expect(result.reply).toContain("向外延伸");
});

it("does not infer a projection from a separate facing instruction", async () => {
  const { prompts } = await checkPosition("The door faces outward.", plan.slice(0, 1), {
    reply: "The door faces outward.",
  });
  expect(prompts.join("")).not.toContain("区分伸出与方块自身的朝向");
});

it.each([
  "还是在门后方六格吗？",
  "要更靠近门三格吗？",
  "要更接近柱子吗？",
  "需要离门远一点吗？",
  "更靠近门并朝我这边吗？",
])("removes unsupported position details from %s", async (question) => {
  const { prompts, result } = await checkPosition("Closer to the door!", withView, { question });
  expect(prompts[0]).toContain(guide);
  expect(result).toMatchObject({ kind: "chat", reply: "方案里，位置要更靠近门。" });
});

it("keeps a question that only confirms the comparison", async () => {
  const question = "位置要更靠近门一点吗？";
  const { result } = await checkPosition("Nearer to the door.", withView, { question });
  expect(result.question ?? result.reply).toBe(question);
});

it("preserves the landmark without an intervening viewpoint question", async () => {
  const { result } = await checkPosition("Nearer to the door.", plan, {
    reply: "The position should be closer to you.",
  });
  expect(result.reply).toBe("In the design, the position should be closer to the door.");
});

it.each([
  "Not nearer to the door",
  "Closer to the door?",
  "Closer to the pillar",
  "Closer to the door or the tower",
  "Three blocks closer to the door",
  "One more closer to the door",
])("skips the bare comparison rule for %s", async (message) => {
  const { prompts } = await checkPosition(message, withView, { question: "能说明参照物吗？" });
  expect(prompts.join("")).not.toContain("只确认方案中的位置比原先更靠近");
});

it("requires an uninterrupted exchange and an owner-supplied landmark", async () => {
  for (const turns of [
    [[offset.replace("door", "pillar"), "沿长边从门往后数六格。"], ...withView.slice(1)],
    [...withView, ["Now the roof", "下一项是屋顶。"]],
  ]) {
    const { prompts } = await checkPosition("Closer to the door.", turns, {
      question: "您想调整哪一处？",
    });
    expect(prompts.join("")).not.toContain(guide);
  }
});

it.each([
  ["It reminds me of a sail.", "Your sail idea would work with a sloped outline."],
  ["The roof looks like a wave.", "Your wave comparison suggests a curved roof."],
])(
  "attributes a visual impression to its speaker on the first turn: %s",
  async (message, reply) => {
    const { prompts } = await checkPosition(message, [], { reply });
    expect(prompts[0]).toContain("对方的印象");
    expect(prompts[0]).toContain("没有现场画面");
    expect(prompts[0]).toContain(JSON.stringify({ ownerMessage: message }));
  },
);

const proposalTurns = [
  ["Please give me directions from my perspective.", "我会按你的视角描述。"],
  ["Place a green block on the top row.", "你指的是最上面一排吗？"],
  ["Add a yellow block behind it.", "黄色方块要放在绿色方块后面吗？"],
];

it("asks whether a reported block occupies the proposed cell without assuming a collision", async () => {
  const { result } = await checkPosition(
    "There is already a purple block behind the green block.",
    proposalTurns,
    { question: "按你的视角，紫色方块在绿色方块后面吗？" },
  );
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/紫色?方块/u);
  expect(result.question).toMatch(/绿色?方块后[方面]/u);
  expect(result.question).toMatch(/黄色?方块/u);
  expect(result.question).toMatch(/那一格|同一格|这个位置/u);
  expect(result.question).toMatch(/？$/u);
  expect(result.question).not.toMatch(/拆|挖|破坏|替换|我看见/u);
});

it("checks the proposed cell from the owner's viewpoint in English", async () => {
  const { result } = await checkPosition(
    "There is already a pink block in front of the white block.",
    [
      ["Use my point of view for directions.", "I will use your point of view."],
      ["Place a white block here.", "Do you mean the white block?"],
      ["Put one black block in front of that.", "In front of the white block?"],
    ],
    { reply: "From your perspective, the pink block is in front of the white block." },
  );
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/pink block in front of the white block/iu);
  expect(result.question).toMatch(/black block/iu);
  expect(result.question).toMatch(/your (perspective|viewpoint|point of view)/iu);
  expect(result.question).toMatch(/same (spot|cell|space)|where|intended spot/iu);
  expect(result.question).toMatch(/\?$/u);
});

it.each([
  ["There is already a purple block in front of the green block.", proposalTurns],
  ["There is already a purple block behind the white block.", proposalTurns],
  ["There is already a yellow block behind the green block.", proposalTurns],
  ["There is a purple block behind the green block.", proposalTurns],
  ["There is already a purple block behind the green block.", proposalTurns.slice(1)],
  [
    "There is already a purple block behind the green block.",
    [...proposalTurns, ["Next let's discuss the wall.", "接下来讨论墙。"]],
  ],
] as const)(
  "does not infer an occupied cell from unrelated details (%#)",
  async (report, turns) => {
    const { result } = await checkPosition(report, turns, {
      question: "能再确认一下位置吗？",
    });
    expect(["chat", "clarify"]).toContain(result.kind);
    expect(result.question ?? result.reply).not.toMatch(/那一格|同一格|这个位置/u);
  },
);

it("does not give an ordinary player the owner's proposal context", () => {
  const context = positionContext(
    "There is already a purple block behind the green block.",
    proposalTurns,
    "zh-CN",
  );
  const other: OwnerIntentContext = {
    ...context,
    dialogue: { ...context.dialogue!, speaker: "other" },
  };
  expect(buildLocalFollowUp(other, buildOwnerIntentTurn(other))).toBeUndefined();
});

it("does not transfer an occupancy report to a numbered reference in English", async () => {
  const { result } = await checkPosition(
    "There is already a purple block behind the second green block.",
    proposalTurns,
    { reply: "From your perspective, the purple block is behind the second green block." },
  );
  expect(["clarify", "chat"]).toContain(result.kind);
  expect(result.question ?? result.reply).not.toMatch(/yellow|same (spot|cell|space)/iu);
});

it("keeps a subsequent direction correction open between the plan and the report", async () => {
  const report = "There is already a purple block behind the green block.";
  const { result: first } = await checkPosition(report, proposalTurns, {
    question: "按你的视角，紫色方块在绿色方块后面吗？",
  });
  expect(first.kind).toBe("clarify");
  expect(first.question).toEqual(expect.any(String));
  const { result } = await checkPosition(
    "Sorry, I meant in front.",
    [...proposalTurns, [report, first.question]],
    { question: "要改到前面吗？" },
  );
  expect(result.kind).toBe("clarify");
  expect(result.question).toMatch(/前面/u);
  expect(result.question).toMatch(/方案.*还是.*描述/u);
});

const sideHistory = [
  ["The rings are 3x3", "方案里，环的尺寸是3x3。"],
  ["One yellow block away from the edge", "方案里，黄色方块离边缘一格。"],
];
const sideTurn = [
  "Please look at it so the yellow block is on the right side of the red base",
  "黄色方块在红色底座的右侧吗？",
];
const sideEdit = "Sorry, I meant the left side";
const sideLink = {
  subject: ["黄色方块"],
  relation: ["在...的左侧"],
  anchor: ["红色底座"],
  quantity: ["1"],
  changed: "none",
};
const sideDraft = {
  subject: "黄色方块",
  description: "方案里，黄色方块在红色底座的左侧。",
  links: [sideLink],
};

it.each([3, 6, 7])(
  "keeps both speakers when restating a design after a brief confirmation (%i turns)",
  async (count) => {
    const turns = [
      ["Let's plan a small arch.", "我们来设计拱门。"],
      ["Use a green base.", "底座用绿色方块。"],
      ["Start near the door.", "从门口附近开始。"],
      ["The arch has two posts.", "拱门有两根柱子。"],
      ["The posts are blue.", "柱子用蓝色方块。"],
      ["The first post is three blocks tall.", "第一根柱子高三格。"],
      ["From the ground at the side.", "方案里，从侧边地面叠三块蓝色方块，对吗？"],
    ].slice(-count);
    const input = positionContext("Yes", turns, "zh-CN");
    const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
    if (!follow) throw new Error("Expected a design follow-up");
    const prompts: string[] = [];
    const complete = async (prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) return JSON.stringify({ kind: "review", reply: "草稿" });
      return JSON.stringify({ reply: "我马上动手搭好柱子。" });
    };
    const result = JSON.parse(await follow(complete, complete));
    expect(prompts).toHaveLength(2);
    const restatement = prompts[1]!.split("\n").find((line) => line.startsWith('{"recent":'));
    expect(JSON.parse(restatement!)).toEqual({
      recent: input.dialogue!.recent!.slice(-12),
      ownerMessage: input.ownerMessage,
    });
    expect(result).not.toHaveProperty("task");
    expect(result.reply).not.toBe("我马上动手搭好柱子。");
  },
);

it.each([4, 6])("preserves both speakers across design repairs for %i turns", async (count) => {
  const turns = [
    ["Let's discuss a sketch.", "只讨论图纸。"],
    ["Start by the gate.", "从门口开始。"],
    ["A post by the corner.", "拐角有根柱子。"],
    ["A mark on the post.", "柱子上有标记。"],
    ...sideHistory,
    sideTurn,
  ].slice(-count);
  const history = positionContext(sideEdit, turns, "zh-CN").dialogue!.recent;
  const { prompts, result } = await checkPosition(sideEdit, turns, {
    ...sideDraft,
    links: [{ ...sideLink, quantity: ["2"] }],
  });
  expect(prompts).toHaveLength(3);
  for (const prompt of prompts.slice(1)) {
    const rows = prompt.split("\n").filter((line) => line.startsWith("最近的对话 "));
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.slice("最近的对话 ".length))).toEqual(history);
    expect(prompt).toContain(JSON.stringify({ ownerMessage: sideEdit }));
  }
  expect(result.reply).not.toBe(sideDraft.description);
});

it("checks single-language layout hints against an independent edit by the owner", async () => {
  const source = {
    subject: ["yellow block"],
    relation: ["on the left side of the red base"],
    anchor: ["red base"],
    quantity: ["one"],
    changed: "none",
  };
  const verify = (row = source, previous = sideTurn, edit = sideEdit, draft = sideDraft) =>
    checkPosition(edit, [...sideHistory, previous], { ...draft, links: [row] });
  const { prompts, result } = await verify();
  expect(result).toEqual({ kind: "chat", reply: sideDraft.description, memoryCandidates: [] });
  expect(prompts).toHaveLength(1);
  const reverse = await checkPosition(
    "I meant the right side.",
    [
      ...sideHistory,
      ["The blue block is on the left side of the yellow base.", "蓝色方块在黄色底座左侧吗？"],
    ],
    {
      subject: "蓝色方块",
      description: "方案里，蓝色方块在黄色底座的右侧。",
      links: [
        {
          ...source,
          subject: ["blue block"],
          anchor: ["yellow base"],
          relation: ["on the right side of the yellow base"],
        },
      ],
    },
  );
  expect(reverse.prompts).toHaveLength(1);
  expect(reverse.result.reply).toBe("方案里，蓝色方块在黄色底座的右侧。");
  for (const row of [
    { ...source, subject: ["red base"] },
    { ...source, anchor: ["blue base"] },
    { ...source, relation: ["on the right side of the red base"] },
    { ...source, relation: ["on the left side of the blue base"] },
    { ...source, quantity: ["two"] },
    { ...source, changed: "subject" },
  ]) {
    expect((await verify(row)).result.reply).not.toBe(sideDraft.description);
  }
  for (const previous of [
    ["Okay", sideTurn[0]!],
    ["Two yellow blocks are on the right side of the red base", sideTurn[1]!],
    ["The yellow block is one block to the right side of the red base", sideTurn[1]!],
  ]) {
    expect((await verify(source, previous)).result.reply).not.toBe(sideDraft.description);
  }
  for (const edit of ["I left the base.", "Oops, I meant left or right", "I meant left?"]) {
    expect((await verify(source, sideTurn, edit)).result.reply).not.toBe(sideDraft.description);
  }
  const swapped = { ...sideDraft, description: "方案里，红色底座在黄色方块的左侧。" };
  expect((await verify(source, sideTurn, sideEdit, swapped)).result.reply).not.toBe(
    swapped.description,
  );
});

it("grounds a single translated side edit in the adjacent nouns and the new direction", async () => {
  const { result, prompts } = await checkPosition(sideEdit, [...sideHistory, sideTurn], sideDraft);
  expect(result).toEqual({ kind: "chat", reply: sideDraft.description, memoryCandidates: [] });
  expect(prompts).toHaveLength(1);

  const punctuated = await checkPosition(
    "Sorry, I meant left!",
    [...sideHistory, [sideTurn[0] + ".", "是这个位置吗？"]],
    sideDraft,
  );
  expect(punctuated.result).toEqual(result);
  expect(punctuated.prompts).toHaveLength(1);

  const reverse = await checkPosition(
    "Oops, I meant right",
    [
      ...sideHistory,
      ["The blue block is on the left side of the yellow base", "蓝色方块在黄色底座左侧吗？"],
    ],
    {
      subject: "蓝色方块",
      description: "方案里，蓝色方块在黄色底座的右侧。",
      links: [
        {
          ...sideLink,
          subject: ["蓝色方块"],
          relation: ["在...的右侧"],
          anchor: ["黄色底座"],
        },
      ],
    },
  );
  expect(reverse.result).toEqual({
    kind: "chat",
    reply: "方案里，蓝色方块在黄色底座的右侧。",
    memoryCandidates: [],
  });
  expect(reverse.prompts).toHaveLength(1);
});

it("rejects ambiguous or contradictory singleton side annotations", async () => {
  const turns = [...sideHistory, sideTurn];
  for (const links of [
    [sideLink, sideLink],
    [{ ...sideLink, quantity: ["2"] }],
    [{ ...sideLink, anchor: ["蓝色底座"] }],
    [{ ...sideLink, subject: ["红色方块"] }],
    [{ ...sideLink, relation: ["在...的右侧"] }],
    [{ ...sideLink, relation: ["在...的左侧", "左侧"] }],
    [{ ...sideLink, extra: true }],
  ]) {
    const { result } = await checkPosition(sideEdit, turns, { ...sideDraft, links });
    expect(result.reply).not.toBe(sideDraft.description);
  }
  for (const previous of [
    "Two yellow blocks are on the right side of the red base",
    "The yellow block is one block to the right side of the red base",
    "The yellow block is on the left side of the red base",
    "The yellow block and blue wall are on the right side of the red base",
    "Okay",
  ]) {
    const { result } = await checkPosition(
      sideEdit,
      [...turns, [previous, "是这样吗？"]],
      sideDraft,
    );
    expect(result.reply).not.toBe(sideDraft.description);
  }
  for (const conflicting of [
    "Sorry, I meant left and two blocks up",
    "Sorry, I meant left or right",
    "I left the base",
    "Sorry, I meant the left side. No, wait!",
    "Oops, I meant left?",
    "Oops, I meant left from the opposite viewpoint",
    "Sorry, I meant left. Put it there now.",
  ]) {
    const { result } = await checkPosition(conflicting, turns, sideDraft);
    expect(result.reply).not.toBe(sideDraft.description);
  }
  const action = sideDraft.description + "我去放好。";
  const { result } = await checkPosition(sideEdit, turns, { ...sideDraft, description: action });
  expect(result.reply).not.toBe(action);
  const combined = {
    kind: "chat",
    basis: "plan",
    topic: "方块位置",
    reply: sideDraft.description,
    links: {
      subject: ["yellow block", "黄色方块"],
      relation: ["on the left side of the red base", "在红色底座的左侧"],
      anchor: ["red base", "红色底座"],
      quantity: null,
      changed: "relation",
    },
  };
  const invalid = await checkPosition(
    sideEdit,
    turns,
    { ...sideDraft, links: [{ ...sideLink, quantity: ["2"] }] },
    [combined, combined],
  );
  expect(invalid.prompts).toHaveLength(3);
  expect(invalid.result.reply).toContain("没能把这次更正");
  const context = positionContext(sideEdit, turns, "zh-CN");
  const other: OwnerIntentContext = {
    ...context,
    dialogue: { ...context.dialogue!, speaker: "other" },
  };
  expect(buildLocalFollowUp(other, buildOwnerIntentTurn(other))).toBeUndefined();
});

it("does not turn leaving a landmark into a side edit on retry", async () => {
  const turns = [
    ["The green block is on the right side of the purple tower", "绿色方块在紫色塔的右侧吗？"],
  ];
  const reply = "方案里，绿色方块在紫色塔的左侧。";
  const links = {
    subject: ["green block", "绿色方块"],
    relation: ["left", "左侧"],
    anchor: ["purple tower", "紫色塔"],
    quantity: null,
    changed: "relation",
  };
  const chat = { kind: "chat", reply, links };
  const layout = { kind: "layout", subject: "绿色方块", description: reply, links };
  const verify = async (message: string, first: typeof chat | typeof layout) => {
    const context = positionContext(message, turns, "zh-CN");
    const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
    if (!follow) throw new Error("Expected a local follow-up");
    const correction = { ...chat, basis: "plan", topic: "方块位置", links: first.links };
    const drafts = [first, correction, correction];
    const complete = async () => JSON.stringify(drafts.shift() ?? {});
    const result = JSON.parse(await follow(complete, complete));
    expect(result).not.toHaveProperty("task");
    expect(result.memoryCandidates ?? []).toEqual([]);
    return result;
  };
  for (const message of ["I left the tower.", "Oops, I left that tower."]) {
    for (const changed of ["none", "relation"]) {
      for (const first of [layout, chat]) {
        const result = await verify(message, { ...first, links: { ...links, changed } });
        expect(result.kind).toBe("clarify");
        expect(result.question).toMatch(/自己.*方案/u);
        expect(result.question).not.toContain("左侧");
      }
    }
  }
  expect(await verify("Oops, I meant left.", chat)).toEqual({
    kind: "chat",
    reply,
    memoryCandidates: [],
  });
});
