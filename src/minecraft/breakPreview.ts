import type { Bot } from "mineflayer";
import { Vec3 as BlockPos } from "vec3";
import type { BreakPreview, BreakTarget } from "./minecraftPort.js";
import { isOreRevealTenths } from "./orePreviewTiming.js";

const channel = "whitelily:break_preview_v1";
const ignored = new Set(["minecraft:air", "minecraft:void_air", "minecraft:cave_air"]);
export function namespaced(name: unknown) {
  if (typeof name !== "string" || !name) return;
  const id = name.includes(":") ? name : "minecraft:" + name;
  if (id.length <= 128 && /^[a-z0-9_.-]+:[a-z0-9_./-]+$/u.test(id)) return id;
}

export function pack(dimension: string, targets: readonly BreakTarget[], oreRevealTenths?: number) {
  if (!targets.length || targets.length > 32) return;
  const seen = new Map<string, string>();
  const blocks = [];
  for (const {
    position: { x, y, z },
    blockName,
  } of targets) {
    const blockId = namespaced(blockName);
    if (
      !blockId ||
      ignored.has(blockId) ||
      ![x, y, z].every(Number.isSafeInteger) ||
      x < -30_000_000 ||
      x >= 30_000_000 ||
      z < -30_000_000 ||
      z >= 30_000_000 ||
      y < -2032 ||
      y > 2031
    )
      return;
    const cell = [x, y, z].join(",");
    if (seen.get(cell) === blockId) continue;
    if (seen.has(cell)) return;
    seen.set(cell, blockId);
    blocks.push({ x, y, z, blockId });
  }
  // The serialized selection, including its timing, is immutable across heartbeats.
  const data = Buffer.from(
    JSON.stringify({
      v: 1,
      dimension,
      blocks,
      ...(isOreRevealTenths(oreRevealTenths) ? { oreRevealTenths } : {}),
    }),
  );
  if (data.length > 4096) return;
  return { blocks, data };
}

/** One display per adapter. A previous timer must never clear a newer selection. */
export class BreakPreviewChannel {
  private active?: symbol;
  begin(
    bot: Bot,
    targets: readonly BreakTarget[],
    isCurrent: () => boolean,
    oreRevealTenths?: number,
  ): BreakPreview | undefined {
    try {
      const { world, _client: client } = bot;
      const dimension = namespaced(bot.game.dimension);
      if (!world || !client || !dimension || !isCurrent()) return;
      const packed = pack(dimension, targets, oreRevealTenths);
      if (!packed) return;
      const current = () =>
        isCurrent() &&
        bot._client === client &&
        bot.world === world &&
        namespaced(bot.game.dimension) === dimension;
      const state = () =>
        packed.blocks.map(({ x, y, z, blockId }) => {
          const block = bot.blockAt(new BlockPos(x, y, z), false);
          if (!block || namespaced(block.name) !== blockId || !Number.isSafeInteger(block.stateId))
            return;
          return block.stateId;
        });
      const initial = state();
      if (initial.includes(undefined) || !current()) return;
      const token = Symbol();
      const send = () => client.write("custom_payload", { channel, data: packed.data });
      const clear = () => {
        if (this.active !== token) return;
        delete this.active;
        try {
          if (current())
            client.write("custom_payload", {
              channel,
              data: Buffer.from(JSON.stringify({ v: 1, dimension, blocks: [] })),
            });
        } catch {
          // Client-side expiry also removes the overlay after a lost clear.
        }
      };
      const refresh = () => {
        if (this.active !== token) return false;
        try {
          if (
            current() &&
            state().every((id, i) => id === initial[i]) &&
            current() &&
            this.active === token
          ) {
            send();
            return true;
          }
        } catch {
          // A missing chunk or failed send ends this preview only.
        }
        clear();
        return false;
      };
      send();
      this.active = token;
      return { clear, refresh };
    } catch {
      return;
    }
  }
}
