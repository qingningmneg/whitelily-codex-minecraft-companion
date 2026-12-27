import { setTimeout as sleep } from "node:timers/promises";
import {
  encodeEvidenceRequest,
  decodeEvidenceResponse,
  nextEvidenceCounter,
  type EvidenceCraft,
  type EvidenceEpoch,
  type EvidenceInventory,
  type EvidenceKind,
  type EvidenceRequest,
  type EvidenceResponse,
  type SaveIdentity,
} from "./resourceEvidenceProtocol.js";

export interface EvidenceTransport {
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener(event: string, listener: (...args: any[]) => void): unknown;
  write(name: string, packet: any): unknown;
}
export interface EvidenceClientOptions {
  isCurrent(): boolean;
  revision(): bigint;
  now(): number;
}
declare const trustedSnapshot: unique symbol;
declare const trustedSeal: unique symbol;
declare const trustedIdentity: unique symbol;
export interface TrustedSaveIdentity extends Readonly<SaveIdentity> {
  readonly [trustedIdentity]: true;
  readonly observedAt: number;
  readonly revision: bigint;
}
export interface SaveIdentityAuthority {
  readonly identity: TrustedSaveIdentity;
  assertFresh(): void;
  isSessionCurrent(): boolean;
}
export interface TrustedServerSnapshot {
  readonly [trustedSnapshot]: true;
  readonly inventory: EvidenceInventory;
  readonly observedAt: number;
  readonly revision: bigint;
}
export interface TrustedSealedOperation extends TrustedServerSnapshot {
  readonly [trustedSeal]: true;
  readonly operationId: string;
  readonly craft: EvidenceCraft;
}
export interface OperationStart {
  readonly operationId: string;
}
type Capabilities = { inventory: boolean; craftPickup: boolean };
const failure = (code: string) => new Error(`RESOURCE_EVIDENCE_${code}`);
const CHANNEL = "whitelily:resource_evidence_v1";
// World clients can be replaced while the same socket still has late responses.
interface ConnectionState {
  rid: string;
  times: number[];
  pending: number;
}
const connectionStates = new WeakMap<EvidenceTransport, ConnectionState>();
const identityOwners = new WeakMap<object, ResourceEvidenceClient>();
/** Persistence admission validates the supplied object, not a caller's lookalike/guard. */
export function assertTrustedSaveIdentity(identity: TrustedSaveIdentity): void {
  if (
    !identity ||
    typeof identity !== "object" ||
    !identityOwners.get(identity)?.ownsIdentity(identity)
  )
    throw new Error("SAVE_IDENTITY_STALE");
}
interface Pending {
  kind: EvidenceKind;
  op: string | undefined;
  revision: bigint;
  deadlineAt: number;
  signal: AbortSignal;
  abort(): void;
  timer: ReturnType<typeof setTimeout>;
  resolve(response: EvidenceResponse): void;
  reject(error: unknown): void;
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}
function equalEpoch(first: EvidenceEpoch | undefined, second: EvidenceEpoch | undefined): boolean {
  return !!first && !!second && first.session === second.session && first.world === second.world;
}

