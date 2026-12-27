import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  instances: [] as Array<{
    readonly options: Record<string, unknown>;
    readonly loads: Array<{ source: unknown; options?: Record<string, unknown> }>;
    readonly controls: { enableRotate: boolean; enableZoom: boolean; enablePan: boolean };
    disposed: boolean;
    renderPaused: boolean;
    sized: Array<[number, number]>;
  }>,
  throwOnConstruct: false,
}));

vi.mock("skinview3d", () => {
  class IdleAnimation {}
  class SkinViewer {
    readonly controls = { enableRotate: false, enableZoom: false, enablePan: true };
    readonly record: (typeof state.instances)[number];
    constructor(options: Record<string, unknown>) {
      if (state.throwOnConstruct) throw new Error("Error creating WebGL context");
      this.record = {
        options,
        loads: [],
        controls: this.controls,
        disposed: false,
        renderPaused: false,
        sized: [],
      };
      state.instances.push(this.record);
    }
    async loadSkin(source: unknown, options?: Record<string, unknown>): Promise<void> {
      this.record.loads.push({ source, options });
    }
    setSize(width: number, height: number): void {
      this.record.sized.push([width, height]);
    }
    dispose(): void {
      this.record.disposed = true;
    }
    get renderPaused(): boolean {
      return this.record.renderPaused;
    }
    set renderPaused(value: boolean) {
      this.record.renderPaused = value;
    }
  }
  return { IdleAnimation, SkinViewer };
});

import { AvatarSkinPreview } from "./AvatarSkinPreview.js";

const SKIN = "data:image/png;base64,iVBORw0KGgo=";

describe("AvatarSkinPreview", () => {
  beforeEach(() => {
    state.instances.length = 0;
    state.throwOnConstruct = false;
    stubMatchMedia(false);
    stubObservers();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the verified skin texture with the slim player model", async () => {
    renderSkin("slim");

    await waitFor(() => expect(state.instances[0]?.loads).toHaveLength(1));
    expect(state.instances[0]?.loads[0]?.source).toBe(SKIN);
    expect(state.instances[0]?.loads[0]?.options?.model).toBe("slim");
  });

  it("renders wide arm models with the default player model", async () => {
    renderSkin("wide");

    await waitFor(() => expect(state.instances[0]?.loads).toHaveLength(1));
    expect(state.instances[0]?.loads[0]?.options?.model).toBe("default");
  });

  it("enables drag rotation and wheel zoom without panning", async () => {
    renderSkin("slim");

    await waitFor(() => expect(state.instances[0]?.loads).toHaveLength(1));
    expect(state.instances[0]?.controls.enableRotate).toBe(true);
    expect(state.instances[0]?.controls.enableZoom).toBe(true);
    expect(state.instances[0]?.controls.enablePan).toBe(false);
  });

  it("plays the idle animation unless the user prefers reduced motion", async () => {
    renderSkin("slim");
    await waitFor(() => expect(state.instances[0]?.loads).toHaveLength(1));
    expect(state.instances[0]?.options.animation).toBeDefined();
    cleanup();

    stubMatchMedia(true);
    renderSkin("slim");
    await waitFor(() => expect(state.instances[1]?.loads).toHaveLength(1));
    expect(state.instances[1]?.options.animation).toBeUndefined();
  });

  it("releases the viewer when the card unmounts", async () => {
    const { unmount } = renderSkin("slim");

    await waitFor(() => expect(state.instances[0]?.loads).toHaveLength(1));
    unmount();

    expect(state.instances[0]?.disposed).toBe(true);
  });

  it("leaves the still portrait in place when WebGL is unavailable", async () => {
    state.throwOnConstruct = true;

    const { container } = renderSkin("slim");

    await waitFor(() => expect(container.querySelector("canvas")).toBeTruthy());
    expect(container.querySelector("canvas")?.getAttribute("data-ready")).toBe("false");
    expect(state.instances).toHaveLength(0);
  });
});

function renderSkin(armModel: "slim" | "wide") {
  return render(<AvatarSkinPreview armModel={armModel} skinDataUrl={SKIN} />);
}

function stubMatchMedia(reducedMotion: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reducedMotion && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })),
  );
}

function stubObservers(): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): unknown[] {
        return [];
      }
    },
  );
}
