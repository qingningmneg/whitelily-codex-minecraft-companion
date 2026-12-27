import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { FakeMinecraftPort } from "../../src/minecraft/fakeMinecraftPort.js";
import type { ResourceReadPort } from "../../src/resources/resourceTypes.js";
import type { ResourceEvidencePort } from "../../src/minecraft/resourceEvidencePort.js";
import type { Vec3 } from "../../src/domain/types.js";
import { ActionExecutor } from "../../src/actions/actionExecutor.js";
import { SafetyEngine } from "../../src/safety/safetyEngine.js";
import { ConfirmationStore } from "../../src/safety/confirmationStore.js";
import { ModeManager } from "../../src/mode/modeManager.js";
import { TaskController } from "../../src/companion/taskController.js";
import { MaintenanceCoordinator } from "../../src/resources/maintenanceCoordinator.js";
import { MaintenanceStore } from "../../src/resources/maintenanceStore.js";
import { ResourceActionGuard } from "../../src/resources/resourceActionGuard.js";
import { PendingEffects } from "../../src/resources/pendingEffects.js";
import { PendingEffectGuard } from "../../src/resources/pendingEffectGuard.js";
import { SurvivalController } from "../../src/autonomy/survivalController.js";

const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
export async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), "wl-survival-"));
  roots.push(dataRoot);
  const identity = {
    owner: "Owner",
    ownerRevision: 1,
    worldGeneration: 1,
    character: "WhiteLily",
    dimension: "overworld",
    saveId: "save1",
    worldId: "world1",
    plantingAuthorized: true,
  };
  const scope = () => ({ ...identity });
  const stock: Record<string, number> = { bread: 2 };
  const flags = {
    complete: true,
    plain: true,
    table: true,
    collect: true,
    disconnect: false,
    blocked: false,
    wet: false,
  };
  const plot = { x: 1, y: 64, z: 0 };
  let crop = "wheat",
    age = 7;
  const actions: string[] = [];
  const game = Object.assign(new FakeMinecraftPort(), {
    getResourceEvidence: () =>
      ({
        runAction: async (_a, _authority, signal, dispatch) => dispatch(signal),
      }) as ResourceEvidencePort,
    plainInventoryCount: (name: string) => (flags.plain ? (stock[name] ?? 0) : null),
    probeDryPath: async (from: Vec3, to: Vec3, _signal: AbortSignal) => {
      if (flags.blocked || from.z !== to.z || from.x >= to.x) return "blocked" as const;
      return Array.from({ length: to.x - from.x + 1 }, (_, i) => ({ ...from, x: from.x + i }));
    },
  });
  game.ownerOnline = true;
  game.world.food = 9;
  game.consumeItem = vi.fn(async (name) => {
    actions.push("eat");
    stock[name]!--;
    game.world.food += 5;
    return { healthBefore: 20, healthAfter: 20, foodBefore: 9, foodAfter: 14 };
  });
  game.craftItem = vi.fn(async () => {
    actions.push("craft");
    stock.wheat! -= 3;
    stock.bread = (stock.bread ?? 0) + 1;
  });
  game.findBlock = async (name) =>
    name === "crafting_table" && flags.table ? { x: 2, y: 64, z: 0 } : null;
  game.harvestCrop = vi.fn(async () => {
    actions.push("harvest");
    crop = "air";
    if (flags.collect) stock.wheat!++;
    if (flags.disconnect) game.emit({ kind: "disconnected" });
  });
  game.plantCrop = vi.fn(async () => {
    actions.push("plant");
    crop = "wheat";
    age = 0;
    stock.wheat_seeds!--;
  });
  game.moveTo = vi.fn(async (position) => {
    actions.push("move");
    game.world.botPosition = { ...position };
  });
  game.inspectBlock = async (position) => ({
    position,
    name:
      position.y === 63
        ? position.x === 1
          ? "farmland"
          : "stone"
        : flags.wet && position.x === 1
          ? "water"
          : position.x === 1 && position.y === 64 && stock.wheat !== undefined
            ? crop
            : "air",
    properties: { age },
    light: { block: 10, sky: 15 },
  });
  const candidate = {
    candidateId: "one",
    position: plot,
    blockName: "wheat",
    distance: 1,
    properties: { age: 7 },
    exposed: "yes" as const,
  };
  game.resourceReader = {
    bindTurn() {},
    assertSearchPage() {},
    inventory: async () => ({
      complete: flags.complete,
      items: Object.entries(stock)
        .filter(([, count]) => count > 0)
        .map(([name, count]) => ({ name, count })),
      equipment: [],
      observedAt: new Date().toISOString(),
    }),
    craftingPlan: async () => ({
      status: "planned",
      steps: [
        {
          itemName: "bread",
          craftCount: 1,
          producedCount: 1,
          requiresTable: true,
          ingredients: [{ name: "wheat", count: 3 }],
          source: "sdk_registry",
          serverVerified: false,
          recipeId: "bread",
        },
      ],
      missing: [],
      reasons: [],
      additionalOutputRequired: 1,
      inventoryObservedAt: new Date().toISOString(),
    }),
    searchResources: async () => ({
      status: "ready",
      candidates: [candidate],
      coverage: { loadedColumnsAtStart: 1, scannedBlocks: 1, complete: true },
      nextCursor: null,
      observedAt: new Date().toISOString(),
    }),
    inspectCandidate: async () => candidate,
    assessResources: async () => [],
    recipes: async () => ({ status: "unavailable", options: [], truncated: false }),
    invalidate() {},
    close() {},
  } satisfies ResourceReadPort;
  const mode = new ModeManager();
  mode.setMode("autonomous");
  const taskController = new TaskController();
  const maintenance = new MaintenanceCoordinator({
    store: new MaintenanceStore({ rootDirectory: dataRoot }),
    isWorldCurrent: () => true,
  });
  const ledger = new PendingEffects(dataRoot);
  let survival: SurvivalController;
  const lifecycle = new ResourceActionGuard({
    minecraft: game,
    coordinator: maintenance,
    inventory: (signal) => game.getResourceReader().inventory(signal),
    context: () => {
      const active = survival.resourceContext();
      return active ? { ...identity, ...active } : null;
    },
  });
  const guard = new PendingEffectGuard({ ledger, scope, minecraft: game, lifecycle });
  const confirmations = new ConfirmationStore();
  const executor = new ActionExecutor(
    game,
    new SafetyEngine(confirmations),
    confirmations,
    () => identity.owner,
    () => {},
    undefined,
    guard,
  );
  survival = new SurvivalController({
    taskController,
    mode,
    minecraft: game,
    maintenance,
    executor,
    ledger,
    scope,
    dataRoot,
    limits: {},
    ensureMaintenanceView: () => maintenance.initialize(),
    safetyContextProvider: async () => ({
      owner: { ...game.world.botPosition },
      botPosition: { ...game.world.botPosition },
      spawn: { x: 150, y: 64, z: 200 },
      wheatFarmingAllowed: identity.plantingAuthorized,
    }),
  });
  const command = (s: string) => survival.command("!survival " + s, "desktop", () => true);
  const run = () => survival.run("hungry", () => true);
  return {
    game,
    flags,
    stock,
    mode,
    actions,
    identity,
    command,
    run,
    maintenance,
    ledger,
    taskController,
    survival,
    executor,
    dataRoot,
  };
}
