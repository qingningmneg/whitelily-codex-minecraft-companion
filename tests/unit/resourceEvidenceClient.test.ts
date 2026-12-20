import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceEvidenceClient } from "../../src/minecraft/resourceEvidenceClient.js";
import * as evidenceCodec from "../../src/minecraft/resourceEvidenceProtocol.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceInventory,
  type EvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

const CHANNEL = "whitelily:resource_evidence_v1";
const epoch = {
  session: "11111111-1111-4111-8111-111111111111",
  world: "22222222-2222-4222-8222-222222222222",
};
const inventory = (): EvidenceInventory => ({
  slots: Array.from({ length: 41 }, (_, index) =>
    index === 25 ? { name: "minecraft:wheat_seeds", count: 5 } : null,
  ),
  menu: "inventory",
  grid: [null, null, null, null],
  cursor: null,
  complete: true,
});
const clients: ResourceEvidenceClient[] = [];
function fixture() {
  const writes: { name: string; packet: { channel: string; data: Buffer } }[] = [];
  const transport = Object.assign(new EventEmitter(), {
    write: (name: string, packet: { channel: string; data: Buffer }) => {
      writes.push({ name, packet });
    },
  });
  let revision = 0n;
  let current = true;
  let sequence = 0;
  const client = new ResourceEvidenceClient(transport, {
    isCurrent: () => current,
    revision: () => revision,
    now: () => Date.now(),
  });
  clients.push(client);
  const request = (index: number) => decodeEvidenceRequest(writes[index]!.packet.data);
  const reply = (index: number, overrides: Partial<EvidenceResponse> = {}) => {
    const sent = request(index);
    const response: EvidenceResponse = {
      v: 1,
      rid: sent.rid,
      kind: sent.kind,
      epoch,
      seq: String(++sequence),
      status: "ready",
      ...(sent.op ? { op: sent.op } : {}),
      ...(sent.kind === "hello" ? { capabilities: { inventory: true, craftPickup: true } } : {}),
      ...(sent.kind === "identity"
        ? {
            identity: {
              saveId: "33333333-3333-4333-8333-333333333333",
              actorId: "44444444-4444-4444-8444-444444444444",
            },
          }
        : {}),
      ...(["snapshot", "seal"].includes(sent.kind) ? { inventory: inventory() } : {}),
      ...(sent.kind === "seal" ? { craft: { verified: true, takes: [] } } : {}),
      ...overrides,
    };
    transport.emit("custom_payload", { channel: CHANNEL, data: encodeEvidenceResponse(response) });
  };
  const hello = async () => {
    const result = client.hello(new AbortController().signal);
    reply(writes.length - 1);
    return result;
  };
  return {
    client,
    transport,
    writes,
    request,
    reply,
    hello,
    mutate: () => revision++,
    stale: () => (current = false),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  vi.useRealTimers();
});

