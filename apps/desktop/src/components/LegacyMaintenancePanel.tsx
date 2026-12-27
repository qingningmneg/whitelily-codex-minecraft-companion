import { useCallback, useEffect, useRef, useState } from "react";
import type { OwnerIdentitySnapshot } from "../../../../src/identity/ownerIdentity.js";
import {
  legacyMaintenancePreviewResultSchema,
  legacyMaintenanceCommitResultSchema,
  type LegacyMaintenancePreviewResult,
  type LegacyMaintenanceCommitInput,
  type LegacyReviewReason,
} from "../../../../src/resources/legacyMaintenanceReviewTypes.js";
import type { WhiteLilyAppApi } from "../desktopApi.js";
import type { Locale, MessageKey } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

type Ready = Extract<LegacyMaintenancePreviewResult, { status: "ready" }>;
type Decision = LegacyMaintenanceCommitInput["decision"];
type ReviewApi = Partial<
  Pick<
    WhiteLilyAppApi,
    | "previewLegacyMaintenance"
    | "commitLegacyMaintenance"
    | "cancelLegacyMaintenance"
    | "subscribeRuntime"
  >
>;
interface Props {
  api: ReviewApi;
  locale: Locale;
  ownerIdentity: OwnerIdentitySnapshot | null;
  worldKey: string | null;
}
interface Selection {
  rowToken: string;
  decision: Decision;
}
interface Notice {
  key: MessageKey;
  remaining?: number;
}

function commitInput(previewId: string, selection: Selection): LegacyMaintenanceCommitInput {
  const base = { previewId, rowToken: selection.rowToken };
  switch (selection.decision) {
    case "associate_current":
      return { ...base, decision: selection.decision, acknowledgement: "ownership_is_my_judgment" };
    case "release_legacy":
      return { ...base, decision: selection.decision, acknowledgement: "released_is_not_restored" };
    case "reinstate_blocking":
      return { ...base, decision: selection.decision, acknowledgement: "blocking_will_return" };
  }
}

