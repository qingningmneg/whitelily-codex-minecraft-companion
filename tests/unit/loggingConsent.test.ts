import { afterEach, expect, it, vi } from "vitest";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";
afterEach(() => vi.useRealTimers());
const trunk = [{ position: { x: 5, y: 65, z: 0 }, blockName: "oak_log" }];
function setup() {
  vi.useFakeTimers();
  const consent = new LoggingConsent();
  const refresh = vi.fn(() => true),
    clear = vi.fn(),
    say = vi.fn(async (_s: string) => {});
  const controller = new AbortController();
  const port = { beginBreakPreview: vi.fn(() => ({ refresh, clear })) };
  const ask = () => consent.ask(port, trunk, controller.signal, () => true, say);
  return { consent, controller, refresh, clear, say, port, ask };
}
it("refreshes until explicit consent and retires it immediately", async () => {
  const { consent, refresh, clear, say, port, ask } = setup();
  const pending = ask();
  await vi.advanceTimersByTimeAsync(4000);
  expect(say.mock.calls[0]?.[0]).toMatch(/橡木|橡树/u);
  expect(port.beginBreakPreview).toHaveBeenCalledWith(trunk);
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(consent.answer("是的，砍吧！")).toBe(true);
  await expect(pending).resolves.toBe("allowed");
  expect(clear).toHaveBeenCalledOnce();
  expect(consent.answer("可以")).toBe(false);
  await vi.advanceTimersByTimeAsync(60000);
  expect(clear).toHaveBeenCalledOnce();
});
it.each(["不砍了", "不是这棵", "不要", "先别动", "取消", "别砍了"])("rejects %s", async (text) => {
  const f = setup();
  const pending = f.ask();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.consent.answer(text)).toBe(true);
  await expect(pending).resolves.toBe("denied");
  expect(f.clear).toHaveBeenCalledOnce();
});
it.each(["他说可以", "可以吗？", "是这棵，先别动", "砍吧\n别砍", "把另外一棵也砍了"])(
  "never authorizes on %s",
  async (text) => {
    const f = setup();
    const pending = f.ask();
    await vi.advanceTimersByTimeAsync(1);
    f.consent.answer(text);
    f.controller.abort();
    await expect(pending).resolves.not.toBe("allowed");
    expect(f.clear).toHaveBeenCalledOnce();
  },
);
it("rejects early assent, expired replies and a changed tree", async () => {
  const f = setup();
  const first = f.ask();
  expect(f.consent.answer("好")).toBe(false);
  await vi.advanceTimersByTimeAsync(46000);
  await expect(first).resolves.toBe("timeout");
  expect(f.consent.answer("是的")).toBe(false);
  const second = f.ask();
  await vi.advanceTimersByTimeAsync(10);
  f.refresh.mockReturnValue(false);
  f.consent.answer("是的");
  await expect(second).resolves.toBe("changed");
  expect(f.clear).toHaveBeenCalledTimes(2);
});
it("fails closed if preview is not available", async () => {
  const f = setup();
  await expect(f.consent.ask({}, trunk, f.controller.signal, () => true, f.say)).resolves.toBe(
    "changed",
  );
  expect(f.say).not.toHaveBeenCalled();
});
it.each([
  ["oak_log", "清开树叶", "砍吧"],
  ["oak_leaves", "是的，砍树", "清开树叶"],
  ["oak_leaves", "就是这棵", "清理树叶"],
])("limits consent to the visible %s group when told %s", async (blockName, other, approve) => {
  const f = setup();
  const decision = f.consent.ask(
    f.port,
    [{ position: { x: 5, y: 65, z: 0 }, blockName }],
    f.controller.signal,
    () => true,
    f.say,
  );
  await vi.advanceTimersByTimeAsync(1);
  expect(f.consent.answer(other)).toBe(false);
  expect(f.consent.answer(approve)).toBe(true);
  await expect(decision).resolves.toBe("allowed");
});