describe("ordered server evidence client (automated transport)", () => {
  it("issues exact-client save identity that expires without restoring any physical authority", async () => {
    const f = fixture();
    await f.hello();
    const pending = f.client.identity(new AbortController().signal);
    f.reply(1);
    const identity = await pending;
    expect(identity.saveId).toBe("33333333-3333-4333-8333-333333333333");
    expect(identity.actorId).toBe("44444444-4444-4444-8444-444444444444");
    expect(f.client.ownsIdentity(identity)).toBe(true);
    expect(f.client.ownsIdentity({ ...identity })).toBe(false);
    expect(Object.isFrozen(identity)).toBe(true);
    await vi.advanceTimersByTimeAsync(1999);
    expect(f.client.ownsIdentity(identity)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.client.ownsIdentity(identity)).toBe(false);
    expect(f.client.canBeginOperation("1")).toBe(true);
  });

  it.each(["mutate", "stale", "respawn", "writer"] as const)(
    "invalidates accepted save identity after %s",
    async (change) => {
      const f = fixture();
      await f.hello();
      const pending = f.client.identity(new AbortController().signal);
      f.reply(1);
      const identity = await pending;
      if (change === "mutate") f.mutate();
      else if (change === "stale") f.stale();
      else if (change === "respawn") f.transport.emit("respawn", {});
      else f.transport.write = () => {};
      expect(f.client.ownsIdentity(identity)).toBe(false);
    },
  );

  it("preserves a 50ms original deadline instead of starting a fresh 2000ms allowance", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 50);
    const rejected = expect(result).rejects.toThrow("RESOURCE_EVIDENCE_TIMEOUT");
    await vi.advanceTimersByTimeAsync(49);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(Date.now()).toBe(50);
    expect(vi.getTimerCount()).toBe(0);
    f.reply(1); // Late valid response cannot create a trusted current snapshot.
  });

  it("uses exact private immutable snapshot objects and all 41 server slots", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1);
    const snapshot = await result;
    expect(snapshot.inventory.slots).toHaveLength(41);
    expect(snapshot.inventory.slots[25]).toEqual({ name: "minecraft:wheat_seeds", count: 5 });
    expect(f.client.ownsSnapshot(snapshot)).toBe(true);
    expect(f.client.ownsSnapshot({ ...snapshot })).toBe(false);
    expect(Object.isFrozen(snapshot.inventory.slots[25])).toBe(true);
    expect(Object.isFrozen(snapshot.inventory.slots)).toBe(true);
    expect(f.writes[1]?.name).toBe("custom_payload");
    expect(f.writes[1]?.packet.channel).toBe(CHANNEL);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects any intervening physical revision and invalidates accepted stock after a new write", async () => {
    const f = fixture();
    await f.hello();
    const stale = f.client.snapshot(new AbortController().signal, 2000);
    const rejected = expect(stale).rejects.toThrow("RESOURCE_EVIDENCE_STALE");
    f.mutate();
    f.reply(1);
    await rejected;
    const fresh = f.client.snapshot(new AbortController().signal, 2000);
    const accepted = expect(fresh).resolves.toMatchObject({ revision: 1n });
    if (f.writes.length === 3) f.reply(2);
    await accepted;
    const snapshot = await fresh;
    expect(f.client.ownsSnapshot(snapshot)).toBe(true);
    f.mutate();
    expect(f.client.ownsSnapshot(snapshot)).toBe(false);
  });

  it("allows only four pending RPCs and retires only the aborted request", async () => {
    const f = fixture();
    await f.hello();
    const abort = new AbortController();
    const first = f.client.snapshot(abort.signal, 2000);
    const cancelled = expect(first).rejects.toThrow();
    const rest = Array.from({ length: 3 }, () =>
      f.client.snapshot(new AbortController().signal, 2000),
    );
    await expect(f.client.snapshot(new AbortController().signal, 2000)).rejects.toThrow(
      "RESOURCE_EVIDENCE_LIMIT",
    );
    expect(f.writes).toHaveLength(5);
    abort.abort();
    await cancelled;
    const replacement = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1); // cancelled old ID must not settle any newer pending request.
    for (const index of [2, 3, 4, 5]) f.reply(index);
    expect(await Promise.all([...rest, replacement])).toHaveLength(4);
    expect(f.request(5).rid).toBe("6");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("enforces 16 requests per 1000ms without sending the seventeenth", async () => {
    const f = fixture();
    await f.hello();
    await vi.advanceTimersByTimeAsync(1000);
    for (let index = 1; index <= 16; index++) {
      const result = f.client.snapshot(new AbortController().signal, 3000);
      f.reply(index);
      await result;
    }
    await expect(f.client.snapshot(new AbortController().signal, 3000)).rejects.toThrow(
      "RESOURCE_EVIDENCE_LIMIT",
    );
    expect(f.writes).toHaveLength(17);
    await vi.advanceTimersByTimeAsync(1000);
    const next = f.client.snapshot(new AbortController().signal, 4000);
    f.reply(17);
    expect(f.client.ownsSnapshot(await next)).toBe(true);
  });

  it("keeps seal provenance separate from current holdings and cannot authenticate a copied receipt", async () => {
    const f = fixture();
    await f.hello();
    const begun = f.client.begin("1", new AbortController().signal, 2000);
    f.reply(1);
    await begun;
    const result = f.client.seal("1", 0n, new AbortController().signal, 2000);
    f.reply(2, {
      craft: {
        verified: true,
        takes: [{ takeId: "1", itemName: "minecraft:bread", usableCount: 1 }],
      },
    });
    const sealed = await result;
    expect(sealed.craft.takes).toEqual([
      { takeId: "1", itemName: "minecraft:bread", usableCount: 1 },
    ]);
    expect(f.client.ownsSeal(sealed)).toBe(true);
    expect(f.client.ownsSeal({ ...sealed })).toBe(false);
    expect(f.client.ownsSnapshot(sealed)).toBe(true);
    const next = f.client.begin("2", new AbortController().signal, 2000);
    f.client.cancel("1"); // an old cancellation must not retire the new begin.
    f.reply(3);
    await next;
    expect(f.request(3).op).toBe("2");
  });

  it.each(["epoch", "sequence", "kind"])(
    "rejects a mismatched %s before installing inventory",
    async (mismatch) => {
      const f = fixture();
      await f.hello();
      const result = f.client.snapshot(new AbortController().signal, 2000);
      const rejected = expect(result).rejects.toThrow();
      f.reply(1, {
        ...(mismatch === "epoch"
          ? { epoch: { ...epoch, world: "33333333-3333-4333-8333-333333333333" } }
          : {}),
        ...(mismatch === "sequence" ? { seq: "1" } : {}),
        ...(mismatch === "kind"
          ? { kind: "seal", op: "1", craft: { verified: true, takes: [] } }
          : {}),
      });
      await rejected;
    },
  );

  it("closes only its own listeners and rejects in-flight work without changing the transport", async () => {
    const f = fixture();
    const foreign = vi.fn();
    f.transport.on("custom_payload", foreign);
    const originalWrite = f.transport.write;
    const pending = f.client.hello(new AbortController().signal);
    const rejected = expect(pending).rejects.toThrow();
    f.client.close();
    f.client.close();
    await rejected;
    expect(f.transport.listeners("custom_payload")).toEqual([foreign]);
    expect(f.transport.write).toBe(originalWrite);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("timestamps accepted server facts at receipt rather than a delayed promise continuation", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 5000);
    f.reply(1);
    vi.setSystemTime(500);
    expect((await result).observedAt).toBe(0);
  });

  it("rejects a new physical write between response receipt and snapshot consumption", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 5000);
    const rejected = expect(result).rejects.toThrow("RESOURCE_EVIDENCE_STALE");
    f.reply(1);
    f.mutate();
    await rejected;
  });

  it("keeps the original deadline and cancellation authoritative after the reply has arrived", async () => {
    for (const boundary of ["abort", "deadline"] as const) {
      vi.setSystemTime(0);
      const f = fixture();
      await f.hello();
      const abort = new AbortController();
      const result = f.client.snapshot(abort.signal, 50);
      const rejected = expect(result).rejects.toThrow();
      f.reply(1);
      if (boundary === "abort") abort.abort();
      else vi.setSystemTime(50);
      await rejected;
    }
  });

  it("caps a missing reply at 2000ms even with a longer original deadline", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 9000);
    const rejected = expect(result).rejects.toThrow("RESOURCE_EVIDENCE_TIMEOUT");
    await vi.advanceTimersByTimeAsync(2000);
    await rejected;
    expect(Date.now()).toBe(2000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["end", "malformed_payload"])(
    "cleanup failure during %s cannot escape the emitter or block foreign listeners",
    async (boundary) => {
      const f = fixture();
      const event = boundary === "end" ? "end" : "custom_payload";
      const foreign = vi.fn();
      f.transport.on(event, foreign);
      const remove = f.transport.removeListener.bind(f.transport);
      f.transport.removeListener = (name, listener) => {
        if (name === "custom_payload") throw new Error("controlled observer cleanup failure");
        return remove(name, listener);
      };
      const pending = f.client.hello(new AbortController().signal);
      const rejected = expect(pending).rejects.toThrow();
      let thrown: unknown;
      try {
        f.transport.emit(event, { channel: CHANNEL, data: Buffer.from("{") });
      } catch (error) {
        thrown = error;
      }
      await rejected;
      expect(thrown).toBeUndefined();
      expect(foreign).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([Buffer.from("{"), Buffer.alloc(16385), Buffer.from('{"v":1,"v":1}')])(
    "refuses malformed or oversized payload bytes without a trusted fallback",
    async (bytes) => {
      const f = fixture();
      await f.hello();
      const result = f.client.snapshot(new AbortController().signal, 2000);
      const rejected = expect(result).rejects.toThrow();
      f.transport.emit("custom_payload", { channel: CHANNEL, data: bytes });
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("ignores duplicate and unknown IDs before their sequence can poison current requests", async () => {
    const f = fixture();
    await f.hello();
    const result = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(0, { seq: "9223372036854775807" });
    f.reply(1, { rid: "999", seq: "9223372036854775807" });
    f.reply(1);
    expect(f.client.ownsSnapshot(await result)).toBe(true);
  });

  it.each(["respawn", "end"])(
    "invalidates accepted objects and all pending RPCs on %s",
    async (event) => {
      const f = fixture();
      await f.hello();
      const first = f.client.snapshot(new AbortController().signal, 2000);
      f.reply(1);
      const accepted = await first;
      const pending = f.client.snapshot(new AbortController().signal, 2000);
      const rejected = expect(pending).rejects.toThrow();
      f.transport.emit(event);
      await rejected;
      f.reply(2);
      expect(f.client.ownsSnapshot(accepted)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("does not send through a replaced transport writer or a stale captured session", async () => {
    for (const boundary of ["writer", "session"] as const) {
      const f = fixture();
      await f.hello();
      if (boundary === "writer") f.transport.write = vi.fn();
      else f.stale();
      await expect(f.client.snapshot(new AbortController().signal, 2000)).rejects.toThrow(
        "RESOURCE_EVIDENCE_STALE",
      );
      expect(f.writes).toHaveLength(1);
    }
  });

  it.each(["begin", "seal", "cancel"] as const)(
    "invalidates earlier trusted facts on an unauthenticated %s error without an op field",
    async (kind) => {
      const f = fixture();
      await f.hello();
      const stock = f.client.snapshot(new AbortController().signal, 2000);
      f.reply(1);
      const accepted = await stock;
      let rejected: Promise<unknown> | undefined;
      const begun = f.client.begin("1", new AbortController().signal, 2000);
      if (kind === "begin") {
        rejected = expect(begun).rejects.toThrow("RESOURCE_EVIDENCE_WRONG_SESSION");
      } else {
        f.reply(2);
        await begun;
        if (kind === "seal") {
          rejected = expect(
            f.client.seal("1", 0n, new AbortController().signal, 2000),
          ).rejects.toThrow("RESOURCE_EVIDENCE_WRONG_SESSION");
        } else f.client.cancel("1");
      }
      const sent = f.request(f.writes.length - 1);
      f.transport.emit("custom_payload", {
        channel: CHANNEL,
        data: encodeEvidenceResponse({
          v: 1,
          rid: sent.rid,
          kind,
          status: "error",
          reason: "wrong_session",
        }),
      });
      await rejected;
      expect(f.client.ownsSnapshot(accepted)).toBe(false);
      await expect(f.client.hello(new AbortController().signal)).rejects.toThrow(
        "RESOURCE_EVIDENCE_STALE",
      );
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["timeout", "abort", "stale_continuation"] as const)(
    "can cancel a possibly processed begin after %s without borrowing the next operation",
    async (boundary) => {
      const f = fixture();
      await f.hello();
      const abort = new AbortController();
      const begun = f.client.begin("1", abort.signal, 2000);
      const rejected = expect(begun).rejects.toThrow();
      if (boundary === "timeout") await vi.advanceTimersByTimeAsync(2000);
      else if (boundary === "abort") abort.abort();
      else {
        f.reply(1);
        f.mutate();
      }
      await rejected;
      f.client.cancel("1");
      expect(f.writes).toHaveLength(3);
      expect(f.request(2)).toMatchObject({ kind: "cancel", op: "1" });
      f.client.cancel("1"); // one cleanup attempt, not repeatable traffic.
      expect(f.writes).toHaveLength(3);
      const next = f.client.begin("2", new AbortController().signal, Date.now() + 2000);
      f.client.cancel("1");
      expect(f.writes).toHaveLength(4);
      f.reply(1); // late old begin must not revive its local state.
      f.reply(2); // old cancellation may only settle its own request.
      f.reply(3);
      await expect(next).resolves.toEqual({ operationId: "2" });
    },
  );

  it("cannot reuse a pre-begin snapshot while an operation is pending, active or uncertain", async () => {
    const f = fixture();
    await f.hello();
    const prior = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1);
    const accepted = await prior;
    const begun = f.client.begin("1", new AbortController().signal, 2000);
    const pendingOwned = f.client.ownsSnapshot(accepted);
    f.reply(2);
    await begun;
    const activeOwned = f.client.ownsSnapshot(accepted);
    f.client.cancel("1");
    f.reply(3);
    const abort = new AbortController();
    const uncertain = f.client.begin("2", abort.signal, 2000);
    const rejected = expect(uncertain).rejects.toThrow();
    abort.abort();
    await rejected;
    const uncertainOwned = f.client.ownsSnapshot(accepted);
    f.client.cancel("2");
    expect([pendingOwned, activeOwned, uncertainOwned]).toEqual([false, false, false]);
  });

  it("rejects a snapshot received before begin but consumed after the new operation starts", async () => {
    const f = fixture();
    await f.hello();
    const stock = f.client.snapshot(new AbortController().signal, 2000);
    const outcome = stock.then(
      () => null,
      (error: unknown) => error,
    );
    const begun = f.client.begin("1", new AbortController().signal, 2000);
    f.reply(1);
    f.reply(2);
    await begun;
    expect(await outcome).toMatchObject({ message: "RESOURCE_EVIDENCE_ACTION_IN_PROGRESS" });
  });

  it("negotiates inventory independently of craft capability and rejects a missing inventory capability", async () => {
    const f = fixture();
    const hello = f.client.hello(new AbortController().signal);
    f.reply(0, { capabilities: { inventory: true, craftPickup: false } });
    expect(await hello).toEqual({ inventory: true, craftPickup: false });
    const stock = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1);
    expect(f.client.ownsSnapshot(await stock)).toBe(true);
    const unsupported = fixture();
    const rejected = expect(unsupported.client.hello(new AbortController().signal)).rejects.toThrow(
      "RESOURCE_EVIDENCE_UNSUPPORTED",
    );
    unsupported.reply(0, { capabilities: { inventory: false, craftPickup: false } });
    await rejected;
    await expect(unsupported.client.snapshot(new AbortController().signal, 2000)).rejects.toThrow(
      "RESOURCE_EVIDENCE_UNSUPPORTED",
    );
    expect(unsupported.writes).toHaveLength(1);
  });

  it("rejects a wrong operation without ending another pending operation", async () => {
    const f = fixture();
    await f.hello();
    const begun = f.client.begin("1", new AbortController().signal, 2000);
    const rejected = expect(begun).rejects.toThrow("RESOURCE_EVIDENCE_STALE");
    f.reply(1, { op: "2" });
    await rejected;
    await expect(f.client.begin("2", new AbortController().signal, 2000)).rejects.toThrow(
      "RESOURCE_EVIDENCE_ACTION_IN_PROGRESS",
    );
    f.client.cancel("1");
    expect(f.request(2)).toMatchObject({ kind: "cancel", op: "1" });
  });

  it("never wraps a maximum observation sequence into a fresh one", async () => {
    const f = fixture();
    await f.hello();
    const last = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1, { seq: "9223372036854775807" });
    expect(f.client.ownsSnapshot(await last)).toBe(true);
    const wrapped = f.client.snapshot(new AbortController().signal, 2000);
    const rejected = expect(wrapped).rejects.toThrow("RESOURCE_EVIDENCE_STALE");
    f.reply(2, { seq: "1" });
    await rejected;
  });

  it("cancels seal acceptance even after its reply arrived but before its continuation", async () => {
    const f = fixture();
    await f.hello();
    const begun = f.client.begin("1", new AbortController().signal, 2000);
    f.reply(1);
    await begun;
    const sealed = f.client.seal("1", 0n, new AbortController().signal, 2000);
    const rejected = expect(sealed).rejects.toThrow("RESOURCE_EVIDENCE_STALE");
    f.reply(2);
    f.client.cancel("1");
    await rejected;
    f.reply(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("round-trips actual 1.21.5 PLAY serializers with raw UTF-8 payload bytes and unrelated SDK channels intact", async () => {
    const require = createRequire(import.meta.url);
    const protocol = require("minecraft-protocol");
    const f = fixture();
    require("minecraft-protocol/src/client/pluginChannels.js")(f.transport, { version: "1.21.5" });
    const sdkPayload = vi.fn();
    (
      f.transport as typeof f.transport & { registerChannel(name: string, parser: unknown): void }
    ).registerChannel("fixture:other", ["buffer", { countType: "varint" }]);
    f.transport.on("fixture:other", sdkPayload);
    const hello = f.client.hello(new AbortController().signal);
    const bytes = protocol
      .createSerializer({ state: "play", isServer: false, version: "1.21.5" })
      .createPacketBuffer({ name: "custom_payload", params: f.writes[0]!.packet });
    const decoded = protocol
      .createDeserializer({ state: "play", isServer: true, version: "1.21.5" })
      .parsePacketBuffer(bytes).data;
    expect(decoded.name).toBe("custom_payload");
    expect(decoded.params.data).toEqual(Buffer.from('{"v":1,"rid":"1","kind":"hello"}'));
    const response = Buffer.from(
      '{"v":1,"rid":"1","kind":"hello","epoch":{"session":"11111111-1111-4111-8111-111111111111","world":"22222222-2222-4222-8222-222222222222"},"seq":"1","status":"ready","capabilities":{"inventory":true,"craftPickup":true}}',
    );
    const serverBytes = protocol
      .createSerializer({ state: "play", isServer: true, version: "1.21.5" })
      .createPacketBuffer({ name: "custom_payload", params: { channel: CHANNEL, data: response } });
    const incoming = protocol
      .createDeserializer({ state: "play", isServer: false, version: "1.21.5" })
      .parsePacketBuffer(serverBytes).data;
    f.transport.emit(incoming.name, incoming.params);
    await expect(hello).resolves.toEqual({ inventory: true, craftPickup: true });
    f.client.close();
    f.transport.emit("custom_payload", {
      channel: "fixture:other",
      data: Buffer.from([2, 10, 11]),
    });
    expect(sdkPayload).toHaveBeenCalledExactlyOnceWith(Buffer.from([10, 11]));
  });

  it("does not recycle request IDs after a world client is rebuilt on the same game connection", async () => {
    const f = fixture();
    await f.hello();
    const old = f.client.snapshot(new AbortController().signal, 2000);
    const retired = expect(old).rejects.toThrow();
    f.transport.emit("respawn");
    await retired;
    const next = new ResourceEvidenceClient(f.transport, {
      isCurrent: () => true,
      revision: () => 0n,
      now: Date.now,
    });
    clients.push(next);
    const nextEpoch = { ...epoch, world: "33333333-3333-4333-8333-333333333333" };
    const hello = next.hello(new AbortController().signal);
    f.reply(2, { epoch: nextEpoch });
    await hello;
    const fresh = next.snapshot(new AbortController().signal, 2000);
    const outcome = fresh.then(
      (value) => ({ accepted: next.ownsSnapshot(value) }),
      () => ({ accepted: false }),
    );
    f.reply(1); // Old snapshot2 must not match the new world's first snapshot.
    f.reply(3, { epoch: nextEpoch });
    expect(await outcome).toEqual({ accepted: true });
    expect([f.request(2).rid, f.request(3).rid]).toEqual(["3", "4"]);
  });

  it("preserves the per-connection rate budget across world-client replacement", async () => {
    const f = fixture();
    await f.hello();
    for (let index = 1; index <= 15; index++) {
      const stock = f.client.snapshot(new AbortController().signal, 2000);
      f.reply(index);
      await stock;
    }
    f.transport.emit("respawn");
    const next = new ResourceEvidenceClient(f.transport, {
      isCurrent: () => true,
      revision: () => 0n,
      now: Date.now,
    });
    clients.push(next);
    const outcome = next.hello(new AbortController().signal).then(
      () => null,
      (error: unknown) => error,
    );
    if (f.writes.length === 17) f.reply(16);
    expect(await outcome).toMatchObject({ message: "RESOURCE_EVIDENCE_LIMIT" });
    expect(f.writes).toHaveLength(16);
  });

  it("shares the four-pending bound between clients on the same captured transport", async () => {
    const f = fixture();
    await f.hello();
    const pending = Array.from({ length: 3 }, () =>
      f.client.snapshot(new AbortController().signal, 2000),
    );
    const other = new ResourceEvidenceClient(f.transport, {
      isCurrent: () => true,
      revision: () => 0n,
      now: Date.now,
    });
    clients.push(other);
    const hello = other.hello(new AbortController().signal);
    const extra = f.client.snapshot(new AbortController().signal, 2000).then(
      () => null,
      (error: unknown) => error,
    );
    for (let index = 1; index < f.writes.length; index++) f.reply(index);
    await Promise.all([...pending, hello]);
    expect(await extra).toMatchObject({ message: "RESOURCE_EVIDENCE_LIMIT" });
    expect(f.writes).toHaveLength(5);
  });

  it("invalidates session facts when the real counter helper reports exhaustion at the request boundary", async () => {
    const f = fixture();
    await f.hello();
    const stock = f.client.snapshot(new AbortController().signal, 2000);
    f.reply(1);
    const accepted = await stock;
    const increment = evidenceCodec.nextEvidenceCounter;
    // Reach Long.MAX_VALUE without 2^63 calls or modifying private client state;
    // use the real codec's overflow behavior at the actual increment boundary.
    const counter = vi
      .spyOn(evidenceCodec, "nextEvidenceCounter")
      .mockImplementationOnce(() => increment("9223372036854775807"));
    try {
      await expect(f.client.snapshot(new AbortController().signal, 2000)).rejects.toThrow(
        "RESOURCE_EVIDENCE_LIMIT",
      );
      expect(f.client.ownsSnapshot(accepted)).toBe(false);
      expect(f.writes).toHaveLength(2);
    } finally {
      counter.mockRestore();
    }
  });

  it.each(["snapshot", "begin", "seal"] as const)(
    "keeps the 2000ms RPC cap for %s after receipt when the caller deadline is longer",
    async (kind) => {
      const f = fixture();
      await f.hello();
      if (kind === "seal") {
        const begun = f.client.begin("1", new AbortController().signal, 9000);
        f.reply(1);
        await begun;
      }
      const signal = new AbortController().signal;
      const result =
        kind === "snapshot"
          ? f.client.snapshot(signal, 9000)
          : kind === "begin"
            ? f.client.begin("1", signal, 9000)
            : f.client.seal("1", 0n, signal, 9000);
      const outcome = result.then(
        () => null,
        (error: unknown) => error,
      );
      f.reply(f.writes.length - 1); // reply is accepted and its timer removed at time0.
      vi.setSystemTime(2000);
      const settled = await outcome;
      if (kind !== "snapshot") {
        f.client.cancel("1");
        f.reply(f.writes.length - 1);
      }
      expect(settled).toMatchObject({ message: "RESOURCE_EVIDENCE_TIMEOUT" });
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    ["snapshot", Infinity],
    ["begin", Infinity],
    ["seal", Infinity],
    ["snapshot", NaN],
    ["begin", NaN],
    ["seal", NaN],
    ["snapshot", -Infinity],
    ["begin", -Infinity],
    ["seal", -Infinity],
  ] as const)(
    "refuses %s with the nonfinite original deadline %s before sending",
    async (kind, deadline) => {
      const f = fixture();
      await f.hello();
      if (kind === "seal") {
        const begun = f.client.begin("1", new AbortController().signal, 2000);
        f.reply(1);
        await begun;
      }
      const before = f.writes.length;
      const signal = new AbortController().signal;
      const result =
        kind === "snapshot"
          ? f.client.snapshot(signal, deadline)
          : kind === "begin"
            ? f.client.begin("1", signal, deadline)
            : f.client.seal("1", 0n, signal, deadline);
      const outcome = result.then(
        () => null,
        (error: unknown) => error,
      );
      if (f.writes.length > before) f.reply(f.writes.length - 1);
      const settled = await outcome;
      const sent = f.writes.length - before;
      const cleanup = f.writes.length;
      f.client.cancel("1");
      if (f.writes.length > cleanup) f.reply(f.writes.length - 1);
      expect(settled).toMatchObject({ message: "RESOURCE_EVIDENCE_TIMEOUT" });
      expect(sent).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
