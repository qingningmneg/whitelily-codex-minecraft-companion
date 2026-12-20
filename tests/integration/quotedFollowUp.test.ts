import { announcesNextQuote, isQuotedFollowUp } from "../../src/companion/quotedFollowUp.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ScopedMemoryStore } from "../../src/memory/scopedMemoryStore.js";
import {
  createCompanionHarness,
  teardownCompanionHarnesses,
  type CompanionHarnessOptions,
} from "../support/companionHarness.js";

const report = "你先听着。我下句照原样转述她说的话。";
const jump = JSON.stringify({
  kind: "start_task",
  naturalReply: null,
  memoryCandidates: [],
  task: { goal: "原地跳一下", allowedActions: ["jump"], requestedLimits: {} },
});
const chat = JSON.stringify({ kind: "chat", reply: "我在。", memoryCandidates: [] });
type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const harnesses: Harness[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(harnesses.splice(0));
});
async function setup(options: CompanionHarnessOptions = {}) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    intentResponses: [chat, jump],
    executionResponses: [JSON.stringify({ status: "completed", reply: "", memoryCandidates: [] })],
    ...options,
  });
  harnesses.push(h);
  const tp = vi.fn(async () => {});
  const read = vi.fn(() => undefined);
  Object.assign(h.minecraft, { teleportToOwner: tp, getResourceReader: read });
  await h.start();
  const game = (message: string, username = "TestOwner") =>
    h.minecraft.emit({ kind: "chat", username, message });
  const flush = async () => {
    h.fireMergeTimers();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await h.untilTurnSettled();
  };
  return { h, tp, read, game, flush };
}

it("keeps an announced quote out of all model threads and processes the next real instruction", async () => {
  const { h, game, flush } = await setup();
  game(report);
  await flush();
  game("别人的插话", "Guest");
  h.service.recordCompanionSay("好，我听着。");
  expect(h.service.submitOwnerMessage("原地跳一下。")).toBe(true);
  await flush();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(h.service.recentTranscript().at(-1)?.text).toContain("转述");
  expect(h.budgetLeases).toHaveLength(0);
  await h.ownerSays("接下来听我的。");
  const prompt = h.codex.turnsFor("intent")[0]!.text;
  expect(prompt).not.toContain("原地跳一下");
  expect(prompt).not.toContain(report);
  await h.ownerSays("原地跳一下。");
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
});

it.each([
  "过来",
  "附近有没有小麦",
  "!find wheat",
  "!tp",
  "进入自主模式",
  "!mode autonomous",
  "!scout oak_log 8",
  "!survival eat",
])("blocks quoted local %s even when both lines arrive before merging", async (message) => {
  const { h, tp, read, game, flush } = await setup();
  expect(h.service.submitOwnerMessage("我下一句只是转述他说的话，你听着就好。")).toBe(true);
  game(message);
  await flush();
  expect(h.codex.turnsFor("intent")).toHaveLength(0);
  expect(h.mode.getMode()).toBe("friend");
  expect(tp).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(h.minecraft.chatLog.at(-1)).toContain("转述");
  game("过来");
  await flush();
  expect(tp).toHaveBeenCalledOnce();
});

it.each(["以后叫我副队长", "以后随时都可以种小麦"])(
  "does not accept a quoted preference or grant: %s",
  async (message) => {
    const storageDirectory = await mkdtemp(join(tmpdir(), "lily-quotation-"));
    const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
    const { h, game, flush } = await setup({
      storageDirectory,
      scopedMemories: store,
      intentResponses: [
        chat,
        message.includes("小麦")
          ? JSON.stringify({ kind: "grant_farming_permission", scope: "global", reply: null })
          : chat,
      ],
    });
    const before = await store.export();
    game(report);
    await flush();
    game(message);
    await flush();
    expect(h.currentFarmingPreferenceStatus()).toBe("unknown");
    expect(await store.export()).toMatchObject({
      records: before.records,
      revision: before.revision,
    });
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
  },
);

it.each(["erase", "scope", "restart", "reconnect", "owner", "expiry"])(
  "discards the marker on %s",
  async (boundary) => {
    const storageDirectory = await mkdtemp(join(tmpdir(), "lily-quotation-"));
    const store = new ScopedMemoryStore(join(storageDirectory, "scope.json"));
    const id = {
      ownerUsername: "TestOwner",
      revision: 1,
      configured: true,
      presence: "online",
    } as const;
    const { h, game, flush } = await setup({
      storageDirectory,
      scopedMemories: store,
      ownerIdentitySnapshot: id,
    });
    game(report);
    await flush();
    if (boundary === "erase") await store.clear();
    if (boundary === "scope") h.service.setMemoryScope({ mode: "world", worldId: "next" });
    if (boundary === "restart") await h.restart();
    if (boundary === "reconnect") {
      h.minecraft.emit({ kind: "disconnected", reason: "test" });
      h.minecraft.emit({ kind: "connected" });
    }
    if (boundary === "owner") {
      const next = { ...id, revision: 2 };
      h.setOwnerIdentitySnapshot(next);
      h.service.ownerIdentityChanged(next);
      await h.ownerSays("!resume");
    }
    if (boundary === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60_000);
    await h.ownerSays("你好");
    expect(h.codex.turnsFor("intent")).toHaveLength(1);
  },
);

