export interface HouseSpec {
  width: number;
  depth: number;
  height: number;
  style: "starter" | "cottage" | "chalet" | "modern" | "sakura";
  chimney: boolean;
  skylight: boolean;
  garden: boolean;
  balcony: boolean;
}

export interface HouseVoxel {
  x: number;
  y: number;
  z: number;
  block: string;
}

const palettes = {
  starter: {
    deck: "oak_planks",
    frame: "oak_log",
    base: "oak_planks",
    wall: "oak_planks",
    glass: "glass",
    roof: "oak_planks",
    trim: "oak_planks",
    lamp: "oak_log",
  },
  cottage: {
    deck: "oak_planks",
    frame: "oak_log",
    base: "stone_bricks",
    wall: "white_terracotta",
    glass: "glass",
    roof: "bricks",
    trim: "dark_oak_planks",
    lamp: "shroomlight",
  },
  chalet: {
    deck: "spruce_planks",
    frame: "spruce_log",
    base: "cobblestone",
    wall: "spruce_planks",
    glass: "white_stained_glass",
    roof: "snow_block",
    trim: "dark_oak_planks",
    lamp: "shroomlight",
  },
  modern: {
    deck: "birch_planks",
    frame: "polished_deepslate",
    base: "polished_andesite",
    wall: "white_concrete",
    glass: "light_blue_stained_glass",
    roof: "smooth_quartz",
    trim: "white_concrete",
    lamp: "sea_lantern",
  },
  sakura: {
    deck: "cherry_planks",
    frame: "cherry_log",
    base: "polished_deepslate",
    wall: "cherry_planks",
    glass: "white_stained_glass",
    roof: "deepslate_tiles",
    trim: "dark_oak_planks",
    lamp: "shroomlight",
  },
};

// Each horizontal slice grows outward from blocks resting on the completed slice below.
// A disconnected detail is a design error, never an instruction to place against air.
function placementOrder(layers: Map<number, HouseVoxel>[], width: number): HouseVoxel[] {
  const plan: HouseVoxel[] = [];
  for (const [y, layer] of layers.entries()) {
    const queue: number[] = [];
    const queued = new Set<number>();
    function visit(key: number) {
      if (!queued.has(key) && layer.has(key)) {
        queued.add(key);
        queue.push(key);
      }
    }
    for (const key of layer.keys()) if (!y || layers[y - 1]!.has(key)) visit(key);
    for (const key of queue) {
      const voxel = layer.get(key)!;
      plan.push(voxel);
      if (voxel.x > 0) visit(key - 1);
      if (voxel.x < width - 1) visit(key + 1);
      visit(key - width);
      visit(key + width);
    }
    if (queued.size !== layer.size) throw new Error("Unsupported house detail on layer " + y);
  }
  return plan;
}