/** Strict private RPC. Parsed wire objects alone never authenticate inventory or craft. */
export class ResourceEvidenceClient {
  private readonly identities = new WeakSet<object>();
  private readonly snapshots = new WeakSet<object>();
  private readonly seals = new WeakSet<object>();
  private readonly receivedAt = new WeakMap<object, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly connectionState: ConnectionState;
  private readonly originalWrite: EvidenceTransport["write"];
  private epoch: EvidenceEpoch | undefined;
  private capabilities: Readonly<Capabilities> | undefined;
  private lastSeq = 0n;
  private lastOp = 0n;
  private active: string | null = null;
  private beginning: string | null = null;
  private ending: string | null = null;
  // A sent begin may have succeeded remotely even if its response never arrived.
  private cancellable: string | null = null;
  private closed = false;
  private readonly onEnd = () => {
    try {
      this.close();
    } catch {
      /* Cleanup failures must not interrupt the remaining lifecycle listeners. */
    }
  };
  private readonly onPayload = (packet: unknown) => this.receive(packet);
  constructor(
    private readonly transport: EvidenceTransport,
    private readonly options: EvidenceClientOptions,
  ) {
    this.connectionState = connectionStates.get(transport) ?? { rid: "0", times: [], pending: 0 };
    connectionStates.set(transport, this.connectionState);
    this.originalWrite = transport.write;
    try {
      transport.on("custom_payload", this.onPayload);
      transport.on("end", this.onEnd);
      transport.on("respawn", this.onEnd);
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private current(): boolean {
    if (this.closed || this.transport.write !== this.originalWrite) return false;
    try {
      return this.options.isCurrent();
    } catch {
      return false;
    }
  }
  /** Read-only lifecycle probe; no capability, writer or physical permission is issued. */
  isCurrentSession(): boolean {
    return this.current();
  }
  /** A goal claim must precede this client's begin, not retrofit an old seal. */
  canBeginOperation(op: string): boolean {
    return (
      this.current() &&
      this.idle() &&
      /^[1-9][0-9]{0,18}$/.test(op) &&
      BigInt(op) <= 9223372036854775807n &&
      BigInt(op) > this.lastOp
    );
  }
  private assertCurrent(): void {
    if (!this.current()) throw failure("STALE");
  }
  private assertAfter(signal: AbortSignal, deadlineAt: number, revision?: bigint): void {
    signal.throwIfAborted();
    this.assertCurrent();
    if (this.options.now() >= deadlineAt) throw failure("TIMEOUT");
    if (revision !== undefined && this.options.revision() !== revision) throw failure("STALE");
  }
  async hello(signal: AbortSignal): Promise<Capabilities> {
    signal.throwIfAborted();
    this.assertCurrent();
    if (this.capabilities) return this.capabilities;
    const deadline = this.options.now() + 2000;
    const response = await this.request("hello", signal, deadline);
    this.assertAfter(signal, deadline);
    if (!response.capabilities?.inventory || !response.epoch) throw failure("UNSUPPORTED");
    if (this.epoch && !equalEpoch(this.epoch, response.epoch)) {
      this.close();
      throw failure("STALE");
    }
    this.epoch = freeze(response.epoch);
    this.capabilities = freeze(response.capabilities);
    return this.capabilities;
  }
  async snapshot(signal: AbortSignal, deadlineAt: number): Promise<TrustedServerSnapshot> {
    if (Number.isFinite(deadlineAt)) deadlineAt = Math.min(deadlineAt, this.options.now() + 2000);
    const revision = this.options.revision();
    const response = await this.request("snapshot", signal, deadlineAt);
    this.assertAfter(signal, deadlineAt, revision);
    return this.trust(response, revision);
  }
  async identity(signal: AbortSignal): Promise<TrustedSaveIdentity> {
    const deadline = this.options.now() + 2000;
    const revision = this.options.revision();
    const response = await this.request("identity", signal, deadline);
    this.assertAfter(signal, deadline, revision);
    if (!this.idle() || !response.identity || !equalEpoch(response.epoch, this.epoch))
      throw failure("STALE");
    const observedAt = this.receivedAt.get(response);
    if (observedAt === undefined) throw failure("INVALID");
    const identity = freeze({ ...response.identity, observedAt, revision }) as TrustedSaveIdentity;
    this.identities.add(identity);
    identityOwners.set(identity, this);
    return identity;
  }
  ownsIdentity(value: unknown): value is TrustedSaveIdentity {
    if (!value || typeof value !== "object" || !this.identities.has(value)) return false;
    const identity = value as TrustedSaveIdentity;
    const now = this.options.now();
    return (
      this.current() &&
      this.idle() &&
      identity.revision === this.options.revision() &&
      Number.isSafeInteger(now) &&
      now >= identity.observedAt &&
      now < identity.observedAt + 2000
    );
  }
  /** Installed association lifetime: accepted writes/age do not prolong an activation proof. */
  isIdentitySessionCurrent(value: unknown): boolean {
    return !!value && typeof value === "object" && this.identities.has(value) && this.current();
  }
  /** Wait before opening an operation, never retry a physical dispatch. The
   * Bridge and request() both cap a connection at 16 frames per second. Leave
   * room for begin, seal, cancellation and one other observer. */
  async waitForActionWindow(signal: AbortSignal, deadlineAt: number) {
    const start = this.options.now();
    for (;;) {
      signal.throwIfAborted();
      this.assertCurrent();
      const now = this.options.now();
      if (!Number.isFinite(now) || now < start || now >= deadlineAt || now - start > 1500)
        throw failure("TIMEOUT");
      const history = this.connectionState.times;
      if (history.length <= 12) return;
      const wait = history[history.length - 13]! + 1100 - now;
      if (wait <= 0) return;
      if (wait > 1100 || now + wait >= deadlineAt) throw failure("TIMEOUT");
      await sleep(wait, undefined, { signal });
      if (this.options.now() <= now) throw failure("TIMEOUT");
    }
  }

  async begin(op: string, signal: AbortSignal, deadlineAt: number): Promise<OperationStart> {
    if (
      !/^[1-9][0-9]{0,18}$/.test(op) ||
      BigInt(op) > 9223372036854775807n ||
      BigInt(op) <= this.lastOp
    )
      throw failure("STALE");
    if (this.active || this.beginning || this.ending || this.cancellable)
      throw failure("ACTION_IN_PROGRESS");
    this.lastOp = BigInt(op);
    this.beginning = op;
    try {
      if (Number.isFinite(deadlineAt)) deadlineAt = Math.min(deadlineAt, this.options.now() + 2000);
      const revision = this.options.revision();
      await this.request("begin", signal, deadlineAt, op);
      this.assertAfter(signal, deadlineAt, revision);
      if (this.beginning !== op) throw failure("STALE");
      this.active = op;
      return Object.freeze({ operationId: op });
    } finally {
      if (this.beginning === op) this.beginning = null;
    }
  }
  async seal(
    op: string,
    revision: bigint,
    signal: AbortSignal,
    deadlineAt: number,
  ): Promise<TrustedSealedOperation> {
    if (this.active !== op || this.ending || this.options.revision() !== revision)
      throw failure("STALE");
    this.ending = op;
    try {
      if (Number.isFinite(deadlineAt)) deadlineAt = Math.min(deadlineAt, this.options.now() + 2000);
      const response = await this.request("seal", signal, deadlineAt, op);
      this.assertAfter(signal, deadlineAt, revision);
      if (this.active !== op || !response.craft) throw failure("STALE");
      const snapshot = this.trust(response, revision, op);
      this.active = null;
      this.cancellable = null;
      return snapshot as TrustedSealedOperation;
    } finally {
      if (this.ending === op) this.ending = null;
    }
  }
  cancel(op: string): void {
    if (this.active !== op && this.beginning !== op && this.cancellable !== op) return;
    if (this.cancellable === op) this.cancellable = null;
    if (this.active === op) this.active = null;
    if (this.beginning === op) this.beginning = null;
    if (this.ending === op) this.ending = null;
    for (const [rid, pending] of this.pending)
      if (pending.op === op) this.reject(rid, failure("CANCELLED"));
    if (this.current() && this.epoch) {
      // Local invalidation is immediate. This bounded marker is best effort, never a physical action.
      void this.request(
        "cancel",
        new AbortController().signal,
        this.options.now() + 2000,
        op,
      ).catch(() => {});
    }
  }
  private request(
    kind: EvidenceKind,
    signal: AbortSignal,
    deadlineAt: number,
    op?: string,
  ): Promise<EvidenceResponse> {
    try {
      signal.throwIfAborted();
      this.assertCurrent();
      if (kind !== "hello" && (!this.epoch || !this.capabilities?.inventory))
        throw failure("UNSUPPORTED");
      const now = this.options.now();
      if (!Number.isFinite(now) || !Number.isFinite(deadlineAt) || deadlineAt <= now)
        throw failure("TIMEOUT");
      const state = this.connectionState;
      while (state.times.length && now - state.times[0]! >= 1000) state.times.shift();
      if (state.pending >= 4 || state.times.length >= 16) throw failure("LIMIT");
      let rid: string;
      try {
        rid = nextEvidenceCounter(state.rid);
      } catch (error) {
        this.closeWith(error);
        throw error;
      }
      state.rid = rid;
      const request: EvidenceRequest = { v: 1, rid, kind };
      if (kind !== "hello") {
        if (!this.epoch) throw failure("UNSUPPORTED");
        request.epoch = this.epoch;
      }
      if (op) request.op = op;
      const bytes = encodeEvidenceRequest(request);
      const deadline = Math.min(deadlineAt, now + 2000);
      state.times.push(now);
      return new Promise((resolve, reject) => {
        const abort = () => this.reject(rid, signal.reason ?? failure("CANCELLED"));
        const pending: Pending = {
          kind,
          op,
          revision: this.options.revision(),
          deadlineAt: deadline,
          signal,
          abort,
          timer: setTimeout(() => this.reject(rid, failure("TIMEOUT")), deadline - now),
          resolve,
          reject,
        };
        this.pending.set(rid, pending);
        state.pending++;
        signal.addEventListener("abort", abort, { once: true });
        try {
          this.assertAfter(signal, deadline, pending.revision);
          if (kind === "begin") this.cancellable = op!;
          this.transport.write("custom_payload", { channel: CHANNEL, data: bytes });
        } catch (error) {
          this.reject(rid, error);
        }
      });
    } catch (error) {
      return Promise.reject(error);
    }
  }
  private remove(rid: string): Pending | undefined {
    const pending = this.pending.get(rid);
    if (pending) {
      this.pending.delete(rid);
      this.connectionState.pending--;
      clearTimeout(pending.timer);
      pending.signal.removeEventListener("abort", pending.abort);
    }
    return pending;
  }
  private reject(rid: string, error: unknown): void {
    this.remove(rid)?.reject(error);
  }
  private receive(packet: unknown): void {
    if (this.closed) return;
    if (
      !packet ||
      typeof packet !== "object" ||
      (packet as { channel?: unknown }).channel !== CHANNEL
    )
      return;
    try {
      this.assertCurrent();
      const bytes = (packet as { data?: unknown }).data;
      if (!Buffer.isBuffer(bytes)) throw failure("INVALID");
      const response = decodeEvidenceResponse(bytes);
      const pending = this.pending.get(response.rid);
      if (!pending) return; // unknown/late/duplicate IDs cannot advance seq or settle another request.
      try {
        this.assertAfter(
          pending.signal,
          pending.deadlineAt,
          pending.kind === "hello" ? undefined : pending.revision,
        );
      } catch (error) {
        this.reject(response.rid, error);
        return;
      }
      if (response.kind !== pending.kind) {
        this.reject(response.rid, failure("STALE"));
        return;
      }
      if (!response.epoch || !response.seq) {
        this.closeWith(failure(response.reason?.toUpperCase() ?? "INVALID"));
        return;
      }
      if (response.op !== pending.op) {
        this.reject(response.rid, failure("STALE"));
        return;
      }
      if (pending.kind !== "hello" && !equalEpoch(response.epoch, this.epoch)) {
        this.closeWith(failure("STALE"));
        return;
      }
      if (BigInt(response.seq) <= this.lastSeq) {
        this.reject(response.rid, failure("STALE"));
        return;
      }
      this.lastSeq = BigInt(response.seq);
      if (
        response.status === "error" ||
        (response.status === "unverified" && !response.inventory)
      ) {
        this.reject(response.rid, failure(response.reason?.toUpperCase() ?? "INVALID"));
        return;
      }
      this.receivedAt.set(response, this.options.now());
      this.remove(response.rid)?.resolve(response);
    } catch (error) {
      try {
        this.closeWith(error);
      } catch {
        /* Explicit close still reports cleanup faults; the transport emitter must continue. */
      }
    }
  }
  private trust(response: EvidenceResponse, revision: bigint, op?: string): TrustedServerSnapshot {
    if (!op && !this.idle()) throw failure("ACTION_IN_PROGRESS");
    if (!response.inventory || !equalEpoch(response.epoch, this.epoch)) throw failure("INVALID");
    const observedAt = this.receivedAt.get(response);
    if (observedAt === undefined) throw failure("INVALID");
    const value = freeze({
      inventory: response.inventory,
      observedAt,
      revision,
      ...(op ? { operationId: op, craft: response.craft } : {}),
    }) as unknown as TrustedServerSnapshot;
    this.snapshots.add(value);
    if (op) this.seals.add(value);
    return value;
  }
  ownsSnapshot(value: unknown): value is TrustedServerSnapshot {
    return (
      !!value &&
      typeof value === "object" &&
      this.snapshots.has(value) &&
      this.current() &&
      this.idle() &&
      (value as TrustedServerSnapshot).revision === this.options.revision()
    );
  }
  private idle(): boolean {
    return !this.active && !this.beginning && !this.ending && !this.cancellable;
  }
  ownsSeal(value: unknown): value is TrustedSealedOperation {
    return (
      !!value && typeof value === "object" && this.seals.has(value) && this.ownsSnapshot(value)
    );
  }
  private closeWith(error: unknown): void {
    if (this.closed) return;
    this.closed = true;
    this.epoch = this.capabilities = undefined;
    this.active = this.beginning = this.ending = this.cancellable = null;
    for (const rid of this.pending.keys()) this.reject(rid, error);
    const errors: unknown[] = [];
    for (const [event, listener] of [
      ["custom_payload", this.onPayload],
      ["end", this.onEnd],
      ["respawn", this.onEnd],
    ] as const) {
      try {
        this.transport.removeListener(event, listener);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "RESOURCE_EVIDENCE_CLEANUP_FAILED");
  }
  close(): void {
    this.closeWith(failure("CLOSED"));
  }
}
