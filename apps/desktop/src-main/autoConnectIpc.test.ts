// @vitest-environment node
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createWhiteLilyApi, type WhiteLilyInvokeChannel } from "../src/desktopApi.js";
import { AutoConnectPreferences } from "./autoConnectPreferences.js";
import { registerIpcHandlers, type IpcSupervisor } from "./ipcRegistry.js";
import { ExternalUrlPolicy } from "./externalUrlPolicy.js";

describe("automatic connection preference IPC", () => {
  it("rejects a review-required response that would still enable standard automatic connection", async () => {
    const api = createWhiteLilyApi({
      invoke: async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "standard",
        requiresSafetyReview: true,
      }),
      subscribe: () => () => undefined,
    });
    await expect(api.readAutoConnectPreference!()).rejects.toThrow();
  });
  it("roundtrips only validated preferences through preload and real persistent storage", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-ipc-"));
    const preferences = new AutoConnectPreferences({ rootDirectory });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const request = vi.fn();
    const cleanup = registerIpcHandlers({
      ipcMain: {
        handle: (channel, handler) => handlers.set(channel, handler),
        removeHandler: (channel) => {
          handlers.delete(channel);
        },
      },
      supervisor: { request, subscribe: () => () => undefined } as unknown as IpcSupervisor,
      publishRuntime: () => undefined,
      publishOwnerIdentity: () => undefined,
      externalUrlPolicy: new ExternalUrlPolicy(),
      openExternal: async () => undefined,
      pcl2Discovery: { discoverPcl2: async () => [] },
      lanDetector: {
        detectLanCandidates: async () => [],
        confirmLanCandidate: vi.fn(),
        validateConfirmedSession: async () => false,
        stop: () => undefined,
      },
      autoConnectPreferences: preferences,
    });
    const invoke = async (channel: WhiteLilyInvokeChannel, ...args: readonly unknown[]) =>
      handlers.get(channel)!({}, ...args);
    const api = createWhiteLilyApi({ invoke, subscribe: () => () => undefined });
    try {
      await expect(api.readAutoConnectPreference!()).resolves.toEqual({
        revision: 0,
        enabled: false,
        safetyPreset: "conservative",
      });
      await expect(
        api.setAutoConnectPreference!({
          expectedRevision: 0,
          enabled: true,
          safetyPreset: "standard",
        }),
      ).resolves.toEqual({ revision: 1, enabled: true, safetyPreset: "standard" });
      await expect(new AutoConnectPreferences({ rootDirectory }).read()).resolves.toEqual({
        revision: 1,
        enabled: true,
        safetyPreset: "standard",
      });
      await expect(
        api.setAutoConnectPreference!({
          expectedRevision: 0,
          enabled: false,
          safetyPreset: "conservative",
        }),
      ).rejects.toThrow();
      for (const bad of [
        null,
        {
          expectedRevision: 1,
          enabled: true,
          safetyPreset: "standard",
          requiresSafetyReview: true,
        },
        { expectedRevision: 1, enabled: "true", safetyPreset: "standard" },
        { expectedRevision: 1, enabled: true, safetyPreset: "anything" },
        { expectedRevision: -1, enabled: true, safetyPreset: "standard" },
        { expectedRevision: 1, enabled: true, safetyPreset: "standard", port: 1 },
      ]) {
        await expect(
          invoke("whitelily:set-auto-connect-preference" as WhiteLilyInvokeChannel, bad),
        ).rejects.toThrow();
      }
      expect(request).not.toHaveBeenCalled();
      await expect(preferences.read()).resolves.toEqual({
        revision: 1,
        enabled: true,
        safetyPreset: "standard",
      });
    } finally {
      cleanup();
    }
    expect(handlers.size).toBe(0);
  });
});
