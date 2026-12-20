import type { GameAction, Vec3, WorldSnapshot } from "../domain/types.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import { isWithinFarmingReach } from "../minecraft/farmingReach.js";
import type { MaintenanceCoordinator } from "../resources/maintenanceCoordinator.js";
import type { InventoryView, ResourceReadPort } from "../resources/resourceTypes.js";
import { trustedWheatAge } from "../resources/wheatAge.js";
import type { Grant } from "./survivalGrant.js";
import { canonical, quantity, supplyNeeds, supplyStockMatches } from "./survivalMeal.js";

export interface SurvivalWork {
  grant: Grant;
  game: MinecraftPort;
  signal: AbortSignal;
  read<T>(label: string, observe: () => Promise<T>): Promise<T>;
  snapshot(): Promise<WorldSnapshot>;
  dispatch(action: GameAction, path?: readonly Vec3[]): Promise<void>;
}
export class SurvivalBlock extends Error {}
export interface SupplyWork extends SurvivalWork {
  maintenance: MaintenanceCoordinator;
  ensureMaintenanceView(): Promise<void>;
  farmingAllowed(): boolean;
  reader: ResourceReadPort;
  inventory(): Promise<InventoryView>;
}

function same(a: Vec3, b: Vec3) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}
function lit(light: { block: number | null; sky: number | null } | undefined) {
  return (
    light && light.block !== null && light.sky !== null && Math.max(light.block, light.sky) >= 8
  );
}

async function restoreAfterHarvest(work: SupplyWork, plot: Vec3, base: Vec3) {
  const { game, maintenance, grant } = work;
  const soil = await work.read("inspect_block", () => game.inspectBlock(base));
  const space = await work.read("inspect_block", () => game.inspectBlock(plot));
  const seeds = quantity(await work.inventory(), "wheat_seeds");
  if (
    !work.farmingAllowed() ||
    !soil ||
    canonical(soil.name) !== "farmland" ||
    !space ||
    canonical(space.name) !== "air" ||
    !lit(space.light) ||
    seeds < 1
  )
    throw new SurvivalBlock("replant_blocked");
  await work.dispatch({ kind: "plant_crop", position: base, seedName: "wheat_seeds" });
  const observedAt = Date.now();
  const seedling = await work.read("inspect_block", () => game.inspectBlock(plot));
  if (
    !seedling ||
    canonical(seedling.name) !== "wheat" ||
    (trustedWheatAge(seedling.properties.age) ?? 7) >= 7
  )
    throw new SurvivalBlock("replant_unconfirmed");
  await maintenance.observePlot({
    worldId: grant.scope.worldId,
    worldGeneration: grant.scope.worldGeneration,
    observedAt,
    block: seedling,
  });
  const view = maintenance.snapshot(grant.scope.worldId);
  if (view.status !== "ready" || view.outstandingPlots !== 0)
    throw new SurvivalBlock("replant_unconfirmed");
}

