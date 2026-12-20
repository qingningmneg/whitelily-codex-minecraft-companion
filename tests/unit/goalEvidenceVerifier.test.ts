import { describe, expect, it } from "vitest";
import {
  verifyGoalEvidence,
  type GoalEvidenceInput,
} from "../../src/companion/goalEvidenceVerifier.js";

const evidence = {
  resourceGoal: { itemName: "bread", count: 3, origin: "have", maintenance: "restore_crop" },
  currentWorldGeneration: 2,
  inventoryWorldGeneration: 2,
  inventory: {
    items: [{ name: "bread", count: 3 }],
    equipment: [],
    complete: true,
    observedAt: "1970-01-01T00:00:02.000Z",
  },
  confirmedCraftCount: 0,
  outstandingPlots: 0,
  maintenanceAvailable: true,
  observationStartedAt: 1900,
  now: 2000,
} satisfies GoalEvidenceInput;
describe("trusted resource goal postconditions", () => {
  it("rejects model completion without actual items", () => {
    expect(
      verifyGoalEvidence({ ...evidence, inventory: { ...evidence.inventory, items: [] } }),
    ).toMatchObject({ status: "unverified", itemGoalMet: false });
  });
  it("reports actual bread with an outstanding restoration as partial", () => {
    expect(verifyGoalEvidence({ ...evidence, outstandingPlots: 1 })).toMatchObject({
      status: "partial",
      itemGoalMet: true,
      maintenanceGoalMet: false,
    });
  });
  it("does not launder an actual crop debt by selecting no-maintenance in the item goal", () => {
    expect(
      verifyGoalEvidence({
        ...evidence,
        resourceGoal: { ...evidence.resourceGoal, maintenance: "none" },
        outstandingPlots: 1,
      }).status,
    ).toBe("partial");
  });
  it("accepts fresh canonical holdings only after restoration is verified", () => {
    expect(
      verifyGoalEvidence({
        ...evidence,
        inventory: {
          ...evidence.inventory,
          items: [
            { name: "minecraft:bread", count: 1 },
            { name: "bread", count: 2 },
          ],
        },
      }),
    ).toEqual({
      verifiedCount: 3,
      status: "completed",
      itemGoalMet: true,
      maintenanceGoalMet: true,
      reasonCodes: [],
    });
  });
  it("does not call gifted holdings self-crafted without the original goal's successful craft evidence", () => {
    const input = {
      ...evidence,
      resourceGoal: { ...evidence.resourceGoal, origin: "self_craft" as const },
    };
    expect(verifyGoalEvidence(input)).toMatchObject({
      status: "unverified",
      itemGoalMet: false,
      reasonCodes: ["RESOURCE_CRAFT_ORIGIN_UNVERIFIED"],
    });
    expect(verifyGoalEvidence({ ...input, confirmedCraftCount: 2 }).status).toBe("unverified");
    expect(verifyGoalEvidence({ ...input, confirmedCraftCount: 3 }).status).toBe("completed");
  });
  it.each([
    { inventoryWorldGeneration: 1 },
    { inventory: { ...evidence.inventory, complete: false } },
    { inventory: { ...evidence.inventory, observedAt: "1970-01-01T00:00:01.000Z" } },
    { inventory: { ...evidence.inventory, observedAt: "1970-01-01T00:00:03.000Z" } },
  ])("refuses stale incomplete or future inventory evidence %#", (changes) => {
    expect(verifyGoalEvidence({ ...evidence, ...changes }).status).toBe("unverified");
  });
  it("does not infer zero maintenance debt from unavailable storage", () => {
    expect(verifyGoalEvidence({ ...evidence, maintenanceAvailable: false })).toMatchObject({
      status: "partial",
      itemGoalMet: true,
      maintenanceGoalMet: false,
    });
  });
  it.each([
    { resourceGoal: null },
    { resourceGoal: { ...evidence.resourceGoal, origin: "build_house" } },
    { confirmedCraftCount: -1 },
    { outstandingPlots: NaN },
    { observationStartedAt: 3000 },
    { inventory: { ...evidence.inventory, items: [{ name: "bread", count: -1 }] } },
  ])("fails closed on unavailable goals and malformed trusted evidence %#", (changes) => {
    expect(verifyGoalEvidence({ ...evidence, ...changes } as GoalEvidenceInput).status).toBe(
      "unverified",
    );
  });
});
