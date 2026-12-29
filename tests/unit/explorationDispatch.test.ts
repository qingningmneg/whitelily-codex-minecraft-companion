import { describe, expect, it, vi } from "vitest";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";

const a = { x: 0, y: 64, z: 0 },
  b = { ...a, x: 1 };
function fixture() {
  const mc = new FakeMinecraftPort();
  const move = vi.spyOn(mc, "moveTo");
  const executor = new ActionExecutor(
    mc,
    { evaluate: () => ({ kind: "allow" }), evaluatePermanent: () => ({ kind: "allow" }) },
    new ConfirmationStore(),
    () => "Owner",
  );
  return { move, executor };
}
describe("local corridor dispatch", () => {
  it("freezes a private path when enqueuing and never reads a path from a public action", async () => {
    const { move, executor } = fixture();
    const corridor = [{ ...a }, { ...b }];
    const pending = executor.execute(
      { kind: "move_to", position: b },
      { spawn: a, owner: a },
      { isLive: () => true, corridor },
    );
    corridor[0]!.x = 100;
    expect(await pending).toEqual({ status: "completed" });
    expect(move).toHaveBeenCalledWith(b, expect.any(AbortSignal), [a, b]);
    const model = { kind: "move_to" as const, position: b, corridor };
    await executor.execute(model, { spawn: a, owner: a });
    expect(move).toHaveBeenLastCalledWith(b, expect.any(AbortSignal));
  });
  it("forwards only a fenced approach veto with its private ordinary corridor", async () => {
    const { move, executor } = fixture();
    const action = { kind: "move_to" as const, position: b };
    const context = { spawn: a, owner: a };
    const timberApproachSafe = vi.fn(() => true);
    const fence = { isLive: () => true, timberApproachSafe };
    await executor.execute(action, context, { ...fence, corridor: [a, b] });
    expect(move).toHaveBeenLastCalledWith(
      b,
      expect.any(AbortSignal),
      [a, b],
      undefined,
      timberApproachSafe,
    );
    await executor.execute(action, context, fence);
    expect(move).toHaveBeenLastCalledWith(b, expect.any(AbortSignal));
    await executor.execute(action, context, { ...fence, corridor: [a, b], isLive: () => false });
    expect(move).toHaveBeenCalledTimes(2);
  });
  it("refuses a revoked local corridor", async () => {
    const { move, executor } = fixture();
    expect(
      await executor.execute(
        { kind: "move_to", position: b },
        { spawn: a, owner: a },
        { isLive: () => false, corridor: [a, b] },
      ),
    ).toEqual({ status: "cancelled" });
    expect(move).not.toHaveBeenCalled();
  });
});
