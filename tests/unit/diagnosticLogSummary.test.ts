import { expect, it, vi } from "vitest";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SafeLogger } from "../../src/logging/safeLogger.js";

it("persists only aggregate pickup counts in the local event journal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wl-pickup-"));
  const location = join(dir, "events.jsonl");
  try {
    const writer = new SafeLogger(location);
    const writes: Promise<void>[] = [];
    const trace = supportTrace({
      info(name, fields) {
        const w = writer.info(name, fields);
        writes.push(w);
        return w;
      },
    });
    const fields = {
      pickupStage: "search",
      inFootprint: 0,
      witnessedInside: 0,
      witnessedOutside: 1,
    };
    trace("timber_pickup", { ...fields, id: 21, owner: "PRIVATE", x: 123 });
    expect(writes).toHaveLength(1);
    await Promise.all(writes);
    const journal = await readFile(location, "utf8");
    for (const text of [journal, diagnosticLog(journal, false).log.value]) {
      expect(text).not.toMatch(/PRIVATE|"x"|"owner"|"id"/u);
      expect(JSON.parse(text)).toMatchObject({ event: "timber_pickup", ...fields });
    }
  } finally {
    await unlink(location).catch(() => {});
    await rmdir(dir);
  }
});
import { createDiagnosticEntries } from "../../src/diagnostics/diagnosticManifest.js";
import { diagnosticLog } from "../../src/diagnostics/diagnosticLogSummary.js";
import { supportTrace } from "../../src/diagnostics/supportEvents.js";

