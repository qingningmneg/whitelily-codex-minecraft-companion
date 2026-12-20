import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import { createInventoryView } from "../resources/recipeQuery.js";
import type { InventoryView } from "../resources/resourceTypes.js";
import type { OperationWriterFence } from "./operationWriterFence.js";
import type { ResourceEvidenceClient, TrustedServerSnapshot } from "./resourceEvidenceClient.js";

const require = createRequire(import.meta.url);
type Stack = { name: string; count: number } | null;
export interface InventoryMirrorClient {
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener(event: string, listener: (...args: any[]) => void): unknown;
  write(name: string, packet: any): unknown;
}
type Client = InventoryMirrorClient;
export interface InventoryMirrorBot {
  _client?: Client;
  registry: Bot["registry"];
  on(event: "respawn" | "end", listener: () => void): unknown;
  removeListener(event: "respawn" | "end", listener: () => void): unknown;
}
const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

/** Raw protocol facts only. SDK clicks, updateSlot and close-window copies are never evidence.
 * A server slot/cursor refresh establishes holdings, not a crafting acknowledgement or origin.
 */
export class ServerInventoryMirror {
  private slots: (Stack | undefined)[] = Array.from({ length: 46 });
  private cursor: Stack | undefined;
  private stateId: number | undefined;
  private closed = false;
  private windowOpen = false;
  private pendingMutation = false;
  private snapshot: TrustedServerSnapshot | undefined;
  private readonly client: Client | undefined;
  private readonly originalWrite: Client["write"] | undefined;
  private readonly observedWrite: Client["write"];
  private readonly unsubscribeWrites: (() => void) | undefined;
  private readonly onClose = () => {
    try {
      this.close();
    } catch {
      /* Cleanup cannot interrupt the remaining transport end listeners. */
    }
  };
  private readonly onRespawn = () => this.resetWorld();
  private readonly onPacket = (raw: unknown, metadata: unknown) => {
    if (this.closed || record(metadata)?.state !== "play") return;
    const name = record(metadata)?.name;
    if (typeof name !== "string") return;
    try {
      this.receive(name, record(raw));
    } catch {
      this.reset();
    }
  };

