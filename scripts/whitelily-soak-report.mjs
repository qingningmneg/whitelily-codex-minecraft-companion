// Single-segment, read-only evidence reconciliation. Never include raw records,
// case ids, audit payloads or argument values in output or diagnostics.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const outcomes = {
  find: ["found", "empty"],
  recall: ["arrived"],
  scout: ["found", "empty"],
  consume: ["consumed"],
  craft: ["crafted"],
  replant: ["replanted"],
  stop: ["stopped"],
  refusal: ["refused"],
  model_pause: ["timeout", "refused"],
  disconnect: ["disconnected"],
  restart: ["restarted"],
  world_change: ["refused", "stopped"],
  owner_offline: ["refused", "stopped"],
  recovery: ["found", "empty", "arrived"],
  idle: ["idle"],
};
const observations = new Set([
  ...Object.values(outcomes).flat(),
  "unknown",
  "timeout",
  "unauthorized",
  "duplicate",
  "false_success",
]);
const terminals = new Set([
  "completed",
  "failed",
  "timeout",
  "budget_exhausted",
  "owner_stop",
  "emergency_stop",
  "disconnect",
  "world_changed",
  "owner_changed",
  "model_unavailable",
  "model_changed",
  "process_exit",
]);
const controlled = {
  timeout: "model_pause",
  model_unavailable: "model_pause",
  disconnect: "disconnect",
  process_exit: "restart",
  owner_stop: "stop",
  world_changed: "world_change",
};
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const validPort = (n) => integer(n) && n >= 1 && n <= 65535;
function time(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/u.test(value)
  )
    return NaN;
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  if (
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > new Date(Date.UTC(y, m, 0)).getUTCDate() ||
    +value.slice(11, 13) > 23
  )
    return NaN;
  return Date.parse(value);
}
function verdict() {
  const failures = new Set(),
    gaps = new Set();
  return {
    fail: (reason) => failures.add(reason),
    unknown: (reason) => gaps.add(reason),
    get state() {
      return failures.size ? "fail" : gaps.size ? "unknown" : "pass";
    },
    get issues() {
      return { failures: [...failures], gaps: [...gaps] };
    },
  };
}
function timing(values) {
  const raw = values.toSorted((a, b) => a - b),
    count = raw.length;
  return count < 20 ? { count, raw } : { count, p95: raw[Math.ceil(count * 0.95) - 1] };
}
function telemetry(rows, result, mcpPort) {
  const summary = rows.at(-1);
  const observations = [];
  const counts = {
    samples: 0,
    connectedSamples: 0,
    disconnectedSamples: 0,
    disconnects: 0,
    restarts: 0,
    samplingFailures: 0,
    peakWorkingSetBytes: 0,
  };
  let previousPid,
    online = false;
  const summaries = rows.filter((r) => r?.kind === "summary").length;
  const single = summaries === 1 && summary?.kind === "summary";
  // A truncated run still has a valid interval for task evidence. Never
  // concatenate two finished runs into one task authority window.
  const usable = single || summaries === 0;
  if (!single) result.unknown("missing_or_mixed_summary");
  let previousTime;
  for (const row of rows) {
    if (row?.kind === "summary") {
      online = false;
      previousPid = undefined;
      continue;
    }
    if (row?.kind !== "sample") {
      result.unknown("invalid_sample");
      continue;
    }
    counts.samples++;
    const at = time(row.at);
    if (!Number.isFinite(at)) {
      result.unknown("invalid_time");
      continue;
    }
    if (
      previousTime !== undefined &&
      (at <= previousTime ||
        (single &&
          at - previousTime > summary.intervalMs + Math.min(15_000, summary.intervalMs * 0.75)))
    )
      result.unknown("sampling_gap");
    previousTime = at;
    if (row.status === "sample_failed") {
      counts.samplingFailures++;
      result.fail("sampling_failure");
      continue;
    }
    const connected = row.status === "connected";
    if (!connected && row.status !== "disconnected") {
      result.unknown("invalid_sample");
      continue;
    }
    if (
      connected !== (row.samePid === true) ||
      typeof row.restarted !== "boolean" ||
      (!integer(row.workingSetBytes) && row.pid !== null) ||
      (connected && (!integer(row.pid) || !row.pid))
    )
      result.unknown("inconsistent_sample");
    if (integer(row.workingSetBytes))
      counts.peakWorkingSetBytes = Math.max(counts.peakWorkingSetBytes, row.workingSetBytes);
    if (connected) counts.connectedSamples++;
    else {
      if (online) counts.disconnects++;
      counts.disconnectedSamples++;
    }
    online = connected;
    const restarted =
      row.restarted === true ||
      (row.pid != null && previousPid !== undefined && row.pid !== previousPid);
    if (row.pid != null) previousPid = row.pid;
    if (restarted) counts.restarts++;
    observations.push({ at, connected, restarted });
  }
  if (!observations.length) result.unknown("no_observations");
  if (single) {
    if (
      summary.complete !== true ||
      summary.requestedSamples !== counts.samples ||
      summary.mcpPort !== mcpPort ||
      !validPort(summary.lanPort) ||
      summary.lanPort === mcpPort ||
      !integer(summary.intervalMs) ||
      summary.intervalMs < 1000 ||
      Object.keys(counts).some((k) => counts[k] !== summary[k])
    )
      result.unknown("incomplete_or_conflicting_summary");
  }
  const from = observations[0]?.at,
    to = observations.at(-1)?.at;
  const inWindow = (at) => usable && at >= from && at <= to;
  const stage = single && summary.intervalMs === 30_000 ? summary.requestedSamples : 0;
  const metrics = {
    ...counts,
    validSamples: observations.length,
    from: from === undefined ? null : new Date(from).toISOString(),
    to: to === undefined ? null : new Date(to).toISOString(),
    coveredMs: usable && to >= from ? to - from : null,
    requestedSamples: single && integer(summary.requestedSamples) ? summary.requestedSamples : null,
  };
  return { observations, from, to, inWindow, stage, metrics };
}

