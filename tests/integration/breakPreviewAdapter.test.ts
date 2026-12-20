import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { MineflayerAdapter } from "../../src/minecraft/mineflayerAdapter.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { observeBlockConfirmations } from "../../src/companion/blockConfirmationPreview.js";

const { createBot } = vi.hoisted(() => ({ createBot: vi.fn() }));
vi.mock("mineflayer", () => ({ createBot }));
vi.mock("mineflayer-pathfinder", () => ({
  default: { pathfinder: vi.fn(), Movements: class {}, goals: {} },
}));
vi.mock("../../src/minecraft/bridgeProofIssuer.js", () => ({
  createBridgeProofIssuer: () => ({
    issue: async () => ({ fakeHost: "preview-fixture", close: async () => {} }),
    close: async () => {},
  }),
}));

const position = { x: 12, y: 67, z: 11 };
async function fixture() {
  const write = vi.fn();
  const bot = Object.assign(new EventEmitter(), {
    _client: Object.assign(new EventEmitter(), {
      write,
      end: vi.fn(),
      socket: { end: vi.fn(), destroy: vi.fn() },
    }),
    pathfinder: { setMovements: vi.fn(), stop: vi.fn(), setGoal: vi.fn() },
    end: vi.fn(),
    clearControlStates: vi.fn(),
    setControlState: vi.fn(),
    stopDigging: vi.fn(),
    game: { dimension: "overworld" },
    world: {},
    blockAt: () => ({ name: "oak_log", stateId: 17 }),
    loadPlugin: vi.fn(),
    dig: vi.fn(),
  });
  createBot.mockReturnValue(bot);
  const adapter = new MineflayerAdapter({
    host: "127.0.0.1",
    port: 25565,
    botUsername: "WhiteLily",
    ownerUsername: "TestOwner",
    dataRoot: tmpdir(),
  });
  const ready = adapter.connect();
  await vi.waitFor(() => expect(bot.listenerCount("spawn")).toBeGreaterThan(1));
  bot.emit("spawn");
  await ready;
  return { write, bot, adapter };
}
it.each([3, 24, 50])(
  "freezes ore reveal time %i through refresh but never adds it to clear",
  async (tenths) => {
    const { write, bot, adapter } = await fixture();
    try {
      bot.blockAt = () => ({ name: "iron_ore", stateId: 29 });
      const handle = adapter.beginBreakPreview([{ position, blockName: "iron_ore" }], tenths)!;
      expect(handle.refresh()).toBe(true);
      handle.clear();
      const packets = write.mock.calls.map(([, p]) => JSON.parse(p.data.toString("utf8")));
      expect(packets[0]).toEqual({
        v: 1,
        dimension: "minecraft:overworld",
        blocks: [{ ...position, blockId: "minecraft:iron_ore" }],
        oreRevealTenths: tenths,
      });
      expect(packets[1]).toEqual(packets[0]);
      expect(packets[2]).toEqual({ v: 1, dimension: "minecraft:overworld", blocks: [] });
    } finally {
      await adapter.disconnect();
    }
  },
);
it("sends only the selected block while confirmation is pending and clears on denial", async () => {
  const { write, bot, adapter } = await fixture();
  const lease = { id: "test", startedAt: 12 };
  const store = new ConfirmationStore();
  const stop = observeBlockConfirmations(
    store,
    { current: () => ({ lease }), isLeaseLive: () => true },
    adapter,
  );
  try {
    const item = store.createGameAction(
      "confirm",
      { kind: "dig_block", position, blockName: "oak_log" },
      lease,
    );
    expect(store.denyGameAction(item.id, lease)).toEqual({ ok: true });
    expect(
      write.mock.calls.map(([name, p]) => [
        name,
        p.channel,
        JSON.parse(p.data.toString("utf8")).blocks,
      ]),
    ).toEqual([
      [
        "custom_payload",
        "whitelily:break_preview_v1",
        [{ ...position, blockId: "minecraft:oak_log" }],
      ],
      ["custom_payload", "whitelily:break_preview_v1", []],
    ]);
    expect(bot.dig).not.toHaveBeenCalled();
  } finally {
    stop();
    await adapter.disconnect();
  }
});
it("invalidates a preview on same-dimension respawn and connection end", async () => {
  const { write, bot, adapter } = await fixture();
  try {
    const targets = [{ position, blockName: "oak_log" }];
    const handle = adapter.beginBreakPreview(targets)!;
    expect(handle.refresh()).toBe(true);
    bot._client.emit("respawn", { worldName: "overworld" });
    expect(handle.refresh()).toBe(false);
    handle.clear();
    expect(write).toHaveBeenCalledTimes(2);
    bot.emit("spawn");
    const current = adapter.beginBreakPreview(targets)!;
    await adapter.disconnect();
    expect(current.refresh()).toBe(false);
    current.clear();
    expect(adapter.beginBreakPreview(targets)).toBeUndefined();
    expect(write).toHaveBeenCalledTimes(3);
  } finally {
    await adapter.disconnect();
  }
});
it("doesn't propagate connection errors from the optional overlay", async () => {
  const { bot, adapter } = await fixture();
  try {
    Object.defineProperty(bot.game, "dimension", {
      get() {
        throw Error("not ready");
      },
    });
    expect(adapter.beginBreakPreview([{ position, blockName: "oak_log" }])).toBeUndefined();
  } finally {
    await adapter.disconnect();
  }
});
