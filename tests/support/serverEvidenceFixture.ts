import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { ScopedSdkCallbacks } from "../../src/minecraft/scopedSdkCallbacks.js";
import {
  ResourceEvidenceClient,
  type EvidenceTransport,
} from "../../src/minecraft/resourceEvidenceClient.js";
import { ResourceEvidenceCoordinator } from "../../src/minecraft/resourceEvidenceCoordinator.js";
import { ResourceEvidenceLedger } from "../../src/resources/resourceEvidenceLedger.js";
import { OperationWriterFence } from "../../src/minecraft/operationWriterFence.js";
import { ServerInventoryMirror } from "../../src/minecraft/serverInventoryMirror.js";
import type { ResourceReaderBot } from "../../src/minecraft/mineflayerResourceReader.js";
import {
  decodeEvidenceRequest,
  encodeEvidenceResponse,
  type EvidenceCraft,
  type EvidenceInventory,
  type EvidenceKind,
  type EvidenceRequest,
  type EvidenceResponse,
} from "../../src/minecraft/resourceEvidenceProtocol.js";

/** Controlled remote facts only. All trusted objects are issued by the real client. */
export function createServerEvidenceFixture(
  bot: ResourceReaderBot & { _client: EventEmitter & EvidenceTransport },
  facts: {
    inventory(): EvidenceInventory;
    craft?(): EvidenceCraft;
    begin?(): void;
  },
  attachLocal = true,
) {
  const transport = bot._client!;
  const originalWrite = transport.write;
  const requests: EvidenceRequest[] = [];
  const waiting: EvidenceResponse[] = [];
  const heldKinds = new Set<EvidenceKind>();
  const afterPublish = new Map<EvidenceKind, () => void>();
  const rejected: unknown[] = [];
  let current = true;
  let complete = true;
  let supported = true;
  let seq = 0;
  let active: string | undefined;
  const epoch = {
    session: "11111111-1111-4111-8111-111111111111",
    world: "22222222-2222-4222-8222-222222222222",
  };
  const publish = (response: EvidenceResponse) => {
    transport.emit("custom_payload", {
      channel: "whitelily:resource_evidence_v1",
      data: encodeEvidenceResponse(response),
    });
    const callback = afterPublish.get(response.kind);
    if (callback) {
      afterPublish.delete(response.kind);
      callback();
    }
  };
  transport.write = function (name: string, packet: any) {
    if (name !== "custom_payload" || packet.channel !== "whitelily:resource_evidence_v1")
      return originalWrite.call(this, name, packet);
    const request = decodeEvidenceRequest(packet.data);
    requests.push(request);
    let reason: EvidenceResponse["reason"];
    if (!supported) reason = "unsupported";
    else if (request.kind !== "hello" && JSON.stringify(request.epoch) !== JSON.stringify(epoch))
      reason = "wrong_session";
    else if (request.kind === "begin") {
      if (active) reason = "action_in_progress";
      else {
        active = request.op;
        facts.begin?.();
      }
    } else if (request.kind === "snapshot" && active) reason = "action_in_progress";
    else if (request.kind === "seal" && active !== request.op) reason = "wrong_session";
    const inventory =
      ["snapshot", "seal"].includes(request.kind) && !reason
        ? structuredClone(facts.inventory())
        : undefined;
    if (inventory) {
      inventory.complete &&= complete;
      if (!inventory.complete) reason = "inventory_incomplete";
    }
    const craft =
      request.kind === "seal" && inventory
        ? structuredClone(facts.craft?.() ?? { verified: false, takes: [] })
        : undefined;
    if ((request.kind === "seal" || request.kind === "cancel") && active === request.op)
      active = undefined;
    const response: EvidenceResponse = {
      v: 1,
      rid: request.rid,
      kind: request.kind,
      epoch,
      seq: String(++seq),
      status: reason ? "unverified" : "ready",
      ...(request.op ? { op: request.op } : {}),
      ...(reason ? { reason } : {}),
      ...(request.kind === "hello" && supported
        ? { capabilities: { inventory: true, craftPickup: true } }
        : {}),
      ...(inventory ? { inventory } : {}),
      ...(craft ? { craft } : {}),
    };
    if (heldKinds.has(request.kind)) waiting.push(response);
    else publish(response);
  };
  const remoteWrite = transport.write;
  const createLocal = () => {
    const writers = new OperationWriterFence(transport, {
      now: Date.now,
      isSessionCurrent: () => current,
      onRejectedWrite: (event) => rejected.push(event),
    });
    const client = new ResourceEvidenceClient(transport, {
      now: Date.now,
      isCurrent: () => current,
      revision: () => writers.revision(),
    });
    const coordinator = new ResourceEvidenceCoordinator({
      client,
      writers,
      ledger: new ResourceEvidenceLedger({ client, now: Date.now }),
      isSessionCurrent: () => current,
      now: Date.now,
    });
    const mirror = new ServerInventoryMirror(bot, writers, client);
    return { writers, client, coordinator, mirror };
  };
  const local = attachLocal ? createLocal() : undefined;
  const requireLocal = () => {
    if (!local) throw new Error("local evidence is owned by the actual Adapter");
    return local;
  };
  return {
    get client() {
      return requireLocal().client;
    },
    get coordinator() {
      return requireLocal().coordinator;
    },
    get mirror() {
      return requireLocal().mirror;
    },
    get writers() {
      return requireLocal().writers;
    },
    requests,
    rejected,
    respawn() {
      transport.emit("respawn", {});
    },
    afterPublish(kind: EvidenceKind, callback: () => void) {
      afterPublish.set(kind, callback);
    },
    setComplete(value: boolean) {
      complete = value;
    },
    setSupported(value: boolean) {
      supported = value;
    },
    hold(kind: EvidenceKind) {
      heldKinds.add(kind);
    },
    release(kind: EvidenceKind) {
      heldKinds.delete(kind);
      for (const response of waiting.filter((value) => value.kind === kind)) {
        waiting.splice(waiting.indexOf(response), 1);
        publish(response);
      }
    },
    close() {
      local?.coordinator.close();
      current = false;
      local?.mirror.close();
      local?.client.close();
      local?.writers.close();
      if (transport.write === remoteWrite) transport.write = originalWrite;
    },
  };
}

