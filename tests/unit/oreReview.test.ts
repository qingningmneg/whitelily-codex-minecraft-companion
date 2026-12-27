import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";
import { beginOreReview } from "../../src/minecraft/oreReview.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
function setup(options = { focus: true, freeze: true }) {
  const writes: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    write: (name: string, packet: { channel: string; data: Buffer }) => {
      expect(name).toBe("custom_payload");
      expect(packet.channel).toBe("whitelily:ore_review_v2");
      writes.push(packet.data.toString("utf8"));
    },
  });
  const source = { name: "iron_ore", stateId: 8 };
  const bot = {
    _client: client,
    world: {},
    game: { dimension: "overworld" },
    blockAt: () => source,
  } as unknown as Bot;
  const signal = new AbortController();
  const consent = new LoggingConsent();
  const blocks = [{ position: { x: 1, y: 2, z: 3 }, blockName: "iron_ore" }];
  const legacy = vi.fn(() => ({ clear: vi.fn(), refresh: () => true }));
  const say = vi.fn(async (_line: string) => {});
  const trace = vi.fn();
  const start = () =>
    consent.ask(
      {
        beginOreReview: (targets, timing, prefs, abort) =>
          beginOreReview(bot, targets, timing, prefs, abort, () => true),
        beginBreakPreview: legacy,
      },
      blocks,
      signal.signal,
      () => true,
      say,
      "铁矿石",
      async () => 33,
      trace,
      async () => options,
    );
  const id = "e".repeat(32);
  const reply = (op: string, token = id) =>
    client.emit("custom_payload", {
      channel: "whitelily:ore_review_v2",
      data: Buffer.from(token + "|" + op),
    });
  const offer = () => reply("offer|" + id, writes[0]!.split("|")[0]);
  const open = async () => {
    await vi.advanceTimersByTimeAsync(5);
    offer();
    expect(consent.answer("挖吧")).toBe(false);
    reply("ready");
    await vi.advanceTimersByTimeAsync(5);
  };
  return {
    start,
    open,
    bot,
    writes,
    consent,
    client,
    signal,
    reply,
    offer,
    legacy,
    say,
    source,
    trace,
    id,
  };
}
it("keeps a threatened freeze alive to its original deadline, without granting a dig", async () => {
  const f = setup();
  const task = f.start();
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(false);
  await f.open();
  expect(f.consent.noteFrozenThreat(new AbortController().signal)).toBe(false);
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(true);
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(true);
  await vi.advanceTimersByTimeAsync(44900);
  expect(f.consent.waitingForOre).toBe(true);
  expect(f.writes.filter((s) => s.endsWith("|renew"))).toHaveLength(23);
  await vi.advanceTimersByTimeAsync(100);
  await expect(task).resolves.toBe("timeout");
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(false);
  expect(f.consent.answer("挖吧")).toBe(false);
});
it("a threat disallows the current batch even after release without affecting another batch", async () => {
  const f = setup({ focus: false, freeze: true });
  const task = f.start();
  await f.open();
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(true);
  expect(f.consent.answer("挖吧")).toBe(true);
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(false);
  expect(f.writes.at(-1)).toBe(f.id + "|release");
  expect(f.consent.waitingForOre).toBe(true);
  f.reply("resumed");
  await expect(task).resolves.toBe("unsafe");
  f.writes.length = 0;
  const next = f.start();
  await f.open();
  expect(f.consent.answer("挖吧")).toBe(true);
  f.reply("resumed");
  await expect(next).resolves.toBe("allowed");
});
it("uses an immutable open and waits for the resumed tick after explicit consent", async () => {
  const f = setup();
  const finished = vi.fn();
  const task = f.start().then(finished);
  await f.open();
  expect(f.writes[1]).toContain(f.id + "|both\n");
  expect(f.writes[1]).toContain('"oreRevealTenths":33');
  expect(f.say).toHaveBeenCalledWith(expect.stringContaining("世界已暂停"));
  expect(f.consent.answer("继续")).toBe(false);
  await vi.advanceTimersByTimeAsync(4000);
  expect(f.writes.slice(2)).toEqual(Array(3).fill(f.id + "|renew"));
  f.reply("resumed");
  expect(f.consent.answer("挖吧")).toBe(true);
  f.consent.answer("挖吧");
  expect(f.writes.filter((s) => s.endsWith("|release"))).toHaveLength(1);
  f.reply("resumed", "0".repeat(32));
  await vi.advanceTimersByTimeAsync(40);
  expect(finished).not.toHaveBeenCalled();
  f.reply("resumed");
  await task;
  expect(finished).toHaveBeenCalledWith("allowed");
  expect(f.legacy).not.toHaveBeenCalled();
  expect(f.client.listenerCount("custom_payload")).toBe(0);
  expect(JSON.stringify(f.trace.mock.calls)).not.toMatch(/iron_ore|overworld|挖吧|eeeeeeee/);
});
it.each([
  "cancelled",
  "render_failed",
  "lost",
  "changed",
  "abort",
  "respawn",
  "end",
  "state",
  "missing_ack",
  "expired",
])("never approves after %s", async (code) => {
  const f = setup();
  const p = f.start();
  await f.open();
  if (code === "abort") f.signal.abort();
  else if (code === "end" || code === "respawn") f.client.emit(code);
  else if (code === "state") {
    f.source.stateId++;
    f.consent.answer("挖吧");
  } else if (code === "missing_ack") {
    f.consent.answer("挖吧");
    await vi.advanceTimersByTimeAsync(4100);
  } else if (code === "expired") await vi.advanceTimersByTimeAsync(45000);
  else f.reply(code);
  f.reply("resumed");
  await expect(p).resolves.not.toBe("allowed");
  expect(f.consent.answer("挖吧")).toBe(false);
  expect(f.client.listenerCount("custom_payload")).toBe(0);
  expect(f.legacy).not.toHaveBeenCalled();
});
it.each(["unsupported", "unsafe", "population", "busy"])(
  "explains %s before offering regular highlights",
  async (code) => {
    const f = setup();
    const p = f.start();
    await vi.advanceTimersByTimeAsync(5);
    if (code === "unsafe") {
      f.offer();
      f.reply(code);
    } else if (code !== "unsupported") f.reply(code, f.writes[0]!.split("|")[0]);
    await vi.advanceTimersByTimeAsync(1600);
    expect(f.legacy).toHaveBeenCalledOnce();
    expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(false);
    expect(f.say.mock.calls[0]?.[0]).toMatch(/世界仍在运行|已有时间控制/);
    expect(f.consent.answer("取消")).toBe(true);
    await expect(p).resolves.toBe("denied");
  },
);
it.each([false, true])(
  "explains a withdrawn review only with a third player (guest=%s)",
  async (guest) => {
    const f = setup();
    const p = f.start();
    await f.open();
    Object.assign(f.bot, {
      players: { Owner: {}, WhiteLily: {}, ...(guest ? { Visitor: {} } : {}) },
    });
    f.reply("changed");
    await expect(p).resolves.toBe(guest ? "population" : "changed");
    expect(f.legacy).not.toHaveBeenCalled();
    expect(f.consent.answer("挖吧")).toBe(false);
    expect(JSON.stringify(f.trace.mock.calls)).not.toContain("Visitor");
  },
);

