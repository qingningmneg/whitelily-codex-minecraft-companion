import { useCallback, useEffect, useRef, useState } from "react";
import type { DiagnosticPreview } from "../../../../src/desktop/desktopProtocol.js";
import type { RuntimeActionQueueProjection } from "../../../../src/runtime/runtimeEvents.js";
import type { DiagnosticIssue, WhiteLilyAppApi } from "../desktopApi.js";
import type { Locale, MessageKey } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

interface DiagnosticsPageProps {
  api: Pick<
    WhiteLilyAppApi,
    "previewDiagnostics" | "exportDiagnostics" | "status" | "subscribeRuntime"
  >;
  locale: Locale;
}

const areas = [
  "connection",
  "conversation",
  "movement",
  "mining",
  "interaction",
  "performance",
  "other",
] as const satisfies readonly DiagnosticIssue["area"][];
const frequencies = [
  "unknown",
  "once",
  "sometimes",
  "always",
] as const satisfies readonly DiagnosticIssue["frequency"][];
const symptoms = [
  "no_reply",
  "wrong_target",
  "missing_preview",
  "stuck",
  "unexpected_stop",
  "reconnect",
  "missing_drop",
  "slow",
  "other",
] as const satisfies readonly DiagnosticIssue["symptom"][];
const fileLabels: Readonly<Record<DiagnosticPreview["files"][number]["logicalName"], MessageKey>> =
  {
    "issue-summary.json": "diagnostics.files.issue",
    "app-version.json": "diagnostics.files.app",
    "os-summary.json": "diagnostics.files.os",
    "dependency-versions.json": "diagnostics.files.dependencies",
    "minecraft-compatibility.json": "diagnostics.files.minecraft",
    "app-log.jsonl": "diagnostics.files.log",
    "audit-log.jsonl": "diagnostics.files.audit",
    "config-schema-summary.json": "diagnostics.files.schema",
  };

