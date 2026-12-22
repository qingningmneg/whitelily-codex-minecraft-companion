import type { HouseBlock, HousePreview } from "../housePreview";
import { makeTile, material } from "./houseMaterials";

export const homeView = { yaw: 0.55, pitch: 0.44, zoom: 1, panX: 0, panY: 0 };
export type HouseView = typeof homeView;
type XY = { x: number; y: number };

export function projection(view: HouseView) {
  const c = Math.cos(view.yaw),
    s = Math.sin(view.yaw);
  const rise = Math.sin(view.pitch);
  return {
    x: { x: c, y: s * rise },
    y: { x: 0, y: -Math.cos(view.pitch) },
    z: { x: -s, y: c * rise },
    nearX: s >= 0 ? 1 : -1,
    nearZ: c >= 0 ? 1 : -1,
  };
}

// Orthographic voxel renderer. Every ray crosses cells monotonically along
// each signed axis. This lets transparent windows and cutaways use the same
// back-to-front ordering, including when hardware acceleration is unavailable.
export function createHouseScene(plan: Pick<HousePreview, "width" | "depth" | "blocks">) {
  const { width, depth, blocks } = plan;
  const grid = new Map<number, HouseBlock>();
  const index = (x: number, y: number, z: number) => x + 32 * (z + 32 * y);
  for (const cell of blocks) grid.set(index(cell.x, cell.y, cell.z), cell);
  const tiles = new Map<string, HTMLCanvasElement>();
  const ordered = new Map<number, HouseBlock[]>();

  return function draw(canvas: HTMLCanvasElement, layer: number, view: HouseView) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("house canvas unavailable");
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
    if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;

    const { x: X, y: Y, z: Z, nearX, nearZ } = projection(view);
    const order = nearX + 2 * nearZ;
    if (!ordered.has(order)) {
      const rank = (b: HouseBlock) => b.x * nearX + b.y + b.z * nearZ;
      ordered.set(
        order,
        [...blocks].sort((a, b) => rank(a) - rank(b)),
      );
    }
    const voxels = ordered.get(order)!;
    const screenWidth = width * Math.abs(X.x) + depth * Math.abs(Z.x);
    const screenHeight = width * Math.abs(X.y) + depth * Math.abs(Z.y) - layer * Y.y;
    const unit = Math.min(w / (screenWidth + 2), h / (screenHeight + 1.7)) * view.zoom * ratio;
    const originX = canvas.width / 2 + view.panX * ratio - (unit * (width * X.x + depth * Z.x)) / 2;
    const originY =
      canvas.height / 2 +
      view.panY * ratio -
      (unit * (width * X.y + depth * Z.y + layer * Y.y)) / 2;
    const project = (x: number, y: number, z: number) => ({
      x: originX + unit * (x * X.x + z * Z.x),
      y: originY + unit * (x * X.y + y * Y.y + z * Z.y),
    });
    const neighbor = (x: number, y: number, z: number) =>
      y < layer ? grid.get(index(x, y, z)) : undefined;
    const occludes = (other: HouseBlock | undefined, glass = false) => {
      if (!other) return false;
      const kind = material(other.block)[2];
      return kind !== "flower" && (kind !== "glass" || glass);
    };
    const face = (block: string, point: XY, a: XY, b: XY, top: boolean, shade: number) => {
      if (Math.abs(a.x * b.y - a.y * b.x) < 0.001) return;
      const key = block + "/" + top + "/" + shade;
      let tile = tiles.get(key);
      if (!tile) {
        tile = makeTile(block, top, shade);
        tiles.set(key, tile);
      }
      const size = unit / 16;
      ctx.setTransform(a.x * size, a.y * size, b.x * size, b.y * size, point.x, point.y);
      // A fractional physical-pixel overlap hides antialiasing seams at oblique angles.
      const bleed = 4 / unit;
      ctx.drawImage(tile, -bleed, -bleed, 16 + 2 * bleed, 16 + 2 * bleed);
    };
    const footprint = [
      project(0, 0, 0),
      project(width, 0, 0),
      project(width, 0, depth),
      project(0, 0, depth),
    ];
    ctx.save();
    ctx.fillStyle = "rgba(55,38,74,.17)";
    ctx.shadowColor = "rgba(40,24,72,.35)";
    ctx.shadowBlur = 0.9 * unit;
    ctx.shadowOffsetY = 0.55 * unit;
    ctx.beginPath();
    for (const p of footprint) ctx.lineTo(p.x, p.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    const down = { x: 0, y: -Y.y };
    for (const { x, y, z, block } of voxels) {
      if (y >= layer) continue;
      const pattern = material(block)[2];
      if (pattern === "flower") {
        face(block, project(x, y + 1, z + 0.5), X, down, false, 1);
        face(block, project(x + 0.5, y + 1, z), Z, down, false, 1);
        continue;
      }
      const glass = pattern === "glass";
      if (!occludes(neighbor(x + nearX, y, z), glass)) {
        const overhang = occludes(neighbor(x + nearX, y + 1, z));
        face(
          block,
          project(x + (nearX > 0 ? 1 : 0), y + 1, z),
          Z,
          down,
          false,
          overhang ? 0.57 : nearX > 0 ? 0.74 : 0.92,
        );
      }
      if (!occludes(neighbor(x, y, z + nearZ), glass)) {
        const overhang = occludes(neighbor(x, y + 1, z + nearZ));
        face(
          block,
          project(x, y + 1, z + (nearZ > 0 ? 1 : 0)),
          X,
          down,
          false,
          overhang ? 0.75 : nearZ > 0 ? 0.98 : 0.68,
        );
      }
      if (!occludes(neighbor(x, y + 1, z), glass)) {
        const shaded = occludes(neighbor(x - 1, y + 1, z)) || occludes(neighbor(x, y + 1, z + 1));
        face(block, project(x, y + 1, z), X, Z, true, shaded ? 0.86 : 1.13);
      }
    }
    ctx.resetTransform();
  };
}
