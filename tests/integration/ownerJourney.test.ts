import { afterEach, expect, it, vi } from "vitest";
import { createCompanionHarness, teardownCompanionHarnesses } from "../support/companionHarness.js";
import type { Vec3 } from "../../src/domain/types.js";
import type { JourneyOptions } from "../../src/safety/journeyOptions.js";
const active: Awaited<ReturnType<typeof createCompanionHarness>>[] = [];
afterEach(async () => teardownCompanionHarnesses(active.splice(0)));
async function setup(
  travel: JourneyOptions["travel"] = "standard",
  cave?: JourneyOptions["cave"],
  maxToolCalls = 128,
) {
  const h = await createCompanionHarness({
    compatibilityVerified: true,
    safetyPresetAllows: true,
    requestedTaskLimits: { maxToolCalls },
    readJourneyOptions: async () => ({
      travel,
      ...(cave ? { cave } : {}),
      mining: "ask",
      logging: "ask",
    }),
  });
  active.push(h);
  await h.start();
  const mc = h.minecraft;
  const spot = (x: number) => ({ x: x + 0.5, y: 64, z: 0.5 });
  mc.world.botPosition = spot(40);
  mc.world.ownerPosition = spot(39);
  mc.world.inventorySummary = [
    { name: "iron_pickaxe", count: 1 },
    { name: "cobblestone", count: 8 },
  ];
  const cells = new Map<string, string>();
  const key = (p: Vec3) => [p.x, p.y, p.z].join();
  const put = (p: Vec3, name: string) => cells.set(key(p), name);
  let openFrom = Infinity;
  const read = (p: Vec3) => {
    const name =
      cells.get(key(p)) ?? (p.z !== 0 && p.x < openFrom ? "bedrock" : p.y < 64 ? "stone" : "air");
    return {
      name,
      sky: 15,
      clear: name === "air",
      ground: ["stone", "bedrock", "cobblestone"].includes(name),
    };
  };
  const ac = new AbortController();
  const session = {
    pause: vi.fn(async () => true),
    guard: vi.fn(async () => true),
    resume: vi.fn(async () => true),
    release: vi.fn(() => ac.abort()),
    signal: ac.signal,
  };
  const begin = vi.fn(async () => ({ status: "ready", session }));
  const locate = vi.fn(async () => ({ status: "village", x: 63, z: 0 }));
  const preview = vi.fn(() => ({ refresh: () => true, clear: vi.fn() }));
  Object.assign(mc, {
    connectJourney: begin,
    locateVillage: locate,
    journeyCell: read,
    beginBreakPreview: preview,
    canSeeTarget: () => true,
    followPositions: () => ({ owner: mc.world.ownerPosition, bot: mc.world.botPosition }),
  });
  vi.spyOn(mc, "inspectBlock").mockImplementation(async (position) => ({
    name: read(position).name,
    position,
    properties: {},
  }));
  const move = vi.spyOn(mc, "moveTo").mockImplementation(async (p) => {
    mc.world.botPosition = spot(p.x);
    mc.world.ownerPosition = spot(p.x - 1);
  });
  const dig = vi.spyOn(mc, "digBlock").mockImplementation(async (p) => {
    put(p, "air");
  });
  const place = vi.spyOn(mc, "placeBlock").mockImplementation(async (p, n) => {
    put(p, n);
  });
  const tell = (message: string, username = "TestOwner") => {
    mc.emit({ kind: "chat", username, message });
    h.fireMergeTimers();
  };
  const wait = async (re: RegExp) =>
    vi.waitFor(() => expect(mc.chatLog.join("|")).toMatch(re), { timeout: 2400, interval: 20 });
  const wall = () => {
    for (let y = 64; y <= 70; y++) put({ x: 41, y, z: 0 }, "stone");
  };
  return {
    h,
    mc,
    begin,
    session,
    move,
    dig,
    place,
    preview,
    tell,
    wait,
    wall,
    put,
    openFrom: (x: number) => {
      openFrom = x;
    },
    locate,
    ac,
    setMode: (next: JourneyOptions["travel"]) => {
      travel = next;
    },
  };
}
const command = "带我去 48 64 0";
it("walks in short legs with the owner and closes the link on arrival", async () => {
  const f = await setup();
  f.tell(command, "Guest");
  await new Promise((r) => setTimeout(r, 30));
  expect(f.begin).not.toHaveBeenCalled();
  f.tell(command);
  await f.wait(/已经一起走到指定位置/);
  await vi.waitFor(() => expect(f.session.release).toHaveBeenCalledOnce());
  expect(f.move.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
});
it("asks only for standard excavation, stops on refusal", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记.*修路/);
  expect(f.session.pause).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("取消");
  await f.wait(/取消|已松手/);
  expect(f.dig).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(f.session.release).toHaveBeenCalledOnce());
});
it("allows standard excavation only after a direct owner reply", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记.*修路/);
  f.tell("修路", "Guest");
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("修路");
  await f.wait(/已经一起走到指定位置/);
  expect(f.dig).toHaveBeenCalledTimes(2);
});
it("low can dig ordinary stone and build without stopping for questions", async () => {
  const f = await setup("low");
  f.wall();
  for (let y = 60; y < 64; y++) f.put({ x: 44, y, z: 0 }, "air");
  f.tell(command);
  await f.wait(/已经一起走到指定位置/);
  expect(f.place).toHaveBeenCalledOnce();
  expect(f.dig).toHaveBeenCalledTimes(2);
  expect(f.preview).not.toHaveBeenCalled();
  expect(f.session.pause).toHaveBeenCalledTimes(2);
  expect(f.session.resume).toHaveBeenCalledTimes(2);
});
it("keeps high read-only and never teleports", async () => {
  const f = await setup("high");
  f.wall();
  f.tell(command);
  await f.wait(/现成|安全.*路/);
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.place).not.toHaveBeenCalled();
  expect(f.move).not.toHaveBeenCalled();
});
it("releases during a question on 松手", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记/);
  f.tell("松手");
  await f.wait(/已松手/);
  await vi.waitFor(() => expect(f.session.release).toHaveBeenCalledOnce());
  expect(f.dig).not.toHaveBeenCalled();
});
it("routes a conversational village request locally and keeps both players grounded", async () => {
  const f = await setup();
  vi.spyOn(f.mc, "findBlocks").mockResolvedValue({
    blocks: [{ name: "bell", position: { x: 63, y: 64, z: 0 }, properties: {} }],
    truncated: false,
  });
  f.tell("领我离开这儿,咱们去村子");
  await f.wait(/已经一起走到村庄附近/);
  expect(f.locate).toHaveBeenCalledOnce();
  expect(f.begin).toHaveBeenCalledOnce();
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
});

