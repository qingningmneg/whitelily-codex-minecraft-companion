import type { EventEmitter } from "node:events";
import { captureWriterCallback } from "./operationWriterFence.js";

type Callback = (...args: any[]) => any;
const registrationMethods = [
  "on",
  "addListener",
  "once",
  "prependListener",
  "prependOnceListener",
] as const;
interface EmitterOwner {
  emitter: EventEmitter;
  descriptors: Map<string, PropertyDescriptor | undefined>;
  wrappers: Map<string, Callback>;
}

export class ScopedSdkCallbacks {
  private readonly owners = new WeakMap<EventEmitter, EmitterOwner>();
  private readonly ownerReferences = new Set<WeakRef<EmitterOwner>>();
  private readonly collectedOwners = new FinalizationRegistry<WeakRef<EmitterOwner>>(
    (reference) => {
      this.ownerReferences.delete(reference);
    },
  );
  private readonly propertyRestorers: (() => void)[] = [];
  private readonly listenerRemovers: (() => void)[] = [];
  private readonly callbackSources = new WeakMap<Callback, Callback>();
  private registration: { callback: Callback; bound: Callback } | undefined;
  private removal: { callback: Callback; removed: Callback } | undefined;
  private closed = false;

  track(value: unknown): void {
    // Mineflayer's older emitter declarations differ from current Node types;
    // validate the actual per-instance surface instead of trusting an SDK cast.
    const emitter = value as EventEmitter | null;
    if (
      !emitter ||
      [...registrationMethods, "removeListener", "rawListeners", "eventNames"].some(
        (name) => typeof (emitter as unknown as Record<string, unknown>)[name] !== "function",
      )
    )
      throw new Error("RESOURCE_CALLBACK_EMITTER_UNSUPPORTED");
    if (this.closed || this.owners.has(emitter)) return;
    const previousReferences = new Set(this.ownerReferences);
    const previousProperties = this.propertyRestorers.length;
    const previousListeners = this.listenerRemovers.length;
    const owner: EmitterOwner = { emitter, descriptors: new Map(), wrappers: new Map() };
    const add = emitter.addListener;
    const on = emitter.on;
    const prepend = emitter.prependListener;
    const remove = emitter.removeListener;
    const scope = this;
    const removeOwned = (event: string | symbol, callback: Callback): EventEmitter => {
      const callbacks = emitter.rawListeners(event);
      // Native removeListener emits the original callback for one entry, but the
      // passed raw wrapper for an array. Preserve exact proxy identity in both cases.
      const matchingSource =
        scope.removal && (scope.removal.callback === callback || scope.removal.removed === callback)
          ? scope.removal.removed
          : undefined;
      const target = [...callbacks]
        .reverse()
        .find((raw) =>
          matchingSource
            ? scope.callbackSources.get(raw) === matchingSource
            : raw === callback || (raw as Callback & { listener?: Callback }).listener === callback,
        );
      if (!target) return emitter;
      const previous = scope.removal;
      scope.removal = {
        callback: (target as Callback & { listener?: Callback }).listener ?? callback,
        removed: target,
      };
      try {
        remove.call(emitter, event, target);
      } finally {
        scope.removal = previous;
      }
      return emitter;
    };
    const wrap = (
      event: string | symbol,
      callback: Callback,
      once: boolean,
      unowned: boolean,
    ): Callback => {
      const bound =
        !unowned && this.registration?.callback === callback
          ? this.registration.bound
          : captureWriterCallback(callback, unowned);
      let fired = false;
      function wrapped(this: unknown, ...args: any[]) {
        if (once) {
          if (fired) return;
          fired = true;
          removeOwned(event, wrapped);
        }
        return Reflect.apply(bound, this, args);
      }
      // Node's native removeListener/listeners understand this identity mapping.
      Object.defineProperty(wrapped, "listener", { value: callback, configurable: true });
      this.callbackSources.set(wrapped, bound);
      return wrapped;
    };
    this.owners.set(emitter, owner);
    const reference = new WeakRef(owner);
    this.ownerReferences.add(reference);
    // The held value and unregister token are weak references, never the emitter
    // or its owner. Old reachable emitters retain their wrappers/authority.
    this.collectedOwners.register(emitter, reference, reference);
    try {
      // Registration-time ownership is unknown for listeners installed before us.
      for (const event of emitter.eventNames()) {
        for (const raw of emitter.rawListeners(event)) {
          remove.call(emitter, event, raw);
          const original = (raw as Callback & { listener?: Callback }).listener;
          add.call(emitter, event, wrap(event, original ?? raw, !!original, true));
        }
      }
      for (const method of registrationMethods) {
        owner.descriptors.set(method, Object.getOwnPropertyDescriptor(emitter, method));
        const register = method === "on" ? on : method.startsWith("prepend") ? prepend : add;
        const once = method === "once" || method === "prependOnceListener";
        const replacement = function (
          this: EventEmitter,
          event: string | symbol,
          callback: Callback,
        ) {
          if (typeof callback !== "function") throw new TypeError("listener must be a function");
          if (this !== emitter) throw new Error("RESOURCE_CALLBACK_OWNER_MISMATCH");
          const wrapped = wrap(event, callback, once, false);
          const previous = scope.registration;
          // Proxied newListener registration must share the original once/removal
          // gate, not merely its authority. Otherwise world.on revives bot.once.
          scope.registration = { callback, bound: wrapped };
          try {
            register.call(emitter, event, wrapped);
          } finally {
            scope.registration = previous;
          }
          return emitter;
        };
        owner.wrappers.set(method, replacement);
        Object.defineProperty(emitter, method, {
          configurable: true,
          writable: true,
          value: replacement,
        });
      }
      for (const method of ["off", "removeListener"] as const) {
        owner.descriptors.set(method, Object.getOwnPropertyDescriptor(emitter, method));
        const replacement = function (
          this: EventEmitter,
          event: string | symbol,
          callback: Callback,
        ) {
          if (this !== emitter) throw new Error("RESOURCE_CALLBACK_OWNER_MISMATCH");
          if (typeof callback !== "function") throw new TypeError("listener must be a function");
          return removeOwned(event, callback);
        };
        owner.wrappers.set(method, replacement);
        Object.defineProperty(emitter, method, {
          configurable: true,
          writable: true,
          value: replacement,
        });
      }
      const bot = emitter as EventEmitter & Record<string, any>;
      if (bot._client) {
        const client: EventEmitter = bot._client;
        this.track(client);
        for (const property of ["inventory", "world", "currentWindow"])
          this.watchChild(bot, property);
        // A server-selected slot is a read-only fact. Sync it BEFORE the SDK's
        // setQuickBarSlot listener, suppressing its redundant physical echo.
        const selected = (packet: { slot?: unknown }) => {
          if (
            !packet ||
            !Number.isInteger(packet.slot) ||
            (packet.slot as number) < 0 ||
            (packet.slot as number) > 8
          )
            return;
          if (bot.quickBarSlot === packet.slot) return;
          bot.quickBarSlot = packet.slot;
          bot.updateHeldItem?.();
        };
        client.prependListener("held_item_slot", selected);
        this.listenerRemovers.push(() => client.removeListener("held_item_slot", selected));
      }
    } catch (error) {
      for (const remove of this.listenerRemovers.splice(previousListeners)) remove();
      for (const restore of this.propertyRestorers.splice(previousProperties).reverse()) restore();
      for (const reference of this.ownerReferences) {
        if (previousReferences.has(reference)) continue;
        const added = reference.deref();
        if (added) {
          this.restore(added);
          this.owners.delete(added.emitter);
        }
        this.collectedOwners.unregister(reference);
        this.ownerReferences.delete(reference);
      }
      throw error;
    }
  }
  bind<F extends Callback>(callback: F): F {
    return captureWriterCallback(callback);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const remove of this.listenerRemovers.splice(0)) remove();
    for (const restore of this.propertyRestorers.splice(0).reverse()) restore();
    for (const reference of this.ownerReferences) {
      const owner = reference.deref();
      if (owner) {
        this.restore(owner);
        this.owners.delete(owner.emitter);
      }
      this.collectedOwners.unregister(reference);
    }
    this.ownerReferences.clear();
  }
  private watchChild(bot: EventEmitter & Record<string, any>, property: string): void {
    const original = Object.getOwnPropertyDescriptor(bot, property);
    if (original && (!original.configurable || !original.writable || original.get || original.set))
      throw new Error("RESOURCE_CALLBACK_PROPERTY_UNSUPPORTED");
    let value = bot[property];
    const originalAttributes = original
      ? {
          configurable: original.configurable === true,
          enumerable: original.enumerable === true,
          writable: original.writable === true,
        }
      : undefined;
    let assigned = false;
    const trackValue = (child: unknown) => {
      if (child && typeof (child as EventEmitter).rawListeners === "function")
        this.track(child as EventEmitter);
    };
    trackValue(value);
    const get = () => value;
    const set = (next: unknown) => {
      trackValue(next);
      value = next;
      assigned = true;
    };
    Object.defineProperty(bot, property, {
      configurable: true,
      enumerable: original?.enumerable ?? true,
      get,
      set,
    });
    this.propertyRestorers.push(() => {
      const current = Object.getOwnPropertyDescriptor(bot, property);
      if (current?.get !== get || current.set !== set) return;
      if (!originalAttributes && !assigned) {
        Reflect.deleteProperty(bot, property);
        return;
      }
      Object.defineProperty(bot, property, {
        ...(originalAttributes ?? { configurable: true, enumerable: true, writable: true }),
        value,
      });
    });
  }
  private restore(owner: EmitterOwner): void {
    for (const [method, wrapper] of owner.wrappers) {
      if ((owner.emitter as unknown as Record<string, unknown>)[method] !== wrapper) continue;
      const descriptor = owner.descriptors.get(method);
      if (descriptor) Object.defineProperty(owner.emitter, method, descriptor);
      else Reflect.deleteProperty(owner.emitter, method);
    }
    // Registered callbacks retain captured ownership even after observation ends.
    // Removing or unbinding them here would change SDK behavior or lend later authority.
  }
}
