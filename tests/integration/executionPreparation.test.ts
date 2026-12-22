import { afterEach, expect, it, vi } from "vitest";
import { ModelTransportError } from "../../src/codex/modelIssue.js";
import * as references from "../../src/companion/houseReferences.js";
import type { Vec3 } from "../../src/domain/types.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await teardownCompanionHarnesses(active.splice(0));
});

const cast = JSON.stringify({ kind: "rod_fishing", recipient: "bag" });
const query = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  task: { goal: "查看附近情况", allowedActions: ["get_state"], requestedLimits: {} },
  memoryCandidates: [],
});
const secret = new Error("PRIVATE_EXECUTION sk-private https://localhost/private");
const misattributed = /ChatGPT|DeepSeek|Qwen|模型|PRIVATE|sk-private|localhost/u;

it.each([
  ["limits", cast, "任务限制"],
  ["world", cast, "游戏状态"],
  ["memory", query, "本地记忆"],
  ["maintenance", query, "补种记录"],
] as const)(
  "reports %s failure after identifying the task without calling an execution model",
  async (stage, intent, reason) => {
    const h = await createCompanionHarness({
      intentResponses: [intent],
      safetyPresetAllows: true,
      compatibilityVerified: true,
      ...(stage === "maintenance"
        ? {
            resourceMaintenance: {
              view: async () => {
                throw secret;
              },
              invalidateActiveActions: () => {},
            },
          }
        : {}),
      readTaskLimitPreferences: async () => {
        if (stage === "limits") throw secret;
        return {};
      },
    });
    active.push(h);
    await h.start();
    if (stage === "world")
      vi.spyOn(h.minecraft, "snapshot")
        .mockResolvedValueOnce(h.minecraft.world)
        .mockRejectedValueOnce(secret);
    if (stage === "memory")
      vi.spyOn(h.memories, "search").mockResolvedValueOnce([]).mockRejectedValueOnce(secret);
    await h.ownerSays(intent === cast ? "去钓鱼吧" : "看看这里有什么情况");
    expect(h.minecraft.chatLog.at(-1)).toContain(reason);
    expect(h.minecraft.chatLog.join("")).not.toMatch(misattributed);
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
    expect(h.budget.snapshot().active).toBe(false);
    expect(h.minecraft.calls.some((c) => ["fish", "equipItem"].includes(c.method))).toBe(false);
    expect(h.errors).toContain("execution_" + stage + "_failed");
    if (stage === "world") {
      const reply = h.minecraft.chatLog.at(-1);
      const n = h.minecraft.chatLog.length;
      h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "为什么没完成" });
      h.fireMergeTimers();
      await vi.waitFor(() => expect(h.minecraft.chatLog.length).toBeGreaterThan(n));
      expect(h.minecraft.chatLog.at(-1)).toBe(reply);
      expect(h.codex.turnsFor("intent")).toHaveLength(1);
    }
  },
);

it("skips a second dialogue preparation and unrelated farming records for a local cast", async () => {
  const read = vi.fn(async () => {
    throw secret;
  });
  const h = await createCompanionHarness({
    intentResponses: [cast],
    compatibilityVerified: true,
    safetyPresetAllows: true,
    resourceMaintenance: { view: read, invalidateActiveActions: () => {} },
  });
  active.push(h);
  await h.start();
  const search = vi.spyOn(h.memories, "search").mockResolvedValueOnce([]).mockRejectedValue(secret);
  h.minecraft.world.inventorySummary = [];
  await h.ownerSays("去钓鱼吧");
  expect(h.minecraft.chatLog.at(-1)).toContain("鱼竿");
  expect(search).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("does not reuse a previous DNS error on a failed game snapshot during direct house approval", async () => {
  vi.spyOn(references, "findHouseReferences").mockResolvedValue({
    online: false,
    references: [],
    ideas: {},
  });
  const h = await createCompanionHarness({
    intentResponses: [
      JSON.stringify({ kind: "house_design", edit: false, changes: { style: "starter" } }),
      new ModelTransportError("dns"),
    ],
    compatibilityVerified: true,
    safetyPresetAllows: true,
    publishHouse: async () => {},
  });
  active.push(h);
  await h.start();
  const p = { x: 100, y: 64, z: 100 };
  h.minecraft.world.ownerPosition = p;
  h.minecraft.world.botPosition = p;
  Object.assign(h.minecraft, {
    journeyCell: ({ y }: Vec3) => ({
      name: y < 64 ? "grass_block" : "air",
      ground: y < 64,
      clear: y >= 64,
      sky: 15,
    }),
    followPositions: () => ({ owner: p, bot: p }),
  });
  await h.ownerSays("帮我盖个简易房子");
  expect(h.minecraft.chatLog.at(-1)).toContain("确认建造");
  await h.ownerSays("今天怎么样");
  expect(h.service.desktopModelIssue()?.reason).toBe("dns");
  const n = h.minecraft.chatLog.length;
  vi.spyOn(h.minecraft, "snapshot").mockRejectedValueOnce(secret);
  h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "确认建造" });
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.minecraft.chatLog.length).toBeGreaterThan(n));
  await h.untilExecutionSettled();
  expect(h.minecraft.chatLog.at(-1)).toContain("游戏状态");
  expect(h.minecraft.chatLog.slice(n).join("")).not.toMatch(misattributed);
  expect(h.codex.turnsFor("intent")).toHaveLength(2);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
  expect(h.minecraft.calls.some((c) => c.method === "placeBlock")).toBe(false);
});