it("understands the owner's follow-up without restarting or asking the model for broader permissions", async () => {
  const f = await setup();
  f.openFrom(46);
  for (let x = 35; x <= 45; x++) f.put({ x, y: 67, z: 0 }, "stone");
  const move = f.move.getMockImplementation()!;
  let unblock!: () => void;
  const pending = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  f.move.mockImplementationOnce(async (...args) => {
    await pending;
    return move(...args);
  });
  f.tell("那我们上去呀");
  try {
    await vi.waitFor(() => expect(f.move).toHaveBeenCalledOnce());
    f.tell("请牵我手往上走吧");
    await f.wait(/正在核对前面的路/);
  } finally {
    unblock();
  }
  await f.wait(/已经一起走到地表/);
  expect(f.begin).toHaveBeenCalledOnce();
  expect(f.locate).not.toHaveBeenCalled();
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.mc.chatLog.join("|")).not.toContain("权限");
});

it("holds the first corner landing until the owner actually climbs the preceding step", async () => {
  const f = await setup();
  f.mc.world.botPosition = { x: 40.5, y: 64, z: 0.5 };
  f.mc.world.ownerPosition = { x: 40.6, y: 64, z: 0.5 };
  f.put({ x: 41, y: 64, z: 0 }, "stone");
  for (const y of [66, 67, 68]) f.put({ x: 41, y, z: 1 }, "air");
  const heights: number[] = [];
  f.move.mockImplementation(async (p) => {
    heights.push(f.mc.world.ownerPosition!.y);
    f.mc.world.botPosition = { x: p.x + 0.5, y: p.y, z: p.z + 0.5 };
    const next = { x: heights.length === 1 ? p.x - 0.2 : p.x + 0.65, y: p.y, z: p.z + 0.5 };
    if (heights.length === 1)
      setTimeout(() => {
        f.mc.world.ownerPosition = next;
      }, 360);
    else f.mc.world.ownerPosition = next;
  });
  f.tell("带我去 41 66 1");
  await f.wait(/已经一起走到指定位置/);
  expect(heights).toEqual([64, 65]);
});

