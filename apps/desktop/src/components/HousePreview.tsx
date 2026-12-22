import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WhiteLilyDesktopApi } from "../desktopApi";
import type { HousePreview } from "../housePreview";
import type { Locale } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";
import { createHouseScene, homeView, type HouseView } from "./houseScene";
import { material, materialName } from "./houseMaterials";
import "./housePreview.css";

type PreviewProps = { plan: HousePreview; locale: Locale };
const statusLabel = (locale: Locale, plan: HousePreview, expired: boolean) =>
  expired
    ? translate(locale, "house.expired")
    : plan.status === "preview" && plan.siteReady === false
      ? translate(locale, "house.designOnly")
      : translate(locale, `house.${plan.status}`);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function zoomBy(v: HouseView, factor: number, x = 0, y = 0) {
  const zoom = clamp(v.zoom * factor, 0.6, 4);
  const scale = zoom / v.zoom;
  return { ...v, zoom, panX: x - (x - v.panX) * scale, panY: y - (y - v.panY) * scale };
}

function HouseStage({ plan, locale, onRenderError }: PreviewProps & { onRenderError: () => void }) {
  const [layer, setLayer] = useState(plan.height);
  const [view, setView] = useState(homeView);
  const drag = useRef<{ id: number; x: number; y: number; pan: boolean; start: HouseView } | null>(
    null,
  );
  const ref = useRef<HTMLCanvasElement>(null);
  const { blocks, width, depth } = plan;
  const scene = useMemo(() => createHouseScene({ blocks, width, depth }), [blocks, width, depth]);
  const label =
    layer === plan.height
      ? translate(locale, "house.all", { height: plan.height })
      : translate(locale, "house.slice", { level: layer });
  const draw = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    draw.current = () => {
      if (!ref.current) return;
      try {
        scene(ref.current, layer, view);
      } catch {
        onRenderError();
      }
    };
    const frame = requestAnimationFrame(draw.current);
    return () => cancelAnimationFrame(frame);
  }, [scene, layer, view, onRenderError]);
  useEffect(() => {
    const canvas = ref.current!;
    const resize = new ResizeObserver(() => draw.current());
    resize.observe(canvas);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    const canvas = ref.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      setView((v) =>
        zoomBy(
          v,
          Math.exp(-clamp(e.deltaY, -160, 160) * 0.0015),
          e.clientX - r.left - r.width / 2,
          e.clientY - r.top - r.height / 2,
        ),
      );
    };
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => canvas.removeEventListener("wheel", wheel);
  }, []);
  function reset() {
    setView(homeView);
    setLayer(plan.height);
  }
  return (
    <section className="house-stage">
      <div className="house-world">
        <canvas
          ref={ref}
          tabIndex={0}
          aria-label={translate(locale, "house.stage")}
          onContextMenu={(e) => e.preventDefault()}
          onDoubleClick={reset}
          onPointerDown={(e) => {
            if (!e.isPrimary) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              pan: e.button === 2 || e.shiftKey,
              start: view,
            };
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || d.id !== e.pointerId) return;
            const dx = e.clientX - d.x,
              dy = e.clientY - d.y;
            const v = d.start;
            setView(
              d.pan
                ? { ...v, panX: v.panX + dx, panY: v.panY + dy }
                : {
                    ...v,
                    yaw: v.yaw - dx * 0.009,
                    pitch: clamp(v.pitch + dy * 0.007, 0, Math.PI / 2),
                  },
            );
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            switch (e.key) {
              case "ArrowLeft":
              case "ArrowRight":
                setView((v) => ({
                  ...v,
                  yaw: v.yaw + ((e.key === "ArrowLeft" ? 1 : -1) * Math.PI) / 12,
                }));
                break;
              case "ArrowUp":
              case "ArrowDown":
                setView((v) => ({
                  ...v,
                  pitch: clamp(v.pitch + (e.key === "ArrowUp" ? 0.12 : -0.12), 0, Math.PI / 2),
                }));
                break;
              case "+":
              case "=":
                setView((v) => zoomBy(v, 1.2));
                break;
              case "-":
                setView((v) => zoomBy(v, 1 / 1.2));
                break;
              case "0":
                reset();
                break;
              default:
                return;
            }
            e.preventDefault();
          }}
        />
        <div className="house-camera">
          <div>
            <button type="button" onClick={() => setView({ ...homeView, yaw: 0, pitch: 0 })}>
              {translate(locale, "house.front")}
            </button>
            <button
              type="button"
              onClick={() => setView({ ...homeView, yaw: 0, pitch: Math.PI / 2 })}
            >
              {translate(locale, "house.top")}
            </button>
            <button type="button" onClick={reset}>
              {translate(locale, "house.reset")}
            </button>
          </div>
          <div>
            <button
              type="button"
              aria-label={translate(locale, "house.zoomOut")}
              onClick={() => setView((v) => zoomBy(v, 1 / 1.2))}
            >
              −
            </button>
            <span>{Math.round(view.zoom * 100)}%</span>
            <button
              type="button"
              aria-label={translate(locale, "house.zoomIn")}
              onClick={() => setView((v) => zoomBy(v, 1.2))}
            >
              ＋
            </button>
          </div>
        </div>
        <small>{translate(locale, "house.hint")}</small>
      </div>
      <label className="house-layer">
        <span>{translate(locale, "house.layers")}</span>
        <input
          type="range"
          min={1}
          max={plan.height}
          step={1}
          value={layer}
          aria-label={translate(locale, "house.layers")}
          aria-valuetext={label}
          onChange={(e) => setLayer(e.currentTarget.valueAsNumber)}
        />
        <b>{label}</b>
      </label>
    </section>
  );
}

