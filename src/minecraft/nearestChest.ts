import type { Bot } from "mineflayer";
import type { Block } from "prismarine-block";
import type { Item } from "prismarine-item";
import type { Window } from "prismarine-windows";
import { Vec3 as BlockPos } from "vec3";
import { isPlainDeliveryItem } from "./ownerDrop.js";
import { smeltingFuelOutputCapacity } from "./smeltingFuel.js";
import type { Vec3 } from "../domain/types.js";

const SEARCH_RADIUS = 32;

function distance(feet: Vec3, block: Vec3): number {
  return Math.hypot(block.x + 0.5 - feet.x, block.y + 0.5 - feet.y, block.z + 0.5 - feet.z);
}

export function findNearestChest(bot: Bot): Vec3 | null {
  return findNearestContainer(bot, "chest", false);
}

export function findNearestContainer(
  bot: Bot,
  kind: "chest" | "barrel" | "furnace",
  front: boolean,
): Vec3 | null {
  const point = bot.entity?.position;
  const spec = bot.registry.blocksByName[kind];
  if (!point || !spec || ![point.x, point.y, point.z].every(Number.isFinite)) return null;
  const yaw = bot.entity.yaw;
  if (front && !Number.isFinite(yaw)) return null;
  const forwardX = -Math.sin(yaw),
    forwardZ = -Math.cos(yaw);
  // findBlocks floors its origin and traverses sections in Manhattan layers,
  // which can miss closer diagonal blocks. Read only loaded block IDs inside
  // this exact sphere. Avoid constructing a full Block for each visited cell.
  const origin = point.floored();
  const cell = new BlockPos(0, 0, 0);
  let best = SEARCH_RADIUS ** 2;
  let nearest: Vec3 | null = null;
  for (let dx = -SEARCH_RADIUS; dx <= SEARCH_RADIUS; dx++) {
    cell.x = origin.x + dx;
    const x2 = (cell.x + 0.5 - point.x) ** 2;
    for (let dz = -SEARCH_RADIUS; dz <= SEARCH_RADIUS; dz++) {
      cell.z = origin.z + dz;
      const horizontal = x2 + (cell.z + 0.5 - point.z) ** 2;
      if (horizontal > best) continue;
      if (front) {
        const projection =
          (cell.x + 0.5 - point.x) * forwardX + (cell.z + 0.5 - point.z) * forwardZ;
        if (projection <= 0 || 2 * projection * projection + 1e-9 < horizontal) continue;
      }
      for (let dy = -SEARCH_RADIUS; dy <= SEARCH_RADIUS; dy++) {
        cell.y = origin.y + dy;
        const d2 = horizontal + (cell.y + 0.5 - point.y) ** 2;
        if (d2 > best || bot.world.getBlockType(cell) !== spec.id) continue;
        if (front) {
          const block = bot.blockAt(cell, false);
          if (!block || !bot.canSeeBlock(block)) continue;
        }
        best = d2;
        nearest = { x: cell.x, y: cell.y, z: cell.z };
      }
    }
  }
  return nearest;
}

export interface ChestContext {
  bot: Bot;
  itemName: string;
  count: number;
  position: Vec3;
  signal: AbortSignal;
  assertCurrent: () => void;
  /** An open response may still arrive after the writer lease was revoked. */
  retireWindowSession?: () => void;
  refreshCount: () => Promise<number | null>;
}

export type ChestDepositResult =
  | "deposited"
  | "insufficient"
  | "no_space"
  | "lid_blocked"
  | "out_of_sight"
  | "unavailable"
  | "uncertain";

export type FurnaceDepositResult = ChestDepositResult | "incompatible";
export type FurnaceSlot = "input" | "fuel";

