import { describe, expect, it } from "vitest";
import {
  validateBlockPlan,
  type BlockPlanValidationInput,
} from "../../src/actions/blockPlanValidator.js";
import type { GameAction } from "../../src/domain/types.js";

function input(actions: readonly GameAction[]): BlockPlanValidationInput {
  return {
    actions,
    allowedActions: ["dig_block", "place_block"],
    allowedDigMaterials: ["stone", "dirt"],
    allowedPlaceMaterials: ["oak_planks", "torch"],
    trustedBlocks: [
      { name: "stone", position: { x: 2, y: 63, z: 2 } },
      { name: "stone", position: { x: 3, y: 64, z: 3 } },
    ],
    snapshot: {
      botPosition: { x: 0, y: 64, z: 0 },
      ownerPosition: { x: 8, y: 64, z: 8 },
      nearbyEntities: [],
    },
    safetyContext: {
      spawn: { x: -100, y: 64, z: -100 },
      owner: { x: 8, y: 64, z: 8 },
    },
    authorization: {
      center: { x: 0, y: 64, z: 0 },
      maxHorizontalDistance: 64,
      minY: -64,
      maxY: 319,
    },
  };
}

describe("validateBlockPlan", () => {
  it("rejects a dangerous placement before any action can be admitted", () => {
    expect(
      validateBlockPlan(
        input([
          {
            kind: "place_block",
            blockName: "minecraft:tnt",
            position: { x: 2, y: 64, z: 2 },
          },
        ]),
      ),
    ).toEqual({ ok: false, reason: "dangerous block material" });
  });

  it("rejects a placement that intersects the owner's occupied block", () => {
    expect(
      validateBlockPlan(
        input([
          {
            kind: "place_block",
            blockName: "oak_planks",
            position: { x: 8, y: 64, z: 8 },
          },
        ]),
      ),
    ).toEqual({ ok: false, reason: "plan collides with owner" });
  });

  it("rejects more than 256 block changes", () => {
    const actions = Array.from({ length: 257 }, (_, index): GameAction => ({
      kind: "dig_block",
      blockName: "stone",
      position: { x: index, y: 63, z: 0 },
    }));

    expect(validateBlockPlan(input(actions))).toEqual({
      ok: false,
      reason: "block plan exceeds change limit",
    });
  });

  it.each([
    { x: Number.NaN, y: 64, z: 0 },
    { x: 1.5, y: 64, z: 0 },
    { x: 65, y: 64, z: 0 },
    { x: 0, y: 320, z: 0 },
  ])("rejects an invalid or unauthorized block coordinate %#", (position) => {
    const decision = validateBlockPlan(
      input([{ kind: "place_block", blockName: "oak_planks", position }]),
    );

    expect(decision.ok).toBe(false);
    expect(decision).toEqual(
      Number.isFinite(position.x) && Number.isInteger(position.x)
        ? { ok: false, reason: "block plan is outside authorized range" }
        : { ok: false, reason: "block plan coordinate is invalid" },
    );
  });

  it("rejects an action or material missing from the task allowlists", () => {
    expect(
      validateBlockPlan({
        ...input([{ kind: "dig_block", blockName: "stone", position: { x: 3, y: 64, z: 3 } }]),
        allowedActions: ["place_block"],
      }),
    ).toEqual({ ok: false, reason: "tool action is not allowed" });
    expect(
      validateBlockPlan(
        input([
          { kind: "place_block", blockName: "birch_planks", position: { x: 2, y: 64, z: 2 } },
        ]),
      ),
    ).toEqual({ ok: false, reason: "block material is not allowed" });
  });

  it("rejects block changes inside spawn protection", () => {
    const value = input([
      { kind: "place_block", blockName: "oak_planks", position: { x: 2, y: 64, z: 2 } },
    ]);

    expect(
      validateBlockPlan({
        ...value,
        safetyContext: { ...value.safetyContext, spawn: { x: 0, y: 64, z: 0 } },
      }),
    ).toEqual({ ok: false, reason: "plan enters spawn protection" });
  });

  it("rejects changes intersecting any visible player's body", () => {
    const value = input([
      { kind: "place_block", blockName: "oak_planks", position: { x: 4, y: 65, z: 4 } },
    ]);

    expect(
      validateBlockPlan({
        ...value,
        snapshot: {
          ...value.snapshot,
          nearbyEntities: [{ id: 12, kind: "player", position: { x: 4.2, y: 64, z: 4.8 } }],
        },
      }),
    ).toEqual({ ok: false, reason: "plan collides with visible player" });
  });

  it("reports a missing observation before checking the dig allowlist without bypassing it", () => {
    const plan = input([
      { kind: "dig_block", blockName: "stone", position: { x: 3, y: 64, z: 3 } },
    ]);
    expect(validateBlockPlan({ ...plan, allowedDigMaterials: [], trustedBlocks: [] })).toEqual({
      ok: false,
      reason: "dig target was not observed",
    });
    expect(validateBlockPlan({ ...plan, allowedDigMaterials: [] })).toEqual({
      ok: false,
      reason: "block material is not allowed",
    });
  });

  it("rejects an occupied placement unless the plan clears it first", () => {
    const position = { x: 2, y: 64, z: 2 };
    const action: GameAction = { kind: "place_block", blockName: "oak_planks", position };
    const base = input([action]);
    const plan = { ...base, trustedBlocks: [...base.trustedBlocks, { name: "stone", position }] };
    expect(validateBlockPlan(plan)).toEqual({ ok: false, reason: "placement target is occupied" });
    expect(
      validateBlockPlan({
        ...plan,
        actions: [{ kind: "dig_block", blockName: "stone", position }, action],
      }),
    ).toEqual({ ok: true, blockChanges: 2 });
  });

  it("rejects duplicate placements at one coordinate", () => {
    expect(
      validateBlockPlan(
        input([
          { kind: "place_block", blockName: "oak_planks", position: { x: 2, y: 64, z: 2 } },
          { kind: "place_block", blockName: "torch", position: { x: 2, y: 64, z: 2 } },
        ]),
      ),
    ).toEqual({ ok: false, reason: "duplicate block placement" });
  });

  it("requires planned supports to be placed before dependent blocks", () => {
    const upper: GameAction = {
      kind: "place_block",
      blockName: "oak_planks",
      position: { x: 2, y: 65, z: 2 },
    };
    const lower: GameAction = {
      kind: "place_block",
      blockName: "oak_planks",
      position: { x: 2, y: 64, z: 2 },
    };

    expect(validateBlockPlan(input([upper, lower]))).toEqual({
      ok: false,
      reason:
        "block placement needs an observed adjacent solid support block. Use an authorized inspect_block or find_blocks query to observe the support first",
    });
    expect(validateBlockPlan(input([lower, upper]))).toEqual({ ok: true, blockChanges: 2 });
  });

  it("rejects a minimum-layer placement over air without trusted solid support", () => {
    const value = input([
      {
        kind: "place_block",
        blockName: "oak_planks",
        position: { x: 10, y: 65, z: 10 },
      },
    ]);

    expect(validateBlockPlan({ ...value, trustedBlocks: [] })).toEqual({
      ok: false,
      reason:
        "block placement needs an observed adjacent solid support block. Use an authorized inspect_block or find_blocks query to observe the support first",
    });
  });

  it("requires each dig target and material to match trusted observations", () => {
    expect(
      validateBlockPlan(
        input([{ kind: "dig_block", blockName: "stone", position: { x: 7, y: 63, z: 7 } }]),
      ),
    ).toEqual({ ok: false, reason: "dig target was not observed" });
    expect(
      validateBlockPlan(
        input([{ kind: "dig_block", blockName: "dirt", position: { x: 3, y: 64, z: 3 } }]),
      ),
    ).toEqual({ ok: false, reason: "dig target material changed" });
  });
});
