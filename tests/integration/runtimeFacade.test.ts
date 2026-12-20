import { describe, expect, it, vi } from "vitest";
import { McpLifecycle, WhiteLilyAppLifecycle, type AppRuntime } from "../../src/app.js";
import { TaskController, type ActiveTask } from "../../src/companion/taskController.js";
import type { ResolvedModelSelection } from "../../src/codex/modelCatalog.js";
import { snapshotDiagnosticActionCapability } from "../../src/diagnostics/diagnosticManifest.js";
import type { McpReadinessSnapshot } from "../../src/mcp/mcpReadiness.js";
import type { RunningMcpServer } from "../../src/mcp/mcpServer.js";
import { MineflayerBridgeError } from "../../src/minecraft/mineflayerConnection.js";
import { RuntimeFacade } from "../../src/runtime/runtimeFacade.js";
import type { LegacyMaintenanceCommitInput } from "../../src/resources/legacyMaintenanceReviewTypes.js";
import type { RuntimeEvent } from "../../src/runtime/runtimeEvents.js";
import type { ActionCapabilitySnapshot } from "../../src/runtime/runtimeEvents.js";
import type { TaskBudgetSnapshot, TaskStopReason } from "../../src/safety/taskBudget.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function inactiveBudget(): TaskBudgetSnapshot {
  return {
    active: false,
    stopReason: null,
    limits: {
      maxToolCalls: 64,
      maxBlockChanges: 256,
      maxHorizontalTravel: 1_024,
      maxDurationMs: 600_000,
      maxDangerousOperations: 8,
    },
    toolCalls: 0,
    blockChanges: 0,
    horizontalTravel: 0,
    dangerousOperations: 0,
    startedAt: null,
  };
}

function activeTaskFixture(): ActiveTask {
  return {
    id: "lease-active-fixture",
    lease: { id: "lease-active-fixture", startedAt: 1_700_000_000_000 },
    disclosure: {
      goal: "Build safely",
      expectedActions: ["place"],
      limits: { ...inactiveBudget().limits },
      stopCondition: "Build complete",
    },
    startedAt: "2023-11-14T22:13:20.000Z",
  };
}

function activeBudgetFixture(): TaskBudgetSnapshot {
  return {
    ...inactiveBudget(),
    active: true,
    startedAt: 1_700_000_000_000,
  };
}

function resourceGoalFixture() {
  return {
    itemName: "bread",
    count: 3,
    origin: "self_craft" as const,
    maintenance: "restore_crop" as const,
  };
}

const readyActionAccess = {
  snapshot: () => ({
    state: "ready" as const,
    workspaceVersion: "workspace-1",
    mcpListening: true as const,
    discoveredToolCount: 15,
  }),
  subscribe: () => () => undefined,
};

function realActionRuntime(readiness: McpReadinessSnapshot) {
  let closeServer!: () => void;
  const closed = new Promise<void>((resolve) => {
    closeServer = resolve;
  });
  let serverStops = 0;
  const server: RunningMcpServer = {
    host: "127.0.0.1",
    port: 32123,
    url: "http://127.0.0.1:32123/mcp",
    closed,
    stop: async () => {
      serverStops += 1;
      closeServer();
    },
  };
  const mcp = new McpLifecycle({} as never, {
    workspaceVersion: "workspace-1",
    startServer: async () => server,
    verify: async () => readiness,
  });
  let modelSwitches = 0;
  const appRuntime: AppRuntime = {
    preferredModel: "gpt-5.6-terra",
    minecraft: { connect: async () => undefined, disconnect: async () => undefined },
    mcp,
    codex: {
      assertChatGptLogin: async () => undefined,
      start: async () => undefined,
      listModels: async () => ["gpt-5.6-terra"],
      stop: async () => undefined,
    },
    selectModel: () => "gpt-5.6-terra",
    switchModel: async (_selection, commitPreference) => {
      modelSwitches += 1;
      await commitPreference();
    },
    companion: {
      start: async () => undefined,
      switchModel: async (_selection, commitPreference) => commitPreference(),
      stop: async () => undefined,
    },
    executor: { stopAll: () => undefined },
  };
  const lifecycle = new WhiteLilyAppLifecycle(appRuntime);
  const runtime = new RuntimeFacade({
    lifecycle,
    actions: {
      snapshot: () => mcp.snapshot(),
      subscribe: (listener) => mcp.subscribe(listener),
    },
    codex: { model: () => "gpt-5.6-terra" },
    switchModel: (selection, commitPreference) =>
      appRuntime.switchModel(selection, commitPreference),
  });
  return {
    runtime,
    serverStops: () => serverStops,
    modelSwitches: () => modelSwitches,
  };
}

let minecraftAccessorReads = 0;
const accessorBackedOwnerOffline = { kind: "owner_offline" };
Object.defineProperty(accessorBackedOwnerOffline, "username", {
  enumerable: true,
  get: () => {
    minecraftAccessorReads += 1;
    return "owner";
  },
});
const nonEnumerableOwnerOnline = { kind: "owner_online" };
Object.defineProperty(nonEnumerableOwnerOnline, "username", {
  enumerable: false,
  value: "owner",
});
const inheritedDeathEvent = Object.assign(Object.create({ inherited: true }) as object, {
  kind: "death",
});

const malformedMinecraftCases: ReadonlyArray<readonly [string, unknown]> = [
  ["connected reason has the wrong type", { kind: "connected", reason: 42 }],
  ["connected reason exceeds its bound", { kind: "connected", reason: "r".repeat(257) }],
  ["disconnected has an extra field", { kind: "disconnected", extra: true }],
  ["bridge_failed is missing its code", { kind: "bridge_failed" }],
  ["bridge_failed has an unknown code", { kind: "bridge_failed", code: "PRIVATE_BRIDGE_ERROR" }],
  [
    "bridge_failed has an extra field",
    { kind: "bridge_failed", code: "MINECRAFT_BRIDGE_REQUIRED", privatePath: "C:\\private" },
  ],
  ["connection_failed is missing its code", { kind: "connection_failed" }],
  [
    "connection_failed has an unknown code",
    { kind: "connection_failed", code: "PRIVATE_CONNECTION_FAILURE" },
  ],
  [
    "connection_failed has an extra field",
    {
      kind: "connection_failed",
      code: "MINECRAFT_RECONNECT_EXHAUSTED",
      privatePath: "C:\\private",
    },
  ],
  ["world_changed has a symbol field", { kind: "world_changed", [Symbol("private")]: true }],
  ["chat has a non-string message", { kind: "chat", username: "owner", message: 42 }],
  ["chat username exceeds its bound", { kind: "chat", username: "u".repeat(65), message: "hi" }],
  [
    "chat message exceeds its bound",
    { kind: "chat", username: "owner", message: "m".repeat(4_097) },
  ],
  ["owner_online has a non-enumerable username", nonEnumerableOwnerOnline],
  ["owner_offline has an accessor username", accessorBackedOwnerOffline],
  ["death has a custom prototype", inheritedDeathEvent],
  [
    "hostile_close has an extra field",
    {
      kind: "hostile_close",
      entityId: 1,
      entityKind: "zombie",
      position: { x: 0, y: 64, z: 0 },
      extra: true,
    },
  ],
  [
    "hostile_nearby has a non-finite entity ID",
    {
      kind: "hostile_nearby",
      entityId: Number.POSITIVE_INFINITY,
      entityKind: "zombie",
      position: { x: 0, y: 64, z: 0 },
    },
  ],
  [
    "hostile_nearby entity kind exceeds its bound",
    {
      kind: "hostile_nearby",
      entityId: 1,
      entityKind: "z".repeat(129),
      position: { x: 0, y: 64, z: 0 },
    },
  ],
  [
    "hostile_nearby has a non-finite Vec3",
    {
      kind: "hostile_nearby",
      entityId: 1,
      entityKind: "zombie",
      position: { x: 0, y: Number.NaN, z: 0 },
    },
  ],
] as const;

function createRuntimeFacadeHarness() {
  const cleanup: string[] = [];
  const stopReasons: TaskStopReason[] = [];
  const runtime = new RuntimeFacade({
    lifecycle: {
      start: async () => undefined,
      stop: async () => {
        cleanup.push("executor", "minecraft", "codex", "mcp");
      },
    },
    task: {
      current: () => null,
      budget: inactiveBudget,
      stop: (reason) => {
        stopReasons.push(reason);
        cleanup.push("task");
      },
    },
  });
  return { runtime, stopReasons, cleanupOrder: () => [...cleanup] };
}

