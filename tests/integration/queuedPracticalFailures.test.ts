import { afterEach, expect, it, vi } from "vitest";
import type { GameAction } from "../../src/domain/types.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const noWater =
  "no suitable nearby water for fishing. Fishing rod equipped. no exposed water observed within 25 blocks.";
const grounded = "fishing bobber landed on dry ground. Fishing rod equipped. Reel requested.";
const legacy = "RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED";
const fish = { kind: "fish" } as const;
const harvest = {
  kind: "harvest_crop",
  cropName: "wheat",
  position: { x: 20, y: 64, z: 1 },
} as const;
const execution = (status: "active" | "stopped") =>
  JSON.stringify({ status, reply: "", memoryCandidates: [] });
const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));

async function setup() {
  const decision = JSON.stringify({
    kind: "start_task",
    naturalReply: null,
    task: {
      goal: "获取食材",
      allowedActions: [
        "get_state",
        "find_blocks",
        "fish",
        "equip_item",
        "approach_food_fish",
        "attack_food_fish",
        "smelt_item",
        "jump",
        "harvest_crop",
        "dig_block",
      ],
      requestedLimits: {},
    },
    memoryCandidates: [],
  });
  const h = await createCompanionHarness({
    deferredTurns: [0, 1, 2, 3, 4],
    farmingPreferenceStatus: "allowed",
    intentResponses: [decision, decision],
    dispatchLifecycleFactory: () => ({
      prepare: async (action) =>
        action.kind === "harvest_crop" || action.kind === "dig_block"
          ? { allowed: false, reason: legacy }
          : { allowed: true, settle: async () => undefined },
    }),
  });
  active.push(h);
  h.minecraft.world.botPosition = { x: 20, y: 64, z: 0 };
  h.minecraft.world.ownerPosition = { x: 20, y: 64, z: 4 };
  h.minecraft.world.worldSpawn = { x: 0, y: 64, z: 0 };
  await h.start();
  const turns = () => h.codex.turnsFor("execution").length;
  const awaitTurn = async (count: number) =>
    vi.waitFor(() => expect(turns()).toBe(count), { interval: 10 });
  await h.emitOwnerText("帮我准备一些食材作储备");
  await awaitTurn(1);
  const batch = async (...actions: GameAction[]) => {
    const turn = turns() - 1;
    const task = h.taskController.current();
    if (!task) throw new Error("No active model task");
    h.actionQueue.enqueueBatch(
      actions.map((action) => ({
        taskLease: task.lease,
        worldGeneration: h.service.queueExecutionContext()!.worldGeneration,
        action,
        summary: "准备食材",
        trustedObservationKey: "view-" + turn,
      })),
    );
    h.codex.releaseTurnResult(turn, execution("active"));
    await h.actionRunner.waitForIdle();
  };
  const stop = async () => {
    h.codex.releaseTurnResult(turns() - 1, execution("stopped"));
    await h.untilExecutionSettled();
    return h.minecraft.chatLog.at(-1);
  };
  return { h, batch, awaitTurn, turns, stop };
}

it.each([
  [noWater, /鱼竿.*水面/u],
  [grounded, /鱼漂.*冰面/u],
] as const)(
  "stops two fruitless casts despite fresh observations and re-equipping (%s)",
  async (reason, publicReason) => {
    const { h, batch, awaitTurn, turns } = await setup();
    const cast = vi.spyOn(h.minecraft, "fish").mockRejectedValue(new Error(reason));
    await batch(fish);
    await awaitTurn(2);
    await batch({ kind: "equip_item", itemName: "fishing_rod", destination: "hand" }, fish);
    await vi.waitFor(() => expect(h.taskController.current()).toBeNull(), { interval: 10 });
    await h.untilExecutionSettled();
    await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toMatch(publicReason));
    expect(h.minecraft.chatLog).toHaveLength(1);
    expect(cast).toHaveBeenCalledTimes(2);
    expect(turns()).toBe(2);
    expect(h.taskTerminalReasons).toEqual(["failed"]);
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "为什么没完成呀" });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog).toHaveLength(2), { interval: 10 });
    expect(h.minecraft.chatLog.at(-1)).toMatch(publicReason);
    expect(cast).toHaveBeenCalledTimes(2);
  },
);

it("remembers the actual legacy refusal through a later completed batch and forgets it for a new task", async () => {
  const { h, batch, awaitTurn, stop } = await setup();
  await batch(harvest);
  await awaitTurn(2);
  await batch({ kind: "jump" });
  await awaitTurn(3);
  expect(await stop()).toContain("旧补种记录");
  await h.emitOwnerText("另做一份新的食材储备");
  await awaitTurn(4);
  expect(await stop()).not.toContain("旧补种记录");
});

it("does not carry a blocked cast through a successful fishing batch", async () => {
  const { h, batch, awaitTurn, stop } = await setup();
  vi.spyOn(h.minecraft, "fish")
    .mockRejectedValueOnce(new Error(noWater))
    .mockResolvedValueOnce({ added: [{ name: "cod", count: 1 }], removed: [] })
    .mockRejectedValueOnce(new Error(grounded));
  await batch(fish);
  await awaitTurn(2);
  await batch(fish);
  await awaitTurn(3);
  await batch(fish);
  await awaitTurn(4);
  expect(await stop()).toMatch(/鱼漂.*冰面/u);
});

it("keeps the verified fishing failure if the model returns two invalid replans", async () => {
  const { h, batch, awaitTurn } = await setup();
  vi.spyOn(h.minecraft, "fish").mockRejectedValue(new Error(noWater));
  await batch(fish);
  await awaitTurn(2);
  h.codex.releaseTurnResult(1, "{}");
  await awaitTurn(3);
  h.codex.releaseTurnResult(2, "{}");
  await h.untilExecutionSettled();
  expect(h.minecraft.chatLog).toHaveLength(1);
  expect(h.minecraft.chatLog[0]).toMatch(/鱼竿.*水面/u);
  expect(h.taskController.current()).toBeNull();
});

it("leaves a missing rod to the equipment workflow without repeating the old water diagnosis", async () => {
  const { h, batch, awaitTurn, stop } = await setup();
  vi.spyOn(h.minecraft, "fish")
    .mockRejectedValueOnce(new Error(noWater))
    .mockRejectedValueOnce(new Error("missing fishing_rod in inventory"));
  await batch(fish);
  await awaitTurn(2);
  await batch(fish);
  await awaitTurn(3);
  expect(h.codex.turnsFor("execution")[2]?.text).toContain(
    '"reason":"Error: missing fishing_rod in inventory"',
  );
  expect(await stop()).not.toContain("鱼竿已经装备好了");
});

it("routes a second protected wheat harvest through the review page without retrying", async () => {
  const { h, batch, awaitTurn, turns } = await setup();
  await batch(harvest);
  await awaitTurn(2);
  await batch({ kind: "dig_block", blockName: "wheat", position: harvest.position });
  await h.untilExecutionSettled();
  await vi.waitFor(() => expect(h.minecraft.chatLog.at(-1)).toContain("旧补种记录"), {
    interval: 10,
  });
  expect(h.minecraft.chatLog).toHaveLength(1);
  expect(turns()).toBe(2);
  expect(h.taskController.current()).toBeNull();
});
