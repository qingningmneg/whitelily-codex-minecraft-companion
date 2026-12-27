import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ModelIssue } from "../../../../src/codex/modelIssue";
import { isAuthorityFreeTerminalRuntimeSnapshot } from "../../../../src/desktop/desktopProtocol";
import type { OwnerIdentitySnapshot } from "../../../../src/identity/ownerIdentity";
import type { Backpack } from "../../../../src/runtime/backpack";
import type {
  CompanionRecoveryState,
  RuntimeEvent,
  RuntimeSnapshot,
} from "../../../../src/runtime/runtimeEvents";
import { StatusCard } from "../components/StatusCard";
import { TaskLimitsPanel } from "../components/TaskLimitsPanel";
import { BackpackPanel } from "../components/BackpackPanel";
import { projectDesktopConnectionLifecycle } from "../connectionLifecycle";
import type { WhiteLilyDesktopApi } from "../desktopApi";
import type { Locale, MessageKey } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";
import { createPreSnapshotEventAccumulator } from "./preSnapshotEventAccumulator";

interface HomePageProps {
  api: WhiteLilyDesktopApi;
  locale: Locale;
  ownerIdentity?: OwnerIdentitySnapshot | null;
  setupDeferred?: boolean;
  onInitialSnapshot?(snapshot: RuntimeSnapshot): void;
  onConnectionInvalidated?(): void;
}

interface RecentEvent {
  id: number;
  event: RuntimeEvent;
}

const MAX_RECENT_EVENTS = 5;

// The runtime and stored model preferences continue to use the provider's wire ID.
function modelDisplayName(id: string | null): string | null {
  switch (id) {
    case "deepseek-chat":
      return "DeepSeek Flash · Chat";
    case "deepseek-reasoner":
      return "DeepSeek Flash · Reasoner";
    case "qwen3:8b":
      return "Qwen3 8B";
    default:
      return id;
  }
}

function modelHint(id: string | null | undefined): MessageKey | undefined {
  switch (id) {
    case "deepseek-chat":
      return "home.quickChat";
    case "deepseek-reasoner":
      return "home.deepThinking";
    case "qwen3:8b":
      return "home.localInference";
    default:
      return undefined;
  }
}

// Only use the structured issue. Chat text and the current model card may refer
// to a different request or provider.
function modelIssueText(locale: Locale, issue: ModelIssue): string {
  const { provider, reason, seconds } = issue;
  const service = translate(
    locale,
    provider === "deepseek" ? "chat.deepseekApi" : `provider.${provider}`,
  );
  if (reason === "timeout") {
    const hint = translate(
      locale,
      provider === "local" ? "chat.localTimeoutHelp" : "chat.cloudTimeoutHelp",
    );
    if (seconds === 1) return translate(locale, "chat.issue.timedOutAfterOne", { service, hint });
    return seconds === undefined
      ? translate(locale, "chat.issue.timeout", { service, hint })
      : translate(locale, "chat.issue.timedOutAfter", { service, seconds, hint });
  }
  if (provider === "local" && (reason === "stopped" || reason === "unavailable")) {
    return translate(locale, `chat.localIssue.${reason}`, { service });
  }
  // Other providers can return an account or usage failure without an HTTP code.
  if (
    provider === "deepseek" &&
    (reason === "auth" ||
      reason === "access" ||
      reason === "quota" ||
      reason === "rate" ||
      reason === "busy" ||
      reason === "service")
  ) {
    return translate(locale, `chat.apiIssue.${reason}`, { service });
  }
  return translate(locale, `chat.issue.${reason}`, { service });
}

type TranscriptEntry = { role: "owner" | "companion"; text: string; at: number };

function sameTranscriptEntries(
  current: readonly TranscriptEntry[],
  next: readonly TranscriptEntry[],
): boolean {
  if (current === next) return true;
  if (current.length !== next.length) return false;
  return current.every((entry, index) => {
    const other = next[index];
    return (
      other !== undefined &&
      entry.role === other.role &&
      entry.text === other.text &&
      entry.at === other.at
    );
  });
}