it.each([
  { stage: "survey", targetIndex: 1, placed: 0 },
  { stage: "proposal", targetIndex: 2, placed: 0 },
  { stage: "approval", targetIndex: 3, placed: 0 },
  { stage: "arrival", targetIndex: 4, placed: 3 },
  { stage: "placement", targetIndex: 10, placed: 9 },
])("keeps only bounded camp obstruction fields at $stage", (fields) => {
  const event = "camp_obstruction";
  const input = { ...fields, owner: "PRIVATE", x: 123, status: "stopped", standing: 4 };
  const info = vi.fn();
  supportTrace({ info })(event, input);
  expect(info).toHaveBeenCalledWith(event, fields);

  const row = { event, level: "info", at: "2020-01-02T00:00:00.000Z" };
  const raw = JSON.stringify({ ...row, ...input, detail: { command: "PRIVATE" } });
  const result = diagnosticLog(raw, false);
  expect(JSON.parse(result.log.value)).toEqual({ ...row, ...fields });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it.each([
  { stage: "survey PRIVATE", targetIndex: 0, placed: -1 },
  { stage: "PLACEMENT", targetIndex: 11, placed: 10 },
  { stage: "probe", targetIndex: 1.5, placed: 0.5 },
  { stage: true, targetIndex: "1", placed: "0" },
])("drops invalid camp obstruction fields in both streams %#", (input) => {
  const event = "camp_obstruction";
  const info = vi.fn();
  supportTrace({ info })(event, input);
  expect(info).toHaveBeenCalledWith(event, {});
  const result = diagnosticLog(JSON.stringify({ event, ...input }), false);
  expect(JSON.parse(result.log.value)).toEqual({ event });
});

it("retains only bounded log pickup measurements in both streams", () => {
  const event = "timber_pickup";
  const fields = { pickupStage: "search", inFootprint: 0, witnessedInside: 0, witnessedOutside: 1 };
  const extra = { id: 21, owner: "PRIVATE", x: 45, logType: "PRIVATE", position: [1, 2, 3] };
  const info = vi.fn();
  supportTrace({ info })(event, { ...fields, id: 21, x: 45, owner: "PRIVATE" });
  expect(info).toHaveBeenCalledWith(event, fields);
  const row = { event, level: "info", at: "2020-01-02T00:00:00.000Z" };
  const result = diagnosticLog(JSON.stringify({ ...row, ...fields, ...extra }), false);
  expect(JSON.parse(result.log.value)).toEqual({ ...row, ...fields });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  const invalid = {
    pickupStage: "search PRIVATE",
    inFootprint: -1,
    witnessedInside: 7,
    witnessedOutside: 0.5,
  };
  supportTrace({ info })(event, invalid);
  expect(info).toHaveBeenLastCalledWith(event, {});
  const rejected = diagnosticLog(JSON.stringify({ ...row, ...invalid }), false);
  expect(JSON.parse(rejected.log.value)).toEqual(row);
});

it.each(["skip", "approach", "pads", "fallback"])("limits timber selection at %s", (treeStage) => {
  const fields = {
    treeStage,
    shortRoots: 0,
    nearRoots: 12,
    padRoots: 5,
    areaRank: 12,
    preferredRank: 0,
    submittedRank: 1,
    lightScore: treeStage === "skip" ? 0 : 56,
  };
  const extra = { owner: "PRIVATE_OWNER", path: 10, status: "failed", x: 45 };
  const info = vi.fn();
  supportTrace({ info })("timber_selection", { ...fields, ...extra });
  expect(info).toHaveBeenCalledWith("timber_selection", fields);

  const row = {
    event: "timber_selection",
    level: "info",
    at: "2020-01-01T00:00:00.000Z",
    ...fields,
  };
  const result = diagnosticLog(
    JSON.stringify({
      ...row,
      ...extra,
      positions: [45, 62, 78],
      detail: { owner: "PRIVATE_OWNER" },
      limits: { maxToolCalls: 123 },
      counters: { toolCalls: 4 },
    }),
    false,
  );
  expect(JSON.parse(result.log.value)).toEqual(row);
  expect(result.summary.events).toEqual({ timber_selection: 1 });
  expect(result.recentFailures).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it("rejects unknown tree stages, invalid measurements and timber fields on unrelated events", () => {
  const event = "timber_selection";
  const rows = [
    {
      event,
      treeStage: "pads\nPRIVATE_CHAT",
      shortRoots: -1,
      nearRoots: 13,
      padRoots: 0.5,
      areaRank: "1",
      preferredRank: true,
      submittedRank: 13,
      lightScore: 57,
    },
    { event, treeStage: "unknown", lightScore: -1 },
    { event, treeStage: ["skip"], lightScore: 1.5 },
    { event, treeStage: { token: "PRIVATE_TOKEN" }, lightScore: "56" },
    { event: "journey", treeStage: "pads", nearRoots: 3, lightScore: 1 },
  ];
  const result = diagnosticLog(rows.map((row) => JSON.stringify(row)).join("\n"), false);
  const exported = result.log.value
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(exported).toEqual([{ event }, { event }, { event }, { event }, { event: "journey" }]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it("keeps bounded camp comparisons in both the journal and the exported summary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wl-survey-"));
  const location = join(dir, "events.jsonl");
  try {
    const writer = new SafeLogger(location);
    const writes: Promise<void>[] = [];
    const trace = supportTrace({
      info(name, fields) {
        const w = writer.info(name, fields);
        writes.push(w);
        return w;
      },
    });
    const valid = {
      campResult: "selected",
      candidates: 8,
      probes: 3,
      pickRank: 3,
      pickShade: 98,
      pickLevelMask: 13,
      pickCrown: "unknown",
      altARank: 1,
      altADx: -20,
      altADy: -4,
      altADz: 0,
      altBRank: 2,
      altBFlank: 8,
      altBWingMask: 63,
    };
    const invalid = {
      x: 1,
      pickDx: 2,
      pickDistanceMilli: 19001,
      altCRank: 4,
      altACrown: "PRIVATE",
      altAShade: -1,
      altBDz: 21,
      altBDy: 5,
      altBExits: 2.5,
      altABankMask: 8,
    };
    trace("camp_survey", { ...valid, ...invalid });
    await Promise.all(writes);
    const journal = await readFile(location, "utf8");
    const edited = JSON.stringify({ ...JSON.parse(journal), ...invalid });
    for (const text of [journal, diagnosticLog(edited, false).log.value]) {
      const row = JSON.parse(text);
      expect(row).toMatchObject({ event: "camp_survey", ...valid });
      for (const key of Object.keys(invalid)) expect(row).not.toHaveProperty(key);
    }
  } finally {
    await unlink(location).catch(() => {});
    await rmdir(dir);
  }
});

it("exports only known camp survey categories and aggregate rejection counts", () => {
  const event = {
    event: "camp_survey",
    level: "info",
    campWindow: "late",
    campResult: "no_site_by_sunset",
    candidates: 4,
    probes: 3,
    dryBlocked: 2,
    dryNoPath: 1,
    dryRecheckBlocked: 1,
    tooLong: 1,
    nearBuild: 1,
  };
  const result = diagnosticLog(
    [
      { ...event, owner: "PRIVATE_OWNER", positions: [14, 22, 28], route: "PRIVATE_PATH" },
      { ...event, campResult: "PRIVATE_TEXT", dryEmpty: "PRIVATE_CHAT", probes: -1 },
    ]
      .map((row) => JSON.stringify(row))
      .join("\n"),
    false,
  );
  const [first, second] = result.log.value
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(first).toMatchObject(event);
  expect(second).not.toHaveProperty("campResult");
  expect(second).not.toHaveProperty("probes");
  expect(result.log.value).not.toMatch(/PRIVATE|positions/u);
});

function exportFailures(event: string, codes: readonly unknown[]) {
  const entries = createDiagnosticEntries({
    appVersion: "test",
    osSummary: {},
    dependencyVersions: {},
    compatibilityManifest: {},
    configSchemaSummary: {},
    auditLog: "",
    appLog: codes
      .map((code) =>
        JSON.stringify({
          event,
          level: "error",
          code,
          error: "PRIVATE_EXCEPTION",
          stack: "fixtures/saves/PrivateOwner/World",
          message: "private chat",
          detail: { token: "sk-private", owner: "PrivateOwner" },
        }),
      )
      .join("\n"),
  });
  const content = (name: string) =>
    entries.find((entry) => entry.logicalName === name)!.content.toString("utf8");
  const app = content("app-log.jsonl");
  const summary = content("issue-summary.json");
  expect(app + summary).not.toMatch(/PRIVATE|PrivateOwner|private chat|sk-private|Users|saves/u);
  return {
    rows: app
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
    failures: JSON.parse(summary).recentFailures,
  };
}

it.each([
  {
    event: "companion_turn_failed",
    codes: ["intent_world_unavailable", "intent_memory_unavailable", "intent_context_unavailable"],
  },
  {
    event: "companion_task_turn_failed",
    codes: [
      "execution_limits_failed",
      "execution_world_failed",
      "execution_memory_failed",
      "execution_maintenance_failed",
      "execution_permission_failed",
      "execution_preparation_failed",
      "execution_action_failed",
      "execution_result_failed",
    ],
  },
])("exports only the known $event codes in the log and issue summary", ({ event, codes }) => {
  const { rows, failures } = exportFailures(event, codes);
  expect(rows).toEqual(codes.map((code) => ({ event, level: "error", code })));
  expect(failures).toEqual(codes.map((code) => ({ event, code })));
});

it("rejects unlisted codes, including forged stage names and decorated valid values", () => {
  const event = "companion_task_turn_failed";
  const codes = [
    "execution_unknown_failed",
    "execution_PrivateOwner_failed",
    "intent_world_unavailable\nsk-private",
    "execution_memory_failed fixtures/saves/PrivateOwner",
    "execution_action_failed ",
    ["execution_world_failed"],
    { code: "execution_limits_failed", token: "sk-private" },
  ];
  const { rows, failures } = exportFailures(event, codes);
  expect(rows).toEqual(codes.map(() => ({ event, level: "error" })));
  expect(failures).toEqual(codes.map(() => ({ event })));
});

it("retains only the approved measurements for a pickup stop", () => {
  const sample = {
    event: "camp_pickup",
    level: "info",
    dropState: "out_of_range",
    count: 1,
    dropHeightMilli: 0,
    dropRadiusMilli: 2100,
    settleLeft: 0,
  };
  const r = diagnosticLog(
    [
      { ...sample, id: 32, position: [4, 67, -3], owner: "PRIVATE_OWNER" },
      {
        ...sample,
        dropState: "PRIVATE_STATE",
        dropHeightMilli: -2,
        dropRadiusMilli: "PRIVATE_RADIUS",
        settleLeft: -1,
      },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n"),
    false,
  );
  const [a, b] = r.log.value
    .trim()
    .split("\n")
    .map((e) => JSON.parse(e));
  expect(a).toMatchObject(sample);
  expect(a).not.toHaveProperty("id");
  expect(a).not.toHaveProperty("position");
  for (const field of ["dropHeightMilli", "dropRadiusMilli", "settleLeft", "dropState"])
    expect(b).not.toHaveProperty(field);
  expect(r.log.value).not.toContain("PRIVATE");
});

it("allows only bounded anonymous camp watch fields at collection and export", () => {
  const fields = {
    watchPhase: "halt",
    ownerBand: "inner",
    botBand: "near",
    campBand: "far",
    motion: "closing",
    standing: 10,
  };
  const extra = {
    entityId: 31,
    kind: "creeper",
    x: 8,
    owner: "PRIVATE_PLAYER",
    count: 1,
    action: "dig_block",
    status: "failed",
  };
  const info = vi.fn();
  const event = "camp_watch";
  supportTrace({ info })(event, { ...fields, ...extra });
  expect(info).toHaveBeenCalledWith(event, fields);
  const row = { event, level: "info", at: "2020-01-01T00:00:00.000Z" };
  const junk = {
    watchPhase: "PRIVATE_TEXT",
    botBand: "22",
    ownerBand: "near",
    campBand: 4,
    motion: "alert",
    standing: 11,
  };
  supportTrace({ info })(event, junk);
  expect(info).toHaveBeenLastCalledWith(event, {});
  const lines = [fields, junk, { standing: 2.5 }, { standing: -1 }].map((value) =>
    JSON.stringify({
      ...row,
      ...extra,
      ...value,
      limits: { maxToolCalls: 110 },
      counters: { toolCalls: 1 },
    }),
  );
  const log = diagnosticLog(lines.join("\n"), false);
  expect(
    log.log.value
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s)),
  ).toEqual([{ ...row, ...fields }, row, row, row]);
  expect(log.summary.events).toEqual({ camp_watch: 4 });
});

it("keeps only bounded timber approach measurements on write and export", () => {
  const info = vi.fn();
  const event = "timber_approach";
  const row = { event, level: "info", at: "2020-01-01T00:00:00.000Z" };
  const fields = {
    routeLegs: 10,
    movedLegs: 0,
    reserveCalls: 83,
    usedCalls: 26,
    callLimit: 128,
    routeTravel: 256,
    travelLeft: 1024,
    prefixChecked: 1,
  };
  const bad = {
    routeLegs: 129,
    movedLegs: -1,
    reserveCalls: 84,
    usedCalls: 0.5,
    callLimit: "128",
    routeTravel: 257,
    travelLeft: 1025,
    prefixChecked: 2,
  };
  const extra = { x: 4, taskId: "PRIVATE", status: "completed", count: 5, owner: "PRIVATE" };
  const lines = [fields, bad].map((data) => {
    supportTrace({ info })(event, { ...data, ...extra });
    return JSON.stringify({ ...row, ...data, ...extra, counters: { toolCalls: 12 } });
  });
  expect(info.mock.calls).toEqual([
    [event, fields],
    [event, {}],
  ]);
  const log = diagnosticLog(lines.join("\n"), false);
  expect(
    log.log.value
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toEqual([{ ...row, ...fields }, row]);
});

it("accepts only bounded counts and times for construction, on write and export", () => {
  const info = vi.fn();
  const event = "house_timing";
  const row = { event, level: "info", at: "2020-01-01T00:00:00.000Z" };
  const fields = {
    placements: 128,
    immediate: 0,
    slotHints: 76,
    slotTimers: 34,
    standChecks: 1,
    slotWaitMs: 654,
    standWaitMs: 61,
  };
  const extra = { owner: "PRIVATE", status: "completed", x: 34, count: 8, action: "place_block" };
  const bad = {
    placements: 129,
    immediate: -1,
    slotHints: 3073,
    slotTimers: 1.5,
    standChecks: 1921,
    slotWaitMs: 600001,
    standWaitMs: "0",
  };
  supportTrace({ info })(event, { ...fields, ...extra });
  expect(info).toHaveBeenCalledWith(event, fields);
  supportTrace({ info })(event, { ...bad, ...extra });
  expect(info).toHaveBeenLastCalledWith(event, {});
  const lines = [fields, bad].map((data) =>
    JSON.stringify({ ...row, ...extra, ...data, counters: { toolCalls: 24 } }),
  );
  const log = diagnosticLog(lines.join("\n"), false);
  expect(
    log.log.value
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x)),
  ).toEqual([{ ...row, ...fields }, row]);
  expect(log.summary.events).toEqual({ house_timing: 2 });
});

it("limits upper retrieval details to route indices and fixed pickup categories in both logs", () => {
  const info = vi.fn();
  const trace = supportTrace({ info });
  const event = "camp_pickup";
  const meta = { event, level: "info" };
  const geometry = {
    feetDxMilli: 0,
    feetDzMilli: 4000,
    pickupXInside: true,
    pickupZInside: false,
    dropSameCellXZ: false,
  };
  const unrelated = { event: "task_started", level: "info" };
  const other = diagnosticLog(JSON.stringify({ ...unrelated, ...geometry }), false);
  expect(JSON.parse(other.log.value)).toEqual(unrelated);
  const extra = {
    feetX: 12,
    feetZ: -15,
    dropPosition: "PRIVATE",
    entityId: 34,
    id: 33,
    x: 3.25,
    player: "PRIVATE",
    action: "move_to",
    count: 1234,
    retryCount: 3,
  };
  for (const [fields, expected] of [
    [
      { status: "stopped", reason: "player", index: 0 },
      { status: "stopped", reason: "player", index: 0 },
    ],
    [geometry, geometry],
    [{ feetDxMilli: -1, feetDzMilli: 4001 }, {}],
    [
      {
        feetDxMilli: 1.5,
        feetDzMilli: "PRIVATE",
        pickupXInside: 1,
        pickupZInside: "true",
        dropSameCellXZ: "PRIVATE",
      },
      {},
    ],
    [
      { reason: "hostile", index: 5 },
      { reason: "hostile", index: 5 },
    ],
    [{ reason: "column", index: 6 }, { reason: "column" }],
    [{ reason: "missing_entities", index: -1 }, { reason: "missing_entities" }],
    [
      { reason: "blocked", count: 1, settleLeft: 4 },
      { reason: "blocked", count: 1, settleLeft: 4 },
    ],
    [
      {
        reason: "PRIVATE",
        status: "failed",
        index: 1.5,
        settleLeft: 5,
        dropHeightMilli: 999999999,
      },
      {},
    ],
  ] as const) {
    const raw = { ...extra, ...fields };
    trace(event, raw);
    expect(info).toHaveBeenLastCalledWith(event, expected);
    const result = diagnosticLog(JSON.stringify({ ...meta, ...raw }), false);
    expect(JSON.parse(result.log.value)).toEqual({ ...meta, ...expected });
  }
  expect(
    diagnosticLog(JSON.stringify({ event: "game_session", reason: "hostile" }), false).log.value,
  ).not.toContain("hostile");
});
