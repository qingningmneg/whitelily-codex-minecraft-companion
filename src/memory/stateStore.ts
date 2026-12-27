import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { GAME_ACTION_KINDS, type CompanionMode, type GameAction } from "../domain/types.js";
import { redactPublicText } from "./redaction.js";

export const PERSISTENT_STATE_SCHEMA_VERSION = 2 as const;

export type PersistentQueueItemStatus =
  "waiting" | "running" | "suspended" | "waiting_permission" | "completed" | "failed" | "cancelled";

export interface PersistentQueueHistoryItem {
  readonly kind: GameAction["kind"] | "wheat_farming_permission";
  readonly summary: string;
  readonly status: PersistentQueueItemStatus;
  readonly retryCount: number;
  readonly enqueuedAt: string;
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly reason?: string;
}

export interface PersistentFarmObservation {
  readonly worldId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly notBefore: string;
}

export interface PersistentState {
  schemaVersion: typeof PERSISTENT_STATE_SCHEMA_VERSION;
  lastMode: CompanionMode;
  paused: boolean;
  unfinishedTaskSummary: string | null;
  worldInvalidated: boolean;
  queueHistory: PersistentQueueHistoryItem[];
  farmObservations: PersistentFarmObservation[];
  updatedAt?: string;
}

export type StateToPersist = Omit<
  PersistentState,
  "schemaVersion" | "updatedAt" | "worldInvalidated" | "queueHistory" | "farmObservations"
> & {
  worldInvalidated?: boolean;
  queueHistory?: readonly PersistentQueueHistoryItem[];
  farmObservations?: readonly PersistentFarmObservation[];
};

const initialState: PersistentState = {
  schemaVersion: PERSISTENT_STATE_SCHEMA_VERSION,
  lastMode: "friend",
  paused: false,
  unfinishedTaskSummary: null,
  worldInvalidated: false,
  queueHistory: [],
  farmObservations: [],
};
const modes = new Set<CompanionMode>(["friend", "balanced", "autonomous"]);
const queueStatuses = new Set<PersistentQueueItemStatus>([
  "waiting",
  "running",
  "suspended",
  "waiting_permission",
  "completed",
  "failed",
  "cancelled",
]);
const activeQueueStatuses = new Set<PersistentQueueItemStatus>([
  "waiting",
  "running",
  "suspended",
  "waiting_permission",
]);
const queueKinds = new Set<string>([...GAME_ACTION_KINDS, "wheat_farming_permission"]);
const writeQueues = new Map<string, Promise<unknown>>();
const worldIdPattern = /^[A-Za-z0-9._:-]{1,160}$/u;

function serializeByPath<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(path) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  writeQueues.set(path, current);
  return current.finally(() => {
    if (writeQueues.get(path) === current) writeQueues.delete(path);
  });
}

interface LegacyStoredState {
  lastMode: CompanionMode;
  paused: boolean;
  unfinishedTaskSummary: string | null;
  worldInvalidated?: boolean;
  updatedAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function hasValidCommonState(state: Record<string, unknown>): boolean {
  return (
    typeof state.lastMode === "string" &&
    modes.has(state.lastMode as CompanionMode) &&
    typeof state.paused === "boolean" &&
    (typeof state.unfinishedTaskSummary === "string" || state.unfinishedTaskSummary === null) &&
    (state.worldInvalidated === undefined || typeof state.worldInvalidated === "boolean") &&
    (state.updatedAt === undefined || isTimestamp(state.updatedAt))
  );
}

function isLegacyState(value: unknown): value is LegacyStoredState {
  if (!isRecord(value) || Object.hasOwn(value, "schemaVersion")) return false;
  if (
    !hasOnlyKeys(
      value,
      new Set(["lastMode", "paused", "unfinishedTaskSummary", "worldInvalidated", "updatedAt"]),
    )
  ) {
    return false;
  }
  return hasValidCommonState(value);
}

function isQueueHistoryItem(value: unknown): value is PersistentQueueHistoryItem {
  if (!isRecord(value)) return false;
  if (
    !hasOnlyKeys(
      value,
      new Set([
        "kind",
        "summary",
        "status",
        "retryCount",
        "enqueuedAt",
        "startedAt",
        "endedAt",
        "reason",
      ]),
    )
  ) {
    return false;
  }
  return (
    typeof value.kind === "string" &&
    queueKinds.has(value.kind) &&
    typeof value.summary === "string" &&
    Array.from(value.summary).length <= 160 &&
    typeof value.status === "string" &&
    queueStatuses.has(value.status as PersistentQueueItemStatus) &&
    Number.isSafeInteger(value.retryCount) &&
    (value.retryCount as number) >= 0 &&
    isTimestamp(value.enqueuedAt) &&
    (value.startedAt === undefined || isTimestamp(value.startedAt)) &&
    (value.endedAt === undefined || isTimestamp(value.endedAt)) &&
    (value.reason === undefined ||
      (typeof value.reason === "string" && Array.from(value.reason).length <= 240))
  );
}

function isFarmObservation(value: unknown): value is PersistentFarmObservation {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, new Set(["worldId", "x", "y", "z", "notBefore"]))) return false;
  return (
    typeof value.worldId === "string" &&
    worldIdPattern.test(value.worldId) &&
    Number.isSafeInteger(value.x) &&
    Number.isSafeInteger(value.y) &&
    Number.isSafeInteger(value.z) &&
    isTimestamp(value.notBefore)
  );
}

