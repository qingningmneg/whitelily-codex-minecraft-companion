import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountSnapshot } from "../../../../src/codex/accountService";
import type { ModelCatalogSnapshot, ModelSelection } from "../../../../src/codex/modelCatalog";
import type { RuntimeSnapshot } from "../../../../src/runtime/runtimeEvents";
import type { Pcl2Candidate } from "../../src-main/discovery/pcl2Discovery";
import type { ConfirmedLanSession, LanCandidate } from "../../src-main/discovery/lanDetector";
import type { MinecraftComponentStatus } from "../../src-main/minecraftComponents";
import App from "../App";
import { LanCandidateCard } from "../components/LanCandidateCard";
import { ModelPicker } from "../components/ModelPicker";
import type { DesktopRendererEvent, WhiteLilyDesktopApi } from "../desktopApi";
import type { WhiteLilyTask5Api } from "../desktopApi";
import { ONBOARDING_STORAGE_KEY, OnboardingPage, safeOnboardingErrorKey } from "./OnboardingPage";
import { translate } from "../i18n/translator";

const stoppedSnapshot: RuntimeSnapshot = {
  revision: 10,
  lifecycle: "stopped",
  minecraft: { state: "disconnected", sessionId: null },
  codex: { state: "stopped", model: null },
  actions: null,
  task: null,
  actionQueue: { goal: null, items: [] },
  lastError: null,
};

const runningSnapshot: RuntimeSnapshot = {
  revision: 20,
  lifecycle: "running",
  minecraft: { state: "connected", sessionId: "private-session" },
  codex: { state: "ready", model: "gpt-live" },
  actions: {
    state: "ready",
    workspaceVersion: "workspace-1",
    mcpListening: true,
    discoveredToolCount: 15,
  },
  task: null,
  actionQueue: { goal: null, items: [] },
  lastError: null,
};

const liveCatalog: ModelCatalogSnapshot = {
  models: [
    {
      id: "gpt-live",
      displayName: "GPT Live",
      supportedReasoningEfforts: ["low", "high"],
    },
    {
      id: "gpt-calm",
      displayName: "GPT Calm",
      supportedReasoningEfforts: ["medium"],
    },
  ],
  selection: { mode: "automatic" },
  legacyMigrationCompleted: true,
};

const pcl2Candidate: Pcl2Candidate = {
  id: "pcl2_candidate_01",
  displayPath: "Plain Craft Launcher 2.exe",
  source: "running_process",
  running: true,
};

const lanCandidateObservedAt = Date.now();
const lanCandidate: LanCandidate = {
  id: "lan_candidate_0001",
  port: 51_321,
  version: "1.21.5",
  observedAt: lanCandidateObservedAt,
  expiresAt: lanCandidateObservedAt + 60_000,
};

const unknownLanCandidate: LanCandidate = {
  ...lanCandidate,
  id: "lan_candidate_0002",
  port: 51_322,
  version: "unknown",
};

const configuredOwner = {
  revision: 1,
  ownerUsername: "CurrentOwner",
  configured: true,
  presence: "unknown" as const,
};

const boundOnboardingWorld = {
  id: "8af32ca8-d1d7-4d87-b684-f6aaf04fb907",
  label: "Minecraft 1.21.5",
  instanceFingerprint: "a".repeat(43),
  ownerUsername: "CurrentOwner",
  safetyPreset: "conservative" as const,
};

interface ApiHarness {
  api: WhiteLilyDesktopApi;
  getAccount: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["getAccount"]>>;
  startChatGptLogin: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["startChatGptLogin"]>>;
  cancelChatGptLogin: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["cancelChatGptLogin"]>>;
  listModels: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["listModels"]>>;
  migrateModelPreference: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["migrateModelPreference"]>>;
  selectModel: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["selectModel"]>>;
  discoverPcl2: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["discoverPcl2"]>>;
  detectLanCandidates: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["detectLanCandidates"]>>;
  confirmLanCandidate: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["confirmLanCandidate"]>>;
  start: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["start"]>>;
  readOwnerIdentity: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["readOwnerIdentity"]>>;
  updateOwnerIdentity: ReturnType<typeof vi.fn<WhiteLilyDesktopApi["updateOwnerIdentity"]>>;
  getMinecraftComponentStatus: ReturnType<
    typeof vi.fn<WhiteLilyDesktopApi["getMinecraftComponentStatus"]>
  >;
  installMinecraftComponents: ReturnType<
    typeof vi.fn<WhiteLilyDesktopApi["installMinecraftComponents"]>
  >;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushComponentUi(): Promise<void> {
  await act(async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await Promise.resolve();
    }
  });
}

function privateWindowsPath(...segments: string[]): string {
  return ["C:", "Users", ...segments].join("\\");
}

function createApiHarness(
  options: {
    status?: RuntimeSnapshot | readonly RuntimeSnapshot[];
    account?: AccountSnapshot | readonly AccountSnapshot[];
    catalog?: ModelCatalogSnapshot;
    pcl2?: readonly Pcl2Candidate[];
    lan?: readonly LanCandidate[] | readonly (readonly LanCandidate[])[];
    confirm?: ConfirmedLanSession | Error;
    start?: RuntimeSnapshot | Error | readonly (RuntimeSnapshot | Error)[];
    owner?: Awaited<ReturnType<WhiteLilyDesktopApi["readOwnerIdentity"]>> | Error;
    ownerUpdate?: Error;
    componentStatus?: MinecraftComponentStatus;
    componentInstall?: MinecraftComponentStatus;
  } = {},
): ApiHarness {
  const statuses = Array.isArray(options.status)
    ? [...options.status]
    : [options.status ?? stoppedSnapshot];
  const finalStatus = statuses.at(-1) ?? stoppedSnapshot;
  const accounts = Array.isArray(options.account)
    ? [...options.account]
    : [options.account ?? { status: "signed_in", auth: "chatgpt" }];
  const lanResults =
    options.lan && Array.isArray(options.lan[0])
      ? [...(options.lan as readonly (readonly LanCandidate[])[])]
      : [(options.lan as readonly LanCandidate[] | undefined) ?? []];

  const status = vi.fn<WhiteLilyDesktopApi["status"]>(async () => {
    return statuses.shift() ?? finalStatus;
  });
  let currentAccount: AccountSnapshot = { status: "signed_in", auth: "chatgpt" };
  const getAccount = vi.fn<WhiteLilyDesktopApi["getAccount"]>(async () => {
    currentAccount = accounts.shift() ??
      accounts.at(-1) ?? { status: "signed_in", auth: "chatgpt" };
    return currentAccount;
  });
  const startChatGptLogin = vi.fn<WhiteLilyDesktopApi["startChatGptLogin"]>(async () => ({
    status: "pending",
    attemptId: "opaque_attempt_1234",
    expiresAt: Date.now() + 60_000,
  }));
  const cancelChatGptLogin = vi.fn<WhiteLilyDesktopApi["cancelChatGptLogin"]>(
    async (attemptId) => ({ status: "cancelled", attemptId }),
  );
  const listModels = vi.fn<WhiteLilyDesktopApi["listModels"]>(async () => {
    // An account-bound provider has no model authority until it is signed in;
    // a key-based provider never reports signed_in here and overrides this mock.
    if (currentAccount.status !== "signed_in") {
      throw new Error("ChatGPT authentication is required");
    }
    return options.catalog ?? liveCatalog;
  });
  const migrateModelPreference = vi.fn<WhiteLilyDesktopApi["migrateModelPreference"]>(
    async (candidate) => {
      const catalog = options.catalog ?? liveCatalog;
      const validExplicit =
        candidate?.mode === "explicit" &&
        catalog.models.some(
          (model) =>
            model.id === candidate.modelId &&
            model.supportedReasoningEfforts.includes(candidate.reasoningEffort),
        );
      return {
        ...catalog,
        selection: validExplicit ? { ...candidate, available: true } : { mode: "automatic" },
        legacyMigrationCompleted: true,
      };
    },
  );
  const selectModel = vi.fn<WhiteLilyDesktopApi["selectModel"]>(
    async (selection): Promise<ModelSelection> =>
      selection.mode === "automatic" ? { mode: "automatic" } : { ...selection, available: true },
  );
  const discoverPcl2 = vi.fn<WhiteLilyDesktopApi["discoverPcl2"]>(async () => options.pcl2 ?? []);
  const detectLanCandidates = vi.fn<WhiteLilyDesktopApi["detectLanCandidates"]>(async () => {
    const observedAt = Date.now();
    return (lanResults.shift() ?? []).map((candidate) => ({
      ...candidate,
      observedAt,
      expiresAt: observedAt + 60_000,
    }));
  });
  const confirmLanCandidate = vi.fn<WhiteLilyDesktopApi["confirmLanCandidate"]>(async () => {
    if (options.confirm instanceof Error) throw options.confirm;
    return (
      options.confirm ?? {
        status: "confirmed",
        port: 51_321,
        version: "1.21.5",
        confirmedAt: Date.now(),
      }
    );
  });
  const startResults = Array.isArray(options.start)
    ? [...options.start]
    : [options.start ?? runningSnapshot];
  const finalStart = startResults.at(-1) ?? runningSnapshot;
  const start = vi.fn<WhiteLilyDesktopApi["start"]>(async () => {
    const result = startResults.shift() ?? finalStart;
    if (result instanceof Error) throw result;
    return result;
  });
  const readOwnerIdentity = vi.fn<WhiteLilyDesktopApi["readOwnerIdentity"]>(async () => {
    if (options.owner instanceof Error) throw options.owner;
    return (
      options.owner ?? {
        revision: 0,
        ownerUsername: null,
        configured: false,
        presence: "unknown" as const,
      }
    );
  });
  const updateOwnerIdentity = vi.fn<WhiteLilyDesktopApi["updateOwnerIdentity"]>(
    async ({ expectedRevision, ownerUsername }) => {
      if (options.ownerUpdate) throw options.ownerUpdate;
      return {
        revision: expectedRevision + 1,
        ownerUsername,
        configured: true,
        presence: "unknown" as const,
      };
    },
  );
  const getMinecraftComponentStatus = vi.fn<WhiteLilyDesktopApi["getMinecraftComponentStatus"]>(
    async () =>
      structuredClone(
        options.componentStatus ?? {
          state: "ready",
          bridgeInstalled: true,
          bridgeActive: true,
          avatarInstalled: true,
          restartRequired: false,
        },
      ),
  );
  const installMinecraftComponents = vi.fn<WhiteLilyDesktopApi["installMinecraftComponents"]>(
    async () =>
      structuredClone(
        options.componentInstall ?? {
          state: "bridge_restart_required",
          bridgeInstalled: true,
          bridgeActive: false,
          avatarInstalled: true,
          restartRequired: true,
        },
      ),
  );

  return {
    api: {
      status,
      start,
      stop: vi.fn(async () => stoppedSnapshot),
      stopTask: vi.fn(async () => stoppedSnapshot),
      emergencyStop: vi.fn(async () => stoppedSnapshot),
      quitApplication: vi.fn(async () => undefined),
      readOwnerIdentity,
      updateOwnerIdentity,
      subscribeOwnerIdentity: () => vi.fn(),
      getAccount,
      startChatGptLogin,
      cancelChatGptLogin,
      listModels,
      migrateModelPreference,
      selectModel,
      sendOwnerMessage: vi.fn(async () => ({ accepted: true })),
      readCompanionTranscript: vi.fn(async () => ({ entries: [] })),
      requestCompanionRecovery: vi.fn(async () => ({ accepted: true })),
      discoverPcl2,
      detectLanCandidates,
      confirmLanCandidate,
      getMinecraftComponentStatus,
      installMinecraftComponents,
      removeMinecraftComponents: vi.fn(),
      readWorldProfile: vi.fn(async () => ({
        schemaVersion: 1,
        revision: 0,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: null,
      })),
      bindConfirmedWorld: vi.fn(async () => ({
        schemaVersion: 1,
        revision: 1,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: boundOnboardingWorld,
      })),
      updateSafetyProfile: vi.fn(async () => ({
        schemaVersion: 1,
        revision: 2,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: boundOnboardingWorld,
      })),
      subscribeRuntime: () => vi.fn(),
    },
    getAccount,
    startChatGptLogin,
    cancelChatGptLogin,
    listModels,
    migrateModelPreference,
    selectModel,
    discoverPcl2,
    detectLanCandidates,
    confirmLanCandidate,
    start,
    readOwnerIdentity,
    updateOwnerIdentity,
    getMinecraftComponentStatus,
    installMinecraftComponents,
  };
}

async function reachOwner(harness: ApiHarness, language: "zh-CN" | "en" = "zh-CN"): Promise<void> {
  const user = userEvent.setup();
  render(<App api={harness.api} />);
  await screen.findByRole("heading", { name: "选择智能模型" });
  if (language === "en") {
    await user.click(screen.getByRole("button", { name: "English" }));
  }
  await user.click(
    screen.getByRole("button", {
      name: language === "en" ? "Continue to owner identity" : "继续确认主人身份",
    }),
  );
  await screen.findByRole("heading", {
    name: language === "en" ? "Who should WhiteLily listen to?" : "谁是白百合的主人？",
  });
}

async function reachPcl2(harness: ApiHarness): Promise<void> {
  await reachOwner(harness);
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Minecraft Java 用户名"), "NewOwner");
  await user.click(screen.getByRole("button", { name: "确认主人身份" }));
  await screen.findByRole("heading", { name: "检查 PCL2" });
}

async function reachLan(harness: ApiHarness): Promise<void> {
  await reachPcl2(harness);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "继续查找局域网世界" }));
  await screen.findByRole("heading", { name: "连接局域网世界" });
}

