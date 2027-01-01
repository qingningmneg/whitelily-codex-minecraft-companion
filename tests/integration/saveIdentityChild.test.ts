import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorldProfileStore } from "../../src/world/worldProfileStore.js";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { RuntimeFacade } from "../../src/runtime/runtimeFacade.js";
import { createDesktopChildHarness } from "../support/desktopChildHarness.js";
import { saveIdentitySession } from "../support/saveIdentitySession.js";

const binding = {
  canonicalInstancePath: "E:/fixture/instance",
  javaSession: { pid: 10, processStartedAt: 100, port: 51321, version: "1.21.5" },
  ownerUsername: "TestOwner",
  proof: { nonce: "fixture_nonce_123456", port: 51321, issuedAt: 1000, expiresAt: 9000 },
};
const request = (id: string, command: any) => ({ version: 1 as const, id, command });
async function stores() {
  const root = await mkdtemp(join(tmpdir(), "save-child-"));
  return {
    worlds: new WorldProfileStore({
      rootDirectory: join(root, "worlds"),
      now: () => 2000,
      isCurrentLanProof: () => true,
    }),
    memories: new ScopedMemoryStore(join(root, "memories.json")),
  };
}
const addition = (expectedRevision: number) => ({
  kind: "add_memory",
  expectedRevision,
  memory: {
    category: "project",
    summary: "fixture world responsibility",
    importance: 3,
    scope: "world",
  },
});

describe("child current save authority", () => {
  it.each(["1.21.11", "1.20.1", "unknown", "1.21.5"])(
    "scopes the private Java %s binding without borrowing save authority",
    async (version) => {
      const f = await stores();
      const seen: import("../../src/safety/safetyProfile.js").RuntimeSafetyConfiguration[] = [];
      const current = {
        ...binding,
        ownerUsername: "HarnessOwner",
        javaSession: { ...binding.javaSession, version },
      };
      const harness = createDesktopChildHarness({
        worldProfiles: f.worlds,
        memories: f.memories,
        lazyRuntime: true,
        now: () => 2000,
        getConfirmedWorldBinding: async () => current,
        createRuntime: async (_connection, initialRevision, _selection, safety) => {
          seen.push(safety);
          return new RuntimeFacade({
            initialRevision,
            lifecycle: { start: async () => {}, stop: async () => {} },
          });
        },
      });
      try {
        for (const [id, command] of [
          ["confirm", { kind: "set_confirmed_connection", proof: current.proof }],
          ["bind", { kind: "bind_confirmed_world", expectedRevision: 0, label: "Java fixture" }],
          ["start", { kind: "start_runtime" }],
        ] as const) {
          harness.send(request(id, command));
          expect(await harness.nextResponse()).toMatchObject({ id, ok: true });
        }
        if (version === "1.21.5") {
          expect(seen[0]).toMatchObject({
            compatibilityVerified: true,
            activateSaveIdentity: expect.any(Function),
          });
          expect(seen[0]?.basicJavaVersion).toBeUndefined();
        } else {
          expect(seen).toEqual([
            version === "unknown"
              ? { compatibilityVerified: false }
              : {
                  compatibilityVerified: false,
                  requestedPreset: "conservative",
                  basicJavaVersion: version,
                },
          ]);
          harness.send(request("write", addition(0)));
          expect(await harness.nextResponse()).toMatchObject({ id: "write", ok: false });
        }
      } finally {
        await harness.server.stop();
      }
    },
  );
  it("does not turn persisted or provisional profile identity into implicit memory authority", async () => {
    const f = await stores();
    await f.worlds.bindConfirmedWorld(0, binding);
    const harness = createDesktopChildHarness({ worldProfiles: f.worlds, memories: f.memories });
    try {
      harness.send(request("stale-memory", addition(0)));
      expect(await harness.nextResponse()).toMatchObject({ id: "stale-memory", ok: false });
      expect((await f.memories.export()).records).toEqual([]);
    } finally {
      await harness.server.stop();
    }
  });

  it("uses the fresh startup association after consumed LAN expiry, not after session loss", async () => {
    const f = await stores();
    const session = await saveIdentitySession();
    let now = 2000;
    let activeId: string | undefined;
    let activate: import("../../src/safety/safetyProfile.js").RuntimeSafetyConfiguration["activateSaveIdentity"];
    const harness = createDesktopChildHarness({
      worldProfiles: f.worlds,
      memories: f.memories,
      getConfirmedWorldBinding: async () => binding,
      lazyRuntime: true,
      now: () => now,
      models: {
        resolveRuntimeSelection: async () => {
          now = 15000;
          return { modelId: "gpt-5.6-sol", reasoningEffort: "medium" };
        },
      },
      createRuntime: async (_connection, initialRevision, _selection, safety) =>
        new RuntimeFacade({
          initialRevision,
          lifecycle: {
            start: async () => {
              if (!safety.activateSaveIdentity) throw new Error("SAVE_IDENTITY_UNAVAILABLE");
              activate = safety.activateSaveIdentity;
              activeId = await safety.activateSaveIdentity({
                identity: session.identity,
                assertFresh: session.assertCurrent,
                isSessionCurrent: () => session.client.isIdentitySessionCurrent(session.identity),
              });
            },
            stop: async () => {},
          },
        }),
    });
    try {
      harness.send(
        request("confirm-save", { kind: "set_confirmed_connection", proof: binding.proof }),
      );
      expect(await harness.nextResponse()).toMatchObject({ ok: true });
      harness.send(
        request("bind-save", {
          kind: "bind_confirmed_world",
          expectedRevision: 0,
          label: "fixture save",
        }),
      );
      expect(await harness.nextResponse()).toMatchObject({ ok: true });
      harness.send(request("start-save", { kind: "start_runtime" }));
      expect(await harness.nextResponse()).toMatchObject({ id: "start-save", ok: true });
      expect(now).toBe(15000);
      session.age(3000);
      session.mutate();
      harness.send(request("live-memory", addition(0)));
      expect(await harness.nextResponse()).toMatchObject({
        id: "live-memory",
        ok: true,
        result: { record: { worldId: activeId } },
      });
      session.revoke();
      const before = await f.memories.export();
      harness.send(request("lost-memory", addition(before.revision)));
      expect(await harness.nextResponse()).toMatchObject({ id: "lost-memory", ok: false });
      expect((await f.memories.export()).records).toEqual(before.records);
      const wrong = await saveIdentitySession("55555555-5555-4555-8555-555555555555");
      const replacement = await saveIdentitySession();
      const admit = (value: typeof session) =>
        activate!({
          identity: value.identity,
          assertFresh: value.assertCurrent,
          isSessionCurrent: () => value.client.isIdentitySessionCurrent(value.identity),
        });
      try {
        const original = await f.worlds.read();
        await expect(admit(wrong)).rejects.toThrow("SAVE_IDENTITY_STALE");
        expect(await f.worlds.read()).toEqual(original);
        await expect(admit(replacement)).resolves.toBe(activeId);
        harness.send(request("respawned-memory", addition(before.revision)));
        expect(await harness.nextResponse()).toMatchObject({
          id: "respawned-memory",
          ok: true,
          result: { record: { worldId: activeId } },
        });
      } finally {
        wrong.close();
        replacement.close();
      }
    } finally {
      session.close();
      await harness.server.stop();
    }
  });
});
