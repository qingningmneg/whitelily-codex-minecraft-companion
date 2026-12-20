import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorldProfileStore } from "../../src/world/worldProfileStore.js";
import { MaintenanceStore } from "../../src/resources/maintenanceStore.js";
import { MaintenanceCoordinator } from "../../src/resources/maintenanceCoordinator.js";
import { nodeAtomicJsonFileIo } from "../../src/storage/atomicJsonFile.js";
import { saveIdentitySession } from "../support/saveIdentitySession.js";

const binding = {
  canonicalInstancePath: "E:/fixture/instance",
  javaSession: { pid: 10, processStartedAt: 100, port: 51321, version: "1.21.5" },
  ownerUsername: "TestOwner",
  proof: { nonce: "fixture_nonce_123456", port: 51321, issuedAt: 0, expiresAt: 9000 },
};
const dimension = "minecraft:overworld";
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "save-continuity-"));
  let count = 0;
  const options = {
    rootDirectory: root,
    now: () => 1000,
    isCurrentLanProof: () => true,
    createId: () => `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`,
  };
  return { root, options, profiles: new WorldProfileStore(options) };
}

describe("save continuity with real persistence", () => {
  it("rejects a structural identity copy even when a caller mistakenly guards the original proof", async () => {
    const f = await fixture();
    const bound = await f.profiles.bindConfirmedWorld(0, binding);
    const session = await saveIdentitySession();
    try {
      await expect(
        f.profiles.activateSaveIdentity(
          bound.revision,
          bound.value.id,
          { ...session.identity },
          session.assertCurrent,
        ),
      ).rejects.toThrow("SAVE_IDENTITY_STALE");
      expect((await f.profiles.read()).value?.id).toBe(bound.value.id);
    } finally {
      session.close();
    }
  });
  it("does not admit the same identity object twice even after a failed commit", async () => {
    const f = await fixture();
    const bound = await f.profiles.bindConfirmedWorld(0, binding);
    const session = await saveIdentitySession();
    let attempts = 0;
    const gated = new WorldProfileStore({
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async (path, flags) => {
          attempts++;
          if (attempts === 1) throw new Error("fixture persistence refused");
          return nodeAtomicJsonFileIo.open(path, flags);
        },
      },
    });
    try {
      await expect(
        gated.activateSaveIdentity(
          bound.revision,
          bound.value.id,
          session.identity,
          session.assertCurrent,
        ),
      ).rejects.toThrow("fixture persistence refused");
      await expect(
        gated.activateSaveIdentity(
          bound.revision,
          bound.value.id,
          session.identity,
          session.assertCurrent,
        ),
      ).rejects.toThrow("SAVE_IDENTITY_STALE");
      expect((await f.profiles.read()).revision).toBe(bound.revision);
    } finally {
      session.close();
    }
  });
  it("does not make an outstanding restoration disappear after reconnecting the same save", async () => {
    const f = await fixture();
    const provisional = await f.profiles.bindConfirmedWorld(0, binding);
    const session = await saveIdentitySession();
    const first = await f.profiles.activateSaveIdentity(
      provisional.revision,
      provisional.value.id,
      session.identity,
      session.assertCurrent,
    );
    const store = new MaintenanceStore({ rootDirectory: f.root });
    await store.load();
    await store.save(
      [
        {
          id: "debt",
          worldId: `save-v1:${first.value.id}:${dimension}`,
          plot: { x: 1, y: 64, z: 1 },
          sourceGoalId: "old-goal",
          status: "needs_replant",
          revision: 1,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      () => true,
    );
    const next = await f.profiles.bindConfirmedWorld(first.revision, binding);
    const fresh = await saveIdentitySession();
    const rebound = await f.profiles.activateSaveIdentity(
      next.revision,
      next.value.id,
      fresh.identity,
      fresh.assertCurrent,
    );
    const coordinator = new MaintenanceCoordinator({
      store: new MaintenanceStore({ rootDirectory: f.root }),
      isWorldCurrent: () => true,
    });
    await coordinator.initialize();
    expect(coordinator.snapshot(`save-v1:${rebound.value.id}:${dimension}`).outstandingPlots).toBe(
      1,
    );
    const second = await coordinator.prepareHarvest({
      worldId: `save-v1:${rebound.value.id}:${dimension}`,
      worldGeneration: 1,
      sourceGoalId: "new-goal",
      plot: { x: 2, y: 64, z: 1 },
      isCurrent: () => true,
      policy: {
        resourceKind: "wheat",
        goalMode: "normal_harvest",
        observedSeeds: 4,
        outstandingPlots: 0,
        bootstrapAttempts: 0,
        plantingAuthorized: true,
        remainingBudget: {
          toolCalls: 64,
          blockChanges: 8,
          horizontalTravel: 100,
          durationMs: 120000,
          dangerousOperations: 0,
        },
      },
      revalidate: async () => {
        throw new Error("already blocked by outstanding restoration");
      },
    });
    expect(second).toMatchObject({
      allowed: false,
      reasonCode: "RESOURCE_RESTORATION_OUTSTANDING",
    });
    session.close();
    fresh.close();
  });

  it("selects A again after B and restart, preserving safety without accepting process identity as save identity", async () => {
    const f = await fixture();
    const a = await saveIdentitySession();
    const b = await saveIdentitySession("55555555-5555-4555-8555-555555555555");
    try {
      const first = await f.profiles.bindConfirmedWorld(0, binding);
      const activeA = await f.profiles.activateSaveIdentity(
        first.revision,
        first.value.id,
        a.identity,
        a.assertCurrent,
      );
      const standard = await f.profiles.updateSafetyProfile(activeA.revision, "standard");
      const repeat = await saveIdentitySession();
      const againA = await f.profiles.activateSaveIdentity(
        standard.revision,
        standard.value.id,
        repeat.identity,
        repeat.assertCurrent,
      );
      repeat.close();
      expect(againA.value.safetyPreset).toBe("standard");
      const next = await f.profiles.bindConfirmedWorld(againA.revision, binding);
      expect(next.value.safetyPreset).toBe("conservative");
      const activeB = await f.profiles.activateSaveIdentity(
        next.revision,
        next.value.id,
        b.identity,
        b.assertCurrent,
      );
      expect(activeB.value.id).not.toBe(activeA.value.id);
      const restarted = new WorldProfileStore(f.options);
      const last = await restarted.bindConfirmedWorld(activeB.revision, {
        ...binding,
        javaSession: { ...binding.javaSession, pid: 11, port: 51322 },
        proof: { ...binding.proof, port: 51322 },
      });
      const freshA = await saveIdentitySession();
      try {
        const restored = await restarted.activateSaveIdentity(
          last.revision,
          last.value.id,
          freshA.identity,
          freshA.assertCurrent,
        );
        expect(restored.value.id).toBe(activeA.value.id);
        expect(restored.value.safetyPreset).toBe("conservative");
      } finally {
        freshA.close();
      }
    } finally {
      a.close();
      b.close();
    }
  });

  it("rechecks fresh proof at final commit and never overwrites prior bytes on revocation", async () => {
    const f = await fixture();
    const bound = await f.profiles.bindConfirmedWorld(0, binding);
    const path = join(f.root, "active-world-profile.json");
    const bytes = await readFile(path);
    const session = await saveIdentitySession();
    const gated = new WorldProfileStore({
      ...f.options,
      fileIo: {
        ...nodeAtomicJsonFileIo,
        open: async (path, flags) => {
          const handle = await nodeAtomicJsonFileIo.open(path, flags);
          return {
            ...handle,
            flush: async () => {
              await handle.flush();
              session.revoke();
            },
          };
        },
      },
    });
    try {
      await expect(
        gated.activateSaveIdentity(
          bound.revision,
          bound.value.id,
          session.identity,
          session.assertCurrent,
        ),
      ).rejects.toThrow("SAVE_IDENTITY_STALE");
      expect(await readFile(path)).toEqual(bytes);
    } finally {
      session.close();
    }
  });
});
