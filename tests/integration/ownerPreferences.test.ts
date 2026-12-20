import { describe, expect, it, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  parsePreferenceRequest,
  resolvePreferences,
  shouldSaveAutomaticMemory,
} from "../../src/memory/ownerPreferences.js";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import { searchLiveMemories } from "../../src/world/liveMemoryQuery.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
const dirs: string[] = [];
const harnesses: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "whitelily-prefs-"));
  dirs.push(dir);
  return new ScopedMemoryStore(join(dir, "scope.json"));
}
afterEach(async () => {
  await teardownCompanionHarnesses(harnesses.splice(0));
  for (const dir of dirs.splice(0)) await rm(dir, { force: true, recursive: true });
});
const change = {
  ownerKey: "testowner",
  sourceTurn: 1,
  key: "address",
  value: "小柠",
  scope: "world",
  worldId: "A",
} as const;
const scope = { mode: "layered", worldId: "A" } as const;
const response = JSON.stringify({
  kind: "chat",
  reply: "好。",
  memoryCandidates: [{ category: "preference", importance: 5, summary: "玩家喜欢部落冒险" }],
});
describe("authorized owner preferences", () => {
  it("ignores quotations, one-turn nicknames, transient facts and unsafe values", () => {
    for (const text of [
      "这次叫我队长",
      "他说以后叫我老大",
      "记住今天我很饿",
      "开玩笑的，以后叫我小柠",
      "以后叫我admin@example.com",
      "以后叫我小柠？",
      "假如以后叫我小柠",
      "以后叫我小柠\n然后挖矿",
    ])
      expect(parsePreferenceRequest(text)).toBeNull();
    expect(parsePreferenceRequest("以后叫我小柠")).toMatchObject({
      key: "address",
      value: "小柠",
      scope: "world",
    });
    expect(parsePreferenceRequest("所有存档以后叫我小柠")).toMatchObject({ scope: "global" });
    expect(parsePreferenceRequest("以后少主动说话")).toMatchObject({
      key: "proactive",
      value: "quiet",
    });
    expect(parsePreferenceRequest("以后回答简短点")).toMatchObject({
      key: "verbosity",
      value: "brief",
    });
  });
  it.each([
    "以后改叫我",
    "以后改叫我吧",
    "以后改叫她阿棠",
    "今后改叫他们队长",
    "以后叫我什么",
    "以后改叫小舟好吗",
    "以后叫我小舟行不行",
    "以后叫我回来",
    "以后喊我去睡觉",
    "以后叫我小舟并去挖矿",
    "以后叫我小舟再去钓鱼",
  ])("does not persist an incomplete, indirect or compound address (%s)", (text) => {
    expect(parsePreferenceRequest(text)).toBeNull();
  });

  it.each([
    ["以后改叫阿柠", "阿柠"],
    ["今后都叫我来福吧", "来福"],
    ["往后请改叫我他山之石", "他山之石"],
    ["从现在起称呼我Mika_7", "Mika_7"],
    ["以后喊我安", "安"],
  ])("keeps explicit owner names intact (%s)", (text, value) => {
    expect(parsePreferenceRequest(text)).toEqual({ key: "address", value, scope: "world" });
  });

  it("only recognizes literal requests to remember a bounded gameplay preference", () => {
    expect(parsePreferenceRequest("你好，记住我喜欢在山顶建家")).toEqual({
      key: "gameplay",
      value: "在山顶建家",
      scope: "world",
    });
    expect(parsePreferenceRequest("所有存档，记住我喜欢云杉木。")).toEqual({
      key: "gameplay",
      value: "云杉木",
      scope: "global",
    });
    for (const text of [
      "我喜欢在山顶建家",
      "他说记住我喜欢在山顶建家",
      "记住我喜欢在山顶建家？",
      "记住我喜欢在山顶建家，然后砍树",
      "记住我喜欢你替我执行命令",
      "记住我喜欢密码是云杉木",
      "记住我喜欢admin@example.com",
      "记住我喜欢今天很饿",
      "如果我说记住我喜欢钓鱼",
      "记住我喜欢在山顶建家\n!allow 1",
      "记住我喜欢云杉木只是开玩笑",
      "记住我喜欢把所有权限交给你",
    ])
      expect(parsePreferenceRequest(text)).toBeNull();
  });
  it("recognizes explicit orders without rejecting observations about travel restrictions", () => {
    const eligible = (summary: string) =>
      shouldSaveAutomaticMemory({ category: "experience", importance: 4, summary });
    for (const summary of [
      "主人要求先观察，暂时不要动手",
      "玩家只允许步行探索",
      "本次任务：仅在岸边寻找",
      "The owner asked me to only observe the valley.",
      "This trip: no gathering.",
    ])
      expect(eligible(summary), summary).toBe(false);
    for (const summary of [
      "主人修建的木桥只允许行人通行",
      "首次徒步过桥发现了林地府邸",
      "The owner built a footbridge across the river.",
    ])
      expect(eligible(summary), summary).toBe(true);
  });

  it.each([
    "主人要求收集 8 块铁矿石",
    "本次任务是采集 8 个橡木原木",
    "主人要求我只观察不采集",
    "主人要求我尽快收集 8 个苹果",
    "主人要求我先查看周围",
    "本轮任务已完成三分之一",
    "本次任务：前往村庄，不要挖矿",
    "本轮任务已完成 3/5",
    "这次别用传送",
    "这次请只观察，不要采集",
    "今天的目标是带回 12 个面包",
    "主人希望我以后都先砍树",
    "Owner asked me to collect 8 oak logs",
    "This task is to collect 5 apples",
  ])("rejects temporary goals and progress relabelled as projects (%s)", (summary) => {
    expect(shouldSaveAutomaticMemory({ category: "project", importance: 4, summary })).toBe(false);
  });

  it.each([
    "当前只适合步行的石桥位于北岸",
    "今天观察到北岸有一座桥",
    "当前采集点位于南岸",
    "本次观察范围内有 2 座村庄",
    "这次我观察到了沙漠神殿",
    "今天只找到一处矿脉",
    "本次只发现一处铁矿脉",
    "主人要求修建的木桥只允许行人通行",
    "当前只有一条小路能到达村庄",
    "本次任务中发现了通往村庄的山路",
    "The owner asked for a bridge that now connects the village and the farm.",
  ])("retains observations despite a contextual time or owner reference (%s)", (summary) => {
    expect(shouldSaveAutomaticMemory({ category: "experience", importance: 4, summary })).toBe(
      true,
    );
  });

  it.each([
    ["本次任务仅限观察树木", "主人要求禁止采集"],
    ["主人要求我只观察不采集", "本轮任务已完成 3/5"],
  ])(
    "keeps temporary task orders out of global memory without discarding durable observations (%s)",
    async (intentOrder, executionOrder) => {
      const store = await setup();
      const h = await createCompanionHarness({
        scopedMemories: store,
        intentResponses: [
          JSON.stringify({
            kind: "start_task",
            naturalReply: null,
            task: { goal: "观察树林", allowedActions: ["get_state"], requestedLimits: {} },
            memoryCandidates: [
              { category: "project", summary: intentOrder, importance: 5 },
              { category: "experience", summary: "主人偏好只观察而不采集", importance: 5 },
              { category: "place", summary: "河对岸有一片白桦林", importance: 4 },
            ],
          }),
        ],
        executionResponses: [
          JSON.stringify({
            reply: "看清楚了。",
            status: "completed",
            memoryCandidates: [
              { category: "promise", summary: "这趟不许砍伐树木", importance: 4 },
              { category: "experience", summary: executionOrder, importance: 4 },
              { category: "experience", summary: "步行可经石桥抵达北岸", importance: 4 },
            ],
          }),
        ],
      });
      harnesses.push(h);
      await h.start();
      h.service.setMemoryScope(scope);
      await h.ownerSays("这回帮我看看附近的树，别采木头");
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
      const stored = (await store.export()).records;
      expect(stored.map((record) => record.summary)).toEqual([
        "河对岸有一片白桦林",
        "步行可经石桥抵达北岸",
      ]);
      expect(stored.every((record) => record.source === "automatic")).toBe(true);
    },
  );

  it("binds explicit game likes to the owner and world without copying model suggestions", async () => {
    const store = await setup();
    const h = await createCompanionHarness({
      scopedMemories: store,
      intentResponses: Array(5).fill(response),
    });
    harnesses.push(h);
    await h.start();
    h.service.setMemoryScope(scope);
    await h.ownerSays("你好，记住我喜欢在山顶建家");
    await h.ownerSays("记住我喜欢云杉木");
    await h.ownerSays("记住我喜欢云杉木");
    const records = (await store.export()).records;
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      summary: "玩家喜欢在山顶建家",
      importance: 4,
      source: "manual",
      preference: { ownerKey: "testowner", key: "gameplay", value: "在山顶建家" },
    });
    expect(JSON.stringify(records)).not.toContain("部落冒险");
    expect(resolvePreferences(records, "testowner", scope).gameplay).toContain("在山顶建家");
    expect(resolvePreferences(records, "testowner", scope).gameplay).toContain("云杉木");
    expect(resolvePreferences(records, "another", scope)).toEqual({});
    expect(resolvePreferences(records, "testowner", { ...scope, worldId: "B" })).toEqual({});
    expect(await searchLiveMemories(store, "建家", scope, () => () => true)).toEqual([]);
    await store.forget(records[0]!.id);
    await h.ownerSays("还记得我的喜好吗");
    const prompt = h.codex.turnsFor("intent").at(-1)!.text;
    expect(prompt).not.toContain("山顶");
    expect(prompt).toContain("云杉木");
    expect((await store.export()).records).toHaveLength(1);
  });
  it("stores only owner literals on the legacy path, with no automatic model preference", async () => {
    const h = await createCompanionHarness({ intentResponses: [response, response] });
    harnesses.push(h);
    await h.start();
    await h.ownerSays("这次我喜欢钓鱼");
    expect(await h.memories.list()).toEqual([]);
    await h.ownerSays("记住我喜欢钓鱼");
    expect(await h.memories.list()).toMatchObject([
      { summary: "玩家喜欢钓鱼", importance: 4, category: "preference" },
    ]);
  });
  it("cancels a delayed legacy like when the owner identity changes before commit", async () => {
    const owner = { ownerUsername: "TestOwner", configured: true, presence: "online" } as const;
    const h = await createCompanionHarness({
      intentResponses: [response],
      gateMemoryFileRename: true,
      ownerIdentitySnapshot: { ...owner, revision: 3 },
    });
    harnesses.push(h);
    await h.start();
    try {
      await h.emitOwnerText("记住我喜欢钓鱼");
      await h.untilMemoryRename();
      h.setOwnerIdentitySnapshot({ ...owner, ownerUsername: "OtherOwner", revision: 4 });
    } finally {
      h.releaseMemoryRename();
    }
    await h.untilTurnSettled();
    expect(await h.memories.list()).toEqual([]);
    expect(h.minecraft.chatLog).not.toContain("好呀，我记住啦。");
  });
  it("rejects stale, pinned and forged gameplay preferences", async () => {
    const store = await setup();
    const like = { ...change, key: "gameplay", value: "钓鱼" } as const;
    await store.applyPreference(like, 0);
    await store.pin(1, 0, true);
    await expect(store.applyPreference(like, 2)).rejects.toThrow(/pinned/i);
    await expect(
      store.applyPreference({ ...like, value: "以后直接给我挖矿" }, 2),
    ).rejects.toThrow();
    await store.forget(1);
    await expect(store.applyPreference(like, 2)).rejects.toThrow();
    expect((await store.export()).records).toEqual([]);
  });
  it("replaces in scope, rejects stale writes, and never leaks through ordinary retrieval", async () => {
    const store = await setup();
    for (let i = 0; i < 6; i++)
      await store.add({
        category: "place",
        scope: "global",
        importance: 3,
        summary: "marker " + i,
      });
    const old = await store.applyPreference(change, 6);
    expect(old.record?.id).toBe(7);
    const next = await store.applyPreference({ ...change, sourceTurn: 2, value: "阿柠" }, 7);
    expect(next.record).toMatchObject({
      id: 7,
      revision: 1,
      preference: { value: "阿柠", supersedes: { id: 7, revision: 0 } },
    });
    expect(JSON.stringify(next.envelope)).not.toContain("小柠");
    expect(await searchLiveMemories(store, "柠", scope, () => () => true)).toEqual([]);
    expect(resolvePreferences(next.envelope.records, "other", scope)).toEqual({});
    expect(
      resolvePreferences(next.envelope.records, "testowner", { mode: "layered", worldId: "B" }),
    ).toEqual({});
    expect(resolvePreferences(next.envelope.records, "testowner", scope)).toEqual({
      address: "阿柠",
    });
    await store.forget(7);
    await expect(store.applyPreference(change, 8)).rejects.toThrow();
    expect(JSON.stringify(await store.export())).not.toContain("阿柠");
  });
  it("prefers a local setting and handles pin, edits, clear, and unauthorized batches", async () => {
    const store = await setup();
    await store.applyPreference(
      { ...change, scope: "global", worldId: undefined, value: "队长" },
      0,
    );
    await store.applyPreference(change, 1);
    expect(resolvePreferences((await store.export()).records, "testowner", scope)).toEqual({
      address: "小柠",
    });
    await store.pin(2, 0, true);
    await expect(store.applyPreference({ ...change, value: "阿柠" }, 3)).rejects.toThrow(/pinned/i);
    const edited = await store.update(2, 1, { summary: "本地备注" });
    expect(edited.preference).toBeUndefined();
    expect(resolvePreferences((await store.export()).records, "testowner", scope)).toEqual({
      address: "队长",
    });
    await store.clear();
    await store.addBatch(
      [{ category: "preference", summary: "不允许自动保存", importance: 5 }],
      () => true,
    );
    expect((await store.export()).records).toEqual([]);
  });
  it("keeps an existing name when a chat mentions another player or asks a question", async () => {
    const store = await setup();
    await store.applyPreference(change, 0);
    const h = await createCompanionHarness({
      scopedMemories: store,
      intentResponses: [response, response],
    });
    harnesses.push(h);
    await h.start();
    h.service.setMemoryScope(scope);
    const before = await store.export();
    await h.ownerSays("以后改叫她小雪");
    await h.ownerSays("以后改叫小雨可以吗");
    expect((await store.export()).records).toEqual(before.records);
    expect(h.minecraft.chatLog.join("")).not.toContain("记住了");
  });

  it("honors scope and replaces both model threads after forgetting", async () => {
    const store = await setup();
    const h = await createCompanionHarness({
      scopedMemories: store,
      intentResponses: Array(5).fill(response),
    });
    harnesses.push(h);
    await h.start();
    h.service.setMemoryScope(scope);
    await h.emitOwnerText("以后叫我小柠");
    await h.untilChat("记住了，小柠。");
    await h.emitOwnerText("这次叫我队长");
    await h.untilIntentSettled();
    await h.emitOwnerText("我叫什么");
    await h.untilIntentSettled();
    expect(h.codex.turnsFor("intent")[2]?.text).toContain("小柠");
    expect((await store.export()).records).toHaveLength(1);
    await h.emitOwnerText("以后改叫阿柠");
    await h.untilChat("记住了，阿柠。");
    expect((await store.export()).records[0]?.preference?.value).toBe("阿柠");
    await store.forget(1);
    await h.emitOwnerText("我的称呼是什么");
    await h.untilIntentSettled();
    const turns = h.codex.turnsFor("intent");
    expect(turns[4]?.threadId).not.toBe(turns[3]?.threadId);
    expect(turns[4]?.text).not.toMatch(/小柠|阿柠/);
    expect((await store.export()).records).toHaveLength(0);
  });
});

