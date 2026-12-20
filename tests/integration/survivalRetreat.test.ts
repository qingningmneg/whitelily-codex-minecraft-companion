import { afterEach, expect, it, vi } from "vitest";
import { AutonomyScheduler, type AutonomyReason } from "../../src/autonomy/autonomyScheduler.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { fixture } from "../support/survivalFixture.js";

const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await teardownCompanionHarnesses(harnesses.splice(0));
});

it.each(["retreat", "eat", "withdrawn", "blocked"] as const)(
  "handles a 20 to 15 to 6 block approach (%s)",
  async (grant) => {
    const f = await fixture();
    const h = await createCompanionHarness({
      compatibilityVerified: true,
      safetyPresetAllows: true,
      localActions: { survival: f.survival },
    });
    harnesses.push(h);
    await h.start();
    h.mode.setMode("autonomous");
    await f.command(grant === "eat" ? "eat" : "retreat");
    f.flags.blocked = grant === "blocked";
    f.game.world.food = 20;
    const enemy = { entityId: 2, kind: "zombie", position: { x: -20, y: 64, z: 0 } };
    f.game.world.nearbyHostiles = [enemy];
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let turn: Promise<void> | undefined;
    const requestTurn = vi.fn(
      (reason: AutonomyReason) => (turn = h.service.requestAutonomousTurn(reason)),
    );
    const scheduler = new AutonomyScheduler({
      mode: h.mode,
      minecraft: f.game,
      ownerUsername: () => "TestOwner",
      isBusy: () => h.service.isBusyForAutonomy(),
      requestTurn,
      requestLocalCheck: (reason) =>
        (turn = h.service.requestAutonomousTurn(reason, { localOnly: true })),
    });
    vi.spyOn(h.autonomy, "notifyThreat").mockImplementation(() => scheduler.notifyThreat());
    scheduler.start();
    const signal = async (kind: "hostile_nearby" | "hostile_close", distance: number) => {
      enemy.position.x = f.game.world.botPosition.x - distance;
      const event = { kind, entityId: 2, entityKind: "zombie", position: { ...enemy.position } };
      f.game.emit(event);
      h.minecraft.emit(event);
      await vi.advanceTimersByTimeAsync(0);
      await turn;
    };
    await signal("hostile_nearby", 15);
    if (grant === "withdrawn") await f.command("off");
    expect(f.actions).toEqual([]);
    await signal("hostile_close", 6);
    expect(f.actions).toEqual(grant === "retreat" ? ["move"] : []);
    await signal("hostile_close", 6);
    expect(f.actions).toEqual(grant === "retreat" ? ["move"] : []);
    expect(requestTurn).toHaveBeenCalledTimes(1);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.minecraft.chatLog).toHaveLength(grant === "blocked" ? 1 : 0);
    if (grant === "blocked") expect(h.minecraft.chatLog[0]).toContain("危险");
    if (grant === "eat") {
      await f.command("retreat");
      await vi.advanceTimersByTimeAsync(60_000);
      await turn;
      expect(f.actions).toEqual(["move"]);
      expect(h.codex.turnsFor("execution")).toHaveLength(0);
    }
    scheduler.stop();
  },
);

it("starts the retreat interval at the first authorized close approach", async () => {
  const f = await fixture();
  await f.command("retreat");
  vi.useFakeTimers({ toFake: ["Date"] });
  const enemy = { entityId: 2, kind: "zombie", position: { x: -15, y: 64, z: 0 } };
  f.game.world.nearbyHostiles = [enemy];
  const attempt = () => f.survival.run("nearby_threat", () => true);
  await attempt();
  vi.setSystemTime(Date.now() + 45_000);
  enemy.position.x = -6;
  f.flags.blocked = true;
  await attempt();
  expect(f.actions).toEqual([]);
  f.flags.blocked = false;
  vi.setSystemTime(Date.now() + 179_999);
  expect(await attempt()).toMatchObject({ reason: "cooldown" });
  expect(f.actions).toEqual([]);
  vi.setSystemTime(Date.now() + 1);
  await attempt();
  expect(f.actions).toEqual(["move"]);
});

it("does not abort or restart a safe move when crossing eight while already retreating", async () => {
  const f = await fixture();
  await f.command("retreat");
  f.game.world.nearbyHostiles = [{ entityId: 2, kind: "zombie", position: { x: -6, y: 64, z: 0 } }];
  f.game.moveTo = async (target, signal) => {
    f.actions.push("move");
    f.game.emit({
      kind: "hostile_close",
      entityId: 2,
      entityKind: "zombie",
      position: { x: -6, y: 64, z: 0 },
    });
    expect(signal.aborted).toBe(false);
    expect(await f.survival.run("nearby_threat", () => true)).toMatchObject({ reason: "busy" });
    f.game.world.botPosition = { ...target };
  };
  expect(await f.survival.run("nearby_threat", () => true)).toMatchObject({ status: "verified" });
  expect(f.actions).toEqual(["move"]);
});

