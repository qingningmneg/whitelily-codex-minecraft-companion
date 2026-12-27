// Read-only Windows sampling. Each JSONL sample is flushed to the output before
// the next probe, so an interrupted run still has its completed observations.
import { execFile } from "node:child_process";
import { lstat, mkdir, open, realpath } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const dayMs = 86_400_000;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const usage =
  "node scripts/whitelily-soak-monitor.mjs --lan-port 51270 [--mcp-port N] --samples 12 --interval-ms 5000 --output data/soak.jsonl";
const execute = promisify(execFile);

function integer(text, min, max) {
  if (
    typeof text !== "string" ||
    !/^[1-9]\d*$/u.test(text) ||
    Number(text) < min ||
    Number(text) > max
  )
    throw new Error("Invalid argument");
  return Number(text);
}

export function parseOptions(args) {
  const options = Object.fromEntries(
    ["lan-port", "mcp-port", "samples", "interval-ms", "output"].map((name) => [
      name,
      { type: "string" },
    ]),
  );
  const { values, tokens } = parseArgs({
    args,
    options,
    tokens: true,
    strict: true,
    allowPositionals: false,
  });
  if (tokens.length !== Object.keys(values).length) throw new Error("Duplicate option");
  const lanPort = integer(values["lan-port"], 1, 65535);
  const mcpPort = integer(values["mcp-port"] ?? "32123", 1, 65535);
  const samples = integer(values.samples, 1, 86_400);
  const intervalMs = integer(values["interval-ms"], 1000, dayMs);
  if (lanPort === mcpPort || samples * intervalMs > dayMs)
    throw new Error("Invalid port or duration");
  const match = /^data[\\/]([a-z0-9][a-z0-9_-]{0,95})\.jsonl$/iu.exec(values.output);
  if (!match || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(match[1]))
    throw new Error("Expected data/name.jsonl");
  return { lanPort, mcpPort, samples, intervalMs, fileName: match[1] + ".jsonl" };
}

