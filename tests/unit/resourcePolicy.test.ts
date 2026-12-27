import { describe, expect, it } from "vitest";
import {
  evaluateHarvestPolicy,
  type HarvestPolicyInput,
} from "../../src/resources/resourcePolicy.js";

const base: HarvestPolicyInput = {
  resourceKind: "wheat",
  goalMode: "normal_harvest",
  observedSeeds: 4,
  outstandingPlots: 0,
  bootstrapAttempts: 0,
  plantingAuthorized: true,
  remainingBudget: {
    toolCalls: 128,
    blockChanges: 256,
    horizontalTravel: 1024,
    durationMs: 1200000,
    dangerousOperations: 8,
  },
};

describe("renewable resource stewardship policy", () => {
  it("requires ordinary wheat restoration while ore is consumed without spawning it back", () => {
    expect(evaluateHarvestPolicy(base)).toEqual({
      allowed: true,
      reasonCode: null,
      requiredRestoration: "replant",
      reservedBlockChanges: 2,
    });
    expect(
      evaluateHarvestPolicy({
        ...base,
        resourceKind: "ore",
        plantingAuthorized: false,
        outstandingPlots: 1,
      }),
    ).toEqual({
      allowed: true,
      reasonCode: null,
      requiredRestoration: "none",
      reservedBlockChanges: 1,
    });
  });
  it("blocks expansion while even one ordinary wheat plot remains unrestored", () => {
    expect(evaluateHarvestPolicy({ ...base, outstandingPlots: 1 })).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_RESTORATION_OUTSTANDING",
    });
  });
  it("allows one zero-seed bootstrap at a time and requires a restored plot before another", () => {
    for (const bootstrapAttempts of [0, 1, 2]) {
      expect(evaluateHarvestPolicy({ ...base, observedSeeds: 0, bootstrapAttempts })).toMatchObject(
        { allowed: true, reservedBlockChanges: 2 },
      );
      expect(
        evaluateHarvestPolicy({ ...base, observedSeeds: 0, bootstrapAttempts, outstandingPlots: 1 })
          .allowed,
      ).toBe(false);
    }
    expect(
      evaluateHarvestPolicy({ ...base, observedSeeds: 0, bootstrapAttempts: 3 }),
    ).toMatchObject({ allowed: false, reasonCode: "RESOURCE_BOOTSTRAP_LIMIT" });
    expect(evaluateHarvestPolicy({ ...base, observedSeeds: 1, bootstrapAttempts: 3 }).allowed).toBe(
      true,
    );
  });
  it("never treats restoration policy as planting permission", () => {
    expect(evaluateHarvestPolicy({ ...base, plantingAuthorized: false })).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_REPLANT_PERMISSION_REQUIRED",
    });
  });
  it("requires the two-change restoration floor and enough counted calls and time, not extra budget", () => {
    expect(
      evaluateHarvestPolicy({
        ...base,
        remainingBudget: { ...base.remainingBudget, blockChanges: 2, toolCalls: 2 },
      }).allowed,
    ).toBe(true);
    for (const changes of [{ blockChanges: 1 }, { toolCalls: 1 }, { durationMs: 0 }])
      expect(
        evaluateHarvestPolicy({
          ...base,
          remainingBudget: { ...base.remainingBudget, ...changes },
        }),
      ).toMatchObject({ allowed: false, reasonCode: "RESOURCE_BUDGET_INSUFFICIENT" });
  });
  it("permits trusted explicit clearing without inventing a restoration obligation", () => {
    expect(
      evaluateHarvestPolicy({
        ...base,
        goalMode: "clear_plot",
        observedSeeds: 0,
        plantingAuthorized: false,
        outstandingPlots: 1,
        bootstrapAttempts: 3,
        remainingBudget: { ...base.remainingBudget, blockChanges: 1, toolCalls: 1 },
      }),
    ).toEqual({
      allowed: true,
      reasonCode: null,
      requiredRestoration: "none",
      reservedBlockChanges: 1,
    });
    expect(
      evaluateHarvestPolicy({ ...base, goalMode: "location_hint" } as unknown as HarvestPolicyInput)
        .allowed,
    ).toBe(false);
  });
  it("fails closed on malformed counts, authority and remaining-budget numbers", () => {
    for (const changes of [
      { observedSeeds: -1 },
      { outstandingPlots: NaN },
      { bootstrapAttempts: 1.5 },
      { plantingAuthorized: "yes" },
      { remainingBudget: { ...base.remainingBudget, blockChanges: Infinity } },
      { remainingBudget: { ...base.remainingBudget, durationMs: -1 } },
    ])
      expect(evaluateHarvestPolicy({ ...base, ...changes } as HarvestPolicyInput)).toMatchObject({
        allowed: false,
        reasonCode: "RESOURCE_POLICY_INVALID",
      });
  });
});
