import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AutonomyScheduler } from "../../src/autonomy/autonomyScheduler.js";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { fixture } from "../support/survivalFixture.js";

const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await teardownCompanionHarnesses(harnesses.splice(0));
});

async function setup(quiet = false) {
  const f = await fixture();
  const store = new ScopedMemoryStore(join(f.dataRoot, "preferences.json"));
  if (quiet) {
    await store.applyPreference(
      { ownerKey: "testowner", sourceTurn: 1, key: "proactive", value: "quiet", scope: "global" },
      0,
    );
  }
  const h = await createCompanionHarness({
    scopedMemories: store,
    compatibilityVerified: true,
    safetyPresetAllows: true,
    localActions: { survival: f.survival },
  });
  harnesses.push(h);
  await h.start();
  h.mode.setMode("autonomous");
  h.minecraft.world.food = f.game.world.food;
  f.stock.bread = 1;
  vi.useFakeTimers({ toFake: ["Date"] });
  return { h, f, store };
}

const recheck = { localOnly: true } as const;

it("honors quiet for local food hints, while retrying a refilled meal after two minutes", async () => {
  const { h, f } = await setup(true);
  await f.command("eat");
  await h.service.requestAutonomousTurn("hungry");
  expect(h.minecraft.chatLog).toEqual([]);
  expect(h.autonomy.proactiveMarks).toBe(0);
  f.stock.bread = 2;
  vi.setSystemTime(Date.now() + 119_999);
  await h.service.requestAutonomousTurn("hungry", recheck);
  expect(f.actions).toEqual([]);
  vi.setSystemTime(Date.now() + 1);
  await h.service.requestAutonomousTurn("hungry", recheck);
  expect(f.actions).toEqual(["eat"]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it("marks only delivered hints and suppresses the next identical observation", async () => {
  const { h, f } = await setup();
  await f.command("eat");
  h.autonomy.canChat = false;
  await h.service.requestAutonomousTurn("hungry");
  expect(h.autonomy.proactiveMarks).toBe(0);
  h.autonomy.canChat = true;
  for (let i = 0; i < 2; i++) {
    vi.setSystemTime(Date.now() + 15 * 60_000);
    await h.service.requestAutonomousTurn("hungry");
  }
  expect(h.minecraft.chatLog).toHaveLength(1);
  expect(h.minecraft.chatLog[0]).toContain("补给");
  expect(h.autonomy.proactiveMarks).toBe(1);
  h.minecraft.world.food--;
  vi.setSystemTime(Date.now() + 15 * 60_000);
  await h.service.requestAutonomousTurn("hungry");
  expect(h.autonomy.proactiveMarks).toBe(2);
});

it("handles a grant after a reminder at the next idle tick without another model turn", async () => {
  const { h, f } = await setup();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  f.stock.bread = 2;
  h.codex.queueResponse(
    JSON.stringify({
      reply: "我有点饿了。",
      proactiveKind: "chat",
      task: null,
      memoryCandidates: [],
    }),
  );
  let turn: Promise<void> | undefined;
  const scheduler = new AutonomyScheduler({
    mode: h.mode,
    minecraft: h.minecraft,
    ownerUsername: () => "TestOwner",
    isBusy: () => h.service.isBusyForAutonomy(),
    requestTurn: (reason) => (turn = h.service.requestAutonomousTurn(reason)),
    requestLocalCheck: (reason) => (turn = h.service.requestAutonomousTurn(reason, recheck)),
  });
  const tick = async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    await turn;
  };
  scheduler.start();
  await tick();
  expect(h.minecraft.chatLog).toEqual(["我有点饿了。"]);
  await tick();
  expect(f.actions).toEqual([]);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  await f.command("eat");
  await tick();
  scheduler.stop();
  expect(f.actions).toEqual(["eat"]);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.autonomy.proactiveMarks).toBe(1);
});

it("holds routine hints during local rechecks even with new evidence", async () => {
  const { h, f } = await setup();
  await f.command("eat");
  await h.service.requestAutonomousTurn("hungry", recheck);
  expect(h.minecraft.chatLog).toEqual([]);
  expect(f.actions).toEqual([]);
  expect(h.codex.turnsFor("execution")).toHaveLength(0);
});

it.each(["danger", "low_health", "effect_unverified"])(
  "keeps the %s safety notice even when quiet",
  async (reason) => {
    const { h, f } = await setup(true);
    await f.command("eat");
    if (reason === "danger") {
      f.game.world.nearbyHostiles = [
        { entityId: 1, kind: "zombie", position: { x: 1, y: 64, z: 0 } },
      ];
    } else if (reason === "low_health") f.game.world.health = 7;
    else vi.spyOn(f.ledger, "pending").mockRejectedValue(new Error("unavailable"));
    await h.service.requestAutonomousTurn("hungry", recheck);
    expect(h.minecraft.chatLog.join("")).toMatch(/危险|生命值|未核实|没核实/);
    expect(h.autonomy.proactiveMarks).toBe(1);
    expect(f.actions).toEqual([]);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
  },
);

it("does not replace an unreadable preference with a public status or failure", async () => {
  const { h, f, store } = await setup(true);
  await f.command("eat");
  vi.spyOn(store, "export").mockRejectedValue(new Error("unavailable"));
  await h.service.requestAutonomousTurn("hungry");
  expect(h.minecraft.chatLog).toEqual([]);
  expect(h.autonomy.proactiveMarks).toBe(0);
});
