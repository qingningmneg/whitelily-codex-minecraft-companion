import assert from "node:assert/strict";
import { readFileSync as read } from "node:fs";
import { inflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const model = JSON.parse(read("bloom.json", "utf8"));
const rigs = new Set([
  "body",
  "head",
  "left_arm",
  "right_arm",
  "left_leg",
  "right_leg",
]);
const names = new Set(),
  bones = new Set();
let count = 0;
// The generator writes a single unfiltered RGBA chunk. Shared UV islands
// must match exactly, since a partial overlap can hide lost texels.
const occupied = new Uint8Array(model.width * model.height);
const islands = new Set();
const png = (path, size, height = size) => {
  const file = read(path);
  assert.equal(file.readUInt32BE(16), size);
  assert.equal(file.readUInt32BE(20), height);
  assert.equal(file[24], 8);
  assert.equal(file[25], 6);
  assert.equal(file.toString("ascii", 37, 41), "IDAT");
  const row = inflateSync(file.subarray(41, 41 + file.readUInt32BE(33)));
  assert.equal(row.length, (size * 4 + 1) * height);
  for (let y = 0; y < height; y++) assert.equal(row[y * (4 * size + 1)], 0);
  const offset = (x, y) => (size * 4 + 1) * y + 4 * x + 1;
  return {
    alpha: (x, y) => row[offset(x, y) + 3],
    rgb: (x, y) => row.readUIntBE(offset(x, y), 3),
  };
};
const atlas = png("bloom.png", 1024, 512);
assert.equal(model.width, 1024);
assert.equal(model.height, 512);
for (const p of model.parts) {
  assert(!names.has(p.name), p.name);
  names.add(p.name);
  assert(rigs.has(p.bone));
  bones.add(p.bone);
  for (const v of [p.pivot, p.rotation])
    assert(v.length === 3 && v.every(Number.isFinite));
  assert(p.boxes.length);
  for (const box of p.boxes) {
    assert.equal(box.size.length, 3);
    assert.equal(box.origin.length, 3);
    assert(box.size.every((v) => Number.isInteger(v * 8) && v >= 0.125));
    assert(box.origin.every(Number.isFinite));
    const [x, y, z] = box.size.map((v) => v * 8),
      [u, v] = box.uv;
    assert.equal(box.uv.length, 2);
    assert(box.uv.every((a) => Number.isInteger(a) && a >= 0));
    assert(u + 2 * (x + z) <= 1024 && v + y + z <= 512, p.name);
    const key = [u, v, x, y, z].join(",");
    if (!islands.has(key)) {
      islands.add(key);
      for (let j = 0; j < z + y; j++) {
        const row = (v + j) * model.width + u;
        for (let i = 0; i < 2 * (x + z); i++) {
          assert.equal(occupied[row + i], 0, "Overlapping UVs on " + p.name);
          occupied[row + i] = 1;
        }
      }
    }
    for (let j = 0; j < z + y; j++)
      for (let i = 0; i < 2 * (x + z); i++)
        if (j >= z || (i >= z && i < z + 2 * x))
          assert.equal(atlas.alpha(u + i, v + j), 255, p.name);
    count++;
  }
}
assert.deepEqual(bones, rigs);
// Chest-length locks attached to the torso look detached when the head turns.
const frontLocks = process.argv.includes("--with-front-locks");
for (const side of ["left", "right"]) {
  assert.equal(names.has("hair_braid_" + side), frontLocks, "unexpected front lock selection");
  assert(model.parts.some((p) => p.name === "earlock_" + side && p.bone === "head"));
  assert(model.parts.some((p) => p.name === "hair_back_side_" + side && p.bone === "body"));
}
for (const prefix of ["hair_", "sleeve_", "skirt_", "drop_", "bow_"])
  assert(
    [...names].some((n) => n.startsWith(prefix)),
    prefix,
  );
// Check the exported atlas at the face UV, independently of texture packing.
for (const flower of ["hairpin", "hairpin_small", "hairpin_bud"]) {
  const petals = model.parts.filter(
    (p) => p.bone === "head" && p.name.startsWith(flower + "_petal"),
  );
  assert.equal(petals.length, 6, flower);
}
const face = model.parts.find((part) => part.name === "portrait")?.boxes[0];
assert(face, "missing face");
const [width, height, depth] = face.size.map((s) => s * 8);
const faceColor = (x, up) =>
  atlas.rgb(face.uv[0] + depth + width / 2 + x, face.uv[1] + depth + height - up);
for (const x of [-11, 10]) {
  const eye = faceColor(x, 12);
  const green = (eye >> 8) & 255;
  assert(green > (eye >> 16) && green > (eye & 255), "missing green iris");
}
for (let up = 1; up <= 8; up++) {
  for (let x = -6; x < 6; x++)
    assert.equal(faceColor(x, up), faceColor(0, up), "mark on lower face");
}
const skin = png("skin.png", 64);
for (let x = 10; x < 14; x++) {
  assert.equal(skin.rgb(x, 15), skin.rgb(11, 14), "mark on slim skin chin");
  assert.equal(skin.alpha(x + 32, 15), 0, "overlay on slim skin chin");
}
for (const [x, y, w, h, d] of [
  [0, 0, 8, 8, 8],
  [16, 16, 8, 12, 4],
  [40, 16, 3, 12, 4],
  [32, 48, 3, 12, 4],
  [0, 16, 4, 12, 4],
  [16, 48, 4, 12, 4],
]) {
  for (let j = 0; j < d + h; j++)
    for (let i = 0; i < 2 * (w + d); i++)
      if (j >= d || (i >= d && i < d + 2 * w))
        assert.equal(skin.alpha(x + i, y + j), 255, "unpainted inner skin layer");
}
console.log(
  "Verified",
  names.size,
  "parts and",
  count,
  "cuboids,",
  islands.size,
  "UV islands, six complete vanilla attachments, opaque surfaces and slim fallback",
);
