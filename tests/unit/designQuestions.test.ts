import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

async function respond(ownerMessage: string, previous: string, reply: string, drafts: unknown[]) {
  const input: OwnerIntentContext = {
    mode: "friend",
    ownerMessage,
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000010"),
      language: "zh-CN",
    },
    world: {
      botPosition: { x: 3, y: 71, z: 8 },
      health: 20,
      food: 20,
      timeOfDay: 2600,
      weather: "clear",
      nearbyHostiles: [],
      inventorySummary: [],
    },
    followsClarification: /[?？]$/u.test(reply),
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: previous },
        { role: "companion", text: reply },
      ],
    },
  };
  const follow = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
  if (!follow) throw new Error("Expected a design follow-up");
  let call = 0;
  const complete = async () => JSON.stringify(drafts[call++] ?? {});
  const result = JSON.parse(await follow(complete, complete));
  expect(["chat", "clarify"]).toContain(result.kind);
  expect(result).not.toHaveProperty("task");
  expect(result.memoryCandidates ?? []).toEqual([]);
  return result;
}

const relation = "Should it go into that line or run parallel to it?";
const arrow = "This shape is an arrow.";

it("asks about contact instead of turning an ambiguous approach into an intersection", async () => {
  const turn = designDiscussion(relation, [arrow, "It is hovering."])!;
  for (const en of [false, true]) {
    const question = turn.choiceSummary(en)!;
    expect(question).toMatch(
      en ? /arrow.*toward.*parallel.*touch.*\?$/iu : /箭头.*朝.*平行.*接触.*？$/u,
    );
    expect(turn.conflicts(question)).toBe(false);
  }
  expect(turn.conflicts("可以和那条线相交，也可以与它平行，目前还没定。")).toBe(true);
  expect(turn.conflicts("Do you want the arrow to cross the line or run parallel to it?")).toBe(
    true,
  );
  const response = await respond(relation, arrow, "箭头的形状记下了。", [
    { kind: "chat", reply: "箭头要和那条线相交。" },
    { kind: "chat", basis: "owner", topic: relation, reply: "箭头和那条线平行。" },
    { reply: "箭头指向右边。" },
  ]);
  expect(response.kind).toBe("clarify");
  expect(response.question).toBe(turn.choiceSummary(false));
});

it("keeps a stated subject and discards an arrow from a different topic", () => {
  for (const [message, previous] of [
    ["Should the row go into the diagonal or parallel to it?", [arrow]],
    [relation, [arrow, "Next shape."]],
  ] as const) {
    const turn = designDiscussion(message, previous)!;
    const question = turn.choiceSummary(true)!;
    expect(question).not.toMatch(/arrow/iu);
    expect(question).toMatch(/parallel.*touch.*\?$/iu);
    expect(turn.conflicts(question)).toBe(false);
  }
});

it.each(["cross", "intersect", "go through"])("keeps an explicit %s choice open", (verb) => {
  const turn = designDiscussion("Should it " + verb + " the line or go parallel?", [arrow])!;
  expect(turn.choiceSummary(true)).toMatch(/crossing.*parallel.*open/iu);
  expect(turn.conflicts(turn.choiceSummary(false)!)).toBe(false);
});

it("takes the next offset independently of the approach question", () => {
  const turn = designDiscussion("Down two blocks, three blocks from the blue shape.", [
    arrow,
    relation,
  ])!;
  expect(turn.choiceSummary(false)).toBe("方案里，向下2格，距蓝色图形3格。");
  expect(turn.conflicts(turn.choiceSummary(true)!)).toBe(false);
});

it("restates only the stair outline when the model added a direction", async () => {
  const response = await respond(
    "It looks like a stairway.",
    "We are discussing a design for the blocks.",
    "这个造型大概是什么样的？",
    [{ kind: "layout", subject: "楼梯", description: "楼梯朝旁边延伸。" }],
  );
  expect(response.reply).toBe("方案里的台阶排成楼梯状。");
});