// Supported one-to-one vanilla recipes. Never melt equipment or treat an
// arbitrary modded item as a valid furnace input just because it fits the slot.
const recipes = new Map<string, string>([
  ["potato", "baked_potato"],
  ["kelp", "dried_kelp"],
  ["sand", "glass"],
  ["red_sand", "glass"],
  ["cobblestone", "stone"],
  ["cobbled_deepslate", "deepslate"],
  ["stone", "smooth_stone"],
  ["clay", "terracotta"],
  ["clay_ball", "brick"],
  ["cactus", "green_dye"],
  ["sea_pickle", "lime_dye"],
  ["ancient_debris", "netherite_scrap"],
  ["nether_gold_ore", "gold_ingot"],
  ["nether_quartz_ore", "quartz"],
  ["netherrack", "nether_brick"],
  ["sandstone", "smooth_sandstone"],
  ["red_sandstone", "smooth_red_sandstone"],
  ["basalt", "smooth_basalt"],
  ["quartz_block", "smooth_quartz"],
  ["wet_sponge", "sponge"],
  ["resin_clump", "resin_brick"],
  ["chorus_fruit", "popped_chorus_fruit"],
]);
for (const meat of ["beef", "mutton", "porkchop", "rabbit", "chicken", "cod", "salmon"])
  recipes.set(meat, "cooked_" + meat);
for (const material of [
  "iron",
  "gold",
  "copper",
  "diamond",
  "coal",
  "emerald",
  "lapis",
  "redstone",
]) {
  const metal = ["iron", "gold", "copper"].includes(material);
  const result = metal ? material + "_ingot" : material === "lapis" ? "lapis_lazuli" : material;
  if (metal) recipes.set("raw_" + material, result);
  recipes.set(material + "_ore", result);
  recipes.set("deepslate_" + material + "_ore", result);
}
for (const tree of [
  "oak",
  "spruce",
  "birch",
  "jungle",
  "acacia",
  "cherry",
  "pale_oak",
  "dark_oak",
  "mangrove",
])
  for (const suffix of ["_log", "_wood"]) {
    recipes.set(tree + suffix, "charcoal");
    recipes.set("stripped_" + tree + suffix, "charcoal");
  }

export function furnaceSlot(itemName: string): FurnaceSlot | undefined {
  if (recipes.has(itemName)) return "input";
  if (
    itemName === "coal_block" ||
    itemName === "stick" ||
    (/^[a-z_]+$/u.test(itemName) && Number.isFinite(smeltingFuelOutputCapacity(itemName)))
  )
    return "fuel";
  return undefined;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("CHEST_UNAVAILABLE");
}

// Zero is an empty slot. A negative slot is off limits, even if its name matches.
function contents(ctx: ChestContext, window: Window, furnaceIndex?: number) {
  const { bot, itemName } = ctx;
  const spec = bot.registry.itemsByName[itemName];
  check(spec && spec.name === itemName && spec.stackSize > 0);
  const plain = (item: Item | null | undefined) => {
    if (item === null) return 0;
    if (
      !isPlainDeliveryItem(item, itemName) ||
      item.type !== spec.id ||
      item.stackSize !== spec.stackSize
    )
      return -1;
    return item.count;
  };
  const amount = (slot: number) => {
    const item = window.slots[slot];
    if (
      item &&
      (item.slot !== slot || (item.maxDurability && slot === window.hotbarStart + bot.quickBarSlot))
    )
      return -1;
    return plain(item);
  };
  const counts = window.slots.map((_, slot) => amount(slot));
  const sources: number[] = [];
  const partial: number[] = [];
  const empty: number[] = [];
  let bag = 0,
    stored = 0,
    capacity = 0;
  for (const [slot, n] of counts.entries()) {
    if (n < 0) continue;
    if (slot < window.inventoryStart) {
      if (furnaceIndex !== undefined && slot !== furnaceIndex) continue;
      stored += n;
      capacity += spec.stackSize - n;
      if (n === 0) empty.push(slot);
      else if (n < spec.stackSize) partial.push(slot);
    } else if (n > 0) {
      sources.push(slot);
      bag += n;
    }
  }
  return {
    bag,
    stored,
    capacity,
    sources,
    destinations: [...partial, ...empty],
    counts,
    amount,
    cursor: () => plain(window.selectedItem),
    limit: spec.stackSize,
  };
}

