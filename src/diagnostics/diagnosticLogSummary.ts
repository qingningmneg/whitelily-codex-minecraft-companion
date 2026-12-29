import { modelIssueSchema } from "../codex/modelIssue.js";
import { supportEvents, supportFieldFilter } from "./supportEvents.js";

// The inputs can be from older releases or hand-edited. A plausible field
// name alone is never sufficient to export an arbitrary string.
const words = (s: string) => new Set(s.trim().split(/\s+/u));
const events = words(
  "lan_listener_changed lan_probe_retry lan_probe_failed connection_invalidated autonomous_outcome_rejected connection_failed connection_started connection_closed connected disconnected task_started task_stopped task_audit_write_failed task_failure_containment_failed action_queue_item_changed action_queue_log_failed action_queue_state_save_failed codex_interrupt_failed codex_recovery_failed codex_task_failed codex_unavailable companion_autonomous_turn_failed companion_event_failed companion_recovery_failed companion_task_turn_failed companion_turn_failed desktop_confirmation_failed execution_replan_failed intent_invalid_structure local_command_failed local_delivery_failed local_owner_request_failed local_resource_search_failed model_wait_timeout navigation_recall_failed queue_execution_replan_failed quota_recovery_failed turn_timing world_fence_restore_failed",
);
for (const event of supportEvents) events.add(event);
const categories = new Map([
  ["event", events],
  ["level", words("info error warn")],
  ["campWindow", words("early late")],
  ["dropState", words("height_unconfirmed out_of_range in_range count_mismatch")],
  ["campResult", words("selected aborted deferred no_site_by_sunset")],
  [
    "kind",
    words(
      "connected disconnected owner_online owner_offline hostile_close hostile_nearby death world_changed connection task_started task_stopped action_allowed action_denied budget_exhausted emergency_stop settings_changed",
    ),
  ],
  ["role", words("intent execution")],
  ["phase", words("queue model tool validation")],
  ["provider", new Set<string>(modelIssueSchema.shape.provider.options)],
  [
    "status",
    words(
      "locate walk construction_pause construction_complete arrived action_failed action_cancelled action_denied action_confirmation_required negotiating frozen focused fallback releasing resumed unsafe population unsupported render_failed reminder attempt waiting started completed cancelled denied allowed changed timeout failed blocked ready active stopped offline stale unavailable busy unconfirmed lost send_failed confirmation_required confirmation_invalid connected disconnected pending skipped running",
    ),
  ],
  [
    "ore",
    words(
      "any coal iron copper gold lapis redstone diamond emerald nether_gold quartz ancient_debris",
    ),
  ],
  [
    "reason",
    new Set([
      ...modelIssueSchema.shape.reason.options,
      ...words(
        "invalid_json schema task_forbidden proactive_kind memory account_lost action_unavailable lan_changed minecraft_disconnect world_rebinding runtime_failed fail_closed policy completed failed budget_exhausted owner_stop emergency_stop disconnect world_changed owner_changed model_unavailable model_changed process_exit cancelled lost blocked missing_drop limit recheck unconfirmed empty tool unsafe hidden path unknown changed far",
      ),
    ]),
  ],
  [
    "code",
    words(
      "ACCESS_DENIED INVALID_OUTPUT OUTPUT_LIMIT PROBE_FAILED TIMED_OUT CodexInvalidStructureError AUDIT_UNAVAILABLE CONNECTED DENIED Error TypeError AbortError TimeoutError invalid_structure unknown MINECRAFT_BRIDGE_REQUIRED MINECRAFT_BRIDGE_REJECTED MINECRAFT_RECONNECT_EXHAUSTED MINECRAFT_TRANSPORT_FENCE_FAILED " +
        "intent_world_unavailable intent_memory_unavailable intent_context_unavailable " +
        "execution_limits_failed execution_world_failed execution_memory_failed execution_maintenance_failed " +
        "execution_permission_failed execution_preparation_failed execution_action_failed execution_result_failed",
    ),
  ],
  [
    "action",
    words(
      "dig say move_to follow_owner look_at jump dig_block place_block craft_item smelt_item collect_dropped equip_item attack_hostile approach_food_fish attack_food_fish wait fish consume_item transfer_item sleep_in_bed wake_up till_soil plant_crop harvest_crop get_state find_blocks inspect_block",
    ),
  ],
  [
    "category",
    words("block_change movement inventory combat interaction crafting communication read_only"),
  ],
]);
const counters = words("toolCalls blockChanges horizontalTravel dangerousOperations");
const limits = words(
  "maxToolCalls maxBlockChanges maxHorizontalTravel maxDurationMs maxDangerousOperations",
);
const measures = words(
  "count attempt index retryCount schemaVersion counter limit used expectedActionCategoryCount modelWaitMs queuedMs toolMs elapsedMs batch targets maximum protectedCount mined gained pages truncatedPages pageCandidates supplemented checked ready approach hidden unsafe unknown path tool changed far empty probes blockedProbes unknownProbes probeLimit readLimit waterAdjacent lavaAdjacent deferred candidates nearBuild dryBlocked dryStartBlocked dryEndBlocked dryNoPath dryInvalidPath dryRecheckBlocked dryUnknown dryEmpty tooLong badStart badEnd siteRange ownerRange diagonalStep dropHeightMilli dropRadiusMilli settleLeft",
);
const flags = words("continuous deepOnly dig enabled healthProbe connected");
const dates = words("at timestamp enqueuedAt endedAt startedAt");
type Row = Record<string, unknown>;
function object(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function measure(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}
function scalar(key: string, value: unknown) {
  if (measures.has(key) || limits.has(key) || counters.has(key)) return measure(value);
  if (flags.has(key)) return typeof value === "boolean";
  if (typeof value !== "string") return false;
  if (dates.has(key))
    return (
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value))
    );
  return categories.get(key)?.has(value) === true;
}

