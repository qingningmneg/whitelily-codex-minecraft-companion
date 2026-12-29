import { describe, expect, it } from "vitest";
import { HouseShelter } from "../../src/companion/houseShelter.js";
import { reachable } from "../../src/companion/houseConstruction.js";
import type { Vec3 } from "../../src/domain/types.js";

const p = (x: number, y: number, z: number) => ({ x, y, z });
const owner = p(-42.5, 63, -14.5);
// Opposite sub-cell offsets distinguish an exact ray tie from a clipped corner.
const current = p(-40.5 + 2 ** -44, 63, -14.5);
const alternative = p(-40.5 - 2 ** -44, 63, -15.35);
const wanted = p(-42, 63, -14);
const other = p(-41, 63, -16);
const support = p(-42, 62, -14);
const job = { target: { position: wanted, block: "oak_planks" }, support };

function fixture() {
  let feet = current;
  let depleted = false;
  let pauseAfterWalk = false;
  let movedBeforePlace = false;
  let count = 10;
  let placed = false;
  let changed = false;
  const moves: Vec3[] = [];
  const placements: Vec3[] = [];
  const read = ({ x, y, z }: Vec3) => {
    const key = x + "," + z;
    const wall = ["-44,-16", "-44,-15", "-44,-14", "-43,-16", "-42,-16"].includes(key);
    const raised = ["-41,-14", "-42,-13", "-41,-13"].includes(key);
    const name =
      y < 63 || (raised && y === 63)
        ? "sand"
        : (wall && y <= 65) || (placed && x === -42 && z === -14 && y === 63)
          ? "oak_planks"
          : changed && x === -41 && z === -16 && y === 64
            ? "stone"
            : "air";
    return { name, clear: name === "air", ground: name !== "air", sky: 15 };
  };
  const shelter = new HouseShelter(
    async () => true,
    () => true,
    () => {},
  );
  Object.assign(shelter, { centre: p(-43, 63, -15), boards: true, placed: 15 });
  const spawn = p(100, 63, 100);
  const ctx = {
    ownerUsername: "Owner",
    worldGeneration: 1,
    signal: new AbortController().signal,
    isCurrent: () => true,
    taskLease: {},
    taskController: {
      isLeaseLive: () => true,
      allowsTaskAction: () => true,
      budgetSnapshot: () => ({
        limits: { maxToolCalls: 120, maxBlockChanges: 25, maxHorizontalTravel: 120 },
        toolCalls: depleted ? 110 : 0,
        blockChanges: 0,
        horizontalTravel: 0,
      }),
    },
    budget: {
      snapshot: () => ({ active: false, attemptedPlaceCount: 0 }),
      begin: () => ({}),
      end: () => {},
      consume: () => ({ ok: true }),
      checkLease: () => ({ ok: true }),
      recordHorizontalTravel: () => {},
      unconfirmedTravel: () => 0,
    },
    minecraft: {
      journeyCell: read,
      probeDryPath: () => {},
      followPositions: () => ({ bot: feet, owner }),
      snapshot: async () => ({
        health: 20,
        weather: "clear",
        timeOfDay: 3000,
        nearbyHostiles: [],
        worldSpawn: spawn,
        botPosition: feet,
        ownerPosition: owner,
        inventorySummary: [
          { name: "oak_door", count: 3 },
          { name: "oak_planks", count },
        ],
      }),
      inspectBlock: async (position: Vec3) => ({ position, name: read(position).name }),
    },
    safetyContextProvider: async () => ({ spawn, owner }),
    executor: {
      isBusy: () => false,
      execute: async (
        action: { kind: string; position: Vec3 },
        _: unknown,
        fence: { roadStillSafe: () => boolean },
      ) => {
        if (action.kind === "move_to") {
          moves.push(action.position);
          if (moves.length > 1) throw Error("repeated trip");
          feet = alternative;
          depleted = pauseAfterWalk;
        } else if (action.kind === "place_block") {
          if (movedBeforePlace) feet = current;
          if (!fence.roadStillSafe()) return { status: "failed" };
          placements.push(action.position);
          placed = true;
          count--;
          depleted = true;
        }
        return { status: "completed" };
      },
    },
  } as unknown as Parameters<HouseShelter["build"]>[0];
  return {
    read,
    moves,
    placements,
    shelter,
    build: () => shelter.build(ctx),
    resume: () => {
      depleted = false;
    },
    low: () => {
      pauseAfterWalk = true;
    },
    shift: () => {
      movedBeforePlace = true;
    },
    obstruct: () => {
      changed = true;
    },
  };
}

describe("shelter sight at a raised sand corner", () => {
  it("keeps the offset blocked ray distinct from the clear ideal center", () => {
    const f = fixture();
    expect(reachable(f.read, current, job)).toBe(false);
    expect(reachable(f.read, p(-40.5, 63, -14.5), job)).toBe(true);
    expect(reachable(f.read, alternative, job)).toBe(true);
  });
  it.each([false, true])(
    "uses the visible landing without returning to the blind corner, pause=%s",
    async (pause) => {
      const f = fixture();
      if (pause) {
        f.low();
        expect(await f.build()).toContain("15/24");
        expect(f.placements).toEqual([]);
        f.resume();
      }
      expect(await f.build()).toContain("16/24");
      expect(f.moves).toEqual([other]);
      expect(f.placements).toEqual([wanted]);
      expect(f.shelter.active).toBe(true);
    },
  );
  it("rechecks a newly blocked landing after pausing without going back to the blind stand", async () => {
    const f = fixture();
    f.low();
    expect(await f.build()).toContain("15/24");
    f.obstruct();
    f.resume();
    await f.build();
    expect(f.moves).toEqual([other]);
    expect(f.placements).toEqual([]);
    expect(f.shelter.active).toBe(false);
  });
  it("rejects a changed landing at dispatch", async () => {
    const f = fixture();
    f.shift();
    await f.build();
    expect(f.moves).toEqual([other]);
    expect(f.placements).toEqual([]);
    expect(f.shelter.active).toBe(false);
  });
});
