import { deflateSync, crc32 } from "node:zlib";
import { writeFileSync } from "node:fs";

// Hand-authored palette. The art is drawn directly into six-sided Mojang box UVs.
const rgb = (c) => (typeof c === "number" ? c : parseInt(c, 16));
export const mix = (a, b, t) => {
  a = rgb(a);
  b = rgb(b);
  t = Math.max(0, Math.min(1, t));
  const lerp = (i) => Math.round(((a >> i) & 255) * (1 - t) + ((b >> i) & 255) * t);
  return (lerp(16) << 16) | (lerp(8) << 8) | lerp(0);
};
const { sin, cos, abs, floor, hypot, atan2, PI, pow, max, min, exp } = Math;
const gaussian = (d) => exp(-d * d);
export class Canvas {
  constructor(n, height = n) {
    this.height = height;
    this.size = n;
    this.bytes = Buffer.alloc((n * 4 + 1) * height);
  }
  pixel(x, y, color, alpha = 255) {
    const i = (this.size * 4 + 1) * y + 4 * x + 1;
    this.bytes.writeUInt32BE(((rgb(color) << 8) | alpha) >>> 0, i);
  }
  save(name) {
    const chunk = (tag, b) => {
      const h = Buffer.alloc(12 + b.length);
      h.writeUInt32BE(b.length, 0);
      h.write(tag, 4);
      b.copy(h, 8);
      h.writeUInt32BE(crc32(h.subarray(4, -4)), 8 + b.length);
      return h;
    };
    const ih = Buffer.alloc(13);
    ih.writeUInt32BE(this.size);
    ih.writeUInt32BE(this.height, 4);
    ih[8] = 8;
    ih[9] = 6;
    writeFileSync(
      name,
      Buffer.concat([
        Buffer.from("89504e470d0a1a0a", "hex"),
        chunk("IHDR", ih),
        chunk("IDAT", deflateSync(this.bytes, { level: 9 })),
        chunk("IEND", Buffer.alloc(0)),
      ]),
    );
  }
}
export function sides([u, v], [w, h, d]) {
  return {
    top: [u + d, v, w, d],
    bottom: [u + d + w, v, w, d],
    right: [u, v + d, d, h],
    front: [u + d, v + d, w, h],
    left: [u + d + w, v + d, d, h],
    back: [u + d * 2 + w, v + d, w, h],
  };
}
// A small square-pixel expression. Coordinates in texels relative to
// the middle and bottom of the face, independent of the atlas placement.
export function face(x, y, w, h, side) {
  const X = x - w / 2,
    a = abs(X),
    up = h - y;
  const shadow = 0.12 + 0.49 * gaussian((up - 39) / 16) + 0.3 * gaussian((a - 26) / 5);
  let c = mix("ffe8d5", "efb08f", shadow);
  if (side !== "front") return mix(c, "eeae89", 0.13);
  if (a > 14 && up > 5 && up < 11) c = mix(c, "f9aa93", 0.24 * gaussian((a - 18) / 7));
  if (a > 17 && a < 23 && up >= 6 && up < 9) c = mix(c, "fcad98", 0.21);
  // Leave the lower face uninterrupted. No smile, lips, nose or painted chin.
  if (up < 8 || up >= 27 || a < 7 || a >= 23) return c;
  if (up >= 20 && up < 24 && a < 22) return up >= 23 ? "73544a" : "56403c";
  if (up >= 24 && a >= 14 && a < 21) return "59453f";
  if (up >= 16 && up < 21 && a >= 19) return "63483e";
  if (up < 20 && up >= 8 && a >= 8 && a < 20) {
    if (a >= 15) return up >= 16 ? "ebdcd3" : "fff9ee";
    if ((X >= 0 ? a >= 10 && a < 12 : a >= 11 && a < 13) && up >= 13 && up < 15) return "fffbdc";
    if (up >= 17) return "5c613f";
    if (up >= 14) return "798257";
    if (up >= 11) return "97a36e";
    return "b7c383";
  }
  return c;
}
const hues = {
  hair: ["b0a5ae", "f1e8e6", "fffcf6"],
  light: ["c8b6b6", "f9eeea", "fffdf7"],
  shadow: ["877d8e", "d7cdd4", "f8efe8"],
  mid: ["a696a5", "e6dade", "fff8f4"],
  ivory: ["bfb4ae", "faf5ed", "fffffc"],
  lining: ["a59e90", "e1d9ca", "fff8e9"],
  sage: ["777958", "b7ba8e", "e8e6bd"],
  dark: ["484f3c", "879062", "cccd97"],
  moss: ["585c3c", "999e6a", "d7d993"],
  ribbon: ["5d634a", "a2ac7d", "dcdcaa"],
  gold: ["ac793b", "e2b875", "fff0b5"],
  litgold: ["c3914b", "f2d599", "fff9d6"],
  leaf: ["5e6837", "9ea56e", "ced19b"],
  skin: ["dc9071", "ffd6bc", "ffead4"],
  petal: ["be945a", "fff5dd", "fffffa"],
  shoes: ["ad9679", "ece9dd", "fffff4"],
};
const gold = (u, t) =>
  mix(
    mix("b98f53", "edcd8f", 0.64 + 0.37 * sin(26 * u + 6 * t)),
    "fffbae",
    0.93 * gaussian((u - t * 0.56 - 0.13) * 12),
  );
