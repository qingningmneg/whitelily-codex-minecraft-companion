import { describe, expect, it } from "vitest";
import { FarmObservationScheduler } from "../../src/companion/farmObservationScheduler.js";

describe("FarmObservationScheduler", () => {
  it("emits a due wheat observation without harvesting or holding an action queue slot", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });

    expect(scheduler.due(999)).toEqual([]);
    expect(scheduler.due(1_000)).toEqual([
      {
        worldGeneration: 4,
        position: { x: 12, y: 64, z: -3 },
        purpose: "wheat_maturity",
      },
    ]);
  });

  it("cancels stale world observations", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });

    scheduler.cancelWorld(4);
    expect(scheduler.due(1_000)).toEqual([]);
  });

  it("reports the earliest pending observation for a controlled scheduler tick", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 2_000,
      purpose: "wheat_maturity",
    });
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 13, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });

    expect(scheduler.nextDueAt()).toBe(1_000);
    scheduler.due(1_000);
    expect(scheduler.nextDueAt()).toBe(2_000);
  });

  it("deduplicates repeated observations without delaying the earlier check", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 2_000,
      purpose: "wheat_maturity",
    });

    expect(scheduler.snapshot()).toEqual([
      {
        worldGeneration: 4,
        position: { x: 12, y: 64, z: -3 },
        earliestAt: 1_000,
        purpose: "wheat_maturity",
      },
    ]);
  });

  it("reports pending observations only for the requested world generation", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });

    expect(scheduler.hasPending(4)).toBe(true);
    expect(scheduler.hasPending(5)).toBe(false);
    scheduler.due(1_000);
    expect(scheduler.hasPending(4)).toBe(false);
  });

  it("matches and cancels pending observations by their runtime task owner", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
      runtimeTaskKey: "task-a",
    });

    expect(scheduler.hasPending(4, "task-a")).toBe(true);
    expect(scheduler.hasPending(4, "task-b")).toBe(false);
    expect(scheduler.cancelTask("task-a")).toBe(1);
    expect(scheduler.hasPending(4, "task-a")).toBe(false);
  });

  it("does not merge the same coordinate across different world identities", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldId: "world-a",
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
      runtimeTaskKey: "task-a",
    });
    scheduler.schedule({
      worldId: "world-b",
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 2_000,
      purpose: "wheat_maturity",
      runtimeTaskKey: "task-a",
    });

    expect(scheduler.snapshot()).toHaveLength(2);
  });

  it("restores only targets for the revalidated world under a fresh generation", () => {
    const first = new FarmObservationScheduler();
    first.schedule({
      worldId: "world-a",
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });
    first.schedule({
      worldId: "world-b",
      worldGeneration: 4,
      position: { x: 30, y: 64, z: 30 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });
    const persisted = first.snapshot().filter((item) => item.worldId !== undefined);
    const restored = new FarmObservationScheduler();

    expect(restored.restoreForWorld(persisted as never, "world-a", 9)).toBe(1);
    expect(restored.due(1_000)).toEqual([
      {
        worldGeneration: 9,
        position: { x: 12, y: 64, z: -3 },
        purpose: "wheat_maturity",
      },
    ]);
  });

  it("returns defensive schedule snapshots without runtime authority", () => {
    const scheduler = new FarmObservationScheduler();
    scheduler.schedule({
      worldId: "world-a",
      worldGeneration: 4,
      position: { x: 12, y: 64, z: -3 },
      earliestAt: 1_000,
      purpose: "wheat_maturity",
    });

    const first = scheduler.snapshot();
    (first[0]!.position as { x: number }).x = 999;

    expect(scheduler.snapshot()).toEqual([
      {
        worldId: "world-a",
        worldGeneration: 4,
        position: { x: 12, y: 64, z: -3 },
        earliestAt: 1_000,
        purpose: "wheat_maturity",
      },
    ]);
  });
});