async function harvestOne(work: SupplyWork, view: InventoryView): Promise<InventoryView> {
  const { grant, game, maintenance, reader, signal } = work;
  const plot = grant.plot;
  if (!plot || !work.farmingAllowed() || !quantity(view, "wheat_seeds"))
    throw new SurvivalBlock("farm_unavailable");
  await work.ensureMaintenanceView();
  await maintenance.initialize();
  const state = maintenance.snapshot(grant.scope.worldId);
  if (state.status !== "ready" || state.outstandingPlots > 0)
    throw new SurvivalBlock("maintenance_due");
  const base = { ...plot, y: plot.y - 1 };
  const { botPosition } = await work.snapshot();
  if (!isWithinFarmingReach(botPosition, plot) || !isWithinFarmingReach(botPosition, base))
    throw new SurvivalBlock("unreachable");
  let cursor: string | null = null;
  let candidateId: string | undefined;
  for (let i = 0; i < 4; i++) {
    const page = await work.read("search_resources", () =>
      reader.searchResources(
        { scope: "loaded", radius: 4, maxResults: 32, cursor, selector: { group: "mature_wheat" } },
        signal,
      ),
    );
    reader.assertSearchPage(page);
    if (page.status !== "partial" && page.status !== "ready") break;
    candidateId = page.candidates.find((c) => same(c.position, plot))?.candidateId;
    cursor = page.nextCursor;
    if (!cursor || candidateId) break;
  }
  if (!candidateId) throw new SurvivalBlock("no_crop");
  const candidate = await work.read("inspect_resource", () =>
    reader.inspectCandidate(candidateId, signal),
  );
  const soil = await work.read("inspect_block", () => game.inspectBlock(base));
  const crop = await work.read("inspect_block", () => game.inspectBlock(plot));
  if (
    !candidate ||
    !same(candidate.position, plot) ||
    canonical(candidate.blockName) !== "wheat" ||
    trustedWheatAge(candidate.properties.age) !== 7 ||
    !soil ||
    canonical(soil.name) !== "farmland" ||
    !crop ||
    !lit(crop.light) ||
    !work.farmingAllowed()
  )
    throw new SurvivalBlock("plot_changed");
  if (!supplyStockMatches(view, game)) view = await work.inventory();
  if (!supplyNeeds(view, game).shortOfWheat) return view;
  await work.dispatch({ kind: "harvest_crop", position: plot, cropName: "wheat" });
  // A failed pickup does not cancel our obligation to replant.
  await restoreAfterHarvest(work, plot, base);
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await work.dispatch({ kind: "wait", milliseconds: 250 });
    const after = await work.inventory();
    if (quantity(after, "wheat") > quantity(view, "wheat")) return after;
  }
  throw new SurvivalBlock("pickup_unconfirmed");
}

export async function restock(work: SupplyWork, initial: InventoryView) {
  const { grant, reader, game, signal } = work;
  let view = initial;
  const { bread: needed, shortOfWheat } = supplyNeeds(view, game);
  if (needed <= 0) return view;
  if (grant.level !== "bread" && grant.level !== "farm") throw new SurvivalBlock("food_reserved");
  const table = await work.read("find_block", () => game.findBlock("crafting_table", 4));
  if (!table) throw new SurvivalBlock("no_table");
  if (shortOfWheat) {
    if (grant.level !== "farm") throw new SurvivalBlock("wheat_shortage");
    view = await harvestOne(work, view);
    // One plot per grant. Save the yield for another round if we still lack
    // wheat for both a meal and the protected ration.
    if (supplyNeeds(view, game).shortOfWheat) throw new SurvivalBlock("wheat_shortage");
  }
  for (let i = 0; i < needed && supplyNeeds(view, game).bread; i++) {
    const plan = await work.read("get_crafting_plan", () =>
      reader.craftingPlan(
        { itemName: "bread", count: 1, origin: "self_craft" },
        { confirmedCraftCount: 0 },
        signal,
      ),
    );
    if (!supplyStockMatches(view, game)) view = await work.inventory();
    const current = supplyNeeds(view, game);
    if (!current.bread) return view;
    if (current.shortOfWheat) throw new SurvivalBlock("wheat_shortage");
    const step = plan.steps[0];
    if (
      plan.status !== "planned" ||
      plan.missing.length ||
      plan.steps.length !== 1 ||
      !step ||
      canonical(step.itemName) !== "bread" ||
      !step.requiresTable ||
      step.craftCount !== 1 ||
      step.producedCount !== 1 ||
      step.ingredients.length !== 1 ||
      canonical(step.ingredients[0]!.name) !== "wheat" ||
      step.ingredients[0]!.count !== 3
    )
      throw new SurvivalBlock("recipe_unavailable");
    const before = quantity(view, "bread");
    await work.dispatch({ kind: "craft_item", itemName: "bread", count: 1 });
    view = await work.inventory();
    if (quantity(view, "bread") !== before + 1) throw new SurvivalBlock("craft_unverified");
  }
  if (supplyNeeds(view, game).bread) throw new SurvivalBlock("food_reserved");
  return view;
}
