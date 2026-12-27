import { afterEach, expect, it, vi } from "vitest";
import type { Vec3 } from "../../src/domain/types.js";
import type { InspectedBlock } from "../../src/minecraft/minecraftPort.js";
import type { JourneyOptions } from "../../src/safety/journeyOptions.js";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";

vi.mock("node:timers/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...real,
    // Inventory updates are synchronous in this fixture. Skip the drop wait only.
    setTimeout: (ms: number, ...args: unknown[]) =>
      real.setTimeout(ms === 750 || ms === 350 ? 0 : ms, ...args),
  };
});

const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
const command = "去砍树";
const automatic: JourneyOptions = { travel: "high", mining: "ask", logging: "auto" };
const manual: JourneyOptions = { travel: "low", mining: "auto", logging: "ask" };

async function setup(readJourneyOptions: () => Promise<JourneyOptions>, canopy = false) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    requestedTaskLimits: { maxToolCalls: 128 },
    readJourneyOptions,
  });
  active.push(h);
  await h.start();
  const mc = h.minecraft;
  mc.world.botPosition = { x: 40.5, y: 64, z: 0.5 };
  mc.world.ownerPosition = { x: 48.5, y: 64, z: 0.5 };
  mc.world.inventorySummary = [{ name: "iron_axe", count: 1 }];
  const map = new Map<string, InspectedBlock>();
  const key = (p: Vec3) => [p.x, p.y, p.z].join();
  function put(x: number, y: number, name: string, properties: InspectedBlock["properties"] = {}) {
    const position = { x, y, z: 0 };
    map.set(key(position), { position, name, properties });
  }
  function tree(x: number) {
    put(x, 63, "dirt");
    for (let y = 64; y <= 67; ++y) put(x, y, "spruce_log", { axis: "y" });
    put(x, 68, "spruce_leaves", { persistent: false, distance: "1" });
  }
  tree(45);
  if (canopy) {
    for (const x of [43, 44]) {
      put(x, 63, "grass_block");
      put(x, 65, "spruce_leaves", { persistent: false, distance: String(45 - x) });
    }
  }
  const preview = vi.fn(() => ({ refresh: () => true, clear: vi.fn() }));
  Object.assign(mc, {
    beginBreakPreview: preview,
    canSeeTarget: () => true,
    probeDryPath: async (from: Vec3, to: Vec3) => {
      if (to.y !== 64 || to.z !== 0 || to.x < from.x) return "blocked";
      const path = Array.from({ length: to.x - from.x + 1 }, (_, i) => ({
        ...from,
        x: from.x + i,
      }));
      if (
        path.some(
          (p) =>
            map.get(key(p))?.name === "spruce_log" ||
            map.get(key({ ...p, y: 65 }))?.name === "spruce_leaves",
        )
      )
        return "blocked";
      return path;
    },
  });
  vi.spyOn(mc, "findBlocks").mockImplementation(async (query) => ({
    blocks: structuredClone([...map.values()].filter((b) => query.names?.includes(b.name))),
    truncated: false,
  }));
  vi.spyOn(mc, "inspectBlock").mockImplementation(async (position) =>
    structuredClone(map.get(key(position)) ?? { position, name: "air", properties: {} }),
  );
  vi.spyOn(mc, "moveTo").mockImplementation(async (p) => {
    mc.world.botPosition = { ...p, x: p.x + 0.5, z: p.z + 0.5 };
  });
  const dig = vi.spyOn(mc, "digBlock").mockImplementation(async (p, name) => {
    if (map.get(key(p))?.name !== name) throw Error("target changed");
    put(p.x, p.y, "air");
    if (name === "spruce_log") mc.world.inventorySummary.push({ name, count: 1 });
  });
  const tell = (message: string, username = "TestOwner") => {
    mc.emit({ kind: "chat", message, username });
    h.fireMergeTimers();
  };
  const wait = (pattern: RegExp) =>
    vi.waitFor(() => expect(mc.chatLog.join("|")).toMatch(pattern), {
      timeout: 2500,
      interval: 20,
    });
  return { h, mc, dig, preview, tell, wait, tree };
}

