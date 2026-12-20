import { diagnosticLog } from "./diagnosticLogSummary.js";
import { z } from "zod";
import { redactPublicTextWithCount } from "../memory/redaction.js";
import type { RuntimeSnapshot } from "../runtime/runtimeEvents.js";

export const DIAGNOSTIC_RELEASE = "R30.1";
export const diagnosticIssueSchema = z
  .object({
    area: z.enum([
      "connection",
      "conversation",
      "movement",
      "mining",
      "interaction",
      "performance",
      "other",
    ]),
    frequency: z.enum(["once", "sometimes", "always", "unknown"]),
    symptom: z
      .enum([
        "no_reply",
        "wrong_target",
        "missing_preview",
        "stuck",
        "unexpected_stop",
        "reconnect",
        "missing_drop",
        "slow",
        "other",
      ])
      .optional(),
  })
  .strict();
export type DiagnosticIssue = z.infer<typeof diagnosticIssueSchema>;

export const DIAGNOSTIC_ENTRY_NAMES = [
  "app-version.json",
  "os-summary.json",
  "dependency-versions.json",
  "minecraft-compatibility.json",
  "app-log.jsonl",
  "audit-log.jsonl",
  "config-schema-summary.json",
  "issue-summary.json",
] as const;

export const DIAGNOSTIC_OMISSIONS = [
  "minecraft-saves",
  "authentication-data",
  "pcl2-account-data",
  "complete-companion-profile",
  "complete-memories",
  "raw-chat",
] as const;

export const DIAGNOSTIC_ACTION_ERROR_CODES = Object.freeze([
  "invalid_url",
  "invalid_timeout",
  "connection_failed",
  "timeout",
  "aborted",
  "missing_tools",
  "extra_tools",
  "duplicate_tools",
  "invalid_tool_name",
  "port_conflict",
  "server_start_failed",
  "server_closed",
  "startup_stopped",
  "MINECRAFT_BRIDGE_REQUIRED",
  "MINECRAFT_BRIDGE_REJECTED",
  "MINECRAFT_RECONNECT_EXHAUSTED",
  "MINECRAFT_TRANSPORT_FENCE_FAILED",
] as const);

export type DiagnosticLogicalName = (typeof DIAGNOSTIC_ENTRY_NAMES)[number];
export type DiagnosticActionErrorCode = (typeof DIAGNOSTIC_ACTION_ERROR_CODES)[number];

export interface DiagnosticPreview {
  release?: string;
  exportId: string;
  actionCapability: DiagnosticActionCapability;
  files: Array<{ logicalName: DiagnosticLogicalName; size: number; redactions: number }>;
  omitted: Array<(typeof DIAGNOSTIC_OMISSIONS)[number]>;
}

export interface DiagnosticActionCapability {
  workspaceVersion: string | null;
  state: "starting" | "ready" | "failed";
  mcpListening: boolean;
  discoveredToolCount: number;
  errorCode: DiagnosticActionErrorCode | null;
}

const workspaceVersionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export function snapshotDiagnosticActionCapability(
  actions: RuntimeSnapshot["actions"],
  lastError: RuntimeSnapshot["lastError"] = null,
): DiagnosticActionCapability {
  const bridgeErrorCode = diagnosticBridgeErrorCode(lastError?.code);
  if (bridgeErrorCode !== null) {
    return Object.freeze({
      workspaceVersion: null,
      state: "failed",
      mcpListening: false,
      discoveredToolCount: 0,
      errorCode: bridgeErrorCode,
    });
  }
  if (actions === null) {
    return Object.freeze({
      workspaceVersion: null,
      state: "starting",
      mcpListening: false,
      discoveredToolCount: 0,
      errorCode: null,
    });
  }
  const workspaceVersion = workspaceVersionPattern.test(actions.workspaceVersion ?? "")
    ? actions.workspaceVersion
    : null;
  if (actions.state === "starting") {
    return Object.freeze({
      workspaceVersion,
      state: "starting",
      mcpListening: false,
      discoveredToolCount: 0,
      errorCode: null,
    });
  }
  if (actions.state === "ready") {
    return Object.freeze({
      workspaceVersion,
      state: "ready",
      mcpListening: true,
      discoveredToolCount: boundedToolCount(actions.discoveredToolCount),
      errorCode: null,
    });
  }
  return Object.freeze({
    workspaceVersion,
    state: "failed",
    mcpListening: actions.mcpListening === true,
    discoveredToolCount: boundedToolCount(actions.discoveredToolCount),
    errorCode: diagnosticActionErrorCode(actions.errorCode),
  });
}

