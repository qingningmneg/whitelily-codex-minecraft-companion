// @vitest-environment node

import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SafeLogger } from "../../../src/logging/safeLogger.js";
import { createConnectionDiagnostics } from "./connectionDiagnostics.js";

const writeLine = vi.hoisted(() => vi.fn(async (_path: string, _data: string) => {}));
vi.mock("../../../src/logging/rotatingLogFile.js", () => ({
  RotatingLogFile: class {
    constructor(private readonly path: string) {}
    append(serialize: () => string) {
      return writeLine(this.path, serialize());
    }
  },
}));

function entries() {
  return writeLine.mock.calls.map(([path, data]) => {
    expect(path).toBe(join("logs", "companion.log"));
    const { at, ...fields } = JSON.parse(String(data));
    expect(new Date(at).toISOString()).toBe(at);
    return fields;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("desktop connection diagnostics", () => {
  it("distinguishes retry, failed probe, changed listener, and actual disconnect reasons", async () => {
    const diagnostics = createConnectionDiagnostics("logs");
    await diagnostics.lan("LAN_PROBE_RETRY", "PROBE_FAILED");
    await diagnostics.lan("LAN_PROBE_FAILED", "TIMED_OUT");
    await diagnostics.lan("LAN_LISTENER_CHANGED");
    await diagnostics.invalidated("lan_changed");
    await diagnostics.invalidated("minecraft_disconnect");
    await diagnostics.invalidated("runtime_failed");
    expect(entries()).toEqual([
      { level: "info", event: "lan_probe_retry", code: "PROBE_FAILED" },
      { level: "error", event: "lan_probe_failed", code: "TIMED_OUT" },
      { level: "info", event: "lan_listener_changed" },
      { level: "info", event: "connection_invalidated", reason: "lan_changed" },
      { level: "info", event: "connection_invalidated", reason: "minecraft_disconnect" },
      { level: "info", event: "connection_invalidated", reason: "runtime_failed" },
    ]);
  });

  it("only accepts literal event names, codes and reasons, without coercing objects", async () => {
    const diagnostics = createConnectionDiagnostics("logs");
    const toString = vi.fn(() => "runtime_failed");
    for (const value of ["__proto__", "constructor", "private_text", { toString }]) {
      await diagnostics.lan(value as never, "TIMED_OUT");
      await diagnostics.invalidated(value as never);
    }
    await diagnostics.lan("LAN_PROBE_FAILED", "denied --user Example 51321" as never);
    await diagnostics.lan("LAN_PROBE_RETRY", { message: "private", toString } as never);
    await diagnostics.lan("LAN_LISTENER_CHANGED", "ACCESS_DENIED");
    expect(toString).not.toHaveBeenCalled();
    expect(entries()).toEqual([
      { level: "error", event: "lan_probe_failed" },
      { level: "info", event: "lan_probe_retry" },
      { level: "info", event: "lan_listener_changed" },
    ]);
  });

  it("isolates synchronous and asynchronous log failures from subsequent events", async () => {
    const diagnostics = createConnectionDiagnostics("logs");
    vi.spyOn(SafeLogger.prototype, "info").mockImplementationOnce(() => {
      throw new Error("logging unavailable");
    });
    writeLine.mockRejectedValueOnce(new Error("disk full"));
    await diagnostics.invalidated("runtime_failed");
    await diagnostics.lan("LAN_PROBE_FAILED", "ACCESS_DENIED");
    await diagnostics.invalidated("owner_stop");
    expect(entries().at(-1)).toEqual({
      level: "info",
      event: "connection_invalidated",
      reason: "owner_stop",
    });
  });
});
