import { useEffect, useRef, useState } from "react";
import { mountBloomViewer } from "./bloomViewer.js";

export interface BloomPreviewProps {
  readonly onUnavailable?: () => void;
}

export function BloomPreview({ onUnavailable }: BloomPreviewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const unavailable = () => {
      setReady(false);
      onUnavailable?.();
    };
    element.addEventListener("webglcontextlost", unavailable);
    let dispose: (() => void) | undefined;
    try {
      dispose = mountBloomViewer(element, () => setReady(true), unavailable);
    } catch {
      unavailable();
    }
    return () => {
      element.removeEventListener("webglcontextlost", unavailable);
      dispose?.();
    };
  }, [onUnavailable]);

  return (
    <canvas
      ref={canvas}
      className="avatar-skin-preview"
      data-ready={ready}
      data-model="bloom"
      data-testid="avatar-skin-preview"
      aria-hidden="true"
      onClick={(event) => event.stopPropagation()}
    />
  );
}
