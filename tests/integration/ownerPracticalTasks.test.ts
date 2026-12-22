import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
async function setup(status: "unknown" | "allowed" | "denied" = "allowed", maxToolCalls = 64) {
  const h = await createCompanionHarness({
    intentResponses: [JSON.stringify({ kind: "rod_fishing", recipient: "bag" })],
    safetyPresetAllows: true,
    compatibilityVerified: true,
    farmingPreferenceStatus: status,
    readTaskLimitPreferences: async () => ({ maxToolCalls }),
    resourceMaintenance: {
      view: async () => ({
        status: "unavailable",
        outstandingPlots: 2,
        restoredPlots: 0,
        needsInspection: 0,
        reasonCodes: ["RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED"],
      }),
      invalidateActiveActions: () => {},
    },
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  game.world.inventorySummary = [
    { name: "cooked_cod", count: 4 },
    { name: "fishing_rod", count: 1 },
  ];
  async function say(message: string) {
    const start = game.chatLog.length;
    game.emit({ kind: "chat", username: "TestOwner", message });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(game.chatLog.length).toBeGreaterThan(start), {
      timeout: 2000,
      interval: 15,
    });
    return game.chatLog.slice(start).join("");
  }
  return { h, game, say };
}
it("accepts a live limit change and answers progress questions without cancelling the only cast", async () => {
  const { h, game } = await setup();
  const hook = Promise.withResolvers<void>();
  const cast = vi.spyOn(game, "fish").mockImplementation(async () => {
    await hook.promise;
    game.world.inventorySummary.push({ name: "cod", count: 1 });
    return { added: [{ name: "cod", count: 1 }], removed: [] };
  });
  try {
    expect(h.service.submitOwnerMessage("帮我钓鱼")).toBe(true);
    h.fireMergeTimers();
    await vi.waitFor(() => expect(cast).toHaveBeenCalledTimes(1));
    const task = h.taskController.current()!;
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(3);
    expect(h.service.adjustOwnerTaskLimits(task.id, { maxToolCalls: 96 }).maxToolCalls).toBe(96);
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(3);
    game.emit({ kind: "chat", username: "TestOwner", message: "钓到了吗？" });
    await vi.waitFor(() => expect(game.chatLog.at(-1)).toContain("钓鱼"));
    expect(h.taskController.current()?.id).toBe(task.id);
  } finally {
    hook.resolve();
  }
  await vi.waitFor(() => expect(game.chatLog.at(-1)).toMatch(/钓.*鳕鱼/u), { timeout: 3000 });
  expect(cast).toHaveBeenCalledTimes(1);
});
it("does not turn a multiline desktop submission into a direct instruction", async () => {
  const { h } = await setup();
  expect(h.service.submitOwnerMessage("帮我\n钓鱼")).toBe(false);
  expect(h.service.submitOwnerMessage("那种点\n东西吃吧")).toBe(false);
});
it("reports a missing rod for a fishing request even with cooked fish available", async () => {
  const { game, say } = await setup();
  game.world.inventorySummary.pop();
  expect(await say("帮我钓鱼")).toMatch(/没.*鱼竿/u);
  expect(game.calls.some((c) => c.method === "fish")).toBe(false);
});
it("stops on ice and remembers why, without repeated casts, digging or invented missing tools", async () => {
  const { game, say } = await setup();
  const cast = vi
    .spyOn(game, "fish")
    .mockRejectedValue(
      new Error(
        "no suitable nearby water for fishing. Fishing rod equipped. Do not break ice or retry here.",
      ),
    );
  expect(await say("去钓鱼吧")).toMatch(/鱼竿.*水面/u);
  expect(await say("为什么没完成呀")).toMatch(/鱼竿.*水面/u);
  expect(cast).toHaveBeenCalledTimes(1);
  expect(game.calls.some((c) => c.method === "digBlock")).toBe(false);
});
it("requires a new catch in the inventory and accounts for both observations", async () => {
  const { game, say } = await setup("allowed", 4);
  vi.spyOn(game, "fish").mockImplementation(async () => {
    // A fishing hook can release loot several server ticks before pickup.
    setTimeout(() => game.world.inventorySummary.push({ name: "cod", count: 1 }), 350);
    return { added: [{ name: "cod", count: 1 }], removed: [] };
  });
  expect(await say("帮我钓一条鱼")).toMatch(/钓.*鳕鱼/u);
  expect(game.calls.filter((c) => c.method === "equipItem")).toHaveLength(1);
});
it("does not claim a catch from pre-existing stock", async () => {
  const { game, say } = await setup();
  game.world.inventorySummary.push({ name: "cod", count: 1 });
  expect(await say("帮我钓鱼")).toMatch(/没.*鱼获/u);
});
it("reserves a verification read before equipping or casting", async () => {
  const { game, say } = await setup("allowed", 3);
  expect(await say("帮我钓鱼")).toMatch(/次数/u);
  expect(game.calls.some((c) => ["fish", "equipItem"].includes(c.method))).toBe(false);
});
it("explains the actual missing planting prerequisites without harvesting old plots", async () => {
  const { game, say } = await setup();
  const reply = await say("那种点东西吃吧");
  expect(reply).toMatch(/空耕地.*锄头.*种子.*旧补种/u);
  expect(game.calls.some((c) => c.method === "harvestCrop")).toBe(false);
  expect(await say("种菜也不行吗")).toContain("种子");
});
it("never digs for seeds or plants before receiving farming permission", async () => {
  const { game, say } = await setup("unknown");
  expect(await say("那种点东西吃吧")).toMatch(/可以.*种小麦.*？/u);
  expect(game.calls.some((c) => ["digBlock", "plantCrop", "tillSoil"].includes(c.method))).toBe(
    false,
  );
});
it("resumes a single planting lease only after a matching permission response", async () => {
  const { h, game, say } = await setup("unknown");
  expect(await say("那种点东西吃吧")).toContain("可以");
  expect(await say("可以呀")).toContain("种子");
  expect(h.currentFarmingPreferenceStatus()).toBe("allowed");
  expect(game.calls.some((c) => c.method === "findBlocks")).toBe(true);
});
it("ends the request after declining, preserving the field", async () => {
  const { game, say } = await setup("unknown");
  expect(await say("那种点东西吃吧")).toContain("可以");
  expect(await say("不行")).toContain("许可");
  expect(game.calls.some((c) => ["digBlock", "plantCrop", "tillSoil"].includes(c.method))).toBe(
    false,
  );
});
it("respects a previous refusal", async () => {
  const { game, say } = await setup("denied");
  expect(await say("帮我种点小麦")).toContain("许可");
  expect(game.calls.some((c) => ["digBlock", "plantCrop", "tillSoil"].includes(c.method))).toBe(
    false,
  );
});
