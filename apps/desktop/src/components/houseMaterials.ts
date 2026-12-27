// Original 16 × 16 material tiles, generated locally with no game assets or network requests.
type Pattern =
  "board" | "log" | "brick" | "rubble" | "glass" | "moss" | "lamp" | "flower" | "plain";
type Material = readonly [chinese: string, color: string, pattern: Pattern];

const materials = new Map<string, Material>(
  Object.entries({
    oak_planks: ["橡木木板", "#cf9c5c", "board"],
    oak_log: ["橡木原木", "#82603d", "log"],
    spruce_planks: ["云杉木板", "#96613e", "board"],
    spruce_log: ["云杉原木", "#583f32", "log"],
    dark_oak_planks: ["深色橡木木板", "#67412e", "board"],
    dark_oak_log: ["深色橡木原木", "#44332a", "log"],
    cherry_planks: ["樱花木板", "#f2b5ae", "board"],
    cherry_log: ["樱花原木", "#61404d", "log"],
    birch_planks: ["白桦木板", "#edd59e", "board"],
    birch_log: ["白桦原木", "#ebe7dc", "log"],
    stone_bricks: ["石砖", "#a29da1", "brick"],
    cobblestone: ["圆石", "#9e9992", "rubble"],
    mossy_cobblestone: ["苔石", "#969681", "rubble"],
    polished_andesite: ["磨制安山岩", "#abaeb1", "plain"],
    bricks: ["红砖块", "#b15b42", "brick"],
    terracotta: ["陶瓦", "#b8775e", "plain"],
    white_terracotta: ["白色陶瓦", "#eed7c7", "plain"],
    white_concrete: ["白色混凝土", "#fbf9ed", "plain"],
    smooth_quartz: ["平滑石英块", "#fff6ea", "plain"],
    deepslate_tiles: ["深板岩瓦", "#4a4857", "brick"],
    polished_deepslate: ["磨制深板岩", "#656475", "plain"],
    blackstone: ["黑石", "#453e4f", "rubble"],
    snow_block: ["雪块", "#e6f5fd", "plain"],
    shroomlight: ["菌光体", "#ffad56", "lamp"],
    sea_lantern: ["海晶灯", "#a0e7d6", "lamp"],
    glass: ["玻璃", "#9fdef3", "glass"],
    light_blue_stained_glass: ["淡蓝色染色玻璃", "#65c3ff", "glass"],
    white_stained_glass: ["白色染色玻璃", "#e1f6fd", "glass"],
    pink_stained_glass: ["粉红色染色玻璃", "#f9b7cf", "glass"],
    grass_block: ["草方块", "#88ae58", "moss"],
    moss_block: ["苔藓块", "#7c9948", "moss"],
    poppy: ["虞美人", "#f44637", "flower"],
    oxeye_daisy: ["滨菊", "#fffcfe", "flower"],
  } as const),
);

export function material(block: string): Material {
  return materials.get(block) ?? [block, "#b2a7a1", "plain"];
}

export function materialName(block: string, chinese: boolean) {
  return chinese ? material(block)[0] : block.replaceAll("_", " ");
}

export function makeTile(block: string, top: boolean, shade: number) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 16;
  const ctx = tile.getContext("2d")!;
  const [, color, pattern] = material(block);
  let seed = 733;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const fill = (x: number, y: number, w: number, h: number, paint: string) => {
    ctx.fillStyle = paint;
    ctx.fillRect(x, y, w, h);
  };
  const noise = (count: number, grain: number, streak = 1) => {
    for (let i = 0; i < count; i++) {
      const dark = random() > 0.5;
      fill(
        Math.floor(random() * 16),
        Math.floor(random() * 16),
        streak,
        1,
        "rgba(" + (dark ? "42,24,48," : "255,249,221,") + grain * random() + ")",
      );
    }
  };
  if (pattern === "flower") {
    fill(7, 5, 2, 11, "#689141");
    fill(4, 10, 4, 2, "#8fc44e");
    fill(9, 8, 4, 2, "#4f8839");
    fill(5, 1, 6, 7, color);
    fill(3, 3, 10, 3, color);
    fill(7, 3, 3, 3, "#ffb632");
    fill(4, 6, 3, 1, "#df6b4b");
    return tile;
  }
  if (pattern === "glass") {
    fill(0, 0, 16, 16, color + "85");
    for (const x of [0, 15]) {
      fill(x, 0, 1, 16, color);
      fill(0, x, 16, 1, color);
    }
    for (let i = 0; i < 5; i++) {
      fill(3 + i, 7 - i, 1, 1, "#ffffffd0");
      fill(8 + i, 12 - i, 1, 1, "#ffffff7f");
    }
    return tile;
  }
  fill(0, 0, 16, 16, color);
  switch (pattern) {
    case "log":
      if (top) {
        fill(1, 1, 14, 14, "#e0ad73");
        for (const i of [2, 4, 6]) {
          ctx.strokeStyle = "#b57f52";
          ctx.strokeRect(i + 0.5, i + 0.5, 15 - 2 * i, 15 - 2 * i);
        }
      } else {
        for (let i = 0; i < 16; i += 2) {
          fill(i, 0, 1, 16, "#20192441");
          fill(i, Math.floor(random() * 12), 1, 5, "#170c1945");
          fill(i + 1, Math.floor(random() * 12), 1, 4, "#fff0bc35");
        }
      }
      noise(75, 0.13);
      break;
    case "brick":
    case "board": {
      const h = pattern === "board" || block === "bricks" ? 4 : 8;
      const w = pattern === "board" ? 16 : 8;
      const joint = block === "bricks" ? "#ffe8d07a" : "#1b0e244c";
      for (let y = 0; y < 16; y += h) {
        fill(0, y, 16, 1, joint);
        fill(0, y + 1, 16, 1, "#fff4d72e");
        for (let x = (((y / h) % 2) * w) / 2; x < 16; x += w) fill(x, y, 1, h, joint);
      }
      noise(60, 0.15, pattern === "board" ? 4 : 2);
      break;
    }
    case "rubble":
      fill(0, 0, 16, 16, "#2116276a");
      for (let y = 0; y < 16; y += 4) {
        for (let x = y % 8 ? -3 : 0; x < 16; x += 6) {
          fill(x, y, 5, 3, color);
          fill(x + 1, y, 3, 1, "#fffcf73b");
          if (block === "mossy_cobblestone" && random() > 0.58) fill(x, y + 1, 4, 3, "#698144be");
        }
      }
      noise(130, 0.22);
      break;
    case "lamp":
      fill(1, 1, 14, 14, "#fffcddcb");
      fill(3, 3, 10, 10, "#fffee9");
      if (block === "shroomlight") noise(80, 0.24, 3);
      break;
    default:
      if (pattern === "moss") {
        noise(260, 0.34, 2);
        if (block === "grass_block" && !top) {
          fill(0, 4, 16, 12, "#946441");
          for (let i = 0; i < 16; i++) fill(i, 4, 1, Math.floor(random() * 4), color);
          noise(140, 0.35);
        }
      } else noise(120, 0.075);
  }
  fill(0, 0, 16, 1, "#fff5de20");
  fill(0, 15, 16, 1, "#28193228");
  if (pattern !== "lamp") {
    fill(
      0,
      0,
      16,
      16,
      shade > 1 ? "rgba(255,242,196," + (shade - 1) + ")" : "rgba(20,17,39," + (1 - shade) + ")",
    );
  }
  return tile;
}
