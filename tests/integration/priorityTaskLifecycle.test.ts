import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => teardownCompanionHarnesses(fixtures.splice(0)));

function proposal(kind: string, goal: string, allowedActions: string[], itemName?: string) {
  return JSON.stringify({
    kind,
    naturalReply: null,
    memoryCandidates: [],
    task: {
      goal,
      allowedActions,
      requestedLimits: {},
      ...(itemName
        ? { resourceGoal: { itemName, count: 2, origin: "have", maintenance: "none" } }
        : {}),
    },
  });
}
const first = proposal(
  "start_task",
  "寻找铁矿",
  ["get_inventory", "move_to", "dig_block"],
  "raw_iron",
);
const help = proposal("priority_task", "查看背包", ["get_inventory"]);
const otherResource = proposal("priority_task", "寻找煤炭", ["get_inventory", "dig_block"], "coal");
const outcome = (status: string) => JSON.stringify({ status, reply: "", memoryCandidates: [] });
const done = outcome("completed");

// A dormant continuation still holds the original action set, until explicitly discarded.
function pending(h: Harness) {
  return (h.service as unknown as { suspendedTaskGoals: unknown[] }).suspendedTaskGoals.length;
}

async function begin(
  second = help,
  owner = "先看看背包",
  later: string[] = [],
  deferredTurns = [0, 1],
  beforeSecond?: (h: Harness) => void,
) {
  const h = await createCompanionHarness({
    deferredTurns,
    intentResponses: [first, second, ...later],
    executionResponses: Array(6).fill(done),
    resourceMaintenance: {
      invalidateActiveActions: () => undefined,
      view: async () => ({
        status: "ready" as const,
        outstandingPlots: 0,
        restoredPlots: 0,
        needsInspection: 0,
        reasonCodes: [],
      }),
    },
  });
  fixtures.push(h);
  h.minecraft.resourceReader = {
    inventory: async () => ({
      items: [{ name: "coal", count: 2 }],
      equipment: [],
      complete: true,
      observedAt: new Date().toISOString(),
    }),
  } as unknown as ResourceReadPort;
  await h.start();
  await h.emitOwnerText("先走过去找两份铁，别采");
  await h.untilCodexTurns(1);
  const original = h.taskController.current()!;
  beforeSecond?.(h);
  await h.emitOwnerText(owner);
  await h.untilIntentSettled();
  return { h, original };
}

