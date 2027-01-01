import { describe, expect, it } from "vitest";
import { designDiscussion } from "../../src/companion/designEvidence.js";

describe("checking a reported placement", () => {
  const report = "You placed a blue block in front of that, not behind.";
  const prior = ["Put a blue block behind the green one."];
  const discussion = designDiscussion(report, prior)!;

  it.each([
    "你把蓝色方块放在它前面而不是后面，这是正确的吗？",
    "您将蓝色方块摆在参照块的前方，而不是后方吗？",
    "我把蓝色方块放在前方而非后方，对吗？",
    "You placed the blue block in front of it, not behind?",
  ])("does not presume who placed a block in a question: %s", (reply) => {
    expect(discussion.creditsPlacement?.(reply)).toBe(true);
    expect(discussion.conflicts(reply)).toBe(true);
  });

  it.each([
    "你说的是蓝色方块在参照块的前面，而不是后面，对吗？",
    "Do you mean the blue block is in front of it, not behind?",
  ])("can check the player's observation without assigning blame: %s", (reply) => {
    expect(discussion.creditsPlacement?.(reply)).toBe(false);
    expect(discussion.conflicts(reply)).toBe(false);
  });

  it("uses the reported and rejected directions in the right order", () => {
    const turn = designDiscussion("You put the orange block below it rather than above.", prior)!;
    expect(turn.conflicts("橙色方块是在上面而不是下面吗？")).toBe(true);
    for (const en of [false, true]) {
      expect(turn.conflicts(turn.choiceSummary(en)!)).toBe(false);
    }
  });

  it("leaves a first-person report and a new instruction alone", () => {
    for (const message of [
      "I placed a blue block in front of it, not behind.",
      "Put a blue block in front of it, not behind.",
    ]) {
      expect(designDiscussion(message, prior)?.creditsPlacement).toBeUndefined();
    }
  });
});