it("waits for the follower to land at the last two open blocks", async () => {
  const f = await setup();
  f.openFrom(45);
  for (let x = 35; x <= 44; x++) f.put({ x, y: 67, z: 0 }, "stone");
  for (let y = 64; y <= 70; y++) f.put({ x: 47, y, z: 0 }, "bedrock");
  const move = f.move.getMockImplementation()!;
  f.move.mockImplementation(async (...args) => {
    await move(...args);
    if (args[0].x !== 46) return;
    const settled = f.mc.world.ownerPosition!;
    f.mc.world.ownerPosition = { ...settled, y: 65.12 };
    setTimeout(() => {
      f.mc.world.ownerPosition = settled;
    }, 200);
  });
  f.tell("请牵我手往上走吧");
  await f.wait(/已经一起走到地表/);
  expect(f.mc.world.ownerPosition?.y).toBe(64);
  expect(f.dig).not.toHaveBeenCalled();
});

it("doesn't move or build when already at the surface", async () => {
  const f = await setup("low");
  f.openFrom(34);
  f.tell("请牵我手往上走吧");
  await f.wait(/已经在地表/);
  expect(f.move).not.toHaveBeenCalled();
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
});

it("does not report an unverified village", async () => {
  const f = await setup();
  f.tell("带我去村庄");
  await f.wait(/村庄.*核实|核实.*村庄/);
  expect(f.locate).toHaveBeenCalledOnce();
  expect(f.mc.chatLog.join("")).not.toContain("已经一起走到村庄附近");
});

it.each(["带我去好看的地方", "这附近有什么漂亮的景点呢"])(
  "asks before a scenic outing and never grants a guest control for %s",
  async (line) => {
    const f = await setup("low");
    const flowers = [46, 47, 48].map((x) => ({
      position: { x, y: 64, z: 0 },
      name: "poppy",
      properties: {},
    }));
    for (const b of flowers) f.put(b.position, b.name);
    vi.spyOn(f.mc, "findBlocks").mockImplementation(async (q) => ({
      blocks: q.names?.includes("poppy") ? flowers : [],
      truncated: false,
    }));
    f.tell(line);
    await f.wait(/花丛边.*走吧/);
    f.tell("走吧", "Visitor");
    expect(f.begin).not.toHaveBeenCalled();
    f.tell("走吧");
    await f.wait(/已经一起走到花丛边/);
    expect(f.dig).not.toHaveBeenCalled();
  },
);
it("cannot use a stale approval after switching to high", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记/);
  f.setMode("high");
  f.tell("修路");
  await f.wait(/已松手/);
  expect(f.dig).not.toHaveBeenCalled();
});
it.each([
  ["cancelled", /已松手.*取消/],
  ["timeout", /已松手.*超时/],
  ["lost", /已松手.*连接/],
  ["unsafe", /没有安全落脚点/],
] as const)(
  "reports an interrupted walk without guessing the pressed key (%s)",
  async (reason, expected) => {
    const f = await setup();
    f.move.mockImplementationOnce(
      async (_p, signal) =>
        new Promise<void>((_ok, fail) =>
          signal.addEventListener("abort", () => fail(Error("stopped"))),
        ),
    );
    f.tell(command);
    await vi.waitFor(() => expect(f.move).toHaveBeenCalledOnce());
    expect(f.mc.chatLog.join("|")).toContain("打开聊天或背包");
    f.ac.abort(reason);
    await f.wait(expected);
    expect(f.move.mock.calls[0]![1].aborted).toBe(true);
    expect(f.mc.chatLog.join("|")).not.toContain("已经一起");
  },
);
it("stops on a refreshed hazard after consent", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记/);
  f.put({ x: 42, y: 65, z: 0 }, "lava");
  f.tell("修路");
  await f.wait(/已松手/);
  expect(f.dig).not.toHaveBeenCalled();
});

