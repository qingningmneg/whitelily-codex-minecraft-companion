import { expect, it } from "vitest";
import { fixture } from "../support/survivalFixture.js";
it("crafts only the deficit at a reachable table then eats once", async () => {
  const f = await fixture();
  await f.command("bread");
  Object.assign(f.stock, { bread: 0, wheat: 6 });
  await f.run();
  expect(f.actions).toEqual(["craft", "craft", "eat"]);
  expect(f.stock.bread).toBe(1);
});
it.each(["noSeeds", "noTable", "empty", "denied"])(
  "does not spend materials when %s",
  async (reason) => {
    const f = await fixture();
    await f.command("farm 1 64 0");
    Object.assign(f.stock, {
      bread: 0,
      wheat: reason === "empty" ? 0 : reason === "noTable" ? 6 : 5,
      wheat_seeds: reason === "noSeeds" || reason === "empty" ? 0 : 1,
    });
    if (reason === "noTable") f.flags.table = false;
    if (reason === "denied") f.identity.plantingAuthorized = false;
    await f.run();
    expect(f.actions).toEqual([]);
  },
);
it("can accumulate wheat from one approved plot without confusing progress with a meal", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 0, wheat_seeds: 1 });
  const result = await f.run();
  expect(f.actions).toEqual(["harvest", "plant"]);
  expect(f.stock.wheat).toBe(1);
  expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(0);
  expect(result?.reason).toBe("wheat_shortage");
  expect(result?.status).toBe("blocked");
});
it("only stocks bread at moderate hunger", async () => {
  const f = await fixture();
  await f.command("bread");
  f.game.world.food = 14;
  Object.assign(f.stock, { bread: 0, wheat: 6 });
  const result = await f.survival.run("food_shortage", () => true);
  expect(f.actions).toEqual(["craft", "craft"]);
  expect(result?.reason).toBe("restocked");
  expect(f.stock.bread).toBe(2);
});
it("waits briefly for server pickup before declaring a harvest short", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
  f.flags.collect = false;
  f.game.wait = async () => {
    f.stock.wheat = 6;
  };
  await f.run();
  expect(f.actions).toEqual(["harvest", "plant", "craft", "craft", "eat"]);
});
it("avoids harvesting if there is no remaining budget to replant", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
  const start = f.taskController.start.bind(f.taskController);
  f.taskController.start = (disclosure) =>
    start({ ...disclosure, limits: { ...disclosure.limits, maxToolCalls: 10 } });
  await f.run();
  expect(f.actions).toEqual([]);
});
it("refuses to use a custom wheat or seed stack", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
  f.flags.plain = false;
  await f.run();
  expect(f.actions).toEqual([]);
});
it.each(["complete", "missedPickup", "interruptedReplant"])(
  "maintains the exact plot on %s",
  async (reason) => {
    const f = await fixture();
    await f.command("farm 1 64 0");
    Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
    f.flags.collect = reason !== "missedPickup";
    f.flags.disconnect = reason === "interruptedReplant";
    await f.run();
    await f.executor.waitForIdle();
    expect(f.actions).toEqual(
      reason === "complete"
        ? ["harvest", "plant", "craft", "craft", "eat"]
        : reason === "missedPickup"
          ? ["harvest", "plant"]
          : ["harvest"],
    );
    expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(
      reason === "interruptedReplant" ? 1 : 0,
    );
  },
);

it.each(["recovered", "twoFish", "oneBread"])(
  "resolves the actual deficit when %s changes the stock or hunger during the recipe lookup",
  async (change) => {
    const f = await fixture();
    await f.command("bread");
    f.game.world.food = 14;
    Object.assign(f.stock, { bread: 0, wheat: 6 });
    const reader = f.game.getResourceReader();
    const plan = reader.craftingPlan.bind(reader);
    reader.craftingPlan = async (...args) => {
      const result = await plan(...args);
      if (change === "recovered") f.game.world.food = 17;
      if (change === "twoFish") f.stock.cooked_cod = 2;
      if (change === "oneBread") f.stock.bread = 1;
      return result;
    };

    const result = await f.run();
    expect(f.actions).toEqual(change === "oneBread" ? ["craft"] : []);
    expect(f.stock.wheat).toBe(change === "oneBread" ? 3 : 6);
    if (change === "recovered") expect(result?.status).toBe("blocked");
    else expect(result?.reason).toBe("restocked");
    expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  },
);