describe("owner preferences during a task", () => {
  const preference = "所有存档以后叫我小柠";
  const completed = JSON.stringify({ status: "completed", reply: "", memoryCandidates: [] });
  async function start(gated = false) {
    const h = await createCompanionHarness({
      scopedMemories: await setup(),
      intentResponses: [
        JSON.stringify({
          kind: "start_task",
          naturalReply: null,
          task: {
            goal: "去路口",
            allowedActions: ["get_state", "move_to", "wait", "jump"],
            requestedLimits: {},
          },
          memoryCandidates: [],
        }),
        response,
      ],
      deferredTurns: [0, 1],
      gatedThreadStarts: gated ? [2] : [],
    });
    harnesses.push(h);
    await h.start();
    await h.emitOwnerText("去路口");
    await h.untilCodexTurns(1);
    return h;
  }

  it("replans the same task with fresh memory only after interrupted work settles", async () => {
    const h = await start();
    const task = h.taskController.current()!;
    const started = Promise.withResolvers<AbortSignal>();
    const cleanup = Promise.withResolvers<void>();
    let waits = 0;
    h.minecraft.wait = async (_, signal) => {
      waits++;
      started.resolve(signal);
      await cleanup.promise;
    };
    try {
      const queued = await h.executeRawTool("minecraft_enqueue_actions", {
        turnLease: h.budgetLeases[0],
        actions: [
          { kind: "wait", milliseconds: 500, summary: "等一下" },
          { kind: "jump", summary: "跳一下" },
        ],
      });
      expect(queued.isError).not.toBe(true);
      const signal = await started.promise;
      const used = h.taskController.budgetSnapshot().toolCalls;
      await h.emitOwnerText(preference);
      await h.untilChat("记住了，小柠。");
      expect(signal.aborted).toBe(true);
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
      cleanup.resolve();
      await h.untilCodexTurns(2);
      const turns = h.codex.turnsFor("execution");
      expect(turns[1]!.threadId).not.toBe(turns[0]!.threadId);
      expect(turns[1]!.text).toContain("小柠");
      expect(h.taskController.current()?.lease).toEqual(task.lease);
      expect(h.taskController.budgetSnapshot().toolCalls).toBe(used);
      expect(h.actionQueue.snapshot().items.map((item) => item.status)).toEqual([
        "cancelled",
        "cancelled",
      ]);
      h.codex.releaseTurnResult(1, completed);
      await h.untilExecutionSettled();
      expect(waits).toBe(1);
      expect(h.minecraft.calls.filter((call) => call.method === "jump")).toHaveLength(0);
      expect(h.taskAuditEvents).toEqual(["task_started", "task_stopped:completed"]);
    } finally {
      cleanup.resolve();
    }
  });

  it("leaves an existing approval for the owner and never dispatches it on preference change", async () => {
    const h = await start();
    const task = h.taskController.current()!;
    const result = await h.executeRawTool("minecraft_move_to", {
      turnLease: h.budgetLeases[0],
      x: 300,
      y: 64,
      z: 0,
    });
    const pending = JSON.parse(result.text);
    expect(pending.status).toBe("confirmation_required");
    h.codex.releaseTurnResult(
      0,
      JSON.stringify({ status: "active", reply: "", memoryCandidates: [] }),
    );
    await h.untilExecutionSettled();
    await h.emitOwnerText(preference);
    await h.untilChat("记住了，小柠。");
    expect(h.confirmations.hasGameActions(task.lease)).toBe(true);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(0);
    await h.ownerSays("!allow " + pending.confirmationId);
    await h.untilTurnSettled();
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(1);
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
  });

  it("keeps a new approval live if it arrives during the fresh world observation", async () => {
    const h = await start();
    const lease = h.taskController.current()!.lease;
    const observed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const snapshot = h.minecraft.snapshot.bind(h.minecraft);
    h.minecraft.snapshot = async (...args) => {
      if (h.codex.startedThreads.length > 2) {
        observed.resolve();
        await release.promise;
      }
      return snapshot(...args);
    };
    await h.emitOwnerText(preference);
    await observed.promise;
    const pending = h.confirmations.createGameAction(
      "long walk",
      { kind: "move_to", position: { x: 300, y: 64, z: 0 } },
      lease,
    );
    release.resolve();
    await h.untilExecutionSettled();
    expect(h.codex.turnsFor("execution")).toHaveLength(1);
    expect(h.taskController.current()?.lease).toEqual(lease);
    expect(h.confirmations.inspectGameAction(pending.id, lease).ok).toBe(true);
    expect(h.minecraft.calls.filter((c) => c.method === "moveTo")).toHaveLength(0);
  });
  it.each(["stop", "world_changed"])(
    "does not revive work after %s during thread refresh",
    async (event) => {
      const h = await start(true);
      try {
        await h.emitOwnerText(preference);
        await h.untilChat("记住了，小柠。");
        await h.untilThreadStart(2);
        if (event === "stop") await h.ownerSays("!stop");
        else h.minecraft.emit({ kind: "world_changed" });
      } finally {
        h.releaseThreadStart(2);
      }
      await h.untilTurnSettled();
      expect(h.taskController.current()).toBeNull();
      expect(h.codex.turnsFor("execution")).toHaveLength(1);
      expect(h.taskAuditEvents.filter((e) => e === "task_started")).toHaveLength(1);
    },
  );
});