async function resumeLanWithFakeTimers(
  harness: ApiHarness,
  automaticallyReady = false,
): Promise<ReturnType<typeof render>> {
  window.localStorage.setItem(
    ONBOARDING_STORAGE_KEY,
    JSON.stringify({ version: 3, locale: "en", progressHint: "lan" }),
  );
  vi.useFakeTimers();
  const view = render(<OnboardingPage api={harness.api} locale="en" active onReady={vi.fn()} />);
  for (
    let attempt = 0;
    attempt < 20 && harness.detectLanCandidates.mock.calls.length === 0;
    attempt += 1
  ) {
    await act(async () => {
      await Promise.resolve();
    });
  }
  expect(
    screen.getByRole("heading", {
      name: automaticallyReady ? "WhiteLily is ready" : "Connect to a LAN world",
    }),
  ).toBeTruthy();
  return view;
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("first-run onboarding", () => {
  it.each(["openai", "deepseek", "local"] as const)(
    "opens settings offline without a working %s setup and can resume onboarding",
    async (provider) => {
      const harness = createApiHarness({
        account: [{ status: "signed_out" }, { status: "signed_out" }],
        catalog: { ...liveCatalog, models: [] },
      });
      Object.assign(harness.api, {
        readModelProvider: async () => ({
          current: provider,
          next: provider,
          revision: 0,
          localReady: false,
          hasEnvironmentKey: false,
          canRestart: false,
        }),
        readModelProviderKey: async () => ({ configured: false, available: true }),
        readStartupSetting: async () => ({ enabled: false }),
        readCloseToTraySetting: async () => ({ enabled: false }),
      });
      const user = userEvent.setup();
      render(<App api={harness.api} />);
      if (provider === "openai") await screen.findByRole("button", { name: "在系统浏览器中登录" });
      if (provider === "deepseek") await screen.findByLabelText("DeepSeek API 密钥");
      if (provider === "local") await screen.findByRole("heading", { name: "选择智能模型" });
      const progress = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
      await user.click(screen.getByRole("button", { name: "先进入软件，稍后配置" }));
      await screen.findByRole("button", { name: "继续设置" });
      expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe(progress);
      expect(harness.detectLanCandidates).not.toHaveBeenCalled();
      await user.click(screen.getByRole("link", { name: "设置" }));
      await screen.findByRole("heading", { name: "设置" });
      await user.click(screen.getByRole("link", { name: "首页" }));
      await user.click(await screen.findByRole("button", { name: "继续设置" }));
      await screen.findByRole("radio", { name: "DeepSeek" });
      expect(harness.startChatGptLogin).not.toHaveBeenCalled();
      expect(harness.selectModel).not.toHaveBeenCalled();
      expect(harness.discoverPcl2).not.toHaveBeenCalled();
      expect(harness.updateOwnerIdentity).not.toHaveBeenCalled();
      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      expect(harness.api.bindConfirmedWorld).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
    },
  );

  it("uses only status for connecting later and suppresses a saved auto-connect on manual resume", async () => {
    const harness = createApiHarness({ owner: configuredOwner });
    const firstScan = deferred<readonly LanCandidate[]>();
    const status = deferred<RuntimeSnapshot>();
    harness.detectLanCandidates
      .mockReturnValueOnce(firstScan.promise)
      .mockImplementation(async () => [
        { ...lanCandidate, observedAt: Date.now(), expiresAt: Date.now() + 60_000 },
      ]);
    Object.assign(harness.api, {
      readAutoConnectPreference: async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      }),
    });
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    const later = await screen.findByRole("button", { name: "先进入 WhiteLily，稍后连接" });
    // World detection may append many candidates. Keep the offline exit above the list.
    const preset = screen.getAllByRole("radio")[0]!;
    expect(later.compareDocumentPosition(preset) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(harness.detectLanCandidates).toHaveBeenCalledOnce());
    vi.mocked(harness.api.status).mockReturnValueOnce(status.promise);
    const progress = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
    await user.click(later);
    expect(later).toHaveProperty("disabled", true);
    expect(harness.api.status).toHaveBeenCalledTimes(2);
    firstScan.resolve([
      { ...lanCandidate, observedAt: Date.now(), expiresAt: Date.now() + 60_000 },
    ]);
    await flushComponentUi();
    expect(harness.getMinecraftComponentStatus).not.toHaveBeenCalled();
    status.resolve(stoppedSnapshot);
    const resume = await screen.findByRole("button", { name: "继续设置" });
    expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe(progress);
    await user.click(resume);
    await waitFor(() => expect(harness.getMinecraftComponentStatus).toHaveBeenCalledOnce());
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.api.bindConfirmedWorld).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("rejects a running, stale, authority-bearing or unreadable status and allows a fresh retry", async () => {
    const harness = createApiHarness();
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await screen.findByRole("heading", { name: "选择智能模型" });
    vi.mocked(harness.api.status)
      .mockResolvedValueOnce(runningSnapshot)
      .mockResolvedValueOnce({ ...stoppedSnapshot, revision: 1 })
      .mockResolvedValueOnce({ ...stoppedSnapshot, minecraft: runningSnapshot.minecraft })
      .mockRejectedValueOnce(new Error("sensitive-error"));
    const later = screen.getByRole("button", { name: "先进入软件，稍后配置" });
    for (let i = 0; i < 4; i += 1) {
      await user.click(later);
      await screen.findByText("暂时无法确认伙伴已停止。请检查运行状态后重试。");
      expect(document.body.textContent).not.toContain("sensitive-error");
      expect(screen.queryByRole("link", { name: "设置" })).toBeNull();
    }
    await user.click(later);
    expect(await screen.findByRole("button", { name: "继续设置" })).toBeTruthy();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("does not defer while a browser login or provider key write is in flight", async () => {
    const harness = createApiHarness({ account: { status: "signed_out" } });
    const login = deferred<Awaited<ReturnType<WhiteLilyDesktopApi["startChatGptLogin"]>>>();
    const write = deferred<{ configured: boolean; available: boolean }>();
    harness.startChatGptLogin.mockReturnValueOnce(login.promise);
    Object.assign(harness.api, {
      readModelProvider: async () => ({
        current: "openai",
        next: "openai",
        revision: 1,
        localReady: false,
        hasEnvironmentKey: false,
        canRestart: false,
      }),
      readModelProviderKey: async () => ({ configured: false, available: true }),
      setModelProviderKey: () => write.promise,
      clearModelProviderKey: vi.fn(),
    });
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await user.click(await screen.findByRole("button", { name: "在系统浏览器中登录" }));
    const later = screen.getByRole("button", { name: "先进入软件，稍后配置" });
    expect(later).toHaveProperty("disabled", true);
    login.reject(new Error("cancelled"));
    await waitFor(() => expect(later).toHaveProperty("disabled", false));
    await user.click(screen.getByRole("radio", { name: "DeepSeek" }));
    fireEvent.change(await screen.findByLabelText("DeepSeek API 密钥"), {
      target: { value: "synthetic-key-000000" },
    });
    await user.click(screen.getByRole("button", { name: "保存密钥" }));
    expect(later).toHaveProperty("disabled", true);
    expect(harness.api.status).toHaveBeenCalledOnce();
    write.resolve({ configured: true, available: true });
    await waitFor(() => expect(later).toHaveProperty("disabled", false));
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("ignores late catalog replies while deferring setup with saved auto-connect enabled", async () => {
    const harness = createApiHarness({ owner: configuredOwner, lan: [lanCandidate] });
    const catalog = deferred<ModelCatalogSnapshot>();
    const status = deferred<RuntimeSnapshot>();
    harness.listModels.mockReturnValueOnce(catalog.promise);
    Object.assign(harness.api, {
      readAutoConnectPreference: async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      }),
    });
    const onReady = vi.fn();
    vi.mocked(harness.api.status).mockReturnValueOnce(status.promise);
    render(<OnboardingPage api={harness.api} locale="en" active onReady={onReady} />);
    await waitFor(() => expect(harness.listModels).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Open WhiteLily and set up later" }));
    catalog.resolve(liveCatalog);
    await flushComponentUi();
    expect(harness.readOwnerIdentity).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates).not.toHaveBeenCalled();
    const idle = { ...stoppedSnapshot, revision: 0, lifecycle: "idle" } as const;
    status.resolve(idle);
    await flushComponentUi();
    expect(onReady).toHaveBeenCalledExactlyOnceWith(idle, true);
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("ignores a late status when deferring setup is timed out or superseded by runtime events", async () => {
    const harness = createApiHarness();
    const listeners = new Set<(event: DesktopRendererEvent) => void>();
    harness.api.subscribeRuntime = (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    render(<App api={harness.api} />);
    await screen.findByRole("heading", { name: "选择智能模型" });
    vi.useFakeTimers();
    for (const mode of ["timeout", "starting", "invalidated"]) {
      const status = deferred<RuntimeSnapshot>();
      vi.mocked(harness.api.status).mockReturnValueOnce(status.promise);
      fireEvent.click(screen.getByRole("button", { name: "先进入软件，稍后配置" }));
      await act(async () => {
        if (mode === "timeout") await vi.advanceTimersByTimeAsync(10_001);
        else
          for (const listener of [...listeners]) {
            if (mode === "starting")
              listener({ kind: "lifecycle", state: "starting", revision: 20 });
            else
              listener({
                kind: "connection_invalidated",
                reason: "account_lost",
                revision: 30,
                snapshot: { ...stoppedSnapshot, revision: 30 },
              });
          }
      });
      status.resolve(stoppedSnapshot);
      await flushComponentUi();
      expect(screen.queryByRole("link", { name: "设置" })).toBeNull();
      expect(screen.getByRole("button", { name: "先进入软件，稍后配置" })).toHaveProperty(
        "disabled",
        false,
      );
    }
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("prevents deferred setup during a model selection write or an active LAN confirmation", async () => {
    const harness = createApiHarness({ owner: configuredOwner, lan: [lanCandidate] });
    const selection = deferred<ModelSelection>();
    harness.selectModel.mockReturnValueOnce(selection.promise);
    const user = userEvent.setup();
    const picker = render(<App api={harness.api} />);
    await user.selectOptions(await screen.findByRole("combobox", { name: "模型" }), "gpt-live");
    const later = screen.getByRole("button", { name: "先进入软件，稍后配置" });
    expect(later).toHaveProperty("disabled", true);
    selection.resolve({ mode: "automatic" });
    await waitFor(() => expect(later).toHaveProperty("disabled", false));
    picker.unmount();
    const confirmation = deferred<ConfirmedLanSession>();
    harness.confirmLanCandidate.mockReturnValueOnce(confirmation.promise);
    Object.assign(harness.api, {
      readAutoConnectPreference: async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      }),
    });
    const lan = render(<App api={harness.api} />);
    await waitFor(() => expect(harness.confirmLanCandidate).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "先进入 WhiteLily，稍后连接" })).toHaveProperty(
      "disabled",
      true,
    );
    lan.unmount();
    confirmation.resolve({
      status: "confirmed",
      port: 51_321,
      version: "1.21.5",
      confirmedAt: Date.now(),
    });
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it.each(["owner", "pcl2"] as const)(
    "allows an offline exit on a resumed %s step without saving a username or scanning LAN",
    async (step) => {
      const progress = JSON.stringify({ version: 3, locale: "zh-CN", progressHint: step });
      window.localStorage.setItem(ONBOARDING_STORAGE_KEY, progress);
      const harness = createApiHarness({ owner: step === "pcl2" ? configuredOwner : undefined });
      const user = userEvent.setup();
      render(<App api={harness.api} />);
      const name = step === "pcl2" ? "检查 PCL2" : "谁是白百合的主人？";
      await screen.findByRole("heading", { name });
      if (step === "owner")
        await user.type(screen.getByLabelText("Minecraft Java 用户名"), "UnsavedDraft");
      // The PCL2 heading can render before its effect replaces the temporary owner step.
      await waitFor(() =>
        expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe(progress),
      );
      await user.click(screen.getByRole("button", { name: "先进入软件，稍后配置" }));
      const resume = await screen.findByRole("button", { name: "继续设置" });
      expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).toBe(progress);
      await user.click(resume);
      await screen.findByRole("heading", { name });
      if (step === "owner")
        expect(screen.getByLabelText("Minecraft Java 用户名")).toHaveProperty("value", "");
      expect(harness.updateOwnerIdentity).not.toHaveBeenCalled();
      expect(harness.detectLanCandidates).not.toHaveBeenCalled();
      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
    },
  );

  it("retries owner reads without writing a username and permits offline entry even when reads fail", async () => {
    const harness = createApiHarness();
    harness.readOwnerIdentity
      .mockRejectedValueOnce(new Error("private-error"))
      .mockRejectedValueOnce(new Error("private-error"))
      .mockResolvedValueOnce(configuredOwner);
    const user = userEvent.setup();
    await reachOwner(harness);
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.getByRole("button", { name: "先进入软件，稍后配置" })).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(retry);
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(2);
    await user.click(await screen.findByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Minecraft Java 用户名")).toHaveProperty(
        "value",
        "CurrentOwner",
      ),
    );
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(harness.updateOwnerIdentity).not.toHaveBeenCalled();
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("fences late owner and launcher reads after requesting an offline exit", async () => {
    for (const step of ["owner", "pcl2"] as const) {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({ version: 3, locale: "zh-CN", progressHint: "lan" }),
      );
      const harness = createApiHarness({ owner: configuredOwner });
      const owner = deferred<typeof configuredOwner>();
      const launcher = deferred<readonly Pcl2Candidate[]>();
      const status = deferred<RuntimeSnapshot>();
      if (step === "owner") harness.readOwnerIdentity.mockReturnValueOnce(owner.promise);
      else harness.discoverPcl2.mockReturnValueOnce(launcher.promise);
      const view = render(<App api={harness.api} />);
      await screen.findByRole("heading", {
        name: step === "owner" ? "谁是白百合的主人？" : "检查 PCL2",
      });
      vi.mocked(harness.api.status).mockReturnValueOnce(status.promise);
      fireEvent.click(screen.getByRole("button", { name: "先进入软件，稍后配置" }));
      owner.resolve(configuredOwner);
      launcher.resolve([pcl2Candidate]);
      await flushComponentUi();
      if (step === "owner") expect(harness.discoverPcl2).not.toHaveBeenCalled();
      expect(harness.detectLanCandidates).not.toHaveBeenCalled();
      status.resolve(stoppedSnapshot);
      await screen.findByRole("button", { name: "继续设置" });
      expect(harness.start).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it("blocks the offline exit while owner identity is being saved", async () => {
    const harness = createApiHarness();
    const owner = deferred<typeof configuredOwner>();
    harness.updateOwnerIdentity.mockReturnValueOnce(owner.promise);
    await reachOwner(harness);
    fireEvent.change(screen.getByLabelText("Minecraft Java 用户名"), {
      target: { value: "CurrentOwner" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认主人身份" }));
    const later = screen.getByRole("button", { name: "先进入软件，稍后配置" });
    expect(later).toHaveProperty("disabled", true);
    fireEvent.click(later);
    expect(harness.api.status).toHaveBeenCalledOnce();
    owner.resolve(configuredOwner);
    await screen.findByRole("heading", { name: "检查 PCL2" });
    expect(screen.getByRole("button", { name: "先进入软件，稍后配置" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("keeps recovered safety ambiguity opt-out and lets the user explicitly save a fresh conservative choice", async () => {
    const harness = createApiHarness({
      lan: [lanCandidate],
      pcl2: [pcl2Candidate],
      owner: configuredOwner,
    });
    const setPreference = vi.fn(async () => ({
      revision: 2,
      enabled: true,
      safetyPreset: "conservative",
    }));
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: false,
        safetyPreset: "conservative",
        requiresSafetyReview: true,
      })),
      setAutoConnectPreference: setPreference,
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    const checkbox = screen.getByRole("checkbox", {
      name: /Automatically connect to the open LAN world/,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(checkbox.disabled).toBe(false);
    expect(harness.start).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Safety settings were restored");
    fireEvent.click(checkbox);
    await flushComponentUi();
    expect(setPreference).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 1,
      enabled: true,
      safetyPreset: "conservative",
    });
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
  });

  it("waits for a LAN world opened after startup and then automatically connects once", async () => {
    const harness = createApiHarness({ lan: [[], [lanCandidate]], owner: configuredOwner });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flushComponentUi();
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.confirmLanCandidate).toHaveBeenCalledExactlyOnceWith(lanCandidate.id);
  });

  it("reports a start failure even if automatic connection was unchecked after dispatch", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], [lanCandidate]],
      owner: configuredOwner,
    });
    const started = deferred<RuntimeSnapshot>();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(async () => ({
        revision: 2,
        enabled: false,
        safetyPreset: "conservative",
      })),
      start: vi.fn(() => started.promise),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(harness.api.start).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Automatically connect to the open LAN world/ }),
    );
    await flushComponentUi();
    started.reject(new Error("MINECRAFT_CONNECT_FAILED"));
    await flushComponentUi();
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(harness.api.start).toHaveBeenCalledTimes(1);
  });

  it("shows a running connection even if auto-connect is unchecked after start was dispatched", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const started = deferred<RuntimeSnapshot>();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(async () => ({
        revision: 2,
        enabled: false,
        safetyPreset: "conservative",
      })),
      start: vi.fn(() => started.promise),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(harness.api.start).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Automatically connect to the open LAN world/ }),
    );
    await flushComponentUi();
    started.resolve(runningSnapshot);
    await flushComponentUi();
    expect(screen.getByRole("heading", { name: "WhiteLily is ready" })).toBeTruthy();
    expect(harness.api.start).toHaveBeenCalledTimes(1);
  });

  it("automatically connects after a restart without UI resume hints or a running launcher, including StrictMode", async () => {
    const harness = createApiHarness({ lan: [lanCandidate], owner: configuredOwner });
    const onReady = vi.fn();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 2,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    render(
      <StrictMode>
        <OnboardingPage api={harness.api} locale="en" active onReady={onReady} />
      </StrictMode>,
    );
    await waitFor(() => expect(onReady).toHaveBeenCalledExactlyOnceWith(runningSnapshot));
    expect(harness.confirmLanCandidate).toHaveBeenCalledExactlyOnceWith(lanCandidate.id);
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
  });

  it("never dispatches automatic connection after the onboarding is unmounted", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const profile = deferred<Awaited<ReturnType<WhiteLilyTask5Api["readWorldProfile"]>>>();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
      readWorldProfile: vi.fn(() => profile.promise),
    });
    const view = await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    view.unmount();
    profile.resolve({
      schemaVersion: 1,
      revision: 0,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: null,
    });
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("does not grant automatic connection from corrupt preferences and keeps manual connection available", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: "true",
        safetyPreset: "standard",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(
      (
        screen.getByRole("checkbox", {
          name: /Automatically connect to the open LAN world/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
  });

  it("does not connect if persisting the checkbox fails", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: false,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(async () => {
        throw new Error("DOCUMENT_CONFLICT");
      }),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Automatically connect to the open LAN world/ }),
    );
    await flushComponentUi();
    expect(
      (
        screen.getByRole("checkbox", {
          name: /Automatically connect to the open LAN world/,
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Could not read or save");
  });

  it("can reload preferences after a transient read failure without restarting onboarding", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const readPreference = vi
      .fn()
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue({ revision: 2, enabled: false, safetyPreset: "standard" });
    Object.assign(harness.api, {
      readAutoConnectPreference: readPreference,
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(
      screen.getByRole("button", { name: "Reload automatic connection preferences" }),
    );
    await flushComponentUi();
    expect(readPreference).toHaveBeenCalledTimes(2);
    expect((screen.getByRole("radio", { name: "Standard" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      (
        screen.getByRole("checkbox", {
          name: /Automatically connect to the open LAN world/,
        }) as HTMLInputElement
      ).disabled,
    ).toBe(false);
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("saves the checked option with the selected preset before automatically connecting", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const saved = deferred<{ revision: number; enabled: boolean; safetyPreset: "standard" }>();
    const setPreference = vi.fn(() => saved.promise);
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 3,
        enabled: false,
        safetyPreset: "standard",
      })),
      setAutoConnectPreference: setPreference,
      updateSafetyProfile: vi.fn(async () => ({
        schemaVersion: 1,
        revision: 2,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: { ...boundOnboardingWorld, safetyPreset: "standard" },
      })),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Automatically connect to the open LAN world/ }),
    );
    await flushComponentUi();
    expect(setPreference).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 3,
      enabled: true,
      safetyPreset: "standard",
    });
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    saved.resolve({ revision: 4, enabled: true, safetyPreset: "standard" });
    await flushComponentUi();
    expect(harness.start).toHaveBeenCalledTimes(1);
  });

  it.each(["ambiguous", "unknown-version", "components-not-ready"])(
    "does not automatically connect when %s",
    async (reason) => {
      const harness = createApiHarness({
        pcl2: [pcl2Candidate],
        owner: configuredOwner,
        lan:
          reason === "ambiguous"
            ? [lanCandidate, { ...lanCandidate, id: "lan_candidate_0002" }]
            : reason === "unknown-version"
              ? [unknownLanCandidate]
              : [lanCandidate],
        ...(reason === "components-not-ready"
          ? {
              componentStatus: {
                state: "bridge_restart_required",
                bridgeInstalled: true,
                bridgeActive: false,
                avatarInstalled: true,
                restartRequired: true,
              } as MinecraftComponentStatus,
            }
          : {}),
      });
      Object.assign(harness.api, {
        readAutoConnectPreference: vi.fn(async () => ({
          revision: 1,
          enabled: true,
          safetyPreset: "conservative",
        })),
        setAutoConnectPreference: vi.fn(),
      });
      await resumeLanWithFakeTimers(harness);
      await flushComponentUi();
      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
    },
  );

  it("cancels a pending automatic connection when unchecked", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const profile = deferred<Awaited<ReturnType<WhiteLilyTask5Api["readWorldProfile"]>>>();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(async () => ({
        revision: 2,
        enabled: false,
        safetyPreset: "conservative",
      })),
      readWorldProfile: vi.fn(() => profile.promise),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Automatically connect to the open LAN world/ }),
    );
    await flushComponentUi();
    profile.resolve({
      schemaVersion: 1,
      revision: 0,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: null,
    });
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("keeps failed automatic connections manual instead of retrying on discovery", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], [lanCandidate]],
      owner: configuredOwner,
      start: new Error("MINECRAFT_CONNECT_FAILED"),
    });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await flushComponentUi();
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBeTruthy();
  });

  it("shows an unchecked automatic LAN connection opt-in without connecting", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 0,
        enabled: false,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(
      (
        screen.getByRole("checkbox", {
          name: "Automatically connect to the open LAN world using my last safety preset",
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
  });

  it("automatically binds and starts once using the saved standard preset", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const updateSafetyProfile = vi.fn(async () => ({
      schemaVersion: 1,
      revision: 2,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: { ...boundOnboardingWorld, safetyPreset: "standard" },
    }));
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 4,
        enabled: true,
        safetyPreset: "standard",
      })),
      setAutoConnectPreference: vi.fn(),
      updateSafetyProfile,
    });
    await resumeLanWithFakeTimers(harness, true);
    await flushComponentUi();
    expect(harness.confirmLanCandidate).toHaveBeenCalledExactlyOnceWith(lanCandidate.id);
    expect(harness.api.bindConfirmedWorld).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 0,
      label: "Minecraft 1.21.5",
    });
    expect(updateSafetyProfile).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 1,
      safetyPreset: "standard",
    });
    expect(harness.start).toHaveBeenCalledTimes(1);
    expect(harness.confirmLanCandidate.mock.invocationCallOrder[0]).toBeLessThan(
      updateSafetyProfile.mock.invocationCallOrder[0]!,
    );
    expect(updateSafetyProfile.mock.invocationCallOrder[0]).toBeLessThan(
      harness.start.mock.invocationCallOrder[0]!,
    );
  });

  it("binds the freshly confirmed world before starting, using the latest profile revision", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const binding = deferred<Awaited<ReturnType<WhiteLilyTask5Api["bindConfirmedWorld"]>>>();
    const profile = {
      schemaVersion: 1 as const,
      revision: 7,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: null,
    };
    const readWorldProfile = vi.fn(async () => profile);
    const bindConfirmedWorld = vi.fn(() => binding.promise);
    const updateSafetyProfile = vi.fn();
    Object.assign(harness.api, { readWorldProfile, bindConfirmedWorld, updateSafetyProfile });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    vi.setSystemTime(Date.now() + 20_000);
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
    expect(bindConfirmedWorld).toHaveBeenCalledWith({
      expectedRevision: 7,
      label: "Minecraft 1.21.5",
    });
    expect(readWorldProfile.mock.invocationCallOrder[0]).toBeLessThan(
      harness.confirmLanCandidate.mock.invocationCallOrder[0]!,
    );
    expect(updateSafetyProfile).not.toHaveBeenCalled();
    await act(async () => {
      binding.resolve({ ...profile, revision: 8, value: boundOnboardingWorld });
      await binding.promise;
    });
    expect(harness.start).toHaveBeenCalledOnce();
  });

  it("refuses to start after world binding fails and returns to fresh LAN discovery", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    Object.assign(harness.api, {
      readWorldProfile: vi.fn(async () => ({
        schemaVersion: 1,
        revision: 0,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: null,
      })),
      bindConfirmedWorld: vi.fn(async () => {
        throw new Error("PROFILE_OPERATION_FAILED");
      }),
      updateSafetyProfile: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    const initialDiscoveries = harness.detectLanCandidates.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates.mock.calls.length).toBeGreaterThan(initialDiscoveries);
    expect(screen.getByRole("heading", { name: "Connect to a LAN world" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("PROFILE_OPERATION_FAILED");
  });

  it("applies Standard only after an explicit selection and a successful current-world bind", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const profile = {
      schemaVersion: 1 as const,
      revision: 7,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: null,
    };
    const updateSafetyProfile = vi.fn(async () => ({
      ...profile,
      revision: 9,
      value: { ...boundOnboardingWorld, safetyPreset: "standard" as const },
    }));
    Object.assign(harness.api, {
      readWorldProfile: vi.fn(async () => profile),
      bindConfirmedWorld: vi.fn(async () => ({
        ...profile,
        revision: 8,
        value: boundOnboardingWorld,
      })),
      updateSafetyProfile,
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect((screen.getByRole("radio", { name: "Conservative" }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Standard" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(updateSafetyProfile).toHaveBeenCalledWith({
      expectedRevision: 8,
      safetyPreset: "standard",
    });
    expect(updateSafetyProfile.mock.invocationCallOrder[0]).toBeLessThan(
      harness.start.mock.invocationCallOrder[0]!,
    );
    expect(harness.start).toHaveBeenCalledOnce();
  });

  it("does not start when the world binding API is missing", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    delete harness.api.bindConfirmedWorld;
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("finishes a slow profile read before issuing the short-lived LAN confirmation", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const profile = deferred<Awaited<ReturnType<WhiteLilyTask5Api["readWorldProfile"]>>>();
    Object.assign(harness.api, { readWorldProfile: vi.fn(() => profile.promise) });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    await act(async () => {
      profile.resolve({
        schemaVersion: 1,
        revision: 0,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: null,
      });
      await profile.promise;
    });
    await flushComponentUi();
    expect(harness.confirmLanCandidate).toHaveBeenCalledOnce();
    expect(harness.start).toHaveBeenCalledOnce();
  });

  it("does not continue a pending world read after the connection screen is unmounted", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    const profile = deferred<Awaited<ReturnType<WhiteLilyTask5Api["readWorldProfile"]>>>();
    Object.assign(harness.api, { readWorldProfile: vi.fn(() => profile.promise) });
    const view = await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    view.unmount();
    await act(async () => {
      profile.resolve({
        schemaVersion: 1,
        revision: 0,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: null,
      });
      await profile.promise;
    });
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("does not start if the bind result contains no bound world", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    harness.api.bindConfirmedWorld = vi.fn(async () => ({
      schemaVersion: 1,
      revision: 1,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value: null,
    }));
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("does not start if applying the explicitly selected safety preset fails", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    harness.api.updateSafetyProfile = vi.fn(async () => {
      throw new Error("PROFILE_OPERATION_FAILED");
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    fireEvent.click(screen.getByRole("radio", { name: "Standard" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("PROFILE_OPERATION_FAILED");
  });

  it.each([
    { name: "an empty world", value: null },
    { name: "an unchanged Conservative preset", value: boundOnboardingWorld },
  ])("does not start when Standard update returns $name", async ({ value }) => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: configuredOwner,
    });
    harness.api.updateSafetyProfile = vi.fn(async () => ({
      schemaVersion: 1,
      revision: 2,
      updatedAt: "2026-10-13T00:00:00.000Z",
      value,
    }));
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    const initialDiscoveries = harness.detectLanCandidates.mock.calls.length;
    fireEvent.click(screen.getByRole("radio", { name: "Standard" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates.mock.calls.length).toBeGreaterThan(initialDiscoveries);
    expect(screen.getByRole("heading", { name: "Connect to a LAN world" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("MINECRAFT_CONNECT_FAILED");
  });

  it("submits a bounded v2 model preference once and rewrites storage without model authority", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
    });

    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    expect(harness.migrateModelPreference).toHaveBeenCalledOnce();
    expect(harness.migrateModelPreference).toHaveBeenCalledWith({
      mode: "explicit",
      modelId: "gpt-live",
      reasoningEffort: "high",
    });
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toEqual({
      version: 3,
      locale: "zh-CN",
      progressHint: "model",
    });
  });

  it("shares one migration submission across a locale-triggered catalog reload", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const migration = deferred<ModelCatalogSnapshot>();
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
    });
    harness.migrateModelPreference.mockImplementation(() => migration.promise);
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await waitFor(() => expect(harness.migrateModelPreference).toHaveBeenCalledOnce());
    await user.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(harness.listModels).toHaveBeenCalledTimes(2));
    expect(harness.migrateModelPreference).toHaveBeenCalledOnce();

    await act(async () => {
      migration.resolve({
        ...liveCatalog,
        selection: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
          available: true,
        },
        legacyMigrationCompleted: true,
      });
      await migration.promise;
    });
    await screen.findByRole("heading", { name: "Choose an AI model" });
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toEqual({
      version: 3,
      locale: "en",
      progressHint: "model",
    });
  });

  it("retains the bounded legacy candidate until backend migration is confirmed complete", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
    });
    harness.migrateModelPreference.mockResolvedValue({
      ...liveCatalog,
      legacyMigrationCompleted: false,
    });
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "Choose an AI model" });
    expect(screen.getByRole("alert").textContent).toContain("model catalog");
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toEqual({
      version: 2,
      locale: "en",
      progressHint: "model",
      modelPreference: {
        mode: "explicit",
        modelId: "gpt-live",
        reasoningEffort: "high",
      },
    });
  });

  it("cannot let stale v2 model storage overwrite a completed backend selection on restart", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const backendCatalog: ModelCatalogSnapshot = {
      ...liveCatalog,
      selection: {
        mode: "explicit",
        modelId: "gpt-calm",
        reasoningEffort: "medium",
        available: true,
      },
      legacyMigrationCompleted: true,
    };
    const harness = createApiHarness({ catalog: backendCatalog });

    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "Choose an AI model" });
    expect(harness.migrateModelPreference).not.toHaveBeenCalled();
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("GPT Calm");
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toEqual({
      version: 3,
      locale: "en",
      progressHint: "model",
    });
  });
  it("adds a seven-step owner confirmation without persisting the exact-case username", async () => {
    const harness = createApiHarness();
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    await user.click(screen.getByRole("button", { name: "English" }));
    const progress = screen.getByRole("navigation", { name: "First-time setup progress" });
    expect(within(progress).getAllByRole("listitem")).toHaveLength(7);
    expect(progress.textContent).toBe("✓Environment✓Sign in3Model4Owner5PCL26LAN world7Ready");
    await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));

    const heading = await screen.findByRole("heading", {
      name: "Who should WhiteLily listen to?",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const input = screen.getByLabelText("Minecraft Java username");
    expect(input.getAttribute("aria-describedby")).toBe("owner-help owner-error");
    expect(screen.getByText("Enter 3–16 English letters, numbers, or underscores.")).toBeTruthy();
    await user.type(input, "NewOwner");
    await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));

    await screen.findByRole("heading", { name: "Check PCL2" });
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1);
    expect(harness.updateOwnerIdentity).toHaveBeenCalledWith({
      expectedRevision: 0,
      ownerUsername: "NewOwner",
    });
    const stored = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
    expect(stored).not.toContain("NewOwner");
    expect(Object.keys(JSON.parse(stored!)).sort()).toEqual(["locale", "progressHint", "version"]);
  });

  it("rejects malformed, placeholder, and bot-collision usernames before submission", async () => {
    const harness = createApiHarness();
    await reachOwner(harness, "en");
    const input = screen.getByLabelText("Minecraft Java username");
    const confirm = screen.getByRole("button", { name: "Confirm owner identity" });

    for (const invalid of [
      "ab",
      "a".repeat(17),
      "主人名",
      "Owner Name",
      "YourMcName",
      "yOuRmCnAmE",
    ]) {
      fireEvent.change(input, { target: { value: invalid } });
      expect((confirm as HTMLButtonElement).disabled).toBe(true);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(screen.getByText(/Enter a valid Minecraft Java username/u)).toBeTruthy();
    }

    fireEvent.change(input, { target: { value: "wHiTeLiLy" } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/WhiteLily is reserved for the bot/u)).toBeTruthy();
    expect(harness.updateOwnerIdentity).not.toHaveBeenCalled();
  });

  it("prefills a configured owner exactly and preserves edited submission case", async () => {
    const harness = createApiHarness({
      owner: {
        revision: 8,
        ownerUsername: "ExistingOwner",
        configured: true,
        presence: "offline",
      },
      pcl2: [],
    });
    await reachOwner(harness, "en");
    const user = userEvent.setup();
    const input = screen.getByLabelText("Minecraft Java username");

    expect((input as HTMLInputElement).value).toBe("ExistingOwner");
    await user.clear(input);
    await user.type(input, "eDiTeDOwner");
    await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));

    await screen.findByRole("heading", { name: "Check PCL2" });
    expect(harness.updateOwnerIdentity).toHaveBeenCalledWith({
      expectedRevision: 8,
      ownerUsername: "eDiTeDOwner",
    });
  });

  it.each([
    [
      "OWNER_IDENTITY_CONFIG_CONFLICT",
      "The owner identity changed elsewhere. Return to this step and try again.",
    ],
    [
      "OWNER_IDENTITY_WRITE_FAILED",
      "WhiteLily could not save the owner identity. Check write permissions and try again.",
    ],
    [
      "OWNER_IDENTITY_CONFIG_INVALID",
      "WhiteLily's owner configuration is invalid. Repair the config, then try again.",
    ],
  ])(
    "maps %s to bounded owner guidance and focuses the rejected-save alert",
    async (code, copy) => {
      const secret = "private://config token=secret";
      const harness = createApiHarness({ ownerUpdate: new Error(`${code}: ${secret}`) });
      await reachOwner(harness, "en");
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Minecraft Java username"), "NewOwner");
      await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(copy);
      await waitFor(() => expect(document.activeElement).toBe(alert));
      expect(document.body.textContent).not.toContain(secret);
      expect(screen.getByRole("heading", { name: "Who should WhiteLily listen to?" })).toBeTruthy();
    },
  );

  it.each([
    [
      "OWNER_IDENTITY_CONFIG_INVALID",
      "WhiteLily's owner configuration is invalid. Repair the config, then try again.",
    ],
    ["ECONNREFUSED", "The WhiteLily core is unavailable. Restart WhiteLily, then try again."],
  ])("bounds owner read failure %s without leaking details", async (code, copy) => {
    const secret = "private-token-and-config-path";
    const harness = createApiHarness({ owner: new Error(`${code}: ${secret}`) });
    await reachOwner(harness, "en");

    expect((await screen.findByRole("alert")).textContent).toBe(copy);
    expect(document.body.textContent).not.toContain(secret);
    expect(
      (screen.getByRole("button", { name: "Confirm owner identity" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("suppresses a double submit while the owner update is pending", async () => {
    const pending = deferred<Awaited<ReturnType<WhiteLilyDesktopApi["updateOwnerIdentity"]>>>();
    const harness = createApiHarness();
    harness.updateOwnerIdentity.mockImplementation(() => pending.promise);
    await reachOwner(harness, "en");
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Minecraft Java username"), "NewOwner");
    const confirm = screen.getByRole("button", { name: "Confirm owner identity" });

    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(harness.updateOwnerIdentity).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Saving" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    pending.resolve({
      revision: 1,
      ownerUsername: "NewOwner",
      configured: true,
      presence: "unknown",
    });
    await screen.findByRole("heading", { name: "Check PCL2" });
  });

  it.each([
    ["success", "before resume"],
    ["success", "after resume"],
    ["failure", "before resume"],
    ["failure", "after resume"],
  ] as const)(
    "resets a pending owner save on close and fences its stale %s settled %s",
    async (outcome, settleTiming) => {
      const staleUpdate =
        deferred<Awaited<ReturnType<WhiteLilyDesktopApi["updateOwnerIdentity"]>>>();
      const harness = createApiHarness();
      harness.readOwnerIdentity
        .mockResolvedValueOnce({
          revision: 0,
          ownerUsername: null,
          configured: false,
          presence: "unknown",
        })
        .mockResolvedValueOnce({
          revision: 7,
          ownerUsername: "CurrentOwner",
          configured: true,
          presence: "offline",
        });
      harness.updateOwnerIdentity
        .mockImplementationOnce(() => staleUpdate.promise)
        .mockImplementation(async ({ expectedRevision, ownerUsername }) => ({
          revision: expectedRevision + 1,
          ownerUsername,
          configured: true,
          presence: "unknown",
        }));
      const onReady = vi.fn();
      const view = render(
        <OnboardingPage api={harness.api} locale="en" active onReady={onReady} />,
      );
      const user = userEvent.setup();

      await screen.findByRole("heading", { name: "Choose an AI model" });
      await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" });
      await user.type(screen.getByLabelText("Minecraft Java username"), "FirstOwner");
      await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));
      expect((screen.getByRole("button", { name: "Saving" }) as HTMLButtonElement).disabled).toBe(
        true,
      );

      view.rerender(
        <OnboardingPage api={harness.api} locale="en" active={false} onReady={onReady} />,
      );
      await screen.findByRole("heading", { name: "Checking WhiteLily" });

      const settleStaleUpdate = async (): Promise<void> => {
        if (outcome === "success") {
          staleUpdate.resolve({
            revision: 1,
            ownerUsername: "FirstOwner",
            configured: true,
            presence: "unknown",
          });
          await staleUpdate.promise;
        } else {
          staleUpdate.reject(new Error("OWNER_IDENTITY_WRITE_FAILED: private stale detail"));
          await staleUpdate.promise.catch(() => undefined);
        }
      };
      if (settleTiming === "before resume") {
        await act(settleStaleUpdate);
      }

      view.rerender(<OnboardingPage api={harness.api} locale="en" active onReady={onReady} />);
      await screen.findByRole("heading", { name: "Choose an AI model" });
      await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" });
      await waitFor(() => expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(2));
      const resumedInput = screen.getByLabelText("Minecraft Java username") as HTMLInputElement;
      expect(resumedInput.value).toBe("CurrentOwner");

      if (settleTiming === "after resume") {
        await act(settleStaleUpdate);
      }

      expect(screen.getByRole("heading", { name: "Who should WhiteLily listen to?" })).toBeTruthy();
      expect(resumedInput.value).toBe("CurrentOwner");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("heading", { name: "Check PCL2" })).toBeNull();
      expect(document.body.textContent).not.toContain("private stale detail");
      const confirm = screen.getByRole("button", {
        name: "Confirm owner identity",
      }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(false);

      await user.click(confirm);
      expect(harness.updateOwnerIdentity).toHaveBeenLastCalledWith({
        expectedRevision: 7,
        ownerUsername: "CurrentOwner",
      });
      await screen.findByRole("heading", { name: "Check PCL2" });
    },
  );

  it.each(["success", "failure"] as const)(
    "does not let stale %s cleanup clear a newer pending owner save",
    async (staleOutcome) => {
      const staleUpdate =
        deferred<Awaited<ReturnType<WhiteLilyDesktopApi["updateOwnerIdentity"]>>>();
      const newerUpdate =
        deferred<Awaited<ReturnType<WhiteLilyDesktopApi["updateOwnerIdentity"]>>>();
      const harness = createApiHarness();
      harness.readOwnerIdentity
        .mockResolvedValueOnce({
          revision: 0,
          ownerUsername: null,
          configured: false,
          presence: "unknown",
        })
        .mockResolvedValueOnce({
          revision: 9,
          ownerUsername: "CurrentOwner",
          configured: true,
          presence: "unknown",
        });
      harness.updateOwnerIdentity
        .mockImplementationOnce(() => staleUpdate.promise)
        .mockImplementationOnce(() => newerUpdate.promise);
      const onReady = vi.fn();
      const view = render(
        <OnboardingPage api={harness.api} locale="en" active onReady={onReady} />,
      );
      const user = userEvent.setup();

      await screen.findByRole("heading", { name: "Choose an AI model" });
      await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" });
      await user.type(screen.getByLabelText("Minecraft Java username"), "FirstOwner");
      await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));

      view.rerender(
        <OnboardingPage api={harness.api} locale="en" active={false} onReady={onReady} />,
      );
      await screen.findByRole("heading", { name: "Checking WhiteLily" });
      view.rerender(<OnboardingPage api={harness.api} locale="en" active onReady={onReady} />);
      await screen.findByRole("heading", { name: "Choose an AI model" });
      await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" });
      await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));
      expect(harness.updateOwnerIdentity).toHaveBeenCalledTimes(2);
      expect((screen.getByRole("button", { name: "Saving" }) as HTMLButtonElement).disabled).toBe(
        true,
      );

      await act(async () => {
        if (staleOutcome === "success") {
          staleUpdate.resolve({
            revision: 1,
            ownerUsername: "FirstOwner",
            configured: true,
            presence: "unknown",
          });
          await staleUpdate.promise;
        } else {
          staleUpdate.reject(new Error("OWNER_IDENTITY_WRITE_FAILED: stale private detail"));
          await staleUpdate.promise.catch(() => undefined);
        }
      });

      expect(harness.updateOwnerIdentity).toHaveBeenLastCalledWith({
        expectedRevision: 9,
        ownerUsername: "CurrentOwner",
      });
      expect((screen.getByRole("button", { name: "Saving" }) as HTMLButtonElement).disabled).toBe(
        true,
      );
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).not.toContain("stale private detail");

      newerUpdate.resolve({
        revision: 10,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      });
      await screen.findByRole("heading", { name: "Check PCL2" });
    },
  );

  it("resumes the owner step from a privacy-safe hint without storing a username", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "owner",
        modelPreference: { mode: "automatic" },
      }),
    );
    const harness = createApiHarness();
    render(<App api={harness.api} />);

    expect(
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" }),
    ).toBeTruthy();
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).not.toMatch(
      /ownerUsername|NewOwner/u,
    );
  });

  it("migrates a pre-owner v1 downstream hint back to mandatory owner confirmation", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        locale: "en",
        progressHint: "pcl2",
        modelPreference: { mode: "automatic" },
      }),
    );
    const harness = createApiHarness({
      owner: {
        revision: 0,
        ownerUsername: null,
        configured: false,
        presence: "unknown",
      },
    });
    render(<App api={harness.api} />);

    expect(
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" }),
    ).toBeTruthy();
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1);
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toMatchObject({
      version: 3,
      progressHint: "owner",
    });
  });

  it("keeps the owner input disabled until the authoritative prefill finishes loading", async () => {
    const pending = deferred<Awaited<ReturnType<WhiteLilyDesktopApi["readOwnerIdentity"]>>>();
    const harness = createApiHarness();
    harness.readOwnerIdentity.mockImplementation(() => pending.promise);
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await screen.findByRole("heading", { name: "选择智能模型" });
    await user.click(screen.getByRole("button", { name: "继续确认主人身份" }));

    await screen.findByRole("heading", { name: "谁是白百合的主人？" });
    const input = screen.getByLabelText("Minecraft Java 用户名") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    pending.resolve({
      revision: 3,
      ownerUsername: "ExactOwner",
      configured: true,
      presence: "unknown",
    });
    await waitFor(() => expect(input.disabled).toBe(false));
    expect(input.value).toBe("ExactOwner");
  });

  it("cancels a login intent clicked before the start response and fences the late attempt", async () => {
    const lateAttempt = deferred<Extract<AccountSnapshot, { status: "pending" }>>();
    const harness = createApiHarness({ account: { status: "signed_out" } });
    const startLogin = vi.fn(() => lateAttempt.promise);
    harness.api.startChatGptLogin = startLogin;
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: /ChatGPT/u });
    await user.click(screen.getByRole("button", { name: "English" }));
    await user.click(screen.getByRole("button", { name: "Sign in with system browser" }));
    await user.click(screen.getByRole("button", { name: "Cancel sign-in" }));

    lateAttempt.resolve({
      status: "pending",
      attemptId: "opaque_attempt_1234",
      expiresAt: Date.now() + 60_000,
    });
    await waitFor(() => {
      expect(harness.cancelChatGptLogin).toHaveBeenCalledWith("opaque_attempt_1234");
    });
    expect(screen.getByRole("heading", { name: "Sign in to ChatGPT" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Choose an AI model" })).toBeNull();
    expect(harness.getAccount).toHaveBeenCalledTimes(1);
  });

  it("retires and cancels a known attempt when account polling rejects", async () => {
    const harness = createApiHarness({ account: { status: "signed_out" } });
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: /ChatGPT/u });
    await user.click(screen.getByRole("button", { name: "English" }));
    harness.getAccount.mockRejectedValueOnce(new Error(String.raw`C:\private\poll failure`));
    await user.click(screen.getByRole("button", { name: "Sign in with system browser" }));

    await screen.findByRole("alert");
    expect(harness.cancelChatGptLogin).toHaveBeenCalledWith("opaque_attempt_1234");
    expect(screen.getByRole("button", { name: "Sign in with system browser" })).toBeTruthy();
    expect(document.body.textContent).not.toContain(String.raw`C:\private`);
  });

  it("retires and cancels an attempt whose polling deadline has already expired", async () => {
    const harness = createApiHarness({ account: { status: "signed_out" } });
    harness.api.startChatGptLogin = vi.fn(
      async (): Promise<Extract<AccountSnapshot, { status: "pending" }>> => ({
        status: "pending",
        attemptId: "opaque_attempt_1234",
        expiresAt: Date.now() - 1,
      }),
    );
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: /ChatGPT/u });
    await user.click(screen.getByRole("button", { name: "English" }));
    await user.click(screen.getByRole("button", { name: "Sign in with system browser" }));

    await screen.findByRole("alert");
    expect(harness.cancelChatGptLogin).toHaveBeenCalledWith("opaque_attempt_1234");
    expect(harness.getAccount).toHaveBeenCalledTimes(1);
  });

  it("starts in Chinese, opens the controlled browser login, and advances only after live sign-in", async () => {
    const harness = createApiHarness({
      account: [
        { status: "signed_out" },
        { status: "pending", attemptId: "opaque_attempt_1234", expiresAt: Date.now() + 60_000 },
        { status: "signed_in", auth: "chatgpt" },
      ],
    });
    const user = userEvent.setup();

    render(<App api={harness.api} />);

    expect(await screen.findByRole("heading", { name: "登录 ChatGPT" })).toBeTruthy();
    expect(screen.getAllByText(/系统浏览器/u)).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "在系统浏览器中登录" }));

    expect(harness.startChatGptLogin).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("heading", { name: "选择智能模型" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("opaque_attempt_1234");
    expect(document.body.textContent).not.toMatch(/https?:\/\//u);
  });

  it("keeps the local option available when the ChatGPT account service is down", async () => {
    const harness = createApiHarness();
    harness.getAccount.mockRejectedValue(new Error("private-account-failure"));
    const status = {
      current: "openai",
      next: "openai",
      revision: 0,
      localReady: true,
      hasEnvironmentKey: false,
      canRestart: false,
    } as const;
    const setModelProvider = vi.fn(async () => ({
      ...status,
      next: "local" as const,
      revision: 1,
    }));
    Object.assign(harness.api, { readModelProvider: async () => status, setModelProvider });
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await screen.findByRole("button", { name: "在系统浏览器中登录" });
    expect(document.body.textContent).not.toContain("private-account-failure");
    await user.click(screen.getByRole("radio", { name: "本机 Qwen3 8B" }));
    expect(screen.queryByRole("button", { name: "在系统浏览器中登录" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "保存选择" }));
    expect(setModelProvider).toHaveBeenCalledExactlyOnceWith({
      expectedRevision: 0,
      provider: "local",
    });
    expect(screen.getByText("下次启动使用 本机 Qwen3 8B")).toBeTruthy();
    expect(harness.api.quitApplication).not.toHaveBeenCalled();
    expect(harness.startChatGptLogin).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "退出并稍后重新打开" }));
    expect(harness.api.quitApplication).toHaveBeenCalledOnce();
  });

  it.each(["deepseek", "local"] as const)(
    "automatically connects only through confirmed world binding when using %s without an account",
    async (id) => {
      const harness = createApiHarness({ lan: [lanCandidate], owner: configuredOwner });
      harness.getAccount.mockRejectedValue(new Error("unavailable"));
      const onReady = vi.fn();
      Object.assign(harness.api, {
        readModelProvider: async () => ({
          current: id,
          next: id,
          revision: 1,
          localReady: true,
          hasEnvironmentKey: false,
          canRestart: true,
        }),
        readAutoConnectPreference: async () => ({
          revision: 2,
          enabled: true,
          safetyPreset: "conservative",
        }),
      });
      render(
        <StrictMode>
          <OnboardingPage api={harness.api} locale="en" active onReady={onReady} />
        </StrictMode>,
      );
      await waitFor(() => expect(onReady).toHaveBeenCalledExactlyOnceWith(runningSnapshot));
      expect(harness.getAccount).not.toHaveBeenCalled();
      expect(harness.readOwnerIdentity).toHaveBeenCalledOnce();
      expect(harness.confirmLanCandidate).toHaveBeenCalledExactlyOnceWith(lanCandidate.id);
      expect(harness.api.bindConfirmedWorld).toHaveBeenCalledOnce();
      expect(harness.start).toHaveBeenCalledOnce();
    },
  );

  it("allows a signed-out ChatGPT user to set a protected DeepSeek key and choose the next provider without logging in", async () => {
    const harness = createApiHarness({ account: { status: "signed_out" } });
    const current = {
      current: "openai",
      next: "openai",
      revision: 0,
      localReady: true,
      hasEnvironmentKey: false,
      canRestart: true,
    } as const;
    const setModelProvider = vi.fn(async () => ({
      ...current,
      next: "deepseek" as const,
      revision: 1,
    }));
    const setModelProviderKey = vi.fn(async () => ({ configured: true, available: true }));
    const restartApplication = vi.fn(async () => undefined);
    Object.assign(harness.api, {
      readModelProvider: async () => current,
      setModelProvider,
      restartApplication,
      readModelProviderKey: async () => ({ configured: false, available: true }),
      setModelProviderKey,
      clearModelProviderKey: vi.fn(),
    });
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await user.click(await screen.findByRole("radio", { name: "DeepSeek" }));
    await user.type(
      await screen.findByLabelText("DeepSeek API 密钥"),
      "sk-test-provider-0123456789",
    );
    await user.click(screen.getByRole("button", { name: "保存密钥" }));
    expect(setModelProviderKey).toHaveBeenCalledWith("sk-test-provider-0123456789");
    expect((screen.getByLabelText("DeepSeek API 密钥") as HTMLInputElement).value).toBe("");
    await user.click(screen.getByRole("button", { name: "保存选择" }));
    expect(setModelProvider).toHaveBeenCalledWith({ expectedRevision: 0, provider: "deepseek" });
    expect(await screen.findByText("当前使用 ChatGPT")).toBeTruthy();
    expect(screen.getByText("下次启动使用 DeepSeek")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "重启 WhiteLily" }));
    expect(harness.startChatGptLogin).not.toHaveBeenCalled();
    expect(harness.listModels).not.toHaveBeenCalled();
    expect(restartApplication).not.toHaveBeenCalled();
    expect(JSON.stringify(window.localStorage)).not.toContain("sk-test");
    await user.click(screen.getByRole("button", { name: "重启 WhiteLily" }));
    expect(restartApplication).toHaveBeenCalledTimes(1);
  });

  it.each(["deepseek", "local"] as const)(
    "reaches model selection, identity, confirmed LAN and Home using %s without ChatGPT",
    async (provider) => {
      const harness = createApiHarness({
        status: [stoppedSnapshot, runningSnapshot],
        pcl2: [pcl2Candidate],
        lan: [lanCandidate],
        account: { status: "signed_out" },
      });
      harness.getAccount.mockRejectedValue(new Error("No ChatGPT available"));
      const modelId = provider === "local" ? "qwen3-8b" : "deepseek-chat";
      harness.listModels.mockResolvedValue({
        ...liveCatalog,
        models: [{ ...liveCatalog.models[0]!, id: modelId, displayName: modelId }],
      });
      Object.assign(harness.api, {
        readModelProvider: async () => ({
          current: provider,
          next: provider,
          revision: 1,
          localReady: true,
          hasEnvironmentKey: false,
          canRestart: true,
        }),
        readModelProviderKey: async () => ({ configured: true, available: true }),
      });
      const user = userEvent.setup();
      render(<App api={harness.api} />);
      await user.selectOptions(await screen.findByRole("combobox", { name: "模型" }), modelId);
      expect(harness.selectModel).toHaveBeenCalledWith(expect.objectContaining({ modelId }));
      await user.click(screen.getByRole("button", { name: "继续确认主人身份" }));
      await user.type(await screen.findByLabelText("Minecraft Java 用户名"), "NewOwner");
      await user.click(screen.getByRole("button", { name: "确认主人身份" }));
      await user.click(await screen.findByRole("button", { name: "继续查找局域网世界" }));
      expect(harness.start).not.toHaveBeenCalled();
      await user.click(await screen.findByRole("button", { name: "确认并连接这个候选项" }));
      expect(harness.confirmLanCandidate).toHaveBeenCalledWith("lan_candidate_0001");
      expect(harness.start).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole("heading", { name: "运行概览" })).toBeTruthy();
      expect(harness.getAccount).not.toHaveBeenCalled();
      expect(harness.startChatGptLogin).not.toHaveBeenCalled();
    },
  );

  it("guides an unconfigured DeepSeek launch without a spurious model error or retry", async () => {
    const harness = createApiHarness();
    const user = userEvent.setup();
    Object.assign(harness.api, {
      readModelProvider: async () => ({
        current: "deepseek",
        next: "deepseek",
        revision: 0,
        localReady: true,
        hasEnvironmentKey: false,
        canRestart: true,
      }),
      readModelProviderKey: async () => ({ configured: false, available: true }),
      setModelProviderKey: async () => ({ configured: true, available: true }),
      clearModelProviderKey: vi.fn(),
    });
    render(<App api={harness.api} />);
    const key = await screen.findByLabelText("DeepSeek API 密钥");
    expect(screen.getByText(/也可以选择本机 Qwen3 8B/u)).toBeTruthy();
    expect(harness.listModels).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    await user.type(key, "sk-test-0000");
    await user.click(screen.getByRole("button", { name: "保存密钥" }));
    const restart = await screen.findByRole("button", { name: "重启 WhiteLily" });
    await waitFor(() => expect(document.activeElement).toBe(restart));
    expect(screen.queryByRole("button", { name: "继续确认主人身份" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(harness.start).not.toHaveBeenCalled();
    expect(harness.getAccount).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "retains model retry when a real catalog error occurs and an environment key is %s",
    async (environment) => {
      const harness = createApiHarness();
      const user = userEvent.setup();
      harness.listModels.mockRejectedValueOnce(new Error("MODEL_UNAVAILABLE"));
      Object.assign(harness.api, {
        readModelProvider: async () => ({
          current: "deepseek",
          next: "deepseek",
          revision: 0,
          localReady: true,
          hasEnvironmentKey: environment,
          canRestart: true,
        }),
        readModelProviderKey: async () => ({ configured: !environment, available: true }),
      });
      render(<App api={harness.api} />);
      const retry = await screen.findByRole("button", { name: "重试" });
      expect(screen.getByRole("alert").textContent).toContain("模型列表或所选模型当前不可用");
      await user.click(retry);
      expect(await screen.findByRole("button", { name: "继续确认主人身份" })).toBeTruthy();
      expect(harness.listModels).toHaveBeenCalledTimes(2);
      expect(harness.getAccount).not.toHaveBeenCalled();
    },
  );

  it("fences the previous model after a key change or saved provider switch", async () => {
    const harness = createApiHarness();
    const user = userEvent.setup();
    const initial = {
      current: "deepseek",
      next: "deepseek",
      revision: 1,
      localReady: true,
      hasEnvironmentKey: false,
      canRestart: true,
    };
    Object.assign(harness.api, {
      readModelProvider: async () => initial,
      setModelProvider: async () => ({ ...initial, next: "local", revision: 2 }),
      readModelProviderKey: async () => ({ configured: true, available: true }),
      setModelProviderKey: async () => ({ configured: true, available: true }),
      clearModelProviderKey: vi.fn(),
    });
    render(<App api={harness.api} />);
    await screen.findByRole("button", { name: "继续确认主人身份" });
    await user.type(screen.getByLabelText("DeepSeek API 密钥"), "sk-ui-new-12345678");
    await user.click(screen.getByRole("button", { name: "保存密钥" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "重启 WhiteLily" }));
    expect(screen.queryByRole("button", { name: "继续确认主人身份" })).toBeNull();
    await user.click(screen.getByRole("radio", { name: "本机 Qwen3 8B" }));
    await user.click(screen.getByRole("button", { name: "保存选择" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "重启 WhiteLily" }));
    await user.click(screen.getByRole("radio", { name: "DeepSeek" }));
    expect(screen.queryByRole("button", { name: "继续确认主人身份" })).toBeNull();
    expect(harness.readOwnerIdentity).not.toHaveBeenCalled();
  });

  it("leaves the provider chooser usable when the local catalog is unavailable", async () => {
    const harness = createApiHarness({ account: { status: "signed_out" } });
    harness.listModels.mockRejectedValue(new Error("MODEL_UNAVAILABLE"));
    Object.assign(harness.api, {
      readModelProvider: async () => ({
        current: "local",
        next: "local",
        revision: 1,
        localReady: false,
        hasEnvironmentKey: false,
        canRestart: true,
      }),
    });
    render(<App api={harness.api} />);
    expect(await screen.findByRole("radio", { name: "本机 Qwen3 8B" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "选择智能模型" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "在系统浏览器中登录" })).toBeNull();
    expect(harness.getAccount).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("shows only live service labels and applies model plus reasoning selections", async () => {
    const harness = createApiHarness();
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    const model = screen.getByRole("combobox", { name: "模型" });
    expect(within(model).getByRole("option", { name: "自动选择" })).toBeTruthy();
    expect(within(model).getByRole("option", { name: "GPT Live" })).toBeTruthy();
    expect(within(model).getByRole("option", { name: "GPT Calm" })).toBeTruthy();
    expect(screen.queryByText("gpt-5.6")).toBeNull();

    await user.selectOptions(model, "gpt-live");
    await waitFor(() => {
      expect(harness.selectModel).toHaveBeenCalledWith({
        mode: "explicit",
        modelId: "gpt-live",
        reasoningEffort: "low",
      });
    });
    await user.selectOptions(screen.getByRole("combobox", { name: "推理强度" }), "high");
    await waitFor(() => {
      expect(harness.selectModel).toHaveBeenLastCalledWith({
        mode: "explicit",
        modelId: "gpt-live",
        reasoningEffort: "high",
      });
    });
    expect(screen.getByRole("status").textContent).toContain("GPT Live");
  });

  it("supports automatic selection and never invents a fallback model", async () => {
    const harness = createApiHarness({
      catalog: {
        ...liveCatalog,
        selection: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "low",
          available: true,
        },
      },
    });
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    await user.selectOptions(screen.getByRole("combobox", { name: "模型" }), "automatic");

    await waitFor(() => {
      expect(harness.selectModel).toHaveBeenLastCalledWith({ mode: "automatic" });
    });
    expect(screen.getByRole("status").textContent).toContain("自动选择");
  });

  it("migrates a persisted explicit preference through backend authority", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
    });
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    expect(harness.migrateModelPreference).toHaveBeenCalledWith({
      mode: "explicit",
      modelId: "gpt-live",
      reasoningEffort: "high",
    });
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("GPT Live · high");
  });

  it("lets backend migration replace a missing persisted model with automatic authority", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-removed",
          reasoningEffort: "high",
        },
      }),
    );
    const harness = createApiHarness({
      catalog: {
        ...liveCatalog,
        legacyMigrationCompleted: false,
        selection: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "low",
          available: true,
        },
      },
    });
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    expect(harness.migrateModelPreference).toHaveBeenCalledWith({
      mode: "explicit",
      modelId: "gpt-removed",
      reasoningEffort: "high",
    });
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("自动选择");
    expect(JSON.parse(window.localStorage.getItem("whitelily.onboarding.v1")!)).toEqual({
      version: 3,
      locale: "zh-CN",
      progressHint: "model",
    });
  });

  it("blocks progress when the live account returns no usable models", async () => {
    const harness = createApiHarness({
      catalog: {
        models: [],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      },
    });
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    expect(screen.getByRole("alert").textContent).toContain("模型列表");
    expect(screen.queryByRole("button", { name: "继续检查 PCL2" })).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("shares an in-flight catalog retry even when two clicks arrive before React commits", async () => {
    const retryCatalog = deferred<ModelCatalogSnapshot>();
    const harness = createApiHarness();
    harness.listModels
      .mockResolvedValueOnce({
        models: [],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      })
      .mockImplementationOnce(() => retryCatalog.promise);
    render(<App api={harness.api} />);

    const retry = await screen.findByRole("button", { name: "重试" });
    fireEvent.click(retry);
    fireEvent.click(retry);

    await waitFor(() => expect(harness.listModels).toHaveBeenCalledTimes(2));
    expect((retry as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      retryCatalog.resolve(liveCatalog);
      await retryCatalog.promise;
    });
    expect(await screen.findByRole("combobox", { name: "模型" })).toBeTruthy();
  });

  it("lets a locale-triggered latest catalog intent own UI, storage, step, and final model authority", async () => {
    const older = deferred<ModelCatalogSnapshot>();
    const latest = deferred<ModelCatalogSnapshot>();
    const harness = createApiHarness();
    harness.listModels
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => latest.promise);
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: {
          mode: "explicit",
          modelId: "latest-model",
          reasoningEffort: "high",
        },
      }),
    );
    const user = userEvent.setup();
    render(<App api={harness.api} />);
    await waitFor(() => expect(harness.listModels).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole("button", { name: "English" }));
    await waitFor(() => expect(harness.listModels).toHaveBeenCalledTimes(2));

    await act(async () => {
      latest.resolve({
        models: [
          {
            id: "latest-model",
            displayName: "Latest Service Model",
            supportedReasoningEfforts: ["high"],
          },
        ],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      });
      await latest.promise;
    });
    expect(await screen.findByRole("option", { name: "Latest Service Model" })).toBeTruthy();

    await act(async () => {
      older.resolve({
        models: [
          {
            id: "older-model",
            displayName: "Older Service Model",
            supportedReasoningEfforts: ["low"],
          },
        ],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      });
      await older.promise;
    });

    expect(screen.queryByRole("option", { name: "Older Service Model" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Choose an AI model" })).toBeTruthy();
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem("whitelily.onboarding.v1")!)).toEqual({
      version: 3,
      locale: "en",
      progressHint: "model",
    });
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
  });

  it("does not let a persisted ready hint bypass an empty live model catalog", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "ready",
        modelPreference: null,
      }),
    );
    const harness = createApiHarness({
      catalog: {
        models: [],
        selection: { mode: "automatic" },
        legacyMigrationCompleted: true,
      },
      pcl2: [pcl2Candidate],
    });
    render(<App api={harness.api} />);

    expect(await screen.findByRole("heading", { name: "Choose an AI model" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("model catalog");
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates).not.toHaveBeenCalled();
  });

  it("does not resume past model selection when backend migration fails", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "ready",
        modelPreference: { mode: "automatic" },
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
      pcl2: [pcl2Candidate],
    });
    harness.migrateModelPreference.mockRejectedValue(new Error("MODEL_UNAVAILABLE"));
    render(<App api={harness.api} />);

    expect(await screen.findByRole("heading", { name: "Choose an AI model" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("model catalog");
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates).not.toHaveBeenCalled();
  });

  it("completes null-candidate backend migration before using a resumed downstream hint", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "pcl2",
        modelPreference: null,
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
      owner: {
        revision: 4,
        ownerUsername: "LiveOwner",
        configured: true,
        presence: "offline",
      },
      pcl2: [],
    });
    render(<App api={harness.api} />);

    expect(await screen.findByRole("heading", { name: "Check PCL2" })).toBeTruthy();
    expect(harness.migrateModelPreference).toHaveBeenCalledWith(null);
    expect(harness.selectModel).not.toHaveBeenCalled();
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1);
    expect(harness.migrateModelPreference.mock.invocationCallOrder[0]).toBeLessThan(
      harness.readOwnerIdentity.mock.invocationCallOrder[0]!,
    );
    await waitFor(() => expect(harness.discoverPcl2).toHaveBeenCalledTimes(1));
  });

  it.each([
    [
      "pcl2",
      "configured",
      {
        revision: 4,
        ownerUsername: "LiveOwner",
        configured: true,
        presence: "offline",
      },
      "Check PCL2",
      null,
    ],
    [
      "lan",
      "configured",
      {
        revision: 4,
        ownerUsername: "LiveOwner",
        configured: true,
        presence: "offline",
      },
      "Connect to a LAN world",
      null,
    ],
    [
      "ready",
      "configured",
      {
        revision: 4,
        ownerUsername: "LiveOwner",
        configured: true,
        presence: "offline",
      },
      "Connect to a LAN world",
      null,
    ],
    [
      "pcl2",
      "unconfigured",
      {
        revision: 5,
        ownerUsername: null,
        configured: false,
        presence: "unknown",
      },
      "Who should WhiteLily listen to?",
      null,
    ],
    [
      "lan",
      "unconfigured",
      {
        revision: 5,
        ownerUsername: null,
        configured: false,
        presence: "unknown",
      },
      "Who should WhiteLily listen to?",
      null,
    ],
    [
      "ready",
      "unconfigured",
      {
        revision: 5,
        ownerUsername: null,
        configured: false,
        presence: "unknown",
      },
      "Who should WhiteLily listen to?",
      null,
    ],
    [
      "pcl2",
      "config-invalid",
      new Error(
        `OWNER_IDENTITY_CONFIG_INVALID: ${privateWindowsPath("PrivateOwner", "config.toml")}`,
      ),
      "Who should WhiteLily listen to?",
      "WhiteLily's owner configuration is invalid. Repair the config, then try again.",
    ],
    [
      "lan",
      "config-invalid",
      new Error(
        `OWNER_IDENTITY_CONFIG_INVALID: ${privateWindowsPath("PrivateOwner", "config.toml")}`,
      ),
      "Who should WhiteLily listen to?",
      "WhiteLily's owner configuration is invalid. Repair the config, then try again.",
    ],
    [
      "ready",
      "config-invalid",
      new Error(
        `OWNER_IDENTITY_CONFIG_INVALID: ${privateWindowsPath("PrivateOwner", "config.toml")}`,
      ),
      "Who should WhiteLily listen to?",
      "WhiteLily's owner configuration is invalid. Repair the config, then try again.",
    ],
    [
      "pcl2",
      "rejected",
      new Error(`ECONNREFUSED: ${privateWindowsPath("PrivateOwner", "owner-name")}`),
      "Who should WhiteLily listen to?",
      "The WhiteLily core is unavailable. Restart WhiteLily, then try again.",
    ],
    [
      "lan",
      "rejected",
      new Error(`ECONNREFUSED: ${privateWindowsPath("PrivateOwner", "owner-name")}`),
      "Who should WhiteLily listen to?",
      "The WhiteLily core is unavailable. Restart WhiteLily, then try again.",
    ],
    [
      "ready",
      "rejected",
      new Error(`ECONNREFUSED: ${privateWindowsPath("PrivateOwner", "owner-name")}`),
      "Who should WhiteLily listen to?",
      "The WhiteLily core is unavailable. Restart WhiteLily, then try again.",
    ],
  ] as const)(
    "gates the v2 $0 hint on a $1 live owner snapshot",
    async (progressHint, _ownerState, owner, expectedHeading, expectedGuidance) => {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({
          version: 2,
          locale: "en",
          progressHint,
          modelPreference: { mode: "automatic" },
        }),
      );
      const harness = createApiHarness({
        owner,
        pcl2: [pcl2Candidate],
        lan: [lanCandidate],
      });
      render(<App api={harness.api} />);

      expect(await screen.findByRole("heading", { name: expectedHeading })).toBeTruthy();
      expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1);
      if (expectedGuidance === null) {
        expect(screen.queryByRole("alert")).toBeNull();
      } else {
        expect(screen.getByRole("alert").textContent).toBe(expectedGuidance);
      }

      if (_ownerState === "configured") {
        await waitFor(() => {
          expect(harness.discoverPcl2).toHaveBeenCalledTimes(1);
          expect(harness.detectLanCandidates).toHaveBeenCalledTimes(
            progressHint === "pcl2" ? 0 : 1,
          );
        });
      } else {
        expect(harness.discoverPcl2).not.toHaveBeenCalled();
        expect(harness.detectLanCandidates).not.toHaveBeenCalled();
        expect(JSON.parse(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!)).toMatchObject({
          progressHint: "owner",
        });
      }

      const stored = window.localStorage.getItem(ONBOARDING_STORAGE_KEY)!;
      expect(stored).not.toMatch(/ownerUsername|LiveOwner|PrivateOwner|owner-name/u);
      expect(document.body.textContent).not.toMatch(/PrivateOwner|owner-name/u);
    },
  );

  it("does not let an older locale-triggered owner read override newer live authority", async () => {
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "pcl2",
        modelPreference: { mode: "automatic" },
      }),
    );
    const staleOwnerRead =
      deferred<Awaited<ReturnType<WhiteLilyDesktopApi["readOwnerIdentity"]>>>();
    const harness = createApiHarness({ pcl2: [pcl2Candidate] });
    harness.readOwnerIdentity
      .mockImplementationOnce(() => staleOwnerRead.promise)
      .mockResolvedValueOnce({
        revision: 8,
        ownerUsername: null,
        configured: false,
        presence: "unknown",
      });
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await waitFor(() => expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "English" }));
    expect(
      await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" }),
    ).toBeTruthy();
    expect(harness.readOwnerIdentity).toHaveBeenCalledTimes(2);

    await act(async () => {
      staleOwnerRead.resolve({
        revision: 7,
        ownerUsername: "StaleOwner",
        configured: true,
        presence: "offline",
      });
      await staleOwnerRead.promise;
    });

    expect(screen.getByRole("heading", { name: "Who should WhiteLily listen to?" })).toBeTruthy();
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(ONBOARDING_STORAGE_KEY)).not.toMatch(
      /ownerUsername|StaleOwner/u,
    );
  });

  it("retries a failed migration before allowing a later live selection", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "zh-CN",
        progressHint: "model",
        modelPreference: { mode: "automatic" },
      }),
    );
    const harness = createApiHarness({
      catalog: { ...liveCatalog, legacyMigrationCompleted: false },
    });
    harness.migrateModelPreference.mockRejectedValueOnce(new Error("MODEL_UNAVAILABLE"));
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    expect(screen.getByRole("alert").textContent).toContain("模型列表");
    await user.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("combobox", { name: "模型" });
    await user.selectOptions(screen.getByRole("combobox", { name: "模型" }), "gpt-live");

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("status").textContent).toContain("GPT Live");
  });

  it("keeps a changed locale when later progress hints are persisted", async () => {
    const harness = createApiHarness({ pcl2: [] });
    const user = userEvent.setup();
    render(<App api={harness.api} />);

    await screen.findByRole("heading", { name: "选择智能模型" });
    await user.click(screen.getByRole("button", { name: "English" }));
    await user.click(screen.getByRole("button", { name: "Continue to owner identity" }));
    await screen.findByRole("heading", { name: "Who should WhiteLily listen to?" });
    await user.type(screen.getByLabelText("Minecraft Java username"), "NewOwner");
    await user.click(screen.getByRole("button", { name: "Confirm owner identity" }));
    await screen.findByRole("heading", { name: "Check PCL2" });

    expect(JSON.parse(window.localStorage.getItem("whitelily.onboarding.v1")!)).toMatchObject({
      locale: "en",
      progressHint: "pcl2",
    });
  });

  it("explains how to install or start PCL2 without accepting an executable path", async () => {
    const harness = createApiHarness({ pcl2: [] });
    await reachPcl2(harness);

    expect(await screen.findByText("未发现 Plain Craft Launcher 2")).toBeTruthy();
    expect(screen.getByText(/请自行安装或启动 PCL2/u)).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /浏览|选择路径/u })).toBeNull();
  });

  it("shows LAN instructions and public candidate details without connecting automatically", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate, unknownLanCandidate],
    });
    await reachLan(harness);

    expect(screen.getByText(/请先用 PCL2 启动 Minecraft Java/u)).toBeTruthy();
    expect(screen.getByText(/白百合会自动检测/u)).toBeTruthy();
    expect(screen.getByText(/白百合会自动检测/u).textContent).not.toContain("然后刷新");
    expect(await screen.findAllByText("检测到本机 Minecraft 实例")).toHaveLength(2);
    expect(screen.getByText("Minecraft 1.21.5")).toBeTruthy();
    expect(screen.getByText(/无法确认 Minecraft 版本/u)).toBeTruthy();
    const [verifiedAction, unknownAction] = screen.getAllByRole("button", {
      name: "确认并连接这个候选项",
    });
    expect(verifiedAction.getAttribute("aria-describedby")).toBeTruthy();
    expect(unknownAction.getAttribute("aria-describedby")).toBeTruthy();
    expect(verifiedAction.getAttribute("aria-describedby")).not.toBe(
      unknownAction.getAttribute("aria-describedby"),
    );
    expect(document.body.textContent).not.toContain("lan_candidate_0001");
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    expect(translate("zh-CN", "minecraft.components.state.instance_unsupported")).toBe(
      "这个候选项不是已验证的 PCL2 Fabric 1.21.5 实例，无法安装组件。",
    );
  });

  it("keeps an installed outdated Bridge actionable only on a verified instance", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "bridge_version_unsupported",
        bridgeInstalled: true,
        bridgeActive: false,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    expect(screen.getByText("Current verified PCL2 Fabric 1.21.5 instance")).toBeTruthy();
    expect(
      screen.getByText(
        "The installed WhiteLily Bridge version must be updated for Minecraft 1.21.5.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install in this PCL2 instance" })).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Confirm and connect to this candidate",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("loads component status automatically but keeps ready behind a separate explicit confirmation", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    const confirm = screen.getByRole("button", {
      name: "Confirm and connect to this candidate",
    });
    expect(harness.getMinecraftComponentStatus).toHaveBeenCalledWith("lan_candidate_0001");
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("51321");
    expect(document.body.textContent).not.toContain("lan_candidate_0001");
    expect(document.body.textContent).not.toMatch(/[a-f0-9]{64}/u);
    expect(document.body.textContent).not.toContain(String.raw`C:\Private`);

    fireEvent.click(confirm);
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.confirmLanCandidate).toHaveBeenCalledWith("lan_candidate_0001");
    expect(harness.start).toHaveBeenCalledTimes(1);
  });

  it.each(["1.20.1", "1.18.2"])(
    "shows version %s without inspecting or writing 1.21.5 components",
    async (version) => {
      const harness = createApiHarness({
        pcl2: [pcl2Candidate],
        lan: [{ ...lanCandidate, version }],
        confirm: { status: "confirmed", port: lanCandidate.port, version, confirmedAt: Date.now() },
      });
      await reachLan(harness);
      const action = await screen.findByRole("button", { name: "确认并连接这个候选项" });
      expect(screen.getByText("Minecraft " + version)).toBeTruthy();
      expect(harness.getMinecraftComponentStatus).not.toHaveBeenCalled();
      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      if (version === "1.20.1") {
        expect(screen.getByText(/基础兼容模式仅支持手动连接/u)).toBeTruthy();
        fireEvent.click(action);
        await waitFor(() => expect(harness.start).toHaveBeenCalledOnce());
        expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
      } else {
        expect(screen.getByText(/暂不支持这个版本/u)).toBeTruthy();
        expect((action as HTMLButtonElement).disabled).toBe(true);
      }
      expect(harness.installMinecraftComponents).not.toHaveBeenCalled();
    },
  );

  it("requires manual confirmation for a basic release and rejects a changed version before binding", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      owner: configuredOwner,
      lan: [{ ...lanCandidate, version: "1.20.1" }],
    });
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "standard",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await flushComponentUi();
    expect(harness.confirmLanCandidate).toHaveBeenCalledOnce();
    expect(harness.api.bindConfirmedWorld).not.toHaveBeenCalled();
    expect(harness.api.updateSafetyProfile).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("keeps an unsupported or unknown candidate non-actionable without calling it verified", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [unknownLanCandidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "bridge_version_unsupported",
        bridgeInstalled: false,
        bridgeActive: false,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    expect(screen.getByText(/The Minecraft version could not be verified/u)).toBeTruthy();
    expect(harness.getMinecraftComponentStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Current verified PCL2 Fabric 1.21.5 instance")).toBeNull();
    expect(screen.queryByRole("button", { name: "Install in this PCL2 instance" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Confirm and connect to this verified instance" }),
    ).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "Confirm and connect to this candidate",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("shows safe guidance when the initial Prism component check fails", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: { revision: 1, ownerUsername: "CurrentOwner", configured: true, presence: "unknown" },
    });
    harness.getMinecraftComponentStatus.mockRejectedValue(
      new Error("Remote error: MINECRAFT_PRISM_INSTANCE_UNVERIFIED private-path"),
    );
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    expect(screen.getByText(/game directory in Prism/u)).toBeTruthy();
    expect(document.body.textContent).not.toContain("private-path");
    expect(document.body.textContent).not.toContain("MINECRAFT_PRISM_INSTANCE_UNVERIFIED");
    expect(screen.queryByRole("button", { name: "Install in this PCL2 instance" })).toBeNull();
    const confirm = screen.getByRole("button", {
      name: "Confirm and connect to this candidate",
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
  });

  it.each(["bridge_not_installed", "avatar_not_installed", "ready"] as const)(
    "keeps Prism %s read-only and requires active Bridge for confirmation",
    async (state) => {
      const active = state !== "bridge_not_installed";
      const harness = createApiHarness({
        pcl2: [pcl2Candidate],
        lan: [lanCandidate],
        owner: {
          revision: 1,
          ownerUsername: "CurrentOwner",
          configured: true,
          presence: "unknown",
        },
        componentStatus: {
          state,
          managedByPrism: true,
          bridgeInstalled: active,
          bridgeActive: active,
          avatarInstalled: state === "ready",
          restartRequired: false,
        },
      });
      await resumeLanWithFakeTimers(harness);
      await flushComponentUi();
      expect(screen.getByText(/Managed by Prism/u)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Install in this PCL2 instance" })).toBeNull();
      expect(screen.queryByRole("checkbox", { name: "WhiteLily Bridge" })).toBeNull();
      expect(screen.queryByRole("checkbox", { name: "WhiteLily Avatar" })).toBeNull();
      const confirm = screen.getByRole("button", {
        name: "Confirm and connect to this candidate",
      }) as HTMLButtonElement;
      expect(confirm.disabled).toBe(!active);
      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      expect(harness.installMinecraftComponents).not.toHaveBeenCalled();
    },
  );

  it("defaults missing Bridge to checked Bridge and Avatar installation without confirming or starting", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "bridge_not_installed",
        bridgeInstalled: false,
        bridgeActive: false,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    const bridge = screen.getByRole("checkbox", { name: "WhiteLily Bridge" });
    const avatar = screen.getByRole("checkbox", { name: "WhiteLily Avatar" });
    expect((bridge as HTMLInputElement).checked).toBe(true);
    expect((avatar as HTMLInputElement).checked).toBe(true);
    fireEvent.click(avatar);
    fireEvent.click(screen.getByRole("button", { name: "Install in this PCL2 instance" }));
    await flushComponentUi();

    expect(harness.installMinecraftComponents).toHaveBeenCalledWith("lan_candidate_0001", [
      "bridge",
    ]);
    expect(screen.getByText("Restart Minecraft before confirming this LAN world.")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Confirm and connect to this candidate",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("lets a refreshed candidate generation own status when the prior request completes late", async () => {
    const staleStatus = deferred<MinecraftComponentStatus>();
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], [lanCandidate]],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "avatar_not_installed",
        bridgeInstalled: true,
        bridgeActive: true,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    harness.getMinecraftComponentStatus.mockImplementationOnce(() => staleStatus.promise);
    await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    for (
      let attempt = 0;
      attempt < 20 && harness.getMinecraftComponentStatus.mock.calls.length < 2;
      attempt += 1
    ) {
      await flushComponentUi();
    }
    expect(harness.getMinecraftComponentStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/WhiteLily Avatar is optional/u)).toBeTruthy();

    staleStatus.resolve({
      state: "ready",
      bridgeInstalled: true,
      bridgeActive: true,
      avatarInstalled: true,
      restartRequired: false,
    });
    await act(async () => {
      await staleStatus.promise;
    });
    expect(screen.getByText(/WhiteLily Avatar is optional/u)).toBeTruthy();
  });

  it("fences late component status and install completions after candidate expiry", async () => {
    const lateStatus = deferred<MinecraftComponentStatus>();
    const lateInstall = deferred<MinecraftComponentStatus>();
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], []],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "bridge_not_installed",
        bridgeInstalled: false,
        bridgeActive: false,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    harness.getMinecraftComponentStatus.mockImplementationOnce(() => lateStatus.promise);
    const view = await resumeLanWithFakeTimers(harness);
    await flushComponentUi();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    lateStatus.resolve({
      state: "ready",
      bridgeInstalled: true,
      bridgeActive: true,
      avatarInstalled: true,
      restartRequired: false,
    });
    await act(async () => {
      await lateStatus.promise;
    });
    expect(
      screen.queryByRole("button", { name: "Confirm and connect to this candidate" }),
    ).toBeNull();

    view.unmount();
    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({ version: 3, locale: "en", progressHint: "lan" }),
    );
    const second = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], []],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
      componentStatus: {
        state: "bridge_not_installed",
        bridgeInstalled: false,
        bridgeActive: false,
        avatarInstalled: false,
        restartRequired: false,
      },
    });
    second.installMinecraftComponents.mockImplementationOnce(() => lateInstall.promise);
    render(<OnboardingPage api={second.api} locale="en" active onReady={vi.fn()} />);
    await flushComponentUi();
    const install = screen.getByRole("button", { name: "Install in this PCL2 instance" });
    fireEvent.click(install);
    await flushComponentUi();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    lateInstall.resolve({
      state: "ready",
      bridgeInstalled: true,
      bridgeActive: true,
      avatarInstalled: true,
      restartRequired: false,
    });
    await act(async () => {
      await lateInstall.promise;
    });
    expect(
      screen.queryByRole("button", { name: "Confirm and connect to this candidate" }),
    ).toBeNull();
    expect(second.confirmLanCandidate).not.toHaveBeenCalled();
    expect(second.start).not.toHaveBeenCalled();
  });

  it("polls after an empty LAN scan, reveals a later candidate, then waits for explicit confirmation", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[], [lanCandidate]],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    await resumeLanWithFakeTimers(harness);
    await act(async () => {
      await Promise.resolve();
    });

    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Detected local Minecraft instance")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Detected local Minecraft instance")).toBeTruthy();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
  });

  it("expires a visible LAN candidate and refreshes its authority before a later confirmation", async () => {
    const observedAt = Date.now();
    let scan = 0;
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    harness.detectLanCandidates.mockImplementation(async () => {
      scan += 1;
      const current = observedAt + (scan - 1) * 60_000;
      return [
        {
          ...lanCandidate,
          id: `lan_candidate_${String(scan).padStart(4, "0")}`,
          observedAt: current,
          expiresAt: current + 60_000,
        },
      ];
    });
    await resumeLanWithFakeTimers(harness);

    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });

    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and connect to this candidate" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.confirmLanCandidate).toHaveBeenCalledWith("lan_candidate_0002");
  });

  it("throttles repeated scans when the backend returns an already invalid candidate", async () => {
    const now = Date.now();
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    harness.detectLanCandidates.mockResolvedValue([
      {
        ...lanCandidate,
        observedAt: now - 60_000,
        expiresAt: now,
      },
    ]);
    await resumeLanWithFakeTimers(harness);

    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Detected local Minecraft instance")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("never overlaps a slow background scan with a timer or manual refresh", async () => {
    const first = deferred<readonly LanCandidate[]>();
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    harness.detectLanCandidates
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([lanCandidate]);
    await resumeLanWithFakeTimers(harness);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
    expect((screen.getByRole("button", { name: "Refreshing" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Refreshing" }));
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);

    first.resolve([]);
    await act(async () => {
      await first.promise;
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Detected local Minecraft instance")).toBeTruthy();
  });

  it("cancels LAN polling and fences a late result when onboarding becomes inactive", async () => {
    const late = deferred<readonly LanCandidate[]>();
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    harness.detectLanCandidates.mockImplementationOnce(() => late.promise);
    const view = await resumeLanWithFakeTimers(harness);

    view.rerender(
      <OnboardingPage api={harness.api} locale="en" active={false} onReady={vi.fn()} />,
    );
    late.resolve([lanCandidate]);
    await act(async () => {
      await late.promise;
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(screen.queryByText("Detected local Minecraft instance")).toBeNull();
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
  });

  it("clears its active LAN poll timer on unmount", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    const view = await resumeLanWithFakeTimers(harness);
    await act(async () => {
      await Promise.resolve();
    });
    const timersBeforeUnmount = vi.getTimerCount();
    expect(timersBeforeUnmount).toBeGreaterThan(0);

    view.unmount();
    expect(vi.getTimerCount()).toBeLessThan(timersBeforeUnmount);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
  });

  it("keeps detecting after the fast-scan window and finds a later candidate without manual refresh", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [...Array.from({ length: 60 }, () => [] as readonly LanCandidate[]), [lanCandidate]],
      owner: {
        revision: 1,
        ownerUsername: "CurrentOwner",
        configured: true,
        presence: "unknown",
      },
    });
    await resumeLanWithFakeTimers(harness);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(60);
    expect(screen.queryByText("Detected local Minecraft instance")).toBeNull();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(60);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(61);
    expect(screen.getByText("Detected local Minecraft instance")).toBeTruthy();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });

  it("connects only after an explicit candidate confirmation and enters Home only when running", async () => {
    const harness = createApiHarness({
      status: [stoppedSnapshot, runningSnapshot],
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      start: runningSnapshot,
    });
    const user = userEvent.setup();
    await reachLan(harness);

    await user.click(await screen.findByRole("button", { name: "确认并连接这个候选项" }));

    expect(harness.confirmLanCandidate).toHaveBeenCalledWith("lan_candidate_0001");
    expect(harness.start).toHaveBeenCalledTimes(1);
    const homeHeading = await screen.findByRole("heading", { level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(homeHeading));
    expect(await screen.findByRole("heading", { name: "运行概览" })).toBeTruthy();
  });

  it("refreshes an expired candidate and requires another explicit click", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], []],
      confirm: new Error("LAN_CANDIDATE_EXPIRED private://config"),
    });
    const user = userEvent.setup();
    await reachLan(harness);

    await user.click(await screen.findByRole("button", { name: "确认并连接这个候选项" }));

    expect(
      await screen.findByText("候选已过期。请重新开放 LAN，白百合会继续自动检测；也可手动刷新。"),
    ).toBeTruthy();
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: /确认并连接/u })).toBeNull();
    expect(document.body.textContent).not.toContain("private://config");
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("refreshes after a confirmed candidate fails to start and does not reuse its authority", async () => {
    const harness = createApiHarness({
      pcl2: [pcl2Candidate],
      lan: [[lanCandidate], []],
      start: new Error("MINECRAFT_CONNECT_FAILED private://config"),
    });
    const user = userEvent.setup();
    await reachLan(harness);

    await user.click(await screen.findByRole("button", { name: "确认并连接这个候选项" }));

    expect(
      await screen.findByText("无法连接 Minecraft，请确认世界仍开放 LAN 后重试。"),
    ).toBeTruthy();
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: /确认并连接/u })).toBeNull();
    expect(document.body.textContent).not.toContain("private://config");
  });

  it("preserves the confirmed LAN candidate and retries action readiness with a fresh runtime", async () => {
    const secret = `${privateWindowsPath("Private", "codex-workspace")} token=secret raw MCP body`;
    const harness = createApiHarness({
      status: [stoppedSnapshot, runningSnapshot],
      pcl2: [pcl2Candidate],
      lan: [lanCandidate],
      start: [new Error(`MCP_READINESS_TIMEOUT ${secret}`), runningSnapshot],
    });
    const user = userEvent.setup();
    await reachLan(harness);

    await user.click(await screen.findByRole("button", { name: "确认并连接这个候选项" }));

    expect(await screen.findByText("Minecraft 动作组件响应超时。")).toBeTruthy();
    expect(screen.getByText("检测到本机 Minecraft 实例")).toBeTruthy();
    expect(harness.confirmLanCandidate).toHaveBeenCalledTimes(1);
    expect(harness.detectLanCandidates).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain(secret);

    await user.click(screen.getByRole("button", { name: "重试动作组件" }));

    expect(harness.start).toHaveBeenCalledTimes(2);
    expect(harness.confirmLanCandidate).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("heading", { name: "运行概览" })).toBeTruthy();
  });

  it("moves focus to each new step heading for keyboard and screen-reader users", async () => {
    const harness = createApiHarness();
    render(<App api={harness.api} />);

    const heading = await screen.findByRole("heading", { name: "选择智能模型" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("treats persisted progress as a hint and never bypasses live account validation", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 2,
        locale: "en",
        progressHint: "ready",
        modelPreference: {
          mode: "explicit",
          modelId: "gpt-live",
          reasoningEffort: "high",
        },
      }),
    );
    const harness = createApiHarness({ account: { status: "signed_out" } });

    render(<App api={harness.api} />);

    expect(await screen.findByRole("heading", { name: "Sign in to ChatGPT" })).toBeTruthy();
    expect(harness.getAccount).toHaveBeenCalled();
    expect(harness.discoverPcl2).not.toHaveBeenCalled();
    expect(harness.detectLanCandidates).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
  });

  it("skips the login step when a key-based provider already serves a model catalog", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({ version: 2, locale: "en" }),
    );
    const harness = createApiHarness({ account: { status: "signed_out" } });
    harness.listModels.mockResolvedValue({
      ...liveCatalog,
      models: [
        {
          id: "deepseek-chat",
          displayName: "DeepSeek Chat",
          supportedReasoningEfforts: ["medium"],
        },
      ],
    });

    render(<App api={harness.api} />);

    await waitFor(() => expect(harness.listModels).toHaveBeenCalled());
    expect(screen.queryByRole("heading", { name: "Sign in to ChatGPT" })).toBeNull();
    expect(harness.getAccount).toHaveBeenCalled();
  });

  it("clears corrupt or oversized progress instead of trusting it", async () => {
    window.localStorage.setItem(
      "whitelily.onboarding.v1",
      JSON.stringify({
        version: 1,
        locale: "zh-CN",
        progressHint: "ready",
        candidateId: "lan_candidate_0001",
        lanPort: 51_321,
        padding: "x".repeat(4_096),
      }),
    );
    const harness = createApiHarness({ account: { status: "signed_out" } });

    render(<App api={harness.api} />);
    await screen.findByRole("heading", { name: "登录 ChatGPT" });

    expect(JSON.parse(window.localStorage.getItem("whitelily.onboarding.v1")!)).toEqual({
      version: 3,
      locale: "zh-CN",
      progressHint: "login",
    });
    expect(window.localStorage.getItem("whitelily.onboarding.v1")).not.toContain(
      "lan_candidate_0001",
    );
  });

  it.each([
    { button: "Emergency stop", command: "emergencyStop", reason: "emergency_stop" },
    { button: "Stop companion", command: "stop", reason: "owner_stop" },
  ] as const)(
    "does not automatically restart after $button with startup auto-connect enabled",
    async ({ button, command, reason }) => {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({ version: 3, locale: "en", progressHint: "lan" }),
      );
      const harness = createApiHarness({ status: runningSnapshot, owner: configuredOwner });
      const listeners = new Set<(event: DesktopRendererEvent) => void>();
      let current = runningSnapshot;
      Object.assign(harness.api, {
        status: vi.fn(async () => current),
        subscribeRuntime: (listener: (event: DesktopRendererEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        readAutoConnectPreference: vi.fn(async () => ({
          revision: 1,
          enabled: true,
          safetyPreset: "conservative",
        })),
        setAutoConnectPreference: vi.fn(),
      });
      harness.detectLanCandidates.mockImplementation(async () => [
        {
          ...lanCandidate,
          observedAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        },
      ]);
      vi.mocked(harness.api[command]).mockImplementation(async () => {
        current = { ...stoppedSnapshot, revision: 30 };
        for (const listener of [...listeners])
          listener({ kind: "connection_invalidated", reason, revision: 30, snapshot: current });
        return current;
      });
      harness.start.mockImplementation(async () => {
        current = { ...runningSnapshot, revision: current.revision + 10 };
        return current;
      });
      const view = render(<App api={harness.api} />);
      const user = userEvent.setup();
      await screen.findByRole("heading", { name: "Runtime overview" });
      await user.click(screen.getByRole("button", { name: button }));
      await waitFor(() => expect(harness.getMinecraftComponentStatus).toHaveBeenCalled());
      await flushComponentUi();

      expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
      expect(harness.start).not.toHaveBeenCalled();
      expect(screen.getByRole("heading", { name: "Connect to a LAN world" })).toBeTruthy();
      expect(
        (screen.getByRole("checkbox", { name: /Automatically connect/ }) as HTMLInputElement)
          .checked,
      ).toBe(true);
      expect(harness.api.setAutoConnectPreference).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "Refresh" }));
      await flushComponentUi();
      expect(harness.start).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole("button", { name: "Confirm and connect to this candidate" }),
      );
      await screen.findByRole("heading", { name: "Runtime overview" });
      expect(harness.start).toHaveBeenCalledTimes(1);
      view.unmount();

      current = { ...stoppedSnapshot, revision: 50 };
      render(
        <StrictMode>
          <App api={harness.api} />
        </StrictMode>,
      );
      await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(2));
      await screen.findByRole("heading", { name: "Runtime overview" });
      expect(harness.api.setAutoConnectPreference).not.toHaveBeenCalled();
    },
  );

  it.each([
    { stage: "component", reason: "owner_stop" },
    { stage: "component", reason: "emergency_stop" },
    { stage: "component", reason: "world_changed" },
    { stage: "profile", reason: "owner_stop" },
    { stage: "profile", reason: "emergency_stop" },
    { stage: "profile", reason: "world_changed" },
    { stage: "start", reason: "owner_stop" },
    { stage: "start", reason: "emergency_stop" },
    { stage: "start", reason: "world_changed" },
  ] as const)(
    "fences startup auto-connect on $reason while awaiting $stage",
    async ({ stage, reason }) => {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({ version: 3, locale: "en", progressHint: "lan" }),
      );
      const harness = createApiHarness({ lan: [lanCandidate], owner: configuredOwner });
      const listeners = new Set<(event: DesktopRendererEvent) => void>();
      const component = deferred<MinecraftComponentStatus>();
      const profile =
        deferred<Awaited<ReturnType<NonNullable<WhiteLilyDesktopApi["readWorldProfile"]>>>>();
      const started = deferred<RuntimeSnapshot>();
      const lateHomeStatus = deferred<RuntimeSnapshot>();
      Object.assign(harness.api, {
        subscribeRuntime: (listener: (event: DesktopRendererEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        readAutoConnectPreference: vi.fn(async () => ({
          revision: 1,
          enabled: true,
          safetyPreset: "conservative",
        })),
        setAutoConnectPreference: vi.fn(),
      });
      if (stage === "component")
        harness.getMinecraftComponentStatus.mockImplementationOnce(() => component.promise);
      if (stage === "profile")
        vi.mocked(harness.api.readWorldProfile!).mockImplementationOnce(() => profile.promise);
      if (stage === "start") harness.start.mockImplementationOnce(() => started.promise);
      render(<App api={harness.api} />);
      await waitFor(() =>
        expect(
          stage === "component"
            ? harness.getMinecraftComponentStatus
            : stage === "profile"
              ? harness.api.readWorldProfile
              : harness.start,
        ).toHaveBeenCalledTimes(1),
      );
      vi.mocked(harness.api.status).mockImplementation(() => lateHomeStatus.promise);
      act(() => {
        for (const listener of [...listeners])
          listener({
            kind: "connection_invalidated",
            reason,
            revision: 30,
            snapshot: { ...stoppedSnapshot, revision: 30 },
          });
      });
      await act(async () => {
        if (stage === "component")
          component.resolve({
            state: "ready",
            bridgeInstalled: true,
            bridgeActive: true,
            avatarInstalled: true,
            restartRequired: false,
          });
        if (stage === "profile")
          profile.resolve({
            schemaVersion: 1,
            revision: 0,
            updatedAt: "2026-10-13T00:00:00.000Z",
            value: null,
          });
        if (stage === "start") started.resolve(runningSnapshot);
      });
      await flushComponentUi();
      expect(harness.start).toHaveBeenCalledTimes(stage === "start" ? 1 : 0);
      expect(harness.confirmLanCandidate).toHaveBeenCalledTimes(stage === "start" ? 1 : 0);
      expect(screen.queryByRole("heading", { name: "Runtime overview" })).toBeNull();
      expect(screen.getByRole("heading", { name: "Connect to a LAN world" })).toBeTruthy();
      expect(harness.api.setAutoConnectPreference).not.toHaveBeenCalled();
    },
  );

  it("cancels an awaiting automatic confirmation when its allowance is revoked", async () => {
    const harness = createApiHarness({ lan: [lanCandidate], owner: configuredOwner });
    const profile =
      deferred<Awaited<ReturnType<NonNullable<WhiteLilyDesktopApi["readWorldProfile"]>>>>();
    Object.assign(harness.api, {
      readAutoConnectPreference: vi.fn(async () => ({
        revision: 1,
        enabled: true,
        safetyPreset: "conservative",
      })),
      setAutoConnectPreference: vi.fn(),
    });
    vi.mocked(harness.api.readWorldProfile!).mockImplementationOnce(() => profile.promise);
    const onReady = vi.fn();
    const view = render(<OnboardingPage api={harness.api} locale="en" active onReady={onReady} />);
    await waitFor(() => expect(harness.api.readWorldProfile).toHaveBeenCalledTimes(1));
    view.rerender(
      <OnboardingPage
        api={harness.api}
        locale="en"
        active
        automaticConnectionAllowed={false}
        onReady={onReady}
      />,
    );
    await act(async () =>
      profile.resolve({
        schemaVersion: 1,
        revision: 0,
        updatedAt: "2026-10-13T00:00:00.000Z",
        value: null,
      }),
    );
    await flushComponentUi();
    expect(harness.confirmLanCandidate).not.toHaveBeenCalled();
    expect(harness.start).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "WhiteLily is ready" })).toBeNull();
  });

  it.each(["conservative", "standard"] as const)(
    "preserves startup auto-connect for %s across world_rebinding notifications",
    async (safetyPreset) => {
      window.localStorage.setItem(
        ONBOARDING_STORAGE_KEY,
        JSON.stringify({ version: 3, locale: "en", progressHint: "lan" }),
      );
      const harness = createApiHarness({ lan: [lanCandidate], owner: configuredOwner });
      const listeners = new Set<(event: DesktopRendererEvent) => void>();
      let current = stoppedSnapshot;
      Object.assign(harness.api, {
        status: vi.fn(async () => current),
        subscribeRuntime: (listener: (event: DesktopRendererEvent) => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        readAutoConnectPreference: vi.fn(async () => ({
          revision: 1,
          enabled: true,
          safetyPreset,
        })),
        setAutoConnectPreference: vi.fn(),
      });
      vi.mocked(harness.api.bindConfirmedWorld!).mockImplementation(async () => {
        current = { ...stoppedSnapshot, revision: 21 };
        for (const listener of [...listeners])
          listener({
            kind: "connection_invalidated",
            reason: "world_rebinding",
            revision: 21,
            snapshot: current,
          });
        return {
          schemaVersion: 1,
          revision: 1,
          updatedAt: "2026-10-13T00:00:00.000Z",
          value: boundOnboardingWorld,
        };
      });
      vi.mocked(harness.api.updateSafetyProfile!).mockImplementation(async () => {
        current = { ...stoppedSnapshot, revision: 22 };
        for (const listener of [...listeners])
          listener({
            kind: "connection_invalidated",
            reason: "world_rebinding",
            revision: 22,
            snapshot: current,
          });
        return {
          schemaVersion: 1,
          revision: 2,
          updatedAt: "2026-10-13T00:00:00.000Z",
          value: { ...boundOnboardingWorld, safetyPreset: "standard" },
        };
      });
      harness.start.mockImplementation(async () => {
        current = { ...runningSnapshot, revision: 30 };
        return current;
      });
      render(<App api={harness.api} />);
      await waitFor(() => expect(harness.start).toHaveBeenCalledTimes(1));
      expect(harness.api.updateSafetyProfile).toHaveBeenCalledTimes(
        safetyPreset === "standard" ? 1 : 0,
      );
      expect(await screen.findByRole("heading", { name: "Runtime overview" })).toBeTruthy();
      expect(harness.api.setAutoConnectPreference).not.toHaveBeenCalled();
    },
  );

  it("routes a live running runtime to Home but sends every non-running state through onboarding", async () => {
    const runningHarness = createApiHarness({ status: runningSnapshot });
    const runningView = render(<App api={runningHarness.api} />);
    expect(await screen.findByRole("heading", { name: "运行概览" })).toBeTruthy();
    expect(runningHarness.getAccount).not.toHaveBeenCalled();
    runningView.unmount();

    const stoppedHarness = createApiHarness({
      status: stoppedSnapshot,
      account: { status: "signed_out" },
    });
    render(<App api={stoppedHarness.api} />);
    expect(await screen.findByRole("heading", { name: "登录 ChatGPT" })).toBeTruthy();
  });
});

