import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import type { DropOutcome } from "./ownerDrop.js";

type Entity = Bot["entity"];
type Collect = { collectedEntityId: number; collectorEntityId: number; pickupItemCount: number };

/** An observation belongs to exactly one click. A pickup can precede the server
 * inventory read. The caller must validate that separate fact before crediting it. */
export function observeOwnerDrop(
  bot: Bot,
  owner: Entity,
  signal: AbortSignal,
  matches: (stack: Item) => boolean,
) {
  const client = bot._client;
  const self = bot.entity;
  const origin = self.position.clone();
  const { yaw } = self;
  const oldIds = new Set(Object.values(bot.entities).map((entity) => entity.id));
  const pending = new Set<Entity>();
  const picked = Promise.withResolvers<DropOutcome["picked"]>();
  const interrupted = Promise.withResolvers<void>();
  let stopped = false;
  let candidate: Entity | undefined;
  let collected = false;

  const stop = () => {
    stopped = true;
    interrupted.resolve();
    picked.resolve("unknown");
  };
  const unknown = () => picked.resolve("unknown");

  // Java 1.21.5 spawns a thrown stack just below the thrower's eyes, then
  // sends item metadata separately. Never adopt an old entity's itemDrop update.
  const spawn = (entity: Entity) => {
    if (entity.name !== "item" || oldIds.has(entity.id)) return;
    const offset = entity.position.minus(origin);
    if (Math.hypot(offset.x, offset.z) <= 0.75 && offset.y >= 0.5 && offset.y <= 2)
      pending.add(entity);
  };
  const onCourse = (entity: Entity, collecting = false) => {
    const { x, y, z } = entity.position.minus(origin);
    const along = -Math.sin(yaw) * x - Math.cos(yaw) * z;
    const across = Math.cos(yaw) * x - Math.sin(yaw) * z;
    return (
      along >= (collecting ? 0.3 : -0.4) &&
      along <= 5 &&
      Math.abs(across) <= 1.25 &&
      y >= -0.5 &&
      y <= 2.5
    );
  };
  const metadata = (entity: Entity) => {
    if (entity !== candidate && !pending.delete(entity)) return;
    try {
      const stack = entity.getDroppedItem();
      if (!stack || !matches(stack)) {
        if (!stack || entity === candidate) unknown();
        return;
      }
      if ((candidate && candidate !== entity) || stack.count !== 1 || !onCourse(entity))
        return unknown();
      candidate = entity;
    } catch {
      unknown();
    }
  };
  const moved = (entity: Entity) => {
    if (entity === candidate && !onCourse(entity)) unknown();
  };
  const gone = (entity: Entity) => {
    if (entity === owner || entity === self) return stop();
    if ((entity === candidate && !collected) || pending.delete(entity)) unknown();
  };
  const collect = (packet: Collect) => {
    if (!candidate || packet?.collectedEntityId !== candidate.id || collected) return;
    const collector = bot.entities[packet.collectorEntityId];
    if (
      pending.size ||
      packet.pickupItemCount !== 1 ||
      !Number.isSafeInteger(packet.collectorEntityId) ||
      bot.entities[candidate.id] !== candidate ||
      !candidate.isValid ||
      !onCourse(candidate, true) ||
      !collector?.isValid ||
      collector.type !== "player" ||
      !(collector.position.distanceTo(candidate.position) <= 2.3) ||
      (collector.id === owner.id && collector !== owner)
    )
      return unknown();
    collected = true;
    picked.resolve(collector === owner ? "owner" : collector === self ? "self" : "other");
  };

  const timeout = setTimeout(stop, 5000);
  const close = () => {
    clearTimeout(timeout);
    signal.removeEventListener("abort", stop);
    client.removeListener("collect", collect);
    bot.removeListener("entitySpawn", spawn);
    bot.removeListener("itemDrop", metadata);
    bot.removeListener("entityMoved", moved);
    bot.removeListener("entityGone", gone);
    bot.removeListener("end", stop);
    bot.removeListener("respawn", stop);
    bot.removeListener("death", stop);
  };
  try {
    signal.addEventListener("abort", stop, { once: true });
    client.on("collect", collect);
    bot.on("entitySpawn", spawn);
    bot.on("itemDrop", metadata);
    bot.on("entityMoved", moved);
    bot.on("entityGone", gone);
    bot.on("end", stop);
    bot.on("respawn", stop);
    bot.on("death", stop);
  } catch (error) {
    close();
    throw error;
  }
  return {
    close,
    interrupted: interrupted.promise,
    picked: picked.promise,
    active: () => !stopped && !signal.aborted && bot.entity === self && bot._client === client,
  };
}
