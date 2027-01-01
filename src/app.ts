import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { SurvivalController } from "./autonomy/survivalController.js";
import { PendingEffects } from "./resources/pendingEffects.js";
import { OrePreviewPreferences } from "./storage/orePreviewPreferences.js";
import { housePublisher } from "./companion/houseStudio.js";
import { JourneyPreferences } from "./storage/journeyPreferences.js";
import { PendingEffectGuard } from "./resources/pendingEffectGuard.js";
import { ResourceLandmarkStore, type ResourceLandmarkScope } from "./memory/resourceLandmarks.js";
import { VerifiedExperienceStore } from "./memory/verifiedExperienceStore.js";
import { ActionExecutor } from "./actions/actionExecutor.js";
import {
  CompanionActionQueue,
  type ActionQueueEvent,
  type ActionQueueSnapshot,
} from "./actions/actionQueue.js";
import { QueuedActionRunner } from "./actions/queuedActionRunner.js";
import { AutonomyScheduler } from "./autonomy/autonomyScheduler.js";
import { CodexAppServerClient } from "./codex/appServerClient.js";
import { createMinecraftDynamicTools } from "./codex/minecraftDynamicTools.js";
import {
  createBundledCodexLaunchConfig,
  resolveDefaultCodexLaunchConfig,
  resolveModelProvider,
  runCodexLoginStatus,
  spawnCodexAppServerTransport,
  type CodexLaunchConfig,
} from "./codex/jsonRpcProcess.js";
import { directModels } from "./codex/directModels.js";
import { ChatCompletionClient, DeepSeekInference } from "./codex/chatCompletionClient.js";
import { LocalInference } from "./codex/localInference.js";
import type { ResolvedModelSelection } from "./codex/modelCatalog.js";
import { selectModel } from "./codex/modelSelector.js";
import { ChatRouter } from "./companion/chatRouter.js";
import { CompanionService } from "./companion/companionService.js";
import {
  TaskController,
  type TaskAuditCallback,
  type TaskAuditData,
  type TaskAuditEvent,
} from "./companion/taskController.js";
import { loadConfig, resolveCoreAppPaths } from "./config/loadConfig.js";
import type { AppConfig, AppPaths, ConfirmedRuntimeConnection } from "./config/schema.js";
export type { AppPaths } from "./config/schema.js";
import { AuditLogger, type AuditEvent } from "./logging/auditLogger.js";
import { SafeLogger } from "./logging/safeLogger.js";
import { startMcpServer, type RunningMcpServer } from "./mcp/mcpServer.js";
import {
  verifyMinecraftMcp,
  type McpReadinessErrorCode,
  type McpReadinessSnapshot,
} from "./mcp/mcpReadiness.js";
import { TurnToolBudget } from "./mcp/toolBudget.js";
import {
  createTrustedSnapshotStore,
  MINECRAFT_TOOL_NAMES,
  type ToolRegistryDependencies,
  type TrustedSnapshotStore,
} from "./mcp/toolRegistry.js";
import { MemoryStore } from "./memory/memoryStore.js";
import { MemoryMigration } from "./memory/memoryMigration.js";
import { ScopedMemoryStore } from "./memory/scopedMemoryStore.js";
import { StateStore } from "./memory/stateStore.js";
import type { MinecraftEvent, MinecraftPort } from "./minecraft/minecraftPort.js";
import { MineflayerAdapter } from "./minecraft/mineflayerAdapter.js";
import { ModeManager } from "./mode/modeManager.js";
import {
  FarmingPreferenceStore,
  type FarmingPreferenceAccess,
  type FarmingPreference,
} from "./profile/farmingPreferenceStore.js";
import { ProfileStore } from "./profile/profileStore.js";
import type { CompanionProfile } from "./profile/profileSchema.js";
import { OwnerIdentityError, type OwnerIdentitySnapshot } from "./identity/ownerIdentity.js";
import { OwnerIdentityService } from "./identity/ownerIdentityService.js";
import { RuntimeFacade, type RuntimeTaskProjection } from "./runtime/runtimeFacade.js";
import type {
  ActionCapabilitySnapshot,
  CompanionRecoveryState,
  RuntimeAuthorityLoss,
} from "./runtime/runtimeEvents.js";
import { ConfirmationStore } from "./safety/confirmationStore.js";
import { SafetyEngine, type SafetyContext } from "./safety/safetyEngine.js";
import { TaskControllerBudget, type TaskLimits } from "./safety/taskBudget.js";
import { effectiveSafetyProfile, type RuntimeSafetyConfiguration } from "./safety/safetyProfile.js";
import { MaintenanceRepository } from "./resources/maintenanceRepository.js";
import { MaintenanceCoordinator } from "./resources/maintenanceCoordinator.js";
import {
  LegacyMaintenanceReviewError,
  type LegacyMaintenanceReviewPort,
} from "./resources/legacyMaintenanceReviewTypes.js";
import type { LegacyReviewAuthority } from "./resources/legacyMaintenanceReview.js";
import { ResourceActionGuard } from "./resources/resourceActionGuard.js";
import { LiveSaveBinding } from "./world/liveSaveBinding.js";
import { deriveSaveProfileId, saveResourceScope } from "./world/saveIdentity.js";

const MCP_HOST = "127.0.0.1" as const;
const MCP_PORT = 32123;

export interface WhiteLilyApp {
  start(): Promise<void>;
  stop(): Promise<void>;
}

interface ManagedMcp {
  start(): Promise<void>;
  stop(): Promise<void>;
  snapshot?(): ActionCapabilitySnapshot | null;
  subscribe?(listener: (snapshot: ActionCapabilitySnapshot | null) => void): () => void;
}

interface ManagedCodex {
  assertChatGptLogin?(): Promise<void>;
  start(): Promise<void>;
  listModels(): Promise<string[]>;
  stop(): Promise<void>;
}

interface ManagedMinecraft {
  desktopInventory?(): readonly { name: string; count: number }[];
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onEvent?(listener: (event: MinecraftEvent) => void): () => void;
}

interface ManagedCompanion {
  start(preselectedModel: string): Promise<void>;
  switchModel(
    selection: ResolvedModelSelection,
    commitPreference: () => Promise<void>,
  ): Promise<void>;
  stop(): Promise<void>;
  ownerIdentityChanged?(snapshot: OwnerIdentitySnapshot): void;
  applyProfile?(profile: CompanionProfile): void;
  setMemoryScope?(scope: import("./memory/scopedMemoryStore.js").MemoryContextScope): void;
  submitOwnerMessage?(text: string): boolean;
  submitDesktopConfirmation?(command: string): boolean;
  adjustOwnerTaskLimits?(privateId: string, changes: Partial<TaskLimits>): TaskLimits;
  desktopRecoveryState?(): CompanionRecoveryState | undefined;
  desktopModelIssue?(): import("./codex/modelIssue.js").ModelIssue | undefined;
  requestDesktopRecovery?(): boolean;
  recentTranscript?(): readonly import("./companion/transcript.js").CompanionTranscriptEntry[];
}

interface ManagedExecutor {
  stopAll(): void | Promise<void>;
}

export interface AppRuntime {
  activateWorldIdentity?(): Promise<void>;
  ensureMaintenanceView?(): Promise<void>;
  legacyMaintenanceReview?: LegacyMaintenanceReviewPort;
  invalidateWorldIdentity?(): void;
  preferredModel: string;
  mcp: ManagedMcp;
  codex: ManagedCodex;
  selectModel(available: readonly string[], preferred: string): string | Promise<string>;
  switchModel(
    selection: ResolvedModelSelection,
    commitPreference: () => Promise<void>,
  ): Promise<void>;
  minecraft: ManagedMinecraft;
  companion: ManagedCompanion;
  executor: ManagedExecutor;
  taskProjection?: Pick<RuntimeTaskProjection, "status" | "subscribe">;
  actionQueueProjection?: {
    snapshot(): ActionQueueSnapshot;
    subscribe(listener: (event: ActionQueueEvent) => void): () => void;
  };
}

export interface AppCompositionContext {
  readTaskLimitPreferences?: () => Promise<Partial<TaskLimits>>;
  readonly lanSessionFingerprint?: string;
  config: AppConfig;
  codexLaunchConfig: CodexLaunchConfig;
  runtimeModelSelection?: ResolvedModelSelection;
  paths: AppPaths;
  mode: ModeManager;
  budget: TurnToolBudget;
  taskController: TaskController;
  ownerIdentity: OwnerIdentityProvider;
  farmingPreference: FarmingPreferenceAccess;
  scopedMemories: ScopedMemoryStore;
  logger: Pick<SafeLogger, "info" | "error">;
  workspaceVersion: string;
  reportAuthorityLoss(event: RuntimeAuthorityLoss): void;
  worldSafety: RuntimeSafetyConfiguration;
}

export interface OwnerIdentityProvider {
  snapshot(): OwnerIdentitySnapshot;
  setPresence(input: {
    revision: number;
    ownerUsername: string;
    presence: "online" | "offline";
  }): void;
  subscribe(listener: (snapshot: OwnerIdentitySnapshot) => void): () => void;
}