function isStoredV2(value: unknown): value is PersistentState {
  if (!isRecord(value)) return false;
  if (
    !hasOnlyKeys(
      value,
      new Set([
        "schemaVersion",
        "lastMode",
        "paused",
        "unfinishedTaskSummary",
        "worldInvalidated",
        "queueHistory",
        "farmObservations",
        "updatedAt",
      ]),
    )
  ) {
    return false;
  }
  return (
    value.schemaVersion === PERSISTENT_STATE_SCHEMA_VERSION &&
    hasValidCommonState(value) &&
    typeof value.worldInvalidated === "boolean" &&
    Array.isArray(value.queueHistory) &&
    value.queueHistory.length <= 256 &&
    value.queueHistory.every(isQueueHistoryItem) &&
    Array.isArray(value.farmObservations) &&
    value.farmObservations.length <= 32 &&
    value.farmObservations.every(isFarmObservation)
  );
}

function truncateCharacters(value: string, maximum: number): string {
  return Array.from(value).slice(0, maximum).join("");
}

function sanitizeQueueHistory(
  values: readonly PersistentQueueHistoryItem[] | undefined,
): PersistentQueueHistoryItem[] {
  return (values ?? []).slice(-256).map((value) => {
    const candidate = value as unknown as Record<string, unknown>;
    const sanitized: PersistentQueueHistoryItem = {
      kind: candidate.kind as PersistentQueueHistoryItem["kind"],
      summary: truncateCharacters(redactPublicText(String(candidate.summary ?? "")), 160),
      status: candidate.status as PersistentQueueItemStatus,
      retryCount: candidate.retryCount as number,
      enqueuedAt: candidate.enqueuedAt as string,
      ...(candidate.startedAt === undefined ? {} : { startedAt: candidate.startedAt as string }),
      ...(candidate.endedAt === undefined ? {} : { endedAt: candidate.endedAt as string }),
      ...(candidate.reason === undefined
        ? {}
        : { reason: truncateCharacters(redactPublicText(String(candidate.reason)), 240) }),
    };
    if (!isQueueHistoryItem(sanitized)) throw new Error("persistent state is invalid");
    return sanitized;
  });
}

function sanitizeFarmObservations(
  values: readonly PersistentFarmObservation[] | undefined,
): PersistentFarmObservation[] {
  return (values ?? []).slice(-32).map((value) => {
    const candidate = value as unknown as Record<string, unknown>;
    const sanitized: PersistentFarmObservation = {
      worldId: candidate.worldId as string,
      x: candidate.x as number,
      y: candidate.y as number,
      z: candidate.z as number,
      notBefore: candidate.notBefore as string,
    };
    if (!isFarmObservation(sanitized)) throw new Error("persistent state is invalid");
    return sanitized;
  });
}

function projectRestartHistory(
  items: readonly PersistentQueueHistoryItem[],
  processExitAt: string,
): PersistentQueueHistoryItem[] {
  return items.map((item) =>
    activeQueueStatuses.has(item.status)
      ? { ...item, status: "cancelled", endedAt: processExitAt, reason: "process_exit" }
      : { ...item },
  );
}

function cloneInitialState(): PersistentState {
  return { ...initialState, queueHistory: [], farmObservations: [] };
}

export class StateStore {
  constructor(private readonly path: string) {}

  async load(): Promise<PersistentState> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.path, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return cloneInitialState();
      throw error;
    }
    if (isLegacyState(parsed)) {
      return {
        schemaVersion: PERSISTENT_STATE_SCHEMA_VERSION,
        lastMode: parsed.lastMode,
        paused: parsed.paused,
        unfinishedTaskSummary: parsed.unfinishedTaskSummary,
        worldInvalidated: parsed.worldInvalidated ?? false,
        queueHistory: [],
        farmObservations: [],
        ...(parsed.updatedAt === undefined ? {} : { updatedAt: parsed.updatedAt }),
      };
    }
    if (!isStoredV2(parsed)) throw new Error("persistent state is invalid");
    const processExitAt = parsed.updatedAt ?? new Date().toISOString();
    return {
      schemaVersion: PERSISTENT_STATE_SCHEMA_VERSION,
      lastMode: parsed.lastMode,
      paused: parsed.paused,
      unfinishedTaskSummary: parsed.unfinishedTaskSummary,
      worldInvalidated: parsed.worldInvalidated,
      queueHistory: projectRestartHistory(parsed.queueHistory, processExitAt),
      farmObservations: parsed.farmObservations.map((value) => ({ ...value })),
      ...(parsed.updatedAt === undefined ? {} : { updatedAt: parsed.updatedAt }),
    };
  }

  save(state: StateToPersist): Promise<void> {
    let persisted: PersistentState;
    try {
      persisted = {
        schemaVersion: PERSISTENT_STATE_SCHEMA_VERSION,
        lastMode: state.lastMode,
        paused: state.paused,
        unfinishedTaskSummary: state.unfinishedTaskSummary,
        worldInvalidated: state.worldInvalidated ?? false,
        queueHistory: sanitizeQueueHistory(state.queueHistory),
        farmObservations: sanitizeFarmObservations(state.farmObservations),
        updatedAt: new Date().toISOString(),
      };
      if (!isStoredV2(persisted)) throw new Error("persistent state is invalid");
    } catch (error) {
      return Promise.reject(error);
    }
    return serializeByPath(this.path, () =>
      this.writeAtomically(JSON.stringify(persisted, null, 2)),
    );
  }

  private async writeAtomically(contents: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tempPath = `${this.path}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${contents}\n`, "utf8");
      await rename(tempPath, this.path);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}