function embroider(c, x, y, w, h, band) {
  const X = x - w / 2,
    Y = y - h + band;
  const a = abs(X);
  const y0 = -4.4 + sin(0.24 * a) * 2.4;
  if (abs(Y - y0) < 0.56 && a < w * 0.48) c = "c19752";
  for (const p of [3.5, 8.5, 14]) {
    if (p > w * 0.5) break;
    if (hypot((a - p) * 0.9, Y + 6 + sin(p * 0.49) * 1.3 + (a - p) * 0.78) < 1.4) c = "cca956";
    if (hypot((a - p - 1) * 1.1, Y + 2.8 - (a - p) * 0.86) < 1.25) c = "e4bd65";
  }
  const fy = Y + 7,
    fx = X,
    r = hypot(fy, fx);
  if (r < 2.2 + 2.61 * Math.pow(Math.abs(cos(atan2(fy, fx) * 3)), 2))
    c = r < 1.25 ? "c48a2f" : r < 2.5 ? "f4d987" : "fffbce";
  return c;
}
export function paint(key, x, y, w, h, side) {
  const [kind, variant = ""] = key.split(":");
  if (kind === "face") return face(x, y, w, h, side);
  const u = x / w,
    t = y / h;
  const [shadow, base, highlight] = hues[kind];
  const cell = sin(38.6 * floor(x / 4) + 76.3 * floor(y / 5) + w * 0.7);
  const speck = 0.078 * cell;
  let c;
  if (["hair", "mid", "shadow", "light"].includes(kind)) {
    const streak =
      0.87 * sin(0.83 * floor(x / 3)) + 0.36 * sin(0.64 * floor(x / 5) + 0.52 * floor(y / 6));
    c = mix(
      base,
      shadow,
      0.07 +
        0.26 * t +
        0.17 * gaussian(u * 8) +
        0.09 * gaussian((1 - u) * 6) +
        0.055 * streak +
        speck,
    );
    c = mix(
      c,
      highlight,
      0.55 * gaussian((t - 0.27 - 0.047 * sin(3.1 * u) - 0.018 * streak) * 11) +
        0.12 * gaussian((u - 0.55) * 6),
    );
    if (side === "top") c = mix(c, highlight, 0.57);
    if (side === "bottom") c = mix(c, shadow, 0.43);
    if (h > 18 && w > 3 && y > h - 2) c = mix(c, shadow, 0.2);
  } else if (kind === "skin") {
    c = mix(base, highlight, 0.66 * t + 0.13 * sin(u * 3));
    if (side === "bottom") c = mix(c, shadow, 0.32);
  } else if (kind === "gold" || kind === "litgold" || kind === "leaf" || kind === "petal") {
    c = mix(base, shadow, 0.27 * (1 - t) + 0.21 * abs(u * 2 - 1));
    c = mix(c, highlight, 0.55 * gaussian((u - 0.41) * 4) + 0.1 * t);
    if (kind === "petal") c = mix(c, "ffffff", 0.01 + 0.67 * t);
    if (kind === "leaf" && w > 2 && abs(u - 0.5) < 0.12) c = highlight;
    if (kind !== "petal" && side === "bottom") c = mix(c, shadow, 0.47);
  } else {
    const fold =
      0.14 * cos(8.55 * u + 1.3 * t) + 0.048 * sin(12 * u - 0.12 * y) + 0.045 * cos(x * 0.86);
    c = mix(
      base,
      shadow,
      0.15 + fold + 0.19 * gaussian((t + 0.04) * 4) + 0.15 * gaussian(u * 12) + speck,
    );
    c = mix(c, highlight, 0.17 * gaussian((u - 0.73) * 4));
    if (side === "bottom") c = mix(c, shadow, 0.21);
  }
  if (!variant || side === "bottom" || side === "top") return c;
  const d = min(x, w - x);
  if (variant === "hem" || variant === "cuff") {
    if (variant === "hem") {
      if (h >= 21 && w >= 10 && y > h - 21 && y < h - 7) c = embroider(c, x, y, w, h, 8);
      if (y > h - 7 && y < h - 3) c = mix("b5b592", "a8b086", 0.14 + u * 0.31);
      if (y >= h - 3) c = mix("d8cfb8", "faf4ed", u);
    } else if (y > h - 9 && y < h - 6) c = mix("caa46a", "efd39a", u);
  }
  if (variant === "border" || variant === "sash" || variant === "cape") {
    if ((d < 1.3 && variant === "border") || y > h - 1.6 || y < 1.35) c = gold(u, t);
    if (variant === "cape" && abs(y - (h - 3.5 - 3 * u)) < 0.71) c = gold(u, t);
  }
  if (variant === "brocade") {
    if (y > h - 12) c = mix("ece1d2", "fff9ed", u);
    if (y >= h - 8 && y < h - 6) c = gold(u, t);
    for (const [px, py] of [
      [0.21, 0.18],
      [0.75, 0.39],
      [0.45, 0.59],
      [0.85, 0.78],
      [0.18, 0.86],
    ]) {
      const dx = abs(x - px * w),
        dy = abs(y - py * h);
      if (dx + dy < 3.8 && min(dx, dy) < 1.2) c = dx + dy < 1.2 ? "fff5cc" : "e8cc8c";
    }
  }
  if (variant === "panel") {
    if (d < 1.35 || y > h - 1.35) c = gold(u, t);
    if (y > h - 23 && w >= 10) c = embroider(c, x, y, w, h, 5);
  }
  if (variant === "bodice" && side === "front") {
    if (y < 3) c = mix("a7b083", "afb78d", u);
    if (abs(x - w / 2) < 1.3) c = gold(u, t);
  }
  if (variant === "shoe") {
    if (y > h - 1.5) c = "ac9684";
    if (y < 2.5) c = mix("b4bc90", "969c71", u);
  }
  return c;
}