it.each(["off", "owner takeover", "new threat"])(
  "aborts an in-flight retreat on %s and rejects a late arrival",
  async (cause) => {
    const f = await fixture();
    f.game.world.nearbyHostiles = [
      { entityId: 2, kind: "zombie", position: { x: -2, y: 64, z: 0 } },
    ];
    await f.command("retreat");
    const entered = Promise.withResolvers<AbortSignal>();
    const arrival = Promise.withResolvers<void>();
    const results: string[] = [];
    f.executor.onResult((result) => results.push(result.status));
    f.game.moveTo = async (target, signal) => {
      f.actions.push("move");
      entered.resolve(signal);
      await arrival.promise;
      f.game.world.botPosition = { ...target };
    };

    const run = f.survival.run("nearby_threat", () => true);
    const signal = await entered.promise;
    if (cause === "off") await f.command("off");
    else if (cause === "new threat")
      f.game.emit({
        kind: "hostile_nearby",
        entityId: 3,
        entityKind: "skeleton",
        position: { x: 2, y: 64, z: 0 },
      });
    else f.survival.interrupt();
    const abortedBeforeArrival = signal.aborted;
    arrival.resolve();

    expect(await run).toMatchObject({
      status: "blocked",
      reason: cause === "new threat" ? "failed" : "owner_stop",
    });
    await f.executor.waitForIdle();
    expect(abortedBeforeArrival).toBe(true);
    expect(f.game.world.botPosition.x).toBeGreaterThan(0);
    expect(results).toEqual(["cancelled"]);
    expect(f.actions).toEqual(["move"]);
    expect(f.taskController.current()).toBeNull();
    expect(await f.command("status")).toContain(cause === "off" ? "撤退关闭" : "撤退开启");
  },
);

it.each(["during the probe", "after the probe snapshot"])(
  "refuses to pass through a hostile that moves onto the escape route %s",
  async (when) => {
    const f = await fixture();
    const enemy = { entityId: 2, kind: "zombie", position: { x: -2, y: 64, z: 0 } };
    f.game.world.nearbyHostiles = [enemy];
    await f.command("retreat");
    const probe = f.game.probeDryPath;
    const snapshot = f.game.snapshot.bind(f.game);
    let probed = false;
    f.game.probeDryPath = async (...args) => {
      const result = await probe(...args);
      probed = true;
      if (when === "during the probe") enemy.position.x = 1;
      return result;
    };
    f.game.snapshot = async (owner) => {
      const result = await snapshot(owner);
      if (probed && when === "after the probe snapshot") enemy.position.x = 1;
      return result;
    };

    const result = await f.survival.run("nearby_threat", () => true);
    // The destination is still farther away, but the first step is occupied.
    expect(enemy.position.x).toBe(1);
    expect(f.actions).toEqual([]);
    expect(result?.status).toBe("blocked");
    expect(f.taskController.current()).toBeNull();
    expect(await f.command("status")).toContain("撤退开启");
  },
);

it.each(["elevation", "missing floor"])("refuses unsafe retreat paths with %s", async (hazard) => {
  const f = await fixture();
  f.game.world.nearbyHostiles = [{ entityId: 2, kind: "zombie", position: { x: -2, y: 64, z: 0 } }];
  await f.command("retreat");
  if (hazard === "elevation")
    f.game.probeDryPath = async (from, to) => [from, { ...to, y: 65 }, to];
  else f.game.inspectBlock = vi.fn(async () => null);
  expect(await f.survival.run("nearby_threat", () => true)).toMatchObject({ reason: "danger" });
  if (hazard === "missing floor") expect(f.game.inspectBlock).toHaveBeenCalled();
  expect(f.game.moveTo).not.toHaveBeenCalled();
});

it.each(["off", "unsafeMiddle", "unknown", "authorized"])(
  "checks every retreat node and authority %s",
  async (kind) => {
    const f = await fixture();
    f.game.world.nearbyHostiles = [
      { entityId: 2, kind: "zombie", position: { x: -2, y: 64, z: 0 } },
    ];
    if (kind !== "off") await f.command("retreat");
    f.flags.wet = kind === "unsafeMiddle";
    f.flags.blocked = kind === "unknown";
    const outcome = await f.survival.run("nearby_threat", () => true);
    if (kind === "authorized") {
      expect(f.actions).toEqual(["move"]);
      expect(f.game.moveTo).toHaveBeenCalledWith(
        { x: 4, y: 64, z: 0 },
        expect.any(AbortSignal),
        [0, 1, 2, 3, 4].map((x) => ({ x, y: 64, z: 0 })),
        "retreat",
      );
      expect(f.game.world.botPosition.x).toBeGreaterThan(0);
      expect(f.game.world.botPosition.x).toBeLessThanOrEqual(4);
      expect(outcome?.status).toBe("verified");
    } else expect(f.game.moveTo).not.toHaveBeenCalled();
  },
);
