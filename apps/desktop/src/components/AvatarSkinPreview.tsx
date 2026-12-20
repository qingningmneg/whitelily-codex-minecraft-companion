import { useEffect, useRef, useState } from "react";
import { IdleAnimation, SkinViewer } from "skinview3d";
import type { AvatarAppearanceListItem } from "../../../../src/avatar/avatarModelSchemas.js";

/** The card frame is 220x320; these minimums only keep the first frame from being invalid. */
const FALLBACK_PREVIEW_PIXELS = 128;
const PREVIEW_BACKGROUND = "#f8f6fc";

export interface AvatarSkinPreviewProps {
  readonly skinDataUrl: string;
  readonly armModel: AvatarAppearanceListItem["armModel"];
}

/**
 * Interactive block-model preview for a single, already verified skin texture.
 *
 * The still portrait underneath stays mounted, so an unavailable WebGL context,
 * a rejected texture, or a lost context leaves the card intact instead of blank.
 */
export function AvatarSkinPreview({ skinDataUrl, armModel }: AvatarSkinPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return undefined;
    setReady(false);

    const model = armModel === "slim" ? "slim" : "default";
    let viewer: SkinViewer;
    try {
      viewer = new SkinViewer({
        canvas,
        width: previewPixels(canvas.clientWidth),
        height: previewPixels(canvas.clientHeight),
        background: PREVIEW_BACKGROUND,
        preserveDrawingBuffer: true,
        ...(prefersReducedMotion() ? {} : { animation: new IdleAnimation() }),
      });
    } catch {
      return undefined;
    }

    viewer.controls.enableRotate = true;
    viewer.controls.enableZoom = true;
    viewer.controls.enablePan = false;

    let released = false;
    const onContextLost = (): void => setReady(false);
    canvas.addEventListener("webglcontextlost", onContextLost);

    const resize = (): void => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (width < 1 || height < 1) return;
      viewer.setSize(width, height);
    };
    resize();
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(resize);
    resizeObserver?.observe(canvas);

    const visibilityObserver =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            viewer.renderPaused = !entries.some((entry) => entry.isIntersecting);
          });
    visibilityObserver?.observe(canvas);

    void (async () => {
      try {
        await viewer.loadSkin(skinDataUrl, { model });
        if (!released && !viewer.disposed) setReady(true);
      } catch {
        // Fall back to the still portrait; the card must never go blank.
      }
    })();

    return () => {
      released = true;
      canvas.removeEventListener("webglcontextlost", onContextLost);
      resizeObserver?.disconnect();
      visibilityObserver?.disconnect();
      viewer.dispose();
    };
  }, [skinDataUrl, armModel]);

  return (
    <canvas
      ref={canvasRef}
      className="avatar-skin-preview"
      data-ready={ready}
      data-testid="avatar-skin-preview"
      aria-hidden="true"
    />
  );
}

function previewPixels(measured: number): number {
  return measured > 0 ? measured : FALLBACK_PREVIEW_PIXELS;
}

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}
