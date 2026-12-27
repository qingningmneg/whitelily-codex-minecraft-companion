import type { SafeLogger } from "../logging/safeLogger.js";

// Only measurements and closed categories from the game controller enter this stream.
// Never pass a game event, a command, an action payload or an exception as fields.
export const supportEvents = [
  "journey",
  "mining_request",
  "ore_scan",
  "ore_recall",
  "ore_selection",
  "ore_preview",
  "ore_review",
  "ore_decision",
  "ore_receipt",
  "ore_round",
  "ore_halt",
  "follow_recall",
  "game_session",
  "action_result",
  "model_failure",
  "companion_outcome_stopped",
] as const;
export type SupportTrace = (
  event: (typeof supportEvents)[number],
  fields: Record<string, number | boolean | string>,
) => void;

export function supportTrace(
  logger: Partial<Pick<SafeLogger, "info" | "error">>,
  startedAt?: number,
): SupportTrace {
  return (event, fields) => {
    try {
      const data =
        startedAt === undefined
          ? fields
          : { ...fields, startedAt: new Date(startedAt).toISOString() };
      const write =
        event === "companion_outcome_stopped" || event === "model_failure"
          ? logger.error?.(event, data)
          : logger.info?.(event, data);
      void write?.catch(() => undefined);
    } catch {
      // Logging must never hold a game lease, interrupt a task, or change a decision.
    }
  };
}

export function recallStatus(error: unknown) {
  switch (error instanceof Error ? error.message : "") {
    case "OWNER_TELEPORT_DENIED":
      return "denied";
    case "OWNER_TELEPORT_OFFLINE":
      return "offline";
    case "OWNER_TELEPORT_STALE":
      return "stale";
    case "OWNER_TELEPORT_UNAVAILABLE":
      return "unavailable";
    case "ACTION_CLEANUP_PENDING":
      return "busy";
    default:
      return "failed";
  }
}
