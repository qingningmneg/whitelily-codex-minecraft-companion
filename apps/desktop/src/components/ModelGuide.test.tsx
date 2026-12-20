import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelCatalogSnapshot } from "../../../../src/codex/modelCatalog.js";
import type { WhiteLilyDesktopApi } from "../desktopApi.js";
import type { Locale } from "../i18n/messageKeys.js";
import { ModelPage } from "../pages/ModelPage.js";
import { ModelPicker } from "./ModelPicker.js";

const flash = [
  {
    id: "deepseek-chat",
    displayName: "DeepSeek Flash · Chat",
    supportedReasoningEfforts: ["low", "medium", "high"],
  },
  {
    id: "deepseek-reasoner",
    displayName: "DeepSeek Flash · Reasoner",
    supportedReasoningEfforts: ["medium", "high"],
  },
];
const local = [
  { id: "qwen3:8b", displayName: "Qwen3 8B · GGUF", supportedReasoningEfforts: ["low"] },
];

afterEach(cleanup);

describe.each(["onboarding", "settings"])("Model guide in %s", (page) => {
  async function open(
    locale: Locale,
    models: ModelCatalogSnapshot["models"],
    selection: ModelCatalogSnapshot["selection"] = { mode: "automatic" },
  ) {
    const user = userEvent.setup();
    const catalog: ModelCatalogSnapshot = { models, selection, legacyMigrationCompleted: true };
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(async (input) =>
      input.mode === "automatic" ? input : { ...input, available: true },
    );
    const api = { listModels: async () => catalog, selectModel } as unknown as WhiteLilyDesktopApi;
    render(
      page === "onboarding" ? (
        <ModelPicker
          locale={locale}
          catalog={catalog}
          onSelect={selectModel}
          onApplied={vi.fn()}
          onContinue={vi.fn()}
        />
      ) : (
        <ModelPage locale={locale} api={api} />
      ),
    );
    const select = await screen.findByRole("combobox", {
      name: locale === "en" ? "Model" : "模型",
    });
    async function apply(id?: string) {
      if (id) await user.selectOptions(select, id);
      if (page === "settings")
        await user.click(
          screen.getByRole("button", { name: locale === "en" ? "Apply model" : "应用模型" }),
        );
      await waitFor(() => expect(selectModel).toHaveBeenCalled());
      return screen.getByRole("status").textContent;
    }
    return { select, selectModel, apply };
  }

  it.each(["zh-CN", "en"] as const)(
    "explains both Flash modes and keeps the existing wire settings in %s",
    async (locale) => {
      const { select, selectModel, apply } = await open(locale, flash);
      const zh = locale === "zh-CN";
      const chat = zh ? "DeepSeek Flash · Chat（快速对话）" : "DeepSeek Flash · Chat (Quick chat)";
      const reasoner = zh
        ? "DeepSeek Flash · Reasoner（深度思考）"
        : "DeepSeek Flash · Reasoner (Deep thinking)";
      expect(screen.getByRole("option", { name: chat })).toBeTruthy();
      expect(screen.getByRole("option", { name: reasoner })).toBeTruthy();
      expect(screen.getAllByRole("combobox")).toHaveLength(1);
      const guide = document.getElementById(select.getAttribute("aria-describedby") ?? "");
      expect(guide?.textContent).toMatch(
        zh
          ? /DeepSeek Flash.*云端模型.*自动.*Chat/u
          : /DeepSeek Flash.*cloud model.*Automatic.*Chat/u,
      );
      expect(guide?.textContent).toMatch(
        zh ? /关闭深度思考.*闲聊.*简单指令/u : /thinking off.*chat.*simple instructions/iu,
      );
      expect(guide?.textContent).toMatch(
        zh
          ? /开启深度思考.*多步任务.*更慢.*额度/u
          : /thinking on.*multi-step tasks.*slower.*credits/iu,
      );
      expect(selectModel).not.toHaveBeenCalled();
      for (const [id, label, effort] of [
        ["deepseek-reasoner", reasoner, "medium"],
        ["deepseek-chat", chat, "low"],
      ] as const) {
        const status = await apply(id);
        expect(status).toContain(label);
        expect(status).not.toMatch(/low|medium|high/u);
        expect(selectModel).toHaveBeenLastCalledWith({
          mode: "explicit",
          modelId: id,
          reasoningEffort: effort,
        });
        expect(screen.getAllByRole("combobox")).toHaveLength(1);
        expect(guide?.isConnected).toBe(true);
      }
      await apply("automatic");
      expect(selectModel).toHaveBeenLastCalledWith({ mode: "automatic" });
      expect(guide?.isConnected).toBe(true);
    },
  );

  it("keeps a saved high effort when reopening Reasoner without offering a redundant switch", async () => {
    const saved = {
      mode: "explicit",
      modelId: "deepseek-reasoner",
      reasoningEffort: "high",
    } as const;
    const { select, selectModel, apply } = await open("en", flash, { ...saved, available: true });
    expect((select as HTMLSelectElement).value).toBe(saved.modelId);
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(selectModel).not.toHaveBeenCalled();
    if (page === "settings") {
      await apply();
      expect(selectModel).toHaveBeenCalledWith(saved);
    }
    expect(screen.getByRole("status").textContent).not.toContain("high");
  });

  it.each(["zh-CN", "en"] as const)(
    "explains on-device inference with no false effort choice in %s",
    async (locale) => {
      const { select, selectModel, apply } = await open(locale, local);
      const guide = document.getElementById(select.getAttribute("aria-describedby") ?? "");
      expect(guide?.textContent).toMatch(
        locale === "zh-CN" ? /Qwen3 8B.*本机.*云端/u : /Qwen3 8B.*computer.*cloud/u,
      );
      expect(screen.queryByText(/DeepSeek/u)).toBeNull();
      const status = await apply("qwen3:8b");
      expect(status).toContain("Qwen3 8B");
      expect(status).not.toContain("low");
      expect(selectModel).toHaveBeenCalledWith({
        mode: "explicit",
        modelId: "qwen3:8b",
        reasoningEffort: "low",
      });
      expect(screen.getAllByRole("combobox")).toHaveLength(1);
    },
  );
});
