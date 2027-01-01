import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { publicModelSpeech } from "../../src/companion/publicModelSpeech.js";
import { claimsItemHandoff } from "../../src/companion/heldItemReply.js";
import { LoggingConsent } from "../../src/companion/loggingConsent.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const target = { x: -118, y: 64, z: 14 };
const permit = "同意绕行拾取";

async function prompt(kind: "detour" | "recover" = "detour") {
  const consent = new LoggingConsent();
  const controller = new AbortController();
  let live = true;
  let question = "";
  const say = async (line: string) => {
    question = line;
  };
  const result =
    kind === "detour"
      ? consent.askDetour(controller.signal, () => live, say)
      : consent.askWorkshop(kind, target, controller.signal, () => live, say);
  expect(consent.answer(permit, "game")).toBe(false);
  await Promise.resolve();
  return { consent, controller, result, question, invalidate: () => (live = false) };
}

it("discloses a single bounded return trip to this drop and accepts only its own permit", async () => {
  const { consent, question, result } = await prompt();
  expect(consent.waitingForWorkshop).toBe("detour");
  expect(publicModelSpeech(question)).toBe(question);
  expect(claimsItemHandoff(question)).toBe(false);
  expect(question).not.toContain("掉到柱子后面");
  expect(question).toContain("绕过去捡吗");
  expect(question.length).toBeLessThan(240);
  for (const part of [
    "桌面",
    "游戏里",
    "只收回这 1 根原木",
    "同一条干路",
    "单程不超过 4 格",
    "不改地形",
    "未核实就停止",
    permit,
    "45 秒",
  ])
    expect(question).toContain(part);
  for (const reply of ["同意拆掩体", "好", "同意", "同意绕行拾取并拆柱", "同意绕行拾取\n"])
    expect(consent.answer(reply)).toBe(false);
  expect(consent.answer(permit)).toBe(false);
  expect(consent.answer(permit, "desktop")).toBe(false);
  expect(consent.answer(permit, "game")).toBe(true);
  expect(await result).toBe("allowed");
  expect(consent.answer(permit, "game")).toBe(false);
});

it("keeps normal dismantling consent separate", async () => {
  const { consent, question, result } = await prompt("recover");
  expect(question).not.toContain(permit);
  expect(consent.answer(permit, "game")).toBe(false);
  expect(consent.answer("同意拆掩体")).toBe(true);
  expect(await result).toBe(true);
});

it.each(["cancel", "abort", "invalidate", "expire"])(
  "refuses a stale detour after %s",
  async (mode) => {
    const { consent, controller, result, invalidate } = await prompt();
    if (mode === "cancel") consent.answer("取消", "desktop");
    if (mode === "abort") controller.abort();
    if (mode === "invalidate") {
      invalidate();
      consent.answer(permit, "game");
    }
    if (mode === "expire") {
      await vi.advanceTimersByTimeAsync(44_999);
      expect(consent.waiting).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(consent.waiting).toBe(false);
    expect(await result).toBe(
      mode === "expire" ? "timeout" : mode === "cancel" ? "denied" : "changed",
    );
    expect(consent.answer(permit, "game")).toBe(false);
  },
);

it("never opens a permit on failed publication", async () => {
  const consent = new LoggingConsent();
  expect(
    await consent.askDetour(
      new AbortController().signal,
      () => true,
      async () => {
        throw new Error("transport unavailable");
      },
    ),
  ).toBe("unavailable");
  expect(consent.answer(permit, "game")).toBe(false);
});