export function HomePage({
  api,
  locale,
  ownerIdentity,
  setupDeferred,
  onInitialSnapshot,
  onConnectionInvalidated,
}: HomePageProps) {
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [controlPending, setControlPending] = useState(false);
  const [taskStopPending, setTaskStopPending] = useState(false);
  const [taskStopError, setTaskStopError] = useState(false);
  const [emergencyPending, setEmergencyPending] = useState(false);
  const [actionError, setActionError] = useState<"control" | "emergency" | null>(null);
  const [recentEvents, setRecentEvents] = useState<RecentEvent[]>([]);
  const [ownerDraft, setOwnerDraft] = useState("");
  const [ownerSendPending, setOwnerSendPending] = useState(false);
  const [ownerSendState, setOwnerSendState] = useState<
    "idle" | "sent" | "rejected" | "failed" | "confirmSent" | "confirmRejected" | "confirmFailed"
  >("idle");
  const draftTaskId = useRef<string | undefined>(undefined);
  const [recovery, setRecovery] = useState<CompanionRecoveryState>();
  const [modelIssue, setModelIssue] = useState<ModelIssue>();
  const [transcriptUnavailable, setTranscriptUnavailable] = useState(false);
  const recoveryRequest = useRef(false);
  const transcriptVersion = useRef(0);
  const sessionGeneration = useRef(0);
  const [backpack, setBackpack] = useState<Backpack>();
  const [transcript, setTranscript] = useState<readonly TranscriptEntry[]>([]);
  const transcriptList = useRef<HTMLOListElement>(null);
  const followTranscript = useRef(true);

  useLayoutEffect(() => {
    const list = transcriptList.current;
    if (!list) followTranscript.current = true;
    else if (followTranscript.current) list.scrollTop = list.scrollHeight - list.clientHeight;
  }, [transcript]);

  useEffect(() => {
    setRecovery(undefined);
    setModelIssue(undefined);
    setTranscriptUnavailable(false);
    setBackpack(undefined);
    recoveryRequest.current = false;
    if (snapshot?.lifecycle !== "running" || typeof api.readCompanionTranscript !== "function")
      return;
    let reading = false;
    const load = () => {
      if (reading || recoveryRequest.current) return;
      reading = true;
      const version = ++transcriptVersion.current;
      const generation = sessionGeneration.current;
      void api
        .readCompanionTranscript()
        .then((result) => {
          if (version !== transcriptVersion.current) return;
          if (generation === sessionGeneration.current) {
            setTranscriptUnavailable(false);
            setModelIssue(result.modelIssue);
            if (result.modelIssue)
              setOwnerSendState((current) => (current === "sent" ? "idle" : current));
            const next = result.backpack;
            setBackpack((current) =>
              current &&
              next &&
              current.length === next.length &&
              current.every(
                ({ name, count }, i) => next[i].name === name && next[i].count === count,
              )
                ? current
                : next,
            );
          }
          setRecovery((current) =>
            current === "failed" && result.recovery === "required" ? current : result.recovery,
          );
          setTranscript((current) =>
            sameTranscriptEntries(current, result.entries) ? current : result.entries,
          );
        })
        .catch(() => {
          if (version === transcriptVersion.current && generation === sessionGeneration.current) {
            setBackpack(undefined);
            setModelIssue(undefined);
            setTranscriptUnavailable(true);
          }
        })
        .finally(() => {
          reading = false;
        });
    };
    load();
    const timer = setInterval(load, 2000);
    return () => {
      transcriptVersion.current += 1;
      clearInterval(timer);
    };
  }, [api, snapshot?.lifecycle]);
  const eventId = useRef(0);
  const mounted = useRef(false);
  const snapshotReady = useRef(false);
  const snapshotRequest = useRef(0);
  const revisionHighWater = useRef(0);
  const preSnapshotAccumulator = useRef<ReturnType<
    typeof createPreSnapshotEventAccumulator
  > | null>(null);
  const controlInFlight = useRef(false);
  const taskStopInFlight = useRef(false);
  const emergencyInFlight = useRef(false);
  const homeHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    homeHeading.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    snapshotReady.current = false;
    const pendingEvents = createPreSnapshotEventAccumulator();
    preSnapshotAccumulator.current = pendingEvents;
    const request = ++snapshotRequest.current;

    const unsubscribe = api.subscribeRuntime((event) => {
      if (!active || !mounted.current) return;
      if (
        event.kind === "connection_invalidated" &&
        !isAuthorityFreeTerminalRuntimeSnapshot(event.snapshot)
      ) {
        return;
      }
      if (event.revision <= revisionHighWater.current) return;
      revisionHighWater.current = event.revision;
      // Reconnecting can leave the runtime running with the same public session ID.
      if (
        event.kind === "minecraft" ||
        event.kind === "connection_invalidated" ||
        event.kind === "lifecycle"
      ) {
        sessionGeneration.current += 1;
        setTranscriptUnavailable(false);
        setBackpack(undefined);
        setModelIssue(undefined);
      }
      if (event.kind === "codex") {
        sessionGeneration.current += 1;
        setModelIssue(undefined);
      }
      if (event.kind === "connection_invalidated") {
        pendingEvents.clear();
        snapshotRequest.current += 1;
        snapshotReady.current = true;
        setSnapshot(event.snapshot);
        onConnectionInvalidated?.();
        return;
      }
      if (!snapshotReady.current) pendingEvents.add(event);
      else setSnapshot((current) => (current ? applyRuntimeEvent(current, event) : current));
      eventId.current += 1;
      const recent = { id: eventId.current, event };
      setRecentEvents((current) => [...current, recent].slice(-MAX_RECENT_EVENTS));
    });

    void api.status().then(
      (initialSnapshot) => {
        const retainedEvents = pendingEvents.drain();
        if (!active || !mounted.current || snapshotRequest.current !== request) return;
        snapshotReady.current = true;
        const authoritativeSnapshot = retainedEvents.reduce(applyRuntimeEvent, initialSnapshot);
        revisionHighWater.current = Math.max(
          revisionHighWater.current,
          authoritativeSnapshot.revision,
        );
        setSnapshot(authoritativeSnapshot);
        setLoadFailed(false);
        onInitialSnapshot?.(authoritativeSnapshot);
      },
      () => {
        pendingEvents.clear();
        if (!active || !mounted.current || snapshotRequest.current !== request) return;
        snapshotReady.current = true;
        setLoadFailed(true);
      },
    );

    return () => {
      active = false;
      mounted.current = false;
      pendingEvents.clear();
      if (preSnapshotAccumulator.current === pendingEvents) {
        preSnapshotAccumulator.current = null;
      }
      unsubscribe();
    };
  }, [api, onConnectionInvalidated, onInitialSnapshot]);

  const invokeRuntimeControl = async (): Promise<void> => {
    if (!snapshot || controlInFlight.current || emergencyInFlight.current) return;
    if (
      snapshot.lifecycle !== "running" &&
      snapshot.lifecycle !== "starting" &&
      projectDesktopConnectionLifecycle({ runtime: snapshot }) !== "connected"
    ) {
      onConnectionInvalidated?.();
      return;
    }
    controlInFlight.current = true;
    const request = ++snapshotRequest.current;
    setControlPending(true);
    setActionError(null);
    try {
      const next =
        snapshot.lifecycle === "running" || snapshot.lifecycle === "starting"
          ? await api.stop()
          : await api.start();
      if (!mounted.current || snapshotRequest.current !== request) return;
      snapshotReady.current = true;
      setSnapshot((current) => preferNewerSnapshot(current, next));
      setLoadFailed(false);
    } catch {
      if (mounted.current && snapshotRequest.current === request) setActionError("control");
    } finally {
      controlInFlight.current = false;
      if (mounted.current) setControlPending(false);
    }
  };

  const invokeEmergencyStop = async (): Promise<void> => {
    if (emergencyInFlight.current) return;
    emergencyInFlight.current = true;
    const pendingEvents = preSnapshotAccumulator.current;
    const request = ++snapshotRequest.current;
    setEmergencyPending(true);
    setActionError(null);
    try {
      const next = await api.emergencyStop();
      pendingEvents?.clear();
      if (!mounted.current || snapshotRequest.current !== request) return;
      snapshotReady.current = true;
      setSnapshot((current) => preferNewerSnapshot(current, next));
      setLoadFailed(false);
      setActionError(null);
    } catch {
      pendingEvents?.clear();
      if (mounted.current && snapshotRequest.current === request) {
        snapshotReady.current = true;
        setActionError("emergency");
      }
    } finally {
      emergencyInFlight.current = false;
      if (mounted.current) setEmergencyPending(false);
    }
  };

  const invokeTaskStop = async (): Promise<void> => {
    if (!snapshot?.task || taskStopInFlight.current) return;
    taskStopInFlight.current = true;
    const request = ++snapshotRequest.current;
    setTaskStopPending(true);
    setTaskStopError(false);
    try {
      const next = await api.stopTask();
      if (!mounted.current || snapshotRequest.current !== request) return;
      snapshotReady.current = true;
      setSnapshot((current) => preferNewerSnapshot(current, next));
      setLoadFailed(false);
    } catch {
      if (mounted.current && snapshotRequest.current === request) setTaskStopError(true);
    } finally {
      taskStopInFlight.current = false;
      if (mounted.current) setTaskStopPending(false);
    }
  };

  const requestRecovery = async (): Promise<void> => {
    if (
      snapshot?.lifecycle !== "running" ||
      !recovery ||
      recovery === "recovering" ||
      recoveryRequest.current
    )
      return;
    recoveryRequest.current = true;
    // A receipt only acknowledges the request. The next service poll unlocks the composer.
    const version = ++transcriptVersion.current;
    setRecovery("recovering");
    setOwnerSendState("idle");
    try {
      const result = await api.requestCompanionRecovery(snapshot.revision);
      if (version === transcriptVersion.current && !result.accepted) setRecovery("failed");
    } catch {
      if (version === transcriptVersion.current) setRecovery("failed");
    } finally {
      if (version === transcriptVersion.current) recoveryRequest.current = false;
    }
  };

  const sendLocal = async (command: string): Promise<void> => {
    if (
      recovery !== "failed" ||
      ownerSendPending ||
      recoveryRequest.current ||
      snapshot?.lifecycle !== "running"
    )
      return;
    const version = transcriptVersion.current;
    setOwnerSendPending(true);
    try {
      const { accepted } = await api.sendOwnerMessage(command);
      if (mounted.current && version === transcriptVersion.current)
        setOwnerSendState(accepted ? "sent" : "rejected");
    } catch {
      if (mounted.current && version === transcriptVersion.current) setOwnerSendState("failed");
    } finally {
      if (mounted.current) setOwnerSendPending(false);
    }
  };

  const sendOwnerMessage = async (): Promise<void> => {
    const text = ownerDraft.trim();
    if (text.length === 0 || ownerSendPending || !canSend) return;
    setOwnerSendPending(true);
    setOwnerSendState("idle");
    const confirmation = /^!(?:allow|deny)\b/iu.test(text);
    try {
      if (
        confirmation &&
        (snapshot?.task?.status !== "waiting_confirmation" ||
          snapshot.task.id !== draftTaskId.current)
      ) {
        setOwnerSendState("confirmRejected");
        return;
      }
      const result = confirmation
        ? await api.sendOwnerMessage(text, draftTaskId.current)
        : await api.sendOwnerMessage(text);
      if (!mounted.current) return;
      if (result.accepted) {
        setOwnerDraft("");
        draftTaskId.current = undefined;
        setOwnerSendState(confirmation ? "confirmSent" : "sent");
      } else {
        setOwnerSendState(confirmation ? "confirmRejected" : "rejected");
      }
    } catch {
      if (mounted.current) setOwnerSendState(confirmation ? "confirmFailed" : "failed");
    } finally {
      if (mounted.current) setOwnerSendPending(false);
    }
  };

  const activeModelHint = modelHint(snapshot?.codex.model);
  const issueText =
    snapshot?.lifecycle === "running" && modelIssue
      ? modelIssueText(locale, modelIssue)
      : undefined;
  const offline = setupDeferred && snapshot && isAuthorityFreeTerminalRuntimeSnapshot(snapshot);
  const isRunning = snapshot?.lifecycle === "running" || snapshot?.lifecycle === "starting";
  const canSend = snapshot?.lifecycle === "running" && !recovery;
  const sent = ownerSendState === "sent" || ownerSendState === "confirmSent";
  const connectionLifecycle = snapshot
    ? projectDesktopConnectionLifecycle({ runtime: snapshot })
    : "idle";
  const connectionTone =
    connectionLifecycle === "connected"
      ? "positive"
      : connectionLifecycle === "failed" || snapshot?.minecraft.state === "reconnecting"
        ? "warning"
        : "calm";

  return (
    <main className="home" id="home" data-connection-lifecycle={connectionLifecycle}>
      <div
        className="home-scroll"
        role="region"
        aria-label={translate(locale, "app.runtimeOverview")}
      >
        <header className="home-header">
          <div>
            <p className="home-eyebrow">{translate(locale, "app.tagline")}</p>
            <h1 ref={homeHeading} tabIndex={-1}>
              {translate(locale, "app.runtimeOverview")}
            </h1>
            <p className="home-subtitle">
              {translate(locale, offline ? "home.offlineHelp" : "app.runtimeSubtitle")}
            </p>
          </div>
          <div className="runtime-actions">
            {snapshot ? (
              <button
                className="control-button"
                type="button"
                disabled={controlPending || emergencyPending}
                onClick={() => void invokeRuntimeControl()}
              >
                {controlPending
                  ? translate(locale, "action.controlPending")
                  : translate(
                      locale,
                      isRunning ? "action.stop" : offline ? "action.continueSetup" : "action.start",
                    )}
              </button>
            ) : null}
            <span
              className={`lifecycle-chip lifecycle-chip--${
                snapshot?.lifecycle ?? (loadFailed || actionError ? "failed" : "idle")
              }`}
            >
              {snapshot
                ? lifecycleText(locale, snapshot.lifecycle)
                : translate(
                    locale,
                    loadFailed || actionError ? "lifecycle.failed" : "loading.status",
                  )}
            </span>
          </div>
        </header>

        {!snapshot && !loadFailed && !actionError ? (
          <section className="state-panel" role="status" aria-live="polite">
            <span className="loading-spinner" aria-hidden="true" />
            {translate(locale, "loading.status")}
          </section>
        ) : null}

        {loadFailed ? (
          <section className="state-panel state-panel--error" role="alert">
            {translate(locale, "error.status")}
          </section>
        ) : null}

        {actionError ? (
          <p className="action-error" role="alert">
            {translate(locale, actionError === "emergency" ? "error.emergency" : "error.control")}
          </p>
        ) : null}

        {snapshot?.lifecycle === "running" && recovery ? (
          <section
            className={recovery === "failed" ? "state-panel state-panel--error" : "state-panel"}
            role={recovery === "failed" ? "alert" : "status"}
            style={{ flexWrap: "wrap" }}
          >
            {recovery === "recovering" ? (
              <>
                <span className="loading-spinner" aria-hidden="true" />
                {translate(locale, "chat.recoveryPending")}
              </>
            ) : (
              <>
                <span style={{ flex: "1 1 18rem" }}>
                  {issueText ? (
                    <>
                      <strong>
                        {translate(
                          locale,
                          recovery === "failed" ? "chat.recoveryFailedShort" : "chat.paused",
                        )}
                      </strong>{" "}
                      {issueText}
                    </>
                  ) : (
                    translate(
                      locale,
                      recovery === "failed" ? "chat.recoveryFailed" : "chat.recoveryRequired",
                    )
                  )}
                </span>
                <button
                  type="button"
                  className="control-button"
                  disabled={controlPending || emergencyPending}
                  onClick={() => void requestRecovery()}
                >
                  {translate(locale, "chat.recover")}
                </button>
                {recovery === "failed" ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {(
                      [
                        ["!tp", "chat.localRecall"],
                        ["!find wheat 32", "chat.localWheat"],
                        ["!find mature_wheat 32", "chat.localMature"],
                        ["!find iron_ore 32", "chat.localIron"],
                        ["!find coal_ore 32", "chat.localCoal"],
                      ] as const
                    ).map(([command, label]) => (
                      <button
                        key={command}
                        type="button"
                        className="control-button"
                        disabled={controlPending || emergencyPending || ownerSendPending}
                        onClick={() => void sendLocal(command)}
                      >
                        {translate(locale, label)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </>
            )}
          </section>
        ) : null}

        {snapshot ? (
          <>
            <BackpackPanel
              locale={locale}
              connected={
                snapshot.lifecycle === "running" && snapshot.minecraft.state === "connected"
              }
              items={backpack}
            />
            <section className="status-grid" aria-label={translate(locale, "section.systemStatus")}>
              <StatusCard
                id="connection"
                title={translate(locale, "card.connection")}
                value={minecraftText(locale, snapshot.minecraft.state)}
                detail={lifecycleText(locale, snapshot.lifecycle)}
                tone={connectionTone}
              />
              {ownerIdentity?.configured && ownerIdentity.ownerUsername ? (
                <StatusCard
                  id="owner"
                  title={translate(locale, "card.owner")}
                  value={ownerIdentity.ownerUsername}
                  detail={translate(
                    locale,
                    ownerIdentity.presence === "online"
                      ? "owner.online"
                      : ownerIdentity.presence === "offline"
                        ? "owner.offline"
                        : "owner.waitingState",
                  )}
                  tone={
                    ownerIdentity.presence === "online"
                      ? "positive"
                      : ownerIdentity.presence === "offline"
                        ? "warning"
                        : "calm"
                  }
                >
                  {ownerIdentity.presence !== "online" ? (
                    <p className="owner-waiting">{translate(locale, "owner.waiting")}</p>
                  ) : null}
                </StatusCard>
              ) : null}
              {!offline && (
                <>
                  <StatusCard
                    id="world"
                    title={translate(locale, "card.currentWorld")}
                    value={translate(locale, "status.notProvided")}
                    detail={minecraftText(locale, snapshot.minecraft.state)}
                  />
                  <StatusCard
                    id="companion"
                    title={translate(locale, "card.companionMode")}
                    value={translate(locale, "status.notProvided")}
                    detail={codexText(locale, snapshot.codex.state)}
                  />
                </>
              )}
              <StatusCard
                id="model"
                title={translate(locale, "card.model")}
                value={
                  modelDisplayName(snapshot.codex.model) ??
                  translate(locale, offline ? "home.offlineModel" : "status.noModel")
                }
                detail={codexText(locale, snapshot.codex.state)}
                tone={snapshot.codex.state === "ready" ? "positive" : "calm"}
              >
                {activeModelHint ? (
                  <p className="status-card__detail">{translate(locale, activeModelHint)}</p>
                ) : null}
              </StatusCard>
              <StatusCard
                id="safety"
                title={translate(locale, "card.safetyPreset")}
                value={translate(locale, offline ? "home.offlineSafety" : "status.notProvided")}
                detail={lifecycleText(locale, snapshot.lifecycle)}
              />
              {snapshot.task ||
              !offline ||
              (api.readTaskLimitPreferences && api.saveTaskLimitPreferences) ? (
                <StatusCard
                  id={snapshot.task ? "task" : "budget"}
                  title={translate(locale, snapshot.task ? "card.currentTask" : "card.taskBudget")}
                  value={snapshot.task?.goal ?? translate(locale, "budget.noActiveTask")}
                  detail={
                    snapshot.task
                      ? translate(locale, `task.status.${snapshot.task.status}`)
                      : undefined
                  }
                  tone={
                    !snapshot.task
                      ? "calm"
                      : snapshot.task.status === "running"
                        ? "positive"
                        : "warning"
                  }
                >
                  <TaskDetails
                    api={api}
                    locale={locale}
                    snapshot={snapshot}
                    stopping={taskStopPending || emergencyPending || controlPending}
                    stopPending={taskStopPending}
                    stopError={taskStopError}
                    onStop={() => void invokeTaskStop()}
                  />
                </StatusCard>
              ) : null}
            </section>

            {snapshot.lastError ? (
              <p className="runtime-error" role="alert">
                {translate(locale, "error.runtime", { code: snapshot.lastError.code })}
              </p>
            ) : null}
          </>
        ) : null}

        <section className="chat-panel" aria-label={translate(locale, "chat.title")}>
          <div className="section-heading">
            <div>
              <p className="section-kicker">{translate(locale, "app.tagline")}</p>
              <h2>{translate(locale, "chat.title")}</h2>
            </div>
          </div>
          <p className="chat-help">
            {translate(
              locale,
              offline
                ? "home.offlineChat"
                : snapshot?.task?.status === "waiting_confirmation"
                  ? "chat.confirmHelp"
                  : "chat.help",
            )}
          </p>
          {transcriptUnavailable && snapshot?.lifecycle === "running" ? (
            <p className="state-panel" role="status">
              {translate(locale, "chat.transcriptUnavailable")}
            </p>
          ) : null}
          {issueText && !recovery ? (
            <p className="state-panel" role="status">
              {issueText}
            </p>
          ) : null}
          <form
            className="chat-form"
            onSubmit={(event) => {
              event.preventDefault();
              void sendOwnerMessage();
            }}
          >
            <input
              className="chat-input"
              type="text"
              aria-label={translate(locale, "chat.label")}
              value={ownerDraft}
              maxLength={4000}
              disabled={ownerSendPending || !canSend}
              placeholder={translate(locale, "chat.placeholder")}
              onChange={(event) => {
                if (!ownerDraft.trimStart().startsWith("!")) {
                  draftTaskId.current =
                    snapshot?.task?.status === "waiting_confirmation"
                      ? snapshot.task.id
                      : undefined;
                }
                setOwnerDraft(event.target.value);
              }}
            />
            <button
              className="control-button"
              type="submit"
              disabled={ownerSendPending || !canSend || ownerDraft.trim().length === 0}
            >
              {translate(locale, ownerSendPending ? "chat.sending" : "chat.send")}
            </button>
          </form>
          {ownerSendState !== "idle" ? (
            <p
              className={`chat-status chat-status--${sent ? "sent" : "failed"}`}
              role={sent ? "status" : "alert"}
            >
              {translate(locale, `chat.${ownerSendState}`)}
            </p>
          ) : null}
          {transcript.length > 0 ? (
            <ol
              className="chat-transcript"
              ref={transcriptList}
              tabIndex={0}
              onScroll={({ currentTarget: list }) => {
                followTranscript.current =
                  list.scrollHeight - list.clientHeight - list.scrollTop <= 24;
              }}
              aria-live="polite"
              aria-label={translate(locale, "chat.title")}
            >
              {transcript.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className={`chat-turn chat-turn--${entry.role}`}>
                  <span className="chat-turn__who">
                    {translate(locale, entry.role === "owner" ? "chat.owner" : "chat.companion")}
                  </span>
                  <span className="chat-turn__text">{entry.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
        </section>

        <section
          className="activity-panel"
          aria-label={translate(locale, "section.recentActivity")}
        >
          <div className="section-heading">
            <div>
              <p className="section-kicker">{translate(locale, "section.systemStatus")}</p>
              <h2>{translate(locale, "section.recentActivity")}</h2>
            </div>
            <span className="activity-count">{recentEvents.length}</span>
          </div>
          {recentEvents.length === 0 ? (
            <p className="empty-state">{translate(locale, "activity.empty")}</p>
          ) : (
            <ol className="activity-list" aria-live="polite">
              {recentEvents.map(({ id, event }) => (
                <li key={id}>
                  <span className="activity-marker" aria-hidden="true" />
                  {eventText(locale, event)}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      <section className="safety-rail" aria-labelledby="emergency-heading">
        <div>
          <h2 id="emergency-heading">{translate(locale, "action.emergency")}</h2>
          <p>{translate(locale, "action.emergencyHelp")}</p>
        </div>
        <button
          className="emergency-button"
          type="button"
          disabled={emergencyPending}
          onClick={() => void invokeEmergencyStop()}
        >
          <span className="emergency-button__icon" aria-hidden="true">
            ■
          </span>
          {translate(locale, emergencyPending ? "action.emergencyPending" : "action.emergency")}
        </button>
      </section>
    </main>
  );
}

function TaskDetails({
  api,
  stopping,
  locale,
  snapshot,
  stopPending,
  stopError,
  onStop,
}: {
  api: WhiteLilyDesktopApi;
  stopping: boolean;
  locale: Locale;
  snapshot: RuntimeSnapshot;
  stopPending: boolean;
  stopError: boolean;
  onStop(): void;
}) {
  const task = snapshot.task;
  return (
    <div className="task-details">
      {task && (
        <div>
          <p className="task-details__label">{translate(locale, "task.allowedActions")}</p>
          <ul className="task-action-list">
            {task.allowedActions.map((action) => (
              <li key={action}>
                <code>{action}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      <TaskLimitsPanel api={api} task={task} locale={locale} stopping={stopping} />
      {task && (
        <>
          <p className="task-started">
            <span>{translate(locale, "task.startedAt")}</span>
            <time dateTime={task.startedAt}>{task.startedAt}</time>
          </p>
          <h4 className="task-details__label">{translate(locale, "card.taskBudget")}</h4>
          <BudgetSummary locale={locale} snapshot={snapshot} />
          <button
            className="secondary-button task-stop-button"
            type="button"
            disabled={stopPending}
            onClick={onStop}
          >
            {translate(locale, stopPending ? "task.stopPending" : "task.stop")}
          </button>
          {stopError ? (
            <p className="task-stop-error" role="alert">
              {translate(locale, "task.stopError")}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function BudgetSummary({ locale, snapshot }: { locale: Locale; snapshot: RuntimeSnapshot }) {
  const budget = snapshot.task!.budget;
  const rows: readonly [MessageKey, number, number][] = [
    ["budget.toolCalls", budget.toolCalls, budget.limits.maxToolCalls],
    ["budget.blockChanges", budget.blockChanges, budget.limits.maxBlockChanges],
    ["budget.travel", budget.horizontalTravel, budget.limits.maxHorizontalTravel],
    ["budget.dangerous", budget.dangerousOperations, budget.limits.maxDangerousOperations],
  ];

  return (
    <ul className="budget-list">
      {rows.map(([key, used, limit]) => (
        <li key={key}>
          <span id={`budget-${key}`}>{translate(locale, key, { used, limit })}</span>
          <meter
            aria-labelledby={`budget-${key}`}
            aria-valuetext={translate(locale, key, { used, limit })}
            min="0"
            max={Math.max(limit, 1)}
            value={Math.min(used, limit)}
          />
        </li>
      ))}
    </ul>
  );
}

function applyRuntimeEvent(snapshot: RuntimeSnapshot, event: RuntimeEvent): RuntimeSnapshot {
  if (event.revision <= snapshot.revision) return snapshot;
  switch (event.kind) {
    case "lifecycle":
      return { ...snapshot, revision: event.revision, lifecycle: event.state };
    case "minecraft":
      return { ...snapshot, revision: event.revision, minecraft: event.state };
    case "codex":
      return { ...snapshot, revision: event.revision, codex: event.state };
    case "actions":
      return { ...snapshot, revision: event.revision, actions: event.state };
    case "task":
      return { ...snapshot, revision: event.revision, task: event.task };
    case "action_queue":
      return { ...snapshot, revision: event.revision, actionQueue: event.actionQueue };
    case "error":
      return { ...snapshot, revision: event.revision, lastError: event.error };
  }
}

function preferNewerSnapshot(
  current: RuntimeSnapshot | null,
  candidate: RuntimeSnapshot,
): RuntimeSnapshot {
  return current === null || candidate.revision >= current.revision ? candidate : current;
}

function lifecycleText(locale: Locale, state: RuntimeSnapshot["lifecycle"]): string {
  return translate(locale, `lifecycle.${state}`);
}

function minecraftText(locale: Locale, state: RuntimeSnapshot["minecraft"]["state"]): string {
  return translate(locale, `minecraft.${state}`);
}

function codexText(locale: Locale, state: RuntimeSnapshot["codex"]["state"]): string {
  return translate(locale, `codex.${state}`);
}

function actionsText(locale: Locale, state: RuntimeSnapshot["actions"]): string {
  return state === null
    ? translate(locale, "diagnostics.action.unavailable")
    : translate(locale, `diagnostics.action.state.${state.state}`);
}

function eventText(locale: Locale, event: RuntimeEvent): string {
  switch (event.kind) {
    case "lifecycle":
      return translate(locale, "activity.lifecycle", {
        state: lifecycleText(locale, event.state),
      });
    case "minecraft":
      return translate(locale, "activity.minecraft", {
        state: minecraftText(locale, event.state.state),
      });
    case "codex":
      return translate(locale, "activity.codex", {
        state: codexText(locale, event.state.state),
      });
    case "actions":
      return translate(locale, "activity.actions", {
        state: actionsText(locale, event.state),
      });
    case "task":
      return translate(locale, event.task ? "activity.taskStarted" : "activity.taskEnded");
    case "action_queue":
      return translate(locale, "diagnostics.queue.title");
    case "error":
      return translate(locale, "activity.error", { code: event.error.code });
  }
}