function HouseDetails({
  plan,
  locale,
  readable,
  expired,
}: PreviewProps & { readable: boolean; expired: boolean }) {
  const items = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { block } of plan.blocks) counts.set(block, (counts.get(block) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [plan.blocks]);
  return (
    <section className="house-details">
      <dl>
        {(["width", "depth", "height"] as const).map((k) => (
          <div key={k}>
            <dt>{translate(locale, `house.${k}`)}</dt>
            <dd>{plan[k]}</dd>
          </div>
        ))}
      </dl>
      {expired ? (
        <p className="house-note">{translate(locale, "house.expiredHelp")}</p>
      ) : (
        plan.note && <p className="house-note">{plan.note}</p>
      )}
      {plan.status !== "preview" && (
        <div className="house-progress">
          {translate(locale, "house.progress", { done: plan.built, total: plan.blocks.length })}
          <progress value={plan.built} max={plan.blocks.length} />
        </div>
      )}
      <div className="house-list">
        <h3>
          {translate(locale, "house.materials")}
          <span>{translate(locale, "house.total", { count: plan.blocks.length })}</span>
        </h3>
        <ul>
          {items.map(([block, count]) => (
            <li key={block}>
              <i style={{ backgroundColor: material(block)[1] }} aria-hidden="true" />
              <span>{materialName(block, locale === "zh-CN")}</span>
              <b>{count}</b>
            </li>
          ))}
        </ul>
        {plan.references.length > 0 && (
          <section className="house-sources">
            <h3>{translate(locale, "house.references")}</h3>
            {plan.references.map(({ title, url }, i) => (
              <p key={i}>
                {title}
                <small>{new URL(url).hostname}</small>
              </p>
            ))}
          </section>
        )}
      </div>
      {readable && !expired && plan.status === "preview" && (
        <div className="house-confirm">
          <h3>{translate(locale, "house.chat")}</h3>
          <p>{translate(locale, plan.siteReady === false ? "house.relocate" : "house.confirm")}</p>
          <p>{translate(locale, "house.modify")}</p>
        </div>
      )}
      {readable && !expired && plan.status === "paused" && (
        <div className="house-confirm">
          <h3>{translate(locale, "house.chat")}</h3>
          <p>{translate(locale, "house.resume")}</p>
        </div>
      )}
    </section>
  );
}