it("rechecks travel safety after equipping the pickaxe", async () => {
  const f = await setup("low");
  f.wall();
  vi.spyOn(f.mc, "equipItem").mockImplementationOnce(async () => {
    f.setMode("high");
  });
  f.tell(command);
  await f.wait(/已松手/);
  expect(f.dig).not.toHaveBeenCalled();
});

it("does not swallow 松手 in quote mode", async () => {
  const f = await setup();
  f.wall();
  f.tell(command);
  await f.wait(/紫色标记/);
  f.tell("下一句只是转述");
  f.tell("松手");
  await f.wait(/已松手/);
  await vi.waitFor(() => expect(f.session.release).toHaveBeenCalledOnce());
  expect(f.dig).not.toHaveBeenCalled();
});
it("never moves if an actual invitation was declined", async () => {
  const f = await setup();
  const blocks = [46, 47, 48].map((x) => ({
    position: { x, y: 64, z: 0 },
    name: "poppy",
    properties: {},
  }));
  vi.spyOn(f.mc, "findBlocks").mockImplementation(async () => ({ blocks, truncated: false }));
  f.tell("带我去花海");
  await f.wait(/走吧/);
  f.tell("不去");
  await f.wait(/不出发/);
  expect(f.begin).not.toHaveBeenCalled();
});

it("asks before extending a long walk, without silently ending or refilling the task budget", async () => {
  const f = await setup("high");
  f.tell("带我去 320 64 0");
  await f.wait(/继续带路/);
  expect(f.session.pause).toHaveBeenCalledOnce();
  expect(f.h.taskController.budgetSnapshot().horizontalTravel).toBe(256);
  f.tell("继续带路");
  await f.wait(/已经一起走到指定位置/);
  expect(f.session.resume).toHaveBeenCalledOnce();
  expect(f.mc.world.botPosition.x).toBe(320.5);
});
it("waits through a midair near miss before releasing on a step", async () => {
  const f = await setup();
  f.move.mockImplementation(async (p) => {
    f.mc.world.botPosition = { x: p.x + 0.5, y: p.y, z: 0.5 };
    f.mc.world.ownerPosition = { x: p.x - 0.5, y: p.y - 0.25, z: 0.5 };
  });
  f.tell("带我去 44 64 0");
  await vi.waitFor(() => expect(f.move).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 380));
  expect(f.session.release).not.toHaveBeenCalled();
  f.mc.world.ownerPosition!.y = 64;
  await f.wait(/已经一起/);
  expect(f.session.release).toHaveBeenCalledOnce();
});