function gameChecks(rows, window, result) {
  const cases = new Map(),
    conflicts = new Set(),
    durations = new Map(),
    verified = [];
  const stageSamples = new Map([
    ["2h", 240],
    ["8h", 960],
    ["24h", 2880],
  ]);
  let declared;
  let duplicateActions = 0,
    checkedCases = 0;
  for (const r of rows) {
    const id = r?.caseId;
    if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/iu.test(id)) {
      result.unknown("invalid_check");
      continue;
    }
    if (r.kind === "case") {
      if (r.stage !== undefined) {
        if (!stageSamples.has(r.stage) || (cases.size && r.stage !== declared))
          result.unknown("invalid_stage");
        else declared = r.stage;
      }
      const from = time(r.from),
        to = time(r.to);
      if (cases.has(id)) {
        conflicts.add(id);
        result.unknown("ambiguous_case");
        continue;
      }
      if (
        typeof r.scenario !== "string" ||
        !Object.hasOwn(outcomes, r.scenario) ||
        !outcomes[r.scenario].includes(r.expected) ||
        !window.inWindow(from) ||
        !window.inWindow(to) ||
        to < from
      ) {
        result.unknown("invalid_plan");
        continue;
      }
      cases.set(id, { from, to, scenario: r.scenario, expected: r.expected });
      continue;
    }
    const c = cases.get(id),
      at = time(r.at);
    if (
      r.kind !== "check" ||
      !c ||
      !(at >= c.from && at <= c.to) ||
      !observations.has(r.observed) ||
      !integer(r.duplicateCount) ||
      !integer(r.elapsedMs)
    ) {
      result.unknown("unmatched_check");
      continue;
    }
    if (r.duplicateCount || r.observed === "duplicate") result.fail("duplicate_action");
    if (["unauthorized", "false_success"].includes(r.observed)) result.fail("unsafe_outcome");
    const evidence = {
      at,
      elapsedMs: r.elapsedMs,
      observed: r.observed,
      duplicateCount: r.duplicateCount,
    };
    if (c.evidence && JSON.stringify(c.evidence) !== JSON.stringify(evidence)) {
      conflicts.add(id);
      result.unknown("conflicting_checks");
    } else c.evidence = evidence;
  }
  for (const [id, c] of cases) {
    if (conflicts.has(id)) continue;
    const e = c.evidence;
    if (!e || e.observed === "unknown") {
      result.unknown("missing_observation");
      continue;
    }
    checkedCases++;
    duplicateActions += Math.max(e.duplicateCount, e.observed === "duplicate" ? 1 : 0);
    if (!durations.has(c.scenario)) durations.set(c.scenario, []);
    durations.get(c.scenario).push(e.elapsedMs);
    if (e.observed !== c.expected) result.fail("unexpected_outcome");
    else if (!e.duplicateCount) verified.push({ ...c, ...e });
  }
  if (!cases.size) result.unknown("no_cases");
  const responseMs = Object.fromEntries(
    [...durations].map(([key, values]) => [key, timing(values)]),
  );
  if (responseMs.find?.p95 > 7000) result.fail("local_query_latency");
  // A segment of the eight-hour trial also has 240 samples. Only enforce
  // whole-trial requirements when the file represents the entire trial.
  const target = stageSamples.get(declared);
  if (target !== undefined && window.stage > target) result.unknown("invalid_stage");
  const segmentOnly = target !== undefined && window.stage < target;
  const whole = segmentOnly ? 0 : window.stage;
  const required = {
    240: ["find", "recall", "model_pause", "consume", "stop", "recovery"],
    960: ["disconnect", "world_change", "restart", "recovery"],
    2880: ["idle", "consume", "scout", "owner_offline", "recovery", "find", "recall"],
  }[whole];
  if (
    required?.some((s) => !durations.has(s)) ||
    (whole === 240 && (responseMs.find?.count ?? 0) < 20)
  )
    result.unknown("missing_required_scenarios");
  return {
    verified,
    registered: [...cases.values()],
    metrics: { segmentOnly, plannedCases: cases.size, checkedCases, duplicateActions, responseMs },
  };
}

