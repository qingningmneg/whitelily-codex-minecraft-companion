import { expect, it } from "vitest";
import { designDiscussion, floorAlternatives } from "../../src/companion/designEvidence.js";

const base = "Put one blue block above the first green step.";
const next = "Add one blue block 1 tile away to the left of it.";
const floor = "That block needs to be on the ground.";

it("keeps the quoted offset separate from what the speaker means by away", () => {
  const d = designDiscussion(next, [base])!;
  const zh = d.referenceQuestion!(false);
  const en = d.referenceQuestion!(true);
  expect(zh).toMatch(/左侧 1 格.*紧挨.*空 1 格/u);
  expect(en).toMatch(/1 block to the left.*touch.*gap/u);
  expect(d.conflicts(en.replace("1 block", "2 blocks"))).toBe(true);
});

it("keeps both candidates for a bare pronoun unless the gap question established focus", () => {
  const it = "It should be on the floor.";
  const history = [base, next];
  const both = floorAlternatives(it, history)!;
  expect(both.question(false)).toMatch(/要贴地的是.*还是.*偏左 1 格/u);
  expect(both.question(true)).toContain("or the one 1 block to the left");
  const reply = floorAlternatives("Which one?", [...history, it], both.question(false))!;
  expect(reply.explain(false)).toContain("还没确定哪块贴地");
  const gap = designDiscussion(next, [base])!.referenceQuestion!;
  for (const en of [true, false]) {
    const focus = floorAlternatives(it, history, gap(en))!;
    expect(focus.question(false)).toContain("第二块");
    expect(focus.question(true)).toMatch(/second blue block.*\?$/u);
    const follow = floorAlternatives("Which block?", [...history, it], focus.question(en))!;
    expect(follow.explain(false)).toContain("空 1 格");
  }
  const unrelated = gap(true).replace("left", "right");
  expect(floorAlternatives(it, history, unrelated)!.question(true)).not.toContain("second");
  const wrong = floorAlternatives(floor, history)!.question(true).replace("left", "right");
  expect(floorAlternatives("Which one?", [...history, floor], wrong)!.explain(true)).not.toContain(
    "the second",
  );
});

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
