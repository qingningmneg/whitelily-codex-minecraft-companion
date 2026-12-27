/** Internal wire data only: parsing never authenticates a server fact. */
export type EvidenceKind = "hello" | "identity" | "snapshot" | "begin" | "seal" | "cancel";
export type EvidenceReason =
  | "unsupported"
  | "wrong_session"
  | "world_changed"
  | "action_in_progress"
  | "inventory_incomplete"
  | "craft_unverified"
  | "timeout"
  | "limit";
export interface EvidenceEpoch {
  session: string;
  world: string;
}
export interface EvidenceRequest {
  v: 1;
  rid: string;
  kind: EvidenceKind;
  epoch?: EvidenceEpoch;
  op?: string;
}
export interface EvidenceStack {
  name: string;
  count: number;
}
export interface EvidenceInventory {
  slots: (EvidenceStack | null)[];
  menu: "inventory" | "crafting" | "unsupported";
  grid: (EvidenceStack | null)[];
  cursor: EvidenceStack | null;
  complete: boolean;
}
export interface EvidenceCraft {
  verified: boolean;
  takes: { takeId: string; itemName: string; usableCount: number }[];
}
export interface SaveIdentity {
  saveId: string;
  actorId: string;
}
export interface EvidenceResponse {
  v: 1;
  rid: string;
  kind: EvidenceKind;
  epoch?: EvidenceEpoch;
  seq?: string;
  status: "ready" | "unverified" | "error";
  op?: string;
  capabilities?: { inventory: boolean; craftPickup: boolean };
  inventory?: EvidenceInventory;
  craft?: EvidenceCraft;
  reason?: EvidenceReason;
  identity?: SaveIdentity;
}

const MAX_COUNTER = 9_223_372_036_854_775_807n;
const KINDS = ["hello", "identity", "snapshot", "begin", "seal", "cancel"] as const;
const REASONS = [
  "unsupported",
  "wrong_session",
  "world_changed",
  "action_in_progress",
  "inventory_incomplete",
  "craft_unverified",
  "timeout",
  "limit",
] as const;
const invalid = (): never => {
  throw new Error("RESOURCE_EVIDENCE_INVALID");
};
const limit = (): never => {
  throw new Error("RESOURCE_EVIDENCE_LIMIT");
};
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
};
function keys(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (
    required.some((key) => !Object.hasOwn(value, key)) ||
    Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))
  )
    invalid();
}
function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) return invalid();
  return value as T;
}
function counter(value: unknown, zero = false): string {
  if (
    typeof value !== "string" ||
    value.length > 19 ||
    !(zero ? /^(0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/).test(value) ||
    BigInt(value) > MAX_COUNTER
  )
    return invalid();
  return value;
}
function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  )
    return invalid();
  return value;
}
function epoch(value: unknown): EvidenceEpoch {
  const data = object(value);
  keys(data, ["session", "world"]);
  return { session: uuid(data.session), world: uuid(data.world) };
}
function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") return invalid();
  return value;
}
function count(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max)
    return invalid();
  return value;
}
function item(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 256 ||
    !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value)
  )
    return invalid();
  return value;
}
function stack(value: unknown): EvidenceStack | null {
  if (value === null) return null;
  const data = object(value);
  keys(data, ["name", "count"]);
  return { name: item(data.name), count: count(data.count, 127) };
}
function inventory(value: unknown): EvidenceInventory {
  const data = object(value);
  keys(data, ["slots", "menu", "grid", "cursor", "complete"]);
  if (
    !Array.isArray(data.slots) ||
    data.slots.length !== 41 ||
    !Array.isArray(data.grid) ||
    data.grid.length > 9
  )
    return invalid();
  const result: EvidenceInventory = {
    slots: Array.from(data.slots, stack),
    menu: choice(data.menu, ["inventory", "crafting", "unsupported"]),
    grid: Array.from(data.grid, stack),
    cursor: stack(data.cursor),
    complete: boolean(data.complete),
  };
  if (
    result.complete &&
    (result.menu === "unsupported" ||
      result.grid.length !== (result.menu === "inventory" ? 4 : 9) ||
      result.cursor !== null ||
      result.grid.some((entry) => entry !== null))
  )
    invalid();
  return result;
}
function craft(value: unknown): EvidenceCraft {
  const data = object(value);
  keys(data, ["verified", "takes"]);
  if (!Array.isArray(data.takes) || data.takes.length > 64) return invalid();
  const ids = new Set<string>();
  return {
    verified: boolean(data.verified),
    takes: Array.from(data.takes, (value) => {
      const take = object(value);
      keys(take, ["takeId", "itemName", "usableCount"]);
      const takeId = counter(take.takeId);
      if (ids.has(takeId)) return invalid();
      ids.add(takeId);
      return {
        takeId,
        itemName: item(take.itemName),
        usableCount: count(take.usableCount, Number.MAX_SAFE_INTEGER),
      };
    }),
  };
}
function request(value: unknown): EvidenceRequest {
  const data = object(value);
  const kind = choice(data.kind, KINDS);
  const required = [
    "v",
    "rid",
    "kind",
    ...(kind === "hello" ? [] : ["epoch"]),
    ...(["begin", "seal", "cancel"].includes(kind) ? ["op"] : []),
  ];
  keys(data, required);
  if (data.v !== 1) return invalid();
  return {
    v: 1,
    rid: counter(data.rid),
    kind,
    ...(kind !== "hello" ? { epoch: epoch(data.epoch) } : {}),
    ...(required.includes("op") ? { op: counter(data.op) } : {}),
  };
}
function response(value: unknown): EvidenceResponse {
  const data = object(value);
  const kind = choice(data.kind, KINDS);
  const status = choice(data.status, ["ready", "unverified", "error"]);
  const authenticated = Object.hasOwn(data, "epoch");
  const operation = ["begin", "seal", "cancel"].includes(kind);
  let required = ["v", "rid", "kind", "status"];
  const optional: string[] = [];
  if (authenticated) required.push("epoch", "seq", ...(operation ? ["op"] : []));
  if (status !== "ready") required.push("reason");
  if (!authenticated && status !== "error") return invalid();
  if (status === "ready") {
    required = [
      ...required,
      ...(kind === "hello" ? ["capabilities"] : []),
      ...(kind === "identity" ? ["identity"] : []),
      ...(["snapshot", "seal"].includes(kind) ? ["inventory"] : []),
      ...(kind === "seal" ? ["craft"] : []),
    ];
  } else if (authenticated && status === "unverified") {
    optional.push(
      ...(kind === "snapshot" || kind === "seal" ? ["inventory"] : []),
      ...(kind === "seal" ? ["craft"] : []),
    );
  }
  keys(data, required, optional);
  if (data.v !== 1) return invalid();
  const result: EvidenceResponse = {
    v: 1,
    rid: counter(data.rid),
    kind,
    ...(authenticated ? { epoch: epoch(data.epoch), seq: counter(data.seq) } : {}),
    status,
    ...(authenticated && operation ? { op: counter(data.op) } : {}),
  };
  if (Object.hasOwn(data, "capabilities")) {
    const caps = object(data.capabilities);
    keys(caps, ["inventory", "craftPickup"]);
    result.capabilities = {
      inventory: boolean(caps.inventory),
      craftPickup: boolean(caps.craftPickup),
    };
  }
  if (Object.hasOwn(data, "inventory")) result.inventory = inventory(data.inventory);
  if (Object.hasOwn(data, "identity")) {
    const identity = object(data.identity);
    keys(identity, ["saveId", "actorId"]);
    result.identity = { saveId: uuid(identity.saveId), actorId: uuid(identity.actorId) };
  }
  if (Object.hasOwn(data, "craft")) result.craft = craft(data.craft);
  if (status === "ready" && result.inventory && !result.inventory.complete) return invalid();
  if (status !== "ready") result.reason = choice(data.reason, REASONS);
  if (status === "unverified") {
    if (result.reason === "inventory_incomplete") {
      if (!["snapshot", "seal"].includes(kind) || result.inventory?.complete) invalid();
    } else if (result.reason === "craft_unverified") {
      if (kind !== "seal" || result.craft?.verified) invalid();
    } else if (result.inventory || result.craft) invalid();
  }
  return result;
}

