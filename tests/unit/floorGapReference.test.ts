import { expect, it } from "vitest";
import { designDiscussion, floorAlternatives } from "../../src/companion/designEvidence.js";

const base = "Put one blue block above the first green step.";
const next = "Add one blue block 1 tile away to the left of it.";
const floor = "That block needs to be on the ground.";

it("asks about displacement versus a gap without choosing either", () => {
  const plan = designDiscussion(next, [base])!;
  const zh = plan.referenceQuestion!(false);
  const en = plan.referenceQuestion!(true);
  expect(zh).toContain("左侧");
  expect(zh).toContain("紧挨");
  expect(zh).toContain("空 1 格");
  expect(en).toContain("left");
  expect(en).toContain("gap");
  expect(plan.conflicts(zh)).toBe(false);
  expect(plan.conflicts(en)).toBe(false);
  expect(plan.conflicts(zh.replace("左侧", "右侧"))).toBe(true);
});

it("proposes the latest subject and keeps the gap open across a follow-up", () => {
  const choice = floorAlternatives(floor, [base, next])!;
  expect(choice.question(false)).toContain("第二块");
  expect(choice.question(false)).toContain("第一级绿色台阶上方");
  expect(choice.question(false)).toMatch(/吗？$/u);
  const reply = floorAlternatives("Which block?", [base, next, floor], choice.question(true))!;
  expect(reply.followUp).toBe(true);
  expect(reply.explain(false)).toContain("左侧");
  expect(reply.explain(false)).toContain("空 1 格");
  expect(reply.explain(true)).toContain("second blue block");
  expect(reply.explain(true)).toContain("gap");
});

it("does not invent a gap for explicit offsets or carry a pair across corrections", () => {
  for (const line of [next.replace(" away", ""), next.replace("1 tile", "two tiles")]) {
    expect(floorAlternatives(floor, [base, line])!.question(true)).not.toContain("second");
    expect(designDiscussion(line, [base])!.referenceQuestion!(true)).not.toContain("gap");
  }
  expect(floorAlternatives(floor, [base, "Forget that.", next])).toBeUndefined();
  expect(floorAlternatives(floor, [base, next.replace("blue", "yellow")])).toBeUndefined();
  expect(floorAlternatives("Which block?", [base, next, floor], "Which side?")).toBeUndefined();
});