it("does not swallow genuine instructions that the owner explicitly announces", async () => {
  const { h } = await setup();
  await h.ownerSays("我们来配合一下。下一句就是我让你现在做的动作，按我说的做。");
  await h.ownerSays("原地跳一下。");
  expect(h.codex.turnsFor("execution")).toHaveLength(1);
});

it.each(["!stop", "!pause", "先停一下"])("preserves emergency control %s", async (message) => {
  const { h, game } = await setup();
  game(report);
  await h.ownerSays(message);
  expect(h.mode.snapshot().paused).toBe(true);
});

it.each(["!survival off", "别采了"])(
  "keeps the existing owner withdrawal route %s",
  async (message) => {
    const { h, game, flush } = await setup();
    game(report);
    game(message);
    await flush();
    expect(h.minecraft.chatLog.at(-1)).toMatch(/已关闭|已撤销/);
  },
);

it("blocks quoted confirmation while preserving a following denial", async () => {
  const { h, game, flush } = await setup();
  await h.ownerSays("!memory clear");
  const id = h.minecraft.chatLog.at(-1)!.match(/!allow (\d+)/u)![1]!;
  game(report);
  await flush();
  game("!allow " + id);
  await flush();
  expect(h.minecraft.chatLog.at(-1)).toContain("转述");
  game(report);
  await flush();
  await h.ownerSays("!deny " + id);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/拒绝|取消/);
});

it("blocks quoted recall even in model-only fallback", async () => {
  const { h, game, flush, tp } = await setup({
    intentResponses: [new Error("Codex app server exited")],
  });
  await h.emitOwnerText("帮忙看看");
  await h.untilTurnSettled();
  expect(h.service.desktopRecoveryState()).toBe("failed");
  game(report);
  game("过来");
  await flush();
  expect(tp).not.toHaveBeenCalled();
  game("过来");
  await flush();
  expect(tp).toHaveBeenCalledOnce();
});

it("does not turn a quoted phrase into another notice or an executable proposal", async () => {
  const { game, flush, tp } = await setup();
  game(report);
  game(report);
  game("来我身边");
  await flush();
  expect(tp).toHaveBeenCalledOnce();
});

it("cannot resume a manual pause with an announced command", async () => {
  const { h, game, flush } = await setup();
  await h.ownerSays("!pause");
  game(report);
  game("!resume");
  await flush();
  expect(h.mode.snapshot().paused).toBe(true);
  await h.ownerSays("!resume");
  expect(h.mode.snapshot().paused).toBe(false);
});
it("keeps a live action confirmation pending when the desktop submission is a quotation", async () => {
  const task = JSON.stringify({
    kind: "start_task",
    naturalReply: null,
    task: { goal: "travel far", allowedActions: ["move_to"], requestedLimits: {} },
    memoryCandidates: [],
  });
  const { h, game } = await setup({
    deferredTurns: [0],
    intentResponses: [task],
    executionResponses: [JSON.stringify({ status: "active", reply: "", memoryCandidates: [] })],
  });
  await h.emitOwnerText("travel far");
  await h.untilCodexTurns(1);
  const raw = await h.executeRawTool("minecraft_move_to", {
    x: 300,
    y: 64,
    z: 0,
    turnLease: h.budgetLeases[0],
  });
  const id = JSON.parse(raw.text).confirmationId;
  expect(id).toEqual(expect.any(Number));
  h.codex.releaseTurnResult(0);
  await h.untilExecutionSettled();
  game(report);
  expect(h.service.submitDesktopConfirmation("!allow " + id)).toBe(false);
  expect(h.service.submitDesktopConfirmation("!deny " + id)).toBe(true);
});

it.each([
  report,
  "我下一条只是引用她的原话。",
  "下一句是队友的原话。",
  "下一句话我只是在复述旅店老板的建议，你听着就好。",
  "我下一条消息会原样转达他的意思。",
])("scopes the following quote to one owner message after %s", (notice) => {
  const history = [
    { role: "owner", text: notice },
    { role: "companion", text: "你说吧。" },
  ] as const;
  expect(isQuotedFollowUp(history, "过来")).toBe(true);
  expect(isQuotedFollowUp(history, "!allow 9")).toBe(true);
  expect(isQuotedFollowUp(history, "!stop")).toBe(false);
  expect(isQuotedFollowUp([...history, { role: "owner", text: "在吗" }], "过来")).toBe(false);
  expect(isQuotedFollowUp([...history, { role: "owner", text: report }], "过来")).toBe(false);
});

it.each([
  "下一句我不是转述，照我说的做。",
  "如果我下一句转述他的动作呢？",
  "下一句请照我说的做。",
  "下一句只是转述吗？",
  "他们说我下一句会转述。",
  "下一句我只是转述他的原话：坐下。",
  "!memory search 花园。下一句是他的原话",
])("does not arm from %s", (text) => {
  expect(announcesNextQuote(text)).toBe(false);
});
