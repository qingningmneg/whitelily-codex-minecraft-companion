// Bloom, an original per-part costume for the Java player rig.
// Authoring coordinates are in 1/16 block units. +Y points down, -Z faces the viewer.
const { sin, cos, atan2, hypot, abs, PI } = Math;
const R = PI / 180;
const sides = [-1, 1];
const limb = (s) => (s > 0 ? "left" : "right");
const zero = [0, 0, 0];
function turn([x, y, z], a) {
  return [cos(a) * x + sin(a) * z, y, cos(a) * z - sin(a) * x];
}
function yawRoll(y, z) {
  // Decompose Ry(y) Rz(z) as Mojang's Rz Ry Rx.
  return [
    atan2(sin(y) * sin(z), cos(y)) / R,
    Math.asin(sin(y) * cos(z)) / R,
    atan2(sin(z), cos(y) * cos(z)) / R,
  ];
}
export function author(part) {
  const box = (name, bone, mat, center, size, rotation = zero) =>
    part(name, bone, center, rotation)(mat, zero, size);
  function strand(name, bone, mat, a, b, w, d, end = 0.0) {
    const [x, y, z] = b.map((v, i) => v - a[i]);
    const length = hypot(x, y, z) + 0.1;
    const draw = part(name, bone, a, [atan2(z, hypot(x, y)) / R, 0, -atan2(x, y) / R]);
    if (!end) draw(mat, [0, length / 2 - 0.03, 0], [w, length, d]);
    else {
      draw(mat, [0, (length - end) * 0.5 - 0.03, 0], [w, length - end, d]);
      draw(mat, [0.08 * w, length - end * 0.63, -0.012], [w * 0.69, end * 0.82, d * 0.87]);
      draw(mat, [0.15 * w, length - end * 0.16, 0.015], [w * 0.35, end * 0.44, d * 0.7]);
    }
  }
  function lily(name, bone, location, scale, yaw, lean = -8) {
    const a = yaw * R;
    const v = (x, y, z) =>
      turn([x * scale, y * scale, z * scale], a).map((n, i) => n + location[i]);
    const dims = (x, y, z) => [x * scale, y * scale, z * scale];
    for (let i = 0; i < 6; i++) {
      const angle = (lean + 180 + i * 60) * R;
      const f = i % 2 === 0 ? 1 : 0.87;
      const center = v(0, 0, i % 2 === 0 ? -0.025 : 0.045);
      const draw = part(name + "_petal" + i, bone, center, yawRoll(a, angle));
      draw("petal", dims(0, 0.31 * f, -0.065), dims(0.41, 0.56 * f, 0.21));
      draw("petal", dims(0, 0.63 * f, -0.14), dims(0.65, 0.5 * f, 0.23));
      draw("petal", dims(0.023, 0.92 * f, -0.24), dims(0.42, 0.3 * f, 0.18));
      draw("petal", dims(0.04, 1.1 * f, -0.28), dims(0.22, 0.18 * f, 0.15));
    }
    const central = part(name + "_pollen", bone, location, [0, yaw, 0]);
    central("litgold", dims(0, 0, -0.205), dims(0.34, 0.35, 0.2));
    for (let i = 0; i < 6; i++) {
      const x = cos((i * PI) / 3) * 0.213,
        y = sin((i * PI) / 3) * 0.213;
      central(i % 2 ? "gold" : "litgold", dims(x, y, -0.29), dims(0.1, 0.11, 0.28));
    }
    central("gold", dims(0, 0, -0.42), dims(0.15, 0.13, 0.21));
    for (const [i, deg] of [226, 73, 140, 304].entries()) {
      const draw = part(name + "_leaf" + i, bone, v(0, 0, 0.19), yawRoll(a, (deg + lean) * R));
      draw(i % 2 ? "moss" : "leaf", dims(0, 0.79, 0), dims(0.36, 1.28, 0.15));
      draw("leaf", dims(0.04, 1.365, -0.01), dims(0.18, 0.5, 0.14));
      draw("litgold", dims(0.01, 0.88, -0.09), dims(0.052, 0.9, 0.05));
    }
  }
  function pendant(id, bone, x, y, z, h) {
    const draw = part("drop_" + id, bone, [x, y, z], [0, 0, -4]);
    draw("gold", [0, h * 0.43, 0], [0.125, h * 0.94, 0.125]);
    for (const t of [0.19, 0.56, 0.91])
      draw(t < 0.2 ? "moss" : "litgold", [0, h * t, 0], [0.25, 0.25, 0.25]);
    draw("gold", [0, h - 0.1, 0], [0.25, 0.5, 0.25]);
    draw("litgold", [0, h + 0.21, 0], [0.125, 0.27, 0.125]);
  }
  // Slightly inset jaw, peach ear lobes and a continuous painted front plane.
  const h = part("portrait", "head", zero);
  h("face", [0, -3.65, -0.22], [7, 7, 6.5]);
  h("skin", [0, -0.175, -0.18], [5.375, 0.375, 5.825]);
  h("mid", [0, -4.79, 0.41], [7.75, 6, 6.9]);
  h("hair", [0, -7.44, -0.04], [7.5, 1.375, 7.5]);
  h("light", [0, -8.095, 0.13], [6.25, 0.625, 5.75]);
  h("hair", [0, -6.23, -3.68], [7.625, 2.5, 0.875]);
  h("mid", [0, -3.33, 3.56], [7.5, 6.94, 1.25]);
  // Overlapping tapered nape pieces bridge the head and body when turning.
  for (let i = -2; i <= 2; i++) {
    const extent = 7.44 - 0.69 * abs(i);
    const mat = i === 0 ? "hair" : abs(i) === 1 ? "hair" : "mid";
    const start = [i * 1.2, -6.82 + 0.16 * abs(i), 3.76 - 0.095 * abs(i)];
    strand(
      "nape_" + (i + 2),
      "head",
      mat,
      start,
      [i * 1.53, extent - 6.57, 4.23 - 0.166 * abs(i)],
      1.67,
      0.74,
      1.88,
    );
  }
  h("hair", [0, -6.83, 3.82], [6.76, 0.64, 1.05]);
  for (const s of sides) {
    strand(
      "sweep_" + limb(s),
      "head",
      "hair",
      [s * 0.36, -7.87, 3.51],
      [s * 2.76, -0.3, 4.13],
      1.06,
      0.61,
      1.54,
    );
  }
  for (const s of sides) {
    h("skin", [s * 3.54, -2.01, -1.54], [0.65, 1.48, 0.85]);
    h("gold", [s * 3.73, -1.42, -1.93], [0.26, 0.32, 0.23]);
    const p = part("temple_" + limb(s), "head", [s * 3.52, -7.23, 0.15], [0, s * 2, -s * 3]);
    p("hair", [s * 0.23, 2.68, 0.2], [1, 5.56, 5.65]);
    p("mid", [s * 0.12, 5.89, 1.28], [1, 2.27, 4]);
    p("hair", [s * 0.31, 4.01, -2.41], [0.64, 3.96, 1.17]);
    p("shadow", [s * 0.29, 4.8, 2.92], [0.875, 4.82, 1.31]);
    const crown = part("crown_" + limb(s), "head", [0, -8.1, 0]);
    crown("hair", [2.85 * s, 0.28, 0], [1.56, 0.79, 6.77]);
    crown("mid", [3.69 * s, 0.86, -0.12], [0.79, 1.32, 5.96]);
    crown("hair", [3.92 * s, 1.8, -0.17], [0.55, 1.7, 4.2]);
    strand(
      "earlock_" + limb(s),
      "head",
      "light",
      [s * 3.4, -5.52, -3.17],
      [s * 3.15, 0.66, -3.05],
      0.87,
      1.03,
      1.35,
    );
    strand(
      "wisp_" + limb(s),
      "head",
      "mid",
      [s * 3.38, -3.18, -2.7],
      [s * 3.72, -0.05, -2.24],
      0.39,
      0.43,
      0.78,
    );
  }
  // Staggered blocks form a quiet straight fringe, with space for the two eyes.
  // The locks overlap across the forehead. The outer layers wrap around the temples.
  const fringe = part("fringe", "head", zero);
  const lock = (x, top, tip, z, w, d, mat = "hair") =>
    fringe(mat, [x, (top + tip) / 2, z], [w, tip - top, d]);
  // Shorter tiers on the crown soften the transition to the vertical bangs.
  lock(-0.28, -8.82, -7.87, -0.46, 3.65, 4.21, "light");
  lock(0.03, -8.62, -7.72, -0.04, 5.36, 6.17, "hair");
  lock(0.1, -7.85, -3.72, -3.75, 6.34, 1.06);
  lock(0, -8.42, -6.2, -3.13, 3.65, 1.48, "light");
  lock(-1.12, -8.13, -3.32, -4.14, 1.61, 0.72, "hair");
  lock(-2.08, -7.74, -3.02, -4.19, 1.15, 0.79, "hair");
  lock(-2.99, -6.98, -2.65, -3.93, 1.15, 1.24, "light");
  lock(-3.78, -5.91, -2.18, -3.55, 0.82, 1.16, "hair");
  lock(0.06, -8.35, -2.97, -4.23, 1.49, 0.82, "light");
  lock(0.25, -6.86, -2.12, -4.43, 1.17, 0.69, "hair");
  lock(1.12, -8.09, -3.56, -4.14, 1.18, 0.78, "hair");
  lock(2.06, -7.64, -3.12, -4.03, 1.32, 0.93, "light");
  lock(2.83, -6.89, -2.59, -4.18, 1.01, 0.72, "hair");
  lock(3.62, -6.18, -2.27, -3.72, 1.09, 1.16, "hair");
  for (const s of sides) {
    lock(3.72 * s, -3.64, -0.84, -3.11, 0.89, 1.78, "mid");
    lock(3.29 * s, -2.43, -0.2, -3.55, 0.9, 1.18, "hair");
    lock(2.91 * s, -1.19, 0.4, -3.57, 0.61, 0.78, "light");
    lock(4.04 * s, -6.83, -2.74, -2.18, 0.74, 1.59, "hair");
    lock(4.15 * s, -5.27, -1.12, -0.78, 0.59, 1.47, "mid");
    lock(4.01 * s, -4.86, -0.52, 1.3, 0.73, 1.83, "hair");
  }
  lily("hairpin", "head", [3.87, -5.16, -4.24], 1.57, -36, -5);
  lily("hairpin_small", "head", [4.58, -4.38, -2.46], 1.19, -65, 12);
  lily("hairpin_bud", "head", [-4.37, -3.76, -3.18], 0.92, 68, 23);
  pendant("chime_a", "head", 4.34, -4.53, -3.99, 2.85);
  pendant("chime_b", "head", 4.64, -3.87, -2.24, 2.07);
  function quatrefoil(name, bone, at, scale, rot = zero) {
    const f = part(name, bone, at, rot);
    for (const s of sides) {
      f("litgold", [s * 0.323 * scale, 0, 0], [0.4 * scale, 0.29 * scale, 0.2]);
      f("litgold", [0, s * 0.323 * scale, 0], [0.29 * scale, 0.4 * scale, 0.2]);
    }
    f("gold", [0, 0, -0.07], [0.32 * scale, 0.32 * scale, 0.25]);
  }
  // Neck and fitted high collar. Outer bodice has separate overlapping ivory pleats.
  const b = part("dress", "body", zero);
  b("shadow", [0, 0.43, 1.14], [7.36, 2.93, 2.39]);
  b("skin", [0, 0.72, -0.05], [2.85, 2.25, 2.75]);
  b("skin", [0, 2.19, 0.05], [7, 2.13, 3.53]);
  b("ivory", [0, 0.98, -0.36], [3.29, 1.99, 3.42]);
  b("moss", [0, 1.28, -0.31], [3.37, 0.53, 3.68]);
  quatrefoil("choker", "body", [0, 1.27, -2.25], 0.87);
  b("ivory:bodice", [0, 4.62, -0.082], [6.5, 5.87, 3.875]);
  b("ivory", [0, 7.4, 0], [5.65, 2.21, 3.76]);
  b("dark:sash", [0, 8.22, 0.034], [6, 1.88, 4.15]);
  b("sage:sash", [0, 8.22, -0.023], [6.17, 1.1, 4.28]);
  for (const s of sides) {
    strand(
      "bodice_" + limb(s),
      "body",
      "ivory",
      [s * 2.07, 1.99, -1.48],
      [s * 1.74, 7.22, -1.83],
      2.34,
      1.06,
    );
  }
  quatrefoil("brooch_mid", "body", [0, 4.91, -2.14], 0.88);
  quatrefoil("brooch_lower", "body", [0, 6.5, -2.16], 1.03);
  lily("brooch", "body", [0, 3.25, -2.38], 0.74, 0, -9);
  // Attach the hair falling below the neck to the torso so glancing upwards does not lift it.
  for (const s of sides) {
    const k = limb(s);
    const braid = part("hair_braid_" + k, "body", [s * 2.62, -0.29, -2.79], [1.9, 0, s * 3.3]);
    braid("mid", [0, 1.84, 0], [1.32, 4.54, 1.22]);
    braid("hair", [-s * 0.26, 3.42, -0.24], [1.16, 2.24, 1.04]);
    braid("light", [-s * 0.53, 4.99, -0.29], [1.17, 2.53, 1.06]);
    braid("mid", [-s * 0.38, 6.53, -0.17], [1.07, 2.08, 0.91]);
    braid("hair", [-s * 0.08, 7.73, -0.04], [1.14, 1.64, 1.01]);
    braid("hair", [s * 0.16, 8.66, 0.06], [0.91, 1.15, 0.85]);
    braid("light", [s * 0.25, 9.5, -0.05], [0.63, 0.98, 0.5]);
    strand(
      "hair_back_side_" + k,
      "body",
      "mid",
      [s * 3.38, -1.43, 2.19],
      [s * 4.21, 10.67, 3.94],
      1.32,
      1.28,
      2.13,
    );
    strand(
      "hair_back_flare_" + k,
      "body",
      "hair",
      [s * 2.61, -0.55, 3.16],
      [s * 3.46, 11.13, 4.6],
      1.64,
      1.09,
      1.78,
    );
    strand(
      "hair_back_lock_" + k,
      "body",
      "hair",
      [s * 1.87, -0.73, 3.33],
      [s * 2.26, 9.48, 4.56],
      1.55,
      1.25,
      1.41,
    );
    strand(
      "hair_back_wisp_" + k,
      "body",
      "light",
      [s * 3.2, -1.45, 2.87],
      [s * 4.65, 7.71, 3.53],
      0.39,
      0.47,
      1.63,
    );
  }
  const back = part("hair_back", "body", [0, -0.79, 3.04], [6.55, 0, 0]);
  back("shadow", [0, 4.57, -0.62], [6.38, 10, 1.24]);
  back("mid", [0, 4.41, 0.17], [4.21, 9.34, 1.17]);
  back("hair", [0.05, 4.64, 0.58], [2.58, 9.52, 0.81]);
  back("hair", [0.07, 9.44, 0.64], [1.77, 0.75, 0.63]);
  strand("hair_loop", "body", "light", [-0.73, -0.44, 3.95], [0.56, 8.87, 5.12], 0.28, 0.18, 0.97);
  strand(
    "hair_loop_tip",
    "body",
    "hair",
    [0.02, 4.46, 4.59],
    [-0.81, 9.02, 5.03],
    0.38,
    0.25,
    0.92,
  );
  // Bell sleeves. Keep hands farther forward than hanging sleeve backs.
  for (const s of sides) {
    const id = limb(s),
      arm = id + "_arm";
    const a = part("shoulder_" + id, arm, [s * 5, 2.5, 0], [0, 0, -s * 2.8]);
    a("skin", [s * -0.34, 0.48, 0], [2.68, 3.25, 3.27]);
    a("skin", [s * -0.36, -1.12, 0.02], [2.19, 0.54, 2.68]);
    a("ivory", [s * -0.3, 3.8, 0.0], [2.29, 4.96, 2.64]);
    a("skin", [s * -0.06, 8.56, -0.62], [1.94, 3.5, 2.12]);
    a("skin", [s * -0.09, 10.38, -0.68], [1.54, 0.68, 1.73]);
    a("skin", [s * -0.89, 9.68, -1.42], [0.48, 1.04, 0.7]);
    const rim = part("flounce_" + id, arm, [s * 4.8, 3.05, 0], [0, 0, 8 * s]);
    rim("ivory", [0, 0.7, 0], [2.93, 1.67, 3.65]);
    rim("sage", [s * 0.09, 1.18, 0], [3.18, 0.66, 3.84]);
    const bell = part("sleeve_" + id, arm, [s * 4.85, 4.51, 0.02], [2, 0, -s * 4]);
    bell("ivory", [0, 2.08, 0.02], [2.78, 4.41, 3.42]);
    bell("ivory", [s * 0.02, 4.13, 0.13], [3.28, 2.47, 3.96]);
    bell("ivory:cuff", [s * 0.08, 5.62, 0.13], [3.68, 2.52, 4.36]);
    bell("lining", [s * 0.07, 6.9, 0.15], [3.48, 0.22, 4.14]);
    // Keep the gold details small so the bell silhouette remains legible at distance.
    quatrefoil("pin_" + id, arm, [s * 5.32, 4.28, -2.02], 0.93, [0, 0, 8 * s]);
    quatrefoil("cuff_" + id, arm, [s * 5.85, 10.44, -1.92], 0.93, [1, 0, -s * 4]);
    const leg = id + "_leg";
    const l = part("shoe_" + id, leg, [s * 1.9, 12, 0]);
    l("skin", [0, 5.02, 0.05], [2.43, 9.98, 2.62]);
    l("skin", [0, 9.61, -0.11], [2.19, 1.88, 2.48]);
    l("sage:sash", [0, 9.83, 0.01], [2.37, 0.56, 2.63]);
    l("ivory:shoe", [0, 10.97, 0.13], [2.64, 1.6, 2.84]);
    l("shoes:shoe", [0, 11.27, -1.19], [2.64, 1.46, 2.76]);
    l("shoes:shoe", [0, 11.43, -2.56], [2.19, 1.08, 0.83]);
    l("ivory", [0, 10.57, -1.64], [2.11, 0.39, 1.58]);
  }
  // A-line skirt. A narrow foundation is covered by twelve flaring curved gores,
  // offset at each join to keep the painterly edges separate in motion.
  b("lining", [0, 13.5, 0.1], [6.81, 9.65, 4.45]);
  b("ivory", [0, 18.92, 0.22], [7.52, 2.61, 5.06]);
  for (const s of sides)
    for (let i = 0; i < 6; i++) {
      const theta = (i * 30 + 15) * s * R;
      const id = limb(s) + i;
      const inset = (i % 2) * 0.1;
      const x = (3.15 + inset) * sin(theta),
        z = -(2.18 + inset) * cos(theta);
      const yaw = -atan2(sin(theta) / 3.7, cos(theta) / 2.71) / R;
      const height = [13.36, 13.36, 13.54, 13.53, 13.55, 13.62][i];
      const front = i === 0;
      const mat = front ? "sage" : "ivory";
      const make = part("skirt_" + id, "body", [x, 8.66, z], [-(front ? 7.65 : 9.8), yaw, 0]);
      make(mat, [0, 2.53, -0.03], [2.48, 5.32, 0.71]);
      make(mat, [0, 6.38, -0.03], [3.04, 3.79, 0.84]);
      make(mat + ":hem", [0, (height + 7.74) / 2, -0.03], [3.44, height - 7.74, 1]);
      if (i === 2 || i === 4) make("ivory", [s * 0.47, 8.52, -0.54], [0.82, 9.32, 0.27]);
    }
  const central = part("skirt_apron", "body", [0, 8.94, -2.85], [-8.46, 0, 0]);
  central("sage:brocade", [0, 6.31, -0.01], [3.68, 13.22, 0.34]);
  for (const s of sides) {
    const id = limb(s);
    const train = part(
      "skirt_train_" + id,
      "body",
      [s * 1.91, 9.37, -2.57],
      [-8.75, -s * 9, -s * 1.32],
    );
    train("ivory", [0, 6.62, -0.4], [0.74, 12.81, 0.54]);
    train("ivory:hem", [s * 0.9, 6.49, -0.01], [1.62, 12.8, 0.65]);
    const wrap = part("skirt_wrap_" + id, "body", [s * 1.53, 8.73, -2.63], [-10, -s * 12, -s * 5]);
    for (let i = 0; i < 5; i++) {
      const u = 0.72 * i;
      wrap("ivory", [s * (u - 0.2), i * 0.51 + 0.47, 0.03 + u * 0.176], [1.07, 1.32, 0.65]);
      wrap("moss", [s * (u - 0.2), i * 0.51 + 1.22, -0.14 + u * 0.176], [1.06, 1.07, 0.78]);
      wrap("litgold", [s * (u - 0.28), i * 0.51 + 0.99, -0.6 + u * 0.176], [0.55, 0.48, 0.21]);
      wrap("sage", [s * (u - 0.25), i * 0.51 + 1.86, -0.19 + u * 0.176], [1.07, 0.81, 0.69]);
    }
    const sash = part("bow_wing_" + id, "body", [0, 9.44, 4.2], [0, s * 12, -s * 62]);
    sash("sage:border", [0, 1.48, 0], [1.41, 2.32, 0.49]);
    sash("sage:sash", [0, 2.68, 0], [1.92, 0.67, 0.73]);
    sash("dark", [0, 2.76, 0.36], [1.38, 0.23, 0.28]);
    const loop = part("bow_train_" + id, "body", [s * 0.37, 9.74, 4.05], [2, 0, -s * 15]);
    loop("ribbon:panel", [0, 2.51, 0], [1.16, 5.1, 0.32]);
    loop("gold", [0, 5.11, 0], [1.19, 0.19, 0.34]);
    loop("litgold", [0, 5.47, 0], [0.24, 0.67, 0.25]);
  }
  lily("corsage", "body", [0, 8.22, -2.97], 1.12, 0, -8);
  lily("bow_lily", "body", [0, 9.65, 4.72], 1.24, 180, 7);
}
