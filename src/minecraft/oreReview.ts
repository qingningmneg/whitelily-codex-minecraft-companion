import { randomUUID } from "node:crypto";
import type { Bot } from "mineflayer";
import { Vec3 as BlockPos } from "vec3";
import type { BreakPreview, BreakTarget } from "./minecraftPort.js";
import { namespaced, pack } from "./breakPreview.js";
import { isOreReviewOptions, type OreReviewOptions } from "./orePreviewTiming.js";

const CHANNEL = "whitelily:ore_review_v2";
const reasons = [
  "population",
  "unsafe",
  "busy",
  "failed",
  "lost",
  "cancelled",
  "timeout",
  "render_failed",
  "changed",
] as const;
export type ReviewFailure = (typeof reasons)[number] | "unsupported";
export interface OreReview extends BreakPreview {
  readonly deadline: number;
  readonly ended: Promise<ReviewFailure | "resumed">;
  release(): Promise<boolean>;
}
export type ReviewResult = { status: "ready"; review: OreReview } | { status: ReviewFailure };

// Server offers are single-use and bound to the authorized connection. Never interpret a lost
// open response as lack of support: the server might already be frozen at that point.
export async function beginOreReview(
  bot: Bot,
  targets: readonly BreakTarget[],
  timing: number | undefined,
  options: OreReviewOptions,
  signal: AbortSignal,
  current: () => boolean,
): Promise<ReviewResult> {
  const { _client: client, world } = bot;
  const dimension = namespaced(bot.game.dimension);
  if (
    !world ||
    !client ||
    !dimension ||
    !current() ||
    signal.aborted ||
    !isOreReviewOptions(options) ||
    !(options.focus || options.freeze)
  )
    return { status: "changed" };
  const selection = pack(dimension, targets, timing);
  if (
    !selection ||
    targets.length > 30 ||
    selection.blocks.length !== targets.length ||
    selection.blocks.some(
      (b) =>
        !/^minecraft:(?:(?:deepslate_)?(?:coal|iron|copper|lapis|gold|diamond|emerald|redstone)_ore|nether_(?:gold|quartz)_ore|ancient_debris)$/u.test(
          b.blockId,
        ),
    )
  )
    return { status: "changed" };
  const mode = options.freeze ? (options.focus ? "both" : "freeze") : "focus";
  const state = () =>
    selection.blocks.map(({ x, y, z, blockId }) => {
      const block = bot.blockAt(new BlockPos(x, y, z), false);
      if (block && namespaced(block.name) === blockId && Number.isSafeInteger(block.stateId))
        return block.stateId;
    });
  const initial = state();
  if (initial.includes(undefined)) return { status: "changed" };
  const sameWorld = () =>
    current() &&
    bot._client === client &&
    bot.world === world &&
    namespaced(bot.game.dimension) === dimension;
  const valid = () => {
    try {
      return (
        !signal.aborted && sameWorld() && state().every((id, i) => id === initial[i]) && sameWorld()
      );
    } catch {
      return false;
    }
  };
  return new Promise<ReviewResult>((resolve) => {
    const hello = randomUUID().replaceAll("-", "");
    let id = hello;
    let phase: "hello" | "opening" | "active" | "releasing" | "closed" = "hello";
    let deadline = 0;
    let timer: ReturnType<typeof setTimeout>;
    let settle!: (reason: ReviewFailure | "resumed") => void;
    const ended = new Promise<ReviewFailure | "resumed">((done) => {
      settle = done;
    });
    const send = (op: string, body?: Buffer) => {
      try {
        if (!sameWorld()) return false;
        const header = Buffer.from(id + "|" + op + (body ? "\n" : ""));
        client.write("custom_payload", {
          channel: CHANNEL,
          data: body ? Buffer.concat([header, body]) : header,
        });
        return true;
      } catch {
        return false;
      }
    };
    const close = (reason: ReviewFailure | "resumed", tellServer = false) => {
      if (phase === "closed") return;
      const opened = phase !== "hello";
      phase = "closed";
      clearTimeout(timer);
      client.removeListener("custom_payload", receive);
      client.removeListener("end", lost);
      client.removeListener("respawn", lost);
      signal.removeEventListener("abort", cancel);
      if (tellServer && opened) send("cancel");
      if (reason !== "resumed") resolve({ status: reason });
      settle(reason);
    };
    const lost = () => close("lost", true);
    const cancel = () => close("cancelled", true);
    const refresh = () => {
      if (phase !== "active") return false;
      if (performance.now() >= deadline) close("timeout", true);
      else if (!valid()) close("changed", true);
      else if (!send("renew")) lost();
      return phase === "active";
    };
    const release = async () => {
      if (phase !== "active") return false;
      if (!valid() || performance.now() >= deadline) {
        close("changed", true);
        return false;
      }
      phase = "releasing";
      clearTimeout(timer);
      timer = setTimeout(lost, Math.min(4000, deadline - performance.now()));
      if (!send("release")) lost();
      return (await ended) === "resumed" && valid() && performance.now() < deadline;
    };
    function receive(packet: { channel?: string; data?: unknown }) {
      if (
        phase === "closed" ||
        packet?.channel !== CHANNEL ||
        !Buffer.isBuffer(packet.data) ||
        packet.data.length > 80
      )
        return;
      const message = packet.data.toString("utf8");
      if (!message.startsWith(id + "|")) return;
      const op = message.slice(33);
      if (!valid()) return close("changed", true);
      if (phase === "hello" && /^offer\|[0-9a-f]{32}$/u.test(op)) {
        id = op.slice(6);
        phase = "opening";
        deadline = performance.now() + 45_000;
        clearTimeout(timer);
        timer = setTimeout(() => close("render_failed", true), 3500);
        if (!send(mode, selection!.data)) lost();
        return;
      }
      if (phase === "opening" && op === "ready") {
        clearTimeout(timer);
        phase = "active";
        timer = setTimeout(() => close("timeout", true), deadline - performance.now());
        if (!refresh()) return;
        resolve({ status: "ready", review: { deadline, ended, release, refresh, clear: cancel } });
        return;
      }
      if (phase === "releasing" && op === "resumed") return close("resumed");
      // Bridge 0.3.0 reports "changed" for a third player as well as changed blocks.
      // Refine an already revoked review only. An opening failure must never turn into a fallback.
      if (
        op === "changed" &&
        (phase === "active" || phase === "releasing") &&
        Object.keys(bot.players ?? {}).length > 2
      )
        return close("population");
      const reason = reasons.find((r) => r === op);
      if (reason) close(reason);
    }
    client.on("custom_payload", receive);
    client.on("end", lost);
    client.on("respawn", lost);
    signal.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => close("unsupported"), 1500);
    if (!valid() || !send("hello")) lost();
  });
}