function HouseDialog({
  plan,
  locale,
  expired,
  onClose,
}: PreviewProps & { expired: boolean; onClose: () => void }) {
  const id = useId();
  const [failedRevision, setFailedRevision] = useState<number>();
  const readable = failedRevision !== plan.revision;
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog
      className="house-dialog"
      ref={ref}
      lang={locale}
      aria-labelledby={id}
      onCancel={onClose}
    >
      <header>
        <div>
          <small>
            {translate(locale, "house.entry")} ·{" "}
            {translate(locale, "house.revision", { rev: plan.revision })}
          </small>
          <h2 id={id} aria-live="polite">
            {plan.title}
          </h2>
        </div>
        <span role="status">{statusLabel(locale, plan, expired)}</span>
        <button type="button" aria-label={translate(locale, "house.close")} onClick={onClose}>
          ×
        </button>
      </header>
      <div className="house-body">
        {readable ? (
          <HouseStage
            key={plan.revision + "-" + plan.height}
            plan={plan}
            locale={locale}
            onRenderError={() => setFailedRevision(plan.revision)}
          />
        ) : (
          <section className="house-draw-error" role="alert">
            {!expired && translate(locale, "house.renderFailed")}
            <button type="button" onClick={() => setFailedRevision(undefined)}>
              {translate(locale, "house.redraw")}
            </button>
          </section>
        )}
        <HouseDetails plan={plan} locale={locale} readable={readable} expired={expired} />
      </div>
    </dialog>,
    document.body,
  );
}

type EntryProps = { api: Pick<WhiteLilyDesktopApi, "readHousePreview">; locale: Locale };

export function HousePreviewEntry({ api, locale }: EntryProps) {
  const [plan, setPlan] = useState<HousePreview | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(Date.now);
  const deadline =
    plan?.status === "preview" || plan?.status === "paused" ? plan.expiresAt : undefined;
  const expired = deadline !== undefined && now >= deadline;
  useEffect(() => {
    if (deadline === undefined || expired) return;
    const wait = Math.min(2_147_483_647, Math.max(0, deadline - Date.now()));
    const timer = window.setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [deadline, expired, now]);
  useEffect(() => {
    if (!api.readHousePreview) return;
    const read = api.readHousePreview;
    let disposed = false,
      busy = false;
    let timer: number;
    const poll = async () => {
      if (disposed || busy) return;
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      busy = true;
      try {
        const next = await read();
        if (disposed) return;
        if (next?.expiresAt !== undefined && next.expiresAt <= Date.now()) setNow(next.expiresAt);
        setError(false);
        if (!next) setOpen(false);
        setPlan((prev) => {
          if (!prev || !next || prev.revision !== next.revision) return next;
          // Progress updates should not rebuild geometry or reset the camera.
          if (
            prev.blocks.length !== next.blocks.length ||
            prev.blocks.some((a, i) => {
              const b = next.blocks[i]!;
              return a.x !== b.x || a.y !== b.y || a.z !== b.z || a.block !== b.block;
            })
          )
            return next;
          if (
            prev.status === next.status &&
            prev.siteReady === next.siteReady &&
            prev.expiresAt === next.expiresAt &&
            prev.built === next.built &&
            prev.title === next.title &&
            prev.note === next.note &&
            prev.width === next.width &&
            prev.height === next.height &&
            prev.depth === next.depth &&
            JSON.stringify(prev.references) === JSON.stringify(next.references)
          )
            return prev;
          return { ...next, blocks: prev.blocks };
        });
      } catch {
        if (!disposed) {
          setError(true);
          setOpen(false);
          setPlan(null);
        }
      } finally {
        busy = false;
        if (!disposed) timer = window.setTimeout(poll, open ? 1200 : 2500);
      }
    };
    void poll();
    document.addEventListener("visibilitychange", poll);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [api, open]);
  if (error)
    return (
      <small className="house-read-error" role="alert">
        {translate(locale, "house.failed")}
      </small>
    );
  if (!plan) return null;
  return (
    <>
      <button
        className="house-entry"
        type="button"
        title={translate(locale, "house.open")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
          <path fill="#ede1ff" d="M3 14 13 6l9 6v13l-9 4-10-5Z" />
          <path fill="#b5a0d6" d="m13 16 15-5v12l-15 6Z" />
          <path fill="#fff" d="m1 13 9-10 13 4-10 11Z" />
          <path fill="#d6bdff" d="M10 3 25 6l6 8-17 5Z" />
          <path fill="#76609d" d="m6 18 4 2v7l-4-2Zm12 2 6-2v4l-6 2Z" />
        </svg>
        <span>
          <strong>{translate(locale, "house.entry")}</strong>
          <small aria-live="polite">
            {translate(locale, "house.revision", { rev: plan.revision })} ·{" "}
            {statusLabel(locale, plan, expired)}
          </small>
        </span>
      </button>
      {open && (
        <HouseDialog plan={plan} locale={locale} expired={expired} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