async function createReport(projectRoot, fileName) {
  const data = join(await realpath(projectRoot), "data");
  try {
    await mkdir(data);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const before = await lstat(data, { bigint: true });
  if (!before.isDirectory() || before.isSymbolicLink() || (await realpath(data)) !== data)
    throw new Error("Unsafe output directory");
  const path = join(data, fileName);
  const file = await open(path, "wx", 0o600);
  try {
    const after = await lstat(data, { bigint: true });
    const info = await file.stat({ bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      !info.isFile() ||
      info.nlink !== 1n ||
      (await realpath(path)) !== path
    )
      throw new Error("Output changed");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

// Filter locally. No process names, arguments, windows, packets or chat leave
// PowerShell. The fixed script receives both validated ports as data.
const probeScript = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  "$port = [int]$env:WHITELILY_SOAK_LAN_PORT",
  "$mcpPort = [int]$env:WHITELILY_SOAK_MCP_PORT",
  "$tcp = @(Get-NetTCPConnection | Where-Object { $_.LocalAddress -eq '127.0.0.1' })",
  "$listeners = @($tcp | Where-Object { $_.State -eq 'Listen' -and $_.LocalPort -eq $mcpPort } | Select-Object -ExpandProperty OwningProcess -Unique)",
  "$clients = @($tcp | Where-Object { $_.State -eq 'Established' -and $_.RemoteAddress -eq '127.0.0.1' -and $_.RemotePort -eq $port } | Select-Object -ExpandProperty OwningProcess -Unique)",
  "$result = @{ listeners = $listeners; clients = $clients }",
  "if ($listeners.Count -eq 1) {",
  "  $worker = Get-Process -Id $listeners[0]",
  "  $result.startedAt = ([DateTimeOffset]$worker.StartTime).ToUnixTimeMilliseconds()",
  "  $result.cpuSeconds = $worker.TotalProcessorTime.TotalSeconds",
  "  $result.workingSetBytes = $worker.WorkingSet64",
  "}",
  "ConvertTo-Json -InputObject $result -Compress",
].join("\n");

async function readWindows(lanPort, timeout, mcpPort) {
  const { stdout } = await execute(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", probeScript],
    {
      windowsHide: true,
      timeout,
      maxBuffer: 16_384,
      encoding: "utf8",
      env: {
        ...process.env,
        WHITELILY_SOAK_LAN_PORT: String(lanPort),
        WHITELILY_SOAK_MCP_PORT: String(mcpPort),
      },
    },
  );
  return JSON.parse(stdout);
}

function sample(raw) {
  const pidList = (values) =>
    Array.isArray(values) && values.every((value) => Number.isSafeInteger(value) && value > 0);
  if (!pidList(raw.listeners) || !pidList(raw.clients) || raw.listeners.length > 1)
    throw new Error("Ambiguous probe");
  if (raw.listeners.length === 0) return null;
  const { startedAt, cpuSeconds, workingSetBytes } = raw;
  if (
    !Number.isSafeInteger(startedAt) ||
    startedAt < 1 ||
    !Number.isFinite(cpuSeconds) ||
    cpuSeconds < 0 ||
    !Number.isSafeInteger(workingSetBytes) ||
    workingSetBytes < 0
  )
    throw new Error("Missing counters");
  const pid = raw.listeners[0];
  return { pid, startedAt, cpuSeconds, workingSetBytes, samePid: raw.clients.includes(pid) };
}

export async function runMonitor(
  args,
  {
    projectRoot = root,
    probe = readWindows,
    now = () => performance.now(),
    wait = sleep,
    processors = availableParallelism(),
  } = {},
) {
  const { lanPort, mcpPort, samples, intervalMs, fileName } = parseOptions(args);
  if (probe === readWindows && process.platform !== "win32") throw new Error("Windows required");
  const file = await createReport(projectRoot, fileName);
  const start = now();
  const summary = {
    kind: "summary",
    mcpPort,
    lanPort,
    requestedSamples: samples,
    intervalMs,
    samples: 0,
    connectedSamples: 0,
    disconnectedSamples: 0,
    disconnects: 0,
    restarts: 0,
    samplingFailures: 0,
    peakWorkingSetBytes: 0,
  };
  const write = (row) => file.writeFile(JSON.stringify(row) + "\n", "utf8");
  let previousWorker;
  let previouslyConnected = false;
  let next = start;
  try {
    for (let index = 0; index < samples; index++) {
      const delay = Math.min(next, start + dayMs) - now();
      if (delay > 0) await wait(Math.ceil(delay));
      const tick = now();
      const remaining = Math.floor(start + dayMs - tick);
      if (remaining < 1) break;
      next = tick + intervalMs;
      let current;
      try {
        current = sample(await probe(lanPort, Math.min(remaining, 15_000), mcpPort));
      } catch {
        // A failed observation says nothing about link or process continuity.
        summary.samplingFailures++;
        summary.samples++;
        await write({ kind: "sample", at: new Date().toISOString(), status: "sample_failed" });
        continue;
      }
      const time = now();
      const connected = current?.samePid === true;
      const restarted = Boolean(
        current &&
        previousWorker &&
        (current.pid !== previousWorker.pid || current.startedAt !== previousWorker.startedAt),
      );
      if (restarted) summary.restarts++;
      if (!connected && previouslyConnected) summary.disconnects++;
      previouslyConnected = connected;
      if (connected) summary.connectedSamples++;
      else summary.disconnectedSamples++;
      summary.samples++;
      let cpuPercent = null;
      if (current) {
        // Report process CPU as a percentage of total available logical CPUs.
        if (
          previousWorker &&
          !restarted &&
          time > previousWorker.time &&
          current.cpuSeconds >= previousWorker.cpuSeconds
        ) {
          cpuPercent = Math.min(
            100,
            Number(
              (
                ((current.cpuSeconds - previousWorker.cpuSeconds) * 100_000) /
                ((time - previousWorker.time) * processors)
              ).toFixed(2),
            ),
          );
        }
        previousWorker = { ...current, time };
        summary.peakWorkingSetBytes = Math.max(
          summary.peakWorkingSetBytes,
          current.workingSetBytes,
        );
      }
      await write({
        kind: "sample",
        at: new Date().toISOString(),
        status: connected ? "connected" : "disconnected",
        pid: current?.pid ?? null,
        samePid: current?.samePid ?? null,
        restarted,
        cpuSeconds: current?.cpuSeconds ?? null,
        cpuPercent,
        workingSetBytes: current?.workingSetBytes ?? null,
      });
    }
    const result = {
      ...summary,
      elapsedMs: Math.round(now() - start),
      complete: summary.samples === samples,
    };
    await write(result);
    return result;
  } finally {
    await file.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length === 3 && process.argv[2] === "--help") console.log(usage);
  else {
    try {
      const summary = await runMonitor(process.argv.slice(2));
      console.log(JSON.stringify(summary));
      if (!summary.complete || summary.samplingFailures > 0) process.exitCode = 2;
    } catch {
      console.error("Cannot run monitor. Check options and choose a new output file.\n" + usage);
      process.exitCode = 1;
    }
  }
}