/** Local axes include the eaves and courtyard. The front door faces +Z. */
export function designHouse(spec: HouseSpec): HouseVoxel[] {
  const { width: w, depth: d, height: h, style } = spec;
  if (
    ![w, d, h].every(Number.isInteger) ||
    w < 7 ||
    w > 25 ||
    d < 7 ||
    d > 25 ||
    h < 6 ||
    h > 20 ||
    !Object.hasOwn(palettes, style)
  )
    throw new RangeError("House dimensions must be 7–25 × 7–25 × 6–20 with a known style.");
  const palette = palettes[style];
  const starter = style === "starter",
    modern = style === "modern",
    sakura = style === "sakura",
    chalet = style === "chalet";
  const top = h - 1,
    front = d - (d >= 13 ? 4 : 3),
    left = Math.floor((w - 1) / 2),
    right = w - 1 - left;
  const layers = Array.from({ length: h }, () => new Map<number, HouseVoxel>());
  function put(x: number, y: number, z: number, block: string) {
    layers[y]!.set(x + z * w, { x, y, z, block });
  }
  const open = (x: number, y: number, z: number) => layers[y]!.delete(x + z * w);
  const fromDoor = (x: number) => Math.max(0, left - x, x - right);
  const inset = starter ? 1 : 0;
  const rise = modern ? 1 : Math.min(top - 3, left - inset, Math.round(h * (chalet ? 0.45 : 0.33)));
  const eave = top - rise;
  const roofFront = front + (starter || (spec.balcony && eave < 6) ? 0 : 1);
  const halfDepth = Math.floor(roofFront / 2);

  // Cottage gable, crossing alpine ridges, an offset modern clerestory, and
  // a hipped tile roof with lifted corners on the cherry pavilion.
  function roofAt(x: number, z: number) {
    const edge = Math.min(x, w - 1 - x);
    const end = Math.min(z, roofFront - z);
    const gable = (edge - inset) / (left - inset);
    if (modern) return x < Math.ceil(w * 0.4) ? top : eave;
    if (chalet)
      return eave + Math.round(rise * Math.max(end / halfDepth, Math.max(0, 2 * gable - 1)));
    if (sakura) {
      const slope = Math.min(edge, end) / Math.min(left, halfDepth);
      return eave + (edge + end === 0 ? 1 : Math.round(rise * slope));
    }
    return eave + Math.round(rise * gable);
  }

  function wall(x: number, y: number, z: number) {
    const facade = z === front || z === 1;
    const bay = facade ? Math.min(x - 1, w - 2 - x) : Math.min(z - 1, front - z);
    const portal = z === front && fromDoor(x) === 0;
    const post =
      bay === 0 ||
      (z === front && w >= 9 && fromDoor(x) === 1) ||
      (!portal && bay % 4 === 0 && !modern);
    if (portal && y <= 2) return;
    if (portal && y === 3) return palette.lamp;
    if (post) return y === 1 && !starter ? palette.base : palette.frame;
    if (y === 1 && !modern) return palette.base;
    if (y % 4 === 0) return palette.trim;
    if (modern) return x === 2 && facade ? palette.deck : palette.glass;
    if (y % 4 === 1) return palette.wall;
    if (style === "cottage" && bay % 4 === 3 && !portal) return palette.wall;
    return palette.glass;
  }

  // A complete deck also makes the build order independent of the material beneath it.
  for (let z = 0; z < d; z++)
    for (let x = 0; x < w; x++) {
      const border = x === 0 || x === w - 1 || z === 0 || z === d - 1;
      const path = z >= front && fromDoor(x) <= (w >= 11 ? 1 : 0);
      const wallDistance = Math.min(x - 1, w - 2 - x),
        endDistance = Math.min(z - 1, front - z);
      const inlay =
        !starter &&
        wallDistance > 0 &&
        endDistance > 0 &&
        wallDistance % 7 === 1 &&
        endDistance % 7 === 1;
      put(x, 0, z, inlay ? palette.lamp : path || border ? palette.base : palette.deck);
      if (spec.garden && z > front + 1 && !path && x > 0 && x < w - 1) {
        put(x, 0, z, "moss_block");
        put(x, 1, z, (x + z) % 3 === 0 ? "moss_block" : (x + z) % 2 ? "poppy" : "oxeye_daisy");
      }
    }
  for (let z = inset; z <= roofFront; z++)
    for (let x = inset; x < w - inset; x++) {
      const yTop = roofAt(x, z);
      const inWall =
        x >= 1 &&
        x < w - 1 &&
        z >= 1 &&
        z <= front &&
        (x === 1 || x === w - 2 || z === 1 || z === front);
      if (inWall)
        for (let y = 1; y < yTop; y++) {
          const material = wall(x, y, z);
          if (material) put(x, y, z, material);
        }
      // Fill the underside of a step down to the adjacent roof face. No diagonal-only seams.
      const low = Math.min(
        yTop,
        roofAt(Math.max(inset, x - 1), z),
        roofAt(Math.min(w - 1 - inset, x + 1), z),
        roofAt(x, Math.max(inset, z - 1)),
        roofAt(x, Math.min(roofFront, z + 1)),
      );
      const glazed =
        spec.skylight &&
        fromDoor(x) <= (w >= 11 ? 1 : 0) &&
        z >= 2 &&
        z <= Math.min(front - 1, Math.max(3, Math.floor(front / 2)));
      const verge = style === "cottage" && (z === 0 || z === roofFront);
      for (let y = low; y <= yTop; y++) {
        const surface = y === yTop && !verge ? palette.roof : palette.trim;
        put(x, y, z, glazed ? "glass" : surface);
      }
    }

  // A small oak-framed dormer on the cottage's right slope.
  if (style === "cottage" && w >= 11 && front >= 8 && rise >= 3) {
    const mid = Math.floor(front / 2);
    for (let x = w - 4; x <= w - 2; x++)
      for (let z = mid - 1; z <= mid + 1; z++) {
        const cap = eave + (z === mid ? 3 : 2);
        for (let y = roofAt(x, z); y <= cap; y++) {
          const face = z === mid ? "glass" : palette.frame;
          put(x, y, z, y === cap ? (x === w - 2 ? palette.trim : palette.roof) : face);
        }
      }
  }

  // Lit porch columns, low stone buttresses, and the charcoal band below the second eave.
  if (!starter) {
    for (const x of [1, w - 2]) {
      for (let y = 1; y < eave; y++)
        put(x, y, front + 1, y === 1 ? palette.base : y === 2 ? palette.lamp : palette.frame);
    }
    if (chalet || sakura) {
      for (const x of [0, w - 1])
        for (let z = 1; z <= front; z += 4) {
          put(x, 1, z, palette.base);
          if (chalet) put(x, 2, z, "mossy_cobblestone");
        }
    }
    if (sakura) {
      for (const x of [0, w - 1])
        for (const z of [0, roofFront]) {
          put(x, eave - 1, z, palette.lamp);
          put(x, eave - 1, z === 0 ? 1 : roofFront - 1, palette.trim);
        }
    }
    if (sakura && eave >= 6) {
      const y = eave - 3;
      for (let x = 0; x < w; x++)
        for (const z of [0, front + 1]) {
          if (z > 0 && spec.balcony && y <= 5 && fromDoor(x) <= 3) continue;
          put(x, y, z, palette.roof);
        }
      for (let z = 1; z <= front; z++) for (const x of [0, w - 1]) put(x, y, z, palette.roof);
    }
    if (modern) {
      for (let x = 1; x < w - 1; x++) put(x, 3, front + 1, palette.roof);
      for (let y = 1; y < eave; y++)
        put(w - 2, y, front + 1, y === 2 ? palette.lamp : palette.deck);
      for (let z = 3; z < front - 1; z += 3)
        for (let y = 1; y < eave; y++) put(w - 1, y, z, y % 4 === 0 ? palette.roof : palette.deck);
    }
  }

  if (spec.chimney) {
    for (let y = 1; y <= top; y++) put(w - 2, y, 1, y === top ? "stone_bricks" : "bricks");
  }
  if (spec.balcony) {
    const side = Math.min(3, left - 1);
    // Low builds have an open roof terrace. Taller ones also get a walk-out loft.
    for (let x = left - side; x <= right + side; x++) {
      for (let z = front + 1; z < d; z++) {
        put(x, 3, z, palette.deck);
        if (fromDoor(x) === side || z === d - 1)
          put(x, 4, z, fromDoor(x) === side ? palette.frame : palette.glass);
      }
    }
    if (eave >= 6 && front >= 7) {
      for (let x = left - side + 1; x <= right + side - 1; x++)
        for (let z = front - 2; z < front; z++) put(x, 3, z, palette.deck);
      for (let x = left; x <= right; x++) for (let y = 4; y <= 5; y++) open(x, y, front);
      put(left - side + 1, 1, front - 4, palette.deck);
      put(left - side + 1, 1, front - 3, palette.deck);
      put(left - side + 1, 2, front - 3, palette.deck);
    } else {
      // Outside steps fit even when a second doorway would cut through the ridge.
      // Keep the actual flowers of an existing garden. Three consecutive
      // cells on this row contain at most two flowers (every third is moss).
      // The two outer cells across the path are clear even at minimum depth,
      // away from the porch columns, door and stair landing.
      const displaced: string[] = [];
      for (let step = 1; step <= 3; step++) {
        const x = left - side - 2 + step;
        const plant = layers[1]!.get(x + (d - 1) * w)?.block;
        if (plant === "poppy" || plant === "oxeye_daisy") displaced.push(plant);
        for (let y = 1; y <= step; y++) put(x, y, d - 1, palette.deck);
        for (let y = step + 1; y <= 4; y++) open(x, y, d - 1);
      }
      for (const [i, flower] of displaced.entries()) {
        const z = d - 1 - i;
        if (z <= front || layers[1]!.has(w - 1 + z * w))
          throw new Error("No clear planting space beside the balcony");
        put(w - 1, 0, z, "moss_block");
        put(w - 1, 1, z, flower);
      }
    }
  }
  return placementOrder(layers, w);
}