describe("model picker concurrency", () => {
  it("constrains a long model label while preserving its full accessible name", () => {
    const longLabel = "L".repeat(160);

    render(
      <ModelPicker
        locale="en"
        catalog={{
          models: [
            {
              id: "long-model",
              displayName: longLabel,
              supportedReasoningEfforts: ["high"],
            },
          ],
          selection: {
            mode: "explicit",
            modelId: "long-model",
            reasoningEffort: "high",
            available: true,
          },
          legacyMigrationCompleted: true,
        }}
        onSelect={vi.fn()}
        onApplied={vi.fn()}
        onContinue={vi.fn()}
      />,
    );

    const model = screen.getByRole("combobox", { name: "Model" });
    const option = screen.getByRole("option", { name: longLabel });
    expect(model).toBeTruthy();
    expect(option.textContent).toBe(longLabel);
    expect(screen.getByRole("status").textContent).toContain(longLabel);
  });

  it("serializes writes and lets the latest intent own visible and persisted selection", async () => {
    const first = deferred<ModelSelection>();
    const second = deferred<ModelSelection>();
    const onSelect = vi
      .fn<
        (selection: Parameters<WhiteLilyDesktopApi["selectModel"]>[0]) => Promise<ModelSelection>
      >()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const onApplied = vi.fn();
    const user = userEvent.setup();
    render(
      <ModelPicker
        locale="zh-CN"
        catalog={liveCatalog}
        onSelect={onSelect}
        onApplied={onApplied}
        onContinue={vi.fn()}
      />,
    );

    const model = screen.getByRole("combobox", { name: "模型" });
    await user.selectOptions(model, "gpt-live");
    await user.selectOptions(model, "automatic");
    expect((model as HTMLSelectElement).value).toBe("automatic");
    expect(onSelect).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({
        mode: "explicit",
        modelId: "gpt-live",
        reasoningEffort: "low",
        available: true,
      });
      await first.promise;
    });
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(2));
    expect(onApplied).not.toHaveBeenCalled();

    await act(async () => {
      second.resolve({ mode: "automatic" });
      await second.promise;
    });
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith({ mode: "automatic" }));
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status").textContent).toContain("自动选择");
  });
});

