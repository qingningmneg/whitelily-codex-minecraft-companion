import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it, expect } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/whitelily-soak-report.mjs");
const { summarize } = await import(pathToFileURL(script).href);
const epoch = Date.parse("2026-12-17T01:00:00.000Z");
const at = (seconds: number) => new Date(epoch + 1000 * seconds).toISOString();
function segment(n = 40) {
  const observations = Array.from({ length: n }, (_, i) => ({
    kind: "sample",
    at: at(i * 30),
    status: "connected",
    pid: 101,
    restarted: false,
    samePid: true,
    cpuSeconds: i,
    cpuPercent: i ? 0.1 : null,
    workingSetBytes: 512 + i,
  }));
  return {
    observations,
    summary: {
      kind: "summary",
      requestedSamples: n,
      samples: n,
      intervalMs: 30000,
      mcpPort: 32123,
      lanPort: 56789,
      connectedSamples: n,
      disconnectedSamples: 0,
      restarts: 0,
      samplingFailures: 0,
      disconnects: 0,
      peakWorkingSetBytes: 511 + n,
      elapsedMs: (n - 1) * 30000 + 100,
      complete: true,
    },
  };
}
function samples(n = 40) {
  const s = segment(n);
  return [...s.observations, s.summary];
}
function task(t: number, reason = "completed", duration = 5) {
  const detail = { startedAt: at(t), maxDurationMs: 60000, extra: "private-task" };
  return [
    { kind: "task_started", timestamp: at(t), detail },
    { kind: "task_stopped", timestamp: at(t + duration), detail: { ...detail, reason } },
  ];
}
const plan = (id: string, scenario = "find", expected = "found", t = 5) => ({
  kind: "case",
  caseId: id,
  scenario,
  expected,
  from: at(t),
  to: at(t + 20),
});
const check = (id: string, observed = "found", t = 8, elapsedMs = 500, duplicateCount = 0) => ({
  kind: "check",
  caseId: id,
  observed,
  at: at(t),
  elapsedMs,
  duplicateCount,
});
const valid = [plan("find"), check("find")];
describe("single segment soak report", () => {
  it("keeps a real timeout visible even with perfect connectivity and no game evidence", () => {
    const report = summarize(
      samples(),
      [...task(10, "timeout", 60), ...task(100, "timeout", 60), ...task(200, "timeout", 60)],
      [],
    );
    expect([report.link, report.tasks, report.effects, report.overall]).toEqual([
      "pass",
      "fail",
      "unknown",
      "fail",
    ]);
    expect(report.metrics.tasks.terminals.timeout).toBe(3);
    expect(report.metrics.link).toMatchObject({
      validSamples: 40,
      coveredMs: 1170000,
      peakWorkingSetBytes: 551,
    });
  });
  it("reports unknown for missing summaries, malformed lines, gaps, conflicting summaries and mixed ports", () => {
    const s = segment();
    for (const rows of [
      s.observations,
      [...s.observations, null, s.summary],
      [...s.observations.slice(1), s.summary],
      [...s.observations, { ...s.summary, samples: 99 }],
      [...samples(), ...s.observations, { ...s.summary, lanPort: 50000 }],
    ]) {
      expect(summarize(rows, task(1), valid).link).toBe("unknown");
    }
    expect(summarize(samples(), [], valid).tasks).toBe("unknown");
    expect(summarize(samples(), [...task(1), null], valid).tasks).toBe("unknown");
    expect(summarize(samples(), task(1), [...valid, null]).effects).toBe("unknown");
  });
  it("prioritizes confirmed sampling failures and unplanned link loss over incomplete evidence", () => {
    const s = segment();
    expect(
      summarize([...s.observations, { kind: "sample", status: "sample_failed", at: at(1200) }])
        .overall,
    ).toBe("fail");
    s.observations[3]!.status = "disconnected";
    s.observations[3]!.samePid = false;
    expect(summarize([...s.observations, s.summary], [], valid).link).toBe("fail");
  });
  it("does not suppress a confirmed timeout when the monitor stopped before its summary", () => {
    const r = summarize(segment().observations, task(10, "timeout", 60), []);
    expect([r.link, r.tasks, r.effects, r.overall]).toEqual(["unknown", "fail", "unknown", "fail"]);
    expect(r.metrics.link.coveredMs).toBe(1170000);
  });
  it("ties a planned model timeout to one audit event and a later fresh instruction", () => {
    const controlled = [plan("t", "model_pause", "timeout", 60), check("t", "timeout", 70)];
    const fresh = [plan("f", "recovery", "found", 90), check("f", "found", 95)];
    const audit = task(10, "timeout", 60);
    expect(summarize(samples(), audit, controlled).overall).toBe("unknown");
    expect(summarize(samples(), audit, [...controlled, ...fresh]).overall).toBe("pass");
    expect(
      summarize(samples(), [...audit, ...task(11, "timeout", 60)], [...controlled, ...fresh]).tasks,
    ).toBe("fail");
    expect(
      summarize(samples(), audit, [
        plan("t", "model_pause", "refused", 60),
        check("t", "refused", 70),
        ...fresh,
      ]).tasks,
    ).toBe("fail");
  });
  it("rejects malformed, late, or unsupported check data even alongside valid evidence", () => {
    for (const extra of [
      [check("a"), plan("a")],
      [{ ...plan("a"), from: "2026-12-17T01:00:00" }],
      [plan("b", "toString")],
      [plan("a"), check("a", "found", 8, -1)],
    ])
      expect(summarize(samples(), task(1), [...valid, ...extra]).effects).toBe("unknown");
  });
  it("requires a planned restart, its result, and a fresh successful command after recovery", () => {
    const s = segment();
    s.observations[1]!.restarted = true;
    s.summary.restarts = 1;
    const rows = [...s.observations, s.summary];
    const fault = [plan("r", "restart", "restarted", 20), check("r", "restarted", 31)];
    const fresh = [plan("f", "find", "found", 40), check("f", "found", 41)];
    expect(summarize(rows, task(100), valid).link).toBe("fail");
    expect(summarize(rows, task(100), fault).link).toBe("unknown");
    expect(summarize(rows, task(100), [...fault, ...fresh]).overall).toBe("pass");
    expect(summarize(rows, task(100), [...fault, ...valid]).link).toBe("unknown");
    expect(
      summarize(rows, task(100), [
        plan("r", "restart", "restarted", 100),
        check("r", "restarted", 101),
        ...fresh,
      ]).link,
    ).toBe("fail");
  });
  it("requires matching telemetry before accepting controlled disconnects", () => {
    const s = segment();
    Object.assign(s.observations[1]!, { status: "disconnected", samePid: false });
    Object.assign(s.summary, { connectedSamples: 39, disconnectedSamples: 1, disconnects: 1 });
    const c = [
      plan("d", "disconnect", "disconnected", 20),
      check("d", "disconnected", 30),
      plan("f", "find", "empty", 70),
      check("f", "empty", 71),
    ];
    expect(summarize([...s.observations, s.summary], task(1), c).overall).toBe("pass");
    expect(summarize(samples(), task(1), c).overall).toBe("unknown");
  });
  it("pairs starts within the segment and gives incomplete tasks the exact five-second grace period", () => {
    const state = (audit: unknown[]) => summarize(samples(), audit, valid).tasks;
    expect(state([task(1105)[0]])).toBe("fail");
    expect(state([task(1106)[0]])).toBe("unknown");
    expect(state(task(-3))).toBe("unknown");
    expect(state([...task(-100), ...task(4), ...task(1300)])).toBe("pass");
    expect(state([...task(2), ...task(2)])).toBe("unknown");
    const dup = summarize(samples(), [...task(2), task(2)[1]], valid);
    expect(dup.tasks).toBe("unknown");
    expect(dup.metrics.tasks.duplicateTerminals).toBe(1);
    expect(dup.metrics.effects.duplicateActions).toBe(0);
    expect(state(task(1, "completed", 66))).toBe("fail");
    expect(state(task(1, "failed"))).toBe("fail");
  });
  it("distinguishes duplicated evidence, opposing evidence, missing cases, and actual repeated actions", () => {
    const evaluate = (rows: unknown[]) => summarize(samples(), task(1), rows);
    expect(evaluate(valid).overall).toBe("pass");
    expect(evaluate([...valid, plan("unfinished")]).effects).toBe("unknown");
    expect(evaluate([...valid, check("find")]).metrics.effects.checkedCases).toBe(1);
    expect(evaluate([...valid, check("find", "empty")]).effects).toBe("unknown");
    expect(evaluate([plan("a"), check("a", "empty")]).effects).toBe("fail");
    expect(evaluate([plan("a"), check("a", "unknown")]).effects).toBe("unknown");
    expect(evaluate([plan("a"), check("a", "found", 50)]).effects).toBe("unknown");
    expect(evaluate([plan("a"), check("a", "found", 8, 300, 1), null]).overall).toBe("fail");
  });
  it("uses nearest-rank p95 only with twenty observations in a single scene", () => {
    const timed = (n: number, scale = 10) =>
      Array.from({ length: n }, (_, i) => [
        plan(String(i)),
        check(String(i), "found", 18, (n - i) * scale),
      ]).flat();
    const report = (rows: unknown[]) => summarize(samples(), task(0), rows);
    expect(report(timed(19)).metrics.effects.responseMs.find.raw).toHaveLength(19);
    expect(report(timed(20)).metrics.effects.responseMs.find).toEqual({ count: 20, p95: 190 });
    expect(report(timed(20, 500)).effects).toBe("fail");
    expect(report(timed(20)).overall).toBe("pass");
    expect(summarize(samples(240), task(0), valid).effects).toBe("unknown");
  });
  it("treats an announced outage with a missing check as unverified and never as an unplanned restart", () => {
    const s = segment();
    s.summary.restarts = 1;
    s.observations[1]!.restarted = true;
    const r = summarize([...s.observations, s.summary], task(25), [
      plan("r", "restart", "restarted", 20),
    ]);
    expect([r.link, r.effects, r.overall]).toEqual(["unknown", "unknown", "unknown"]);
  });
  it("contains malformed scenario values and counts explicit game duplicates exactly once", () => {
    const r = summarize(samples(), task(1), [
      { ...plan("a"), scenario: { toString: "PRIVATE" } },
      plan("b"),
      check("b", "duplicate"),
      check("b", "duplicate"),
    ]);
    expect(r.effects).toBe("fail");
    expect(r.metrics.effects.duplicateActions).toBe(1);
    expect(JSON.stringify(r)).not.toContain("PRIVATE");
  });
  it("distinguishes a 240-sample segment of an eight-hour trial from a complete two-hour trial", () => {
    const report = (stage: string) =>
      summarize(samples(240), task(0), [{ ...plan("f"), stage }, check("f")]);
    expect(report("8h").metrics.effects.segmentOnly).toBe(true);
    expect(report("8h").overall).toBe("pass");
    expect(report("2h").effects).toBe("unknown");
    expect(report("mistyped").effects).toBe("unknown");
    expect(
      summarize(samples(240), task(0), [
        { ...plan("f"), stage: "8h" },
        check("f"),
        { ...plan("g"), stage: "24h" },
        check("g"),
      ]).effects,
    ).toBe("unknown");
  });
  it("only trusts an isolated listener when its exact port is supplied independently", () => {
    const s = segment();
    const rows = [...s.observations, { ...s.summary, mcpPort: 45678 }];
    expect(summarize(rows, task(1), valid).link).toBe("unknown");
    expect(summarize(rows, task(1), valid, 45679).overall).toBe("unknown");
    expect(summarize(samples(), task(1), valid, 45678).overall).toBe("unknown");
    const result = summarize(rows, task(1), valid, 45678);
    expect(result.overall).toBe("pass");
    expect(JSON.stringify(result)).not.toMatch(/45678|56789/);
    const collision = [...s.observations, { ...s.summary, mcpPort: s.summary.lanPort }];
    expect(summarize(collision, task(1), valid, s.summary.lanPort).link).toBe("unknown");
    for (const bad of [0, -1, 65536, 1.5, NaN, Infinity, "45678", null])
      expect(() => summarize(rows, task(1), valid, bad)).toThrow();
  });

  it("accepts a single strict report CLI port without inferring the port from the summary", async () => {
    const { parseReportOptions } = await import(pathToFileURL(script).href);
    const args = ["--samples", "sample.jsonl", "--checks", "check.jsonl", "--audit", "audit.jsonl"];
    expect(parseReportOptions(args).mcpPort).toBe(32123);
    for (const n of [1, 45678, 65535]) {
      const options = parseReportOptions([...args, "--mcp-port", String(n)]);
      expect(options.mcpPort).toBe(n);
      const s = segment();
      expect(
        summarize(
          [...s.observations, { ...s.summary, mcpPort: n }],
          task(1),
          valid,
          options.mcpPort,
        ).overall,
      ).toBe("pass");
    }
    for (const port of ["", "0", "01", "65536", " 42", "-3", "1.0", "2e3", "1;exit"]) {
      expect(() => parseReportOptions([...args, "--mcp-port=" + port])).toThrow();
    }
    expect(() => parseReportOptions([...args, "--mcp-port=1", "--mcp-port", "2"])).toThrow();
    expect(() => parseReportOptions([...args, "--mcp-port=1", "--checks=other"])).toThrow();
  });

  it("never echoes unknown strings, player identifiers, ports, task ids or coordinates", () => {
    const r = summarize(samples(), task(1), [
      plan("PRIVATE"),
      check("PRIVATE"),
      plan("bad", "PRIVATE"),
      { message: "PRIVATE" },
    ]);
    expect(JSON.stringify(r)).not.toMatch(
      /PRIVATE|private-task|56789|caseId|startedAt|pid|2026-12-17T01:00:05/i,
    );
  });
  it("returns the documented CLI codes and sanitized diagnostics without changing inputs", async () => {
    const root = await mkdtemp(join(tmpdir(), "wl-soak-report-"));
    try {
      const save = async (name: string, rows: unknown[]) => {
        const path = join(root, name + ".jsonl");
        await writeFile(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
        return path;
      };
      const samplePath = await save("samples", samples());
      const read = () => readFile(samplePath, "utf8");
      const original = await read();
      const failed = await save("failed", task(5, "timeout", 60));
      const audit = await save("audit", task(5)),
        checks = await save("checks", valid);
      const run = (...args: string[]) =>
        spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
      expect(run("--samples", samplePath).status).toBe(2);
      expect(run("--samples", samplePath, "--audit", failed).status).toBe(1);
      const good = run("--samples", samplePath, "--audit", audit, "--checks", checks);
      expect(good.status).toBe(0);
      expect(JSON.parse(good.stdout).overall).toBe("pass");
      expect(good.stderr).toBe("");
      const bad = run("--samples", samplePath, "--samples", "PRIVATE");
      expect(bad.status).toBe(2);
      expect(bad.stderr).toMatch(/--samples/);
      expect(bad.stderr).not.toContain("PRIVATE");
      expect(await read()).toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
