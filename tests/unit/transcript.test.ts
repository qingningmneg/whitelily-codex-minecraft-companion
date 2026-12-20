import { describe, expect, it } from "vitest";
import { MAX_TRANSCRIPT_ENTRIES, TranscriptBuffer } from "../../src/companion/transcript.js";

describe("TranscriptBuffer", () => {
  it("keeps owner and companion lines in order and drops blank text", () => {
    const buffer = new TranscriptBuffer();
    buffer.append("owner", "你好", 1_000);
    buffer.append("companion", "   ", 1_001);
    buffer.append("companion", "我在", 1_002);
    expect(buffer.snapshot()).toEqual([
      { role: "owner", text: "你好", at: 1_000 },
      { role: "companion", text: "我在", at: 1_002 },
    ]);
  });

  it("is bounded and hands out copies", () => {
    const buffer = new TranscriptBuffer();
    for (let index = 0; index < MAX_TRANSCRIPT_ENTRIES + 5; index += 1) {
      buffer.append("owner", `m${index}`, index);
    }
    const snapshot = buffer.snapshot();
    expect(snapshot).toHaveLength(MAX_TRANSCRIPT_ENTRIES);
    expect(snapshot[0]!.text).toBe("m5");
    (snapshot[0] as { text: string }).text = "tampered";
    expect(buffer.snapshot()[0]!.text).toBe("m5");
  });
});