it("never falls back when an open may have reached the world", async () => {
  const f = setup();
  const p = f.start();
  await vi.advanceTimersByTimeAsync(10);
  f.offer();
  await vi.advanceTimersByTimeAsync(4000);
  await expect(p).resolves.toBe("changed");
  expect(f.writes.at(-1)).toBe(f.id + "|cancel");
  expect(f.legacy).not.toHaveBeenCalled();
});
it.each([
  [true, false, "focus"],
  [false, true, "freeze"],
] as const)("keeps the modes independent (%s,%s)", async (focus, freeze, op) => {
  const f = setup({ focus, freeze });
  const p = f.start();
  await f.open();
  expect(f.writes[1]).toContain(f.id + "|" + op + "\n");
  expect(f.say.mock.calls[0]![0].includes("世界已暂停")).toBe(freeze);
  expect(f.consent.noteFrozenThreat(f.signal.signal)).toBe(freeze);
  f.consent.cancel();
  await expect(p).resolves.toBe("changed");
});
it("accepts the exact English HUD commands only on a live ore review", async () => {
  const f = setup();
  const p = f.start();
  await f.open();
  expect(f.consent.answer("do not dig this batch")).toBe(false);
  expect(f.consent.answer("dig this batch")).toBe(true);
  expect(f.consent.answer("cancel")).toBe(true);
  f.reply("resumed");
  await expect(p).resolves.toBe("denied");
});
it("leaves both options off by default and never offers to pause", async () => {
  const f = setup({ focus: false, freeze: false });
  const p = f.start();
  await vi.advanceTimersByTimeAsync(10);
  expect(f.writes).toHaveLength(0);
  expect(f.legacy).toHaveBeenCalledOnce();
  f.consent.answer("取消");
  await expect(p).resolves.toBe("denied");
});
