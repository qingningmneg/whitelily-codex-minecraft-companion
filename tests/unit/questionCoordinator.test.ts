import { describe, expect, it } from "vitest";
import {
  QuestionCoordinator,
  type QuestionInput,
} from "../../src/companion/questionCoordinator.js";
import { TaskControllerBudget } from "../../src/safety/taskBudget.js";
import { TurnToolBudget } from "../../src/mcp/toolBudget.js";

const input: QuestionInput = {
  goalId: "current-goal",
  ownerRevision: 1,
  worldGeneration: 2,
  openedAt: 1000,
  originalDeadline: 500000,
  purpose: "material_help",
  question: "你能给我一些种子吗？",
};
function fixture() {
  let now = 1000;
  let timer: (() => void) | undefined;
  let cleared = 0;
  const q = new QuestionCoordinator({
    now: () => now,
    setTimer: (callback) => {
      timer = callback;
      return {};
    },
    clearTimer: () => {
      cleared++;
    },
  });
  return {
    q,
    time: (value: number) => {
      now = value;
    },
    fire: () => timer?.(),
    cleared: () => cleared,
  };
}
describe("bounded owner questions", () => {
  it("never lets an old expiry callback expire a replacement question", () => {
    const timers: Array<() => void> = [];
    let expired = 0;
    const q = new QuestionCoordinator({
      now: () => 1000,
      setTimer: (callback) => {
        timers.push(callback);
        return timers.length;
      },
      clearTimer: () => undefined,
      onExpired: () => {
        expired++;
      },
    });
    const first = q.open(input);
    q.invalidate("replacement");
    const next = q.open(input);
    timers[0]!();
    expect(q.snapshot()).toMatchObject({ id: next.id, status: "pending" });
    expect(next.id).not.toBe(first.id);
    expect(expired).toBe(0);
  });
  it("allows only a single pending question and limits ttl by the original goal deadline", () => {
    const f = fixture();
    const first = f.q.open({ ...input, originalDeadline: 9000 });
    expect(first.expiresAt).toBe(9000);
    expect(() => f.q.open(input)).toThrow("QUESTION_ALREADY_PENDING");
    f.q.invalidate("stop");
    expect(f.q.open(input).expiresAt).toBe(301000);
  });
  it("resumes once for a trusted information answer, not for a promise treated as inventory", () => {
    const f = fixture();
    const view = f.q.open(input);
    const answer = {
      questionId: view.id,
      ownerRevision: 1,
      worldGeneration: 2,
      receivedAt: 1001,
      kind: "answer" as const,
    };
    f.time(1001);
    expect(f.q.answer(answer)).toEqual({ resume: true, reasonCode: null });
    expect(f.q.answer(answer).resume).toBe(false);
    expect(f.cleared()).toBe(1);
  });
  it("refuses stale owner/world identity, late answers and exact expiry boundary", () => {
    for (const changes of [
      { ownerRevision: 0 },
      { worldGeneration: 1 },
      { receivedAt: 9000 },
      { receivedAt: 999 },
    ]) {
      const f = fixture();
      const view = f.q.open({ ...input, originalDeadline: 9000 });
      f.time(changes.receivedAt === 9000 ? 9000 : 1001);
      expect(
        f.q.answer({
          questionId: view.id,
          ownerRevision: 1,
          worldGeneration: 2,
          receivedAt: 1001,
          kind: "answer",
          ...changes,
        }).resume,
      ).toBe(false);
    }
  });
  it("invalidates on stop, expiry or replacement without reviving its id", () => {
    const f = fixture();
    const view = f.q.open(input);
    f.q.invalidate("owner_stop");
    expect(
      f.q.answer({
        questionId: view.id,
        ownerRevision: 1,
        worldGeneration: 2,
        receivedAt: 1001,
        kind: "answer",
      }).resume,
    ).toBe(false);
    f.q.open({ ...input, originalDeadline: 2000 });
    f.time(2000);
    f.fire();
    expect(f.q.snapshot()?.status).toBe("expired");
    expect(new QuestionCoordinator({ now: () => 2000 }).snapshot()).toBeNull();
  });
  it("never grants permission or resumes on ambiguous, chat or permission answers", () => {
    const f = fixture();
    const view = f.q.open(input);
    f.time(1001);
    for (const kind of ["chat", "ambiguous", "permission_decision"] as const)
      expect(
        f.q.answer({
          questionId: view.id,
          ownerRevision: 1,
          worldGeneration: 2,
          receivedAt: 1001,
          kind,
        }),
      ).toEqual({ resume: false, reasonCode: "QUESTION_NEEDS_INFORMATION" });
    expect(f.q.snapshot()?.status).toBe("pending");
  });
  it("does not reset the original high-level task cost or deadline when a new tool turn opens", () => {
    let now = 0;
    const taskBudget = new TaskControllerBudget({ now: () => now });
    const task = taskBudget.begin();
    const tools = new TurnToolBudget(taskBudget);
    const lease = tools.begin(task);
    for (let i = 0; i < 20; i++) expect(tools.consume("get_state", lease).ok).toBe(true);
    const before = taskBudget.snapshot();
    tools.end();
    now = 10000;
    const f = fixture();
    const view = f.q.open(input);
    f.time(1001);
    expect(
      f.q.answer({
        questionId: view.id,
        ownerRevision: 1,
        worldGeneration: 2,
        receivedAt: 1001,
        kind: "answer",
      }).resume,
    ).toBe(true);
    tools.begin(task);
    const after = taskBudget.snapshot();
    expect(after.toolCalls).toBe(20);
    expect(after.startedAt).toBe(before.startedAt);
    expect(after.limits.maxDurationMs).toBe(before.limits.maxDurationMs);
    tools.end();
    taskBudget.invalidate("completed");
  });
  it("rejects oversized questions and expired or malformed opening authority", () => {
    const f = fixture();
    for (const changes of [
      { question: "x".repeat(241) },
      { originalDeadline: 1000 },
      { ownerRevision: -1 },
      { purpose: "grant_permission" },
    ])
      expect(() => f.q.open({ ...input, ...changes } as QuestionInput)).toThrow();
    expect(f.q.snapshot()).toBeNull();
  });
  it("rejects future openings and future answer receipt timestamps", () => {
    const f = fixture();
    expect(() => f.q.open({ ...input, openedAt: 2000 })).toThrow("QUESTION_TIME_INVALID");
    const q = f.q.open(input);
    expect(
      f.q.answer({
        questionId: q.id,
        ownerRevision: 1,
        worldGeneration: 2,
        receivedAt: 2000,
        kind: "answer",
      }).resume,
    ).toBe(false);
    expect(f.q.snapshot()?.status).toBe("pending");
  });
  it("rejects an answer timestamp later than the trusted clock without settling the ticket", () => {
    const f = fixture();
    const q = f.q.open(input);
    expect(
      f.q.answer({
        questionId: q.id,
        ownerRevision: 1,
        worldGeneration: 2,
        receivedAt: 2000,
        kind: "answer",
      }).resume,
    ).toBe(false);
    expect(f.q.snapshot()?.status).toBe("pending");
  });
  it("remains terminal when an expiry notification throws", () => {
    let now = 1000;
    const q = new QuestionCoordinator({
      now: () => now,
      setTimer: () => ({}),
      clearTimer: () => undefined,
      onExpired: () => {
        throw new Error("observer failed");
      },
    });
    q.open({ ...input, originalDeadline: 2000 });
    now = 2000;
    expect(() => q.snapshot()).not.toThrow();
    expect(q.snapshot()?.status).toBe("expired");
  });
  it("does not expire a live question for a rejected future receipt beyond its deadline", () => {
    let expired = 0;
    const q = new QuestionCoordinator({
      now: () => 1000,
      setTimer: () => ({}),
      clearTimer: () => undefined,
      onExpired: () => {
        expired++;
      },
    });
    const ticket = q.open({ ...input, originalDeadline: 9000 });
    expect(
      q.answer({
        questionId: ticket.id,
        ownerRevision: 1,
        worldGeneration: 2,
        receivedAt: 10000,
        kind: "answer",
      }).resume,
    ).toBe(false);
    expect(q.snapshot()?.status).toBe("pending");
    expect(expired).toBe(0);
  });
});
