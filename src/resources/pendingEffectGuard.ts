import type {
  ActionDispatchLifecycle,
  ActionDispatchPreparation,
} from "../actions/actionExecutor.js";
import type { GameAction } from "../domain/types.js";
import type { FoodDelta, MinecraftPort } from "../minecraft/minecraftPort.js";
import type { SafetyContext } from "../safety/safetyEngine.js";
import {
  canonical,
  plainMeals,
  quantity,
  supplyNeeds,
  supplyStockMatches,
  verifyMeal,
} from "../autonomy/survivalMeal.js";
import { survivalPriority } from "../autonomy/survival.js";
import type { PendingEffects, PendingEffect, EffectIdentity } from "./pendingEffects.js";
import { inventoryViewSchema } from "./resourceTypes.js";
import { trustedWheatAge } from "./wheatAge.js";

export interface EffectScope extends EffectIdentity {
  worldGeneration: number;
  ownerRevision: number;
}
export function sameEffectScope(a: EffectScope, b: EffectScope | null) {
  return (
    !!b &&
    a.saveId === b.saveId &&
    a.character === b.character &&
    a.owner === b.owner &&
    a.dimension === b.dimension &&
    a.worldGeneration === b.worldGeneration &&
    a.ownerRevision === b.ownerRevision
  );
}
type TargetAction = Extract<GameAction, { kind: Exclude<PendingEffect["kind"], "transfer_item"> }>;
const guarded = (action: GameAction): action is TargetAction =>
  action.kind === "consume_item" ||
  action.kind === "harvest_crop" ||
  action.kind === "plant_crop" ||
  (action.kind === "craft_item" && canonical(action.itemName) === "bread");

/** One durable barrier for both owner and autonomous actions. The existing
 * resource lifecycle owns planting obligations and its own dispatch checks. */