// Mineflayer's bulk deposit matches legacy metadata but ignores component patches.
// Keep each click scoped to a checked slot. Only click a chest slot with items already
// on the cursor, and return any excess to the now empty original player slot.
async function transfer(
  state: ReturnType<typeof contents>,
  count: number,
  click: (slot: number, button: number) => Promise<void>,
) {
  const { counts, amount, cursor, limit } = state;
  let held = 0,
    target = 0;
  async function move(slot: number, delta: number, button = 0) {
    const before = counts[slot]!;
    check(amount(slot) === before && cursor() === held);
    await click(slot, button);
    counts[slot] = before + delta;
    held -= delta;
    check(amount(slot) === counts[slot] && cursor() === held);
  }
  for (const source of state.sources) {
    await move(source, -counts[source]!);
    // For a nearly full request, put back the smaller remainder first, so a
    // transfer of 63 out of 64 needs only three clicks.
    if (held > count && held - count < count) {
      while (held > count) await move(source, 1, 1);
    }
    while (held > 0 && count > 0) {
      const dest = state.destinations[target]!;
      const all = Math.min(held, limit - counts[dest]!);
      const single = all > count;
      const moved = single ? 1 : all;
      check(moved > 0);
      await move(dest, moved, single ? 1 : 0);
      count -= moved;
      if (counts[dest] === limit) target++;
    }
    if (held > 0) await move(source, held);
    if (count === 0) return;
  }
  throw new Error("CHEST_TRANSFER_INCOMPLETE");
}

// Vanilla checks both lids before sending an open-window response. Reject
// unloaded halves and solid full cubes before activating the chest. Transparent
// blocks and partial shapes such as glass and slabs do not seal the lid.
const lidBlocked = new Error("CHEST_LID_BLOCKED");
const outOfSight = new Error("CONTAINER_OUT_OF_SIGHT");
function assertChestClearance(bot: Bot, block: Block): void {
  const clear = (point: BlockPos) => {
    const above = bot.blockAt(point.offset(0, 1, 0), false);
    // Only label a known full opaque cube. Missing or malformed shape data
    // stays unverifiable, and either half of a double chest can be blocked.
    if (
      above?.boundingBox === "block" &&
      above.transparent === false &&
      above.shapes?.some((s) => s.length === 6 && s.every((v, i) => v === (i < 3 ? 0 : 1)))
    )
      throw lidBlocked;
    check(
      above &&
        (above.boundingBox === "empty" ||
          above.transparent === true ||
          (above.shapes?.length &&
            above.shapes.every(
              (shape) =>
                shape.length === 6 &&
                shape.every(Number.isFinite) &&
                shape.some((value, i) => (i < 3 ? value > 0 : value < 1)),
            ))),
    );
  };
  clear(block.position);
  const { type, facing } = block.getProperties();
  if (type === "single") return;
  check(type === "left" || type === "right");
  // A left chest connects clockwise from its facing, a right chest counterclockwise.
  const direction = type === "left" ? 1 : -1;
  const dx = facing === "north" ? direction : facing === "south" ? -direction : 0;
  const dz = facing === "east" ? direction : facing === "west" ? -direction : 0;
  check(dx || dz);
  const other = block.position.offset(dx, 0, dz);
  const half = bot.blockAt(other, false);
  check(half?.name === "chest" && half.position.equals(other));
  const adjacent = half.getProperties();
  check(adjacent.facing === facing && adjacent.type === (type === "left" ? "right" : "left"));
  clear(other);
}

interface WindowFrame {
  windowId: number;
  items: Array<{ itemCount: number }>;
  carriedItem: { itemCount: number };
}

export async function depositIntoChest(ctx: ChestContext): Promise<ChestDepositResult> {
  const result = await deposit(ctx, "chest");
  return result === "incompatible" ? "unavailable" : result;
}

export async function depositIntoBarrel(ctx: ChestContext): Promise<ChestDepositResult> {
  const result = await deposit(ctx, "barrel");
  return result === "incompatible" ? "unavailable" : result;
}

export async function depositIntoFurnace(
  ctx: ChestContext,
  slot: FurnaceSlot,
): Promise<FurnaceDepositResult> {
  if ((slot !== "input" && slot !== "fuel") || furnaceSlot(ctx.itemName) !== slot)
    return "incompatible";
  return deposit(ctx, slot);
}

