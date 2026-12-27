import { describe, expect, it } from "vitest";
import {
  describeMood,
  MOOD_HALF_LIFE_MS,
  MoodTracker,
  NEUTRAL_MOOD,
} from "../../src/companion/mood.js";

describe("MoodTracker", () => {
  it("starts from the calm baseline", () => {
    const tracker = new MoodTracker(() => 1_000);
    expect(tracker.snapshot()).toEqual({
      valence: NEUTRAL_MOOD.valence,
      energy: NEUTRAL_MOOD.energy,
      causes: [],
    });
  });

  it("brightens after a completed task and records the cause", () => {
    let now = 1_000;
    const tracker = new MoodTracker(() => now);
    const before = tracker.snapshot();
    tracker.record("task_completed");
    const after = tracker.snapshot();
    expect(after.valence).toBeGreaterThan(before.valence);
    expect(after.causes[0]).toBe("task_completed");
    expect(describeMood(after)).toContain("bright and cheerful");
  });

  it("drops after a failure and keeps causes newest-first, deduplicated", () => {
    const tracker = new MoodTracker(() => 1_000);
    tracker.record("owner_message");
    tracker.record("task_failed");
    tracker.record("owner_message");
    const snapshot = tracker.snapshot();
    expect(snapshot.valence).toBeLessThan(0);
    expect(snapshot.causes).toEqual(["owner_message", "task_failed"]);
    expect(describeMood(snapshot)).toContain("a little low");
  });

  it("drifts back toward baseline with a twenty minute half life", () => {
    let now = 0;
    const tracker = new MoodTracker(() => now);
    tracker.record("task_completed");
    const fresh = tracker.snapshot().valence;
    now += MOOD_HALF_LIFE_MS;
    const half = tracker.snapshot().valence;
    const expected = NEUTRAL_MOOD.valence + (fresh - NEUTRAL_MOOD.valence) * 0.5;
    expect(half).toBeCloseTo(expected, 2);
    now += MOOD_HALF_LIFE_MS * 10;
    expect(tracker.snapshot().valence).toBeCloseTo(NEUTRAL_MOOD.valence, 2);
  });

  it("describes energy as well as valence", () => {
    expect(describeMood({ valence: 0.05, energy: 0.1, causes: [] })).toContain("tired");
    expect(describeMood({ valence: 0.05, energy: 0.9, causes: [] })).toContain("lively");
    expect(describeMood(NEUTRAL_MOOD)).toContain("even");
  });
});
