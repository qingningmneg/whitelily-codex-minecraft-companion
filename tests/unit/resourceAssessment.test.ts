import { describe, expect, it } from "vitest";
import {
  assessResource,
  type ResourceAssessmentSource,
} from "../../src/resources/resourceAssessment.js";
import type { ResourceCandidate } from "../../src/resources/resourceTypes.js";

const candidate: ResourceCandidate = {
  candidateId: "current",
  blockName: "iron_ore",
  position: { x: 4, y: 1, z: 0 },
  properties: {},
  distance: 4,
  exposed: "unknown",
};
function source(overrides: Partial<ResourceAssessmentSource> = {}): ResourceAssessmentSource {
  return {
    position: () => ({ x: 0, y: 1, z: 0 }),
    readBlock: (p) => (p.y === 0 ? { name: "stone", solid: true } : { name: "air", solid: false }),
    requiredTool: () => "stone_pickaxe",
    isCurrent: () => true,
    ...overrides,
  };
}

describe("bounded acquisition assessment", () => {
  it("does not claim a dry path through a head-blocking descent overhang", () => {
    const passable = new Set(["0,2,0", "0,3,0", "1,1,0", "1,2,0"]);
    const result = assessResource(
      { ...candidate, position: { x: 2, y: 1, z: 0 } },
      source({
        position: () => ({ x: 0, y: 2, z: 0 }),
        readBlock: (p) => ({
          name: passable.has(`${p.x},${p.y},${p.z}`) ? "air" : "stone",
          solid: !passable.has(`${p.x},${p.y},${p.z}`),
        }),
      }),
      new AbortController().signal,
    );
    expect(result.reachability).toBe("unknown");
    expect(result.estimatedHorizontalTravel).toBeNull();
  });
  it("derives a real dry path estimate without forcing a nearest target", () => {
    const result = assessResource(candidate, source(), new AbortController().signal);
    expect(result).toMatchObject({
      candidateId: "current",
      reachability: "yes",
      estimatedHorizontalTravel: 3,
      additionalBlockChanges: 0,
      requiredTool: "stone_pickaxe",
    });
    const farther = assessResource(
      { ...candidate, candidateId: "farther", position: { x: 6, y: 1, z: 0 }, distance: 6 },
      source(),
      new AbortController().signal,
    );
    expect(farther.candidateId).toBe("farther");
    expect(farther.estimatedHorizontalTravel).toBe(5);
  });
  it("treats a blocked underground candidate as unknown rather than never mineable", () => {
    const result = assessResource(
      candidate,
      source({ readBlock: (p) => ({ name: "stone", solid: p.x !== 0 || p.y === 0 }) }),
      new AbortController().signal,
    );
    expect(result.reachability).toBe("unknown");
    expect(result.additionalBlockChanges).toBeNull();
    expect(result.reasonCode).toBe("NO_DRY_PATH");
  });
  it("stops at the node budget without a pretend path", () => {
    let reads = 0;
    const result = assessResource(
      { ...candidate, position: { x: 10000, y: 1, z: 0 } },
      source({
        readBlock: (p) => {
          reads++;
          return { name: p.y === 0 ? "stone" : "air", solid: p.y === 0 };
        },
      }),
      new AbortController().signal,
      { maxNodes: 3 },
    );
    expect(result.reachability).toBe("unknown");
    expect(result.estimatedHorizontalTravel).toBeNull();
    expect(result.reasonCode).toBe("PATH_BOUND");
    expect(reads).toBeLessThan(200);
  });
  it("stops at the time bound and respects cancellation", () => {
    let now = 0;
    expect(
      assessResource(candidate, source(), new AbortController().signal, { now: () => (now += 100) })
        .reasonCode,
    ).toBe("PATH_BOUND");
    const c = new AbortController();
    c.abort();
    expect(() => assessResource(candidate, source(), c.signal)).toThrow();
  });
  it("reports confirmed lava, while never presenting unexamined hazards as safe", () => {
    const result = assessResource(
      candidate,
      source({
        readBlock: (p) =>
          p.x === 5
            ? { name: "lava", solid: false }
            : { name: p.y === 0 ? "stone" : "air", solid: p.y === 0 },
      }),
      new AbortController().signal,
    );
    expect(result.dangers).toContain("lava");
    expect(result.hazardsKnown).toBe("unknown");
  });
  it("rejects a stale session before reading or changing any path state", () => {
    let reads = 0;
    expect(() =>
      assessResource(
        candidate,
        source({
          isCurrent: () => false,
          readBlock: () => {
            reads++;
            return null;
          },
        }),
        new AbortController().signal,
      ),
    ).toThrow("RESOURCE_REFERENCE_STALE");
    expect(reads).toBe(0);
  });
});
