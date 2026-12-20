import { join } from "node:path";
import type { ConnectionInvalidationReason } from "../../../src/desktop/desktopProtocol.js";
import { SafeLogger } from "../../../src/logging/safeLogger.js";
import type { Pcl2ProbeDiagnosticCode } from "./discovery/fixedWindowsProbe.js";
import type { LanDetectorOptions } from "./discovery/lanDetector.js";

const probeCodes = new Set<Pcl2ProbeDiagnosticCode>([
  "ACCESS_DENIED",
  "INVALID_OUTPUT",
  "OUTPUT_LIMIT",
  "PROBE_FAILED",
  "TIMED_OUT",
]);
const reasons = new Set<ConnectionInvalidationReason>([
  "account_lost",
  "model_unavailable",
  "action_unavailable",
  "lan_changed",
  "minecraft_disconnect",
  "world_changed",
  "world_rebinding",
  "owner_stop",
  "emergency_stop",
  "runtime_failed",
]);

export function createConnectionDiagnostics(logRoot: string) {
  const logger = new SafeLogger(join(logRoot, "companion.log"));

  async function write(level: "info" | "error", event: string, fields?: Record<string, string>) {
    try {
      await logger[level](event, fields);
    } catch {
      // A log failure must never affect revocation or renderer notification.
    }
  }

  return {
    lan(...[event, code]: Parameters<NonNullable<LanDetectorOptions["diagnostic"]>>) {
      const fields = code !== undefined && probeCodes.has(code) ? { code } : undefined;
      switch (event) {
        case "LAN_PROBE_RETRY":
          return write("info", "lan_probe_retry", fields);
        case "LAN_PROBE_FAILED":
          return write("error", "lan_probe_failed", fields);
        case "LAN_LISTENER_CHANGED":
          return write("info", "lan_listener_changed");
      }
    },
    invalidated(reason: ConnectionInvalidationReason) {
      if (reasons.has(reason)) return write("info", "connection_invalidated", { reason });
    },
  };
}
