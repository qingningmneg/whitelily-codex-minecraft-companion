import { describe, expect, it } from "vitest";
import {
  designDiscussion,
  ownerNounReference,
  statedDesignDetail,
} from "../../src/companion/designEvidence.js";

describe("design follow-ups", () => {
  it("offers a matching edit without resolving an unanswered quantity or distance", () => {
    const history = [
      "One purple block inward.",
      "Nearer to the arch.",
      "1 more nearer to the arch.",
    ];
    const original = designDiscussion(history[2]!, history.slice(0, 2))!;
    const follow = designDiscussion("The same on the opposite side?", history)!;
    const english = follow.choiceSummary(true)!;
    const chinese = follow.choiceSummary(false)!;
    expect(original.choiceSummary(true)).not.toContain("other side");
    expect(english).toMatch(
      /other side.*I'd make the same change.*adding one purple block or moving the original a block closer/u,
    );
    expect(chinese).toMatch(/另一侧.*建议.*对称。.*紫色方块.*还是.*原块.*一格/u);
    expect(follow.conflicts(english)).toBe(false);
    expect(follow.conflicts(chinese)).toBe(false);
    expect(follow.conflicts(english.replace("purple", "green"))).toBe(true);
    expect(follow.conflicts(chinese.replace("一格", "三格"))).toBe(true);
    expect(follow.conflicts(english.replace(/Do you mean.*/u, "Should I start?"))).toBe(true);
    expect(follow.conflicts(chinese.replace(/是再加.*/u, "我现在动手吗？"))).toBe(true);
    expect(follow.conflicts("I changed the other side.")).toBe(true);
    expect(
      designDiscussion("The same on the opposite side?", [...history, "Try the roof."])
        ?.mirroredAdjustment,
    ).not.toBe(true);
  });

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

describe("coverage of a display deck", () => {
  const support = "Place the flat platform on top of a green base!";
  const deck = "This is a 13 × 4 filled-in layer.";
  const prior = ["The backdrop measures 6x11.", support];

  it("keeps the axes of the deck and makes no promises about construction", () => {
    const choice = designDiscussion(deck, prior)!;
    const zh = choice.choiceSummary(false)!;
    const en = choice.choiceSummary(true)!;
    expect(zh).toContain("13×4 区域要全部铺满");
    expect(en).toContain("entire 13×4 platform is filled in");
    expect(choice.conflicts(zh)).toBe(false);
    expect(choice.conflicts(en)).toBe(false);
    expect(choice.conflicts(en.replace("13×4", "4×13"))).toBe(true);
    expect(choice.conflicts(zh.replace("13×4", "6×11"))).toBe(true);
    expect(choice.conflicts(zh + "灯带已经装好了。")).toBe(true);
    expect(choice.conflicts(en + " I will use quartz.")).toBe(true);
    expect(choice.layout("展台", "展台中央留出检修口。", false)).toBeUndefined();
  });

  it("allows a trailing size to survive brief acknowledgements until the topic changes", () => {
    const history = [support, "That is a filled-in platform 16x3!", "Excellent."];
    const reply = designDiscussion("Understood!", history)!;
    expect(reply.choiceSummary(true)).toContain("still calls for filling the entire 16×3");
    expect(reply.conflicts(reply.choiceSummary(false)!)).toBe(false);
    const next = designDiscussion("Nice.", [...history, "The next exhibit is a sundial."]);
    expect(next?.choiceSummary(true) ?? "").not.toContain("16×3");
  });

  it.each([
    deck.replace("13", "00"),
    deck.replace("4 ", "4000 "),
    deck.replace("layer.", "layer 2x9."),
    deck.replace("This is", "Could this be"),
    deck.replace("a 13", "not a 13"),
    deck.replace(".", "?"),
    deck + " Except for a skylight.",
  ])("does not claim complete coverage for %s", (line) => {
    const direct = designDiscussion(line, prior);
    const followUp = designDiscussion("Yep.", [...prior, line]);
    for (const result of [direct, followUp])
      expect(result?.choiceSummary(false) ?? "").not.toContain("全部铺满");
  });

  it("requires a positive support statement immediately before the deck", () => {
    for (const history of [[], [support.replace("!", "?")], [support, "Now for the lighting."]])
      expect(designDiscussion(deck, history)?.choiceSummary(true) ?? "").not.toContain("filled in");
  });
});
