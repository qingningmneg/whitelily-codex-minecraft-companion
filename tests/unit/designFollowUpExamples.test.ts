import { describe, expect, it } from "vitest";
import {
  designDiscussion,
  ownerNounReference,
  statedDesignDetail,
} from "../../src/companion/designEvidence.js";

describe("design follow-ups", () => {
  it("keeps the foreground block as the reference when the landmark has a different colour", () => {
    const history = ["The mural has a narrow border.", "A pink block above a cyan block."];
    const anchor = ownerNounReference("Put a dot beside it.", history);
    expect(anchor).toMatchObject({ role: "anchor", phrase: "pink block" });
    expect(anchor?.accepts("粉色方块")).toBe(true);
    expect(anchor?.accepts("青色方块")).toBe(false);
    expect(ownerNounReference("It touches the border.", history)?.role).toBe("subject");
    expect(
      ownerNounReference("It touches the border.", ["A pink block or a cyan block?"]),
    ).toBeUndefined();
  });

  it("preserves the viewer, ordered corners and colour shade across adjacent turns", () => {
    const design = designDiscussion("Draw a light blue diagonal line.", [
      "From the bottom right corner to the top left corner, as you face.",
    ]);
    const reply =
      "As I face the design, the light blue line runs diagonally from the bottom right corner to the top left corner.";
    expect(design?.conflicts(reply)).toBe(false);
    expect(design?.conflicts(reply.replace("I face", "you face"))).toBe(true);
    expect(design?.conflicts(reply.replace("light blue", "blue"))).toBe(true);
    const reversed =
      "As I face the design, the light blue line runs diagonally from the top left corner to the bottom right corner.";
    expect(design?.conflicts(reversed)).toBe(true);
  });

  it("can restate a layout without turning a claim of approval into a plan", () => {
    const design = designDiscussion("Place a purple block.", []);
    expect(design?.asPlan("我会放置紫色方块。")).toBe("按这个方案，放置紫色方块。");
    expect(design?.asPlan("我会按授权放置紫色方块。")).toBeUndefined();
    expect(statedDesignDetail("你是说菱形图案吗？")).toBe("你指的是菱形图案。");
    expect(statedDesignDetail("你是说批准菱形图案开工吗？")).toBeUndefined();
  });

  it("binds an orientation answer to the current design, never to a screen setting", () => {
    const question = "Horizontal or vertical?";
    const sketch = "The mosaic has a row of orange blocks.";
    const choice = designDiscussion("Vertical.", [sketch, question]);
    expect(choice?.choiceSummary(true)).toBe("The design is vertical.");
    expect(choice?.conflicts("The design is horizontal.")).toBe(true);
    expect(
      designDiscussion("Vertical.", [
        sketch,
        "My monitor has a rotating screen.",
        question,
      ])?.choiceSummary(true),
    ).toBeUndefined();
  });
});
