import { AsyncLocalStorage } from "node:async_hooks";
import type { TaskLease } from "../safety/taskBudget.js";

export interface EvidenceActionAuthority {
  taskLease: TaskLease | null;
  worldGeneration: number;
  actionDeadlineAt: number;
  isLive(): boolean;
}
declare const writerCapability: unique symbol;
export interface WriterCapability {
  readonly [writerCapability]: true;
}
export interface WriterClient {
  write(name: string, packet: any): unknown;
}
// minecraft-protocol 1.66.2 writes 1.21.5 acknowledgements oldest first,
// but checksums its 20-slot ring in storage order. After the first wrap
// these differ. Recompute only the outgoing checksum from the acknowledged
// slots in wire order. Never rotate the SDK state or change what was read.
function orderedChatReceipt(client: WriterClient, packet: unknown): unknown {
  const sdk = client as WriterClient & {
    version?: string;
    _lastSeenMessages?: Array<{ signature?: unknown } | null> & {
      capacity?: number;
      offset?: number;
    };
  };
  const seen = sdk._lastSeenMessages;
  if (sdk.version !== "1.21.5" || seen?.capacity !== 20 || !Array.isArray(seen)) return packet;
  const first = seen.offset;
  if (typeof first !== "number" || !Number.isInteger(first) || first < 1 || first >= 20)
    return packet;
  if (
    !packet ||
    typeof packet !== "object" ||
    !("checksum" in packet) ||
    !("acknowledged" in packet)
  )
    return packet;
  const bits = packet.acknowledged;
  if (!Buffer.isBuffer(bits) || bits.length !== 3 || typeof packet.checksum !== "number")
    return packet;
  const acknowledged = bits.readUIntLE(0, 3);
  let checksum = 1;
  for (let bit = 0; bit < 20; bit++) {
    if (!(acknowledged & (1 << bit))) continue;
    const signature: unknown = seen[(first + bit) % 20]?.signature;
    if (!Buffer.isBuffer(signature) || signature.length !== 256) return packet;
    // Java LastSeenMessages.computeChecksum uses Arrays.hashCode(byte[]).
    // Only the low byte is transmitted. Vanilla maps a zero result to one.
    let part = 1;
    for (const byte of signature) part = (31 * part + byte) & 0xff;
    checksum = (31 * checksum + part) & 0xff;
  }
  return { ...packet, checksum: checksum || 1 };
}

export interface WriterRejection {
  operationId: string | null;
  code: "RESOURCE_WRITER_REJECTED";
}
export interface WriterFenceOptions {
  isSessionCurrent(): boolean;
  isTransportClosed?(): boolean;
  /** Separate, synchronously consumed authority. Resource tasks cannot send commands. */
  consumeOwnerTeleport?(username: string): boolean;
  /** Observe only the two angles after a normal physics write returns. */
  onViewWritten?(yaw: number, pitch: number): void;
  now(): number;
  onRejectedWrite(event: WriterRejection): void;
}
interface WriterState {
  pendingDig?: { x: number; y: number; z: number; revision: bigint };
  operationId: string;
  allowPacket: ((name: string, packet: unknown) => boolean) | undefined;
  authority: EvidenceActionAuthority | null;
  lease: TaskLease | null;
  leaseId: string | null;
  leaseStartedAt: number | null;
  worldGeneration: number;
  deadlineAt: number;
  live: EvidenceActionAuthority["isLive"] | null;
  revoked: boolean;
  rejected: boolean;
}
const writerContext = new AsyncLocalStorage<
  | {
      fence: OperationWriterFence;
      capability: WriterCapability;
    }
  | undefined
