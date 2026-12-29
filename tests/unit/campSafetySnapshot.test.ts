import { expect, it, vi } from "vitest";
import { campWatch } from "../../src/companion/timberCamp.js";
import type { ScoutContext } from "../../src/companion/resourceExploration.js";
import { MineflayerAdapter } from "../../src/minecraft/mineflayerAdapter.js";
import { loadedHostileWithin } from "../../src/minecraft/mineflayerObservation.js";

const position = (x: number) => ({ x, y: 64, z: 0 });
const entity = (id: number, type: string, x: number) => ({ id, type, position: position(x) });

function fixture() {
  const bot = {
    entity: entity(1, "player", 0),
    players: { Owner: { entity: entity(2, "player", 50) } },
    entities: [entity(3, "hostile", 24)],
    health: 20,
    food: 19,
    time: { timeOfDay: 10000 },
    inventory: { items: () => [{ name: "oak_log", count: 10 }] },
  };
  const authority = {
    hostileEntityIds: new Set([41]),
    authorizedHostileEntities: new Map([[41, entity(41, "hostile", 1)]]),
    droppedItemEntityIds: new Set([42]),
    foodFishEntityIds: new Set([43]),
    authorizedFoodFishEntities: new Map([[43, entity(43, "water_creature", 1)]]),
  };
  const observe = vi.fn();
  const adapter: MineflayerAdapter = Object.assign(Object.create(MineflayerAdapter.prototype), {
    ...authority,
    connection: { currentBot: () => bot, currentWorldIdentity: () => "world" },
    ownerSighting: { observe },
    worldSpawn: position(-100),
  });
  return { adapter, bot, authority, observe };
}

it("reads live camp state synchronously without replacing tool grants or owner history", () => {
  const { adapter, bot, authority, observe } = fixture();
  const grants = structuredClone(authority);
  const first = adapter.campSafetySnapshot("Owner");
  expect(first).toMatchObject({
    ownerPosition: position(50),
    worldSpawn: position(-100),
    inventorySummary: [{ name: "oak_log", count: 10 }],
    health: 20,
    timeOfDay: 10000,
    weather: "clear",
  });
  expect(loadedHostileWithin(first, first.botPosition, 24)).toBe(true);
  bot.entities[0]!.position.x = 100;
  bot.health = 18;
  const next = adapter.campSafetySnapshot("Missing");
  expect(next.health).toBe(18);
  expect(next.ownerPosition).toBeUndefined();
  expect(loadedHostileWithin(next, next.botPosition, 24)).toBe(false);
  expect(loadedHostileWithin(first, first.botPosition, 24)).toBe(true);
  expect(adapter).toMatchObject(grants);
  expect(observe).not.toHaveBeenCalled();
});

it("detects loaded hostiles near the owner and shelter beyond a full passive page", () => {
  const { adapter, bot } = fixture();
  bot.entities = Array.from({ length: 64 }, (_, i) => entity(i + 10, "animal", 1));
  bot.entities.push(entity(90, "hostile", 32), entity(91, "hostile", -34));
  const snapshot = adapter.campSafetySnapshot("Owner");
  expect(snapshot.nearbyHostiles).toEqual([]);
  expect(loadedHostileWithin(snapshot, snapshot.botPosition, 24)).toBe(false);
  expect(loadedHostileWithin(snapshot, snapshot.ownerPosition!, 18)).toBe(true);
  expect(loadedHostileWithin(snapshot, position(-10), 24)).toBe(true);
});

it("refuses to sample a stale bot while reconnecting", () => {
  const { adapter } = fixture();
  Object.assign(adapter, { reconnectGate: "waiting" });
  expect(() => adapter.campSafetySnapshot("Owner")).toThrow(/not connected/);
});

it.each([0, 64])("keeps the timber height check local for a page of %i animals", (count) => {
  const { adapter, bot, authority } = fixture();
  const grants = structuredClone(authority);
  bot.entities = Array.from({ length: count }, (_, i) => entity(100 + i, "animal", 1));
  const zombie = entity(81, "hostile", 20);
  bot.entities.push(zombie);
  for (const dy of [-10, -5, 0, 5, 6]) {
    zombie.position.y = 64 + dy;
    const w = adapter.campSafetySnapshot("Owner");
    expect(loadedHostileWithin(w, w.botPosition, 24)).toBe(true);
    expect(loadedHostileWithin(w, w.botPosition, 24, 5)).toBe(Math.abs(dy) <= 5);
    expect(w.nearbyHostiles.length).toBe(count ? 0 : 1);
  }
  expect(adapter).toMatchObject(grants);
});

it("retains the off-page risk band without treating a distance change as the same mob", () => {
  const { adapter, bot, authority } = fixture();
  const grants = structuredClone(authority);
  bot.entities = Array.from({ length: 64 }, (_, i) => entity(i + 10, "animal", 1));
  const extra = entity(1003, "hostile", 31);
  bot.entities.push(extra);
  const trace = vi.fn();
  const watch = campWatch({ trace } as unknown as ScoutContext, { x: -0.5, y: 64, z: -0.5 });
  for (const x of [31, 29, 27]) {
    extra.position.x = x;
    const w = adapter.campSafetySnapshot("Owner");
    expect(w.nearbyHostiles).toEqual([]);
    expect(watch(w, "probe", 10)).toEqual({ near: true, closing: false, persistent: false });
    expect(trace).toHaveBeenLastCalledWith("camp_watch", {
      watchPhase: "probe",
      standing: 10,
      botBand: "near",
      campBand: "near",
      motion: "unknown",
    });
  }
  expect(adapter).toMatchObject(grants);
});

it.each([
  [29.75, "Owner", "unseen"],
  [30, "Owner", "margin"],
  [32, "Owner", "inner"],
  [32, "Missing", "missing"],
] as const)("reports a bounded owner category at x=%s for %s", (x, owner, category) => {
  const { bot, adapter } = fixture();
  bot.entities = [entity(73, "hostile", x)];
  const trace = vi.fn();
  const observe = campWatch({ trace } as unknown as ScoutContext, position(0));
  const snapshot = adapter.campSafetySnapshot(owner);
  observe(snapshot, "consent", 6);
  expect(trace.mock.calls[0]![1]).not.toHaveProperty("ownerBand");
  for (const phase of ["swing", "halt"] as const) {
    observe(snapshot, phase, 6);
    expect(trace).toHaveBeenLastCalledWith(
      "camp_watch",
      expect.objectContaining({ watchPhase: phase, botBand: "near", ownerBand: category }),
    );
  }
});