describe("RuntimeFacade", () => {
  it("forwards only the explicit private legacy maintenance port and maps absent port without writes", async () => {
    const absent = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
    });
    const input = {
      previewId: "1".repeat(32),
      rowToken: "2".repeat(32),
      decision: "release_legacy" as const,
      acknowledgement: "released_is_not_restored" as const,
    };
    expect(await absent.previewLegacyMaintenance({})).toEqual({
      status: "unavailable",
      reason: "LEGACY_REVIEW_UNAVAILABLE",
    });
    expect(await absent.commitLegacyMaintenance(input)).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_UNAVAILABLE",
    });
    await expect(
      absent.cancelLegacyMaintenance({ previewId: input.previewId }),
    ).resolves.toBeUndefined();
    const calls: unknown[] = [];
    const dependencies = {
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      legacyMaintenanceReview: {
        preview: async (value: { cursor?: string }) => {
          calls.push(value);
          return { status: "empty" as const };
        },
        commit: async (value: LegacyMaintenanceCommitInput) => {
          calls.push(value);
          return { status: "rejected" as const, reason: "LEGACY_REVIEW_NOT_IDLE" as const };
        },
        cancel: async (value: { previewId: string }) => {
          calls.push(value);
        },
      },
    };
    const runtime = new RuntimeFacade(dependencies);
    expect(await runtime.previewLegacyMaintenance({})).toEqual({ status: "empty" });
    expect(await runtime.commitLegacyMaintenance(input)).toEqual({
      status: "rejected",
      reason: "LEGACY_REVIEW_NOT_IDLE",
    });
    await runtime.cancelLegacyMaintenance({ previewId: input.previewId });
    expect(calls).toEqual([{}, input, { previewId: input.previewId }]);
  });
  it("publishes a sanitized queue projection and updates its public task goal", () => {
    const listeners = new Set<() => void>();
    let items: Array<{
      id: string;
      index: number;
      kind: "jump";
      summary: string;
      status: "waiting" | "cancelled";
      retryCount: number;
      enqueuedAt: string;
      reason?: string;
    }> = [
      {
        id: "private-queue-id",
        index: 1,
        kind: "jump" as const,
        summary: "跳一下",
        status: "waiting" as const,
        retryCount: 0,
        enqueuedAt: "2026-08-15T00:00:00.000Z",
      },
    ];
    const task = activeTaskFixture();
    const events: RuntimeEvent[] = [];
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
      actionQueue: {
        snapshot: () => ({ items }),
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      createPublicTaskId: () => "task_public",
    });
    runtime.subscribe((event) => events.push(event));

    expect(runtime.snapshot().actionQueue).toEqual({
      goal: "Build safely",
      items: [
        {
          index: 1,
          kind: "jump",
          summary: "跳一下",
          status: "waiting",
          retryCount: 0,
          enqueuedAt: "2026-08-15T00:00:00.000Z",
        },
      ],
    });
    expect(JSON.stringify(runtime.snapshot().actionQueue)).not.toContain("private-queue-id");

    items = [{ ...items[0]!, status: "cancelled", reason: "owner_stop" }];
    for (const listener of listeners) listener();

    expect(events.at(-1)).toMatchObject({
      kind: "action_queue",
      actionQueue: { items: [{ status: "cancelled", reason: "owner_stop" }] },
    });
  });

  it("retains a real MCP readiness failure for diagnostics until a fresh runtime starts", async () => {
    const failed = realActionRuntime({
      state: "failed",
      listening: true,
      discoveredToolCount: 14,
      errorCode: "missing_tools",
    });
    const events: RuntimeEvent[] = [];
    failed.runtime.subscribe((event) => events.push(event));

    await expect(failed.runtime.start()).rejects.toMatchObject({
      name: "ActionCapabilityError",
      code: "missing_tools",
    });

    const failedSnapshot = failed.runtime.snapshot();
    expect(failedSnapshot).toMatchObject({
      lifecycle: "failed",
      minecraft: { state: "disconnected", sessionId: null },
      codex: { state: "failed", model: null },
      actions: {
        state: "failed",
        workspaceVersion: "workspace-1",
        mcpListening: false,
        discoveredToolCount: 14,
        errorCode: "missing_tools",
      },
      task: null,
      lastError: { code: "MCP_TOOL_CATALOG_INVALID" },
    });
    expect(snapshotDiagnosticActionCapability(failedSnapshot.actions)).toEqual({
      workspaceVersion: "workspace-1",
      state: "failed",
      mcpListening: false,
      discoveredToolCount: 14,
      errorCode: "missing_tools",
    });
    const actionEvents = events.filter((event) => event.kind === "actions");
    expect(actionEvents.map((event) => event.state?.state ?? null)).toEqual(["starting", "failed"]);
    expect(actionEvents.map((event) => event.revision)).toEqual(
      actionEvents.map((_event, index) => actionEvents[0]!.revision + index),
    );
    await failed.runtime.stop("process_exit");
    expect(failed.runtime.snapshot().actions).toEqual(failedSnapshot.actions);
    await expect(
      failed.runtime.switchModel(
        { modelId: "gpt-5.6-luna", reasoningEffort: "medium" },
        async () => undefined,
      ),
    ).rejects.toThrow("Runtime is not running");
    expect(failed.modelSwitches()).toBe(0);
    expect(failed.serverStops()).toBe(1);

    const fresh = realActionRuntime({
      state: "ready",
      listening: true,
      discoveredToolCount: 15,
      errorCode: null,
    });
    const freshEvents: RuntimeEvent[] = [];
    fresh.runtime.subscribe((event) => freshEvents.push(event));
    expect(fresh.runtime.snapshot().actions).toBeNull();

    await fresh.runtime.start();
    expect(
      freshEvents.filter((event) => event.kind === "actions").map((event) => event.state?.state),
    ).toEqual(["starting", "ready"]);
    await fresh.runtime.stop("process_exit");
    expect(fresh.runtime.snapshot()).toMatchObject({ lifecycle: "stopped", actions: null });
    expect(fresh.serverStops()).toBe(1);
  });

  it("publishes starting and ready action capability transitions while starting", async () => {
    let actions: ActionCapabilitySnapshot | null = null;
    let publishActions: ((snapshot: ActionCapabilitySnapshot | null) => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => {
          actions = { state: "starting", workspaceVersion: "workspace-1" };
          publishActions?.(actions);
          actions = {
            state: "ready",
            workspaceVersion: "workspace-1",
            mcpListening: true,
            discoveredToolCount: 15,
          };
          publishActions?.(actions);
        },
        stop: async () => undefined,
      },
      actions: {
        snapshot: () => actions,
        subscribe: (listener) => {
          publishActions = listener;
          return () => {
            publishActions = undefined;
          };
        },
      },
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    expect(runtime.snapshot().actions).toBeNull();
    await runtime.start();

    expect(runtime.snapshot().actions).toEqual({
      state: "ready",
      workspaceVersion: "workspace-1",
      mcpListening: true,
      discoveredToolCount: 15,
    });
    expect(events.filter((event) => event.kind === "actions")).toEqual([
      expect.objectContaining({
        kind: "actions",
        state: { state: "starting", workspaceVersion: "workspace-1" },
      }),
      expect.objectContaining({
        kind: "actions",
        state: {
          state: "ready",
          workspaceVersion: "workspace-1",
          mcpListening: true,
          discoveredToolCount: 15,
        },
      }),
    ]);
  });

  it("keeps a pre-existing action source hidden while idle and adopts it on start", async () => {
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      actions: readyActionAccess,
    });

    expect(runtime.snapshot().actions).toBeNull();
    await runtime.start();
    expect(runtime.snapshot().actions).toEqual(readyActionAccess.snapshot());
  });

  it("requires ready actions for a model switch and preserves the ready snapshot", async () => {
    let actions: ActionCapabilitySnapshot | null = null;
    let publishActions: ((snapshot: ActionCapabilitySnapshot | null) => void) | undefined;
    let delegated = 0;
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      actions: {
        snapshot: () => actions,
        subscribe: (listener) => {
          publishActions = listener;
          return () => {
            publishActions = undefined;
          };
        },
      },
      switchModel: async (_selection, commitPreference) => {
        delegated += 1;
        await commitPreference();
      },
    });
    await runtime.start();

    await expect(
      runtime.switchModel(
        { modelId: "gpt-5.6-luna", reasoningEffort: "medium" },
        async () => undefined,
      ),
    ).rejects.toThrow("Minecraft actions are unavailable");
    expect(delegated).toBe(0);

    actions = {
      state: "ready",
      workspaceVersion: "workspace-1",
      mcpListening: true,
      discoveredToolCount: 15,
    };
    publishActions?.(actions);
    const before = runtime.snapshot().actions;
    await runtime.switchModel(
      { modelId: "gpt-5.6-luna", reasoningEffort: "medium" },
      async () => undefined,
    );

    expect(delegated).toBe(1);
    expect(runtime.snapshot().actions).toEqual(before);
  });

  it("accepts a bounded provider-qualified model ID during startup", async () => {
    const events: RuntimeEvent[] = [];
    const runtime = new RuntimeFacade({
      initialRevision: 40,
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      codex: { model: () => "provider:model" },
    });
    runtime.subscribe((event) => events.push(event));

    await runtime.start();

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "running",
      codex: { state: "ready", model: "provider:model" },
    });
    const revisions = events.map((event) => event.revision);
    expect(revisions).toEqual(revisions.map((_revision, index) => 41 + index));
    expect(events).toContainEqual(
      expect.objectContaining({
        kind: "codex",
        state: { state: "ready", model: "provider:model" },
      }),
    );
  });

  it("publishes only the committed model after a live companion switch", async () => {
    const order: string[] = [];
    const selection: ResolvedModelSelection = {
      modelId: "gpt-5.6-luna",
      reasoningEffort: "high",
    };
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      codex: { model: () => "gpt-5.6-terra" },
      actions: readyActionAccess,
      switchModel: async (next, commitPreference) => {
        order.push(`switch:${next.modelId}:${next.reasoningEffort}`);
        await commitPreference();
        order.push("switched");
      },
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.start();
    const before = runtime.snapshot();
    events.length = 0;

    await runtime.switchModel(selection, async () => {
      order.push("commit");
    });

    expect(order).toEqual(["switch:gpt-5.6-luna:high", "commit", "switched"]);
    expect(runtime.snapshot()).toEqual({
      ...before,
      revision: before.revision + 1,
      codex: { state: "ready", model: "gpt-5.6-luna" },
    });
    expect(events).toEqual([
      {
        kind: "codex",
        revision: before.revision + 1,
        state: { state: "ready", model: "gpt-5.6-luna" },
      },
    ]);
  });

  it("keeps the running snapshot unchanged when live model preference commit fails", async () => {
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      codex: { model: () => "gpt-5.6-terra" },
      actions: readyActionAccess,
      switchModel: async (_selection, commitPreference) => commitPreference(),
    });
    await runtime.start();
    const before = runtime.snapshot();
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    await expect(
      runtime.switchModel({ modelId: "gpt-5.6-luna", reasoningEffort: "medium" }, async () => {
        throw new Error("stale preference");
      }),
    ).rejects.toThrow("stale preference");

    expect(runtime.snapshot()).toEqual(before);
    expect(events).toEqual([]);
  });

  it("rejects model switching unless the runtime is running", async () => {
    let delegated = false;
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      switchModel: async (_selection, commitPreference) => {
        delegated = true;
        await commitPreference();
      },
    });
    const before = runtime.snapshot();

    await expect(
      runtime.switchModel(
        { modelId: "gpt-5.6-luna", reasoningEffort: "medium" },
        async () => undefined,
      ),
    ).rejects.toThrow("Runtime is not running");

    expect(delegated).toBe(false);
    expect(runtime.snapshot()).toEqual(before);
  });

  it("forwards a memory-scope change without changing the Minecraft lifecycle", () => {
    const scopes: unknown[] = [];
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      memory: { setScope: (scope) => scopes.push(scope) },
    });

    runtime.setMemoryScope({ mode: "layered", worldId: "world-a" });

    expect(scopes).toEqual([{ mode: "layered", worldId: "world-a" }]);
    expect(runtime.snapshot().minecraft).toEqual({ state: "disconnected", sessionId: null });
  });
  it("publishes strictly increasing revisions and snapshots the latest public revision", async () => {
    const harness = createRuntimeFacadeHarness();
    const revisions: Array<number | undefined> = [];
    harness.runtime.subscribe((event) => {
      revisions.push((event as RuntimeEvent & { revision?: number }).revision);
    });

    await harness.runtime.start();

    expect(revisions).toEqual([1, 2, 3, 4, 5]);
    expect((harness.runtime.snapshot() as { revision?: number }).revision).toBe(5);
  });

  it("fails closed instead of publishing an unsafe revision after exhaustion", async () => {
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      initialRevision: Number.MAX_SAFE_INTEGER,
    } as ConstructorParameters<typeof RuntimeFacade>[0]);
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    await expect(runtime.start()).rejects.toThrow(/revision/iu);

    expect(events).toEqual([]);
    expect(runtime.snapshot()).toMatchObject({
      revision: Number.MAX_SAFE_INTEGER,
      lifecycle: "failed",
      lastError: {
        code: "RUNTIME_REVISION_EXHAUSTED",
        message: "Runtime revision is exhausted",
      },
    });
  });

  it.each([
    {
      operation: "start",
      initialRevision: Number.MAX_SAFE_INTEGER - 1,
      expectedEventRevisions: [Number.MAX_SAFE_INTEGER],
    },
    {
      operation: "start",
      initialRevision: Number.MAX_SAFE_INTEGER,
      expectedEventRevisions: [],
    },
    {
      operation: "stop",
      initialRevision: Number.MAX_SAFE_INTEGER - 1,
      expectedEventRevisions: [Number.MAX_SAFE_INTEGER],
    },
    {
      operation: "stop",
      initialRevision: Number.MAX_SAFE_INTEGER,
      expectedEventRevisions: [],
    },
  ] as const)(
    "$operation fails closed without an unhandled rejection from revision $initialRevision",
    async ({ operation, initialRevision, expectedEventRevisions }) => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", onUnhandled);
      let cleanupCalls = 0;
      const runtime = new RuntimeFacade({
        initialRevision,
        lifecycle: {
          start: async () => undefined,
          stop: async () => {
            cleanupCalls += 1;
          },
        },
      });
      const events: RuntimeEvent[] = [];
      runtime.subscribe((event) => events.push(event));

      try {
        const operationPromise =
          operation === "start" ? runtime.start() : runtime.stop("process_exit");
        await expect(operationPromise).rejects.toThrow(/revision/iu);
        await new Promise<void>((resolve) => setImmediate(resolve));

        expect(unhandled).toEqual([]);
        expect(cleanupCalls).toBe(1);
        expect(events.map((event) => event.revision)).toEqual(expectedEventRevisions);
        expect(events.every((event) => Number.isSafeInteger(event.revision))).toBe(true);
        expect(runtime.snapshot()).toMatchObject({
          revision: Number.MAX_SAFE_INTEGER,
          lifecycle: "failed",
          lastError: {
            code: "RUNTIME_REVISION_EXHAUSTED",
          },
        });
      } finally {
        process.off("unhandledRejection", onUnhandled);
      }
    },
  );

  it.each([
    ["MINECRAFT_RECONNECT_EXHAUSTED", "Minecraft reconnect attempts were exhausted"],
    ["MINECRAFT_TRANSPORT_FENCE_FAILED", "Minecraft transport could not be safely isolated"],
  ] as const)(
    "fails a running task and lifecycle exactly once on terminal %s",
    async (code, message) => {
      let minecraftListener: ((event: { kind: string; code?: string }) => void) | undefined;
      let lifecycleStops = 0;
      let taskFailures = 0;
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => undefined,
          stop: async () => {
            lifecycleStops += 1;
          },
        },
        task: {
          current: () => activeTaskFixture(),
          budget: activeBudgetFixture,
          stop: () => undefined,
          failClosed: () => {
            taskFailures += 1;
          },
        },
        minecraft: {
          subscribe: (listener) => {
            minecraftListener = listener as typeof minecraftListener;
            return () => {
              minecraftListener = undefined;
            };
          },
        },
      });
      const events: RuntimeEvent[] = [];
      runtime.subscribe((event) => events.push(event));
      await runtime.start();

      minecraftListener?.({ kind: "connection_failed", code });
      minecraftListener?.({ kind: "connection_failed", code });
      await runtime.stop("process_exit");

      expect(runtime.snapshot()).toMatchObject({
        lifecycle: "failed",
        minecraft: { state: "disconnected", sessionId: null },
        task: null,
        lastError: { code, message },
      });
      expect(taskFailures).toBe(1);
      expect(lifecycleStops).toBe(1);
      expect(events.filter((event) => event.kind === "error")).toEqual([
        {
          kind: "error",
          revision: expect.any(Number),
          error: { code, message },
        },
      ]);
      expect(
        snapshotDiagnosticActionCapability(
          runtime.snapshot().actions,
          runtime.snapshot().lastError,
        ),
      ).toEqual({
        workspaceVersion: null,
        state: "failed",
        mcpListening: false,
        discoveredToolCount: 0,
        errorCode: code,
      });
    },
  );

  it("publishes ordered startup and stop state", async () => {
    const harness = createRuntimeFacadeHarness();
    const states: string[] = [];
    harness.runtime.subscribe((event) => {
      if (event.kind === "lifecycle") states.push(event.state);
    });

    await harness.runtime.start();
    await harness.runtime.stop("owner_stop");

    expect(states).toEqual(["starting", "running", "stopping", "stopped"]);
  });

  it("forwards desktop owner messages only while running and reads the transcript through its dependency", async () => {
    const entries = [{ role: "owner" as const, text: "在吗", at: 1_000 }];
    const ownerMessage = { submit: vi.fn((_text: string) => true) };
    const transcript = { read: vi.fn(() => entries) };
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: { current: () => null, budget: inactiveBudget, stop: () => undefined },
      ownerMessage,
      transcript,
    });

    expect(runtime.submitOwnerMessage("太早了")).toBe(false);
    expect(ownerMessage.submit).not.toHaveBeenCalled();
    expect(runtime.readTranscript()).toEqual(entries);
    expect(transcript.read).toHaveBeenCalledTimes(1);

    await runtime.start();
    expect(runtime.snapshot().lifecycle).toBe("running");
    expect(runtime.submitOwnerMessage("在吗")).toBe(true);
    expect(ownerMessage.submit).toHaveBeenCalledWith("在吗");

    await runtime.stop("owner_stop");
    expect(runtime.snapshot().lifecycle).toBe("stopped");
    ownerMessage.submit.mockClear();
    expect(runtime.submitOwnerMessage("停了吗")).toBe(false);
    expect(ownerMessage.submit).not.toHaveBeenCalled();
    expect(runtime.readTranscript()).toEqual(entries);
  });

  it("blocks desktop work while the reconnect identity check is pending", async () => {
    let emit!: (event: import("../../src/minecraft/minecraftPort.js").MinecraftEvent) => void;
    const request = vi.fn(() => true),
      submit = vi.fn(() => true),
      confirm = vi.fn(() => true);
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      minecraft: {
        subscribe(listener) {
          emit = listener;
          return () => {};
        },
      },
      task: {
        current: activeTaskFixture,
        budget: activeBudgetFixture,
        stop: () => undefined,
        status: () => "waiting_confirmation",
      },
      ownerMessage: { submit, confirm },
      recovery: { state: () => "required", request },
    });
    await runtime.start();
    emit({ kind: "connected" });
    const id = runtime.snapshot().task!.id;
    for (const kind of ["disconnected", "world_changed"] as const) {
      emit({ kind });
      expect(runtime.requestDesktopRecovery()).toBe(false);
      expect(runtime.submitOwnerMessage("过来")).toBe(false);
      expect(runtime.submitOwnerMessage("!allow 1", id)).toBe(false);
    }
    expect(submit).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    emit({ kind: "connected" });
    expect(runtime.submitOwnerMessage("查找")).toBe(true);
    expect(runtime.requestDesktopRecovery()).toBe(true);
  });
  it("only offers desktop recovery for a running service with a recoverable state", async () => {
    let state: "required" | "recovering" | "failed" | undefined = "required";
    const request = vi.fn(() => true);
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      recovery: { state: () => state, request },
    });
    expect(runtime.desktopRecoveryState()).toBeUndefined();
    expect(runtime.requestDesktopRecovery()).toBe(false);
    await runtime.start();
    expect(runtime.desktopRecoveryState()).toBe("required");
    expect(runtime.requestDesktopRecovery()).toBe(true);
    state = "recovering";
    expect(runtime.requestDesktopRecovery()).toBe(false);
    state = "failed";
    expect(runtime.requestDesktopRecovery()).toBe(true);
    state = undefined;
    expect(runtime.requestDesktopRecovery()).toBe(false);
    await runtime.stop("owner_stop");
    state = "required";
    expect(runtime.desktopRecoveryState()).toBeUndefined();
    expect(runtime.requestDesktopRecovery()).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("binds exact desktop game confirmations to the current waiting public task", async () => {
    const submit = vi.fn(() => true);
    const confirm = vi.fn(() => true);
    let status: "running" | "waiting_confirmation" = "waiting_confirmation";
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: {
        current: activeTaskFixture,
        budget: activeBudgetFixture,
        stop: () => undefined,
        status: () => status,
      },
      ownerMessage: { submit, confirm },
    });
    await runtime.start();
    const id = runtime.snapshot().task!.id;
    expect(runtime.submitOwnerMessage("!allow 1")).toBe(false);
    expect(runtime.submitOwnerMessage("!allow 1", "task_stale")).toBe(false);
    expect(runtime.submitOwnerMessage("!deny 1\n!allow 2", id)).toBe(false);
    expect(runtime.submitOwnerMessage("!allow bad", id)).toBe(false);
    expect(runtime.submitOwnerMessage("!allow 1", id)).toBe(true);
    expect(runtime.submitOwnerMessage("!deny 2", id)).toBe(true);
    status = "running";
    expect(runtime.submitOwnerMessage("!allow 1", id)).toBe(false);
    expect(confirm.mock.calls).toEqual([["!allow 1"], ["!deny 2"]]);
    expect(submit).not.toHaveBeenCalled();
    expect(runtime.submitOwnerMessage("可以")).toBe(true);
    expect(submit).toHaveBeenCalledWith("可以");
  });

  it("stops the task before executor and Minecraft cleanup", async () => {
    const harness = createRuntimeFacadeHarness();

    await harness.runtime.start();
    await harness.runtime.stop("emergency_stop");

    expect(harness.cleanupOrder()).toEqual(["task", "executor", "minecraft", "codex", "mcp"]);
    expect(harness.stopReasons).toEqual(["emergency_stop"]);
  });

  it.each(["owner_changed", "model_changed"] as const)(
    "accepts %s as a terminal task-budget reason",
    (reason) => {
      const runtime = new RuntimeFacade({
        lifecycle: { start: async () => undefined, stop: async () => undefined },
        task: {
          current: () => null,
          budget: () => ({ ...inactiveBudget(), stopReason: reason }),
          stop: () => undefined,
        },
      });

      expect(runtime.snapshot()).toMatchObject({ task: null, lastError: null });
    },
  );

  it("shares a concurrent start and emits one startup transition", async () => {
    const gate = deferred();
    let starts = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: () => {
          starts += 1;
          return gate.promise;
        },
        stop: async () => undefined,
      },
    });
    const states: string[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "lifecycle") states.push(event.state);
    });

    const first = runtime.start();
    const second = runtime.start();
    expect(second).toBe(first);
    gate.resolve();
    await Promise.all([first, second]);

    expect(starts).toBe(1);
    expect(states).toEqual(["starting", "running"]);
  });

  it("shares a start re-entered by a lifecycle listener", async () => {
    const gate = deferred();
    let starts = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: () => {
          starts += 1;
          return gate.promise;
        },
        stop: async () => undefined,
      },
    });
    let nested: Promise<void> | undefined;
    runtime.subscribe((event) => {
      if (event.kind === "lifecycle" && event.state === "starting" && !nested) {
        nested = runtime.start();
      }
    });

    const first = runtime.start();
    expect(nested).toBe(first);
    gate.resolve();
    await first;

    expect(starts).toBe(1);
  });

  it("queues a reentrant stop until every listener receives starting", async () => {
    const deliveries: string[] = [];
    let stopping: Promise<void> | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
    });
    runtime.subscribe((event) => {
      if (event.kind !== "lifecycle") return;
      deliveries.push(`first:${event.state}`);
      if (event.state === "starting") stopping = runtime.stop("process_exit");
    });
    runtime.subscribe((event) => {
      if (event.kind === "lifecycle") deliveries.push(`second:${event.state}`);
    });

    await runtime.start();
    await stopping;

    expect(deliveries).toEqual([
      "first:starting",
      "second:starting",
      "first:stopping",
      "second:stopping",
      "first:stopped",
      "second:stopped",
    ]);
    expect(runtime.snapshot().lifecycle).toBe("stopped");
  });

  it("does not publish running when a Codex-ready listener stops startup", async () => {
    const deliveries: string[] = [];
    let stopping: Promise<void> | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      codex: {
        model: () => "gpt-5.6-terra",
      },
    });
    runtime.subscribe((event) => {
      if (event.kind === "codex") {
        deliveries.push(`first:codex:${event.state.state}`);
        if (event.state.state === "ready") stopping = runtime.stop("process_exit");
      }
      if (event.kind === "lifecycle") deliveries.push(`first:lifecycle:${event.state}`);
    });
    runtime.subscribe((event) => {
      if (event.kind === "codex") deliveries.push(`second:codex:${event.state.state}`);
      if (event.kind === "lifecycle") deliveries.push(`second:lifecycle:${event.state}`);
    });

    await runtime.start();
    await stopping;

    expect(deliveries).toContain("first:codex:ready");
    expect(deliveries).toContain("second:codex:ready");
    expect(deliveries).not.toContain("first:lifecycle:running");
    expect(deliveries).not.toContain("second:lifecycle:running");
    expect(deliveries.indexOf("second:codex:ready")).toBeLessThan(
      deliveries.indexOf("first:lifecycle:stopping"),
    );
    expect(runtime.snapshot().lifecycle).toBe("stopped");
  });

  it("fences a stop during startup from later publishing running", async () => {
    const gate = deferred();
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: () => gate.promise,
        stop: async () => undefined,
      },
    });
    const states: string[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "lifecycle") states.push(event.state);
    });

    const starting = runtime.start();
    await runtime.stop("process_exit");
    gate.resolve();
    await starting;

    expect(states).toEqual(["starting", "stopping", "stopped"]);
    expect(runtime.snapshot().lifecycle).toBe("stopped");
  });

  it("publishes failed with a bounded sanitized error and delegates startup cleanup", async () => {
    let stops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => {
          throw new Error("secret=sk-test-credential C:\\Users\\Owner\\private lease-super-secret");
        },
        stop: async () => {
          stops += 1;
        },
      },
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    await expect(runtime.start()).rejects.toThrow("Runtime failed to start");

    const snapshot = runtime.snapshot();
    expect(snapshot).toMatchObject({
      lifecycle: "failed",
      minecraft: { state: "disconnected", sessionId: null },
      codex: { state: "failed", model: null },
      lastError: {
        code: "RUNTIME_START_FAILED",
        message: "Runtime failed to start",
      },
    });
    expect(stops).toBe(1);
    expect(events).toContainEqual({
      kind: "error",
      revision: 6,
      error: {
        code: "RUNTIME_START_FAILED",
        message: "Runtime failed to start",
      },
    });
    const serialized = JSON.stringify({ snapshot, events });
    expect(serialized).not.toContain("sk-test");
    expect(serialized).not.toContain("C:\\Users");
    expect(serialized).not.toContain("lease-super-secret");
    await expect(runtime.start()).rejects.toThrow("create a new runtime");
  });

  it.each([
    ["MINECRAFT_BRIDGE_REQUIRED", "Minecraft Bridge is required"],
    ["MINECRAFT_BRIDGE_REJECTED", "Minecraft Bridge rejected the connection"],
  ] as const)(
    "preserves the stable %s startup failure in snapshots, events, and diagnostics",
    async (code, message) => {
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => {
            throw new MineflayerBridgeError(code);
          },
          stop: async () => undefined,
        },
      });
      const events: RuntimeEvent[] = [];
      runtime.subscribe((event) => events.push(event));

      await expect(runtime.start()).rejects.toMatchObject({ code, message });
      const snapshot = runtime.snapshot();

      expect(snapshot).toMatchObject({
        lifecycle: "failed",
        minecraft: { state: "disconnected", sessionId: null },
        lastError: { code, message },
      });
      expect(events).toContainEqual({
        kind: "error",
        revision: expect.any(Number),
        error: { code, message },
      });
      expect(snapshotDiagnosticActionCapability(snapshot.actions, snapshot.lastError)).toEqual({
        workspaceVersion: null,
        state: "failed",
        mcpListening: false,
        discoveredToolCount: 0,
        errorCode: code,
      });
      expect(JSON.stringify({ snapshot, events })).not.toMatch(
        /nonce|fakeHost|bridge-requests|25565|C:\\Users/iu,
      );
    },
  );

  it.each([
    ["MINECRAFT_BRIDGE_REQUIRED", "Minecraft Bridge is required"],
    ["MINECRAFT_BRIDGE_REJECTED", "Minecraft Bridge rejected the connection"],
  ] as const)(
    "fails a running runtime and diagnostics on one post-connect %s event",
    async (code, message) => {
      let minecraftListener:
        ((event: { kind: string; code?: string; reason?: string }) => void) | undefined;
      let lifecycleStops = 0;
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => undefined,
          stop: async () => {
            lifecycleStops += 1;
          },
        },
        minecraft: {
          subscribe: (listener) => {
            minecraftListener = listener as typeof minecraftListener;
            return () => {
              minecraftListener = undefined;
            };
          },
        },
      });
      const events: RuntimeEvent[] = [];
      runtime.subscribe((event) => events.push(event));
      await runtime.start();
      minecraftListener?.({ kind: "connected" });
      minecraftListener?.({ kind: "disconnected", reason: "Minecraft connection rejected" });

      minecraftListener?.({ kind: "bridge_failed", code });
      minecraftListener?.({ kind: "bridge_failed", code });
      await runtime.stop("process_exit");
      const snapshot = runtime.snapshot();

      expect(snapshot).toMatchObject({
        lifecycle: "failed",
        minecraft: { state: "disconnected", sessionId: null },
        lastError: { code, message },
      });
      expect(lifecycleStops).toBe(1);
      expect(events.filter((event) => event.kind === "error")).toEqual([
        {
          kind: "error",
          revision: expect.any(Number),
          error: { code, message },
        },
      ]);
      expect(snapshotDiagnosticActionCapability(snapshot.actions, snapshot.lastError)).toEqual({
        workspaceVersion: null,
        state: "failed",
        mcpListening: false,
        discoveredToolCount: 0,
        errorCode: code,
      });
      expect(JSON.stringify({ snapshot, events })).not.toMatch(
        /nonce|fakeHost|bridge-requests|25565|C:\\Users/iu,
      );
    },
  );

  it("shares concurrent stop, preserves the first exact reason, and rejects restart", async () => {
    const gate = deferred();
    const reasons: TaskStopReason[] = [];
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: () => {
          lifecycleStops += 1;
          return gate.promise;
        },
      },
      task: {
        current: () => null,
        budget: inactiveBudget,
        stop: (reason) => reasons.push(reason),
      },
    });
    await runtime.start();

    const first = runtime.stop("emergency_stop");
    const second = runtime.stop("owner_stop");
    expect(second).toBe(first);
    gate.resolve();
    await Promise.all([first, second]);
    await runtime.stop("completed");

    expect(reasons).toEqual(["emergency_stop"]);
    expect(lifecycleStops).toBe(1);
    await expect(runtime.start()).rejects.toThrow("create a new runtime");
  });

  it("continues lifecycle cleanup and hides task state when invalidation fails", async () => {
    let lifecycleStops = 0;
    const leaseId = "lease-stop-failure-secret";
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => ({
          id: leaseId,
          lease: { id: leaseId, startedAt: 1_700_000_000_000 },
          disclosure: {
            goal: "Build safely",
            expectedActions: ["place"],
            limits: { ...inactiveBudget().limits },
            stopCondition: "Build complete",
          },
          startedAt: "2023-11-14T22:13:20.000Z",
        }),
        budget: () => ({
          ...inactiveBudget(),
          active: true,
          startedAt: 1_700_000_000_000,
        }),
        stop: () => {
          throw new Error(`failed to invalidate ${leaseId} at C:\\private`);
        },
      },
      createPublicTaskId: () => "task_public_stop_failure_task",
    });
    await runtime.start();

    await expect(runtime.stop("emergency_stop")).rejects.toThrow("Runtime failed to stop");

    expect(lifecycleStops).toBe(1);
    const snapshot = runtime.snapshot();
    expect(snapshot).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "RUNTIME_STOP_FAILED",
        message: "Runtime failed to stop",
      },
    });
    expect(JSON.stringify(snapshot)).not.toContain(leaseId);
    expect(JSON.stringify(snapshot)).not.toContain("C:\\private");
  });

  it("fails closed when task invalidation returns but leaves the task active", async () => {
    const leaseId = "lease-noop-stop-secret";
    const reasons: TaskStopReason[] = [];
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => ({
          id: leaseId,
          lease: { id: leaseId, startedAt: 1_700_000_000_000 },
          disclosure: {
            goal: "Build safely",
            expectedActions: ["place"],
            limits: { ...inactiveBudget().limits },
            stopCondition: "Build complete",
          },
          startedAt: "2023-11-14T22:13:20.000Z",
        }),
        budget: () => ({
          ...inactiveBudget(),
          active: true,
          startedAt: 1_700_000_000_000,
        }),
        stop: (reason) => {
          reasons.push(reason);
        },
      },
      createPublicTaskId: () => "task_public_noop_stop_task",
    });
    await runtime.start();

    await expect(runtime.stop("world_changed")).rejects.toThrow("Runtime failed to stop");

    expect(reasons).toEqual(["world_changed"]);
    expect(lifecycleStops).toBe(1);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "RUNTIME_STOP_FAILED",
        message: "Runtime failed to stop",
      },
    });
    expect(JSON.stringify(runtime.snapshot())).not.toContain(leaseId);
  });

  it("treats an accessor throw after invalidation as unknown and still cleans up", async () => {
    const leaseId = "lease-accessor-throw-secret";
    let invalidated = false;
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => {
          if (invalidated) throw new Error(`cannot read ${leaseId} at C:\\private`);
          return {
            id: leaseId,
            lease: { id: leaseId, startedAt: 1_700_000_000_000 },
            disclosure: {
              goal: "Build safely",
              expectedActions: ["place"],
              limits: { ...inactiveBudget().limits },
              stopCondition: "Build complete",
            },
            startedAt: "2023-11-14T22:13:20.000Z",
          };
        },
        budget: () => ({
          ...inactiveBudget(),
          active: !invalidated,
          stopReason: invalidated ? "emergency_stop" : null,
          startedAt: invalidated ? null : 1_700_000_000_000,
        }),
        stop: () => {
          invalidated = true;
        },
      },
      createPublicTaskId: () => "task_public_accessor_throw_task",
    });
    await runtime.start();

    await expect(runtime.stop("emergency_stop")).rejects.toThrow("Runtime failed to stop");

    expect(lifecycleStops).toBe(1);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "RUNTIME_STOP_FAILED",
        message: "Runtime failed to stop",
      },
    });
    const serialized = JSON.stringify(runtime.snapshot());
    expect(serialized).not.toContain(leaseId);
    expect(serialized).not.toContain("C:\\private");
  });

  it("fences task events during cleanup and rejects a task created late", async () => {
    const lateLeaseId = "lease-created-during-cleanup";
    let active: ActiveTask | null = null;
    let budget = inactiveBudget();
    let taskListener: (() => void) | undefined;
    const publishedTasks: RuntimeEvent[] = [];
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          active = {
            id: lateLeaseId,
            lease: { id: lateLeaseId, startedAt: 1_700_000_000_000 },
            disclosure: {
              goal: "Late unsafe task",
              expectedActions: ["place"],
              limits: { ...inactiveBudget().limits },
              stopCondition: "Never",
            },
            startedAt: "2023-11-14T22:13:20.000Z",
          };
          budget = {
            ...inactiveBudget(),
            active: true,
            startedAt: 1_700_000_000_000,
          };
          taskListener?.();
        },
      },
      task: {
        current: () => active,
        budget: () => budget,
        stop: () => undefined,
        subscribe: (listener) => {
          taskListener = listener;
          return () => {
            taskListener = undefined;
          };
        },
      },
      createPublicTaskId: () => "task_public_late_cleanup_task",
    });
    runtime.subscribe((event) => {
      if (event.kind === "task") publishedTasks.push(event);
    });
    await runtime.start();

    await expect(runtime.stop("process_exit")).rejects.toThrow("Runtime failed to stop");

    expect(publishedTasks).not.toContainEqual(
      expect.objectContaining({
        kind: "task",
        task: expect.objectContaining({ id: "public-late-cleanup-task" }),
      }),
    );
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "RUNTIME_STOP_FAILED",
        message: "Runtime failed to stop",
      },
    });
    expect(JSON.stringify(runtime.snapshot())).not.toContain(lateLeaseId);
  });

  it("maps Minecraft and Codex startup, connection, outage, and terminal states", async () => {
    let minecraftListener: ((event: { kind: string; reason?: string }) => void) | undefined;
    let selectedModel: string | null = null;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => {
          selectedModel = "gpt-5.6-terra";
        },
        stop: async () => undefined,
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: { kind: string; reason?: string }) => void;
          return () => {
            minecraftListener = undefined;
          };
        },
      },
      codex: { model: () => selectedModel },
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    await runtime.start();
    expect(events).toContainEqual({
      kind: "minecraft",
      revision: 2,
      state: { state: "connecting", sessionId: null },
    });
    expect(events).toContainEqual({
      kind: "codex",
      revision: 3,
      state: { state: "starting", model: null },
    });
    expect(runtime.snapshot().codex).toEqual({
      state: "ready",
      model: "gpt-5.6-terra",
    });

    minecraftListener?.({ kind: "connected" });
    expect(runtime.snapshot().minecraft).toEqual({
      state: "connected",
      sessionId: null,
    });
    minecraftListener?.({ kind: "world_changed" });
    expect(runtime.snapshot()).toMatchObject({
      minecraft: { state: "disconnected", sessionId: null },
      lastError: null,
    });
    minecraftListener?.({
      kind: "disconnected",
      reason: "network outage",
    });
    expect(runtime.snapshot().minecraft).toEqual({
      state: "reconnecting",
      sessionId: null,
    });

    await runtime.stop("process_exit");
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "stopped",
      minecraft: { state: "disconnected", sessionId: null },
      codex: { state: "stopped", model: null },
    });
  });

  it("ignores a late Minecraft connection while terminal cleanup is pending", async () => {
    const stopGate = deferred();
    let minecraftListener: ((event: { kind: string }) => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: () => stopGate.promise,
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: { kind: string }) => void;
          return () => {
            minecraftListener = undefined;
          };
        },
      },
    });
    await runtime.start();
    minecraftListener?.({ kind: "connected" });

    const stopping = runtime.stop("process_exit");
    minecraftListener?.({ kind: "connected" });

    expect(runtime.snapshot().minecraft).toEqual({
      state: "disconnected",
      sessionId: null,
    });
    stopGate.resolve();
    await stopping;
  });

  it.each([false, true])(
    "keeps a restricted controller task live and private, explicit walk = %s",
    async (walk) => {
      const controller = new TaskController();
      const original = controller.start({
        ...activeTaskFixture().disclosure,
        expectedActions: ["move_to", "dig_block"],
      });
      const destination = { x: -8765.25, y: 66, z: -19657.375 };
      const restricted = controller.restrict(original.lease, 87, {
        walkOnly: true,
        noHarvest: true,
        ...(walk ? { walkDestination: destination } : {}),
      });
      controller.stop("completed");
      const resumed = controller.start(restricted.disclosure, undefined, restricted.constraints);
      const events: RuntimeEvent[] = [];
      const runtime = new RuntimeFacade({
        lifecycle: { start: async () => undefined, stop: async () => undefined },
        task: {
          current: () => controller.current(),
          budget: () => controller.budgetSnapshot(),
          stop: (reason) => controller.stop(reason),
        },
        createPublicTaskId: () => "task_public_resume",
      });
      runtime.subscribe((event) => events.push(event));
      try {
        await runtime.start();
        expect(runtime.snapshot().task).toMatchObject({
          id: "task_public_resume",
          allowedActions: ["move_to"],
          status: "running",
        });
        expect(controller.isLeaseLive(resumed.lease)).toBe(true);
        expect(controller.current()?.constraints?.walkDestination).toEqual(
          walk ? destination : undefined,
        );
        controller.reserveAdditionalTravel(resumed.lease, 1);
        expect(runtime.snapshot().task?.status).toBe("running");
        expect(controller.isLeaseLive(resumed.lease)).toBe(true);
        const serialized = JSON.stringify({ snapshot: runtime.snapshot(), events });
        for (const key of [
          "constraints",
          "goalId",
          "sourceTurn",
          "noHarvest",
          "walkOnly",
          "walkDestination",
          "-8765.25",
          "-19657.375",
          "expiresAt",
          original.id,
          resumed.id,
        ])
          expect(serialized).not.toContain(key);
      } finally {
        await runtime.stop("process_exit");
        controller.stop("process_exit");
      }
    },
  );

  it.each([
    "missing",
    "unknown",
    "accessor",
    "nested accessor",
    "non-enumerable",
    "negative turn",
    "invalid policy",
    "invalid id",
    "lease overrun",
    "invalid limit",
    "raised limit",
    "invalid expiry",
    "walk getter",
    "walk nested getter",
    "walk missing axis",
    "walk extra axis",
    "walk invalid number",
    "walk present undefined",
    "walk wrong type",
  ])("fails closed on %s in a private task constraint without evaluating getters", (problem) => {
    const task = activeTaskFixture();
    const remaining = { ...task.disclosure.limits };
    const constraints: Record<string, unknown> = {
      goalId: "private-constraint-id",
      sourceTurn: 2,
      noHarvest: false,
      walkOnly: true,
      expiresAt: task.lease.startedAt + remaining.maxDurationMs,
      remaining,
    };
    const read = vi.fn(() => true);
    Object.assign(task, { constraints });
    if (problem === "missing") delete constraints.remaining;
    if (problem === "unknown") constraints.text = "private-extra";
    if (problem === "accessor") Object.defineProperty(task, "constraints", { get: read });
    if (problem === "nested accessor")
      Object.defineProperty(constraints, "noHarvest", { get: read });
    if (problem === "non-enumerable")
      Object.defineProperty(constraints, "goalId", { enumerable: false });
    if (problem === "negative turn") constraints.sourceTurn = -1;
    if (problem === "invalid policy") constraints.walkOnly = "true";
    if (problem === "invalid id") constraints.goalId = " ";
    if (problem === "lease overrun")
      constraints.expiresAt = task.lease.startedAt + remaining.maxDurationMs + 1;
    if (problem === "invalid limit") remaining.maxToolCalls = Number.NaN;
    if (problem === "raised limit") remaining.maxHorizontalTravel++;
    if (problem === "invalid expiry") constraints.expiresAt = Number.POSITIVE_INFINITY;
    if (problem === "walk getter")
      Object.defineProperty(constraints, "walkDestination", { get: read, enumerable: true });
    if (problem === "walk nested getter")
      constraints.walkDestination = Object.defineProperty({ x: 2, y: 1 }, "z", {
        get: read,
        enumerable: true,
      });
    if (problem === "walk missing axis") constraints.walkDestination = { x: 1, y: 2 };
    if (problem === "walk extra axis") constraints.walkDestination = { x: 1, y: 2, z: 3, w: 4 };
    if (problem === "walk invalid number")
      constraints.walkDestination = { x: 1, y: 2, z: Infinity };
    if (problem === "walk present undefined") constraints.walkDestination = undefined;
    if (problem === "walk wrong type") constraints.walkDestination = { x: 1, y: "2", z: 3 };
    const stop = vi.fn();
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: { current: () => task, budget: activeBudgetFixture, stop },
    });
    expect(runtime.snapshot()).toMatchObject({
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(stop).toHaveBeenCalledWith("failed");
    expect(read).not.toHaveBeenCalled();
    expect(JSON.stringify(runtime.snapshot())).not.toContain("private-constraint-id");
  });

  it.each([
    ["legacy task", {}],
    ["normal harvest mode", { goalMode: "normal_harvest" }],
    ["clear plot mode", { goalMode: "clear_plot" }],
    [
      "resource goal",
      {
        resourceGoal: {
          itemName: "bread",
          count: 3,
          origin: "self_craft",
          maintenance: "restore_crop",
        },
      },
    ],
    [
      "resource goal with harvest mode",
      {
        goalMode: "normal_harvest",
        resourceGoal: {
          itemName: "bread",
          count: 3,
          origin: "self_craft",
          maintenance: "restore_crop",
        },
      },
    ],
    [
      "held resource goal at lower bound",
      { resourceGoal: { itemName: "wheat", count: 1, origin: "have", maintenance: "none" } },
    ],
    [
      "held resource goal with clear mode at upper bound",
      {
        goalMode: "clear_plot",
        resourceGoal: {
          itemName: "minecraft:wheat",
          count: 64,
          origin: "have",
          maintenance: "none",
        },
      },
    ],
  ] as const)(
    "keeps the real controller's %s live without exposing private metadata",
    async (_label, metadata) => {
      // Restoring the old four-field disclosure allowlist must fail these resource cases.
      const listeners = new Set<() => void>();
      const controller = new TaskController(undefined, () => {
        for (const listener of listeners) listener();
      });
      let lifecycleStops = 0;
      const events: RuntimeEvent[] = [];
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => undefined,
          stop: async () => {
            lifecycleStops += 1;
          },
        },
        actions: readyActionAccess,
        task: {
          current: () => controller.current(),
          budget: () => controller.budgetSnapshot(),
          status: () => "running",
          stop: (reason) => controller.stop(reason),
          failClosed: () => controller.failClosed(),
          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        },
        createPublicTaskId: () => "task_public_resource_projection",
      });
      runtime.subscribe((event) => events.push(event));
      try {
        await runtime.start();
        const task = controller.start({
          ...metadata,
          goal: "Safely complete the current resource task",
          expectedActions: ["get_inventory", "craft_item"],
          limits: {
            maxToolCalls: 12,
            maxBlockChanges: 2,
            maxHorizontalTravel: 12,
            maxDurationMs: 120_000,
            maxDangerousOperations: 1,
          },
          stopCondition: "Stop when completed or conditions are unavailable",
        });
        await Promise.resolve();

        expect(runtime.snapshot().lastError).toBeNull();
        expect(runtime.snapshot().lifecycle).toBe("running");
        expect(controller.isLeaseLive(task.lease)).toBe(true);
        expect(lifecycleStops).toBe(0);
        expect(runtime.snapshot().task).toMatchObject({
          id: "task_public_resource_projection",
          goal: "Safely complete the current resource task",
          allowedActions: ["get_inventory", "craft_item"],
          effectiveLimits: { maxToolCalls: 12, maxBlockChanges: 2, maxHorizontalTravel: 12 },
          budget: { toolCalls: 0, blockChanges: 0, horizontalTravel: 0 },
        });
        const publicTaskKeys = [
          "id",
          "goal",
          "status",
          "allowedActions",
          "effectiveLimits",
          "startedAt",
          "budget",
        ].sort();
        expect(Object.keys(runtime.snapshot().task!).sort()).toEqual(publicTaskKeys);
        for (const event of events) {
          if (event.kind === "task" && event.task) {
            expect(Object.keys(event.task).sort()).toEqual(publicTaskKeys);
          }
        }
        const serialized = JSON.stringify({ snapshot: runtime.snapshot(), events });
        for (const privateValue of [
          task.lease.id,
          "goalMode",
          "resourceGoal",
          "normal_harvest",
          "clear_plot",
          "self_craft",
          "restore_crop",
        ]) {
          expect(serialized).not.toContain(privateValue);
        }
      } finally {
        controller.stop("owner_stop");
        await runtime.stop("owner_stop");
      }
    },
  );

  it.each(["null-prototype", "frozen"] as const)(
    "admits valid private resource metadata in %s data records",
    (representation) => {
      const task = activeTaskFixture();
      const resourceGoal =
        representation === "null-prototype"
          ? Object.assign(Object.create(null), resourceGoalFixture())
          : Object.freeze(resourceGoalFixture());
      const disclosure = { ...task.disclosure, goalMode: "normal_harvest" as const, resourceGoal };
      task.disclosure =
        representation === "null-prototype"
          ? Object.assign(Object.create(null), disclosure)
          : Object.freeze(disclosure);
      const runtime = new RuntimeFacade({
        lifecycle: { start: async () => undefined, stop: async () => undefined },
        task: {
          current: () => task,
          budget: activeBudgetFixture,
          stop: () => undefined,
        },
      });

      expect(runtime.snapshot().lastError).toBeNull();
      expect(runtime.snapshot().task?.goal).toBe("Build safely");
      expect(JSON.stringify(runtime.snapshot())).not.toContain("resourceGoal");
      expect(JSON.stringify(runtime.snapshot())).not.toContain("goalMode");
    },
  );

  it.each([
    ["undefined goal mode", { goalMode: undefined }],
    ["null goal mode", { goalMode: null }],
    ["unknown goal mode", { goalMode: "unrestricted" }],
    ["non-string goal mode", { goalMode: 1 }],
    ["undefined resource goal", { resourceGoal: undefined }],
    ["null resource goal", { resourceGoal: null }],
    ["array resource goal", { resourceGoal: [] }],
    ["zero resource count", { resourceGoal: { ...resourceGoalFixture(), count: 0 } }],
    ["excess resource count", { resourceGoal: { ...resourceGoalFixture(), count: 65 } }],
    ["fractional resource count", { resourceGoal: { ...resourceGoalFixture(), count: 1.5 } }],
    [
      "non-finite resource count",
      { resourceGoal: { ...resourceGoalFixture(), count: Number.POSITIVE_INFINITY } },
    ],
    [
      "invalid resource identifier",
      { resourceGoal: { ...resourceGoalFixture(), itemName: "Bread" } },
    ],
    [
      "overlong resource identifier",
      { resourceGoal: { ...resourceGoalFixture(), itemName: "b".repeat(65) } },
    ],
    ["unknown resource origin", { resourceGoal: { ...resourceGoalFixture(), origin: "gift" } }],
    [
      "unknown maintenance mode",
      { resourceGoal: { ...resourceGoalFixture(), maintenance: "automatic" } },
    ],
    [
      "extra nested resource field",
      { resourceGoal: { ...resourceGoalFixture(), privateValue: "PRIVATE_RESOURCE_VALUE" } },
    ],
    [
      "symbol nested resource field",
      { resourceGoal: { ...resourceGoalFixture(), [Symbol("private")]: true } },
    ],
    [
      "inherited resource goal",
      { resourceGoal: Object.assign(Object.create({ privateValue: true }), resourceGoalFixture()) },
    ],
  ])("fails closed on %s without exposing resource metadata", (_label, metadata) => {
    const task = activeTaskFixture();
    task.disclosure = { ...task.disclosure, ...metadata } as ActiveTask["disclosure"];
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    const serialized = JSON.stringify(runtime.snapshot());
    expect(serialized).not.toContain("PRIVATE_RESOURCE_VALUE");
    expect(serialized).not.toContain("resourceGoal");
    expect(serialized).not.toContain("goalMode");
  });

  it.each([
    ["goalMode", "accessor"],
    ["goalMode", "non-enumerable"],
    ["resourceGoal", "accessor"],
    ["resourceGoal", "non-enumerable"],
    ["nested resource itemName", "accessor"],
    ["nested resource itemName", "non-enumerable"],
  ] as const)("rejects %s as %s data without invoking getters", (field, descriptorKind) => {
    const task = activeTaskFixture();
    let getterReads = 0;
    const nested = resourceGoalFixture();
    if (field === "nested resource itemName") task.disclosure.resourceGoal = nested;
    const target = field === "nested resource itemName" ? nested : task.disclosure;
    const property = field === "nested resource itemName" ? "itemName" : field;
    Object.defineProperty(target, property, {
      enumerable: descriptorKind !== "non-enumerable",
      ...(descriptorKind === "accessor"
        ? {
            get: () => {
              getterReads += 1;
              return "PRIVATE_RESOURCE_GETTER";
            },
          }
        : {
            value:
              field === "goalMode" ? "normal_harvest" : field === "resourceGoal" ? nested : "bread",
          }),
    });
    const runtime = new RuntimeFacade({
      lifecycle: { start: async () => undefined, stop: async () => undefined },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(getterReads).toBe(0);
    expect(JSON.stringify(runtime.snapshot())).not.toContain("PRIVATE_RESOURCE_GETTER");
  });

  it("maps tasks to a stable public ID without serializing the lease", () => {
    let taskListener: (() => void) | undefined;
    let status: "running" | "waiting_confirmation" = "running";
    let budget: TaskBudgetSnapshot = {
      ...inactiveBudget(),
      active: true,
      startedAt: 1_700_000_000_000,
    };
    let active: ActiveTask | null = {
      id: "lease-super-secret",
      lease: { id: "lease-super-secret", startedAt: 1_700_000_000_000 },
      disclosure: {
        goal: "Build a safe house",
        expectedActions: ["move", "place"],
        limits: { ...budget.limits },
        stopCondition: "House complete",
      },
      startedAt: "2023-11-14T22:13:20.000Z",
    };
    let publicIds = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => active,
        budget: () => budget,
        status: () => status,
        stop: () => undefined,
        subscribe: (listener) => {
          taskListener = listener;
          return () => {
            taskListener = undefined;
          };
        },
      },
      createPublicTaskId: () => {
        publicIds += 1;
        return "task_public_1";
      },
    });

    const first = runtime.snapshot();
    const second = runtime.snapshot();
    expect(first.task).toEqual({
      id: "task_public_1",
      goal: "Build a safe house",
      status: "running",
      allowedActions: ["move", "place"],
      effectiveLimits: budget.limits,
      startedAt: "2023-11-14T22:13:20.000Z",
      budget,
    });
    expect(second.task?.id).toBe("task_public_1");
    expect(second.task?.id).not.toBe(active.lease.id);
    expect(publicIds).toBe(1);
    expect(JSON.stringify({ first, second })).not.toContain("lease-super-secret");
    expect(JSON.stringify({ first, second })).not.toContain("ownerUsername");
    expect(JSON.stringify({ first, second })).not.toContain("prompt");

    const observed: RuntimeEvent[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "task" && event.task) {
        (event.task.allowedActions as string[]).push("mutated");
      }
    });
    runtime.subscribe((event) => observed.push(event));
    budget = { ...budget, toolCalls: 1 };
    taskListener?.();

    expect(observed.at(-1)).toMatchObject({
      kind: "task",
      task: {
        id: "task_public_1",
        goal: "Build a safe house",
        status: "running",
        allowedActions: ["move", "place"],
        effectiveLimits: budget.limits,
        budget: { toolCalls: 1 },
      },
    });
    status = "waiting_confirmation";
    taskListener?.();
    expect(observed.at(-1)).toMatchObject({
      kind: "task",
      task: { id: "task_public_1", status: "waiting_confirmation" },
    });
    active = null;
    budget = { ...budget, active: false, stopReason: "completed", startedAt: null };
    taskListener?.();
    expect(observed.at(-1)).toEqual({ kind: "task", revision: 3, task: null });
  });

  it("stops only the current task idempotently while preserving runtime authority", async () => {
    let active: ActiveTask | null = activeTaskFixture();
    let budget = activeBudgetFixture();
    const stopReasons: TaskStopReason[] = [];
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      codex: { model: () => "gpt-5.6" },
      task: {
        current: () => active,
        budget: () => budget,
        status: () => "running",
        stop: (reason) => {
          stopReasons.push(reason);
          active = null;
          budget = { ...budget, active: false, stopReason: reason, startedAt: null };
        },
      },
      createPublicTaskId: () => "task_stop_only",
    });
    await runtime.start();
    const authorityBefore = runtime.snapshot();

    await expect(runtime.stopTask()).resolves.toBeUndefined();
    await expect(runtime.stopTask()).resolves.toBeUndefined();

    expect(stopReasons).toEqual(["owner_stop"]);
    expect(lifecycleStops).toBe(0);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: authorityBefore.lifecycle,
      minecraft: authorityBefore.minecraft,
      codex: authorityBefore.codex,
      task: null,
      lastError: null,
    });
  });

  it("redacts credentials and local paths from every public disclosure string", () => {
    let taskListener: (() => void) | undefined;
    const budget = activeBudgetFixture();
    const task = activeTaskFixture();
    task.disclosure = {
      ...task.disclosure,
      goal: `Collect spruce safely password=hunter2 Authorization: Bearer abc+def== Bearer abcdefghijklmnopqrstuvwxyz.123456 Bearer abcdefghijklmnop+private== authorization: bearer abcdefghijklmnop/private= at C:\\Users\\Owner\\private with ${task.lease.id}`,
      expectedActions: [
        "move SERVICE_TOKEN=private-action-token",
        "place redis://player:private-uri-password@localhost/world",
        String.raw`inspect \\workstation\owner-share\private`,
        JSON.stringify({ token: "json-private-secret", note: "craft safely" }),
        "wait turnLease=turn-private-lease-id",
        "read file:///home/file-owner/private and file:///D:/PrivateWorkspace/owner/private",
        "connect https://opaque-access-token@example.invalid/world",
        "connect redis://cache-user%3Aprivate-password@example.invalid/0",
      ],
      stopCondition:
        "Stop safely under %USERPROFILE%\\WhiteLily or ~/private or /home/owner/private or /var/tmp/private",
    };
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: () => budget,
        stop: () => undefined,
        subscribe: (listener) => {
          taskListener = listener;
          return () => {
            taskListener = undefined;
          };
        },
      },
      createPublicTaskId: () => "task_public_redacted_task",
    });
    const taskEvents: RuntimeEvent[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "task") taskEvents.push(event);
    });

    taskListener?.();

    const snapshot = runtime.snapshot();
    const cliJson = JSON.stringify({ snapshot, events: taskEvents });
    expect(snapshot.task?.goal).toContain("Collect spruce safely");
    expect(task.disclosure.goal).toContain("hunter2");
    expect(task.disclosure.goal).toContain(task.lease.id);
    expect(snapshot.task?.allowedActions).toHaveLength(8);
    expect(cliJson).toContain("craft safely");
    expect(cliJson).not.toContain("Stop safely");
    for (const sensitive of [
      "hunter2",
      "abc+def==",
      "abcdefghijklmnopqrstuvwxyz.123456",
      "+private==",
      "/private=",
      "opaque-access-token",
      "cache-user%3Aprivate-password",
      "private-action-token",
      "private-uri-password",
      "json-private-secret",
      "turn-private-lease-id",
      "C:\\Users\\Owner",
      "\\\\workstation\\owner-share",
      "%USERPROFILE%",
      "~/private",
      "/home/owner",
      "/var/tmp/private",
      "/home/file-owner",
      "D:/PrivateWorkspace/owner",
      task.lease.id,
    ]) {
      expect(cliJson).not.toContain(sensitive);
    }
    expect(Object.isFrozen(snapshot.task)).toBe(true);
    expect(Object.isFrozen(snapshot.task?.allowedActions)).toBe(true);
    expect(Object.isFrozen(taskEvents.at(-1))).toBe(true);
  });

  it("fully consumes spaced and quoted paths and embedded credentials in every public disclosure", () => {
    const windowsRaw = "C:" + String.raw`\Users\Jane Doe\Private Notes\todo.txt`;
    const windowsEscaped = "C:" + String.raw`\\Users\\Jane Doe\\Escaped Notes\\todo.txt`;
    const windowsForward = "D:/" + "Users/Jane Doe/Forward Notes/todo.txt";
    const fileWindows = "file:///C:/" + "Users/Jane%20Doe/Private%20Notes/todo.txt";
    const task = activeTaskFixture();
    task.disclosure = {
      ...task.disclosure,
      goal: `Inspect ${windowsRaw}, "${windowsEscaped}", and '${windowsForward}'; password="Jane Doe private phrase" token='Jane Doe\\'s token value'`,
      expectedActions: [
        String.raw`read "\\server\Jane Doe\Secret Share\plan.txt" credential="credential value with spaces"`,
        String.raw`read '//server/Jane Doe/Forward Share/plan.txt' secret='secret value with spaces'`,
        String.raw`read '\\server/Jane Doe/Mixed Share\plan.txt' lease="lease value with spaces"`,
        `inspect before {"password":"Jane Doe json password","token":"Jane Doe json token","note":"safe"} after`,
        "connect https://Jane%20Doe:secret%20password@example.invalid/world",
      ],
      stopCondition: `Stop after ${fileWindows}, "file:///home/Jane Doe/Private Notes/todo.txt", ~/Jane Doe/Home Notes/todo.txt, and /var/lib/Jane Doe/Unix Notes/todo.txt; password='final spaced password'`,
    };
    let taskListener: (() => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
        subscribe: (listener) => {
          taskListener = listener;
          return () => undefined;
        },
      },
      createPublicTaskId: () => "task_public_spaced_redaction_task",
    });
    const taskEvents: RuntimeEvent[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "task") taskEvents.push(event);
    });

    taskListener?.();

    const publicValues = [
      JSON.stringify(runtime.snapshot()),
      JSON.stringify(taskEvents),
      JSON.stringify({ snapshot: runtime.snapshot(), events: taskEvents }),
    ];
    for (const serialized of publicValues) {
      for (const privateSuffix of [
        "Jane Doe",
        "Private Notes",
        "Escaped Notes",
        "Forward Notes",
        "Secret Share",
        "Forward Share",
        "Mixed Share",
        "private phrase",
        "token value",
        "credential value",
        "secret value",
        "lease value",
        "json password",
        "json token",
        "secret%20password",
        "Home Notes",
        "Unix Notes",
        "final spaced password",
      ]) {
        expect(serialized).not.toContain(privateSuffix);
      }
      expect(serialized).toContain("safe");
    }
    expect(task.disclosure.goal).toContain("Jane Doe");
    expect(task.disclosure.expectedActions[3]).toContain("json password");
    expect(task.disclosure.stopCondition).toContain("Private Notes");
  });

  it("never exposes path suffixes after valid punctuation or bare profile fragments", () => {
    const punctuatedDrive =
      "C:" + String.raw`\Users\Jane,Doe\Folder(1)\draft[final]{private};notes.txt`;
    const escapedQuotedDrive =
      "D:" + String.raw`\Users\Jane Doe\Quote\"Inside\Private Notes\draft.txt`;
    const forwardDrive = "E:/" + "Users/Jane Doe/Forward,Notes/(draft)[private]{v1}.txt";
    const fileSingleSlash = "file:/C:/" + "Users/Jane Doe/Single,Slash/(private)[draft]{v1}.txt";
    const task = activeTaskFixture();
    task.disclosure = {
      ...task.disclosure,
      goal: `Inspect ${punctuatedDrive}\nthen "${escapedQuotedDrive}" and "${fileSingleSlash}"`,
      expectedActions: [
        `read '${forwardDrive}'`,
        String.raw`read "Users\Jane Doe\Bare,Profile\(private)[draft]{v1}.txt"`,
        String.raw`read '//server/Jane Doe/Forward,Share/(private)[draft]{v1}.txt'`,
        String.raw`read "\\server/Jane Doe\Mixed,Share/(private)[draft]{v1}.txt"`,
        "read 'home/Jane Doe/Bare,Home/(private)[draft]{v1}.txt'",
      ],
      stopCondition:
        `Stop after file://server/Jane Doe/Raw,Share/(private)[draft]{v1}.txt\n` +
        `or "file:///home/Jane Doe/Triple,Slash/(private)[draft]{v1}.txt"\n` +
        `or /var/lib/Jane Doe/Unix,Path/(private)[draft]{v1}.txt\n` +
        `or ~/Jane Doe/Home,Path/(private)[draft]{v1}.txt`,
    };
    let taskListener: (() => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
        subscribe: (listener) => {
          taskListener = listener;
          return () => undefined;
        },
      },
      createPublicTaskId: () => "task_public_punctuated_path_task",
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => {
      if (event.kind === "task") events.push(event);
    });

    taskListener?.();

    for (const serialized of [
      JSON.stringify(runtime.snapshot()),
      JSON.stringify(events),
      JSON.stringify({ snapshot: runtime.snapshot(), events }),
    ]) {
      for (const privateSuffix of [
        "Jane,Doe",
        "Jane Doe",
        "Folder(1)",
        "draft[final]",
        "{private}",
        "Quote",
        "Inside",
        "Private Notes",
        "Forward,Notes",
        "Bare,Profile",
        "Forward,Share",
        "Mixed,Share",
        "Bare,Home",
        "Raw,Share",
        "Triple,Slash",
        "Unix,Path",
        "Home,Path",
        "(private)",
        "[draft]",
        "{v1}",
      ]) {
        expect(serialized).not.toContain(privateSuffix);
      }
      expect(serialized).not.toContain("fil[REDACTED_PATH]");
      expect(serialized).not.toContain("file:");
    }
  });

  it("bounds public task text by Unicode code points without splitting safe text", () => {
    const task = activeTaskFixture();
    task.disclosure = {
      ...task.disclosure,
      goal: `Keep safe ${"🌸".repeat(4_100)}`,
      expectedActions: [`move-${"🌿".repeat(300)}`],
      stopCondition: `Stop safely ${"🛑".repeat(4_100)}`,
    };
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
      createPublicTaskId: () => "task_public_unicode_task",
    });

    const publicTask = runtime.snapshot().task;
    expect(publicTask?.goal.startsWith("Keep safe ")).toBe(true);
    expect(Array.from(publicTask?.goal ?? "")).toHaveLength(4_000);
    expect(Array.from(publicTask?.allowedActions[0] ?? "")).toHaveLength(256);
    expect(publicTask?.goal.endsWith("🌸")).toBe(true);
    expect(publicTask?.allowedActions[0]?.endsWith("🌿")).toBe(true);
    expect(JSON.stringify(publicTask)).not.toContain("Stop safely");
  });

  it("fails closed before scanning a disclosure string above the raw work bound", () => {
    const task = activeTaskFixture();
    task.disclosure.goal = "x".repeat(32_001);
    let taskStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
        },
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(taskStops).toBe(1);
  });

  it("scans a near-limit adversarial disclosure in bounded linear time", () => {
    const task = activeTaskFixture();
    const adversarialUnit = String.raw`a"'\b`;
    task.disclosure.goal = adversarialUnit
      .repeat(Math.ceil(32_000 / adversarialUnit.length))
      .slice(0, 32_000);
    const started = performance.now();

    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
      createPublicTaskId: () => "task_public_linear_scan_task",
    });
    const snapshot = runtime.snapshot();
    const elapsed = performance.now() - started;

    expect(snapshot.lifecycle).toBe("idle");
    expect(Array.from(snapshot.task?.goal ?? "")).toHaveLength(4_000);
    expect(elapsed).toBeLessThan(500);
  });

  it("never truncates a sanitization marker into a misleading fragment", () => {
    const task = activeTaskFixture();
    task.disclosure.goal = `${"a".repeat(3_990)} C:\\Users\\Owner\\private`;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
      createPublicTaskId: () => "task_public_marker_boundary_task",
    });

    const goal = runtime.snapshot().task?.goal ?? "";
    expect(Array.from(goal).length).toBeLessThanOrEqual(4_000);
    expect(goal).not.toMatch(/\[REDACTED(?:_[A-Z]*)?$/u);
    expect(goal).not.toContain("C:\\Users\\Owner");
    expect(goal.endsWith(" ")).toBe(true);
  });

  it.each([
    {
      boundary: "active task",
      task: () =>
        ({
          ...activeTaskFixture(),
          leaseId: "EXTRA_LEASE_ID_SECRET",
        }) as ActiveTask,
      budget: activeBudgetFixture,
    },
    {
      boundary: "task lease",
      task: () => {
        const task = activeTaskFixture();
        return {
          ...task,
          lease: { ...task.lease, credential: "EXTRA_CREDENTIAL_SECRET" },
        } as ActiveTask;
      },
      budget: activeBudgetFixture,
    },
    {
      boundary: "task disclosure",
      task: () => {
        const task = activeTaskFixture();
        return {
          ...task,
          disclosure: { ...task.disclosure, path: "C:\\EXTRA_PRIVATE_PATH" },
        } as ActiveTask;
      },
      budget: activeBudgetFixture,
    },
    {
      boundary: "expected actions",
      task: () => {
        const task = activeTaskFixture();
        const actions = [...task.disclosure.expectedActions] as string[] & {
          credential?: string;
        };
        actions.credential = "EXTRA_ACTION_SECRET";
        return {
          ...task,
          disclosure: { ...task.disclosure, expectedActions: actions },
        };
      },
      budget: activeBudgetFixture,
    },
    {
      boundary: "disclosure limits",
      task: () => {
        const task = activeTaskFixture();
        return {
          ...task,
          disclosure: {
            ...task.disclosure,
            limits: {
              ...task.disclosure.limits,
              privateText: "X".repeat(10_000),
            },
          },
        } as ActiveTask;
      },
      budget: activeBudgetFixture,
    },
    {
      boundary: "task budget",
      task: activeTaskFixture,
      budget: () =>
        ({
          ...activeBudgetFixture(),
          leaseId: "EXTRA_BUDGET_LEASE_SECRET",
        }) as TaskBudgetSnapshot,
    },
  ])("rejects non-allowlisted properties at the $boundary boundary", ({ task, budget }) => {
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: task,
        budget,
        stop: () => undefined,
      },
      createPublicTaskId: () => "task_public_exact_shape_task",
    });

    const snapshot = runtime.snapshot();
    expect(snapshot).toMatchObject({
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("EXTRA_");
    expect(serialized.length).toBeLessThan(2_048);
  });

  it.each(["accessor", "non-enumerable"] as const)(
    "rejects a task disclosure with a %s required field without reading it",
    (descriptorKind) => {
      const task = activeTaskFixture();
      let accessorReads = 0;
      Object.defineProperty(task.disclosure, "goal", {
        configurable: true,
        enumerable: descriptorKind !== "non-enumerable",
        ...(descriptorKind === "accessor"
          ? {
              get: () => {
                accessorReads += 1;
                return "Accessor goal";
              },
            }
          : { value: "Hidden goal", writable: true }),
      });
      let taskStops = 0;
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => undefined,
          stop: async () => undefined,
        },
        task: {
          current: () => task,
          budget: activeBudgetFixture,
          stop: () => {
            taskStops += 1;
          },
        },
      });

      expect(runtime.snapshot()).toMatchObject({
        lifecycle: "failed",
        task: null,
        lastError: { code: "TASK_STATE_UNKNOWN" },
      });
      expect(accessorReads).toBe(0);
      expect(taskStops).toBe(1);
    },
  );

  it("rejects an accessor-backed expected-action index without reading it", () => {
    const task = activeTaskFixture();
    let accessorReads = 0;
    Object.defineProperty(task.disclosure.expectedActions, "0", {
      configurable: true,
      enumerable: true,
      get: () => {
        accessorReads += 1;
        return "place";
      },
    });
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(accessorReads).toBe(0);
  });

  it("rejects a non-native expectedActions array without invoking overridden methods", () => {
    const task = activeTaskFixture();
    let overriddenCalls = 0;
    const injectedPrototype = Object.create(Array.prototype) as {
      map: typeof Array.prototype.map;
      some: typeof Array.prototype.some;
    };
    injectedPrototype.map = () => {
      overriddenCalls += 1;
      throw new Error("overridden map must not run");
    };
    injectedPrototype.some = () => {
      overriddenCalls += 1;
      throw new Error("overridden some must not run");
    };
    Object.setPrototypeOf(task.disclosure.expectedActions, injectedPrototype);
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(overriddenCalls).toBe(0);
  });

  it("terminally revokes an active task whose observed shape becomes unknown", async () => {
    let active: ActiveTask | null = activeTaskFixture();
    let budget = activeBudgetFixture();
    let taskListener: (() => void) | undefined;
    let lifecycleStops = 0;
    const stopReasons: TaskStopReason[] = [];
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => active,
        budget: () => budget,
        stop: (reason) => {
          stopReasons.push(reason);
          active = null;
          budget = {
            ...inactiveBudget(),
            stopReason: reason,
          };
        },
        subscribe: (listener) => {
          taskListener = listener;
          return () => undefined;
        },
      },
      createPublicTaskId: () => "task_public_terminal_task",
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.start();

    active = {
      ...activeTaskFixture(),
      disclosure: {
        ...activeTaskFixture().disclosure,
        path: "C:\\Users\\Owner\\private",
      },
    } as ActiveTask;
    budget = activeBudgetFixture();
    taskListener?.();

    expect(stopReasons).toEqual(["failed"]);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);

    active = activeTaskFixture();
    budget = activeBudgetFixture();
    taskListener?.();
    expect(runtime.snapshot().task).toBeNull();
    expect(stopReasons).toEqual(["failed"]);
    const terminalErrorIndex = events.findIndex(
      (event) => event.kind === "error" && event.error.code === "TASK_STATE_UNKNOWN",
    );
    expect(terminalErrorIndex).toBeGreaterThanOrEqual(0);
    expect(events.slice(terminalErrorIndex + 1)).not.toContainEqual(
      expect.objectContaining({
        kind: "task",
        task: expect.objectContaining({ id: "public-terminal-task" }),
      }),
    );
  });

  it("fails constructor-time unknown task state synchronously and absorbs cleanup rejection", async () => {
    const leaseId = "lease-constructor-private";
    let lifecycleStops = 0;
    let taskStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
          throw new Error(`cleanup password=hunter2 C:\\Users\\Owner\\private ${leaseId}`);
        },
      },
      task: {
        current: () => {
          throw new Error(`unknown ${leaseId}`);
        },
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
        },
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    expect(taskStops).toBe(1);
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
    const serialized = JSON.stringify(runtime.snapshot());
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("C:\\Users");
    expect(serialized).not.toContain(leaseId);
  });

  it.each(["task subscription", "Minecraft subscription"] as const)(
    "fails a constructor-time %s error through one observed cleanup promise",
    async (boundary) => {
      let lifecycleStops = 0;
      let taskStops = 0;
      const lifecycle = {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      };
      const task = {
        current: () => null,
        budget: inactiveBudget,
        stop: () => {
          taskStops += 1;
        },
      };
      const runtime =
        boundary === "task subscription"
          ? new RuntimeFacade({
              lifecycle,
              task: {
                ...task,
                subscribe: () => {
                  throw new Error("task subscribe password=hunter2 C:\\Users\\Owner\\private");
                },
              },
            })
          : new RuntimeFacade({
              lifecycle,
              task,
              minecraft: {
                subscribe: () => {
                  throw new Error("Minecraft subscribe password=hunter2 C:\\Users\\Owner\\private");
                },
              },
            });

      expect(runtime.snapshot()).toMatchObject({
        lifecycle: "failed",
        task: null,
        lastError: {
          code: boundary === "task subscription" ? "TASK_STATE_UNKNOWN" : "MINECRAFT_STATE_UNKNOWN",
        },
      });
      expect(taskStops).toBe(1);
      await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
      expect(lifecycleStops).toBe(1);
      const serialized = JSON.stringify(runtime.snapshot());
      expect(serialized).not.toContain("hunter2");
      expect(serialized).not.toContain("C:\\Users");
    },
  );

  it("keeps the first unknown-state cause when task revocation and cleanup both throw", async () => {
    const leaseId = "lease-throwing-terminal-private";
    let taskStops = 0;
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
          throw new Error(`cleanup ${leaseId} at C:\\Users\\Owner\\private`);
        },
      },
      task: {
        current: () =>
          ({
            ...activeTaskFixture(),
            lease: {
              ...activeTaskFixture().lease,
              credential: "private-extra-shape",
            },
          }) as ActiveTask,
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
          throw new Error(`cannot revoke ${leaseId} password=hunter2`);
        },
      },
    });

    expect(taskStops).toBe(1);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
    const serialized = JSON.stringify(runtime.snapshot());
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("C:\\Users");
    expect(serialized).not.toContain(leaseId);
    expect(serialized).not.toContain("private-extra-shape");
  });

  it.each([
    "maxToolCalls",
    "maxBlockChanges",
    "maxHorizontalTravel",
    "maxDurationMs",
    "maxDangerousOperations",
  ] as const)("rejects a %s mismatch between disclosure and budget limits", (key) => {
    const task = activeTaskFixture();
    task.disclosure.limits[key] = task.disclosure.limits[key] - 1;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
  });

  it.each([
    { counter: "toolCalls", limit: "maxToolCalls" },
    { counter: "blockChanges", limit: "maxBlockChanges" },
    { counter: "horizontalTravel", limit: "maxHorizontalTravel" },
    { counter: "dangerousOperations", limit: "maxDangerousOperations" },
  ] as const)("rejects $counter above $limit", ({ counter, limit }) => {
    const budget = activeBudgetFixture();
    budget[counter] = budget.limits[limit] + 1;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: activeTaskFixture,
        budget: () => budget,
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
  });

  it("returns deeply frozen independent snapshots and event payloads", async () => {
    const runtime = createRuntimeFacadeHarness().runtime;
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.start();

    const first = runtime.snapshot();
    const second = runtime.snapshot();
    expect(first).not.toBe(second);
    expect(first.minecraft).not.toBe(second.minecraft);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.minecraft)).toBe(true);
    expect(Object.isFrozen(events[0])).toBe(true);
  });

  it("terminally revokes a task when its public ID would equal the lease ID", async () => {
    const leaseId = "lease-compatible-id";
    let taskStops = 0;
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => ({
          id: leaseId,
          lease: { id: leaseId, startedAt: 1_700_000_000_000 },
          disclosure: {
            goal: "Build safely",
            expectedActions: ["place"],
            limits: { ...inactiveBudget().limits },
            stopCondition: "Build complete",
          },
          startedAt: "2023-11-14T22:13:20.000Z",
        }),
        budget: () => ({
          ...inactiveBudget(),
          active: true,
          startedAt: 1_700_000_000_000,
        }),
        stop: () => {
          taskStops += 1;
        },
      },
      createPublicTaskId: () => leaseId,
    });

    const snapshot = runtime.snapshot();
    expect(snapshot).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    expect(JSON.stringify(snapshot)).not.toContain(leaseId);
    expect(taskStops).toBe(1);
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
  });

  it.each([
    ["private lease as a prefix", (leaseId: string) => `${leaseId}-public`],
    ["private lease as a suffix", (leaseId: string) => `public-${leaseId}`],
  ])("terminally rejects a generated public ID containing the %s", async (_label, publicId) => {
    const task = activeTaskFixture();
    let taskStops = 0;
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => task,
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
        },
      },
      createPublicTaskId: () => publicId(task.lease.id),
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(JSON.stringify(runtime.snapshot())).not.toContain(task.lease.id);
    expect(taskStops).toBe(1);
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
  });

  it.each([
    ["uppercase characters", "task_Public_1"],
    ["a missing task prefix", "public_task_1"],
    ["an empty task suffix", "task_"],
  ])("terminally rejects a generated public ID with %s", async (_label, generatedId) => {
    let taskStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: activeTaskFixture,
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
        },
      },
      createPublicTaskId: () => generatedId,
    });

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(taskStops).toBe(1);
  });

  it("terminally fails closed without publishing a task when public ID generation throws", async () => {
    let taskSubscriptions = 0;
    let taskStops = 0;
    let lifecycleStops = 0;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: activeTaskFixture,
        budget: activeBudgetFixture,
        stop: () => {
          taskStops += 1;
        },
        subscribe: () => {
          taskSubscriptions += 1;
          return () => undefined;
        },
      },
      createPublicTaskId: () => {
        throw new Error("private generator failure");
      },
    });
    const events: RuntimeEvent[] = [];
    runtime.subscribe((event) => events.push(event));

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      task: null,
      lastError: { code: "TASK_STATE_UNKNOWN" },
    });
    expect(events).toEqual([]);
    expect(taskSubscriptions).toBe(0);
    expect(taskStops).toBe(1);
    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
  });

  it.each(malformedMinecraftCases)(
    "terminally rejects a known Minecraft event when %s",
    async (_label, malformedEvent) => {
      let minecraftListener: ((event: unknown) => void) | undefined;
      let taskStops = 0;
      let lifecycleStops = 0;
      const runtime = new RuntimeFacade({
        lifecycle: {
          start: async () => undefined,
          stop: async () => {
            lifecycleStops += 1;
          },
        },
        task: {
          current: activeTaskFixture,
          budget: activeBudgetFixture,
          stop: () => {
            taskStops += 1;
          },
        },
        minecraft: {
          subscribe: (listener) => {
            minecraftListener = listener as (event: unknown) => void;
            return () => undefined;
          },
        },
        createPublicTaskId: () => "task_public_malformed_minecraft_task",
      });
      await runtime.start();

      minecraftListener?.(malformedEvent);

      expect(runtime.snapshot()).toMatchObject({
        lifecycle: "failed",
        minecraft: { state: "disconnected", sessionId: null },
        task: null,
        lastError: { code: "MINECRAFT_STATE_UNKNOWN" },
      });
      expect(taskStops).toBe(1);
      await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
      expect(lifecycleStops).toBe(1);
    },
  );

  it("does not invoke an accessor while rejecting a malformed Minecraft event", () => {
    minecraftAccessorReads = 0;
    let minecraftListener: ((event: unknown) => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: unknown) => void;
          return () => undefined;
        },
      },
    });

    minecraftListener?.(accessorBackedOwnerOffline);

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      lastError: { code: "MINECRAFT_STATE_UNKNOWN" },
    });
    expect(minecraftAccessorReads).toBe(0);
  });

  it("accepts exact bounded Minecraft event variants including world_changed", async () => {
    let minecraftListener: ((event: unknown) => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: unknown) => void;
          return () => undefined;
        },
      },
    });
    await runtime.start();

    for (const event of [
      { kind: "connected" },
      { kind: "connected", reason: "ready" },
      { kind: "disconnected", reason: "retry" },
      { kind: "chat", username: "owner", message: "hello" },
      { kind: "owner_online", username: "owner" },
      { kind: "owner_offline", username: "owner" },
      { kind: "death" },
      {
        kind: "hostile_nearby",
        entityId: 1,
        entityKind: "zombie",
        position: { x: 0.5, y: 64, z: -2.5 },
      },
      {
        kind: "hostile_close",
        entityId: 1,
        entityKind: "zombie",
        position: { x: 0.5, y: 64, z: -2.5 },
      },
      { kind: "world_changed" },
    ]) {
      minecraftListener?.(event);
    }

    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "running",
      minecraft: { state: "disconnected", sessionId: null },
      lastError: null,
    });
  });

  it("isolates listener exceptions and fails unknown backend state closed", () => {
    let minecraftListener: ((event: unknown) => void) | undefined;
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: unknown) => void;
          return () => undefined;
        },
      },
    });
    const observed: RuntimeEvent[] = [];
    runtime.subscribe(() => {
      throw new Error("desktop listener failed");
    });
    runtime.subscribe((event) => observed.push(event));

    expect(() =>
      minecraftListener?.({
        kind: "unknown",
        credential: "sk-test-credential",
        path: "C:\\Users\\Owner\\private",
        leaseId: "lease-super-secret",
      }),
    ).not.toThrow();

    expect(runtime.snapshot()).toMatchObject({
      minecraft: { state: "disconnected", sessionId: null },
      lastError: {
        code: "MINECRAFT_STATE_UNKNOWN",
        message: "Minecraft state is unavailable",
      },
    });
    const serialized = JSON.stringify({ snapshot: runtime.snapshot(), observed });
    expect(serialized.length).toBeLessThan(4_096);
    expect(serialized).not.toContain("sk-test");
    expect(serialized).not.toContain("C:\\Users");
    expect(serialized).not.toContain("lease-super-secret");
  });

  it("terminally fails a malformed Minecraft event during reentrant publication", async () => {
    let minecraftListener: ((event: unknown) => void) | undefined;
    let active: ActiveTask | null = activeTaskFixture();
    let budget = activeBudgetFixture();
    let lifecycleStops = 0;
    const stopReasons: TaskStopReason[] = [];
    const deliveries: string[] = [];
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => {
          lifecycleStops += 1;
        },
      },
      task: {
        current: () => active,
        budget: () => budget,
        stop: (reason) => {
          stopReasons.push(reason);
          active = null;
          budget = { ...inactiveBudget(), stopReason: reason };
        },
      },
      minecraft: {
        subscribe: (listener) => {
          minecraftListener = listener as (event: unknown) => void;
          return () => undefined;
        },
      },
      createPublicTaskId: () => "task_public_reentrant_task",
    });
    let injectedUnknown = false;
    runtime.subscribe((event) => {
      deliveries.push(`first:${event.kind}`);
      if (!injectedUnknown && event.kind === "minecraft" && event.state.state === "connected") {
        injectedUnknown = true;
        minecraftListener?.({
          kind: "unknown",
          credential: "sk-test-credential",
          path: "C:\\Users\\Owner\\private",
        });
      }
    });
    runtime.subscribe((event) => deliveries.push(`second:${event.kind}`));
    await runtime.start();

    minecraftListener?.({ kind: "connected" });

    expect(stopReasons).toEqual(["failed"]);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      minecraft: { state: "disconnected", sessionId: null },
      task: null,
      lastError: {
        code: "MINECRAFT_STATE_UNKNOWN",
        message: "Minecraft state is unavailable",
      },
    });
    const firstConnected = deliveries.indexOf("first:minecraft");
    const secondConnected = deliveries.indexOf("second:minecraft", firstConnected);
    const firstError = deliveries.indexOf("first:error");
    expect(firstConnected).toBeGreaterThanOrEqual(0);
    expect(secondConnected).toBeGreaterThan(firstConnected);
    expect(firstError).toBeGreaterThan(secondConnected);

    await expect(runtime.stop("process_exit")).resolves.toBeUndefined();
    expect(lifecycleStops).toBe(1);
    const terminalDeliveryCount = deliveries.length;
    minecraftListener?.({ kind: "connected" });
    expect(deliveries).toHaveLength(terminalDeliveryCount);
    expect(runtime.snapshot()).toMatchObject({
      lifecycle: "failed",
      minecraft: { state: "disconnected", sessionId: null },
      task: null,
      lastError: { code: "MINECRAFT_STATE_UNKNOWN" },
    });
    expect(stopReasons).toEqual(["failed"]);
  });

  it("fails a malformed inactive task budget closed with bounded error data", () => {
    const runtime = new RuntimeFacade({
      lifecycle: {
        start: async () => undefined,
        stop: async () => undefined,
      },
      task: {
        current: () => null,
        budget: () => ({
          ...inactiveBudget(),
          toolCalls: Number.POSITIVE_INFINITY,
        }),
        stop: () => undefined,
      },
    });

    expect(runtime.snapshot()).toMatchObject({
      task: null,
      lastError: {
        code: "TASK_STATE_UNKNOWN",
        message: "Task state is unavailable",
      },
    });
    expect(JSON.stringify(runtime.snapshot()).length).toBeLessThan(2_048);
  });
});