/** Bounded, iterative key scan BEFORE JSON.parse can discard duplicate decoded keys.
 * JSON.parse subsequently validates the full grammar; this pass never interprets facts.
 */
function scanKeys(text: string): void {
  const frames: ({ keys: Set<string>; key: boolean } | null)[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const start = i++;
      let closed = false;
      for (; i < text.length; i++) {
        if (text[i] === "\\") {
          i++;
          continue;
        }
        if (text[i] === '"') {
          closed = true;
          break;
        }
      }
      if (!closed) invalid();
      const frame = frames.at(-1);
      if (frame?.key) {
        const key = JSON.parse(text.slice(start, i + 1)) as string;
        if (frame.keys.has(key)) invalid();
        frame.keys.add(key);
        frame.key = false;
      }
    } else if (char === "{" || char === "[") {
      if (frames.length >= 32) invalid();
      frames.push(char === "{" ? { keys: new Set(), key: true } : null);
    } else if (char === "}" || char === "]") {
      frames.pop();
    } else if (char === ",") {
      const frame = frames.at(-1);
      if (frame) frame.key = true;
    } else if (char !== undefined && /[0-9-]/.test(char)) {
      const start = i;
      while (i + 1 < text.length && /[0-9eE+.-]/.test(text[i + 1]!)) i++;
      const token = text.slice(start, i + 1);
      if (
        !/^[1-9][0-9]*$/.test(token) ||
        token.length > 16 ||
        BigInt(token) > BigInt(Number.MAX_SAFE_INTEGER)
      )
        invalid();
    }
  }
}
function parse(bytes: Uint8Array, max: number): unknown {
  if (bytes.byteLength > max) return limit();
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    scanKeys(text);
    return JSON.parse(text) as unknown;
  } catch {
    return invalid();
  }
}
function encode(value: unknown, max: number): Buffer {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.byteLength > max) return limit();
  return bytes;
}
export function decodeEvidenceRequest(bytes: Uint8Array): EvidenceRequest {
  return request(parse(bytes, 2_048));
}
export function decodeEvidenceResponse(bytes: Uint8Array): EvidenceResponse {
  return response(parse(bytes, 16_384));
}
export function encodeEvidenceRequest(value: EvidenceRequest): Buffer {
  return encode(request(value), 2_048);
}
export function encodeEvidenceResponse(value: EvidenceResponse): Buffer {
  return encode(response(value), 16_384);
}
export function nextEvidenceCounter(current: string): string {
  const value = BigInt(counter(current, true));
  if (value === MAX_COUNTER) return limit();
  return String(value + 1n);
}
