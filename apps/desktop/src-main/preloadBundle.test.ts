// @vitest-environment node

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "vite";
import { expect, it } from "vitest";

it("runs the built preload with only sandbox-approved module access", async () => {
  const desktopRoot = fileURLToPath(new URL("../", import.meta.url));
  const temporaryRoot = await mkdtemp(join(tmpdir(), "whitelily-preload-"));
  const outDir = join(temporaryRoot, "preload");

  try {
    await build({
      root: desktopRoot,
      configFile: join(desktopRoot, "vite.config.ts"),
      mode: "preload",
      build: { outDir },
    });

    const bundle = await readFile(join(outDir, "preload.cjs"), "utf8");
    let exposedName: string | undefined;
    let exposedApi: unknown;
    const electron = {
      contextBridge: {
        exposeInMainWorld(name: string, api: unknown) {
          exposedName = name;
          exposedApi = api;
        },
      },
      ipcRenderer: {
        invoke: async () => undefined,
        on: () => undefined,
        removeListener: () => undefined,
      },
    };

    vm.runInNewContext(bundle, {
      Buffer,
      URL,
      TextDecoder,
      TextEncoder,
      clearImmediate,
      clearTimeout,
      console,
      process,
      require: (moduleId: string) => {
        if (moduleId === "electron") return electron;
        throw new Error(`sandboxed preload cannot require ${moduleId}`);
      },
      setImmediate,
      setTimeout,
      structuredClone,
    });

    expect(exposedName).toBe("whiteLily");
    expect(exposedApi).toEqual(
      expect.objectContaining({
        detectLanCandidates: expect.any(Function),
        getMinecraftComponentStatus: expect.any(Function),
        installMinecraftComponents: expect.any(Function),
        importAvatarModel: expect.any(Function),
        listAvatarModels: expect.any(Function),
        quitApplication: expect.any(Function),
        removeMinecraftComponents: expect.any(Function),
        readOwnerIdentity: expect.any(Function),
        readOrePreviewDuration: expect.any(Function),
        setOrePreviewDuration: expect.any(Function),
        readOreReview: expect.any(Function),
        setOreReview: expect.any(Function),
        readJourneyOptions: expect.any(Function),
        readHousePreview: expect.any(Function),
        setJourneyOptions: expect.any(Function),
        updateOwnerIdentity: expect.any(Function),
        subscribeOwnerIdentity: expect.any(Function),
        subscribeAvatarModels: expect.any(Function),
        subscribeRuntime: expect.any(Function),
        switchAvatarModel: expect.any(Function),
      }),
    );

    const avatarPreviewBundle = await readFile(join(outDir, "avatar-preview-preload.cjs"), "utf8");
    let previewListener: ((event: { ports: unknown[] }) => void) | undefined;
    const transferred: unknown[][] = [];
    vm.runInNewContext(avatarPreviewBundle, {
      console,
      process,
      require: (moduleId: string) => {
        if (moduleId !== "electron") {
          throw new Error(`sandboxed avatar preview preload cannot require ${moduleId}`);
        }
        return {
          ipcRenderer: {
            on: (_channel: string, listener: (event: { ports: unknown[] }) => void) => {
              previewListener = listener;
            },
          },
        };
      },
      window: {
        postMessage: (_message: unknown, _target: string, ports: unknown[]) => {
          transferred.push(ports);
        },
      },
    });
    const port = {};
    previewListener?.({ ports: [port] });
    expect(transferred).toEqual([[port]]);
  } finally {
    await rm(temporaryRoot, { force: true, recursive: true });
  }
});