describe("safe onboarding error mapping", () => {
  it.each([
    ["WORKSPACE_RESOURCE_INVALID", "安装资源损坏，建议重新安装 WhiteLily；"],
    ["WORKSPACE_DEPLOY_FAILED", "工作区修复失败，建议关闭相关占用后重试；"],
    ["MCP_PORT_UNAVAILABLE", "本地动作端口被占用；"],
    ["MCP_TOOL_CATALOG_INVALID", "Minecraft 动作组件不完整；"],
    ["MCP_READINESS_TIMEOUT", "Minecraft 动作组件响应超时。"],
    ["MINECRAFT_BRIDGE_REQUIRED", "需要安装并启用 WhiteLily Bridge；请安装组件并重启 Minecraft。"],
    ["MINECRAFT_BRIDGE_REJECTED", "WhiteLily Bridge 拒绝了本次连接；请检查组件并重启 Minecraft。"],
  ] as const)("renders bounded Chinese-first recovery copy for %s", (code, expected) => {
    const key = safeOnboardingErrorKey(
      new Error(`${code} raw response ${String.raw`C:\private\token`}`),
    );
    expect(translate("zh-CN", key)).toBe(expected);
    expect(translate("zh-CN", key)).not.toMatch(/raw response|C:\\private|token/iu);
  });

  it.each([
    ["CODEX_NOT_LOGGED_IN", "onboarding.error.CODEX_NOT_LOGGED_IN"],
    ["MODEL_UNAVAILABLE", "onboarding.error.MODEL_UNAVAILABLE"],
    ["PCL2_NOT_FOUND", "onboarding.error.PCL2_NOT_FOUND"],
    ["LAN_NOT_FOUND", "onboarding.error.LAN_NOT_FOUND"],
    ["LAN_CANDIDATE_EXPIRED", "onboarding.error.LAN_CANDIDATE_EXPIRED"],
    ["MINECRAFT_VERSION_UNVERIFIED", "onboarding.error.MINECRAFT_VERSION_UNVERIFIED"],
    ["MINECRAFT_PRISM_INSTANCE_UNVERIFIED", "onboarding.error.MINECRAFT_PRISM_INSTANCE_UNVERIFIED"],
    ["MINECRAFT_CONNECT_FAILED", "onboarding.error.MINECRAFT_CONNECT_FAILED"],
    ["WORKSPACE_RESOURCE_INVALID", "onboarding.error.WORKSPACE_RESOURCE_INVALID"],
    ["WORKSPACE_DEPLOY_FAILED", "onboarding.error.WORKSPACE_DEPLOY_FAILED"],
    ["MCP_PORT_UNAVAILABLE", "onboarding.error.MCP_PORT_UNAVAILABLE"],
    ["MCP_TOOL_CATALOG_INVALID", "onboarding.error.MCP_TOOL_CATALOG_INVALID"],
    ["MCP_READINESS_TIMEOUT", "onboarding.error.MCP_READINESS_TIMEOUT"],
    ["MINECRAFT_BRIDGE_REQUIRED", "onboarding.error.MINECRAFT_BRIDGE_REQUIRED"],
    ["MINECRAFT_BRIDGE_REJECTED", "onboarding.error.MINECRAFT_BRIDGE_REJECTED"],
  ] as const)("maps %s without returning raw error text", (code, expected) => {
    expect(safeOnboardingErrorKey(new Error(`${code} ${String.raw`C:\private\token`}`))).toBe(
      expected,
    );
  });

  it("maps unknown and non-Error rejections to a generic localized message", () => {
    expect(safeOnboardingErrorKey(new Error(String.raw`C:\private\token`))).toBe(
      "onboarding.error.UNKNOWN",
    );
    expect(safeOnboardingErrorKey({ token: "secret" })).toBe("onboarding.error.UNKNOWN");
  });
});

describe("LAN candidate presentation", () => {
  it("does not call an unknown pending candidate a verified instance", () => {
    render(
      <LanCandidateCard
        candidate={unknownLanCandidate}
        locale="en"
        pending
        disabled
        onConfirm={() => undefined}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Connecting to this verified instance" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Connecting to this candidate" })).toBeTruthy();
  });

  it("does not crash when a validated safe-integer timestamp is outside the JavaScript Date range", () => {
    const extremeTimestampCandidate: LanCandidate = {
      ...lanCandidate,
      observedAt: 8_640_000_000_000_001,
      expiresAt: 8_640_000_000_000_002,
    };

    const view = render(
      <LanCandidateCard
        candidate={extremeTimestampCandidate}
        locale="zh-CN"
        pending={false}
        disabled={false}
        onConfirm={() => undefined}
      />,
    );

    expect(view.container.querySelector("time")).toBeTruthy();
  });
});
