import { isDeepStrictEqual } from "node:util";
import type { Bot } from "mineflayer";
import type {} from "mineflayer-pathfinder";
import type { Item } from "prismarine-item";
import { observeOwnerDrop } from "./deliveryReceipt.js";
import { isPlainStack } from "./plainStack.js";

export interface OwnerDropContext {
  bot: Bot;
  itemName: string;
  ownerUsername: string;
  signal: AbortSignal;
  assertCurrent: () => void;
  refreshCount: () => Promise<number | null>;
}

export interface DropOutcome {
  /** Once the SDK is called a transport error can no longer exclude a write. */
  sent: boolean;
  removed: 0 | 1 | null;
  picked: "owner" | "other" | "self" | "unknown";
}

// prismarine-item 1.21.5 synthesizes this legacy tag even for a pristine tool
// decoded from an empty component patch. No other NBT or damage is allowed.
const pristineToolTag = {
  type: "compound",
  name: "",
  value: { Damage: { type: "int", value: 0 } },
};

export function isPlainDeliveryItem(item: Item | null | undefined, itemName: string): item is Item {
  if (!item || item.name !== itemName || !(item.count <= item.stackSize)) return false;
  if (!item.maxDurability) return isPlainStack(item);
  if (item.count !== 1 || item.durabilityUsed !== 0 || item.customName != null) return false;
  if (item.nbt === null) return isPlainStack(item);
  return isDeepStrictEqual(item.nbt, pristineToolTag) && isPlainStack({ ...item, nbt: null });
}

export function isDeliverableStack(
  item: Item | null | undefined,
  itemName: string,
  slot: number,
  quickBarSlot: number,
): item is Item {
  if (
    !Number.isInteger(slot) ||
    slot < 9 ||
    slot > 44 ||
    !isPlainDeliveryItem(item, itemName) ||
    item.slot !== slot
  )
    return false;
  return (
    !item.maxDurability ||
    (Number.isInteger(quickBarSlot) &&
      quickBarSlot >= 0 &&
      quickBarSlot <= 8 &&
      slot !== 36 + quickBarSlot)
  );
}

function selectStack(bot: Bot, itemName: string) {
  const inventory = bot.inventory;
  if (
    bot.currentWindow ||
    bot.usingHeldItem ||
    inventory.id !== 0 ||
    inventory.type !== "minecraft:inventory" ||
    inventory.selectedItem !== null
  )
    return;
  let first: Item | undefined;
  let total = 0;
  for (let slot = 9; slot <= 44; slot++) {
    const item = inventory.slots[slot];
    if (!isDeliverableStack(item, itemName, slot, bot.quickBarSlot)) continue;
    if (bot.registry.items[item.type]?.name !== itemName) return;
    first ??= item;
    total += item.count;
  }
  if (!first) return;
  // Mineflayer 4.37.1 otherwise waits before a hotbar click, leaving a window for a slot change.
  const { lastDigTime } = bot as Bot & { lastDigTime?: number | Date | null };
  if (first.slot >= 36 && lastDigTime != null && Date.now() - Number(lastDigTime) < 500) return;
  return { first, slot: first.slot, count: first.count, total };
}

const air = new Set(["air", "cave_air", "void_air"]);
const unsafeFloor = new Set([
  "fire",
  "soul_fire",
  "campfire",
  "soul_campfire",
  "water",
  "lava",
  "bubble_column",
  "cactus",
  "magma_block",
  "powder_snow",
  "sweet_berry_bush",
  "pointed_dripstone",
  "wither_rose",
  "hopper",
  "packed_ice",
  "blue_ice",
  "frosted_ice",
  "slime_block",
]);

