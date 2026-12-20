import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AutoConnectPreferences } from "./autoConnectPreferences.js";
import { WorldProfileStore } from "../../../src/world/worldProfileStore.js";

describe("AutoConnectPreferences", () => {
  it("keeps the saved opt-in across restart while an empty world profile is waiting for LAN", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    let clock = new Date("2026-10-17T00:00:00.000Z");
    const world = new WorldProfileStore({
      rootDirectory,
      clock: () => clock,
      isCurrentLanProof: () => false,
    });
    const options = { rootDirectory, readWorldProfile: () => world.read() };
    await new AutoConnectPreferences(options).set({
      expectedRevision: 0,
      enabled: true,
      safetyPreset: "standard",
    });
    clock = new Date("2026-10-17T00:00:10.000Z");
    await expect(new AutoConnectPreferences(options).read()).resolves.toEqual({
      revision: 1,
      enabled: true,
      safetyPreset: "standard",
    });
  });

  it("requires fresh opt-in when restored world revisions are reused for a different safety snapshot", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const world = new WorldProfileStore({
      rootDirectory,
      now: () => 1_000,
      isCurrentLanProof: () => true,
    });
    await world.bindConfirmedWorld(0, {
      canonicalInstancePath: join(rootDirectory, "synthetic-game"),
      javaSession: { pid: 7, processStartedAt: 1, port: 51321, version: "1.21.5" },
      ownerUsername: "SyntheticOwner",
      proof: { nonce: "synthetic_proof_123456", port: 51321, issuedAt: 0, expiresAt: 10_000 },
    });
    await world.updateSafetyProfile(1, "standard");
    await world.updateSafetyProfile(2, "standard");
    const options = { rootDirectory, readWorldProfile: () => world.read() };
    const preferences = new AutoConnectPreferences(options);
    await preferences.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" });
    await writeFile(join(rootDirectory, "active-world-profile.json"), "{broken-fixture", "utf8");
    await expect(world.read()).resolves.toMatchObject({ revision: 2 });
    await world.updateSafetyProfile(2, "conservative");
    await expect(new AutoConnectPreferences(options).read()).resolves.toEqual({
      revision: 1,
      enabled: false,
      safetyPreset: "conservative",
      requiresSafetyReview: true,
    });
    await preferences.set({ expectedRevision: 1, enabled: true, safetyPreset: "conservative" });
    await expect(preferences.read()).resolves.toEqual({
      revision: 2,
      enabled: true,
      safetyPreset: "conservative",
    });
  });

  it("never restores a revoked opt-in from backup when the primary preference is missing", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const store = new AutoConnectPreferences({ rootDirectory });
    await store.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" });
    await store.set({ expectedRevision: 1, enabled: false, safetyPreset: "conservative" });
    const primary = join(rootDirectory, "auto-connect-preferences.json");
    const backup = await readFile(`${primary}.backup`, "utf8");
    expect(JSON.parse(backup).value.enabled).toBe(true);
    await rename(primary, join(rootDirectory, "retained-disabled-preference.json"));
    await expect(new AutoConnectPreferences({ rootDirectory }).read()).rejects.toBeDefined();
    await expect(readFile(`${primary}.backup`, "utf8")).resolves.toBe(backup);
  });

  it("does not replace an explicit conservative choice with an older restored world profile", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const world = new WorldProfileStore({
      rootDirectory,
      now: () => 1_000,
      isCurrentLanProof: () => true,
    });
    await world.bindConfirmedWorld(0, {
      canonicalInstancePath: join(rootDirectory, "synthetic-game"),
      javaSession: { pid: 7, processStartedAt: 1, port: 51321, version: "1.21.5" },
      ownerUsername: "SyntheticOwner",
      proof: { nonce: "synthetic_proof_123456", port: 51321, issuedAt: 0, expiresAt: 10_000 },
    });
    await world.updateSafetyProfile(1, "standard");
    await world.updateSafetyProfile(2, "standard");
    const options = { rootDirectory, readWorldProfile: () => world.read() };
    await new AutoConnectPreferences(options).set({
      expectedRevision: 0,
      enabled: true,
      safetyPreset: "conservative",
    });
    await writeFile(join(rootDirectory, "active-world-profile.json"), "{broken-fixture", "utf8");
    await expect(world.read()).resolves.toMatchObject({
      revision: 2,
      value: { safetyPreset: "standard" },
    });
    await expect(new AutoConnectPreferences(options).read()).resolves.toEqual({
      revision: 1,
      enabled: true,
      safetyPreset: "conservative",
    });
  });

  it.each([
    ["standard", "conservative"],
    ["conservative", "standard"],
  ] as const)(
    "uses a newer applied world safety change from %s to %s after restart",
    async (previous, next) => {
      const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
      let world = {
        revision: 7,
        updatedAt: "2026-10-17T00:00:00.000Z",
        value: { safetyPreset: previous },
      };
      const options = { rootDirectory, readWorldProfile: async () => world };
      const store = new AutoConnectPreferences(options);
      await store.set({ expectedRevision: 0, enabled: true, safetyPreset: previous });
      world = { revision: 8, updatedAt: "2026-10-17T00:00:01.000Z", value: { safetyPreset: next } };
      await expect(new AutoConnectPreferences(options).read()).resolves.toEqual({
        revision: 1,
        enabled: true,
        safetyPreset: next,
      });
    },
  );

  it("keeps a newer explicitly selected preset across restart before it has been applied", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const options = {
      rootDirectory,
      readWorldProfile: async () => ({
        revision: 7,
        updatedAt: "2026-10-17T00:00:00.000Z",
        value: { safetyPreset: "conservative" as const },
      }),
    };
    const store = new AutoConnectPreferences(options);
    await store.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" });
    await expect(new AutoConnectPreferences(options).read()).resolves.toEqual({
      revision: 1,
      enabled: true,
      safetyPreset: "standard",
    });
  });

  it("uses existing applied safety for the initial unchecked setting", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const store = new AutoConnectPreferences({
      rootDirectory,
      readWorldProfile: async () => ({
        revision: 9,
        updatedAt: "2026-10-17T00:00:00.000Z",
        value: { safetyPreset: "standard" as const },
      }),
    });
    await expect(store.read()).resolves.toEqual({
      revision: 0,
      enabled: false,
      safetyPreset: "standard",
    });
  });

  it("refuses to read or save preferences when the current safety state cannot be read", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const store = new AutoConnectPreferences({
      rootDirectory,
      readWorldProfile: async () => {
        throw new Error("world unavailable");
      },
    });
    await expect(store.read()).rejects.toThrow("world unavailable");
    await expect(
      store.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" }),
    ).rejects.toThrow("world unavailable");
    await expect(new AutoConnectPreferences({ rootDirectory }).read()).resolves.toMatchObject({
      enabled: false,
    });
  });

  it("defaults to opt-out and persists the selected preset across restarts", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const store = new AutoConnectPreferences({ rootDirectory });
    await expect(store.read()).resolves.toEqual({
      revision: 0,
      enabled: false,
      safetyPreset: "conservative",
    });
    await store.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" });
    const restarted = new AutoConnectPreferences({ rootDirectory });
    await expect(restarted.read()).resolves.toEqual({
      revision: 1,
      enabled: true,
      safetyPreset: "standard",
    });
    await restarted.set({ expectedRevision: 1, enabled: false, safetyPreset: "standard" });
    await expect(store.read()).resolves.toEqual({
      revision: 2,
      enabled: false,
      safetyPreset: "standard",
    });
  });

  it("rejects stale writes and preserves corrupt preferences without granting opt-in", async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), "whitelily-auto-connect-"));
    const store = new AutoConnectPreferences({ rootDirectory });
    await store.set({ expectedRevision: 0, enabled: true, safetyPreset: "conservative" });
    await expect(
      store.set({ expectedRevision: 0, enabled: true, safetyPreset: "standard" }),
    ).rejects.toMatchObject({ code: "DOCUMENT_CONFLICT" });
    const path = join(rootDirectory, "auto-connect-preferences.json");
    await writeFile(path, "{broken", "utf8");
    await expect(store.read()).rejects.toBeDefined();
    await expect(
      store.set({ expectedRevision: 1, enabled: true, safetyPreset: "standard" }),
    ).rejects.toBeDefined();
    await expect(readFile(path, "utf8")).resolves.toBe("{broken");
  });
});
