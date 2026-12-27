import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  OperationWriterFence,
  type EvidenceActionAuthority,
  type WriterCapability,
} from "../../src/minecraft/operationWriterFence.js";

function harness() {
  const writes: { name: string; packet: unknown }[] = [];
  const rejected: { operationId: string | null; code: string }[] = [];
  const client = Object.assign(new EventEmitter(), {
    write(name: string, packet: unknown) {
      writes.push({ name, packet });
    },
  });
  let now = 0;
  let current = true;
  const fence = new OperationWriterFence(client, {
    now: () => now,
    isSessionCurrent: () => current,
    onRejectedWrite: (event) => rejected.push(event),
  });
  function authority(): EvidenceActionAuthority {
    return {
      taskLease: { id: "synthetic-task", startedAt: 0 },
      worldGeneration: 1,
      actionDeadlineAt: 100,
      isLive: () => true,
    };
  }
  return {
    client,
    fence,
    writes,
    rejected,
    authority,
    advance: (value: number) => (now = value),
    end: () => (current = false),
  };
}

describe("operation writer fence", () => {
  it.each(["unowned", "retired", "replay"])(
    "isolates %s dig cleanup from a new live writer",
    (scenario) => {
      const h = harness();
      const p = { x: 1, y: 63, z: 2 };
      const capture = () =>
        h.fence.captureDigCancellation(
          () => true,
          () => p,
        );
      const send = (status: number) => h.client.write("block_dig", { status, location: p });
      const first = h.fence.open(h.authority(), "1");
      const cancel = scenario === "unowned" ? capture() : h.fence.run(first, capture);
      h.fence.run(first, () => send(0));
      h.fence.revoke(first);
      if (scenario === "replay") cancel(() => send(1));
      const before = h.writes.length;
      const next = h.fence.open(h.authority(), "2");
      h.fence.run(next, () => {
        cancel(() => {
          send(0);
          send(2);
          send(1);
        });
        expect(h.writes).toHaveLength(before);
        expect(h.rejected.map((r) => r.operationId)).toEqual([null, null, null]);
        send(0);
      });
      expect(h.writes).toHaveLength(before + 1);
    },
  );
  it.each([
    "abort",
    "finish",
    "start",
    "mismatch",
    "other write",
    "wrong world",
    "retired",
    "replay",
    "timeout",
  ] as const)("grants a revoked dig only one matching cancellation: %s", (scenario) => {
    const h = harness();
    const cap = h.fence.open(h.authority(), "1");
    const position = { x: 1, y: 63, z: 2 };
    const run = h.fence.run(cap, () => {
      const cancel = h.fence.captureDigCancellation(
        () => scenario !== "wrong world",
        () => position,
      );
      h.client.write("block_dig", { status: 0, location: { ...position } });
      return cancel;
    });
    h.fence.revoke(cap);
    if (scenario === "retired") h.fence.revoke(h.fence.open(h.authority(), "2"));
    if (scenario === "timeout") h.advance(1101);
    const command = () =>
      h.client.write(scenario === "other write" ? "held_item_slot" : "block_dig", {
        status: scenario === "finish" ? 2 : scenario === "start" ? 0 : 1,
        location: scenario === "mismatch" ? { ...position, x: 99 } : position,
      });
    try {
      run(command);
      if (scenario === "replay") run(command);
    } catch {
      /* fail closed */
    }
    expect(h.writes).toHaveLength(["abort", "replay"].includes(scenario) ? 2 : 1);
    expect(
      h.writes
        .slice(1)
        .every((w) => w.name === "block_dig" && (w.packet as { status: number }).status === 1),
    ).toBe(true);
  });
  it.each(["chat_command", "chat_command_signed"])(
    "consumes only a dedicated live owner teleport permit for %s",
    (packetName) => {
      const writes: string[] = [];
      let next: string | undefined;
      const client = {
        write(_name: string, packet: { command: string }) {
          writes.push(packet.command);
        },
      };
      const fence = new OperationWriterFence(client, {
        now: () => 0,
        isSessionCurrent: () => true,
        onRejectedWrite: () => {},
        consumeOwnerTeleport: (username) => {
          const permit = next;
          next = undefined;
          return permit === username;
        },
      });
      for (const command of [
        "tp TestOwner",
        "op TestOwner",
        "tp @a",
        "tp TestOwner Other",
        "tp TestOwner\n/op WhiteLily",
      ]) {
        client.write(packetName, { command });
      }
      next = "TestOwner";
      client.write(packetName, { command: "tp TestOwner" });
      client.write(packetName, { command: "tp TestOwner" });
      expect(writes).toEqual(["tp TestOwner"]);
      expect(fence.revision()).toBe(0n);
      fence.close();
    },
  );

  it.each([
    "window_click",
    "close_window",
    "held_item_slot",
    "block_place",
    "use_item",
    "use_entity",
    "block_dig",
    "set_creative_slot",
    "pick_item",
    "pick_item_from_block",
    "pick_item_from_entity",
    "window_button",
    "craft_recipe_request",
    "enchant_item",
    "name_item",
    "edit_book",
    "select_trade",
  ])("requires captured authority for the fixed SDK mutation %s", (name) => {
    const h = harness();
    h.client.write(name, {});
    expect(h.writes).toEqual([]);
    const cap = h.fence.open(h.authority(), "1");
    h.fence.run(cap, () => h.client.write(name, {}));
    h.fence.revoke(cap);
    h.client.write(name, {});
    expect(h.writes).toEqual([{ name, packet: {} }]);
    expect(h.fence.revision()).toBe(1n);
    h.end();
    h.fence.close();
  });

  it("notifies the accepted stream once even when transport throws and observer fails", () => {
    let sent = 0;
    const client = {
      write() {
        sent++;
        throw new Error("transport failed after handoff");
      },
    };
    const fence = new OperationWriterFence(client, {
      now: () => 0,
      isSessionCurrent: () => true,
      onRejectedWrite: () => {},
    });
    const revisions: bigint[] = [];
    fence.subscribeAcceptedWrites(() => {
      throw new Error("observer failed");
    });
    fence.subscribeAcceptedWrites((_name, _packet, revision) => revisions.push(revision));
    const cap = fence.open(
      { taskLease: null, worldGeneration: 1, actionDeadlineAt: 100, isLive: () => true },
      "1",
    );
    expect(() => fence.run(cap, () => (client as any).write("window_click", {}))).toThrow(
      "transport failed after handoff",
    );
    expect(sent).toBe(1);
    expect(fence.revision()).toBe(1n);
    expect(revisions).toEqual([1n]);
    fence.close();
  });
  it("allows consecutive owned scopes on the same connection and counts accepted writes once", () => {
    const h = harness();
    const seen: bigint[] = [];
    const unsubscribe = h.fence.subscribeAcceptedWrites((_name, _packet, revision) =>
      seen.push(revision),
    );
    const first = h.fence.open(h.authority(), "1");
    h.fence.run(first, () => h.client.write("window_click", { slot: 0 }));
    h.fence.revoke(first);
    const second = h.fence.open(h.authority(), "2");
    h.fence.run(second, () => h.client.write("close_window", { windowId: 0 }));
    h.fence.revoke(second);
    expect(h.writes.map((item) => item.name)).toEqual(["window_click", "close_window"]);
    expect(h.fence.revision()).toBe(2n);
    expect(seen).toEqual([1n, 2n]);
    expect(h.rejected).toEqual([]);
    unsubscribe();
    h.end();
    h.fence.close();
  });

  it("rejects missing or foreign authority before transport but leaves protocol keepalive alone", () => {
    const h = harness();
    h.client.write("window_click", { slot: 0 });
    h.client.write("held_item_slot", { slotId: 1 });
    h.client.write("keep_alive", { keepAliveId: 1n });
    expect(h.writes.map((item) => item.name)).toEqual(["keep_alive"]);
    expect(h.fence.revision()).toBe(0n);
    expect(h.rejected.map((item) => item.operationId)).toEqual([null, null]);
    expect(() => h.fence.run({} as WriterCapability, () => h.client.write("use_item", {}))).toThrow(
      "RESOURCE_WRITER_REJECTED",
    );
    const other = harness();
    const foreign = other.fence.open(other.authority(), "1");
    expect(() => h.fence.run(foreign, () => h.client.write("use_item", {}))).toThrow(
      "RESOURCE_WRITER_REJECTED",
    );
    expect(h.writes).toHaveLength(1);
    other.fence.revoke(foreign);
    h.end();
    other.end();
    h.fence.close();
    other.fence.close();
  });

  it.each([false, true])(
    "keeps a late Promise owned by the old scope (next scope opened: %s)",
    async (openNext) => {
      const h = harness();
      let release!: () => void;
      const pending = new Promise<void>((resolve) => (release = resolve));
      const first = h.fence.open(h.authority(), "1");
      const delayed = h.fence.run(first, async () => {
        await pending;
        h.client.write("window_click", { slot: 5 });
      });
      const failure = expect(delayed).rejects.toThrow("RESOURCE_WRITER_REJECTED");
      h.fence.revoke(first);
      let second: WriterCapability | undefined;
      if (openNext) {
        second = h.fence.open(h.authority(), "2");
        h.fence.run(second, () => h.client.write("window_click", { slot: 9 }));
      }
      release();
      await failure;
      expect(h.writes).toEqual(openNext ? [{ name: "window_click", packet: { slot: 9 } }] : []);
      expect(h.rejected).toEqual([{ operationId: "1", code: "RESOURCE_WRITER_REJECTED" }]);
      second ??= h.fence.open(h.authority(), "2");
      h.fence.run(second, () => h.client.write("close_window", { windowId: 0 }));
      expect(h.writes).toHaveLength(openNext ? 2 : 1);
      h.fence.revoke(second);
      h.end();
      h.fence.close();
    },
  );

  it.each(["deadline", "authority", "session", "world", "lease"])(
    "rechecks captured %s at the actual network write boundary",
    (reason) => {
      const h = harness();
      let live = true;
      const authority = { ...h.authority(), isLive: () => live };
      const cap = h.fence.open(authority, "1");
      expect(() =>
        h.fence.run(cap, () => {
          // Invalidate AFTER run's admission, so only the final write check can refuse.
          if (reason === "deadline") h.advance(100);
          if (reason === "authority") live = false;
          if (reason === "session") h.end();
          if (reason === "world") authority.worldGeneration = 2;
          if (reason === "lease") authority.taskLease!.id = "changed-task";
          h.client.write("block_place", {});
        }),
      ).toThrow("RESOURCE_WRITER_REJECTED");
      expect(h.writes).toEqual([]);
      h.fence.revoke(cap);
      h.end();
      h.fence.close();
    },
  );

  it("does not admit a second active scope or reuse a finished operation id", () => {
    const h = harness();
    const first = h.fence.open(h.authority(), "1");
    expect(() => h.fence.open(h.authority(), "2")).toThrow("RESOURCE_WRITER_REJECTED");
    h.fence.revoke(first);
    expect(() => h.fence.open(h.authority(), "1")).toThrow("RESOURCE_WRITER_REJECTED");
    const next = h.fence.open(h.authority(), "2");
    h.fence.run(next, () => h.client.write("use_item", {}));
    expect(h.writes).toHaveLength(1);
    h.fence.revoke(next);
    h.end();
    h.fence.close();
  });

  it("does not restore over another write owner during close", () => {
    const h = harness();
    const replacement = () => undefined;
    h.client.write = replacement;
    expect(() => h.fence.open(h.authority(), "1")).toThrow("RESOURCE_WRITER_REJECTED");
    h.end();
    h.fence.close();
    expect(h.client.write).toBe(replacement);
  });

  it("cannot borrow the owned write function to send through another connection", () => {
    const h = harness();
    const cap = h.fence.open(h.authority(), "1");
    const borrowed = h.client.write;
    expect(() =>
      h.fence.run(cap, () => borrowed.call({} as typeof h.client, "window_click", {})),
    ).toThrow("RESOURCE_WRITER_REJECTED");
    expect(h.writes).toHaveLength(0);
    expect(h.fence.revision()).toBe(0n);
    h.fence.revoke(cap);
    h.end();
    h.fence.close();
  });

  it("close cannot un-fence a still-live transport and restores only after exact transport end", () => {
    const writes: string[] = [];
    const original = (name: string, _packet: unknown) => writes.push(name);
    const client = { write: original };
    let current = true;
    let ended = false;
    const fence = new OperationWriterFence(client, {
      now: () => 0,
      isSessionCurrent: () => current,
      isTransportClosed: () => ended,
      onRejectedWrite: () => {},
    });
    fence.close();
    expect(client.write).not.toBe(original);
    client.write("window_click", {});
    expect(writes).toEqual([]);
    current = false;
    fence.close();
    expect(client.write).not.toBe(original);
    ended = true;
    fence.close();
    expect(client.write).toBe(original);
  });

  it("losing the current session is not proof that transport has ended", () => {
    const h = harness();
    const cap = h.fence.open(h.authority(), "1");
    h.end();
    h.fence.close();
    h.client.write("window_click", {});
    expect(h.writes).toEqual([]);
    expect(() => h.fence.run(cap, () => {})).toThrow("RESOURCE_WRITER_REJECTED");
  });
});
