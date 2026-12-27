import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { OwnerDropContext } from "../../src/minecraft/ownerDrop.js";

const require = createRequire(import.meta.url);
const registry = require("prismarine-registry")("1.21.5");
const Entity = require("prismarine-entity")(registry);
const serializer = require("minecraft-protocol").createSerializer({
  state: "play",
  isServer: false,
  version: "1.21.5",
});

type Click = { slot: number; mouseButton: number; mode: number; windowId: number };

export function stack(name: string, count: number, components: object[] = []) {
  return {
    itemId: registry.itemsByName[name].id,
    itemCount: count,
    components,
    removeComponents: [],
  };
}

export function player(id: number, username: string, z: number): Bot["entity"] {
  return Object.assign(new Entity(id), {
    type: "player",
    name: "player",
    username,
    uuid: "uuid-" + id,
    position: new Vec3(0.5, 64, z),
  });
}

// The transport is offline. Use Mineflayer's actual slot decoder, predictor and wire format.
export function ownerDropFixture(itemName = "cooked_cod", count = 4) {
  const controller = new AbortController();
  const clicks: Click[] = [];
  const client = Object.assign(new EventEmitter(), {
    write(name: string, packet: Click) {
      serializer.createPacketBuffer({ name, params: packet });
      if (name === "window_click") clicks.push(packet);
    },
  });
  const owner = player(11, "Alice", -1.5);
  const self = player(10, "Lily", 0.5);
  self.pitch = -0.27;
  const bot = Object.assign(new EventEmitter(), {
    registry,
    version: "1.21.5",
    _client: client,
    supportFeature: registry.supportFeature,
    QUICK_BAR_START: 36,
    entity: self,
    players: { Alice: { username: "Alice", entity: owner, uuid: owner.uuid, gamemode: 0 } },
    entities: { [self.id]: self, [owner.id]: owner },
    blockAt: (p: Vec3) =>
      p.y < 64 ? { name: "stone", boundingBox: "block" } : { name: "air", boundingBox: "empty" },
  }) as unknown as Bot;
  require("mineflayer/lib/plugins/inventory.js")(bot, { hideErrors: true });
  bot.quickBarSlot = 0;
  const put = (slot: number, item: object) => {
    client.emit("set_slot", { windowId: 0, stateId: 5, slot, item });
  };
  put(10, stack(itemName, count));
  const ctx: OwnerDropContext = {
    bot,
    itemName,
    ownerUsername: "Alice",
    signal: controller.signal,
    assertCurrent: () => {},
    refreshCount: async () => (clicks.length ? count - 1 : count),
  };
  return { bot, client, owner, self, put, clicks, controller, ctx };
}
