import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

// Make one cooldown timer wake early. Leave the system clock and subsequent
// waits real, including the original uninterrupted follow test below.
const early = vi.hoisted(() => ({ armed: false, interrupted: false }));
vi.mock("node:timers/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...real,
    setTimeout: (ms: number, ...args: unknown[]) => {
      if (early.armed && ms > 2000 && ms <= 4000) {
        early.armed = false;
        early.interrupted = true;
        return real.setTimeout(ms - 200, ...args);
      }
      return real.setTimeout(ms, ...args);
    },
  };
});

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const point = (x: number, z = 0) => ({ x, y: 64, z });
async function setup(maxHorizontalTravel = 128) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    farmingPreferenceStatus: "denied",
    readTaskLimitPreferences: async () => ({ maxHorizontalTravel }),
  });
  active.push(h);
  await h.start();
  const game = h.minecraft;
  game.world.ownerPosition = point(1);
  const positions = vi.fn(() =>
    game.world.ownerPosition
      ? { bot: { ...game.world.botPosition }, owner: { ...game.world.ownerPosition } }
      : undefined,
  );
  Object.assign(game, { followPositions: positions });
  const step = vi.spyOn(game, "followOwner").mockImplementation(async () => {
    game.world.botPosition = { ...game.world.ownerPosition! };
  });
  const tell = (message: string, username = "TestOwner") => {
    game.emit({ kind: "chat", username, message });
    h.fireMergeTimers();
  };
  const until = (f: () => void) => vi.waitFor(f, { timeout: 2100, interval: 15 });
  return { h, game, positions, step, tell, until };
}
it.each(["跟我走吧", "跟我走把"])(
  "tracks the moving owner, waits without burning calls, resumes, and responds to a plain stop (%s)",
  async (command) => {
    const { h, game, step, tell, until } = await setup();
    tell(command);
    await until(() => expect(game.chatLog.at(-1)).toMatch(/跟着/));
    const id = h.taskController.current()!.id;
    expect(step).not.toHaveBeenCalled();
    game.world.ownerPosition = point(8);
    await until(() => expect(step).toHaveBeenCalledTimes(1));
    expect(step.mock.calls[0]?.[0]).toBe("TestOwner");
    const before = h.taskController.budgetSnapshot();
    expect(before.horizontalTravel).toBeGreaterThan(0);
    tell("干嘛呢,怎么停下来了?");
    await until(() => expect(game.chatLog.at(-1)).toMatch(/跟随|跟着|等你/));
    await new Promise((r) => setTimeout(r, 350));
    expect(h.taskController.current()?.id).toBe(id);
    expect(h.taskController.budgetSnapshot().toolCalls).toBe(before.toolCalls);
    game.world.ownerPosition = point(8, 8);
    await until(() => expect(step).toHaveBeenCalledTimes(2));
    expect(h.service.submitOwnerMessage("停下")).toBe(true);
    h.fireMergeTimers();
    await until(() => expect(h.taskController.current()).toBeNull());
    game.world.ownerPosition = point(8, 15);
    await new Promise((r) => setTimeout(r, 300));
    expect(step).toHaveBeenCalledTimes(2);
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.budget.snapshot().active).toBe(false);
  },
);
it("stops when the live target is gone and never reacquires a stale player", async () => {
  const { game, step, tell, until, h } = await setup();
  tell("白百合，跟着我走！");
  await until(() => expect(h.taskController.current()).not.toBeNull());
  delete game.world.ownerPosition;
  await until(() => expect(game.chatLog.at(-1)).toMatch(/看不到|找不到/));
  game.world.ownerPosition = point(10);
  await new Promise((r) => setTimeout(r, 300));
  expect(step).not.toHaveBeenCalled();
  expect(h.taskController.current()).toBeNull();
});
it("rechecks progress instead of falling back to teleport when the owner moves", async () => {
  const { game, step, tell, until, h } = await setup();
  const tp = vi.fn();
  Object.assign(game, { teleportToOwner: tp });
  game.world.ownerPosition = point(7);
  let n = 0;
  step.mockImplementation(async () => {
    game.world.botPosition = { ...game.world.ownerPosition! };
    if (++n < 3) {
      game.world.ownerPosition = point(7 * (n + 1));
      const error = new Error("navigation completed without a confirmed arrival");
      error.name = "NavigationArrivalNotConfirmed";
      throw error;
    }
  });
  tell("跟上我");
  await until(() => expect(step).toHaveBeenCalledTimes(3));
  tell("别跟着我了");
  await until(() => expect(h.taskController.current()).toBeNull());
  expect(tp).not.toHaveBeenCalled();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
it("respects travel limits and ignores other players", async () => {
  const { game, step, tell, until, h } = await setup(2);
  game.world.ownerPosition = point(10);
  tell("跟着我", "Guest");
  expect(h.pendingMergeTimers()).toBe(0);
  tell("跟着我");
  await until(() => expect(game.chatLog.join("")).toMatch(/额度|上限|距离/));
  expect(step).not.toHaveBeenCalled();
  expect(h.taskController.current()).toBeNull();
});
it("charges the traversed straight-line portion once a step is confirmed", async () => {
  const { game, step, tell, until, h } = await setup(10);
  game.world.ownerPosition = point(6);
  step.mockImplementation(async () => {
    game.world.botPosition = point(game.world.ownerPosition!.x - 2);
  });
  tell("跟我走");
  await until(() => expect(h.taskController.budgetSnapshot().horizontalTravel).toBe(4));
  game.world.ownerPosition = point(10);
  await until(() => expect(h.taskController.budgetSnapshot().horizontalTravel).toBe(8));
  expect(step).toHaveBeenCalledTimes(2);
  tell("停下来");
  await until(() => expect(h.taskController.current()).toBeNull());
});
const impassable = () => Object.assign(new Error("No path to the goal!"), { name: "NoPath" });
const catchOwner = (game: Awaited<ReturnType<typeof setup>>["game"]) => {
  const tp = vi.fn(async (username: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    expect(username).toBe("TestOwner");
    game.world.botPosition = { ...game.world.ownerPosition! };
  });
  Object.assign(game, { teleportToOwner: tp });
  return tp;
};
it("waits out the remaining cooldown after an early wake without dropping the follow", async () => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  step.mockRejectedValue(impassable());
  game.world.ownerPosition = point(8);
  const started = Date.now();
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("已传送"));
  const id = h.taskController.current()!.id;
  early.armed = true;
  try {
    game.world.ownerPosition = point(14);
    await until(() => expect(step).toHaveBeenCalledTimes(2));
    expect(tp).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(tp).toHaveBeenCalledTimes(2), { timeout: 5500, interval: 30 });
    expect(early.interrupted).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4000);
    expect(game.world.botPosition).toEqual(point(14));
    expect(h.taskController.current()?.id).toBe(id);
  } finally {
    early.armed = false;
    early.interrupted = false;
    tell("停下");
  }
}, 9000);

