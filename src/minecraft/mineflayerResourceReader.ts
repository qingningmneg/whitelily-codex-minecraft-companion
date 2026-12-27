import type { Bot } from "mineflayer";
import type { Vec3 } from "../domain/types.js";
import { SCAN_RADIUS } from "../resources/explorationScan.js";
import { expandResourceSelector, matchesResourceSelector } from "../resources/resourceCatalog.js";
import { Vec3 as MinecraftVec3 } from "vec3";
import { LoadedResourceQuery } from "../resources/loadedResourceQuery.js";
import type {
  AcquisitionAssessment,
  InventoryView,
  RecipeQueryResult,
  ResourceReadPort,
  ResourceSelector,
  SearchResourcesInput,
} from "../resources/resourceTypes.js";
import { createInspectedBlock } from "./mineflayerObservation.js";
import { assessResource } from "../resources/resourceAssessment.js";
import { resourceReferenceSchema } from "../resources/resourceTypes.js";
import { queryRecipes, type RecipeQuerySource } from "../resources/recipeQuery.js";
import {
  planCrafting,
  type CraftingPlanRequest,
  type CraftingPlanProgress,
  type CraftingPlanResult,
} from "../resources/craftingPlan.js";
import { ServerInventoryMirror, type InventoryMirrorClient } from "./serverInventoryMirror.js";
import type { ResourceEvidenceClient } from "./resourceEvidenceClient.js";

export interface ResourceReaderBot {
  world: Bot["world"];
  registry: Bot["registry"];
  entity: Pick<Bot["entity"], "position">;
  game: object;
  findBlocks?: Bot["findBlocks"];
  blockAt(position: MinecraftVec3): ReturnType<Bot["blockAt"]>;
  on(event: "respawn" | "end", listener: () => void): unknown;
  removeListener(event: "respawn" | "end", listener: () => void): unknown;
  inventory?: Bot["inventory"];
  _client?: InventoryMirrorClient;
  recipesAll?: Bot["recipesAll"];
  currentWindow?: Pick<NonNullable<Bot["currentWindow"]>, "id"> | null;
}

export function normalizeColumnCoordinate(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^-?(0|[1-9]\d*)$/.test(value)))
    throw new Error("RESOURCE_QUERY_UNAVAILABLE");
  const coordinate = Number(value);
  if (
    !Number.isSafeInteger(coordinate) ||
    !Number.isSafeInteger(coordinate * 16) ||
    !Number.isSafeInteger(coordinate * 16 + 15)
  )
    throw new Error("RESOURCE_QUERY_UNAVAILABLE");
  return coordinate;
}

export class MineflayerResourceReader implements ResourceReadPort {
  private readonly observedWorld: Bot["world"];
  private readonly inventoryMirror: ServerInventoryMirror;
  private readonly ownsInventoryMirror: boolean;
  private readonly query: LoadedResourceQuery;
  private closed = false;
  private boundTurn: string | undefined;
  bindTurn(turnLease: string): void {
    if (this.boundTurn === turnLease) return;
    this.boundTurn = turnLease;
    this.invalidate();
  }
  private readonly invalidateListener = () => this.invalidate();
  private readonly blockUpdateListener = (_old: unknown, block: unknown) =>
    this.invalidateBlockColumn(block);
  private readonly unloadListener = (position: unknown) => this.invalidateBlockColumn({ position });
  private readonly closeListener = () => {
    try {
      this.close();
    } catch {
      /* Preserve delivery of the transport lifecycle event. */
    }
  };

