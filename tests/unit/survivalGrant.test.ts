import { expect, it, vi } from "vitest";
import { fixture } from "../support/survivalFixture.js";
it("lists receipt status only for the authenticated desktop review command", async () => {
  const f = await fixture();
  await f.command("eat");
  expect(await f.command("review")).toContain("当前没有待核实操作");
  expect(await f.survival.command("!survival review", "game", () => true)).toContain("未生效");
  expect(await f.command("status")).toContain("自主生存 eat");
});
it("withdraws the specified crop without granting or revoking the separate retreat and bread permissions", async () => {
  const f = await fixture();
  await f.command("farm 1 64 0");
  await f.command("retreat");
  expect(await f.command("status")).toContain("farm");
  f.survival.revoke("owner_stop", "harvest");
  expect(await f.command("status")).toContain("bread，撤退开启");
  f.survival.revoke("owner_stop");
  f.survival.revoke("owner_stop", "harvest");
  expect(await f.command("status")).toContain("关闭，撤退关闭");
});
it("rejects a pending farm upgrade after a harvest withdrawal, even if the previous level was eat", async () => {
  const f = await fixture();
  await f.command("eat");
  const gate = Promise.withResolvers<boolean>();
  vi.spyOn(f.game, "isOwnerOnline").mockImplementationOnce(() => gate.promise);
  const pending = f.command("farm 1 64 0");
  f.survival.revoke("owner_stop", "harvest");
  gate.resolve(true);
  expect(await pending).not.toContain("已启用");
  expect(await f.command("status")).toContain("eat，撤退关闭");
});
it("keeps a session grant across ordinary owner work", async () => {
  const f = await fixture();
  await f.command("eat");
  f.mode.startTask("sort the chest");
  f.mode.completeTask();
  await f.run();
  expect(f.actions).toEqual(["eat"]);
});
it.each(["off", "offline", "disconnect", "revoke", "pause", "switch", "stop", "profile", "death"])(
  "rejects late online evidence after %s",
  async (reason) => {
    const f = await fixture();
    const gate = Promise.withResolvers<boolean>();
    vi.spyOn(f.game, "isOwnerOnline").mockImplementationOnce(() => gate.promise);
    const pending = f.command("eat");
    if (reason === "off") await f.command("off");
    if (reason === "offline") f.game.emit({ kind: "owner_offline", username: f.identity.owner });
    if (reason === "disconnect") f.game.emit({ kind: "disconnected" });
    if (reason === "revoke") f.survival.revoke("process_exit");
    if (reason === "pause") {
      f.mode.pause();
      f.mode.resume();
    }
    if (reason === "switch") {
      f.mode.setMode("balanced");
      f.mode.setMode("autonomous");
    }
    if (reason === "stop") {
      f.mode.stop();
      f.mode.resume();
    }
    if (reason === "profile") f.mode.applyProfile(f.mode.getProfile());
    if (reason === "death") f.game.emit({ kind: "death" });
    gate.resolve(true);
    expect(await pending).not.toContain("已启用");
    expect(await f.run()).toBeNull();
    expect(f.actions).toEqual([]);
  },
);
it("ignores bystander disconnects and discards a superseded pending grant", async () => {
  const f = await fixture();
  const gate = Promise.withResolvers<boolean>();
  vi.spyOn(f.game, "isOwnerOnline").mockImplementationOnce(() => gate.promise);
  const pending = f.command("eat");
  await f.command("bread");
  f.game.emit({ kind: "owner_offline", username: "SomeoneElse" });
  gate.resolve(true);
  await pending;
  expect(await f.command("status")).toContain("bread");
});
it.each(["off", "offline", "revoke", "normal"])(
  "revalidates an in-flight review before committing after %s",
  async (reason) => {
    const f = await fixture();
    await f.command("eat");
    const { saveId, owner, character, dimension } = f.identity;
    const id = await f.ledger.beginEffect({
      saveId,
      owner,
      character,
      dimension,
      kind: "consume_item",
      target: "bread",
      before: { count: 2, food: 9 },
      autonomous: true,
    });
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const original = f.ledger.review.bind(f.ledger);
    vi.spyOn(f.ledger, "review").mockImplementationOnce(async (...args) => {
      entered.resolve();
      await release.promise;
      return original(...args);
    });
    const pending = f.command("review " + id);
    await entered.promise;
    if (reason === "off") await f.command("off");
    if (reason === "offline") f.game.emit({ kind: "owner_offline", username: owner });
    if (reason === "revoke") f.survival.revoke("model_unavailable");
    release.resolve();
    const response = await pending;
    expect(response.includes("已按结果未知关闭")).toBe(reason === "normal");
    expect(await f.ledger.pending(f.identity)).toHaveLength(reason === "normal" ? 0 : 1);
    expect(await f.ledger.meals(f.identity)).toBe(1);
    expect(await f.run()).toBeNull();
  },
);
it("does not silently reactivate when an offline owner returns without a presence event", async () => {
  const f = await fixture();
  await f.command("eat");
  f.game.ownerOnline = false;
  await f.run();
  f.game.ownerOnline = true;
  expect(await f.command("status")).toContain("自主生存 关闭");
});
it("never infers permission from quoted or invalid commands, stale owner messages, or game coordinates", async () => {
  const f = await fixture();
  await f.command("eat and farm");
  await f.survival.command("!survival eat", "game", () => false);
  await f.survival.command("!survival farm 1 64 0", "game", () => true);
  await f.run();
  expect(f.actions).toEqual([]);
});
it("rejects silent grant renewal after pause or switching to a different save", async () => {
  const f = await fixture();
  await f.command("eat");
  f.mode.pause();
  f.mode.resume();
  await f.run();
  expect(f.actions).toEqual([]);
  await f.command("eat");
  f.identity.saveId = "new save";
  await f.run();
  expect(f.actions).toEqual([]);
});
it("never dispatches if a hostile appears during inventory inspection", async () => {
  const f = await fixture();
  await f.command("eat");
  const reader = f.game.getResourceReader();
  const inv = reader.inventory.bind(reader);
  reader.inventory = async (signal) => {
    const view = await inv(signal);
    f.game.emit({
      kind: "hostile_nearby",
      entityId: 55,
      entityKind: "zombie",
      position: { x: 1, y: 64, z: 0 },
    });
    return view;
  };
  await f.run();
  expect(f.actions).toEqual([]);
  expect(f.taskController.current()).toBeNull();
});
it.each(["owner", "mode", "world", "offline", "pause", "revoke"])(
  "revocationBeforeWrite %s",
  async (cause) => {
    const f = await fixture();
    await f.command("eat");
    const reader = f.game.getResourceReader();
    const inventory = reader.inventory.bind(reader);
    reader.inventory = async (signal) => {
      const result = await inventory(signal);
      if (cause === "owner") f.identity.ownerRevision++;
      if (cause === "mode") f.mode.setMode("friend");
      if (cause === "world") f.identity.worldGeneration++;
      if (cause === "offline") f.game.ownerOnline = false;
      if (cause === "pause") {
        f.mode.pause();
        f.mode.resume();
      }
      if (cause === "revoke") f.survival.revoke("owner_stop");
      return result;
    };
    await f.run();
    expect(f.game.consumeItem).not.toHaveBeenCalled();
    expect(f.taskController.current()).toBeNull();
  },
);
