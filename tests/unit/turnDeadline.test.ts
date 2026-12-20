import { TurnToolBudget } from "../../src/mcp/toolBudget.js";
import { afterEach, expect, it, vi } from "vitest";
import { turnWaitMs, TurnDeadline } from "../../src/companion/turnDeadline.js";
afterEach(() => {
  vi.useRealTimers();
});
it("reserves one second to settle inside the task deadline", () => {
  expect([
    turnWaitMs("intent"),
    turnWaitMs("execution", 1400),
    turnWaitMs("execution", 700),
  ]).toEqual([20000, 400, 0]);
});
it.each([60000, 120000, 80000])(
  "suspends the model timer during a %d ms operation and resumes only once",
  (ms) => {
    vi.useFakeTimers();
    const timeout = vi.fn();
    const timer = new TurnDeadline("execution", Date.now() + 300000, timeout);
    timer.start();
    timer.acknowledge();
    vi.advanceTimersByTime(44000);
    const first = timer.enterTool();
    const second = timer.enterTool();
    first();
    first();
    vi.advanceTimersByTime(ms);
    expect(timeout).not.toHaveBeenCalled();
    second();
    vi.advanceTimersByTime(44999);
    expect(timeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(timeout).toHaveBeenCalledOnce();
    expect(timer.metrics().toolMs).toBe(ms);
  },
);
it("cannot extend a hard deadline by finishing a tool late", () => {
  vi.useFakeTimers();
  const timeout = vi.fn();
  const timer = new TurnDeadline("execution", Date.now() + 60000, timeout);
  timer.start();
  const exit = timer.enterTool();
  vi.advanceTimersByTime(58000);
  exit();
  vi.advanceTimersByTime(1000);
  expect(timeout).toHaveBeenCalledOnce();
});

it("returns a release for a trusted live admission and ignores a stale turn", () => {
  vi.useFakeTimers();
  const budget = new TurnToolBudget();
  const token = budget.begin();
  const timeout = vi.fn(),
    clock = new TurnDeadline("execution", undefined, timeout);
  budget.observeTools(token, () => clock.enterTool());
  clock.start();
  const finish = budget.enterTool(token);
  vi.advanceTimersByTime(61000);
  expect(timeout).not.toHaveBeenCalled();
  finish();
  finish();
  vi.advanceTimersByTime(44000);
  budget.enterTool("expired")();
  vi.advanceTimersByTime(1000);
  expect(timeout).toHaveBeenCalledOnce();
  budget.end();
});
it("keeps concurrent admissions independent and releases each request once even on an exception", async () => {
  const budget = new TurnToolBudget(),
    token = budget.begin();
  const exit = vi.fn(),
    enter = vi.fn(() => exit);
  budget.observeTools(token, enter);
  let release!: () => void;
  const blocked = budget.runTool(token, async () => {
    budget.preflightQueuedActions(["move_to"], token);
    budget.consumeQueuedActions(["move_to"], token);
    await new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  await expect(
    budget.runTool(token, async () => {
      await Promise.resolve();
      budget.consume("get_state", token);
      throw new Error("provider unavailable");
    }),
  ).rejects.toThrow("provider unavailable");
  expect(enter).toHaveBeenCalledTimes(2);
  expect(exit).toHaveBeenCalledOnce();
  release();
  await blocked;
  expect(exit).toHaveBeenCalledTimes(2);
  budget.end();
});
