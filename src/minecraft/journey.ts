import { randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";

const channel = "whitelily:journey_v1";
const failures = [
  "lost",
  "unsafe",
  "busy",
  "unsupported",
  "cancelled",
  "timeout",
  "missing",
] as const;
type Failure = (typeof failures)[number];
export type VillageResult = { status: "village"; x: number; z: number } | { status: Failure };
export interface JourneySession {
  readonly signal: AbortSignal;
  pause(): Promise<boolean>;
  /** Halt steering for a close encounter. Unsupported bridges must fail closed. */
  guard?(): Promise<boolean>;
  resume(): Promise<boolean>;
  release(): void;
}
export type JourneyResult = { status: "ready"; session: JourneySession } | { status: Failure };

export function connectJourney(bot: Bot, signal: AbortSignal, current: () => boolean) {
  return request(bot, signal, current, "hello") as Promise<JourneyResult>;
}
export function locateVillage(bot: Bot, signal: AbortSignal, current: () => boolean) {
  return request(bot, signal, current, "locate") as Promise<VillageResult>;
}
function request(bot: Bot, signal: AbortSignal, current: () => boolean, op: "hello" | "locate") {
  const { _client: client, world } = bot;
  const dimension = bot.game.dimension;
  return new Promise<JourneyResult | VillageResult>((resolve) => {
    let id = randomUUID().replaceAll("-", "");
    let opened = false,
      active = false,
      closed = false,
      paused = false;
    let pending: ((ack: boolean) => void) | undefined;
    let watchdog: ReturnType<typeof setTimeout>;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const controller = new AbortController();
    const valid = () =>
      current() &&
      client === bot._client &&
      bot.world === world &&
      bot.game.dimension === dimension;
    const send = (verb: string) => {
      try {
        if (!valid()) return false;
        client.write("custom_payload", { channel, data: Buffer.from(id + "|" + verb) });
        return true;
      } catch {
        return false;
      }
    };
    function finish(status: Failure, notify = true) {
      if (closed) return;
      closed = true;
      clearTimeout(watchdog);
      clearInterval(heartbeat);
      signal.removeEventListener("abort", cancel);
      client.removeListener("custom_payload", receive);
      client.removeListener("end", lost);
      client.removeListener("respawn", lost);
      if (opened && notify) send("cancel");
      controller.abort(status);
      pending?.(false);
      resolve({ status });
    }
    const cancel = () => finish("cancelled");
    const lost = () => finish("lost");
    function timeout(ms: number, reason: Failure = "timeout") {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => finish(reason), ms);
    }
    function transition(toPaused: boolean, protecting = false) {
      return new Promise<boolean>((done) => {
        if (closed || !active || pending || paused === toPaused) return done(false);
        pending = done;
        timeout(2500);
        if (!send(protecting ? "guard" : toPaused ? "pause" : "resume")) lost();
      });
    }
    function receive(packet: { channel?: string; data?: unknown }) {
      if (
        closed ||
        packet?.channel !== channel ||
        !Buffer.isBuffer(packet.data) ||
        packet.data.length > 88
      )
        return;
      const raw = packet.data.toString("utf8");
      if (!raw.startsWith(id + "|")) return;
      if (!valid()) return lost();
      const reply = raw.slice(33);
      const reason = failures.find((r) => r === reply);
      if (reason) return finish(reason, false);
      if (op === "locate") {
        const match = /^village\|(-?\d{1,8})\|(-?\d{1,8})$/u.exec(reply);
        if (!match) return;
        const x = Number(match[1]),
          z = Number(match[2]);
        if (Math.max(Math.abs(x), Math.abs(z)) >= 30_000_000) return;
        resolve({ status: "village", x, z });
        return finish("cancelled", false);
      }
      if (!opened && /^offer\|[a-f0-9]{32}$/u.test(reply)) {
        opened = true;
        id = reply.slice(6);
        timeout(3000);
        if (!send("start")) lost();
      } else if (opened && !active && reply === "ready") {
        active = true;
        timeout(4700);
        heartbeat = setInterval(() => {
          if (!send("renew")) lost();
        }, 2000);
        resolve({
          status: "ready",
          session: {
            signal: controller.signal,
            release: cancel,
            pause: () => transition(true),
            guard: () => transition(true, true),
            resume: () => transition(false),
          },
        });
      } else if (active && pending && reply === (paused ? "resumed" : "paused")) {
        paused = !paused;
        timeout(4700);
        pending(true);
        pending = undefined;
      } else if (active && !pending && reply === "alive") timeout(4700);
    }
    client.on("custom_payload", receive);
    client.on("end", lost);
    client.on("respawn", lost);
    signal.addEventListener("abort", cancel, { once: true });
    timeout(op === "locate" ? 10000 : 2000, "unsupported");
    if (signal.aborted || !send(op)) lost();
  });
}
