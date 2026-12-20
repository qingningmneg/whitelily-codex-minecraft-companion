import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  MODEL_PROVIDER_IDS,
  type DesktopModelProviderId,
  type ModelProviderApi,
  type ModelProviderKeyStatus,
  type ModelProviderStatus,
  type WhiteLilyDesktopApi,
} from "../desktopApi.js";
import type { Locale, MessageKey } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

type ProviderApi = Partial<ModelProviderApi> &
  Pick<WhiteLilyDesktopApi, "getAccount" | "quitApplication">;

// Retain only non-secret state across navigation. The password draft is
// confined to the mounted form. A real app restart creates a fresh session.
function useProviderSession() {
  const [status, setStatus] = useState<ModelProviderStatus | null>(null);
  const [keyChanged, setKeyChanged] = useState(false);
  const [pending, setPending] = useState(false);
  return { status, setStatus, keyChanged, setKeyChanged, pending, setPending };
}

const ProviderContext = createContext<ReturnType<typeof useProviderSession> | null>(null);

export function ModelProviderSession({ children }: { children: ReactNode }) {
  const session = useProviderSession();
  return <ProviderContext.Provider value={session}>{children}</ProviderContext.Provider>;
}

export function useModelProvider(api: Partial<ModelProviderApi>) {
  const localSession = useProviderSession();
  const { status, setStatus, keyChanged, setKeyChanged, pending, setPending } =
    useContext(ProviderContext) ?? localSession;
  const [draft, setDraft] = useState<DesktopModelProviderId | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!api.readModelProvider) return;
    let active = true;
    setFailed(false);
    void api.readModelProvider().then(
      (result) => {
        if (!active) return;
        setStatus((previous) =>
          previous && previous.revision > result.revision ? previous : result,
        );
        setDraft(result.next);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, reload, setStatus]);
  const [key, setKey] = useState<ModelProviderKeyStatus | null>(null);

  const showKey = draft === "deepseek";
  useEffect(() => {
    if (!showKey || !api.readModelProviderKey) return;
    let active = true;
    setKey(null);
    void api.readModelProviderKey().then(
      (result) => {
        if (active) setKey(result);
      },
      () => {
        if (active) setKey({ configured: false, available: false });
      },
    );
    return () => {
      active = false;
    };
  }, [api, showKey]);
  const needsRestart =
    status !== null &&
    (status.current !== status.next || (keyChanged && status.next === "deepseek"));
  const needsKey =
    status?.current === "deepseek" &&
    !status.hasEnvironmentKey &&
    !!api.readModelProviderKey &&
    !key?.configured;
  return {
    status,
    setStatus,
    draft,
    setDraft,
    failed,
    key,
    setKey,
    setKeyChanged,
    pending,
    setPending,
    needsRestart,
    needsKey,
    retry: () => setReload((n) => n + 1),
  };
}

interface Props {
  api: ProviderApi;
  locale: Locale;
  provider: ReturnType<typeof useModelProvider>;
  onboarding?: "environment" | "login" | "model";
  disabled?: boolean;
  showModelGuide?: boolean;
}

