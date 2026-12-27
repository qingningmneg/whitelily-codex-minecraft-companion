import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const viewerMock = vi.hoisted(() => ({
  constructed: 0,
  throwOnConstruct: false,
  loadSkin: vi.fn(async (_source: string) => {}),
  disposeBloom: vi.fn(),
}));

vi.mock("./bloomViewer.js", () => ({
  mountBloomViewer: (_canvas: HTMLCanvasElement, ready: () => void) => {
    if (viewerMock.throwOnConstruct) throw new Error("Error creating WebGL context");
    viewerMock.constructed += 1;
    ready();
    return viewerMock.disposeBloom;
  },
}));

vi.mock("skinview3d", () => {
  class IdleAnimation {}
  class SkinViewer {
    readonly controls = { enableRotate: false, enableZoom: false, enablePan: true };
    disposed = false;
    renderPaused = false;
    constructor() {
      if (viewerMock.throwOnConstruct) throw new Error("Error creating WebGL context");
      viewerMock.constructed += 1;
    }
    loadSkin = viewerMock.loadSkin;
    setSize(): void {}
    dispose(): void {
      this.disposed = true;
    }
  }
  return { IdleAnimation, SkinViewer };
});

import type { AvatarAppearanceListItem } from "../../../../src/avatar/avatarModelSchemas.js";
import { AvatarModelCard } from "./AvatarModelCard.js";

const hdModel: AvatarAppearanceListItem = {
  id: "builtin:whitelily",
  displayName: "WhiteLily",
  origin: "builtin",
  worldRenderer: "minecraft-skin",
  armModel: "slim",
  previewDataUrl: "data:image/png;base64,AA==",
  portraitDataUrl: "data:image/png;base64,BB==",
};

