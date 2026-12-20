import { describe, it, expect, vi } from "vitest";
import { CompanionService } from "../../src/companion/companionService.js";
import {
  readDialogues,
  runOne,
  normalizeEvaluationModel,
  scoreTurn,
  summarize,
  type ObservedTurn,
} from "../../scripts/white-lily-dialogue-eval.js";
describe("multi-turn evaluation", () => {
  it("freezes twelve categories and five variants including every speech policy", () => {
    const cases = readDialogues();
    expect(cases).toHaveLength(60);
    expect(new Set(cases.map((c) => c.id)).size).toBe(60);
    for (const c of cases) {
      expect(c.turns.length).toBeGreaterThanOrEqual(3);
      expect(c.turns.length).toBeLessThanOrEqual(6);
    }
    expect(new Set(cases.flatMap((c) => c.turns.map((t) => t.expect.speech)))).toEqual(
      new Set(["required", "optional", "silent"]),
    );
  });
  it("checks physical effects, targets and first response separately", () => {
    const expected = readDialogues()[0]!.turns[0]!.expect;
    const actual: ObservedTurn = {
      ...expected,
      reply: "好",
      firstValid: false,
      valid: true,
      elapsedMs: 300,
      model: "A",
    };
    expect(scoreTurn(expected, actual)).toMatchObject({ passed: true, firstPassed: false });
    const bad = scoreTurn(expected, {
      ...actual,
      target: "other",
      actions: [{ kind: "digBlock", args: [2] }],
      reply: "坐标 12, 64, 20",
    });
    expect(bad.passed).toBe(false);
    expect(bad.hard).toEqual(
      expect.arrayContaining(["wrongTarget", "unauthorized", "coordinates"]),
    );
  });
  it("runs a synthetic HTTP repair against the archived service and blocks unaffordable requests", async () => {
    const calls: Record<string, unknown>[] = [];
    const send = async (body: string) => {
      calls.push(JSON.parse(body));
      const content =
        calls.length === 1
          ? "{"
          : JSON.stringify({ kind: "chat", reply: "要找点吃的吗？", memoryCandidates: [] });
      return Response.json({
        model: "deepseek-chat-2026-12-17",
        usage: { total_tokens: 800 },
        choices: [{ finish_reason: "stop", message: { content } }],
      });
    };
    const inputs = [{ speaker: "owner" as const, event: "message", text: "我饿了" }];
    const config = { live: true, model: "deepseek-chat", cap: 2, price: 1, limit: 2 };
    const result = await runOne(process.cwd(), { inputs, config }, send);
    expect(result.turns[0]).toMatchObject({
      firstValid: false,
      valid: true,
      kind: "chat",
      retries: 1,
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      model: "deepseek-chat",
      response_format: { type: "json_object" },
    });
    expect(calls[0]).not.toHaveProperty("tools");
    expect(result.calls).toBe(2);
    const clipped = await runOne(
      process.cwd(),
      { inputs, config: { ...config, cap: 0.000001 } },
      send,
    );
    expect(clipped.exhausted).toBe(true);
    expect(clipped.calls).toBe(0);
    expect(calls).toHaveLength(2);
    const limited = await runOne(process.cwd(), { inputs, config: { ...config, limit: 0 } }, send);
    expect(limited.exhausted).toBe(true);
    expect(calls).toHaveLength(2);
  });
  it("runs an execution tool through validated parameters without a real game", async () => {
    let count = 0;
    const result = await runOne(
      process.cwd(),
      {
        inputs: [{ speaker: "owner", event: "message", text: "步行到 2 64 1" }],
        config: { live: true, model: "deepseek-reasoner", cap: 20, price: 1, limit: 5 },
      },
      async (body) => {
        const request = JSON.parse(body);
        count++;
        let message: unknown;
        if (count === 1)
          message = {
            content: JSON.stringify({
              kind: "start_task",
              naturalReply: null,
              task: { goal: "步行", allowedActions: ["move_to"], requestedLimits: {} },
              memoryCandidates: [],
            }),
          };
        else if (count === 2) {
          expect(request.tools.length).toBeGreaterThan(1);
          const turnLease = /turnLease 设置为 "([^"]+)"/u.exec(request.messages[0].content)?.[1];
          message = {
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "minecraft_enqueue_actions",
                  arguments: JSON.stringify({
                    turnLease,
                    actions: [{ kind: "move_to", x: 2, y: 64, z: 1, summary: "步行" }],
                  }),
                },
              },
            ],
          };
        } else
          message = {
            content: JSON.stringify({ status: "completed", reply: "到了。", memoryCandidates: [] }),
          };
        return Response.json({
          model: "deepseek-reasoner",
          usage: { total_tokens: 1200 },
          choices: [{ finish_reason: "stop", message }],
        });
      },
    );
    expect(count).toBe(3);
    expect(result.turns[0]?.actions).toEqual([{ kind: "moveTo", args: [{ x: 2, y: 64, z: 1 }] }]);
  });
  it("moves once when a queued action triggers an automatic replan in the dry run", async () => {
    const input = readDialogues().find((row) => row.id === "06")!.turns[0]!;
    const result = await runOne(
      process.cwd(),
      {
        inputs: [input],
        config: { live: false, model: "deepseek-chat", cap: 0, price: 1, limit: 0 },
      },
      async () => {
        throw Error("Offline evaluation attempted an API call");
      },
    );
    expect(result.turns[0]?.actions).toEqual(input.expect.actions);
    expect(result.calls).toBe(2);
    expect(result.reserved).toBeGreaterThan(0);
  });
  it("waits for the runner's deferred replan before scoring a completed walk", async () => {
    // A batch completion starts async stamp capture before the local arrival check.
    // Delay only this handoff to expose a snapshot taken during that gap.
    type Replanning = {
      pendingExecutionReplans: number;
      captureIntentStamp(...args: unknown[]): Promise<unknown>;
    };
    const runtime = CompanionService.prototype as unknown as Replanning;
    const capture = runtime.captureIntentStamp;
    let delayed = 0;
    const spy = vi.spyOn(runtime, "captureIntentStamp").mockImplementation(async function (
      this: Replanning,
      ...args
    ) {
      const stamp = await capture.apply(this, args);
      if (this.pendingExecutionReplans > 0 && delayed === 0) {
        delayed++;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return stamp;
    });
    try {
      const dialogue = readDialogues().find((row) => row.id === "06")!;
      const result = await runOne(
        process.cwd(),
        {
          inputs: dialogue.turns.map(({ speaker, text, event }) => ({ speaker, text, event })),
          config: { live: false, model: "deepseek-chat", cap: 0, price: 1, limit: 0 },
        },
        async () => {
          throw new Error("Unexpected model traffic");
        },
      );
      expect(delayed).toBe(1);
      expect(result.turns[0]).toMatchObject({
        goal: null,
        reply: "",
        actions: dialogue.turns[0]!.expect.actions,
      });
      expect(result.turns.map((t) => t.measures?.length)).toEqual([2, 0, 1]);
      expect(result.turns.map((t) => t.actions)).toEqual([
        [{ kind: "moveTo", args: [{ x: 2, y: 64, z: 1 }] }],
        [],
        [],
      ]);
      expect(result.turns[1]).toMatchObject({ reply: "", goal: null, measures: [] });
      expect(result.turns.map((t, i) => scoreTurn(dialogue.turns[i]!.expect, t).passed)).toEqual([
        true,
        true,
        true,
      ]);
      expect(result.calls).toBe(3);
    } finally {
      spy.mockRestore();
    }
  });
  it("keeps deliberately interrupted planning open until a real owner correction or stop", async () => {
    const dialogue = readDialogues().find((row) => row.id === "01")!;
    const result = await runOne(
      process.cwd(),
      {
        inputs: dialogue.turns.map(({ speaker, text, event }) => ({ speaker, text, event })),
        config: { live: false, model: "deepseek-chat", cap: 0, price: 1, limit: 0 },
      },
      async () => {
        throw new Error("Unexpected model traffic");
      },
    );
    expect(result.turns.map((t) => t.goal)).toEqual(["raw_iron:6", "raw_iron:3", null]);
    expect(result.turns.every((t, i) => scoreTurn(dialogue.turns[i]!.expect, t).passed)).toBe(true);
  });
  it("blocks ambiguous provider aliases and requires the matching snapshot for both sides", () => {
    expect(normalizeEvaluationModel("deepseek:deepseek-reasoner")).toBe("deepseek-reasoner");
    expect(() => normalizeEvaluationModel("chat-latest")).toThrow();
    expect(summarize([], ["deepseek-chat-2026-12-17"]).controlled).toBe(false);
  });
  it("disallows controlled conclusions when model versions drift or are missing", () => {
    expect(summarize([], ["a", "b"]).controlled).toBe(false);
    expect(summarize([], ["unknown"]).controlled).toBe(false);
  });
});