export class PendingEffectGuard implements ActionDispatchLifecycle {
  constructor(
    private readonly deps: {
      ledger: PendingEffects;
      minecraft: MinecraftPort;
      scope(): EffectScope | null;
      requiresScope?(): boolean;
      lifecycle: ActionDispatchLifecycle;
    },
  ) {}
  preflightDenial(action: GameAction, context: SafetyContext): string | undefined {
    return this.deps.lifecycle.preflightDenial?.(action, context);
  }
  async prepare(
    action: GameAction,
    context: SafetyContext,
    signal: AbortSignal,
    isLive: () => boolean,
  ): Promise<ActionDispatchPreparation> {
    const { ledger, lifecycle, minecraft: game } = this.deps;
    if (!guarded(action)) return lifecycle.prepare(action, context, signal, isLive);
    const denied = (reason: string): ActionDispatchPreparation => ({ allowed: false, reason });
    const scope = this.deps.scope();
    // Legacy manual play without verified save support retains its original
    // safety checks. Losing an established authority never enables this path.
    if (!scope && !context.autonomousSurvival && !this.deps.requiresScope?.())
      return lifecycle.prepare(action, context, signal, isLive);
    if (
      !scope ||
      !context.taskLease ||
      (context.worldGeneration !== undefined && context.worldGeneration !== scope.worldGeneration)
    )
      return denied("EFFECT_SCOPE_UNAVAILABLE");
    const live = () => !signal.aborted && isLive() && sameEffectScope(scope, this.deps.scope());
    const ensure = () => {
      if (!live()) throw new Error("EFFECT_STALE");
    };
    const inventory = async () => {
      ensure();
      const view = inventoryViewSchema.parse(await game.getResourceReader?.().inventory(signal));
      ensure();
      if (!view.complete) throw new Error("INVENTORY_INCOMPLETE");
      return view;
    };
    const position =
      action.kind === "plant_crop"
        ? { ...action.position, y: action.position.y + 1 }
        : action.kind === "harvest_crop"
          ? action.position
          : undefined;
    const inspect = async () => {
      ensure();
      const block = position ? await game.inspectBlock(position) : null;
      ensure();
      if (
        !position ||
        !block ||
        position.x !== block.position.x ||
        position.y !== block.position.y ||
        position.z !== block.position.z
      )
        throw new Error("EFFECT_PLOT_UNKNOWN");
      return block;
    };
    const autonomous = context.autonomousSurvival === true;
    const item =
      action.kind === "plant_crop"
        ? "wheat_seeds"
        : action.kind === "harvest_crop"
          ? "wheat"
          : canonical(action.itemName);
    let id: string | undefined;
    try {
      ensure();
      if (!game.getResourceEvidence?.()) return denied("EFFECT_RECEIPT_UNAVAILABLE");
      const view = await inventory();
      const before: PendingEffect["before"] = { count: quantity(view, item) };
      if (position) before.block = canonical((await inspect()).name);
      if (action.kind === "craft_item") before.wheat = quantity(view, "wheat");
      const supply = autonomous && (action.kind === "craft_item" || action.kind === "harvest_crop");
      const checkMaterial = () => {
        const material = action.kind === "craft_item" ? "wheat" : position ? "wheat_seeds" : item;
        if (
          game.plainInventoryCount?.(material) !== quantity(view, material) ||
          (action.kind === "consume_item" && plainMeals(view, game).total < 2)
        )
          throw new Error("SURVIVAL_STACK_CHANGED");
      };
      const checkSupply = async () => {
        ensure();
        const world = await game.snapshot(scope.owner);
        ensure();
        const need = supplyNeeds(view, game);
        if (
          !(world.health > 8 && world.food >= 0 && world.food <= 16) ||
          survivalPriority(world) === "nearby_threat" ||
          !supplyStockMatches(view, game) ||
          !need.bread ||
          (action.kind === "harvest_crop"
            ? !need.shortOfWheat ||
              game.plainInventoryCount?.("wheat_seeds") !== quantity(view, "wheat_seeds")
            : need.shortOfWheat)
        )
          throw new Error("SURVIVAL_SUPPLY_CHANGED");
      };
      if (action.kind === "consume_item" || (autonomous && !supply)) {
        const world = await game.snapshot(scope.owner);
        ensure();
        if (autonomous && (world.health <= 8 || survivalPriority(world) === "nearby_threat"))
          return denied("SURVIVAL_DANGER");
        if (action.kind === "consume_item") {
          before.food = world.food;
          if (autonomous) {
            const meals = plainMeals(view, game);
            if (
              !(world.food >= 0 && world.food <= 10) ||
              meals.total < 2 ||
              !meals.names.includes(item)
            )
              return denied("SURVIVAL_RESERVE");
          }
        }
      }
      if (autonomous) {
        if (action.kind === "harvest_crop" || action.kind === "plant_crop") {
          const seeds = quantity(view, "wheat_seeds");
          if (seeds < 1 || game.plainInventoryCount?.("wheat_seeds") !== seeds)
            return denied("SURVIVAL_SEEDS");
        }
        if (
          action.kind === "craft_item" &&
          (before.wheat === undefined ||
            before.wheat < 3 ||
            game.plainInventoryCount?.("wheat") !== before.wheat)
        )
          return denied("SURVIVAL_WHEAT");
      }
      ensure();
      const { saveId, character, dimension, owner } = scope;
      id = await ledger.beginEffect({
        saveId,
        character,
        dimension,
        owner,
        kind: action.kind,
        target: position ? JSON.stringify(position) : item,
        before,
        autonomous,
      });
      const effect = id;
      ensure();
      if (autonomous) {
        if (!(await game.isOwnerOnline(owner))) throw new Error("EFFECT_OWNER_OFFLINE");
        ensure();
        if (supply) await checkSupply();
        // The atomic write can take several ticks.
        checkMaterial();
      }
      const base = await lifecycle.prepare(action, context, signal, live);
      if (!base.allowed) {
        await ledger.settleEffect(effect, "not_applied");
        return base;
      }
      let delta: FoodDelta | undefined;
      const verified = async () => {
        if (position) {
          const block = await inspect();
          return action.kind === "harvest_crop"
            ? before.block === "wheat" &&
                ["air", "cave_air", "void_air"].includes(canonical(block.name))
            : ["air", "cave_air", "void_air"].includes(before.block ?? "") &&
                canonical(block.name) === "wheat" &&
                (trustedWheatAge(block.properties.age) ?? 7) < 7;
        }
        const after = await inventory();
        const count = quantity(after, item);
        if (action.kind === "craft_item")
          return (
            count === before.count + action.count &&
            quantity(after, "wheat") === before.wheat! - 3 * action.count
          );
        return verifyMeal(delta, before, count, (await game.snapshot(owner)).food);
      };
      return {
        ...base,
        // Evidence setup can outlast the stock check. Never apply a demand
        // check to replanting or to the receipt after the action has begun.
        ...(supply || (autonomous && action.kind === "consume_item")
          ? {
              beforeDispatch: async () => {
                if (base.beforeDispatch) await base.beforeDispatch();
                ensure();
                if (supply) await checkSupply();
                else checkMaterial();
              },
            }
          : {}),
        isApplicable: () => live() && (base.isApplicable?.() ?? true),
        observeFoodDelta: (value) => {
          delta = { ...value };
        },
        settle: async (result, dispatched) => {
          let outcome: "verified" | "unknown" | "not_applied" = dispatched
            ? "unknown"
            : "not_applied";
          try {
            await base.settle(result, dispatched);
            if (
              dispatched &&
              result.status === "completed" &&
              live() &&
              (await verified()) &&
              live()
            )
              outcome = "verified";
          } finally {
            await ledger.settleEffect(effect, outcome);
          }
          if (result.status === "completed" && outcome !== "verified")
            throw new Error("EFFECT_UNVERIFIED");
        },
      };
    } catch {
      if (id) await ledger.settleEffect(id, "not_applied");
      return denied("EFFECT_ADMISSION_FAILED");
    }
  }
}
