// @vitest-environment node

import { execFile as nodeExecFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FIXED_JAVA_IDENTITY_PROBE_SCRIPT,
  FIXED_JAVA_LISTENER_PROBE_SCRIPT,
  resolveTrustedWindowsPowerShell,
  runFixedJavaIdentityProbe,
  runFixedJavaListenerProbe,
  type ExecFilePort,
} from "./fixedWindowsProbe.js";

const trusted = "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
const resolvePowerShellPath = async () => trusted;
const identity = {
  localAddress: "::",
  localPort: 42001,
  pid: 51,
  processName: "javaw.exe",
  processStartedAt: 1_600_000_000_000,
  listenerCreatedAt: 1_600_000_012_345,
  version: null,
};

afterEach(() => vi.useRealTimers());

describe("fixed Java identity probe", () => {
  it("executes only the narrow fixed query inside the trusted boundary", async () => {
    const execFile = vi.fn<ExecFilePort>((_file, _args, _options, callback) =>
      callback(null, JSON.stringify([identity]), ""),
    );
    const result = await runFixedJavaIdentityProbe(8000, { execFile, resolvePowerShellPath });
    expect(result).toEqual({ records: [identity], diagnostic: null });
    expect(execFile).toHaveBeenCalledOnce();
    const [file, args, options] = execFile.mock.calls[0]!;
    expect(file).toBe(trusted);
    expect(args).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      FIXED_JAVA_IDENTITY_PROBE_SCRIPT,
    ]);
    expect(options).toMatchObject({
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 1048576,
    });
    expect(options.timeout).toBeGreaterThan(0);
    expect(options.timeout).toBeLessThanOrEqual(5000);
    expect(args.at(-1)).not.toMatch(
      /CommandLine|Add-Type|metadataPath|Get-Content|Get-WhiteLilyMinecraftVersion/iu,
    );
  });

  it("includes trusted path resolution time in the process timeout", async () => {
    vi.useFakeTimers();
    const execFile = vi.fn<ExecFilePort>((_file, _args, _options, callback) =>
      callback(null, "[]", ""),
    );
    const pending = runFixedJavaIdentityProbe(2000, {
      execFile,
      resolvePowerShellPath: async () =>
        new Promise((resolve) => setTimeout(() => resolve(trusted), 750)),
    });
    await vi.advanceTimersByTimeAsync(750);
    expect(await pending).toEqual({ records: [], diagnostic: null });
    expect(execFile.mock.calls[0]![2].timeout).toBe(1250);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting for a stalled trusted path lookup and never starts a late probe", async () => {
    vi.useFakeTimers();
    const execFile = vi.fn<ExecFilePort>();
    let release!: (path: string) => void;
    const pending = runFixedJavaIdentityProbe(100, {
      execFile,
      resolvePowerShellPath: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual({ records: [], diagnostic: { code: "TIMED_OUT" } });
    release(trusted);
    await vi.advanceTimersByTimeAsync(10);
    expect(execFile).not.toHaveBeenCalled();
  });

  it("does not let a late successful callback extend the time budget", async () => {
    vi.useFakeTimers();
    const execFile: ExecFilePort = (_file, _args, _options, callback) =>
      setTimeout(() => callback(null, JSON.stringify([identity]), ""), 110);
    const pending = runFixedJavaIdentityProbe(100, { execFile, resolvePowerShellPath });
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toEqual({ records: [], diagnostic: { code: "TIMED_OUT" } });
    await vi.advanceTimersByTimeAsync(10);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, -1, 0.9, Infinity, NaN])(
    "never launches with an invalid or expired %d ms budget",
    async (timeout) => {
      const execFile = vi.fn<ExecFilePort>();
      expect(await runFixedJavaIdentityProbe(timeout, { execFile, resolvePowerShellPath })).toEqual(
        {
          records: [],
          diagnostic: { code: "TIMED_OUT" },
        },
      );
      expect(execFile).not.toHaveBeenCalled();
    },
  );

  it("does not start an untrusted executable", async () => {
    const execFile = vi.fn<ExecFilePort>();
    const result = await runFixedJavaIdentityProbe(500, {
      execFile,
      resolvePowerShellPath: async () => "not-trusted.exe",
    });
    expect(result).toEqual({ records: [], diagnostic: { code: "PROBE_FAILED" } });
    expect(execFile).not.toHaveBeenCalled();
  });

  it("keeps full version evidence exclusive to discovery and binding", async () => {
    const full = { ...identity, version: "1.21.5" };
    const execFile: ExecFilePort = (_file, _args, _options, callback) =>
      callback(null, JSON.stringify([full]), "");
    expect(await runFixedJavaIdentityProbe(1000, { execFile, resolvePowerShellPath })).toEqual({
      records: [],
      diagnostic: { code: "INVALID_OUTPUT" },
    });
    expect(await runFixedJavaListenerProbe({ execFile, resolvePowerShellPath })).toEqual({
      records: [full],
      diagnostic: null,
    });
  });

  it("rejects extra fields without exposing the response", async () => {
    const execFile: ExecFilePort = (_file, _args, _opts, callback) =>
      callback(null, JSON.stringify([{ ...identity, commandLine: "private" }]), "");
    expect(await runFixedJavaIdentityProbe(1000, { execFile, resolvePowerShellPath })).toEqual({
      records: [],
      diagnostic: { code: "INVALID_OUTPUT" },
    });
  });

  it.runIf(process.platform === "win32")(
    "runs both standalone scripts over the same synthetic process and listener",
    async () => {
      const powershell = await resolveTrustedWindowsPowerShell();
      if (!powershell) throw new Error("Trusted PowerShell is unavailable");
      const wrapper = String.raw`
function Get-NetTCPConnection {
  param([string]$State)
  [pscustomobject]@{LocalAddress='::'; LocalPort=42001; OwningProcess=51; CreationTime=[datetimeoffset]::FromUnixTimeMilliseconds(1600000012345).UtcDateTime}
}
function Get-CimInstance {
  param([string]$ClassName, [string]$Filter, [string[]]$Property, [string]$Namespace)
  if ($ClassName -eq 'MSFT_NetTCPConnection') {
    if ($Filter -ne 'State = 2') { throw 'not listening' }
    return Get-NetTCPConnection -State Listen
  }
  if ($ClassName -ne 'Win32_Process') { throw 'unexpected CIM query' }
  if ($Property -and ($Property -join ',') -ne 'ProcessId,Name,CreationDate') { throw 'unexpected process fields' }
  [pscustomobject]@{ProcessId=51;Name='javaw.exe';CreationDate=[datetimeoffset]::FromUnixTimeMilliseconds(1600000000000)}
}
`;
      for (const script of [FIXED_JAVA_IDENTITY_PROBE_SCRIPT, FIXED_JAVA_LISTENER_PROBE_SCRIPT]) {
        const { stdout } = await promisify(nodeExecFile)(
          powershell,
          [
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            wrapper + script,
          ],
          { encoding: "utf8", maxBuffer: 1048576, timeout: 5000, windowsHide: true },
        );
        expect(JSON.parse(stdout)).toEqual([identity]);
      }
    },
    15000,
  );
});