export interface CreateAppOptions {
  readTaskLimitPreferences?: () => Promise<Partial<TaskLimits>>;
  cwd?: string;
  dataRoot?: string;
  codexResourceDirectory?: string;
  codexClient?: CodexAppServerClient | ChatCompletionClient;
  confirmedMinecraftConnection?: ConfirmedRuntimeConnection;
  runtimeInitialRevision?: number;
  runtimeModelSelection?: ResolvedModelSelection;
  workspaceVersion?: string;
  worldSafety?: RuntimeSafetyConfiguration;
  ownerIdentity?: OwnerIdentityProvider;
  farmingPreferenceStore?: FarmingPreferenceStore;
  scopedMemories?: ScopedMemoryStore;
  runtimeFactory?: (context: AppCompositionContext) => AppRuntime | Promise<AppRuntime>;
}

class RuntimeFarmingPreference implements FarmingPreferenceAccess {
  constructor(
    private readonly store: FarmingPreferenceStore,
    private envelope: Awaited<ReturnType<FarmingPreferenceStore["read"]>>,
  ) {}

  snapshot(): Readonly<FarmingPreference> {
    return Object.freeze(structuredClone(this.envelope.value));
  }

  setAllowed(guard?: () => boolean): Promise<Readonly<FarmingPreference>> {
    return this.setStatus("allowed", guard);
  }

  setDenied(): Promise<Readonly<FarmingPreference>> {
    return this.setStatus("denied");
  }

  private async setStatus(
    status: "allowed" | "denied",
    guard?: () => boolean,
  ): Promise<Readonly<FarmingPreference>> {
    const expectedRevision = this.envelope.revision;
    const committed =
      status === "allowed"
        ? await this.store.setAllowed(expectedRevision, guard)
        : await this.store.setDenied(expectedRevision);
    this.envelope = committed;
    return this.snapshot();
  }
}

interface RuntimeCompositionObservers {
  taskChanged?(): void;
  modelSelected?(model: string): void;
  invalidateTaskBeforeStartupCleanup?: boolean;
  authorityLost?(event: RuntimeAuthorityLoss): void;
}

interface ComposedApp {
  lifecycle: WhiteLilyAppLifecycle;
  runtime: AppRuntime;
  taskBudget: TaskControllerBudget;
  taskController: TaskController;
  mode: ModeManager;
}

interface AttemptedComponents {
  mcp: boolean;
  codex: boolean;
  minecraft: boolean;
  companion: boolean;
}

interface StartupAttempt {
  phases: AttemptedComponents;
  cancelled: boolean;
  cleanupPromise?: Promise<void>;
}

interface WhiteLilyLifecycleHooks {
  beforeStartupCleanup?(): void | Promise<void>;
  beforeStopCleanup?(): void;
  afterCleanup?(): void | Promise<void>;
}

class PersistentTaskAudit {
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly logger: Pick<SafeLogger, "info" | "error">,
    private readonly audit: Pick<AuditLogger, "append">,
    private readonly budget: TaskControllerBudget,
  ) {}

  readonly record: TaskAuditCallback = (event, data) => {
    const fields = taskAuditFields(event, data, this.budget);
    const auditEvent = taskAuditEvent(event, data, this.budget);
    this.tail = this.tail
      .catch(() => undefined)
      .then(async () => {
        let failed = false;
        try {
          await this.audit.append(auditEvent);
        } catch {
          failed = true;
        }
        try {
          await this.logger.info(event, fields);
        } catch {
          failed = true;
        }
        if (failed) throw new Error("task audit write failed");
      })
      .catch(() =>
        Promise.resolve()
          .then(() =>
            this.logger.error("task_audit_write_failed", {
              code: "audit_write_failed",
            }),
          )
          .catch(() => undefined),
      );
  };

  async flush(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.tail;
      await pending;
    } while (pending !== this.tail);
  }
}

function taskAuditEvent(
  event: TaskAuditEvent,
  data: TaskAuditData,
  budget: TaskControllerBudget,
): AuditEvent {
  const snapshot = budget.snapshot();
  return {
    schemaVersion: 1,
    timestamp: event === "task_started" ? data.startedAt : new Date().toISOString(),
    kind: event,
    detail: {
      startedAt: data.startedAt,
      expectedActionCategoryCount: data.expectedActionCategoryCount,
      maxToolCalls: data.limits.maxToolCalls,
      maxBlockChanges: data.limits.maxBlockChanges,
      maxHorizontalTravel: data.limits.maxHorizontalTravel,
      maxDurationMs: data.limits.maxDurationMs,
      maxDangerousOperations: data.limits.maxDangerousOperations,
      toolCalls: snapshot.toolCalls,
      blockChanges: snapshot.blockChanges,
      horizontalTravel: snapshot.horizontalTravel,
      dangerousOperations: snapshot.dangerousOperations,
      ...(event === "task_stopped" && "reason" in data ? { reason: data.reason } : {}),
    },
  };
}

function taskAuditFields(
  event: TaskAuditEvent,
  data: TaskAuditData,
  budget: TaskControllerBudget,
): Record<string, unknown> {
  const snapshot = budget.snapshot();
  return {
    startedAt: data.startedAt,
    expectedActionCategoryCount: data.expectedActionCategoryCount,
    limits: {
      maxToolCalls: data.limits.maxToolCalls,
      maxBlockChanges: data.limits.maxBlockChanges,
      maxHorizontalTravel: data.limits.maxHorizontalTravel,
      maxDurationMs: data.limits.maxDurationMs,
      maxDangerousOperations: data.limits.maxDangerousOperations,
    },
    counters: {
      toolCalls: snapshot.toolCalls,
      blockChanges: snapshot.blockChanges,
      horizontalTravel: snapshot.horizontalTravel,
      dangerousOperations: snapshot.dangerousOperations,
    },
    ...(event === "task_stopped" && "reason" in data ? { reason: data.reason } : {}),
  };
}

function emptyAttempts(): AttemptedComponents {
  return { mcp: false, codex: false, minecraft: false, companion: false };
}