async function deposit(
  ctx: ChestContext,
  kind: FurnaceSlot | "chest" | "barrel",
): Promise<FurnaceDepositResult> {
  const { bot, position, count, signal } = ctx;
  const slot = kind === "input" || kind === "fuel" ? kind : undefined;
  const targetName = slot ? "furnace" : kind;
  const furnaceIndex = slot === "input" ? 0 : slot === "fuel" ? 1 : undefined;
  const point = new BlockPos(position.x, position.y, position.z);
  const client = bot._client;
  const world = bot.world;
  const dimension = bot.game.dimension;
  const interrupted = Promise.withResolvers<void>();
  let stale = false,
    stopped = false,
    clicked = false;
  const stop = () => {
    stopped = true;
    interrupted.resolve();
  };
  const lost = () => {
    stale = true;
    stop();
  };
  const bounded = async <T>(task: Promise<T>) => {
    const value = await Promise.race([task, interrupted.promise]);
    check(!stopped);
    return value as T;
  };
  const timer = setTimeout(stop, 8_000);
  const assertLive = () => {
    signal.throwIfAborted();
    ctx.assertCurrent();
    check(
      !stale && client === bot._client && world === bot.world && dimension === bot.game.dimension,
    );
  };
  const blockChanged = (old: Block | null, next: Block) => {
    if (!next.position.equals(point) || old?.stateId === next.stateId) return;
    if (
      kind === "barrel" &&
      old?.name === "barrel" &&
      next.name === "barrel" &&
      old.stateId === stateId &&
      old.getProperties().facing === next.getProperties().facing &&
      old.getProperties().open !== next.getProperties().open
    ) {
      stateId = next.stateId;
      return;
    }
    // An input can light the same furnace on the next tick using its existing fuel.
    if (
      slot === "input" &&
      clicked &&
      old?.name === "furnace" &&
      next.name === "furnace" &&
      old.stateId === stateId &&
      old.getProperties().facing === next.getProperties().facing &&
      old.getProperties().lit !== next.getProperties().lit
    ) {
      stateId = next.stateId;
      return;
    }
    stop();
  };
  let stateId: number | undefined;
  const target = () => {
    assertLive();
    check(
      !stopped &&
        distance(bot.entity.position, point) <= 4 &&
        !bot.usingHeldItem &&
        !bot.getControlState("sneak"),
    );
    const block = bot.blockAt(point, false);
    check(block?.name === targetName && block.position.equals(point));
    if (kind === "chest" && !bot.currentWindow) assertChestClearance(bot, block);
    stateId ??= block.stateId;
    check(block.stateId === stateId);
    return block;
  };

  // Listen for a new, complete server frame. The SDK's windowOpen alone does not
  // attest to the server cursor and can be synthesized from cached window items.
  async function withContainer<T>(inspect: (window: Window) => Promise<T>): Promise<T> {
    const block = target();
    check(!bot.currentWindow && bot.inventory.selectedItem === null);
    if (!bot.canSeeBlock(block)) throw outOfSight;
    // Finish turning before accepting any new menu. The SDK activation then has
    // no pending rotation during which another window could claim this operation.
    await bounded(bot.lookAt(point.offset(0.5, 0.5, 0.5), false));
    target();
    check(!bot.currentWindow && bot.inventory.selectedItem === null);
    if (!bot.canSeeBlock(block)) throw outOfSight;
    const type = block.getProperties().type;
    check(kind !== "chest" || type === "single" || type === "left" || type === "right");
    const size = slot ? 3 : kind === "barrel" || type === "single" ? 27 : 54;
    const opened = Promise.withResolvers<Window>();
    let owned: Window | null = null;
    let activated = false;
    let receivedFrame = false;
    function onOpen(packet: { windowId: number }) {
      const window = bot.currentWindow;
      if (
        owned ||
        !window ||
        window.id !== packet.windowId ||
        window.id <= 0 ||
        window.type !== (slot ? "minecraft:furnace" : "minecraft:generic_9x" + size / 9)
      )
        return stop();
      owned = window;
    }
    function onItems(packet: WindowFrame) {
      if (
        !owned ||
        owned !== bot.currentWindow ||
        packet.windowId !== owned.id ||
        packet.carriedItem?.itemCount !== 0 ||
        !Array.isArray(packet.items) ||
        packet.items.length !== size + 36 ||
        owned.inventoryStart !== size ||
        owned.inventoryEnd !== size + 36 ||
        owned.slots.length !== size + 36 ||
        owned.selectedItem !== null
      )
        return stop();
      receivedFrame = true;
      opened.resolve(owned);
    }
    client.on("open_window", onOpen);
    client.on("window_items", onItems);
    client.on("set_cursor_item", stop);
    try {
      activated = true;
      const [window] = await bounded(Promise.all([opened.promise, bot.activateBlock(block)]));
      target();
      check(bot.currentWindow === window);
      return await inspect(window);
    } finally {
      client.removeListener("open_window", onOpen);
      client.removeListener("window_items", onItems);
      client.removeListener("set_cursor_item", stop);
      try {
        if (receivedFrame && owned && bot.currentWindow === owned) {
          assertLive();
          bot.closeWindow(owned);
          check(!bot.currentWindow);
        }
      } finally {
        if (activated && (!receivedFrame || bot.currentWindow)) ctx.retireWindowSession?.();
      }
    }
  }

  signal.addEventListener("abort", lost, { once: true });
  bot.on("end", lost);
  bot.on("respawn", lost);
  bot.on("death", lost);
  bot.on("blockUpdate", blockChanged);
  try {
    check([point.x, point.y, point.z, count].every(Number.isSafeInteger) && count > 0);
    check(!bot.currentWindow && bot.inventory.selectedItem === null);
    target();
    const before = await bounded(ctx.refreshCount());
    check(before !== null && Number.isSafeInteger(before) && before >= 0);
    if (before < count) return "insufficient";
    const stored = await withContainer(async (window) => {
      const initial = contents(ctx, window, furnaceIndex);
      check(initial.bag === before);
      if (furnaceIndex !== undefined) {
        if (initial.counts[furnaceIndex]! < 0) return "incompatible" as const;
        // With input already present, a new fuel item can disappear before the
        // verification frame. Do not guess whether combustion consumed it.
        if (slot === "fuel" && window.slots[0] !== null) return "incompatible" as const;
        const output = window.slots[2];
        if (slot === "input" && output) {
          if (!isPlainDeliveryItem(output, recipes.get(ctx.itemName)!))
            return "incompatible" as const;
          if (output.count >= output.stackSize) return "no_space" as const;
        }
      }
      if (initial.capacity < count) return "no_space" as const;
      await transfer(initial, count, async (slot, button) => {
        target();
        check(bot.currentWindow === window);
        // Mineflayer can delay a click on slots >= 36 after digging, then
        // resolve the window again. Never allow that gap after validating it.
        const { lastDigTime } = bot as Bot & { lastDigTime?: number | Date | null };
        check(slot < 36 || lastDigTime == null || Date.now() - Number(lastDigTime) >= 500);
        clicked = true;
        await bounded(bot.clickWindow(slot, button, 0));
        target();
        check(bot.currentWindow === window);
      });
      return initial.stored;
    });
    if (typeof stored !== "number") return stored;
    // SDK window_click is optimistic in Java 1.21.5. Reopen read-only to verify the
    // actual chest increase, then cross-check the player's independent Bridge count.
    await withContainer(async (window) => {
      const after = contents(ctx, window, furnaceIndex);
      check(after.stored === stored + count && after.bag === before - count);
    });
    target();
    const after = await bounded(ctx.refreshCount());
    target();
    check(!bot.currentWindow && after === before - count);
    return "deposited";
  } catch (error) {
    if (clicked) return "uncertain";
    if (error === lidBlocked) return "lid_blocked";
    if (error === outOfSight) return "out_of_sight";
    return "unavailable";
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", lost);
    bot.removeListener("end", lost);
    bot.removeListener("respawn", lost);
    bot.removeListener("death", lost);
    bot.removeListener("blockUpdate", blockChanged);
  }
}