// At 40 ticks, 69° puts the item in reach beyond the thrower's own pickup
// box even when standing diagonally on regular ice (Java 1.21.5).
const icePitch = (-69 * Math.PI) / 180;
const lookStep = (0.15 * Math.PI) / 180;
const maxThrowPitch = (10 * Math.PI) / 180;
function clearPath(bot: Bot, owner: Bot["entity"]): false | "dry" | "ice" {
  const { position: origin, yaw, pitch } = bot.entity;
  const offset = owner.position.minus(origin);
  const distance = Math.hypot(offset.x, offset.z);
  const forward = -Math.sin(yaw) * offset.x - Math.cos(yaw) * offset.z;
  if (!(
    distance >= 0.8 &&
    distance <= 3.2 &&
    Math.abs(offset.y) < 0.5 &&
    forward >= distance * Math.cos(Math.PI / 36) &&
    (pitch >= (-50 * Math.PI) / 180 || Math.abs(pitch - icePitch) < 0.01) &&
    pitch <= maxThrowPitch
  ))
    return false;
  for (const entity of Object.values(bot.entities)) {
    if (entity === owner || entity === bot.entity || entity.type !== "player") continue;
    if (
      entity.position.distanceTo(origin) < 3.5 ||
      entity.position.distanceTo(owner.position) < 3.5
    )
      return false;
  }
  // Include one block of overshoot along the actual throw direction.
  let ice = false;
  let dry = false;
  const steps = Math.ceil(distance * 5);
  for (let i = 0; i <= steps + 5; i++) {
    const extra = (i - steps) / 5;
    const feet =
      i <= steps
        ? origin.plus(offset.scaled(i / steps)).floored()
        : owner.position.offset(-Math.sin(yaw) * extra, 0, -Math.cos(yaw) * extra).floored();
    const reach = i <= steps ? (distance * i) / steps : distance + extra;
    const projected = origin.offset(-Math.sin(yaw) * reach, 0, -Math.cos(yaw) * reach).floored();
    for (const cell of [feet, projected]) {
      const support = bot.blockAt(cell.offset(0, -1, 0), false);
      if (
        !support ||
        support.boundingBox !== "block" ||
        support.isWaterlogged ||
        unsafeFloor.has(support.name) ||
        !air.has(bot.blockAt(cell, false)?.name ?? "") ||
        !air.has(bot.blockAt(cell.offset(0, 1, 0), false)?.name ?? "")
      )
        return false;
      if (support.name === "ice") ice = true;
      else dry = true;
    }
  }
  if (!ice) return pitch >= (-50 * Math.PI) / 180 ? "dry" : false;
  if (dry || distance < 1.25 || distance > 3.2 || !bot.entity.onGround || !owner.onGround)
    return false;
  return "ice";
}

function currentOwner(bot: Bot, username: string) {
  const player = bot.players[username];
  const owner = player?.entity;
  if (
    !owner ||
    owner === bot.entity ||
    !owner.isValid ||
    owner.type !== "player" ||
    player.gamemode === 3 ||
    player.username !== username ||
    owner.username !== username ||
    !owner.uuid ||
    owner.uuid !== player.uuid ||
    bot.entities[owner.id] !== owner
  )
    return;
  return owner;
}

function eyeHeight(player: Bot["entity"]) {
  const height = "eyeHeight" in player ? player.eyeHeight : undefined;
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : 1.62;
}

/** The steep aim belongs only to this throw. Never schedule a later reset:
 * another action (including the next item) may own the view by then. */
