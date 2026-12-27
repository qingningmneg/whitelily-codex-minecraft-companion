import { RotatingLogFile } from "./rotatingLogFile.js";
import { redactPublicText } from "../memory/redaction.js";
import { sanitizeLogValue } from "./safeLogger.js";

export const AUDIT_MAX_BYTES = 10 * 1024 * 1024;
export const AUDIT_RETAINED_FILES = 5;

const auditKinds = new Set<AuditEvent["kind"]>([
  "connection",
  "task_started",
  "task_stopped",
  "action_allowed",
  "action_denied",
  "budget_exhausted",
  "emergency_stop",
  "settings_changed",
]);
const auditTopLevelKeys = new Set([
  "schemaVersion",
  "timestamp",
  "kind",
  "worldIdHash",
  "taskId",
  "detail",
]);
const taskDetailKeys = [
  "startedAt",
  "expectedActionCategoryCount",
  "maxToolCalls",
  "maxBlockChanges",
  "maxHorizontalTravel",
  "maxDurationMs",
  "maxDangerousOperations",
  "toolCalls",
  "blockChanges",
  "horizontalTravel",
  "dangerousOperations",
] as const;
const auditDetailKeys: Readonly<Record<AuditEvent["kind"], ReadonlySet<string>>> = {
  connection: new Set([
    "status",
    "code",
    "port",
    "connected",
    "counter",
    "ownerUsername",
    "path",
    "address",
    "authUrl",
    "accessToken",
    "email",
    "rawChat",
    "memorySummary",
  ]),
  task_started: new Set(taskDetailKeys),
  task_stopped: new Set([...taskDetailKeys, "reason"]),
  action_allowed: new Set(["action", "category", "reason", "code"]),
  action_denied: new Set(["action", "category", "reason", "code"]),
  budget_exhausted: new Set(["reason", "limit", "used", "code"]),
  emergency_stop: new Set(["reason", "code"]),
  settings_changed: new Set(["healthProbe", "setting", "enabled", "code", "counter"]),
};
const nonnegativeIntegerDetailKeys = new Set([
  "port",
  "counter",
  "expectedActionCategoryCount",
  "maxToolCalls",
  "maxBlockChanges",
  "maxDurationMs",
  "maxDangerousOperations",
  "toolCalls",
  "blockChanges",
  "dangerousOperations",
  "limit",
  "used",
]);
const nonnegativeFiniteNumberDetailKeys = new Set(["maxHorizontalTravel", "horizontalTravel"]);
const booleanDetailKeys = new Set(["connected", "healthProbe", "enabled"]);
const canonicalTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const worldIdHashPattern = /^[a-f0-9]{64}$/u;
const taskIdPattern = /^[A-Za-z0-9_-]{1,64}$/u;
const MAX_AUDIT_DETAIL_STRING_LENGTH = 256;

export interface AuditEvent {
  schemaVersion: 1;
  timestamp: string;
  kind:
    | "connection"
    | "task_started"
    | "task_stopped"
    | "action_allowed"
    | "action_denied"
    | "budget_exhausted"
    | "emergency_stop"
    | "settings_changed";
  worldIdHash?: string;
  taskId?: string;
  detail: Record<string, string | number | boolean | null>;
}

export interface AuditLoggerOptions {
  maxBytes?: number;
  retainedFiles?: number;
  appendLine?: (path: string, line: string) => Promise<void>;
  now?: () => Date;
}

export class AuditLogger {
  readonly #file: RotatingLogFile;
  readonly #now: () => Date;
  #health: "writable" | "failed" = "writable";

  constructor(path: string, options: AuditLoggerOptions = {}) {
    this.#file = new RotatingLogFile(path, {
      maxBytes: options.maxBytes ?? AUDIT_MAX_BYTES,
      retainedFiles: options.retainedFiles ?? AUDIT_RETAINED_FILES,
      durable: true,
      appendLine: options.appendLine,
    });
    this.#now = options.now ?? (() => new Date());
  }

  health(): "writable" | "failed" {
    return this.#health;
  }

  async append(event: AuditEvent): Promise<void> {
    try {
      await this.#enqueue(event);
      this.#health = "writable";
    } catch {
      this.#health = "failed";
      throw new Error("audit append failed");
    }
  }

  async probeHealth(): Promise<boolean> {
    try {
      await this.#enqueue({
        schemaVersion: 1,
        timestamp: this.#now().toISOString(),
        kind: "settings_changed",
        detail: { healthProbe: true },
      });
      this.#health = "writable";
      return true;
    } catch {
      this.#health = "failed";
      return false;
    }
  }

  #enqueue(event: AuditEvent): Promise<void> {
    return this.#file.append(() => serializeAuditEvent(event) + "\n");
  }
}

function serializeAuditEvent(event: AuditEvent): string {
  validateAuditEvent(event);
  const sanitized = sanitizeLogValue(event);
  return redactPublicText(JSON.stringify(sanitized));
}

function validateAuditEvent(event: AuditEvent): void {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("invalid audit event");
  }
  const topLevelKeys = Object.keys(event);
  if (
    topLevelKeys.some((key) => !auditTopLevelKeys.has(key)) ||
    event.schemaVersion !== 1 ||
    !auditKinds.has(event.kind) ||
    !isCanonicalTimestamp(event.timestamp) ||
    (event.worldIdHash !== undefined &&
      (typeof event.worldIdHash !== "string" || !worldIdHashPattern.test(event.worldIdHash))) ||
    (event.taskId !== undefined &&
      (typeof event.taskId !== "string" || !taskIdPattern.test(event.taskId))) ||
    !event.detail ||
    typeof event.detail !== "object" ||
    Array.isArray(event.detail)
  ) {
    throw new Error("invalid audit event");
  }
  const allowedKeys = auditDetailKeys[event.kind];
  const detailEntries = Object.entries(event.detail);
  if (detailEntries.length > allowedKeys.size) throw new Error("invalid audit event");
  for (const [key, value] of detailEntries) {
    if (!allowedKeys.has(key) || !isValidAuditDetailValue(key, value)) {
      throw new Error("invalid audit event");
    }
  }
}

function isValidAuditDetailValue(key: string, value: unknown): boolean {
  if (value === null) return true;
  if (nonnegativeFiniteNumberDetailKeys.has(key)) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
  }
  if (nonnegativeIntegerDetailKeys.has(key)) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  }
  if (booleanDetailKeys.has(key)) return typeof value === "boolean";
  if (key === "startedAt") return typeof value === "string" && isCanonicalTimestamp(value);
  return (
    typeof value === "string" &&
    value.length <= MAX_AUDIT_DETAIL_STRING_LENGTH &&
    !value.includes("\0")
  );
}

function isCanonicalTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !canonicalTimestampPattern.test(value)) return false;
  const timestamp = Date.parse(value);
  return !Number.isNaN(timestamp) && new Date(timestamp).toISOString() === value;
}