export function LegacyMaintenancePanel({ api, locale, ownerIdentity, worldKey }: Props) {
  const [preview, setPreview] = useState<Ready | null>(null);
  const [empty, setEmpty] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const mounted = useRef(false);
  const epoch = useRef(0);
  const pendingRef = useRef(false);
  const eventsAvailable = useRef(false);
  const previewRef = useRef<Ready | null>(null);
  const cancellable = useRef<string | null>(null);
  const canQuery =
    worldKey !== null &&
    ownerIdentity?.configured === true &&
    ownerIdentity.presence === "online" &&
    typeof api.previewLegacyMaintenance === "function" &&
    typeof api.commitLegacyMaintenance === "function" &&
    typeof api.cancelLegacyMaintenance === "function";
  const ownerKey = JSON.stringify([
    ownerIdentity?.revision,
    ownerIdentity?.ownerUsername,
    ownerIdentity?.configured,
    ownerIdentity?.presence,
  ]);
  const cancelToken = useCallback(
    (previewId: string) => {
      void Promise.resolve()
        .then(() => api.cancelLegacyMaintenance?.({ previewId }))
        .catch(() => undefined);
    },
    [api],
  );
  const retire = useCallback(
    (cancel = true) => {
      epoch.current++;
      const token = cancellable.current;
      cancellable.current = null;
      previewRef.current = null;
      pendingRef.current = false;
      if (mounted.current) {
        setPreview(null);
        setEmpty(false);
        setSelection(null);
        setAcknowledged(false);
        setPending(false);
      }
      if (cancel && token !== null) cancelToken(token);
    },
    [cancelToken],
  );
  const reasonNotice = (reason: LegacyReviewReason): Notice => ({ key: `legacy.reason.${reason}` });
  const load = useCallback(
    async (cursor?: string) => {
      // A new preview itself invalidates the previous capability. Do not cancel
      // its cursor before the server has had the chance to consume that cursor.
      retire(false);
      const requestEpoch = epoch.current;
      setNotice(null);
      if (!canQuery || !eventsAvailable.current) {
        setNotice({ key: "legacy.reason.LEGACY_REVIEW_UNAVAILABLE" });
        return;
      }
      pendingRef.current = true;
      setPending(true);
      try {
        const result = legacyMaintenancePreviewResultSchema.parse(
          await api.previewLegacyMaintenance!({ ...(cursor === undefined ? {} : { cursor }) }),
        );
        if (!mounted.current || epoch.current !== requestEpoch) {
          if (result.status === "ready") cancelToken(result.previewId);
          return;
        }
        if (result.status === "ready") {
          cancellable.current = result.previewId;
          previewRef.current = result;
          setPreview(result);
        } else if (result.status === "empty") setEmpty(true);
        else setNotice({ key: `legacy.reason.${result.reason}` });
      } catch {
        if (mounted.current && epoch.current === requestEpoch)
          setNotice({ key: "legacy.reason.LEGACY_REVIEW_UNAVAILABLE" });
      } finally {
        if (mounted.current && epoch.current === requestEpoch) {
          pendingRef.current = false;
          setPending(false);
        }
      }
    },
    [api, canQuery, cancelToken, retire],
  );

  useEffect(() => {
    eventsAvailable.current = false;
    try {
      const unsubscribe = api.subscribeRuntime?.(() => {
        retire();
        if (mounted.current) setNotice({ key: "legacy.reason.LEGACY_REVIEW_STALE" });
      });
      if (typeof unsubscribe === "function") {
        eventsAvailable.current = true;
        return () => {
          eventsAvailable.current = false;
          try {
            unsubscribe();
          } catch {
            /* The capability is already retired by cleanup. */
          }
        };
      }
    } catch {
      /* A missing event bridge cannot attest a current local view. */
    }
    retire();
    if (mounted.current) setNotice({ key: "legacy.reason.LEGACY_REVIEW_UNAVAILABLE" });
  }, [api, retire]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
      retire();
    };
  }, [load, ownerKey, worldKey, retire]);
  useEffect(() => {
    if (!preview) return;
    const token = preview.previewId;
    const timer = setTimeout(
      () => {
        if (previewRef.current?.previewId !== token) return;
        retire();
        setNotice({ key: "legacy.reason.LEGACY_REVIEW_EXPIRED" });
      },
      Math.max(0, Date.parse(preview.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [preview, retire]);

  const submit = async () => {
    const current = previewRef.current;
    if (
      pendingRef.current ||
      !current ||
      !selection ||
      !acknowledged ||
      !api.commitLegacyMaintenance
    )
      return;
    if (Date.parse(current.expiresAt) <= Date.now()) {
      retire();
      setNotice(reasonNotice("LEGACY_REVIEW_EXPIRED"));
      return;
    }
    const row = current.rows.find((value) => value.rowToken === selection.rowToken);
    if (
      !row ||
      !(selection.decision === "associate_current"
        ? row.canAssociate
        : selection.decision === "release_legacy"
          ? row.canRelease
          : row.canReinstate)
    )
      return;
    const input = commitInput(current.previewId, selection);
    const requestEpoch = epoch.current;
    pendingRef.current = true;
    setPending(true);
    previewRef.current = null;
    setPreview(null);
    setSelection(null);
    setAcknowledged(false);
    setNotice(null);
    try {
      const result = legacyMaintenanceCommitResultSchema.parse(
        await api.commitLegacyMaintenance(input),
      );
      if (!mounted.current || epoch.current !== requestEpoch) return;
      cancellable.current = null;
      if (result.status === "applied")
        setNotice({ key: `legacy.saved.${result.decision}`, remaining: result.remainingUnknown });
      else if (result.status === "committed_stale")
        setNotice({ key: "legacy.committedStale", remaining: result.remainingUnknown });
      else if (result.status === "indeterminate") setNotice({ key: "legacy.indeterminate" });
      else if (result.status === "rejected") setNotice(reasonNotice(result.reason));
    } catch {
      // A transport/parse failure cannot prove that an accepted decision was not
      // saved. Never offer a retry of that consumed confirmation.
      if (mounted.current && epoch.current === requestEpoch) {
        cancellable.current = null;
        setNotice({ key: "legacy.indeterminate" });
      }
    } finally {
      if (mounted.current && epoch.current === requestEpoch) {
        pendingRef.current = false;
        setPending(false);
      }
    }
  };
  return (
    <section className="settings-card" aria-label={translate(locale, "legacy.title")}>
      <h2>{translate(locale, "legacy.title")}</h2>
      <p>{translate(locale, "legacy.explanation")}</p>
      {notice ? (
        <div role="status">
          <p>{translate(locale, notice.key)}</p>
          {notice.remaining === undefined ? null : (
            <p>{translate(locale, "legacy.remaining", { count: notice.remaining })}</p>
          )}
        </div>
      ) : null}
      {empty ? <p>{translate(locale, "legacy.empty")}</p> : null}
      {pending ? <p role="status">{translate(locale, "legacy.loading")}</p> : null}
      {preview?.rows.map((row) => {
        const plot = `${row.plot.x}, ${row.plot.y}, ${row.plot.z}`;
        const choice = selection?.rowToken === row.rowToken ? selection.decision : "";
        const options = [
          { decision: "associate_current", allowed: row.canAssociate },
          { decision: "release_legacy", allowed: row.canRelease },
          { decision: "reinstate_blocking", allowed: row.canReinstate },
        ] as const;
        return (
          <fieldset key={row.rowToken} disabled={pending}>
            <legend>{translate(locale, "legacy.plot", { plot })}</legend>
            <p>
              {translate(locale, "legacy.original", {
                status: translate(locale, `legacy.original.${row.originalStatus}`),
              })}
            </p>
            <p>{translate(locale, `legacy.resolution.${row.resolution}`)}</p>
            {options.some((option) => option.allowed) ? (
              <>
                <label>
                  <span>{translate(locale, "legacy.select", { plot })}</span>
                  <select
                    aria-label={translate(locale, "legacy.select", { plot })}
                    value={choice}
                    onChange={(event) => {
                      const option = options.find(
                        (value) => value.allowed && value.decision === event.target.value,
                      );
                      setSelection(
                        option ? { rowToken: row.rowToken, decision: option.decision } : null,
                      );
                      setAcknowledged(false);
                    }}
                  >
                    <option value="">{translate(locale, "legacy.choose")}</option>
                    {options
                      .filter((option) => option.allowed)
                      .map((option) => (
                        <option key={option.decision} value={option.decision}>
                          {translate(locale, `legacy.decision.${option.decision}`)}
                        </option>
                      ))}
                  </select>
                </label>
                {choice ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={acknowledged}
                      onChange={(event) => setAcknowledged(event.target.checked)}
                    />
                    {translate(locale, `legacy.ack.${choice}`)}
                  </label>
                ) : null}
                <button
                  type="button"
                  className="primary-button"
                  disabled={pending || !choice || !acknowledged}
                  onClick={() => void submit()}
                >
                  {translate(
                    locale,
                    choice ? `legacy.confirm.${choice}` : "legacy.confirm.default",
                  )}
                </button>
              </>
            ) : null}
          </fieldset>
        );
      })}
      <div className="candidate-actions">
        <button type="button" disabled={pending} onClick={() => void load()}>
          {translate(locale, "legacy.refresh")}
        </button>
        {preview ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (pendingRef.current) return;
              retire();
              setNotice({ key: "legacy.cancelled" });
            }}
          >
            {translate(locale, "legacy.cancel")}
          </button>
        ) : null}
        {preview?.nextCursor ? (
          <button type="button" disabled={pending} onClick={() => void load(preview.nextCursor!)}>
            {translate(locale, "legacy.next")}
          </button>
        ) : null}
      </div>
    </section>
  );
}
