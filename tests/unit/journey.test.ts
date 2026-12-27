import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { expect, it, vi, afterEach } from "vitest";
import { connectJourney, locateVillage } from "../../src/minecraft/journey.js";

afterEach(() => {
  vi.useRealTimers();
});
function fixture() {
  const channel = "whitelily:journey_v1";
  const wire = new EventEmitter();
  const ops: string[] = [];
  const id = "a".repeat(32);
  function respond(s: string) {
    wire.emit("custom_payload", { channel, data: Buffer.from(s) });
  }
  const client = Object.assign(wire, {
    write(_key: string, { data }: { data: Buffer }) {
      ops.push(data.toString());
    },
  });
  const bot = { _client: client, world: {}, game: { dimension: "overworld" } } as unknown as Bot;
  const ac = new AbortController();
  return { wire, bot, ops, id, respond, ac };
}
it("accepts only a matching locate reply with bounded X/Z, never a structure Y", async () => {
  const { bot, ops, respond, wire, ac } = fixture();
  const result = locateVillage(bot, ac.signal, () => true);
  const id = ops[0]!.slice(0, 32);
  respond("f".repeat(32) + "|village|4|4");
  respond(id + "|village|40000000|0");
  respond(id + "|village|-7|326");
  expect(await result).toEqual({ status: "village", x: -7, z: 326 });
  expect(wire.listenerCount("custom_payload")).toBe(0);
});
it("requires the server offer, acknowledges construction pauses, and releases on abort", async () => {
  const { bot, ops, respond, wire, ac, id } = fixture();
  const result = connectJourney(bot, ac.signal, () => true);
  respond(ops[0]!.slice(0, 32) + "|offer|" + id);
  expect(ops.at(-1)).toBe(id + "|start");
  respond(id + "|ready");
  const handle = await result;
  if (handle.status !== "ready") throw Error(handle.status);
  const paused = handle.session.pause();
  respond(id + "|paused");
  expect(await paused).toBe(true);
  const resume = handle.session.resume();
  respond(id + "|resumed");
  expect(await resume).toBe(true);
  ac.abort();
  expect(handle.session.signal.aborted).toBe(true);
  expect(ops.at(-1)).toBe(id + "|cancel");
  expect(wire.listenerCount("custom_payload")).toBe(0);
});
it("expires on missing renewals and cancels even during pause", async () => {
  vi.useFakeTimers();
  const { bot, ops, respond, ac, id } = fixture();
  const result = connectJourney(bot, ac.signal, () => true);
  respond(ops[0]!.slice(0, 32) + "|offer|" + id);
  respond(id + "|ready");
  const h = await result;
  if (h.status !== "ready") throw Error(h.status);
  const pause = h.session.pause();
  respond(id + "|paused");
  await pause;
  await vi.advanceTimersByTimeAsync(5500);
  expect(ops).toContain(id + "|renew");
  expect(h.session.signal.aborted).toBe(true);
  expect(ops.at(-1)).toBe(id + "|cancel");
});
