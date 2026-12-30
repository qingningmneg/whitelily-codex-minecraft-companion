import type { SafeLogger } from "../logging/safeLogger.js";

// Only measurements and closed categories from the game controller enter this stream.
// Never pass a game event, a command, an action payload or an exception as fields.
export const supportEvents = [
  "journey",
  "camp_survey",
  "camp_obstruction",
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

const obstructionStages = new Set(["survey", "proposal", "approval", "arrival", "placement"]);

function isCampObstructionField(key: string, value: unknown): boolean {
  if (key === "stage") return typeof value === "string" && obstructionStages.has(value);
  if (typeof value !== "number" || !Number.isInteger(value)) return false;
  if (key === "targetIndex") return value >= 1 && value <= 10;
  return key === "placed" && value >= 0 && value <= 9;
}

const watchPhases = new Set(["survey", "probe", "consent", "swing", "halt"]);
const watchBands = new Set(["inner", "near", "far", "unseen"]);
const watchMotions = new Set(["closing", "receding", "steady", "unknown"]);

export function isCampWatchField(key: string, value: unknown): boolean {
  if (key === "standing")
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10;
  if (typeof value !== "string") return false;
  if (key === "watchPhase") return watchPhases.has(value);
  if (key === "ownerBand") return ["missing", "inner", "margin", "unseen"].includes(value);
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
  if (key === "adjustment")
    return (
      value === "eligible" ||
      value === "applied" ||
      value === "collected" ||
      value === "unconfirmed"
    );
  if (key === "dropState") return typeof value === "string" && pickupStates.has(value);
  if (key === "pickupXInside" || key === "pickupZInside" || key === "dropSameCellXZ")
    return typeof value === "boolean";
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return false;
  switch (key) {
    case "count":
      return value <= 10;
    case "index":
      return value <= 5;
    case "feetDxMilli":
    case "feetDzMilli":
      return value <= 4000;
    case "settleLeft":
      return value <= 4;
    case "dropHeightMilli":
    case "dropRadiusMilli":
      return value <= 64000;
    default:
      return false;
  }
}

const surveyCounts = new Set([
  "candidates",
  "probes",
  "nearBuild",
  "dryBlocked",
  "dryUnknown",
  "dryEmpty",
  "tooLong",
  "badStart",
  "badEnd",
  "siteRange",
  "ownerRange",
  "diagonalStep",
  "dryStartBlocked",
  "dryEndBlocked",
  "dryNoPath",
  "dryInvalidPath",
  "dryRecheckBlocked",
]);
const surveyLimits = new Map([
  ["Shade", 1760],
  ["Exits", 5],
  ["ExitMask", 15],
  ["LevelMask", 15],
  ["DistanceMilli", 19000],
  ["Flank", 8],
  ["BankMask", 7],
  ["WingMask", 63],
]);
function isCampSurveyField(key: string, value: unknown): boolean {
  if (key === "campWindow") return value === "early" || value === "late";
  if (key === "campResult")
    return (
      value === "selected" ||
      value === "aborted" ||
      value === "deferred" ||
      value === "no_site_by_sunset"
    );
  const match = /^(pick|altA|altB)([A-Za-z]+)$/u.exec(key);
  const name = match?.[2];
  if (name === "Crown") return value === "clear" || value === "leaves" || value === "unknown";
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return false;
  if (surveyCounts.has(key)) return value >= 0 && value <= 8;
  if (!name) return false;
  if (name === "Rank") return value >= 1 && value <= 8;
  if (match?.[1] !== "pick") {
    if (name === "Dx" || name === "Dz") return Math.abs(value) <= 20;
    if (name === "Dy") return Math.abs(value) <= 4;
  }
  return value >= 0 && value <= (surveyLimits.get(name) ?? -1);
}

export function supportFieldFilter(event: string) {
  switch (event) {
    case "timber_approach":
      return isTimberApproachField;
    case "timber_pickup":
      return isTimberPickupField;
    case "timber_selection":
      return isTimberSelectionField;
    case "camp_survey":
      return isCampSurveyField;
    case "camp_obstruction":
      return isCampObstructionField;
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