describe("priority task lifetime", () => {
  it("honors an idle revocation during preparation of the priority child", async () => {
    let revoked = false;
    const { h } = await begin(help, "先帮我看下背包", [], [0], (h) => {
      const snapshot = h.minecraft.snapshot.bind(h.minecraft);
      vi.spyOn(h.minecraft, "snapshot").mockImplementation(async (name) => {
        if (!h.taskController.current() && pending(h)) {
          h.taskController.stop("owner_stop");
          revoked = true;
        }
        return snapshot(name);
      });
    });
    await h.untilExecutionSettled();
    expect(revoked).toBe(true);
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(pending(h)).toBe(0);
  });

  it("does not trust an outside completion without the child outcome", async () => {
    const { h } = await begin();
    await h.untilCodexTurns(2);
    h.taskController.stop("completed");
    h.codex.releaseTurnResult(1, done);
    await h.untilExecutionSettled();
    expect(pending(h)).toBe(0);
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
  });

  it("does not promote an unconditional cancellation to a model-suggested priority task", async () => {
    const { h } = await begin(help, "请取消原任务。", [], [0]);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(pending(h)).toBe(0);
  });

  it("keeps the actual independent query when an abandoned goal is hypothetical", async () => {
    const { h } = await begin(help, "如果铁不要了，改成煤可行吗，先帮我看看背包");
    await h.untilCodexTurns(2);
    expect(pending(h)).toBe(1);
    h.codex.releaseTurnResult(1, done);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(3);
    expect(pending(h)).toBe(0);
  });
  it("cannot revive a cancelled task through an idle priority proposal after !stop and !resume", async () => {
    const { h } = await begin(help, "先去查一下", [help]);
    await h.untilCodexTurns(2);
    await h.ownerSays("!stop");
    await h.ownerSays("!resume");
    await h.ownerSays("再看看背包");
    await h.untilExecutionSettled();
    expect(
      h.codex
        .turnsFor("execution")
        .slice(2)
        .some((t) => t.text.includes("重新观察当前世界并规划原目标")),
    ).toBe(false);
    expect(pending(h)).toBe(0);
    expect(h.taskController.current()).toBeNull();
  });

  it.each(["pause", "world", "disconnect", "owner", "deadline", "mode", "model"] as const)(
    "drops the entire parent chain on %s",
    async (boundary) => {
      const { h } = await begin();
      await h.untilCodexTurns(2);
      expect(pending(h)).toBe(1);
      switch (boundary) {
        case "pause":
          await h.ownerSays("!pause");
          break;
        case "world":
          h.minecraft.emit({ kind: "world_changed" });
          break;
        case "disconnect":
          h.minecraft.emit({ kind: "disconnected" });
          break;
        case "owner":
          h.service.ownerIdentityChanged({
            configured: true,
            ownerUsername: "NewOwner",
            presence: "online",
            revision: 2,
          });
          break;
        case "deadline":
          h.fireTaskDeadline();
          break;
        case "mode":
          h.mode.setMode("balanced");
          break;
        case "model":
          h.taskController.stop("model_changed");
          break;
      }
      h.codex.releaseTurnResult(1, done);
      await h.untilExecutionSettled();
      expect(pending(h)).toBe(0);
      expect(h.codex.turnsFor("execution")).toHaveLength(2);
    },
  );

  it.each(["stopped", "active", "arrival", "inventory"] as const)(
    "never resumes a parent on a child without confirmed completion (%s)",
    async (state) => {
      const { h } =
        state === "arrival"
          ? await begin(
              proposal("priority_task", "走到桥边", ["get_state", "move_to"]),
              "只走到 8 64 9，别挖",
            )
          : state === "inventory"
            ? await begin(
                proposal("priority_task", "找钻石", ["get_inventory"], "diamond"),
                "先帮忙找钻石",
              )
            : await begin();
      await h.untilCodexTurns(2);
      h.codex.releaseTurnResult(
        1,
        state === "arrival" || state === "inventory" ? done : outcome(state),
      );
      await h.untilExecutionSettled();
      expect(h.codex.turnsFor("execution")).toHaveLength(2);
      expect(pending(h)).toBe(0);
    },
  );

  it("rechecks completion authority after an asynchronous parent snapshot", async () => {
    const { h } = await begin();
    await h.untilCodexTurns(2);
    const snapshot = h.minecraft.snapshot.bind(h.minecraft);
    let revoked = false;
    vi.spyOn(h.minecraft, "snapshot").mockImplementation(async (owner) => {
      if (!h.taskController.current()) {
        revoked = true;
        h.taskController.stop("owner_stop");
      }
      return snapshot(owner);
    });
    h.codex.releaseTurnResult(1, done);
    await h.untilExecutionSettled();
    expect(revoked).toBe(true);
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
  });

  it("resumes a real independent query that needed another owner turn, with the original restrictions", async () => {
    const more = proposal("continue_task", "查看背包", ["get_inventory"]);
    const { h, original } = await begin(help, "别取消，先查一下背包", [more]);
    await h.untilCodexTurns(2);
    await h.emitOwnerText("继续刚才的检查");
    await h.untilIntentSettled();
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(4);
    const resumed = h.codex.turnsFor("execution")[3]!.text;
    expect(resumed).toContain("重新观察当前世界并规划原目标");
    const plan = JSON.parse(resumed.split("\nTASK_PLAN\n")[1]!.split("\n")[0]!);
    expect(plan.resourceGoal.itemName).toBe("raw_iron");
    expect(plan.allowedActions).not.toContain("dig_block");
    expect(h.taskController.isLeaseLive(original.lease)).toBe(false);
    expect(pending(h)).toBe(0);
  });

  it("resumes nested independent priority work from the matching child outwards", async () => {
    const third = proposal("priority_task", "查看天气", ["get_state"]);
    const { h } = await begin(help, "先看看背包", [third]);
    await h.untilCodexTurns(2);
    await h.emitOwnerText("先看下天气");
    await h.untilIntentSettled();
    await h.untilExecutionSettled();
    const turns = h.codex.turnsFor("execution");
    expect(turns).toHaveLength(5);
    expect(turns[3]!.text).toContain("规划原目标：查看背包");
    expect(turns[4]!.text).toContain("规划原目标：寻找铁矿");
    expect(pending(h)).toBe(0);
  });

  it("treats explicit abandonment as revocation even when the model suggests priority", async () => {
    const { h, original } = await begin(otherResource, "不要铁了，改找两块煤，只看");
    await h.untilCodexTurns(2);
    expect(h.taskController.current()?.disclosure.resourceGoal?.itemName).toBe("coal");
    expect(h.taskController.current()?.disclosure.expectedActions).not.toContain("dig_block");
    expect(pending(h)).toBe(0);
    h.codex.releaseTurnResult(1, done);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(2);
    expect(h.taskController.isLeaseLive(original.lease)).toBe(false);
  });

  it("does not infer abandonment from a separate temporary resource goal", async () => {
    const { h } = await begin(otherResource, "先帮我拿两块煤，之后接着找铁");
    await h.untilCodexTurns(2);
    expect(h.taskController.current()?.disclosure.expectedActions).toContain("dig_block");
    expect(pending(h)).toBe(1);
    h.codex.releaseTurnResult(1, done);
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(3);
    expect(h.codex.turnsFor("execution")[2]?.text).toContain("规划原目标：寻找铁矿");
    expect(pending(h)).toBe(0);
  });

  it.each(["chat", "continue_task"] as const)(
    "does not replan an abandoned goal classified as %s",
    async (kind) => {
      const bad =
        kind === "chat"
          ? JSON.stringify({ kind, reply: "明白。", memoryCandidates: [] })
          : proposal(kind, "查找铁矿", ["get_inventory"], "raw_iron");
      const { h } = await begin(bad, "铁矿不要了，换成煤炭吧", [], [0]);
      await h.untilExecutionSettled();
      expect(h.taskController.current()).toBeNull();
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
      expect(pending(h)).toBe(0);
    },
  );
});