it("recovers a dry-walk failure on the next leg after recall, honoring the shared cooldown", async () => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  step
    .mockRejectedValueOnce(impassable())
    .mockRejectedValueOnce(
      new Error("long walk stopped: entered water; use a short move to reach shore"),
    );
  game.world.ownerPosition = point(8);
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("已传送"));
  const id = h.taskController.current()!.id;
  game.world.ownerPosition = point(14);
  await until(() => expect(step).toHaveBeenCalledTimes(2));
  expect(tp).toHaveBeenCalledTimes(1);
  expect(h.taskController.current()?.id).toBe(id);
  await vi.waitFor(() => expect(tp).toHaveBeenCalledTimes(2), { timeout: 5500, interval: 30 });
  game.world.ownerPosition = point(19);
  await until(() => expect(game.world.botPosition).toEqual(point(19)));
  expect(h.taskController.current()?.id).toBe(id);
  expect(game.chatLog.join("")).not.toContain("没能安全走通");
  expect(h.taskController.budgetSnapshot().horizontalTravel).toBe(19);
  tell("停下");
}, 9000);
it.each([
  new Error("long walk requires a dry starting point"),
  new Error("long walk entered water"),
  new Error("destination chunk is still not loaded"),
  Object.assign(new Error("The goal was changed before it could be completed!"), {
    name: "GoalChanged",
  }),
])("recovers only recognized terrain or pathfinder failures (%s)", async (failure) => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  game.world.ownerPosition = point(8);
  step.mockRejectedValue(failure);
  tell("跟着我");
  await until(() => expect(tp).toHaveBeenCalledTimes(1));
  expect(game.world.botPosition).toEqual(point(8));
  expect(h.taskController.current()).not.toBeNull();
  tell("停下");
});
it("does not mistake falling away from a vertically separated owner for forward progress", async () => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  game.world.ownerPosition = { ...game.world.botPosition, y: game.world.botPosition.y + 12 };
  step.mockImplementation(async () => {
    game.world.botPosition.y -= 0.5;
    throw Object.assign(new Error("navigation completed without a confirmed arrival"), {
      name: "NavigationArrivalNotConfirmed",
    });
  });
  tell("跟着我");
  await until(() => expect(tp).toHaveBeenCalledTimes(1));
  expect(step.mock.calls.length).toBeLessThanOrEqual(2);
  expect(h.taskController.current()).not.toBeNull();
  tell("停下");
});
it("waits for tracking to settle when the owner drops out for a tick after teleport", async () => {
  const { h, game, positions, step, tell, until } = await setup();
  game.world.ownerPosition = point(8);
  const tp = vi.fn(async () => {
    game.world.botPosition = point(8);
    positions.mockReturnValueOnce(undefined);
  });
  Object.assign(game, { teleportToOwner: tp });
  step.mockRejectedValueOnce(impassable());
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("已传送"));
  game.world.ownerPosition = point(13);
  await until(() => expect(game.world.botPosition).toEqual(point(13)));
  expect(tp).toHaveBeenCalledTimes(1);
  expect(h.taskController.current()).not.toBeNull();
  tell("停下");
});
it("charges any extra travel when the owner moves during a water failure", async () => {
  const { h, game, step, tell, until } = await setup(8);
  const tp = catchOwner(game);
  game.world.ownerPosition = point(8);
  step.mockImplementation(async () => {
    game.world.ownerPosition = point(15);
    throw new Error("long walk requires a dry starting point");
  });
  tell("跟着我");
  await until(() => expect(game.chatLog.join("")).toContain("上限"));
  expect(h.taskController.current()).toBeNull();
  expect(tp).not.toHaveBeenCalled();
});
it("checks for threats again before recovering from a dry-walk failure", async () => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  game.world.ownerPosition = point(8);
  step.mockImplementation(async () => {
    game.world.nearbyHostiles = [
      { entityId: 2, kind: "zombie", position: { ...game.world.botPosition } },
    ];
    throw new Error("long walk requires a dry starting point");
  });
  tell("跟着我");
  await until(() => expect(game.chatLog.join("")).toContain("附近有危险"));
  expect(h.taskController.current()).toBeNull();
  expect(tp).not.toHaveBeenCalled();
});
it("aborts the second recovery during cooldown without reviving a cancelled follow", async () => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  game.world.ownerPosition = point(8);
  step.mockRejectedValue(new Error("long walk requires a dry starting point"));
  tell("跟着我");
  await until(() => expect(game.chatLog.join("")).toContain("已传送"));
  game.world.ownerPosition = point(14);
  await until(() => expect(step).toHaveBeenCalledTimes(2));
  tell("停止跟随");
  await until(() => expect(h.taskController.current()).toBeNull());
  await until(() => expect(h.budget.snapshot().active).toBe(false));
  expect(tp).toHaveBeenCalledTimes(1);
});
it.each([
  "navigation control cleanup failed",
  "long walk requires a dry starting point: permission denied",
])("does not treat an unverified or unsafe failure as an obstacle (%s)", async (message) => {
  const { h, game, step, tell, until } = await setup();
  const tp = catchOwner(game);
  game.world.ownerPosition = point(8);
  step.mockRejectedValue(new Error(message));
  tell("跟着我");
  await until(() => expect(game.chatLog.join("")).toContain("没能安全走通"));
  expect(h.taskController.current()).toBeNull();
  expect(tp).not.toHaveBeenCalled();
});
it.each(["跟我走吧", "白百合，跟着我走！", "跟我走吧？"])(
  "teleports to the verified owner beyond an impassable path then follows the next leg on the same task (%s)",
  async (command) => {
    const { game, step, tell, until, h } = await setup();
    const tp = vi.fn(async (name: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      game.world.botPosition = { ...game.world.ownerPosition! };
    });
    Object.assign(game, { teleportToOwner: tp });
    step.mockRejectedValueOnce(impassable());
    tell(command);
    await until(() => expect(game.chatLog.join("")).toContain("跟着"));
    const id = h.taskController.current()?.id;
    expect(id).toBeDefined();
    game.world.ownerPosition = point(8);
    await until(() => expect(tp).toHaveBeenCalledTimes(1));
    expect(tp.mock.calls[0]?.[0]).toBe("TestOwner");
    expect(game.world.botPosition).toEqual(point(8));
    expect(h.taskController.current()?.id).toBe(id);
    game.world.ownerPosition = point(14);
    await until(() => expect(game.world.botPosition).toEqual(point(14)));
    expect(h.taskController.current()?.id).toBe(id);
    expect(tp).toHaveBeenCalledTimes(1);
    expect(h.taskController.budgetSnapshot().horizontalTravel).toBeGreaterThanOrEqual(14);
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    tell("别跟着我了");
    await until(() => expect(h.taskController.current()).toBeNull());
  },
);
it("keeps the lease and waits without teleport spam on a permission denial", async () => {
  const { game, step, tell, until, h } = await setup();
  const tp = vi.fn(async () => {
    throw Error("OWNER_TELEPORT_DENIED");
  });
  Object.assign(game, { teleportToOwner: tp });
  game.world.ownerPosition = point(8);
  step.mockRejectedValueOnce(impassable());
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("传送权限"));
  const id = h.taskController.current()?.id;
  expect(id).toBeDefined();
  await new Promise((r) => setTimeout(r, 500));
  expect(tp).toHaveBeenCalledTimes(1);
  expect(step).toHaveBeenCalledTimes(1);
  game.world.ownerPosition = point(2);
  await new Promise((r) => setTimeout(r, 250));
  game.world.ownerPosition = point(9);
  await until(() => expect(game.world.botPosition).toEqual(point(9)));
  expect(h.taskController.current()?.id).toBe(id);
  tell("停下");
});
it.each(["stop", "world_changed", "death", "disconnected"] as const)(
  "aborts an in-flight fallback on %s, never starting another leg",
  async (kind) => {
    const { game, step, tell, until, h } = await setup();
    const tp = vi.fn(
      async (_name: string, signal: AbortSignal) =>
        new Promise<void>((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("cancelled")), { once: true }),
        ),
    );
    Object.assign(game, { teleportToOwner: tp });
    game.world.ownerPosition = point(9);
    step.mockRejectedValueOnce(impassable());
    tell("跟我走");
    await until(() => expect(tp).toHaveBeenCalledTimes(1));
    if (kind === "stop") tell("停下");
    else game.emit({ kind });
    await until(() => expect(tp.mock.calls[0]?.[1].aborted).toBe(true));
    await until(() => expect(h.taskController.current()).toBeNull());
    expect(step).toHaveBeenCalledTimes(1);
  },
);
it("does not turn unknown action failures into a teleport", async () => {
  const { game, step, tell, until, h } = await setup();
  const tp = vi.fn();
  Object.assign(game, { teleportToOwner: tp });
  game.world.ownerPosition = point(8);
  step.mockRejectedValueOnce(new Error("RESOURCE_TASK_AUTHORITY_REQUIRED"));
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("走通"));
  expect(h.taskController.current()).toBeNull();
  expect(tp).not.toHaveBeenCalled();
});
it("cancels following before a new logging job and answers progress without retrying or calling the model", async () => {
  const { game, step, tell, until, h } = await setup();
  const wait = Promise.withResolvers<void>();
  const find = vi.spyOn(game, "findBlocks").mockImplementation(async () => {
    await wait.promise;
    return { blocks: [], truncated: false };
  });
  try {
    tell("跟我走吧");
    await until(() => expect(game.chatLog.at(-1)).toMatch(/跟着/));
    tell("把我旁边的树砍了");
    await until(() => expect(find).toHaveBeenCalledTimes(1));
    const id = h.taskController.current()!.id;
    tell("干嘛呢,怎么停下来了?");
    await until(() => expect(game.chatLog.at(-1)).toMatch(/处理|核对/));
    tell("可以呀");
    expect(h.taskController.current()?.id).toBe(id);
    expect(find).toHaveBeenCalledTimes(1);
  } finally {
    wait.resolve();
  }
  await until(() => expect(h.taskController.current()).toBeNull());
  expect(game.chatLog.join("")).toMatch(/没找到.*天然树/);
  expect(step).not.toHaveBeenCalled();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});
