import { afterEach, describe, it, expect, vi } from "vitest";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { observeBlockConfirmations } from "../../src/companion/blockConfirmationPreview.js";
import type { GameAction } from "../../src/domain/types.js";

const lease = { id: "real", startedAt: 123 };
const position = { x: 5, y: 90, z: -11 };
const dig: GameAction = { kind: "dig_block", blockName: "oak_log", position };
const crop: GameAction = {
  kind: "harvest_crop",
  cropName: "wheat",
  position: { ...position, x: 8 },
};
function setup() {
  vi.useFakeTimers();
  const store = new ConfirmationStore();
  let live = true;
  const task = { current: () => ({ lease }), isLeaseLive: () => live };
  const handle = { refresh: vi.fn(() => true), clear: vi.fn() };
  const beginBreakPreview = vi.fn(() => handle);
  const stop = observeBlockConfirmations(store, task, { beginBreakPreview });
  return {
    store,
    handle,
    beginBreakPreview,
    stop,
    expire: () => {
      live = false;
    },
  };
}
afterEach(() => vi.useRealTimers());
describe("confirmation preview lifecycle", () => {
  it("only shows current pending destruction, never consumes it, clears immediately on decision", () => {
    const s = setup();
    s.store.createGameAction("other", dig, { ...lease, startedAt: 124 });
    s.store.createGameAction("other", { kind: "place_block", position, blockName: "stone" }, lease);
    expect(s.beginBreakPreview).not.toHaveBeenCalled();
    const a = s.store.createGameAction("one", dig, lease);
    expect(s.beginBreakPreview).toHaveBeenLastCalledWith([{ position, blockName: "oak_log" }]);
    expect(s.store.inspectGameAction(a.id, lease)).toMatchObject({ ok: true, action: dig });
    vi.advanceTimersByTime(4100);
    expect(s.handle.refresh).toHaveBeenCalledTimes(2);
    const b = s.store.createGameAction("two", crop, lease);
    expect(s.beginBreakPreview).toHaveBeenLastCalledWith([
      { position, blockName: "oak_log" },
      { position: crop.position, blockName: "wheat" },
    ]);
    expect(s.store.denyGameAction(a.id, lease)).toEqual({ ok: true });
    expect(s.beginBreakPreview).toHaveBeenLastCalledWith([
      { position: crop.position, blockName: "wheat" },
    ]);
    s.handle.clear.mockClear();
    expect(s.store.allowGameAction(b.id, lease)).toMatchObject({ ok: true, action: crop });
    expect(s.handle.clear).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    s.stop();
  });
  it.each(["stop", "clear", "expired", "lease", "invalid", "throw"] as const)(
    "retires and cancels timers on %s",
    (event) => {
      const s = setup();
      const a = s.store.createGameAction("one", dig, lease);
      const expired = vi.fn();
      s.store.onGameActionsExpired(expired);
      if (event === "stop") s.stop();
      if (event === "clear") s.store.clear();
      if (event === "lease") s.expire();
      if (event === "expired") vi.setSystemTime(Date.now() + 120_000);
      if (event === "invalid") s.handle.refresh.mockReturnValue(false);
      if (event === "throw")
        s.handle.refresh.mockImplementation(() => {
          throw Error("closed");
        });
      vi.advanceTimersByTime(8000);
      expect(vi.getTimerCount()).toBe(0);
      expect(s.handle.clear).toHaveBeenCalledOnce();
      expect(s.beginBreakPreview).toHaveBeenCalledOnce();
      expect(expired).not.toHaveBeenCalled();
      expect(s.store.allowGameAction(a.id, lease).ok).toBe(
        event !== "expired" && event !== "clear",
      );
      s.stop();
      s.stop();
      s.store.createGameAction("another", dig, lease);
      expect(s.beginBreakPreview).toHaveBeenCalledOnce();
    },
  );
  it("does not revive stale targets on an unrelated change", () => {
    const s = setup();
    s.store.createGameAction("one", dig, lease);
    s.handle.refresh.mockReturnValue(false);
    vi.advanceTimersByTime(2000);
    s.store.createGameAction("unrelated", { kind: "jump" }, lease);
    expect(s.beginBreakPreview).toHaveBeenCalledOnce();
    s.stop();
  });
  it("keeps approvals independent of an unavailable visualization", () => {
    const s = setup();
    s.beginBreakPreview.mockImplementation(() => {
      throw Error("offline");
    });
    const c = s.store.createGameAction("test", dig, lease);
    expect(s.store.denyGameAction(c.id, lease)).toEqual({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
    s.stop();
  });
});