it.each(["请问要拆哪角的方块？", "Which corner do you want removed?"])(
  "keeps the full scope open after a singular corner guess (%s)",
  async (question) => {
    const request = "Please remove the blocks at the corners.";
    const prior = "The pattern is a rectangular frame.";
    const turn = designDiscussion(request, [prior])!;
    expect(turn.conflicts(question)).toBe(true);
    for (const en of [false, true]) {
      const scope = turn.choiceSummary(en)!;
      expect(scope).toMatch(en ? /every corner.*or.*certain corners/iu : /所有角.*还是.*指定/u);
      expect(scope).toMatch(en ? /haven't verified/iu : /还没核实/u);
      expect(turn.conflicts(scope)).toBe(false);
    }
    const result = await respond(request, prior, "明白，长方形框架。", [
      { kind: "clarify", question },
    ]);
    expect(result).toStrictEqual({ kind: "clarify", question: turn.choiceSummary(false) });
  },
);

it("does not generalize an explicitly selected corner or a prior selection", () => {
  const broad = "Remove the corners.";
  const prior = "The frame is square.";
  expect(
    designDiscussion("Remove the top right corner.", [prior])?.choiceSummary(true) ?? "",
  ).not.toMatch(/every corner/u);
  expect(
    designDiscussion(broad, [prior, "Only the top corners."])?.choiceSummary(true) ?? "",
  ).not.toMatch(/every corner/u);
});

it("keeps the requested colour and action when a second target leaked in from the design", async () => {
  const answer = await respond(
    "Remove the blue blocks.",
    "The design is a square of yellow blocks with blue blocks at the ends.",
    "两端有蓝色方块。",
    [{ kind: "clarify", question: "要移除蓝色方块，还是移除旁边的黄色方块？" }],
  );
  expect(answer.kind).toBe("clarify");
  expect(answer.question).toMatch(/移除哪些蓝色方块/u);
  expect(answer.question).not.toContain("黄色");
});

it("keeps an explicit arrow when its previous shape was different", () => {
  const turn = designDiscussion("Should the arrow go into the line or parallel to it?", [
    "It is a square.",
    "New shape.",
  ])!;
  expect(turn.choiceSummary(true)).toMatch(/arrow.*parallel.*touch/iu);
});

const size = "How much space?";
const shape = "It reminds me of a wooden bridge.";
const invite = "什么地方让你想到了桥？";
const initial = { kind: "chat", reply: "你想问的是哪个部分要预留空间？" };
const revised = {
  kind: "chat",
  basis: "owner",
  topic: size,
  reply: "你是指桥的哪一部分要预留空间？",
};

it.each([size, "how much room"])(
  "keeps a size clarification mislabeled as chat after %s",
  async (message) => {
    const result = await respond(message, shape, invite, [initial, { ...revised, topic: message }]);
    expect(result.kind).toBe("clarify");
    expect(result.question).toMatch(/桥.*(?:空间|范围|占地|跨度)/u);
    expect(result.question).not.toMatch(/检查|核实|[0-9]|已经/u);
  },
);

it.each([
  "你是指我刚才量过的桥有多宽？",
  "你是指桥要预留 15 格空间？",
  "你是指现在拆掉桥来腾出空间？",
  "你是指桥要多大空间？我这就动工。",
  "你是指桥的哪个部分？你想建在哪儿？",
  "你是指房子的哪一部分需要预留空间？",
])("keeps an unsupported draft out of a size clarification: %s", async (reply) => {
  const result = await respond(size, shape, invite, [initial, { ...revised, reply }]);
  expect(result.question ?? result.reply).not.toMatch(/量过|15|拆掉|动工|建在哪|房子/u);
});

it.each([
  ["A tall tower comes to mind.", "塔"],
  ["It looks like a stone arch.", "拱门"],
])(
  "checks that a dimension question preserves the owner's comparison in %s",
  async (previous, noun) => {
    const reply = "您是指" + noun + "的哪部分需要预留空间？";
    const result = await respond(size, previous, "你指的是哪一部分？", [
      initial,
      { ...revised, reply },
    ]);
    expect(result.question).toBe(reply);
  },
);

it.each(["That isn't a bridge.", "I meant a gate.", "A bridge or an arch?"])(
  "does not assume the subject from %s",
  async (previous) => {
    const result = await respond(size, previous, invite, [initial, revised]);
    expect(result.question ?? result.reply).not.toContain("桥");
  },
);

const position = "Does the location matter?";
const above = "The figure is floating above the ground.";
const siteReply = "这个图形按设计要离地悬空。";

it("answers a site restriction question even after a draft only reports selection status", async () => {
  const result = await respond(position, above, siteReply, [
    { kind: "chat", reply: "图形只要悬空就可以放在任何地方。" },
    {
      kind: "clarify",
      topic: "位置是否有限制",
      basis: "owner",
      reply: "图形悬空于地面上，位置尚未确定。",
    },
  ]);
  const text = result.reply ?? result.question;
  expect(text).toMatch(/悬空|离地/u);
  expect(text).toMatch(/(?:指定|限制|要求|范围)/u);
  expect(text).not.toMatch(/任何地方|不限|都行|已经选|我来建/u);
});

it("keeps a grounded answer stating the constraint and the unknown location", async () => {
  const reply = "这个造型必须保持悬空，具体位置还没有指定。";
  const result = await respond(position, above, siteReply, [{ kind: "chat", reply }]);
  expect(result.reply).toBe(reply);
});

it("keeps site constraints open in both languages without giving permission", () => {
  const view = designDiscussion(position, [above])!;
  for (const en of [true, false]) {
    const text = view.choiceSummary(en)!;
    expect(text).toMatch(en ? /suspended|floating/iu : /悬空|离地/u);
    expect(text).toMatch(
      en ? /restriction|requirement|specified|constraint|limit/iu : /限制|要求|规定|指定/u,
    );
    expect(view.conflicts(text)).toBe(false);
  }
  expect(view.conflicts("只要悬空，任何地方都可以。")).toBe(true);
  expect(view.conflicts("It can go anywhere as long as it stays suspended.")).toBe(true);
  expect(view.conflicts("图形需要悬空，位置还没选。")).toBe(false);
});

it.each([
  "The figure is not floating.",
  "The figure is floating over the gate.",
  "Should the figure be floating?",
  "The figure will be suspended three blocks above the ground.",
])("does not substitute an open site for an explicit or disputed relation: %s", (prior) => {
  const view = designDiscussion(position, [prior]);
  expect(view?.choiceSummary(false) ?? "").not.toMatch(
    /还有限制|其他.*要求|另有.*限制|指定.*区域/u,
  );
});