it.each([command, "砍一棵树", "持续砍树"])(
  "keeps the requested trunk count for %s",
  async (request) => {
    const f = await setup(async () => automatic);
    f.tree(51);
    f.tell(request);
    const continuous = request === "持续砍树";
    await f.wait(continuous ? /已经砍完 2 棵/ : /新增了 4 块/);
    await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
    expect(f.dig.mock.calls.map(([p]) => p.x)).toEqual(
      continuous ? [45, 45, 45, 45, 51, 51, 51, 51] : [45, 45, 45, 45],
    );
    expect(f.preview).not.toHaveBeenCalled();
  },
);

it("a continuous request in ask mode requires fresh consent for the next tree", async () => {
  const f = await setup(async () => manual);
  f.tree(51);
  f.tell("持续砍树");
  await f.wait(/4 格原木.*砍吧/);
  f.tell("砍吧");
  await vi.waitFor(() => expect(f.preview).toHaveBeenCalledTimes(2));
  expect(f.dig.mock.calls.map(([p]) => p.x)).toEqual([45, 45, 45, 45]);
  f.tell("停止砍树");
  await vi.waitFor(() => expect(f.h.service.isBusyForAutonomy()).toBe(false));
  expect(f.dig).toHaveBeenCalledTimes(4);
});

it("only a direct owner request can auto-cut a natural trunk with mining still on ask", async () => {
  const read = vi.fn(async () => automatic);
  const f = await setup(read);
  f.tell(command, "Visitor");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(read).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell(command);
  await f.wait(/新增了 4 块/);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.dig.mock.calls.map(([, name]) => name)).toEqual(Array(4).fill("spruce_log"));
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.h.codex.turnsFor("execution")).toHaveLength(0);
});

it("keeps the trunk question independent from low travel and automatic mining", async () => {
  const f = await setup(async () => manual);
  f.tell(command);
  await f.wait(/4 格原木.*砍吧/);
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("砍吧", "Visitor");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("砍吧");
  await f.wait(/新增了 4 块/);
  expect(f.dig).toHaveBeenCalledTimes(4);
});

it.each(["revoked", "unreadable", "malformed", "enabled late"] as const)(
  "never silently grants a trunk cut if the setting is %s",
  async (reason) => {
    let reads = 0;
    const f = await setup(async () => {
      if (++reads === 1) return reason === "enabled late" ? manual : automatic;
      if (reason === "unreadable") throw Error("settings unavailable");
      if (reason === "malformed") return { ...automatic, travel: "invalid" as never };
      return reason === "revoked" ? manual : automatic;
    });
    f.tell(command);
    await f.wait(/4 格原木.*砍吧/);
    expect(f.dig).not.toHaveBeenCalled();
    f.tell("取消");
    await f.wait(/已取消/);
    expect(f.dig).not.toHaveBeenCalled();
  },
);

it("still requests separate leaf approval in automatic logging mode", async () => {
  const f = await setup(async () => automatic, true);
  f.tell(command);
  await f.wait(/单独清开这 2 格树叶/);
  expect(f.preview).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("清开树叶");
  await f.wait(/新增了 4 块/);
  expect(f.dig.mock.calls.map(([, name]) => name)).toEqual([
    "spruce_leaves",
    "spruce_leaves",
    ...Array(4).fill("spruce_log"),
  ]);
});

it("stops after the first log when the owner withdraws ongoing automatic logging", async () => {
  let settings = automatic;
  const f = await setup(async () => settings);
  const dig = f.dig.getMockImplementation()!;
  f.dig.mockImplementation(async (...args) => {
    await dig(...args);
    settings = manual;
  });
  f.tell("持续砍树");
  await f.wait(/自动砍树已关闭/);
  expect(f.dig).toHaveBeenCalledOnce();
});

it("a leaf reply cannot renew automatic trunk permission withdrawn during the question", async () => {
  let settings = automatic;
  const f = await setup(async () => settings, true);
  f.tell(command);
  await f.wait(/单独清开这 2 格树叶/);
  settings = manual;
  f.tell("清开树叶");
  await vi.waitFor(() =>
    expect(
      !f.h.service.isBusyForAutonomy() || f.mc.chatLog.some((line) => line.includes("砍吧")),
    ).toBe(true),
  );
  expect(f.dig.mock.calls.some(([, name]) => name === "spruce_log")).toBe(false);
});
