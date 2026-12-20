import { useEffect, useRef, useState } from "react";
import {
  autoConnectPreferenceSchema,
  type AutoConnectPreference,
} from "../../../../src/desktop/autoConnectPreference";
import type { WhiteLilyDesktopApi } from "../desktopApi";
import type { Locale } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";

export function AutoConnectSetting({
  api,
  locale,
}: {
  api: Pick<WhiteLilyDesktopApi, "readAutoConnectPreference" | "setAutoConnectPreference">;
  locale: Locale;
}) {
  const [preference, setPreference] = useState<AutoConnectPreference | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const current = ++generation.current;
    if (!api.readAutoConnectPreference) return;
    setPreference(null);
    void api.readAutoConnectPreference().then(
      (value) => {
        if (current !== generation.current) return;
        try {
          const parsed = autoConnectPreferenceSchema.parse(value);
          setPreference(parsed);
          setFailed(parsed.requiresSafetyReview === true);
        } catch {
          setFailed(true);
        }
      },
      () => {
        if (current === generation.current) setFailed(true);
      },
    );
    return () => {
      generation.current += 1;
    };
  }, [api, refresh]);

  const save = async (enabled: boolean): Promise<void> => {
    if (!preference || !api.setAutoConnectPreference || inFlight.current) return;
    const current = generation.current;
    inFlight.current = true;
    setPending(true);
    try {
      const saved = autoConnectPreferenceSchema.parse(
        await api.setAutoConnectPreference({
          expectedRevision: preference.revision,
          enabled,
          safetyPreset: preference.safetyPreset,
        }),
      );
      if (current !== generation.current) return;
      if (saved.enabled !== enabled || saved.safetyPreset !== preference.safetyPreset)
        throw new Error("invalid preference response");
      setPreference(saved);
      setFailed(false);
    } catch {
      if (current === generation.current) setFailed(true);
    } finally {
      inFlight.current = false;
      if (current === generation.current) setPending(false);
    }
  };
  if (!api.readAutoConnectPreference) return null;
  return (
    <section className="settings-card">
      <label className="toggle-row">
        <input
          type="checkbox"
          checked={preference?.enabled ?? false}
          disabled={!preference || !api.setAutoConnectPreference || pending}
          onChange={(event) => void save(event.currentTarget.checked)}
        />
        <span>{translate(locale, "onboarding.lan.autoConnect")}</span>
      </label>
      <p>{translate(locale, "onboarding.lan.autoConnectNotice")}</p>
      {preference ? (
        <p>
          {translate(locale, "world.preset")}:{" "}
          {translate(
            locale,
            preference.safetyPreset === "standard" ? "world.standard" : "world.conservative",
          )}
        </p>
      ) : null}
      {failed ? (
        <>
          <p role="alert">
            {translate(
              locale,
              preference?.requiresSafetyReview
                ? "onboarding.lan.autoConnectReview"
                : "onboarding.lan.autoConnectError",
            )}
          </p>
          <button type="button" disabled={pending} onClick={() => setRefresh((value) => value + 1)}>
            {translate(locale, "onboarding.refresh")}
          </button>
        </>
      ) : null}
    </section>
  );
}
