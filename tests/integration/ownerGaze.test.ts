import { afterEach, describe, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import { classifyLocalRequest } from "../../src/companion/localOwnerRoute.js";

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => {
  await teardownCompanionHarnesses(active.splice(0));
});
async function setup() {
  const h = await createCompanionHarness({ compatibilityVerified: true });
  active.push(h);
  const face = vi.fn(
    async (
      _owner: string,
      _signal: AbortSignal,
    ): Promise<"aligned" | "missing" | "overlap" | "unconfirmed"> => "aligned",
  );
  Object.assign(h.minecraft, { faceOwner: face });
  await h.start();
  const say = async (text: string, desktop = false) => {
    const n = h.minecraft.chatLog.length;
    if (desktop) expect(h.service.submitOwnerMessage(text)).toBe(true);
    else h.minecraft.emit({ kind: "chat", username: "TestOwner", message: text });
    h.fireMergeTimers();
    await vi.waitFor(() => expect(h.minecraft.chatLog.length).toBeGreaterThan(n), { interval: 15 });
    return h.minecraft.chatLog.at(-1);
  };
  return { h, face, say };
}
describe("owner gaze", () => {
  it.each([
    "看着我",
    "看我",
    "白百合，抬头看着我！",
    "请你一直看着我",
    "你看向我",
    "转过来看我",
    "望着我",
    "盯着我",
    "面向我",
    "看着我的眼睛",
    "你能看着我吗？",
    "可以看向我吗",
    "抬起头来看着我",
  ])("tracks %s", (text) => {
    expect(classifyLocalRequest(text)).toEqual({ kind: "gaze", mode: "track" });
  });
  it.each(["看我一眼", "看一下我", "看看我", "看我一下"])("glances once for %s", (text) =>
    expect(classifyLocalRequest(text)).toEqual({ kind: "gaze", mode: "once" }),
  );
  it.each(["别看我了", "不用再盯着我了", "别看了", "不用看了", "停止注视", "别再看着我了"])(
    "stops for %s",
    (text) => expect(classifyLocalRequest(text)).toEqual({ kind: "gaze", mode: "stop" }),
  );
  it.each([
    "主人说看着我",
    "我不想让你看我",
    "她看着我",
    "看我的背包",
    "看我在干什么",
    "你为什么不看着我",
    "看着我去种地",
    "看着我\n别动",
    "看我说的对不对",
    "你看着我了吗？",
  ])("does not authorize %s", (text) => expect(classifyLocalRequest(text)).toBeNull());
  it("tracks the authenticated owner and stops across the two chat channels", async () => {
    const { face, h, say } = await setup();
    h.minecraft.emit({ kind: "chat", username: "Guest", message: "看着我" });
    expect(h.pendingMergeTimers()).toBe(0);
    expect(h.service.submitOwnerMessage("看着\n我")).toBe(false);
    expect(await say("看着我")).toContain("看着你");
    await vi.waitFor(() => expect(face.mock.calls.length).toBeGreaterThan(1));
    expect(face).toHaveBeenCalledWith("TestOwner", expect.any(AbortSignal));
    const signal = face.mock.calls[0]![1];
    expect(await say("别看我了", true)).toContain("不再");
    expect(signal.aborted).toBe(true);
    const n = face.mock.calls.length;
    await new Promise((r) => setTimeout(r, 220));
    expect(face).toHaveBeenCalledTimes(n);
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
    expect(h.codex.turnsFor("execution")).toHaveLength(0);
    expect(h.taskController.current()).toBeNull();
  });
  it("stops on a simple stop and never resumes after the target disappears", async () => {
    const { face, say, h } = await setup();
    await say("看着我");
    const first = face.mock.calls[0]![1];
    expect(await say("停下")).toContain("不再");
    expect(first.aborted).toBe(true);
    face.mockClear();
    face.mockResolvedValueOnce("aligned").mockResolvedValueOnce("missing");
    await say("看着我", true);
    await vi.waitFor(() => expect(face.mock.calls[0]![1].aborted).toBe(true));
    await new Promise((r) => setTimeout(r, 140));
    expect(face).toHaveBeenCalledTimes(2);
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
  });
  it("keeps an existing owner task intact instead of turning while it runs", async () => {
    const { h, face, say } = await setup();
    const task = h.taskController.start({
      goal: "钓鱼",
      expectedActions: ["fish"],
      limits: {
        maxToolCalls: 8,
        maxBlockChanges: 0,
        maxHorizontalTravel: 0,
        maxDurationMs: 60000,
        maxDangerousOperations: 0,
      },
      stopCondition: "钓到鱼",
    });
    expect(await say("看着我")).toContain("当前任务");
    expect(h.taskController.current()?.id).toBe(task.id);
    expect(face).not.toHaveBeenCalled();
    h.taskController.stop("owner_stop");
  });
  it("glances once and never invents an action from stale position data", async () => {
    const { face, h, say } = await setup();
    expect(await say("看我一眼", true)).toContain("看向你");
    await new Promise((r) => setTimeout(r, 210));
    expect(face).toHaveBeenCalledTimes(1);
    face.mockResolvedValueOnce("missing");
    expect(await say("看着我")).toContain("看不到");
    face.mockResolvedValueOnce("overlap");
    expect(await say("看着我")).toContain("太近");
    face.mockResolvedValueOnce("unconfirmed");
    expect(await say("看着我")).toContain("没能");
    expect(h.codex.turnsFor("intent")).toHaveLength(0);
  });
  it.each(["world_changed", "disconnected", "death", "stop", "owner_offline"] as const)(
    "releases tracking on %s",
    async (kind) => {
      const { h, face, say } = await setup();
      await say("看着我");
      const signal = face.mock.calls[0]![1];
      if (kind === "stop")
        h.minecraft.emit({ kind: "chat", username: "TestOwner", message: "!stop" });
      else if (kind === "owner_offline") h.minecraft.emit({ kind, username: "TestOwner" });
      else h.minecraft.emit({ kind });
      expect(signal.aborted).toBe(true);
    },
  );
});