it.each([
  { change: "wheat", actions: ["craft", "craft", "eat"] },
  { change: "oneFish", actions: ["craft", "eat"] },
  { change: "twoFish", actions: ["eat"] },
  { change: "recovered", actions: [] },
])(
  "skips the crop when $change removes the deficit during inspection",
  async ({ change, actions }) => {
    const f = await fixture();
    await f.command("farm 1 64 0");
    Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
    const reader = f.game.getResourceReader();
    const inspect = reader.inspectCandidate.bind(reader);
    reader.inspectCandidate = async (...args) => {
      const crop = await inspect(...args);
      if (change === "wheat") f.stock.wheat = 6;
      if (change === "oneFish") f.stock.cooked_cod = 1;
      if (change === "twoFish") f.stock.cooked_salmon = 2;
      if (change === "recovered") f.game.world.food = 20;
      return crop;
    };

    await f.run();
    expect(f.actions).toEqual(actions);
    expect(f.stock.wheat_seeds).toBe(1);
    expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(0);
  },
);

it("finishes replanting even when hunger recovers after harvesting", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
  const harvest = f.game.harvestCrop.bind(f.game);
  f.game.harvestCrop = async (...args) => {
    await harvest(...args);
    f.game.world.food = 20;
  };

  await f.run();
  expect(f.actions).toEqual(["harvest", "plant"]);
  expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(0);
  expect(await f.ledger.pending(f.identity)).toHaveLength(0);
});

it.each(["ledger", "bridge", "bridgeWithOccupiedPlot"])(
  "blocks new spending when supplies arrive during the %s wait",
  async (stage) => {
    const f = await fixture();
    await f.command("farm 1 64 0");
    Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
    if (stage === "ledger") {
      const begin = f.ledger.beginEffect.bind(f.ledger);
      f.ledger.beginEffect = async (input) => {
        const id = await begin(input);
        f.stock.wheat = 6;
        return id;
      };
    } else {
      const evidence = f.game.getResourceEvidence();
      f.game.getResourceEvidence = () => ({
        ...evidence,
        runAction: async (...args) => {
          f.stock.cooked_cod = 2;
          if (stage === "bridgeWithOccupiedPlot") f.flags.wet = true;
          await evidence.runAction(...args);
        },
      });
    }

    await f.run();
    expect(f.actions).toEqual([]);
    expect(f.stock.wheat_seeds).toBe(1);
    expect(await f.ledger.pending(f.identity)).toHaveLength(0);
    expect(f.maintenance.snapshot("world1").outstandingPlots).toBe(
      stage === "bridgeWithOccupiedPlot" ? 1 : 0,
    );
  },
);

it.each(["recovered", "gift"])(
  "checks hunger and plain meals before physical crafting after a late %s",
  async (change) => {
    const f = await fixture();
    await f.command("bread");
    f.game.world.food = 14;
    Object.assign(f.stock, { bread: 0, wheat: 6 });
    const evidence = f.game.getResourceEvidence();
    f.game.getResourceEvidence = () => ({
      ...evidence,
      runAction: async (...args) => {
        if (change === "recovered") f.game.world.food = 17;
        else f.stock.cooked_salmon = 2;
        await evidence.runAction(...args);
      },
    });

    await f.run();
    expect(f.actions).toEqual([]);
    expect(f.stock.wheat).toBe(6);
    expect(await f.ledger.pending(f.identity)).toHaveLength(0);
  },
);

it("keeps a dispatched harvest unresolved even if the crop still looks mature", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  Object.assign(f.stock, { bread: 0, wheat: 5, wheat_seeds: 1 });
  f.game.harvestCrop = async () => {
    f.actions.push("harvest");
    throw new Error("receipt timeout");
  };

  expect((await f.run())?.status).toBe("unknown");
  expect(f.actions).toEqual(["harvest"]);
  expect(await f.ledger.pending(f.identity)).toMatchObject([{ kind: "harvest_crop" }]);
  expect(f.maintenance.snapshot("world1")).toMatchObject({
    outstandingPlots: 1,
    needsInspection: 1,
  });
});

it("ignores customized fish and still prepares both meals at food level 16", async () => {
  const f = await fixture();
  await f.command("bread");
  f.game.world.food = 16;
  Object.assign(f.stock, { bread: 0, wheat: 6, cooked_cod: 2 });
  const count = f.game.plainInventoryCount;
  f.game.plainInventoryCount = (name) => (name === "cooked_cod" ? null : count(name));
  const craft = f.game.craftItem.bind(f.game);
  f.game.craftItem = async (...args) => {
    await craft(...args);
    f.game.world.inventorySummary = [{ name: "bread", count: f.stock.bread! }];
  };

  expect((await f.run())?.reason).toBe("restocked");
  expect(f.actions).toEqual(["craft", "craft"]);
  expect(f.stock.cooked_cod).toBe(2);
});