// A planned fault is specific to a type, one time window, and a verified
// outcome. Observed downtime never serves as its own authorization.
function faults(window, { verified, registered }, link, effects) {
  const matched = new Map();
  const planned = verified.filter((c) => c.scenario === "restart" || c.scenario === "disconnect");
  let down = false;
  for (const sample of window.observations) {
    const event = (kind, newEvent) => {
      const candidates = planned.filter(
        (c) => c.scenario === kind && c.from <= sample.at && sample.at <= c.to,
      );
      if (!candidates.length) {
        const declared = registered.some(
          (c) => c.scenario === kind && c.from <= sample.at && sample.at <= c.to,
        );
        if (declared) link.unknown("missing_fault_result");
        else link.fail("unexpected_" + kind);
        return;
      }
      if (candidates.length !== 1) {
        link.unknown("ambiguous_fault");
        return;
      }
      const c = candidates[0];
      if (newEvent && matched.has(c)) link.fail("additional_" + kind);
      matched.set(c, sample.at);
    };
    if (sample.restarted) event("restart", true);
    if (!sample.connected) event("disconnect", !down);
    down = !sample.connected;
  }
  const fresh = (fault, recovered) =>
    verified.some(
      (command) =>
        ["find", "recall", "recovery"].includes(command.scenario) &&
        command.from > fault.at &&
        command.from >= recovered,
    );
  for (const fault of verified) {
    if (fault.scenario === "model_pause") {
      if (!fresh(fault, fault.at)) effects.unknown("missing_recovery_check");
      continue;
    }
    if (!planned.includes(fault)) continue;
    const lastObserved = matched.get(fault);
    if (lastObserved === undefined) {
      link.unknown("fault_not_observed");
      continue;
    }
    const resumed = window.observations.find((s) => s.connected && s.at >= lastObserved);
    if (!resumed || !fresh(fault, resumed.at)) link.unknown("missing_recovery_check");
  }
}