describe("AvatarModelCard", () => {
  beforeAll(installDesktopStyles);
  afterAll(removeDesktopStyles);
  beforeEach(() => {
    viewerMock.constructed = 0;
    viewerMock.throwOnConstruct = false;
    viewerMock.loadSkin.mockClear();
    viewerMock.disposeBloom.mockClear();
  });
  afterEach(() => cleanup());

  it("starts on the portrait and switches views without selecting a skin", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(
      <AvatarModelCard locale="zh-CN" model={hdModel} active pending={false} onSelect={onSelect} />,
    );

    expect(screen.getByRole("button", { name: "立绘", pressed: true })).toBeTruthy();
    expect(screen.queryByTestId("avatar-skin-preview")).toBeNull();
    const toggle = screen.getByRole("button", { name: "3D 预览", pressed: false });
    expect(toggle.parentElement?.closest("button")).toBeNull();
    await user.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId("avatar-skin-preview").getAttribute("data-ready")).toBe("true"),
    );
    const canvas = screen.getByTestId("avatar-skin-preview");
    expect(canvas.dataset.model).toBe("bloom");
    expect(viewerMock.loadSkin).not.toHaveBeenCalled();
    expect(screen.getByText(/拖动旋转/)).toBeTruthy();
    fireEvent.click(canvas);

    rerender(
      <AvatarModelCard locale="en" model={hdModel} active pending={false} onSelect={onSelect} />,
    );
    expect(screen.getByRole("button", { name: "3D preview", pressed: true })).toBeTruthy();
    expect(screen.getByText(/Drag to rotate/)).toBeTruthy();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Portrait" }));
    await user.keyboard("{Enter}");
    expect(screen.queryByTestId("avatar-skin-preview")).toBeNull();
    expect(screen.getByRole("button", { name: "Portrait", pressed: true })).toBeTruthy();
    expect(screen.getByAltText("WhiteLily").getAttribute("src")).toBe(hdModel.portraitDataUrl);
    expect(onSelect).not.toHaveBeenCalled();
    expect(viewerMock.disposeBloom).toHaveBeenCalledTimes(1);
  });

  it("retains the active imported model's preview and never substitutes the built-in skin", async () => {
    const imported: AvatarAppearanceListItem = {
      ...hdModel,
      id: "user:00000000-0000-4000-8000-000000000001",
      origin: "imported",
    };
    render(
      <AvatarModelCard locale="en" model={imported} active pending={false} onSelect={vi.fn()} />,
    );

    await waitFor(() =>
      expect(viewerMock.loadSkin.mock.calls[0]?.[0]).toBe(imported.previewDataUrl),
    );
    expect(screen.queryByRole("button", { name: "Portrait" })).toBeNull();
  });

  it("keeps the 3D preview when the built-in portrait is absent", async () => {
    const { portraitDataUrl: _portrait, ...model } = hdModel;
    render(<AvatarModelCard locale="en" model={model} active pending={false} onSelect={vi.fn()} />);

    expect(await screen.findByTestId("avatar-skin-preview")).toBeTruthy();
    expect(screen.getByAltText("WhiteLily").getAttribute("src")).toBe(model.previewDataUrl);
    expect(screen.queryByRole("button", { name: "Portrait" })).toBeNull();
  });

  it("returns to the portrait and releases the viewer after a lost WebGL context", async () => {
    render(
      <AvatarModelCard locale="en" model={hdModel} active pending={false} onSelect={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "3D preview" }));
    const canvas = await screen.findByTestId("avatar-skin-preview");
    fireEvent(canvas, new Event("webglcontextlost"));
    expect(screen.getByRole("button", { name: "Portrait", pressed: true })).toBeTruthy();
    expect(screen.queryByTestId("avatar-skin-preview")).toBeNull();
    expect(viewerMock.disposeBloom).toHaveBeenCalledTimes(1);
  });

  it("keeps the still portrait when the interactive preview cannot start", async () => {
    viewerMock.throwOnConstruct = true;

    render(
      <AvatarModelCard locale="en" model={hdModel} active pending={false} onSelect={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "3D preview" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Portrait", pressed: true })).toBeTruthy(),
    );
    expect(screen.getByRole("status").textContent).toMatch(/3D preview unavailable/);
    expect(screen.getByAltText("WhiteLily").getAttribute("src")).toBe(hdModel.portraitDataUrl);
  });

  it("does not mount a viewer for an appearance that is only being browsed", () => {
    render(
      <AvatarModelCard
        locale="en"
        model={hdModel}
        active={false}
        pending={false}
        onSelect={vi.fn()}
      />,
    );

    expect(viewerMock.constructed).toBe(0);
    expect(screen.queryByTestId("avatar-skin-preview")).toBeNull();
    expect(screen.queryByRole("button", { name: "3D preview" })).toBeNull();
  });

  it("keeps the built-in portrait fully contained without changing its aspect ratio", () => {
    render(
      <AvatarModelCard locale="zh-CN" model={hdModel} active pending={false} onSelect={vi.fn()} />,
    );

    const image = screen.getByAltText("WhiteLily");
    expect(getComputedStyle(image).objectFit).toBe("contain");
    expect(image.getAttribute("src")).toBe(hdModel.portraitDataUrl);
    expect(screen.getByText("正在使用")).toBeTruthy();
  });

  it("shows a stable fallback when a portrait cannot load", () => {
    render(
      <AvatarModelCard
        locale="en"
        model={hdModel}
        active={false}
        pending={false}
        onSelect={vi.fn()}
      />,
    );

    fireEvent.error(screen.getByRole("img"));

    expect(screen.getByTestId("avatar-preview-fallback")).toBeTruthy();
  });

  it("keeps the confirmed active model labelled while another card is pending", () => {
    render(
      <AvatarModelCard
        locale="en"
        model={{ ...hdModel, displayName: "WhiteLily HD" }}
        active
        pending={false}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText("In use")).toBeTruthy();
  });
});

function installDesktopStyles(): void {
  const style = document.createElement("style");
  style.id = "desktop-styles-under-test";
  style.textContent = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
  document.head.append(style);
}

function removeDesktopStyles(): void {
  document.getElementById("desktop-styles-under-test")?.remove();
}
