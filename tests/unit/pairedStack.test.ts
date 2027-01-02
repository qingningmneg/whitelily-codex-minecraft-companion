import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";

const first = "Above the left-most red block, place a blue block.";
const next = "To the left of it, add another blue block.";
const stack = "Stack four more orange blocks above the left block.";
const change = "Actually, above the other blue block.";

it("accepts an unambiguous restatement but keeps the side in a landmark clarification", () => {
  const d = designDiscussion(change, [first, next, stack])!;
  expect(d.conflicts("在另一块蓝色方块上再加四块橙色方块。")).toBe(false);
  expect(d.conflicts("是要改在另一块蓝色方块上方再加四块橙色方块吗？")).toBe(true);
  expect(d.conflicts("在另一块蓝色方块上再加两块橙色方块。")).toBe(true);
  expect(d.conflicts("在另一块蓝色方块下再加四块橙色方块。")).toBe(true);
});

it("allows the other block within a standalone pair while retaining the precise summary", () => {
  const d = designDiscussion(change, ["Place one blue block.", next, stack])!;
  expect(d.choiceSummary(false)).toContain("右边那块蓝色方块");
  expect(d.conflicts("是改在另一块蓝色方块上方再加四块橙色方块吗？")).toBe(false);
  expect(d.conflicts("Do you mean adding four orange blocks above the other blue block?")).toBe(
    false,
  );
  expect(d.conflicts("Add four orange blocks above the other blue block and move it.")).toBe(true);
});

it("switches only the support within an explicitly ordered pair", () => {
  const plan = designDiscussion(change, [first, next, stack])!;
  const zh = plan.choiceSummary(false)!;
  const en = plan.choiceSummary(true)!;
  expect(zh).toContain("这两块中右边那块蓝色方块上方");
  expect(en).toContain("4 orange blocks above the right-hand blue block in the pair");
  expect(plan.conflicts(zh)).toBe(false);
  expect(plan.conflicts(en)).toBe(false);
  for (const wrong of [
    zh.replace("右边", "左边"),
    zh.replace("这两块中右边那块", "另一块"),
    zh.replace("这两块中右边那块", "最右边那块"),
    zh.replace("4", "1"),
    en.replace("orange", "blue"),
    en.replace("right", "left"),
    en + " I built it.",
  ])
    expect(plan.conflicts(wrong)).toBe(true);
  const reverse = designDiscussion(change, [first, next, stack.replace("left", "right")])!;
  expect(reverse.choiceSummary(false)).toContain("这两块中左边那块");
  expect(reverse.conflicts(reverse.choiceSummary(false)!)).toBe(false);
});

it("requires adjacent owner placements and a known direction before naming a side", () => {
  for (const history of [
    [first, "Beside it, add another blue block.", stack],
    ["They said to place a blue block.", next, stack],
    [first, next, "OK.", stack],
    [next, stack],
  ]) {
    expect(designDiscussion(change, history)?.choiceSummary(false) ?? "").not.toContain("这两块中");
  }
});

it("keeps the added count separate from the same-colour pair", () => {
  const plan = designDiscussion(change, [
    "Place one blue block.",
    next.replace("left", "right"),
    stack.replace("orange", "blue"),
  ])!;
  const line = plan.choiceSummary(false)!;
  expect(line).toContain("这两块中右边那块蓝色方块上方");
  expect(plan.conflicts(line)).toBe(false);
  expect(plan.conflicts(line.replace("4", "2"))).toBe(true);
});

it("does not reuse a count from hearsay or ambiguous same-colour anchors", () => {
  for (const start of [
    "They said to place a blue block.",
    "Move the fence and place a blue block.",
    first.replace("red", "blue"),
    first.replace("red", "striped"),
  ]) {
    const plan = designDiscussion(change, [start, next, stack]);
    expect(plan?.choiceSummary(true) ?? "").not.toContain("4 orange");
    expect(plan?.choiceSummary(false) ?? "").not.toContain("橙色");
  }
});

it("does not treat a new colour, count, or action request as a reference-only edit", () => {
  for (const message of [
    change.replace("blue", "green"),
    change + " Only two blocks.",
    change + " Go build that now.",
  ]) {
    const plan = designDiscussion(message, [first, next, stack]);
    expect(plan?.choiceSummary(true) ?? "").not.toContain("4 orange");
  }
});

it("does not guess a direction for an unordered pair", () => {
  const plan = designDiscussion(change, [first, "Beside it, add another blue block.", stack])!;
  expect(plan.choiceSummary(true)).toContain("4 orange blocks above the other blue block");
});
