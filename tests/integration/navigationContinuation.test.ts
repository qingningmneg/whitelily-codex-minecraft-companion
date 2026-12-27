import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { goals, Movements, pathfinder } from "mineflayer-pathfinder";
import { createNavigationSimulation } from "../support/navigationSimulation.js";

const { createBot } = vi.hoisted(() => ({ createBot: vi.fn() }));
vi.mock("mineflayer", () => ({ createBot }));
vi.mock("../../src/minecraft/bridgeProofIssuer.js", () => ({
  createBridgeProofIssuer: () => ({
    issue: async () => ({
      fakeHost: "127.0.0.1\0WL1\0offline-navigation-fixture",
      close: async () => {},
    }),
    close: async () => {},
  }),
}));

import { MineflayerAdapter } from "../../src/minecraft/mineflayerAdapter.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";

const simulations: ReturnType<typeof createNavigationSimulation>[] = [];
const adapters: MineflayerAdapter[] = [];
afterEach(async () => {
  try {
    for (const adapter of adapters.splice(0)) await adapter.disconnect();
  } finally {
    try {
      for (const simulation of simulations.splice(0)) simulation.close();
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  }
});

function simulation() {
  const value = createNavigationSimulation();
  simulations.push(value);
  return value;
}

function safeMovement(bot: ReturnType<typeof createNavigationSimulation>["bot"]) {
  const movement = new Movements(bot);
  movement.canDig = false;
  movement.allow1by1towers = false;
  movement.allowParkour = false;
  movement.scafoldingBlocks = [];
  bot.pathfinder.setMovements(movement);
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const observerEvents = [
  "path_update",
  "physicsTick",
  "goal_updated",
  "path_reset",
  "path_stop",
  "chunkColumnLoad",
] as const;

// Malformed SDK boundary inputs deliberately bypass the SDK's nominal TS shape.
function emitSdk(bot: object, event: string, value?: unknown) {
  EventEmitter.prototype.emit.call(bot, event, value);
}

async function connectedSimulation() {
  const sim = simulation();
  createBot.mockClear().mockReturnValue(sim.bot);
  const adapter = new MineflayerAdapter({
    host: "127.0.0.1",
    port: 25565,
    botUsername: "WhiteLily",
    ownerUsername: "TestOwner",
    dataRoot: "E:\\WhiteLilyNavigationFixture",
  });
  adapters.push(adapter);
  const connecting = adapter.connect();
  await vi.waitFor(() => expect(createBot).toHaveBeenCalled());
  sim.bot.emit("spawn");
  await connecting;
  return { sim, adapter };
}

// Only the SDK completion/event boundary is doubled in adversarial cases.
// The adapter, connection ownership and motion cleanup remain production code.
async function controlledSimulation(latest?: { status: string; path: unknown }) {
  const { sim, adapter } = await connectedSimulation();
  const resetDescriptors = ["getPathTo", "setMovements", "stop"].map((name) =>
    Object.getOwnPropertyDescriptor(sim.bot.pathfinder, name),
  );
  const context = {};
  const goto = vi.spyOn(sim.bot.pathfinder, "goto").mockImplementation(async (goal) => {
    sim.bot.pathfinder.setGoal(goal);
    emitSdk(sim.bot, "path_update", { status: "partial", path: [], context });
    if (latest) emitSdk(sim.bot, "path_update", { ...latest, context });
  });
  // Keep the SDK and the connected session’s idle swimming listener intact.
  const connectedListeners = observerEvents.map((event) => sim.bot.listeners(event));
  return { sim, adapter, goto, context, resetDescriptors, connectedListeners };
}

async function controlledMove(latest?: { status: string; path: unknown }, follow = false) {
  const run = await controlledSimulation(latest);
  if (follow)
    run.sim.bot.players.TestOwner = {
      entity: run.sim.addEntity(8, "player", 4, 64, 0),
    } as (typeof run.sim.bot.players)[string];
  const controller = new AbortController();
  let outcome = "pending";
  const moving = (
    follow
      ? run.adapter.followOwner("TestOwner", 1, controller.signal)
      : run.adapter.moveTo({ x: 4, y: 64, z: 0 }, controller.signal)
  ).then(
    () => {
      outcome = "completed";
    },
    (error: Error) => {
      outcome = error.name;
    },
  );
  await flush();
  return { ...run, controller, moving, outcome: () => outcome };
}

describe("same-search navigation continuation", () => {
  it("characterizes a real GoalNear search that reaches by SDK physics after empty partial resolves goto", async () => {
    const sim = simulation();
    sim.bot.loadPlugin(pathfinder);
    safeMovement(sim.bot);
    sim.starveFirstSearchTick();
    const goal = new goals.GoalNear(4, 64, 0, 1);
    let sdkSettled = false;
    const moving = sim.bot.pathfinder.goto(goal).then(() => {
      sdkSettled = true;
    });
    for (let tick = 0; tick < 20 && !sdkSettled; tick++) await sim.tick();
    await moving;
    expect(sim.paths[0]).toMatchObject({ status: "partial", nodes: 0 });
    expect(sim.reached).toBe(false);
    expect(
      Math.hypot(
        4 - sim.bot.entity.position.x,
        64 - sim.bot.entity.position.y,
        sim.bot.entity.position.z,
      ),
    ).toBeGreaterThan(1);
    for (let tick = 0; tick < 200 && !sim.reached; tick++) await sim.tick();
    expect(sim.reached).toBe(true);
    expect(
      Math.hypot(
        4 - sim.bot.entity.position.x,
        64 - sim.bot.entity.position.y,
        sim.bot.entity.position.z,
      ),
    ).toBeLessThanOrEqual(1);
    expect(sim.paths.at(-1)?.context).toBe(sim.paths[0]?.context);
    expect(sim.goalStarts).toBe(1);
  });

  it.each(["move", "follow", "collect"] as const)(
    "keeps the adapter's owned %s search alive after empty partial until that same search actually arrives",
    async (kind) => {
      const sim = simulation();
      createBot.mockReturnValue(sim.bot);
      const adapter = new MineflayerAdapter({
        host: "127.0.0.1",
        port: 25565,
        botUsername: "WhiteLily",
        ownerUsername: "TestOwner",
        dataRoot: "E:\\WhiteLilyNavigationFixture",
      });
      adapters.push(adapter);
      const connecting = adapter.connect();
      await vi.waitFor(() => expect(createBot).toHaveBeenCalled());
      sim.bot.emit("spawn");
      await connecting;
      // Finish the 1.21.5 one-shot player_loaded handshake before measuring
      // persistent listeners. Navigation must leave this baseline unchanged.
      await sim.tick();
      const target = sim.addEntity(8, kind === "follow" ? "player" : "item", 4, 64, 0);
      if (kind === "follow")
        sim.bot.players.TestOwner = { entity: target } as (typeof sim.bot.players)[string];
      if (kind === "collect") await adapter.snapshot("TestOwner");
      const observerCounts = observerEvents.map((event) => sim.bot.listenerCount(event));
      sim.starveFirstSearchTick();
      const sdkGoto = sim.bot.pathfinder.goto.bind(sim.bot.pathfinder);
      let sdkSettled = false;
      const goto = vi.spyOn(sim.bot.pathfinder, "goto").mockImplementation((goal) =>
        sdkGoto(goal).then(() => {
          sdkSettled = true;
        }),
      );
      let outcome: { status: "pending" | "completed" | "failed"; errorName?: string } = {
        status: "pending",
      };
      const signal = new AbortController().signal;
      const action =
        kind === "move"
          ? adapter.moveTo({ x: 4, y: 64, z: 0 }, signal)
          : kind === "follow"
            ? adapter.followOwner("TestOwner", 1, signal)
            : adapter.collectDropped(8, signal);
      const moving = action.then(
        () => {
          outcome = { status: "completed" };
        },
        (error: Error) => {
          outcome = { status: "failed", errorName: error.name };
        },
      );
      // The narrow contract applies when goto has resolved with partial0 still
      // current, not when a later result already superseded it before resolution.
      await vi.waitFor(() => expect(goto).toHaveBeenCalledOnce());
      await sim.tick();
      await vi.waitFor(() => expect(sdkSettled).toBe(true));
      expect(sim.paths.at(-1)).toMatchObject({ status: "partial", nodes: 0 });
      for (let tick = 0; tick < 200 && outcome.status === "pending"; tick++) await sim.tick();
      await moving;
      expect(sim.paths[0]).toMatchObject({ status: "partial", nodes: 0 });
      expect(outcome, outcome.errorName).toEqual({ status: "completed" });
      expect(sim.reached).toBe(true);
      expect(sim.paths.at(-1)?.context).toBe(sim.paths[0]?.context);
      expect(sim.goalStarts).toBe(1);
      expect(goto).toHaveBeenCalledOnce();
      expect(sim.bot.pathfinder.goal).toBeNull();
      expect(Object.values(sim.bot.controlState).every((pressed) => !pressed)).toBe(true);
      expect(observerEvents.map((event) => sim.bot.listenerCount(event))).toEqual(observerCounts);
    },
  );

  it.each([
    { status: "success", path: [{}] },
    { status: "success", path: undefined },
    { status: "partial", path: [{}] },
    { status: "partial", path: undefined },
  ])(
    "does not authorize continuation from historical partial0 when latest is $status / $path",
    async (latest) => {
      const run = await controlledMove(latest);
      try {
        expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
        expect(run.goto).toHaveBeenCalledOnce();
      } finally {
        run.controller.abort();
        await run.moving;
      }
    },
  );

  it.each(["noPath", "timeout", "unknown", "malformed", "context"])(
    "latches continuation invalidation immediately for %s even if a later update hides it before a tick",
    async (change) => {
      const run = await controlledMove();
      try {
        expect(run.outcome()).toBe("pending");
        emitSdk(run.sim.bot, "path_update", {
          status: change === "context" ? "partial" : change === "malformed" ? "success" : change,
          path: change === "malformed" ? undefined : [],
          context: change === "context" ? {} : run.context,
        });
        emitSdk(run.sim.bot, "path_update", { status: "partial", path: [], context: run.context });
        await flush();
        expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
        expect(run.goto).toHaveBeenCalledOnce();
        expect(run.sim.bot.pathfinder.goal).toBeNull();
      } finally {
        run.controller.abort();
        await run.moving;
      }
    },
  );

  it.each(["goal", "reset", "stop"])(
    "terminates continuation on SDK %s without needing another physics tick",
    async (change) => {
      const run = await controlledMove();
      try {
        expect(run.outcome()).toBe("pending");
        if (change === "goal") run.sim.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1));
        else
          emitSdk(run.sim.bot, change === "reset" ? "path_reset" : "path_stop", "boundary fixture");
        await flush();
        expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
        expect(run.goto).toHaveBeenCalledOnce();
      } finally {
        run.controller.abort();
        await run.moving;
      }
    },
  );

  it.each(["abort", "disconnect", "world"])(
    "cancels a pending continuation on %s without physics progress",
    async (change) => {
      const run = await controlledMove();
      expect(run.outcome()).toBe("pending");
      if (change === "abort") run.controller.abort();
      else if (change === "disconnect") await run.adapter.disconnect();
      else {
        // Production world events are connected to action cancellation by the app.
        run.adapter.onEvent((event) => {
          if (event.kind === "world_changed") run.controller.abort();
        });
        run.sim.bot.game.dimension = "the_nether";
        emitSdk(run.sim.bot._client, "respawn", {});
      }
      await run.moving;
      expect(run.outcome()).toBe("AbortError");
      expect(run.goto).toHaveBeenCalledOnce();
      expect(run.sim.bot.pathfinder.goal).toBeNull();
      expect(Object.values(run.sim.bot.controlState).every((pressed) => !pressed)).toBe(true);
    },
  );

  it.each([
    { kind: "move", deadline: 30_000 },
    { kind: "collect", deadline: 10_000 },
  ] as const)(
    "keeps the original $kind executor deadline during same-search continuation",
    async ({ kind, deadline }) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const run = await controlledSimulation();
      run.sim.addEntity(8, "item", 4, 64, 0);
      if (kind === "collect") await run.adapter.snapshot("TestOwner");
      // This test isolates executor -> real adapter cancellation, not the separate
      // server receipt protocol. No evidence receipt or physical PASS is fabricated.
      const port = new FakeMinecraftPort();
      port.moveTo = run.adapter.moveTo.bind(run.adapter);
      port.collectDropped = run.adapter.collectDropped.bind(run.adapter);
      const executor = new ActionExecutor(
        port,
        {
          evaluate: () => ({ kind: "allow" }),
          evaluatePermanent: () => ({ kind: "allow" }),
        },
        new ConfirmationStore(),
        () => "TestOwner",
      );
      const action =
        kind === "move"
          ? { kind: "move_to" as const, position: { x: 4, y: 64, z: 0 } }
          : { kind: "collect_dropped" as const, entityId: 8 };
      let outcome = "pending";
      const moving = executor
        .execute(action, { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } })
        .then((result) => {
          outcome = result.status;
          return result;
        });
      await flush();
      expect(run.goto).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(deadline - 1);
      expect(outcome).toBe("pending");
      await vi.advanceTimersByTimeAsync(1);
      expect(await moving).toMatchObject({ status: "failed", reason: "action timed out" });
      expect(run.goto).toHaveBeenCalledOnce();
      expect(run.sim.bot.pathfinder.goal).toBeNull();
      expect(Object.values(run.sim.bot.controlState).every((pressed) => !pressed)).toBe(true);
    },
  );

  it.each(["physicsTick", "goal_updated", "path_reset", "path_stop", "chunkColumnLoad"])(
    "does not start navigation when new %s observer registration reenters abort",
    async (event) => {
      const run = await controlledSimulation();
      const controller = new AbortController();
      EventEmitter.prototype.on.call(run.sim.bot, "newListener", (attached: string) => {
        if (attached === event) controller.abort();
      });
      await expect(
        run.adapter.moveTo({ x: 4, y: 64, z: 0 }, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(run.goto).not.toHaveBeenCalled();
      expect(run.sim.goalStarts).toBe(0);
      expect(observerEvents.map((name) => run.sim.bot.listeners(name))).toEqual(
        run.connectedListeners,
      );
    },
  );

  it.each(["physicsTick", "goal_updated", "path_reset", "path_stop", "chunkColumnLoad"])(
    "cleans all attempted registrations when new %s observer registration throws",
    async (event) => {
      const run = await controlledSimulation();
      const original = new Error("observer registration unavailable");
      EventEmitter.prototype.on.call(run.sim.bot, "newListener", (attached: string) => {
        if (attached === event) throw original;
      });
      await expect(
        run.adapter.moveTo({ x: 4, y: 64, z: 0 }, new AbortController().signal),
      ).rejects.toBe(original);
      expect(run.goto).not.toHaveBeenCalled();
      expect(observerEvents.map((name) => run.sim.bot.listeners(name))).toEqual(
        run.connectedListeners,
      );
    },
  );

  it.each(["physicsTick", "goal_updated", "path_reset", "path_stop", "chunkColumnLoad"])(
    "preserves an observed terminal error when %s removal reenters abort",
    async (event) => {
      const run = await controlledMove();
      EventEmitter.prototype.on.call(run.sim.bot, "removeListener", (removed: string) => {
        if (removed === event) run.controller.abort();
      });
      emitSdk(run.sim.bot, "path_update", { status: "timeout", path: [], context: run.context });
      await run.moving;
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      expect(observerEvents.map((name) => run.sim.bot.listeners(name))).toEqual(
        run.connectedListeners,
      );
      expect(run.sim.bot.pathfinder.goal).toBeNull();
    },
  );

  it.each(["physicsTick", "goal_updated", "path_reset", "path_stop", "chunkColumnLoad"])(
    "fences the exact session and still removes other observers when %s removal throws",
    async (event) => {
      const run = await controlledMove();
      EventEmitter.prototype.on.call(run.sim.bot, "removeListener", (removed: string) => {
        if (removed === event) throw new Error("observer removal unavailable");
      });
      emitSdk(run.sim.bot, "path_update", { status: "noPath", path: [], context: run.context });
      await run.moving;
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      await expect(run.adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
      expect(observerEvents.map((name) => run.sim.bot.listenerCount(name))).toEqual([
        1, 1, 1, 0, 0, 1,
      ]);
    },
  );

  it("stops a continuation and cancels the queued next action without replay", async () => {
    const run = await controlledSimulation();
    const port = new FakeMinecraftPort();
    port.moveTo = run.adapter.moveTo.bind(run.adapter);
    const executor = new ActionExecutor(
      port,
      {
        evaluate: () => ({ kind: "allow" }),
        evaluatePermanent: () => ({ kind: "allow" }),
      },
      new ConfirmationStore(),
      () => "TestOwner",
    );
    const context = { spawn: { x: 0, y: 64, z: 0 }, owner: { x: 0, y: 64, z: 0 } };
    const moving = executor.execute({ kind: "move_to", position: { x: 4, y: 64, z: 0 } }, context);
    const queued = executor.execute({ kind: "jump" }, context);
    await flush();
    expect(run.goto).toHaveBeenCalledOnce();
    executor.stopAll();
    expect(await moving).toEqual({ status: "cancelled" });
    expect(await queued).toEqual({ status: "cancelled" });
    expect(port.calls.some((call) => call.method === "jump")).toBe(false);
    expect(run.sim.bot.pathfinder.goal).toBeNull();
    expect(run.goto).toHaveBeenCalledOnce();
  });

  it.each(["timeout", "noPath", "reset", "goal", "context"])(
    "does not wash a same-stack %s invalidation after arrival resolves the internal waiter",
    async (change) => {
      const run = await controlledMove();
      try {
        expect(run.outcome()).toBe("pending");
        // Adversarial SDK boundary only: inject a fresh pose, not a navigation
        // oracle or a claim that simulation/server physics reached this position.
        Object.assign(run.sim.bot.entity.position, { x: 4.5, y: 64, z: 0.5 });
        emitSdk(run.sim.bot, "physicsTick");
        // No await: the waiter resolved, but its continuation has not resumed.
        if (change === "goal") run.sim.bot.pathfinder.setGoal(new goals.GoalNear(8, 64, 0, 1));
        else if (change === "reset") emitSdk(run.sim.bot, "path_reset", "block_updated");
        else
          emitSdk(run.sim.bot, "path_update", {
            status: change === "context" ? "partial" : change,
            path: [],
            context: change === "context" ? {} : run.context,
          });
        await flush();
        expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
        expect(run.goto).toHaveBeenCalledOnce();
      } finally {
        run.controller.abort();
        await run.moving;
      }
    },
  );

  it("invalidates the original search when SDK setGoal reuses the same goal object", async () => {
    const run = await controlledMove();
    try {
      expect(run.outcome()).toBe("pending");
      const originalGoal = run.sim.bot.pathfinder.goal;
      expect(originalGoal).not.toBeNull();
      run.sim.bot.pathfinder.setGoal(originalGoal);
      await flush();
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      expect(run.sim.goalStarts).toBe(2); // one owned start, one external reset
      expect(run.goto).toHaveBeenCalledOnce();
    } finally {
      run.controller.abort();
      await run.moving;
    }
  });

  it("rejects an observed terminal between the final arrival read and owned motion release", async () => {
    const run = await controlledMove();
    try {
      Object.assign(run.sim.bot.entity.position, { x: 4.5, y: 64, z: 0.5 });
      emitSdk(run.sim.bot, "physicsTick");
      // The internal await resumes first; this event is later but still before
      // abortable releases the owned motion and removes its observers.
      queueMicrotask(() =>
        emitSdk(run.sim.bot, "path_update", {
          status: "timeout",
          path: [],
          context: run.context,
        }),
      );
      await flush();
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      expect(run.goto).toHaveBeenCalledOnce();
    } finally {
      run.controller.abort();
      await run.moving;
    }
  });

  it.each(["movements", "new-search", "chunk"])(
    "invalidates a pending continuation on SDK silent reset input %s without another tick",
    async (change) => {
      const run = await controlledMove();
      try {
        expect(run.outcome()).toBe("pending");
        if (change === "movements")
          run.sim.bot.pathfinder.setMovements(run.sim.bot.pathfinder.movements);
        else if (change === "new-search")
          run.sim.bot.pathfinder.getPathTo(
            run.sim.bot.pathfinder.movements,
            new goals.GoalNear(8, 64, 0, 1),
          );
        else emitSdk(run.sim.bot, "chunkColumnLoad", { x: 16, z: 0 });
        await flush();
        expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
        expect(run.goto).toHaveBeenCalledOnce();
      } finally {
        run.controller.abort();
        await run.moving;
      }
    },
  );

  it("does not replace the active motion search while snapshot probes a visible fish dry route", async () => {
    const run = await controlledMove();
    try {
      const fish = run.sim.addEntity(17, "salmon", 6.5, 64, 0.5);
      fish.type = "mob";
      const snapshot = await run.adapter.snapshot("TestOwner");
      expect(snapshot.nearbyEntities).toContainEqual(
        expect.objectContaining({ id: 17, kind: "salmon" }),
      );
      await flush();
      expect(run.outcome()).toBe("pending");
      expect(run.goto).toHaveBeenCalledOnce();
      expect(run.sim.bot.pathfinder.goal).not.toBeNull();
    } finally {
      run.controller.abort();
      await run.moving;
    }
  });

  it("keeps a retired reset wrapper inert instead of clearing a later motion's controls", async () => {
    const run = await controlledMove();
    const retired = run.sim.bot.pathfinder.setMovements;
    run.controller.abort();
    await run.moving;
    run.sim.bot.setControlState("forward", true);
    try {
      expect(() => retired.call(run.sim.bot.pathfinder, run.sim.bot.pathfinder.movements)).toThrow(
        expect.objectContaining({ name: "AbortError" }),
      );
      expect(run.sim.bot.controlState.forward).toBe(true);
    } finally {
      run.sim.bot.clearControlStates();
    }
  });

  it("fences observer removal failure even when a listener throws undefined", async () => {
    const run = await controlledMove();
    EventEmitter.prototype.on.call(run.sim.bot, "removeListener", (removed: string) => {
      if (removed === "physicsTick") throw undefined;
    });
    emitSdk(run.sim.bot, "path_update", { status: "timeout", path: [], context: run.context });
    await run.moving;
    expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
    await expect(run.adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
  });

  it("invalidates the owned search when real GoalFollow.hasChanged reports target movement", async () => {
    const run = await controlledMove(undefined, true);
    const goal = run.sim.bot.pathfinder.goal;
    try {
      expect(goal).not.toBeNull();
      const owner = run.sim.bot.players.TestOwner?.entity;
      expect(owner).toBeDefined();
      Object.assign(owner!.position, { x: 8, y: 64, z: 0 });
      expect(goal!.hasChanged()).toBe(true);
      await flush();
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      expect(Object.hasOwn(goal!, "hasChanged")).toBe(false);
      expect(run.goto).toHaveBeenCalledOnce();
    } finally {
      run.controller.abort();
      await run.moving;
    }
  });

  it.each(["abort", "terminal"])(
    "restores exact reset API descriptors after %s",
    async (finish) => {
      const run = await controlledMove();
      const goal = run.sim.bot.pathfinder.goal;
      if (finish === "abort") run.controller.abort();
      else
        emitSdk(run.sim.bot, "path_update", { status: "timeout", path: [], context: run.context });
      await run.moving;
      expect(
        ["getPathTo", "setMovements", "stop"].map((name) =>
          Object.getOwnPropertyDescriptor(run.sim.bot.pathfinder, name),
        ),
      ).toEqual(run.resetDescriptors);
      expect(Object.hasOwn(goal!, "hasChanged")).toBe(false);
    },
  );

  it("does not overwrite a replacement reset method while fencing the old owned session", async () => {
    const run = await controlledMove();
    const replacement = () => ({ status: "noPath" as const, path: [] });
    Object.defineProperty(run.sim.bot.pathfinder, "getPathTo", {
      value: replacement,
      configurable: true,
      writable: true,
    });
    run.controller.abort();
    await run.moving;
    expect(run.sim.bot.pathfinder.getPathTo).toBe(replacement);
    await expect(run.adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
  });

  it("fences a failed method restoration and leaves its retained wrapper inert", async () => {
    const run = await controlledMove();
    const original = run.resetDescriptors[1]!.value;
    const define = Object.defineProperty;
    const fault = vi
      .spyOn(Object, "defineProperty")
      .mockImplementation((owner, name, descriptor) => {
        if (
          owner === run.sim.bot.pathfinder &&
          name === "setMovements" &&
          descriptor.value === original
        )
          throw new Error("method restoration unavailable");
        return define(owner, name, descriptor);
      });
    try {
      emitSdk(run.sim.bot, "path_update", { status: "noPath", path: [], context: run.context });
      await run.moving;
      expect(run.outcome()).toBe("NavigationArrivalNotConfirmed");
      await expect(run.adapter.snapshot("TestOwner")).rejects.toThrow("not connected");
      expect(() => run.sim.bot.pathfinder.setMovements(run.sim.bot.pathfinder.movements)).toThrow(
        expect.objectContaining({ name: "AbortError" }),
      );
    } finally {
      fault.mockRestore();
    }
  });

  it("characterizes real SDK chunk-adjacency reset of empty partial without a path_reset notification", async () => {
    const sim = simulation();
    sim.bot.loadPlugin(pathfinder);
    safeMovement(sim.bot);
    sim.starveFirstSearchTick();
    let sdkSettled = false;
    const moving = sim.bot.pathfinder.goto(new goals.GoalNear(4, 64, 0, 1)).then(() => {
      sdkSettled = true;
    });
    await sim.tick();
    await vi.waitFor(() => expect(sdkSettled).toBe(true));
    await moving;
    expect(sim.paths[0]).toMatchObject({ status: "partial", nodes: 0 });
    const context = sim.paths[0]!.context as { visitedChunks: Set<string> };
    expect(context.visitedChunks).toBeInstanceOf(Set);
    // Seed the SDK handler's explicit adjacency precondition. This is a state
    // fixture, not evidence that the starved frontier naturally visited a chunk.
    context.visitedChunks.add("0,0");
    let resets = 0;
    sim.bot.on("path_reset", () => {
      resets++;
    });
    const searches = vi.spyOn(sim.bot.pathfinder, "getPathTo");
    emitSdk(sim.bot, "chunkColumnLoad", { x: 16, z: 0 });
    expect(resets).toBe(0);
    await sim.tick();
    expect(searches).toHaveBeenCalledOnce();
    expect(sim.paths.at(-1)?.context).not.toBe(context);
    expect(sim.goalStarts).toBe(1);
  });

  it("retires an actual empty-partial adapter search on chunk adjacency before SDK can create another search", async () => {
    const { sim, adapter } = await connectedSimulation();
    sim.starveFirstSearchTick();
    const sdkGoto = sim.bot.pathfinder.goto.bind(sim.bot.pathfinder);
    let sdkSettled = false;
    const goto = vi.spyOn(sim.bot.pathfinder, "goto").mockImplementation((goal) =>
      sdkGoto(goal).then(() => {
        sdkSettled = true;
      }),
    );
    const moving = adapter.moveTo({ x: 4, y: 64, z: 0 }, new AbortController().signal).then(
      () => "completed",
      (error: Error) => error.name,
    );
    await vi.waitFor(() => expect(goto).toHaveBeenCalledOnce());
    await sim.tick();
    await vi.waitFor(() => expect(sdkSettled).toBe(true));
    expect(sim.paths[0]).toMatchObject({ status: "partial", nodes: 0 });
    const context = sim.paths[0]!.context as { visitedChunks: Set<string> };
    expect(context.visitedChunks).toBeInstanceOf(Set);
    context.visitedChunks.add("0,0"); // same explicit SDK state precondition above
    emitSdk(sim.bot, "chunkColumnLoad", { x: 16, z: 0 });
    expect(await moving).toBe("NavigationArrivalNotConfirmed");
    expect(sim.paths).toHaveLength(1);
    expect(sim.goalStarts).toBe(1);
    expect(goto).toHaveBeenCalledOnce();
    expect(sim.bot.pathfinder.goal).toBeNull();
  });
});