  constructor(
    private readonly bot: ResourceReaderBot,
    private readonly isCurrent: () => boolean,
    inventoryMirror?: ServerInventoryMirror,
    private readonly evidence?: ResourceEvidenceClient,
  ) {
    this.observedWorld = bot.world;
    this.inventoryMirror = inventoryMirror ?? new ServerInventoryMirror(bot, undefined, evidence);
    this.ownsInventoryMirror = inventoryMirror === undefined;
    this.query = new LoadedResourceQuery({
      columns: () => {
        // Mineflayer 4.37.1 game.js supplies these runtime fields, but its
        // GameState declaration omits them. Validate unknown values here.
        const { minY, height } = bot.game as { minY?: unknown; height?: unknown };
        if (
          typeof minY !== "number" ||
          typeof height !== "number" ||
          !Number.isSafeInteger(minY) ||
          !Number.isSafeInteger(height) ||
          height <= 0 ||
          height > 4096
        )
          throw new Error("RESOURCE_QUERY_UNAVAILABLE");
        return bot.world.getColumns().map(({ chunkX, chunkZ, column }) => ({
          x: normalizeColumnCoordinate(chunkX),
          z: normalizeColumnCoordinate(chunkZ),
          minY,
          height,
          identity: column,
        }));
      },
      position: () => ({
        x: bot.entity.position.x,
        y: bot.entity.position.y,
        z: bot.entity.position.z,
      }),
      registryNames: () => new Set(Object.keys(bot.registry.blocksByName)),
      isCurrent: () => !this.closed && isCurrent(),
      isColumnCurrent: (column) => bot.world.getColumn(column.x, column.z) === column.identity,
      readBlock: (position) => {
        const block = bot.blockAt(new MinecraftVec3(position.x, position.y, position.z));
        return block ? createInspectedBlock(block) : null;
      },
    });
    bot.world.on("blockUpdate", this.blockUpdateListener);
    bot.world.on("chunkColumnUnload", this.unloadListener);
    bot.on("respawn", this.invalidateListener);
    bot.on("end", this.closeListener);
  }
  resourceDirection(selector: ResourceSelector, radius: number, signal: AbortSignal): Vec3 | null {
    const turn = this.boundTurn;
    const check = () => {
      signal.throwIfAborted();
      if (
        !turn ||
        this.boundTurn !== turn ||
        this.closed ||
        !this.isCurrent() ||
        this.bot.world !== this.observedWorld
      )
        throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    };
    check();
    if (
      !this.bot.findBlocks ||
      !Number.isSafeInteger(radius) ||
      radius <= SCAN_RADIUS ||
      radius > 48
    )
      return null;
    // Mineflayer consults each section's palette before visiting individual blocks.
    // Filter maturity there too, so unripe fields cannot crowd out mature wheat.
    const names = expandResourceSelector(
      selector,
      new Set(Object.keys(this.bot.registry.blocksByName)),
    );
    const matches = (block: NonNullable<ReturnType<Bot["blockAt"]>>) =>
      !!block &&
      names.includes(block.name) &&
      matchesResourceSelector(selector, {
        blockName: block.name,
        properties: block.getProperties(),
      });
    const origin = this.bot.entity.position.floored();
    const deadline = performance.now() + 200;
    const timeout = new Error("RESOURCE_DIRECTION_TIMEOUT");
    let tested = 0;
    let positions: MinecraftVec3[];
    try {
      positions = this.bot.findBlocks({
        maxDistance: radius,
        count: 8,
        matching: (block) => {
          // findBlocks is synchronous. Interrupt even a dense section with no usable palette.
          if (++tested % 256 === 0) {
            check();
            if (performance.now() >= deadline) throw timeout;
          }
          return matches(block);
        },
      });
    } catch (error) {
      // Only this read's deadline is optional. A revoked turn or world still stops the scout.
      check();
      if (error === timeout) return null;
      throw error;
    }
    check();
    for (const p of positions.slice(0, 8)) {
      if (
        ![p.x, p.y, p.z].every(Number.isSafeInteger) ||
        p.distanceTo(origin) > radius ||
        Math.abs(p.y - origin.y) > SCAN_RADIUS ||
        Math.hypot(p.x - origin.x, p.z - origin.z) <= SCAN_RADIUS
      )
        continue;
      const block = this.bot.blockAt(p);
      if (!block || !matches(block)) continue;
      check();
      if (performance.now() >= deadline) return null;
      return { x: p.x, y: p.y, z: p.z };
    }
    return null;
  }
  searchResources(input: SearchResourcesInput, signal: AbortSignal) {
    return this.query.searchResources(input, signal);
  }
  assertSearchPage(page: import("../resources/resourceTypes.js").ResourceSearchPage): void {
    this.query.assertSearchPage(page);
  }
  inspectCandidate(candidateId: string, signal: AbortSignal) {
    return this.query.inspectCandidate(candidateId, signal);
  }
  capturedColumns(
    page: import("../resources/resourceTypes.js").ResourceSearchPage,
  ): readonly string[] {
    return this.query.capturedColumns(page);
  }
  async assessResources(
    candidateIds: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly AcquisitionAssessment[]> {
    if (
      candidateIds.length < 1 ||
      candidateIds.length > 8 ||
      new Set(candidateIds).size !== candidateIds.length
    )
      throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    const results: AcquisitionAssessment[] = [];
    for (const id of candidateIds) {
      resourceReferenceSchema.parse(id);
      const candidate = await this.inspectCandidate(id, signal);
      if (!candidate) throw new Error("RESOURCE_REFERENCE_STALE");
      results.push(
        assessResource(
          candidate,
          {
            position: () => this.bot.entity.position,
            isCurrent: () => !this.closed && this.isCurrent(),
            readBlock: (position) => {
              const block = this.bot.blockAt(new MinecraftVec3(position.x, position.y, position.z));
              return block ? { name: block.name, solid: block.boundingBox === "block" } : null;
            },
            requiredTool: (name) => {
              const harvestTools = this.bot.registry.blocksByName[name]?.harvestTools;
              if (!harvestTools) return null;
              const id = Object.keys(harvestTools)
                .map(Number)
                .sort((a, b) => a - b)[0];
              return id === undefined ? null : (this.bot.registry.items[id]?.name ?? null);
            },
          },
          signal,
        ),
      );
      await this.inspectCandidate(id, signal);
    }
    this.query.assertCandidatesCurrent(candidateIds, signal);
    return results;
  }
  toolForBlock(name: string, inventory: InventoryView): "ready" | "missing" | "unknown" {
    if (this.closed || !this.isCurrent() || !inventory.complete) return "unknown";
    const block = this.bot.registry.blocksByName[name];
    if (!block) return "unknown";
    const tools = block.harvestTools;
    if (!tools) return "ready";
    const acceptable = Object.keys(tools).map((key) => this.bot.registry.items[Number(key)]?.name);
    if (!acceptable.length || acceptable.some((item) => item === undefined)) return "unknown";
    return [...inventory.items, ...inventory.equipment].some(
      (item) => item.count > 0 && acceptable.includes(item.name),
    )
      ? "ready"
      : "missing";
  }

  async inventory(signal: AbortSignal): Promise<InventoryView> {
    const deadlineAt = Date.now() + 2000;
    const assertCurrent = () => {
      signal.throwIfAborted();
      if (this.closed || !this.isCurrent() || this.bot.world !== this.observedWorld)
        throw new Error("RESOURCE_QUERY_UNAVAILABLE");
      if (Date.now() >= deadlineAt) throw new Error("RESOURCE_EVIDENCE_TIMEOUT");
    };
    assertCurrent();
    if (!this.evidence) throw new Error("RESOURCE_EVIDENCE_UNSUPPORTED");
    await this.evidence.hello(signal);
    assertCurrent();
    const snapshot = await this.evidence.snapshot(signal, deadlineAt);
    assertCurrent();
    this.inventoryMirror.installSnapshot(snapshot);
    return this.inventoryMirror.view();
  }
  async recipes(
    itemName: string,
    requestedOutput: number,
    signal: AbortSignal,
  ): Promise<RecipeQueryResult> {
    const inventory = await this.inventory(signal);
    signal.throwIfAborted();
    return queryRecipes(itemName, requestedOutput, inventory, this.recipeSource());
  }
  async craftingPlan(
    request: CraftingPlanRequest,
    progress: CraftingPlanProgress,
    signal: AbortSignal,
  ): Promise<CraftingPlanResult> {
    const inventory = await this.inventory(signal);
    signal.throwIfAborted();
    return planCrafting(request, inventory, this.recipeSource(), progress, signal);
  }
  private recipeSource(): RecipeQuerySource {
    if (
      this.closed ||
      !this.isCurrent() ||
      this.bot.world !== this.observedWorld ||
      !this.bot.recipesAll
    )
      throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    return {
      itemByName: (name) => this.bot.registry.itemsByName[name],
      itemName: (id) => this.bot.registry.items[id]?.name,
      // recipesAll only tests table truthiness. This registry definition is
      // not a claim that a live table exists, and performs no game interaction.
      recipesAll: (id) =>
        this.bot.recipesAll!(
          id,
          null,
          this.bot.registry.blocksByName.crafting_table as unknown as Parameters<
            Bot["recipesAll"]
          >[2],
        ),
    };
  }
  invalidate(): void {
    this.query.invalidate();
  }
  private invalidateBlockColumn(block: unknown): void {
    const position =
      typeof block === "object" && block !== null
        ? (block as { position?: unknown }).position
        : null;
    if (typeof position !== "object" || position === null) {
      this.invalidate();
      return;
    }
    const { x, z } = position as { x?: unknown; z?: unknown };
    if (
      typeof x !== "number" ||
      typeof z !== "number" ||
      !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(z)
    ) {
      this.invalidate();
      return;
    }
    this.query.invalidateColumn(Math.floor(x / 16), Math.floor(z / 16));
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const errors: unknown[] = [];
    for (const cleanup of [
      () => this.query.close(),
      () => {
        if (this.ownsInventoryMirror) this.inventoryMirror.close();
      },
      () => this.observedWorld.removeListener("blockUpdate", this.blockUpdateListener),
      () => this.observedWorld.removeListener("chunkColumnUnload", this.unloadListener),
      () => this.bot.removeListener("respawn", this.invalidateListener),
      () => this.bot.removeListener("end", this.closeListener),
    ]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "RESOURCE_OBSERVER_CLEANUP_FAILED");
  }
}
