import type { SafeLogger } from "../logging/safeLogger.js";

// Only measurements and closed categories from the game controller enter this stream.
// Never pass a game event, a command, an action payload or an exception as fields.
export const supportEvents = [
  "journey",
  "camp_survey",
  "camp_pickup",
  "camp_watch",
  "house_timing",
  "timber_approach",
  "timber_selection",
  "timber_pickup",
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

const watchPhases = new Set(["survey", "probe", "consent", "swing", "halt"]);
const watchBands = new Set(["inner", "near", "far", "unseen"]);
const watchMotions = new Set(["closing", "receding", "steady", "unknown"]);

export function isCampWatchField(key: string, value: unknown): boolean {
  if (key === "standing")
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10;
  if (typeof value !== "string") return false;
  if (key === "watchPhase") return watchPhases.has(value);
  if (key === "botBand" || key === "campBand") return watchBands.has(value);
  return key === "motion" && watchMotions.has(value);
}

function isTimberPickupField(key: string, value: unknown): boolean {
  if (key === "pickupStage") return value === "search";
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false;
  if (key === "inFootprint") return value <= 64;
  return (key === "witnessedInside" || key === "witnessedOutside") && value <= 6;
}

const treeStages = new Set(["skip", "approach", "pads", "fallback"]);
const treeCountsAndRanks = new Set([
  "shortRoots",
  "nearRoots",
  "padRoots",
  "areaRank",
  "preferredRank",
  "submittedRank",
]);

export function isTimberSelectionField(key: string, value: unknown): boolean {
  if (key === "treeStage") return typeof value === "string" && treeStages.has(value);
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return false;
  return key === "lightScore" ? value <= 56 : treeCountsAndRanks.has(key) && value <= 12;
}

export function isHouseTimingField(key: string, value: unknown): boolean {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false;
  switch (key) {
    case "placements":
    case "immediate":
      return value <= 128;
    case "slotHints":
    case "slotTimers":
      return value <= 128 * 24;
    case "standChecks":
      return value <= 128 * 15;
    case "slotWaitMs":
    case "standWaitMs":
      return value <= 600_000;
    default:
      return false;
  }
}

const approachLimits = new Map([
  // "routeLegs" contains "tel" after normalization. Keep historical
  // numeric rows readable without exempting any key from redaction.
  ["routeLegs", 128],
  ["plannedLegs", 128],
  ["movedLegs", 128],
  ["reserveCalls", 83],
  ["usedCalls", 128],
  ["callLimit", 128],
  ["routeTravel", 256],
  ["travelLeft", 1024],
  ["prefixChecked", 1],
  ["hadHazardRejection", 1],
]);

function isTimberApproachField(key: string, value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= (approachLimits.get(key) ?? -1)
  );
}

const pickupReasons = new Set([
  "blocked",
  "path",
  "missing_owner",
  "missing_spawn",
  "missing_entities",
  "route",
  "footing",
  "site",
  "owner",
  "spawn",
  "hostile",
  "player",
  "item",
  "column",
]);
const pickupStates = new Set(["count_mismatch", "height_unconfirmed", "out_of_range", "in_range"]);

function isCampPickupField(key: string, value: unknown): boolean {
  if (key === "status") return value === "stopped";
  if (key === "reason") return typeof value === "string" && pickupReasons.has(value);
  if (key === "dropState") return typeof value === "string" && pickupStates.has(value);
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false;
  switch (key) {
    case "count":
      return value <= 10;
    case "index":
      return value <= 5;
    case "settleLeft":
      return value <= 4;
    case "dropHeightMilli":
    case "dropRadiusMilli":
      return value <= 64000;
    default:
      return false;
  }
}

export function supportFieldFilter(event: string) {
  switch (event) {
    case "timber_approach":
      return isTimberApproachField;
    case "timber_pickup":
      return isTimberPickupField;
    case "timber_selection":
      return isTimberSelectionField;
    case "camp_pickup":
      return isCampPickupField;
    case "camp_watch":
      return isCampWatchField;
    case "house_timing":
      return isHouseTimingField;
    default:
      return undefined;
  }
}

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
      const allow = supportFieldFilter(event);
      if (allow) {
        fields = Object.fromEntries(
          Object.entries(fields).filter(([key, value]) => allow(key, value)),
        );
      }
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
