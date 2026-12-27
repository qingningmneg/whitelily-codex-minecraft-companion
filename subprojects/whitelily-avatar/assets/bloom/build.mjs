import { Canvas, sides, paint } from "./palette.mjs";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drawSkin } from "./skin.mjs";
import { author } from "./sculpt.mjs";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const materialMap = new Map(),
  authoredParts = [];
const pivotByBone = {
  head: [0, 0, 0],
  body: [0, 0, 0],
  left_arm: [5, 2.5, 0],
  right_arm: [-5, 2.5, 0],
  left_leg: [1.9, 12, 0],
  right_leg: [-1.9, 12, 0],
};
const rounded = (x) => +x.toFixed(6);
const rad = (d) => rounded((d * Math.PI) / 180);
const q = (n) => Math.max(1, Math.round(n * 8));
export function part(name, bone, pivot, rotation = [0, 0, 0]) {
  const group = {
    name,
    bone,
    pivot: pivot.map((v, i) => rounded(v - pivotByBone[bone][i])),
    rotation: rotation.map(rad),
    boxes: [],
  };
  authoredParts.push(group);
  return (mat, center, size) => {
    const texels = size.map(q);
    const [x, y, z] = texels;
    let w = 2 * (x + z),
      h = y + z;
    // Reuse one UV island for matching pieces, including mirrored sleeves.
    const key = [mat, x, y, z].join("|");
    if (!materialMap.has(key))
      materialMap.set(key, { mat, w, h, texels, uv: [0, 0] });
    const uv = materialMap.get(key).uv;
    const actual = texels.map((v) => v / 8);
    group.boxes.push({
      uv,
      origin: center.map((v, i) => rounded(v - actual[i] * 0.5)),
      size: actual,
    });
  };
}
function place(list) {
  let spaces = [{ x: 0, y: 0, w: 1024, h: 512 }];
  for (const tile of list) {
    const { w, h } = tile;
    let chosen = null,
      best = Infinity;
    for (const s of spaces) {
      if (s.w < w || s.h < h) continue;
      let score =
        Math.min(s.w - w, s.h - h) * 1024 + Math.max(s.w - w, s.h - h);
      if (score < best) {
        chosen = s;
        best = score;
      }
    }
    if (!chosen) return false;
    const { x, y } = chosen;
    tile.uv[0] = x;
    tile.uv[1] = y;
    const next = [];
    for (const r of spaces) {
      const right = r.x + r.w,
        bottom = r.y + r.h;
      if (x >= right || x + w <= r.x || y >= bottom || y + h <= r.y) {
        next.push(r);
        continue;
      }
      if (r.x < x) next.push({ ...r, w: x - r.x });
      if (r.y < y) next.push({ ...r, h: y - r.y });
      if (x + w < right) next.push({ ...r, x: x + w, w: right - x - w });
      if (y + h < bottom) next.push({ ...r, y: y + h, h: bottom - y - h });
    }
    spaces = next.filter(
      (a, i) =>
        !next.some(
          (b, j) =>
            i !== j &&
            a.x >= b.x &&
            a.y >= b.y &&
            a.x + a.w <= b.x + b.w &&
            a.y + a.h <= b.y + b.h &&
            (a.w * a.h < b.w * b.h || i < j),
        ),
    );
  }
  return true;
}
author(part);
// Keep the 1.1.0 atlas layout in both variants, including the old locks' tiles.
// Filtering after authoring leaves every other UV and the texture byte-identical.
const parts = process.argv.includes("--with-front-locks")
  ? authoredParts
  : authoredParts.filter(({ name }) => name !== "hair_braid_left" && name !== "hair_braid_right");
const tiles = [...materialMap.values()];
console.log(
  parts.length,
  "parts",
  parts.reduce((n, p) => n + p.boxes.length, 0),
  "boxes",
  tiles.length,
  "packed UV islands",
  tiles.reduce((n, r) => n + r.w * r.h, 0),
  "of",
  1024 * 512,
);
const orders = [
  (r) => Math.max(r.w, r.h),
  (r) => r.w * r.h,
  (r) => r.w + r.h,
  (r) => r.w,
  (r) => r.h,
];
if (!orders.some((score) => place(tiles.sort((a, b) => score(b) - score(a))))) {
  console.table(tiles.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 28));
  throw Error("Texture too large");
}
const sheet = new Canvas(1024, 512);
for (const tile of tiles) {
  for (const [side, [u, v, w, h]] of Object.entries(
    sides(tile.uv, tile.texels),
  )) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        sheet.pixel(
          u + x,
          v + y,
          paint(tile.mat, x + 0.5, y + 0.5, w, h, side),
        );
  }
}
writeFileSync(
  "bloom.json",
  JSON.stringify({ width: 1024, height: 512, parts }) + "\n",
);
sheet.save("bloom.png");
drawSkin();
