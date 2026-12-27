import { afterEach, expect, it, vi } from "vitest";
import { ChatCompletionClient, DeepSeekInference } from "../../src/codex/chatCompletionClient.js";
import { parseDesktopCommandResult } from "../../src/desktop/desktopProtocol.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

type Harness = Awaited<ReturnType<typeof createCompanionHarness>>;
const fixtures: Harness[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await teardownCompanionHarnesses(fixtures.splice(0));
});
async function setup() {
  const h = await createCompanionHarness({});
  fixtures.push(h);
  await h.service.start("deepseek-reasoner");
  return h;
}
async function request(h: Harness) {
  expect(h.service.submitOwnerMessage("今天的心情怎么样？")).toBe(true);
  h.fireMergeTimers();
  await vi.waitFor(() => expect(h.codex.sendTurn).toHaveBeenCalled());
  await h.untilTurnSettled();
}
const privateText = "private-provider-detail";
const failure = async (code: number | string) => {
  vi.stubGlobal("fetch", async () => {
    if (typeof code === "number") return new Response(privateText, { status: code });
    throw new TypeError(privateText, { cause: Object.assign(new Error(privateText), { code }) });
  });
  const c = new ChatCompletionClient("deepseek", new DeepSeekInference("placeholder"));
  await c.start();
  const t = await c.startThread({ cwd: ".", model: "deepseek-chat", reasoningEffort: "low" });
  try {
    return await c.sendTurn(t, "test");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return error;
  } finally {
    await c.stop();
  }
};
it.each([
  ["ECONNREFUSED", "refused", "代理"],
  ["ECONNRESET", "disconnected", "中断"],
  ["ENOTFOUND", "dns", "解析"],
  ["UND_ERR_CONNECT_TIMEOUT", "timeout", "超时"],
  ["CERT_HAS_EXPIRED", "certificate", "证书"],
  [401, "auth", "认证"],
  [403, "access", "权限"],
  [402, "quota", "余额"],
  [429, "rate", "频繁"],
  [503, "busy", "繁忙"],
  [500, "service", "服务"],
  [422, "request", "请求"],
  [504, "timeout", "超时"],
] as const)(
  "classifies %s at the API boundary and only publishes a safe hint",
  async (status, reason, visible) => {
    const h = await setup();
    const result = await failure(status);
    expect(String(result) + JSON.stringify(result)).not.toContain(privateText);
    vi.spyOn(h.codex, "sendTurn").mockImplementationOnce(async () => {
      if (result instanceof Error) throw result;
      return result;
    });
    await request(h);
    expect(h.minecraft.chatLog.join("")).toContain("DeepSeek");
    expect(h.minecraft.chatLog.join("")).toContain(visible);
    expect(h.minecraft.chatLog.join("")).not.toContain(privateText);
    expect(h.service.desktopModelIssue()).toEqual({ provider: "deepseek", reason });
    expect(h.mode.snapshot().paused).toBe([401, 402, 403].includes(Number(status)));
  },
);
it("shows the cause through three failures and a failed recovery, never treating a proxy refusal as a timeout", async () => {
  const h = await setup();
  const err = await failure("ECONNREFUSED");
  if (!(err instanceof Error)) throw new Error();
  const send = vi.spyOn(h.codex, "sendTurn").mockRejectedValue(err);
  for (let i = 0; i < 3; i++) {
    send.mockClear();
    await request(h);
  }
  expect(h.mode.snapshot().paused).toBe(true);
  expect(h.minecraft.chatLog.at(-1)).toMatch(/拒绝.*暂停/u);
  expect(h.minecraft.chatLog.join("")).not.toMatch(/超时|Codex/u);
  const next = await failure("ENOTFOUND");
  send.mockRejectedValue(next);
  await h.ownerSays("!resume");
  await vi.waitFor(() => expect(h.service.desktopRecoveryState()).toBe("failed"));
  expect(h.service.desktopModelIssue()).toEqual({ provider: "deepseek", reason: "dns" });
  expect(h.minecraft.chatLog.at(-1)).toContain("解析");
});
it("clears an old advisory on the next successful reply", async () => {
  const h = await setup();
  const send = vi.spyOn(h.codex, "sendTurn").mockRejectedValueOnce(await failure("ECONNREFUSED"));
  await request(h);
  expect(h.service.desktopModelIssue()?.reason).toBe("refused");
  send.mockClear();
  send.mockResolvedValueOnce({
    threadId: "t",
    turnId: "n",
    status: "completed",
    text: JSON.stringify({ kind: "chat", naturalReply: "挺好的。", memoryCandidates: [] }),
  });
  await request(h);
  expect(h.service.desktopModelIssue()).toBeUndefined();
});
it("reports the actual time spent waiting for local inference", async () => {
  const h = await createCompanionHarness({ deferredIntentTurns: [0] });
  fixtures.push(h);
  await h.service.start("qwen3:8b");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await h.emitOwnerText("今天有什么安排");
  await vi.advanceTimersByTimeAsync(20000);
  await h.untilTurnSettled();
  expect(h.service.desktopModelIssue()).toEqual({
    provider: "local",
    reason: "timeout",
    seconds: 20,
  });
  expect(h.minecraft.chatLog.at(-1)).toMatch(/本机.*20 秒.*超时/u);
  expect(h.mode.snapshot().paused).toBe(false);
});
it("only transports a closed set of diagnostic fields through desktop IPC", () => {
  const read = (modelIssue: unknown) =>
    parseDesktopCommandResult({ kind: "read_companion_transcript" }, { entries: [], modelIssue });
  const ok = { provider: "deepseek", reason: "timeout", seconds: 20 };
  expect(read(ok)).toEqual({ entries: [], modelIssue: ok });
  for (const bad of [
    { ...ok, reason: privateText },
    { ...ok, provider: privateText },
    { ...ok, seconds: -1 },
    { ...ok, stack: privateText },
  ])
    expect(() => read(bad)).toThrow();
});