export function ModelProviderSettings({
  api,
  locale,
  provider,
  onboarding,
  disabled,
  showModelGuide = false,
}: Props) {
  const { status, draft, key, setKey, setKeyChanged, needsRestart, pending, setPending } = provider;
  const restartButton = useRef<HTMLButtonElement>(null);
  const [keyDraft, setKeyDraft] = useState("");

  const [signedIn, setSignedIn] = useState<boolean | "unavailable" | null>(null);

  const [message, setMessage] = useState<MessageKey | null>(null);
  const name = useId();
  const current = status?.current;
  const showKey = draft === "deepseek";
  const busy = pending || disabled;
  const t = (messageKey: MessageKey) => translate(locale, messageKey);
  const title = (id: DesktopModelProviderId) => t(`provider.${id}`);
  const showRestart = needsRestart && draft === status?.next;
  useEffect(() => {
    if (showRestart) restartButton.current?.focus();
  }, [showRestart]);

  useEffect(() => {
    // The wizard already owns the sign-in flow.
    if (onboarding || current !== "openai") return;
    let active = true;
    void api.getAccount().then(
      (account) => {
        if (active) setSignedIn(account.status === "signed_in");
      },
      () => {
        if (active) setSignedIn("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, [api, current, onboarding]);

  if (provider.failed)
    return (
      <div className="provider-settings">
        <p role="alert">{t("provider.error")}</p>
        <button type="button" className="secondary-button" onClick={provider.retry}>
          {t("onboarding.retry")}
        </button>
      </div>
    );
  if (!status || !draft) return <p>{t("page.loading")}</p>;

  const dirty = draft !== status.next;

  const signed = onboarding
    ? onboarding === "environment"
      ? null
      : onboarding === "model"
    : signedIn;
  const chatStatus: MessageKey =
    current !== "openai"
      ? "provider.chatAfterRestart"
      : signed === "unavailable"
        ? "provider.chatUnavailable"
        : signed === null
          ? "provider.chatRequired"
          : signed
            ? "provider.chatReady"
            : "provider.chatSignedOut";

  const updateKey = async (remove: boolean) => {
    if (busy || !api.setModelProviderKey || !api.clearModelProviderKey) return;
    setPending(true);
    setMessage(null);
    try {
      setKey(
        await (remove ? api.clearModelProviderKey() : api.setModelProviderKey(keyDraft.trim())),
      );
      setKeyDraft("");
      setKeyChanged(true);
      setMessage(
        remove
          ? "settings.modelProviderKeyCleared"
          : dirty
            ? "provider.keyReady"
            : "settings.modelProviderKeySaved",
      );
    } catch {
      setMessage("settings.modelProviderKeyInvalid");
    } finally {
      setPending(false);
    }
  };

  const save = async () => {
    if (busy || !api.setModelProvider) return;
    setPending(true);
    setMessage(null);
    try {
      provider.setStatus(
        await api.setModelProvider({ provider: draft, expectedRevision: status.revision }),
      );
    } catch {
      setMessage("provider.error");
    } finally {
      setPending(false);
    }
  };

  const restart = async () => {
    if (busy) return;
    setPending(true);
    try {
      if (status.canRestart && api.restartApplication) await api.restartApplication();
      else await api.quitApplication();
    } catch {
      setMessage("provider.restartError");
      setPending(false);
    }
  };

  return (
    <div className="provider-settings">
      <div className="provider-status" aria-live="polite">
        <strong>
          {translate(locale, "provider.current", { provider: title(status.current) })}
        </strong>
        <span>{translate(locale, "provider.next", { provider: title(status.next) })}</span>
      </div>
      <div className="provider-options" role="radiogroup" aria-label={t("provider.title")}>
        {MODEL_PROVIDER_IDS.map((id) => (
          <label
            key={id}
            className={
              draft === id ? "provider-choice provider-choice--selected" : "provider-choice"
            }
          >
            <input
              type="radio"
              name={name}
              checked={draft === id}
              disabled={busy}
              onChange={() => {
                provider.setDraft(id);
                setKeyDraft("");
                setMessage(null);
              }}
            />
            {title(id)}
          </label>
        ))}
      </div>
      {draft === "openai" ? (
        <div>
          <p>{t("provider.openaiHelp")}</p>
          <p>{t(chatStatus)}</p>
        </div>
      ) : null}
      {draft === "local" ? (
        <div>
          <strong>{t(status.localReady ? "provider.localReady" : "provider.localMissing")}</strong>
          <p>{t("provider.localHelp")}</p>
        </div>
      ) : null}
      {showKey ? (
        <div className="provider-secret">
          {!showModelGuide &&
            (onboarding !== "model" || dirty || needsRestart || provider.needsKey) && (
              <p>{t("provider.deepseekHelp")}</p>
            )}
          <div className="provider-status">
            <strong>{t("settings.modelProviderKey")}</strong>
            {key?.available ? (
              <span data-testid="provider-key-status">
                {t(
                  key.configured
                    ? "settings.modelProviderKeyConfigured"
                    : "settings.modelProviderKeyMissing",
                )}
              </span>
            ) : null}
          </div>
          {status.hasEnvironmentKey ? <p>{t("provider.environmentKey")}</p> : null}
          {key === null ? (
            <p>{t("page.loading")}</p>
          ) : key.available ? (
            <>
              {!dirty && !key.configured && !status.hasEnvironmentKey && !needsRestart ? (
                <p>{t("provider.enterKey")}</p>
              ) : null}
              <p>{t("settings.modelProviderKeyHelp")}</p>
              <div className="provider-actions">
                <input
                  type="password"
                  aria-label={t("settings.modelProviderKey")}
                  autoComplete="off"
                  spellCheck={false}
                  value={keyDraft}
                  disabled={busy}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && keyDraft.trim()) void updateKey(false);
                  }}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy || !keyDraft.trim()}
                  onClick={() => void updateKey(false)}
                >
                  {t("settings.modelProviderKeySave")}
                </button>
                {key.configured ? (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => void updateKey(true)}
                  >
                    {t("settings.modelProviderKeyClear")}
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <p>{t("settings.modelProviderKeyUnavailable")}</p>
          )}
        </div>
      ) : null}
      {message ? <p role="status">{t(message)}</p> : null}
      {message === "provider.error" ? (
        <button
          type="button"
          className="secondary-button"
          onClick={() => {
            setMessage(null);
            provider.retry();
          }}
        >
          {t("onboarding.refresh")}
        </button>
      ) : null}
      {dirty ? (
        <div className="provider-actions">
          <button
            type="button"
            className="primary-button"
            disabled={
              busy ||
              !!keyDraft.trim() ||
              (showKey && !status.hasEnvironmentKey && !key?.configured) ||
              (draft === "local" && !status.localReady)
            }
            onClick={() => void save()}
          >
            {t("provider.save")}
          </button>
          <span>
            {t(
              showKey && ((!status.hasEnvironmentKey && !key?.configured) || !!keyDraft.trim())
                ? "provider.keyFirst"
                : "provider.saveHelp",
            )}
          </span>
        </div>
      ) : needsRestart ? (
        <div className="provider-actions provider-restart">
          <span>{t(status.canRestart ? "provider.restartHelp" : "provider.reopenHelp")}</span>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !!keyDraft.trim()}
            ref={restartButton}
            onClick={() => void restart()}
          >
            {t(status.canRestart ? "provider.restart" : "provider.quit")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
