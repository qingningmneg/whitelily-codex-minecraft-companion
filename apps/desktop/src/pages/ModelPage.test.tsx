import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelCatalogSnapshot, ModelSelection } from "../../../../src/codex/modelCatalog.js";
import type { WhiteLilyDesktopApi } from "../desktopApi.js";
import { ModelPage } from "./ModelPage.js";

describe("ModelPage", () => {
  afterEach(cleanup);

  it("retries a failed catalog read without submitting a model switch", async () => {
    const listModels = vi.fn(async () => modelCatalog()).mockRejectedValueOnce(Error("private"));
    const selectModel = vi.fn();
    const api = { listModels, selectModel } as unknown as WhiteLilyDesktopApi;
    const { rerender } = render(<ModelPage api={api} locale="zh-CN" />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/读取模型列表.*重试/);
    rerender(<ModelPage api={api} locale="en" />);
    expect(screen.getByRole("alert").textContent).toMatch(/load the model list.*Try again/);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Model")).toBeTruthy();
    expect(listModels).toHaveBeenCalledTimes(2);
    expect(selectModel).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the missing Qwen files notice without a failed switch or catalog request", async () => {
    const api = {
      readModelProvider: async () => ({
        current: "local",
        next: "local",
        revision: 0,
        localReady: false,
        hasEnvironmentKey: false,
        canRestart: true,
      }),
      listModels: vi.fn().mockRejectedValue(new Error("MODEL_OPERATION_FAILED")),
    } as unknown as WhiteLilyDesktopApi;
    // Flush the provider check and any catalog read it starts before looking for errors.
    await act(async () => {
      render(<ModelPage api={api} locale="zh-CN" />);
    });

    expect(screen.getByText(/缺少本机模型文件/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(api.listModels).not.toHaveBeenCalled();
  });

  it("still offers the Qwen catalog when the local installation is ready", async () => {
    const api = {
      readModelProvider: async () => ({
        current: "local",
        next: "local",
        revision: 0,
        localReady: true,
        hasEnvironmentKey: false,
        canRestart: true,
      }),
      listModels: async () => ({
        models: [{ id: "qwen3:8b", displayName: "Qwen3 8B", supportedReasoningEfforts: ["low"] }],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      }),
    } as unknown as WhiteLilyDesktopApi;
    render(<ModelPage api={api} locale="en" />);
    expect(await screen.findByRole("option", { name: /Qwen3 8B/ })).toBeTruthy();
  });

  it("provides three provider choices and hides old model controls when a switch is pending", async () => {
    const status = {
      current: "deepseek",
      next: "deepseek",
      revision: 2,
      localReady: true,
      hasEnvironmentKey: false,
      canRestart: true,
    } as const;
    const api = {
      listModels: vi.fn(async () => modelCatalog()),
      selectModel: vi.fn(),
      readModelProvider: async () => status,
      readModelProviderKey: async () => ({ configured: true, available: true }),
      setModelProvider: vi.fn(async () => ({ ...status, next: "local", revision: 3 })),
      restartApplication: vi.fn(),
      getAccount: vi.fn(),
    } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    render(<ModelPage api={api} locale="zh-CN" />);
    await screen.findByRole("button", { name: "应用模型" });
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("radio", { name: "ChatGPT" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "本机 Qwen3 8B" }));
    expect(screen.queryByRole("button", { name: "应用模型" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存选择" }));
    expect(api.setModelProvider).toHaveBeenCalledWith({ expectedRevision: 2, provider: "local" });
    expect(screen.getByText("当前使用 DeepSeek")).toBeTruthy();
    expect(screen.getByText("下次启动使用 本机 Qwen3 8B")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重启 WhiteLily" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "DeepSeek" }));
    expect(screen.queryByRole("button", { name: "应用模型" })).toBeNull();
    expect(api.selectModel).not.toHaveBeenCalled();
    expect(api.restartApplication).not.toHaveBeenCalled();
    expect(api.getAccount).not.toHaveBeenCalled();
  });

  it("does not load the old catalog when settings already scheduled a different provider", async () => {
    const api = {
      listModels: vi.fn(async () => modelCatalog()),
      readModelProvider: async () => ({
        current: "local",
        next: "openai",
        revision: 1,
        localReady: true,
        hasEnvironmentKey: false,
        canRestart: true,
      }),
    } as unknown as WhiteLilyDesktopApi;
    render(<ModelPage api={api} locale="en" />);
    expect(await screen.findByRole("button", { name: "Restart WhiteLily" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Apply model" })).toBeNull();
    expect(api.listModels).not.toHaveBeenCalled();
  });

  it("renders only live catalog models and their supported reasoning efforts", async () => {
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(async (selection) =>
      selection.mode === "automatic" ? selection : { ...selection, available: true },
    );
    const api = {
      listModels: vi.fn(async () => ({
        models: [
          {
            id: "live-model-a",
            displayName: "Live Model A",
            supportedReasoningEfforts: ["low", "high"],
          },
          {
            id: "live-model-b",
            displayName: "Live Model B",
            supportedReasoningEfforts: ["medium"],
          },
        ],
        selection: { mode: "automatic" as const },
        legacyMigrationCompleted: true,
      })),
      selectModel,
    } as unknown as WhiteLilyDesktopApi;
    render(<ModelPage api={api} locale="en" />);

    expect(await screen.findByRole("option", { name: "Live Model A" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Live Model B" })).toBeTruthy();
    expect(screen.queryByText(/GPT-4/i)).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText("Model"), "live-model-a");
    expect(screen.getByRole("option", { name: "low" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "high" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "medium" })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Reasoning effort"), "high");
    await userEvent.click(screen.getByRole("button", { name: "Apply model" }));

    expect(selectModel).toHaveBeenCalledWith({
      mode: "explicit",
      modelId: "live-model-a",
      reasoningEffort: "high",
    });
  });

  it("disables duplicate apply while switching and renders backend-confirmed success", async () => {
    let resolveSelection!: (
      selection: Awaited<ReturnType<WhiteLilyDesktopApi["selectModel"]>>,
    ) => void;
    const pendingSelection = new Promise<Awaited<ReturnType<WhiteLilyDesktopApi["selectModel"]>>>(
      (resolve) => {
        resolveSelection = resolve;
      },
    );
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(() => pendingSelection);
    const listModels = vi.fn<WhiteLilyDesktopApi["listModels"]>(async () => ({
      models: [
        {
          id: "live-model-a",
          displayName: "Live Model A",
          supportedReasoningEfforts: ["low", "high"],
        },
        {
          id: "live-model-b",
          displayName: "Live Model B",
          supportedReasoningEfforts: ["medium"],
        },
      ],
      selection: {
        mode: "explicit",
        modelId: "live-model-a",
        reasoningEffort: "low",
        available: true,
      },
      legacyMigrationCompleted: true,
    }));
    const api = { listModels, selectModel } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    render(<ModelPage api={api} locale="zh-CN" />);

    await user.selectOptions(await screen.findByLabelText("模型"), "live-model-b");
    await user.click(screen.getByRole("button", { name: "应用模型" }));

    const pendingButton = screen.getByRole("button", { name: "正在切换…" });
    expect((pendingButton as HTMLButtonElement).disabled).toBe(true);
    await user.click(pendingButton);
    expect(selectModel).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSelection({
        mode: "explicit",
        modelId: "live-model-b",
        reasoningEffort: "medium",
        available: true,
      });
      await pendingSelection;
    });

    expect((await screen.findByRole("status")).textContent).toBe("已切换到 Live Model B · medium");
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it("restores the previous confirmed selection and offers a localized retry after failure", async () => {
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(async () => {
      throw new Error("MODEL_OPERATION_FAILED");
    });
    const api = {
      listModels: vi.fn<WhiteLilyDesktopApi["listModels"]>(async () => ({
        models: [
          {
            id: "live-model-a",
            displayName: "Live Model A",
            supportedReasoningEfforts: ["low"],
          },
          {
            id: "live-model-b",
            displayName: "Live Model B",
            supportedReasoningEfforts: ["medium"],
          },
        ],
        selection: {
          mode: "explicit",
          modelId: "live-model-a",
          reasoningEffort: "low",
          available: true,
        },
        legacyMigrationCompleted: true,
      })),
      selectModel,
    } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    render(<ModelPage api={api} locale="en" />);

    const model = await screen.findByLabelText("Model");
    await user.selectOptions(model, "live-model-b");
    await user.click(screen.getByRole("button", { name: "Apply model" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not confirm the model change. Select “Try again” to resend your last choice or choose another model.",
    );
    await waitFor(() => expect((model as HTMLSelectElement).value).toBe("live-model-a"));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(selectModel).toHaveBeenCalledTimes(2);
    expect(selectModel).toHaveBeenLastCalledWith({
      mode: "explicit",
      modelId: "live-model-b",
      reasoningEffort: "medium",
    });
  });

  it("does not reload the catalog or clear pending state for a locale-only rerender", async () => {
    const selection = deferred<ModelSelection>();
    const listModels = vi.fn<WhiteLilyDesktopApi["listModels"]>(async () => modelCatalog());
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(() => selection.promise);
    const api = { listModels, selectModel } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    const { rerender } = render(<ModelPage api={api} locale="zh-CN" />);

    await user.selectOptions(await screen.findByLabelText("模型"), "live-model-b");
    await user.click(screen.getByRole("button", { name: "应用模型" }));

    rerender(<ModelPage api={api} locale="en" />);

    expect(listModels).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Switching…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("uses the current locale after failure and retries the original request after a delayed reload", async () => {
    const firstSelection = deferred<ModelSelection>();
    const localeReload = deferred<ModelCatalogSnapshot>();
    const listModels = vi
      .fn<WhiteLilyDesktopApi["listModels"]>()
      .mockResolvedValueOnce(modelCatalog())
      .mockImplementationOnce(() => localeReload.promise);
    const selectModel = vi
      .fn<WhiteLilyDesktopApi["selectModel"]>()
      .mockImplementationOnce(() => firstSelection.promise)
      .mockResolvedValueOnce({
        mode: "explicit",
        modelId: "live-model-b",
        reasoningEffort: "medium",
        available: true,
      });
    const api = { listModels, selectModel } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    const { rerender } = render(<ModelPage api={api} locale="zh-CN" />);

    await user.selectOptions(await screen.findByLabelText("模型"), "live-model-b");
    await user.click(screen.getByRole("button", { name: "应用模型" }));
    rerender(<ModelPage api={api} locale="en" />);

    await act(async () => {
      firstSelection.reject(new Error("MODEL_OPERATION_FAILED"));
      await firstSelection.promise.catch(() => undefined);
    });
    await act(async () => {
      localeReload.resolve(modelCatalog());
      await localeReload.promise;
    });

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not confirm the model change. Select “Try again” to resend your last choice or choose another model.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(selectModel).toHaveBeenCalledTimes(2);
    expect(selectModel).toHaveBeenLastCalledWith({
      mode: "explicit",
      modelId: "live-model-b",
      reasoningEffort: "medium",
    });
  });

  it("renders a delayed backend-confirmed success with the current locale", async () => {
    const selection = deferred<ModelSelection>();
    const listModels = vi.fn<WhiteLilyDesktopApi["listModels"]>(async () => modelCatalog());
    const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(() => selection.promise);
    const api = { listModels, selectModel } as unknown as WhiteLilyDesktopApi;
    const user = userEvent.setup();
    const { rerender } = render(<ModelPage api={api} locale="zh-CN" />);

    await user.selectOptions(await screen.findByLabelText("模型"), "live-model-b");
    await user.click(screen.getByRole("button", { name: "应用模型" }));
    rerender(<ModelPage api={api} locale="en" />);

    await act(async () => {
      selection.resolve({
        mode: "explicit",
        modelId: "live-model-b",
        reasoningEffort: "medium",
        available: true,
      });
      await selection.promise;
    });

    expect((await screen.findByRole("status")).textContent).toBe(
      "Switched to Live Model B · medium",
    );
  });
});

function modelCatalog(): ModelCatalogSnapshot {
  return {
    models: [
      {
        id: "live-model-a",
        displayName: "Live Model A",
        supportedReasoningEfforts: ["low"],
      },
      {
        id: "live-model-b",
        displayName: "Live Model B",
        supportedReasoningEfforts: ["medium"],
      },
    ],
    selection: {
      mode: "explicit",
      modelId: "live-model-a",
      reasoningEffort: "low",
      available: true,
    },
    legacyMigrationCompleted: true,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
