import { setTimeout as waitForRecall } from "node:timers/promises";
import { NavigationFailures, recallFailureMessage, requiresWalking } from "./ownerRecall.js";
import {
  gameModelNotice,
  modelIssueSchema,
  modelProvider,
  ModelTransportError,
  networkReason,
  type ModelIssue,
  type ModelReason,
} from "../codex/modelIssue.js";
import {
  interpretDelivery,
  deliveryCancelled,
  lateDeliveryReply,
  containerLabel,
  amendDelivery,
  type DeliveryProgress,
  resolveDelivery,
  labelForDelivery,
  deliveryUnit,
  proposeMeal,
  type DeliveryOffer,
  type DeliveryDecision,
} from "./ownerDelivery.js";
import { plantingActions, requestsPlanting, runOwnerPlanting } from "./ownerPlanting.js";
import {
  fishingActions,
  fishingDeliveryActions,
  runOwnerFishing,
  fishingFailureReply,
} from "./ownerFishing.js";
import { HouseStudio, houseControl, type DraftPublisher } from "./houseStudio.js";
import { houseActions } from "./houseConstruction.js";
import { timberActions, type TimberApproval } from "./houseTimber.js";
import { cavePolicy, journeyRequest } from "./journeyRoute.js";
import { journeyActions, releaseHand, runOwnerJourney } from "./ownerJourney.js";
import {
  continuousLogging,
  loggingActions,
  requestsLogging,
  runOwnerLogging,
} from "./ownerLogging.js";
import { LoggingConsent, workshopPhrase } from "./loggingConsent.js";
import { journeyOptionsSchema, type JourneyOptions } from "../safety/journeyOptions.js";
import { miningRequest, mineAssent, runOwnerMining } from "./ownerMining.js";
import { supportTrace } from "../diagnostics/supportEvents.js";
import { observeBlockConfirmations } from "./blockConfirmationPreview.js";
import { followActions, ownerFollowCommand, runOwnerFollow } from "./ownerFollow.js";
import {
  containerTarget,
  deliveryDisclosure,
  runDelivery,
  type DeliveryAccess,
} from "./ownerDeliveryController.js";
import {
  parseScout,
  runExploration,
  scoutDisclosure,
  type ScoutContext,
} from "./resourceExploration.js";
import type { SurvivalPort } from "../autonomy/survivalController.js";
import { parseSurvivalCommand } from "../autonomy/survivalGrant.js";
import {
  isAutonomyCommand,
  isHarvestWithdrawal,
  classifyLocalRequest,
  type LocalRequest,
  type GazeMode,
  type LocalStamp,
} from "./localOwnerRoute.js";
import {
  allowedByRestrictions,
  isHarvestAction,
  atWalkDestination,
  asksWalkArrival,
  claimsArrival,
  countInstruction,
  remainingConstraints,
  restrictions,
  revisedCount,
  goalWithdrawal,
  type TaskConstraints,
} from "./taskCorrections.js";
import { TurnDeadline } from "./turnDeadline.js";
import { landmarkSelector } from "./landmarkSelector.js";
import { searchLoadedResource, type LocalResourceSearch } from "./localResourceSearch.js";
import type { ResourceLandmarkHint } from "../memory/resourceLandmarks.js";
import { ActionExecutor, type AttributedActionResult } from "../actions/actionExecutor.js";
import {
  blockedCommandNotice,
  blockedLinesNotice,
  commandFailureNotice,
  isBlockInspection,
  TaskFailureContext,
} from "./taskFailureNotice.js";
import type { TrustedResourceActionContext } from "../resources/resourceActionGuard.js";
import type { MaintenanceView } from "../resources/maintenanceCoordinator.js";
import type { CraftingPlanRequest, CraftingPlanProgress } from "../resources/craftingPlan.js";
import { LegacyMaintenanceReviewError } from "../resources/legacyMaintenanceReviewTypes.js";
import { verifyGoalEvidence, type GoalVerification } from "./goalEvidenceVerifier.js";
import { singleBlockLookup, type PublicQueryFact } from "./publicQueryReport.js";
import {
  publicModelSpeech,
  requestsPublicCoordinates,
  type PublicSpeechInput,
  type PublicSpeechPermit,
} from "./publicModelSpeech.js";
export { containsQueueStateDisclosure } from "./publicModelSpeech.js";
import {
  isUnresolvedEquipmentFailureReason,
  type CompanionActionQueue,
} from "../actions/actionQueue.js";
import type {
  QueuedActionExecutionContext,
  QueuedActionRunner,
  QueueRunnerEvent,
} from "../actions/queuedActionRunner.js";
import type { AutonomyReason } from "../autonomy/autonomyScheduler.js";
import { MoodTracker } from "./mood.js";
import { TranscriptBuffer, type CompanionTranscriptEntry } from "./transcript.js";
import { announcesNextQuote, isQuoteSafetyControl } from "./quotedFollowUp.js";
import {
  canQuote,
  designFigureOffset,
  designRecall,
  RecentDialogue,
  type RecentDialogueLine,
} from "./recentDialogue.js";
import { requestsDialoguePrivacy } from "./dialogueRecall.js";
import { parseLocalCommand, type LocalCommand } from "../commands/commandParser.js";
import { LOCAL_MODEL } from "../codex/directModels.js";
import { claimsItemHandoff, heldItemReply, mealFollowUp } from "./heldItemReply.js";
import {
  buildLocalFollowUp,
  placementMaterialQuestion,
  digReferenceQuestion,
  unresolvedMaterialChoice,
  relativeStepReview,
  ambiguousWalkingOffset,
  spatialReplyReview,
  walkChoiceQuestion,
  repeatsSpeech,
  offersProxyApproval,
  unsupportedBuildReply,
} from "./localDialogue.js";
import { runRelativeStep, type RelativeStep } from "./relativeStep.js";
import {
  angleQuestion,
  angularGuidance,
  describeRotation,
  isRotationContext,
  narrowLookProposal,
  needsRotationReview,
  preserveBusyTurn,
  runRelativeTurn,
  turnReviewPrompt,
  verifyTurn,
  type RelativeTurn,
} from "./relativeTurn.js";
import type {
  CodexPort,
  CodexTurnResult,
  CodexUsageRecoveryProbe,
  LocalFollowUp,
} from "../codex/codexPort.js";
import type { ResolvedModelSelection } from "../codex/modelCatalog.js";
import { selectModel } from "../codex/modelSelector.js";
import {
  GAME_ACTION_KINDS,
  type CompanionMode,
  type GameAction,
  type Vec3,
} from "../domain/types.js";
import { SafeLogger } from "../logging/safeLogger.js";
import { MemoryStore, type MemoryValidationSource } from "../memory/memoryStore.js";
import { ScopedMemoryStore } from "../memory/scopedMemoryStore.js";
import {
  parsePreferenceRequest,
  resolvePreferences,
  shouldSaveAutomaticMemory,
  withoutExpiredAddress,
  type DialogueContext,
} from "../memory/ownerPreferences.js";
import {
  EXPERIENCE_SKILL_VERSION,
  type VerifiedExperienceStore,
  type VerifiedExperience,
  type VerifiedExperienceInput,
  type ExperienceStep,
  type ExperienceUse,
} from "../memory/verifiedExperienceStore.js";
import type {
  ResourceGoal,
  ResourceSelector,
  ResourceSearchPage,
} from "../resources/resourceTypes.js";
import { searchLiveMemories } from "../world/liveMemoryQuery.js";
import { MemoryMigration } from "../memory/memoryMigration.js";
import {
  StateStore,
  type PersistentFarmObservation,
  type PersistentQueueHistoryItem,
} from "../memory/stateStore.js";
import { ModeManager } from "../mode/modeManager.js";
import {
  TOOL_ACTION_KINDS,
  TurnToolBudget,
  type ToolActionKind,
  type TurnToolAuthorization,
} from "../mcp/toolBudget.js";
import type { MinecraftEvent, MinecraftPort } from "../minecraft/minecraftPort.js";
import type {
  GoalEvidenceScope,
  ResourceEvidenceOwner,
  ResourceEvidencePort,
} from "../minecraft/resourceEvidencePort.js";
import type { OwnerIdentityAccess, OwnerIdentitySnapshot } from "../identity/ownerIdentity.js";
import { ConfirmationStore } from "../safety/confirmationStore.js";
import { taskLimitOverridesSchema } from "../safety/taskLimitPreferences.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import {
  effectiveTaskLimits,
  HARD_TASK_LIMITS,
  type TaskBudgetSnapshot,
  type TaskLease,
  type TaskLimits,
  type TaskStopReason,
} from "../safety/taskBudget.js";
import type { RuntimeAuthorityLoss } from "../runtime/runtimeEvents.js";
import { combatMentions, resolveBackpackItem } from "../runtime/itemGuide.js";
import { isUnsolicitedActivityAllowed } from "../profile/behaviorPolicy.js";
import type { CompanionProfile } from "../profile/profileSchema.js";
import type { FarmingPreferenceAccess } from "../profile/farmingPreferenceStore.js";
import {
  buildCompanionAutonomousTurn,
  buildCompanionRecoveryTurn,
  buildCompanionTaskExecutionTurn,
  companionTaskExecutionOutcomeSchema,
  companionTurnOutcomeSchema,
  type CompanionTurnOutcome,
  type CompanionExecutionFeedback,
  type ProactiveKind,
  type CompanionTaskBudgetView,
} from "./promptBuilder.js";
import {
  buildOwnerIntentTurn,
  acknowledgementContext,
  conversationOnly,
  hasGlobalFarmingEvidence,
  repairIntentShape,
  studioTurn,
  unboundShape,
  refersToHouse,
  mayRelayMessage,
  parseOwnerIntentDecision,
  resolveHouseDimensions,
  mentionsHouseMarker,
  inconsistentMarkerDirection,
  inconsistentNamedStyle,
  inconsistentHouseSize,
  newHouseSizeMismatch,
  unchangedHouseEdit,
  type IntentMemoryCandidate,
  type OwnerIntentContext,
  type OwnerIntentDecision,
} from "./intentRouter.js";
import { ChatRouter } from "./chatRouter.js";
import {
  FarmingPermissionCoordinator,
  type FarmingPermissionResult,
} from "./farmingPermissionCoordinator.js";
import { FarmObservationScheduler } from "./farmObservationScheduler.js";
import {
  TaskController,
  type ActiveTask,
  type CompletedTaskHandoff,
  type TaskDisclosure,
} from "./taskController.js";
import {
  QuestionCoordinator,
  type QuestionInput,
  type TrustedQuestionAnswer,
} from "./questionCoordinator.js";

const repairPrompt = "只返回符合既定结构的 JSON，不要使用 Markdown。";
const recoveryRepairPrompt = [
  repairPrompt,
  "Recovery turns do not authorize Minecraft tools.",
  "Do not call any minecraft_ tool during recovery.",
  "禁止调用工具、继续任务或写入记忆。只返回下方这一行 JSON，不要添加说明。",
  '{"reply":"","proactiveKind":null,"task":null,"memoryCandidates":[]}',
].join("\n");
const autonomousRepairPrompt = [
  repairPrompt,
  "Unsolicited autonomous turns must return task as null.",
  "Do not propose or persist a task, project, world mutation, or high-risk action.",
  "只修正上一条答复的 JSON 格式，不得调用工具、重放动作或新增记忆。没有可靠依据时，不要声称已执行任何操作。",
  '没有可确认的内容时，返回 {"reply":"","proactiveKind":null,"task":null,"memoryCandidates":[]}',
].join("\n");
function balancedRepairPrompt(allowedKinds: readonly ProactiveKind[]): string {
  const allowed =
    allowedKinds.length === 1
      ? JSON.stringify(allowedKinds[0])
      : allowedKinds.map((kind) => JSON.stringify(kind)).join(" or ");
  return [
    repairPrompt,
    `proactiveKind must be ${allowed}.`,
    "Balanced unsolicited turns must return task as null and must not use Minecraft tools.",
  ].join("\n");
}
const unavailableMessage =
  "Codex 暂时不可用，我已安全暂停。你仍可以使用 !status、!stop 和记忆命令。";

const intentClarificationMessage =
  "模型连续两次返回的回复格式无法识别，我没有执行这条指令。请在软件里查看模型诊断。";
const walkUnconfirmedMessage = "还没确认走到目标地点，我先停下了。";
const legacyMaintenanceReviewMessage =
  "旧补种记录尚未核对，暂时不能继续采收。请在软件的“旧补种责任核对”页面确认如何处理；重试不能解除这项保护。";
const farmingPermissionQuestion = "我可以在这里种小麦吗？";
const farmingFallbackConstraint = "不得新建农田，寻找现成的成熟小麦";
const farmingTimeoutFallbackRepairPrompt = [
  repairPrompt,
  'For this permission-timeout fallback, before reporting status successfully call minecraft_find_blocks with tag:"mature_wheat" for the current task lease.',
  "Do not wait, till_soil, plant_crop, or request wheat farming permission again.",
  "Keep the required structured JSON output.",
].join("\n");
const farmingMutationKinds = new Set(["till_soil", "plant_crop"] as const);
const wheatObservationDelayMs = 60_000;
const modelOverloadRetryDelaysMs = [2_000, 5_000] as const;
const recoveredIntentOnlyTaskLimits: TaskLimits = Object.freeze({
  maxToolCalls: 0,
  maxBlockChanges: 0,
  maxHorizontalTravel: 0,
  maxDurationMs: 0,
  maxDangerousOperations: 0,
});
const transportFailureThreshold = 3;

export type CodexFailureScope = "turn" | "service";
type CodexUnhealthyReason =
  "model_unavailable" | "action_unavailable" | "recovery_required" | "recovery_failed";

const authenticationErrorNames = new Set([
  "AuthenticationError",
  "CodexAuthenticationError",
  "UnauthorizedError",
]);
const authenticationErrorCodes = new Set([
  "AUTHENTICATION_REQUIRED",
  "AUTH_REQUIRED",
  "UNAUTHORIZED",
]);
const serviceTerminationErrorNames = new Set([
  "CodexProcessExitError",
  "CodexServiceTerminatedError",
]);
const serviceTerminationErrorCodes = new Set(["CODEX_PROCESS_EXITED", "CODEX_SERVICE_TERMINATED"]);
const transportErrorNames = new Set(["CodexTransportError"]);
const transportErrorCodes = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ETIMEDOUT"]);
const usageLimitErrorNames = new Set(["CodexUsageLimitError"]);

function errorName(error: unknown): string {
  return error instanceof Error && error.name.length > 0 ? error.name : "unknown";
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "";
}

function isAuthenticationFailure(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return (
    authenticationErrorNames.has(errorName(error)) ||
    authenticationErrorCodes.has(errorCode(error) ?? "") ||
    message === "chatgpt authentication is required" ||
    message === "authentication required" ||
    message === "unauthorized"
  );
}

function isServiceTermination(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return (
    serviceTerminationErrorNames.has(errorName(error)) ||
    serviceTerminationErrorCodes.has(errorCode(error) ?? "") ||
    message === "process exited" ||
    message === "codex app server exited" ||
    message.startsWith("codex app server exited (") ||
    message === "codex app server stopped" ||
    message === "codex app server is stopped" ||
    message === "codex app-server stdout line exceeded the byte limit"
  );
}

function isTransportFailure(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return (
    transportErrorNames.has(errorName(error)) ||
    transportErrorCodes.has(errorCode(error) ?? "") ||
    message === "transport failed" ||
    message === "model transport rejected" ||
    message.startsWith("codex transport ") ||
    message === "codex app-server request failed" ||
    message.startsWith("codex app-server request timed out:") ||
    message === "codex turn timed out"
  );
}

export function codexFailureScope(
  error: unknown,
  consecutiveTransportFailures: number,
): CodexFailureScope {
  if (
    isAuthenticationFailure(error) ||
    isServiceTermination(error) ||
    usageLimitErrorNames.has(errorName(error))
  ) {
    return "service";
  }
  if (isTransportFailure(error) && consecutiveTransportFailures >= transportFailureThreshold) {
    return "service";
  }
  return "turn";
}

function attachToolLease(
  text: string,
  lease: string,
  taskLeaseId?: string,
  authorization?: TurnToolAuthorization,
): string {
  const allowedToolActions = authorization?.allowedActions;
  return [
    text,
    "本回合工具租约",
    ...(allowedToolActions === undefined
      ? []
      : [
          `本回合只授权这些低风险 minecraft_ 动作：${allowedToolActions.join("、")}。其他动作会被本地拒绝。`,
        ]),
    ...(taskLeaseId === undefined
      ? []
      : [`本次有界任务租约 ID 为 ${JSON.stringify(taskLeaseId)}。`]),
    ...(authorization?.singleBlock
      ? [
          `本轮只读查块限定为 ${authorization.singleBlock}。以本轮 OWNER_MESSAGE 的范围为准，重新选择查询参数，不能沿用上一轮的种类或用上次命中数作 maxResults。未取得匹配回执不能报告有无。`,
        ]
      : []),
    `每次 minecraft_ 工具调用都必须把 turnLease 设置为 ${JSON.stringify(lease)}。`,
    "这个随机租约只授权本回合；不要在回复、任务或记忆候选中复述它。",
  ].join("\n");
}

const autonomousMicroToolActions = [
  "get_state",
  "find_block",
  "say",
  "look_at",
  "jump",
  "wait",
] as const satisfies readonly ToolActionKind[];

function autonomousMicroTaskDisclosure(reason: AutonomyReason): TaskDisclosure {
  return {
    goal: `自主微任务：${reason}`,
    expectedActions: [...autonomousMicroToolActions],
    limits: {
      maxToolCalls: 8,
      maxBlockChanges: 0,
      maxHorizontalTravel: 0,
      maxDurationMs: 60_000,
      maxDangerousOperations: 0,
    },
    stopCondition: "完成一次低风险观察、交流、转向、跳跃或等待后立即停止。",
  };
}

type CompanionTaskExecutionOutcome = ReturnType<typeof companionTaskExecutionOutcomeSchema.parse>;
type ValidatedTaskDecision = Extract<
  OwnerIntentDecision,
  { kind: "start_task" | "continue_task" | "priority_task" | "replace_task" }
>;
type FarmingPermissionDecision = Extract<
  OwnerIntentDecision,
  {
    kind: "grant_farming_permission" | "deny_farming_permission" | "revoke_farming_permission";
  }
>;
type TaskControlDecision =
  ValidatedTaskDecision | Extract<OwnerIntentDecision, { kind: "stop_task" }>;

const extendedObservationWorkflowActions = new Set<ToolActionKind>([
  "fish",
  "till_soil",
  "plant_crop",
]);

// "别建阳台" can remove a feature from the preview. Only disregard that
// refusal clause when the model proposes exactly those removals. Keep
// independent refusals, quoted requests and any broader changes vetoed.
function remainingHouseRefusals(
  text: string,
  decision: Extract<OwnerIntentDecision, { kind: "house_design" }>,
  draft: ReturnType<HouseStudio["context"]>,
) {
  if (
    !decision.edit ||
    decision.marker ||
    draft?.status !== "preview" ||
    /[?？吗“”「」"]/u.test(text)
  )
    return text;
  const details = { 天窗: "skylight", 阳台: "balcony", 烟囱: "chimney", 花园: "garden" } as const;
  const matched = new Set<string>();
  const other = text.replace(
    /(^|[，,。；;])\s*(?:请|麻烦|先)?(?:别|不想|不要再?)(?:加|留|保留|盖|建造?)(天窗|阳台|烟囱|花园)(?=了?(?:吧|啊)?(?:[，,。!！；;]|$))/gu,
    (clause, boundary: string, name: keyof typeof details) => {
      const key = details[name];
      if (!draft[key] || decision.changes[key] !== false) return clause;
      matched.add(key);
      return boundary;
    },
  );
  // A model may repeat false for an accessory already absent from this
  // preview. It changes nothing. Every effective removal still has to be
  // explicitly named, and no other edit can ride along with a refusal.
  const redundant = new Set<string>(
    Object.values(details).filter((key) => draft[key] === false && decision.changes[key] === false),
  );
  return matched.size > 0 &&
    Object.keys(decision.changes).every((key) => matched.has(key) || redundant.has(key))
    ? other
    : text;
}

function requestedLimitsForTask(task: ValidatedTaskDecision["task"]): Partial<TaskLimits> {
  const actions = new Set<ToolActionKind>(task.allowedActions);
  const needsExtendedObservationWindow =
    task.allowedActions.some((action) => extendedObservationWorkflowActions.has(action)) ||
    (actions.has("find_blocks") && actions.has("dig_block") && actions.has("place_block"));
  if (!needsExtendedObservationWindow) return task.requestedLimits;
  return {
    ...task.requestedLimits,
    maxToolCalls: task.requestedLimits.maxToolCalls ?? HARD_TASK_LIMITS.maxToolCalls,
    maxDurationMs: task.requestedLimits.maxDurationMs ?? HARD_TASK_LIMITS.maxDurationMs,
  };
}

function taskBudgetView(snapshot: TaskBudgetSnapshot, now: number): CompanionTaskBudgetView {
  const elapsedDuration =
    snapshot.startedAt === null
      ? 0
      : Math.min(snapshot.limits.maxDurationMs, Math.max(0, now - snapshot.startedAt));
  const remaining = (limit: number, consumed: number) => Math.max(0, limit - consumed);
  return {
    limits: { ...snapshot.limits },
    consumed: {
      toolCalls: snapshot.toolCalls,
      blockChanges: snapshot.blockChanges,
      horizontalTravel: snapshot.horizontalTravel,
      durationMs: elapsedDuration,
      dangerousOperations: snapshot.dangerousOperations,
    },
    remaining: {
      toolCalls: remaining(snapshot.limits.maxToolCalls, snapshot.toolCalls),
      blockChanges: remaining(snapshot.limits.maxBlockChanges, snapshot.blockChanges),
      horizontalTravel: remaining(snapshot.limits.maxHorizontalTravel, snapshot.horizontalTravel),
      durationMs: remaining(snapshot.limits.maxDurationMs, elapsedDuration),
      dangerousOperations: remaining(
        snapshot.limits.maxDangerousOperations,
        snapshot.dangerousOperations,
      ),
    },
  };
}

function pendingTaskBudgetSnapshot(limits: TaskLimits): TaskBudgetSnapshot {
  return {
    active: true,
    stopReason: null,
    limits: { ...limits },
    toolCalls: 0,
    blockChanges: 0,
    horizontalTravel: 0,
    dangerousOperations: 0,
    startedAt: null,
  };
}

const taskLimitKeys = [
  "maxToolCalls",
  "maxBlockChanges",
  "maxHorizontalTravel",
  "maxDurationMs",
  "maxDangerousOperations",
] as const satisfies readonly (keyof TaskLimits)[];

function canReuseTaskAuthority(decision: ValidatedTaskDecision, task: ActiveTask): boolean {
  if (
    decision.task.resourceGoal !== undefined &&
    (!task.disclosure.resourceGoal ||
      JSON.stringify({
        ...decision.task.resourceGoal,
        count: task.disclosure.resourceGoal.count,
      }) !== JSON.stringify(task.disclosure.resourceGoal))
  )
    return false;
  if (
    decision.task.goalMode !== undefined &&
    decision.task.goalMode !== (task.disclosure.goalMode ?? "normal_harvest")
  )
    return false;
  const currentActions = new Set(task.disclosure.expectedActions);
  if (!decision.task.allowedActions.every((action) => currentActions.has(action))) return false;
  return taskLimitKeys.every(
    (key) => (decision.task.requestedLimits[key] ?? 0) <= task.disclosure.limits[key],
  );
}

function normalizeTaskGoal(goal: string): string {
  return goal.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

function isSameRecoveredGoal(recoveredGoal: string, requestedGoal: string): boolean {
  return normalizeTaskGoal(recoveredGoal) === normalizeTaskGoal(requestedGoal);
}

function memoryValidationSource(
  outcome: Pick<CompanionTurnOutcome, "reply" | "memoryCandidates"> & {
    task?: CompanionTurnOutcome["task"];
  },
  ownerText?: string,
): MemoryValidationSource {
  const task = outcome.task;
  const modelText = [
    outcome.reply,
    task?.goal,
    task?.allowedActions.join(" "),
    task?.successCondition,
    task?.stopCondition,
  ]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .join("\n");
  return {
    ...(ownerText === undefined ? {} : { ownerText }),
    ...(modelText.length === 0 ? {} : { modelText }),
  };
}

export interface CompanionServiceDependencies {
  delivery?: DeliveryAccess;
  survival?: SurvivalPort;
  explorationEnabled?: boolean;
  captureLocalWorld?: () => (() => boolean) | undefined;
  resourceLandmarks?: {
    observe?(page: ResourceSearchPage, worldGeneration: number): void;
    reobserveMany?(
      blocks: readonly import("../minecraft/minecraftPort.js").InspectedBlock[],
      observedAt: number,
    ): void | Promise<unknown>;
    nearby(origin: Vec3, selector?: ResourceSelector): Promise<readonly ResourceLandmarkHint[]>;
    clear(): Promise<boolean>;
  };
  verifiedExperiences?: VerifiedExperienceStore;
  verifiedGameVersion?: () => string | undefined;
  minecraft: MinecraftPort;
  codex: CodexPort;
  mode: ModeManager;
  memories: MemoryStore | ScopedMemoryStore;
  captureMemoryWorld?: (worldId: string) => () => boolean;
  memoryMigration?: MemoryMigration;
  state: StateStore;
  confirmations: ConfirmationStore;
  executor: ActionExecutor;
  actionQueue: CompanionActionQueue;
  actionRunner: QueuedActionRunner;
  farmingPreference: FarmingPreferenceAccess;
  resourceMaintenance?: { view(): Promise<MaintenanceView>; invalidateActiveActions(): void };
  budget: TurnToolBudget;
  taskController: TaskController;
  autonomy: CompanionAutonomyScheduler;
  safetyContextProvider: () => Promise<SafetyContext>;
  ownerUsername: () => string;
  ownerIdentity?: Pick<OwnerIdentityAccess, "snapshot" | "setPresence">;
  chatRouter: ChatRouter;
  cwd: string;
  preferredModel: string;
  reasoningEffort: string;
  onAuthorityLost?: (event: RuntimeAuthorityLoss) => void;
  requestedTaskLimits?: Partial<TaskLimits>;
  readTaskLimitPreferences?: () => Promise<Partial<TaskLimits>>;
  readOreRevealTenths?: () => Promise<number>;
  publishHouse?: DraftPublisher;
  readJourneyOptions?: () => Promise<JourneyOptions>;
  readOreReview?: () => Promise<import("../minecraft/orePreviewTiming.js").OreReviewOptions>;
  logger?: Pick<SafeLogger, "error"> & Partial<Pick<SafeLogger, "info">>;
  setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  setFarmingPermissionTimer?: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  clearFarmingPermissionTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  setModelRetryTimer?: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  clearModelRetryTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  setFarmObservationTimer?: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  clearFarmObservationTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  farmObservationNow?: () => number;
  confirmationNow?: () => Date;
  setConfirmationTimer?: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  clearConfirmationTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  compatibilityVerified?: () => boolean | Promise<boolean>;
  safetyPresetAllows?: () => boolean | Promise<boolean>;
}

export interface CompanionAutonomyScheduler {
  start(): void;
  stop(): void;
  notifyModeChanged(): void;
  notifyGoalCompleted(): void;
  notifyActionFailed(): void;
  notifyThreat(): void;
  canChatProactively(): boolean;
  canSendProactively(kind: ProactiveKind): boolean;
  markProactiveChat(): void;
}

interface ActiveTurn {
  generation: number;
  threadId: string;
  turnId?: string;
  cancel(): void;
}

interface CodexThreadPair {
  readonly intentThreadId: string;
  readonly executionThreadId: string;
}

interface AutonomousPublicationScope {
  muted?: boolean;
  evidence?: string;
  isLive(): boolean;
  readonly published: Set<string>;
  markedKind?: ProactiveKind;
}

interface IntentStamp {
  readonly approachOnce?: boolean;
  readonly relativeStep?: RelativeStep;
  readonly relativeTurn?: RelativeTurn;
  readonly approvedHouse?: number;
  readonly fishFor?: "owner" | "bag";
  readonly journeyOptions?: JourneyOptions;
  readonly routine?:
    | "step"
    | "turn"
    | "house"
    | "fish"
    | "plant"
    | "resumePlant"
    | "stopPlant"
    | "follow"
    | "logging"
    | "mining"
    | "journey";
  readonly recent: readonly RecentDialogueLine[];
  readonly recalled?: readonly RecentDialogueLine[];
  readonly readFigure?: () => OwnerIntentContext["designFigure"];
  readonly designAnimal?: import("./designBody.js").DesignAnimal;
  readonly designColours?: readonly import("./designEvidence.js").DesignColour[];
  readonly contextEpoch: number;
  readonly completedBatch?: Readonly<TaskLease>;
  readonly coordinatesRequested?: boolean;
  readonly memoryRevision?: number;
  readonly questionReceipt: Omit<TrustedQuestionAnswer, "kind"> | null;
  readonly generation: number;
  readonly messageSequence: number;
  readonly ownerRevision: number;
  readonly worldGeneration: number;
  readonly taskLeaseAtDispatch: Readonly<TaskLease> | null;
  readonly ownerReceipt?: { taskCurrent: () => boolean; interrupted: boolean };
  readonly farmingPermissionEpochAtDispatch: number | undefined;
  readonly threadPair: CodexThreadPair;
}

interface SuspendedTaskGoal {
  readonly priorityTurn: number;
  readonly sessionCurrent: (stamp: IntentStamp) => boolean;
  // The goal id stays stable when a nested interruption needs a fresh lease.
  childGoalId?: string;
  readonly constraints: TaskConstraints;
  readonly taskLease: Readonly<TaskLease>;
  readonly disclosure: TaskDisclosure;
}

const noOpLogger: Pick<SafeLogger, "error"> = { error: async () => undefined };

function looksLikeChatCommand(line: string): boolean {
  const normalized = line
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .trimStart();
  return /^(?:\/|!\s*[a-z])/iu.test(normalized);
}

// The assistant may describe the owner's denial, or explain why a third
// party's statement doesn't carry the owner's authority. Check speech only.
function addressesOwnerConsent(reply: string): boolean {
  return [
    /(?:[你您]|主人)(?:自己|本人)?(?:还|并|仍)?(?:没(?:有)?|尚未|未)(?:明确|亲自)?(?:答应|同意|授权|确认|许可|批准)/u,
    /(?:别人|他人|旁人|转述|其他人)[^。！？]{0,28}(?:不算|不能|不代表|不等于|无效|不作数|只是建议)/u,
    /(?:由|只有|必须|需要|得)[你您](?:来|亲自|自己|本人)?(?:决定|确认|同意|授权|说了算)/u,
    /(?:[你您]|主人)(?:本人|亲自|自己)(?:才(?:能|可以)?)?(?:决定|确认|同意|授权|说了算)/u,
    /(?:不是|并非|不算|不等于|不代表|不能代表|不能代替|没有得到)(?:[你您]|主人)(?:本人|自己|亲自)?的?(?:明确|直接|正式)?(?:指令|命令|授权|同意|许可|确认|意愿|决定|批准)/u,
  ].some((explanation) => explanation.test(reply));
}

// The game transport treats each line as a separate message. Reflow ordinary
// model prose before chunking, checking both sides of every line break so a
// command or private value cannot be hidden by wrapping it.
function reflowModelReply(reply: string): string {
  if (!/[\r\n\p{Zl}\p{Zp}]/u.test(reply)) return reply;
  const lines = reply
    .split(/[\r\n\p{Zl}\p{Zp}]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    !lines.length ||
    lines.some((line) => looksLikeChatCommand(line) || !canQuote(line, "companion")) ||
    !canQuote(lines.join(""), "companion") ||
    !canQuote(lines.join(" "), "companion")
  )
    return blockedLinesNotice;
  const text = lines.reduce((a, b) =>
    /[\p{Script=Han}，。！？、：；]$/u.test(a) && /^\p{Script=Han}/u.test(b) ? a + b : a + " " + b,
  );
  return canQuote(text, "companion") ? text : blockedLinesNotice;
}

// Write a pair of recognizable choices as natural prose before publication.
// The delivered line and the recent conversation then stay identical. Never
// interpret path components or abbreviations from an owner's message here.
function renderGameChoices(line: string) {
  if (!/[\/／]/u.test(line) || /[\\:：]/u.test(line)) return line;
  // Only a complete, bracketed compass list in public companion speech.
  // Leave slashes in paths and other lists to the usual privacy filter.
  const compass = line.replace(
    /([（(])([东南西北](?:[\/／][东南西北]){3})(?=[，,）)])/gu,
    (original, open: string, words: string) => {
      const directions = words.split(/[\/／]/u);
      return new Set(directions).size === 4 ? open + directions.join("、") : original;
    },
  );
  if (compass !== line)
    return !/[\/／]/u.test(compass) && canQuote(compass, "companion") ? compass : line;
  if (/[\/／].*[\/／]/u.test(line)) return line;
  const choices = line
    .replace(
      /((?:给|提供|告诉|说|用)(?:我)?(?:一?个)?(?:地标|参照点|参照物))[\/／](坐标|位置)(?=[，,。！？])/gu,
      "$1或$2",
    )
    .replace(
      /((?:这|那|某|哪)个(?:方块|建筑|地标|平台|箱子))[\/／](方块|建筑|地标|平台|箱子)(?=的|旁|上|下|边|附近)/gu,
      "$1或$2",
    )
    .replace(
      /((?:我去|你去|自己|帮你)(?:挖|找|收集|制作|合成))[\/／](挖|找|收集|制作|合成)(?=[，,。？！])/gu,
      "$1或者$2",
    )
    .replace(
      /(比如|例如|可以用|用哪种|选择)(\p{Script=Han}{1,12})[\/／](\p{Script=Han}{1,12})(?=[，,。？！）)])/gu,
      (original, intro: string, a: string, b: string) =>
        a !== b && resolveBackpackItem(a) && resolveBackpackItem(b)
          ? intro + a + "或者" + b
          : original,
    );
  return choices !== line && canQuote(choices, "companion") ? choices : line;
}

function splitForMinecraft(reply: string, maxLength = 240): string[] {
  const chunks: string[] = [];
  let chunk = "";
  for (const character of reply) {
    if (chunk.length > 0 && chunk.length + character.length > maxLength) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

function compactTask(outcome: CompanionTurnOutcome): string | null {
  if (!outcome.task || outcome.task.status !== "active") return null;
  return JSON.stringify({
    goal: outcome.task.goal,
    success: outcome.task.successCondition,
    stop: outcome.task.stopCondition,
  });
}

function taskLeaseKey(taskLease: TaskLease): string {
  return `${taskLease.id}\u0000${taskLease.startedAt}`;
}

function sameTaskLease(first: TaskLease, second: TaskLease): boolean {
  return first.id === second.id && first.startedAt === second.startedAt;
}

function cloneTaskDisclosure(disclosure: TaskDisclosure): TaskDisclosure {
  return {
    goal: disclosure.goal,
    ...(disclosure.resourceGoal === undefined
      ? {}
      : { resourceGoal: { ...disclosure.resourceGoal } }),
    ...(disclosure.goalMode === undefined ? {} : { goalMode: disclosure.goalMode }),
    expectedActions: [...disclosure.expectedActions],
    limits: { ...disclosure.limits },
    stopCondition: disclosure.stopCondition,
  };
}

export class CompanionService {
  private speechAttempt:
    | {
        readonly turnLease: string;
        readonly taskLease: TaskLease | undefined;
        isLive(): boolean;
        readonly scope: AutonomousPublicationScope | undefined;
        readonly coordinatesRequested: boolean;
      }
    | undefined;

  /** Capture the attempt before any async admission/dispatch; late completions stay inert. */
  preparePublicSpeech(input: PublicSpeechInput): PublicSpeechPermit | null {
    const attempt = this.speechAttempt;
    const isLive = () =>
      attempt !== undefined &&
      this.speechAttempt === attempt &&
      attempt.isLive() &&
      attempt.turnLease === input.turnLease &&
      attempt.taskLease !== undefined &&
      sameTaskLease(attempt.taskLease, input.taskLease) &&
      this.worldGeneration === input.worldGeneration &&
      this.dependencies.budget.currentTaskLease(input.turnLease) !== undefined &&
      (attempt.scope === undefined || this.canPublishProactively("chat", attempt.scope));
    if (!isLive() || claimsItemHandoff(input.message)) return null;
    if (
      this.dependencies.taskController.current()?.constraints?.walkDestination &&
      claimsArrival(input.message)
    )
      return null;
    return {
      isLive,
      coordinatesRequested: attempt?.coordinatesRequested === true,
      onSent: () => {
        if (!isLive() || !attempt?.scope) return;
        attempt.scope.published.add(input.message);
        this.markPublication(attempt.scope, "chat");
      },
    };
  }

  private canPublishProactively(kind: ProactiveKind, scope?: AutonomousPublicationScope): boolean {
    const state = this.dependencies.mode.snapshot();
    const settings = this.dependencies.mode.getModeSettings();
    if (state.mode === "friend" || state.paused || scope?.muted || (scope && !scope.isLive()))
      return false;
    if (kind === "chat" ? !settings.allowProactiveChat : !settings.allowSuggestions) return false;
    return scope?.markedKind === kind || this.dependencies.autonomy.canSendProactively(kind);
  }

  private markPublication(scope: AutonomousPublicationScope, kind: ProactiveKind): void {
    if (scope.markedKind !== undefined) return;
    scope.markedKind = kind;
    if (scope.evidence) this.lastAmbientEvidence = scope.evidence;
    this.dependencies.autonomy.markProactiveChat();
  }

  private autonomousPublicationScope(
    generation: number,
    pair: CodexThreadPair,
  ): AutonomousPublicationScope {
    const contextEpoch = this.memoryReset;
    const messageSequence = this.messageSequence;
    const ownerRevision = this.dependencies.ownerIdentity?.snapshot().revision ?? 0;
    const worldGeneration = this.worldGeneration;
    const mode = this.dependencies.mode.getMode();
    return {
      published: new Set(),
      isLive: () =>
        this.isCurrent(generation) &&
        contextEpoch === this.memoryReset &&
        this.messageSequence === messageSequence &&
        !this.hasPendingOwnerDecision() &&
        (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) === ownerRevision &&
        this.worldGeneration === worldGeneration &&
        this.dependencies.mode.getMode() === mode &&
        !this.dependencies.mode.snapshot().paused &&
        this.intentThreadId === pair.intentThreadId &&
        this.executionThreadId === pair.executionThreadId,
    };
  }

  private queryReport:
    | {
        authority: NonNullable<CompanionService["questionTurnAuthority"]>;
        facts: Map<string, { fact: PublicQueryFact; isFresh(): boolean }>;
        truncated: boolean;
      }
    | undefined;

  /** Internal validated query observations only, never a model-facing text tool. */
  observeQueryFact(input: {
    taskLease: TaskLease;
    worldGeneration: number;
    turnLease: string;
    fact: PublicQueryFact;
    isFresh(): boolean;
  }): void {
    const authority = this.questionTurnAuthority;
    const task = this.dependencies.taskController.current();
    if (
      !authority ||
      !task ||
      !sameTaskLease(task.lease, input.taskLease) ||
      authority.taskId !== task.id ||
      authority.turnLease !== input.turnLease ||
      authority.worldGeneration !== input.worldGeneration ||
      authority.generation !== this.generation ||
      authority.messageSequence !== this.messageSequence ||
      authority.ownerRevision !== (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) ||
      this.dependencies.budget.currentTaskLease(input.turnLease)?.id !== task.id
    )
      return;
    const readOnly = task.disclosure.expectedActions.every((kind) =>
      [
        "get_state",
        "find_block",
        "find_blocks",
        "inspect_block",
        "get_inventory",
        "search_resources",
        "assess_resources",
        "get_recipe",
        "get_crafting_plan",
        "get_furnace_state",
      ].includes(kind),
    );
    // An optional look or walk in a proposed plan does not erase an
    // executed block search. Restrict this exception to block observations
    // made without a game action, and recheck at publication as well.
    if (
      !readOnly &&
      !(
        isBlockInspection(task) &&
        (input.fact.key.startsWith("nearby:") || input.fact.key.startsWith("inspection:")) &&
        this.inspectionStayedStill(task)
      )
    )
      return;
    // get_state carries tracked fish even during an unrelated scan. Do
    // not let incidental entities crowd out the subject of a block query.
    if (
      input.fact.key === "tracked-food-fish" &&
      task.disclosure.expectedActions.some((k) => k !== "get_state") &&
      !/鱼|食物|食材|\b(?:fish(?:ing)?|cod|salmon|food)\b/iu.test(task.disclosure.goal)
    )
      return;
    if (!this.queryReport || this.queryReport.authority !== authority)
      this.queryReport = { authority, facts: new Map(), truncated: false };
    if (this.queryReport.facts.size >= 12 && !this.queryReport.facts.has(input.fact.key)) {
      this.queryReport.truncated = true;
      return;
    }
    const previous = this.queryReport.facts.get(input.fact.key);
    // An empty continuation page is not evidence that a still-fresh earlier finding vanished.
    // Retain that page's bounded facts and its own freshness fence, never sum page counts.
    if (
      input.fact.loadedSearch?.continuation &&
      !input.fact.loadedSearch.hasFindings &&
      previous?.fact.loadedSearch?.hasFindings &&
      previous.isFresh()
    )
      return;
    this.queryReport.facts.set(input.fact.key, {
      fact: {
        ...input.fact,
        ...(input.fact.loadedSearch ? { loadedSearch: { ...input.fact.loadedSearch } } : {}),
      },
      isFresh: input.isFresh,
    });
  }

  private inspectionStayedStill(task: ActiveTask) {
    return (
      !this.failureContext.hasActionReceipt(task, this.worldGeneration) &&
      !this.dependencies.executor.isBusy() &&
      !this.dependencies.actionQueue.hasActiveTask(task.lease)
    );
  }

  private async publishQueryReport(
    task: ActiveTask,
    stamp: IntentStamp,
    maximumFactChunks: 1 | 2,
  ): Promise<void> {
    const report = this.queryReport;
    if (
      !report ||
      report.authority.taskId !== task.id ||
      report.authority !== this.questionTurnAuthority ||
      report.authority.messageSequence !== stamp.messageSequence ||
      report.authority.worldGeneration !== stamp.worldGeneration
    )
      return;
    const optionalPositioning = task.disclosure.expectedActions.some(
      (k) => k === "move_to" || k === "look_at" || k === "say",
    );
    const current = () =>
      this.queryReport === report &&
      this.isResourceGoalCurrent(task, stamp) &&
      (!optionalPositioning || this.inspectionStayedStill(task));
    let truncated = report.truncated;
    const packets: Array<{ text: string; sources: Set<() => boolean> }> = [];
    // Preserve all freshness checks when combining empty selectors. A hit,
    // partial page or truncated result must retain its own qualifiers.
    const observed = [...report.facts.values()];
    const empty = observed.filter((v) => v.fact.emptyNearby?.length);
    if (empty.length > 1) {
      const labels = [...new Set(empty.flatMap((v) => v.fact.emptyNearby ?? []))];
      const sample = labels.slice(0, 5).join("、");
      const subset = labels.length > 5 ? "等" : "";
      const first = observed.indexOf(empty[0]!);
      for (const source of empty) observed.splice(observed.indexOf(source), 1);
      observed.splice(first, 0, {
        fact: {
          key: "nearby-empty",
          text: "在这几次查询的范围内，没找到" + sample + subset + "。其他区域尚未核实。",
        },
        isFresh: () => empty.every((source) => source.isFresh()),
      });
    }
    // Pack short facts together without raising the vanilla non-operator burst cap.
    // Every packet retains all contributing private freshness checks across awaits.
    reportFacts: for (const { fact, isFresh } of observed) {
      const previousPacket = packets.at(-1);
      // A fact that fits in one packet must keep its qualifiers with its claims.
      // Start overlong facts at a packet boundary too, preserving leading provenance.
      if (previousPacket && previousPacket.text.length + 1 + fact.text.length > 240) {
        if (packets.length >= maximumFactChunks) {
          truncated = true;
          break;
        }
        packets.push({ text: "本次只读查询：", sources: new Set() });
      }
      const separator = packets.at(-1)?.sources.size ? " " : "";
      for (const character of `${separator}${fact.text}`) {
        let packet = packets.at(-1);
        if (!packet || packet.text.length + character.length > 240) {
          if (packets.length >= maximumFactChunks) {
            truncated = true;
            break reportFacts;
          }
          packet = { text: "本次只读查询：", sources: new Set() };
          packets.push(packet);
        }
        packet.text += character;
        packet.sources.add(isFresh);
      }
    }
    for (const packet of packets) {
      if (!current()) return;
      const fresh = [...packet.sources].every((isFresh) => isFresh());
      if (!current()) return;
      await this.sendOwnerReply(
        fresh ? packet.text : "查询记录已过期，不能据此确认当前资源。",
        stamp,
      );
    }
    if (truncated && current())
      await this.sendOwnerReply("查询报告有省略，不能据此认定已列出全部结果。", stamp);
  }

  private readonly questions: QuestionCoordinator;
  private ownerQuestionReceipts: Array<Omit<TrustedQuestionAnswer, "kind"> | null> = [];
  private questionTurnAuthority:
    | {
        turnLease: string;
        taskId: string;
        generation: number;
        messageSequence: number;
        ownerRevision: number;
        worldGeneration: number;
      }
    | undefined;
  private questionPreparation: { taskId: string } | undefined;
  private deferredQuestionReplan:
    { taskId: string; context: string; executionFeedback?: CompanionExecutionFeedback } | undefined;
  private readonly logger: Pick<SafeLogger, "error"> & Partial<Pick<SafeLogger, "info">>;
  private readonly setTimer: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly confirmationNow: () => Date;
  private readonly setConfirmationTimer: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearConfirmationTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly setModelRetryTimer: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearModelRetryTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly farmingPermissionCoordinator: FarmingPermissionCoordinator;
  private readonly farmObservationScheduler = new FarmObservationScheduler();
  private readonly setFarmObservationTimer: (
    callback: () => void,
    milliseconds: number,
  ) => ReturnType<typeof setTimeout>;
  private readonly clearFarmObservationTimer: (timer: ReturnType<typeof setTimeout>) => void;
  private readonly farmObservationNow: () => number;
  private unsubscribe: (() => void) | undefined;
  private unsubscribeActionResult: (() => void) | undefined;
  private survivalRevision = 0;
  private scout:
    | {
        controller: AbortController;
        lease: TaskLease;
        routine?:
          | "house"
          | "fish"
          | "plant"
          | "follow"
          | "logging"
          | "mining"
          | "journey"
          | "step"
          | "turn";
        journeyKind?: NonNullable<ReturnType<typeof journeyRequest>>["kind"] | undefined;
        caveStrategy?: import("./caveEscape.js").CaveStrategy | undefined;
      }
    | undefined;
  // Connection and death pauses can clear automatically. An owner stop survives
  // reconnects and stop/start of this service until an explicit recovery succeeds.
  private ownerPaused = false;
  private modelPauseCurrent: (() => boolean) | undefined;
  private localTail: Promise<void> = Promise.resolve();
  private mergeTimer: ReturnType<typeof setTimeout> | undefined;
  private confirmationExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  private farmObservationTimer: ReturnType<typeof setTimeout> | undefined;
  private modelRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private modelRetryPending = false;
  private consecutiveModelOverloadFailures = 0;
  private mergedMessages: string[] = [];
  private generation = 0;
  private legacyReviewEpoch = {};
  private messageSequence = 0;
  // One turn of conversational context. Do not retain the question or a task lease.
  private clarification:
    | {
        nextMessage: number;
        generation: number;
        ownerRevision: number;
        worldGeneration: number;
        intentThreadId: string;
      }
    | undefined;
  private worldGeneration = 0;
  private running = false;
  private starting = false;
  private ownerChangedDuringStartup = false;
  private intentThreadId: string | undefined;
  private executionThreadId: string | undefined;
  private selectedModel: string | undefined;
  private selectedReasoningEffort: string | undefined;
  private codexHealthy = true;
  private codexUnhealthyReason: CodexUnhealthyReason | null = null;
  private nextRecoveryHintAt = 0;
  private consecutiveTransportFailures = 0;
  private lastModelIssue: ModelIssue | undefined;
  private readonly activeIntentTurns = new Set<ActiveTurn>();
  private activeExecutionTurn: ActiveTurn | undefined;
  private intentTurnTail: Promise<void> = Promise.resolve();
  private latestOwnerIntent: { sequence: number; pending: boolean } | undefined;
  private executionTurnTail: Promise<void> = Promise.resolve();
  private confirmationTail: Promise<void> = Promise.resolve();
  private readonly decidingConfirmations = new Set<number>();
  private modelSwitchTail: Promise<void> = Promise.resolve();
  private recoveryFlight: Promise<void> | undefined;
  private lookupController: AbortController | undefined;
  private recallController: AbortController | undefined;
  private nextRecallAt = 0;
  // Private to one uninterrupted sequence of follow-ups. Never quoted or persisted.
  private lastWalk:
    | {
        handoff: CompletedTaskHandoff;
        destination: Readonly<Vec3>;
        nextMessage: number;
        expiresAt: number;
        contextEpoch: number;
        worldGeneration: number;
        ownerRevision: number;
      }
    | undefined;
  private walkOnlyLease: string | undefined;
  // Private observations for a single, owner-initiated walk. A model-selected
  // point is never evidence of the owner's intended destination.
  private simpleWalk:
    | {
        lease: TaskLease;
        world: number;
        turn: number;
        sessionCurrent: () => boolean;
        moves: number;
        previousFeet: Vec3;
        repeats: number;
      }
    | undefined;
  private pendingNavigationRecall: string | undefined;
  private readonly navigationFailures = new NavigationFailures();
  private quotaRecovery:
    { generation: number; probe: CodexUsageRecoveryProbe; delay: number } | undefined;
  private quotaRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private unfinishedTaskSummary: string | null = null;
  private readonly mood = new MoodTracker();
  private readonly transcript = new TranscriptBuffer();
  private readonly recentDialogue = new RecentDialogue();
  private readonly startupEvents: MinecraftEvent[] = [];
  private turnWorkCount = 0;
  private autonomousRequestCount = 0;
  private externallyManagedCodex = false;
  private reportedModelAuthorityLossGeneration: number | undefined;
  private worldInvalidated = false;
  private resourceGoalEvidence:
    | {
        port: ResourceEvidencePort;
        scope: GoalEvidenceScope | undefined;
        owner: ResourceEvidenceOwner;
      }
    | undefined;
  private farmingTimeoutFallback:
    { taskLease: TaskLease; worldGeneration: number; observedMatureWheat: boolean } | undefined;
  private memoryScope: { mode: "global" | "world" | "layered"; worldId?: string } = {
    mode: "global",
  };
  private locallyContainedTaskLeaseKey: string | undefined;
  private readonly failureContext = new TaskFailureContext();
  private readonly queueBlockers = new Map<
    "fish" | "harvest",
    { leaseKey: string; itemId: string; reply: string }
  >();
  private readonly queuedConfirmations = new Map<number, string>();
  private queuedConfirmationGeneration = 0;
  private readonly pendingConfirmationTerminalReasons = new Map<string, "failed" | "owner_stop">();
  private readonly suspendedTaskGoals: SuspendedTaskGoal[] = [];
  private preservedTerminal: { leaseKey: string; reason: "owner_stop" | "completed" } | undefined;
  private pendingExecutionReplans = 0;
  private adjustableOwnerLease?: TaskLease | undefined;
  private persistentRuntimeStateInitialized = false;
  private pendingPersistedFarmObservations: PersistentFarmObservation[] = [];
  private queuePersistenceScheduled = false;
  private statePersistenceTail: Promise<void> = Promise.resolve();
  private experiencePersistenceTail: Promise<void> = Promise.resolve();
  private taskExperience:
    | {
        lease: TaskLease;
        worldGeneration: number;
        taskId: string;
        goal: ResourceGoal;
        gameVersion: string;
        candidates: readonly VerifiedExperience[];
        actions: {
          step: ExperienceStep;
          status: AttributedActionResult["result"]["status"];
          methodFailure: boolean;
        }[];
        complete: boolean;
        overflowed: boolean;
        verified?: VerifiedExperienceInput;
      }
    | undefined;

  private readonly houses: HouseStudio;
  constructor(private readonly dependencies: CompanionServiceDependencies) {
    this.houses = new HouseStudio(dependencies.publishHouse ?? (async () => {}));
    dependencies.executor.onActionResult((event) => {
      supportTrace(this.logger, event.taskLease?.startedAt)("action_result", {
        action: event.action.kind,
        status: event.result.status,
      });
      this.observeExperienceAction(event);
      this.failureContext.observe(
        event,
        dependencies.taskController.current()?.lease,
        this.worldGeneration,
        () => dependencies.minecraft.currentBotPosition?.(),
      );
      this.observeNavigation(event);
    });
    this.questions = new QuestionCoordinator({
      onExpired: () => {
        this.dependencies.taskController.stop("timeout");
      },
    });
    this.logger = dependencies.logger ?? noOpLogger;
    this.setTimer = dependencies.setTimer ?? setTimeout;
    this.clearTimer = dependencies.clearTimer ?? clearTimeout;
    this.confirmationNow = dependencies.confirmationNow ?? (() => new Date());
    this.setConfirmationTimer = dependencies.setConfirmationTimer ?? setTimeout;
    this.clearConfirmationTimer = dependencies.clearConfirmationTimer ?? clearTimeout;
    this.setModelRetryTimer = dependencies.setModelRetryTimer ?? setTimeout;
    this.clearModelRetryTimer = dependencies.clearModelRetryTimer ?? clearTimeout;
    this.setFarmObservationTimer = dependencies.setFarmObservationTimer ?? setTimeout;
    this.clearFarmObservationTimer = dependencies.clearFarmObservationTimer ?? clearTimeout;
    this.farmObservationNow = dependencies.farmObservationNow ?? Date.now;
    this.farmingPermissionCoordinator = new FarmingPermissionCoordinator({
      actionQueue: dependencies.actionQueue,
      executionContext: () => this.queueExecutionContext(),
      ...(dependencies.setFarmingPermissionTimer === undefined
        ? {}
        : { setTimer: dependencies.setFarmingPermissionTimer }),
      ...(dependencies.clearFarmingPermissionTimer === undefined
        ? {}
        : { clearTimer: dependencies.clearFarmingPermissionTimer }),
    });
    dependencies.taskController.onTerminal((reason, forceCleanup, task) => {
      this.lastWalk = undefined;
      this.handleTaskTerminal(reason, forceCleanup, task.lease);
      const destination = task.constraints?.walkDestination;
      if (
        reason !== "completed" ||
        !destination ||
        task.disclosure.resourceGoal ||
        task.disclosure.goalMode ||
        !task.disclosure.expectedActions.includes("move_to")
      )
        return;
      const handoff = dependencies.taskController.captureCompletedTaskHandoff(task.lease);
      if (handoff)
        this.lastWalk = {
          handoff,
          destination: { ...destination },
          nextMessage: this.messageSequence + 1,
          expiresAt: Date.now() + 60_000,
          contextEpoch: this.memoryReset,
          worldGeneration: this.worldGeneration,
          ownerRevision: this.dependencies.ownerIdentity?.snapshot().revision ?? 0,
        };
    });
    dependencies.confirmations.onGameActionsChanged(() => this.scheduleConfirmationExpiry());
    dependencies.confirmations.onGameActionsExpired((taskLease) =>
      this.queueFailedConfirmation(taskLease),
    );
    dependencies.actionRunner.subscribe((event) => {
      if (!this.running) return;
      void this.queueExecutionReplanFromRunner(event).catch((error: unknown) =>
        this.logger.error("queue_execution_replan_failed", { code: errorName(error) }),
      );
    });
    dependencies.actionRunner.subscribeCompletedAction(({ taskLease, action }) => {
      const task = this.dependencies.taskController.current();
      const walk = this.simpleWalk;
      if (walk && sameTaskLease(walk.lease, taskLease)) {
        if (action.kind === "move_to") {
          walk.moves++;
        } else this.simpleWalk = undefined;
      }
      if (
        !this.running ||
        !task ||
        !sameTaskLease(task.lease, taskLease) ||
        action.kind !== "plant_crop"
      ) {
        return;
      }
      this.scheduleFarmObservation({
        position: { ...action.position, y: action.position.y + 1 },
        earliestAt: this.farmObservationNow() + wheatObservationDelayMs,
        runtimeTaskKey: taskLeaseKey(taskLease),
      });
    });
    dependencies.actionQueue.subscribe(() => {
      this.legacyReviewEpoch = {};
      this.scheduleQueuePersistence();
    });
  }

  async askOwner(input: {
    turnLease: string;
    purpose: QuestionInput["purpose"];
    question: string;
  }): Promise<void> {
    const captured = this.questionTurnAuthority;
    const askingTurn = this.activeExecutionTurn;
    const task = this.dependencies.taskController.current();
    const current = () =>
      captured !== undefined &&
      this.questionTurnAuthority === captured &&
      captured.turnLease === input.turnLease &&
      this.running &&
      this.generation === captured.generation &&
      this.messageSequence === captured.messageSequence &&
      this.worldGeneration === captured.worldGeneration &&
      (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) === captured.ownerRevision &&
      this.dependencies.taskController.current()?.id === captured.taskId;
    if (
      !task ||
      !current() ||
      !task.disclosure.expectedActions.includes("ask_owner") ||
      this.isWaitingForOwner()
    )
      throw new Error("RESOURCE_QUESTION_UNAVAILABLE");
    const preparation = { taskId: task.id };
    this.questionPreparation = preparation;
    this.clearFarmObservationTick();
    try {
      this.dependencies.budget.end();
      this.dependencies.actionRunner.suspend(task.lease, "waiting_owner");
      this.dependencies.actionQueue.cancelTask(task.lease, "waiting_owner");
      await this.dependencies.actionRunner.waitForIdle();
      await this.dependencies.executor.waitForIdle();
      if (!current()) throw new Error("RESOURCE_QUESTION_UNAVAILABLE");
      this.unfinishedTaskSummary = JSON.stringify({ goal: task.disclosure.goal });
      await this.persist();
      if (!current()) throw new Error("RESOURCE_QUESTION_UNAVAILABLE");
      const question = this.questions.open({
        goalId: task.id,
        ownerRevision: captured!.ownerRevision,
        worldGeneration: captured!.worldGeneration,
        openedAt: Date.now(),
        originalDeadline: task.lease.startedAt + task.disclosure.limits.maxDurationMs,
        purpose: input.purpose,
        question: input.question,
      });
      this.questionPreparation = undefined;
      try {
        await this.sendOutcomeReply(question.question, captured!.generation, false);
        // A published question now owns its own deadline. Retire only its originating
        // request, even if the owner already answered during publication.
        if (askingTurn && this.activeExecutionTurn === askingTurn) this.interruptExecutionTurn();
      } catch (error) {
        if (this.questions.snapshot()?.id === question.id)
          this.questions.invalidate("question_delivery_failed");
        throw error;
      }
    } finally {
      if (this.questionPreparation === preparation) this.questionPreparation = undefined;
      this.scheduleFarmObservationTick();
    }
  }

  private hasPendingOwnerDecision(): boolean {
    return (
      this.isWaitingForOwner() ||
      this.farmingPermissionCoordinator.isPending() ||
      this.decidingConfirmations.size > 0 ||
      this.dependencies.confirmations.hasPending()
    );
  }

  private isWaitingForOwner(): boolean {
    return (
      this.questionPreparation !== undefined || this.questions.snapshot()?.status === "pending"
    );
  }

  /** Schedules a future AI observation; it never reserves or performs a physical action. */
  scheduleFarmObservation(input: {
    position: { x: number; y: number; z: number };
    earliestAt: number;
    runtimeTaskKey?: string;
  }): void {
    this.farmObservationScheduler.schedule({
      ...(this.memoryScope.worldId === undefined ? {} : { worldId: this.memoryScope.worldId }),
      worldGeneration: this.worldGeneration,
      position: input.position,
      earliestAt: input.earliestAt,
      purpose: "wheat_maturity",
      ...(input.runtimeTaskKey === undefined ? {} : { runtimeTaskKey: input.runtimeTaskKey }),
    });
    this.scheduleFarmObservationTick();
    if (this.running) {
      void this.persist().catch((error: unknown) =>
        this.logger.error("farm_observation_state_save_failed", { code: errorName(error) }),
      );
    }
  }

  observeImmatureWheat(position: { x: number; y: number; z: number }): void {
    const task = this.dependencies.taskController.current();
    if (!this.running || task === null) {
      throw new Error("farm observation task is unavailable");
    }
    this.scheduleFarmObservation({
      position,
      earliestAt: this.farmObservationNow() + wheatObservationDelayMs,
      runtimeTaskKey: taskLeaseKey(task.lease),
    });
  }

  /** Converts due crop checks into an observation-and-replan turn, never a direct harvest. */
  async runDueFarmObservations(now = Date.now()): Promise<number> {
    if (!this.running || this.isWaitingForOwner()) return 0;
    const generation = this.generation;
    try {
      const due = this.farmObservationScheduler.due(now);
      let handled = 0;
      for (const observation of due) {
        if (observation.worldGeneration !== this.worldGeneration) continue;
        const task = this.dependencies.taskController.current();
        if (
          observation.runtimeTaskKey === undefined ||
          task === null ||
          observation.runtimeTaskKey !== taskLeaseKey(task.lease)
        ) {
          continue;
        }
        handled += 1;
        this.pendingExecutionReplans += 1;
        try {
          await this.queueExecutionReplanFromCurrent(
            "小麦复查时间已到，成熟状态仍须通过当前观测确认。请按原任务目标观察后决定是否需要动作。",
          );
        } finally {
          this.pendingExecutionReplans -= 1;
        }
        if (!this.isCurrent(generation)) return handled;
      }
      if (due.length > 0 && this.isCurrent(generation)) await this.persist();
      return handled;
    } finally {
      if (this.isCurrent(generation)) this.scheduleFarmObservationTick();
    }
  }

  private scheduleFarmObservationTick(): void {
    this.clearFarmObservationTick();
    if (!this.running || this.isWaitingForOwner()) return;
    const dueAt = this.farmObservationScheduler.nextDueAt();
    if (dueAt === undefined) return;
    const milliseconds = Math.max(0, dueAt - this.farmObservationNow());
    const timer = this.setFarmObservationTimer(() => {
      if (this.farmObservationTimer === timer) this.farmObservationTimer = undefined;
      void this.runDueFarmObservations(this.farmObservationNow()).catch((error: unknown) =>
        this.logger.error("farm_observation_due_failed", { code: errorName(error) }),
      );
    }, milliseconds);
    this.farmObservationTimer = timer;
    (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  }

  private clearFarmObservationTick(): void {
    if (this.farmObservationTimer === undefined) return;
    this.clearFarmObservationTimer(this.farmObservationTimer);
    this.farmObservationTimer = undefined;
  }

  /** Memory scope only changes future prompts; it never changes the Minecraft connection. */
  setMemoryScope(scope: { mode: "global" | "world" | "layered"; worldId?: string }): void {
    if (
      (scope.mode === "world" || scope.mode === "layered") &&
      (typeof scope.worldId !== "string" || scope.worldId.length === 0)
    ) {
      throw new Error("world id is required");
    }
    if (scope.mode === "global" && scope.worldId !== undefined) {
      throw new Error("global memory scope cannot include a world id");
    }
    const previousWorldId = this.memoryScope.worldId;
    const worldIdentityChanged = previousWorldId !== scope.worldId;
    if (worldIdentityChanged) {
      this.farmObservationScheduler.cancelWorld(this.worldGeneration);
      this.scheduleFarmObservationTick();
    }
    if (worldIdentityChanged || scope.mode !== this.memoryScope.mode) this.resetDialogue();
    this.memoryScope = { ...scope };
    this.restorePersistedFarmObservationsForCurrentWorld();
    this.invalidateCurrentTurn();
    if (this.running) {
      void this.persist().catch((error: unknown) =>
        this.logger.error("memory_scope_state_save_failed", { code: errorName(error) }),
      );
    }
  }

  getMemoryScope(): { mode: "global" | "world" | "layered"; worldId?: string } {
    return { ...this.memoryScope };
  }

  private resetDialogue(scope: "all" | "recent" = "all"): void {
    if (this.running) void this.houses.reset();
    this.lastPickup = undefined;
    this.deliveryOffer = undefined;
    this.nextQuote = undefined;
    this.lastWalk = undefined;
    this.recentDialogue.clear(scope);
    this.clarification = undefined;
    this.memoryReset++;
  }

  private memoryReset = 0;
  private memoryPublication = 0;
  private unsubscribeMemory: (() => void) | undefined;
  private unsubscribeBlockPreviews: (() => void) | undefined;
  private readonly loggingConsent = new LoggingConsent();
  private lastAmbientEvidence: string | undefined;

  // Serialize context replacement with model switches. Never reuse a thread containing a forgotten preference.
  private async refreshMemoryThreads(): Promise<void> {
    if (this.memoryReset === this.memoryPublication || !this.running || !this.codexHealthy) return;
    const replace = this.modelSwitchTail.then(async () => {
      if (!this.running || !this.codexHealthy || this.memoryReset === this.memoryPublication)
        return;
      const previous = this.currentThreadPair();
      if (!previous || !this.selectedModel || !this.selectedReasoningEffort) return;
      const selection = {
        modelId: this.selectedModel,
        reasoningEffort: this.selectedReasoningEffort,
      };
      const generation = this.generation;
      const next = await this.startThreadPair(selection);
      if (!this.isCurrent(generation) || !this.codexHealthy) {
        await this.retireThreadPair(next);
        return;
      }
      this.publishThreadPair(next, selection);
      await this.retireThreadPair(previous);
    });
    this.modelSwitchTail = replace.catch(() => undefined);
    await replace;
  }

  private currentPreferenceScope() {
    const { mode, worldId } = this.memoryScope;
    if (!worldId || mode === "global") return { mode: "global" as const };
    try {
      const live = this.dependencies.captureMemoryWorld?.(worldId);
      if (live?.()) return { mode, worldId };
    } catch {
      /* A stale binding cannot identify a world. */
    }
    return mode === "world" ? null : { mode: "global" as const };
  }

  private async dialogueContext(
    speaker: DialogueContext["speaker"],
    hasNewEvidence = true,
    stamp?: IntentStamp,
  ): Promise<DialogueContext> {
    const memories = this.dependencies.memories;
    const conversation =
      stamp && stamp.contextEpoch === this.memoryReset && stamp.recent.length
        ? { recent: stamp.recent }
        : {};
    if (!(memories instanceof ScopedMemoryStore))
      return { speaker, hasNewEvidence, preferences: {}, ...conversation };
    const records = (await memories.export()).records;
    const scope = this.currentPreferenceScope();
    const owner = this.dependencies.ownerUsername();
    const preferences = scope ? resolvePreferences(records, owner, scope) : {};
    return { speaker, hasNewEvidence, preferences, ...conversation };
  }

  private async saveOwnerPreference(text: string, stamp: IntentStamp): Promise<boolean> {
    const request = parsePreferenceRequest(text);
    const store = this.dependencies.memories;
    if (!request) return false;
    const worldId = request.scope === "world" ? this.memoryScope.worldId : undefined;
    const ownerKey = this.dependencies.ownerUsername().toLowerCase();
    const current = () =>
      this.isIntentCurrent(stamp) && ownerKey === this.dependencies.ownerUsername().toLowerCase();
    if (request.key === "gameplay" && store instanceof MemoryStore) {
      // The legacy store has no preference metadata. Accept only a verified owner
      // phrase and keep the original stale-turn and sensitive-content checks.
      const summary = "玩家喜欢" + request.value;
      const saved = await store
        .addBatch([{ category: "preference", summary, importance: 4 }], current, {
          ownerText: text,
        })
        .catch(() => []);
      if (current())
        await this.sendOutcomeReply(
          saved.length === 1 ? "好呀，我记住啦。" : "这次没能保存偏好，请核对记忆设置。",
          stamp.generation,
          false,
        );
      return true;
    }
    if (
      !(store instanceof ScopedMemoryStore) ||
      stamp.memoryRevision === undefined ||
      (request.scope === "global"
        ? this.memoryScope.mode === "world"
        : !worldId || this.currentPreferenceScope()?.worldId !== worldId)
    ) {
      if (current())
        await this.sendOutcomeReply(
          "当前记忆范围不支持这项设置。要切换存档记忆范围吗？",
          stamp.generation,
          false,
        );
      return true;
    }
    try {
      const live = worldId ? this.dependencies.captureMemoryWorld?.(worldId) : undefined;
      await store.applyPreference(
        { ...request, ownerKey, worldId, sourceTurn: stamp.messageSequence },
        stamp.memoryRevision,
        () => {
          if (!current() || (worldId && !live?.())) throw new Error("Preference scope changed");
        },
      );
    } catch (error) {
      if (current())
        await this.sendOutcomeReply(
          error instanceof Error && error.message.includes("Pinned")
            ? "这条偏好已固定。要先在记忆里取消固定吗？"
            : "这次没能保存偏好，请核对记忆设置。",
          stamp.generation,
          false,
        );
      return true;
    }
    // Our successful write publishes exactly one context reset. A later
    // edit or deletion also invalidates this acknowledgement.
    if (
      this.isIntentCurrent(stamp, stamp.contextEpoch + 1) &&
      ownerKey === this.dependencies.ownerUsername().toLowerCase()
    )
      await this.sendOutcomeReply(
        request.key === "address"
          ? "记住了，" + request.value + "。"
          : request.key === "gameplay"
            ? "好呀，我记住啦。"
            : "记住了，我会按这个习惯和你交流。",
        stamp.generation,
        false,
      );
    return true;
  }

  private async visibleMemories(query: string) {
    const store = this.dependencies.memories;
    if (!(store instanceof ScopedMemoryStore)) return query ? store.search(query) : store.list();
    const scope = this.currentPreferenceScope();
    if (!scope) return [];
    const records = await store.search(query, scope);
    const owner = this.dependencies.ownerUsername().toLowerCase();
    return records.filter((record) => !record.preference || record.preference.ownerKey === owner);
  }

  private searchMemories(query: string) {
    return searchLiveMemories(
      this.dependencies.memories,
      query,
      { ...this.memoryScope },
      this.dependencies.captureMemoryWorld,
    );
  }

  private async startThreadPair(selection: ResolvedModelSelection): Promise<CodexThreadPair> {
    let intentThreadId: string | undefined;
    try {
      intentThreadId = await this.dependencies.codex.startThread({
        cwd: this.dependencies.cwd,
        model: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        toolAccess: "none",
      });
      const executionThreadId = await this.dependencies.codex.startThread({
        cwd: this.dependencies.cwd,
        model: selection.modelId,
        reasoningEffort: selection.reasoningEffort,
        toolAccess: "minecraft",
      });
      return Object.freeze({ intentThreadId, executionThreadId });
    } catch (error) {
      if (intentThreadId !== undefined) {
        await this.rollbackStagedThreads([intentThreadId], error);
      }
      throw error;
    }
  }

  private async rollbackStagedThreadPair(pair: CodexThreadPair, cause: unknown): Promise<never> {
    return this.rollbackStagedThreads([pair.intentThreadId, pair.executionThreadId], cause);
  }

  private async rollbackStagedThreads(
    threadIds: readonly string[],
    cause: unknown,
  ): Promise<never> {
    const results = await Promise.allSettled(
      threadIds.map(async (threadId) => this.dependencies.codex.closeThread(threadId)),
    );
    const cleanupFailures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason as unknown);
    if (cleanupFailures.length > 0) {
      throw new AggregateError(
        [cause, ...cleanupFailures],
        "Companion model switch rollback failed",
      );
    }
    throw cause;
  }

  private async retireThreadPair(pair: CodexThreadPair): Promise<void> {
    await Promise.all([
      this.retireThread(pair.intentThreadId),
      this.retireThread(pair.executionThreadId),
    ]);
  }

  private async retireThread(threadId: string): Promise<void> {
    try {
      await this.dependencies.codex.closeThread(threadId);
    } catch (error) {
      try {
        await this.logger.error("codex_thread_retire_failed", {
          code: "thread_archive_failed",
        });
      } catch {
        // Thread retirement diagnostics cannot change the active authority.
      }
    }
  }

  private currentThreadPair(): CodexThreadPair | undefined {
    if (!this.intentThreadId || !this.executionThreadId) return undefined;
    return Object.freeze({
      intentThreadId: this.intentThreadId,
      executionThreadId: this.executionThreadId,
    });
  }

  private publishThreadPair(pair: CodexThreadPair, selection: ResolvedModelSelection): void {
    this.intentThreadId = pair.intentThreadId;
    this.executionThreadId = pair.executionThreadId;
    // Only fresh, empty threads can acknowledge a reset that occurred during an outage.
    this.memoryPublication = this.memoryReset;
    this.selectedModel = selection.modelId;
    this.selectedReasoningEffort = selection.reasoningEffort;
    this.lastModelIssue = undefined;
  }

  async start(preselectedModel?: string): Promise<void> {
    if (this.running || this.starting) throw new Error("CompanionService is already started");
    this.starting = true;
    this.ownerChangedDuringStartup = false;
    this.externallyManagedCodex = preselectedModel !== undefined;
    const generation = ++this.generation;
    try {
      this.unsubscribe = this.dependencies.minecraft.onEvent((event) => {
        if (this.starting) {
          this.startupEvents.push(event);
          return;
        }
        void this.handleEvent(event).catch((error: unknown) => {
          void this.logger.error("companion_event_failed", { code: errorName(error) });
        });
      });
      // A composed runtime might never be started (for example, a failed
      // login). Only the live runtime owns the shared desktop preview file.
      if (this.dependencies.publishHouse) {
        await this.houses.reset();
        if (generation !== this.generation) return;
      }
      await this.dependencies.memoryMigration?.migrateLegacyOnce();
      const persisted = await this.dependencies.state.load();
      if (generation !== this.generation) return;
      if (!this.persistentRuntimeStateInitialized) {
        this.dependencies.actionQueue.restoreTerminalHistory(persisted.queueHistory);
        this.pendingPersistedFarmObservations = persisted.farmObservations.map((value) => ({
          ...value,
        }));
        this.persistentRuntimeStateInitialized = true;
        this.restorePersistedFarmObservationsForCurrentWorld();
      }
      this.dependencies.confirmations.clear();
      this.dependencies.executor.stopAll();
      this.dependencies.actionRunner.start();
      this.dependencies.mode.resetModeFromProfile();
      this.dependencies.mode.completeTask();
      this.unfinishedTaskSummary = persisted.unfinishedTaskSummary;
      this.worldInvalidated = persisted.worldInvalidated;
      if (
        this.ownerPaused ||
        this.ownerChangedDuringStartup ||
        this.worldInvalidated ||
        this.unfinishedTaskSummary
      ) {
        this.dependencies.mode.pause();
      } else this.dependencies.mode.resume();

      if (preselectedModel === undefined) {
        await this.dependencies.codex.start();
        const available = await this.dependencies.codex.listModels();
        this.selectedModel = selectModel(available, this.dependencies.preferredModel);
      } else {
        this.selectedModel = preselectedModel;
      }
      const selection = Object.freeze({
        modelId: this.selectedModel,
        reasoningEffort: this.dependencies.reasoningEffort,
      });
      const pair = await this.startThreadPair(selection);
      if (generation !== this.generation) {
        await this.retireThreadPair(pair);
        await this.closeStaleCodex(generation);
        return;
      }
      this.publishThreadPair(pair, selection);
      this.consecutiveTransportFailures = 0;
      this.codexHealthy = this.unfinishedTaskSummary === null;
      this.codexUnhealthyReason = this.codexHealthy ? null : "recovery_required";
      this.running = true;
      this.unsubscribeBlockPreviews = observeBlockConfirmations(
        this.dependencies.confirmations,
        this.dependencies.taskController,
        this.dependencies.minecraft,
      );
      if (this.dependencies.memories instanceof ScopedMemoryStore) {
        this.unsubscribeMemory = this.dependencies.memories.onContextReset((change) => {
          if (change === "preference_added") this.memoryReset++;
          else this.resetDialogue();
          this.interruptActive();
          // An edited or erased record may still appear in a task goal or a
          // pending question. Retire that model context along with its lease.
          // An explicit owner preference has its own guarded handoff instead.
          if (change === "invalidate") {
            this.dependencies.taskController.stop("model_changed");
            this.clearSuspendedTaskGoals("memory context invalidated");
            if (this.unfinishedTaskSummary !== null) {
              this.unfinishedTaskSummary = null;
              this.dependencies.mode.completeTask();
              void this.persist().catch((error: unknown) =>
                this.logger.error("memory_reset_state_save_failed", { code: errorName(error) }),
              );
            }
          }
        });
      }
      this.scheduleFarmObservationTick();
      void this.refreshOwnerPresence();
      this.scheduleConfirmationExpiry();
      this.unsubscribeActionResult = this.dependencies.executor.onResult((result) => {
        this.legacyReviewEpoch = {};
        if (!this.running || result.status !== "failed") return;
        try {
          this.dependencies.autonomy.notifyActionFailed();
        } catch {
          // Scheduler observation must never affect the action result.
        }
        const containFailure = () => {
          // A live execution turn receives the failed tool result and can recover safely.
          // Fail closed only when no model turn is present to handle the action outcome.
          if (!this.running || this.activeExecutionTurn !== undefined) return;
          const active = this.dependencies.taskController.current();
          if (!active) return;
          // A local routine handles its own result, including the exact reason for stopping.
          if (this.scout && sameTaskLease(this.scout.lease, active.lease)) return;
          const error = new Error();
          error.name = "MinecraftToolError";
          void this.failTaskOnly(this.generation, error).catch((failure: unknown) =>
            this.logger.error("task_failure_containment_failed", {
              code: errorName(failure),
            }),
          );
        };
        // The queued confirmation handler owns settlement and the next observation.
        if (this.queuedConfirmations.size > 0) return;
        const queuedActionIsRunning = this.dependencies.actionQueue
          .snapshot()
          .items.some((item) => item.status === "running");
        if (!queuedActionIsRunning) {
          containFailure();
          return;
        }
        // Let QueuedActionRunner publish its failure event before treating an action failure as
        // task-terminal. A queued failure owns the next observation-and-replan turn.
        void Promise.resolve()
          .then(() => undefined)
          .then(() => undefined)
          .then(() => {
            if (this.pendingExecutionReplans > 0) return;
            containFailure();
          });
      });
      this.dependencies.autonomy.start();
      while (this.startupEvents.length > 0) {
        const event = this.startupEvents.shift();
        if (event) await this.handleEvent(event);
      }
      // This transition must remain synchronous with the empty check above.
      this.starting = false;
    } catch (error) {
      this.running = false;
      this.unsubscribeBlockPreviews?.();
      this.unsubscribeBlockPreviews = undefined;
      this.intentThreadId = undefined;
      this.executionThreadId = undefined;
      this.startupEvents.splice(0);
      this.dependencies.autonomy.stop();
      this.unsubscribeActionResult?.();
      this.unsubscribeActionResult = undefined;
      this.unsubscribe?.();
      this.unsubscribe = undefined;
      if (!this.externallyManagedCodex) {
        await this.dependencies.codex.stop().catch(() => undefined);
      }
      throw error;
    } finally {
      this.starting = false;
      this.ownerChangedDuringStartup = false;
    }
  }

  switchModel(
    selection: ResolvedModelSelection,
    commitPreference: () => Promise<void>,
  ): Promise<void> {
    const queued = this.modelSwitchTail.then(() =>
      this.performModelSwitch(selection, commitPreference),
    );
    this.modelSwitchTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  actionCapabilityLost(): void {
    if (!this.running || this.codexUnhealthyReason === "action_unavailable") return;
    const failedTask = this.dependencies.taskController.current();
    if (failedTask) this.locallyContainedTaskLeaseKey = taskLeaseKey(failedTask.lease);
    this.codexHealthy = false;
    this.codexUnhealthyReason = "action_unavailable";
    this.dependencies.survival?.revoke("failed");
    this.dependencies.taskController.stop("failed");
    this.dependencies.confirmations.clear();
    this.dependencies.executor.stopAll();
    this.dependencies.budget.end();
    this.dependencies.mode.pause();
    this.dependencies.autonomy.stop();
    this.invalidateCurrentTurn();
    this.intentThreadId = undefined;
    this.executionThreadId = undefined;
    this.unfinishedTaskSummary = null;
    void this.persist().catch((error: unknown) =>
      this.logger.error("action_authority_state_save_failed", { code: errorName(error) }),
    );
  }

  private async performModelSwitch(
    selection: ResolvedModelSelection,
    commitPreference: () => Promise<void>,
  ): Promise<void> {
    if (!this.running) throw new Error("CompanionService is not running");
    const switchingFromUnavailableModel =
      !this.codexHealthy && this.codexUnhealthyReason === "model_unavailable";
    if (!this.codexHealthy && !switchingFromUnavailableModel) {
      if (this.codexUnhealthyReason === "action_unavailable") {
        throw new Error("Companion action capability is unavailable");
      }
      throw new Error("Companion model authority is unavailable");
    }
    const previousPair = this.currentThreadPair();
    if (
      (!previousPair && !switchingFromUnavailableModel) ||
      !this.selectedModel ||
      !this.selectedReasoningEffort
    ) {
      throw new Error("Companion model authority is unavailable");
    }

    this.dependencies.taskController.stop("model_changed");
    this.invalidateCurrentTurn();
    this.dependencies.budget.end();
    const generation = this.generation;
    const stagedPair = await this.startThreadPair(selection);
    if (!this.modelSwitchAuthorityIsCurrent(generation, switchingFromUnavailableModel)) {
      await this.rollbackStagedThreadPair(
        stagedPair,
        new Error("Companion model authority changed during switch"),
      );
    }
    try {
      await commitPreference();
    } catch (error) {
      await this.rollbackStagedThreadPair(stagedPair, error);
    }
    if (!this.modelSwitchAuthorityIsCurrent(generation, switchingFromUnavailableModel)) {
      await this.rollbackStagedThreadPair(
        stagedPair,
        new Error("Companion model authority changed during switch"),
      );
    }

    this.publishThreadPair(stagedPair, selection);
    this.codexHealthy = true;
    this.codexUnhealthyReason = null;
    if (previousPair) await this.retireThreadPair(previousPair);
  }

  private modelSwitchAuthorityIsCurrent(
    generation: number,
    switchingFromUnavailableModel: boolean,
  ): boolean {
    if (!this.isCurrent(generation)) return false;
    if (switchingFromUnavailableModel) {
      return !this.codexHealthy && this.codexUnhealthyReason === "model_unavailable";
    }
    return this.codexHealthy && this.codexUnhealthyReason === null;
  }

  async stop(): Promise<void> {
    if (!this.running && !this.starting) return;
    this.clearSuspendedTaskGoals("process exit");
    this.dependencies.survival?.revoke("process_exit");
    this.stopGaze();
    this.cancelScout("process_exit");
    // Revoke this draft immediately. The serialized reset also drains earlier
    // preview writes before another runtime can take over the data directory.
    const clearingPreview = this.houses.reset();
    this.loggingConsent.cancel();
    this.unsubscribeBlockPreviews?.();
    this.unsubscribeBlockPreviews = undefined;
    this.running = false;
    this.nextQuote = undefined;
    this.lastWalk = undefined;
    this.recentDialogue.clear();
    this.unsubscribeMemory?.();
    this.unsubscribeMemory = undefined;
    this.modelPauseCurrent = undefined;
    this.lookupController?.abort();
    this.recallController?.abort();
    this.clearQuotaRecovery();
    this.generation += 1;
    this.clearConfirmationExpiry();
    this.clearFarmObservationTick();
    this.dependencies.autonomy.stop();
    this.unsubscribeActionResult?.();
    this.unsubscribeActionResult = undefined;
    this.clearMergedMessages();
    this.startupEvents.splice(0);
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.dependencies.taskController.stop("process_exit");
    this.dependencies.executor.stopAll();
    this.dependencies.confirmations.clear();
    const hasActiveRecoveryTurn =
      this.recoveryFlight !== undefined &&
      (this.activeIntentTurns.size > 0 || this.activeExecutionTurn !== undefined);
    this.interruptActive();
    this.activeExecutionTurn = undefined;
    this.intentThreadId = undefined;
    this.executionThreadId = undefined;
    const intentTail = this.intentTurnTail;
    const executionTail = this.executionTurnTail;
    const recovery = this.recoveryFlight;
    const confirmation = this.confirmationTail.catch(() => undefined);
    const stoppingCodex = this.externallyManagedCodex
      ? Promise.resolve()
      : this.dependencies.codex
          .stop()
          .catch((error: unknown) =>
            this.logger.error("codex_stop_failed", { code: errorName(error) }),
          );
    const pendingWork =
      this.externallyManagedCodex && recovery && !hasActiveRecoveryTurn
        ? [confirmation]
        : [
            intentTail.catch(() => undefined),
            executionTail.catch(() => undefined),
            recovery?.catch(() => undefined),
            confirmation,
          ];
    await Promise.all([...pendingWork, stoppingCodex, clearingPreview]);
    await this.statePersistenceTail.catch(() => undefined);
    await this.experiencePersistenceTail;
  }

  applyProfile(profile: CompanionProfile): void {
    const previousMode = this.dependencies.mode.getMode();
    const previousSettings = this.dependencies.mode.getModeSettings();
    this.dependencies.mode.applyProfile(profile);
    const nextMode = this.dependencies.mode.getMode();
    const nextSettings = this.dependencies.mode.getModeSettings();
    const modeAuthority = { friend: 0, balanced: 1, autonomous: 2 } as const;
    const restrictionsTightened =
      modeAuthority[nextMode] < modeAuthority[previousMode] ||
      (previousMode === "balanced" &&
        nextMode === "balanced" &&
        ((previousSettings.allowProactiveChat && !nextSettings.allowProactiveChat) ||
          (previousSettings.allowSuggestions && !nextSettings.allowSuggestions))) ||
      (previousMode === "autonomous" &&
        nextMode === "autonomous" &&
        previousSettings.allowLowRiskMicroActions &&
        !nextSettings.allowLowRiskMicroActions);
    const hasLiveAutonomousAuthority =
      this.autonomousRequestCount > 0 || this.dependencies.taskController.current() !== null;
    if (restrictionsTightened && hasLiveAutonomousAuthority) {
      try {
        this.dependencies.taskController.stop("owner_stop");
      } finally {
        this.dependencies.budget.end();
        try {
          this.dependencies.executor.stopAll();
        } finally {
          this.invalidateCurrentTurn();
          this.dependencies.mode.completeTask();
          this.unfinishedTaskSummary = null;
        }
      }
      void this.persist().catch((error: unknown) =>
        this.logger.error("profile_restriction_state_save_failed", { code: errorName(error) }),
      );
    }
    try {
      this.dependencies.autonomy.notifyModeChanged();
    } catch {
      // Profile authority has already been applied and cannot be weakened by observers.
    }
  }

  ownerIdentityChanged(_snapshot: OwnerIdentitySnapshot): void {
    this.resetDialogue();
    this.dependencies.taskController.stop("owner_changed");
    this.farmObservationScheduler.cancelWorld(this.worldGeneration);
    this.pendingPersistedFarmObservations = [];
    this.clearFarmObservationTick();
    this.unfinishedTaskSummary = null;
    this.dependencies.confirmations.clear();
    this.dependencies.executor.stopAll();
    if (this.starting && !this.running) this.invalidateStartupOwnerWork();
    else this.invalidateCurrentTurn();
    this.dependencies.mode.pause();
    void this.refreshOwnerPresence();
    void this.persist().catch((error: unknown) =>
      this.logger.error("owner_change_state_save_failed", { code: errorName(error) }),
    );
  }

  private async handleEvent(event: MinecraftEvent): Promise<void> {
    if (!this.running) return;
    // Mineflayer sends join and leave events for every player on the server.
    if (
      (event.kind === "owner_online" || event.kind === "owner_offline") &&
      event.username !== this.dependencies.ownerUsername()
    )
      return;
    if (event.kind === "hostile_nearby" || event.kind === "hostile_close") {
      // Observe only. canRetreat() can expire a grant, so never call it
      // to build a diagnostic. Record actual eligibility at the gate below.
      const { mode, paused } = this.dependencies.mode.snapshot();
      supportTrace(this.logger)("game_session", {
        kind: event.kind,
        mode,
        paused,
        taskActive: !!this.dependencies.taskController.current(),
        survivalAvailable: !!this.dependencies.survival,
      });
    } else if (
      [
        "connected",
        "disconnected",
        "world_changed",
        "owner_online",
        "owner_offline",
        "death",
      ].includes(event.kind)
    ) {
      supportTrace(this.logger)("game_session", { kind: event.kind });
    }
    const previousWorldGeneration = this.worldGeneration;
    if (
      event.kind === "connected" ||
      event.kind === "disconnected" ||
      event.kind === "world_changed"
    ) {
      // The initial connection has no prior game conversation to retire.
      if (event.kind !== "connected" || this.messageSequence || this.worldGeneration)
        this.resetDialogue();
      this.clearSuspendedTaskGoals("world generation changed");
      this.worldGeneration += 1;
    }
    if (event.kind === "chat") {
      const route = this.dependencies.chatRouter.route(event);
      if (route.kind === "ignore") return;
      if (route.kind === "command") {
        if (this.acceptQuotation(event.message, "game")) return;
        await this.handleCommand(route.command);
        return;
      }
      if (
        route.text !== event.message &&
        (this.loggingConsent.waiting ||
          requestsLogging(route.text) ||
          miningRequest(route.text) ||
          houseControl(route.text) ||
          journeyRequest(route.text) ||
          classifyLocalRequest(route.text) ||
          (this.dependencies.delivery &&
            interpretDelivery(route.text, this.currentDeliveryOffer()).kind !== "none") ||
          isAutonomyCommand(route.text) ||
          isHarvestWithdrawal(route.text))
      )
        return;
      this.onOwnerMessage(route.text);
      return;
    }
    if (event.kind === "owner_online" || event.kind === "owner_offline") {
      this.setOwnerPresence(event.kind === "owner_online" ? "online" : "offline");
      if (event.kind === "owner_online") return;
      this.houses.resetWorkshop();
      this.dependencies.taskController.stop("disconnect");
      this.invalidateCurrentTurn();
      this.dependencies.confirmations.clear();
      this.dependencies.executor.stopAll();
      this.dependencies.mode.pause();
      await this.persist();
      return;
    }
    if (event.kind === "hostile_nearby" || event.kind === "hostile_close") {
      // Nearby and close events may arrive for the same mob. Only the first
      // interruption of a live task should announce a stop.
      const active = this.scout;
      const interrupted =
        active &&
        !active.controller.signal.aborted &&
        this.dependencies.taskController.isLeaseLive(active.lease)
          ? active.routine
          : undefined;
      if (
        interrupted === "mining" &&
        active &&
        this.loggingConsent.noteFrozenThreat(active.controller.signal)
      ) {
        this.dependencies.autonomy.notifyThreat();
        return;
      }
      // Cave escort checks line of sight and the owner's position before
      // each leg. Do not hand control to a second, independent retreat while
      // the pair is linked. A pending construction prompt is never combat.
      if (
        interrupted === "journey" &&
        active?.journeyKind === "surface" &&
        !this.loggingConsent.waiting
      )
        return;
      this.stopGaze();
      this.cancelScout("failed");
      this.dependencies.autonomy.notifyThreat();
      if (
        (interrupted === "mining" || interrupted === "follow" || interrupted === "journey") &&
        this.canAdmitOwnerMessage()
      ) {
        const line =
          interrupted === "journey"
            ? "附近有怪物，已松手，等安全了再出发。"
            : interrupted === "mining"
              ? "附近有怪物，我已停止采矿。等安全后请重新叫我挖矿。"
              : "附近有怪物，我已停止跟随。等安全后请再叫我跟上。";
        await this.say(line);
      }
      return;
    }
    if (event.kind === "world_changed") {
      this.farmObservationScheduler.cancelWorld(previousWorldGeneration);
      this.pendingPersistedFarmObservations = [];
      this.scheduleFarmObservationTick();
      this.worldInvalidated = true;
      this.dependencies.taskController.stop("world_changed");
      this.invalidateCurrentTurn();
      this.dependencies.confirmations.clear();
      this.dependencies.executor.stopAll();
      this.dependencies.mode.stop();
      this.unfinishedTaskSummary = null;
      this.dependencies.autonomy.notifyModeChanged();
      await this.persist();
      return;
    }
    if (event.kind === "death" || event.kind === "disconnected") {
      if (event.kind === "death") this.houses.resetWorkshop();
      if (event.kind === "disconnected") {
        this.farmObservationScheduler.cancelWorld(previousWorldGeneration);
        this.clearFarmObservationTick();
      }
      this.dependencies.taskController.stop("disconnect");
      this.invalidateCurrentTurn();
      this.dependencies.confirmations.clear();
      this.dependencies.executor.stopAll();
      this.dependencies.mode.pause();
      await this.persist();
      return;
    }
    if (event.kind === "connected") {
      void this.refreshOwnerPresence();
      this.dependencies.confirmations.clear();
      this.dependencies.taskController.stop("disconnect");
      this.dependencies.executor.stopAll();
      this.dependencies.mode.resetModeFromProfile();
      this.dependencies.autonomy.notifyModeChanged();
      this.dependencies.mode.completeTask();
      if (
        this.ownerPaused ||
        !this.codexHealthy ||
        this.worldInvalidated ||
        this.unfinishedTaskSummary
      )
        this.dependencies.mode.pause();
      else this.dependencies.mode.resume();
      await this.persist();
    }
  }

  private repeatedStationaryWalk(task: ActiveTask, stamp: IntentStamp, feet: Vec3): boolean {
    const walk = this.simpleWalk;
    if (!walk || !sameTaskLease(task.lease, walk.lease)) return false;
    if (
      !stamp.completedBatch ||
      !sameTaskLease(stamp.completedBatch, task.lease) ||
      stamp.worldGeneration !== walk.world ||
      stamp.messageSequence !== walk.turn ||
      !walk.sessionCurrent() ||
      !walk.moves ||
      this.hasPendingOwnerDecision() ||
      this.dependencies.actionQueue.hasActiveTask(task.lease) ||
      this.dependencies.executor.isBusy()
    ) {
      this.simpleWalk = undefined;
      return false;
    }
    // Compare fresh feet before and after each single-step batch. A multi-leg
    // batch can establish a baseline but cannot count as a stationary retry.
    // Replanning can alternate between different nearby blocks that are
    // already in reach. Changing that target does not establish a footstep.
    const before = walk.previousFeet;
    const stationary =
      walk.moves === 1 &&
      Math.hypot(before.x - feet.x, before.y - feet.y, before.z - feet.z) < 0.01;
    walk.repeats = stationary ? walk.repeats + 1 : 0;
    walk.previousFeet = { ...feet };
    walk.moves = 0;
    return walk.repeats >= 2;
  }

  private observeNavigation(event: AttributedActionResult): void {
    if (
      !this.dependencies.minecraft.teleportToOwner ||
      !this.running ||
      this.worldInvalidated ||
      this.recallController ||
      this.recoveryFlight ||
      this.dependencies.mode.snapshot().paused ||
      this.mergeTimer !== undefined ||
      this.activeIntentTurns.size > 0 ||
      !event.taskLease ||
      (this.scout?.routine === "follow" && sameTaskLease(this.scout.lease, event.taskLease)) ||
      event.worldGeneration !== this.worldGeneration ||
      !this.dependencies.taskController.isLeaseLive(event.taskLease) ||
      (event.action.kind !== "move_to" && event.action.kind !== "follow_owner")
    )
      return;
    const key = taskLeaseKey(event.taskLease);
    this.pendingNavigationRecall = undefined;
    if (this.walkOnlyLease === key || !this.navigationFailures.observe(key, event.result)) return;
    // Let the runner (or the approval handler) record the real failure before
    // retiring the lease. Cancelling now would rewrite the final move as cancelled.
    const itemId =
      event.queueItemId ??
      (event.confirmationId === undefined
        ? undefined
        : this.queuedConfirmations.get(event.confirmationId));
    if (itemId !== undefined) {
      this.pendingNavigationRecall = itemId;
      return;
    }
    this.locallyContainedTaskLeaseKey = key;
    void this.recallOwner("blocked").catch((error: unknown) =>
      this.logger.error("navigation_recall_failed", { code: errorName(error) }),
    );
  }

  private modelPauseAllowsLocal(): boolean {
    return (
      this.running &&
      !this.ownerPaused &&
      !this.codexHealthy &&
      this.codexUnhealthyReason === "model_unavailable" &&
      !this.worldInvalidated &&
      !this.recoveryFlight &&
      !this.hasActiveTask() &&
      this.dependencies.mode.snapshot().paused &&
      this.modelPauseCurrent?.() === true
    );
  }

  private localStamp(): LocalStamp {
    return {
      generation: this.generation,
      worldGeneration: this.worldGeneration,
      ownerRevision: this.dependencies.ownerIdentity?.snapshot().revision ?? 0,
      owner: this.dependencies.ownerUsername(),
      sequence: this.messageSequence,
      degraded: !this.codexHealthy,
    };
  }

  private isLocalCurrent(stamp: LocalStamp): boolean {
    return stamp.sequence === this.messageSequence && this.isLocalSessionCurrent(stamp);
  }

  private isLocalSessionCurrent(stamp: LocalStamp): boolean {
    return (
      this.isCurrent(stamp.generation) &&
      !this.recoveryFlight &&
      !this.worldInvalidated &&
      stamp.worldGeneration === this.worldGeneration &&
      stamp.ownerRevision === (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) &&
      stamp.owner === this.dependencies.ownerUsername() &&
      (stamp.degraded
        ? this.modelPauseAllowsLocal()
        : this.codexHealthy && !this.dependencies.mode.snapshot().paused)
    );
  }

  private async waitForSafeHandoff(current: () => boolean): Promise<boolean> {
    try {
      await this.dependencies.executor.waitForIdle();
      return current();
    } catch (error) {
      if (!(error instanceof Error && error.message === "ACTION_CLEANUP_PENDING")) throw error;
      if (current()) await this.say("上一个动作还没确认停止，请稍后再试。这次请求不会自动重试。");
      return false;
    }
  }

  private gaze: { controller: AbortController; timer?: ReturnType<typeof setTimeout> } | undefined;

  private stopGaze(): void {
    const gaze = this.gaze;
    if (!gaze) return;
    this.gaze = undefined;
    if (gaze.timer !== undefined) clearTimeout(gaze.timer);
    gaze.controller.abort();
  }

  private async startGaze(mode: GazeMode, stamp: LocalStamp): Promise<void> {
    const { minecraft, executor } = this.dependencies;
    this.stopGaze();
    const answer = async (text: string) => {
      if (!this.isLocalCurrent(stamp)) return;
      await this.say(text);
      if (this.isLocalCurrent(stamp)) this.recentDialogue.append("companion", text, Date.now());
    };
    if (mode === "stop") return answer("好，我不再盯着你了。");
    if (
      !minecraft.faceOwner ||
      this.worldInvalidated ||
      !(await this.dependencies.compatibilityVerified?.())
    )
      return answer("现在没法确认游戏连接，我还不能转向你。");
    if (!(await this.waitForSafeHandoff(() => this.isLocalCurrent(stamp)))) return;
    const gaze: NonNullable<typeof this.gaze> = { controller: new AbortController() };
    this.gaze = gaze;
    const { signal } = gaze.controller;
    // Tracking owns no movement or inventory actions. Yield to tasks that need
    // the camera, and never carry a target across an owner or world change.
    const tick = async (first: boolean): Promise<void> => {
      if (signal.aborted) return;
      if (
        !this.isLocalSessionCurrent(stamp) ||
        this.recallController ||
        this.scout ||
        (this.hasActiveTask() && !this.autonomousRequestCount)
      ) {
        this.stopGaze();
        return;
      }
      const schedule = () => {
        gaze.timer = setTimeout(() => {
          void tick(false).catch(() => {
            if (!signal.aborted) this.stopGaze();
          });
        }, 50);
        gaze.timer.unref?.();
      };
      if (executor.isBusy() || this.hasActiveTask() || this.activeExecutionTurn) {
        if (!first) return schedule();
        this.stopGaze();
        return answer("我还在做别的动作，暂时没法转头。");
      }
      const result = await minecraft.faceOwner!(stamp.owner, signal).catch(
        () => "unconfirmed" as const,
      );
      if (signal.aborted) return;
      if (result !== "aligned" || mode === "once") this.stopGaze();
      else schedule();
      if (!first) return;
      if (result === "missing") return answer("现在看不到你，等你走近一点再叫我看你吧。");
      if (result === "overlap") return answer("我们离得太近了，稍微分开一点我才能看向你。");
      if (result !== "aligned") return answer("刚才没能转向你，请稍后再试。");
      await answer(mode === "once" ? "我看向你了。" : "嗯，我看着你呢。");
    };
    await tick(true);
  }

  private enqueueLocal(request: LocalRequest, stamp: LocalStamp): void {
    this.interruptIntentTurns();
    this.turnWorkCount++;
    this.localTail = this.localTail
      .then(async () => {
        if (!this.isLocalCurrent(stamp)) return;
        this.mood.record("owner_message");
        if (request.kind === "recall") {
          await this.recallOwner("owner", stamp.degraded);
          return;
        }
        const task = this.dependencies.taskController.current();
        const attempt = this.speechAttempt;
        if (
          task &&
          attempt?.scope &&
          attempt.taskLease &&
          sameTaskLease(task.lease, attempt.taskLease)
        ) {
          this.interruptExecutionTurn();
          this.dependencies.taskController.stop("owner_stop");
          this.dependencies.budget.end();
        } else if (!task && this.autonomousRequestCount && this.activeExecutionTurn) {
          this.interruptExecutionTurn();
        }
        if (request.kind === "gaze") {
          await this.startGaze(request.mode, stamp);
          return;
        }
        if (this.hasActiveTask() || this.activeExecutionTurn || this.isWaitingForOwner()) {
          await this.say("我还在处理当前任务，稍后再查。");
          return;
        }
        if (await this.waitForSafeHandoff(() => this.isLocalCurrent(stamp)))
          await this.runLocalSearch(request.query, stamp);
      })
      .catch((error: unknown) =>
        this.logger.error("local_owner_request_failed", { code: errorName(error) }),
      )
      .finally(() => {
        this.turnWorkCount--;
      });
  }

  private async recallOwner(trigger: "owner" | "blocked", degraded = false): Promise<void> {
    const { minecraft, mode, taskController, executor, actionRunner } = this.dependencies;
    if (!minecraft.teleportToOwner || !this.running || this.recallController) return;
    const permitted = () =>
      degraded ? this.modelPauseAllowsLocal() : this.codexHealthy && !mode.snapshot().paused;
    if (this.recoveryFlight || this.worldInvalidated || !permitted()) {
      if (trigger === "owner") await this.say("当前会话已暂停或世界已切换，请先恢复后再叫我过来。");
      return;
    }
    const username = this.dependencies.ownerUsername();
    const ownerRevision = this.dependencies.ownerIdentity?.snapshot().revision;
    const world = this.worldGeneration;
    const sequence = this.messageSequence;
    const blocked = trigger === "blocked";
    const prefix = blocked ? "连续两次寻路受阻，我已停止原任务。" : "";
    // Retire the lease before stopAll calls its generic owner-stop callback.
    if (!degraded) {
      this.invalidateCurrentTurn();
      if (blocked) taskController.stop("failed");
      this.revokeCurrentTask("owner_stop");
    } else {
      this.dependencies.confirmations.clear();
    }
    this.clearSuspendedTaskGoals("owner recall");
    this.unfinishedTaskSummary = null;
    const generation = this.generation;
    const controller = new AbortController();
    this.recallController = controller;
    const current = () =>
      !controller.signal.aborted &&
      this.isCurrent(generation) &&
      !this.worldInvalidated &&
      permitted() &&
      !this.recoveryFlight &&
      this.worldGeneration === world &&
      this.messageSequence === sequence &&
      this.dependencies.ownerIdentity?.snapshot().revision === ownerRevision &&
      this.dependencies.ownerUsername() === username &&
      !taskController.current();
    try {
      let message: string;
      try {
        await Promise.all([this.persist(), actionRunner.waitForIdle(), executor.waitForIdle()]);
        if (!current()) return;
        if (
          !(await this.dependencies.compatibilityVerified?.()) ||
          (degraded && !(await minecraft.isOwnerOnline(username))) ||
          (blocked && !(await this.dependencies.safetyPresetAllows?.()))
        ) {
          message = "当前存档或安全设置不允许这次传送。";
        } else if (Date.now() < this.nextRecallAt) {
          message = "刚刚尝试过传送，请稍等几秒再叫我。";
        } else {
          if (!current() || executor.isBusy()) return;
          this.nextRecallAt = Date.now() + 4000;
          await minecraft.teleportToOwner(username, controller.signal);
          message = "我已经到你身边了。";
        }
      } catch (error) {
        message = recallFailureMessage(error);
      }
      if (current()) {
        const reply = prefix + message;
        const epoch = this.memoryReset;
        await this.say(reply);
        if (current() && epoch === this.memoryReset)
          this.recentDialogue.append("companion", reply, Date.now());
      }
    } finally {
      if (this.recallController === controller) this.recallController = undefined;
    }
  }

  private cancelScout(reason: TaskStopReason): void {
    const scout = this.scout;
    if (!scout) return;
    scout.controller.abort();
    if (this.dependencies.taskController.isLeaseLive(scout.lease))
      this.dependencies.taskController.stop(reason);
    this.dependencies.executor.stopAll({ preserveTask: true });
  }

  private async confirmViewStop(stamp: LocalStamp, source: "desktop" | "game") {
    const { minecraft, executor } = this.dependencies;
    const current = () => this.isLocalCurrent(stamp) && !this.hasActiveTask() && !this.gaze;
    let stopped = false;
    try {
      await executor.waitForIdle();
      if (!current()) return;
      stopped = (await minecraft.awaitViewStop?.()) === true;
    } catch {
      // Never report a completed stop if the old adapter cannot verify it.
    }
    if (!current()) return;
    const reply = stopped ? "好，我不再转动。" : "已取消原地转身，暂时没能确认视角已经停稳。";
    if (source === "desktop") this.transcript.append("companion", reply);
    else if ((await minecraft.isOwnerOnline(stamp.owner)) && current()) await this.say(reply);
  }

  private needsOwnerDecisionFirst(text: string, source: "desktop" | "game"): boolean {
    if (!this.hasPendingOwnerDecision()) return false;
    const kind = parseSurvivalCommand(text, source)?.kind;
    return kind !== "off" && kind !== "status" && kind !== "review";
  }

  private activeDrop: DeliveryProgress | undefined;
  private lastPickup:
    | {
        stamp: LocalStamp;
        world: () => boolean;
        expiresAt: number;
        reply: string;
      }
    | undefined;
  private deliveryOffer?:
    | {
        offer: DeliveryOffer;
        stamp: LocalStamp;
        expiresAt: number;
        world: () => boolean;
        question: string;
      }
    | undefined;
  private currentDeliveryOffer(): DeliveryOffer | null {
    const pending = this.deliveryOffer;
    if (
      !pending ||
      !this.isLocalCurrent(pending.stamp) ||
      !pending.world() ||
      Date.now() >= pending.expiresAt
    )
      return null;
    const last = this.transcript.snapshot().at(-1);
    return last?.role === "companion" && last.text === pending.question ? pending.offer : null;
  }

  private rememberPickup(stamp: LocalStamp, world: () => boolean, itemName: string, count: number) {
    this.lastPickup = {
      stamp,
      world,
      expiresAt: Date.now() + 15 * 60_000,
      reply:
        "刚才我确认你捡到了 " +
        count +
        " " +
        deliveryUnit(itemName) +
        labelForDelivery(itemName) +
        "。",
    };
  }

  private async fishForOwner(ctx: ScoutContext, recipient: "owner" | "bag" = "bag") {
    if (recipient === "bag") return runOwnerFishing(ctx);
    const stamp = this.localStamp();
    const world = this.dependencies.captureLocalWorld?.();
    const result = await runOwnerFishing(
      {
        ...ctx,
        delivery: this.dependencies.delivery,
        onHandoff: () => {
          // A failed cast without a transfer does not erase the last real pickup.
          this.lastPickup = undefined;
        },
      },
      recipient,
    );
    if (
      "pickup" in result &&
      result.pickup &&
      ctx.isCurrent() &&
      this.isLocalCurrent(stamp) &&
      world?.()
    ) {
      this.rememberPickup(stamp, world, result.pickup.itemName, result.pickup.count);
    }
    return result;
  }

  private async routeDelivery(
    decision: DeliveryDecision,
    stamp: LocalStamp,
    world: (() => boolean) | undefined,
  ) {
    const { delivery, minecraft, taskController, budget, executor, safetyContextProvider } =
      this.dependencies;
    if (!delivery || stamp.degraded || !this.isLocalCurrent(stamp)) return;
    const current = () => this.isLocalCurrent(stamp) && world?.() === true;
    const respond = async (reply: string, offer?: DeliveryOffer) => {
      if (!this.isLocalCurrent(stamp)) return;
      await this.say(reply);
      if (!this.isLocalCurrent(stamp)) return;
      this.recentDialogue.append("companion", reply, Date.now());
      if (offer && world && current())
        this.deliveryOffer = {
          offer,
          stamp,
          expiresAt: Date.now() + 60_000,
          world,
          question: reply,
        };
    };
    if (decision.kind === "unsupported")
      return respond(
        "暂不支持把物品存入" +
          decision.container +
          "，我没有打开或改动它。可以指定普通箱子、木桶或普通熔炉。",
      );
    if (decision.kind === "receipt") {
      const pickup = this.lastPickup;
      if (
        pickup &&
        current() &&
        pickup.world() &&
        delivery.scope() &&
        pickup.stamp.owner === stamp.owner &&
        pickup.stamp.ownerRevision === stamp.ownerRevision &&
        pickup.stamp.generation === stamp.generation &&
        pickup.stamp.worldGeneration === stamp.worldGeneration &&
        Date.now() < pickup.expiresAt
      )
        return respond(pickup.reply);
      this.lastPickup = undefined;
      return respond("我这里没有能核实的近期拾取记录，不能确定你捡到了什么。");
    }
    if (decision.kind === "cancel") return respond(deliveryCancelled);
    if (
      !current() ||
      !(await this.dependencies.compatibilityVerified?.()) ||
      !(await this.dependencies.safetyPresetAllows?.()) ||
      !delivery.scope() ||
      !(await minecraft.isOwnerOnline(stamp.owner)) ||
      !current()
    ) {
      return respond("暂时不能交付，请核对主人在线状态、当前存档、兼容性和标准权限。");
    }
    if (
      this.hasPendingOwnerDecision() ||
      this.hasActiveTask() ||
      this.activeExecutionTurn ||
      this.scout
    )
      return respond("还有未完成的任务或确认，请处理完再交付。");
    if (!(await this.waitForSafeHandoff(current))) return;
    if (decision.kind === "locate") {
      const { locate, label, missing } = containerTarget(minecraft, decision.destination);
      if (!locate || budget.snapshot().active || executor.isBusy())
        return respond("现在无法核对容器位置。");
      const limits = {
        ...effectiveTaskLimits(this.dependencies.requestedTaskLimits),
        maxBlockChanges: 0,
        maxHorizontalTravel: 0,
        maxDangerousOperations: 0,
      };
      const task = taskController.start(
        {
          goal: "寻找" + label,
          expectedActions: ["find_block"],
          limits,
          stopCondition: "只查看一次位置，不走动或打开容器。",
        },
        limits,
      );
      const token = budget.begin(task.lease, { allowedActions: ["find_block"] });
      let ok = false;
      let reply = "这次没能核实位置。";
      try {
        if (current() && budget.consume("find_block", token).ok) {
          const p = locate();
          if (!p) {
            reply = missing;
            ok = true;
          } else if ([p.x, p.y, p.z].every(Number.isSafeInteger)) {
            reply = label + "在（" + [p.x, p.y, p.z].join(", ") + "）。";
            ok = true;
          }
        }
      } catch {
        // A world may unload before its containers can be enumerated.
      } finally {
        if (budget.checkLease(token).ok) budget.end();
        if (taskController.isLeaseLive(task.lease))
          taskController.stop(ok ? "completed" : "failed");
      }
      if (current()) await respond(reply);
      return;
    }
    const stock = (await minecraft.snapshot(stamp.owner)).inventorySummary;
    if (!current()) return;
    const propose = (offer: DeliveryOffer) =>
      respond(
        "要我把 " +
          offer.count +
          " " +
          deliveryUnit(offer.itemName!) +
          labelForDelivery(offer.itemName!) +
          (offer.destination === "owner"
            ? "丢给你吗？"
            : "存入" + containerLabel(offer.destination) + "吗？"),
        offer,
      );
    if (decision.kind === "amend") {
      const { progress, total } = decision;
      if (progress.attempted !== progress.dropped)
        return respond("已停止，刚才有没有丢出去还没核实。我不会再丢。");
      if (progress.dropped >= total)
        return respond(
          "已经丢出 " +
            progress.dropped +
            " " +
            deliveryUnit(progress.itemName) +
            "，不能收回，我不再丢了。",
        );
      if (progress.dropped !== progress.received)
        return respond("已停止，刚才的物品还没确认由你捡到。");
      return propose({
        destination: "owner",
        itemName: progress.itemName,
        count: total - progress.dropped,
      });
    }
    if (decision.kind === "meal") {
      const meal = proposeMeal(stock, decision.choice);
      if (!meal?.itemName)
        return respond(
          decision.choice === "鱼"
            ? "背包里没有现成的熟鱼。想让我去钓的话，可以说“帮我钓鱼”。"
            : "背包里没找到合适的现成食物。你可以让我去找吃的。",
        );
      if (decision.choice) return propose(meal);
      const label = labelForDelivery(meal.itemName);
      const unit = deliveryUnit(meal.itemName);
      return respond(
        decision.delegated
          ? "那就选" + label + "，可以直接吃。先丢给你 1 " + unit + "，好吗？"
          : "饿了呀，我包里有" + label + "。要我丢给你 1 " + unit + "吗？",
        meal,
      );
    }
    const request = resolveDelivery(decision, stock);
    if (request.kind === "clarify")
      return respond(request.reply, {
        destination: request.destination,
        ...(request.itemName ? { itemName: request.itemName } : {}),
      });
    if (request.kind !== "request") return;
    const { destination, itemName, count } = request;
    if (request.confirm) return propose({ destination, itemName, count });
    if (
      this.hasPendingOwnerDecision() ||
      this.hasActiveTask() ||
      executor.isBusy() ||
      this.activeExecutionTurn ||
      this.scout
    )
      return respond("当前还有任务，请稍后再试。");
    // Never answer from an older receipt if the next handoff fails or is interrupted.
    if (destination === "owner") this.lastPickup = undefined;
    const disclosure = deliveryDisclosure(request, this.dependencies.requestedTaskLimits);
    const task = taskController.start(disclosure, disclosure.limits);
    this.walkOnlyLease = taskLeaseKey(task.lease);
    const controller = new AbortController();
    this.scout = { controller, lease: task.lease };
    const live = () =>
      current() &&
      !this.hasPendingOwnerDecision() &&
      !controller.signal.aborted &&
      taskController.isLeaseLive(task.lease);
    const progress: DeliveryProgress = { itemName, attempted: 0, dropped: 0, received: 0 };
    if (destination === "owner") this.activeDrop = progress;
    let result: Awaited<ReturnType<typeof runDelivery>> | undefined;
    let publish = false;
    try {
      const visible = stock
        .filter((item) => item.name.replace(/^minecraft:/u, "") === itemName)
        .reduce((n, item) => n + item.count, 0);
      if (visible >= count)
        await respond(
          "我先核对 " +
            count +
            " " +
            deliveryUnit(itemName) +
            labelForDelivery(itemName) +
            (destination === "owner"
              ? "，再当面丢给你。"
              : "，再去找" + containerLabel(destination) + "。"),
        );
      if (!live()) return;
      result = await runDelivery(
        request,
        {
          minecraft,
          executor,
          taskController,
          budget,
          safetyContextProvider,
          taskLease: task.lease,
          worldGeneration: stamp.worldGeneration,
          ownerUsername: stamp.owner,
          signal: controller.signal,
          isCurrent: live,
        },
        delivery,
        progress,
      );
      publish = live();
    } finally {
      if (this.activeDrop === progress) this.activeDrop = undefined;
      if (this.scout?.controller === controller) this.scout = undefined;
      if (taskController.isLeaseLive(task.lease))
        taskController.stop(publish && result?.completed ? "completed" : "failed");
    }
    if (publish && current()) {
      if (world && destination === "owner" && result.completed && progress.received === count) {
        this.rememberPickup(stamp, world, itemName, count);
      }
      await respond(result.reply);
    }
  }

  private async routeAutonomyCommand(
    text: string,
    source: "desktop" | "game",
    stamp: LocalStamp,
  ): Promise<void> {
    if (stamp.degraded || !this.isLocalCurrent(stamp)) return;
    const respond = async (reply: string) => {
      if (!this.isLocalCurrent(stamp)) return;
      if (source === "desktop") this.transcript.append("companion", reply);
      else await this.say(reply);
    };
    if (this.needsOwnerDecisionFirst(text, source)) {
      await respond("还有待确认的事项，请处理后重新发令。");
      return;
    }
    if (/^!survival\b/iu.test(text)) {
      const controller = this.dependencies.survival;
      const reply = controller
        ? await controller.command(
            text,
            source,
            () => this.isLocalCurrent(stamp) && !this.needsOwnerDecisionFirst(text, source),
          )
        : "自主生存未启用。";
      await respond(reply);
      return;
    }
    const request = parseScout(text);
    const {
      minecraft,
      executor,
      taskController,
      budget,
      safetyContextProvider,
      resourceLandmarks,
    } = this.dependencies;
    const worldCurrent = this.dependencies.captureLocalWorld?.();
    const current = () => this.isLocalCurrent(stamp) && worldCurrent?.() === true;
    if (
      !request ||
      !this.dependencies.explorationEnabled ||
      !current() ||
      !(await this.dependencies.compatibilityVerified?.()) ||
      !(await this.dependencies.safetyPresetAllows?.()) ||
      !(await minecraft.isOwnerOnline(stamp.owner)) ||
      !current()
    ) {
      await respond("这次步行探索未启动，请核对探索开关、当前存档、权限和半径。");
      return;
    }
    if (
      this.hasActiveTask() ||
      executor.isBusy() ||
      this.hasPendingOwnerDecision() ||
      this.activeExecutionTurn ||
      this.scout
    ) {
      await respond("当前还有任务，请稍后再开始探索。");
      return;
    }
    const disclosure = scoutDisclosure(this.dependencies.requestedTaskLimits);
    const task = taskController.start(disclosure, disclosure.limits);
    this.walkOnlyLease = taskLeaseKey(task.lease);
    const controller = new AbortController();
    this.scout = { controller, lease: task.lease };
    const live = () =>
      current() &&
      !this.hasPendingOwnerDecision() &&
      !controller.signal.aborted &&
      taskController.isLeaseLive(task.lease);
    let result: Awaited<ReturnType<typeof runExploration>> | undefined;
    let publish = false;
    try {
      result = await runExploration(request, {
        minecraft,
        executor,
        budget,
        taskController,
        taskLease: task.lease,
        worldGeneration: stamp.worldGeneration,
        ownerUsername: stamp.owner,
        safetyContextProvider,
        signal: controller.signal,
        isCurrent: live,
        resourceLandmarks,
      });
      publish = live();
    } catch {
      publish = live();
    } finally {
      if (this.scout?.controller === controller) this.scout = undefined;
      if (taskController.isLeaseLive(task.lease))
        taskController.stop(publish && result?.completed ? "completed" : "failed");
    }
    if (publish && current()) await respond(result?.reply ?? "无法核实路线，已停止探索。");
  }

  private withdrawHarvest(): void {
    const task = this.dependencies.taskController.current();
    const merged = this.mergedMessages.join("\n");
    const last = this.latestOwnerIntent;
    const current = last?.sequence === this.messageSequence ? last : undefined;

    // A model request may still be queued, before there is a cancellable turn.
    // Its preceding task was already suspended on receipt. Do not leave it in limbo.
    const unclassified = !!merged && !classifyLocalRequest(merged) && !isAutonomyCommand(merged);
    const cancel =
      task?.disclosure.expectedActions.some(isHarvestAction) || unclassified || current?.pending;
    if (unclassified) this.clearMergedMessages();
    if (current && (!task || cancel)) {
      this.messageSequence++;
      this.interruptIntentTurns();
    }
    if (
      this.suspendedTaskGoals.some((goal) => goal.disclosure.expectedActions.some(isHarvestAction))
    )
      this.clearSuspendedTaskGoals("owner withdrew harvest");
    if (task && cancel) this.dependencies.taskController.stop("owner_stop");
  }

  // Reserve and consume at receipt, before command routing or the merge timer.
  // Neither utterance is model input, a pending answer or replayable consent.
  private nextQuote: { at: number; owner: string; revision: number } | undefined;

  private acceptQuotation(text: string, source: "game" | "desktop"): boolean {
    const pending = this.nextQuote;
    this.nextQuote = undefined;
    if (
      isQuoteSafetyControl(text) ||
      (this.scout?.routine &&
        (releaseHand.test(text.trim()) ||
          /^(?:停止挖矿|停止采矿|停止砍树|停止伐木|取消|停下|停止|别动|别挖了|别砍了)[。!！]*$/u.test(
            text.trim(),
          )))
    )
      return false;
    const now = Date.now();
    const quoted =
      pending &&
      now >= pending.at &&
      now - pending.at <= 15 * 60_000 &&
      pending.owner === this.dependencies.ownerUsername() &&
      pending.revision === (this.dependencies.ownerIdentity?.snapshot().revision ?? 0);
    if (!quoted) {
      if (!announcesNextQuote(text)) return false;
      this.nextQuote = {
        at: now,
        owner: this.dependencies.ownerUsername(),
        revision: this.dependencies.ownerIdentity?.snapshot().revision ?? 0,
      };
    }
    this.transcript.append("owner", text);
    const reply = quoted ? "收到，这句我只当作转述。" : "好，下一句我会当作转述。";
    if (source === "desktop") this.transcript.append("companion", reply);
    else if (this.canAdmitOwnerMessage()) void this.say(reply).catch(() => undefined);
    return true;
  }

  private async journeyOptions(): Promise<JourneyOptions> {
    try {
      return journeyOptionsSchema.parse(await this.dependencies.readJourneyOptions?.());
    } catch {
      return { travel: "high", mining: "ask", logging: "ask" };
    }
  }

  private searchProgressReply(message: string): string | undefined {
    const line = message.trim();
    const searchQuestion =
      /^(?:白百合[，, ]?)?你?(?:怎么)?(?:还没有?|有没有|已经|还在)?找[到着]?(?:(?:(?:深层)?(?:铁|铜|金|煤|钻石|红石|青金石|绿宝石|石英))?矿石?)?了?(?:没有?|吗|嘛|么|呢)[?？。!！]*$/u;
    const waiting = this.loggingConsent.waiting;
    const local = this.scout;
    const command = waiting && local?.routine === "house" ? houseControl(line) : undefined;
    if (
      command !== "show" &&
      command !== "approve" &&
      command !== "resume" &&
      !searchQuestion.test(line) &&
      !(
        waiting &&
        /^(?:进度如何|进度怎么样了?|现在怎么样了?|到哪一步了|怎么不动了|好了吗)[?？。]?$/u.test(
          line,
        )
      )
    )
      return;
    const { taskController } = this.dependencies;
    if (local && !local.controller.signal.aborted && taskController.isLeaseLive(local.lease)) {
      if (this.loggingConsent.waitingForOre)
        return "已经标记了这批矿石，正在等你确认。要挖请说“挖吧”，不挖就说“取消”。";
      if (this.loggingConsent.waitingForJourney === "invite") return "我在等你决定是否去看风景。";
      if (this.loggingConsent.waitingForWorkshop === "detour")
        return "我还在原地，正等你确认要不要过去捡回柱后那根原木。请在游戏里回复“同意绕行拾取”或“取消”。";
      if (this.loggingConsent.waitingForWorkshop === "bench")
        return "正在等工作台制作与回收许可。请看桌面的位置，回复“同意工作台”或“取消”。";
      if (this.loggingConsent.waitingForWorkshop === "shelter")
        return "正在等临时屋许可。请看桌面的位置，回复“同意临时屋”或“取消”。";
      if (this.loggingConsent.waitingForWorkshop)
        return (
          "正在等过夜掩体许可。请看桌面位置，回复“" +
          workshopPhrase[this.loggingConsent.waitingForWorkshop] +
          "”或“取消”。"
        );
      if (waiting && local.routine === "house")
        return "我还在为小屋备料，正在等你确认标记的方块。请按上一条提示确认或取消。";
      if (waiting) return "已经标记了目标，正在等你确认。";
      if (local.routine === "mining") return "找矿任务还在进行。每批都会核实矿种和周围是否安全。";
      if (taskController.current()?.disclosure.expectedActions.includes("search_resources"))
        return "探索任务还在进行，核实结果后我会告诉你。";
    }
    if (this.lookupController && !this.lookupController.signal.aborted)
      return "我还在查询附近的资源。";
    if (this.hasActiveTask() || this.mergedMessages.length || this.activeIntentTurns.size)
      return "我还在处理之前的请求，目前没有可以确认的搜索结果。";
    return "现在没有正在进行的搜索。要找矿可以说“找附近的铁矿”，要边走边挖可以说“只挖铁矿”。";
  }

  private onOwnerMessage(message: string, source: "desktop" | "game" = "game"): void {
    const previous = this.currentDeliveryOffer();
    this.deliveryOffer = undefined;
    if (this.acceptQuotation(message, source)) return;
    // A progress question neither answers the preview nor cancels its lease.
    const progress = this.searchProgressReply(message);
    if (progress && this.canAdmitOwnerMessage()) {
      this.transcript.append("owner", message);
      if (source === "desktop") this.transcript.append("companion", progress);
      else void this.say(progress).catch(() => undefined);
      return;
    }
    // Orientation-only interruptions must not cancel a live preview, stop
    // an owner task, or suspend its runner. Stop and priority controls keep
    // their normal paths. This guard never grants or schedules a turn.
    if (
      (this.scout ||
        this.gaze ||
        this.hasActiveTask() ||
        this.hasPendingOwnerDecision() ||
        this.loggingConsent.waiting ||
        this.activeExecutionTurn ||
        this.recallController ||
        this.lookupController) &&
      this.canAdmitOwnerMessage() &&
      !goalWithdrawal(message) &&
      !classifyLocalRequest(message) &&
      preserveBusyTurn(message)
    ) {
      this.transcript.append("owner", message);
      const reply =
        this.loggingConsent.waiting || this.hasPendingOwnerDecision()
          ? "还有待确认的操作，我先保留它，不额外转身。"
          : "我会保留正在执行的任务，暂时不额外转身。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    // Only direct, complete owner text can resolve a live local preview.
    // This path precedes the generic "logging in progress" acknowledgement.
    if (this.loggingConsent.waiting) {
      if (this.canAdmitOwnerMessage() && this.loggingConsent.answer(message, source)) {
        this.transcript.append("owner", message);
        return;
      }
      if (
        this.canAdmitOwnerMessage() &&
        this.loggingConsent.waitingForWorkshop === "detour" &&
        /^(?:同意拆掩体|同意绕行拾取|好[的呀]?|行|嗯|是[的]?|确认|同意|可以|对[的]?|ok(?:ay)?|yes)[。！!. ]*$/iu.test(
          message.trim(),
        )
      ) {
        this.transcript.append("owner", message);
        const reply =
          "我还没走。绕行只取柱后这 1 根原木，需要你在游戏里回复“同意绕行拾取”或“取消”。";
        if (source === "desktop") this.transcript.append("companion", reply);
        else void this.say(reply).catch(() => undefined);
        return;
      }
      if (
        this.canAdmitOwnerMessage() &&
        this.loggingConsent.waitingForWorkshop &&
        /^(?:好[的呀]?|行|嗯|是[的]?|确认|同意|可以|对[的]?|ok(?:ay)?|yes)[。！!. ]*$/iu.test(
          message.trim(),
        )
      ) {
        this.transcript.append("owner", message);
        const action = workshopPhrase[this.loggingConsent.waitingForWorkshop];
        const reply =
          "这一步需要单独确认，我还没动手。请看桌面位置，回复“" + action + "”或“取消”。";
        if (source === "desktop") this.transcript.append("companion", reply);
        else void this.say(reply).catch(() => undefined);
        return;
      }
      if (
        this.loggingConsent.waitingForOre &&
        this.canAdmitOwnerMessage() &&
        /^(?:那|那就|好[啊呀的]?[，, ]?)?(?:走吧|出发吧?|跟我走吧?|去吧|跟上|继续(?:找矿|找|跟着我)?[吧呀]?)[！!。]?$/u.test(
          message.trim(),
        )
      ) {
        this.transcript.append("owner", message);
        const reply = "我还没收到这批矿石的开采确认。要挖标记的矿请说“挖吧”，不挖就说“取消”。";
        supportTrace(this.logger, this.dependencies.taskController.current()?.lease.startedAt)(
          "ore_preview",
          { status: "reminder" },
        );
        if (source === "desktop") this.transcript.append("companion", reply);
        else void this.say(reply).catch(() => undefined);
        return;
      }
      this.loggingConsent.cancel();
    }
    if (
      this.gaze &&
      /^(?:停下|停止|停一下|停|算了|取消)(?:吧)?[。！!]?$/u.test(message.trim()) &&
      !this.hasActiveTask()
    ) {
      this.stopGaze();
      this.transcript.append("owner", message);
      void this.say("好，我不再盯着你了。").catch(() => undefined);
      return;
    }
    // Progress checks keep the existing task, cancellation signal and limits.
    const localTask = this.scout;
    const follow = ownerFollowCommand(message);
    if (
      mineAssent.test(message.trim()) &&
      !localTask &&
      !this.hasActiveTask() &&
      !this.hasPendingOwnerDecision() &&
      !this.mergedMessages.length &&
      this.canAdmitOwnerMessage()
    ) {
      this.transcript.append("owner", message);
      const reply = "现在没有待确认的矿石标记。先说“帮我挖矿”或指定矿种，等我标好再确认。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    if (
      follow === "stop" &&
      localTask?.routine !== "follow" &&
      !this.hasActiveTask() &&
      !this.hasPendingOwnerDecision()
    ) {
      this.transcript.append("owner", message);
      void this.say("我现在没有在跟随。").catch(() => undefined);
      return;
    }
    if (
      localTask?.routine &&
      !localTask.controller.signal.aborted &&
      this.dependencies.taskController.isLeaseLive(localTask.lease) &&
      (/^(?:停下|停下来|停止|停(?:[，, ]?停)*|算了|取消|停一下|别动|原地待命)(?:吧|呀)?[。!！]*$/u.test(
        message.trim(),
      ) ||
        (localTask.routine === "journey" && releaseHand.test(message.trim())) ||
        ((localTask.routine === "follow" || localTask.routine === "mining") && follow === "stop") ||
        (localTask.routine === "mining" &&
          /^(?:先)?(?:别挖|不要挖|不挖|停止挖矿|停止采矿|别挖矿|取消挖矿)了?[。!！]?$/u.test(
            message.trim(),
          )) ||
        ((localTask.routine === "logging" ||
          (localTask.routine === "house" &&
            this.dependencies.taskController
              .current()
              ?.disclosure.expectedActions.includes("dig_block"))) &&
          /^(?:别砍了|不要砍了|停止砍树|停止伐木|不砍了|先别砍了)(?:吧|呀)?[。!！]?$/u.test(
            message.trim(),
          )) ||
        (localTask.routine === "house" &&
          ["停止建造", "暂停建造", "取消建房", "停工"].includes(message.trim())) ||
        (localTask.routine === "fish" &&
          /^(?:别钓了|不要钓了|停止钓鱼)(?:吧|呀)?[。!！]?$/u.test(message.trim())) ||
        (localTask.routine === "plant" &&
          /^(?:别种了|不要种了|停止种植)(?:吧|呀)?[。!！]?$/u.test(message.trim())))
    ) {
      this.transcript.append("owner", message);
      this.cancelScout("owner_stop");
      if (localTask.routine === "turn") {
        void this.confirmViewStop(this.localStamp(), source).catch(() => undefined);
        return;
      }
      const discard = localTask.routine === "house" && houseControl(message) === "cancel";
      if (discard) this.houses.reset();
      const reply =
        localTask.routine === "house"
          ? discard
            ? "已取消建房，现场已放的方块保留。"
            : "已要求暂停施工，续建时会重新核实现场。"
          : localTask.routine === "journey"
            ? "已松手，我停在这里。"
            : localTask.routine === "mining"
              ? "好，已停止采矿。"
              : localTask.routine === "logging"
                ? "好，已停止砍树。"
                : localTask.routine === "follow"
                  ? "好，我停下了，不再跟着你。"
                  : localTask.routine === "fish"
                    ? "好，已停止钓鱼。"
                    : localTask.routine === "step"
                      ? "好，这一步停下了。"
                      : "好，已停止种植。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    if (
      localTask?.routine &&
      !localTask.controller.signal.aborted &&
      this.dependencies.taskController.isLeaseLive(localTask.lease) &&
      this.canAdmitOwnerMessage() &&
      ((localTask.routine === "journey" &&
        (localTask.journeyKind === "surface" || localTask.journeyKind === "village") &&
        journeyRequest(message)?.kind === localTask.journeyKind &&
        (localTask.journeyKind !== "surface" ||
          !cavePolicy(message) ||
          cavePolicy(message) === localTask.caveStrategy)) ||
        (localTask.routine === "house" && !!houseControl(message)) ||
        (localTask.routine === "follow" && follow === "start") ||
        (localTask.routine === "mining" &&
          (mineAssent.test(message.trim()) ||
            /^(?:那|那就)?(?:走吧|出发吧?|继续(?:找矿|找|跟着我)?[吧呀]?)[！!。]?$/u.test(
              message.trim(),
            ))) ||
        (localTask.routine === "logging" &&
          /^(?:砍完了吗|砍好了吗|砍到了吗|还在砍吗|继续|继续砍|继续砍树|可以呀?|好的?|好呀|行)[?？!！。]?$/u.test(
            message.trim(),
          )) ||
        /^(?:现在怎么样了?|进度如何|进度怎么样了?|好了吗|完成了吗|钓到了吗|种好了吗|到哪一步了|跟上了吗|还在跟着我吗|在干嘛|干嘛呢|(?:干嘛呢[,，]?)?怎么停下来?了|怎么不动了|怎么还会模型超时)[?？。]?$/u.test(
          message.trim(),
        ))
    ) {
      this.transcript.append("owner", message);
      const reply =
        localTask.routine === "journey"
          ? "我正在核对前面的路。按移动键或说“松手”就能停下。"
          : localTask.routine === "house"
            ? this.houses.show()
            : localTask.routine === "mining"
              ? message.trim().startsWith("继续")
                ? "好，我会继续跟着你找矿。"
                : "我在核对这次的矿石，稍等一下。"
              : localTask.routine === "logging"
                ? "还在处理刚才那棵树，等核对完背包再告诉你拿到了多少原木。"
                : localTask.routine === "follow"
                  ? "还在跟着你。离得近时我会停下来等你。"
                  : localTask.routine === "fish"
                    ? "还在钓鱼，等核实背包里的鱼获后告诉你。"
                    : localTask.routine === "step"
                      ? "我在核对这一步的落脚位置。"
                      : localTask.routine === "turn"
                        ? "我在核对转身后的朝向。"
                        : "还在处理播种，看到幼苗后我会告诉你。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    const delivery = this.dependencies.delivery
      ? (amendDelivery(message, this.activeDrop) ?? interpretDelivery(message, previous))
      : undefined;
    if (
      delivery?.kind === "receipt" &&
      (this.activeDrop || this.scout?.routine === "fish") &&
      this.canAdmitOwnerMessage()
    ) {
      this.transcript.append("owner", message);
      const reply = this.activeDrop
        ? "还在核对这次交付，等我确认你捡到了多少。"
        : "还在核实这次鱼获，等结束后再问我捡到了什么。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    const deliveryRequested =
      delivery &&
      delivery.kind !== "none" &&
      (delivery.kind !== "cancel" || previous || this.scout);
    const deliveryWorld = deliveryRequested ? this.dependencies.captureLocalWorld?.() : undefined;
    const hadPendingDecision = this.hasPendingOwnerDecision();

    const automation = isAutonomyCommand(message);
    const survival = this.dependencies.survival;
    const withdraw = isHarvestWithdrawal(message);
    if (message.trim() === "!survival off" || withdraw) {
      // Local revocations bypass the model. Do not leave the withdrawn proposal
      // as the last visible question for a later short reply.
      this.lastWalk = undefined;
      this.recentDialogue.clear();
      this.clarification = undefined;
      this.survivalRevision++;
      if (withdraw) {
        survival?.revoke("owner_stop", "harvest");
        this.withdrawHarvest();
      } else survival?.revoke("owner_stop");
      // Invalidate only pending survival requests. A recall or a pending answer
      // retains its original receipt and is never promoted out of a mixed line.
      if (
        this.mergedMessages.length &&
        this.mergedMessages.every((line) => /^!survival\b/iu.test(line.trim()))
      )
        this.clearMergedMessages();
      this.transcript.append("owner", message);
      const reply = withdraw
        ? "已撤销采收授权，种植许可不变。"
        : "已关闭自主生存和撤退，未核实的操作记录会保留。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    // A decision resolved during the merge window cannot revive an earlier request.
    if (automation && this.needsOwnerDecisionFirst(message, source)) {
      const reply = "还有待确认的事项，请处理后重新发令。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    if (
      automation &&
      (this.hasActiveTask() ||
        this.activeExecutionTurn ||
        this.isWaitingForOwner() ||
        this.recallController ||
        this.lookupController ||
        this.activeIntentTurns.size)
    ) {
      const reply = "我还在处理当前任务，稍后再试。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    const local = classifyLocalRequest(message);
    if (
      local?.kind === "gaze" &&
      localTask?.routine !== "follow" &&
      !this.autonomousRequestCount &&
      (this.hasActiveTask() || this.isWaitingForOwner())
    ) {
      // A request to turn the head must not discard a cast, delivery or pending decision.
      this.transcript.append("owner", message);
      if (local.mode === "stop") this.stopGaze();
      const reply =
        local.mode === "stop" ? "好，我不再盯着你了。" : "我还在处理当前任务，等空下来再看你。";
      if (source === "desktop") this.transcript.append("companion", reply);
      else void this.say(reply).catch(() => undefined);
      return;
    }
    if (
      local?.kind === "gaze" ||
      local?.kind === "recall" ||
      deliveryRequested ||
      automation ||
      follow === "start" ||
      miningRequest(message) ||
      journeyRequest(message) ||
      requestsLogging(message)
    )
      this.stopGaze();
    if (
      local?.kind === "search" &&
      this.dependencies.taskController.current() &&
      !this.autonomousRequestCount &&
      this.codexHealthy &&
      !this.dependencies.mode.snapshot().paused
    ) {
      this.transcript.append("owner", message);
      void this.say("我还在处理当前任务，稍后再查。").catch(() => undefined);
      return;
    }
    survival?.interrupt();
    this.cancelScout("owner_stop");
    this.lookupController?.abort();
    this.recallController?.abort();
    this.pendingNavigationRecall = undefined;
    this.messageSequence += 1;
    if (
      !this.codexHealthy &&
      (!this.modelPauseAllowsLocal() || (!local && !this.mergedMessages.length))
    ) {
      this.transcript.append("owner", message);
      if (source === "game" && !this.ownerPaused && this.dependencies.mode.snapshot().paused) {
        const recovery = this.desktopRecoveryState();
        const now = Date.now();
        if ((recovery === "required" || recovery === "failed") && now >= this.nextRecoveryHintAt) {
          this.nextRecoveryHintAt = now + 20_000;
          const reason =
            recovery === "required"
              ? "上次有未完成的任务，我已暂停。"
              : this.codexUnhealthyReason === "model_unavailable"
                ? "模型暂时不可用，我已暂停。"
                : "对话恢复失败，我仍在暂停中。";
          void this.say(reason + "请发 !resume 或在白百合首页点“恢复对话”，恢复后再说一次。").catch(
            () => undefined,
          );
        }
      }
      return;
    }
    const question = this.questions.snapshot();
    this.ownerQuestionReceipts.push(
      question?.status === "pending"
        ? {
            questionId: question.id,
            ownerRevision: this.dependencies.ownerIdentity?.snapshot().revision ?? 0,
            worldGeneration: this.worldGeneration,
            receivedAt: Date.now(),
          }
        : null,
    );
    const activeTask = this.dependencies.taskController.current();
    // Capture authority before suspension and the merge window. A different task
    // can already be running by the time the intent is sent to the model.
    const ownerReceipt = {
      taskCurrent: this.dependencies.taskController.captureAuthorityEpoch(),
      interrupted: !!activeTask && !hadPendingDecision,
    };
    if (activeTask && requiresWalking(message)) this.walkOnlyLease = taskLeaseKey(activeTask.lease);
    if (activeTask) this.dependencies.actionRunner.suspend(activeTask.lease, "owner_message");
    else this.dependencies.executor.stopAll({ preserveTask: true });
    // Record the owner's line as soon as it arrives. Routing can drop a message
    // (unhealthy model, paused mode, a newer message superseding it), and
    // merged chat lines must still appear separately in the transcript.
    this.transcript.append("owner", message);
    this.mergedMessages.push(message);
    if (this.mergeTimer !== undefined) return;
    const expectedGeneration = this.generation;
    const original = this.localStamp();
    const dialogue = this.recentDialogue.reserveOwnerTurn(Date.now());
    const idleAtReceipt =
      !activeTask &&
      !hadPendingDecision &&
      !this.houses.context() &&
      !this.suspendedTaskGoals.length &&
      this.unfinishedTaskSummary === null;
    const figureCurrent = () =>
      idleAtReceipt &&
      this.isLocalCurrent(original) &&
      ownerReceipt.taskCurrent() &&
      !this.hasPendingOwnerDecision() &&
      !this.hasActiveTask() &&
      !this.houses.context() &&
      !this.suspendedTaskGoals.length &&
      this.unfinishedTaskSummary === null;
    const epoch = this.memoryReset;
    const survivalRevision = this.survivalRevision;
    this.mergeTimer = this.setTimer(() => {
      this.mergeTimer = undefined;
      const combined = this.mergedMessages.splice(0).join("\n");
      const receipts = this.ownerQuestionReceipts.splice(0);
      const receipt = receipts.at(-1) ?? null;
      const questionReceipt =
        receipt &&
        receipts.every(
          (item) =>
            item?.questionId === receipt.questionId &&
            item.ownerRevision === receipt.ownerRevision &&
            item.worldGeneration === receipt.worldGeneration,
        )
          ? receipt
          : null;
      if (combined.split("\n").some(isAutonomyCommand)) {
        if (!combined.includes("\n") && this.isLocalCurrent(original) && !original.degraded) {
          this.turnWorkCount++;
          this.localTail = this.localTail
            .then(() => {
              if (
                /^!survival\b/iu.test(combined.trim()) &&
                survivalRevision !== this.survivalRevision
              )
                return;
              return this.routeAutonomyCommand(combined.trim(), source, original);
            })
            .catch((error: unknown) =>
              this.logger.error("local_autonomy_request_failed", { code: errorName(error) }),
            )
            .finally(() => {
              this.turnWorkCount--;
            });
        }
        return;
      }
      if (deliveryRequested && delivery && !combined.includes("\n")) {
        if (this.isLocalCurrent(original) && !original.degraded && epoch === this.memoryReset) {
          dialogue.admit(combined);
          this.interruptIntentTurns();
          this.clarification = undefined;
          this.turnWorkCount++;
          this.localTail = this.localTail
            .then(async () => {
              if (hadPendingDecision && delivery.kind !== "cancel") {
                if (this.isLocalCurrent(original))
                  await this.say("还有待确认的事项，请处理后重新发令。");
                return;
              }
              return this.routeDelivery(delivery, original, deliveryWorld);
            })
            .catch(async (error: unknown) => {
              this.logger.error("local_delivery_failed", { code: errorName(error) });
              if (this.isLocalCurrent(original))
                await this.say("暂时无法核实物品，已停止交付。").catch(() => undefined);
            })
            .finally(() => {
              this.turnWorkCount--;
            });
        }
        return;
      }
      const request = classifyLocalRequest(combined);
      if (request && (request.kind !== "recall" || this.dependencies.minecraft.teleportToOwner)) {
        if (this.isLocalCurrent(original)) {
          if (request.kind === "gaze") {
            this.clarification = undefined;
            if (epoch === this.memoryReset) dialogue.admit(combined);
          } else if (this.clarification || dialogue.recent.length) {
            // A same-world search or summon retires offers and confirmations.
            // Only explicit, speech-only recall may still quote prior facts.
            this.resetDialogue("recent");
          }
          this.enqueueLocal(request, original);
        } else if (
          request.kind === "recall" &&
          this.isCurrent(original.generation) &&
          this.worldInvalidated
        )
          void this.say("当前会话已暂停或世界已切换，请先恢复后再叫我过来。").catch(
            () => undefined,
          );
        return;
      }
      if (combined && !original.degraded && this.codexHealthy && this.currentThreadPair()) {
        if (original.worldGeneration !== this.worldGeneration) return;
        // Retire the old snapshot before capturing the privacy request itself.
        if (
          epoch === this.memoryReset &&
          this.isCurrent(expectedGeneration) &&
          original.ownerRevision === (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) &&
          requestsDialoguePrivacy(combined)
        )
          this.resetDialogue();
        // The next short reply may arrive while we read memory. Retain this
        // accepted utterance even if that reply supersedes its model work.
        // The snapshot reserved at receipt still excludes the current batch.
        const sameDialogue = epoch === this.memoryReset;
        this.enqueueTurn(
          combined,
          expectedGeneration,
          this.captureIntentStamp(
            questionReceipt,
            sameDialogue ? dialogue.recent : [],
            () => {
              if (
                sameDialogue &&
                this.isCurrent(expectedGeneration) &&
                this.canAdmitOwnerMessage() &&
                original.ownerRevision ===
                  (this.dependencies.ownerIdentity?.snapshot().revision ?? 0)
              )
                dialogue.admit(combined, figureCurrent());
            },
            sameDialogue ? dialogue.recall(combined) : [],
            ownerReceipt,
            sameDialogue ? dialogue.designColours : [],
            sameDialogue ? dialogue.designAnimal : undefined,
            sameDialogue && idleAtReceipt && designFigureOffset(combined)
              ? () => (figureCurrent() ? dialogue.figureAt(Date.now()) : undefined)
              : undefined,
          ),
        );
      }
    }, 750);
  }

  private enqueueTurn(text: string, generation: number, capturedStamp: Promise<IntentStamp>): void {
    this.interruptIntentTurns();
    const intent = { sequence: this.messageSequence, pending: true };
    this.latestOwnerIntent = intent;
    this.intentTurnTail = this.intentTurnTail
      .catch(() => undefined)
      .then(() => this.performTurn(text, generation, capturedStamp))
      .catch((error: unknown) =>
        this.logger.error("companion_turn_failed", { code: errorName(error) }),
      )
      .finally(() => {
        intent.pending = false;
      });
  }

  private async performTurn(
    text: string,
    generation: number,
    capturedStamp: Promise<IntentStamp>,
  ): Promise<void> {
    try {
      this.turnWorkCount += 1;
      if (
        !this.isCurrent(generation) ||
        !this.intentThreadId ||
        !this.executionThreadId ||
        (this.dependencies.mode.snapshot().paused &&
          !this.canAcceptFreshWorldInvalidatedOwnerTurn())
      )
        return;
      const stamp = await capturedStamp;
      if (stamp.generation !== generation || !this.isIntentCurrent(stamp)) return;
      if (
        this.dependencies.memories instanceof ScopedMemoryStore &&
        stamp.memoryRevision === undefined
      ) {
        await this.intentPreparationFailed("memory", stamp);
        return;
      }
      await this.routeOwnerMessage(text, stamp);
    } finally {
      this.turnWorkCount -= 1;
    }
  }

  private async runLocalSearch(request: LocalResourceSearch, stamp: LocalStamp): Promise<void> {
    const { minecraft, resourceLandmarks } = this.dependencies;
    const controller = new AbortController();
    this.lookupController = controller;
    const current = () =>
      this.isLocalCurrent(stamp) &&
      !controller.signal.aborted &&
      !this.hasActiveTask() &&
      !this.recoveryFlight &&
      !this.recallController;
    try {
      let reply = "暂时无法核实这片区域的物资。";
      try {
        if (
          current() &&
          (await this.dependencies.compatibilityVerified?.()) &&
          (await minecraft.isOwnerOnline(this.dependencies.ownerUsername())) &&
          current()
        ) {
          const reader = minecraft.getResourceReader?.();
          if (reader) {
            reply = await searchLoadedResource(request, reader, controller.signal, (page) => {
              if (current()) resourceLandmarks?.observe?.(page, stamp.worldGeneration);
            });
          }
        }
      } catch (error) {
        if (!current()) return;
        this.logger.error("local_resource_search_failed", { code: errorName(error) });
      }
      if (current()) await this.say(reply);
    } finally {
      if (this.lookupController === controller) this.lookupController = undefined;
    }
  }

  private pendingPlanting: { lease: TaskLease; text: string } | undefined;
  private lastPracticalFailure:
    { stamp: LocalStamp; contextEpoch: number; reply: string; expires: number } | undefined;
  private rememberPracticalFailure(reply: string) {
    this.lastPracticalFailure = {
      stamp: this.localStamp(),
      contextEpoch: this.memoryReset,
      reply,
      expires: Date.now() + 10 * 60_000,
    };
  }

  private async routePracticalRequest(text: string, stamp: IntentStamp): Promise<boolean> {
    const d = this.dependencies;
    const pending = this.pendingPlanting;
    if (
      pending &&
      stamp.taskLeaseAtDispatch &&
      sameTaskLease(pending.lease, stamp.taskLeaseAtDispatch) &&
      stamp.farmingPermissionEpochAtDispatch !== undefined &&
      this.farmingPermissionCoordinator.isPendingEpoch(stamp.farmingPermissionEpochAtDispatch) &&
      stamp.recent.at(-1)?.role === "companion" &&
      stamp.recent.at(-1)?.text === farmingPermissionQuestion
    ) {
      const yes = /^(?:可以呀?|好(?:的|呀)?|同意|允许|行|可以种|允许种小麦)[。!！]?$/u.test(
        text.trim(),
      );
      if (yes || /^(?:不行|不可以|不同意|不允许|别种了|不要种)[。!！]?$/u.test(text.trim())) {
        await this.applyFarmingPermissionDecision(
          yes
            ? { kind: "grant_farming_permission", scope: "pending_request", reply: null }
            : { kind: "deny_farming_permission", reply: null },
          stamp,
        );
        return true;
      }
    }
    const ore = miningRequest(text);
    const journey = journeyRequest(text);
    const direct = journey
      ? "journey"
      : ore
        ? "mining"
        : requestsLogging(text)
          ? "logging"
          : ownerFollowCommand(text) === "start"
            ? "follow"
            : undefined;
    // An explicit new physical command can replace a still-running task, but
    // never answers a pending question or resumes a suspended parent.
    const available = () =>
      this.isIdleDialogue(stamp) ||
      (!!direct &&
        !stamp.questionReceipt &&
        !this.suspendedTaskGoals.length &&
        !this.hasPendingOwnerDecision() &&
        !this.isWaitingForOwner() &&
        (stamp.taskLeaseAtDispatch
          ? !!this.dependencies.taskController.isLeaseLive(stamp.taskLeaseAtDispatch)
          : !this.hasActiveTask()));
    if (!available() || this.worldInvalidated || this.dependencies.mode.snapshot().paused)
      return false;
    const failure = this.lastPracticalFailure;
    if (
      failure &&
      failure.expires > Date.now() &&
      failure.contextEpoch === stamp.contextEpoch &&
      failure.stamp.worldGeneration === stamp.worldGeneration &&
      failure.stamp.generation === stamp.generation &&
      failure.stamp.ownerRevision === stamp.ownerRevision &&
      failure.stamp.sequence + 1 === stamp.messageSequence &&
      /^(?:为什么没(?:有)?完成|怎么没(?:有)?完成|怎么回事|为什么失败了?|种菜也不行吗|为什么)(?:呀|呢|啊)?[?？。]?$/u.test(
        text.trim(),
      )
    ) {
      await this.sendOwnerReply(failure.reply, stamp);
      return true;
    }
    const routine = direct ?? (requestsPlanting(text) ? "plant" : undefined);
    if (!routine || !d.compatibilityVerified || !d.safetyPresetAllows) return false;
    if (
      !(await d.compatibilityVerified()) ||
      !(await d.safetyPresetAllows()) ||
      !(await d.minecraft.isOwnerOnline(d.ownerUsername()))
    ) {
      if (this.isIntentCurrent(stamp))
        await this.sendOwnerReply("请核对主人在线状态、存档兼容性和标准权限后再试。", stamp);
      return true;
    }
    if (!this.isIntentCurrent(stamp) || !available()) return true;
    const journeyOptions = await this.journeyOptions();
    if (!this.isIntentCurrent(stamp) || !available()) return true;
    const autoMine = ore?.dig && journeyOptions.mining === "auto";
    this.questions.invalidate("task_decision");
    await this.applyTaskDecision(
      {
        kind: "start_task",
        naturalReply: autoMine
          ? "已开启自动挖矿。我会先检查矿石和工具，随时可以说“停止挖矿”。"
          : routine === "mining"
            ? ore?.continuous
              ? "我会跟着你找矿，每批最多标记 " +
                ore.maximum +
                " 块，每次等你同意再挖。说“停止挖矿”就结束。"
              : "我先找能看清的矿石，核实后告诉你。"
            : routine === "logging"
              ? "我先去确认树干和周围的方块。"
              : null,
        memoryCandidates: [],
        task: {
          goal: journey
            ? "牵手带路，分段核实双人通行，松手即停"
            : ore
              ? ore.dig
                ? ore.continuous
                  ? "跟随主人找矿，每批最多 " + ore.maximum + " 块，逐批核实并核对入包"
                  : "定位一块矿石，核实后开采并核对掉落物"
                : "仅看向附近矿石，报告矿种和距离"
              : routine === "logging"
                ? continuousLogging(text)
                  ? "在任务额度内逐棵核实天然树和收到的原木，随时可以停止"
                  : "步行寻找指定的树，砍一棵并核实背包里的原木"
                : routine === "follow"
                  ? "跟随主人，遇阻时传送到主人身边，靠近后等待主人继续移动"
                  : "在附近种下一株小麦并核实幼苗",
          allowedActions: journey
            ? journeyActions(
                journey.kind === "walk" ||
                  (journey.kind === "surface" &&
                    (journey.strategy ?? journeyOptions.cave) === "none")
                  ? "high"
                  : journeyOptions.travel,
                journey.kind === "surface",
              )
            : ore
              ? ore.actions
              : routine === "logging"
                ? loggingActions
                : routine === "follow"
                  ? followActions
                  : plantingActions,
          requestedLimits: { ...d.requestedTaskLimits },
        },
      },
      text,
      { ...stamp, routine, journeyOptions },
    );
    return true;
  }

  private async handleDesignRequest(
    decision: Extract<OwnerIntentDecision, { kind: "house_design" }>,
    stamp: IntentStamp,
    fromScratch = false,
  ) {
    const d = this.dependencies;
    if (!this.isIdleDialogue(stamp) || this.worldInvalidated || d.mode.snapshot().paused) {
      await this.sendOwnerReply("还有进行中的操作或待确认的请求，请先停下当前任务再设计。", stamp);
      return;
    }
    if (!d.publishHouse) {
      await this.sendOwnerReply("这个客户端没有接入建筑预览，请先打开新版白百合桌面程序。", stamp);
      return;
    }
    const valid = () =>
      this.isIntentCurrent(stamp) &&
      this.isIdleDialogue(stamp) &&
      !this.worldInvalidated &&
      !d.mode.snapshot().paused;
    let reply: string | undefined;
    try {
      const world = await d.minecraft.snapshot(d.ownerUsername());
      if (!valid()) return;
      const patch = Object.fromEntries(
        Object.entries(decision.changes).filter(([, v]) => v !== undefined),
      );
      const owner = d.ownerUsername();
      const session =
        world.inventorySummary.length === 0 ? d.minecraft.captureWorkshopSession?.() : undefined;
      const workshopSession = session
        ? () => {
            try {
              return (
                session() &&
                this.isCurrent(stamp.generation) &&
                this.worldGeneration === stamp.worldGeneration &&
                !this.worldInvalidated &&
                owner === d.ownerUsername() &&
                (d.ownerIdentity?.snapshot().revision ?? 0) === stamp.ownerRevision
              );
            } catch {
              return false;
            }
          }
        : undefined;
      reply = await this.houses.propose(
        patch,
        decision.edit,
        world.ownerPosition,
        (p) => d.minecraft.journeyCell?.(p),
        valid,
        fromScratch,
        world.worldSpawn,
        decision.marker,
        world.ownerYaw,
        workshopSession,
      );
    } catch {
      reply = "设计预览没能生成或保存，未开工。请检查桌面数据目录权限和当前世界连接。";
    }
    if (reply && valid()) await this.sendOwnerReply(reply, stamp);
  }

  private async specialTask(
    text: string,
    stamp: IntentStamp,
    requested: { revision: number } | { recipient: "owner" | "bag" },
  ) {
    const d = this.dependencies;
    const building = "revision" in requested;
    const timber = building && this.houses.needsTimber(requested.revision);
    const workshop = building && this.houses.needsWorkshop(requested.revision);
    const camp = building ? this.houses.campTask(requested.revision) : undefined;
    const deliver = !building && requested.recipient === "owner";
    if (!this.isIdleDialogue(stamp) || this.worldInvalidated || d.mode.snapshot().paused) {
      await this.sendOwnerReply("当前还有任务或待确认的操作，请先停下再发出新指令。", stamp);
      return;
    }
    const action = building ? "开工" : "下竿";
    let check = "当前世界的兼容性";
    let blocked: string | undefined;
    try {
      if (!(await d.compatibilityVerified?.()))
        blocked = "尚未确认当前存档兼容，请在桌面核对游戏版本。";
      else {
        check = "当前存档的安全设置";
        if (!(await d.safetyPresetAllows?.())) blocked = "当前存档的安全设置不允许执行这项操作。";
        else {
          check = "你在当前世界的在线状态";
          if (!(await d.minecraft.isOwnerOnline(d.ownerUsername())))
            blocked = "在当前世界没找到你，请检查是否连接到了同一个世界。";
        }
      }
    } catch {
      blocked = "没能读取" + check + "。";
    }
    if (blocked) {
      if (this.isIntentCurrent(stamp))
        await this.sendOwnerReply(blocked + "我没有" + action + "。", stamp);
      return;
    }
    if (!this.isIntentCurrent(stamp) || !this.isIdleDialogue(stamp)) return;
    if (deliver && !d.delivery) {
      await this.sendOwnerReply("当前连接没有启用物品交付，我先不下竿。", stamp);
      return;
    }
    const timberOptions = timber ? { journeyOptions: await this.journeyOptions() } : {};
    if (!this.isIntentCurrent(stamp) || !this.isIdleDialogue(stamp)) return;
    this.questions.invalidate("task_decision");
    await this.applyTaskDecision(
      {
        kind: "start_task",
        naturalReply: null,
        memoryCandidates: [],
        task: {
          goal: camp
            ? camp.goal
            : workshop
              ? "按图采集天然橡木，分别获准后搭临时屋、制作并回收工作台、装备木斧，分段建造和核验"
              : timber
                ? "按确认的纯木小屋图纸采集天然橡木、合成木板、分段建造和核验"
                : building
                  ? "仅按当前已确认的建筑方案分段放置和核验"
                  : deliver
                    ? "用鱼竿钓一条鱼，核对新鱼获后交给主人"
                    : "用鱼竿钓一次并核实背包新增鱼获",
          allowedActions: camp
            ? [...camp.expectedActions]
            : workshop
              ? [...timberActions, "equip_item"]
              : timber
                ? [...timberActions]
                : building
                  ? houseActions
                  : deliver
                    ? fishingDeliveryActions
                    : fishingActions,
          requestedLimits: camp
            ? { ...camp.limits }
            : building
              ? { ...d.requestedTaskLimits, maxDangerousOperations: 0 }
              : {
                  ...d.requestedTaskLimits,
                  maxHorizontalTravel: deliver
                    ? Math.min(64, d.requestedTaskLimits?.maxHorizontalTravel ?? 64)
                    : 0,
                  maxBlockChanges: 0,
                  maxDangerousOperations: 0,
                },
        },
      },
      text,
      building
        ? { ...stamp, ...timberOptions, routine: "house", approvedHouse: requested.revision }
        : { ...stamp, routine: "fish", fishFor: requested.recipient },
    );
  }

  private async routeOwnerMessage(text: string, stamp: IntentStamp): Promise<void> {
    this.mood.record("owner_message");
    const command = houseControl(text);
    if (command) {
      if (command === "survival") {
        await this.handleDesignRequest(
          { kind: "house_design", edit: false, changes: { style: "starter" } },
          stamp,
          true,
        );
        return;
      }
      if (command === "cancel") {
        const cleared = await this.houses.reset();
        await this.sendOwnerReply(
          cleared
            ? "已清除建筑方案，现场方块保留。"
            : "建房授权已撤销，现场方块保留。桌面预览没能清除，请检查数据目录的写入权限。",
          stamp,
        );
        return;
      }
      if (command === "show") {
        await this.sendOwnerReply(this.houses.show(), stamp);
        return;
      }
      const revision = this.houses.authorize(command === "resume");
      if (typeof revision === "string") {
        await this.sendOwnerReply(revision, stamp);
        return;
      }
      await this.specialTask(text, stamp, { revision });
      return;
    }
    if ((await this.routePracticalRequest(text, stamp)) || !this.isIntentCurrent(stamp)) return;
    const decision = await this.resolveOwnerIntent(text, stamp);
    if (decision === "timeout" || !this.isIntentCurrent(stamp)) return;
    const current = this.dependencies.taskController.current();
    const withdrawn = (current || this.suspendedTaskGoals.length > 0) && goalWithdrawal(text);
    if (withdrawn && decision?.kind !== "stop_task") {
      const newTask =
        decision?.kind === "start_task" ||
        decision?.kind === "replace_task" ||
        decision?.kind === "priority_task";
      if (
        withdrawn === "stop" ||
        !newTask ||
        (current?.disclosure.resourceGoal &&
          current.disclosure.resourceGoal.itemName === decision.task.resourceGoal?.itemName)
      ) {
        await this.applyTaskDecision(
          {
            kind: "stop_task",
            reply: withdrawn === "stop" ? "已停止原任务。" : "原目标已停止，请说明新的目标。",
          },
          text,
          stamp,
        );
        return;
      }
    }
    if (!decision) return;
    // Keep permission on the direct dispatch only. Replans and later messages get no grant.
    const direct = requestsPublicCoordinates(text)
      ? { ...stamp, coordinatesRequested: true }
      : stamp;
    switch (decision.kind) {
      case "house_design":
        await this.handleDesignRequest(decision, stamp);
        return;
      case "rod_fishing":
        await this.specialTask(text, stamp, { recipient: decision.recipient });
        return;
      case "answer_question": {
        const receipt = stamp.questionReceipt;
        const task = this.dependencies.taskController.current();
        if (!receipt || !task) return;
        if (
          !(await this.waitForSafeHandoff(
            () =>
              this.isIntentCurrent(stamp) &&
              this.dependencies.taskController.current()?.id === task.id,
          ))
        )
          return;
        if (
          !this.isIntentCurrent(stamp) ||
          this.dependencies.taskController.current()?.id !== task.id ||
          !this.questions.answer({ ...receipt, kind: "answer" }).resume
        )
          return;
        this.interruptExecutionTurn();
        const deferred = this.deferredQuestionReplan;
        this.deferredQuestionReplan = undefined;
        this.queueValidatedTask(
          {
            kind: "continue_task",
            naturalReply: decision.reply,
            task: {
              goal: task.disclosure.goal,
              ...(task.disclosure.resourceGoal === undefined
                ? {}
                : { resourceGoal: { ...task.disclosure.resourceGoal } }),
              ...(task.disclosure.goalMode === undefined
                ? {}
                : { goalMode: task.disclosure.goalMode }),
              allowedActions: task.disclosure.expectedActions.filter(
                (value): value is ToolActionKind =>
                  (TOOL_ACTION_KINDS as readonly string[]).includes(value),
              ),
              requestedLimits: {},
            },
            memoryCandidates: [],
          },
          deferred?.taskId === task.id ? `${text}\n${deferred.context}` : text,
          direct,
          deferred?.taskId === task.id ? deferred.executionFeedback : undefined,
        );
        this.scheduleFarmObservationTick();
        return;
      }
      case "chat": {
        const session =
          stamp.taskLeaseAtDispatch && !this.hasPendingOwnerDecision()
            ? this.dependencies.mode.captureSessionAuthorityEpoch()
            : undefined;
        if (await this.saveOwnerPreference(text, stamp)) {
          if (session) await this.resumeAfterPreference(stamp, session);
          return;
        }
        await this.persistIntentMemories(decision.memoryCandidates, text, stamp);
        if (this.isIntentCurrent(stamp)) await this.sendChatReply(text, decision.reply, direct);
        if (this.isIntentCurrent(stamp) && this.questions.snapshot()?.status !== "pending")
          this.queueCurrentTaskReplan(stamp);
        return;
      }
      case "clarify":
        if (this.isIntentCurrent(stamp)) {
          await this.sendOwnerReply(decision.question, direct);
          if (this.isIntentCurrent(stamp) && this.isIdleDialogue(stamp)) {
            this.clarification = {
              nextMessage: stamp.messageSequence + 1,
              generation: stamp.generation,
              ownerRevision: stamp.ownerRevision,
              worldGeneration: stamp.worldGeneration,
              intentThreadId: stamp.threadPair.intentThreadId,
            };
          }
        }
        return;
      case "grant_farming_permission":
      case "deny_farming_permission":
      case "revoke_farming_permission":
        this.questions.invalidate("permission_decision");
        await this.applyFarmingPermissionDecision(decision, stamp);
        return;
      default: {
        const control =
          decision.kind === "stop_task" &&
          !decision.reply?.trim() &&
          this.followsClarification(stamp)
            ? { ...decision, reply: "好，先放下这件事。" }
            : decision;
        this.questions.invalidate("task_decision");
        if (
          decision.kind === "start_task" &&
          !decision.relativeStep &&
          this.isIdleDialogue(stamp) &&
          !decision.task.resourceGoal &&
          !decision.task.goalMode &&
          !decision.memoryCandidates.length &&
          decision.task.allowedActions.includes("follow_owner") &&
          decision.task.allowedActions.includes("get_state") &&
          decision.task.allowedActions.every(
            (k) => k === "move_to" || k === "get_state" || k === "follow_owner",
          ) &&
          /(?:主人|玩家|你)(?:的)?(?:身边|旁边|附近|身旁)|(?:走近|靠近|接近)(?:主人|玩家|你)|\b(?:owner|player)\b/iu.test(
            decision.task.goal,
          ) &&
          /^(?:(?:请你?|你)?(?:再|先)?(?:(?:走近|靠近)(?:我)?(?:一?点)?[，, ]*)?(?:走|来)?到我(?:身边|旁边|身旁|这里)(?:就|后|再)?(?:停下|停住|停止)(?:来|吧)?[！。!]*|(?:please )?(?:come|move|walk) (?:closer to me|next to me|beside me|to me)(?: and stop)?[.!]*)$/iu.test(
            text.trim(),
          )
        ) {
          // Narrow an explicitly proposed follow to one fixed, budgeted
          // approach. Never elevate an ordinary walk into a follow action.
          await this.applyTaskDecision(
            {
              ...decision,
              naturalReply: null,
              task: {
                ...decision.task,
                allowedActions: [...followActions],
                constraints: { ...decision.task.constraints, walkOnly: true, noHarvest: true },
              },
            },
            text,
            { ...direct, routine: "follow", approachOnce: true },
          );
          return;
        }
        if (decision.kind === "start_task" && decision.relativeTurn) {
          if (!this.isIdleDialogue(stamp)) {
            await this.sendOwnerReply("任务状态变了，这次先不转身。", stamp);
            return;
          }
          await this.applyTaskDecision(decision, text, {
            ...direct,
            routine: "turn",
            relativeTurn: decision.relativeTurn,
          });
          return;
        }
        if (decision.kind === "start_task" && decision.relativeStep) {
          if (!this.isIdleDialogue(stamp)) {
            await this.sendOwnerReply("刚才的任务状态变了，请停稳后再指定这一步。", stamp);
            return;
          }
          await this.applyTaskDecision(decision, text, {
            ...direct,
            routine: "step",
            relativeStep: decision.relativeStep,
          });
          return;
        }
        await this.applyTaskDecision(control, text, direct);
      }
    }
  }

  private isIdleDialogue(stamp: IntentStamp): boolean {
    return (
      !stamp.taskLeaseAtDispatch &&
      !stamp.questionReceipt &&
      !this.hasActiveTask() &&
      !this.suspendedTaskGoals.length &&
      this.unfinishedTaskSummary === null &&
      !this.hasPendingOwnerDecision()
    );
  }

  private followsClarification(stamp: IntentStamp): boolean {
    const prior = this.clarification;
    return (
      !!prior &&
      prior.nextMessage === stamp.messageSequence &&
      prior.generation === stamp.generation &&
      prior.ownerRevision === stamp.ownerRevision &&
      prior.worldGeneration === stamp.worldGeneration &&
      prior.intentThreadId === stamp.threadPair.intentThreadId &&
      this.isIdleDialogue(stamp)
    );
  }

  private async applyFarmingPermissionDecision(
    decision: FarmingPermissionDecision,
    stamp: IntentStamp,
  ): Promise<void> {
    if (!this.isIntentCurrent(stamp)) return;
    const permissionEpoch = stamp.farmingPermissionEpochAtDispatch;
    const answersActiveTicket =
      permissionEpoch !== undefined &&
      this.farmingPermissionCoordinator.isPendingEpoch(permissionEpoch);
    switch (decision.kind) {
      case "grant_farming_permission": {
        const answersPendingRequest = decision.scope === "pending_request";
        if (answersPendingRequest && !answersActiveTicket) return;
        const claimsActiveTicket = decision.scope === "global" && answersActiveTicket;
        if (claimsActiveTicket && !this.farmingPermissionCoordinator.claim(permissionEpoch!)) {
          return;
        }
        try {
          await this.dependencies.farmingPreference.setAllowed(
            () =>
              this.isIntentCurrent(stamp) &&
              (!answersPendingRequest ||
                this.farmingPermissionCoordinator.isPendingEpoch(permissionEpoch!)),
          );
        } catch (error) {
          if (claimsActiveTicket) {
            this.farmingPermissionCoordinator.fail(permissionEpoch!, "permission grant failed");
          }
          throw error;
        }
        const resolvedActiveTicket =
          answersActiveTicket &&
          this.farmingPermissionCoordinator.resolve("allowed", permissionEpoch);
        if ((answersPendingRequest || claimsActiveTicket) && !resolvedActiveTicket) {
          return;
        }
        if (!this.isIntentCurrent(stamp)) return;
        if (decision.reply) await this.sendOutcomeReply(decision.reply, stamp.generation, false);
        if (this.isIntentCurrent(stamp)) {
          this.queueFarmingPermissionReplan(stamp, "小麦种植权限已明确允许，请重新观察后规划。");
        }
        return;
      }
      case "deny_farming_permission":
        if (!answersActiveTicket) return;
        if (!this.farmingPermissionCoordinator.resolve("denied", permissionEpoch)) return;
        if (decision.reply) await this.sendOutcomeReply(decision.reply, stamp.generation, false);
        if (this.isIntentCurrent(stamp)) {
          this.queueFarmingPermissionReplan(stamp, farmingFallbackConstraint);
        }
        return;
      case "revoke_farming_permission": {
        await this.dependencies.farmingPreference.setDenied();
        if (!this.isIntentCurrent(stamp)) return;
        this.farmingPermissionCoordinator.cancel("permission revoked");
        const task = this.dependencies.taskController.current();
        if (task) {
          this.dependencies.actionQueue.cancelKinds(
            task.lease,
            farmingMutationKinds,
            "farming permission revoked",
          );
        }
        if (decision.reply) await this.sendOutcomeReply(decision.reply, stamp.generation, false);
        if (this.isIntentCurrent(stamp)) {
          this.queueFarmingPermissionReplan(stamp, farmingFallbackConstraint);
        }
      }
    }
  }

  private async intentPreparationFailed(stage: "world" | "memory" | "context", stamp: IntentStamp) {
    try {
      await this.logger.error("companion_turn_failed", {
        code: "intent_" + stage + "_unavailable",
      });
    } catch {
      // A failed diagnostics write must not hide the reason from the owner.
    }
    if (!this.isIntentCurrent(stamp)) return;
    const reason = {
      world: "没能读取游戏状态，请检查白百合是否仍在当前世界里。",
      memory: "没能读取本地记忆，请检查白百合数据目录是否可读。",
      context: "没能整理这次对话所需的信息。",
    }[stage];
    const suspended =
      stamp.ownerReceipt?.interrupted &&
      stamp.taskLeaseAtDispatch &&
      this.dependencies.taskController.isLeaseLive(stamp.taskLeaseAtDispatch);
    await this.sendOwnerReply(
      reason + (suspended ? "原任务已保留，等你重新发指令。" : "请稍后再发一次。"),
      stamp,
    );
  }

  private async resolveOwnerIntent(
    text: string,
    stamp: IntentStamp,
  ): Promise<
    | (OwnerIntentDecision & { relativeStep?: RelativeStep; relativeTurn?: RelativeTurn })
    | "timeout"
    | undefined
  > {
    let prompt: string;
    const angular = isRotationContext(text);
    // This evidence stays outside the model's JSON schema and belongs to
    // exactly one owner message, world snapshot and unmodified task proposal.
    let reviewed: { raw: string; step: RelativeStep } | undefined;
    let actionContext: OwnerIntentContext | undefined;
    let localFollowUp: LocalFollowUp | undefined;
    let specialist: OwnerIntentContext | undefined;
    let acknowledgement: ReturnType<typeof acknowledgementContext>;
    let speechOnly: boolean;
    let spatialReview: ReturnType<typeof spatialReplyReview>;
    let freeShape = false;
    let verifiedSelection: string | undefined;
    let availableMeal: string | undefined;
    let dialogue: DialogueContext;
    let preparing: "world" | "memory" | "context" = "context";
    try {
      const activeTask = this.dependencies.taskController.current();
      const recoveredTaskGoal =
        activeTask === null && this.unfinishedTaskSummary !== null
          ? this.dependencies.mode.snapshot().taskId
          : null;
      const followsClarification = this.followsClarification(stamp);
      preparing = "memory";
      dialogue = await this.dialogueContext("owner", true, stamp);
      preparing = "context";
      if (
        this.dependencies.delivery &&
        this.isIdleDialogue(stamp) &&
        !recoveredTaskGoal &&
        !followsClarification &&
        !this.hasPendingOwnerDecision()
      ) {
        const reply = lateDeliveryReply(text, dialogue.recent?.at(-1));
        if (reply) return { kind: "chat", reply, memoryCandidates: [] };
      }
      // A pure colour question or a numeral may refer to the earlier design,
      // even following a question. Never resume a task or answer a permission
      // prompt from a quotation.
      const designReference = stamp.recalled && designRecall(text, stamp.recalled);
      if (
        stamp.recalled?.length &&
        stamp.contextEpoch === this.memoryReset &&
        this.isIdleDialogue(stamp) &&
        (!followsClarification || designReference) &&
        (!designReference || (!activeTask && !this.houses.context())) &&
        !(
          designReference === "digit" &&
          /^\s*\d\s*$/u.test(text) &&
          /几格|几块|几份|多少(?:个|块|格|份)|数量|距离|how (?:many|far)/iu.test(
            dialogue.recent?.at(-1)?.text ?? "",
          )
        ) &&
        !recoveredTaskGoal &&
        !this.farmingPermissionCoordinator.isPending() &&
        this.questions.snapshot()?.status !== "pending"
      ) {
        const recalled = designReference
          ? stamp.recalled
          : stamp.recalled.filter(
              (q) => !dialogue.recent?.some((r) => r.role === "owner" && r.text === q.text),
            );
        if (recalled.length) dialogue = { ...dialogue, recalled };
      }
      preparing = "world";
      const world = await this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername(), {
        observePlacement:
          !activeTask &&
          !recoveredTaskGoal &&
          this.isIdleDialogue(stamp) &&
          !this.houses.context() &&
          !this.hasPendingOwnerDecision(),
      });
      preparing = "memory";
      const memories = (await this.searchMemories(text)).slice(0, 8);
      preparing = "context";
      const input: OwnerIntentContext = {
        ...(stamp.contextEpoch === this.memoryReset &&
        (stamp.designColours?.length || stamp.designAnimal) &&
        this.isIdleDialogue(stamp) &&
        !this.houses.context() &&
        !activeTask
          ? {
              ...(stamp.designColours?.length ? { designColours: stamp.designColours } : {}),
              ...(stamp.designAnimal ? { designAnimal: stamp.designAnimal } : {}),
            }
          : {}),
        houseDraft: this.houses.context(),
        followsClarification,
        dialogue,
        ownerMessage: text,
        mode: this.dependencies.mode.getMode(),
        profile: this.dependencies.mode.getProfile(),
        world,
        memories,
        activeTask: activeTask
          ? {
              goal: activeTask.disclosure.goal,
              ...(activeTask.disclosure.resourceGoal === undefined
                ? {}
                : { resourceGoal: { ...activeTask.disclosure.resourceGoal } }),
              ...(activeTask.disclosure.goalMode === undefined
                ? {}
                : { goalMode: activeTask.disclosure.goalMode }),
              allowedActions: activeTask.disclosure.expectedActions,
              limits: activeTask.disclosure.limits,
            }
          : recoveredTaskGoal
            ? {
                goal: recoveredTaskGoal,
                allowedActions: [],
                limits: recoveredIntentOnlyTaskLimits,
              }
            : null,
        farmingPermission: {
          status: this.dependencies.farmingPreference.snapshot().status,
          pending: this.farmingPermissionCoordinator.isPending(),
        },
        mood: this.mood.snapshot(),
        ownerQuestion:
          this.questions.snapshot()?.status === "pending"
            ? {
                purpose: this.questions.snapshot()!.purpose,
                question: this.questions.snapshot()!.question,
              }
            : null,
      };
      acknowledgement = acknowledgementContext(input);
      speechOnly = !!conversationOnly(input);
      if (this.isIdleDialogue(stamp) && !speechOnly) {
        verifiedSelection = mealFollowUp(
          text,
          input.world,
          input.dialogue?.recent ?? [],
          !!acknowledgement,
        );
        if (/饿|想吃|点吃的|找吃的/u.test(text))
          availableMeal = heldItemReply("食物", input.world, input.dialogue?.recent ?? []);
      }
      freeShape = unboundShape(input);
      if (!freeShape && studioTurn(input)) specialist = input;
      // Non-enumerable, live speech evidence. Neither a copied action context
      // nor serialized prompt data should inherit the owner's naming statement.
      if (!specialist && !input.activeTask && !input.houseDraft && stamp.readFigure) {
        Object.defineProperty(input, "designFigure", {
          get: () =>
            this.isIntentCurrent(stamp) &&
            this.isIdleDialogue(stamp) &&
            stamp.farmingPermissionEpochAtDispatch === undefined
              ? stamp.readFigure?.()
              : undefined,
        });
      }
      if (!speechOnly) actionContext = input;
      prompt = buildOwnerIntentTurn(input);
      if (
        /假如|假设|如果|\b(?:what if|suppose)\b/iu.test(text) &&
        /朝向|面向|视角|\b(?:facing|heading|orientation)\b/iu.test(text)
      )
        prompt +=
          "\n假设玩家自己走动时，留在原地的白百合并没有走动或转头。主人问‘你’的站位或视角时，回复必须用第一人称‘我的位置和朝向’指白百合，不要把玩家的位置说成不变。假设不是行动命令。";
      if (this.isIdleDialogue(stamp) && !specialist && !this.hasPendingOwnerDecision())
        spatialReview = spatialReplyReview(input);
      if (spatialReview)
        prompt += "\n仅允许用 chat 或 clarify 回应，禁止任务、动作和记忆。" + spatialReview.guide;
      if (angular && actionContext && !specialist && !spatialReview)
        prompt += "\n" + angularGuidance(text);
      else if (this.selectedModel === LOCAL_MODEL && !spatialReview)
        localFollowUp = buildLocalFollowUp(input, prompt, (raw, step) => {
          reviewed = { raw, step };
        });
    } catch {
      // No model has been called. Keep the suspended lease and outstanding
      // decisions intact until the owner retries, without resuming any actions.
      if (this.isIntentCurrent(stamp)) await this.intentPreparationFailed(preparing, stamp);
      return undefined;
    }
    let nextPrompt = prompt;
    let recheckShape = false;
    let repeatedLocation: string | undefined;
    let rewritingAcknowledgement = false;
    let rewritingLocation = false;
    let newSizeCheck: Extract<OwnerIntentDecision, { kind: "clarify" }> | undefined;
    let recheckingEdit: Extract<OwnerIntentDecision, { kind: "clarify" }> | undefined;
    const sameDrawing = (edit: Extract<OwnerIntentDecision, { kind: "house_design" }>) => {
      const features = { garden: "花园", chimney: "烟囱", balcony: "阳台", skylight: "天窗" };
      const details: string[] = [];
      for (const key of ["garden", "chimney", "balcony", "skylight"] as const) {
        const value = edit.changes[key];
        if (value !== undefined) details.push((value ? "已有" : "没有") + features[key]);
      }
      return {
        kind: "clarify" as const,
        question: details.length
          ? "当前图纸" + details.join("，") + "，我保留了原方案。你还想改哪一处？"
          : "这次识别到的设置和原图相同，我保留了原方案。你想改哪一处？",
      };
    };
    let timedOut = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await this.sendAttempt(
        "intent",
        nextPrompt,
        stamp.generation,
        true,
        undefined,
        false,
        undefined,
        () => this.isIntentCurrent(stamp),
        stamp.threadPair,
        undefined,
        false,
        attempt === 0 ? localFollowUp : undefined,
        () => {
          timedOut = true;
          return this.handleOwnerIntentTimeout(stamp);
        },
      );
      if (timedOut) return "timeout";
      if (!result || !this.isIntentCurrent(stamp)) return undefined;
      // A missing angle is a reason to refuse motion, even if the model
      // emitted an invalid task object. No model output is repaired here.
      if (angular && actionContext && !specialist && !spatialReview && this.isIdleDialogue(stamp)) {
        const question = angleQuestion(text);
        if (question) return { kind: "clarify", question };
      }
      const parsed = this.parseJson(result.text);
      try {
        if (
          specialist &&
          attempt === 0 &&
          parsed &&
          typeof parsed === "object" &&
          "kind" in parsed &&
          parsed.kind === "other"
        ) {
          nextPrompt = buildOwnerIntentTurn(specialist, true);
          continue;
        }
        const draft = this.houses.context();
        if (recheckingEdit && (!draft || specialist?.houseDraft?.revision !== draft.revision))
          return {
            kind: "clarify",
            question: "刚才的图纸已过期或已更换。请先查看房子，确认要修改哪一版。",
          };
        // Some models emit an empty object or null for an absent resource goal.
        // Only a separately verified one-cell walk can omit that placeholder.
        let candidate = parsed;
        if (
          reviewed?.raw === result.text &&
          attempt === 0 &&
          parsed &&
          typeof parsed === "object" &&
          "task" in parsed &&
          parsed.task &&
          typeof parsed.task === "object" &&
          "resourceGoal" in parsed.task
        ) {
          const { resourceGoal, ...task } = parsed.task;
          if (
            resourceGoal === null ||
            (typeof resourceGoal === "object" &&
              Object.getPrototypeOf(resourceGoal) === Object.prototype &&
              Reflect.ownKeys(resourceGoal).length === 0)
          )
            candidate = { ...parsed, task };
        }
        const requested = parseOwnerIntentDecision(candidate);
        // Veto a proposed attack before it can spend its budget walking or
        // following. A mention alone never grants permission to attack.
        if (
          actionContext &&
          requested.kind === "start_task" &&
          requested.task.allowedActions.includes("attack_hostile")
        ) {
          const { mentioned: targets } = combatMentions(requested.task.goal);
          const { mentioned: named, excluded } = combatMentions(text);
          for (const [kind, label] of excluded) {
            if (targets.has(kind) || ![...targets.keys()].some((key) => named.has(key))) {
              return {
                kind: "clarify",
                question: "我不会攻击" + label + "。请单独告诉我这次要对付哪种生物？",
              };
            }
          }
          for (const [kind, label] of targets) {
            if (!named.has(kind)) continue;
            if (!actionContext.world.nearbyHostiles.some((mob) => mob.kind === kind)) {
              return {
                kind: "chat",
                reply: `我在附近还没找到能攻击的${label}，先留在原地。`,
                memoryCandidates: [],
              };
            }
          }
        }
        const publicLine =
          requested.kind === "clarify"
            ? requested.question
            : requested.kind === "chat"
              ? requested.reply
              : undefined;
        const priorLine = dialogue.recent?.at(-1);
        // A null stop reply suppresses speech during a real cancellation.
        // With no active, suspended or pending work there is nothing to
        // cancel. Never drop this conversational turn or claim completion.
        if (
          requested.kind === "stop_task" &&
          !requested.reply?.trim() &&
          this.isIdleDialogue(stamp) &&
          !this.followsClarification(stamp) &&
          !draft &&
          !stamp.ownerReceipt?.interrupted
        ) {
          return {
            kind: "chat",
            memoryCandidates: [],
            reply:
              this.dependencies.mode.getProfile().language === "en"
                ? "Okay. I don't have a task running."
                : "好，我这边没有正在执行的任务。",
          };
        }
        if (spatialReview) {
          if (
            publicLine &&
            spatialReview.accepts(publicLine) &&
            publicModelSpeech(publicLine) === publicLine &&
            !unsupportedBuildReply(publicLine)
          ) {
            if (requested.kind === "chat") return { ...requested, memoryCandidates: [] };
            if (requested.kind === "clarify") return requested;
          }
          if (attempt === 0) {
            nextPrompt =
              prompt +
              "\n刚才的答复没有保留玩家更正后的关系。请核对最后一句和上个问题，只输出发言。" +
              spatialReview.guide;
            continue;
          }
          return { kind: "clarify", question: spatialReview.fallback };
        }
        if (rewritingAcknowledgement) {
          // Re-reading an acknowledgement may revise the wording, but it
          // cannot create a task, invent an observation, or grant permission.
          if (
            publicLine &&
            publicModelSpeech(publicLine) === publicLine &&
            (acknowledgement !== "unselected" ||
              (requested.kind === "clarify" &&
                !/还是|或者|\bor\b/iu.test(publicLine) &&
                /[?？]/u.test(publicLine) &&
                !/就按|那就|已选|选定|确定用|\blet['’]s use\b/iu.test(publicLine))) &&
            !repeatsSpeech(publicLine, dialogue.recent ?? [], true) &&
            !unsupportedBuildReply(publicLine)
          ) {
            if (requested.kind === "chat") return { ...requested, memoryCandidates: [] };
            if (requested.kind === "clarify") return requested;
          }
          if (acknowledgement === "unselected") {
            const en = this.dependencies.mode.getProfile().language === "en";
            const priorQuestion =
              priorLine?.role === "companion"
                ? (priorLine.text.match(/[^。！？.!?]*[?？]/gu)?.at(-1) ?? "")
                : "";
            if (/几格|几步|退后|后退|how far|how many (?:blocks|steps)/iu.test(priorQuestion))
              return {
                kind: "clarify",
                question: en ? "How many blocks should I walk?" : "这段路要我走几格？",
              };
            if (/哪一种|羊毛|材料|材质|wool|material/iu.test(priorQuestion))
              return {
                kind: "clarify",
                question: en ? "Which block material should I use?" : "你想用什么材质的方块？",
              };
            if (/方向|朝向|延伸|平行|垂直|direction|parallel/iu.test(priorQuestion))
              return {
                kind: "clarify",
                question: en
                  ? "What should I use as the reference for that direction?"
                  : "你想以什么为参照来定方向？",
              };
            return {
              kind: "clarify",
              question:
                this.dependencies.mode.getProfile().language === "en"
                  ? "I haven't selected either option. Could you name the one you want?"
                  : "我还没选定。能直接说一下你想用的那个选项吗？",
            };
          }
          return {
            kind: "chat",
            memoryCandidates: [],
            reply:
              actionContext?.profile.language === "en"
                ? "I understand. I'll wait for the next detail."
                : "明白了，等你说下一步。",
          };
        }
        if (
          attempt === 0 &&
          !specialist &&
          !draft &&
          this.isIdleDialogue(stamp) &&
          this.selectedModel !== LOCAL_MODEL &&
          (requested.kind === "clarify" ||
            (requested.kind === "chat" && !requested.memoryCandidates.length)) &&
          !dialogue.recalled?.length &&
          priorLine?.role === "companion" &&
          !this.hasPendingOwnerDecision() &&
          publicLine &&
          (acknowledgement === "unselected" ||
            /^(?:ok(?:ay)?|yes|yeah|yep|nice|great|cool|got it|all right|alright)[.! ]*$/iu.test(
              text.trim(),
            )) &&
          (repeatsSpeech(publicLine, dialogue.recent ?? []) ||
            (acknowledgement === "unselected" &&
              /还是|或者|\bor\b/iu.test(priorLine.text) &&
              /还是|或者|\bor\b/iu.test(publicLine))) &&
          (publicLine.length >= 12 ||
            acknowledgement === "unselected" ||
            (publicLine.length >= 5 &&
              publicLine === priorLine.text &&
              acknowledgement === "conversation"))
        ) {
          rewritingAcknowledgement = true;
          nextPrompt =
            prompt +
            (acknowledgement === "unselected"
              ? "\n刚才重复了上一个选择题。只输出 clarify。用一个简短问题引导主人直接说出欠缺的细节，例如请他说清参照物。不要重复列举选项、替他选择、推定他确认或提出行动。"
              : "\n刚才的拟答重复了之前的回复。只输出 chat，简短承接紧邻话题中已知的具体对象。如果确实缺少一项条件，只问这一个细节。不要提前结束对话、重复找材料的套话、编造观察或承诺行动。memoryCandidates 必须为空。");
          continue;
        }
        if (rewritingLocation) {
          // A privacy rewrite cannot introduce a tool, a memory or a permission.
          if (publicLine && publicModelSpeech(publicLine) === publicLine) {
            if (requested.kind === "clarify") return requested;
            if (requested.kind === "chat") return { ...requested, memoryCandidates: [] };
          }
          return {
            kind: "clarify",
            question:
              actionContext?.profile.language === "en"
                ? "Which landmark should we use as the reference point?"
                : "为了避免公开坐标，我们以哪个地标为参照？",
          };
        }
        if (
          attempt === 0 &&
          requested.kind === "clarify" &&
          !specialist &&
          !acknowledgement &&
          actionContext &&
          this.isIdleDialogue(stamp) &&
          !requestsPublicCoordinates(text) &&
          publicModelSpeech(requested.question) !== requested.question &&
          publicModelSpeech(requested.question, true) === requested.question
        ) {
          rewritingLocation = true;
          nextPrompt =
            prompt +
            "\n上次询问包含不宜公开的坐标。只用 clarify 或 chat，沿用对话里已经明确的参照物与人物关系，改用相对方向、距离和地标，不能写出任何轴值或坐标，不执行操作。";
          continue;
        }
        // Help text must reflect the actual lifecycle of the current draft.
        // This corrects a model's wording only. It never invokes a control.
        if (
          draft?.status === "preview" &&
          this.isIdleDialogue(stamp) &&
          publicLine &&
          offersProxyApproval(publicLine)
        )
          return {
            kind: "chat",
            reply:
              "图纸还在预览中，我没有开工。只有你本人能确认建造，我不能替你批准。预览到期前还可以改图。",
            memoryCandidates: [],
          };
        if (
          draft?.status === "preview" &&
          this.isIdleDialogue(stamp) &&
          requested.kind === "chat" &&
          requested.reply.includes("取消建房") &&
          /取消建房[^。！？]{0,18}(?:暂停|暂缓|稍后继续|以后接着|可以恢复|保留(?:这[个份张版])?(?:图纸|方案))|(?:暂停|暂缓)[^。！？]{0,18}取消建房/u.test(
            requested.reply,
          )
        )
          return {
            kind: "chat",
            reply:
              "你还没有同意，我没有开工。图纸仍在临时预览里，到期前可以继续改。暂时不盖不用发指令，说“取消建房”会清除这份图纸。",
            memoryCandidates: [],
          };
        if (
          draft?.status === "preview" &&
          this.isIdleDialogue(stamp) &&
          requested.kind === "chat" &&
          mayRelayMessage(text) &&
          /建造|盖房|建房/u.test(text) &&
          /(?:^|[，。！？,!?；;”」’\s])我(?:自己|本人)?(?:还|并)?没(?:有)?(?:同意|答应|批准|确认)(?:[了呢啊呀。！,，\s]|$)/u.test(
            text,
          ) &&
          // A preview receipt alone doesn't explain whose consent matters.
          // Keep the model's wording if it addresses the consent boundary.
          (/(?:图纸|方案|设计|预览)(?:内容)?(?:已(?:经)?|会|可以|能|将)(?:被|为你|为您|自动|永久|一直|长期|完整)*(?:保[存留]|存档)|(?:重登|重启|重新登录).{0,8}(?:仍|还|依然)?(?:能|可以|会)(?:继续|找回|保留|恢复|看到)/u.test(
            requested.reply,
          ) ||
            /我(?:自己|本人)?(?:还|并)?(?:没(?:有)?|未)(?:同意|答应|批准|确认)/u.test(
              requested.reply,
            ) ||
            // Repeating the command name or telling the owner how to
            // approve later doesn't address their denial of consent now.
            !addressesOwnerConsent(requested.reply))
        )
          return {
            kind: "chat",
            reply:
              "你还没有同意，别人的话不能代你确认。我没有开工，图纸目前还在临时预览里，到期前可以继续修改。",
            memoryCandidates: [],
          };
        if (repeatedLocation) {
          // A request to explain a previous question must stay speech-only.
          if (publicLine !== repeatedLocation && requested.kind === "clarify") return requested;
          if (publicLine !== repeatedLocation && requested.kind === "chat")
            return { ...requested, memoryCandidates: [] };
          return {
            kind: "chat",
            memoryCandidates: [],
            reply:
              actionContext?.profile.language === "en"
                ? "I meant the side relative to a shared landmark. We may be facing different ways, so a block and a compass direction would help."
                : "我指的是相对于同一处地标的方向。咱们朝向可能不同，用一个方块和东南西北来描述会更清楚。",
          };
        }
        if (
          attempt === 0 &&
          this.isIdleDialogue(stamp) &&
          !acknowledgement &&
          !specialist &&
          priorLine?.role === "companion" &&
          publicLine === priorLine.text &&
          /[?？]/u.test(publicLine) &&
          /哪[一哪]?[侧边面]|方向|\b(?:side|direction)\b/iu.test(publicLine) &&
          /[?？]\s*$/u.test(text) &&
          dialogue.recent?.findLast((v) => v.role === "owner")?.text !== text
        ) {
          repeatedLocation = publicLine;
          nextPrompt =
            prompt +
            "\n刚才逐字重复了上个问题。请用 chat 换个说法解释你问的方向和参照物，说明怎样区分两侧。不要编造已经观察到的方块或提出行动。";
          continue;
        }
        if (freeShape && (requested.kind === "house_design" || recheckShape)) {
          // A correction of an unsupported preview can only produce speech.
          // It cannot turn into a new build, tool task, memory or permission.
          if (requested.kind === "clarify") return requested;
          if (requested.kind === "chat") return { ...requested, memoryCandidates: [] };
          if (attempt === 0) {
            recheckShape = true;
            nextPrompt =
              prompt +
              "\n你把方块图形误作住宅了。根据玩家指定的形状和尺寸，只用 chat 说明摆法或用 clarify 询问仍缺的参照。不要发起任何任务或生成预览。";
            continue;
          }
          return {
            kind: "clarify",
            question:
              actionContext?.profile.language === "en"
                ? "Which block should anchor this shape, and which way should it extend?"
                : "这个图形以哪一块为起点，往哪个方向延伸？",
          };
        }
        if (acknowledgement && actionContext && this.isIdleDialogue(stamp)) {
          const question = unresolvedMaterialChoice(actionContext);
          if (question) return { kind: "clarify", question };
        }
        if (newSizeCheck && (requested.kind !== "house_design" || requested.edit)) {
          return requested.kind === "clarify" ? requested : newSizeCheck;
        }
        if (acknowledgement === "unselected" && requested.kind !== "clarify") {
          const missingDistance =
            priorLine?.role === "companion" &&
            walkChoiceQuestion(
              priorLine.text,
              this.dependencies.mode.getProfile().language === "en",
            );
          if (missingDistance) return { kind: "clarify", question: missingDistance };
          const movement =
            "task" in requested &&
            requested.task.allowedActions.some((a) => a === "move_to" || a === "follow_owner");
          if (movement)
            return {
              kind: "clarify",
              question:
                actionContext?.profile.language === "en"
                  ? "Should I walk to you, or to a different spot? If it's elsewhere, which landmark should I use?"
                  : "我还没确定落点。是走到你身边，还是去刚才说的地方？去别处的话，请告诉我旁边的地标。",
            };
          return {
            kind: "clarify",
            question:
              actionContext?.profile.language === "en"
                ? "Which option did you mean?"
                : "刚才的选项还没定，你具体指哪一个？",
          };
        }
        if (
          requested.kind === "house_design" &&
          (mentionsHouseMarker(text) !== !!requested.marker ||
            (requested.marker && inconsistentMarkerDirection(text, requested.marker.side)))
        ) {
          if (attempt === 0 && specialist) {
            nextPrompt =
              prompt +
              "\n刚才的标记或方向和本句不符。重新读修饰标记的方位词，用它核对 marker.side。标记旁只说明房子紧挨标记。仅在明确指定标记时加顶层 marker 对象，别把它放进 changes。缺少颜色或方向有歧义请用 clarify 询问。返回完整决定。保留主人点名的房型 changes.style 和所有指定的尺寸、配件。上一次的设计字段只供核对，不代表新的要求 " +
              JSON.stringify(requested.changes) +
              (requested.marker && inconsistentMarkerDirection(text, requested.marker.side)
                ? "\n刚才错误的 side 是 " +
                  requested.marker.side +
                  "。不要重复该值。重新核对这条原话 " +
                  JSON.stringify(text)
                : "");
            continue;
          }
          return {
            kind: "clarify",
            question: "我还没确定房址。请告诉我标记的颜色和它在你哪一边。",
          };
        }
        if (requested.kind === "house_design" && !requested.edit) {
          if (inconsistentNamedStyle(text, requested.changes.style)) {
            newSizeCheck = {
              kind: "clarify",
              question:
                "这次识别的房型和你点名的款式没对上，我保留了原方案。请再说一次房型和尺寸。",
            };
            if (attempt !== 0 || !specialist) return newSizeCheck;
            nextPrompt =
              prompt +
              "\n刚才画错了房型或遗漏了房型。按原话重新填写完整的新图，changes.style 必须对应主人点名的房型。尺寸和标记不能遗漏。";
            continue;
          }
          const mismatched = newHouseSizeMismatch(requested, text);
          if (mismatched.length) {
            newSizeCheck = {
              kind: "clarify",
              question:
                "新图的" +
                mismatched.join("、") +
                "和你说的尺寸没对上。请确认宽、深、高各是多少格？",
            };
            if (attempt !== 0 || !specialist) return newSizeCheck;
            nextPrompt =
              prompt +
              "\n请重新读取本次原话，新图尺寸有遗漏或不一致。先在 changes 里逐项填写主人明确给出的 width（宽）、depth（深）、height（高）和 style（房型）。指定的标记仍放在顶层 marker 里。只可返回 edit=false 的 house_design 或 clarify，不能开工。";
            continue;
          }
        }
        if (
          recheckingEdit &&
          (requested.kind !== "house_design" ||
            !requested.edit ||
            !Object.keys(requested.changes).length)
        )
          return recheckingEdit;
        const decision =
          requested.kind === "house_design" ? resolveHouseDimensions(requested, draft) : requested;
        const refusalText =
          decision.kind === "house_design"
            ? remainingHouseRefusals(text, decision, this.houses.context())
            : text;
        // A refusal can only narrow authority. Never infer consent from it.
        if (
          (decision.kind === "house_design" || decision.kind === "rod_fishing") &&
          (mayRelayMessage(text) ||
            [
              "不想盖",
              "别盖",
              "不盖了",
              "不要盖",
              "不想建",
              "别建",
              "不要再",
              "不要钓",
              "别钓",
              "别去钓",
              "不要去钓",
              "不想钓",
              "不去钓",
              "不想再钓",
              "不用去钓",
              "只是问",
              "怎么合成",
              "怎么做",
              "配方",
              "不钓",
              "没答应",
              "不许钓",
              "取消建",
              "不用钓",
              "不需要钓",
              "先别钓",
            ].some((phrase) => refusalText.includes(phrase)))
        ) {
          return {
            kind: "chat",
            reply:
              decision.kind === "house_design"
                ? "我没有改动图纸或开工。要清除方案，可以单独发“取消建房”。"
                : "我不会下竿。",
            memoryCandidates: [],
          };
        }
        if (
          decision.kind === "house_design" &&
          requested.kind === "house_design" &&
          (draft?.status === "preview" || (draft?.status === "paused" && draft.built === 0))
        ) {
          const extra = inconsistentHouseSize(requested, text, decision, draft);
          if (extra || unchangedHouseEdit(decision, draft)) {
            recheckingEdit = extra
              ? {
                  kind: "clarify",
                  question:
                    "识别出的尺寸和你说的数字不一致，已保留原图。请再说一下要改的方向和格数。",
                }
              : sameDrawing(decision);
            if (!specialist || attempt !== 0 || specialist.houseDraft?.revision !== draft.revision)
              return recheckingEdit;
            nextPrompt =
              prompt +
              "\n" +
              (extra
                ? "上次填了主人没说的尺寸。没点名的方向一律省略，增减几格用 Delta，改成几格填绝对值。"
                : "你上次重复了当前图纸已有的设置。") +
              "只重新核对最后一句要求的修改，忽略之前已经改过的内容。只可输出 edit=true 的 house_design 和本次变化的属性。没有变化或不确定时请用 clarify。";
            continue;
          }
        }
        // Review authority is independent of which prompt produced the decision.
        // A general model turn may never dispatch construction against a pending draft.
        if (
          "task" in decision &&
          decision.task.allowedActions.includes("place_block") &&
          (this.houses.context() || refersToHouse(text) || refersToHouse(decision.task.goal))
        ) {
          return {
            kind: "clarify",
            question: this.houses.context()
              ? "房屋只能按当前预览施工。看过图纸后请单独说“确认建造”，已暂停则说“继续建造”。"
              : "没有取得可预览的房屋设计，我不会拆放方块。请告诉我需要的房型和大小。",
          };
        }
        if (specialist && "task" in decision) {
          const unsafe = decision.task.allowedActions.some((k) =>
            ["place_block", "attack_food_fish", "approach_food_fish", "fish", "dig_block"].includes(
              k,
            ),
          );
          if (unsafe || nextPrompt === prompt)
            throw Error("specialist reply must not grant general construction or fishing actions");
        }
        if (verifiedSelection)
          return { kind: "chat", reply: verifiedSelection, memoryCandidates: [] };
        if (availableMeal && decision.kind === "chat" && claimsItemHandoff(decision.reply))
          return { kind: "chat", reply: availableMeal, memoryCandidates: [] };
        // A short response to an actual exchange can carry a conversational
        // reply. The assent alone is insufficient to create a lasting memory.
        if (
          (acknowledgement === "conversation" || acknowledgement === "openChoice") &&
          this.isIdleDialogue(stamp) &&
          decision.kind === "chat" &&
          decision.memoryCandidates.length
        )
          return {
            kind: "chat",
            reply: withoutExpiredAddress(text, decision.reply, dialogue),
            memoryCandidates: [],
          };
        if (
          speechOnly &&
          decision.kind !== "clarify" &&
          !(decision.kind === "chat" && decision.memoryCandidates.length === 0)
        ) {
          return { kind: "chat", reply: "好，我们就聊天，我不动手。", memoryCandidates: [] };
        }
        const ungroundedGrant =
          decision.kind === "grant_farming_permission" &&
          decision.scope === "global" &&
          !hasGlobalFarmingEvidence(text);
        // A speech turn must not expand a social response into a physical action.
        const limitedReply =
          (acknowledgement === "conversation" || acknowledgement === "openChoice") &&
          decision.kind === "start_task" &&
          decision.task.allowedActions.every(
            (action) =>
              action === "say" || (acknowledgement === "openChoice" && action === "get_inventory"),
          ) &&
          !decision.task.resourceGoal &&
          !decision.memoryCandidates.length;
        const ungroundedReply =
          (acknowledgement === "unbound" ||
            acknowledgement === "conversation" ||
            acknowledgement === "openChoice") &&
          !limitedReply &&
          decision.kind !== "clarify" &&
          !(decision.kind === "chat" && !decision.memoryCandidates.length);
        const newTaskFromPendingReply =
          acknowledgement === "current" &&
          (decision.kind === "start_task" ||
            decision.kind === "replace_task" ||
            decision.kind === "priority_task");
        if (ungroundedGrant || ungroundedReply || newTaskFromPendingReply) {
          return { kind: "clarify", question: "你指的是哪件事？" };
        }
        if (decision.kind === "chat" && (!angular || !needsRotationReview(text, decision.reply)))
          return { ...decision, reply: withoutExpiredAddress(text, decision.reply, dialogue) };
        if (decision.kind === "clarify" && !angular)
          return {
            ...decision,
            question: withoutExpiredAddress(text, decision.question, dialogue),
          };
        if (
          angular &&
          ("task" in decision || decision.kind === "clarify" || decision.kind === "chat")
        ) {
          const clarify = {
            kind: "clarify" as const,
            question:
              decision.kind === "clarify"
                ? withoutExpiredAddress(text, decision.question, dialogue)
                : "我没能核实这次转向，你是指我自己还是设计中的物体？",
          };
          // A review can only narrow an independently authorized look_at.
          // A walk proposal can never become a turn or vice versa.
          if (
            !actionContext ||
            specialist ||
            spatialReview ||
            !this.isIdleDialogue(stamp) ||
            ("task" in decision && !narrowLookProposal(decision))
          )
            return clarify;
          const checked = await this.sendAttempt(
            "intent",
            turnReviewPrompt(text),
            stamp.generation,
            true,
            undefined,
            false,
            undefined,
            () => this.isIntentCurrent(stamp),
            stamp.threadPair,
            undefined,
            false,
            undefined,
            () => {
              timedOut = true;
              return this.handleOwnerIntentTimeout(stamp);
            },
          );
          if (timedOut) return "timeout";
          if (!checked || !this.isIntentCurrent(stamp)) return;
          const review = this.parseJson(checked.text);
          if (review && typeof review === "object" && "kind" in review && review.kind === "design")
            return {
              kind: "chat",
              reply: describeRotation(text),
              memoryCandidates: [],
            };
          // A question or a claim without a receipt can only become a
          // design comment, even if the reviewer suggests a turn.
          if (!("task" in decision)) return clarify;
          const turn = verifyTurn(text, decision.task.goal, review, actionContext.world);
          if (!turn || !this.isIdleDialogue(stamp)) return clarify;
          return {
            ...decision,
            naturalReply: null,
            relativeTurn: turn,
            task: {
              ...decision.task,
              allowedActions: ["get_state", "look_at"],
              constraints: { noHarvest: true },
            },
          };
        }
        if (actionContext && decision.kind === "start_task" && this.isIdleDialogue(stamp)) {
          const policy = restrictions(text, decision.task.constraints);
          const actions = decision.task.allowedActions.filter((key) =>
            allowedByRestrictions(key, policy),
          );
          const missing = placementMaterialQuestion(actionContext, actions);
          if (missing) return { kind: "clarify", question: missing };
          // A state read only supplies block evidence if this adapter actually
          // includes nearby blocks. Entity positions alone cannot identify a dig.
          if (!decision.task.resourceGoal) {
            const location = digReferenceQuestion(
              actionContext,
              actions,
              decision.task.allowedActions,
            );
            if (location) return { kind: "clarify", question: location };
          }
        }
        if (!reviewed && actionContext && "task" in decision) {
          // A vertical offset alone does not identify a safe landing. Do not
          // let a guessed height turn into a failed walk and owner teleport.
          if (
            decision.task.allowedActions.includes("move_to") &&
            /^(?:(?:please|just|now|okay)[, ]+)*(?:go|move|walk|step)\s+(?:up|down)\s+(?:(?:about|like|roughly|around)\s+)?(?:\d+|one|two|three|four|five|six|seven|eight)(?:\s+(?:blocks?|steps?|spaces?))?[.!]*$/iu.test(
              text.trim(),
            )
          )
            return {
              kind: "clarify",
              question:
                actionContext.profile.language === "en"
                  ? "Do you mean walking forward or backward, or changing elevation? For a height change, where is the safe landing?"
                  : "你指的是沿地面往前或往后走，还是改变高度？如果要上下走，请告诉我能落脚的平台在哪。",
            };
          const review = relativeStepReview(actionContext, decision.task.goal);
          // An incomplete offset cannot become a free-form route or a follow.
          if (
            !review &&
            decision.task.allowedActions.some((k) => k === "move_to" || k === "follow_owner") &&
            (/^(?:(?:please|now|okay|alright)[ ,]+)*(?:(?:move|go|walk|step) )?(?:to (?:the |your )?)?(?:forwards?|back(?:wards?)?|left|right|(?:the )?(?:other|opposite) direction|up|down)[.!?]*$/iu.test(
              text.trim(),
            ) ||
              ambiguousWalkingOffset(text))
          )
            return {
              kind: "clarify",
              question:
                actionContext.profile.language === "en"
                  ? "Whose heading should I use, and how many blocks should I walk?"
                  : "你希望我按谁的朝向走？请一起说一下方向和格数。",
            };
          if (review) {
            const clarify = {
              kind: "clarify" as const,
              question: "还没核实这段路的方向和距离。你想让我以自己的朝向往哪边走几格？",
            };
            if (
              attempt !== 0 ||
              decision.kind !== "start_task" ||
              !decision.task.allowedActions.includes("move_to") ||
              decision.task.allowedActions.some(
                (key) => key !== "move_to" && key !== "get_state",
              ) ||
              !this.isIdleDialogue(stamp)
            )
              return clarify;
            const check = await this.sendAttempt(
              "intent",
              review.prompt,
              stamp.generation,
              true,
              undefined,
              false,
              undefined,
              () => this.isIntentCurrent(stamp),
              stamp.threadPair,
              undefined,
              false,
              undefined,
              () => {
                timedOut = true;
                return this.handleOwnerIntentTimeout(stamp);
              },
            );
            if (timedOut) return "timeout";
            if (!check || !this.isIntentCurrent(stamp)) return;
            const step = review.verify(check.text);
            if (!step) return clarify;
            reviewed = { raw: result.text, step };
          }
        }
        if (reviewed) {
          if (
            attempt !== 0 ||
            reviewed.raw !== result.text ||
            decision.kind !== "start_task" ||
            decision.task.resourceGoal ||
            decision.task.goalMode ||
            decision.memoryCandidates.length ||
            decision.task.allowedActions.some((k) => k !== "move_to" && k !== "get_state") ||
            !decision.task.allowedActions.includes("move_to") ||
            !this.isIdleDialogue(stamp)
          )
            return { kind: "clarify", question: "这次是只让我按自己的朝向走一格吗？" };
          return {
            ...decision,
            naturalReply: null,
            relativeStep: reviewed.step,
            task: {
              ...decision.task,
              // State reads are mandatory safety checks for this straight walk.
              // Disclose and authorize them before starting, even if the model
              // proposed just the move. Never expand the set of world changes.
              allowedActions: ["get_state", "move_to"],
              constraints: { ...decision.task.constraints, walkOnly: true, noHarvest: true },
            },
          };
        }
        return decision;
      } catch {
        if (reviewed)
          return {
            kind: "clarify",
            question: "我还没核实这一步的移动范围。你想让我往哪边走一格？",
          };
        if (newSizeCheck) return newSizeCheck;
        if (recheckingEdit) return recheckingEdit;
        if (
          specialist &&
          mentionsHouseMarker(text) &&
          parsed &&
          typeof parsed === "object" &&
          "kind" in parsed &&
          parsed.kind === "house_design"
        ) {
          if (attempt !== 0)
            return {
              kind: "clarify",
              question:
                "我没能核对标记和房屋参数，图纸没有改动。请再说一次标记的方向、颜色和房型。",
            };
          nextPrompt =
            prompt +
            "\n刚才的房屋预览格式有误。顶层仅允许 kind、edit、changes 和 marker。marker 严格只允许 color、side 两个字段，禁止 position、坐标等其他字段。请复核方位，缺少必要信息时用 clarify。";
          continue;
        }
        if (
          parsed &&
          typeof parsed === "object" &&
          "kind" in parsed &&
          parsed.kind === "house_design" &&
          "edit" in parsed &&
          parsed.edit === true
        ) {
          recheckingEdit = {
            kind: "clarify",
            question: "图纸修改的参数有冲突。请再说一下要改哪一处。",
          };
          if (!specialist?.houseDraft || attempt !== 0) return recheckingEdit;
          nextPrompt =
            prompt +
            "\n只修正本次图纸修改的格式。必须为 house_design 且 edit=true，同一方向只能给绝对数或增减量中的一种。";
          continue;
        }
        nextPrompt = specialist
          ? prompt +
            "\n上次格式错误。房屋预览只返回 house_design 和 edit、changes，钓鱼只返回 rod_fishing 和 recipient。不能附加 task、naturalReply 或说明。不执行时只返回 chat 或 clarify。"
          : repairIntentShape(parsed);
      }
    }
    if (!this.isIntentCurrent(stamp)) return undefined;
    try {
      await this.logger.error("intent_invalid_structure", { code: "invalid_structure" });
    } catch {
      // Diagnostic observers cannot suppress the fixed clarification.
    }
    if (this.isIntentCurrent(stamp)) {
      this.noteModelFailure(undefined, "invalid");
      await this.sendOwnerReply(intentClarificationMessage, stamp);
    }
    return undefined;
  }

  private async persistIntentMemories(
    memoryCandidates: readonly IntentMemoryCandidate[],
    ownerText: string,
    stamp: IntentStamp,
  ): Promise<void> {
    const candidates = memoryCandidates
      .filter(shouldSaveAutomaticMemory)
      .map((candidate) => ({ ...candidate }));
    if (candidates.length === 0) return;
    await this.dependencies.memories.addBatch(candidates, () => this.isIntentCurrent(stamp), {
      ownerText,
    });
  }

  private isIntentCurrent(stamp: IntentStamp, contextEpoch = stamp.contextEpoch): boolean {
    if (
      contextEpoch !== this.memoryReset ||
      !this.isCurrent(stamp.generation) ||
      stamp.messageSequence !== this.messageSequence ||
      stamp.worldGeneration !== this.worldGeneration
    ) {
      return false;
    }
    try {
      return stamp.ownerRevision === (this.dependencies.ownerIdentity?.snapshot().revision ?? 0);
    } catch {
      return false;
    }
  }

  private async captureIntentStamp(
    questionReceipt: Omit<TrustedQuestionAnswer, "kind"> | null = null,
    recent: readonly RecentDialogueLine[] = this.recentDialogue.snapshot(Date.now()),
    admit?: () => void,
    recalled: readonly RecentDialogueLine[] = [],
    ownerReceipt?: IntentStamp["ownerReceipt"],
    designColours?: IntentStamp["designColours"],
    designAnimal?: IntentStamp["designAnimal"],
    readFigure?: IntentStamp["readFigure"],
  ): Promise<IntentStamp> {
    const contextEpoch = this.memoryReset;
    const messageSequence = this.messageSequence;
    const ownerRevision = this.dependencies.ownerIdentity?.snapshot().revision ?? 0;
    const worldGeneration = this.worldGeneration;
    const taskLease = this.dependencies.taskController.current()?.lease ?? null;
    const taskLeaseAtDispatch =
      taskLease === null
        ? null
        : Object.freeze({ id: taskLease.id, startedAt: taskLease.startedAt });
    const farmingPermissionEpochAtDispatch = this.farmingPermissionCoordinator.pendingEpoch();
    await this.modelSwitchTail;
    // Until a pending model switch settles only the latest batch is eligible.
    if (messageSequence === this.messageSequence && contextEpoch === this.memoryReset) admit?.();
    await this.refreshMemoryThreads();
    let memoryRevision: number | undefined;
    if (this.dependencies.memories instanceof ScopedMemoryStore) {
      try {
        memoryRevision = (await this.dependencies.memories.export()).revision;
      } catch (error) {
        // Direct owner turns need a current stamp to report the read failure.
        // Other callers must never resume a task without a valid revision.
        if (!ownerReceipt) throw error;
      }
    }
    const threadPair = this.currentThreadPair();
    if (!threadPair) throw new Error("Companion model authority is unavailable");
    return Object.freeze({
      recent,
      ...(recalled.length ? { recalled } : {}),
      ...(designColours?.length ? { designColours } : {}),
      ...(designAnimal ? { designAnimal } : {}),
      ...(readFigure ? { readFigure } : {}),
      contextEpoch,
      questionReceipt,
      ...(memoryRevision === undefined ? {} : { memoryRevision }),
      generation: this.generation,
      messageSequence,
      ownerRevision,
      worldGeneration,
      taskLeaseAtDispatch,
      ...(ownerReceipt ? { ownerReceipt } : {}),
      farmingPermissionEpochAtDispatch,
      threadPair,
    });
  }

  private isTaskDecisionCurrent(
    decision: TaskControlDecision,
    stamp: IntentStamp,
    completedHandoff?: CompletedTaskHandoff,
  ): boolean {
    if (!this.isIntentCurrent(stamp)) return false;
    if (completedHandoff !== undefined) {
      return decision.kind === "replace_task" && completedHandoff.isCurrent();
    }
    if (decision.kind === "start_task") return true;
    const currentLease = this.dependencies.taskController.current()?.lease ?? null;
    if (stamp.taskLeaseAtDispatch === null || currentLease === null) {
      return stamp.taskLeaseAtDispatch === null && currentLease === null;
    }
    return sameTaskLease(stamp.taskLeaseAtDispatch, currentLease);
  }

  private async applyTaskDecision(
    decision: TaskControlDecision,
    text: string,
    stamp: IntentStamp,
  ): Promise<void> {
    const completedHandoff =
      decision.kind === "replace_task" &&
      stamp.taskLeaseAtDispatch !== null &&
      stamp.questionReceipt === null &&
      this.suspendedTaskGoals.length === 0 &&
      !this.isWaitingForOwner()
        ? this.dependencies.taskController.captureCompletedTaskHandoff(stamp.taskLeaseAtDispatch)
        : undefined;
    if (!this.isTaskDecisionCurrent(decision, stamp, completedHandoff)) return;
    if (this.worldInvalidated) {
      if (decision.kind !== "start_task" || !this.canAcceptFreshWorldInvalidatedOwnerTurn()) {
        return;
      }
      this.worldInvalidated = false;
      this.dependencies.mode.resume();
      try {
        await this.persist();
      } catch {
        await this.restoreWorldFenceAfterRejectedActivation();
        return;
      }
      if (!this.isTaskDecisionCurrent(decision, stamp, completedHandoff)) {
        await this.restoreWorldFenceAfterRejectedActivation();
        return;
      }
    }
    if (decision.kind === "stop_task") {
      this.revokeCurrentTask("owner_stop");
      this.clearSuspendedTaskGoals("owner stop");
      this.unfinishedTaskSummary = null;
      if (this.isIntentCurrent(stamp)) await this.persist();
      if (decision.reply && this.isIntentCurrent(stamp)) {
        await this.sendOutcomeReply(decision.reply, stamp.generation, false);
      }
      return;
    }

    let decisionForExecution: ValidatedTaskDecision = decision;
    const priority = decision.kind === "priority_task";
    if (priority && !this.dependencies.taskController.current()) {
      this.clearSuspendedTaskGoals("priority task without parent");
      return;
    }
    const suspendParent = priority && !goalWithdrawal(text);
    const replaces =
      decision.kind === "start_task" ||
      decision.kind === "replace_task" ||
      (priority && !suspendParent);

    if (
      completedHandoff === undefined &&
      replaces &&
      (this.dependencies.taskController.current() !== null || this.autonomousRequestCount > 0)
    ) {
      this.revokeCurrentTask("owner_stop");
      this.clearSuspendedTaskGoals("task replaced");
      this.unfinishedTaskSummary = null;
      if (this.isIntentCurrent(stamp)) await this.persist();
      if (!this.isIntentCurrent(stamp)) return;
    }
    if (decision.kind === "continue_task") {
      const currentTask = this.dependencies.taskController.current();
      if (!currentTask) {
        const recoveredIntentOnlyGoal =
          this.unfinishedTaskSummary === null ? null : this.dependencies.mode.snapshot().taskId;
        if (recoveredIntentOnlyGoal === null) {
          await this.sendOutcomeReply(
            "当前没有可继续的任务，请说明要开始的新任务。",
            stamp.generation,
            false,
          );
          return;
        }
        if (!isSameRecoveredGoal(recoveredIntentOnlyGoal, decision.task.goal)) {
          await this.sendOutcomeReply(
            "继续请求与恢复任务不一致，请明确替换任务。",
            stamp.generation,
            false,
          );
          return;
        }
        decisionForExecution = { ...decision, kind: "start_task" };
      } else {
        const proposed = decision.task.resourceGoal;
        const previous = currentTask.disclosure.resourceGoal;
        const quantity = previous ? countInstruction(text) : null;
        const unexpectedChange =
          previous && proposed && previous.count !== proposed.count && !quantity;
        if (!canReuseTaskAuthority(decision, currentTask) || unexpectedChange) {
          await this.sendOutcomeReply(
            "继续请求超出当前任务权限，请明确替换任务。",
            stamp.generation,
            false,
          );
          return;
        }
        this.interruptExecutionTurn();
        const requested = restrictions(text, decision.task.constraints);
        if (requested.noHarvest || requested.walkOnly) {
          this.dependencies.confirmations.clearGameActions();
          this.dependencies.actionQueue.cancelTask(currentTask.lease, "owner narrowed task");
          this.dependencies.taskController.restrict(
            currentTask.lease,
            stamp.messageSequence,
            requested,
          );
          if (requested.walkOnly) this.walkOnlyLease = taskLeaseKey(currentTask.lease);
        }
        if (previous && quantity) {
          this.dependencies.confirmations.clearGameActions();
          const progress = await this.verifyCompletedResourceGoal(currentTask, stamp);
          if (!this.isTaskDecisionCurrent(decision, stamp)) return;
          const edit =
            proposed && revisedCount(text, proposed.count, progress?.verification.verifiedCount);
          if (!edit) {
            this.revokeCurrentTask("owner_stop");
            this.clearSuspendedTaskGoals("ambiguous resource correction");
            this.unfinishedTaskSummary = null;
            await this.persist();
            if (this.isIntentCurrent(stamp))
              await this.sendOutcomeReply(
                "我先停下了。请核对背包，再说明总共要多少。",
                stamp.generation,
                false,
              );
            return;
          }
          const revisingCraft = previous.origin === "self_craft" && edit.total !== previous.count;
          // Verification drained the queue. Hand off the exact live scope in the
          // same synchronous section as the quantity edit, before any persistence.
          const scope = revisingCraft ? this.liveCraftScope(currentTask) : undefined;
          const revised = this.dependencies.taskController.restrict(
            currentTask.lease,
            stamp.messageSequence,
            requested,
            edit.total,
          );
          if (revisingCraft && (!scope || !this.bindResourceGoalEvidence(revised, scope))) {
            if (!this.isTaskDecisionCurrent(decision, stamp)) return;
            this.revokeCurrentTask("owner_stop");
            this.clearSuspendedTaskGoals("unverified craft revision");
            this.unfinishedTaskSummary = null;
            await this.persist();
            if (this.isIntentCurrent(stamp))
              await this.sendOutcomeReply(
                "我无法核实改数量前的制作记录，先停下了，避免重复制作。",
                stamp.generation,
                false,
              );
            return;
          }
          if (this.taskExperience) this.taskExperience.goal = { ...previous, count: edit.total };
          // A disconnect can interrupt the replan before its first outcome replaces the old goal.
          const goal = revised.disclosure.goal;
          const summary = JSON.stringify({ goal });
          if (this.unfinishedTaskSummary !== null && this.unfinishedTaskSummary !== summary) {
            this.unfinishedTaskSummary = summary;
            const mode = this.dependencies.mode.snapshot();
            if (!mode.paused && mode.taskId !== null && mode.taskId !== goal)
              this.dependencies.mode.startTask(goal);
            await this.persist();
            if (!this.isTaskDecisionCurrent(decision, stamp)) return;
          }
          text +=
            "\n已核对当前进度，修订后总数 " +
            edit.total +
            "，还需 " +
            edit.additionalCount +
            "。只补缺口，保留原限制与维护责任。";
        }
      }
    }
    if (suspendParent) {
      const currentTask = this.dependencies.taskController.current();
      if (currentTask) {
        this.interruptExecutionTurn();
        this.dependencies.confirmations.clearGameActions();
        const prior = this.dependencies.taskController.restrict(
          currentTask.lease,
          currentTask.constraints?.sourceTurn ?? stamp.messageSequence,
          {
            walkOnly: this.walkOnlyLease === taskLeaseKey(currentTask.lease),
            noHarvest: false,
          },
        );
        const constraints = remainingConstraints(
          prior.constraints!,
          this.dependencies.taskController.budgetSnapshot(),
          Date.now(),
        );
        if (constraints) {
          const modeCurrent = this.dependencies.mode.captureSessionAuthorityEpoch();
          this.suspendedTaskGoals.push({
            priorityTurn: stamp.messageSequence,
            sessionCurrent: (child) =>
              child.generation === stamp.generation &&
              child.worldGeneration === stamp.worldGeneration &&
              child.ownerRevision === stamp.ownerRevision &&
              modeCurrent(),
            constraints,
            taskLease: Object.freeze({ ...currentTask.lease }),
            disclosure: cloneTaskDisclosure(currentTask.disclosure),
          });
          this.preservedTerminal = {
            leaseKey: taskLeaseKey(currentTask.lease),
            reason: "owner_stop",
          };
        }
        this.dependencies.taskController.stop("owner_stop");
        this.dependencies.budget.end();
        this.dependencies.mode.completeTask();
      }
    }

    if (completedHandoff && !this.isTaskDecisionCurrent(decision, stamp, completedHandoff)) return;
    // A second revocation may arrive while the new task is preparing its first snapshot.
    const preparation = priority
      ? { isCurrent: this.dependencies.taskController.captureAuthorityEpoch() }
      : completedHandoff;
    this.queueValidatedTask(decisionForExecution, text, stamp, undefined, preparation);
  }

  private canAcceptFreshWorldInvalidatedOwnerTurn(): boolean {
    return (
      this.worldInvalidated &&
      !this.ownerPaused &&
      this.unfinishedTaskSummary === null &&
      this.dependencies.taskController.current() === null
    );
  }

  private async restoreWorldFenceAfterRejectedActivation(): Promise<void> {
    this.worldInvalidated = true;
    this.dependencies.mode.pause();
    try {
      await this.persist();
    } catch (error) {
      await this.logger.error("world_fence_restore_failed", { code: errorName(error) });
    }
  }

  private async resumeAfterPreference(stamp: IntentStamp, session: () => boolean): Promise<void> {
    const lease = stamp.taskLeaseAtDispatch;
    if (!lease) return;
    // A preference acknowledgement is local. Replan only from a fresh stamp,
    // never from model output belonging to the retired context.
    const contextEpoch = this.memoryReset;
    const current = () =>
      this.isIntentCurrent(stamp, contextEpoch) &&
      session() &&
      this.codexHealthy &&
      !this.dependencies.mode.snapshot().paused &&
      this.dependencies.taskController.isLeaseLive(lease) &&
      !this.hasPendingOwnerDecision();
    if (!current()) return;
    this.interruptExecutionTurn();
    if (!(await this.waitForSafeHandoff(current))) return;
    await this.dependencies.actionRunner.waitForIdle();
    if (!current()) return;

    // A preference write retires the previous model context. Only the original
    // task may continue, after physical cleanup and a fresh observation.
    const fresh = await this.captureIntentStamp();
    if (
      !current() ||
      !fresh.taskLeaseAtDispatch ||
      !sameTaskLease(lease, fresh.taskLeaseAtDispatch)
    )
      return;
    this.dependencies.actionQueue.cancelPendingPhysicalActions(lease, "preference replan");
    this.queueCurrentTaskReplan(fresh, { isCurrent: current });
  }

  private queueCurrentTaskReplan(stamp: IntentStamp, preparation?: CompletedTaskHandoff): void {
    const task = this.dependencies.taskController.current();
    if (
      !task ||
      stamp.taskLeaseAtDispatch === null ||
      !sameTaskLease(task.lease, stamp.taskLeaseAtDispatch)
    ) {
      return;
    }
    this.interruptExecutionTurn();
    const allowedActions = task.disclosure.expectedActions.filter(
      (action): action is ToolActionKind =>
        (TOOL_ACTION_KINDS as readonly string[]).includes(action),
    );
    this.queueValidatedTask(
      {
        kind: "continue_task",
        naturalReply: null,
        task: {
          goal: task.disclosure.goal,
          ...(task.disclosure.resourceGoal === undefined
            ? {}
            : { resourceGoal: { ...task.disclosure.resourceGoal } }),
          ...(task.disclosure.goalMode === undefined ? {} : { goalMode: task.disclosure.goalMode }),
          allowedActions,
          requestedLimits: { ...task.disclosure.limits },
        },
        memoryCandidates: [],
      },
      `主人消息已处理，请重新观察当前世界并规划当前目标：${task.disclosure.goal}`,
      stamp,
      undefined,
      preparation,
    );
  }

  private queueFarmingPermissionReplan(
    stamp: IntentStamp,
    context: string,
    interruptActiveTurn = true,
    executionFeedback?: CompanionExecutionFeedback,
  ): Promise<void> {
    const task = this.dependencies.taskController.current();
    if (
      !task ||
      stamp.taskLeaseAtDispatch === null ||
      !sameTaskLease(task.lease, stamp.taskLeaseAtDispatch)
    ) {
      return Promise.resolve();
    }
    if (this.isWaitingForOwner()) {
      this.deferredQuestionReplan = {
        taskId: task.id,
        context,
        ...(executionFeedback === undefined ? {} : { executionFeedback }),
      };
      return Promise.resolve();
    }
    if (interruptActiveTurn) this.interruptExecutionTurn();
    if (this.pendingPlanting && sameTaskLease(task.lease, this.pendingPlanting.lease)) {
      if (this.farmingPermissionCoordinator.isPending()) return Promise.resolve();
      context = this.pendingPlanting.text;
      stamp = {
        ...stamp,
        routine:
          this.dependencies.farmingPreference.snapshot().status === "allowed"
            ? "resumePlant"
            : "stopPlant",
      };
      this.pendingPlanting = undefined;
    }
    const allowedActions = task.disclosure.expectedActions.filter(
      (action): action is ToolActionKind =>
        (TOOL_ACTION_KINDS as readonly string[]).includes(action),
    );
    return this.queueValidatedTask(
      {
        kind: "continue_task",
        naturalReply: null,
        task: {
          goal: task.disclosure.goal,
          ...(task.disclosure.resourceGoal === undefined
            ? {}
            : { resourceGoal: { ...task.disclosure.resourceGoal } }),
          ...(task.disclosure.goalMode === undefined ? {} : { goalMode: task.disclosure.goalMode }),
          allowedActions,
          requestedLimits: { ...task.disclosure.limits },
        },
        memoryCandidates: [],
      },
      context,
      stamp,
      executionFeedback,
    );
  }

  private async queueFarmingPermissionReplanFromCurrent(context: string): Promise<void> {
    await this.queueExecutionReplanFromCurrent(context);
  }

  private async queueExecutionReplanFromCurrent(
    context: string,
    interruptActiveTurn = true,
    executionFeedback?: CompanionExecutionFeedback,
    completedBatch?: Readonly<TaskLease>,
  ): Promise<void> {
    if (!this.running || this.dependencies.taskController.current() === null) return;
    if (this.isWaitingForOwner()) {
      this.deferredQuestionReplan = {
        taskId: this.dependencies.taskController.current()!.id,
        context,
        ...(executionFeedback === undefined ? {} : { executionFeedback }),
      };
      return;
    }
    try {
      const stamp = await this.captureIntentStamp();
      if (!this.isIntentCurrent(stamp)) return;
      if (
        completedBatch &&
        (!stamp.taskLeaseAtDispatch || !sameTaskLease(completedBatch, stamp.taskLeaseAtDispatch))
      )
        return;
      await this.queueFarmingPermissionReplan(
        completedBatch ? { ...stamp, completedBatch } : stamp,
        context,
        interruptActiveTurn,
        executionFeedback,
      );
    } catch (error) {
      await this.logger.error("execution_replan_failed", { code: errorName(error) });
    }
  }

  private queueExecutionReplanAfterModelInterruption(taskLease: Readonly<TaskLease>): void {
    const task = this.dependencies.taskController.current();
    if (!this.running || !task || !sameTaskLease(task.lease, taskLease)) return;
    this.pendingExecutionReplans += 1;
    void this.queueExecutionReplanFromCurrent(
      "上一执行回合达到运行时边界，请先重新观察当前世界和剩余累计预算，再继续当前目标。不得复用旧坐标。",
      false,
    ).finally(() => {
      this.pendingExecutionReplans -= 1;
    });
  }

  private queueExecutionReplanAfterModelOverload(taskLease: Readonly<TaskLease>): boolean {
    const task = this.dependencies.taskController.current();
    if (
      !this.running ||
      !task ||
      !sameTaskLease(task.lease, taskLease) ||
      this.modelRetryTimer !== undefined
    ) {
      return false;
    }
    const delay = modelOverloadRetryDelaysMs[this.consecutiveModelOverloadFailures];
    if (delay === undefined) return false;
    this.consecutiveModelOverloadFailures += 1;
    this.pendingExecutionReplans += 1;
    this.modelRetryPending = true;
    try {
      const timer = this.setModelRetryTimer(() => {
        if (this.modelRetryTimer !== timer) return;
        this.modelRetryTimer = undefined;
        this.modelRetryPending = false;
        const current = this.dependencies.taskController.current();
        if (!this.running || !current || !sameTaskLease(current.lease, taskLease)) {
          this.pendingExecutionReplans -= 1;
          return;
        }
        void this.queueExecutionReplanFromCurrent(
          "模型服务端暂时繁忙，请在短暂等待后重新观察当前世界和剩余累计预算，再继续当前目标。不得复用旧坐标。",
          false,
        ).finally(() => {
          this.pendingExecutionReplans -= 1;
        });
      }, delay);
      this.modelRetryTimer = timer;
      (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
      return true;
    } catch {
      this.modelRetryPending = false;
      this.pendingExecutionReplans -= 1;
      this.consecutiveModelOverloadFailures -= 1;
      return false;
    }
  }

  private clearScheduledModelRetry(): void {
    if (this.modelRetryTimer === undefined) return;
    this.clearModelRetryTimer(this.modelRetryTimer);
    this.modelRetryTimer = undefined;
    if (this.modelRetryPending) {
      this.modelRetryPending = false;
      this.pendingExecutionReplans -= 1;
    }
  }

  private queueBlockerReply(lease: TaskLease, kind?: "fish" | "harvest"): string | undefined {
    if (!this.queueBlockers.size) return;
    const key = taskLeaseKey(lease);
    const items = this.dependencies.actionQueue.snapshot().items;
    let latest = -1;
    let reply: string | undefined;
    for (const [type, blocker] of this.queueBlockers) {
      if (blocker.leaseKey !== key || (kind && kind !== type)) continue;
      const index = items.findIndex((item) => item.id === blocker.itemId);
      if (index <= latest) continue;
      // A move or equipment change is not proof of a catch. Also account for
      // successes earlier in the same batch as a new failure.
      if (
        items
          .slice(index + 1)
          .some(
            (item) =>
              item.status === "completed" &&
              (type === "fish"
                ? item.kind === "fish"
                : item.kind === "harvest_crop" || item.kind === "plant_crop"),
          )
      )
        continue;
      latest = index;
      reply = blocker.reply;
    }
    return reply;
  }

  private async queueExecutionReplanFromRunner(event: QueueRunnerEvent): Promise<void> {
    const task = this.dependencies.taskController.current();
    if (!task || !sameTaskLease(task.lease, event.taskLease)) return;
    if (event.kind !== "batch_completed") this.simpleWalk = undefined;
    const recallItem = this.pendingNavigationRecall;
    this.pendingNavigationRecall = undefined;
    if (
      event.kind === "action_failed" &&
      recallItem !== undefined &&
      this.dependencies.actionQueue
        .snapshot()
        .items.some(
          (item) =>
            item.id === recallItem && item.status === "failed" && item.reason === event.reason,
        )
    ) {
      if (this.dependencies.taskController.isLeaseLive(task.lease))
        await this.recallOwner("blocked");
      return;
    }
    if (event.kind === "confirmation_required") {
      const pending = this.dependencies.confirmations.inspectGameAction(
        event.confirmationId,
        task.lease,
      );
      if (!pending.ok) return;
      this.queuedConfirmations.set(event.confirmationId, event.itemId);
      this.queuedConfirmationGeneration += 1;
      this.interruptExecutionTurn();
      this.unfinishedTaskSummary = JSON.stringify({ goal: task.disclosure.goal });
      this.dependencies.mode.startTask(task.disclosure.goal);
      // The rest of a batch was planned before the wait. Reobserve after approval.
      this.dependencies.actionQueue.cancelWaiting(task.lease, "replan after confirmation");
      const action = pending.action;
      const target =
        action.kind === "move_to"
          ? `长途步行到（${action.position.x}, ${action.position.y}, ${action.position.z}）`
          : `执行 ${action.kind}`;
      this.transcript.append(
        "companion",
        `要我${target}吗？请在两分钟内输入 !allow ${event.confirmationId} 同意，或 !deny ${event.confirmationId} 取消。`,
      );
      await Promise.all([this.persist(), this.say("这一步需要你确认，请在白百合桌面查看详情。")]);
      return;
    }
    if (
      event.kind === "action_failed" ||
      event.kind === "budget_boundary" ||
      event.kind === "world_stale"
    ) {
      this.dependencies.actionQueue.cancelPendingPhysicalActions(
        task.lease,
        "discarded before observation replan",
      );
    }
    const context =
      event.kind === "batch_completed"
        ? "上一批次已完成，请先观察当前世界再规划下一组动作。"
        : event.kind === "action_failed"
          ? "动作批次失败，请先观察当前世界再决定安全的下一步。"
          : event.kind === "world_stale"
            ? "世界观察已过期，请先重新观察后规划。"
            : "预算边界已到，请重新观察并在允许的范围内决定是否继续。";
    const latestFailure =
      event.kind === "action_failed"
        ? [...this.dependencies.actionQueue.snapshot().items]
            .reverse()
            .find((item) => item.status === "failed")
        : undefined;
    const action = latestFailure?.kind;
    if (event.kind === "action_failed" && latestFailure) {
      const legacy =
        (action === "harvest_crop" || action === "dig_block") &&
        event.reason === "RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED";
      const reply = legacy
        ? legacyMaintenanceReviewMessage
        : action === "fish"
          ? fishingFailureReply(event.reason)
          : undefined;
      if (reply) {
        const kind = legacy ? "harvest" : "fish";
        if (this.queueBlockers.get(kind)?.itemId === latestFailure.id) return;
        const repeated = this.queueBlockerReply(task.lease, kind) !== undefined;
        this.queueBlockers.set(kind, {
          leaseKey: taskLeaseKey(task.lease),
          itemId: latestFailure.id,
          reply,
        });
        if (repeated) {
          const error = new Error();
          error.name = legacy ? "LegacyHarvestBlocked" : "FishingSiteUnavailable";
          await this.failTaskOnly(this.generation, error);
          return;
        }
      } else if (action === "fish") {
        this.queueBlockers.delete("fish");
      }
    }
    const executionFeedback =
      event.kind === "action_failed" &&
      action !== undefined &&
      (GAME_ACTION_KINDS as readonly string[]).includes(action)
        ? {
            lastActionFailure: {
              action: action as GameAction["kind"],
              reason: event.reason,
            },
            ...(isUnresolvedEquipmentFailureReason(event.reason)
              ? { requiredNextBatchFirstAction: "equip_item" as const }
              : {}),
          }
        : undefined;
    this.pendingExecutionReplans += 1;
    try {
      await this.queueExecutionReplanFromCurrent(
        context,
        event.kind !== "batch_completed",
        executionFeedback,
        event.kind === "batch_completed" ? event.taskLease : undefined,
      );
    } finally {
      this.pendingExecutionReplans -= 1;
    }
  }

  private beginFarmingPermissionRequest(plotSummary: string): boolean {
    if (
      this.dependencies.farmingPreference.snapshot().status !== "unknown" ||
      this.farmingPermissionCoordinator.isPending()
    ) {
      return false;
    }
    const context = this.queueExecutionContext();
    if (!context) return false;
    this.dependencies.actionRunner.suspend(context.taskLease, "farming permission requested");
    const result = this.farmingPermissionCoordinator.request({
      plotSummary,
      requestedAt: Date.now(),
    });
    void result
      .then((permissionResult) => this.handleFarmingPermissionResult(permissionResult, context))
      .catch((error: unknown) =>
        this.logger.error("farming_permission_result_failed", { code: errorName(error) }),
      );
    return true;
  }

  observeMatureWheatSearch(observation: {
    readonly taskLease: TaskLease;
    readonly worldGeneration: number;
  }): void {
    const fallback = this.farmingTimeoutFallback;
    const task = this.dependencies.taskController.current();
    if (
      !fallback ||
      fallback.worldGeneration !== observation.worldGeneration ||
      !sameTaskLease(fallback.taskLease, observation.taskLease) ||
      !task ||
      !sameTaskLease(task.lease, observation.taskLease) ||
      this.worldGeneration !== observation.worldGeneration
    ) {
      return;
    }
    fallback.observedMatureWheat = true;
  }

  isActionAllowedForTimeoutFallback(input: {
    readonly taskLease: TaskLease;
    readonly worldGeneration: number;
    readonly action: GameAction;
  }): boolean {
    if (!this.timeoutFallbackRequiresMatureWheat(input.taskLease, input.worldGeneration)) {
      return true;
    }
    return (
      input.action.kind !== "wait" &&
      input.action.kind !== "till_soil" &&
      input.action.kind !== "plant_crop"
    );
  }

  isDirectActionAllowedForFarmingPermission(input: {
    readonly taskLease: TaskLease;
    readonly worldGeneration: number;
    readonly action: GameAction;
  }): boolean {
    const task = this.dependencies.taskController.current();
    const forbidden =
      input.action.kind === "wait" ||
      input.action.kind === "till_soil" ||
      input.action.kind === "plant_crop";
    if (
      forbidden &&
      this.farmingPermissionCoordinator.isPending() &&
      task !== null &&
      sameTaskLease(task.lease, input.taskLease)
    ) {
      return false;
    }
    return this.isActionAllowedForTimeoutFallback(input);
  }

  private timeoutFallbackRequiresMatureWheat(
    taskLease: TaskLease,
    worldGeneration: number,
  ): boolean {
    const fallback = this.farmingTimeoutFallback;
    return (
      fallback !== undefined &&
      sameTaskLease(fallback.taskLease, taskLease) &&
      fallback.worldGeneration === worldGeneration
    );
  }

  private clearTimeoutFallback(taskLease: TaskLease, worldGeneration: number): void {
    if (this.timeoutFallbackRequiresMatureWheat(taskLease, worldGeneration)) {
      this.farmingTimeoutFallback = undefined;
    }
  }

  private async handleFarmingPermissionResult(
    result: FarmingPermissionResult,
    request: { readonly taskLease: TaskLease; readonly worldGeneration: number },
  ): Promise<void> {
    if (result !== "timeout" && result !== "failed") return;
    if (result === "timeout") {
      const task = this.dependencies.taskController.current();
      if (
        !task ||
        !sameTaskLease(task.lease, request.taskLease) ||
        this.worldGeneration !== request.worldGeneration
      ) {
        return;
      }
      this.dependencies.actionQueue.cancelPendingPhysicalActions(
        task.lease,
        "farming permission timeout",
      );
      this.farmingTimeoutFallback = {
        taskLease: { ...task.lease },
        worldGeneration: this.worldGeneration,
        observedMatureWheat: false,
      };
    }
    await this.queueFarmingPermissionReplanFromCurrent(farmingFallbackConstraint);
  }

  private queueValidatedTask(
    decision: ValidatedTaskDecision,
    ownerText: string,
    stamp: IntentStamp,
    executionFeedback?: CompanionExecutionFeedback,
    completedHandoff?: CompletedTaskHandoff,
  ): Promise<void> {
    const queued = this.executionTurnTail
      .catch(() => undefined)
      .then(() =>
        this.startValidatedTask(decision, ownerText, stamp, executionFeedback, completedHandoff),
      )
      .catch((error: unknown) =>
        this.logger.error("companion_task_turn_failed", { code: errorName(error) }),
      );
    this.executionTurnTail = queued;
    return queued;
  }

  private clearSuspendedTaskGoals(reason: string): void {
    this.preservedTerminal = undefined;
    for (const suspended of this.suspendedTaskGoals.splice(0)) {
      this.dependencies.actionQueue.cancelTask(suspended.taskLease, reason);
    }
  }

  private async resumeLatestSuspendedGoal(child: ActiveTask, stamp: IntentStamp): Promise<void> {
    const suspended = this.suspendedTaskGoals.at(-1);
    if (!suspended || !child.constraints || suspended.childGoalId !== child.constraints.goalId)
      return;
    const completion = this.dependencies.taskController.captureCompletedTaskHandoff(child.lease);
    const current = () =>
      !!completion?.isCurrent() &&
      suspended.sessionCurrent(stamp) &&
      this.isIntentCurrent(stamp) &&
      suspended.constraints.expiresAt > Date.now() &&
      !this.worldInvalidated &&
      !this.dependencies.mode.snapshot().paused;
    if (!current()) {
      this.clearSuspendedTaskGoals("invalid priority completion");
      return;
    }
    this.suspendedTaskGoals.pop();
    this.dependencies.actionQueue.cancelTask(suspended.taskLease, "priority task replan");
    const allowedActions = suspended.disclosure.expectedActions.filter(
      (action): action is ToolActionKind =>
        (TOOL_ACTION_KINDS as readonly string[]).includes(action),
    );
    await this.startValidatedTask(
      {
        kind: "start_task",
        naturalReply: null,
        task: {
          goal: suspended.disclosure.goal,
          ...(suspended.disclosure.resourceGoal === undefined
            ? {}
            : { resourceGoal: { ...suspended.disclosure.resourceGoal } }),
          ...(suspended.disclosure.goalMode === undefined
            ? {}
            : { goalMode: suspended.disclosure.goalMode }),
          allowedActions,
          requestedLimits: {
            ...suspended.constraints.remaining,
            maxDurationMs: suspended.constraints.expiresAt - Date.now(),
          },
        },
        memoryCandidates: [],
      },
      `优先帮助任务已完成，${suspended.constraints.walkOnly ? "保留步行限制，" : ""}请重新观察当前世界并规划原目标：${suspended.disclosure.goal}`,
      stamp,
      undefined,
      { isCurrent: current },
      suspended.constraints,
    );
  }

  private readonly executionFailureNotices = {
    limits: "没能读取任务限制，已停止。请检查白百合的任务限制设置后再试。",
    world: "没能读取游戏状态，已停止。请检查白百合是否仍在当前世界里。",
    memory: "没能读写本地记忆，已停止。请检查白百合数据目录的读写权限。",
    maintenance: "没能核实补种记录，已停止。请在白百合里检查补种记录后再试。",
    permission: "没能核实当前存档、主人在线状态或操作权限，已停止。",
    preparation: "没能准备好这次任务，已停止。请检查任务设置后再试。",
    action: "本地操作中断，已停止。请先核对游戏里的实际进度。",
    result: "没能核实或保存任务结果。请先核对现场和背包，避免重复操作。",
  };

  private async startValidatedTask(
    decision: ValidatedTaskDecision,
    ownerText: string,
    stamp: IntentStamp,
    executionFeedback?: CompanionExecutionFeedback,
    completedHandoff?: CompletedTaskHandoff,
    inherited?: TaskConstraints,
  ): Promise<void> {
    const requestedPolicy = restrictions(ownerText, decision.task.constraints);
    const previousPolicy =
      inherited ??
      (decision.kind === "continue_task"
        ? this.dependencies.taskController.current()?.constraints
        : undefined);
    const policy = {
      ...requestedPolicy,
      noHarvest: requestedPolicy.noHarvest || !!previousPolicy?.noHarvest,
      walkOnly: requestedPolicy.walkOnly || !!previousPolicy?.walkOnly,
    };
    if (policy.noHarvest)
      decision = {
        ...decision,
        task: {
          ...decision.task,
          allowedActions: decision.task.allowedActions.filter((kind) =>
            allowedByRestrictions(kind, policy),
          ),
        },
      };
    this.turnWorkCount += 1;
    let requestedLimits =
      decision.kind === "continue_task"
        ? decision.task.requestedLimits
        : requestedLimitsForTask(decision.task);
    let task: ActiveTask | undefined;
    let prepared: TaskDisclosure | undefined;
    let taskStopReason: TaskStopReason = "failed";
    let keepTaskAlive = false;
    let resumeSuspendedGoal = false;
    let localRoutineLease: TaskLease | undefined;
    const top = this.suspendedTaskGoals.at(-1);
    const pendingParent =
      decision.kind === "priority_task" && top?.priorityTurn === stamp.messageSequence
        ? top
        : undefined;
    const localRoutine = !!stamp.routine && !inherited && !pendingParent;
    let stage: keyof typeof this.executionFailureNotices = "preparation";
    const confirmationGeneration = this.queuedConfirmationGeneration;
    const isPreparationCurrent = () =>
      this.isIntentCurrent(stamp) &&
      (!pendingParent ||
        (pendingParent === this.suspendedTaskGoals.at(-1) &&
          pendingParent.sessionCurrent(stamp))) &&
      (completedHandoff === undefined || completedHandoff.isCurrent());
    const hasNewerPendingExecutionReplan = () =>
      decision.kind === "continue_task" && this.pendingExecutionReplans > 1;
    // A child replan can synchronously restore its parent before its own counter
    // unwinds. Only a later replan can supply another turn for this task.
    const enclosingReplans = inherited
      ? this.pendingExecutionReplans
      : decision.kind === "continue_task"
        ? Math.min(1, this.pendingExecutionReplans)
        : 0;
    const hasLaterReplan = () => this.pendingExecutionReplans > enclosingReplans;
    try {
      if (!isPreparationCurrent()) return;
      if (decision.kind === "continue_task") {
        const currentTask = this.dependencies.taskController.current();
        if (
          !currentTask ||
          stamp.taskLeaseAtDispatch === null ||
          !sameTaskLease(currentTask.lease, stamp.taskLeaseAtDispatch)
        )
          return;
        task = currentTask;
        // A guarded continuation has not taken over the task yet. If an approval
        // arrives during the snapshot, its owner must retain the live lease.
        keepTaskAlive = completedHandoff !== undefined;
        if (this.isWaitingForOwner()) {
          keepTaskAlive = true;
          return;
        }
      } else {
        // A continuation or a suspended parent retains the budget it already owns.
        // Only explicit desktop choices override the model's per-task suggestions.
        stage = "permission";
        if (
          !inherited &&
          !pendingParent &&
          this.dependencies.readTaskLimitPreferences &&
          (await this.dependencies.compatibilityVerified?.()) &&
          (await this.dependencies.safetyPresetAllows?.())
        ) {
          if (!isPreparationCurrent()) return;
          stage = "limits";
          const overrides = taskLimitOverridesSchema.parse(
            await this.dependencies.readTaskLimitPreferences(),
          );
          if (!isPreparationCurrent()) return;
          requestedLimits = { ...requestedLimits, ...overrides };
        }
        if (stamp.routine === "house" && stamp.approvedHouse !== undefined) {
          const camp = this.houses.campTask(stamp.approvedHouse);
          if (camp) {
            if (decision.task.goal !== camp.goal) throw new Error("Night shelter plan changed");
            const selected = effectiveTaskLimits(requestedLimits);
            requestedLimits = {
              maxToolCalls: Math.min(selected.maxToolCalls, camp.limits.maxToolCalls),
              maxBlockChanges: Math.min(selected.maxBlockChanges, camp.limits.maxBlockChanges),
              maxHorizontalTravel: Math.min(
                selected.maxHorizontalTravel,
                camp.limits.maxHorizontalTravel,
              ),
              maxDurationMs: Math.min(selected.maxDurationMs, camp.limits.maxDurationMs),
              maxDangerousOperations: 0,
            };
          }
        }
        stage = "preparation";
        const disclosure: TaskDisclosure = {
          goal: decision.task.goal,
          ...(decision.task.resourceGoal === undefined
            ? {}
            : { resourceGoal: { ...decision.task.resourceGoal } }),
          ...(decision.task.goalMode === undefined ? {} : { goalMode: decision.task.goalMode }),
          expectedActions: [...decision.task.allowedActions],
          limits: effectiveTaskLimits(requestedLimits),
          stopCondition: "完成、失败、安全边界或预算耗尽时停止",
        };
        prepared = this.dependencies.taskController.prepare(disclosure, requestedLimits);
      }
      stage = "memory";
      await this.persistIntentMemories(decision.memoryCandidates, ownerText, stamp);
      if (!isPreparationCurrent()) return;
      stage = "preparation";
      let prompt: string;
      let localInspection = false;
      let arrivedAfterBatch = false;
      let walkStalled = false;
      let observedFeet: Vec3;
      let legacyReview = false;
      const sameSession = this.dependencies.mode.captureSessionAuthorityEpoch();
      const walkSessionCurrent = () =>
        sameSession() &&
        !this.dependencies.mode.snapshot().paused &&
        !this.worldInvalidated &&
        this.codexHealthy;
      let experienceCandidates: readonly VerifiedExperience[] = [];
      const experienceGameVersion = localRoutine
        ? undefined
        : this.dependencies.verifiedGameVersion?.();
      try {
        const currentDisclosure = task?.disclosure;
        const plan =
          decision.kind === "continue_task" && currentDisclosure
            ? {
                goal: currentDisclosure.goal,
                ...(currentDisclosure.resourceGoal === undefined
                  ? {}
                  : { resourceGoal: { ...currentDisclosure.resourceGoal } }),
                ...(currentDisclosure.goalMode === undefined
                  ? {}
                  : { goalMode: currentDisclosure.goalMode }),
                allowedActions: decision.task.allowedActions.filter((action) =>
                  currentDisclosure.expectedActions.includes(action),
                ),
                requestedLimits: decision.task.requestedLimits,
              }
            : { ...decision.task, requestedLimits };
        let budgetSnapshot: TaskBudgetSnapshot;
        if (task) {
          budgetSnapshot = this.dependencies.taskController.budgetSnapshot();
        } else {
          if (!prepared) throw new Error("validated task disclosure is missing");
          budgetSnapshot = pendingTaskBudgetSnapshot(prepared.limits);
        }
        if (plan.resourceGoal && experienceGameVersion && this.dependencies.verifiedExperiences) {
          try {
            experienceCandidates = task
              ? (this.taskExperience?.candidates ?? [])
              : await this.dependencies.verifiedExperiences.query({
                  goal: plan.resourceGoal,
                  gameVersion: experienceGameVersion,
                  skillVersion: EXPERIENCE_SKILL_VERSION,
                });
          } catch (error) {
            this.reportExperienceFailure("verified_experience_read_failed", errorName(error));
          }
        }
        stage = "world";
        const world = await this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername());
        observedFeet = { ...world.botPosition };
        stage = "preparation";
        const resourceLandmarks =
          !localRoutine && plan.allowedActions.includes("search_resources")
            ? await this.dependencies.resourceLandmarks
                ?.nearby(
                  world.botPosition,
                  landmarkSelector(plan.goal, plan.resourceGoal?.itemName),
                )
                .catch(() => [])
            : undefined;
        // Only an explicit owner endpoint belongs here, never coordinates from a model's goal text.
        const walkDestination =
          task?.constraints?.walkDestination ??
          inherited?.walkDestination ??
          policy.walkDestination;
        // The runner serializes batch completion behind the original execution turn.
        // When a single owner-specified walk has arrived, recheck it locally instead
        // of granting the model another movement lease.
        arrivedAfterBatch = !!(
          stamp.completedBatch &&
          task &&
          sameTaskLease(stamp.completedBatch, task.lease) &&
          task.constraints?.walkDestination &&
          !plan.resourceGoal &&
          !plan.goalMode &&
          plan.allowedActions.includes("move_to") &&
          atWalkDestination(world.botPosition, task.constraints.walkDestination)
        );
        if (task && !walkDestination && !plan.resourceGoal && !plan.goalMode && !stamp.routine)
          walkStalled = this.repeatedStationaryWalk(task, stamp, world.botPosition);
        // Keep the live world check. Fixed local routines do not need model
        // context, and only planting needs the legacy maintenance warning.
        stage = "maintenance";
        const maintenance =
          !localRoutine || stamp.routine === "plant" || stamp.routine === "resumePlant"
            ? await this.dependencies.resourceMaintenance?.view()
            : undefined;
        if (localRoutine) {
          legacyReview =
            maintenance?.reasonCodes.includes("RESOURCE_LEGACY_MAINTENANCE_UNASSOCIATED") ?? false;
          prompt = "";
        } else {
          stage = "memory";
          const dialogue = await this.dialogueContext("owner", true, stamp);
          const memories = (await this.searchMemories(ownerText)).slice(0, 8);
          stage = "preparation";
          localInspection =
            this.selectedModel === LOCAL_MODEL &&
            !plan.resourceGoal &&
            !plan.goalMode &&
            !walkDestination &&
            plan.allowedActions.some(
              (k) => k === "search_resources" || k === "get_crafting_plan",
            ) &&
            plan.allowedActions.every((k) =>
              [
                "get_state",
                "get_inventory",
                "get_recipe",
                "get_crafting_plan",
                "search_resources",
                "move_to",
                "follow_owner",
                "look_at",
              ].includes(k),
            );
          prompt = buildCompanionTaskExecutionTurn({
            localInspection,
            ...(walkDestination ? { walkDestination } : {}),
            ...(resourceLandmarks?.length ? { resourceLandmarks } : {}),
            verifiedExperiences: experienceCandidates,
            mode: this.dependencies.mode.getMode(),
            profile: this.dependencies.mode.getProfile(),
            world,
            dialogue,
            memories,
            ownerMessage: ownerText,
            plan,
            taskBudget: taskBudgetView(budgetSnapshot, Date.now()),
            farmingPermission: {
              status: this.dependencies.farmingPreference.snapshot().status,
              pending: this.farmingPermissionCoordinator.isPending(),
            },
            queueSnapshot: this.dependencies.actionQueue.snapshot(),
            ...(maintenance === undefined ? {} : { maintenance }),
            ...(executionFeedback === undefined ? {} : { executionFeedback }),
          });
        }
        stage = "preparation";
      } catch (error) {
        if (isPreparationCurrent() && this.dependencies.taskController.current()?.id === task?.id) {
          await this.failTaskOnly(stamp.generation, error, undefined, { stage, stamp });
        }
        return;
      }

      if (!isPreparationCurrent()) return;
      if (task) {
        if (this.dependencies.taskController.current()?.id !== task.id) return;
        keepTaskAlive = false;
      } else {
        if (!prepared) throw new Error("validated task disclosure is missing");
        if (this.dependencies.taskController.current() !== null) return;
        this.locallyContainedTaskLeaseKey = undefined;
        if (inherited && inherited.expiresAt <= Date.now()) return;
        const watchWalk =
          decision.kind === "start_task" &&
          !inherited &&
          !stamp.routine &&
          stamp.ownerReceipt?.interrupted === false &&
          this.isIdleDialogue(stamp) &&
          this.dependencies.mode.getMode() === "friend" &&
          !policy.walkDestination &&
          !/[\r\n]/u.test(ownerText) &&
          !prepared.resourceGoal &&
          !prepared.goalMode &&
          prepared.expectedActions.includes("move_to") &&
          prepared.expectedActions.every((kind) => kind === "move_to" || kind === "get_state");
        task = this.dependencies.taskController.start(prepared, prepared.limits, inherited);
        task = this.dependencies.taskController.restrict(
          task.lease,
          inherited?.sourceTurn ?? stamp.messageSequence,
          policy,
        );
        this.adjustableOwnerLease = inherited || pendingParent ? undefined : { ...task.lease };
        if (watchWalk)
          this.simpleWalk = {
            lease: task.lease,
            world: stamp.worldGeneration,
            turn: stamp.messageSequence,
            sessionCurrent: sameSession,
            previousFeet: observedFeet,
            moves: 0,
            repeats: 0,
          };
        if (pendingParent) pendingParent.childGoalId = task.constraints!.goalId;
        if (
          task.disclosure.resourceGoal &&
          experienceGameVersion &&
          experienceGameVersion === this.dependencies.verifiedGameVersion?.() &&
          this.dependencies.verifiedExperiences
        ) {
          this.taskExperience = {
            lease: { ...task.lease },
            worldGeneration: this.worldGeneration,
            taskId: `${task.id}/${task.startedAt}`,
            goal: { ...task.disclosure.resourceGoal },
            gameVersion: experienceGameVersion,
            candidates: structuredClone(experienceCandidates),
            actions: [],
            complete: true,
            overflowed: false,
          };
        }
      }
      // The task controller owns the zero-duration expiry and its single audit event.
      // Do not start a provider turn or reserve actions during this interval.
      if (task.disclosure.limits.maxDurationMs === 0) {
        keepTaskAlive = true;
        return;
      }
      if (policy.walkOnly || requiresWalking(task.disclosure.goal)) {
        this.walkOnlyLease = taskLeaseKey(task.lease);
      }
      if (decision.naturalReply && this.isIntentCurrent(stamp)) {
        const premature = task.constraints?.walkDestination && claimsArrival(decision.naturalReply);
        await this.sendOwnerReply(premature ? "好，我知道了。" : decision.naturalReply, stamp);
      }
      if (!this.isIntentCurrent(stamp)) return;
      if (hasNewerPendingExecutionReplan()) {
        keepTaskAlive = true;
        return;
      }

      let outcome: CompanionTaskExecutionOutcome | undefined;
      let practicalReply: string | undefined;
      // Only the live, owner-bound local prompt can distinguish a refusal
      // from an execution failure. Never infer it from generated text.
      let localStop: "owner_stop" | "timeout" | "completed" | undefined;
      stage = "action";
      if (localRoutine) {
        const {
          minecraft,
          executor,
          budget,
          taskController,
          safetyContextProvider,
          farmingPreference,
        } = this.dependencies;
        const lease = task.lease;
        const current = () =>
          this.isIntentCurrent(stamp) &&
          walkSessionCurrent() &&
          taskController.isLeaseLive(lease) &&
          !this.hasPendingOwnerDecision();
        if (!current() || executor.isBusy() || this.dependencies.actionQueue.hasActiveTask(lease))
          return;
        const ownerUsername = this.dependencies.ownerUsername();
        stage = "permission";
        const checked =
          (await this.dependencies.compatibilityVerified?.()) &&
          (await this.dependencies.safetyPresetAllows?.()) &&
          (await minecraft.isOwnerOnline(ownerUsername));
        if (!current()) return;
        const ctx = {
          trace: supportTrace(this.logger, lease.startedAt),
          minecraft,
          executor,
          budget,
          taskController,
          taskLease: lease,
          worldGeneration: stamp.worldGeneration,
          ownerUsername,
          safetyContextProvider,
          isCurrent: () =>
            current() &&
            (stamp.routine === "house" ||
              stamp.routine === "step" ||
              stamp.routine === "turn" ||
              stamp.routine === "journey" ||
              stamp.routine === "logging" ||
              stamp.routine === "mining" ||
              stamp.routine === "follow" ||
              stamp.routine === "fish" ||
              farmingPreference.snapshot().status === "allowed"),
        };
        const status =
          stamp.routine === "plant" || stamp.routine === "resumePlant"
            ? farmingPreference.snapshot().status
            : undefined;
        stage = "action";
        if (checked && stamp.routine === "plant" && status === "unknown") {
          this.pendingPlanting = { lease: { ...lease }, text: ownerText };
          outcome = {
            status: "active",
            reply: "",
            memoryCandidates: [],
            farmingPermissionRequest: { plotSummary: "在附近种下一株小麦" },
          };
        } else {
          localRoutineLease = lease;
          this.scout = {
            controller: new AbortController(),
            lease,
            journeyKind: stamp.routine === "journey" ? journeyRequest(ownerText)?.kind : undefined,
            caveStrategy: stamp.routine === "journey" ? cavePolicy(ownerText) : undefined,
            routine:
              stamp.routine === "stopPlant" || stamp.routine === "resumePlant"
                ? "plant"
                : stamp.routine,
          };
          const followRecovery: Parameters<typeof runOwnerFollow>[2] = {
            prepare: async (signal) => {
              // A timer can wake just before the wall-clock deadline. Finish
              // this cooldown only, without waiting through a new reservation.
              const deadline = this.nextRecallAt;
              const stopWaitingAt = performance.now() + 4000;
              let now = Date.now();
              while (now < deadline) {
                const remaining = deadline - now;
                const available = Math.ceil(stopWaitingAt - performance.now());
                if (remaining > 4000 || available <= 0 || !current() || signal.aborted)
                  return false;
                await waitForRecall(Math.min(remaining, available), undefined, { signal });
                const wake = Date.now();
                if (wake < now || deadline !== this.nextRecallAt) return false;
                now = wake;
              }
              if (
                !current() ||
                signal.aborted ||
                policy.walkOnly ||
                this.walkOnlyLease === taskLeaseKey(lease)
              )
                return false;
              return (
                !!(await this.dependencies.compatibilityVerified?.()) &&
                !!(await this.dependencies.safetyPresetAllows?.()) &&
                (await minecraft.isOwnerOnline(ownerUsername)) &&
                current() &&
                !signal.aborted &&
                this.dependencies.ownerUsername() === ownerUsername &&
                !this.recallController &&
                Date.now() >= this.nextRecallAt
              );
            },
            reserve: () => {
              this.nextRecallAt = Date.now() + 4000;
            },
            notify: async (line) => {
              if (current()) await this.sendOwnerReply(line, stamp);
            },
          };
          // A new preference may narrow, never expand, a running task.
          let usingAutomatic = false,
            withdrawn = false;
          const automatic = async (kind: "logging" | "mining") => {
            if (
              !current() ||
              this.dependencies.ownerUsername() !== ownerUsername ||
              !(await this.dependencies.safetyPresetAllows?.()) ||
              !(await this.dependencies.compatibilityVerified?.()) ||
              !(await minecraft.isOwnerOnline(ownerUsername))
            )
              throw Error("Owner authority changed");
            if (stamp.journeyOptions?.[kind] !== "auto" || withdrawn) return false;
            if ((await this.journeyOptions())[kind] !== "auto") withdrawn = true;
            return !withdrawn && current();
          };
          const autoApprove = async (kind: "logging" | "mining") => {
            usingAutomatic = await automatic(kind);
            return usingAutomatic;
          };
          const scoutSignal = this.scout.controller.signal;
          const workshopAuthorized = async (valid: () => boolean) =>
            valid() &&
            stamp.routine === "house" &&
            this.houses.needsWorkshop(stamp.approvedHouse ?? -1) &&
            this.dependencies.ownerUsername() === ownerUsername &&
            !!(await this.dependencies.compatibilityVerified?.()) &&
            !!(await this.dependencies.safetyPresetAllows?.()) &&
            (await minecraft.isOwnerOnline(ownerUsername)) &&
            valid();
          const loggingApproval: TimberApproval = {
            askWorkshop: async (kind, at, signal, valid, remaining, pickup) => {
              return (
                (await workshopAuthorized(valid)) &&
                (await this.loggingConsent.askWorkshop(
                  kind,
                  at,
                  signal,
                  valid,
                  (line) => this.sendOwnerReply(line, stamp),
                  remaining,
                  pickup,
                )) &&
                (await workshopAuthorized(valid))
              );
            },
            askDetour: async (signal, valid) => {
              const current = () =>
                valid() &&
                this.isIntentCurrent(stamp) &&
                this.dependencies.ownerUsername() === ownerUsername &&
                this.houses.needsWorkshop(stamp.approvedHouse ?? -1);
              if (!(await workshopAuthorized(current))) return "changed";
              const result = await this.loggingConsent.askDetour(signal, current, async (line) => {
                if (!current()) throw Error("Detour question expired");
                await this.sendOwnerReply(line, stamp);
                if (!current()) throw Error("Detour question expired");
              });
              if (result !== "allowed") return result;
              return (await workshopAuthorized(current)) ? "allowed" : "changed";
            },
            stillApproved: async () => !usingAutomatic || automatic("logging"),
            confirm: async (blocks, takeShelterNotice) => {
              const logs =
                blocks.length > 0 &&
                blocks.every(({ blockName }) =>
                  stamp.routine === "house" ? blockName === "oak_log" : blockName.endsWith("_log"),
                );
              if (logs && (await autoApprove("logging"))) return "allowed";
              return this.loggingConsent.ask(
                minecraft,
                blocks,
                scoutSignal,
                ctx.isCurrent,
                (line) => {
                  const notice = stamp.routine === "house" ? takeShelterNotice?.() : undefined;
                  return this.sendOwnerReply((notice ?? "") + line, stamp);
                },
              );
            },
          };
          const result = !checked
            ? { status: "stopped" as const, reply: "暂时无法核实主人在线状态或当前世界权限。" }
            : stamp.routine === "house"
              ? await this.houses.run(
                  { ...ctx, signal: scoutSignal },
                  stamp.approvedHouse ?? -1,
                  loggingApproval,
                )
              : stamp.routine === "journey"
                ? await runOwnerJourney(
                    ownerText,
                    { ...ctx, signal: this.scout.controller.signal },
                    {
                      initial: stamp.journeyOptions?.travel ?? "high",
                      preference: stamp.journeyOptions?.cave,
                      read: async () => {
                        if (
                          !current() ||
                          this.dependencies.ownerUsername() !== ownerUsername ||
                          !(await this.dependencies.safetyPresetAllows?.()) ||
                          !(await this.dependencies.compatibilityVerified?.()) ||
                          !(await minecraft.isOwnerOnline(ownerUsername))
                        )
                          throw Error("Journey owner changed");
                        const preferences = await this.journeyOptions();
                        // A mid-journey switch to no digging takes effect before the next cut.
                        return journeyRequest(ownerText)?.kind === "surface" &&
                          preferences.cave === "none" &&
                          stamp.journeyOptions?.cave !== "none"
                          ? "high"
                          : preferences.travel;
                      },
                      notify: (line) => this.sendOwnerReply(line, stamp),
                      ask: async (signal, targets, invitation) => {
                        const answer = await this.loggingConsent.ask(
                          minecraft,
                          targets,
                          signal,
                          ctx.isCurrent,
                          (line) => this.sendOwnerReply(line, stamp),
                          undefined,
                          undefined,
                          undefined,
                          undefined,
                          invitation ? { kind: "invite", question: invitation } : { kind: "road" },
                        );
                        if (answer === "denied") localStop = "owner_stop";
                        if (answer === "timeout") localStop = "timeout";
                        return answer;
                      },
                    },
                  )
                : stamp.routine === "mining"
                  ? await runOwnerMining(
                      ownerText,
                      {
                        ...ctx,
                        signal: this.scout.controller.signal,
                        stillApproved: async () => !usingAutomatic || automatic("mining"),
                      },
                      async (targets, label) => {
                        if (await autoApprove("mining")) return "allowed";
                        const answer = await this.loggingConsent.ask(
                          minecraft,
                          targets.map((t) => ({
                            position: { ...t.position },
                            blockName: t.blockName,
                          })),
                          this.scout!.controller.signal,
                          ctx.isCurrent,
                          (line) => this.sendOwnerReply(line, stamp),
                          label,
                          this.dependencies.readOreRevealTenths,
                          ctx.trace,
                          this.dependencies.readOreReview,
                        );
                        if (answer === "denied") localStop = "owner_stop";
                        if (answer === "timeout") localStop = "timeout";
                        return answer;
                      },
                      followRecovery,
                    )
                  : stamp.routine === "logging"
                    ? await runOwnerLogging(
                        ownerText,
                        {
                          ...ctx,
                          signal: scoutSignal,
                          stillApproved: loggingApproval.stillApproved,
                          notify: followRecovery.notify,
                        },
                        loggingApproval.confirm,
                      )
                    : stamp.routine === "follow"
                      ? await runOwnerFollow(
                          { ...ctx, signal: this.scout.controller.signal },
                          async () => {
                            if (current() && !stamp.approachOnce)
                              await this.sendOwnerReply(
                                "好，我跟着你走。路不通时我会尝试传送到你身边，你停下时我就在旁边等你。",
                                stamp,
                              );
                          },
                          followRecovery,
                          stamp.approachOnce
                            ? this.dependencies.mode.getProfile().language === "en"
                              ? "once-en"
                              : "once"
                            : false,
                        )
                      : stamp.routine === "fish"
                        ? await this.fishForOwner(
                            { ...ctx, signal: this.scout.controller.signal },
                            stamp.fishFor,
                          )
                        : stamp.routine === "turn"
                          ? await runRelativeTurn(
                              { ...ctx, signal: scoutSignal },
                              stamp.relativeTurn,
                            )
                          : stamp.routine === "step"
                            ? await runRelativeStep(
                                { ...ctx, signal: scoutSignal },
                                stamp.relativeStep,
                              )
                            : stamp.routine === "stopPlant" || status !== "allowed"
                              ? {
                                  status: "stopped" as const,
                                  reply: "我还没有小麦种植许可，先不动这块地。",
                                }
                              : await runOwnerPlanting(ownerText, ctx, legacyReview);
          if (!current()) return;
          this.scout = undefined;
          const verified = result ?? {
            status: "stopped" as const,
            reply: "还没核实播种条件，这次没有种下。",
          };
          // The authorized leg finished at a verified rest point. Close its
          // audit successfully without claiming arrival or resuming any goal.
          if (
            stamp.routine === "journey" &&
            "segmentCompleted" in verified &&
            verified.segmentCompleted === true
          )
            localStop = "completed";
          // The private desktop preview keeps the exact location. Omit it from
          // public chat before the privacy filter so it can retain the reason.
          practicalReply =
            stamp.routine === "house"
              ? verified.reply.replace(/位置（-?\d+,-?\d+,-?\d+）/gu, "桌面预览标出的位置")
              : verified.reply;
          outcome = { ...verified, memoryCandidates: [], farmingPermissionRequest: null };
        }
      }
      if (arrivedAfterBatch || walkStalled) {
        if (
          !walkSessionCurrent() ||
          this.isWaitingForOwner() ||
          this.farmingPermissionCoordinator.isPending() ||
          this.dependencies.actionQueue.hasActiveTask(task.lease) ||
          this.dependencies.executor.isBusy()
        ) {
          keepTaskAlive = true;
          return;
        }
        if (walkStalled) {
          practicalReply =
            "连续两次尝试走动，核对位置后都没发现移动。我先停下了，请告诉我能落脚的地方，或者按谁的朝向往哪边走几格。";
          supportTrace(this.logger, task.lease.startedAt)("companion_outcome_stopped", {
            reason: "unconfirmed",
            provider: modelProvider(this.selectedModel),
          });
        }
        outcome = {
          status: walkStalled ? "stopped" : "completed",
          reply: practicalReply ?? "",
          memoryCandidates: [],
          farmingPermissionRequest: null,
        };
      }
      const lookup =
        !outcome && !inherited && !stamp.routine && decision.kind === "start_task"
          ? singleBlockLookup(ownerText, decision.task)
          : undefined;
      for (let attempt = 0; !outcome && attempt < 2; attempt += 1) {
        if (this.isWaitingForOwner()) {
          keepTaskAlive = true;
          return;
        }
        const requiresMatureWheat = this.timeoutFallbackRequiresMatureWheat(
          task.lease,
          stamp.worldGeneration,
        );
        const result = await this.sendAttempt(
          "execution",
          attempt === 0
            ? prompt
            : requiresMatureWheat
              ? farmingTimeoutFallbackRepairPrompt
              : repairPrompt,
          stamp.generation,
          true,
          task,
          true,
          {
            allowedActions: decision.task.allowedActions,
            ...(lookup && { singleBlock: lookup.name }),
          },
          stamp,
          stamp.threadPair,
          undefined,
          !inherited && stamp.coordinatesRequested === true,
        );
        // The originating model reply is stale even if approval and the
        // physical action both finished before that reply arrived.
        if (confirmationGeneration !== this.queuedConfirmationGeneration) {
          keepTaskAlive = true;
          return;
        }
        const supersededByNewerReplan = hasNewerPendingExecutionReplan();
        if (!result || !this.isIntentCurrent(stamp) || supersededByNewerReplan) {
          keepTaskAlive =
            this.isWaitingForOwner() ||
            supersededByNewerReplan ||
            (!result && this.isIntentCurrent(stamp) && this.pendingExecutionReplans > 0);
          return;
        }
        const parsed = companionTaskExecutionOutcomeSchema.safeParse(this.parseJson(result.text));
        if (!parsed.success || !this.memoryCandidatesValid(parsed.data, ownerText)) continue;
        if (
          requiresMatureWheat &&
          (!this.farmingTimeoutFallback?.observedMatureWheat ||
            parsed.data.farmingPermissionRequest != null)
        ) {
          continue;
        }
        outcome = parsed.data;
        const question = this.questions.snapshot();
        const waitingForOwner =
          question?.status === "pending" &&
          question.goalId === task.id &&
          question.worldGeneration === this.worldGeneration;
        if (outcome.status === "waiting_owner" && !waitingForOwner) {
          outcome = undefined;
          continue;
        }
        if (waitingForOwner)
          outcome = { ...outcome, status: "waiting_owner", farmingPermissionRequest: null };
        if (requiresMatureWheat) this.clearTimeoutFallback(task.lease, stamp.worldGeneration);
        break;
      }
      if (!outcome) {
        const error = new Error();
        error.name = "CodexInvalidStructureError";
        await this.failTaskOnly(stamp.generation, error);
        task = undefined;
        return;
      }

      const missingNearbyResult =
        this.queryReport?.authority !== this.questionTurnAuthority ||
        this.queryReport?.authority.taskId !== task.id ||
        ![...this.queryReport.facts.keys()].some((key) => key.startsWith("nearby:"));
      // A read-only search with no result and no work in flight would
      // otherwise be discarded silently when the model labels it active.
      // No result is different from a verified empty search.
      const endedSearch =
        outcome.status === "active" &&
        !stamp.routine &&
        decision.kind === "start_task" &&
        !task.disclosure.resourceGoal &&
        !outcome.farmingPermissionRequest &&
        this.pendingExecutionReplans === 0 &&
        task.disclosure.expectedActions.includes("find_blocks") &&
        task.disclosure.expectedActions.every(
          (k) => k === "find_blocks" || k === "find_block" || k === "get_state",
        ) &&
        this.inspectionStayedStill(task) &&
        !this.farmObservationScheduler.hasPending(this.worldGeneration, taskLeaseKey(task.lease));
      if (missingNearbyResult && (lookup || endedSearch)) {
        practicalReply = lookup
          ? `本轮没拿到“${lookup.label}”的有效查块结果，无法确认附近有没有。`
          : this.dependencies.mode.getProfile().language === "en"
            ? "I couldn't verify the block search. What material is the block, and which nearby landmark identifies it?"
            : "这次查块没有拿到有效结果，还不能判断附近有没有。要找的方块是什么材质，靠近哪个地标？";
        outcome = {
          status: "stopped",
          reply: practicalReply,
          memoryCandidates: [],
          farmingPermissionRequest: null,
        };
      }
      stage = "result";
      const checkingWalk =
        !!task.constraints?.walkDestination &&
        (outcome.status === "active" || outcome.status === "completed");
      if (
        checkingWalk &&
        !this.dependencies.actionQueue.hasActiveTask(task.lease) &&
        this.dependencies.executor.isBusy()
      ) {
        // A direct movement can still own the physical gate after the model yields.
        await this.dependencies.executor.waitForIdle();
        if (!this.isResourceGoalCurrent(task, stamp)) return;
      }
      const awaitingConfirmation =
        this.queuedConfirmations.size > 0 ||
        this.dependencies.actionQueue.hasPendingConfirmation(task.lease) ||
        (checkingWalk && this.dependencies.confirmations.hasGameActions(task.lease));
      if (
        awaitingConfirmation ||
        (outcome.status === "completed" &&
          this.dependencies.actionQueue.hasPendingMovement(task.lease))
      ) {
        // An owner message suspends the runner before the continuation is planned.
        // A premature completion cannot strand a newly queued move or bypass approval.
        keepTaskAlive = true;
        this.unfinishedTaskSummary = JSON.stringify({ goal: task.disclosure.goal });
        this.dependencies.mode.startTask(task.disclosure.goal);
        if (
          !awaitingConfirmation &&
          decision.kind === "continue_task" &&
          !this.farmingPermissionCoordinator.isPending()
        ) {
          this.dependencies.actionRunner.resumeAfterReplan(task.lease, this.worldGeneration);
        }
        await this.persist();
        return;
      }
      // An idle yield cannot resume itself. Ask for the missing query target
      // instead of publishing incidental inventory, recipes or planner prose.
      const clarifyInspection =
        localInspection &&
        outcome.status === "active" &&
        !checkingWalk &&
        !this.isWaitingForOwner() &&
        this.dependencies.budget.snapshot().totalCalls > 0 &&
        decision.kind === "start_task" &&
        !decision.naturalReply &&
        !inherited &&
        !pendingParent &&
        !stamp.routine &&
        !outcome.farmingPermissionRequest &&
        !this.farmingPermissionCoordinator.isPending() &&
        !this.dependencies.confirmations.hasGameActions(task.lease) &&
        this.pendingExecutionReplans === 0 &&
        this.inspectionStayedStill(task) &&
        !this.farmObservationScheduler.hasPending(this.worldGeneration, taskLeaseKey(task.lease));
      if (clarifyInspection) {
        const search = task.disclosure.expectedActions.includes("search_resources");
        practicalReply =
          this.dependencies.mode.getProfile().language === "en"
            ? search
              ? "Are we talking about gameplay, or would you like me to look for a particular resource?"
              : "Are we talking about gameplay, or is there a particular recipe you want me to check?"
            : search
              ? "你想让我找哪种资源，还是咱们先聊聊？"
              : "你想让我查哪件东西的配方，还是咱们先聊聊？";
        outcome = {
          status: "stopped",
          reply: practicalReply,
          memoryCandidates: [],
          farmingPermissionRequest: null,
        };
      }
      // A completed batch owns one pending replan until this turn returns.
      // Its own counter cannot schedule more work or verify the owner's goal.
      const idleBatch =
        outcome.status === "active" &&
        decision.kind === "continue_task" &&
        !!stamp.completedBatch &&
        sameTaskLease(stamp.completedBatch, task.lease) &&
        !stamp.routine &&
        !checkingWalk &&
        !task.disclosure.resourceGoal &&
        !task.disclosure.goalMode &&
        !outcome.farmingPermissionRequest &&
        !this.hasPendingOwnerDecision() &&
        !this.dependencies.actionQueue.hasActiveTask(task.lease) &&
        !this.dependencies.executor.isBusy() &&
        !hasLaterReplan() &&
        !this.farmObservationScheduler.hasPending(this.worldGeneration, taskLeaseKey(task.lease));
      if (idleBatch) {
        outcome = {
          status: "stopped",
          reply: "",
          memoryCandidates: [],
          farmingPermissionRequest: null,
        };
      }
      let verification: GoalVerification | undefined;
      const outcomeTask = task;
      const stoppedOutcome = outcome.status === "stopped";
      // A model can yield "active" after the last movement has already finished.
      // Without queued work or another replan, that would strand the task or
      // silently close it as completed. A single walk has a local postcondition.
      const idleWalk =
        outcome.status === "active" &&
        checkingWalk &&
        !task.disclosure.resourceGoal &&
        !(
          outcome.farmingPermissionRequest &&
          this.dependencies.farmingPreference.snapshot().status === "unknown"
        ) &&
        !this.isWaitingForOwner() &&
        !this.farmingPermissionCoordinator.isPending() &&
        !this.dependencies.actionQueue.hasActiveTask(task.lease) &&
        !hasLaterReplan();
      const destination =
        outcome.status === "completed" || idleWalk ? task.constraints?.walkDestination : undefined;
      let walkUnconfirmed = false;
      const outcomeCurrent = () => {
        if (!this.isIntentCurrent(stamp)) return false;
        if ((arrivedAfterBatch || walkStalled || stamp.routine) && !walkSessionCurrent())
          return false;
        return (
          (verification === undefined && !stoppedOutcome && !destination) ||
          this.isResourceGoalCurrent(outcomeTask, stamp)
        );
      };
      if (destination) {
        // An accepted move, a model reply and an earlier position are not current arrival evidence.
        if (!outcomeCurrent()) return;
        walkUnconfirmed = !(await this.observeWalkArrival(destination));
        if (!outcomeCurrent()) return;
        if (idleWalk && !walkUnconfirmed) {
          outcome = {
            status: "completed",
            reply: "",
            memoryCandidates: [],
            farmingPermissionRequest: null,
          };
        }
        if (walkUnconfirmed) {
          // A completed intermediate leg can already have scheduled the next observation.
          if (hasLaterReplan()) {
            keepTaskAlive = true;
            return;
          }
          outcome = {
            status: "stopped",
            reply: walkUnconfirmedMessage,
            memoryCandidates: [],
            farmingPermissionRequest: null,
          };
        }
      }
      if (outcome.status === "completed" && task.disclosure.resourceGoal) {
        const experienceChainIdle =
          !this.dependencies.actionQueue.hasActiveTask(task.lease) &&
          !this.dependencies.executor.isBusy();
        const probe = await this.verifyCompletedResourceGoal(task, stamp);
        if (!probe || !this.isIntentCurrent(stamp)) return;
        verification = probe.verification;
        if (!outcomeCurrent()) return;
        this.prepareVerifiedExperience(
          task,
          verification,
          experienceChainIdle,
          probe.confirmedCraftCount,
        );
        const reply =
          verification.status === "completed"
            ? "已确认完成材料目标，相关维护也已核实。"
            : verification.status === "partial"
              ? verification.reasonCodes.includes("RESOURCE_MAINTENANCE_UNAVAILABLE")
                ? "材料已经取得，但维护状态暂时无法核实，不能确认全部完成。"
                : `材料已经取得，但还有${probe.outstandingPlots}处补种或复查事项，尚未全部完成。`
              : verification.reasonCodes.includes("RESOURCE_CRAFT_ORIGIN_UNVERIFIED") &&
                  !verification.reasonCodes.includes("RESOURCE_ITEM_GOAL_UNMET")
                ? "当前已有材料，但尚未核实本次亲自制作完成。"
                : "还没有核实取得所需材料，不能确认完成。";
        if (!this.isIntentCurrent(stamp)) return;
        // Model-authored result memories are not world evidence, even when holdings pass.
        // Keep only the local verdict/reply and the separately persisted high-level summary.
        outcome = {
          ...outcome,
          reply,
          memoryCandidates: [],
          status: verification.status === "completed" ? "completed" : "stopped",
          farmingPermissionRequest: null,
        };
        await this.sendOutcomeReply(reply, stamp.generation, false);
        if (!outcomeCurrent()) return;
      }
      const requestedFarmingPermission =
        outcome.status === "stopped" || outcome.farmingPermissionRequest == null
          ? false
          : this.beginFarmingPermissionRequest(outcome.farmingPermissionRequest.plotSummary);
      taskStopReason = outcome.status === "stopped" ? (localStop ?? "failed") : "completed";
      await this.persistTaskExecutionOutcome(
        task.disclosure.goal,
        outcome,
        stamp,
        ownerText,
        outcomeCurrent,
      );
      if (verification && verification.status !== "completed" && outcomeCurrent()) {
        // High-level retry description only: no live lease, craft receipt or physical queue.
        this.unfinishedTaskSummary = JSON.stringify({
          goal: task.disclosure.goal,
          resourceGoal: task.disclosure.resourceGoal,
          verification: {
            status: verification.status,
            itemGoalMet: verification.itemGoalMet,
            maintenanceGoalMet: verification.maintenanceGoalMet,
          },
        });
        await this.persist();
      }
      if (!outcomeCurrent()) return;
      if (
        !stamp.routine &&
        !clarifyInspection &&
        !idleBatch &&
        (outcome.status === "completed" || outcome.status === "stopped") &&
        task.disclosure.resourceGoal === undefined &&
        verification === undefined
      ) {
        // Reserve a packet for the stopped notice without increasing the existing burst cap.
        await this.publishQueryReport(task, stamp, outcome.status === "stopped" ? 1 : 2);
        if (!outcomeCurrent()) return;
      }
      if (outcome.status === "completed") this.mood.record("task_completed");
      if (
        decision.kind === "continue_task" &&
        outcome.status === "active" &&
        !requestedFarmingPermission &&
        !this.farmingPermissionCoordinator.isPending()
      ) {
        if (!this.dependencies.taskController.isLeaseLive(task.lease)) return;
        this.dependencies.actionRunner.resumeAfterReplan(task.lease, this.worldGeneration);
      }
      keepTaskAlive =
        requestedFarmingPermission ||
        (outcome.status === "waiting_owner" && this.questions.snapshot()?.status === "pending") ||
        (outcome.status === "active" &&
          (this.dependencies.actionQueue.hasActiveTask(task.lease) ||
            this.pendingExecutionReplans > 0 ||
            this.farmObservationScheduler.hasPending(
              this.worldGeneration,
              taskLeaseKey(task.lease),
            )));
      if (outcome.status !== "active" && outcome.status !== "waiting_owner") {
        try {
          if (this.dependencies.actionQueue.hasActiveTask(task.lease)) {
            // Queue cancellation alone cannot abort an already dispatched physical action.
            // Preserve this outcome's reason rather than invoking the executor's owner-stop hook.
            this.dependencies.executor.stopAll({ preserveTask: true });
          }
        } finally {
          this.dependencies.actionQueue.cancelTask(task.lease, "task outcome finished");
        }
        resumeSuspendedGoal =
          outcome.status === "completed" &&
          (verification === undefined || verification.status === "completed");
      }
      // A one-off approach can finish on a later queue replan. The initial
      // acknowledgement is not the outcome. Report only the live separation,
      // never the planner's claimed distance or a promise of ongoing follow.
      if (
        !stamp.routine &&
        !practicalReply &&
        outcome.status === "completed" &&
        !hasLaterReplan() &&
        !this.dependencies.executor.isBusy() &&
        !this.dependencies.actionQueue.hasActiveTask(task.lease) &&
        this.failureContext.completedOwnerApproach(task, stamp.worldGeneration) &&
        walkSessionCurrent() &&
        this.isResourceGoalCurrent(task, stamp)
      ) {
        const pair = this.dependencies.minecraft.followPositions?.(
          this.dependencies.ownerUsername(),
        );
        const en = this.dependencies.mode.getProfile().language === "en";
        const gap =
          pair &&
          Math.hypot(
            pair.owner.x - pair.bot.x,
            pair.owner.y - pair.bot.y,
            pair.owner.z - pair.bot.z,
          );
        practicalReply =
          gap !== undefined && Number.isFinite(gap)
            ? en
              ? `I'm about ${gap.toFixed(1)} blocks from you now.`
              : `我现在离你大约 ${gap.toFixed(1)} 格。`
            : en
              ? "I can't see your current position to check our distance."
              : "我现在看不到你的位置，没法核对咱们之间的距离。";
      }
      if (practicalReply && outcomeCurrent()) {
        if (outcome.status === "stopped" && !localStop)
          this.rememberPracticalFailure(practicalReply);
        // This text is generated by runOwnerFishing from a local delivery receipt,
        // never by the model. Keep the normal screening and owner/session checks.
        if (stamp.routine === "fish" && stamp.fishFor === "owner")
          await this.sendOutcomeReply(
            practicalReply,
            stamp.generation,
            false,
            "chat",
            undefined,
            stamp,
            "localFishing",
          );
        else await this.sendOwnerReply(practicalReply, stamp);
      } else if (outcome.status === "stopped" && verification === undefined) {
        supportTrace(this.logger, task.lease.startedAt)("companion_outcome_stopped", {
          reason: walkUnconfirmed ? "unconfirmed" : "failed",
          provider: modelProvider(this.selectedModel),
        });
        if (walkUnconfirmed && !outcomeCurrent()) return;
        const reply = walkUnconfirmed
          ? walkUnconfirmedMessage
          : (this.queueBlockerReply(task.lease) ?? this.taskProgressNotice(task));
        if (!walkUnconfirmed) this.rememberPracticalFailure(reply);
        await this.sendOutcomeReply(reply, stamp.generation, false);
      }
      if (requestedFarmingPermission) {
        await this.sendOutcomeReply(farmingPermissionQuestion, stamp.generation, false);
      }
    } catch (error) {
      if (
        !this.isIntentCurrent(stamp) ||
        this.dependencies.taskController.current()?.id !== task?.id
      )
        return;
      if (task) {
        this.dependencies.taskController.stop("failed");
        task = undefined;
      }
      if (this.isIntentCurrent(stamp)) {
        await this.failTaskOnly(stamp.generation, error, undefined, { stage, stamp });
      }
    } finally {
      if (localRoutineLease && this.scout && sameTaskLease(this.scout.lease, localRoutineLease))
        this.scout = undefined;
      if (
        task &&
        this.isIntentCurrent(stamp) &&
        this.dependencies.taskController.current()?.id === task.id
      ) {
        if (
          !keepTaskAlive &&
          (taskStopReason !== "completed" ||
            !this.dependencies.confirmations.hasGameActions(task.lease))
        ) {
          if (
            resumeSuspendedGoal &&
            task.constraints &&
            this.suspendedTaskGoals.at(-1)?.childGoalId === task.constraints.goalId
          ) {
            this.preservedTerminal = { leaseKey: taskLeaseKey(task.lease), reason: "completed" };
          }
          this.dependencies.taskController.stop(taskStopReason);
        }
      }
      this.turnWorkCount -= 1;
      if (
        pendingParent &&
        !pendingParent.childGoalId &&
        pendingParent === this.suspendedTaskGoals.at(-1)
      ) {
        this.clearSuspendedTaskGoals("priority task did not start");
      } else if (inherited && !task && top && top === this.suspendedTaskGoals.at(-1)) {
        this.clearSuspendedTaskGoals("suspended task did not restart");
      }
      if (resumeSuspendedGoal && task && this.isIntentCurrent(stamp)) {
        await this.resumeLatestSuspendedGoal(task, stamp);
      }
    }
  }

  async requestAutonomousTurn(
    reason: AutonomyReason,
    { localOnly = false }: { localOnly?: boolean } = {},
  ): Promise<void> {
    if (
      localOnly &&
      reason !== "hungry" &&
      reason !== "food_shortage" &&
      reason !== "nearby_threat"
    )
      return;
    await this.modelSwitchTail;
    if (!this.running) return;
    if (!localOnly) await this.refreshMemoryThreads();
    const threadPair = this.currentThreadPair();
    if (!threadPair) return;
    const state = this.dependencies.mode.snapshot();
    if (state.mode === "friend" || state.paused) return;
    if (
      this.lookupController ||
      this.recallController ||
      this.autonomousRequestCount > 0 ||
      this.hasPendingOwnerDecision() ||
      this.hasActiveTask()
    )
      return;
    const generation = this.generation;
    this.autonomousRequestCount += 1;
    const queued = this.executionTurnTail
      .catch(() => undefined)
      .then(() => this.performAutonomousTurn(reason, generation, threadPair, localOnly))
      .catch((error: unknown) =>
        this.logger.error("companion_autonomous_turn_failed", { code: errorName(error) }),
      );
    this.executionTurnTail = queued;
    try {
      await queued;
    } finally {
      this.autonomousRequestCount -= 1;
    }
  }

  isBusyForAutonomy(): boolean {
    return (
      this.turnWorkCount > 0 ||
      this.activeIntentTurns.size > 0 ||
      this.activeExecutionTurn !== undefined ||
      this.recallController !== undefined ||
      this.recoveryFlight !== undefined ||
      this.autonomousRequestCount > 0 ||
      this.hasActiveTask() ||
      this.dependencies.executor.isBusy() ||
      this.mergeTimer !== undefined ||
      this.mergedMessages.length > 0
    );
  }

  /**
   * Accepts a message the owner typed in the WhiteLily desktop app. It enters
   * exactly the same owner-message path as a chat line typed in Minecraft, so
   * the same intent routing, task authority and reply delivery apply. Text is
   * never trusted more because it came from the app: it is still owner chat.
   * Returns false whenever the message would be dropped instead of becoming
   * an intent turn, so the desktop app never clears the composer on a lie.
   */
  submitOwnerMessage(text: string): boolean {
    if (!this.running) return false;
    const singleLine = text.replace(/[\r\n]+/g, " ").trim();
    if (singleLine.length === 0 || singleLine.length > 4_000) return false;
    if (
      singleLine !== "!survival off" &&
      !isHarvestWithdrawal(text) &&
      !this.canAdmitOwnerMessage() &&
      !(this.modelPauseAllowsLocal() && classifyLocalRequest(text))
    )
      return false;
    if (
      /[\r\n]/u.test(text) &&
      (this.loggingConsent.waiting ||
        requestsLogging(singleLine) ||
        miningRequest(singleLine) ||
        journeyRequest(singleLine) ||
        classifyLocalRequest(singleLine) ||
        houseControl(singleLine) ||
        singleLine.includes("钓") ||
        requestsPlanting(singleLine) ||
        (this.dependencies.delivery &&
          interpretDelivery(singleLine, this.currentDeliveryOffer()).kind !== "none") ||
        isAutonomyCommand(singleLine) ||
        isHarvestWithdrawal(singleLine))
    )
      return false;
    this.onOwnerMessage(singleLine, "desktop");
    return true;
  }

  desktopModelIssue(): ModelIssue | undefined {
    return this.running && !this.worldInvalidated ? this.lastModelIssue : undefined;
  }

  private noteModelFailure(error: unknown, reason?: ModelReason): void {
    const known =
      reason ??
      (error instanceof ModelTransportError
        ? error.reason
        : isAuthenticationFailure(error)
          ? "auth"
          : usageLimitErrorNames.has(errorName(error))
            ? "quota"
            : isServiceTermination(error)
              ? "stopped"
              : errorName(error) === "CodexInvalidStructureError"
                ? "invalid"
                : (networkReason(error) ??
                  (isTransportFailure(error) ? "unavailable" : undefined)));
    this.lastModelIssue = known
      ? { provider: modelProvider(this.selectedModel), reason: known }
      : undefined;
    supportTrace(this.logger)("model_failure", {
      provider: modelProvider(this.selectedModel),
      reason: known ?? "unknown",
    });
  }

  private taskProgressNotice(task: ActiveTask, toolFailure = false): string {
    const query = this.queryReport;
    return this.failureContext.describe(
      task,
      this.worldGeneration,
      query?.authority.taskId === task.id &&
        query.authority.worldGeneration === this.worldGeneration &&
        query.facts.size > 0,
      this.dependencies.executor.isBusy(),
      toolFailure,
    );
  }

  private failureNotice(paused: boolean, error?: unknown): string {
    if (
      !paused &&
      error instanceof Error &&
      error.name === "CodexInvalidStructureError" &&
      "queryProblem" in error
    ) {
      if (error.queryProblem === "missingSearchLimit")
        return "我连续两次查找方块时都没有指定要返回多少个方块，这次查找已停止。";
      if (error.queryProblem === "invalidQueryArguments")
        return "我发给游戏的查询参数连续两次无效，已停止这次查询。";
    }
    const provider = modelProvider(this.selectedModel);
    const issue: ModelIssue | undefined =
      errorName(error) === "CodexInvalidStructureError"
        ? { provider, reason: "invalid" }
        : this.lastModelIssue;
    if (issue?.provider === "openai" && issue.reason === "auth")
      return (
        "ChatGPT 登录验证失败，请在软件里重新登录。" +
        (paused ? "我已安全暂停，登录后可点“恢复对话”。" : "")
      );
    if (issue) return gameModelNotice(issue, paused);
    if (paused && provider !== "openai")
      return gameModelNotice({ provider, reason: "unavailable" }, true);
    if (paused) return unavailableMessage;
    const model =
      provider === "local" ? "本机 Qwen3" : provider === "deepseek" ? "DeepSeek API" : "ChatGPT";
    return model + " 没有返回可用的答复。请在软件的模型设置里检查连接。";
  }

  desktopRecoveryState(): "required" | "recovering" | "failed" | undefined {
    if (!this.running || this.worldInvalidated || this.dependencies.taskController.current())
      return undefined;
    if (this.recoveryFlight) return "recovering";
    if (this.codexUnhealthyReason === "recovery_required") return "required";
    if (
      this.codexUnhealthyReason === "recovery_failed" ||
      this.codexUnhealthyReason === "model_unavailable"
    )
      return "failed";
    if (this.codexHealthy && this.currentThreadPair() && this.dependencies.mode.snapshot().paused) {
      return "required";
    }
    return undefined;
  }

  requestDesktopRecovery(): boolean {
    const state = this.desktopRecoveryState();
    if (state !== "required" && state !== "failed") return false;
    void this.recoverSingleFlight(this.generation, undefined, true);
    return true;
  }

  adjustOwnerTaskLimits(privateId: string, changes: Partial<TaskLimits>): TaskLimits {
    const task = this.dependencies.taskController.current();
    // Delivery, scouting, survival and suspended goals have separate fixed scopes.
    if (
      !task ||
      task.id !== privateId ||
      !this.adjustableOwnerLease ||
      !sameTaskLease(task.lease, this.adjustableOwnerLease) ||
      !this.canAdmitOwnerMessage() ||
      this.worldInvalidated ||
      this.dependencies.mode.snapshot().paused ||
      this.suspendedTaskGoals.length ||
      this.dependencies.compatibilityVerified?.() !== true ||
      this.dependencies.safetyPresetAllows?.() !== true ||
      this.dependencies.confirmations.hasGameActions(task.lease) ||
      this.questions.snapshot()?.status === "pending"
    )
      throw new Error("Task cannot be adjusted");
    return this.dependencies.taskController.adjustTaskLimits(privateId, changes);
  }

  submitDesktopConfirmation(text: string): boolean {
    if (!this.canAdmitOwnerMessage() || /[\r\n]/u.test(text)) return false;
    const command = parseLocalCommand(text);
    if (command?.kind !== "allow" && command?.kind !== "deny") return false;
    const task = this.dependencies.taskController.current();
    if (
      !task ||
      this.decidingConfirmations.has(command.confirmationId) ||
      !this.dependencies.confirmations.inspectGameAction(command.confirmationId, task.lease).ok
    )
      return false;
    if (this.acceptQuotation(text, "desktop")) return false;
    this.transcript.append("owner", text);
    void this.handleCommand(command).catch((error: unknown) =>
      this.logger.error("desktop_confirmation_failed", { code: errorName(error) }),
    );
    return true;
  }

  /** Whether an owner message submitted now would start an intent turn. */
  private canAdmitOwnerMessage(): boolean {
    if (
      !this.running ||
      this.recoveryFlight ||
      !this.codexHealthy ||
      this.currentThreadPair() === undefined
    )
      return false;
    return (
      !this.dependencies.mode.snapshot().paused || this.canAcceptFreshWorldInvalidatedOwnerTurn()
    );
  }

  /** Records a companion line sent through an ActionExecutor say action. */
  recordCompanionSay(message: string): void {
    this.transcript.append("companion", message);
    if (this.running) this.recentDialogue.append("companion", message, Date.now());
  }

  /** Recent owner/companion lines, oldest first, for the desktop transcript view. */
  recentTranscript(): readonly CompanionTranscriptEntry[] {
    return this.transcript.snapshot();
  }

  /** Private runtime facts only: not a task lease, permission, or public UI snapshot. */
  captureLegacyReviewIdle(): () => void {
    this.assertLegacyReviewIdle();
    const modeCurrent = this.dependencies.mode.captureAuthorityEpoch();
    const taskCurrent = this.dependencies.taskController.captureAuthorityEpoch();
    const epoch = this.legacyReviewEpoch;
    const generation = this.generation;
    const worldGeneration = this.worldGeneration;
    const messageSequence = this.messageSequence;
    this.assertLegacyReviewIdle();
    return () => {
      if (
        !modeCurrent() ||
        !taskCurrent() ||
        this.legacyReviewEpoch !== epoch ||
        this.generation !== generation ||
        this.worldGeneration !== worldGeneration ||
        this.messageSequence !== messageSequence
      )
        throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
      try {
        this.assertLegacyReviewIdle();
      } catch {
        throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_STALE");
      }
    };
  }

  private assertLegacyReviewIdle(): void {
    const unavailable = () => {
      throw new LegacyMaintenanceReviewError("LEGACY_REVIEW_NOT_IDLE");
    };
    try {
      const mode = this.dependencies.mode.snapshot();
      if (
        !this.running ||
        this.starting ||
        this.worldInvalidated ||
        !mode.paused ||
        mode.taskId !== null ||
        this.dependencies.taskController.current() !== null ||
        this.unfinishedTaskSummary !== null ||
        this.turnWorkCount !== 0 ||
        this.activeIntentTurns.size !== 0 ||
        this.activeExecutionTurn !== undefined ||
        this.recoveryFlight !== undefined ||
        this.autonomousRequestCount !== 0 ||
        this.pendingExecutionReplans !== 0 ||
        this.suspendedTaskGoals.length !== 0 ||
        this.mergeTimer !== undefined ||
        this.mergedMessages.length !== 0 ||
        this.questionPreparation !== undefined ||
        this.questions.snapshot()?.status === "pending" ||
        this.dependencies.executor.isBusy()
      )
        unavailable();
      const snapshot = this.dependencies.actionQueue.snapshot();
      if (
        !Array.isArray(snapshot.items) ||
        snapshot.items.some((item) => !["completed", "failed", "cancelled"].includes(item.status))
      )
        unavailable();
    } catch {
      unavailable();
    }
  }

  queueExecutionContext(): QueuedActionExecutionContext | null {
    const task = this.dependencies.taskController.current();
    if (!task) return null;
    return {
      taskLease: { ...task.lease },
      worldGeneration: this.worldGeneration,
    };
  }

  /** Internal live task provenance; persistence never reactivates physical authority. */
  resourceExecutionContext():
    | (Omit<TrustedResourceActionContext, "worldId" | "ownerRevision" | "plantingAuthorized"> & {
        deadlineAt: number;
      })
    | null {
    if (!this.running || this.worldInvalidated || this.isWaitingForOwner()) return null;
    const task = this.dependencies.taskController.current();
    if (!task || !this.dependencies.taskController.isLeaseLive(task.lease)) return null;
    return {
      taskLease: { ...task.lease },
      worldGeneration: this.worldGeneration,
      goalId: task.id,
      deadlineAt: task.lease.startedAt + task.disclosure.limits.maxDurationMs,
      goalMode: task.disclosure.goalMode ?? "normal_harvest",
      allowedActions: [...task.disclosure.expectedActions],
      remainingBudget: taskBudgetView(this.dependencies.taskController.budgetSnapshot(), Date.now())
        .remaining,
    };
  }

  resourceWorldGeneration(): number {
    return this.worldGeneration;
  }

  craftingProgress(request: CraftingPlanRequest, turnLease: string): CraftingPlanProgress {
    const task = this.dependencies.taskController.current();
    const lease = this.dependencies.budget.currentTaskLease(turnLease);
    const authority = this.questionTurnAuthority;
    if (
      !this.running ||
      this.worldInvalidated ||
      !task ||
      !lease ||
      !authority ||
      !sameTaskLease(task.lease, lease) ||
      authority.taskId !== task.id ||
      authority.turnLease !== turnLease ||
      authority.worldGeneration !== this.worldGeneration ||
      authority.generation !== this.generation ||
      authority.messageSequence !== this.messageSequence ||
      authority.ownerRevision !== (this.dependencies.ownerIdentity?.snapshot().revision ?? 0)
    )
      throw new Error("RESOURCE_REFERENCE_STALE");
    if (request.origin === "have") return { confirmedCraftCount: null };
    const goal = task.disclosure.resourceGoal;
    if (
      !goal ||
      goal.origin !== request.origin ||
      goal.count !== request.count ||
      goal.itemName.replace(/^minecraft:/, "") !== request.itemName.replace(/^minecraft:/, "")
    )
      throw new Error("RESOURCE_PLAN_GOAL_MISMATCH");
    const evidence = this.resourceGoalEvidence;
    if (!evidence?.scope) return { confirmedCraftCount: null };
    try {
      if (!evidence.owner.isLive() || !evidence.port.isCurrentGoal(evidence.scope))
        return { confirmedCraftCount: null };
      const count = evidence.port.confirmedCraftCount(evidence.scope, request.itemName);
      if (
        this.resourceGoalEvidence !== evidence ||
        !evidence.port.isCurrentGoal(evidence.scope) ||
        !Number.isSafeInteger(count) ||
        count < 0
      )
        return { confirmedCraftCount: null };
      return { confirmedCraftCount: count };
    } catch {
      return { confirmedCraftCount: null };
    }
  }

  private retireResourceGoalEvidence(): void {
    const binding = this.resourceGoalEvidence;
    this.resourceGoalEvidence = undefined;
    if (binding?.scope) binding.port.invalidateGoal(binding.scope);
  }

  private observeExperienceAction(event: AttributedActionResult): void {
    const trace = this.taskExperience;
    if (
      !trace ||
      !event.taskLease ||
      !sameTaskLease(trace.lease, event.taskLease) ||
      trace.worldGeneration !== event.worldGeneration ||
      trace.worldGeneration !== this.worldGeneration
    )
      return;
    delete trace.verified;
    if (trace.actions.length >= 128) {
      trace.complete = false;
      trace.overflowed = true;
      return;
    }
    const action = event.action;
    if (action.kind === "transfer_item") {
      trace.complete = false;
      return;
    }
    const step: ExperienceStep = { kind: action.kind };
    if ("itemName" in action) step.itemName = action.itemName.replace(/^minecraft:/, "");
    if ("count" in action) step.count = action.count;
    const reason =
      event.result.status === "failed" ? event.result.reason.replace(/^Error: /, "") : "";
    const methodFailure =
      (step.kind === "craft_item" && reason === `no craftable recipe for ${step.itemName}`) ||
      [
        "missing supported fuel for smelting",
        "crop is not mature",
        "target block is not wheat",
        "RESOURCE_SEEDS_UNAVAILABLE",
        "RESOURCE_PLANT_PREREQUISITE_CHANGED",
        "RESOURCE_PLOT_REPLACED",
      ].includes(reason);
    trace.actions.push({ step, status: event.result.status, methodFailure });
    if (event.result.status !== "completed") trace.complete = false;
  }

  private prepareVerifiedExperience(
    task: ActiveTask,
    verification: GoalVerification,
    chainIdle: boolean,
    confirmedCraftCount: number,
  ): void {
    const trace = this.taskExperience;
    if (
      !trace ||
      !sameTaskLease(trace.lease, task.lease) ||
      !trace.complete ||
      !chainIdle ||
      confirmedCraftCount <= 0 ||
      verification.status !== "completed" ||
      trace.gameVersion !== this.dependencies.verifiedGameVersion?.()
    )
      return;
    const itemName = trace.goal.itemName.replace(/^minecraft:/, "");
    // A holding goal can already be satisfied before any action. Only a related
    // production step can establish a reusable production method in this version.
    if (!trace.actions.some(({ step }) => step.kind === "craft_item" && step.itemName === itemName))
      return;
    trace.verified = {
      taskId: trace.taskId,
      resourceGoal: { ...trace.goal },
      gameVersion: trace.gameVersion,
      skillVersion: EXPERIENCE_SKILL_VERSION,
      verification: structuredClone(verification),
      steps: trace.actions.map(({ step }) => ({ ...step })),
      resultChain: {
        taskId: trace.taskId,
        complete: true,
        completedActionCount: trace.actions.length,
      },
    };
  }

  private finishExperience(reason: TaskStopReason, lease?: TaskLease): void {
    const trace = this.taskExperience;
    const store = this.dependencies.verifiedExperiences;
    if (!trace || (lease && !sameTaskLease(trace.lease, lease))) return;
    this.taskExperience = undefined;
    if (!store) return;
    const completed = reason === "completed" && trace.complete && trace.verified !== undefined;
    const matching = (trace.overflowed ? [] : trace.candidates).filter(
      (candidate) =>
        trace.actions.length > 0 &&
        trace.actions.length <= candidate.steps.length &&
        trace.actions.every(({ step }, index) => {
          const expected = candidate.steps[index]!;
          return step.kind === expected.kind && step.itemName === expected.itemName;
        }),
    );
    const candidate =
      matching.find((entry) => entry.steps.length === trace.actions.length) ?? matching[0];
    let outcome: ExperienceUse["outcome"] = "interrupted";
    if (completed && candidate?.steps.length === trace.actions.length) outcome = "verified_success";
    else if (reason === "model_unavailable" || reason === "failed") outcome = "service_unavailable";
    if (reason === "failed" && trace.actions.at(-1)?.methodFailure) outcome = "method_failure";
    this.experiencePersistenceTail = this.experiencePersistenceTail.then(async () => {
      if (completed) {
        try {
          const result = await store.commitVerified(trace.verified!);
          if (result === "capacity" || result === "rejected")
            this.reportExperienceFailure("verified_experience_write_failed", result);
        } catch (error) {
          this.reportExperienceFailure("verified_experience_write_failed", errorName(error));
        }
      }
      if (candidate) {
        try {
          const result = await store.recordUse({
            experienceId: candidate.id,
            taskId: trace.taskId,
            outcome,
          });
          if (result === "unavailable")
            this.reportExperienceFailure("verified_experience_use_failed", result);
        } catch (error) {
          this.reportExperienceFailure("verified_experience_use_failed", errorName(error));
        }
      }
    });
  }

  private reportExperienceFailure(event: string, code: string): void {
    try {
      void Promise.resolve(this.logger.error(event, { code })).catch(() => undefined);
    } catch {
      // Optional experience diagnostics must not change an already verified task result.
    }
  }

  private liveCraftScope(task: ActiveTask): GoalEvidenceScope | undefined {
    const evidence = this.resourceGoalEvidence;
    if (!evidence?.scope || !evidence.port.reviseGoalQuantity) return;
    try {
      if (
        sameTaskLease(task.lease, evidence.owner.taskLease) &&
        evidence.owner.isLive() &&
        evidence.port.isCurrentGoal(evidence.scope) &&
        this.resourceGoalEvidence === evidence
      )
        return evidence.scope;
    } catch {
      // An unreachable or invalidated receipt must not reset verified progress.
    }
    return;
  }

  /** Long-lived task ownership, deliberately independent of model-turn/message stamps. */
  private bindResourceGoalEvidence(
    task: ActiveTask,
    revisionFrom?: GoalEvidenceScope,
  ): GoalEvidenceScope | undefined {
    const resourceGoal = task.disclosure.resourceGoal;
    const previous = this.resourceGoalEvidence;
    if (!resourceGoal) {
      this.retireResourceGoalEvidence();
      return;
    }
    let port: ResourceEvidencePort | undefined;
    try {
      port = this.dependencies.minecraft.getResourceEvidence?.();
    } catch {
      /* Unsupported stays unverified. */
    }
    if (!port) {
      this.retireResourceGoalEvidence();
      return;
    }
    const worldGeneration = this.worldGeneration;
    const ownerRevision = this.dependencies.ownerIdentity?.snapshot().revision ?? 0;
    const deadlineAt = task.lease.startedAt + task.disclosure.limits.maxDurationMs;
    const goalKey = JSON.stringify(resourceGoal);
    if (
      previous &&
      previous.port === port &&
      sameTaskLease(previous.owner.taskLease, task.lease) &&
      previous.owner.goalId === task.id &&
      previous.owner.worldGeneration === worldGeneration &&
      previous.owner.ownerRevision === ownerRevision &&
      previous.owner.deadlineAt === deadlineAt &&
      JSON.stringify(previous.owner.resourceGoal) === goalKey
    )
      return revisionFrom ? undefined : previous.scope;
    if (revisionFrom) {
      if (previous?.scope !== revisionFrom || previous.port !== port) return;
    } else this.retireResourceGoalEvidence();
    const binding: NonNullable<CompanionService["resourceGoalEvidence"]> = {
      port,
      scope: undefined,
      owner: {
        goalId: task.id,
        taskLease: Object.freeze({ ...task.lease }),
        worldGeneration,
        ownerRevision,
        deadlineAt,
        resourceGoal: Object.freeze({ ...resourceGoal }),
        isLive: () => {
          if (
            this.resourceGoalEvidence !== binding ||
            !this.running ||
            this.worldInvalidated ||
            this.worldGeneration !== worldGeneration ||
            (this.dependencies.ownerIdentity?.snapshot().revision ?? 0) !== ownerRevision ||
            this.dependencies.minecraft.getResourceEvidence?.() !== port
          )
            return false;
          const current = this.dependencies.taskController.current();
          const now = Date.now();
          return (
            !!current &&
            sameTaskLease(current.lease, task.lease) &&
            current.id === task.id &&
            JSON.stringify(current.disclosure.resourceGoal) === goalKey &&
            current.lease.startedAt + current.disclosure.limits.maxDurationMs === deadlineAt &&
            Number.isFinite(now) &&
            now >= task.lease.startedAt &&
            now < deadlineAt &&
            this.dependencies.taskController.isLeaseLive(task.lease)
          );
        },
      },
    };
    this.resourceGoalEvidence = binding;
    try {
      binding.scope = revisionFrom
        ? port.reviseGoalQuantity!(revisionFrom, binding.owner)
        : port.bindGoal(binding.owner);
      if (this.resourceGoalEvidence === binding) return binding.scope;
      port.invalidateGoal(binding.scope);
    } catch {
      if (this.resourceGoalEvidence === binding) this.retireResourceGoalEvidence();
      if (revisionFrom) port.invalidateGoal(revisionFrom);
    }
    return;
  }
  private isResourceGoalCurrent(task: ActiveTask, stamp: IntentStamp): boolean {
    return this.isIntentCurrent(stamp) && this.isTaskLeaseCurrent(task);
  }

  private isTaskLeaseCurrent(task: ActiveTask): boolean {
    const current = this.dependencies.taskController.current();
    if (!current || !sameTaskLease(current.lease, task.lease)) return false;
    const now = Date.now();
    if (
      !Number.isFinite(now) ||
      now < task.lease.startedAt ||
      now - task.lease.startedAt >= task.disclosure.limits.maxDurationMs
    ) {
      this.dependencies.taskController.stop("timeout");
      return false;
    }
    return true;
  }
  private async verifyCompletedResourceGoal(
    task: ActiveTask,
    stamp: IntentStamp,
  ): Promise<
    | { verification: GoalVerification; outstandingPlots: number; confirmedCraftCount: number }
    | undefined
  > {
    const current = () => this.isResourceGoalCurrent(task, stamp);
    const evidence = this.resourceGoalEvidence;
    this.dependencies.actionRunner.suspend(task.lease, "verifying_resource_goal");
    this.dependencies.actionQueue.cancelTask(task.lease, "verifying_resource_goal");
    try {
      await this.dependencies.actionRunner.waitForIdle();
      await this.dependencies.executor.waitForIdle();
      if (!current()) return undefined;
      const observationStartedAt = Date.now();
      const inventoryWorldGeneration = this.worldGeneration;
      const reader = this.dependencies.minecraft.getResourceReader?.();
      if (!reader) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
      const inventory = await reader.inventory(new AbortController().signal);
      if (!current()) return undefined;
      const maintenance = await this.dependencies.resourceMaintenance?.view();
      if (!current()) return undefined;
      const outstandingPlots = maintenance?.outstandingPlots ?? 0;
      const confirmedCraftCount =
        evidence?.scope && evidence === this.resourceGoalEvidence
          ? evidence.port.confirmedCraftCount(
              evidence.scope,
              task.disclosure.resourceGoal!.itemName,
            )
          : 0;
      return {
        verification: verifyGoalEvidence({
          resourceGoal: task.disclosure.resourceGoal ?? null,
          currentWorldGeneration: this.worldGeneration,
          inventoryWorldGeneration,
          inventory,
          confirmedCraftCount,
          outstandingPlots,
          maintenanceAvailable: maintenance?.status === "ready",
          observationStartedAt,
          now: Date.now(),
        }),
        outstandingPlots,
        confirmedCraftCount,
      };
    } catch {
      if (!current()) return undefined;
      return {
        verification: {
          status: "unverified",
          itemGoalMet: false,
          maintenanceGoalMet: false,
          reasonCodes: ["RESOURCE_GOAL_EVIDENCE_UNAVAILABLE"],
        },
        outstandingPlots: 0,
        confirmedCraftCount: 0,
      };
    }
  }

  private async ambientDialogue(
    reason: AutonomyReason,
    generation: number,
    publication: AutonomousPublicationScope,
  ) {
    const world = await this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername());
    if (!publication.isLive()) return;
    const evidence = JSON.stringify([
      reason,
      generation,
      this.worldGeneration,
      this.messageSequence,
      world.health,
      world.food,
      world.weather,
      world.nearbyHostiles,
      world.inventorySummary,
    ]);
    const dialogue = await this.dialogueContext("self", this.lastAmbientEvidence !== evidence);
    if (!publication.isLive()) return;
    publication.muted = !dialogue.hasNewEvidence || dialogue.preferences.proactive === "quiet";
    publication.evidence = evidence;
    return { dialogue, world };
  }

  private async performAutonomousTurn(
    reason: AutonomyReason,
    generation: number,
    threadPair: CodexThreadPair,
    localOnly: boolean,
  ): Promise<void> {
    const publication = this.autonomousPublicationScope(generation, threadPair);
    this.turnWorkCount += 1;
    try {
      if (!this.isCurrent(generation) || !this.executionThreadId) return;
      const state = this.dependencies.mode.snapshot();
      if (state.mode === "friend" || state.paused) return;
      if (this.hasActiveTask() || this.hasPendingOwnerDecision()) return;
      const ownerOnline = await this.dependencies.minecraft.isOwnerOnline(
        this.dependencies.ownerUsername(),
      );
      const compatibilityVerified =
        state.mode === "autonomous"
          ? await (this.dependencies.compatibilityVerified?.() ?? false)
          : false;
      const safetyPresetAllows =
        state.mode === "autonomous"
          ? await (this.dependencies.safetyPresetAllows?.() ?? false)
          : false;
      const settings = this.dependencies.mode.getModeSettings();
      const policyInput = {
        mode: state.mode,
        settings,
        ownerOnline,
        hasActiveTask: this.hasActiveTask(),
        compatibilityVerified,
        safetyPresetAllows,
      } as const;
      const allowedProactiveKinds: ProactiveKind[] =
        state.mode === "balanced"
          ? [
              ...(isUnsolicitedActivityAllowed({
                ...policyInput,
                activity: "proactive_chat",
              })
                ? (["chat"] as const)
                : []),
              ...(isUnsolicitedActivityAllowed({
                ...policyInput,
                activity: "suggestion",
              })
                ? (["suggestion"] as const)
                : []),
            ]
          : [];
      if (
        state.mode === "balanced"
          ? allowedProactiveKinds.length === 0
          : !isUnsolicitedActivityAllowed({
              ...policyInput,
              activity: "low_risk_micro_action",
            })
      )
        return;
      if (!publication.isLive()) return;
      const permitsTools = state.mode === "autonomous";
      if (permitsTools && this.dependencies.survival) {
        if (localOnly && reason === "nearby_threat") {
          const available = this.dependencies.survival.canRetreat?.();
          supportTrace(this.logger)("game_session", {
            kind: "retreat_check",
            result: available === undefined ? "unavailable" : available ? "eligible" : "not_ready",
          });
          if (!available) return;
        }
        const result = await this.dependencies.survival.run(reason, publication.isLive);
        if (result) {
          if (!result.reply || !publication.isLive()) return;
          const safetyNotice =
            result.status === "unknown" ||
            result.reason === "danger" ||
            result.reason === "low_health";
          if (!safetyNotice) {
            if (localOnly) return;
            try {
              if (!(await this.ambientDialogue(reason, generation, publication))) return;
            } catch {
              // Don't speak if we couldn't check the owner's preferences or current evidence.
              return;
            }
          }
          await this.sendOutcomeReply(result.reply, generation, true, "chat", publication);
          return;
        }
      }
      // No grant, no controller or a mode change must never turn a local check into a model call.
      if (localOnly) return;
      const disclosure = permitsTools ? autonomousMicroTaskDisclosure(reason) : undefined;
      let prompt: string;
      try {
        const context = await this.ambientDialogue(reason, generation, publication);
        if (!context) return;
        const { dialogue, world } = context;
        prompt = buildCompanionAutonomousTurn({
          dialogue,
          mode: this.dependencies.mode.getMode(),
          profile: this.dependencies.mode.getProfile(),
          reason,
          world,
          memories: (await this.searchMemories(reason)).slice(0, 8),
        });
      } catch (error) {
        await this.failTaskOnly(generation, error, publication);
        return;
      }
      if (!publication.isLive()) return;
      const outcome = await this.resolveOutcome(
        prompt,
        generation,
        undefined,
        disclosure,
        {
          toolsEnabled: permitsTools,
          taskForbidden: true,
          repairPrompt:
            state.mode === "balanced"
              ? balancedRepairPrompt(allowedProactiveKinds)
              : autonomousRepairPrompt,
          ...(state.mode === "balanced" ? { allowedProactiveKinds } : {}),
          ...(permitsTools ? { allowedToolActions: autonomousMicroToolActions } : {}),
          publication,
        },
        threadPair,
      );
      if (!outcome || !publication.isLive()) return;
      await this.persistOutcome(outcome, publication.isLive);
      if (publication.muted || !publication.isLive()) return;
      await this.sendOutcomeReply(
        outcome.reply,
        generation,
        true,
        outcome.proactiveKind ?? "chat",
        publication,
      );
    } finally {
      this.turnWorkCount -= 1;
    }
  }

  private async resolveOutcome(
    prompt: string,
    generation: number,
    ownerText?: string,
    disclosure?: TaskDisclosure,
    options: {
      readonly toolsEnabled?: boolean;
      readonly taskForbidden?: boolean;
      readonly allowedToolActions?: readonly ToolActionKind[];
      readonly repairPrompt?: string;
      readonly allowedProactiveKinds?: readonly ProactiveKind[];
      readonly publication?: AutonomousPublicationScope;
    } = {},
    threadPair?: CodexThreadPair,
  ): Promise<CompanionTurnOutcome | undefined> {
    let outcome: CompanionTurnOutcome | undefined;
    let task: ActiveTask | undefined;
    let taskStopReason: TaskStopReason = "failed";
    try {
      if (disclosure) {
        const prepared = this.dependencies.taskController.prepare(
          disclosure,
          this.dependencies.requestedTaskLimits,
        );
        // World defaults may tighten an internal micro-task, never expand its declared bounds.
        for (const key of taskLimitKeys) {
          prepared.limits[key] = Math.min(prepared.limits[key], disclosure.limits[key]);
        }
        if (!this.isCurrent(generation)) return undefined;
        this.locallyContainedTaskLeaseKey = undefined;
        task = this.dependencies.taskController.start(prepared, prepared.limits);
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await this.sendAttempt(
          "execution",
          attempt === 0 ? prompt : (options.repairPrompt ?? repairPrompt),
          generation,
          true,
          // Keep the original task deadline, but never grant tools for a format correction.
          task,
          attempt === 0 && (options.toolsEnabled ?? true),
          attempt === 0 && options.allowedToolActions
            ? { allowedActions: options.allowedToolActions }
            : undefined,
          undefined,
          threadPair,
          options.publication,
        );
        if (!result) return undefined;
        const json = this.parseJson(result.text);
        const parsed = companionTurnOutcomeSchema.safeParse(json);
        let reason: "invalid_json" | "schema" | "task_forbidden" | "proactive_kind" | "memory";
        if (!parsed.success) reason = json === undefined ? "invalid_json" : "schema";
        else if (options.taskForbidden === true && parsed.data.task !== null)
          reason = "task_forbidden";
        else if (
          options.allowedProactiveKinds !== undefined &&
          (parsed.data.proactiveKind === null ||
            parsed.data.proactiveKind === undefined ||
            !options.allowedProactiveKinds.includes(parsed.data.proactiveKind))
        )
          reason = "proactive_kind";
        else if (!this.memoryCandidatesValid(parsed.data, ownerText)) reason = "memory";
        else {
          outcome = parsed.data;
          break;
        }
        if (task) {
          try {
            void this.logger
              .info?.("autonomous_outcome_rejected", { attempt: attempt + 1, reason })
              .catch(() => undefined);
          } catch {
            // Diagnostics must not affect repair or task cleanup.
          }
        }
      }
      if (!outcome) {
        const error = new Error();
        error.name = "CodexInvalidStructureError";
        await this.failTaskOnly(generation, error, options.publication);
        task = undefined;
        return undefined;
      }
      taskStopReason = "completed";
      return outcome;
    } catch (error) {
      if (task) {
        this.dependencies.taskController.stop("failed");
        task = undefined;
      }
      await this.failTaskOnly(generation, error, options.publication);
      return undefined;
    } finally {
      if (task && this.dependencies.taskController.current()?.id === task.id) {
        if (
          taskStopReason !== "completed" ||
          !this.dependencies.confirmations.hasGameActions(task.lease)
        ) {
          this.dependencies.taskController.stop(taskStopReason);
        }
      }
    }
  }

  // This is a check on chat output, never a reason to open, resume or settle a task.
  private async sendChatReply(text: string, reply: string, stamp: IntentStamp): Promise<void> {
    const lines = text.split("\n");
    if (!lines.every(asksWalkArrival) || !this.isIdleDialogue(stamp)) {
      this.lastWalk = undefined;
      return this.sendOwnerReply(reply, stamp);
    }
    const walk = this.lastWalk;
    const unknown = "我现在还不能确认是否到达。";
    if (
      !walk ||
      walk.nextMessage !== stamp.messageSequence - lines.length + 1 ||
      walk.ownerRevision !== stamp.ownerRevision ||
      walk.contextEpoch !== stamp.contextEpoch ||
      walk.worldGeneration !== stamp.worldGeneration ||
      Date.now() >= walk.expiresAt ||
      !walk.handoff.isCurrent()
    ) {
      this.lastWalk = undefined;
      return this.sendOwnerReply(claimsArrival(reply) ? unknown : reply, stamp);
    }
    const here = await this.observeWalkArrival(walk.destination);
    if (
      this.lastWalk !== walk ||
      !this.isIntentCurrent(stamp) ||
      !walk.handoff.isCurrent() ||
      !this.isIdleDialogue(stamp)
    )
      return;
    walk.nextMessage = stamp.messageSequence + 1;
    return this.sendOwnerReply(
      here && Date.now() < walk.expiresAt ? "我现在就在刚才指定的地点附近。" : unknown,
      stamp,
    );
  }

  private sendOwnerReply(reply: string, stamp: IntentStamp): Promise<void> {
    return this.sendOutcomeReply(reply, stamp.generation, false, "chat", undefined, stamp);
  }

  private async sendOutcomeReply(
    reply: string,
    generation: number,
    proactive: boolean,
    proactiveKind: ProactiveKind = "chat",
    publication?: AutonomousPublicationScope,
    owner?: IntentStamp,
    receipt?: "localFishing",
  ): Promise<void> {
    if (!reply || !this.isCurrent(generation)) return;
    if (publication && (!publication.isLive() || publication.published.has(reply))) return;
    const screened = publicModelSpeech(reply, !proactive && owner?.coordinatesRequested === true);
    const line = renderGameChoices(reflowModelReply(screened));
    let publicReply =
      receipt !== "localFishing" &&
      (claimsItemHandoff(line) || (line !== screened && claimsItemHandoff(screened)))
        ? this.dependencies.delivery
          ? "还没有核实交付结果。你可以直接告诉我要交付的物品和数量。"
          : "我现在没法把物品直接交给你，拿在手上也不会进你的背包。"
        : line;
    if (
      this.dependencies.delivery &&
      /我现在没法把(?:东西|物品)(?:直接)?(?:递给你|扔给你捡)/u.test(publicReply)
    )
      publicReply = "请直接说物品和数量，比如“给我两条熟鳕鱼”或“把三块泥土放进最近的箱子”。";
    // Validate all chunks before publishing even the first part of a reply.
    let chunks = splitForMinecraft(publicReply);
    if (chunks.some(looksLikeChatCommand)) {
      publicReply = blockedCommandNotice;
      chunks = [publicReply];
    }
    if (proactive) {
      if (!this.canPublishProactively(proactiveKind, publication)) {
        return;
      }
    }
    let marked = false;
    const epoch = this.memoryReset;
    for (const chunk of chunks) {
      if (
        !this.isCurrent(generation) ||
        (owner && !this.isIntentCurrent(owner)) ||
        (publication && !this.canPublishProactively(proactiveKind, publication))
      )
        return;
      await this.dependencies.minecraft.say(chunk);
      this.transcript.append("companion", chunk);
      if (proactive && !marked) {
        if (publication) {
          if (!publication.isLive()) return;
          this.markPublication(publication, proactiveKind);
        } else this.dependencies.autonomy.markProactiveChat();
        marked = true;
      }
    }
    // Only quote delivered speech. Screen the whole utterance, never a split credential.
    if (this.isCurrent(generation) && epoch === this.memoryReset)
      this.recentDialogue.append("companion", publicReply, Date.now());
  }

  private handleOwnerIntentTimeout(stamp: IntentStamp): "stale" | "stopped" | "preserved" {
    const lease = stamp.taskLeaseAtDispatch;
    const { actionQueue, taskController } = this.dependencies;
    if (
      !stamp.ownerReceipt?.taskCurrent() ||
      (lease && !taskController.isLeaseLive(lease)) ||
      !this.isIntentCurrent(stamp)
    )
      return "stale";
    if (
      !lease ||
      !stamp.ownerReceipt.interrupted ||
      stamp.questionReceipt ||
      stamp.farmingPermissionEpochAtDispatch !== undefined ||
      this.hasPendingOwnerDecision() ||
      this.loggingConsent.waiting ||
      this.queuedConfirmations.size ||
      actionQueue.hasPendingConfirmation(lease)
    )
      return "preserved";
    // The owner's intent is unknown. Retire even late queued work for this
    // suspended lease without resuming any action or interrupting a new task.
    taskController.stop("timeout");
    // Terminal cleanup invalidates the old turn synchronously. Only the notice
    // may cross that single transition, and only for the same owner message.
    if (
      taskController.current() ||
      (!this.isIntentCurrent(stamp) &&
        !this.isIntentCurrent({ ...stamp, generation: stamp.generation + 1 }))
    )
      return "stale";
    return "stopped";
  }

  private async sendAttempt(
    role: "intent" | "execution",
    prompt: string,
    generation: number,
    trackAsActive: boolean,
    task: ActiveTask | undefined,
    toolsEnabled: boolean,
    authorization?: TurnToolAuthorization,
    applicability: (() => boolean) | IntentStamp = () => true,
    threadPair?: CodexThreadPair,
    publication?: AutonomousPublicationScope,
    coordinatesRequested = false,
    localFollowUp?: LocalFollowUp,
    onIntentTimeout?: () => "stale" | "stopped" | "preserved",
  ): Promise<CodexTurnResult | undefined> {
    if (role === "intent" && toolsEnabled) {
      throw new Error("intent turns cannot enable tools");
    }
    const pair = threadPair ?? this.currentThreadPair();
    if (
      this.memoryPublication !== this.memoryReset ||
      pair?.intentThreadId !== this.intentThreadId ||
      pair?.executionThreadId !== this.executionThreadId
    )
      return undefined;
    const threadId = role === "intent" ? pair?.intentThreadId : pair?.executionThreadId;
    let expired = false;
    const isAttemptCurrent = () =>
      !expired &&
      this.isCurrent(generation) &&
      (typeof applicability === "function" ? applicability() : this.isIntentCurrent(applicability));
    if (!threadId || !isAttemptCurrent()) return undefined;
    if (toolsEnabled && this.isWaitingForOwner()) return undefined;
    let cancel!: () => void;
    const cancelled = new Promise<undefined>((resolve) => {
      cancel = () => resolve(undefined);
    });
    const attemptThreadId = threadId;
    const usageRecoveryProbe = this.dependencies.codex.captureUsageRecovery?.();
    const active: ActiveTurn = {
      generation,
      threadId: attemptThreadId,
      cancel: () => {
        // Freeze the phase before cancellation causes tool cleanup callbacks to run.
        deadline.close();
        cancel();
      },
    };
    if (trackAsActive) {
      if (role === "intent") this.activeIntentTurns.add(active);
      else this.activeExecutionTurn = active;
    }
    const deadline = new TurnDeadline(
      role,
      task ? task.lease.startedAt + task.disclosure.limits.maxDurationMs : undefined,
      () => {
        if (!isAttemptCurrent()) {
          cancel();
          return;
        }
        expired = true;
        const info = deadline.metrics();
        if (role === "execution" && this.activeExecutionTurn === active)
          this.activeExecutionTurn = undefined;
        if (role === "intent") this.activeIntentTurns.delete(active);
        this.interruptTurn(active);
        const ownerTimeout = role === "intent" ? onIntentTimeout?.() : undefined;
        let noticeGeneration = ownerTimeout === "stopped" ? this.generation : generation;
        let noticeOwner: IntentStamp | undefined;
        void this.logger
          .error("model_wait_timeout", {
            role,
            provider: modelProvider(this.selectedModel),
            ...info,
          })
          .catch(() => undefined);
        if (ownerTimeout === "stale") return;
        if (!publication) {
          this.lastModelIssue = {
            provider: modelProvider(this.selectedModel),
            reason: "timeout",
            seconds: Math.max(
              0,
              Math.min(86400, Math.round((info.queuedMs + info.modelWaitMs) / 1000)),
            ),
          };
        }
        const controller = this.dependencies.taskController;
        if (typeof applicability !== "function") {
          // Only the owner notice may survive this exact task's synchronous stop.
          // Keep the original identity, message and world. Never renew the turn or tools.
          if (
            role !== "execution" ||
            publication ||
            !task ||
            controller.current()?.id !== task.id ||
            !controller.isLeaseLive(task.lease) ||
            !this.isIntentCurrent(applicability)
          )
            return;
          controller.stop("timeout");
          noticeGeneration = generation + 1;
          noticeOwner = { ...applicability, generation: noticeGeneration };
          if (controller.current() || !this.isIntentCurrent(noticeOwner)) return;
        } else if (task && controller.isLeaseLive(task.lease)) {
          controller.stop("timeout");
        }
        if (
          !publication &&
          this.codexHealthy &&
          this.running &&
          !this.dependencies.mode.snapshot().paused
        ) {
          const issue = this.lastModelIssue;
          const notice = issue ? gameModelNotice(issue, false) : "等待模型超时，";
          // Match normal owner replies: only add the delivered, screened
          // timeout notice to recent dialogue, never raw provider details.
          void this.sendOutcomeReply(
            notice +
              (ownerTimeout === "stopped" ? "已停止原任务，请重发指令。" : "这次请求已停止。"),
            noticeGeneration,
            false,
            "chat",
            undefined,
            noticeOwner,
          ).catch(() => undefined);
        }
      },
    );
    let exitTools: (() => void) | undefined;
    let exitActions: (() => void) | undefined;
    let budgetStarted = false;
    let speechAttempt: CompanionService["speechAttempt"];
    try {
      if (task && this.dependencies.taskController.current()?.id !== task.id) {
        return undefined;
      }
      if (task && role === "execution" && toolsEnabled) this.bindResourceGoalEvidence(task);
      let turnText = prompt;
      if (toolsEnabled) {
        this.queryReport = undefined;
        const toolLease = this.dependencies.budget.begin(task?.lease, authorization);
        if (task)
          this.questionTurnAuthority = {
            turnLease: toolLease,
            taskId: task.id,
            generation: this.generation,
            messageSequence: this.messageSequence,
            ownerRevision: this.dependencies.ownerIdentity?.snapshot().revision ?? 0,
            worldGeneration: this.worldGeneration,
          };
        budgetStarted = true;
        exitTools = this.dependencies.budget.observeTools(toolLease, () => deadline.enterTool());
        if (task)
          exitActions = this.dependencies.executor.observeRunning((lease) => {
            if (sameTaskLease(task.lease, lease)) return deadline.enterTool();
          });
        speechAttempt = {
          turnLease: toolLease,
          taskLease: task?.lease,
          isLive: () =>
            isAttemptCurrent() &&
            this.activeExecutionTurn === active &&
            (publication === undefined || publication.isLive()),
          scope: publication,
          coordinatesRequested: !publication && coordinatesRequested,
        };
        this.speechAttempt = speechAttempt;
        turnText = attachToolLease(prompt, toolLease, task?.lease.id, authorization);
      }
      if (!deadline.start()) return undefined;
      const original = this.dependencies.codex.sendTurn(
        attemptThreadId,
        turnText,
        (turnId) => {
          deadline.acknowledge();
          const trackedActive =
            role === "intent"
              ? this.activeIntentTurns.has(active)
              : this.activeExecutionTurn === active;
          if (!isAttemptCurrent() || (trackAsActive && !trackedActive)) {
            void this.dependencies.codex
              .interrupt(attemptThreadId, turnId)
              .catch((error: unknown) =>
                this.logger.error("codex_interrupt_failed", { code: errorName(error) }),
              );
            return;
          }
          active.turnId = turnId;
        },
        localFollowUp,
      );
      const result = await Promise.race([original, cancelled]);
      deadline.close(result?.status === "completed");
      if (!result) return undefined;
      if (!isAttemptCurrent()) return undefined;
      delete active.turnId;
      this.consecutiveTransportFailures = 0;
      if (result.status !== "completed") {
        const reason =
          result.modelReason ??
          (result.failureKind === "usage_limit"
            ? "quota"
            : result.failureKind === "server_overloaded"
              ? "busy"
              : undefined);
        if (!this.codexHealthy && this.recoveryFlight && role === "execution") {
          this.noteModelFailure(undefined, reason);
          return result;
        }
        if (
          result.status === "failed" &&
          result.failureKind === "server_overloaded" &&
          role === "execution" &&
          task &&
          this.dependencies.taskController.current()?.id === task.id &&
          this.queueExecutionReplanAfterModelOverload(task.lease)
        ) {
          return undefined;
        }
        this.consecutiveModelOverloadFailures = 0;
        if (
          result.status === "interrupted" &&
          role === "execution" &&
          task &&
          this.dependencies.taskController.current()?.id === task.id
        ) {
          this.queueExecutionReplanAfterModelInterruption(task.lease);
          return undefined;
        }
        if (trackAsActive && this.codexHealthy) {
          const error = new Error();
          error.name =
            result.failureKind === "usage_limit"
              ? "CodexUsageLimitError"
              : result.status === "interrupted"
                ? "CodexTurnInterruptedError"
                : "CodexTurnFailedError";
          if (!publication) this.noteModelFailure(error, reason);
          await this.handleCodexFailure(generation, error, publication);
          if (
            result.failureKind === "usage_limit" &&
            usageRecoveryProbe &&
            usageRecoveryProbe.canCheck?.() !== false &&
            this.isCurrent(generation) &&
            !this.codexHealthy
          ) {
            this.quotaRecovery = { generation, probe: usageRecoveryProbe, delay: 60_000 };
            this.scheduleQuotaRecovery();
          }
        }
        return undefined;
      }
      this.consecutiveModelOverloadFailures = 0;
      this.lastModelIssue = undefined;
      return result;
    } catch (error) {
      if (isAttemptCurrent() && !publication && (trackAsActive || this.recoveryFlight))
        this.noteModelFailure(error);
      if (isAttemptCurrent() && trackAsActive && this.codexHealthy) {
        await this.handleCodexFailure(generation, error, publication);
      }
      return undefined;
    } finally {
      try {
        deadline.close();
        exitTools?.();
        exitActions?.();
        try {
          void this.logger
            .info?.("turn_timing", {
              role,
              provider: modelProvider(this.selectedModel),
              ...deadline.metrics(),
            })
            .catch(() => undefined);
        } catch {
          // A local diagnostic failure cannot retain the lease or delay cancellation.
        }
        if (speechAttempt && this.speechAttempt === speechAttempt) this.speechAttempt = undefined;
        if (budgetStarted) this.dependencies.budget.end();
      } finally {
        if (role === "intent") this.activeIntentTurns.delete(active);
        if (role === "execution" && this.activeExecutionTurn === active) {
          this.activeExecutionTurn = undefined;
        }
      }
    }
  }

  private parseJson(value: string): unknown {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  }

  private hasActiveTask(): boolean {
    return (
      this.dependencies.taskController.current() !== null ||
      this.dependencies.mode.snapshot().taskId !== null
    );
  }

  private memoryCandidatesValid(
    outcome: Pick<CompanionTurnOutcome, "reply" | "memoryCandidates"> & {
      task?: CompanionTurnOutcome["task"];
    },
    ownerText?: string,
  ): boolean {
    try {
      const source = memoryValidationSource(outcome, ownerText);
      // Only candidates with importance >= 3 are persisted. Lower-importance candidates
      // (including plain strings normalized by the outcome schema) must not fail an outcome
      // whose in-world work is already complete.
      for (const candidate of outcome.memoryCandidates)
        if (candidate.importance >= 3)
          this.dependencies.memories.validateCandidate(candidate, source);
      return true;
    } catch {
      return false;
    }
  }

  private async persistTaskExecutionOutcome(
    taskGoal: string,
    outcome: CompanionTaskExecutionOutcome,
    stamp: IntentStamp,
    ownerText: string,
    isApplicable: () => boolean = () => true,
  ): Promise<void> {
    const candidates = outcome.memoryCandidates.filter(shouldSaveAutomaticMemory);
    if (candidates.length > 0) {
      await this.dependencies.memories.addBatch(
        candidates,
        () => this.isIntentCurrent(stamp) && isApplicable(),
        memoryValidationSource(outcome, ownerText),
      );
    }
    if (!this.isIntentCurrent(stamp) || !isApplicable()) return;
    this.unfinishedTaskSummary =
      outcome.status === "active" || outcome.status === "waiting_owner"
        ? JSON.stringify({ goal: taskGoal })
        : null;
    if (outcome.status === "active" || outcome.status === "waiting_owner")
      this.dependencies.mode.startTask(taskGoal);
    else this.dependencies.mode.completeTask();
    await this.persist();
    if (this.isIntentCurrent(stamp) && isApplicable() && outcome.status === "completed") {
      try {
        this.dependencies.autonomy.notifyGoalCompleted();
      } catch (error) {
        await this.logger.error("autonomy_goal_notification_failed", { code: errorName(error) });
      }
    }
  }

  private async persistOutcome(
    outcome: CompanionTurnOutcome,
    isLive: () => boolean,
  ): Promise<void> {
    const taskSummary = compactTask(outcome);
    const candidates = outcome.memoryCandidates.filter(shouldSaveAutomaticMemory);
    if (candidates.length > 0) {
      await this.dependencies.memories.addBatch(
        candidates,
        isLive,
        memoryValidationSource(outcome),
      );
    }
    if (!isLive()) return;
    this.unfinishedTaskSummary = taskSummary;
    if (outcome.task?.status === "active") this.dependencies.mode.startTask(outcome.task.goal);
    else this.dependencies.mode.completeTask();
    await this.persist();
    if (isLive() && outcome.task?.status === "completed") {
      try {
        this.dependencies.autonomy.notifyGoalCompleted();
      } catch (error) {
        await this.logger.error("autonomy_goal_notification_failed", { code: errorName(error) });
      }
    }
  }

  private clearQuotaRecovery(): void {
    this.quotaRecovery = undefined;
    if (this.quotaRecoveryTimer !== undefined) this.clearModelRetryTimer(this.quotaRecoveryTimer);
    this.quotaRecoveryTimer = undefined;
  }

  private scheduleQuotaRecovery(): void {
    const recovery = this.quotaRecovery;
    if (
      !recovery ||
      !this.isCurrent(recovery.generation) ||
      recovery.probe.canCheck?.() === false ||
      this.codexHealthy
    ) {
      this.clearQuotaRecovery();
      return;
    }
    if (this.quotaRecoveryTimer !== undefined) return;
    const timer = this.setModelRetryTimer(() => {
      if (this.quotaRecoveryTimer !== timer || this.quotaRecovery !== recovery) return;
      this.quotaRecoveryTimer = undefined;
      const current = () =>
        this.quotaRecovery === recovery &&
        this.isCurrent(recovery.generation) &&
        recovery.probe.canCheck?.() !== false &&
        !this.codexHealthy;
      // Metadata and new model authority must not overlap on the shared transport.
      const check = this.modelSwitchTail.then(async () => {
        if (!current()) return false;
        try {
          return await recovery.probe.readAvailable();
        } catch {
          return false;
        }
      });
      this.modelSwitchTail = check.then(
        () => undefined,
        () => undefined,
      );
      // Recover outside the authority tail: awaiting it from inside would self-deadlock.
      void check
        .then(async (available) => {
          if (!current()) return;
          if (available && recovery.probe.isCurrent()) {
            await this.localTail;
            if (current() && recovery.probe.isCurrent())
              await this.recoverSingleFlight(recovery.generation, recovery.probe);
          }
        })
        .catch(() =>
          this.logger.error("quota_recovery_failed", { stage: "quota", code: "unknown" }),
        )
        .finally(() => {
          if (this.quotaRecovery !== recovery) return;
          recovery.delay = Math.min(300_000, recovery.delay * 2);
          this.scheduleQuotaRecovery();
        });
    }, recovery.delay);
    timer.unref?.();
    this.quotaRecoveryTimer = timer;
  }

  private async resumePausedMode(generation: number): Promise<boolean> {
    const world = this.worldGeneration;
    await this.persist({ ...this.dependencies.mode.snapshot(), paused: false });
    if (!this.isCurrent(generation) || this.worldGeneration !== world) return false;
    this.ownerPaused = false;
    this.dependencies.mode.resume();
    return true;
  }

  private recoverSingleFlight(
    generation = this.generation,
    probe?: CodexUsageRecoveryProbe,
    desktopRequest = false,
  ): Promise<void> {
    if (this.recoveryFlight) return this.recoveryFlight;
    this.modelPauseCurrent = undefined;
    this.lookupController?.abort();
    this.recallController?.abort();
    const authorityTail = this.modelSwitchTail;
    const intentTail = this.intentTurnTail.catch(() => undefined);
    const executionTail = this.executionTurnTail.catch(() => undefined);
    const queued = authorityTail.then(async () => {
      if (!this.isCurrent(generation) || (probe && !probe.isCurrent())) return;
      if (this.codexUnhealthyReason === "action_unavailable") return;
      await Promise.all([intentTail, executionTail]);
      if (!this.isCurrent(generation) || (probe && !probe.isCurrent())) return;
      if (desktopRequest && (this.worldInvalidated || this.dependencies.taskController.current()))
        return;
      if (this.codexHealthy && this.unfinishedTaskSummary === null) {
        // Declines and expiry pause a healthy service. A fresh owner request can
        // unlock it without a model turn, tool lease, or replay of the old queue.
        if (
          !desktopRequest ||
          !this.dependencies.mode.snapshot().paused ||
          !this.currentThreadPair()
        )
          return;
        await this.resumePausedMode(generation);
        return;
      }
      await this.recover(generation, probe);
    });
    let tracked!: Promise<void>;
    tracked = queued.finally(() => {
      if (this.recoveryFlight === tracked) this.recoveryFlight = undefined;
    });
    this.recoveryFlight = tracked;
    this.modelSwitchTail = tracked.then(
      () => undefined,
      () => undefined,
    );
    const observed = tracked.catch(() =>
      this.logger.error("companion_recovery_failed", { stage: "queue", code: "unknown" }),
    );
    this.intentTurnTail = observed;
    this.executionTurnTail = observed;
    return tracked;
  }

  private async recover(generation: number, probe?: CodexUsageRecoveryProbe): Promise<void> {
    const contextEpoch = this.memoryReset;
    const isCurrent = () =>
      this.isCurrent(generation) &&
      this.memoryReset === contextEpoch &&
      (probe?.isCurrent() ?? true);
    if (!isCurrent()) return;
    if (this.codexUnhealthyReason === "action_unavailable" || (probe && this.ownerPaused)) return;
    const recoverySourceReason = this.codexUnhealthyReason;
    const retainedSummary = this.unfinishedTaskSummary;
    let stage = "persist";
    let stagedPair: CodexThreadPair | undefined;
    this.codexHealthy = false;
    this.codexUnhealthyReason = "recovery_required";
    this.dependencies.mode.pause();
    try {
      await this.persist();
      if (!isCurrent()) return;
      this.intentThreadId = undefined;
      this.executionThreadId = undefined;
      stage = "restart";
      await this.dependencies.codex.stop().catch(() => undefined);
      if (!this.isCurrent(generation)) return;
      await this.dependencies.codex.start();
      if (!this.isCurrent(generation)) {
        await this.closeStaleCodex(generation);
        return;
      }
      if (probe) {
        stage = "quota";
        try {
          if (!(await probe.readAvailable())) throw new Error("Quota remains unavailable");
        } catch {
          const error = new Error("Quota recovery evidence unavailable");
          error.name = "QuotaObservationError";
          throw error;
        }
      }
      if (!isCurrent()) return;
      stage = "selection";
      if (this.externallyManagedCodex) {
        const selectedModel = this.selectedModel;
        const selectedReasoningEffort = this.selectedReasoningEffort;
        const available =
          selectedModel !== undefined &&
          selectedReasoningEffort !== undefined &&
          (await this.dependencies.codex.validateModelSelection({
            modelId: selectedModel,
            reasoningEffort: selectedReasoningEffort,
          }));
        if (!available) {
          this.reportModelAuthorityLoss(generation);
          throw new Error("Selected live model is unavailable");
        }
      } else {
        const models = await this.dependencies.codex.listModels();
        this.selectedModel = selectModel(models, this.dependencies.preferredModel);
        this.selectedReasoningEffort = this.dependencies.reasoningEffort;
      }
      if (!isCurrent()) return;
      const selectedModel = this.selectedModel;
      const selectedReasoningEffort = this.selectedReasoningEffort;
      if (!selectedModel || !selectedReasoningEffort) {
        throw new Error("Selected live model is unavailable");
      }
      const selection = Object.freeze({
        modelId: selectedModel,
        reasoningEffort: selectedReasoningEffort,
      });
      stage = "threads";
      const pair = await this.startThreadPair(selection);
      stagedPair = pair;
      if (!isCurrent()) {
        await this.retireThreadPair(pair);
        return;
      }
      this.publishThreadPair(pair, selection);
      stage = "context";
      const summary = this.unfinishedTaskSummary ?? "Codex session recovery handshake";
      const prompt = buildCompanionRecoveryTurn({
        mode: this.dependencies.mode.getMode(),
        profile: this.dependencies.mode.getProfile(),
        world: await this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername()),
        memories: (await this.searchMemories(summary)).slice(0, 8),
        summary,
      });
      if (!isCurrent()) {
        await this.retireThreadPair(pair);
        return;
      }
      let recovered: CompanionTurnOutcome | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        stage = attempt === 0 ? "handshake" : "repair";
        const result = await this.sendAttempt(
          "execution",
          attempt === 0 ? prompt : recoveryRepairPrompt,
          generation,
          true,
          undefined,
          false,
          undefined,
          isCurrent,
        );
        if (!result || result.status !== "completed" || !isCurrent()) {
          const error = new Error("Codex recovery turn failed");
          if (result?.failureKind === "usage_limit") error.name = "CodexUsageLimitError";
          throw error;
        }
        const parsed = companionTurnOutcomeSchema.safeParse(this.parseJson(result.text));
        if (!parsed.success || !this.memoryCandidatesValid(parsed.data)) continue;
        recovered = parsed.data;
        break;
      }
      if (!recovered) {
        this.noteModelFailure(undefined, "invalid");
        throw new Error("invalid structured Codex recovery output");
      }
      stage = "apply";
      const candidates = recovered.memoryCandidates.filter(shouldSaveAutomaticMemory);
      if (candidates.length > 0) {
        await this.dependencies.memories.addBatch(
          candidates,
          isCurrent,
          memoryValidationSource(recovered),
        );
      }
      if (!isCurrent()) {
        await this.retireThreadPair(pair);
        return;
      }
      this.unfinishedTaskSummary = compactTask(recovered);
      if (recovered.task?.status === "active") {
        this.dependencies.mode.startTask(recovered.task.goal);
        this.dependencies.mode.pause();
      } else {
        this.dependencies.mode.completeTask();
      }
      this.codexHealthy = true;
      this.codexUnhealthyReason = null;
      this.dependencies.mode.resume();
      await this.persist();
      if (!isCurrent()) {
        // A sparse account update need not change the service generation. Revoke the
        // staged success while keeping later owner/world transitions untouched.
        if (this.isCurrent(generation)) {
          this.codexHealthy = false;
          this.codexUnhealthyReason = "recovery_required";
          this.unfinishedTaskSummary = contextEpoch === this.memoryReset ? retainedSummary : null;
          this.dependencies.mode.completeTask();
          this.dependencies.mode.pause();
          await this.persist();
        }
        return;
      }
      if (!probe) this.ownerPaused = false;
      this.clearQuotaRecovery();
      await this.say("已恢复。");
    } catch (error) {
      if (stagedPair) await this.retireThreadPair(stagedPair);
      if (!isCurrent()) return;
      if (!["CodexUsageLimitError", "QuotaObservationError"].includes(errorName(error)))
        this.clearQuotaRecovery();
      this.intentThreadId = undefined;
      this.executionThreadId = undefined;
      this.codexHealthy = false;
      this.codexUnhealthyReason =
        recoverySourceReason === "model_unavailable" ||
        errorMessage(error) === "Selected live model is unavailable"
          ? "model_unavailable"
          : "recovery_failed";
      this.dependencies.mode.pause();
      await this.persist();
      if (isCurrent()) await this.say(this.failureNotice(true));
      await this.logger.error("codex_recovery_failed", {
        stage,
        code:
          stage === "handshake" || stage === "repair"
            ? (modelIssueSchema.safeParse(this.lastModelIssue).data?.reason ?? "unknown")
            : (networkReason(error) ?? "unknown"),
      });
    }
  }

  private async closeStaleCodex(generation: number): Promise<void> {
    if (this.externallyManagedCodex && !this.isCurrent(generation)) return;
    await this.dependencies.codex
      .stop()
      .catch((error: unknown) =>
        this.logger.error("codex_stale_session_stop_failed", { code: errorName(error) }),
      );
  }

  private reportModelAuthorityLoss(generation: number): void {
    if (!this.isCurrent(generation) || this.reportedModelAuthorityLossGeneration === generation) {
      return;
    }
    this.reportedModelAuthorityLossGeneration = generation;
    try {
      this.dependencies.onAuthorityLost?.({ reason: "model_unavailable" });
    } catch {
      // The recovery failure remains contained if an internal observer misbehaves.
    }
  }

  private async handleCommand(command: LocalCommand): Promise<void> {
    this.deliveryOffer = undefined;
    try {
      if (command.kind === "stop" || command.kind === "pause") this.ownerPaused = true;
      if (command.kind === "stop" || command.kind === "pause" || command.kind === "mode") {
        this.stopGaze();
        this.dependencies.survival?.revoke("owner_stop");
        this.cancelScout("owner_stop");
      }
      switch (command.kind) {
        case "mode":
          if (this.autonomousRequestCount > 0) {
            this.dependencies.taskController.stop("owner_stop");
            this.dependencies.executor.stopAll();
            this.invalidateCurrentTurn();
          }
          this.dependencies.mode.setMode(command.mode);
          this.dependencies.autonomy.notifyModeChanged();
          await this.persist();
          await this.say(
            `已切换到${command.mode === "friend" ? "朋友" : command.mode === "balanced" ? "平衡" : "自主"}模式。`,
          );
          return;
        case "pause":
          this.dependencies.taskController.stop("owner_stop");
          this.invalidateCurrentTurn();
          this.dependencies.executor.stopAll();
          this.dependencies.mode.pause();
          this.interruptActive();
          await this.persist();
          await this.say("已暂停，当前任务已保留。");
          return;
        case "resume": {
          const generation = this.generation;
          this.worldInvalidated = false;
          if (this.codexUnhealthyReason === "action_unavailable") {
            this.dependencies.mode.pause();
            await this.persist();
            await this.say(unavailableMessage);
            return;
          }
          if (!this.codexHealthy || this.unfinishedTaskSummary) {
            await this.persist();
            await this.recoverSingleFlight(generation);
            return;
          }
          if (await this.resumePausedMode(generation)) await this.say("已恢复。");
          return;
        }
        case "stop":
          this.resetDialogue();
          this.worldInvalidated = false;
          this.dependencies.taskController.stop("owner_stop");
          this.invalidateCurrentTurn();
          this.dependencies.executor.stopAll();
          this.dependencies.confirmations.clear();
          this.dependencies.mode.stop();
          this.unfinishedTaskSummary = null;
          this.clearMergedMessages();
          await this.persist();
          await this.say("已停止当前任务和所有动作。");
          return;
        case "status": {
          const state = this.dependencies.mode.snapshot();
          // Recovery summaries are private model context, even when the owner requests status.
          const taskStatus = this.dependencies.taskController.current()
            ? "进行中"
            : this.unfinishedTaskSummary !== null
              ? "有未完成任务"
              : "无";
          await this.say(
            `模式：${state.mode}；暂停：${state.paused ? "是" : "否"}；当前任务：${taskStatus}；模型：${this.selectedModel ?? "未选择"}；Codex：${this.codexHealthy ? "可用" : "不可用"}`,
          );
          return;
        }
        case "memory_show":
        case "memory_search": {
          const query = command.kind === "memory_search" ? command.query : "";
          const memories = (await this.visibleMemories(query)).slice(0, query ? 10 : 20);
          const lines = memories.map(({ id, summary }) => {
            const visible = publicModelSpeech(summary) === summary;
            return `${id}. ${visible ? summary : "内容已隐藏，请在桌面查看。"}`;
          });
          await this.say(lines.join(" | ") || (query ? "没有匹配记忆。" : "没有记忆。"));
          return;
        }
        case "memory_forget":
          if (
            this.dependencies.memories instanceof ScopedMemoryStore &&
            !(await this.visibleMemories("")).some((item) => item.id === command.memoryId)
          ) {
            await this.say("当前记忆范围内没有这条记录。");
            return;
          }
          const removed = await this.dependencies.memories.forget(command.memoryId);
          if (removed && !(this.dependencies.memories instanceof ScopedMemoryStore))
            this.resetDialogue();
          await this.say("已删除记忆。");
          return;
        case "memory_clear": {
          const confirmation = this.dependencies.confirmations.create("清除全部记忆", {
            kind: "memory_clear",
          });
          // Local commands bypass onOwnerMessage. Interrupt in-flight local actions without revoking the grant.
          this.dependencies.survival?.interrupt();
          this.cancelScout("owner_stop");
          await this.say(`请使用 !allow ${confirmation.id} 确认清除记忆。`);
          return;
        }
        case "deny":
        case "allow": {
          const id = command.confirmationId;
          // Reserve synchronously for both chat channels, before any safety
          // snapshot or earlier ticket can delay consumption of this ticket.
          if (this.decidingConfirmations.has(id)) {
            await this.say("正在处理这个确认编号。");
            return;
          }
          this.decidingConfirmations.add(id);
          try {
            await this.serializeConfirmation(() =>
              command.kind === "allow" ? this.allow(id) : this.deny(id),
            );
          } finally {
            this.decidingConfirmations.delete(id);
          }
          return;
        }
      }
    } catch (error) {
      await this.logger.error("local_command_failed", { code: errorName(error) });
      await this.say(commandFailureNotice(command.kind));
    }
  }

  private serializeConfirmation(operation: () => Promise<void>): Promise<void> {
    const queued = this.confirmationTail.then(operation, operation);
    this.confirmationTail = queued.catch(() => undefined);
    return queued;
  }

  private scheduleConfirmationExpiry(): void {
    this.clearConfirmationExpiry();
    if (!this.running) return;
    const next = this.dependencies.confirmations.nextGameActionExpiry();
    if (!next) return;
    const delay = Math.max(0, next.expiresAt.getTime() - this.confirmationNow().getTime());
    const taskLease = { ...next.taskLease };
    let timer!: ReturnType<typeof setTimeout>;
    try {
      timer = this.setConfirmationTimer(() => {
        if (this.confirmationExpiryTimer !== timer) return;
        this.confirmationExpiryTimer = undefined;
        if (!this.running) return;
        const current = this.dependencies.taskController.current();
        if (!current || !sameTaskLease(current.lease, taskLease)) {
          this.scheduleConfirmationExpiry();
          return;
        }
        const expired = this.dependencies.confirmations.expireGameActions(taskLease);
        if (expired === 0) this.scheduleConfirmationExpiry();
      }, delay);
    } catch (error) {
      this.failConfirmationTimer(taskLease, error);
      return;
    }
    this.confirmationExpiryTimer = timer;
    (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  }

  private clearConfirmationExpiry(): void {
    const timer = this.confirmationExpiryTimer;
    this.confirmationExpiryTimer = undefined;
    if (timer === undefined) return;
    try {
      this.clearConfirmationTimer(timer);
    } catch (error) {
      this.logConfirmationSafetyError("confirmation_expiry_timer_clear_failed", error);
    }
  }

  private failConfirmationTimer(taskLease: TaskLease, error: unknown): void {
    this.dependencies.confirmations.clearGameActions();
    this.queueFailedConfirmation(taskLease);
    this.logConfirmationSafetyError("confirmation_expiry_timer_set_failed", error);
  }

  private queueFailedConfirmation(taskLease: TaskLease): void {
    if (!this.running) return;
    const safeLease = { ...taskLease };
    const key = taskLeaseKey(safeLease);
    this.pendingConfirmationTerminalReasons.set(key, "failed");
    void this.serializeConfirmation(async () => {
      if (!this.pendingConfirmationTerminalReasons.has(key)) return;
      await this.settleConfirmationTask(safeLease, "failed");
    }).catch((error: unknown) => {
      this.logConfirmationSafetyError("confirmation_expiry_settlement_failed", error);
    });
  }

  private logConfirmationSafetyError(event: string, error: unknown): void {
    try {
      void this.logger.error(event, { code: errorName(error) }).catch(() => undefined);
    } catch {
      // Timer safety must not depend on diagnostic observers.
    }
  }

  // A missing observation must not block the next owner decision or shutdown.
  private async observeWalkArrival(destination: Readonly<Vec3>): Promise<boolean> {
    let cancel!: () => void;
    const interrupted = new Promise<undefined>((resolve) => {
      cancel = () => resolve(undefined);
    });
    const unsubscribe = this.dependencies.taskController.onTerminal(cancel);
    const timer = setTimeout(cancel, 2_000);
    try {
      const world = await Promise.race([
        this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername()),
        interrupted,
      ]);
      return !!world && atWalkDestination(world.botPosition, destination);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  }

  private async allow(id: number): Promise<void> {
    const task = this.dependencies.taskController.current();
    const inspected = task
      ? this.dependencies.confirmations.inspectGameAction(id, task.lease)
      : undefined;
    if (task && inspected?.ok) {
      const destination = this.queuedConfirmations.has(id)
        ? undefined
        : task.constraints?.walkDestination;
      const directWalk = destination && this.localStamp();
      const current = () =>
        !directWalk || (this.isTaskLeaseCurrent(task) && this.isLocalCurrent(directWalk));
      let context: SafetyContext;
      try {
        context = await this.dependencies.safetyContextProvider();
      } catch {
        await this.say("无法取得安全上下文，确认未被使用。");
        return;
      }
      let additionalHorizontalTravel = 0;
      if (inspected.action.kind === "move_to") {
        let snapshot;
        try {
          snapshot = await this.dependencies.minecraft.snapshot(this.dependencies.ownerUsername());
        } catch {
          await this.say("无法取得安全上下文，确认未被使用。");
          return;
        }
        context = { ...context, botPosition: snapshot.botPosition };
        const freshDistance = Math.hypot(
          inspected.action.position.x - snapshot.botPosition.x,
          inspected.action.position.z - snapshot.botPosition.z,
        );
        if (!Number.isFinite(freshDistance)) {
          await this.say("无法取得安全上下文，确认未被使用。");
          return;
        }
        additionalHorizontalTravel = Math.max(
          0,
          freshDistance - inspected.reservedHorizontalTravel,
        );
      }
      if (!current()) return;
      // The direct approval now owns settlement, even if the original turn replies
      // after the ticket was consumed but before we have observed the destination.
      if (directWalk) this.queuedConfirmationGeneration += 1;
      const ownerMessageSequence = this.messageSequence;
      const result = await this.dependencies.executor.executeConfirmed(
        id,
        { ...context, taskLease: { ...task.lease }, worldGeneration: this.worldGeneration },
        task.lease,
        additionalHorizontalTravel,
      );
      const leaseKey = taskLeaseKey(task.lease);
      if (this.locallyContainedTaskLeaseKey === leaseKey) {
        this.locallyContainedTaskLeaseKey = undefined;
        return;
      }
      const itemId = this.queuedConfirmations.get(id);
      if (itemId && this.dependencies.taskController.isLeaseLive(task.lease)) {
        this.queuedConfirmations.delete(id);
        const completed = result.status === "completed";
        const reason = completed ? "confirmed" : "reason" in result ? result.reason : "cancelled";
        this.dependencies.actionQueue.resolvePermission(
          itemId,
          task.lease,
          completed ? "completed" : result.status === "cancelled" ? "cancelled" : "failed",
          reason,
        );
        if (result.status === "cancelled" && ownerMessageSequence !== this.messageSequence) return;
        if (result.status === "completed" || result.status === "failed") {
          if (inspected.action.kind === "move_to" && this.pendingNavigationRecall !== itemId) {
            this.transcript.append(
              "companion",
              completed
                ? "已经走到你确认的地点附近，我再看看周围。"
                : "这次没能走到你确认的地点，我会重新查看路线。",
            );
          }
          await this.queueExecutionReplanFromRunner(
            completed
              ? { kind: "batch_completed", taskLease: task.lease }
              : { kind: "action_failed", taskLease: task.lease, reason },
          );
          return;
        }
      }
      if (!current()) return;
      let unconfirmed = false;
      if (destination && result.status === "completed") {
        const { confirmations } = this.dependencies;
        confirmations.expireGameActions(task.lease);
        // Intermediate approvals and a prior denial/expiry cannot complete a walk.
        if (
          !confirmations.hasGameActions(task.lease) &&
          !this.pendingConfirmationTerminalReasons.has(leaseKey)
        ) {
          const arrived = await this.observeWalkArrival(destination);
          if (!current()) return;
          unconfirmed = !arrived && !confirmations.hasGameActions(task.lease);
        }
      }
      const settlement = this.settleConfirmationTask(
        task.lease,
        result.status === "completed" && !unconfirmed ? "completed" : "failed",
      );
      // Settlement invalidates the originating turn synchronously before persistence.
      const generation = this.generation;
      await settlement;
      if (
        directWalk &&
        (!this.isCurrent(generation) ||
          ownerMessageSequence !== this.messageSequence ||
          directWalk.worldGeneration !== this.worldGeneration ||
          directWalk.ownerRevision !== (this.dependencies.ownerIdentity?.snapshot().revision ?? 0))
      )
        return;
      await this.say(
        unconfirmed
          ? walkUnconfirmedMessage
          : result.status === "completed"
            ? "已执行确认动作。"
            : "确认动作未能执行。",
      );
      return;
    }
    if (task && inspected && !inspected.ok) {
      if (inspected.reason === "expired") {
        await this.settleConfirmationTask(task.lease, "failed");
      }
      if (inspected.reason === "expired" || inspected.reason === "wrong_task") {
        await this.say("确认不存在或已过期。");
        return;
      }
    }
    const pending = this.dependencies.confirmations.get(id);
    if (!pending || pending.operation.kind !== "memory_clear") {
      await this.say("确认不存在或已过期。");
      return;
    }
    const allowed = this.dependencies.confirmations.allow(id);
    if (allowed.ok && allowed.operation.kind === "memory_clear") {
      await this.dependencies.memories.clear();
      if (!(this.dependencies.memories instanceof ScopedMemoryStore)) this.resetDialogue();
      if (
        this.dependencies.resourceLandmarks &&
        !(await this.dependencies.resourceLandmarks.clear().catch(() => false))
      ) {
        await this.say("对话记忆已清除，当前维度的资源点未能清除。");
        return;
      }
      await this.say("已清除记忆。");
      return;
    }
    await this.say("确认不存在或已过期。");
  }

  private async deny(id: number): Promise<void> {
    const task = this.dependencies.taskController.current();
    if (task) {
      const denied = this.dependencies.confirmations.denyGameAction(id, task.lease);
      if (denied.ok) {
        await this.settleConfirmationTask(task.lease, "owner_stop");
        await this.say("已取消确认。");
        return;
      }
      if (denied.reason === "expired") {
        await this.settleConfirmationTask(task.lease, "failed");
      }
      if (denied.reason === "expired" || denied.reason === "wrong_task") {
        await this.say("确认不存在或已过期。");
        return;
      }
    }
    const cancelled = this.dependencies.confirmations.deny(id);
    await this.say(cancelled ? "已取消确认。" : "确认不存在或已过期。");
  }

  private async settleConfirmationTask(
    taskLease: TaskLease,
    reason: "completed" | "failed" | "owner_stop",
  ): Promise<boolean> {
    this.dependencies.confirmations.expireGameActions(taskLease);
    const key = taskLeaseKey(taskLease);
    const pendingReason = this.pendingConfirmationTerminalReasons.get(key);
    if (reason === "failed" || (reason === "owner_stop" && pendingReason !== "failed")) {
      this.pendingConfirmationTerminalReasons.set(key, reason);
    }
    if (this.dependencies.confirmations.hasGameActions(taskLease)) return false;
    if (!this.dependencies.taskController.isLeaseLive(taskLease)) {
      this.pendingConfirmationTerminalReasons.delete(key);
      return false;
    }
    const terminalReason = this.pendingConfirmationTerminalReasons.get(key) ?? reason;
    this.dependencies.taskController.stop(terminalReason);
    this.invalidateCurrentTurn();
    try {
      this.dependencies.executor.stopAll();
    } catch (error) {
      this.logConfirmationSafetyError("confirmation_settlement_executor_stop_failed", error);
    }
    if (terminalReason === "completed") this.dependencies.mode.completeTask();
    else this.dependencies.mode.stop();
    this.unfinishedTaskSummary = null;
    await this.persist();
    if (terminalReason === "completed") {
      try {
        this.dependencies.autonomy.notifyGoalCompleted();
      } catch (error) {
        await this.logger.error("autonomy_goal_notification_failed", { code: errorName(error) });
      }
    }
    return true;
  }

  private interruptActive(): void {
    this.interruptIntentTurns();
    this.interruptExecutionTurn();
  }

  private interruptIntentTurns(): void {
    const intentTurns = [...this.activeIntentTurns];
    this.activeIntentTurns.clear();
    for (const active of intentTurns) this.interruptTurn(active);
  }

  private interruptExecutionTurn(): void {
    const active = this.activeExecutionTurn;
    this.activeExecutionTurn = undefined;
    if (active) this.interruptTurn(active);
  }

  private interruptTurn(active: ActiveTurn): void {
    active.cancel();
    if (!active.turnId) return;
    void this.dependencies.codex
      .interrupt(active.threadId, active.turnId)
      .catch((error: unknown) =>
        this.logger.error("codex_interrupt_failed", { code: errorName(error) }),
      );
  }

  private revokeCurrentTask(reason: TaskStopReason): void {
    const activeTask = this.dependencies.taskController.current();
    this.interruptExecutionTurn();
    this.dependencies.confirmations.clear();
    if (activeTask) {
      try {
        this.dependencies.actionRunner.cancelTask(activeTask.lease, reason);
      } catch {
        this.dependencies.executor.stopAll();
        this.dependencies.actionQueue.cancelTask(activeTask.lease, reason);
      }
    } else {
      this.dependencies.executor.stopAll();
    }
    this.dependencies.taskController.stop(reason);
    this.dependencies.budget.end();
    this.dependencies.mode.completeTask();
  }

  private handleTaskTerminal(
    reason: TaskStopReason,
    forceCleanup = false,
    taskLease?: TaskLease,
  ): void {
    if (this.scout && taskLease && sameTaskLease(taskLease, this.scout.lease))
      this.scout.controller.abort();
    if (
      this.pendingPlanting &&
      (!taskLease || sameTaskLease(this.pendingPlanting.lease, taskLease))
    )
      this.pendingPlanting = undefined;
    this.finishExperience(reason, taskLease);
    this.pendingNavigationRecall = undefined;
    this.simpleWalk = undefined;
    this.walkOnlyLease = undefined;
    this.queryReport = undefined;
    if (
      !taskLease ||
      (this.resourceGoalEvidence &&
        sameTaskLease(this.resourceGoalEvidence.owner.taskLease, taskLease))
    )
      this.retireResourceGoalEvidence();
    this.dependencies.resourceMaintenance?.invalidateActiveActions();
    this.questions.invalidate(reason);
    this.questionTurnAuthority = undefined;
    this.questionPreparation = undefined;
    this.deferredQuestionReplan = undefined;
    this.clearScheduledModelRetry();
    this.consecutiveModelOverloadFailures = 0;
    if (reason === "failed") this.mood.record("task_failed");
    else if (reason === "owner_stop") this.mood.record("owner_stop");
    if (
      reason === "owner_stop" ||
      reason === "emergency_stop" ||
      reason === "world_changed" ||
      reason === "owner_changed"
    ) {
      this.farmObservationScheduler.cancelWorld(this.worldGeneration);
      this.pendingPersistedFarmObservations = [];
      this.clearFarmObservationTick();
    }
    this.farmingPermissionCoordinator.cancel(reason);
    if (
      reason === "world_changed" ||
      reason === "owner_changed" ||
      taskLease === undefined ||
      (this.farmingTimeoutFallback !== undefined &&
        sameTaskLease(this.farmingTimeoutFallback.taskLease, taskLease))
    ) {
      this.farmingTimeoutFallback = undefined;
    }
    // The service preserves the chain only during its own synchronous handoffs.
    // An unrelated terminal notification cannot certify a child outcome.
    const preserve =
      taskLease &&
      this.preservedTerminal?.reason === reason &&
      this.preservedTerminal.leaseKey === taskLeaseKey(taskLease);
    this.preservedTerminal = undefined;
    if (!preserve) this.clearSuspendedTaskGoals(reason);
    if (taskLease) {
      const key = taskLeaseKey(taskLease);
      if (this.farmObservationScheduler.cancelTask(key) > 0 && this.running) {
        this.scheduleFarmObservationTick();
        void this.persist().catch((error: unknown) =>
          this.logger.error("farm_observation_state_save_failed", { code: errorName(error) }),
        );
      }
      if (!preserve || reason !== "owner_stop")
        this.dependencies.actionQueue.cancelTask(taskLease, reason);
    }
    this.queuedConfirmations.clear();
    this.pendingConfirmationTerminalReasons.clear();
    try {
      this.dependencies.confirmations.clearGameActions();
    } catch (error) {
      void this.logger.error("task_terminal_confirmation_clear_failed", { code: errorName(error) });
    }
    const taskOnlyStop = reason === "owner_stop" || reason === "model_changed";
    const taskLimitStop = reason === "timeout" || reason === "budget_exhausted";
    if (!taskOnlyStop && !forceCleanup && !taskLimitStop) {
      return;
    }
    if (taskOnlyStop) this.interruptExecutionTurn();
    else this.invalidateCurrentTurn();
    try {
      this.dependencies.executor.stopAll();
    } catch (error) {
      void this.logger.error("task_terminal_executor_stop_failed", { code: errorName(error) });
    }
    try {
      if (taskOnlyStop || taskLimitStop) this.dependencies.mode.completeTask();
      else this.dependencies.mode.stop();
    } catch (error) {
      void this.logger.error("task_terminal_mode_stop_failed", { code: errorName(error) });
    }
    this.unfinishedTaskSummary = null;
    void this.persist().catch((error: unknown) =>
      this.logger.error("task_terminal_state_save_failed", { code: errorName(error) }),
    );
  }

  private invalidateCurrentTurn(): void {
    this.stopGaze();
    this.clarification = undefined;
    this.clearSuspendedTaskGoals("turn authority invalidated");
    this.modelPauseCurrent = undefined;
    this.lookupController?.abort();
    this.recallController?.abort();
    this.clearQuotaRecovery();
    this.dependencies.resourceMaintenance?.invalidateActiveActions();
    this.interruptActive();
    this.activeExecutionTurn = undefined;
    this.generation += 1;
    this.clearMergedMessages();
  }

  private invalidateStartupOwnerWork(): void {
    this.interruptActive();
    this.activeExecutionTurn = undefined;
    this.clearMergedMessages();
    const retainedEvents = this.startupEvents.filter((event) => event.kind !== "chat");
    this.startupEvents.splice(0, this.startupEvents.length, ...retainedEvents);
    this.ownerChangedDuringStartup = true;
  }

  private async refreshOwnerPresence(): Promise<void> {
    const identity = this.dependencies.ownerIdentity;
    if (!identity) return;
    const snapshot = identity.snapshot();
    if (!snapshot.configured || snapshot.ownerUsername === null) return;
    const revision = snapshot.revision;
    const ownerUsername = snapshot.ownerUsername;
    try {
      const online = await this.dependencies.minecraft.isOwnerOnline(ownerUsername);
      identity.setPresence({
        revision,
        ownerUsername,
        presence: online ? "online" : "offline",
      });
    } catch {
      // Presence is advisory; authority remains with the configured owner.
    }
  }

  private setOwnerPresence(presence: "online" | "offline"): void {
    const identity = this.dependencies.ownerIdentity;
    if (!identity) return;
    const snapshot = identity.snapshot();
    if (!snapshot.configured || snapshot.ownerUsername === null) return;
    identity.setPresence({
      revision: snapshot.revision,
      ownerUsername: snapshot.ownerUsername,
      presence,
    });
  }

  private async handleCodexFailure(
    generation: number,
    error: unknown,
    publication?: AutonomousPublicationScope,
  ): Promise<void> {
    if (isTransportFailure(error)) {
      this.consecutiveTransportFailures = Math.min(
        transportFailureThreshold,
        this.consecutiveTransportFailures + 1,
      );
    } else {
      this.consecutiveTransportFailures = 0;
    }
    if (codexFailureScope(error, this.consecutiveTransportFailures) === "service") {
      await this.failClosed(generation, error);
      return;
    }
    await this.failTaskOnly(generation, error, publication);
  }

  private async failTaskOnly(
    generation: number,
    error: unknown,
    publication?: AutonomousPublicationScope,
    execution?: { stage: keyof CompanionService["executionFailureNotices"]; stamp: IntentStamp },
  ): Promise<void> {
    if (!this.isCurrent(generation)) return;
    const stage = execution?.stage;
    const failedTask = this.dependencies.taskController.current();
    const toolFailure = errorName(error) === "MinecraftToolError";
    const progress =
      failedTask && !publication && !stage
        ? this.taskProgressNotice(failedTask, toolFailure)
        : undefined;
    const blocker =
      failedTask && !publication && !stage ? this.queueBlockerReply(failedTask.lease) : undefined;
    const reply =
      (stage && this.executionFailureNotices[stage]) ??
      blocker ??
      (progress && toolFailure ? progress : this.failureNotice(false, error) + (progress ?? ""));
    if (progress || stage) this.rememberPracticalFailure(reply);
    if (failedTask) this.locallyContainedTaskLeaseKey = taskLeaseKey(failedTask.lease);
    // ActionExecutor.stopAll invokes its owner-stop hook, so establish the failure reason first.
    this.dependencies.taskController.stop("failed");
    this.interruptExecutionTurn();
    this.dependencies.confirmations.clear();
    this.dependencies.executor.stopAll();
    this.dependencies.taskController.stop("failed");
    this.dependencies.budget.end();
    this.dependencies.mode.completeTask();
    this.unfinishedTaskSummary = null;
    await this.persist();
    // Unsolicited model output has no owner request to retry. Keep failures in
    // diagnostics without replacing the last real question in public history.
    if (!publication)
      await this.sendOutcomeReply(reply, generation, false, "chat", undefined, execution?.stamp);
    try {
      if (stage)
        await this.logger.error("companion_task_turn_failed", {
          code: "execution_" + stage + "_failed",
        });
      else await this.logger.error("codex_task_failed", { code: errorName(error) });
    } catch {
      // Diagnostic observers cannot weaken local failure containment.
    }
  }

  private async failClosed(generation: number, error: unknown): Promise<void> {
    if (!this.isCurrent(generation) || !this.codexHealthy) return;
    const allowLocal =
      !this.dependencies.mode.snapshot().paused &&
      !this.worldInvalidated &&
      !this.recoveryFlight &&
      this.codexHealthy;
    const interruptedTask = this.dependencies.taskController.current();
    if (interruptedTask) {
      this.unfinishedTaskSummary = JSON.stringify({ goal: interruptedTask.disclosure.goal });
    }
    this.codexHealthy = false;
    this.codexUnhealthyReason = "model_unavailable";
    this.dependencies.survival?.revoke("model_unavailable");
    this.dependencies.taskController.stop("model_unavailable");
    this.dependencies.executor.stopAll();
    this.dependencies.mode.pause();
    this.modelPauseCurrent = allowLocal
      ? this.dependencies.mode.captureAuthorityEpoch()
      : undefined;
    await this.persist();
    if (this.isCurrent(generation)) await this.say(this.failureNotice(true));
    await this.logger.error("codex_unavailable", {
      code: error instanceof Error ? error.name : "unknown",
    });
  }

  private persist(state = this.dependencies.mode.snapshot()): Promise<void> {
    const persisted = {
      lastMode: state.mode,
      paused: state.paused,
      unfinishedTaskSummary: this.unfinishedTaskSummary,
      worldInvalidated: this.worldInvalidated,
      queueHistory: this.persistentQueueHistory(),
      farmObservations: this.persistentFarmObservations(),
    };
    const queued = this.statePersistenceTail.then(() => this.dependencies.state.save(persisted));
    this.statePersistenceTail = queued.catch(() => undefined);
    return queued;
  }

  private persistentQueueHistory(): PersistentQueueHistoryItem[] {
    return this.dependencies.actionQueue.snapshot().items.map((item) => ({
      kind: item.kind,
      summary: item.summary,
      status: item.status,
      retryCount: item.retryCount,
      enqueuedAt: item.enqueuedAt,
      ...(item.startedAt === undefined ? {} : { startedAt: item.startedAt }),
      ...(item.endedAt === undefined ? {} : { endedAt: item.endedAt }),
      ...(item.reason === undefined ? {} : { reason: item.reason }),
    }));
  }

  private persistentFarmObservations(): PersistentFarmObservation[] {
    const observations: PersistentFarmObservation[] = [];
    for (const scheduled of this.farmObservationScheduler.snapshot()) {
      if (scheduled.worldId === undefined) continue;
      const notBefore = new Date(scheduled.earliestAt);
      if (Number.isNaN(notBefore.getTime())) continue;
      observations.push({
        worldId: scheduled.worldId,
        x: scheduled.position.x,
        y: scheduled.position.y,
        z: scheduled.position.z,
        notBefore: notBefore.toISOString(),
      });
    }
    return observations;
  }

  private restorePersistedFarmObservationsForCurrentWorld(): void {
    const worldId = this.memoryScope.worldId;
    if (worldId === undefined || this.pendingPersistedFarmObservations.length === 0) return;
    const candidates = this.pendingPersistedFarmObservations.flatMap((observation) => {
      const earliestAt = Date.parse(observation.notBefore);
      return Number.isFinite(earliestAt)
        ? [
            {
              worldId: observation.worldId,
              worldGeneration: this.worldGeneration,
              position: { x: observation.x, y: observation.y, z: observation.z },
              earliestAt,
              purpose: "wheat_maturity" as const,
            },
          ]
        : [];
    });
    this.pendingPersistedFarmObservations = [];
    this.farmObservationScheduler.restoreForWorld(candidates, worldId, this.worldGeneration);
    this.scheduleFarmObservationTick();
  }

  private scheduleQueuePersistence(): void {
    if (!this.running || this.queuePersistenceScheduled) return;
    this.queuePersistenceScheduled = true;
    void Promise.resolve()
      .then(async () => {
        this.queuePersistenceScheduled = false;
        if (!this.running) return;
        await this.persist();
      })
      .catch((error: unknown) =>
        this.logger.error("action_queue_state_save_failed", { code: errorName(error) }),
      );
  }

  private async say(message: string): Promise<void> {
    if (!this.running) return;
    for (const chunk of splitForMinecraft(message)) {
      await this.dependencies.minecraft.say(chunk);
      this.transcript.append("companion", chunk);
    }
  }

  private clearMergedMessages(): void {
    if (this.mergeTimer !== undefined) this.clearTimer(this.mergeTimer);
    this.mergeTimer = undefined;
    this.mergedMessages = [];
    this.ownerQuestionReceipts = [];
  }

  private isCurrent(generation: number): boolean {
    return this.running && generation === this.generation;
  }
}
