import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AvatarAppearanceListItem,
  AvatarModelCatalogSnapshot,
} from "../../../../src/avatar/avatarModelSchemas.js";
import type { WhiteLilyAvatarApi } from "../desktopApi.js";
import { AvatarModelPage } from "./AvatarModelPage.js";

beforeAll(installDesktopStyles);
afterAll(removeDesktopStyles);
const originalScrollIntoView = Element.prototype.scrollIntoView;
afterEach(() => {
  cleanup();
  if (originalScrollIntoView) {
    Element.prototype.scrollIntoView = originalScrollIntoView;
  } else {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  }
});

describe("AvatarModelPage", () => {
  it("explains how to reload a failed skin catalog", async () => {
    const api = avatarApi(catalogWithTenImports(), {
      listAvatarModels: vi.fn().mockRejectedValueOnce(Error("private")),
    });
    render(<AvatarModelPage api={api} locale="zh-CN" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /重新打开.*模型与外观.*刷新列表/,
    );
  });

  it("keeps ten appearances in one horizontally scrollable row", async () => {
    const api = avatarApi(catalogWithNineImports());
    render(
      <div className="app-shell" data-testid="app-shell">
        <AvatarModelPage api={api} locale="zh-CN" />
      </div>,
    );

    const track = await screen.findByTestId("avatar-model-track");
    const viewport = screen.getByTestId("avatar-model-track-viewport");
    const page = screen.getByRole("main");
    const shell = screen.getByTestId("app-shell");
    const cards = screen.getAllByRole("button").filter((button) => button.dataset.avatarModelId);
    expect(track.children).toHaveLength(10);
    expect(getComputedStyle(document.documentElement).minWidth).toBe("320px");
    expect(getComputedStyle(document.body).minWidth).toBe("320px");
    expect(getComputedStyle(shell).overflow).toBe("hidden");
    expect(getComputedStyle(page).minWidth).toBe("0px");
    expect(getComputedStyle(page).overflow).toBe("hidden");
    expect(viewport.className).toContain("avatar-model-track-viewport");
    expect(track.className).toContain("avatar-model-track");
    expect(getComputedStyle(viewport).overflowX).toBe("auto");
    expect(getComputedStyle(track).flexWrap).toBe("nowrap");
    expect(getComputedStyle(track).width).toBe("max-content");
    expect(getComputedStyle(track).height).toBe("430px");
    expect(getComputedStyle(cards[0]!).flexBasis).toBe("220px");
    expect(getComputedStyle(cards[1]!).flexBasis).toBe("220px");
    expect(getComputedStyle(screen.getByAltText("WhiteLily")).height).toBe("100%");
  });

  it("loads and subscribes once, but a locale-only rerender preserves pending state", async () => {
    const switching = deferred<AvatarModelCatalogSnapshot>();
    const api = avatarApi(catalogWithTenImports(), { switchAvatarModel: () => switching.promise });
    const user = userEvent.setup();
    const { rerender } = render(<AvatarModelPage api={api} locale="zh-CN" />);

    await user.click(await screen.findByRole("button", { name: "Imported 1" }));
    expect(screen.getByRole("status").textContent).toBe("正在切换…");
    rerender(<AvatarModelPage api={api} locale="en" />);

    expect(api.listAvatarModels).toHaveBeenCalledOnce();
    expect(api.subscribeAvatarModels).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("Switching…");
  });

  it("silently leaves the catalog alone when import is cancelled", async () => {
    const importAvatarModel = vi.fn(async () => ({ status: "cancelled" as const }));
    const api = avatarApi(catalogWithTenImports(), {
      importAvatarModel,
    });
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    await user.click(await screen.findByRole("button", { name: "Import skin" }));

    expect(importAvatarModel).toHaveBeenCalledWith();
    expect(screen.getByTestId("avatar-model-track").children).toHaveLength(11);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps an existing error, catalog, and pending card unchanged when import is cancelled", async () => {
    let publish!: (snapshot: AvatarModelCatalogSnapshot) => void;
    const api = avatarApi(catalogWithTenImports(), {
      importAvatarModel: vi.fn(async () => ({ status: "cancelled" as const })),
      switchAvatarModel: vi.fn(async () => {
        throw Object.assign(new Error("switch failed"), { code: "AVATAR_SWITCH_FAILED" });
      }),
      subscribeAvatarModels: (listener) => {
        publish = listener;
        return () => undefined;
      },
    });
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    await user.click(await screen.findByRole("button", { name: "Imported 1" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not confirm the skin change. Check which skin is marked “In use” before choosing another.",
    );
    act(() =>
      publish({
        revision: 2,
        models: catalogWithTenImports(),
        activeModelId: "builtin:whitelily",
        pendingModelId: "user:00000000-0000-4000-8000-000000000001",
      }),
    );
    const originalTrack = screen.getByTestId("avatar-model-track");

    await user.click(screen.getByRole("button", { name: "Import skin" }));

    expect(screen.getByRole("alert").textContent).toBe(
      "Could not confirm the skin change. Check which skin is marked “In use” before choosing another.",
    );
    expect(screen.getByTestId("avatar-model-track")).toBe(originalTrack);
    expect(screen.getByRole("status").textContent).toBe("Switching…");
  });

  it.each([
    ["AVATAR_FORMAT_UNSUPPORTED", "This skin format is not supported."],
    ["AVATAR_SKIN_INVALID", "The skin is not a 64×64 RGBA PNG."],
    ["AVATAR_PORTRAIT_INVALID", "The portrait file is invalid."],
    [
      "AVATAR_IMPORT_FAILED",
      "Could not import the skin. Check that you can open the file, then select it again under “Import skin”.",
    ],
  ])("shows the localized stable error for %s", async (code, message) => {
    const api = avatarApi(catalogWithTenImports(), {
      importAvatarModel: vi.fn(async () => {
        throw Object.assign(new Error("transport message"), { code });
      }),
    });
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    await user.click(await screen.findByRole("button", { name: "Import skin" }));

    expect((await screen.findByRole("alert")).textContent).toBe(message);
  });

  it("keeps the sole confirmed selection when a switch fails", async () => {
    const api = avatarApi(catalogWithTenImports(), {
      switchAvatarModel: async () => {
        const error = Object.assign(new Error("switch failed"), { code: "AVATAR_SWITCH_FAILED" });
        throw error;
      },
    });
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    await user.click(await screen.findByRole("button", { name: "Imported 1" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not confirm the skin change. Check which skin is marked “In use” before choosing another.",
    );
    expect(screen.getAllByText("In use")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "WhiteLily" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("does not switch the already active card", async () => {
    const api = avatarApi(catalogWithTenImports());
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    await user.click(await screen.findByRole("button", { name: "WhiteLily" }));

    expect(api.switchAvatarModel).not.toHaveBeenCalled();
  });

  it("keeps a visible scrollbar and keyboard access to the last card", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const api = avatarApi(catalogWithTenImports());
    const user = userEvent.setup();
    render(<AvatarModelPage api={api} locale="en" />);

    const viewport = await screen.findByTestId("avatar-model-track-viewport");
    expect(getComputedStyle(viewport).overflowX).toBe("auto");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Import skin" }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "WhiteLily" }));
    await user.keyboard("{End}");
    const lastCard = screen.getByRole("button", { name: "Imported 10" });
    expect(document.activeElement).toBe(lastCard);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "WhiteLily" }));
  });

  it("unsubscribes when the page unmounts", async () => {
    const unsubscribe = vi.fn();
    const api = avatarApi(catalogWithTenImports(), {
      subscribeAvatarModels: () => unsubscribe,
    });
    const view = render(<AvatarModelPage api={api} locale="en" />);

    await screen.findByTestId("avatar-model-track");
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps the sidebar collapsed by the 360px media rule", () => {
    const stylesheet = [...document.styleSheets].find(
      (candidate) =>
        candidate.ownerNode instanceof HTMLElement &&
        candidate.ownerNode.id === "desktop-styles-under-test",
    );
    const compactRule = [...(stylesheet?.cssRules ?? [])].find(
      (rule) => rule instanceof CSSMediaRule && rule.conditionText === "(max-width: 940px)",
    ) as CSSMediaRule | undefined;
    const sidebarRule = [...(compactRule?.cssRules ?? [])].find(
      (rule) => rule instanceof CSSStyleRule && rule.selectorText === ".sidebar",
    ) as CSSStyleRule | undefined;
    const narrowRule = [...(stylesheet?.cssRules ?? [])].find(
      (rule) => rule instanceof CSSMediaRule && rule.conditionText === "(max-width: 680px)",
    ) as CSSMediaRule | undefined;
    const hiddenNavigationRule = [...(narrowRule?.cssRules ?? [])].find(
      (rule) =>
        rule instanceof CSSStyleRule && rule.selectorText === ".nav-list li:not(:first-child)",
    ) as CSSStyleRule | undefined;

    expect(compactRule).toBeTruthy();
    expect(sidebarRule?.style.paddingInline).toBe("0.7rem");
    expect(narrowRule).toBeTruthy();
    expect(hiddenNavigationRule?.style.display).toBe("none");
  });
});

function avatarApi(
  models: readonly AvatarAppearanceListItem[],
  overrides: Partial<WhiteLilyAvatarApi> = {},
): WhiteLilyAvatarApi {
  const snapshot: AvatarModelCatalogSnapshot = {
    revision: 1,
    models,
    activeModelId: "builtin:whitelily",
  };
  return {
    listAvatarModels: vi.fn(async () => snapshot),
    importAvatarModel: vi.fn(async () => ({ status: "cancelled" as const })),
    switchAvatarModel: vi.fn(async () => snapshot),
    subscribeAvatarModels: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

function catalogWithTenImports(): readonly AvatarAppearanceListItem[] {
  return [
    avatar("builtin:whitelily", "WhiteLily", "builtin", "slim"),
    ...Array.from({ length: 10 }, (_, index) =>
      avatar(
        `user:00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        `Imported ${index + 1}`,
        "imported",
        "wide",
      ),
    ),
  ];
}

function catalogWithNineImports(): readonly AvatarAppearanceListItem[] {
  return catalogWithTenImports().slice(0, 10);
}

function avatar(
  id: string,
  displayName: string,
  origin: AvatarAppearanceListItem["origin"],
  armModel: AvatarAppearanceListItem["armModel"],
): AvatarAppearanceListItem {
  return {
    id,
    displayName,
    origin,
    worldRenderer: "minecraft-skin",
    armModel,
    previewDataUrl: "data:image/png;base64,AA==",
    ...(origin === "builtin" ? { portraitDataUrl: "data:image/png;base64,BB==" } : {}),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function installDesktopStyles(): void {
  const style = document.createElement("style");
  style.id = "desktop-styles-under-test";
  style.textContent = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
  document.head.append(style);
}

function removeDesktopStyles(): void {
  document.getElementById("desktop-styles-under-test")?.remove();
}