  constructor(
    private readonly bot: InventoryMirrorBot,
    acceptedWrites?: Pick<OperationWriterFence, "subscribeAcceptedWrites">,
    private readonly evidence?: ResourceEvidenceClient,
  ) {
    const client = (this.client = bot._client);
    this.originalWrite = client?.write;
    const mirror = this;
    this.observedWrite = function (this: Client, name: string, packet: unknown) {
      if (!mirror.closed) {
        try {
          mirror.beforeWrite(name, record(packet));
        } catch {
          mirror.reset();
        }
      }
      return mirror.originalWrite?.call(this, name, packet);
    } as Client["write"];
    try {
      if (client && typeof client.write === "function") {
        client.on("packet", this.onPacket);
        if (acceptedWrites)
          this.unsubscribeWrites = acceptedWrites.subscribeAcceptedWrites((name, packet) => {
            if (this.closed) return;
            try {
              this.beforeWrite(name, record(packet));
            } catch {
              this.reset();
            }
          });
        else if (!evidence) client.write = this.observedWrite;
      }
      bot.on("respawn", this.onRespawn);
      bot.on("end", this.onClose);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  view(): InventoryView {
    if (this.closed) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    if (this.evidence) {
      const snapshot = this.snapshot;
      if (!snapshot || !this.evidence.ownsSnapshot(snapshot))
        throw new Error("RESOURCE_EVIDENCE_STALE");
      const facts = snapshot.inventory;
      const slots: Stack[] = Array.from({ length: 46 }, () => null);
      for (let index = 0; index < 41; index++) {
        const stack = facts.slots[index];
        if (stack)
          slots[this.playerSlot(index)] = {
            // Preserve the established SDK-facing identifier convention for vanilla items.
            name: stack.name.startsWith("minecraft:") ? stack.name.slice(10) : stack.name,
            count: stack.count,
          };
      }
      const view = createInventoryView(
        {
          type: "minecraft:inventory",
          inventoryStart: 9,
          inventoryEnd: 45,
          slots,
          selectedItem: null,
        },
        () => snapshot.observedAt,
      );
      // A nine-cell CraftingMenu is not a four-cell player grid. Its own exact
      // completeness/cursor/grid facts are checked independently of material projection.
      return {
        ...view,
        complete:
          view.complete &&
          facts.complete &&
          facts.cursor === null &&
          facts.menu !== "unsupported" &&
          facts.grid.every((stack) => stack === null),
      };
    }
    if (this.windowOpen) throw new Error("RESOURCE_QUERY_UNAVAILABLE");
    const view = createInventoryView({
      type: "minecraft:inventory",
      inventoryStart: 9,
      inventoryEnd: 45,
      // Undefined cells deliberately make the projection incomplete, not empty/known.
      slots: this.slots.map((stack) => (stack === undefined ? undefined : stack && { ...stack })),
      selectedItem: this.cursor,
    });
    // Modern inventory frames have no operation id. A delayed frame can refresh
    // received facts, but cannot prove that an outstanding local mutation settled.
    return { ...view, complete: view.complete && !this.pendingMutation };
  }
  /** The player's hotbar is slots 0..8 on the Bridge but 36..44 in the SDK. */
  matchesPlayerSlots(slots: readonly (Stack | undefined)[]): boolean {
    const snapshot = this.snapshot;
    if (this.closed || !snapshot || !this.evidence?.ownsSnapshot(snapshot)) return false;
    const facts = snapshot.inventory;
    if (
      !facts.complete ||
      facts.menu !== "inventory" ||
      facts.cursor !== null ||
      facts.grid.some(Boolean)
    )
      return false;
    for (let i = 0; i < 36; i++) {
      const trusted = facts.slots[i];
      const local = slots[this.playerSlot(i)];
      if (
        trusted === null
          ? local !== null
          : !trusted ||
            !local ||
            trusted.name.replace(/^minecraft:/u, "") !== local.name ||
            trusted.count !== local.count
      )
        return false;
    }
    return true;
  }
  installSnapshot(value: unknown): void {
    if (this.closed || this.bot._client !== this.client || !this.evidence?.ownsSnapshot(value))
      throw new Error("RESOURCE_EVIDENCE_STALE");
    this.snapshot = value;
    this.pendingMutation = !value.inventory.complete;
  }
  private decode(raw: unknown): Stack {
    // Only decoded 1.21.5 Slot structures are accepted. Never accept an SDK Item here.
    const slot = record(raw);
    if (!slot || !integer(slot.itemCount, 0, 127)) throw new Error("RESOURCE_SLOT_INVALID");
    if (slot.itemCount === 0) return null;
    if (!integer(slot.itemId, 0, 1_000_000)) throw new Error("RESOURCE_SLOT_INVALID");
    const name = this.bot.registry.items[slot.itemId]?.name;
    if (!name) throw new Error("RESOURCE_SLOT_INVALID");
    const Item = require("prismarine-item")(this.bot.registry);
    const item = Item.fromNotch(raw);
    if (!item || item.name !== name || item.count !== slot.itemCount)
      throw new Error("RESOURCE_SLOT_INVALID");
    return { name, count: item.count };
  }
  private playerSlot(index: unknown): number {
    if (!integer(index, 0, 40)) throw new Error("RESOURCE_SLOT_INVALID");
    if (index <= 8) return index + 36;
    if (index <= 35) return index;
    if (index <= 39) return 44 - index;
    return 45;
  }
  private acceptState(value: unknown): boolean {
    if (!integer(value, 0, 32767)) {
      this.reset();
      return false;
    }
    // Container versions wrap at 2^15 (AbstractContainerMenu.incrementStateId).
    // Half-range ordering rejects backwards/ambiguous versions; it is NOT a write ACK.
    if (this.stateId !== undefined && (value - this.stateId + 32768) % 32768 > 16383) {
      this.reset();
      return false;
    }
    this.stateId = value;
    return true;
  }
  private receive(name: string, packet: Record<string, unknown> | undefined): void {
    if (name === "respawn" || name === "login") {
      this.resetWorld();
      return;
    }
    if (name === "open_window" || name === "open_horse_window") {
      this.windowOpen = true;
      this.reset();
      return;
    }
    if (name === "close_window") {
      this.windowOpen = false;
      this.reset();
      return;
    }
    if (!["window_items", "set_slot", "set_player_inventory", "set_cursor_item"].includes(name))
      return;
    if (!packet) {
      this.reset();
      return;
    }
    if (name === "set_cursor_item") {
      this.cursor = this.decode(packet.contents);
      return;
    }
    if (name === "set_player_inventory") {
      this.slots[this.playerSlot(packet.slotId)] = this.decode(packet.contents);
      return;
    }
    if (name === "set_slot" && packet.windowId === -1 && packet.slot === -1) {
      this.cursor = this.decode(packet.item);
      return;
    }
    if (name === "set_slot" && packet.windowId === -2) {
      this.slots[this.playerSlot(packet.slot)] = this.decode(packet.item);
      return;
    }
    if (packet.windowId !== 0) {
      this.reset();
      return;
    }
    if (this.windowOpen || !this.acceptState(packet.stateId)) return;
    if (name === "window_items") {
      if (!Array.isArray(packet.items) || packet.items.length !== 46) {
        this.reset();
        return;
      }
      const slots = packet.items.map((slot: unknown) => this.decode(slot));
      const cursor = this.decode(packet.carriedItem);
      this.slots = slots;
      this.cursor = cursor;
    } else {
      if (!integer(packet.slot, 0, 45)) {
        this.reset();
        return;
      }
      this.slots[packet.slot] = this.decode(packet.item);
    }
  }
  private beforeWrite(name: string, packet: Record<string, unknown> | undefined): void {
    if (name === "close_window") {
      this.pendingMutation = true;
      this.windowOpen = false;
      this.reset();
      return;
    }
    if (name === "window_click") {
      this.pendingMutation = true;
      this.cursor = undefined;
      if (
        packet?.windowId !== 0 ||
        !Array.isArray(packet.changedSlots) ||
        packet.changedSlots.length > 46
      ) {
        this.reset();
        return;
      }
      if (!integer(packet.slot, -999, 45) || !integer(packet.mode, 0, 6) || packet.mode !== 0) {
        this.reset();
        return;
      }
      // Result takes also consume the grid, even when omitted from SDK changedSlots.
      if (packet.slot === 0) for (let i = 0; i <= 4; i++) this.slots[i] = undefined;
      if (packet.slot >= 0) this.slots[packet.slot] = undefined;
      for (const changed of packet.changedSlots) {
        const location = record(changed)?.location;
        if (!integer(location, 0, 45)) {
          this.reset();
          return;
        }
        this.slots[location] = undefined;
      }
      return;
    }
    if (
      [
        "block_place",
        "use_item",
        "use_entity",
        "block_dig",
        "set_creative_slot",
        "pick_item",
        "pick_item_from_block",
        "pick_item_from_entity",
        "window_button",
        "craft_recipe_request",
        "enchant_item",
        "held_item_slot",
        "name_item",
        "edit_book",
        "select_trade",
      ].includes(name)
    ) {
      // These can consume/break/swap/drop items without a window_click. Do not guess
      // from a local held-item update; require new authoritative inventory facts.
      this.pendingMutation = true;
      this.reset();
    }
  }
  private reset(): void {
    this.slots = Array.from({ length: 46 });
    this.cursor = undefined;
  }
  private resetWorld(): void {
    this.snapshot = undefined;
    this.reset();
    this.stateId = undefined;
    this.windowOpen = false;
    this.pendingMutation = false;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.snapshot = undefined;
    this.reset();
    const client = this.client;
    const errors: unknown[] = [];
    for (const cleanup of [
      () => this.unsubscribeWrites?.(),
      () => client?.removeListener("packet", this.onPacket),
      () => {
        if (client?.write === this.observedWrite && this.originalWrite)
          client.write = this.originalWrite;
      },
      () => this.bot.removeListener("respawn", this.onRespawn),
      () => this.bot.removeListener("end", this.onClose),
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
