import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ModelCatalogSnapshot,
  ModelSelection,
  ModelSelectionInput,
} from "../../../../src/codex/modelCatalog.js";
import type { WhiteLilyDesktopApi } from "../desktopApi.js";
import { ModelProviderSettings, useModelProvider } from "../components/ModelProviderSettings.js";
import {
  fixedMode,
  modelDisplayName,
  ModelSelect,
  selectedMode,
} from "../components/ModelGuide.js";
import type { Locale } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

interface ModelPageProps {
  api: WhiteLilyDesktopApi;
  locale: Locale;
}

type ModelPageMessage =
  | { kind: "success"; selection: ModelSelection }
  | { kind: "error"; key: "model.readError" | "model.switchError" };

export function ModelPage({ api, locale }: ModelPageProps) {
  const provider = useModelProvider(api);
  const [pending, setPending] = useState(false);
  const catalogReady =
    !api.readModelProvider ||
    (provider.status !== null &&
      !provider.failed &&
      !provider.pending &&
      !provider.needsKey &&
      !provider.needsRestart &&
      (provider.status.current !== "local" || provider.status.localReady) &&
      provider.draft === provider.status.current);
  return (
    <main className="content-page">
      <header className="page-header">
        <p className="page-eyebrow">{translate(locale, "model.eyebrow")}</p>
        <h1>{translate(locale, "model.title")}</h1>
        <p>{translate(locale, "model.subtitle")}</p>
      </header>
      {api.readModelProvider ? (
        <section className="settings-card">
          <h2>{translate(locale, "provider.title")}</h2>
          <ModelProviderSettings
            api={api}
            locale={locale}
            provider={provider}
            disabled={pending}
            showModelGuide={catalogReady}
          />
        </section>
      ) : null}
      {catalogReady ? (
        <CurrentModelSettings api={api} locale={locale} pending={pending} setPending={setPending} />
      ) : null}
    </main>
  );
}

function CurrentModelSettings({
  api,
  locale,
  pending,
  setPending,
}: ModelPageProps & {
  pending: boolean;
  setPending(value: boolean): void;
}) {
  const [catalog, setCatalog] = useState<ModelCatalogSnapshot | null>(null);
  const [modelId, setModelId] = useState("automatic");
  const [effort, setEffort] = useState("");
  const [retrySelection, setRetrySelection] = useState<ModelSelectionInput | null>(null);
  const [message, setMessage] = useState<ModelPageMessage | null>(null);

  const load = useCallback(async () => {
    setMessage(null);
    try {
      const live = await api.listModels();
      setCatalog(live);
      setRetrySelection(null);
      if (live.selection.mode === "automatic") {
        setModelId("automatic");
        setEffort("");
      } else {
        setModelId(live.selection.modelId);
        setEffort(live.selection.reasoningEffort);
      }
    } catch {
      setMessage({ kind: "error", key: "model.readError" });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(
    () => catalog?.models.find((model) => model.id === modelId),
    [catalog, modelId],
  );

  const changeModel = (nextId: string): void => {
    setMessage(null);
    setRetrySelection(null);
    setModelId(nextId);
    const next = catalog?.models.find((model) => model.id === nextId);
    setEffort(next?.supportedReasoningEfforts[0] ?? "");
  };

  const apply = async (): Promise<void> => {
    if (pending || !catalog) return;
    const previous = catalog.selection;
    const requested =
      retrySelection ??
      (modelId === "automatic"
        ? ({ mode: "automatic" } as const)
        : ({ mode: "explicit", modelId, reasoningEffort: effort } as const));
    setPending(true);
    setMessage(null);
    try {
      const confirmed = await api.selectModel(requested);
      setCatalog((current) => (current ? { ...current, selection: confirmed } : current));
      setDraftFromSelection(confirmed);
      setRetrySelection(null);
      setMessage({ kind: "success", selection: confirmed });
    } catch {
      setDraftFromSelection(previous);
      setRetrySelection(requested);
      setMessage({ kind: "error", key: "model.switchError" });
    } finally {
      setPending(false);
    }
  };

  const setDraftFromSelection = (selection: ModelSelection): void => {
    if (selection.mode === "automatic") {
      setModelId("automatic");
      setEffort("");
      return;
    }
    setModelId(selection.modelId);
    setEffort(selection.reasoningEffort);
  };

  return (
    <>
      {message ? (
        <p className="page-message" role={message.kind === "error" ? "alert" : "status"}>
          {message.kind === "error"
            ? translate(locale, message.key)
            : successMessage(locale, catalog, message.selection)}
        </p>
      ) : null}
      {!catalog ? (
        message?.kind === "error" ? (
          <button className="secondary-button" type="button" onClick={() => void load()}>
            {translate(locale, "model.retry")}
          </button>
        ) : (
          <p className="state-panel">{translate(locale, "page.loading")}</p>
        )
      ) : (
        <section className="settings-card model-settings">
          {catalog.models.length === 0 ? <p>{translate(locale, "model.empty")}</p> : null}
          <ModelSelect
            locale={locale}
            models={catalog.models}
            value={modelId}
            disabled={pending}
            onChange={changeModel}
          />
          {!selectedMode(catalog.models, modelId) ? (
            <label>
              <span>{translate(locale, "model.effort")}</span>
              <select
                value={effort}
                disabled={pending || modelId === "automatic"}
                onChange={(event) => {
                  setMessage(null);
                  setRetrySelection(null);
                  setEffort(event.target.value);
                }}
              >
                {(selected?.supportedReasoningEfforts ?? []).map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <button
            className="primary-button"
            type="button"
            disabled={pending}
            onClick={() => void apply()}
          >
            {translate(
              locale,
              pending
                ? "model.switching"
                : message?.kind === "error"
                  ? "model.retry"
                  : "model.apply",
            )}
          </button>
        </section>
      )}
    </>
  );
}

function successMessage(
  locale: Locale,
  catalog: ModelCatalogSnapshot | null,
  selection: ModelSelection,
): string {
  if (selection.mode === "automatic") return translate(locale, "model.successAutomatic");
  const model = catalog?.models.find((candidate) => candidate.id === selection.modelId);
  if (fixedMode(selection.modelId)) {
    return translate(locale, "model.successMode", {
      model: modelDisplayName(locale, selection.modelId, model?.displayName ?? selection.modelId),
    });
  }
  return translate(locale, "model.success", {
    model: model?.displayName ?? selection.modelId,
    effort: selection.reasoningEffort,
  });
}
