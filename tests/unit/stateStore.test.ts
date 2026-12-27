import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StateStore } from "../../src/memory/stateStore.js";

async function statePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "whitelily-state-"));
  return join(directory, "state.json");
}

describe("StateStore", () => {
  it("returns the safe initial state when its file is missing", async () => {
    const store = new StateStore(await statePath());

    await expect(store.load()).resolves.toEqual({
      schemaVersion: 2,
      lastMode: "friend",
      paused: false,
      unfinishedTaskSummary: null,
      worldInvalidated: false,
      queueHistory: [],
      farmObservations: [],
    });
  });

  it("loads a legacy state without a world marker as safely not invalidated", async () => {
    const path = await statePath();
    await writeFile(
      path,
      JSON.stringify({
        lastMode: "friend",
        paused: false,
        unfinishedTaskSummary: null,
      }),
      "utf8",
    );

    await expect(new StateStore(path).load()).resolves.toMatchObject({
      schemaVersion: 2,
      paused: false,
      worldInvalidated: false,
      queueHistory: [],
      farmObservations: [],
    });
  });

  it("writes schema v2 with only sanitized queue history and bounded farm targets", async () => {
    const path = await statePath();
    await new StateStore(path).save({
      lastMode: "friend",
      paused: true,
      unfinishedTaskSummary: '{"goal":"复查小麦"}',
      queueHistory: [
        {
          kind: "place_block",
          summary: "password=hunter2 搭墙",
          status: "running",
          retryCount: 0,
          enqueuedAt: "2026-08-25T00:00:00.000Z",
          leaseId: "task-secret",
          x: 12,
          y: 64,
          z: -3,
          entityId: 99,
          count: 64,
          ownerMessage: "原始主人消息",
        },
      ],
      farmObservations: [
        {
          worldId: "world-a",
          x: 12,
          y: 64,
          z: -3,
          notBefore: "2026-08-25T01:00:00.000Z",
        },
      ],
    } as never);

    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(stored.schemaVersion).toBe(2);
    expect(stored.queueHistory).toEqual([
      {
        kind: "place_block",
        summary: "password=[REDACTED_PASSWORD] 搭墙",
        status: "running",
        retryCount: 0,
        enqueuedAt: "2026-08-25T00:00:00.000Z",
      },
    ]);
    expect(stored.farmObservations).toEqual([
      {
        worldId: "world-a",
        x: 12,
        y: 64,
        z: -3,
        notBefore: "2026-08-25T01:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(stored.queueHistory)).not.toMatch(
      /task-secret|原始主人消息|entityId|leaseId|"x"|"count"/u,
    );
  });

  it("terminalizes active queue lifecycle records on restart without replay data", async () => {
    const path = await statePath();
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 2,
        lastMode: "friend",
        paused: true,
        unfinishedTaskSummary: '{"goal":"继续建造"}',
        worldInvalidated: false,
        queueHistory: [
          {
            kind: "move_to",
            summary: "前往目标",
            status: "running",
            retryCount: 0,
            enqueuedAt: "2026-08-25T00:00:00.000Z",
            startedAt: "2026-08-25T00:00:01.000Z",
          },
          {
            kind: "jump",
            summary: "已经完成",
            status: "completed",
            retryCount: 0,
            enqueuedAt: "2026-08-25T00:00:02.000Z",
            endedAt: "2026-08-25T00:00:03.000Z",
          },
        ],
        farmObservations: [],
        updatedAt: "2026-08-25T00:00:04.000Z",
      }),
      "utf8",
    );

    const loaded = await new StateStore(path).load();

    expect(loaded.queueHistory).toEqual([
      {
        kind: "move_to",
        summary: "前往目标",
        status: "cancelled",
        retryCount: 0,
        enqueuedAt: "2026-08-25T00:00:00.000Z",
        startedAt: "2026-08-25T00:00:01.000Z",
        endedAt: "2026-08-25T00:00:04.000Z",
        reason: "process_exit",
      },
      {
        kind: "jump",
        summary: "已经完成",
        status: "completed",
        retryCount: 0,
        enqueuedAt: "2026-08-25T00:00:02.000Z",
        endedAt: "2026-08-25T00:00:03.000Z",
      },
    ]);
  });

  it("caps queue history at 256 records and farm observations at 32 targets", async () => {
    const path = await statePath();
    const store = new StateStore(path);
    await store.save({
      lastMode: "balanced",
      paused: false,
      unfinishedTaskSummary: null,
      queueHistory: Array.from({ length: 300 }, (_, index) => ({
        kind: "jump",
        summary: `queue ${index}`,
        status: "completed",
        retryCount: 0,
        enqueuedAt: new Date(index * 1_000).toISOString(),
      })),
      farmObservations: Array.from({ length: 40 }, (_, index) => ({
        worldId: "world-a",
        x: index,
        y: 64,
        z: 0,
        notBefore: new Date(index * 1_000).toISOString(),
      })),
    } as never);

    const loaded = await store.load();
    expect(loaded.queueHistory).toHaveLength(256);
    expect(loaded.queueHistory[0]?.summary).toBe("queue 44");
    expect(loaded.farmObservations).toHaveLength(32);
    expect(loaded.farmObservations[0]?.x).toBe(8);
  });

  it("persists the world invalidation marker without persisting runtime authority", async () => {
    const path = await statePath();
    await new StateStore(path).save({
      lastMode: "friend",
      paused: true,
      unfinishedTaskSummary: null,
      worldInvalidated: true,
      leaseId: "must-not-persist",
      goal: "must-not-persist",
      chat: "must-not-persist",
    } as never);

    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(stored).toMatchObject({
      paused: true,
      unfinishedTaskSummary: null,
      worldInvalidated: true,
    });
    expect(stored).not.toHaveProperty("leaseId");
    expect(stored).not.toHaveProperty("goal");
    expect(stored).not.toHaveProperty("chat");
  });

  it("persists only a compact unfinished-task summary", async () => {
    const path = await statePath();
    const store = new StateStore(path);
    await store.save({
      lastMode: "autonomous",
      paused: true,
      unfinishedTaskSummary: "收集橡木，尚缺 6 个",
    });

    await expect(new StateStore(path).load()).resolves.toMatchObject({
      lastMode: "autonomous",
      paused: true,
      unfinishedTaskSummary: "收集橡木，尚缺 6 个",
      updatedAt: expect.any(String),
    });
  });

  it("returns state copies that cannot mutate persisted state", async () => {
    const path = await statePath();
    const store = new StateStore(path);
    await store.save({ lastMode: "balanced", paused: false, unfinishedTaskSummary: "修桥" });
    const loaded = await store.load();
    loaded.paused = true;

    await expect(new StateStore(path).load()).resolves.toMatchObject({ paused: false });
  });

  it("writes atomically without leaving a temporary file", async () => {
    const path = await statePath();
    await new StateStore(path).save({
      lastMode: "friend",
      paused: false,
      unfinishedTaskSummary: null,
    });

    await expect(readdir(join(path, ".."))).resolves.not.toContain("state.json.tmp");
  });

  it("surfaces corrupt state JSON instead of silently returning defaults", async () => {
    const path = await statePath();
    await writeFile(path, "{not valid json", "utf8");

    await expect(new StateStore(path).load()).rejects.toThrow(SyntaxError);
  });

  it("persists only the state whitelist when runtime input has chat fields", async () => {
    const path = await statePath();
    await new StateStore(path).save({
      lastMode: "balanced",
      paused: false,
      unfinishedTaskSummary: "repair bridge",
      chat: "raw chat transcript",
      message: "raw message",
      reasoning: "long reasoning",
    } as never);

    const stored = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    expect(stored).toMatchObject({
      lastMode: "balanced",
      paused: false,
      unfinishedTaskSummary: "repair bridge",
      updatedAt: expect.any(String),
    });
    expect(stored).not.toHaveProperty("chat");
    expect(stored).not.toHaveProperty("message");
    expect(stored).not.toHaveProperty("reasoning");
  });

  it.each([
    { lastMode: "unsafe", paused: false, unfinishedTaskSummary: null },
    { lastMode: "friend", paused: "false", unfinishedTaskSummary: null },
    { lastMode: "friend", paused: false, unfinishedTaskSummary: 7 },
    {
      lastMode: "friend",
      paused: true,
      unfinishedTaskSummary: null,
      worldInvalidated: "true",
    },
    { lastMode: "friend", paused: false, unfinishedTaskSummary: null, updatedAt: 7 },
    { lastMode: "friend", paused: false, unfinishedTaskSummary: null, chat: "raw transcript" },
  ])("rejects a tampered state shape: %j", async (state) => {
    const path = await statePath();
    await writeFile(path, JSON.stringify(state), "utf8");

    await expect(new StateStore(path).load()).rejects.toThrow("persistent state is invalid");
  });

  it("serializes concurrent saves without corrupting state", async () => {
    const path = await statePath();
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        new StateStore(path).save({
          lastMode: index % 2 === 0 ? "friend" : "balanced",
          paused: index % 3 === 0,
          unfinishedTaskSummary: `task ${index}`,
        }),
      ),
    );

    await expect(new StateStore(path).load()).resolves.toMatchObject({
      updatedAt: expect.any(String),
    });
  });
});