it("halts at the advertised staging point of a long escape without renewing a task lease", async () => {
  const f = await setup("low", "fewest", 15);
  const stop = vi.spyOn(f.h.taskController, "stop");
  f.openFrom(125);
  for (let x = 30; x <= 124; x++) f.put({ x, y: 67, z: 0 }, "bedrock");
  for (let y = 63; y <= 67; y++) f.put({ x: 32, y, z: 0 }, "bedrock");
  f.tell("不破坏方块带我出矿洞");
  await f.wait(/第一段走完了.*不破坏方块带我出矿洞/);
  const lines = f.mc.chatLog.join("|");
  const n = Number(/全程分两段，先走 (\d+) 格/u.exec(lines)?.[1]);
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThan(85);
  expect(f.mc.world.botPosition.x).toBe(40.5 + n);
  expect(lines).not.toMatch(/已经一起走到地表/);
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.session.release).toHaveBeenCalledOnce();
  expect(f.begin).toHaveBeenCalledOnce();
  expect(f.move.mock.calls.length).toBeLessThan(15);
  expect(stop).toHaveBeenCalledWith("completed");
  expect(stop).not.toHaveBeenCalledWith("failed");
  expect(f.h.taskController.current()).toBeNull();
});
function roof(f: Awaited<ReturnType<typeof setup>>) {
  f.openFrom(45);
  for (let x = 32; x <= 44; x++) f.put({ x, y: 67, z: 0 }, "bedrock");
  for (let y = 63; y < 68; y++) f.put({ x: 34, y, z: 0 }, "bedrock");
}
it.each([
  ["最少破坏带我出矿洞", "最少破坏"],
  ["用最快的方式带我出矿洞", "预计最快"],
  ["带我出矿洞，不破坏任何方块", "零破坏"],
])("plans and quotes %s before the first movement", async (request, label) => {
  const f = await setup("low");
  roof(f);
  const move = f.move.getMockImplementation()!;
  let quote = "";
  f.move.mockImplementationOnce(async (...args) => {
    quote = f.mc.chatLog.join("|");
    await move(...args);
  });
  f.tell(request);
  await f.wait(/已经一起走到地表/);
  expect(quote).toContain(label + "路线");
  expect(quote).toMatch(/预计走 6 格，挖 0 格，约 \d+ 秒/);
  expect(f.h.codex.turnsFor("intent")).toHaveLength(0);
  expect(f.place).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
});
it.each([
  ["low", "不破坏方块带我出矿洞"],
  ["high", "最快带我出矿洞"],
] as const)("does not fall back to excavation on a closed %s route", async (level, request) => {
  const f = await setup(level);
  roof(f);
  f.wall();
  f.tell(request);
  await f.wait(/零破坏出口/);
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.move).not.toHaveBeenCalled();
  expect(f.begin).not.toHaveBeenCalled();
});
it("uses only the approved cuts in a planned escape", async () => {
  const f = await setup();
  roof(f);
  f.wall();
  f.tell("最少破坏带我出矿洞");
  await f.wait(/紫色标记/);
  expect(f.mc.chatLog.join("")).toMatch(/预计走 6 格，挖 2 格/);
  expect(f.dig).not.toHaveBeenCalled();
  f.tell("修路");
  await f.wait(/已经一起走到地表/);
  expect(f.dig).toHaveBeenCalledTimes(2);
  expect(f.place).not.toHaveBeenCalled();
});
it("guards the owner in place and resumes a linked no-dig journey after verified combat", async () => {
  const f = await setup("low");
  roof(f);
  const move = f.move.getMockImplementation()!;
  const z = { kind: "zombie", entityId: 7, position: { x: 46, y: 64, z: 0.5 } };
  f.move.mockImplementationOnce(async (...args) => {
    await move(...args);
    f.mc.world.nearbyHostiles = [z];
    f.mc.emit({
      kind: "hostile_close",
      entityKind: z.kind,
      entityId: z.entityId,
      position: z.position,
    });
  });
  const attack = vi.spyOn(f.mc, "attackHostile").mockImplementation(async () => {
    f.mc.world.nearbyHostiles = [];
  });
  f.tell("不破坏方块带我出矿洞");
  await f.wait(/已经一起走到地表/);
  expect(attack).toHaveBeenCalledOnce();
  expect(attack.mock.calls[0]![0]).toBe(7);
  expect(f.session.guard).toHaveBeenCalledOnce();
  expect(f.session.pause).toHaveBeenCalledOnce();
  expect(f.session.resume).toHaveBeenCalledOnce();
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.mc.chatLog.join("")).toMatch(/防守.*解除/);
});
it.each(["creeper", "enderman", "player"])(
  "warns without rushing or targeting %s",
  async (kind) => {
    const f = await setup("low");
    roof(f);
    f.mc.world.nearbyHostiles = [{ kind, entityId: 19, position: { x: 42, y: 64, z: 0.5 } }];
    const attack = vi.spyOn(f.mc, "attackHostile");
    f.tell("最快带我出矿洞");
    await f.wait(/苦力怕|危险/);
    expect(attack).not.toHaveBeenCalled();
    expect(f.begin).not.toHaveBeenCalled();
  },
);