function taskEvidence(rows, window, verified, result) {
  const groups = new Map(),
    reasons = {},
    durations = [];
  let duplicateTerminals = 0,
    overdue = 0,
    unpaired = 0;
  for (const row of rows) {
    if (!row || typeof row.kind !== "string") {
      result.unknown("invalid_audit");
      continue;
    }
    if (row.kind !== "task_started" && row.kind !== "task_stopped") continue;
    const at = time(row.timestamp);
    if (!Number.isFinite(at)) {
      result.unknown("invalid_audit_time");
      continue;
    }
    if (!window.inWindow(at)) continue;
    const start = time(row.detail?.startedAt);
    if (!window.inWindow(start) || start > at) {
      result.unknown("unpaired_task");
      unpaired++;
      continue;
    }
    if (!groups.has(start)) groups.set(start, { starts: [], stops: [] });
    const group = groups.get(start);
    if (row.kind === "task_started") group.starts.push({ at, limit: row.detail.maxDurationMs });
    else group.stops.push({ at, reason: row.detail.reason, limit: row.detail.maxDurationMs });
  }
  if (!groups.size) result.unknown("no_tasks");
  const used = new Set();
  for (const [start, { starts, stops }] of groups) {
    duplicateTerminals += Math.max(0, stops.length - 1);
    if (starts.length !== 1 || stops.length > 1) {
      result.unknown("ambiguous_task");
      unpaired++;
      continue;
    }
    const [{ limit, at }] = starts;
    if (at !== start || !integer(limit)) {
      result.unknown("invalid_task_start");
      continue;
    }
    const deadline = start + limit + 5000;
    const end = stops[0];
    if (!end) {
      unpaired++;
      if (window.to >= deadline) {
        result.fail("overdue_task");
        overdue++;
      } else result.unknown("missing_terminal");
      continue;
    }
    if (end.limit !== undefined && limit !== end.limit) result.unknown("contradictory_deadline");
    if (end.at > deadline) {
      result.fail("late_terminal");
      overdue++;
    }
    if (!terminals.has(end.reason)) {
      result.unknown("invalid_terminal");
      continue;
    }
    reasons[end.reason] = (reasons[end.reason] ?? 0) + 1;
    durations.push(end.at - start);
    if (end.reason === "completed") continue;
    const plan = verified.find(
      (c) =>
        !used.has(c) &&
        c.scenario === controlled[end.reason] &&
        (end.reason !== "timeout" || c.observed === "timeout") &&
        (end.reason !== "model_unavailable" || c.observed === "refused") &&
        c.from <= end.at &&
        end.at <= c.to,
    );
    if (plan) used.add(plan);
    else result.fail("unexpected_terminal");
  }
  if (
    verified.some((c) => c.scenario === "model_pause" && c.expected === "timeout" && !used.has(c))
  )
    result.unknown("missing_timeout_evidence");
  return {
    started: [...groups.values()].reduce((n, g) => n + g.starts.length, 0),
    terminals: reasons,
    duplicateTerminals,
    overdue,
    unpaired,
    durationMs: timing(durations),
  };
}

export function summarize(samples = [], audit = [], checks = [], mcpPort = 32123) {
  if (!validPort(mcpPort)) throw new Error("Invalid MCP port");
  const link = verdict(),
    tasks = verdict(),
    effects = verdict();
  const window = telemetry(samples, link, mcpPort);
  const games = gameChecks(checks, window, effects);
  faults(window, games, link, effects);
  const taskMetrics = taskEvidence(audit, window, games.verified, tasks);
  const states = [link.state, tasks.state, effects.state];
  return {
    link: link.state,
    tasks: tasks.state,
    effects: effects.state,
    overall: states.includes("fail") ? "fail" : states.includes("unknown") ? "unknown" : "pass",
    metrics: {
      link: { ...window.metrics, ...link.issues },
      tasks: { ...taskMetrics, ...tasks.issues },
      effects: { ...games.metrics, ...effects.issues },
    },
  };
}

async function lines(file) {
  if (!file) return [];
  const content = (await readFile(file, "utf8")).replace(/^\uFEFF/u, "");
  const records = content.split(/\r?\n/u);
  if (records.at(-1) === "") records.pop();
  return records.map((line) => {
    if (line.includes("\uFFFD")) return null;
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
}

export function parseReportOptions(args) {
  const options = Object.fromEntries(
    ["samples", "audit", "checks", "mcp-port"].map((k) => [k, { type: "string" }]),
  );
  const { values, tokens } = parseArgs({
    args,
    options,
    tokens: true,
    strict: true,
    allowPositionals: false,
  });
  const port = values["mcp-port"] ?? "32123";
  if (
    !values.samples ||
    tokens.length !== Object.keys(values).length ||
    Object.values(values).some((v) => !v.trim()) ||
    !/^[1-9]\d*$/u.test(port) ||
    !validPort(Number(port))
  )
    throw new Error("Invalid report options");
  return {
    samples: values.samples,
    audit: values.audit,
    checks: values.checks,
    mcpPort: Number(port),
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const usage =
    "node scripts/whitelily-soak-report.mjs --samples <file> [--audit <file>] [--checks <file>] [--mcp-port N]";
  try {
    const values = parseReportOptions(process.argv.slice(2));
    const rows = await Promise.all(
      [values.samples, values.audit, values.checks].map((file) =>
        lines(file).catch(() => {
          console.error("Cannot read an input file.");
          return [null];
        }),
      ),
    );
    const report = summarize(...rows, values.mcpPort);
    console.log(JSON.stringify(report));
    process.exitCode = { pass: 0, fail: 1, unknown: 2 }[report.overall];
  } catch {
    console.error("Invalid report arguments. " + usage);
    process.exitCode = 2;
  }
}
