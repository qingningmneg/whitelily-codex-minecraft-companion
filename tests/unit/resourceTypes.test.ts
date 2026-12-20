import { describe, expect, it } from "vitest";
import {
  acquisitionAssessmentSchema,
  inventoryViewSchema,
  recipeQueryResultSchema,
  resourceCandidateSchema,
  resourceGoalSchema,
  resourceSearchPageSchema,
  searchResourcesInputSchema,
} from "../../src/resources/resourceTypes.js";
import {
  expandResourceSelector,
  matchesResourceSelector,
} from "../../src/resources/resourceCatalog.js";

const input = {
  selector: { group: "iron_ore" },
  scope: "loaded",
  radius: null,
  maxResults: 32,
  cursor: null,
};
const candidate = {
  candidateId: "opaque",
  blockName: "wheat",
  position: { x: -80, y: 64, z: 4 },
  properties: { age: 3 },
  distance: 80,
  exposed: "unknown",
};

describe("trusted resource contracts", () => {
  it("rejects extra fields including selector fields and unloaded scope", () => {
    for (const value of [
      { ...input, loadChunks: true },
      { ...input, scope: "unloaded" },
      { ...input, selector: { group: "iron_ore", names: ["iron_ore"] } },
      { ...input, selector: { names: ["iron_ore"], admin: true } },
    ])
      expect(searchResourcesInputSchema.safeParse(value).success).toBe(false);
  });
  it("accepts loaded null radius and the explicit 1024 boundary", () => {
    expect(searchResourcesInputSchema.safeParse(input).success).toBe(true);
    expect(searchResourcesInputSchema.safeParse({ ...input, radius: 1024 }).success).toBe(true);
    for (const radius of [0, 1025, 1.5, Infinity]) {
      expect(searchResourcesInputSchema.safeParse({ ...input, radius }).success).toBe(false);
    }
  });
  it("limits names to 1..8 valid identifiers and rejects duplicates", () => {
    for (const names of [
      [],
      Array(9).fill("wheat"),
      ["Wheat"],
      ["../secret"],
      ["wheat", "wheat"],
    ]) {
      expect(searchResourcesInputSchema.safeParse({ ...input, selector: { names } }).success).toBe(
        false,
      );
    }
    expect(
      searchResourcesInputSchema.safeParse({
        ...input,
        selector: { names: ["minecraft:iron_ore"] },
      }).success,
    ).toBe(true);
  });
  it("bounds page size and opaque references", () => {
    for (const maxResults of [0, 33, 1.5]) {
      expect(searchResourcesInputSchema.safeParse({ ...input, maxResults }).success).toBe(false);
    }
    expect(searchResourcesInputSchema.safeParse({ ...input, maxResults: 1 }).success).toBe(true);
    expect(
      searchResourcesInputSchema.safeParse({ ...input, cursor: "x".repeat(129) }).success,
    ).toBe(false);
  });
  it("preserves real crop age rather than forcing mature state", () => {
    expect(resourceCandidateSchema.parse(candidate).properties.age).toBe(3);
    expect(matchesResourceSelector({ group: "wheat" }, candidate)).toBe(true);
    expect(matchesResourceSelector({ group: "mature_wheat" }, candidate)).toBe(false);
    expect(
      matchesResourceSelector({ group: "mature_wheat" }, { ...candidate, properties: { age: 7 } }),
    ).toBe(true);
    expect(
      matchesResourceSelector(
        { group: "mature_wheat" },
        { ...candidate, properties: { age: "7" } },
      ),
    ).toBe(true);
    for (const age of ["07", "7.0", " 7", "7 ", "8", true, ""]) {
      expect(
        matchesResourceSelector({ group: "mature_wheat" }, { ...candidate, properties: { age } }),
      ).toBe(false);
    }
  });
  it("expands registry-backed ore variants without inventing missing blocks", () => {
    const names = new Set([
      "wheat",
      "iron_ore",
      "deepslate_iron_ore",
      "coal_ore",
      "deepslate_coal_ore",
    ]);
    expect(expandResourceSelector({ group: "iron_ore" }, names)).toEqual([
      "iron_ore",
      "deepslate_iron_ore",
    ]);
    expect(expandResourceSelector({ group: "coal_ore" }, names)).toEqual([
      "coal_ore",
      "deepslate_coal_ore",
    ]);
    expect(expandResourceSelector({ names: ["minecraft:iron_ore"] }, names)).toEqual(["iron_ore"]);
    expect(() => expandResourceSelector({ group: "iron_ore" }, new Set(["iron_ore"]))).toThrow(
      "RESOURCE_QUERY_UNAVAILABLE",
    );
    expect(() => expandResourceSelector({ names: ["custom_ore"] }, names)).toThrow(
      "RESOURCE_QUERY_UNAVAILABLE",
    );
  });
  it("rejects false complete claims and malformed resource facts", () => {
    const page = {
      status: "partial",
      candidates: [],
      coverage: { loadedColumnsAtStart: 2, scannedBlocks: 65536, complete: false },
      nextCursor: "cursor",
      observedAt: "2026-10-15T00:00:00.000Z",
    };
    expect(resourceSearchPageSchema.safeParse(page).success).toBe(true);
    expect(resourceSearchPageSchema.safeParse({ ...page, nextCursor: null }).success).toBe(false);
    expect(
      resourceSearchPageSchema.safeParse({
        ...page,
        coverage: { ...page.coverage, complete: true },
      }).success,
    ).toBe(false);
    expect(resourceSearchPageSchema.safeParse({ ...page, status: "ready" }).success).toBe(false);
    expect(
      resourceCandidateSchema.safeParse({ ...candidate, position: { x: NaN, y: 64, z: 0 } })
        .success,
    ).toBe(false);
    expect(resourceCandidateSchema.safeParse({ ...candidate, distance: -1 }).success).toBe(false);
  });
  it("keeps unknown assessments and incomplete inventory explicit", () => {
    expect(
      acquisitionAssessmentSchema.safeParse({
        candidateId: "opaque",
        reachability: "unknown",
        reasonCode: "PATH_BOUND",
        estimatedHorizontalTravel: null,
        additionalBlockChanges: null,
        requiredTool: null,
        dangers: [],
        hazardsKnown: "unknown",
      }).success,
    ).toBe(true);
    expect(
      inventoryViewSchema.safeParse({
        items: [{ name: "wheat_seeds", count: 4 }],
        equipment: [],
        complete: false,
        observedAt: "2026-10-15T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      inventoryViewSchema.safeParse({
        items: [{ name: "wheat", count: -1 }],
        equipment: [],
        complete: true,
        observedAt: "2026-10-15T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });
  it("forbids pretending SDK recipes are server verified", () => {
    const option = {
      recipeId: "recipe",
      source: "sdk_registry",
      serverVerified: false,
      resultName: "bread",
      outputPerCraft: 1,
      craftCount: 2,
      requiresTable: true,
      ingredients: [{ name: "wheat", required: 6, available: 2, missing: 4 }],
    };
    expect(
      recipeQueryResultSchema.safeParse({ status: "ready", options: [option], truncated: false })
        .success,
    ).toBe(true);
    expect(
      recipeQueryResultSchema.safeParse({
        status: "ready",
        options: [{ ...option, serverVerified: true }],
        truncated: false,
      }).success,
    ).toBe(false);
  });

  it("rejects contradictory ingredient deficits", () => {
    const option = {
      recipeId: "recipe",
      source: "sdk_registry",
      serverVerified: false,
      resultName: "bread",
      outputPerCraft: 1,
      craftCount: 2,
      requiresTable: true,
      ingredients: [{ name: "wheat", required: 6, available: 2, missing: 0 }],
    };
    expect(
      recipeQueryResultSchema.safeParse({ status: "ready", options: [option], truncated: false })
        .success,
    ).toBe(false);
  });
  it("protects readonly fact collections", () => {
    const parsed = searchResourcesInputSchema.parse({ ...input, selector: { names: ["wheat"] } });
    if (!("names" in parsed.selector)) throw new Error("test fixture selector mismatch");
    expect(Object.isFrozen(parsed.selector.names)).toBe(true);
    expect(Object.isFrozen(resourceCandidateSchema.parse(candidate).properties)).toBe(true);
  });
  it("strictly bounds resource goals and rejects natural language conditions", () => {
    const goal = { itemName: "bread", count: 3, origin: "self_craft", maintenance: "restore_crop" };
    expect(resourceGoalSchema.safeParse(goal).success).toBe(true);
    for (const count of [0, 65, 2.5])
      expect(resourceGoalSchema.safeParse({ ...goal, count }).success).toBe(false);
    expect(resourceGoalSchema.safeParse({ ...goal, when: "tomorrow" }).success).toBe(false);
  });
});
