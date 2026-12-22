import type { Vec3 } from "../domain/types.js";
import { horizontal, sameCell } from "../resources/explorationRoute.js";
import type { MinecraftPort } from "../minecraft/minecraftPort.js";
import {
  dryStand,
  surface,
  surfaceLanding,
  type Terrain,
  type JourneyRequest,
  type Destination,
} from "./journeyRoute.js";

export type JourneyGoal = {
  target: Destination;
  label: string;
  landmark?: { position: Vec3; name: string };
};
export class JourneyHalt extends Error {}
export const unsupported =
  "牵手需要在房主的游戏里启用新版 WhiteLily Bridge。请更新组件并重新进入世界。";
export const outOfRange = "没有找到两个人都能安全通过的路，我先停在这里。";
type Search = (names: string[], distance: number) => ReturnType<MinecraftPort["findBlocks"]>;
const landscapes = [
  { kind: "cherry", names: ["cherry_leaves"], label: "樱花树旁", min: 5 },
  {
    kind: "flowers",
    names: [
      "dandelion",
      "poppy",
      "oxeye_daisy",
      "cornflower",
      "allium",
      "azure_bluet",
      "blue_orchid",
      "sunflower",
    ],
    label: "花丛边",
    min: 3,
  },
  { kind: "shore", names: ["water"], label: "水边", min: 6 },
] as const;
export async function destination(
  request: JourneyRequest,
  from: Vec3,
  read: Terrain,
  mc: MinecraftPort,
  signal: AbortSignal,
  search: Search,
  check: () => void,
  yaw: number,
): Promise<JourneyGoal> {
  if (request.kind === "point") return { target: request.point, label: "指定位置" };
  if (request.kind === "surface")
    return { target: { x: from.x, z: from.z, surfaceOnly: true }, label: "地表" };
  if (request.kind === "walk") {
    for (const turn of [0, Math.PI / 2, -Math.PI / 2, Math.PI]) {
      for (const d of [10, 7, 4]) {
        for (const dy of [0, 1, -1, 2, -2]) {
          const p = {
            x: from.x - Math.round(Math.sin(yaw + turn) * d),
            y: from.y + dy,
            z: from.z - Math.round(Math.cos(yaw + turn) * d),
          };
          if (dryStand(read, p)) return { target: p, label: "前面的落脚点" };
        }
      }
    }
    throw new JourneyHalt(outOfRange);
  }
  if (request.kind === "village") {
    const village = await mc.locateVillage?.(signal);
    check();
    if (!village || village.status === "unsupported") throw new JourneyHalt(unsupported);
    if (village.status !== "village")
      throw new JourneyHalt(
        village.status === "missing"
          ? "附近的搜索范围内没有定位到村庄，我没有带你往未知方向走。"
          : village.status === "busy"
            ? "村庄定位还在冷却，过一会儿再叫我带路吧。"
            : "这次没收到有效的村庄位置，先不出发。",
      );
    const { x, z } = village;
    return { target: { x, z }, label: "村庄附近" };
  }
  for (const scene of landscapes) {
    if (scene.kind !== request.kind && request.kind !== "scenic") continue;
    const { blocks } = await search([...scene.names], 64);
    check();
    for (const b of blocks) {
      if (
        blocks.filter(
          (c) =>
            horizontal(c.position, b.position) < 6 && Math.abs(c.position.y - b.position.y) < 5,
        ).length < scene.min
      )
        continue;
      for (const r of [2, 3, 1, 4]) {
        for (const [dx, dz] of [
          [r, 0],
          [0, r],
          [-r, 0],
          [0, -r],
          [r, r],
          [-r, -r],
          [r, -r],
          [-r, r],
        ] as const) {
          for (let h = 2; h >= -8; h--) {
            const p = { x: b.position.x + dx, y: b.position.y + h, z: b.position.z + dz };
            if (dryStand(read, p) && surface(read, p) && horizontal(from, p) > 2)
              return {
                target: p,
                label: scene.label,
                landmark: { position: b.position, name: b.name },
              };
          }
        }
      }
    }
  }
  throw new JourneyHalt("已加载的区块里还没找到有安全落脚点的景色。换个位置再找找吧。");
}
export async function arrived(
  goal: JourneyGoal,
  from: Vec3,
  read: Terrain,
  search: Search,
  mc: MinecraftPort,
) {
  if (goal.target.surfaceOnly) return surfaceLanding(read, from);
  if (goal.target.y !== undefined) {
    if (!sameCell(from, goal.target as Vec3) || !dryStand(read, from)) return false;
    const mark = goal.landmark;
    if (
      mark &&
      ((await mc.inspectBlock(mark.position))?.name !== mark.name || !surface(read, from))
    )
      throw new JourneyHalt("景点附近的环境已经变了，我没能核实原来的位置。");
    return true;
  }
  if (horizontal(from, goal.target) > 18 || !surface(read, from)) return false;
  const { blocks } = await search(
    ["bell", "dirt_path", "hay_block", "lectern", "composter", "cartography_table"],
    25,
  );
  if (
    blocks.some((b) => b.name === "bell") ||
    blocks.filter((b) => b.name === "dirt_path").length >= 3
  )
    return true;
  if (horizontal(from, goal.target) <= 4)
    throw new JourneyHalt("走到了村庄的定位点附近，但没能核实村庄的钟或村道，我先停下。");
  return false;
}