it("keeps a zero-block preference on a generic request, including when a new obstacle appears", async () => {
  const f = await setup("low", "none");
  roof(f);
  const move = f.move.getMockImplementation()!;
  f.move.mockImplementationOnce(async (...args) => {
    await move(...args);
    f.put({ x: 45, y: 64, z: 0 }, "water");
  });
  f.tell("带我出矿洞");
  await f.wait(/零破坏出口/);
  expect(f.mc.chatLog.join("|")).toContain("零破坏路线");
  expect(f.dig).not.toHaveBeenCalled();
  expect(f.place).not.toHaveBeenCalled();
  expect(f.move).toHaveBeenCalledTimes(1);
  expect(f.session.pause).toHaveBeenCalledOnce();
});
it("rechecks the next tunnel after a dynamic change and requotes a longer path", async () => {
  const f = await setup("low", "fewest");
  roof(f);
  const move = f.move.getMockImplementation()!;
  f.move.mockImplementationOnce(async (...args) => {
    await move(...args);
    f.put({ x: 45, y: 64, z: 0 }, "stone");
    f.put({ x: 45, y: 65, z: 0 }, "stone");
    f.put({ x: 45, y: 66, z: 0 }, "stone");
  });
  f.tell("请牵我手往上走吧");
  await f.wait(/已经一起走到地表/);
  expect(f.mc.chatLog.join("|")).toContain("已重新算路");
  expect(f.dig).toHaveBeenCalledTimes(2);
  expect(f.place).not.toHaveBeenCalled();
});

it("a legacy low safety setting does not implicitly authorize unplanned tunnelling", async () => {
  const f = await setup("low");
  roof(f);
  f.wall();
  for (let y = -64; y <= 70; y++) {
    f.put({ x: 43, y, z: 0 }, "bedrock");
    f.put({ x: 34, y, z: 0 }, "bedrock");
  }
  f.tell("带我出矿洞");
  await f.wait(/没找到|额度|上限/);
  expect(f.begin).not.toHaveBeenCalled();
  expect(f.place).not.toHaveBeenCalled();
  expect(f.dig).not.toHaveBeenCalled();
});
it.each([true, false])(
  "does not use combat permission before a cave journey when far=%s",
  async (far) => {
    const f = await setup("low");
    f.openFrom(34);
    if (far) {
      roof(f);
      f.mc.world.ownerPosition = { x: 63, y: 64, z: 0.5 };
    }
    f.mc.world.nearbyHostiles = [
      { kind: "zombie", entityId: 19, position: { x: 42, y: 64, z: 0.5 } },
    ];
    const attack = vi.spyOn(f.mc, "attackHostile");
    f.tell("带我出矿洞");
    await f.wait(far ? /靠近/ : /已经在地表/);
    expect(attack).not.toHaveBeenCalled();
    expect(f.begin).not.toHaveBeenCalled();
  },
);

it("replans if a mob knocks the guide off the path during the final pre-move check", async () => {
  const f = await setup("low");
  roof(f);
  const snap = f.mc.snapshot.bind(f.mc);
  let calls = 0;
  vi.spyOn(f.mc, "snapshot").mockImplementation(async (...args) => {
    if (f.begin.mock.calls.length && ++calls === 2)
      f.mc.world.nearbyHostiles = [
        { entityId: 9, kind: "zombie", position: { x: 42, y: 64, z: 0.5 } },
      ];
    return snap(...args);
  });
  vi.spyOn(f.mc, "attackHostile").mockImplementation(async () => {
    f.mc.world.nearbyHostiles = [];
    f.mc.world.botPosition = { x: 39.5, y: 64, z: 0.5 };
  });
  f.tell("不破坏方块带我出矿洞");
  await f.wait(/已经一起走到地表/);
  expect(f.mc.chatLog.join("|")).toMatch(/防守.*已重新算路.*预计走 7 格/);
  expect(f.dig).not.toHaveBeenCalled();
});
