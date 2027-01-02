import { Vec3 } from "vec3";
import { expect, it, vi } from "vitest";
import {
  createWorldSnapshot,
  placementLandmarks,
} from "../../src/minecraft/mineflayerObservation.js";

import { buildOwnerIntentTurn, type OwnerIntentContext } from "../../src/companion/intentRouter.js";
import { buildLocalFollowUp } from "../../src/companion/localDialogue.js";
import { createDefaultCompanionProfile } from "../../src/profile/profileSchema.js";

function view(cells: Record<number, string>, stock = false) {
  const blockAt = vi.fn((cell: Vec3) => {
    const name = cells[-cell.z] ?? "air";
    if (name === "unloaded") return null;
    if (name === "lost") throw new Error("world disconnected");
    return { name, position: cell.clone() };
  });
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62 },
    inventory: { items: () => (stock ? [{ name: "dirt", count: 1 }] : []) },
    entities: {},
    players: {},
    health: 20,
    food: 20,
    time: { timeOfDay: 1200 },
    blockAt,
  };
  const snapshot = (observe = false) =>
    createWorldSnapshot(bot as never, "Owner", {
      hostileEntityIds: new Set(),
      droppedItemEntityIds: new Set(),
      observePlacement: observe,
    });
  return { bot, blockAt, snapshot };
}

it("only reads loaded cells for a requested empty-inventory dialogue observation", () => {
  const { snapshot, blockAt } = view({ 3: "red_wool" });
  const usual = snapshot();
  expect(blockAt).not.toHaveBeenCalled();
  const current = snapshot(true);
  expect(blockAt).toHaveBeenCalledTimes(4);
  expect(placementLandmarks(current)).toEqual([
    { name: "red_wool", position: { x: 0, y: 65, z: -3 } },
  ]);
  expect(current.nearbyBlocks).toBeUndefined();
  expect(JSON.stringify(current)).toBe(JSON.stringify(usual));
  expect(placementLandmarks(usual)).toBeUndefined();
  expect(placementLandmarks({ ...current })).toBeUndefined();
  expect(placementLandmarks({ ...current, nearbyBlocks: [] })).toEqual([]);
  const stocked = view({ 3: "red_wool" }, true);
  expect(placementLandmarks(stocked.snapshot(true))).toBeUndefined();
  expect(stocked.blockAt).not.toHaveBeenCalled();
});

it.each(["unloaded", "lost", "glass", "water", "dirt"])(
  "stops a placement observation at %s",
  (name) => {
    const { snapshot, blockAt } = view({ 2: name, 3: "red_wool" });
    expect(placementLandmarks(snapshot(true))).toBeUndefined();
    expect(blockAt).toHaveBeenCalledTimes(3);
  },
);

it("never reads far blocks or guesses which side of a grid edge the bot faces", () => {
  const { snapshot, blockAt, bot } = view({ 9: "stone" });
  expect(placementLandmarks(snapshot(true))).toBeUndefined();
  expect(blockAt.mock.calls.length).toBeLessThanOrEqual(9);
  blockAt.mockClear();
  bot.entity.position.x = 1;
  expect(placementLandmarks(snapshot(true))).toBeUndefined();
  expect(blockAt).not.toHaveBeenCalled();
});

it.each(["blue_wool", "red_wool"])("uses %s only as a direction cue for dialogue", async (name) => {
  const { snapshot } = view({ 3: name });
  const world = snapshot(true);
  const context: OwnerIntentContext = {
    mode: "friend",
    ownerMessage: "Please make a blue square.",
    activeTask: null,
    memories: [],
    profile: {
      ...createDefaultCompanionProfile("00000000-0000-4000-8000-000000000002"),
      language: "zh-CN",
    },
    world,
    dialogue: {
      speaker: "owner",
      preferences: {},
      hasNewEvidence: true,
      recent: [
        { role: "owner", text: "There is room for a new design here." },
        { role: "companion", text: "明白了。" },
      ],
    },
  };
  const follow = buildLocalFollowUp(context, buildOwnerIntentTurn(context));
  if (!follow) throw new Error("Expected a placement review");
  const complete = async (prompt: string) =>
    JSON.stringify(prompt.includes("唯一字段 purpose") ? { purpose: "place" } : { kind: "review" });
  const result = JSON.parse(await follow(complete, complete));
  expect(result.kind).toBe("clarify");
  expect(result).not.toHaveProperty("task");
  expect(result.question).toContain(
    name === "blue_wool" ? "视线方向有蓝色羊毛，我会保留原样" : "还没核实可用来源",
  );
  expect(result.question).toMatch(/背包是空的.*只查不挖/u);
  expect(result.question).not.toMatch(/可直接用|我去挖|已经收集|红色羊毛/u);
  expect(world.nearbyBlocks).toBeUndefined();
  expect(world.inventorySummary).toEqual([]);
});
