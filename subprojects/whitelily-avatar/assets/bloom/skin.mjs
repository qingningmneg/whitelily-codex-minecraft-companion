import { Canvas, sides } from "./palette.mjs";

// Vanilla Slim fallback. One character per pixel, with independently painted
// inner and raised outer layers. UV locations are the Java player template.
const palette = {
  W: "fffaf0",
  I: "f9ede4",
  h: "eadeda",
  H: "e4d6d3",
  m: "cabbbe",
  M: "afa1ac",
  s: "92858f",
  p: "ffddc4",
  P: "ffead8",
  t: "e8b08e",
  b: "ffb4a2",
  l: "54423e",
  o: "717c52",
  u: "b4c184",
  e: "faf8d2",
  v: "515f3c",
  a: "7a874f",
  g: "9fa969",
  G: "bcbf8c",
  k: "e6dea7",
  w: "fdfaec",
  i: "ede7d6",
  c: "d7d0bd",
  d: "c1bca1",
  y: "fff0ac",
  f: "f1cf74",
  j: "bd893e",
  q: "6d533c",
};
function fill(tile, key, pattern, flip = false) {
  const [u, v, w, h] = tile[key];
  if (pattern.length !== h) throw Error(key + " height " + pattern.length);
  for (let y = 0; y < h; y++) {
    const row = pattern[y];
    if (row.length !== w) throw Error(key + " width " + row);
    for (let x = 0; x < w; x++) {
      const char = row[flip ? w - 1 - x : x];
      if (char === ".") continue;
      if (!palette[char]) throw Error("unpainted " + char);
      sheet.pixel(u + x, v + y, palette[char]);
    }
  }
}
let sheet;
function inside(pt, size, col) {
  const uv = sides(pt, size);
  for (const [key, [, , w, h]] of Object.entries(uv)) fill(uv, key, Array(h).fill(col.repeat(w)));
  return uv;
}
export function drawSkin() {
  sheet = new Canvas(64);
  const head = inside([0, 0], [8, 8, 8], "h"),
    hat = sides([32, 0], [8, 8, 8]);
  fill(head, "front", [
    "hhIIIIhh",
    "IWIhIIWI",
    "IWhIIIhW",
    "hhIhhIIh",
    "hllttllh",
    "hWoPPoWm",
    "bWuPPuWb",
    "hPPPPPPm",
  ]);
  fill(head, "top", [
    "HhhIWhhh",
    "hhIhIhhH",
    "hIhIhhIh",
    "IIhIhIIh",
    "IhIIIIhh",
    "IhWIIWIh",
    "hIWIIWIh",
    "hIIIIIIh",
  ]);
  fill(head, "back", [
    "hhIIhhII",
    "IhIhhIhh",
    "WhIhWhIW",
    "hhIhhIhh",
    "HhIIhIhh",
    "mHHhhHHm",
    "mHhhmhhH",
    "MmhHHHmM",
  ]);
  fill(hat, "front", [
    "..IIW...",
    "..hI.W.W",
    ".I.hh.Iy",
    "Ih.hI..h",
    "h...h..h",
    "m......m",
    "h......h",
    "m......m",
  ]);
  fill(hat, "back", [
    ".h.II.h.",
    ".I....I.",
    "........",
    "....I...",
    "..h.Ih..",
    ".h..h.h.",
    "..h.h.H.",
    "..m.H...",
  ]);
  for (const face of ["left", "right"]) {
    const reverse = face === "right";
    fill(
      head,
      face,
      [
        "hhIIhhIH",
        "IIWhIhIh",
        "IIIWhIWh",
        "hIhHHhhI",
        "hHHhhHHh",
        "mHpmmhHH",
        "hmtMHHHm",
        "mhmMHhHm",
      ],
      reverse,
    );
    fill(
      hat,
      face,
      reverse
        ? [
            "........",
            "........",
            ".......h",
            ".I....h.",
            ".h..h.h.",
            "m...H...",
            "m...m.h.",
            "....H.m.",
          ]
        : [
            "...a....",
            "I.W.G...",
            "hWWWWa..",
            ".WfW....",
            ".WWI....",
            "..j..y..",
            "..f.....",
            "..j.....",
          ],
    );
  }
  const body = inside([16, 16], [8, 12, 4], "i"),
    coat = sides([16, 32], [8, 12, 4]);
  fill(body, "front", [
    "tpiwwipt",
    "piwyjwip",
    "wwiyaiww",
    "iwwfgwwi",
    "iwiyjiwi",
    "cwifgiwc",
    "iwajygwi",
    "fgaaaagf",
    "aagggaaa",
    "jaggvgaf",
    "gcaggwig",
    "gwagfiwg",
  ]);
  fill(body, "back", [
    "MmHhhHmM",
    "mHIhhIHm",
    "HHIhhIHH",
    "mhhIhhHm",
    "mHhIhHHm",
    "MHhhhHHM",
    "mHHhmHhm",
    "dgagggad",
    "fgaggaaf",
    "aguwwuga",
    "giahigig",
    "gigwigig",
  ]);
  fill(coat, "front", [
    ".m....m.",
    ".h....I.",
    "hI....Ih",
    "hm....mH",
    "h.....I.",
    "m.....H.",
    "H....w..",
    "....wfw.",
    "...a.wg.",
    "..g..j..",
    ".g...f..",
    "g....j.g",
  ]);
  fill(coat, "back", [
    ".hHHHHh.",
    "..hIhH..",
    ".h.I.hH.",
    ".hI.hh..",
    ".hI..h..",
    ".hIhIh..",
    "..HhHH..",
    ".ggwWgg.",
    ".aWywWg.",
    "..aWwa..",
    "..g..g..",
    ".f....f.",
  ]);
  for (const which of [0, 1]) {
    const arm = inside(which ? [40, 16] : [32, 48], [3, 12, 4], "i");
    const sleeve = sides(which ? [40, 32] : [48, 48], [3, 12, 4]);
    const leg = inside(which ? [0, 16] : [16, 48], [4, 12, 4], "i");
    const skirt = sides(which ? [0, 32] : [0, 48], [4, 12, 4]);
    const flip = !!which;
    fill(
      body,
      flip ? "right" : "left",
      [
        "ptpp",
        "pppi",
        "wiww",
        "iwiw",
        "wiwi",
        "cwwi",
        "icwi",
        "ggga",
        "aaag",
        "fgag",
        "giii",
        "gwii",
      ],
      flip,
    );
    fill(arm, "top", Array(4).fill("ppp"));
    fill(
      arm,
      "front",
      ["ppp", "Ppp", "www", "igf", "wwi", "iww", "iww", "iwi", "wyw", "ijy", "ppp", "ppt"],
      flip,
    );
    fill(
      arm,
      "back",
      ["ppp", "tpt", "www", "gaf", "iwc", "iwi", "wwi", "iwi", "wyw", "ifi", "ptp", "ppt"],
      flip,
    );
    fill(arm, "bottom", Array(4).fill("ptp"));
    for (const edge of ["right", "left"]) {
      fill(
        arm,
        edge,
        [
          "pppt",
          "pppp",
          "wiww",
          "afgg",
          "iwwi",
          "iwiw",
          "iwiw",
          "iigw",
          "iwyw",
          "fjjf",
          "pptt",
          "ptpp",
        ],
        flip,
      );
      fill(
        sleeve,
        edge,
        [
          "....",
          "....",
          "wiiw",
          "fygg",
          "...a",
          "....",
          "...w",
          "..f.",
          ".yw.",
          "...f",
          "....",
          "....",
        ],
        flip,
      );
      fill(
        leg,
        edge,
        [
          "gaii",
          "gwiw",
          "gwiw",
          "gwic",
          "gwwi",
          "gwii",
          "iiwi",
          "ifgw",
          "icfj",
          "pppt",
          "gypg",
          "qiqi",
        ],
        flip,
      );
      fill(
        skirt,
        edge,
        [
          "gc..",
          "gw..",
          "g..w",
          "...w",
          "i..w",
          "i..w",
          "i..w",
          "i.w.",
          "..f.",
          "....",
          "....",
          "....",
        ],
        flip,
      );
    }
    fill(
      sleeve,
      "front",
      ["...", "...", "iwI", "gay", "...", "...", "...", "..g", ".wy", "fff", "i..", "..."],
      flip,
    );
    fill(
      leg,
      "front",
      which
        ? [
            "iwag",
            "iwag",
            "iwgg",
            "iwgg",
            "iagg",
            "wagg",
            "kagg",
            "yggG",
            "ffjy",
            "tppt",
            "agyw",
            "qwif",
          ]
        : [
            "giwi",
            "giwi",
            "giwi",
            "gwii",
            "gwiw",
            "gwiw",
            "iiwi",
            "ifyw",
            "jfyf",
            "ptpp",
            "ygaw",
            "wiwq",
          ],
    );
    fill(
      leg,
      "back",
      [
        "giwi",
        "giwi",
        "giwi",
        "gwii",
        "gwiw",
        "gwiw",
        "iiwi",
        "ifyw",
        "jfyf",
        "ptpp",
        "ygaw",
        "wiwq",
      ],
      flip,
    );
    fill(leg, "bottom", Array(4).fill("qqqq"));
    fill(
      skirt,
      "front",
      [
        "..wg",
        "..wg",
        "...g",
        "...w",
        "...w",
        "...i",
        "...i",
        "..ww",
        "..yf",
        "....",
        "....",
        "....",
      ],
      flip,
    );
  }
  sheet.save("skin.png");
}