function iceAim(ctx: OwnerDropContext, owner: Bot["entity"]) {
  const { bot, signal } = ctx;
  const { entity: self, _client: client } = bot;
  const yaw = self.yaw;
  const ownerId = owner.uuid;
  let aimedPitch: number | undefined;
  let ended = false;
  const revoke = () => {
    ended = true;
  };
  const gone = (entity: Bot["entity"]) => {
    if (entity === self || entity === owner) revoke();
  };
  bot.on("end", revoke);
  bot.on("death", revoke);
  bot.on("respawn", revoke);
  bot.on("entityGone", gone);
  return {
    down() {
      // Mineflayer 4.37.1 applies forced looks synchronously in 0.15 degree
      // increments. Remember the resulting pitch, not the requested float.
      const pending = bot.look(yaw, icePitch, true);
      if (Math.abs(self.pitch - icePitch) <= lookStep / 2 + 1e-9) aimedPitch = self.pitch;
      return pending;
    },
    release() {
      bot.removeListener("end", revoke);
      bot.removeListener("death", revoke);
      bot.removeListener("respawn", revoke);
      bot.removeListener("entityGone", gone);
      if (ended || signal.aborted || aimedPitch === undefined) return;
      ctx.assertCurrent();
      if (
        bot._client !== client ||
        client.ended ||
        bot.entity !== self ||
        !self.isValid ||
        currentOwner(bot, ctx.ownerUsername) !== owner ||
        owner.uuid !== ownerId ||
        bot.currentWindow ||
        bot.usingHeldItem ||
        bot.targetDigBlock ||
        bot.pathfinder?.isMoving() ||
        self.yaw !== yaw ||
        self.pitch !== aimedPitch
      )
        return;
      const delta = owner.position.minus(self.position);
      const distance = Math.hypot(delta.x, delta.z);
      const nearby = distance >= 0.8 && distance <= 3.2 && Math.abs(delta.y) < 0.5;
      const pitch = nearby ? Math.atan2(delta.y + eyeHeight(owner) - eyeHeight(self), distance) : 0;
      // Stay within the next throw's pitch range even after rounding.
      const natural = Math.min(maxThrowPitch - lookStep, Math.max((-25 * Math.PI) / 180, pitch));
      // A failed look must never change or delay an inventory receipt.
      void bot.look(nearby ? Math.atan2(-delta.x, -delta.z) : yaw, natural, true).catch(() => {});
    },
  };
}

export async function dropOneForOwner(ctx: OwnerDropContext): Promise<DropOutcome> {
  const { bot, itemName, ownerUsername, signal } = ctx;
  const result: DropOutcome = { sent: false, removed: 0, picked: "unknown" };
  let observation: ReturnType<typeof observeOwnerDrop> | undefined;
  let aim: ReturnType<typeof iceAim> | undefined;
  try {
    ctx.assertCurrent();
    const owner = currentOwner(bot, ownerUsername);
    const initial = selectStack(bot, itemName);
    if (signal.aborted || !owner || !initial) return result;
    const before = await ctx.refreshCount();
    ctx.assertCurrent();
    const lane = currentOwner(bot, ownerUsername) === owner && clearPath(bot, owner);
    if (!lane || signal.aborted) return result;
    if (lane === "ice") {
      // Java delays player pickup for 40 ticks. The usual shallow throw
      // slides past the owner on ice. Recheck the lane after aiming down.
      aim = iceAim(ctx, owner);
      await aim.down();
      ctx.assertCurrent();
      if (signal.aborted) return result;
      await bot.waitForTicks(3);
      ctx.assertCurrent();
      if (
        signal.aborted ||
        Math.abs(bot.entity.pitch - icePitch) > 0.01 ||
        Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z) > 0.04
      )
        return result;
    }
    const selected = selectStack(bot, itemName);
    if (
      !selected ||
      selected.first !== initial.first ||
      selected.slot !== initial.slot ||
      selected.count !== initial.count ||
      before !== initial.total ||
      before !== selected.total ||
      currentOwner(bot, ownerUsername) !== owner ||
      clearPath(bot, owner) !== lane
    )
      return result;
    observation = observeOwnerDrop(bot, owner, signal, (item) =>
      isPlainDeliveryItem(item, itemName),
    );
    ctx.assertCurrent();
    if (!observation.active()) return result;
    result.sent = true;
    result.removed = null;
    await Promise.race([bot.clickWindow(selected.slot, 0, 4), observation.interrupted]);
    ctx.assertCurrent();
    if (!observation.active()) return result;
    const after = await Promise.race([ctx.refreshCount(), observation.interrupted]);
    ctx.assertCurrent();
    if (!observation.active() || after !== before - 1) return result;
    result.removed = 1;
    const pickup = await observation.picked;
    ctx.assertCurrent();
    if (observation.active() && currentOwner(bot, ownerUsername) === owner) result.picked = pickup;
  } catch {
    // Never replay an attempted write, including a thrown SDK or transport call.
  } finally {
    observation?.close();
    try {
      aim?.release();
    } catch {
      // The task may have been revoked during the throw or receipt.
    }
  }
  return result;
}