it("stops an active logging scan without starting another task or modifying blocks", async () => {
  const { game, tell, until, h } = await setup();
  const wait = Promise.withResolvers<void>();
  const find = vi.spyOn(game, "findBlocks").mockImplementation(async () => {
    await wait.promise;
    return { blocks: [], truncated: false };
  });
  try {
    tell("把我旁边的树砍了");
    await until(() => expect(find).toHaveBeenCalledTimes(1));
    tell("别砍了");
    await until(() => expect(game.chatLog.at(-1)).toMatch(/停止砍树/));
  } finally {
    wait.resolve();
  }
  await until(() => expect(h.budget.snapshot().active).toBe(false));
  expect(h.taskController.current()).toBeNull();
  expect(game.calls.some((c) => c.method === "digBlock")).toBe(false);
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
it("recalls once if the owner leaves tracking range but stays online, without walking to an old coordinate", async () => {
  const { game, step, tell, until, h } = await setup();
  const tp = vi.fn(async () => {
    game.world.botPosition = point(10);
    game.world.ownerPosition = point(10);
  });
  Object.assign(game, { teleportToOwner: tp });
  tell("跟我走");
  await until(() => expect(game.chatLog.join("")).toContain("跟着"));
  const id = h.taskController.current()?.id;
  delete game.world.ownerPosition;
  await until(() => expect(tp).toHaveBeenCalledTimes(1));
  expect(step).not.toHaveBeenCalled();
  expect(h.taskController.current()?.id).toBe(id);
  game.world.ownerPosition = point(16);
  await until(() => expect(step).toHaveBeenCalledTimes(1));
  tell("停下");
});
it("does not send a recall to a player who went offline", async () => {
  const { game, tell, until, h } = await setup();
  const tp = vi.fn();
  Object.assign(game, { teleportToOwner: tp });
  tell("跟我走吧");
  await until(() => expect(game.chatLog.join("")).toContain("跟着"));
  vi.spyOn(game, "isOwnerOnline").mockResolvedValue(false);
  delete game.world.ownerPosition;
  await until(() => expect(h.taskController.current()).toBeNull());
  expect(tp).not.toHaveBeenCalled();
});
