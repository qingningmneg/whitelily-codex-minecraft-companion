import { afterEach, expect, it, vi } from "vitest";
import type { Vec3 } from "../../src/domain/types.js";
import { LoadedResourceQuery } from "../../src/resources/loadedResourceQuery.js";
import { loadedResourceFixture } from "../support/loadedResourceFixture.js";
import { fixture as survivalFixture } from "../support/survivalFixture.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { SurvivalPort } from "../../src/autonomy/survivalController.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";

const fixtures: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(fixtures.splice(0)));
async function setup(enabled = true) {
  const command = vi.fn(async (_text: string, source: "desktop" | "game") =>
    source === "desktop" ? "private-receipt" : "已授权",
  );
  const run = vi.fn(async () => ({ status: "verified" as const, reason: "verified" }));
  const revoke = vi.fn();
  const survival: SurvivalPort = {
    command,
    run,
    revoke,
    interrupt: vi.fn(),
    resourceContext: () => null,
  };
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    localActions: { survival, explorationEnabled: enabled, captureLocalWorld: () => () => true },
  });
  fixtures.push(h);
  await h.start();
  const chat = (message: string, username = "TestOwner") =>
    h.minecraft.emit({ kind: "chat", message, username });
  return { h, command, run, revoke, chat };
}
it("uses the authenticated source and never publishes desktop-only status in game", async () => {
  const { h, command, chat } = await setup();
  chat("!survival eat", "Visitor");
  expect(command).not.toHaveBeenCalled();
  expect(h.service.submitOwnerMessage("!survival status")).toBe(true);
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(h.service.recentTranscript().at(-1)?.text).toBe("private-receipt");
  expect(h.minecraft.chatLog.join("")).not.toContain("private-receipt");
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  chat("!survival eat");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(h.minecraft.chatLog.at(-1)).toBe("已授权");
  expect(command.mock.calls.map((c) => c[1])).toEqual(["desktop", "game"]);
});
it("cancels a queued consent immediately and cannot grant a multiline or truncated command", async () => {
  const { h, command, revoke, chat } = await setup();
  expect(h.service.submitOwnerMessage("!survival farm\n1 2 3")).toBe(false);
  chat("!survival eat" + " ".repeat(4000) + "别吃");
  chat("!survival eat");
  chat("!survival off");
  expect(revoke).toHaveBeenCalledWith("owner_stop");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(command).not.toHaveBeenCalled();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
it("withdraws a queued survival grant without interrupting a separate lookup", async () => {
  const { h, command, chat } = await setup();
  chat("!survival eat");
  h.fireMergeTimers();
  chat("!survival off");
  await h.untilTurnSettled();
  expect(command).not.toHaveBeenCalled();
  const tp = vi.fn(async () => {});
  Object.assign(h.minecraft, { teleportToOwner: tp });
  chat("!tp");
  chat("!survival off");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(tp).toHaveBeenCalledOnce();
});
it.each([
  ["game", "别采了"],
  ["desktop", "不要再采了！"],
  ["game", "停止采集。"],
] as const)(
  "treats a standalone %s %s as a local withdrawal, never a planting decision",
  async (source, text) => {
    const revoke = vi.fn();
    const h = await createCompanionHarness({
      farmingPreferenceStatus: "allowed",
      intentResponses: [JSON.stringify({ kind: "revoke_farming_permission", reply: "我不种了。" })],
      localActions: {
        survival: {
          run: async () => null,
          command: async () => "",
          revoke,
          interrupt: vi.fn(),
          resourceContext: () => null,
        },
      },
    });
    fixtures.push(h);
    await h.start();
    if (source === "desktop") expect(h.service.submitOwnerMessage(text)).toBe(true);
    else h.minecraft.emit({ kind: "chat", username: "TestOwner", message: text });
    h.fireMergeTimers();
    await (h.service as unknown as { intentTurnTail: Promise<void> }).intentTurnTail;
    await h.untilTurnSettled();
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(revoke).toHaveBeenCalledWith("owner_stop", "harvest");
    expect(h.currentFarmingPreferenceStatus()).toBe("allowed");
    expect(h.taskAuditEvents).toEqual([]);
    expect(h.service.recentTranscript().at(-1)?.text).toContain("采收");
    if (source === "desktop") expect(h.minecraft.chatLog).toHaveLength(0);
  },
);
it.each([true, false])(
  "prevents a pending farm grant from surviving harvest withdrawal (merged %s)",
  async (merged) => {
    const { h, command, chat } = await setup();
    expect(h.service.submitOwnerMessage("!survival farm 1 64 1")).toBe(true);
    if (merged) h.fireMergeTimers();
    chat("别采了");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(command).not.toHaveBeenCalled();
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.minecraft.chatLog.join("")).not.toContain("64");
  },
);
it("ignores a bystander's withdrawal and keeps unrelated pending confirmations", async () => {
  const { h, revoke, chat } = await setup();
  await h.ownerSays("!memory clear");
  chat("别采了", "Visitor");
  expect(revoke).not.toHaveBeenCalled();
  chat("别采了");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(revoke).toHaveBeenCalledOnce();
});
it("admits an exact withdrawal while paused without resuming or recognizing embedded text", async () => {
  const { h, revoke } = await setup();
  await h.ownerSays("!pause");
  revoke.mockClear();
  expect(h.service.submitOwnerMessage("他说‘别采了’")).toBe(false);
  expect(h.service.submitOwnerMessage("别采了\n")).toBe(false);
  expect(h.service.submitOwnerMessage("别采了")).toBe(true);
  expect(h.service.submitOwnerMessage("随便聊聊")).toBe(false);
  expect(revoke).toHaveBeenCalledOnce();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
it.each([false, true])(
  "preserves a separately requested recall when withdrawing harvesting, merged = %s",
  async (merged) => {
    const { h, chat } = await setup();
    const tp = vi.fn(async () => {});
    Object.assign(h.minecraft, { teleportToOwner: tp });
    chat("!tp");
    if (merged) h.fireMergeTimers();
    chat("别采了");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(tp).toHaveBeenCalledOnce();
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
  },
);
it.each(["game", "desktop"] as const)(
  "stops after a dispatched harvest via %s without erasing the replant obligation",
  async (source) => {
    const f = await survivalFixture();
    const h = await createCompanionHarness({
      compatibilityVerified: true,
      safetyPresetAllows: true,
      farmingPreferenceStatus: "allowed",
      localActions: { survival: f.survival },
    });
    fixtures.push(h);
    await h.start();
    await h.ownerSays("!mode autonomous");
    expect(await f.command("farm 1 64 0")).toContain("已启用");
    Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
    const original = f.game.harvestCrop.bind(f.game);
    let revoked = false;
    f.game.harvestCrop = async (...args) => {
      await original(...args);
      if (source === "desktop") h.service.submitOwnerMessage("别采了");
      else h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "别采了" });
      revoked = f.taskController.current() === null;
    };
    await h.service.requestAutonomousTurn("hungry");
    await f.executor.waitForIdle();
    h.fireMergeTimers();
    await (h.service as unknown as { intentTurnTail: Promise<void> }).intentTurnTail;
    expect(revoked).toBe(true);
    expect(f.actions).toEqual(["harvest"]);
    expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(1);
    expect(await f.command("status")).toContain("自主生存 bread");
    expect(h.currentFarmingPreferenceStatus()).toBe("allowed");
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
  },
);
it("delegates an authorized hunger round before the model", async () => {
  const { h, run } = await setup();
  await h.ownerSays("!mode autonomous");
  await h.service.requestAutonomousTurn("hungry");
  expect(run).toHaveBeenCalledOnce();
  expect(h.codex.turns).toHaveLength(0);
});
it("does not start a scout while a memory clear is pending", async () => {
  const { h, chat, revoke } = await setup();
  await h.ownerSays("!memory clear");
  chat("!scout wheat 48");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(h.taskAuditEvents).toEqual([]);
  expect(h.minecraft.chatLog.at(-1)).toContain("确认");
  chat("!survival off");
  expect(revoke).toHaveBeenCalledWith("owner_stop");
  expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
  expect(h.codex.turns).toHaveLength(0);
});

it.each([
  "!scout wheat 48",
  "!survival eat",
  "!survival bread",
  "!survival retreat",
  "!survival farm 1 64 1",
])(
  "refuses %s at receipt even if a pending clear is denied before the merge timer",
  async (text) => {
    const { h, command } = await setup();
    await h.ownerSays("!memory clear");
    expect(h.service.submitOwnerMessage(text)).toBe(true);
    await h.ownerSays("!deny 1");
    h.fireMergeTimers();
    await h.untilTurnSettled();
    expect(h.confirmations.get(1)).toBeUndefined();
    expect(h.taskAuditEvents).toEqual([]);
    expect(command).not.toHaveBeenCalled();
    expect(h.service.recentTranscript().some((t) => t.text.includes("待确认"))).toBe(true);
  },
);
it("keeps survival status and review available and permits the memory decision", async () => {
  const { h, command } = await setup();
  await h.ownerSays("!memory clear");
  for (const text of ["!survival status", "!survival review"]) {
    expect(h.service.submitOwnerMessage(text)).toBe(true);
    h.fireMergeTimers();
    await h.untilTurnSettled();
  }
  expect(command).toHaveBeenCalledTimes(2);
  await h.ownerSays("!allow 1");
  expect(h.confirmations.get(1)).toBeUndefined();
  expect(h.minecraft.chatLog.at(-1)).toContain("已清除记忆");
});
it("skips hunger rounds until the owner resolves a memory confirmation", async () => {
  const { h, run } = await setup();
  await h.ownerSays("!mode autonomous");
  await h.ownerSays("!memory clear");
  await h.service.requestAutonomousTurn("hungry");
  expect(run).not.toHaveBeenCalled();
  expect(h.codex.turns).toHaveLength(0);
  await h.ownerSays("!deny 1");
  await h.service.requestAutonomousTurn("hungry");
  expect(run).toHaveBeenCalledOnce();
});

it.each(["hunger", "scout"])(
  "rechecks pending decisions after online checks for %s",
  async (route) => {
    const { h, run, chat } = await setup();
    await h.ownerSays("!mode autonomous");
    vi.spyOn(h.minecraft, "isOwnerOnline").mockImplementationOnce(async () => {
      h.confirmations.create("clear", { kind: "memory_clear" });
      return true;
    });
    if (route === "hunger") await h.service.requestAutonomousTurn("hungry");
    else {
      chat("!scout wheat 48");
      h.fireMergeTimers();
      await h.untilTurnSettled();
    }
    expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
    expect(h.taskAuditEvents).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(h.codex.turns).toHaveLength(0);
  },
);

it("refuses a disabled scout without calling the model", async () => {
  const { h, chat } = await setup(false);
  chat("!scout wheat 48");
  h.fireMergeTimers();
  await h.untilTurnSettled();
  expect(h.minecraft.chatLog.at(-1)).toContain("探索");
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(h.taskAuditEvents).toEqual([]);
});
// One loaded column and a reversible eight-block walk. No server or autonomous turn is needed.
async function walkingScout() {
  const { h, chat } = await setup();
  const mc = h.minecraft;
  mc.world.botPosition = { x: 8, y: 64, z: 8 };
  const f = loadedResourceFixture();
  f.columns[0]!.minY = 64;
  f.source.position = () => mc.world.botPosition;
  const query = new LoadedResourceQuery(f.source);
  const scan = vi.fn(query.searchResources.bind(query));
  mc.resourceReader = {
    bindTurn: () => query.invalidate(),
    searchResources: scan,
    assertSearchPage: query.assertSearchPage.bind(query),
    capturedColumns: query.capturedColumns.bind(query),
  } as unknown as ResourceReadPort;
  Object.assign(mc, {
    probeDryPath: async (from: Vec3, to: Vec3) => {
      if (to.y !== 64 || to.z !== 8 || to.x < 8 || to.x > 16) return "blocked";
      return Array.from({ length: Math.abs(to.x - from.x) + 1 }, (_, i) => ({
        ...from,
        x: from.x + i * Math.sign(to.x - from.x),
      }));
    },
  });
  const walk = vi.spyOn(mc, "moveTo").mockImplementation(async (position) => {
    mc.world.botPosition = { ...position };
  });
  const start = () => {
    chat("!scout wheat 48");
    h.fireMergeTimers();
  };
  return { h, chat, scan, walk, start };
}
it("checks for pending decisions after each scout read, even without a new owner message", async () => {
  const { h, scan, walk, start } = await walkingScout();
  vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async () => {
    h.confirmations.create("clear", { kind: "memory_clear" });
    return structuredClone(h.minecraft.world);
  });
  start();
  await h.untilTurnSettled();
  expect(scan).not.toHaveBeenCalled();
  expect(walk).not.toHaveBeenCalled();
  expect(h.taskController.current()).toBeNull();
  expect(h.confirmations.hasPending()).toBe(true);
});
it("cancels a meal already sent to the adapter on a new owner decision without revoking the grant or retrying it", async () => {
  const f = await survivalFixture();
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    localActions: { survival: f.survival },
  });
  fixtures.push(h);
  await h.start();
  await h.ownerSays("!mode autonomous");
  await f.command("eat");
  const eat = f.game.consumeItem.bind(f.game);
  const attempt = vi.fn(async (name: string, signal: AbortSignal) => {
    h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "!memory clear" });
    await Promise.resolve();
    signal.throwIfAborted();
    return eat(name, signal);
  });
  f.game.consumeItem = attempt;
  await h.service.requestAutonomousTurn("hungry");
  await f.executor.waitForIdle();
  expect(attempt).toHaveBeenCalledOnce();
  expect(f.actions).toEqual([]);
  expect(f.taskController.current()).toBeNull();
  expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
  expect(await f.ledger.pending(f.identity)).toHaveLength(1);
  await h.ownerSays("!deny 1");
  expect(await f.command("status")).toContain("eat");
  expect(h.codex.turns).toHaveLength(0);
  expect(attempt).toHaveBeenCalledOnce();
});
it("stops a scout before scanning when a memory confirmation opens during its initial measurement", async () => {
  const { h, chat, scan, walk, start } = await walkingScout();
  vi.spyOn(h.minecraft, "snapshot").mockImplementationOnce(async () => {
    chat("!memory clear");
    return structuredClone(h.minecraft.world);
  });
  start();
  await h.untilTurnSettled();
  expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
  expect(walk).not.toHaveBeenCalled();
  expect(scan).not.toHaveBeenCalled();
  expect(h.taskController.current()).toBeNull();
  expect(h.budgetEvents).toEqual(["begin", "end"]);
  expect(h.minecraft.chatLog).toHaveLength(1);
  await h.ownerSays("!deny 1");
  expect(h.confirmations.hasPending()).toBe(false);
  expect(walk).not.toHaveBeenCalled();
  start();
  await h.untilTurnSettled();
  expect(walk.mock.calls.map(([p]) => p.x)).toEqual([16, 8]);
  expect(h.taskTerminalReasons.at(-1)).toBe("completed");
});
it("interrupts an in-flight scout leg when a memory decision opens, retaining the decision and suppressing a return trip", async () => {
  const { h, chat, walk, start } = await walkingScout();
  let aborted = false;
  walk.mockImplementationOnce(async (_position, signal) => {
    chat("!memory clear");
    await Promise.resolve();
    aborted = signal.aborted;
    signal.throwIfAborted();
  });
  start();
  await h.untilTurnSettled();
  await h.untilActionIdle();
  expect(aborted).toBe(true);
  expect(h.confirmations.get(1)?.operation.kind).toBe("memory_clear");
  expect(h.taskController.current()).toBeNull();
  expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
  expect(h.minecraft.chatLog).toHaveLength(1);
  expect(walk).toHaveBeenCalledOnce();
  await h.ownerSays("!allow 1");
  expect(h.confirmations.hasPending()).toBe(false);
  expect(walk).toHaveBeenCalledOnce();
});
it("aborts a running local scout on owner stop, without resuming it", async () => {
  const { h, chat } = await setup();
  let captured: AbortSignal | undefined;
  const search = vi.fn(async (_: unknown, signal: AbortSignal) => {
    captured = signal;
    return new Promise((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
  });
  Object.assign(h.minecraft, {
    probeDryPath: async (from: { x: number; y: number; z: number }) => [from],
    canSeeTarget: () => true,
  });
  h.minecraft.resourceReader = {
    bindTurn: vi.fn(),
    capturedColumns: () => [],
    assertSearchPage: vi.fn(),
    searchResources: search,
  } as unknown as ResourceReadPort;
  chat("!scout wheat 48");
  h.fireMergeTimers();
  await vi.waitFor(() => expect(search).toHaveBeenCalledOnce());
  expect(h.taskController.current()?.disclosure.limits.maxBlockChanges).toBe(0);
  chat("!stop");
  await h.untilTurnSettled();
  expect(captured?.aborted).toBe(true);
  expect(h.taskTerminalReasons).toEqual(["owner_stop"]);
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
});