async function writeWhenMissing(path: string, contents: string): Promise<void> {
  try {
    await writeFile(path, contents, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

async function initializeStorage(paths: AppPaths): Promise<void> {
  await Promise.all([
    mkdir(dirname(paths.memories), { recursive: true }),
    mkdir(paths.profiles, { recursive: true }),
    mkdir(paths.worlds, { recursive: true }),
    mkdir(paths.logs, { recursive: true }),
    mkdir(paths.diagnostics, { recursive: true }),
    mkdir(paths.migrationSnapshots, { recursive: true }),
  ]);
  await writeWhenMissing(paths.memories, "[]\n");
  await writeWhenMissing(
    paths.runtimeState,
    `${JSON.stringify(
      {
        lastMode: "friend",
        paused: false,
        unfinishedTaskSummary: null,
        worldInvalidated: false,
      },
      null,
      2,
    )}\n`,
  );
  await writeWhenMissing(paths.log, "");
}

export function createTrustedSafetyContextProvider(
  minecraft: Pick<MinecraftPort, "snapshot">,
  ownerUsername: () => string,
  trustedSnapshots: TrustedSnapshotStore,
  wheatFarmingAllowed: () => boolean = () => false,
): () => Promise<SafetyContext> {
  return async (): Promise<SafetyContext> => {
    const snapshot = await minecraft.snapshot(ownerUsername());
    trustedSnapshots.publish(snapshot);
    const owner = structuredClone(snapshot.ownerPosition ?? snapshot.botPosition);
    const botPosition = structuredClone(snapshot.botPosition);
    if (snapshot.worldSpawn === undefined) {
      return { owner, botPosition, wheatFarmingAllowed: wheatFarmingAllowed() };
    }
    return {
      spawn: structuredClone(snapshot.worldSpawn),
      botPosition,
      owner,
      wheatFarmingAllowed: wheatFarmingAllowed(),
    };
  };
}

export type ActionCapabilityErrorCode =
  | McpReadinessErrorCode
  | "port_conflict"
  | "server_start_failed"
  | "server_closed"
  | "startup_stopped";

export class ActionCapabilityError extends Error {
  constructor(readonly code: ActionCapabilityErrorCode) {
    super("Minecraft action capability is unavailable");
    this.name = "ActionCapabilityError";
  }
}

export interface McpLifecycleOptions {
  readonly workspaceVersion: string;
  readonly readinessTimeoutMs?: number;
  readonly startServer?: typeof startMcpServer;
  readonly verify?: (options: {
    readonly url: string;
    readonly expectedToolNames: readonly string[];
    readonly timeoutMs: number;
  }) => Promise<McpReadinessSnapshot>;
  readonly onActionUnavailable?: () => void;
  readonly reportAuthorityLoss?: (event: RuntimeAuthorityLoss) => void;
}

interface ActiveMcpServer {
  readonly server: RunningMcpServer;
  readonly generation: number;
  closed: boolean;
  stopPromise?: Promise<void>;
}

export class McpLifecycle implements ManagedMcp {
  private activeServer: ActiveMcpServer | undefined;
  private starting: { generation: number; operation: Promise<void> } | undefined;
  private generation = 0;
  private actionSnapshot: ActionCapabilitySnapshot | null = null;
  private readonly listeners = new Set<(snapshot: ActionCapabilitySnapshot | null) => void>();
  private readonly options: Required<
    Pick<McpLifecycleOptions, "workspaceVersion" | "readinessTimeoutMs" | "startServer" | "verify">
  > &
    Pick<McpLifecycleOptions, "onActionUnavailable" | "reportAuthorityLoss">;

  constructor(
    private readonly dependencies: ToolRegistryDependencies,
    options: McpLifecycleOptions,
  ) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(options.workspaceVersion)) {
      throw new Error("Workspace version is invalid");
    }
    const readinessTimeoutMs = options.readinessTimeoutMs ?? 5_000;
    if (!Number.isSafeInteger(readinessTimeoutMs) || readinessTimeoutMs <= 0) {
      throw new Error("MCP readiness timeout is invalid");
    }
    this.options = {
      workspaceVersion: options.workspaceVersion,
      readinessTimeoutMs,
      startServer: options.startServer ?? startMcpServer,
      verify: options.verify ?? verifyMinecraftMcp,
      ...(options.onActionUnavailable === undefined
        ? {}
        : { onActionUnavailable: options.onActionUnavailable }),
      ...(options.reportAuthorityLoss === undefined
        ? {}
        : { reportAuthorityLoss: options.reportAuthorityLoss }),
    };
  }

  snapshot(): ActionCapabilitySnapshot | null {
    return this.actionSnapshot === null ? null : structuredClone(this.actionSnapshot);
  }

  subscribe(listener: (snapshot: ActionCapabilitySnapshot | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.starting) {
      await this.starting.operation;
      return;
    }
    const existing = this.activeServer;
    if (
      existing !== undefined &&
      existing.generation === this.generation &&
      !existing.closed &&
      this.actionSnapshot?.state === "ready"
    ) {
      return;
    }
    if (existing !== undefined) {
      if (this.activeServer === existing) this.activeServer = undefined;
      await this.stopServer(existing).catch(() => undefined);
    }
    const generation = ++this.generation;
    const operation = (async (): Promise<void> => {
      this.publish({
        state: "starting",
        workspaceVersion: this.options.workspaceVersion,
      });
      let server: RunningMcpServer;
      try {
        server = await this.options.startServer({
          host: MCP_HOST,
          port: MCP_PORT,
          dependencies: this.dependencies,
        });
      } catch (error) {
        if (generation !== this.generation) {
          throw new ActionCapabilityError("startup_stopped");
        }
        const code =
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EADDRINUSE"
            ? "port_conflict"
            : "server_start_failed";
        this.publishFailed(code, false, 0);
        throw new ActionCapabilityError(code);
      }
      const active: ActiveMcpServer = {
        server,
        generation,
        closed: false,
      };
      this.activeServer = active;
      const closed = server.closed.then(
        () => {
          active.closed = true;
          this.handleServerClosed(active);
          return { kind: "closed" as const };
        },
        () => {
          active.closed = true;
          this.handleServerClosed(active);
          return { kind: "closed" as const };
        },
      );
      if (generation !== this.generation) {
        if (this.activeServer === active) this.activeServer = undefined;
        await this.stopServer(active).catch(() => undefined);
        throw new ActionCapabilityError("startup_stopped");
      }
      let outcome:
        | { readonly kind: "readiness"; readonly snapshot: McpReadinessSnapshot }
        | { readonly kind: "closed" };
      try {
        outcome = await Promise.race([
          this.options
            .verify({
              url: server.url,
              expectedToolNames: MINECRAFT_TOOL_NAMES,
              timeoutMs: this.options.readinessTimeoutMs,
            })
            .then((snapshot) => ({ kind: "readiness" as const, snapshot })),
          closed,
        ]);
      } catch {
        if (this.activeServer === active) this.activeServer = undefined;
        await this.stopServer(active).catch(() => undefined);
        if (generation !== this.generation) {
          throw new ActionCapabilityError("startup_stopped");
        }
        this.publishFailed("connection_failed", false, 0);
        throw new ActionCapabilityError("connection_failed");
      }
      if (outcome.kind === "closed") {
        if (this.activeServer === active) this.activeServer = undefined;
        if (generation !== this.generation) {
          throw new ActionCapabilityError("startup_stopped");
        }
        await this.stopServer(active).catch(() => undefined);
        this.publishFailed("server_closed", false, 0);
        throw new ActionCapabilityError("server_closed");
      }
      if (generation !== this.generation) {
        if (this.activeServer === active) this.activeServer = undefined;
        await this.stopServer(active).catch(() => undefined);
        throw new ActionCapabilityError("startup_stopped");
      }
      if (active.closed || this.activeServer !== active) {
        if (this.activeServer === active) this.activeServer = undefined;
        await this.stopServer(active).catch(() => undefined);
        this.publishFailed("server_closed", false, 0);
        throw new ActionCapabilityError("server_closed");
      }
      const readiness = outcome.snapshot;
      if (readiness.state === "failed") {
        if (this.activeServer === active) this.activeServer = undefined;
        await this.stopServer(active).catch(() => undefined);
        this.publishFailed(
          readiness.errorCode ?? "connection_failed",
          false,
          readiness.discoveredToolCount,
        );
        throw new ActionCapabilityError(readiness.errorCode ?? "connection_failed");
      }
      this.publish({
        state: "ready",
        workspaceVersion: this.options.workspaceVersion,
        mcpListening: true,
        discoveredToolCount: readiness.discoveredToolCount,
      });
    })();
    this.starting = { generation, operation };
    try {
      await operation;
    } finally {
      if (this.starting?.operation === operation) this.starting = undefined;
    }
  }

  async stop(): Promise<void> {
    this.generation += 1;
    const active = this.activeServer;
    this.activeServer = undefined;
    if (active !== undefined) await this.stopServer(active);
    if (this.actionSnapshot !== null) this.publish(null);
  }

  private handleServerClosed(active: ActiveMcpServer): void {
    if (
      this.activeServer !== active ||
      active.generation !== this.generation ||
      this.actionSnapshot?.state !== "ready"
    ) {
      return;
    }
    const discoveredToolCount = this.actionSnapshot.discoveredToolCount;
    this.activeServer = undefined;
    this.publishFailed("server_closed", false, discoveredToolCount);
    try {
      this.options.onActionUnavailable?.();
    } catch {
      // The failed action state remains authoritative if local containment reports an error.
    }
    try {
      this.options.reportAuthorityLoss?.({ reason: "action_unavailable" });
    } catch {
      // Authority-loss reporting cannot weaken local action containment.
    }
  }

  private stopServer(active: ActiveMcpServer): Promise<void> {
    active.stopPromise ??= active.server.stop();
    return active.stopPromise;
  }

  private publishFailed(
    errorCode: ActionCapabilityErrorCode,
    mcpListening: boolean,
    discoveredToolCount: number,
  ): void {
    this.publish({
      state: "failed",
      workspaceVersion: this.options.workspaceVersion,
      mcpListening,
      discoveredToolCount,
      errorCode,
    });
  }

  private publish(snapshot: ActionCapabilitySnapshot | null): void {
    this.actionSnapshot = snapshot === null ? null : structuredClone(snapshot);
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot === null ? null : structuredClone(snapshot));
      } catch {
        // Action-state observers cannot affect the MCP lifecycle.
      }
    }
  }
}

// Expose a positive list of chat and observation capabilities. Optional gameplay
// methods (including save evidence, previews and teleport) are absent entirely.
function basicChatPort(transport: MinecraftPort): MinecraftPort {
  const unavailable = async (): Promise<never> => {
    throw new Error("MINECRAFT_CHAT_ONLY");
  };
  return {
    connect: () => transport.connect(),
    disconnect: () => transport.disconnect(),
    onEvent: (listener) => transport.onEvent(listener),
    isOwnerOnline: (name) => transport.isOwnerOnline(name),
    snapshot: (name) => transport.snapshot(name),
    say: (message) => transport.say(message),
    findBlock: unavailable,
    inspectBlock: unavailable,
    findBlocks: unavailable,
    furnaceSnapshot: unavailable,
    moveTo: unavailable,
    followOwner: unavailable,
    lookAt: unavailable,
    jump: unavailable,
    digBlock: unavailable,
    placeBlock: unavailable,
    craftItem: unavailable,
    smeltItem: unavailable,
    collectDropped: unavailable,
    equipItem: unavailable,
    attackHostile: unavailable,
    approachFoodFish: unavailable,
    attackFoodFish: unavailable,
    wait: unavailable,
    fish: unavailable,
    consumeItem: unavailable,
    sleepInBed: unavailable,
    wakeUp: unavailable,
    tillSoil: unavailable,
    plantCrop: unavailable,
    harvestCrop: unavailable,
  };
}

