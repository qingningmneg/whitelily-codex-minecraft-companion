// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import type { FixedJavaListenerProbeResult, JavaListenerProbeRecord } from "./fixedWindowsProbe.js";
import { LanDetector, type ConfirmedConnectionProof } from "./lanDetector.js";

const listener: JavaListenerProbeRecord = {
  localAddress: "127.0.0.1",
  localPort: 51321,
  pid: 4234,
  processName: "java.exe",
  processStartedAt: 100,
  listenerCreatedAt: 102,
  version: "1.21.5",
};
const same = { records: [{ ...listener, version: null }], diagnostic: null };
const error = (code: NonNullable<FixedJavaListenerProbeResult["diagnostic"]>["code"]) => ({
  records: [],
  diagnostic: { code },
});

async function confirm(withFingerprint = true) {
  const { listenerCreatedAt: _, ...withoutTime } = listener;
  const probe = vi.fn(async () => ({
    records: [withFingerprint ? listener : withoutTime],
    diagnostic: null,
  }));
  const identityProbe = vi.fn<(timeoutMs: number) => Promise<FixedJavaListenerProbeResult>>();
  const diagnostic = vi.fn();
  const detector = new LanDetector({ probe, identityProbe, diagnostic });
  const [candidate] = await detector.detectLanCandidates();
  const accept = vi.fn(async (proof: ConfirmedConnectionProof) => ({
    status: "configured" as const,
    port: proof.port,
    confirmedAt: proof.issuedAt,
  }));
  await detector.confirmLanCandidate(candidate!.id, accept);
  return { detector, probe, identityProbe, diagnostic, proof: accept.mock.calls[0]![0] };
}

afterEach(() => vi.useRealTimers());
describe("confirmed LAN listener monitoring", () => {
  it("keeps launch metadata private to full discovery, confirmation, and redemption", async () => {
    const { detector, probe, identityProbe, proof } = await confirm();
    identityProbe.mockResolvedValue(same);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(identityProbe).not.toHaveBeenCalled();
    await expect(detector.validateConfirmedSession()).resolves.toBe(true);
    expect(identityProbe).toHaveBeenCalledOnce();
    expect(probe).toHaveBeenCalledTimes(2);
    await expect(detector.redeemConfirmedProof(proof)).resolves.toMatchObject({
      version: "1.21.5",
    });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(identityProbe).toHaveBeenCalledOnce();
  });

  it.each(["PROBE_FAILED", "TIMED_OUT"] as const)(
    "requires fresh evidence after an early %s",
    async (code) => {
      vi.useFakeTimers();
      const { detector, identityProbe, diagnostic, proof } = await confirm();
      identityProbe
        .mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 900));
          return error(code);
        })
        .mockResolvedValueOnce(same);
      const result = detector.validateConfirmedSession();
      await vi.advanceTimersByTimeAsync(900);
      expect(await result).toBe(true);
      expect(identityProbe).toHaveBeenCalledTimes(2);
      expect(identityProbe.mock.calls[1]![0]).toBeLessThanOrEqual(4100);
      expect(detector.isCurrentConfirmedProof(proof)).toBe(true);
      expect(diagnostic).toHaveBeenCalledWith("LAN_PROBE_RETRY", code);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([
    { records: [], diagnostic: null },
    { records: [{ ...listener, pid: listener.pid + 1 }], diagnostic: null },
    { records: [{ ...listener, listenerCreatedAt: 120 }], diagnostic: null },
    error("ACCESS_DENIED"),
    error("OUTPUT_LIMIT"),
    error("INVALID_OUTPUT"),
  ])(
    "immediately invalidates a changed listener or a non-transient probe error",
    async (failure) => {
      const { detector, identityProbe, proof } = await confirm();
      identityProbe.mockResolvedValueOnce(failure).mockResolvedValueOnce(same);
      expect(await detector.validateConfirmedSession()).toBe(false);
      expect(await detector.validateConfirmedSession()).toBe(false);
      expect(identityProbe).toHaveBeenCalledOnce();
      expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
    },
  );

  it("rejects a replacement on the retry even when it reuses the same Java process and port", async () => {
    const { detector, identityProbe, proof, diagnostic } = await confirm();
    identityProbe.mockResolvedValueOnce(error("PROBE_FAILED")).mockResolvedValueOnce({
      records: [{ ...listener, listenerCreatedAt: 103 }],
      diagnostic: null,
    });
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(identityProbe).toHaveBeenCalledTimes(2);
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
    expect(diagnostic).toHaveBeenLastCalledWith("LAN_LISTENER_CHANGED");
  });

  it("revokes the proof even if a diagnostic sink throws", async () => {
    const { detector, identityProbe, proof, diagnostic } = await confirm();
    diagnostic.mockImplementation(() => {
      throw Error("diagnostic failure");
    });
    identityProbe.mockResolvedValue(error("PROBE_FAILED"));
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
  });

  it("does not retry an ambiguous listener without a creation timestamp", async () => {
    const { detector, identityProbe } = await confirm(false);
    identityProbe.mockResolvedValueOnce(error("PROBE_FAILED"));
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(identityProbe).toHaveBeenCalledOnce();
  });

  it("revokes the proof if the retry cannot confirm the original listener", async () => {
    const { detector, identityProbe, proof, diagnostic } = await confirm();
    identityProbe
      .mockResolvedValueOnce(error("PROBE_FAILED"))
      .mockResolvedValueOnce(error("TIMED_OUT"))
      .mockResolvedValueOnce(same);
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
    expect(identityProbe).toHaveBeenCalledTimes(2);
    expect(diagnostic).toHaveBeenCalledWith("LAN_PROBE_FAILED", "TIMED_OUT");
  });

  it("never lets a delayed probe extend the five second budget or restore stale authority", async () => {
    vi.useFakeTimers();
    const { detector, identityProbe, proof } = await confirm();
    identityProbe.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 6000));
      return same;
    });
    const result = detector.validateConfirmedSession();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toBe(false);
    await vi.advanceTimersByTimeAsync(6000);
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not turn arbitrary exceptions into a new grant or include their text in diagnostics", async () => {
    const { detector, identityProbe, proof, diagnostic } = await confirm();
    identityProbe.mockRejectedValueOnce(new Error("secret-path"));
    expect(await detector.validateConfirmedSession()).toBe(false);
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
    expect(identityProbe).toHaveBeenCalledOnce();
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("secret-path");
  });

  it("does not accept a report after monitoring stops", async () => {
    const { detector, identityProbe, proof } = await confirm();
    identityProbe.mockImplementationOnce(async () => {
      detector.stop();
      return same;
    });
    await expect(detector.validateConfirmedSession()).rejects.toThrow("LAN_DETECTOR_STOPPED");
    expect(detector.isCurrentConfirmedProof(proof)).toBe(false);
  });
});
