import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";

const outline = "The outline looks like a stairway.";
const prior = ["We are sketching a pattern with orange blocks."];

it.each([
  "方案里，台阶逐级向侧面延伸。",
  "楼梯往旁边延伸。",
  "Each stair extends sideways.",
  "The steps run to the side.",
])("keeps an unstated lateral run out of the staircase outline (%s)", (line) => {
  const turn = designDiscussion(outline, prior)!;
  expect(turn.conflicts(line)).toBe(true);
});

it("checks a layout description before repeating a lateral run", () => {
  const turn = designDiscussion(outline, prior)!;
  expect(turn.layout("楼梯", "方案里，楼梯向侧边延伸。", false)).toBeUndefined();
});

it("retains the staircase outline in either language", () => {
  const turn = designDiscussion(outline, prior)!;
  for (const en of [true, false]) {
    const summary = turn.choiceSummary(en)!;
    expect(summary).toMatch(/楼梯|staircase/iu);
    expect(turn.conflicts(summary)).toBe(false);
  }
});
it("leaves an explicitly stated lateral run intact", () => {
  const turn = designDiscussion("It extends sideways like a stairway.", prior)!;
  expect(turn.conflicts("The staircase extends sideways.")).toBe(false);
  expect(turn.choiceSummary(true)).toContain("sideways");
  expect(turn.conflicts(turn.choiceSummary(false)!)).toBe(false);
});
