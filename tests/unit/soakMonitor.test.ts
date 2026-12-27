import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/whitelily-soak-monitor.mjs");
const { runMonitor, parseOptions } = await import(pathToFileURL(script).href);
const args = [
  "--lan-port",
  "51270",
  "--samples",
  "8",
  "--interval-ms",
  "1000",
  "--output",
  "data/test.jsonl",
];

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const remove of cleanup.splice(0).reverse()) await remove();
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "wl-monitor-"));
  const data = join(root, "data");
  const file = join(data, "test.jsonl");
  cleanup.push(() => rmdir(root));
  return { root, data, file };
}
const worker = (pid: number, start: number, cpuSeconds: number, same = true) => ({
  listeners: [pid],
  clients: [same ? pid : 99999],
  startedAt: start,
  cpuSeconds,
  workingSetBytes: 1024 + pid,
  // Extra input should never be copied into a diagnostic.
  name: "private-window-title",
});

describe("whitelily soak monitor (simulated Windows counters)", () => {
  it("distinguishes link loss, observation failure, PID changes and PID reuse, with bounded metrics", async () => {
    const { root, data, file } = await fixture();
    const rows = [
      worker(1, 10, 0),
      worker(1, 10, 1),
      worker(1, 10, 2, false),
      { listeners: [], clients: [1] },
      new Error("private-probe-error"),
      worker(2, 12, 0),
      worker(2, 12, 1),
      worker(2, 13, 0),
    ];
    let clock = 0;
    const probe = vi.fn(async (port: number) => {
      if (port !== 51270) throw Error("Bad port");
      const row = rows.shift();
      if (row instanceof Error) throw row;
      return row;
    });
    const summary = await runMonitor(args, {
      projectRoot: root,
      probe,
      processors: 2,
      now: () => clock,
      wait: async (ms: number) => {
        clock += ms;
      },
    });
    cleanup.push(
      () => rmdir(data),
      () => unlink(file),
    );
    expect(summary).toMatchObject({
      kind: "summary",
      mcpPort: 32123,
      lanPort: 51270,
      requestedSamples: 8,
      samples: 8,
      connectedSamples: 5,
      disconnectedSamples: 2,
      disconnects: 1,
      restarts: 2,
      samplingFailures: 1,
      peakWorkingSetBytes: 1026,
      elapsedMs: 7000,
      complete: true,
    });
    const raw = await readFile(file, "utf8");
    expect(raw).not.toMatch(/private|99999/);
    const lines = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(9);
    expect(lines[0]).toMatchObject({
      status: "connected",
      samePid: true,
      pid: 1,
      cpuPercent: null,
    });
    expect(lines[1]).toMatchObject({ cpuPercent: 50, cpuSeconds: 1, workingSetBytes: 1025 });
    expect(lines[2]).toMatchObject({ status: "disconnected", samePid: false, pid: 1 });
    expect(lines[3]).toMatchObject({ status: "disconnected", samePid: null, pid: null });
    expect(lines[4]).toMatchObject({ status: "sample_failed" });
    expect(lines[5]).toMatchObject({ status: "connected", restarted: true, cpuPercent: null });
    expect(lines[7]).toMatchObject({ status: "connected", restarted: true, cpuPercent: null });
    expect(lines.at(-1)).toEqual(summary);
  });

  it("does not count bad counters, ambiguous ownership or timeouts as outages", async () => {
    const { root, data, file } = await fixture();
    const rows = [
      worker(2, 10, 1),
      { ...worker(1, 1, 0), listeners: [1, 2] },
      { ...worker(1, 1, 0), cpuSeconds: null },
      { ...worker(1, 1, 0), workingSetBytes: -100 },
      undefined,
      worker(2, 10, 2),
    ];
    let clock = 0;
    const summary = await runMonitor(args, {
      projectRoot: root,
      probe: async () => rows.shift(),
      now: () => clock,
      wait: async (ms: number) => {
        clock += ms;
      },
    });
    cleanup.push(
      () => rmdir(data),
      () => unlink(file),
    );
    expect(summary).toMatchObject({
      connectedSamples: 2,
      disconnectedSamples: 0,
      disconnects: 0,
      restarts: 0,
      samplingFailures: 6,
    });
  });

  it("stops at the elapsed-time cap when a machine sleeps during sampling", async () => {
    const { root, data, file } = await fixture();
    let clock = 0;
    const summary = await runMonitor(args, {
      projectRoot: root,
      probe: async () => worker(1, 2, 0),
      now: () => clock,
      wait: async () => {
        clock = 86_400_001;
      },
    });
    cleanup.push(
      () => rmdir(data),
      () => unlink(file),
    );
    expect(summary).toMatchObject({ samples: 1, complete: false });
  });

  it.each([
    [1, "0"],
    [1, "32123"],
    [1, "65536"],
    [1, "1;exit"],
    [3, "0"],
    [3, "86401"],
    [5, "999"],
    [5, "86400000"],
    [5, "NaN"],
    [7, "../out.jsonl"],
    [7, "data/../out.jsonl"],
    [7, "data/secret:alt.jsonl"],
    [7, "C:\\data\\out.jsonl"],
    [7, "data/CON.jsonl"],
    [7, "data/test.json"],
    [7, "data/nested/test.jsonl"],
  ] as const)("rejects invalid option at %s with value %s", (index, value) => {
    const bad = args.slice();
    bad[index] = value;
    expect(() => parseOptions(bad)).toThrow();
  });

  it("enforces exactly one of each option and accepts a capped full day", () => {
    expect(() => parseOptions([...args, "--samples", "2"])).toThrow();
    expect(() => parseOptions(args.slice(2))).toThrow();
    expect(
      parseOptions([
        "--lan-port=51270",
        "--samples=1440",
        "--interval-ms=60000",
        "--output=data\\day.jsonl",
      ]),
    ).toMatchObject({ samples: 1440, intervalMs: 60000, fileName: "day.jsonl" });
  });

  it("defaults to the desktop listener and validates each optional MCP port exactly once", () => {
    expect(parseOptions(args).mcpPort).toBe(32123);
    expect(parseOptions([...args, "--mcp-port", "1"]).mcpPort).toBe(1);
    expect(parseOptions([...args, "--mcp-port=65535"]).mcpPort).toBe(65535);
    for (const port of ["", "0", "01", "65536", "51270", "-1", "1.5", "2e3", "+2", "3;exit"]) {
      expect(() => parseOptions([...args, "--mcp-port=" + port])).toThrow();
    }
    expect(() => parseOptions([...args, "--mcp-port=45678", "--mcp-port", "45678"])).toThrow();
    expect(() => parseOptions([...args, "--mcp-port=45678", "--samples=8"])).toThrow();
    expect(() => parseOptions([...args.slice(2), "--mcp-port=45678"])).toThrow();
  });

  it("passes both ports as data and requires the matching listener PID on an isolated core", async () => {
    const { root, data, file } = await fixture();
    let clock = 0;
    const sequence = [worker(82, 10, 1), worker(82, 10, 2, false)];
    const probe = vi.fn(async () => sequence.shift());
    const isolated = args.slice();
    isolated[3] = "2";
    const result = await runMonitor([...isolated, "--mcp-port", "45678"], {
      projectRoot: root,
      probe,
      now: () => clock,
      wait: async (ms: number) => {
        clock += ms;
      },
    });
    cleanup.push(
      () => rmdir(data),
      () => unlink(file),
    );
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenCalledWith(51270, 15000, 45678);
    expect(result).toMatchObject({
      mcpPort: 45678,
      lanPort: 51270,
      connectedSamples: 1,
      disconnectedSamples: 1,
      disconnects: 1,
    });
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(JSON.parse(lines[1]!)).toMatchObject({ status: "disconnected", samePid: false });
    expect(JSON.parse(lines.at(-1)!)).toEqual(result);
  });

  it("refuses to overwrite a report before taking any observations", async () => {
    const { root, data, file } = await fixture();
    await mkdir(data);
    await writeFile(file, "existing");
    cleanup.push(
      () => rmdir(data),
      () => unlink(file),
    );
    const probe = vi.fn();
    await expect(runMonitor(args, { projectRoot: root, probe })).rejects.toThrow();
    expect(probe).not.toHaveBeenCalled();
    expect(await readFile(file, "utf8")).toBe("existing");
  });

  it("does not follow a redirected data directory", async () => {
    const { root, data } = await fixture();
    const target = join(root, "elsewhere");
    await mkdir(target);
    cleanup.push(() => rmdir(target));
    await symlink(target, data, process.platform === "win32" ? "junction" : "dir");
    cleanup.push(() => unlink(data));
    const probe = vi.fn();
    await expect(runMonitor(args, { projectRoot: root, probe })).rejects.toThrow();
    expect(probe).not.toHaveBeenCalled();
    await expect(lstat(join(target, "test.jsonl"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