/** Real pinned SDK plugins; a separate remote window handles only the supported bread recipe.
 * This is a protocol/production-client composition, never a running Java server claim. */
export function createPickupBreadFixture(
  wheatCount: number,
  giftedBread = 0,
  adapterOwned = false,
) {
  const require = createRequire(import.meta.url);
  const registry = require("prismarine-registry")("1.21.5");
  const Item = require("prismarine-item")(registry);
  const windows = require("prismarine-windows")("1.21.5");
  const serializer = require("minecraft-protocol").createSerializer({
    state: "play",
    isServer: false,
    version: "1.21.5",
  });
  const serverInventory = windows.createWindow(0, "minecraft:inventory", "remote");
  serverInventory.updateSlot(9, new Item(registry.itemsByName.wheat.id, wheatCount));
  if (giftedBread > 0)
    serverInventory.updateSlot(10, new Item(registry.itemsByName.bread.id, giftedBread));
  let serverWindow: ReturnType<typeof windows.createWindow> | undefined;
  let stateId = 0;
  let recording = false;
  let takes: EvidenceCraft["takes"] = [];
  let cursorSource: { takeId: string; remaining: number } | undefined;
  const physical: { name: string; packet: any }[] = [];
  const emit = (name: string, packet: any) => transport.emit(name, packet);
  const syncInventory = () => {
    if (!serverWindow) return;
    for (let slot = 10; slot <= 45; slot++) {
      const item = serverWindow.slots[slot];
      serverInventory.updateSlot(slot - 1, item ? new Item(item.type, item.count) : null);
    }
  };
  const transport = Object.assign(new EventEmitter(), {
    write(name: string, packet: any) {
      // The real SDK's physical packets must pass the actual 1.21.5 serializer.
      if (name !== "custom_payload") serializer.createPacketBuffer({ name, params: packet });
      physical.push({ name, packet });
      if (name === "block_place") {
        serverWindow = windows.createWindow(1, "minecraft:crafting", "remote");
        for (let slot = 10; slot <= 45; slot++) {
          const item = serverInventory.slots[slot - 1];
          serverWindow.updateSlot(slot, item ? new Item(item.type, item.count) : null);
        }
        const items = serverWindow.slots.map((item: any) => Item.toNotch(item));
        queueMicrotask(() => {
          emit("open_window", { windowId: 1, inventoryType: 12, windowTitle: "remote" });
          emit("window_items", {
            windowId: 1,
            stateId: ++stateId,
            items,
            carriedItem: Item.toNotch(null),
          });
        });
      } else if (name === "window_click") {
        if (!serverWindow || packet.windowId !== 1 || packet.mode !== 0)
          throw new Error("unsupported controlled server click");
        const window = serverWindow;
        const before = window.selectedItem?.count ?? 0;
        const destinationBefore = window.slots[packet.slot]?.count ?? 0;
        if (packet.slot === 0) {
          if (
            window.selectedItem ||
            ![1, 2, 3].every(
              (slot) => window.slots[slot]?.name === "wheat" && window.slots[slot].count === 1,
            ) ||
            ![4, 5, 6, 7, 8, 9].every((slot) => window.slots[slot] === null)
          )
            throw new Error(
              `no actual remote bread recipe: ${JSON.stringify({
                cursor: window.selectedItem && [
                  window.selectedItem.name,
                  window.selectedItem.count,
                ],
                grid: window.slots.slice(1, 10).map((item: any) => item && [item.name, item.count]),
              })}`,
            );
          window.updateSlot(0, new Item(registry.itemsByName.bread.id, 1));
        }
        // Remote computation ignores client's changedSlots/cursorItem predictions.
        window.acceptClick({
          slot: packet.slot,
          mouseButton: packet.mouseButton,
          mode: packet.mode,
          item: window.slots[packet.slot],
        });
        if (packet.slot === 0) {
          for (const slot of [1, 2, 3]) window.updateSlot(slot, null);
          if (recording && window.selectedItem?.name === "bread") {
            const takeId = String(takes.length + 1);
            takes.push({ takeId, itemName: "minecraft:bread", usableCount: 0 });
            cursorSource = { takeId, remaining: window.selectedItem.count };
          }
        } else if (packet.slot >= 10 && packet.slot <= 45 && cursorSource) {
          const inserted = (window.slots[packet.slot]?.count ?? 0) - destinationBefore;
          const removed = before - (window.selectedItem?.count ?? 0);
          if (window.slots[packet.slot]?.name === "bread" && inserted > 0 && inserted === removed) {
            const transferred = Math.min(inserted, cursorSource.remaining);
            takes.find((take) => take.takeId === cursorSource!.takeId)!.usableCount += transferred;
            cursorSource.remaining -= transferred;
          }
          if (!window.selectedItem || cursorSource.remaining === 0) cursorSource = undefined;
        }
        syncInventory();
        if (packet.slot >= 1 && packet.slot <= 9) {
          const ready = [1, 2, 3].every((slot) => window.slots[slot]?.name === "wheat");
          const output = ready ? new Item(registry.itemsByName.bread.id, 1) : null;
          window.updateSlot(0, output);
          queueMicrotask(() =>
            emit("set_slot", {
              windowId: 1,
              stateId: ++stateId,
              slot: 0,
              item: Item.toNotch(output),
            }),
          );
        }
      } else if (name === "close_window") {
        syncInventory();
        serverWindow = undefined;
      }
    },
  });
  const bot = Object.assign(new EventEmitter(), {
    registry,
    version: "1.21.5",
    _client: transport,
    supportFeature: registry.supportFeature,
    game: { gameMode: "survival" },
    world: new EventEmitter(),
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: () => null,
    lookAt: async () => {},
    swingArm: () => {},
  }) as unknown as Bot;
  const callbacks = adapterOwned ? undefined : new ScopedSdkCallbacks();
  callbacks?.track(bot);
  callbacks?.track(transport);
  callbacks?.track(bot.world);
  require("mineflayer/lib/plugins/inventory.js")(bot, { hideErrors: true });
  require("mineflayer/lib/plugins/simple_inventory.js")(bot);
  require("mineflayer/lib/plugins/craft.js")(bot);
  emit("window_items", {
    windowId: 0,
    stateId: ++stateId,
    items: serverInventory.slots.map((item: any) => Item.toNotch(item)),
    carriedItem: Item.toNotch(null),
  });
  const evidence = createServerEvidenceFixture(
    bot,
    {
      begin: () => {
        recording = true;
        takes = [];
        cursorSource = undefined;
      },
      craft: () => {
        recording = false;
        return { verified: true, takes: takes.filter((take) => take.usableCount > 0) };
      },
      inventory: () => ({
        slots: Array.from({ length: 41 }, (_, internal) => {
          const slot =
            internal < 9
              ? internal + 36
              : internal < 36
                ? internal
                : internal < 40
                  ? 44 - internal
                  : 45;
          const item = serverInventory.slots[slot];
          return item ? { name: `minecraft:${item.name}`, count: item.count } : null;
        }),
        menu: serverWindow ? "crafting" : "inventory",
        grid: serverWindow
          ? serverWindow.slots
              .slice(1, 10)
              .map((item: any) =>
                item ? { name: `minecraft:${item.name}`, count: item.count } : null,
              )
          : [null, null, null, null],
        cursor: serverWindow?.selectedItem
          ? {
              name: `minecraft:${serverWindow.selectedItem.name}`,
              count: serverWindow.selectedItem.count,
            }
          : null,
        complete:
          !serverWindow?.selectedItem &&
          (!serverWindow || serverWindow.slots.slice(1, 10).every((item: any) => item === null)),
      }),
    },
    !adapterOwned,
  );
  return {
    bot,
    evidence,
    setWheatCount: (count: number) => {
      serverInventory.updateSlot(
        9,
        count > 0 ? new Item(registry.itemsByName.wheat.id, count) : null,
      );
      emit("window_items", {
        windowId: 0,
        stateId: ++stateId,
        items: serverInventory.slots.map((item: any) => Item.toNotch(item)),
        carriedItem: Item.toNotch(null),
      });
    },
    held: (name: string) =>
      serverInventory
        .items()
        .filter((item: any) => item.name === name)
        .reduce((total: number, item: any) => total + item.count, 0),
    clicks: () =>
      physical.filter((entry) => entry.name === "window_click").map((entry) => entry.packet),
    craft: async (count: number) => {
      const table = { position: new Vec3(1, 64, 0) } as NonNullable<ReturnType<Bot["blockAt"]>>;
      const recipe = bot.recipesAll(registry.itemsByName.bread.id, null, table)[0]!;
      await bot.craft(recipe, count, table);
    },
    close: () => {
      callbacks?.close();
      evidence.close();
    },
  };
}
