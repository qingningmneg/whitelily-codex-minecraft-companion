import { expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";

const base =
  "Then from the third red block from the end off to the side make a stack of six pink blocks.";
const repeat = "Repeat it here?";
const count = "Repeat that so there are eight stacks.";
const history = [base, "Here?", "To the side starting on the ground!", "Yeah.", repeat, count];
const addition = "On top of each of these, stack three black blocks up.";

it("keeps the total and the contents of one stack before the follow-up", () => {
  const previous = designDiscussion(count, history.slice(0, -1));
  expect(previous?.choiceSummary(true)).toBe(
    "The design has 8 stacks in total, each with 6 pink blocks.",
  );
});

it("rejects a cap attached to each individual block", () => {
  const d = designDiscussion(addition, history);
  expect(d?.conflicts("在每个粉色方块上方各叠 3 个黑色方块。")).toBe(true);
});

it("attaches the new layer to the top of each complete stack", () => {
  const d = designDiscussion(addition, history);
  expect(d?.choiceSummary(false)).toBe(
    "方案里一共 8 摞，每摞 6 个粉色方块，每摞顶部再向上叠 3 个黑色方块。",
  );
  expect(d?.choiceSummary(true)).toBe(
    "The design has 8 stacks of 6 pink blocks each, with 3 black blocks stacked on top of each stack.",
  );
});

it("binds a numeric top to every stack without requiring a comma or a ground clarification", () => {
  const d = designDiscussion("On top of each of those build 5 brown blocks up", [
    base,
    repeat,
    count,
  ]);
  expect(d?.choiceSummary(false)).toBe(
    "方案里一共 8 摞，每摞 6 个粉色方块，每摞顶部再向上叠 5 个棕色方块。",
  );
  for (const english of [false, true]) expect(d!.conflicts(d!.choiceSummary(english)!)).toBe(false);
});

it("keeps the two counts, colour roles, locations and permission separate", () => {
  const d = designDiscussion(addition, history)!;
  const zh = d.choiceSummary(false)!;
  const en = d.choiceSummary(true)!;
  expect(d.conflicts(zh)).toBe(false);
  expect(d.conflicts(en)).toBe(false);
  for (const bad of [
    "换个话题，聊聊海底吧。",
    "在每摞顶部放些东西。",
    "Stack 3 black blocks above each pink block.",
    zh.replace("8 摞", "6 摞"),
    zh.replace("6 个", "8 个"),
    zh.replace("3 个", "6 个"),
    zh.replace("粉色", "黑色"),
    zh.replace("每摞顶部", "最后一摞顶部"),
    en.replace("black", "white"),
    en.replace("on top of each stack", "on the left"),
    en + " I have placed them.",
    zh + "位置已经定好了。",
    zh + "主人同意开工。",
  ])
    expect(d.conflicts(bad), bad).toBe(true);
});

it("does not restore a total across a topic break, a question or a missing premise", () => {
  for (const prior of [
    [],
    [count],
    [base, count],
    [base, repeat, count + "?"],
    [base, repeat, "Repeat this eight more times."],
    [...history, "Let's discuss the map."],
    [base, "What is the time?", repeat, count],
  ]) {
    expect(designDiscussion(addition, prior)?.choiceSummary(false) ?? "").not.toContain("每摞顶部");
  }
  for (const line of [
    "Do not " + addition,
    addition.replace(".", "?"),
    addition.replace("black", "unknown"),
    addition.replace("three", "65"),
    addition.replace("these", "these blocks"),
    addition.replace("up.", "up on the right."),
  ])
    expect(designDiscussion(line, history)?.choiceSummary(false) ?? "").not.toContain("每摞顶部");
});

it("distinguishes equal counts and supports one extra block per stack", () => {
  const prior = [base, repeat, "Yep, repeat so that there are 6 stacks!"];
  const detail = designDiscussion(
    "On top of each of these stacks stack one white block up!",
    prior,
  )!;
  expect(detail.choiceSummary(false)).toBe(
    "方案里一共 6 摞，每摞 6 个粉色方块，每摞顶部再向上叠 1 个白色方块。",
  );
  expect(detail.conflicts(detail.choiceSummary(true)!)).toBe(false);
  expect(detail.conflicts("方案里每个粉色方块都盖上 1 个白色方块。")).toBe(true);
});

it("does not borrow the base from outside the recent owner window", () => {
  const expanded = [base, "Fine.", ...history.slice(1)];
  expect(designDiscussion(addition, expanded)?.choiceSummary(true) ?? "").not.toContain(
    "on top of each stack",
  );
});