>();
/** Internal SDK registration boundary: never acquire authority from the later emitter. */
export function captureWriterCallback<F extends (...args: any[]) => any>(
  callback: F,
  unowned = false,
): F {
  const captured = unowned ? undefined : writerContext.getStore();
  return function (this: unknown, ...args: Parameters<F>): ReturnType<F> {
    return writerContext.run(captured, () => Reflect.apply(callback, this, args));
  } as F;
}
const relatedWrites = new Set([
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
]);
function rejectedWriter(): Error {
  return Object.assign(new Error("RESOURCE_WRITER_REJECTED"), { code: "RESOURCE_WRITER_REJECTED" });
}
export class OperationWriterFence {
  private readonly states = new WeakMap<WriterCapability, WriterState>();
  private readonly listeners = new Set<(name: string, packet: unknown, revision: bigint) => void>();
  private readonly originalWrite: WriterClient["write"];
  private readonly ownedWrite: WriterClient["write"];
  private active: WriterCapability | null = null;
  private lastOperation = 0n;
  private writeRevision = 0n;
  private rejectedRevision = 0n;
  private closed = false;
  constructor(
    private readonly client: WriterClient,
    private readonly options: WriterFenceOptions,
  ) {
    if (typeof client.write !== "function") throw rejectedWriter();
    this.originalWrite = client.write;
    const fence = this;
    this.ownedWrite = function (this: WriterClient, name: string, packet: unknown) {
      if (name === "chat_command" || name === "chat_command_signed") {
        const command = (packet as { command?: unknown } | null)?.command;
        const target =
          typeof command === "string" ? /^tp ([A-Za-z0-9_]{3,16})$/u.exec(command)?.[1] : undefined;
        if (
          this !== fence.client ||
          fence.client.write !== fence.ownedWrite ||
          fence.closed ||
          fence.active ||
          !target ||
          !fence.options.isSessionCurrent() ||
          !fence.options.consumeOwnerTeleport?.(target)
        )
          return;
        return fence.originalWrite.call(
          this,
          name,
          name === "chat_command_signed" ? orderedChatReceipt(fence.client, packet) : packet,
        );
      }
      if (name === "chat_message")
        return fence.originalWrite.call(this, name, orderedChatReceipt(fence.client, packet));
      if (typeof name === "string" && !relatedWrites.has(name)) {
        const sent = fence.originalWrite.call(this, name, packet);
        if (
          (name === "look" || name === "position_look") &&
          !fence.closed &&
          this === fence.client
        ) {
          try {
            const view = packet as { yaw?: unknown; pitch?: unknown } | null;
            const yaw = view?.yaw;
            const pitch = view?.pitch;
            if (
              typeof yaw === "number" &&
              typeof pitch === "number" &&
              Number.isFinite(yaw) &&
              Number.isFinite(pitch)
            )
              fence.options.onViewWritten?.(yaw, pitch);
          } catch {
            // An observer cannot fail or replay a write.
          }
        }
        return sent;
      }
      const captured = writerContext.getStore();
      const cap = captured?.fence === fence ? captured.capability : null;
      if (this !== fence.client || !cap || !fence.isLive(cap, name, packet)) {
        fence.reject(cap);
        // Timers/listeners may no longer have a Promise consumer. Never throw into their emitter.
        return undefined;
      }
      const revision = ++fence.writeRevision;
      if (name === "block_dig") {
        const state = fence.states.get(cap)!;
        const dig = packet as
          { status?: number; location?: { x: number; y: number; z: number } } | undefined;
        const p = dig?.location;
        delete state.pendingDig;
        if (dig?.status === 0 && p && [p.x, p.y, p.z].every(Number.isSafeInteger))
          state.pendingDig = { x: p.x, y: p.y, z: p.z, revision };
      }
      try {
        return fence.originalWrite.call(this, name, packet);
      } finally {
        // A throwing transport may already have handed off bytes: conservatively invalidate stock.
        for (const listener of [...fence.listeners]) {
          try {
            listener(name, packet, revision);
          } catch {
            /* Observer failure cannot replay a write. */
          }
        }
      }
    };
    client.write = this.ownedWrite;
  }
  open(authority: EvidenceActionAuthority, operationId: string): WriterCapability {
    if (
      this.closed ||
      this.active ||
      this.client.write !== this.ownedWrite ||
      !/^[1-9][0-9]{0,18}$/.test(operationId)
    )
      throw rejectedWriter();
    const operation = BigInt(operationId);
    if (
      operation > 9223372036854775807n ||
      operation <= this.lastOperation ||
      !authority ||
      !Number.isSafeInteger(authority.worldGeneration) ||
      authority.worldGeneration < 0 ||
      !Number.isFinite(authority.actionDeadlineAt) ||
      typeof authority.isLive !== "function" ||
      (authority.taskLease !== null &&
        (!authority.taskLease ||
          typeof authority.taskLease.id !== "string" ||
          !authority.taskLease.id ||
          !Number.isFinite(authority.taskLease.startedAt)))
    )
      throw rejectedWriter();
    const cap = this.reserve(authority, operationId);
    this.lastOperation = operation;
    return cap;
  }
  private reserve(
    authority: EvidenceActionAuthority,
    operationId: string,
    allowPacket?: WriterState["allowPacket"],
  ): WriterCapability {
    if (this.active || this.closed || this.client.write !== this.ownedWrite) throw rejectedWriter();
    const cap = Object.freeze({}) as WriterCapability;
    const state: WriterState = {
      operationId,
      allowPacket,
      authority,
      lease: authority.taskLease,
      leaseId: authority.taskLease?.id ?? null,
      leaseStartedAt: authority.taskLease?.startedAt ?? null,
      worldGeneration: authority.worldGeneration,
      deadlineAt: authority.actionDeadlineAt,
      live: authority.isLive,
      revoked: false,
      rejected: false,
    };
    this.states.set(cap, state);
    this.active = cap;
    if (!this.isLive(cap)) {
      this.revoke(cap);
      throw rejectedWriter();
    }
    return cap;
  }
  /** An inspection is not a resource-producing operation. Only this block's
   * interaction and its resulting window close may share the exclusive writer. */
  async readFurnace<T>(
    target: { x: number; y: number; z: number },
    deadline: number,
    current: () => boolean,
    canOpen: () => boolean,
    closingWindow: () => number | undefined,
    read: () => Promise<T>,
  ): Promise<T> {
    const { x, y, z } = target;
    let opened = false;
    let closed = false;
    const cap = this.reserve(
      { taskLease: null, worldGeneration: 0, actionDeadlineAt: deadline, isLive: current },
      "furnace_read",
      (name, packet) => {
        const data = packet as {
          location?: { x: number; y: number; z: number };
          hand?: number;
          windowId?: number;
        };
        if (
          name === "block_place" &&
          !opened &&
          data?.hand === 0 &&
          data.location?.x === x &&
          data.location.y === y &&
          data.location.z === z &&
          canOpen()
        ) {
          opened = true;
          return true;
        }
        if (
          name === "close_window" &&
          opened &&
          !closed &&
          data?.windowId !== undefined &&
          Number.isSafeInteger(data.windowId) &&
          data.windowId > 0 &&
          data.windowId === closingWindow()
        ) {
          closed = true;
          return true;
        }
        return false;
      },
    );
    try {
      const result = await this.run(cap, read);
      if (!opened || !closed || !current()) throw rejectedWriter();
      return result;
    } finally {
      this.revoke(cap);
    }
  }
  /** A normal owner stop revokes the operation before Mineflayer emits ABORT.
   * Only the last START of this same operation can be cancelled, synchronously.
   * Never revive the writer that was allowed to start or finish mining. */
  captureDigCancellation(
    current: () => boolean,
    target: () => { x: number; y: number; z: number } | undefined,
  ): (stop: () => unknown) => unknown {
    const origin = writerContext.getStore();
    const unowned = (stop: () => unknown) => writerContext.run(undefined, stop);
    if (origin?.fence !== this || !this.isLive(origin.capability)) return unowned;
    const dig = this.states.get(origin.capability)!;
    let used = false;
    return (stop) => {
      const p = dig.pendingDig;
      const matches = (v: { x: number; y: number; z: number } | undefined) =>
        !!p && !!v && p.x === v.x && p.y === v.y && p.z === v.z;
      if (
        used ||
        this.closed ||
        this.active ||
        !dig.revoked ||
        dig.rejected ||
        !p ||
        this.writeRevision !== p.revision ||
        dig.operationId !== String(this.lastOperation) ||
        this.options.now() > dig.deadlineAt + 1000 ||
        !current() ||
        !matches(target())
      ) {
        // Still clear SDK timers. A rejected cancellation retains the existing
        // disconnect fallback when a session, block or write cannot be verified.
        return unowned(stop);
      }
      used = true;
      delete dig.pendingDig;
      let sent = false;
      const cap = this.reserve(
        {
          taskLease: null,
          worldGeneration: dig.worldGeneration,
          actionDeadlineAt: this.options.now() + 250,
          isLive: current,
        },
        "dig_abort",
        (name, packet) => {
          const request = packet as
            { status?: number; location?: { x: number; y: number; z: number } } | undefined;
          if (
            sent ||
            name !== "block_dig" ||
            request?.status !== 1 ||
            !matches(request.location) ||
            !matches(target())
          )
            return false;
          sent = true;
          return true;
        },
      );
      try {
        const result = this.run(cap, stop);
        if (!sent) throw rejectedWriter();
        return result;
      } finally {
        this.revoke(cap);
      }
    };
  }
  /** Cancellation revokes the cast before abort listeners run. A single, synchronous
   * main-hand reel may clean up that cast without restoring its general authority. */
  captureFishingReel(liveBobber: () => boolean, reel: () => void): () => void {
    const origin = writerContext.getStore();
    if (origin?.fence !== this || !this.isLive(origin.capability)) return () => {};
    const cast = this.states.get(origin.capability)!;
    const castRevision = this.writeRevision + 1n;
    let used = false;
    return () => {
      if (
        used ||
        this.closed ||
        this.active ||
        !cast.revoked ||
        cast.rejected ||
        this.writeRevision !== castRevision ||
        this.options.now() > cast.deadlineAt + 1_000 ||
        cast.operationId !== String(this.lastOperation) ||
        !liveBobber()
      )
        return;
      used = true;
      let sent = false;
      const cap = this.reserve(
        {
          taskLease: null,
          worldGeneration: cast.worldGeneration,
          actionDeadlineAt: this.options.now() + 250,
          isLive: liveBobber,
        },
        "fishing_reel",
        (name, packet) => {
          if (sent || name !== "use_item" || (packet as { hand?: number })?.hand !== 0)
            return false;
          sent = true;
          return true;
        },
      );
      try {
        this.run(cap, reel);
      } finally {
        this.revoke(cap);
      }
    };
  }
  run<T>(capability: WriterCapability, work: () => T): T {
    if (!this.isLive(capability)) throw rejectedWriter();
    const state = this.states.get(capability)!;
    const result = writerContext.run({ fence: this, capability }, work);
    if (result && typeof (result as unknown as PromiseLike<unknown>).then === "function") {
      return Promise.resolve(result).then((value) => {
        if (state.rejected) throw rejectedWriter();
        return value;
      }) as T;
    }
    if (state.rejected) throw rejectedWriter();
    return result;
  }
  revoke(capability: WriterCapability): void {
    const state = this.states.get(capability);
    if (!state) return;
    state.revoked = true;
    state.authority = null;
    state.lease = null;
    state.live = null;
    state.allowPacket = undefined;
    if (this.active === capability) this.active = null;
  }
  revision(): bigint {
    return this.writeRevision;
  }
  /** Read-only cleanup diagnostic; rejected writes never reached transport. */
  rejectionRevision(): bigint {
    return this.rejectedRevision;
  }
  subscribeAcceptedWrites(
    listener: (name: string, packet: unknown, revision: bigint) => void,
  ): () => void {
    if (this.closed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  close(): void {
    this.closed = true;
    if (this.active) this.revoke(this.active);
    this.listeners.clear();
    // Never un-fence a still-live transport. A lifecycle owner can retry after fencing/end.
    let current = true;
    try {
      current = this.options.isSessionCurrent();
    } catch {
      /* Keep the rejection wrapper. */
    }
    let ended = false;
    try {
      ended = this.options.isTransportClosed?.() === true;
    } catch {
      /* Fail closed. */
    }
    if (!current && ended && this.client.write === this.ownedWrite)
      this.client.write = this.originalWrite;
  }
  private isLive(capability: WriterCapability, name?: string, packet?: unknown): boolean {
    const state = this.states.get(capability);
    const authority = state?.authority;
    if (
      !state ||
      !authority ||
      state.revoked ||
      state.rejected ||
      this.closed ||
      this.active !== capability ||
      this.client.write !== this.ownedWrite
    )
      return false;
    try {
      return (
        this.options.isSessionCurrent() &&
        this.options.now() < state.deadlineAt &&
        authority.worldGeneration === state.worldGeneration &&
        authority.actionDeadlineAt === state.deadlineAt &&
        authority.taskLease === state.lease &&
        (state.lease?.id ?? null) === state.leaseId &&
        (state.lease?.startedAt ?? null) === state.leaseStartedAt &&
        authority.isLive === state.live &&
        state.live!.call(authority) &&
        (name === undefined || !state.allowPacket || state.allowPacket(name, packet))
      );
    } catch {
      return false;
    }
  }
  private reject(capability: WriterCapability | null): void {
    this.rejectedRevision++;
    const state = capability ? this.states.get(capability) : undefined;
    if (state) state.rejected = true;
    try {
      this.options.onRejectedWrite({
        operationId: state?.operationId ?? null,
        code: "RESOURCE_WRITER_REJECTED",
      });
    } catch {
      /* A detached operation's diagnostic must not become an uncaught callback error. */
    }
  }
}