const traceMetadata = words("event level at startedAt");
function traceScalar(allow: (key: string, value: unknown) => boolean) {
  return (key: string, value: unknown) =>
    traceMetadata.has(key) ? scalar(key, value) : allow(key, value);
}

export function diagnosticLog(value: string, audit: boolean) {
  const lines: string[] = [];
  const recentFailures: Row[] = [];
  const counts: Record<string, number> = {};
  const timing: Record<
    string,
    {
      turns: number;
      maxModelWaitMs: number;
      totalModelWaitMs: number;
      totalToolMs: number;
      totalQueuedMs: number;
    }
  > = {};
  const references = { worldIdHash: new Map<string, number>(), taskId: new Map<string, number>() };
  let redactions = 0,
    skipped = 0,
    truncated = false;
  let firstAt: string | undefined, lastAt: string | undefined;
  let latestScan: Row | undefined;
  const clean = (source: Row, accept = scalar) => {
    const result: Row = {};
    for (const [k, v] of Object.entries(source)) {
      if (accept(k, v)) result[k] = v;
      else redactions++;
    }
    return result;
  };
  for (const line of value.split(/\r?\n/u)) {
    if (!line) continue;
    if (line === '{"truncated":true}') {
      truncated = true;
      continue;
    }
    let source: unknown;
    try {
      source = JSON.parse(line);
    } catch {
      skipped++;
      redactions++;
      continue;
    }
    if (!object(source)) {
      skipped++;
      redactions++;
      continue;
    }
    const name = audit ? source.kind : source.event;
    if (typeof name !== "string" || !scalar(audit ? "kind" : "event", name)) {
      skipped++;
      redactions++;
      continue;
    }
    const { detail, limits: max, counters: used, ...plain } = source;
    if (name === "action_queue_item_changed" && scalar("action", plain.kind))
      plain.action = plain.kind;
    const allow = supportFieldFilter(name);
    const row = allow ? clean(source, traceScalar(allow)) : clean(plain);
    if (audit) {
      // IDs become archive-local references. They are useful for correlating
      // failures but cannot identify a save or a task in another export.
      for (const key of ["taskId", "worldIdHash"] as const) {
        const id = plain[key];
        if (typeof id !== "string" || !id || id.length > 128) continue;
        const refs = references[key];
        if (!refs.has(id)) refs.set(id, refs.size + 1);
        row[key === "taskId" ? "taskRef" : "worldRef"] = refs.get(id);
      }
      if (object(detail)) row.detail = clean(detail);
    } else if (!allow) {
      if (object(max)) row.limits = clean(max, (k, v) => limits.has(k) && measure(v));
      if (object(used)) row.counters = clean(used, (k, v) => counters.has(k) && measure(v));
    }
    const at = audit ? row.timestamp : row.at;
    if (typeof at === "string") {
      firstAt ??= at;
      lastAt = at;
    }
    counts[name] = (counts[name] ?? 0) + 1;
    if (name === "ore_scan") latestScan = row;
    if (name === "turn_timing" && measure(row.modelWaitMs)) {
      const provider = typeof row.provider === "string" ? row.provider : "unknown";
      const stat = (timing[provider] ??= {
        turns: 0,
        maxModelWaitMs: 0,
        totalModelWaitMs: 0,
        totalToolMs: 0,
        totalQueuedMs: 0,
      });
      stat.turns++;
      stat.maxModelWaitMs = Math.max(row.modelWaitMs, stat.maxModelWaitMs);
      stat.totalModelWaitMs += row.modelWaitMs;
      if (measure(row.toolMs)) stat.totalToolMs += row.toolMs;
      if (measure(row.queuedMs)) stat.totalQueuedMs += row.queuedMs;
    }
    const fields = audit && object(row.detail) ? row.detail : row;
    if (
      row.level === "error" ||
      name === "autonomous_outcome_rejected" ||
      (name === "connection_invalidated" && row.reason !== "owner_stop") ||
      /(_failed|_failure|_timeout|_denied|_halt|_exhausted)$/u.test(name) ||
      (name === "task_stopped" &&
        fields.reason !== "completed" &&
        fields.reason !== "owner_stop") ||
      (name !== "ore_decision" &&
        [
          "denied",
          "timeout",
          "failed",
          "unavailable",
          "lost",
          "unconfirmed",
          "send_failed",
          "confirmation_invalid",
        ].includes(String(fields.status))) ||
      (name === "ore_decision" &&
        (row.status === "changed" || row.status === "timeout" || row.status === "population")) ||
      (name === "game_session" &&
        ["disconnected", "death", "hostile_close"].includes(String(row.kind))) ||
      (name === "ore_selection" && row.targets === 0)
    ) {
      recentFailures.push({
        at,
        event: name,
        kind: row.kind,
        status: fields.status,
        reason: fields.reason,
        code: fields.code,
        action: fields.action,
        provider: row.provider,
        batch: row.batch,
      });
      if (recentFailures.length > 10) recentFailures.shift();
    }
    lines.push(JSON.stringify(row));
  }
  return {
    log: { value: lines.length ? lines.join("\n") + "\n" : "", redactions },
    summary: {
      records: lines.length,
      events: counts,
      firstAt,
      lastAt,
      skipped,
      truncated,
      latestScan,
    },
    timing,
    recentFailures,
  };
}
