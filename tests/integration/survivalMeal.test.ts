import { expect, it, vi } from "vitest";
import { fixture } from "../support/survivalFixture.js";
import { PendingEffects } from "../../src/resources/pendingEffects.js";
it.each(["bread", "cooked_cod"])(
  "preserves the last bread if the spare %s disappears while the Bridge opens",
  async (spare) => {
    const f = await fixture();
    await f.command("eat");
    if (spare === "cooked_cod") Object.assign(f.stock, { bread: 1, cooked_cod: 1 });
    const evidence = f.game.getResourceEvidence();
    f.game.getResourceEvidence = () => ({
      ...evidence,
      runAction: async (...args) => {
        f.stock[spare]!--;
        await evidence.runAction(...args);
      },
    });

    const outcome = await f.run();
    expect(f.actions).toEqual([]);
    expect(f.stock.bread).toBe(1);
    expect(outcome?.status).toBe("blocked");
    expect(await f.ledger.pending(f.identity)).toHaveLength(0);
    expect(await f.ledger.meals(f.identity)).toBe(0);
  },
);

it("lets an explicit manual meal use the last bread without spending the autonomous quota", async () => {
  const f = await fixture();
  f.stock.bread = 1;
  const result = await f.executor.execute(
    { kind: "consume_item", itemName: "bread" },
    {
      owner: f.game.world.botPosition,
      taskLease: { id: "owner-meal", startedAt: 123 },
      worldGeneration: f.identity.worldGeneration,
    },
  );

  expect(result.status).toBe("completed");
  expect(f.actions).toEqual(["eat"]);
  expect(f.stock.bread).toBe(0);
  expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  expect(await f.ledger.meals(f.identity)).toBe(0);
});

it("eats one meal only after both server observations agree", async () => {
  const f = await fixture();
  await f.command("eat");
  expect((await f.run())?.status).toBe("verified");
  expect(f.actions).toEqual(["eat"]);
  expect(await f.ledger.meals(f.identity)).toBe(1);
  expect(await f.ledger.pending(f.identity)).toHaveLength(0);
});
it.each(["mixedStacks", "partial", "reserve", "rare"])("does not consume %s", async (reason) => {
  const f = await fixture();
  await f.command("eat");
  if (reason === "mixedStacks") f.flags.plain = false;
  if (reason === "partial") f.flags.complete = false;
  if (reason === "reserve") f.stock.bread = 1;
  if (reason === "rare") {
    f.stock.bread = 0;
    f.stock.golden_apple = 5;
  }
  await f.run();
  expect(f.game.consumeItem).not.toHaveBeenCalled();
});
it.each(["lostReceipt", "noHungerGain", "noInventoryChange"])(
  "keeps unverified effect durable after %s",
  async (reason) => {
    const f = await fixture();
    await f.command("eat");
    f.stock.bread = 5;
    f.game.consumeItem = vi.fn(async () => {
      if (reason !== "noInventoryChange") f.stock.bread!--;
      if (reason === "lostReceipt") throw new Error("SDK timeout");
      if (reason !== "noHungerGain") f.game.world.food = 14;
      return { healthBefore: 20, healthAfter: 20, foodBefore: 9, foodAfter: 14 };
    });
    expect((await f.run())?.status).toBe("unknown");
    const rows = await new PendingEffects(f.dataRoot).pending(f.identity);
    expect(rows).toHaveLength(1);
    await f.command("off");
    await f.command("eat");
    f.game.world.food = 9;
    await f.run();
    expect(f.game.consumeItem).toHaveBeenCalledTimes(1);
  },
);
