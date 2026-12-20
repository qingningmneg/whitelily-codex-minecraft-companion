import { describe, expect, it } from "vitest";
import {
  createApp,
  createRuntimeFacade,
  WhiteLilyAppLifecycle,
  type AppRuntime,
} from "../../src/app.js";
import { createCliHarness } from "../support/appHarness.js";

function fixture(activate: () => Promise<void>) {
  const events: string[] = [];
  const runtime = {
    preferredModel: "gpt-5.6-sol",
    async activateWorldIdentity() {
      if (this !== runtime) throw new Error("SAVE_IDENTITY_WRONG_RECEIVER");
      events.push("identity");
      await activate();
    },
    invalidateWorldIdentity() {
      if (this !== runtime) throw new Error("SAVE_IDENTITY_WRONG_RECEIVER");
      events.push("invalidate");
    },
    mcp: {
      start: async () => {
        events.push("mcp");
      },
      stop: async () => {},
    },
    codex: {
      start: async () => {},
      stop: async () => {},
      assertChatGptLogin: async () => {},
      listModels: async () => ["gpt-5.6-sol"],
    },
    minecraft: {
      connect: async () => {
        events.push("connect");
      },
      disconnect: async () => {
        events.push("disconnect");
      },
    },
    companion: {
      start: async () => {
        events.push("companion");
      },
      stop: async () => {},
      switchModel: async () => {},
    },
    executor: { stopAll: async () => {} },
    selectModel: () => "gpt-5.6-sol",
    switchModel: async () => {},
  } satisfies AppRuntime & { activateWorldIdentity(): Promise<void> };
  return { lifecycle: new WhiteLilyAppLifecycle(runtime), runtime, events };
}
describe("authenticated save activation startup boundary", () => {
  it("activates only after game connection and before MCP or companion work", async () => {
    const f = fixture(async () => {});
    await f.lifecycle.start();
    expect(f.events).toEqual(["connect", "identity", "mcp", "companion"]);
    await f.lifecycle.stop();
  });
  it("invalidates unsupported identity before disconnecting without starting a provisional world", async () => {
    const f = fixture(async () => {
      throw new Error("SAVE_IDENTITY_UNAVAILABLE");
    });
    await expect(f.lifecycle.start()).rejects.toThrow("SAVE_IDENTITY_UNAVAILABLE");
    expect([...f.events]).toEqual(["connect", "identity", "invalidate", "disconnect"]);
  });
});

const compositions = [
  {
    name: "createApp without model selection",
    create: createApp,
    selected: false,
    failure: "SAVE_IDENTITY_UNAVAILABLE",
  },
  {
    name: "createApp with model selection",
    create: createApp,
    selected: true,
    failure: "SAVE_IDENTITY_UNAVAILABLE",
  },
  {
    name: "desktop facade without model selection",
    create: createRuntimeFacade,
    selected: false,
    failure: "Runtime failed to start",
  },
  {
    name: "desktop facade with model selection",
    create: createRuntimeFacade,
    selected: true,
    failure: "Runtime failed to start",
  },
] as const;

describe.each(compositions)(
  "authenticated save startup through $name",
  ({ create, selected, failure }) => {
    async function compose(activate: () => Promise<void>) {
      const files = await createCliHarness();
      const f = fixture(activate);
      try {
        const composed = await create(files.configPath, {
          cwd: files.directory,
          ...(selected
            ? { runtimeModelSelection: { modelId: "gpt-5.6-sol", reasoningEffort: "low" } }
            : {}),
          runtimeFactory: () => f.runtime,
        });
        const app = {
          start: () => composed.start(),
          stop: () => ("snapshot" in composed ? composed.stop("process_exit") : composed.stop()),
        };
        return { ...f, app, cleanup: files.cleanup };
      } catch (error) {
        await files.cleanup();
        throw error;
      }
    }

    it("activates the save before any MCP or companion work through real composition wrappers", async () => {
      const f = await compose(async () => {});
      try {
        await f.app.start();
        expect(f.events).toEqual(["connect", "identity", "mcp", "companion"]);
      } finally {
        await f.app.stop();
        await f.cleanup();
      }
    });

    it("invalidates unsupported identity before disconnecting through real composition wrappers", async () => {
      const f = await compose(async () => {
        throw new Error("SAVE_IDENTITY_UNAVAILABLE");
      });
      try {
        await expect(f.app.start()).rejects.toThrow(failure);
        expect([...f.events]).toEqual([
          "connect",
          "identity",
          "invalidate",
          "disconnect",
          ...(create === createRuntimeFacade ? ["invalidate"] : []),
        ]);
      } finally {
        await f.app.stop();
        await f.cleanup();
      }
    });

    it("invalidates the live save association before disconnecting on stop", async () => {
      const f = await compose(async () => {});
      try {
        await f.app.start();
        await f.app.stop();
        expect(f.events.slice(-2)).toEqual(["invalidate", "disconnect"]);
      } finally {
        await f.app.stop();
        await f.cleanup();
      }
    });
  },
);
