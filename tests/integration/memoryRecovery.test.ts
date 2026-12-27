import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import {
  createCompanionHarness,
  outcome,
  teardownCompanionHarnesses,
} from "../support/companionHarness.js";

const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(() => teardownCompanionHarnesses(harnesses.splice(0)));

it("recovers after forgetting a preference while the model is unavailable", async () => {
  const storageDirectory = await mkdtemp(join(tmpdir(), "whitelily-recovery-"));
  const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
  await store.applyPreference(
    { ownerKey: "testowner", sourceTurn: 1, key: "address", value: "小柠", scope: "global" },
    0,
  );
  const h = await createCompanionHarness({
    storageDirectory,
    scopedMemories: store,
    intentResponses: [
      new Error("Codex app server exited"),
      JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] }),
    ],
    executionResponses: [outcome()],
  });
  harnesses.push(h);
  await h.start();
  await h.ownerSays("我的称呼是什么");
  expect(h.service.desktopRecoveryState()).toBe("failed");
  expect(h.codex.turnsFor("intent")[0]?.text).toContain("小柠");

  expect(await store.forget(1)).toBe(true);
  await h.ownerSays("!resume");
  expect(h.mode.snapshot().paused).toBe(false);
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
  expect(h.codex.turnsFor("execution")[0]?.text).not.toMatch(/小柠|turnLease/);
  await h.ownerSays("还在吗");
  expect(h.minecraft.chatLog.at(-1)).toBe("我在。");
  const [previous, fresh] = h.codex.turnsFor("intent");
  expect(fresh?.threadId).not.toBe(previous?.threadId);
  expect(fresh?.text).not.toContain("小柠");
  expect(h.taskAuditEvents).toEqual([]);
  expect(h.budget.snapshot().active).toBe(false);
});

it.each(["memory reset", "owner change"])(
  "revokes a pending recovery on %s and admits only a fresh handshake",
  async (transition) => {
    const storageDirectory = await mkdtemp(join(tmpdir(), "whitelily-recovery-"));
    const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
    const owner = {
      ownerUsername: "TestOwner",
      revision: 1,
      configured: true,
      presence: "online",
    } as const;
    const h = await createCompanionHarness({
      storageDirectory,
      scopedMemories: store,
      ownerIdentitySnapshot: owner,
      persistedState: {
        lastMode: "friend",
        paused: true,
        unfinishedTaskSummary: '{"goal":"return to old camp"}',
      },
      deferredTurns: [0],
      executionResponses: [outcome()],
    });
    harnesses.push(h);
    await h.start();
    expect(h.service.requestDesktopRecovery()).toBe(true);
    await h.untilCodexTurns(1);
    expect(h.budget.snapshot().active).toBe(false);
    if (transition === "owner change") {
      const next = { ...owner, ownerUsername: "OtherOwner", revision: 2 };
      h.setOwnerIdentitySnapshot(next);
      h.service.ownerIdentityChanged(next);
    } else {
      await store.clear();
    }
    h.codex.releaseTurnResult(
      0,
      outcome({
        reply: "stale reply",
        memoryCandidates: [{ category: "place", importance: 5, summary: "old camp near birch" }],
      }),
    );
    await h.untilExecutionSettled();
    expect(h.mode.snapshot().paused).toBe(true);
    expect(await store.list()).toEqual([]);
    expect(h.minecraft.chatLog).not.toContain("已恢复。");

    expect(h.service.requestDesktopRecovery()).toBe(true);
    await h.untilExecutionSettled();
    expect(h.mode.snapshot().paused).toBe(false);
    const handshakes = h.codex.turnsFor("execution");
    expect(handshakes).toHaveLength(2);
    const [old, current] = handshakes;
    expect(old?.text).toContain("return to old camp");
    expect(current?.threadId).not.toBe(old?.threadId);
    expect(current?.text).not.toContain("old camp near birch");
    if (transition === "owner change") expect(current?.text).not.toContain("return to old camp");
    expect(h.taskAuditEvents).toEqual([]);
    expect(h.minecraft.chatLog).not.toContain("stale reply");
  },
);
