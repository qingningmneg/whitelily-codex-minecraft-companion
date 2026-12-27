import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Backpack } from "../../../../src/runtime/backpack";
import type { Locale } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";
import { describeItem } from "../../../../src/runtime/itemGuide";
import { ItemIcon } from "./ItemIcon";

interface BackpackPanelProps {
  locale: Locale;
  connected: boolean;
  items?: Backpack;
}

export function BackpackPanel({ locale, connected, items }: BackpackPanelProps) {
  const title = useId();
  const detail = useId();
  const detailElement = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string>();
  const entries = connected ? items : undefined;
  const active = entries?.find(({ name }) => name === selected);
  useLayoutEffect(() => {
    if (selected) detailElement.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  useEffect(() => {
    if (!active) setSelected(undefined);
  }, [active]);
  const item = active && describeItem(active.name, locale);
  return (
    <section className="backpack" aria-labelledby={title}>
      <div className="section-heading">
        <h2 id={title}>
          <ItemIcon kind="pack" />
          {translate(locale, "backpack.title")}
        </h2>
        {entries?.length ? (
          <span className="backpack-total">
            {translate(locale, "backpack.total", {
              types: entries.length,
              count: entries.reduce((total, entry) => total + entry.count, 0),
            })}
          </span>
        ) : null}
      </div>
      {entries?.length ? (
        <>
          <div className="backpack-grid">
            {entries.map(({ name, count }) => {
              const { label, icon } = describeItem(name, locale);
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={name === selected}
                  aria-controls={detail}
                  className="backpack-item"
                  onClick={() => setSelected(name === selected ? undefined : name)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setSelected(undefined);
                  }}
                >
                  <ItemIcon kind={icon} />
                  <span>{label}</span>
                  <strong>×{count}</strong>
                </button>
              );
            })}
          </div>
          <div id={detail} aria-live="polite" aria-atomic="true">
            {item && active ? (
              <div className="backpack-detail" ref={detailElement}>
                <ItemIcon kind={item.icon} />
                <div>
                  <h3>
                    {item.label}
                    <span>{translate(locale, "backpack.quantity", { count: active.count })}</span>
                  </h3>
                  <p>{item.description}</p>
                </div>
              </div>
            ) : (
              <p className="backpack-help">{translate(locale, "backpack.hint")}</p>
            )}
          </div>
        </>
      ) : (
        <p className="backpack-help">
          {translate(
            locale,
            !connected ? "backpack.offline" : entries ? "backpack.empty" : "backpack.waiting",
          )}
        </p>
      )}
    </section>
  );
}
