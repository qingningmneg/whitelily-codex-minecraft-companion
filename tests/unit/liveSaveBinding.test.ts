import { describe, expect, it } from "vitest";
import { LiveSaveBinding } from "../../src/world/liveSaveBinding.js";
import { deriveSaveProfileId } from "../../src/world/saveIdentity.js";
import { saveIdentitySession } from "../support/saveIdentitySession.js";

async function fixture() {
  const session = await saveIdentitySession();
  const scopes: (string | null)[] = [];
  const authority = {
    identity: session.identity,
    assertFresh: session.assertCurrent,
    isSessionCurrent: () => session.client.isIdentitySessionCurrent(session.identity),
  };
  return { session, scopes, authority };
}
describe("installed live save association", () => {
  it("survives proof age and legitimate writes but not session loss", async () => {
    const f = await fixture();
    const live = new LiveSaveBinding({
      commit: async (proof) => {
        proof.assertFresh();
        return deriveSaveProfileId(proof.identity);
      },
      setMemoryWorld: (id) => f.scopes.push(id),
    });
    try {
      await live.activate(f.authority);
      const id = live.current();
      expect(id).toMatch(/^[0-9a-f-]{36}$/u);
      f.session.age(3000);
      f.session.mutate();
      expect(live.current()).toBe(id);
      expect(() => f.authority.assertFresh()).toThrow("SAVE_IDENTITY_STALE");
      f.session.revoke();
      expect(live.current()).toBeNull();
      expect(f.scopes.at(-1)).toBeNull();
    } finally {
      live.invalidate();
      f.session.close();
    }
  });
  it("cannot install a persisted commit after invalidation before its return", async () => {
    const f = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let committed = false;
    const live = new LiveSaveBinding({
      commit: async (proof) => {
        proof.assertFresh();
        committed = true;
        await gate;
        return deriveSaveProfileId(proof.identity);
      },
      setMemoryWorld: (id) => f.scopes.push(id),
    });
    try {
      const pending = live.activate(f.authority);
      const outcome = pending.then(
        () => null,
        (error: unknown) => error,
      );
      await Promise.resolve();
      expect(committed).toBe(true);
      live.invalidate();
      release();
      expect(await outcome).toMatchObject({ message: "SAVE_IDENTITY_STALE" });
      expect(live.current()).toBeNull();
      expect(f.scopes.filter((scope) => scope !== null)).toEqual([]);
    } finally {
      release();
      live.invalidate();
      f.session.close();
    }
  });
});