function diagnosticBridgeErrorCode(value: unknown): DiagnosticActionErrorCode | null {
  return value === "MINECRAFT_BRIDGE_REQUIRED" ||
    value === "MINECRAFT_BRIDGE_REJECTED" ||
    value === "MINECRAFT_RECONNECT_EXHAUSTED" ||
    value === "MINECRAFT_TRANSPORT_FENCE_FAILED"
    ? value
    : null;
}

function diagnosticActionErrorCode(value: unknown): DiagnosticActionErrorCode | null {
  if (typeof value !== "string") return null;
  return DIAGNOSTIC_ACTION_ERROR_CODES.includes(value as DiagnosticActionErrorCode)
    ? (value as DiagnosticActionErrorCode)
    : null;
}

function boundedToolCount(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export interface DiagnosticManifestValues {
  issue?: DiagnosticIssue;
  capturedAt?: string;
  actions?: DiagnosticActionCapability;
  appVersion: string;
  osSummary: Readonly<Record<string, unknown>>;
  dependencyVersions: Readonly<Record<string, unknown>>;
  compatibilityManifest: Readonly<Record<string, unknown>>;
  configSchemaSummary: Readonly<Record<string, unknown>>;
  appLog: string;
  auditLog: string;
}

export interface DiagnosticEntry {
  logicalName: DiagnosticLogicalName;
  content: Buffer;
  redactions: number;
}

export function createDiagnosticEntries(values: DiagnosticManifestValues): DiagnosticEntry[] {
  const app = diagnosticLog(values.appLog, false);
  const audit = diagnosticLog(values.auditLog, true);
  const actions = values.actions;
  const summary = {
    schemaVersion: 1,
    release: DIAGNOSTIC_RELEASE,
    capturedAt: values.capturedAt,
    issue: diagnosticIssueSchema.optional().parse(values.issue),
    actions: actions && {
      state: actions.state,
      mcpListening: actions.mcpListening,
      discoveredToolCount: actions.discoveredToolCount,
      errorCode: actions.errorCode,
    },
    app: app.summary,
    audit: audit.summary,
    timing: app.timing,
    recentFailures: [...app.recentFailures, ...audit.recentFailures]
      .sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")))
      .slice(-10),
  };
  const entries: Array<[DiagnosticLogicalName, { value: string; redactions: number }]> = [
    ["app-version.json", redactPublicTextWithCount(serializeJson({ version: values.appVersion }))],
    ["os-summary.json", redactPublicTextWithCount(serializeJson(values.osSummary))],
    [
      "dependency-versions.json",
      redactPublicTextWithCount(serializeJson(values.dependencyVersions)),
    ],
    [
      "minecraft-compatibility.json",
      redactPublicTextWithCount(serializeJson(values.compatibilityManifest)),
    ],
    ["app-log.jsonl", app.log],
    ["audit-log.jsonl", audit.log],
    [
      "config-schema-summary.json",
      redactPublicTextWithCount(serializeJson(values.configSchemaSummary)),
    ],
    ["issue-summary.json", { value: serializeJson(summary), redactions: 0 }],
  ];
  return entries.map(([logicalName, redacted]) => ({
    logicalName,
    content: Buffer.from(redacted.value, "utf8"),
    redactions: redacted.redactions,
  }));
}

function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