export function createProductionRuntime(
  context: AppCompositionContext,
  sharedCodexClient?: CodexAppServerClient | ChatCompletionClient,
): AppRuntime {
  const { config, paths, mode, budget, taskController, logger } = context;
  const { basicJavaVersion } = context.worldSafety;
  const basic = basicJavaVersion !== undefined;
  if (
    basic &&
    (context.worldSafety.compatibilityVerified ||
      context.worldSafety.requestedPreset !== "conservative" ||
      context.worldSafety.activateSaveIdentity ||
      context.worldSafety.resourceWorldId !== undefined)
  )
    throw new Error("MINECRAFT_VERSION_UNVERIFIED");
  const effectiveWorldSafety = effectiveSafetyProfile(
    context.worldSafety.requestedPreset,
    context.worldSafety.compatibilityVerified,
  );
  const codex = sharedCodexClient ?? createModelClient(context);
  const runtimeModelSelection =
    context.runtimeModelSelection ??
    (codex instanceof ChatCompletionClient ? directSelection(codex, config.codex) : undefined);
  const preferredModel = runtimeModelSelection?.modelId ?? config.codex.preferredModel;
  const reasoningEffort = runtimeModelSelection?.reasoningEffort ?? config.codex.reasoningEffort;
  const ownerUsername = (): string => {
    const snapshot = context.ownerIdentity.snapshot();
    if (!snapshot.configured || snapshot.ownerUsername === null) {
      throw new OwnerIdentityError("OWNER_IDENTITY_REQUIRED");
    }
    return snapshot.ownerUsername;
  };
  const confirmations = new ConfirmationStore();
  const safety = new SafetyEngine(confirmations, config.safety, (lease) =>
    taskController.isLeaseLive(lease),
  );
  const minecraft = new MineflayerAdapter({
    ...config.minecraft,
    ...(basic ? { basicJavaVersion } : {}),
    currentOwner: () => context.ownerIdentity.snapshot(),
    dataRoot: paths.dataRoot,
    ...(context.lanSessionFingerprint
      ? { lanSessionFingerprint: context.lanSessionFingerprint }
      : {}),
  });
  const port = basic ? basicChatPort(minecraft) : minecraft;
  let companion: CompanionService | undefined;
  let respawnMemoryMode: ReturnType<CompanionService["getMemoryScope"]>["mode"] | undefined;
  const saveBinding = new LiveSaveBinding({
    ...(context.worldSafety.activateSaveIdentity
      ? { commit: context.worldSafety.activateSaveIdentity }
      : {}),
    setMemoryWorld: (worldId) =>
      companion?.setMemoryScope(
        worldId === null || respawnMemoryMode === "global"
          ? { mode: "global" }
          : { mode: respawnMemoryMode ?? "layered", worldId },
      ),
  });
  const resourceWorldId = (): string | null => {
    const profileId = saveBinding.current();
    if (!context.worldSafety.compatibilityVerified || !profileId) return null;
    try {
      return saveResourceScope(profileId, minecraft.getResourceDimension());
    } catch {
      return null;
    }
  };
  const repository = new MaintenanceRepository({ rootDirectory: paths.dataRoot });
  let retired = false;
  let ownerEpoch = {};
  const ownerKey = () => {
    const owner = context.ownerIdentity.snapshot();
    return JSON.stringify([owner.revision, owner.configured, owner.ownerUsername, owner.presence]);
  };
  let previousOwner = ownerKey();
  const unsubscribeLegacyOwner = context.ownerIdentity.subscribe(() => {
    const next = ownerKey();
    if (next !== previousOwner) {
      previousOwner = next;
      ownerEpoch = {};
    }
  });
  const landmarks = new ResourceLandmarkStore(join(paths.dataRoot, "resource-landmarks.json"));
  const landmarkScope = (): ResourceLandmarkScope | undefined => {
    const profileId = saveBinding.current();
    const worldId = resourceWorldId();
    const generation = companion?.resourceWorldGeneration();
    if (!profileId || !worldId || generation === undefined) return;
    const saveCurrent = saveBinding.captureCurrent(profileId);
    const epoch = ownerEpoch;
    const isCurrent = () => {
      const owner = context.ownerIdentity.snapshot();
      const memory = companion?.getMemoryScope();
      return (
        !retired &&
        saveCurrent() &&
        worldId === resourceWorldId() &&
        generation === companion?.resourceWorldGeneration() &&
        ownerEpoch === epoch &&
        owner.configured &&
        !!owner.ownerUsername &&
        owner.presence !== "offline" &&
        memory?.mode !== "global" &&
        memory?.worldId === profileId
      );
    };
    if (isCurrent()) return { worldId, isCurrent };
  };
  const observeLandmarks = (
    page: import("./resources/resourceTypes.js").ResourceSearchPage,
    generation: number,
  ) => {
    if (generation !== companion?.resourceWorldGeneration()) return;
    const scope = landmarkScope();
    if (scope) void landmarks.observe(scope, page).catch(() => undefined);
  };
  const captureViewAuthority = (): LegacyReviewAuthority => {
    const profileId = saveBinding.current();
    const currentScope = resourceWorldId();
    const owner = context.ownerIdentity.snapshot();
    const generation = companion?.resourceWorldGeneration();
    if (
      retired ||
      !profileId ||
      !currentScope ||
      !owner.configured ||
      owner.ownerUsername === null ||
      owner.presence !== "online" ||
      generation === undefined
    )
      throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
    const saveCurrent = saveBinding.captureCurrent(profileId);
    const epoch = ownerEpoch;
    const assertCurrent = () => {
      const currentOwner = context.ownerIdentity.snapshot();
      if (
        retired ||
        !saveCurrent() ||
        epoch !== ownerEpoch ||
        currentScope !== resourceWorldId() ||
        generation !== companion?.resourceWorldGeneration() ||
        !currentOwner.configured ||
        currentOwner.presence !== "online" ||
        currentOwner.revision !== owner.revision ||
        currentOwner.ownerUsername !== owner.ownerUsername
      )
        throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
    };
    assertCurrent();
    return { currentScope, ownerRevision: owner.revision, assertCurrent };
  };
  const maintenance = new MaintenanceCoordinator({
    store: repository,
    legacyRepository: repository,
    legacyReviewAuthority: () => {
      const view = captureViewAuthority();
      if (!companion) throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_NOT_IDLE");
      const assertIdle = companion.captureLegacyReviewIdle();
      return {
        ...view,
        assertCurrent: () => {
          view.assertCurrent();
          assertIdle();
        },
      };
    },
    isWorldCurrent: (worldId, generation) =>
      worldId === resourceWorldId() && generation === companion?.resourceWorldGeneration(),
  });
  const ensureMaintenanceView = async () => {
    try {
      // First-start presence is not yet populated by CompanionService.start. Probe
      // connected game data without granting authentication, action or task authority.
      const owner = context.ownerIdentity.snapshot();
      const profileId = saveBinding.current();
      const scope = resourceWorldId();
      const generation = companion?.resourceWorldGeneration();
      if (retired || !profileId || !scope || !owner.configured || owner.ownerUsername === null)
        throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
      const saveCurrent = saveBinding.captureCurrent(profileId);
      const epoch = ownerEpoch;
      const online = await minecraft.isOwnerOnline(owner.ownerUsername);
      const currentOwner = context.ownerIdentity.snapshot();
      if (
        retired ||
        !saveCurrent() ||
        epoch !== ownerEpoch ||
        scope !== resourceWorldId() ||
        generation !== companion?.resourceWorldGeneration() ||
        !currentOwner.configured ||
        currentOwner.revision !== owner.revision ||
        currentOwner.ownerUsername !== owner.ownerUsername
      )
        throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
      context.ownerIdentity.setPresence({
        revision: owner.revision,
        ownerUsername: owner.ownerUsername,
        presence: online ? "online" : "offline",
      });
      if (!online) throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_UNAVAILABLE");
      const authority = captureViewAuthority();
      if (!maintenance.isMaintenanceAvailable())
        await maintenance.refreshMaintenanceView(authority.assertCurrent);
      authority.assertCurrent();
    } catch (error) {
      repository.invalidateView();
      maintenance.invalidateActiveActions();
      throw error;
    }
  };
  // Retain comparison keys only. Every replacement transport needs a fresh save proof.
  let reconnectOwner: { name: string; revision: number } | undefined;
  let unsubscribeReconnect: (() => void) | undefined;
  let admittedScope: string | null = null;
  let pendingRespawn: AbortController | undefined;
  const invalidateSave = () => {
    if (admittedScope) respawnMemoryMode ??= companion?.getMemoryScope().mode;
    pendingRespawn?.abort();
    pendingRespawn = undefined;
    repository.invalidateView();
    maintenance.invalidateActiveActions();
    saveBinding.invalidate();
  };
  minecraft.onEvent((event) => {
    if (
      ["world_changed", "disconnected", "bridge_failed", "connection_failed", "death"].includes(
        event.kind,
      )
    ) {
      if (event.kind === "disconnected" && admittedScope && !retired) {
        const owner = context.ownerIdentity.snapshot();
        if (owner.configured && owner.ownerUsername) {
          reconnectOwner ??= { name: owner.ownerUsername, revision: owner.revision };
        } else admittedScope = null;
      } else if (event.kind !== "death") {
        admittedScope = null;
        reconnectOwner = undefined;
      }
      invalidateSave();
    }
  });
  const revalidateSave = async (reconnect: boolean) => {
    const scope = admittedScope;
    const expectedOwner = reconnectOwner;
    if (retired || !scope || !!expectedOwner !== reconnect) {
      if (reconnect) throw new Error("SAVE_IDENTITY_STALE");
      return;
    }
    invalidateSave();
    const pending = new AbortController();
    pendingRespawn = pending;
    const current = () => {
      if (
        retired ||
        pending.signal.aborted ||
        pendingRespawn !== pending ||
        admittedScope !== scope
      )
        throw new Error("SAVE_IDENTITY_STALE");
      if (expectedOwner) {
        const owner = context.ownerIdentity.snapshot();
        if (
          !owner.configured ||
          owner.ownerUsername !== expectedOwner.name ||
          owner.revision !== expectedOwner.revision
        )
          throw new Error("SAVE_IDENTITY_STALE");
      }
    };
    try {
      current();
      const proof = await minecraft.getSaveIdentity(pending.signal);
      current();
      proof.assertFresh();
      if (
        saveResourceScope(deriveSaveProfileId(proof.identity), minecraft.getResourceDimension()) !==
        scope
      )
        throw new Error("SAVE_IDENTITY_STALE");
      if (expectedOwner) {
        if (!(await minecraft.isOwnerOnline(expectedOwner.name)))
          throw new Error("SAVE_IDENTITY_STALE");
        current();
        proof.assertFresh();
      }
      await saveBinding.activate({
        identity: proof.identity,
        isSessionCurrent: proof.isSessionCurrent,
        assertFresh: () => {
          current();
          proof.assertFresh();
        },
      });
      current();
      if (resourceWorldId() !== scope) throw new Error("SAVE_IDENTITY_STALE");
      if (expectedOwner) {
        await ensureMaintenanceView();
        current();
        // Owner events remain fenced while the maintenance snapshot is loaded.
        // Consult the current player list again before publishing the connection.
        if (!(await minecraft.isOwnerOnline(expectedOwner.name)))
          throw new Error("SAVE_IDENTITY_STALE");
        current();
        if (resourceWorldId() !== scope) throw new Error("SAVE_IDENTITY_STALE");
        reconnectOwner = undefined;
      }
      respawnMemoryMode = undefined;
    } catch (error) {
      const stale = pending.signal.aborted;
      if (pendingRespawn === pending) invalidateSave();
      if (reconnect || !stale) throw error;
    } finally {
      if (pendingRespawn === pending) pendingRespawn = undefined;
    }
  };
  const unsubscribeRespawn = minecraft.onSaveRespawn(() => revalidateSave(false));
  const ledger = new PendingEffects(paths.dataRoot);
  const orePreviewPreferences = new OrePreviewPreferences(paths.dataRoot);
  const journeyPreferences = new JourneyPreferences(paths.dataRoot);
  const effectScope = () => {
    const owner = context.ownerIdentity.snapshot();
    const worldId = resourceWorldId();
    const saveId = saveBinding.current();
    const worldGeneration = companion?.resourceWorldGeneration();
    if (
      retired ||
      !saveId ||
      !worldId ||
      worldGeneration === undefined ||
      !owner.configured ||
      !owner.ownerUsername ||
      owner.presence !== "online"
    )
      return null;
    return {
      worldId,
      saveId,
      worldGeneration,
      owner: owner.ownerUsername,
      ownerRevision: owner.revision,
      dimension: minecraft.getResourceDimension(),
      character: config.minecraft.botUsername,
      plantingAuthorized: context.farmingPreference.snapshot().status === "allowed",
    };
  };
  const resourceGuard = new ResourceActionGuard({
    minecraft: port,
    coordinator: maintenance,
    ensureMaintenanceView,
    inventory: (signal) => minecraft.getResourceReader().inventory(signal),
    context: () => {
      const task = survival.resourceContext() ?? companion?.resourceExecutionContext();
      const owner = context.ownerIdentity.snapshot();
      const worldId = resourceWorldId();
      if (!task || !worldId || !owner.configured || owner.presence !== "online") return null;
      return {
        ...task,
        worldId,
        ownerRevision: owner.revision,
        plantingAuthorized: context.farmingPreference.snapshot().status === "allowed",
      };
    },
  });
  const executor = new ActionExecutor(
    port,
    basic
      ? {
          evaluate: (action, ctx) =>
            action.kind === "say"
              ? safety.evaluate(action, ctx)
              : { kind: "deny", reason: "MINECRAFT_CHAT_ONLY" },
          evaluatePermanent: (action, ctx) =>
            action.kind === "say"
              ? safety.evaluatePermanent(action, ctx)
              : { kind: "deny", reason: "MINECRAFT_CHAT_ONLY" },
        }
      : safety,
    confirmations,
    ownerUsername,
    () => taskController.stop("owner_stop"),
    {
      isLeaseLive: (lease) => taskController.isLeaseLive(lease),
      allowsTaskAction: (lease, kind) => taskController.allowsTaskAction(lease, kind),
      walkRoute: (lease, action, origin) => taskController.walkRoute(lease, action, origin),
      reserveAdditionalTravel: (lease, horizontalTravel) =>
        taskController.reserveAdditionalTravel(lease, horizontalTravel),
    },
    new PendingEffectGuard({
      ledger,
      minecraft: port,
      scope: effectScope,
      lifecycle: resourceGuard,
      requiresScope: () => context.worldSafety.compatibilityVerified,
    }),
    (message) => companion?.recordCompanionSay(message),
  );
  const legacyMemories = new MemoryStore(paths.memories);
  const memories = context.scopedMemories;
  const verifiedExperiences = new VerifiedExperienceStore(
    join(paths.dataRoot, "verified-experiences.json"),
  );
  const memoryMigration = new MemoryMigration(undefined, memories, { legacy: legacyMemories });
  const state = new StateStore(paths.state);
  codex.configureRuntime({
    workspacePath: paths.codexWorkspace,
    reasoningEffort,
  });
  const trustedSnapshots = createTrustedSnapshotStore();
  const safetyContextProvider = createTrustedSafetyContextProvider(
    port,
    ownerUsername,
    trustedSnapshots,
    () => context.farmingPreference.snapshot().status === "allowed",
  );

  const actionQueue = new CompanionActionQueue({
    createId: randomUUID,
    now: () => new Date(),
  });
  actionQueue.subscribe((event) => {
    const item = event.item;
    const fields = {
      index: item.index,
      kind: item.kind,
      summary: item.summary,
      status: item.status,
      retryCount: item.retryCount,
      enqueuedAt: item.enqueuedAt,
      ...(item.startedAt === undefined ? {} : { startedAt: item.startedAt }),
      ...(item.endedAt === undefined ? {} : { endedAt: item.endedAt }),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
    };
    void Promise.resolve()
      .then(() => logger.info("action_queue_item_changed", fields))
      .catch(() =>
        Promise.resolve()
          .then(() =>
            logger.error("action_queue_log_failed", {
              code: "queue_log_write_failed",
            }),
          )
          .catch(() => undefined),
      );
  });
  const actionRunner = new QueuedActionRunner({
    queue: actionQueue,
    executor,
    executionContext: () => companion?.queueExecutionContext() ?? null,
    safetyContextProvider,
  });
  const autonomy = new AutonomyScheduler({
    mode,
    minecraft: port,
    ownerUsername,
    requestTurn: async (reason) => {
      if (!companion) throw new Error("companion composition is incomplete");
      await companion.requestAutonomousTurn(reason);
    },
    requestLocalCheck: async (reason) => {
      await companion?.requestAutonomousTurn(reason, { localOnly: true });
    },
    isBusy: () => basic || (companion?.isBusyForAutonomy() ?? true),
  });
  const survival = new SurvivalController({
    minecraft: port,
    taskController,
    mode,
    executor,
    ledger,
    maintenance,
    ensureMaintenanceView,
    dataRoot: paths.dataRoot,
    limits: effectiveWorldSafety.taskLimits,
    safetyContextProvider,
    scope: () => (effectiveWorldSafety.preset === "standard" ? effectScope() : null),
  });
  companion = new CompanionService({
    survival,
    delivery: {
      ledger,
      scope: () =>
        effectiveWorldSafety.preset === "standard" && context.worldSafety.compatibilityVerified
          ? effectScope()
          : null,
    },
    explorationEnabled: !basic && process.env.WHITELILY_RESOURCE_EXPLORATION === "1",
    captureLocalWorld: () => {
      const scope = effectScope();
      if (!scope) return;
      const saveCurrent = saveBinding.captureCurrent(scope.saveId);
      const epoch = ownerEpoch;
      return () =>
        saveCurrent() && ownerEpoch === epoch && effectScope()?.worldId === scope.worldId;
    },
    minecraft: port,
    codex,
    mode,
    memories,
    memoryMigration,
    captureMemoryWorld: (worldId) => saveBinding.captureCurrent(worldId),
    state,
    confirmations,
    executor,
    actionQueue,
    actionRunner,
    farmingPreference: context.farmingPreference,
    resourceLandmarks: {
      observe: observeLandmarks,
      reobserveMany: (blocks, observedAt) => {
        const scope = landmarkScope();
        if (scope) return landmarks.reobserveMany(scope, blocks, observedAt);
      },
      nearby: async (origin, selector) => {
        const scope = landmarkScope();
        if (!scope) return [];
        return landmarks.nearby(scope, origin, selector ? { selector } : {});
      },
      clear: async () => {
        if (companion?.getMemoryScope().mode === "global") return true;
        const scope = landmarkScope();
        return scope ? landmarks.clear(scope) : false;
      },
    },
    resourceMaintenance: {
      invalidateActiveActions: () => maintenance.invalidateActiveActions(),
      view: async () => {
        const worldId = resourceWorldId();
        const generation = companion?.resourceWorldGeneration();
        try {
          await ensureMaintenanceView();
        } catch {
          /* Retain durable failure and fail closed. */
        }
        return worldId !== null &&
          worldId === resourceWorldId() &&
          generation === companion?.resourceWorldGeneration()
          ? maintenance.snapshot(worldId)
          : {
              status: "unavailable",
              outstandingPlots: 0,
              restoredPlots: 0,
              needsInspection: 0,
              reasonCodes: ["RESOURCE_WORLD_UNAVAILABLE"],
            };
      },
    },
    budget,
    taskController,
    autonomy,
    safetyContextProvider,
    ownerUsername,
    ownerIdentity: context.ownerIdentity,
    chatRouter: new ChatRouter({
      ownerUsername,
      maxMessageLength: 4_000,
    }),
    cwd: paths.cwd,
    preferredModel,
    reasoningEffort,
    onAuthorityLost: context.reportAuthorityLoss,
    requestedTaskLimits: effectiveWorldSafety.taskLimits,
    readOreRevealTenths: () => orePreviewPreferences.read(),
    readOreReview: () => orePreviewPreferences.readReview(),
    publishHouse: housePublisher(paths.dataRoot),
    readJourneyOptions: () => journeyPreferences.read(),
    ...(effectiveWorldSafety.preset === "standard" && context.readTaskLimitPreferences
      ? { readTaskLimitPreferences: context.readTaskLimitPreferences }
      : {}),
    compatibilityVerified: () => context.worldSafety.compatibilityVerified,
    verifiedExperiences,
    verifiedGameVersion: () => (context.worldSafety.compatibilityVerified ? "1.21.5" : undefined),
    safetyPresetAllows: () =>
      effectiveWorldSafety.preset === "standard" && context.worldSafety.compatibilityVerified,
    logger,
  });
  const toolDependencies: ToolRegistryDependencies = {
    craftingProgress: (request, lease) => {
      if (!companion) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
      return companion.craftingProgress(request, lease);
    },
    preparePublicSpeech: (input) => companion?.preparePublicSpeech(input) ?? null,
    onQueryFact: (input) => companion?.observeQueryFact(input),
    onResourcePage: ({ page, worldGeneration }) => observeLandmarks(page, worldGeneration),
    observeResourceBlocks: async (input) => {
      const worldId = resourceWorldId();
      if (
        !worldId ||
        !input.isCurrent() ||
        input.worldGeneration !== companion?.resourceWorldGeneration()
      )
        return;
      const scope = landmarkScope();
      if (scope && !input.fromResourcePage && input.blocks.length) {
        void landmarks.reobserveMany(scope, input.blocks, input.observedAt).catch(() => undefined);
      }
      try {
        await ensureMaintenanceView();
      } catch {
        return;
      }
      for (const block of input.blocks) {
        if (!input.isCurrent() || worldId !== resourceWorldId()) return;
        await maintenance.observePlot({
          worldId,
          worldGeneration: input.worldGeneration,
          observedAt: input.observedAt,
          block,
        });
      }
    },
    askOwner: (input) => {
      if (!companion) throw new Error("companion composition is incomplete");
      return companion.askOwner(input);
    },
    minecraft: port,
    executor,
    budget,
    safetyContextProvider,
    ownerUsername,
    latestSnapshot: trustedSnapshots.latest,
    observeSnapshot: trustedSnapshots.publish,
    onImmatureWheatObserved: (position) => {
      if (!companion) throw new Error("companion composition is incomplete");
      companion.observeImmatureWheat(position);
    },
    onMatureWheatSearch: (observation) => {
      if (!companion) throw new Error("companion composition is incomplete");
      companion.observeMatureWheatSearch(observation);
    },
    isActionAllowedForTimeoutFallback: (input) =>
      companion?.isActionAllowedForTimeoutFallback(input) ?? false,
    isDirectActionAllowedForFarmingPermission: (input) =>
      companion?.isDirectActionAllowedForFarmingPermission(input) ?? false,
    actionQueue,
    worldGeneration: () => companion?.queueExecutionContext()?.worldGeneration ?? 0,
  };
  codex.configureDynamicTools(createMinecraftDynamicTools(toolDependencies));

  const mcp = new McpLifecycle(toolDependencies, {
    workspaceVersion: context.workspaceVersion,
    onActionUnavailable: () => companion!.actionCapabilityLost(),
    reportAuthorityLoss: context.reportAuthorityLoss,
  });
  const runtimeCodex: AppRuntime["codex"] = {
    ...(codex instanceof ChatCompletionClient
      ? {}
      : { assertChatGptLogin: () => codex.assertChatGptLogin() }),
    start: async () => {
      await codex.start();
      if (!(codex instanceof ChatCompletionClient)) await codex.reloadMcpServers();
    },
    listModels: () => codex.listModels(),
    stop: () => codex.stop(),
  };

  return {
    preferredModel,
    ...(basic
      ? {}
      : {
          ensureMaintenanceView,
          legacyMaintenanceReview: maintenance.legacyReview(),
          activateWorldIdentity: async () => {
            const authority = await minecraft.getSaveIdentity(new AbortController().signal);
            await saveBinding.activate(authority);
            admittedScope = resourceWorldId();
            if (admittedScope)
              unsubscribeReconnect ??= minecraft.onSaveReconnect(() => revalidateSave(true));
          },
        }),
    invalidateWorldIdentity: () => {
      retired = true;
      admittedScope = null;
      unsubscribeReconnect?.();
      unsubscribeRespawn();
      try {
        invalidateSave();
      } finally {
        unsubscribeLegacyOwner();
      }
    },
    mcp,
    codex: runtimeCodex,
    selectModel:
      codex instanceof ChatCompletionClient
        ? (available, preferred) => {
            if (!available.includes(preferred)) throw Error("Selected model is unavailable");
            return preferred;
          }
        : selectModel,
    switchModel: (selection, commitPreference) =>
      companion!.switchModel(selection, commitPreference),
    minecraft: port,
    companion,
    executor,
    taskProjection: {
      status: () => {
        const active = taskController.current();
        if (active === null) return "running";
        return confirmations.hasGameActions(active.lease) ? "waiting_confirmation" : "running";
      },
      subscribe: (listener) => confirmations.onGameActionsChanged(listener),
    },
    actionQueueProjection: actionQueue,
  };
}

