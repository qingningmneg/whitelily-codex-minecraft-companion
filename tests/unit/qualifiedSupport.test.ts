import { expect, it } from "vitest";
import { layoutReference } from "../../src/companion/designEvidence.js";
import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";
import { buildLocalFollowUp, supportedLayout } from "../../src/companion/localDialogue.js";

const source = "On top of the leftmost blue block, add a red one.";

it("keeps a fully cited assertion eligible before asking about the support", () => {
  const links = {
    subject: ["red one", "红色方块"],
    anchor: ["leftmost blue block", "最左侧的蓝色方块"],
    relation: ["On top of", "上方"],
    quantity: ["one", "一块"],
    changed: "none",
  };
  const reply = "按方案，一块红色方块位于最左侧的蓝色方块上方。";
  expect(supportedLayout(links, reply, [source], source)).toBe(true);
  expect(supportedLayout({ ...links, subject: links.anchor }, reply, [source], source)).toBe(false);
});

it("asks only about the single block and the qualified support", () => {
  const question = layoutReference(source, [])?.supportCheck;
  expect(question?.(false)).toBe("方案里，一块红色方块放在最左侧的蓝色方块上方吗？");
  expect(question?.(true)).toContain("one red block go on top of the leftmost blue block");
  const other = "On top of the rightmost orange block, place one black block.";
  expect(layoutReference(other, [])?.supportCheck?.(false)).toContain(
    "一块黑色方块放在最右侧的橙色方块上方",
  );
});

it.each([
  ["On top of the leftmost blue block, add an orange one.", "橙色", "最左侧的蓝色"],
  ["On top of the rightmost orange block, place a grey block.", "灰色", "最右侧的橙色"],
  [source, "红色", "最左侧的蓝色"],
])(
  "uses the owner's support after an ungrounded repair for %s",
  async (ownerMessage, item, base) => {
    const input: OwnerIntentContext = {
      mode: "friend",
      ownerMessage,
      activeTask: null,
      memories: [],
      profile: {
        ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000024"),
        language: "zh-CN",
      },
      world: {
        botPosition: { x: 4, y: 70, z: 8 },
        health: 20,
        food: 20,
        timeOfDay: 900,
        weather: "clear",
        nearbyHostiles: [],
        inventorySummary: [],
      },
      followsClarification: false,
      dialogue: {
        speaker: "owner",
        preferences: {},
        hasNewEvidence: true,
        recent: [
          { role: "owner", text: "Above the yellow blocks, make a row of three blue blocks." },
          { role: "companion", text: "方案里，在黄色方块上方放一行蓝色方块。" },
        ],
      },
    };
    const run = buildLocalFollowUp(input, buildOwnerIntentTurn(input));
    if (!run) throw new Error("Expected a local follow-up");
    const wrong = async () =>
      JSON.stringify({ kind: "chat", reply: "方案里，在红色方块上方放一块蓝色方块。" });
    expect(JSON.parse(await run(wrong, wrong))).toStrictEqual({
      kind: "clarify",
      question: "方案里，一块" + item + "方块放在" + base + "方块上方吗？",
    });
  },
);
it.each([
  "On top of the leftmost blue block, add two red blocks.",
  "On top of the leftmost blue block, add a red one beside the tower.",
  "On top of the leftmost blue block, do not add a red one.",
  "Behind the leftmost blue block, add a red one.",
])("does not simplify another relation or quantity in %s", (line) => {
  expect(layoutReference(line, [])?.supportCheck).toBeUndefined();
});
