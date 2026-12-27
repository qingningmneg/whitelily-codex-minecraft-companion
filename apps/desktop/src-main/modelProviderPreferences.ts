import { stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { requireDeepSeekKey } from "../../../src/codex/directModels.js";
import { resolveModelProvider } from "../../../src/codex/jsonRpcProcess.js";
import { DocumentStore } from "../../../src/storage/documentStore.js";
import {
  MODEL_PROVIDER_IDS,
  type DesktopModelProviderId,
  type ModelProviderInput,
  type ModelProviderStatus,
} from "../src/desktopApi.js";

const preference = z.object({ provider: z.enum(MODEL_PROVIDER_IDS).nullable() }).strict();

function inheritedVariable(environment: Readonly<NodeJS.ProcessEnv>, name: string) {
  const variant = Object.keys(environment).find((key) => key.toUpperCase() === name);
  return environment[name] ?? (variant === undefined ? undefined : environment[variant]);
}

function inheritedDeepSeekKey(environment: Readonly<NodeJS.ProcessEnv>): string | undefined {
  try {
    return requireDeepSeekKey(inheritedVariable(environment, "DEEPSEEK_API_KEY"));
  } catch {
    return undefined;
  }
}

/** Windows treats environment names as case-insensitive. Avoid duplicate aliases on spawn. */
export function providerEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
  provider: DesktopModelProviderId,
): NodeJS.ProcessEnv {
  const child = { ...environment };
  for (const key of Object.keys(child)) {
    if (["WHITELILY_MODEL_PROVIDER", "DEEPSEEK_API_KEY"].includes(key.toUpperCase()))
      delete child[key];
  }
  child.WHITELILY_MODEL_PROVIDER = provider;
  if (provider === "deepseek") {
    const key = inheritedDeepSeekKey(environment);
    if (key) child.DEEPSEEK_API_KEY = key;
  }
  return child;
}

export interface ModelProviderPreferences {
  readonly current: DesktopModelProviderId;
  read(): Promise<ModelProviderStatus>;
  set(input: ModelProviderInput): Promise<ModelProviderStatus>;
}

export async function createModelProviderPreferences(
  rootDirectory: string,
  environment: Readonly<NodeJS.ProcessEnv>,
  canRestart = false,
): Promise<ModelProviderPreferences> {
  const store = new DocumentStore({
    path: join(rootDirectory, "model-provider.json"),
    rootDirectory,
    schemaVersion: 1,
    valueSchema: preference,
    defaultValue: () => ({ provider: null }),
    recoverFrom: () => false,
  });
  const selected = (await store.read()).value.provider;
  const requested = inheritedVariable(environment, "WHITELILY_MODEL_PROVIDER")
    ?.trim()
    .toLowerCase();
  const current =
    selected ??
    (requested === "local"
      ? "local"
      : resolveModelProvider({ WHITELILY_MODEL_PROVIDER: requested }).id);
  const hasEnvironmentKey = inheritedDeepSeekKey(environment) !== undefined;
  const local = join(rootDirectory, "local-model");
  const isFile = async (path: string) =>
    stat(path).then(
      (info) => info.isFile(),
      () => false,
    );
  const read = async (): Promise<ModelProviderStatus> => {
    const stored = await store.read();
    const localReady =
      (await isFile(join(local, "Qwen3-8B.gguf"))) &&
      (await isFile(join(local, "node_modules", "node-llama-cpp", "package.json")));
    return {
      current,
      next: stored.value.provider ?? current,
      revision: stored.revision,
      localReady,
      hasEnvironmentKey,
      canRestart,
    };
  };
  return {
    current,
    read,
    async set({ expectedRevision, provider }) {
      await store.replace(expectedRevision, { provider });
      return read();
    },
  };
}
