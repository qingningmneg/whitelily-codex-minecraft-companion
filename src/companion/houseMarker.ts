import type { Vec3 } from "../domain/types.js";
import type { Terrain } from "./journeyRoute.js";

export type HouseMarker = { color: string; side: string };
type LocatedMarker = { position: Vec3; block: string; label: string };

const colors = new Map([
  ["white", "白色"],
  ["orange", "橙色"],
  ["magenta", "品红色"],
  ["light_blue", "淡蓝色"],
  ["yellow", "黄色"],
  ["lime", "黄绿色"],
  ["pink", "粉红色"],
  ["gray", "灰色"],
  ["light_gray", "淡灰色"],
  ["cyan", "青色"],
  ["purple", "紫色"],
  ["blue", "蓝色"],
  ["brown", "棕色"],
  ["green", "绿色"],
  ["red", "红色"],
  ["black", "黑色"],
]);
const directions = new Map([
  ["left", "你左边"],
  ["right", "你右边"],
  ["front", "你前方"],
  ["back", "你后方"],
  ["center", "你正前方的中线上"],
  ["near", "你身边"],
]);
const radius = 8;

export function locateHouseMarker(
  marker: HouseMarker,
  owner: Vec3 | undefined,
  ownerYaw: number | undefined,
  read: Terrain,
): LocatedMarker | { reason: string } {
  const color = colors.get(marker.color);
  const direction = directions.get(marker.side);
  if (!color) return { reason: "还没确定标记的颜色。你放的是哪种颜色的羊毛或混凝土？" };
  if (!direction) return { reason: "还没确定标记在哪边。请告诉我它在你的哪个方向。" };
  if (!owner || ![owner.x, owner.y, owner.z].every(Number.isFinite))
    return { reason: "我暂时看不到你的位置。请靠近我和标记，再让我选址。" };
  if (marker.side !== "near" && !Number.isFinite(ownerYaw))
    return { reason: "我暂时看不到你的朝向。请面向标记，再告诉我它在正前方。" };

  // Mineflayer yaw 0 points north (-Z). Project the marker's centre onto
  // the owner's forward and right axes. The centre ray must cross the block.
  const sin = Math.sin(ownerYaw ?? 0);
  const cos = Math.cos(ownerYaw ?? 0);
  const half = (Math.abs(sin) + Math.abs(cos)) / 2 + 1e-9;
  function inDirection(dx: number, dz: number) {
    if (marker.side === "near") return true;
    const forward = -sin * dx - cos * dz;
    const right = cos * dx - sin * dz;
    switch (marker.side) {
      case "left":
        return right < -half && forward >= -half;
      case "right":
        return right > half && forward >= -half;
      case "center":
        return forward > half && Math.abs(right) <= half;
      case "front":
        return forward > half && forward + 1e-9 >= Math.abs(right);
      case "back":
        return forward < -half && -forward + 1e-9 >= Math.abs(right);
      default:
        return false;
    }
  }

  const wool = marker.color + "_wool";
  const concrete = marker.color + "_concrete";
  const terrainMissing = { reason: "标记方向的地形还没读全。请靠近标记，等区块加载后再试。" };
  let match: LocatedMarker | undefined;
  let obscured = false;
  let incomplete = false;
  try {
    // Check just five levels around the owner's feet. A whole unknown column
    // may hide another marker. A single undefined cell can also be water or lava.
    for (let i = -radius; i <= radius; i++) {
      const x = Math.floor(owner.x) + i;
      const dx = x + 0.5 - owner.x;
      for (let j = -radius; j <= radius; j++) {
        const z = Math.floor(owner.z) + j;
        const dz = z + 0.5 - owner.z;
        if (dx * dx + dz * dz > radius * radius || !inDirection(dx, dz)) continue;
        let loaded = false;
        for (let dy = -2; dy <= 2; dy++) {
          const y = Math.floor(owner.y) + dy;
          const position = { x, y, z };
          const cell = read(position);
          if (!cell) continue;
          loaded = true;
          const block = cell.name.replace(/^minecraft:/u, "");
          if (block !== wool && block !== concrete) continue;
          const below = read({ x, y: y - 1, z });
          const above = read({ x, y: y + 1, z });
          if (!below || !above) {
            incomplete = true;
            continue;
          }
          if (!below.ground || !above.clear) {
            obscured = true;
            continue;
          }
          if (match)
            return { reason: direction + " 8 格内有多个" + color + "标记。请换种颜色或只留一个。" };
          match = { position, block, label: color + (block === wool ? "羊毛" : "混凝土") };
        }
        if (!loaded) incomplete = true;
      }
    }
  } catch {
    return terrainMissing;
  }
  if (incomplete) return terrainMissing;
  if (match) return match;
  if (obscured)
    return { reason: "看到了" + color + "方块，但上方有遮挡或下方没有支撑。请把标记放在空地上。" };
  return {
    reason: direction + " 8 格内没找到" + color + "羊毛或混凝土标记。请放在脚边上下两格以内。",
  };
}
