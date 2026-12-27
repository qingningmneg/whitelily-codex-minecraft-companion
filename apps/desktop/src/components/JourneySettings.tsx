import { useEffect, useId, useRef, useState } from "react";
import { parseJourneyOptions, type JourneyOptions } from "../../../../src/safety/journeyOptions.js";
import type { WhiteLilyDesktopApi } from "../desktopApi.js";
import type { Locale } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

type JourneyApi = Pick<WhiteLilyDesktopApi, "readJourneyOptions" | "setJourneyOptions">;
type Status = "loading" | "ready" | "saving" | "saved" | "readError" | "saveError";

export function JourneySettings({ api, locale }: { api: JourneyApi; locale: Locale }) {
  const id = useId();
  const [value, setValue] = useState<JourneyOptions>();
  const [status, setStatus] = useState<Status>("loading");
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  useEffect(() => {
    if (!api.readJourneyOptions || !api.setJourneyOptions) return;
    const current = ++generation.current;
    setStatus("loading");
    void api
      .readJourneyOptions()
      .then((result) => {
        if (generation.current !== current) return;
        setValue(parseJourneyOptions(result));
        setStatus("ready");
      })
      .catch(() => {
        if (generation.current === current) setStatus("readError");
      });
    return () => {
      generation.current++;
    };
  }, [api, retry]);

  if (!api.readJourneyOptions || !api.setJourneyOptions) return null;
  const disabled = status !== "ready" && status !== "saved";
  const change = async (update: Partial<JourneyOptions>) => {
    if (!value || disabled) return;
    const current = ++generation.current;
    const next = { ...value, ...update };
    setStatus("saving");
    try {
      const saved = await api.setJourneyOptions?.(next);
      if (generation.current !== current) return;
      setValue(parseJourneyOptions(saved, next));
      setStatus("saved");
    } catch {
      if (generation.current === current) setStatus("saveError");
    }
  };

  return (
    <section className="settings-card journey-settings" aria-labelledby={id + "-title"}>
      <header>
        <h2 id={id + "-title"}>{translate(locale, "settings.journey.title")}</h2>
        <span role="status">
          {status === "loading"
            ? translate(locale, "page.loading")
            : status === "saving"
              ? translate(locale, "settings.ore.saving")
              : status === "saved"
                ? translate(locale, "settings.ore.saved")
                : null}
        </span>
      </header>
      <p>{translate(locale, "settings.journey.scope")}</p>
      {(status === "readError" || status === "saveError") && (
        <div className="ore-preview__error" role="alert">
          {translate(locale, `settings.journey.${status}`)}
          <button type="button" onClick={() => setRetry((n) => n + 1)}>
            {translate(locale, "page.retry")}
          </button>
        </div>
      )}
      <fieldset>
        <legend>{translate(locale, "settings.journey.travel")}</legend>
        <div className="journey-settings__levels">
          {(["high", "standard", "low"] as const).map((travel) => (
            <label key={travel}>
              <input
                type="radio"
                name={id + "-travel"}
                value={travel}
                aria-labelledby={id + travel}
                aria-describedby={id + travel + "-help"}
                disabled={disabled}
                checked={value?.travel === travel}
                onChange={() => void change({ travel })}
              />
              <strong id={id + travel}>{translate(locale, `settings.journey.${travel}`)}</strong>
              <span id={id + travel + "-help"}>
                {translate(locale, `settings.journey.${travel}Help`)}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>{translate(locale, "settings.journey.cave")}</legend>
        <div className="journey-settings__levels">
          {(["fewest", "fastest", "none"] as const).map((cave) => (
            <label key={cave}>
              <input
                type="radio"
                name={id + "-cave"}
                value={cave}
                aria-labelledby={id + cave}
                aria-describedby={id + cave + "-help"}
                disabled={disabled}
                checked={!!value && (value.cave ?? "fewest") === cave}
                onChange={() => void change({ cave })}
              />
              <strong id={id + cave}>{translate(locale, `settings.journey.${cave}`)}</strong>
              <span id={id + cave + "-help"}>
                {translate(locale, `settings.journey.${cave}Help`)}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p>{translate(locale, "settings.journey.caveHelp")}</p>
      {(["mining", "logging"] as const).map((key) => (
        <div key={key} className="ore-review__option">
          <label htmlFor={id + key}>{translate(locale, `settings.journey.${key}`)}</label>
          <input
            type="checkbox"
            role="switch"
            id={id + key}
            aria-describedby={id + key + "-help"}
            disabled={disabled}
            checked={value?.[key] === "auto"}
            onChange={(event) =>
              void change({ [key]: event.currentTarget.checked ? "auto" : "ask" })
            }
          />
          <p id={id + key + "-help"}>{translate(locale, `settings.journey.${key}Help`)}</p>
        </div>
      ))}
    </section>
  );
}