export class WhiteLilyAppLifecycle implements WhiteLilyApp {
  #state: "idle" | "starting" | "running" | "terminal" = "idle";
  #attempt: StartupAttempt | undefined;
  #startPromise: Promise<void> | undefined;
  #stopPromise: Promise<void> | undefined;
  #stopCompleted = false;
  readonly #runtime: AppRuntime;
  readonly #hooks: WhiteLilyLifecycleHooks;

  constructor(runtime: AppRuntime, hooks: WhiteLilyLifecycleHooks = {}) {
    this.#runtime = runtime;
    this.#hooks = hooks;
  }

  start(): Promise<void> {
    if (this.#state === "terminal") {
      return Promise.reject(new Error("WhiteLily app is terminal; create a new app instance"));
    }
    if (this.#startPromise) return this.#startPromise;
    if (this.#state === "running") return Promise.resolve();
    const attempt: StartupAttempt = {
      phases: emptyAttempts(),
      cancelled: false,
    };
    this.#attempt = attempt;
    this.#stopCompleted = false;
    this.#state = "starting";
    const operation = this.#startInternal(attempt);
    this.#startPromise = operation;
    void operation.then(
      () => {
        if (this.#startPromise === operation) this.#startPromise = undefined;
      },
      () => {
        if (this.#startPromise === operation) this.#startPromise = undefined;
      },
    );
    return operation;
  }

  stop(): Promise<void> {
    if (this.#stopPromise) return this.#stopPromise;
    if (this.#stopCompleted) return Promise.resolve();
    const attempt = this.#attempt;
    if (attempt) attempt.cancelled = true;
    this.#runtime.invalidateWorldIdentity?.();
    this.#state = "terminal";
    const operation = this.#stopInternal(attempt);
    this.#stopPromise = operation;
    void operation.then(
      () => {
        if (this.#stopPromise === operation) this.#stopPromise = undefined;
      },
      () => {
        if (this.#stopPromise === operation) this.#stopPromise = undefined;
      },
    );
    return operation;
  }

  async #startInternal(attempt: StartupAttempt): Promise<void> {
    try {
      attempt.phases.minecraft = true;
      await this.#runtime.minecraft.connect();
      await this.#finishBoundary(attempt, "minecraft");

      await this.#runtime.activateWorldIdentity?.();
      await this.#finishBoundary(attempt, "minecraft");

      await this.#runtime.ensureMaintenanceView?.();
      await this.#finishBoundary(attempt, "minecraft");

      attempt.phases.mcp = true;
      await this.#runtime.mcp.start();
      await this.#finishBoundary(attempt, "mcp");

      attempt.phases.codex = true;
      await this.#runtime.codex.assertChatGptLogin?.();
      await this.#finishBoundary(attempt, "codex");
      await this.#runtime.codex.start();
      await this.#finishBoundary(attempt, "codex");
      const available = await this.#runtime.codex.listModels();
      await this.#finishBoundary(attempt, "codex");
      const model = await this.#runtime.selectModel(available, this.#runtime.preferredModel);
      await this.#finishBoundary(attempt);

      attempt.phases.companion = true;
      await this.#runtime.companion.start(model);
      await this.#finishBoundary(attempt, "companion");
      this.#state = "running";
    } catch (error) {
      attempt.cancelled = true;
      try {
        this.#runtime.invalidateWorldIdentity?.();
      } catch {
        /* Cleanup still owns every attempted component. */
      }
      await Promise.resolve()
        .then(() => this.#hooks.beforeStartupCleanup?.())
        .catch(() => undefined);
      await this.#queueCleanup(attempt).catch(() => undefined);
      await Promise.resolve()
        .then(() => this.#hooks.afterCleanup?.())
        .catch(() => undefined);
      this.#state = "terminal";
      if (this.#attempt === attempt) this.#attempt = undefined;
      throw error;
    }
  }

  async #stopInternal(attempt: StartupAttempt | undefined): Promise<void> {
    let cleanupError: unknown;
    try {
      this.#hooks.beforeStopCleanup?.();
    } catch {
      // Task invalidation failures cannot block the remaining safety cleanup.
    }
    if (attempt) {
      try {
        await this.#queueCleanup(attempt);
      } catch (error) {
        cleanupError = error;
      }
    }
    await Promise.resolve()
      .then(() => this.#hooks.afterCleanup?.())
      .catch(() => undefined);
    this.#stopCompleted = true;
    if (!this.#startPromise && this.#attempt === attempt) this.#attempt = undefined;
    if (cleanupError !== undefined) throw cleanupError;
  }

  async #finishBoundary(
    attempt: StartupAttempt,
    lateComponent?: keyof AttemptedComponents,
  ): Promise<void> {
    if (!attempt.cancelled && this.#attempt === attempt) return;
    await attempt.cleanupPromise?.catch(() => undefined);
    if (lateComponent) await this.#cleanupLateComponent(lateComponent);
    throw new Error("WhiteLily startup was stopped");
  }

  #queueCleanup(attempt: StartupAttempt): Promise<void> {
    attempt.cleanupPromise ??= this.#cleanup(attempt.phases);
    return attempt.cleanupPromise;
  }

  async #cleanupLateComponent(component: keyof AttemptedComponents): Promise<void> {
    if (component === "companion") {
      await this.#runtime.companion.stop().catch(() => undefined);
      await Promise.resolve()
        .then(() => this.#runtime.executor.stopAll())
        .catch(() => undefined);
    }
    if (component === "minecraft") {
      await this.#runtime.minecraft.disconnect().catch(() => undefined);
    }
    if (component === "codex") {
      await this.#runtime.codex.stop().catch(() => undefined);
    }
    if (component === "mcp") {
      await this.#runtime.mcp.stop().catch(() => undefined);
    }
    await Promise.resolve()
      .then(() => this.#hooks.afterCleanup?.())
      .catch(() => undefined);
  }

  async #cleanup(attempted: AttemptedComponents): Promise<void> {
    let firstError: unknown;
    const attempt = async (operation: () => void | Promise<void>): Promise<void> => {
      try {
        await operation();
      } catch (error) {
        firstError ??= error;
      }
    };

    if (attempted.companion) {
      await attempt(() => this.#runtime.companion.stop());
      await attempt(() => this.#runtime.executor.stopAll());
    }
    if (attempted.codex) await attempt(() => this.#runtime.codex.stop());
    if (attempted.mcp) await attempt(() => this.#runtime.mcp.stop());
    if (attempted.minecraft) await attempt(() => this.#runtime.minecraft.disconnect());
    if (firstError !== undefined) throw firstError;
  }
}

export async function createApp(
  configPath: string,
  options: CreateAppOptions = {},
): Promise<WhiteLilyApp> {
  const composition = await composeApp(configPath, options);
  return composition.lifecycle;
}

export async function createRuntimeFacade(
  configPath: string,
  options: CreateAppOptions = {},
): Promise<RuntimeFacade> {
  const taskListeners = new Set<() => void>();
  const authorityLossListeners = new Set<(event: RuntimeAuthorityLoss) => void>();
  let selectedModel: string | null = null;
  const composition = await composeApp(configPath, options, {
    taskChanged: () => {
      for (const listener of taskListeners) {
        try {
          listener();
        } catch {
          // Runtime task observers cannot affect task lifecycle.
        }
      }
    },
    modelSelected: (model) => {
      selectedModel = model;
    },
    authorityLost: (event) => {
      for (const listener of [...authorityLossListeners]) {
        try {
          listener(event);
        } catch {
          // Runtime authority observers cannot block production recovery containment.
        }
      }
    },
    invalidateTaskBeforeStartupCleanup: true,
  });
  const minecraft = composition.runtime.minecraft.onEvent
    ? {
        desktopInventory: () => composition.runtime.minecraft.desktopInventory?.(),
        subscribe: (listener: (event: MinecraftEvent) => void) =>
          composition.runtime.minecraft.onEvent!(listener),
      }
    : undefined;
  const actionSnapshot = composition.runtime.mcp.snapshot;
  const subscribeActions = composition.runtime.mcp.subscribe;
  return new RuntimeFacade({
    ...(options.runtimeInitialRevision === undefined
      ? {}
      : { initialRevision: options.runtimeInitialRevision }),
    lifecycle: composition.lifecycle,
    switchModel: async (selection, commitPreference) => {
      await composition.runtime.switchModel(selection, commitPreference);
      selectedModel = selection.modelId;
    },
    task: {
      current: () => composition.taskController.current(),
      budget: () => composition.taskBudget.snapshot(),
      adjustLimits: (privateId, limits) => {
        const { companion } = composition.runtime;
        if (
          !companion.adjustOwnerTaskLimits ||
          !options.worldSafety?.compatibilityVerified ||
          options.worldSafety.requestedPreset !== "standard"
        )
          throw new Error("Task settings unavailable");
        return companion.adjustOwnerTaskLimits(privateId, limits);
      },
      status: () => composition.runtime.taskProjection?.status() ?? "running",
      stop: (reason) => composition.taskController.stop(reason),
      failClosed: () => composition.taskController.failClosed(),
      subscribe: (listener) => {
        taskListeners.add(listener);
        const unsubscribeProjection = composition.runtime.taskProjection?.subscribe(listener);
        return () => {
          taskListeners.delete(listener);
          unsubscribeProjection?.();
        };
      },
    },
    ...(minecraft ? { minecraft } : {}),
    ...(actionSnapshot && subscribeActions
      ? {
          actions: {
            snapshot: () => actionSnapshot.call(composition.runtime.mcp),
            subscribe: (listener: (snapshot: ActionCapabilitySnapshot | null) => void) =>
              subscribeActions.call(composition.runtime.mcp, listener),
          },
        }
      : {}),
    ...(composition.runtime.actionQueueProjection
      ? {
          actionQueue: {
            snapshot: () => composition.runtime.actionQueueProjection!.snapshot(),
            subscribe: (listener: () => void) =>
              composition.runtime.actionQueueProjection!.subscribe(listener),
          },
        }
      : {}),
    codex: { model: () => selectedModel },
    authority: {
      subscribe: (listener) => {
        authorityLossListeners.add(listener);
        return () => authorityLossListeners.delete(listener);
      },
    },
    profile: {
      apply: (profile) => {
        const applyProfile = composition.runtime.companion.applyProfile;
        if (applyProfile) {
          applyProfile.call(composition.runtime.companion, profile);
          return;
        }
        composition.mode.applyProfile(profile);
      },
    },
    memory: {
      setScope: (scope) => {
        if (
          options.worldSafety?.basicJavaVersion !== undefined &&
          (scope.mode !== "global" || scope.worldId !== undefined)
        )
          throw new Error("SAVE_IDENTITY_UNAVAILABLE");
        composition.runtime.companion.setMemoryScope?.(scope);
      },
    },
    ownerMessage: {
      submit: (text) => composition.runtime.companion.submitOwnerMessage?.(text) ?? false,
      confirm: (command) =>
        composition.runtime.companion.submitDesktopConfirmation?.(command) ?? false,
    },
    recovery: {
      state: () => composition.runtime.companion.desktopRecoveryState?.(),
      issue: () => composition.runtime.companion.desktopModelIssue?.(),
      request: () => composition.runtime.companion.requestDesktopRecovery?.() ?? false,
    },
    transcript: {
      read: () => composition.runtime.companion.recentTranscript?.() ?? [],
    },
    ...(composition.runtime.legacyMaintenanceReview
      ? { legacyMaintenanceReview: composition.runtime.legacyMaintenanceReview }
      : {}),
  });
}

async function composeApp(
  configPath: string,
  options: CreateAppOptions,
  observers: RuntimeCompositionObservers = {},
): Promise<ComposedApp> {
  const paths = resolveCoreAppPaths(configPath, {
    cwd: options.cwd ?? process.cwd(),
    ...(options.dataRoot === undefined ? {} : { dataRoot: options.dataRoot }),
  });
  const ownerIdentity = options.ownerIdentity ?? (await OwnerIdentityService.open(paths.config));
  const initialOwner = ownerIdentity.snapshot();
  if (!initialOwner.configured || initialOwner.ownerUsername === null) {
    throw new OwnerIdentityError("OWNER_IDENTITY_REQUIRED");
  }
  const config = await loadConfig(paths.config, options.confirmedMinecraftConnection);
  await initializeStorage(paths);
  const activeProfile = await new ProfileStore({ rootDirectory: paths.profiles }).read();
  const farmingPreferenceStore =
    options.farmingPreferenceStore ??
    new FarmingPreferenceStore({ rootDirectory: dirname(paths.profiles) });
  const farmingPreference = new RuntimeFarmingPreference(
    farmingPreferenceStore,
    await farmingPreferenceStore.read(),
  );
  const taskBudget = new TaskControllerBudget({
    ...(observers.taskChanged === undefined ? {} : { onConsumed: observers.taskChanged }),
  });
  const logger = new SafeLogger(paths.log);
  const audit = new AuditLogger(paths.audit);
  const taskAudit = new PersistentTaskAudit(logger, audit, taskBudget);
  const taskController = new TaskController(
    taskBudget,
    (event, data) => {
      try {
        observers.taskChanged?.();
      } finally {
        taskAudit.record(event, data);
      }
    },
    {
      ownerIdentityRevision: () => ownerIdentity.snapshot().revision,
      onLimitsChanged: () => observers.taskChanged?.(),
    },
  );
  let verifiedLaunch: CodexLaunchConfig | undefined;
  const context: AppCompositionContext = {
    ...(options.readTaskLimitPreferences
      ? { readTaskLimitPreferences: options.readTaskLimitPreferences }
      : {}),
    ...(options.confirmedMinecraftConnection?.lanSessionFingerprint
      ? { lanSessionFingerprint: options.confirmedMinecraftConnection.lanSessionFingerprint }
      : {}),
    config,
    get codexLaunchConfig() {
      return (verifiedLaunch ??=
        options.codexResourceDirectory === undefined
          ? resolveDefaultCodexLaunchConfig(paths.dataRoot)
          : createBundledCodexLaunchConfig(
              options.codexResourceDirectory,
              paths.dataRoot,
              process.platform,
            ));
    },
    ...(options.runtimeModelSelection
      ? { runtimeModelSelection: options.runtimeModelSelection }
      : {}),
    paths,
    mode: new ModeManager(activeProfile.value),
    budget: new TurnToolBudget(taskBudget),
    taskController,
    ownerIdentity,
    farmingPreference,
    scopedMemories:
      options.scopedMemories ?? new ScopedMemoryStore(`${paths.memories}.scoped.json`),
    logger,
    workspaceVersion:
      options.workspaceVersion ?? process.env.WHITELILY_WORKSPACE_VERSION ?? "development",
    reportAuthorityLoss: (event) => observers.authorityLost?.(event),
    worldSafety: options.worldSafety ?? { compatibilityVerified: false },
  };
  const runtime = await (
    options.runtimeFactory ??
    ((productionContext: AppCompositionContext) =>
      createProductionRuntime(productionContext, options.codexClient))
  )(context);
  let observedOwnerRevision = ownerIdentity.snapshot().revision;
  const unsubscribeOwner = ownerIdentity.subscribe((snapshot) => {
    if (snapshot.revision === observedOwnerRevision) return;
    observedOwnerRevision = snapshot.revision;
    taskController.stop("owner_changed");
    runtime.companion.ownerIdentityChanged?.(snapshot);
  });
  const selectedRuntimeModel = options.runtimeModelSelection;
  const runtimeForSelection: AppRuntime = selectedRuntimeModel
    ? {
        ...(runtime.ensureMaintenanceView
          ? { ensureMaintenanceView: runtime.ensureMaintenanceView.bind(runtime) }
          : {}),
        ...(runtime.legacyMaintenanceReview
          ? { legacyMaintenanceReview: runtime.legacyMaintenanceReview }
          : {}),
        ...(runtime.activateWorldIdentity
          ? { activateWorldIdentity: runtime.activateWorldIdentity.bind(runtime) }
          : {}),
        ...(runtime.invalidateWorldIdentity
          ? { invalidateWorldIdentity: runtime.invalidateWorldIdentity.bind(runtime) }
          : {}),
        preferredModel: selectedRuntimeModel.modelId,
        mcp: runtime.mcp,
        codex: runtime.codex,
        selectModel: (available) => {
          if (available.includes(selectedRuntimeModel.modelId)) {
            return selectedRuntimeModel.modelId;
          }
          throw new Error("Selected live model is unavailable");
        },
        switchModel: (selection, commitPreference) =>
          runtime.switchModel(selection, commitPreference),
        minecraft: runtime.minecraft,
        companion: runtime.companion,
        executor: runtime.executor,
      }
    : runtime;
  const lifecycleRuntime: AppRuntime = observers.modelSelected
    ? {
        ...(runtimeForSelection.ensureMaintenanceView
          ? {
              ensureMaintenanceView:
                runtimeForSelection.ensureMaintenanceView.bind(runtimeForSelection),
            }
          : {}),
        ...(runtimeForSelection.legacyMaintenanceReview
          ? { legacyMaintenanceReview: runtimeForSelection.legacyMaintenanceReview }
          : {}),
        ...(runtimeForSelection.activateWorldIdentity
          ? {
              activateWorldIdentity:
                runtimeForSelection.activateWorldIdentity.bind(runtimeForSelection),
            }
          : {}),
        ...(runtimeForSelection.invalidateWorldIdentity
          ? {
              invalidateWorldIdentity:
                runtimeForSelection.invalidateWorldIdentity.bind(runtimeForSelection),
            }
          : {}),
        preferredModel: runtimeForSelection.preferredModel,
        mcp: runtimeForSelection.mcp,
        codex: runtimeForSelection.codex,
        selectModel: async (available, preferred) => {
          const model = await runtimeForSelection.selectModel(available, preferred);
          observers.modelSelected?.(model);
          return model;
        },
        switchModel: (selection, commitPreference) =>
          runtimeForSelection.switchModel(selection, commitPreference),
        minecraft: runtimeForSelection.minecraft,
        companion: runtimeForSelection.companion,
        executor: runtimeForSelection.executor,
      }
    : runtimeForSelection;
  return {
    lifecycle: new WhiteLilyAppLifecycle(lifecycleRuntime, {
      ...(observers.invalidateTaskBeforeStartupCleanup
        ? {
            beforeStartupCleanup: () => taskController.stop("failed"),
          }
        : {}),
      beforeStopCleanup: () => taskController.stop("process_exit"),
      afterCleanup: async () => {
        unsubscribeOwner();
        await taskAudit.flush();
      },
    }),
    runtime,
    taskBudget,
    taskController,
    mode: context.mode,
  };
}

function createModelClient(context: AppCompositionContext) {
  const provider = resolveModelProvider(process.env).id;
  if (provider === "local")
    return new ChatCompletionClient(
      provider,
      new LocalInference(join(context.paths.dataRoot, "local-model")),
    );
  if (provider === "deepseek")
    return new ChatCompletionClient(provider, new DeepSeekInference(process.env.DEEPSEEK_API_KEY));
  return new CodexAppServerClient(context.config, {
    runLoginStatus: (signal) =>
      runCodexLoginStatus(context.codexLaunchConfig, 10_000, undefined, signal),
    createTransport: async () => spawnCodexAppServerTransport(context.codexLaunchConfig),
    workspacePath: context.paths.codexWorkspace,
  });
}

/** CLI configurations can predate the provider setting and still name a GPT model. */
function directSelection(
  client: ChatCompletionClient,
  config: AppConfig["codex"],
): ResolvedModelSelection {
  const models = directModels(client.provider);
  const preferred = models.find((m) => m.model === config.preferredModel);
  const selected = preferred ?? models.find((m) => m.isDefault);
  if (!selected) throw Error("Selected model is unavailable");
  const effort = preferred?.supportedReasoningEfforts.some(
    (e) => e.reasoningEffort === config.reasoningEffort,
  )
    ? config.reasoningEffort
    : selected.defaultReasoningEffort;
  return { modelId: selected.model, reasoningEffort: effort };
}
