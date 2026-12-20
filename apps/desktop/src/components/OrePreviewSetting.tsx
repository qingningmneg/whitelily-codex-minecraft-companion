import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import {
  ORE_REVEAL_DEFAULT,
  ORE_REVEAL_MAX,
  ORE_REVEAL_MIN,
  isOreRevealTenths,
} from "../../../../src/minecraft/orePreviewTiming.js";
import type { WhiteLilyDesktopApi } from "../desktopApi.js";
import type { Locale } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

type Status = "loading" | "ready" | "saving" | "saved" | "readError" | "saveError";
type OreApi = Pick<WhiteLilyDesktopApi, "readOrePreviewDuration" | "setOrePreviewDuration">;

export function OrePreviewSetting({ api, locale }: { api: OreApi; locale: Locale }) {
  const id = useId();
  const [duration, setDuration] = useState(ORE_REVEAL_DEFAULT);
  const [status, setStatus] = useState<Status>("loading");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const pending = useRef<{ timer: number; save: () => void } | null>(null);

  function flush() {
    const next = pending.current;
    if (!next) return;
    window.clearTimeout(next.timer);
    pending.current = null;
    next.save();
  }

  useEffect(() => {
    if (!api.readOrePreviewDuration || !api.setOrePreviewDuration) return;
    const current = ++generation.current;
    setStatus("loading");
    void api.readOrePreviewDuration().then(
      (value) => {
        if (generation.current !== current) return;
        if (!isOreRevealTenths(value)) return setStatus("readError");
        setDuration(value);
        setStatus("ready");
      },
      () => {
        if (generation.current === current) setStatus("readError");
      },
    );
    return () => {
      generation.current++;
      flush();
    };
  }, [api, refresh]);

  function change(tenths: number, immediate = false) {
    const write = api.setOrePreviewDuration;
    if (!write || !isOreRevealTenths(tenths)) return;
    const current = ++generation.current;
    setDuration(tenths);
    setStatus("saving");
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    const save = () => {
      void write(tenths).then(
        (saved) => {
          if (generation.current === current) setStatus(saved === tenths ? "saved" : "saveError");
        },
        () => {
          if (generation.current === current) setStatus("saveError");
        },
      );
    };
    if (immediate) save();
    else pending.current = { save, timer: window.setTimeout(flush, 160) };
  }

  if (!api.readOrePreviewDuration || !api.setOrePreviewDuration) return null;
  const disabled = status === "loading" || status === "readError";
  const seconds = (value: number) =>
    translate(locale, "settings.ore.seconds", { value: (value / 10).toFixed(1) });
  const percent = ((duration - ORE_REVEAL_MIN) * 100) / (ORE_REVEAL_MAX - ORE_REVEAL_MIN);
  return (
    <section className="settings-card ore-preview" aria-labelledby={id + "-title"}>
      <div className="ore-preview__row">
        <h2 id={id + "-title"}>{translate(locale, "settings.game")}</h2>
        <button
          type="button"
          className="secondary-button"
          disabled={disabled}
          onClick={() => change(ORE_REVEAL_DEFAULT, true)}
        >
          {translate(locale, "settings.ore.reset")}
        </button>
      </div>
      <div className="ore-preview__row">
        <label htmlFor={id}>{translate(locale, "settings.ore.duration")}</label>
        <output htmlFor={id} aria-live="off">
          {disabled ? "—" : seconds(duration)}
        </output>
      </div>
      <input
        type="range"
        id={id}
        min={ORE_REVEAL_MIN / 10}
        max={ORE_REVEAL_MAX / 10}
        step={0.1}
        value={duration / 10}
        disabled={disabled}
        aria-valuetext={seconds(duration)}
        aria-describedby={id + "-help"}
        style={{ "--ore-progress": percent + "%" } as CSSProperties}
        onChange={(event) => change(Math.round(event.currentTarget.valueAsNumber * 10))}
        onPointerUp={flush}
        onBlur={flush}
      />
      <div className="ore-preview__row ore-preview__scale" aria-hidden="true">
        <span>{seconds(ORE_REVEAL_MIN)}</span>
        <span>{seconds(ORE_REVEAL_MAX)}</span>
      </div>
      <div className="ore-preview__row ore-preview__footer">
        <p id={id + "-help"}>{translate(locale, "settings.ore.help")}</p>
        {status === "readError" || status === "saveError" ? (
          <div role="alert" className="ore-preview__error">
            {translate(
              locale,
              status === "readError" ? "settings.ore.readError" : "settings.ore.saveError",
            )}
            <button
              type="button"
              onClick={() =>
                status === "readError" ? setRefresh((n) => n + 1) : change(duration, true)
              }
            >
              {translate(locale, "page.retry")}
            </button>
          </div>
        ) : (
          <span role="status">
            {status === "loading"
              ? translate(locale, "page.loading")
              : status === "saving"
                ? translate(locale, "settings.ore.saving")
                : status === "saved"
                  ? translate(locale, "settings.ore.saved")
                  : null}
          </span>
        )}
      </div>
    </section>
  );
}
