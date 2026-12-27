import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PendingEffects, type PendingEffect } from "../../src/resources/pendingEffects.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "whitelily-effects-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const input: PendingEffect = {
  saveId: "save1",
  character: "WhiteLily",
  dimension: "minecraft:overworld",
  owner: "Lily",
  kind: "consume_item",
  target: "bread",
  before: { count: 3, food: 9 },
  autonomous: true,
};
describe("durable physical effects", () => {
  it("prevents repeat consumption across restart, even in a different dimension", async () => {
    const ledger = new PendingEffects(root);
    const id = await ledger.beginEffect(input);
    await ledger.settleEffect(id, "unknown");
    const next = new PendingEffects(root);
    await expect(next.beginEffect({ ...input, dimension: "other" })).rejects.toThrow(
      "PENDING_EFFECT",
    );
    await expect(next.review(id, { ...input, owner: "somebody" }, () => true)).resolves.toBe(false);
    await expect(next.review(id, input, () => false)).rejects.toThrow();
    expect(await next.pending(input)).toHaveLength(1);
    expect(await next.review(id, input, () => true)).toBe(true);
    expect(await next.meals(input)).toBe(1);
    expect(await next.pending(input)).toHaveLength(0);
    expect(await next.meals({ ...input, saveId: "other" })).toBe(0);
  });
  it("serializes two admissions and disallows late settlement after a terminal decision", async () => {
    const ledger = new PendingEffects(root);
    const attempts = await Promise.allSettled([
      ledger.beginEffect(input),
      new PendingEffects(root).beginEffect(input),
    ]);
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    const { id } = (await ledger.pending(input))[0]!;
    await ledger.settleEffect(id, "verified");
    await expect(ledger.settleEffect(id, "not_applied")).rejects.toThrow();
    expect(await ledger.meals(input)).toBe(1);
  });
  it("counts uncertain meals within a rolling hour but never ages out unreviewed operations", async () => {
    let time = 100;
    const ledger = new PendingEffects(root, () => time);
    for (let i = 0; i < 3; i++)
      await ledger.settleEffect(await ledger.beginEffect(input), "verified");
    await expect(ledger.beginEffect(input)).rejects.toThrow("MEAL_LIMIT");
    time += 3600000;
    const id = await ledger.beginEffect(input);
    time += 3600001;
    expect(await ledger.pending(input)).toMatchObject([{ id }]);
    await expect(ledger.beginEffect(input)).rejects.toThrow("PENDING_EFFECT");
  });
  it("does not silently revert to stale backup after corruption", async () => {
    const ledger = new PendingEffects(root);
    await ledger.settleEffect(await ledger.beginEffect(input), "verified");
    await ledger.beginEffect(input);
    await writeFile(join(root, "pending-effects.json"), "broken");
    let dispatchCount = 0;
    await expect(
      new PendingEffects(root).beginEffect(input).then(() => {
        dispatchCount++;
      }),
    ).rejects.toThrow();
    expect(dispatchCount).toBe(0);
  });
});