export function DiagnosticsPage({ api, locale }: DiagnosticsPageProps) {
  const [preview, setPreview] = useState<DiagnosticPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<MessageKey | null>(null);
  const [actionQueue, setActionQueue] = useState<RuntimeActionQueueProjection | null>(null);
  const [issue, setIssue] = useState<DiagnosticIssue | undefined>();
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const saving = useRef(false);

  // An export ID authorizes exactly one snapshot. Never attach edited choices
  // to an earlier ID, including when a preview finishes after another edit.
  const changeIssue = (next?: DiagnosticIssue) => {
    request.current++;
    setLoading(false);
    setPreview(null);
    setMessage("diagnostics.dirty");
    setIssue(next);
  };
  const load = useCallback(
    async (next?: DiagnosticIssue) => {
      if (saving.current) return;
      const revision = ++request.current;
      setLoading(true);
      setMessage(null);
      setPreview(null);
      try {
        const value = next ? await api.previewDiagnostics(next) : await api.previewDiagnostics();
        if (request.current === revision) setPreview(value);
      } catch {
        if (request.current === revision) setMessage("diagnostics.error");
      } finally {
        if (request.current === revision) setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    setIssue(undefined);
    void load();
    return () => {
      request.current++;
    };
  }, [load]);

  useEffect(() => {
    let active = true;
    let revision = -1;
    const applyQueue = (nextRevision: number, next: RuntimeActionQueueProjection): void => {
      if (!active || nextRevision < revision) return;
      revision = nextRevision;
      setActionQueue(next);
    };
    const unsubscribe = api.subscribeRuntime((event) => {
      if (event.kind === "action_queue") applyQueue(event.revision, event.actionQueue);
    });
    void api.status().then(
      (snapshot) => applyQueue(snapshot.revision, snapshot.actionQueue),
      () => {
        if (active && revision < 0) setActionQueue({ goal: null, items: [] });
      },
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);

  const exportArchive = async (): Promise<void> => {
    if (!preview || saving.current) return;
    const revision = request.current;
    saving.current = true;
    setPending(true);
    setMessage(null);
    try {
      const result = await api.exportDiagnostics(preview.exportId);
      if (request.current !== revision) return;
      setMessage(result.status === "saved" ? "diagnostics.saved" : "diagnostics.cancelled");
      if (result.status === "saved") setPreview(null);
    } catch {
      if (request.current !== revision) return;
      setPreview(null);
      setMessage("diagnostics.error");
    } finally {
      saving.current = false;
      setPending(false);
    }
  };
  const actionDiagnosticError = preview
    ? actionDiagnosticRecovery(preview.actionCapability.errorCode)
    : null;

  return (
    <main className="content-page diagnostics-page">
      <header className="page-header">
        <p className="page-eyebrow">{translate(locale, "diagnostics.eyebrow")}</p>
        <div className="diagnostics-title">
          <h1>{translate(locale, "diagnostics.title")}</h1>
          {preview?.release ? <span>{preview.release}</span> : null}
        </div>
        <p>{translate(locale, "diagnostics.subtitle")}</p>
      </header>
      <section className="settings-card diagnostics-draft">
        <h2>{translate(locale, "diagnostics.issue.title")}</h2>
        <p>{translate(locale, "diagnostics.issue.hint")}</p>
        <div className="diagnostics-choices">
          <label>
            {translate(locale, "diagnostics.issue.area")}
            <select
              disabled={pending}
              value={issue?.area ?? ""}
              onChange={(e) => {
                const area = areas.find((value) => value === e.currentTarget.value);
                changeIssue(area ? { area, frequency: "unknown" } : undefined);
              }}
            >
              <option value="">{translate(locale, "diagnostics.issue.none")}</option>
              {areas.map((value) => (
                <option key={value} value={value}>
                  {translate(locale, `diagnostics.issue.area.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {translate(locale, "diagnostics.issue.symptom")}
            <select
              disabled={pending || !issue}
              value={issue?.symptom ?? ""}
              onChange={(e) => {
                if (!issue) return;
                const symptom = symptoms.find((value) => value === e.currentTarget.value);
                changeIssue({
                  area: issue.area,
                  frequency: issue.frequency,
                  ...(symptom ? { symptom } : {}),
                });
              }}
            >
              <option value="">{translate(locale, "diagnostics.issue.unspecified")}</option>
              {symptoms.map((value) => (
                <option key={value} value={value}>
                  {translate(locale, `diagnostics.issue.symptom.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {translate(locale, "diagnostics.issue.frequency")}
            <select
              disabled={pending || !issue}
              value={issue?.frequency ?? "unknown"}
              onChange={(e) => {
                const frequency = frequencies.find((value) => value === e.currentTarget.value);
                if (issue && frequency) changeIssue({ ...issue, frequency });
              }}
            >
              {frequencies.map((value) => (
                <option key={value} value={value}>
                  {translate(locale, `diagnostics.issue.frequency.${value}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="diagnostics-toolbar">
          <p role="status">
            {translate(locale, loading ? "page.loading" : (message ?? "diagnostics.fresh"))}
          </p>
          <button
            className="secondary-button"
            type="button"
            disabled={pending || loading}
            onClick={() => void load(issue)}
          >
            {translate(locale, "diagnostics.preview")}
          </button>
        </div>
      </section>
      <div className="diagnostics-layout">
        {preview ? (
          <section className="settings-card diagnostics-files">
            <h2>{translate(locale, "diagnostics.files")}</h2>
            <p>
              {translate(locale, "diagnostics.previewStats", {
                files: preview.files.length,
                bytes: preview.files.reduce((sum, f) => sum + f.size, 0).toLocaleString(locale),
                redactions: preview.files.reduce((sum, f) => sum + f.redactions, 0),
              })}
            </p>
            <ul>
              {preview.files.map((file) => (
                <li key={file.logicalName}>
                  <div>
                    <strong>{file.logicalName}</strong>
                    <small>{translate(locale, fileLabels[file.logicalName])}</small>
                  </div>
                  <div>
                    <span>{translate(locale, "diagnostics.bytes", { count: file.size })}</span>
                    <small>
                      {translate(locale, "diagnostics.redactions", { count: file.redactions })}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section className="settings-card diagnostics-privacy">
          <h2>{translate(locale, "diagnostics.omitted")}</h2>
          <p>{translate(locale, "diagnostics.privacy")}</p>
          {preview ? (
            <ul>
              {preview.omitted.map((item) => (
                <li key={item}>{omissionLabel(locale, item)}</li>
              ))}
            </ul>
          ) : null}
          <p className="diagnostics-local">{translate(locale, "diagnostics.localOnly")}</p>
          {preview ? (
            <button
              className="primary-button"
              type="button"
              disabled={pending}
              onClick={() => void exportArchive()}
            >
              {translate(locale, pending ? "diagnostics.exporting" : "diagnostics.export")}
            </button>
          ) : null}
          <p>{translate(locale, "diagnostics.manual")}</p>
        </section>
      </div>
      <p className="diagnostics-live">{translate(locale, "diagnostics.liveOnly")}</p>
      {preview ? (
        <section className="settings-card">
          <h2>{translate(locale, "diagnostics.action.title")}</h2>
          <dl>
            <dt>{translate(locale, "diagnostics.action.workspaceVersion")}</dt>
            <dd>
              {preview.actionCapability.workspaceVersion ??
                translate(locale, "diagnostics.action.unavailable")}
            </dd>
            <dt>{translate(locale, "diagnostics.action.state")}</dt>
            <dd>
              {translate(locale, `diagnostics.action.state.${preview.actionCapability.state}`)}
            </dd>
            <dt>{translate(locale, "diagnostics.action.listening")}</dt>
            <dd>
              {translate(
                locale,
                preview.actionCapability.mcpListening
                  ? "diagnostics.action.yes"
                  : "diagnostics.action.no",
              )}
            </dd>
            <dt>{translate(locale, "diagnostics.action.toolCount")}</dt>
            <dd>{preview.actionCapability.discoveredToolCount}</dd>
          </dl>
          {actionDiagnosticError ? (
            <p className="page-message">
              <code>{actionDiagnosticError.code}</code>{" "}
              {translate(locale, actionDiagnosticError.messageKey)}
            </p>
          ) : null}
        </section>
      ) : null}
      <ActionQueueSection actionQueue={actionQueue} locale={locale} />
    </main>
  );
}

function ActionQueueSection({
  actionQueue,
  locale,
}: {
  actionQueue: RuntimeActionQueueProjection | null;
  locale: Locale;
}) {
  return (
    <section className="settings-card">
      <h2>{translate(locale, "diagnostics.queue.title")}</h2>
      {actionQueue === null ? (
        <p>{translate(locale, "diagnostics.queue.loading")}</p>
      ) : actionQueue.items.length === 0 ? (
        <p>{translate(locale, "diagnostics.queue.empty")}</p>
      ) : (
        <>
          <p>
            <strong>{translate(locale, "diagnostics.queue.goal")}: </strong>
            {actionQueue.goal ?? translate(locale, "diagnostics.queue.unavailable")}
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{translate(locale, "diagnostics.queue.order")}</th>
                  <th>{translate(locale, "diagnostics.queue.action")}</th>
                  <th>{translate(locale, "diagnostics.queue.summary")}</th>
                  <th>{translate(locale, "diagnostics.queue.status")}</th>
                  <th>{translate(locale, "diagnostics.queue.enqueuedAt")}</th>
                  <th>{translate(locale, "diagnostics.queue.startedAt")}</th>
                  <th>{translate(locale, "diagnostics.queue.endedAt")}</th>
                  <th>{translate(locale, "diagnostics.queue.retries")}</th>
                  <th>{translate(locale, "diagnostics.queue.reason")}</th>
                </tr>
              </thead>
              <tbody>
                {actionQueue.items.map((item) => (
                  <tr key={`${item.index}-${item.enqueuedAt}`}>
                    <td>{item.index}</td>
                    <td>{item.kind}</td>
                    <td>{item.summary}</td>
                    <td>
                      {translate(locale, `diagnostics.queue.status.${item.status}` as MessageKey)}
                    </td>
                    <td>{item.enqueuedAt}</td>
                    <td>{item.startedAt ?? translate(locale, "diagnostics.queue.unavailable")}</td>
                    <td>{item.endedAt ?? translate(locale, "diagnostics.queue.unavailable")}</td>
                    <td>{item.retryCount}</td>
                    <td>{item.reason ?? translate(locale, "diagnostics.queue.unavailable")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function omissionLabel(locale: Locale, value: string): string {
  const key = `diagnostics.omission.${value}` as MessageKey;
  return translate(locale, key);
}

interface ActionDiagnosticRecovery {
  readonly code:
    | "MCP_PORT_UNAVAILABLE"
    | "MCP_TOOL_CATALOG_INVALID"
    | "MCP_READINESS_TIMEOUT"
    | "MINECRAFT_BRIDGE_REQUIRED"
    | "MINECRAFT_BRIDGE_REJECTED";
  readonly messageKey: MessageKey;
}

function actionDiagnosticRecovery(errorCode: string | null): ActionDiagnosticRecovery | null {
  switch (errorCode) {
    case "port_conflict":
    case "server_start_failed":
      return {
        code: "MCP_PORT_UNAVAILABLE",
        messageKey: "diagnostics.action.error.MCP_PORT_UNAVAILABLE",
      };
    case "missing_tools":
    case "extra_tools":
    case "duplicate_tools":
    case "invalid_tool_name":
      return {
        code: "MCP_TOOL_CATALOG_INVALID",
        messageKey: "diagnostics.action.error.MCP_TOOL_CATALOG_INVALID",
      };
    case "invalid_url":
    case "invalid_timeout":
    case "connection_failed":
    case "timeout":
    case "aborted":
    case "server_closed":
    case "startup_stopped":
      return {
        code: "MCP_READINESS_TIMEOUT",
        messageKey: "diagnostics.action.error.MCP_READINESS_TIMEOUT",
      };
    case "MINECRAFT_BRIDGE_REQUIRED":
      return {
        code: errorCode,
        messageKey: "diagnostics.action.error.MINECRAFT_BRIDGE_REQUIRED",
      };
    case "MINECRAFT_BRIDGE_REJECTED":
      return {
        code: errorCode,
        messageKey: "diagnostics.action.error.MINECRAFT_BRIDGE_REJECTED",
      };
    default:
      return null;
  }
}
