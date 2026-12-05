(function (root, factory) {
  "use strict";
  const materials = factory();
  if (typeof module === "object" && module.exports) module.exports = materials;
  else root.GrabenplanerBranchMaterials = materials;
}(globalThis, function () {
  "use strict";

  const size = 512;
  const surfaces = {
    road: { tileMetres: 2, rgb: [62, 58, 54], aggregate: .93, seed: 23, asset: "worn-asphalt", tint: [1.66, 1.79, 1.94], variation: .10 },
    parking: { tileMetres: 2.15, rgb: [62, 58, 54], aggregate: .93, seed: 23, asset: "worn-asphalt", tint: [2.05, 2.17, 2.29], variation: .17 },
    repair: { tileMetres: 3, rgb: [89, 89, 87], aggregate: .9, seed: 11, asset: "asphalt", tint: [1.18, 1.19, 1.19], variation: .08 },
    worn: { tileMetres: 2, rgb: [62, 58, 54], aggregate: .93, seed: 23, asset: "worn-asphalt", tint: [2.12, 2.21, 2.30], variation: .14 },
    concrete: { tileMetres: 2, rgb: [132, 130, 125], aggregate: .55, seed: 31, asset: "concrete", tint: [1.31, 1.29, 1.22] },
    pavers: { tileMetres: 2.4, rgb: [175, 171, 159], aggregate: .59, joints: 6, seed: 37 },
    grass: { tileMetres: 3.5, rgb: [107, 96, 68], aggregate: .9, grass: true, seed: 53, asset: "grass", tint: [.80, 1.13, .87], variation: .23 },
    paint: { tileMetres: 1.8, rgb: [223, 222, 207], aggregate: .48, seed: 79 },
    facade: { tileMetres: 2.4, rgb: [184, 184, 176], aggregate: .27, panels: 2, seed: 83 },
    plaster: { tileMetres: 1.6, rgb: [184, 186, 185], aggregate: .36, seed: 71 },
    ceramic: { tileMetres: 2.1, rgb: [217, 215, 201], aggregate: .24, joints: 3, seed: 89 },
    wood: { tileMetres: 2.4, rgb: [154, 119, 88], aggregate: .36, wood: true, seed: 97 },
    roof: { tileMetres: 3.4, rgb: [62, 58, 54], aggregate: .93, seed: 23, asset: "worn-asphalt", tint: [2.27, 2.39, 2.51], variation: .10 },
    "light-roof": { tileMetres: 3.6, rgb: [132, 130, 125], aggregate: .55, seed: 31, asset: "concrete", tint: [1.47, 1.40, 1.30], variation: .12 },
    ceiling: { tileMetres: 3.1, rgb: [132, 130, 125], aggregate: .55, seed: 31, asset: "concrete", tint: [1.32, 1.32, 1.30] },
    bark: { tileMetres: 1, rgb: [113, 102, 93], aggregate: .78, seed: 91, asset: "bark", tint: [.78, .76, .69] },
    "bark-dark": { tileMetres: 1, rgb: [113, 102, 93], aggregate: .78, seed: 91, asset: "bark", tint: [.60, .59, .55] },
    leaves: { asset: "leaves", cutout: true, rgb: [81, 102, 48], aggregate: .72, seed: 109, tint: [1.14, 1.20, .95] },
    "leaves-sun": { asset: "leaves", cutout: true, rgb: [81, 102, 48], aggregate: .72, seed: 109, tint: [1.36, 1.42, .92] },
    "leaves-shade": { asset: "leaves", cutout: true, rgb: [81, 102, 48], aggregate: .72, seed: 109, tint: [.83, 1.02, .84] },
    "car-peugeot-2008": { asset: "car-peugeot-2008", vehicle: true, rgb: [219, 220, 217], aggregate: .05, seed: 113 },
    "car-hatchback": { asset: "car-hatchback", vehicle: true, rgb: [164, 169, 173], aggregate: .05, seed: 127 },
    "car-estate": { asset: "car-estate", vehicle: true, rgb: [177, 180, 184], aggregate: .05, seed: 131 },
  };

  function hash(x, y, seed) {
    let value = Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca6b) ^ Math.imul(seed, 0xc2b2ae35);
    value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
    return ((value ^ (value >>> 15)) >>> 0) / 0x100000000;
  }

  function noise(u, v, columns, rows, seed) {
    const x = u * columns, y = v * rows;
    const i = Math.floor(x), j = Math.floor(y);
    const a = x - i, b = y - j;
    const tx = a * a * (3 - 2 * a), ty = b * b * (3 - 2 * b);
    const nextX = (i + 1) % columns, nextY = (j + 1) % rows;
    const top = hash(i, j, seed) * (1 - tx) + hash(nextX, j, seed) * tx;
    const bottom = hash(i, nextY, seed) * (1 - tx) + hash(nextX, nextY, seed) * tx;
    return top * (1 - ty) + bottom * ty;
  }

  function pixels(name) {
    const material = surfaces[name];
    const { rgb, seed, aggregate } = material;
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      const v = y / size;
      for (let x = 0; x < size; x += 1) {
        const u = x / size;
        const grit = hash(x, y, seed);
        let value = (noise(u, v, 5, 5, seed) - .5) * 15;
        value += (noise(u, v, 83, 83, seed + 1) - .5) * 29 * aggregate;
        value += (grit - .5) * 32 * aggregate;
        if (grit > .97) value += 22 * aggregate;

        if (material.joints) {
          const count = material.joints;
          const row = Math.floor(v * count);
          const shifted = (u + (name === "pavers" && row % 2 ? .5 / count : 0)) % 1;
          const column = Math.floor(shifted * count);
          const across = shifted * count - column;
          const down = v * count - row;
          const edge = Math.min(across, 1 - across, down, 1 - down);
          const joint = name === "pavers" ? .012 : .008;
          value += (hash(column, row, seed + 8) - .5) * 14;
          if (edge < joint) value -= 48;
          else if (edge < joint * 2) value += 11;
        }
        if (material.grass) value += (noise(u, v, 12, 17, seed + 2) - .5) * 27;
        if (material.panels) {
          const column = u * material.panels;
          value += (hash(Math.floor(column), 0, seed + 8) - .5) * 8;
          if (column % 1 < .007) value -= 39;
          else if (column % 1 < .014) value += 13;
        }
        if (material.wood) {
          const plank = v * 12;
          value += (noise(u, v, 8, 204, seed + 2) - .5) * 38;
          value += (hash(0, Math.floor(plank), seed + 3) - .5) * 13;
          if (plank % 1 < .013) value -= 31;
        }
        if (name === "paint" && grit < .045) value -= 38;

        const offset = (y * size + x) * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          data[offset + channel] = Math.max(0, Math.min(255, Math.round(rgb[channel] + value)));
        }
        if (material.cutout) {
          const stem = (u - .526) / .314, length = (v - .035) / .58;
          const height = length * 6, section = Math.floor(height);
          const leaf = (stem - (section % 2 ? .68 : .32)) / .27;
          const edge = (height - section - .5) / .4;
          data[offset + 3] = length >= 0 && length <= 1 && (leaf * leaf + edge * edge < 1 || Math.abs(stem - .5) < .014) ? 255 : 0;
        } else {
          data[offset + 3] = 255;
        }
      }
    }
    return data;
  }

  // Original sample artwork on the paper, painted into its own texture.
  function fineArt(ctx, monochrome) {
    const w = ctx.canvas.width, h = ctx.canvas.height;
    const margin = Math.round(w * .055);
    ctx.fillStyle = "#f5f2e9";
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, margin, w - 2 * margin, h - 2 * margin);
    ctx.clip();
    ctx.scale(w / 512, h / 512);
    const sky = ctx.createLinearGradient(0, 0, 0, 340);
    sky.addColorStop(0, monochrome ? "#4f6167" : "#3c6b86");
    sky.addColorStop(1, monochrome ? "#dde1dd" : "#e9b88f");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 512, 512);
    const shape = (points, color) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      for (const point of points.slice(1)) ctx.lineTo(...point);
      ctx.closePath();
      ctx.fill();
    };
    shape([[0, 292], [54, 247], [101, 267], [146, 196], [190, 224], [261, 132],
      [298, 166], [351, 264], [414, 199], [512, 286], [512, 512], [0, 512]], monochrome ? "#606f74" : "#516777");
    shape([[190, 224], [261, 132], [298, 166], [335, 230], [294, 203], [272, 194],
      [245, 219], [249, 184], [217, 214]], monochrome ? "#dfe6e2" : "#f4e6d3");
    shape([[0, 340], [75, 310], [148, 339], [218, 300], [291, 345], [389, 303],
      [512, 333], [512, 512], [0, 512]], monochrome ? "#354748" : "#3a5351");
    const lake = ctx.createLinearGradient(0, 355, 0, 512);
    lake.addColorStop(0, monochrome ? "#899c9d" : "#81a5a8");
    lake.addColorStop(1, monochrome ? "#283f4c" : "#2d5e71");
    shape([[54, 417], [165, 370], [321, 351], [437, 365], [494, 409], [512, 512], [0, 512]], lake);
    ctx.fillStyle = "rgba(248,237,216,.24)";
    for (let i = 0; i < 36; i += 1) {
      const y = 370 + i * 3.1;
      const x = 115 + hash(i, 0, 53) * 268;
      ctx.fillRect(x, y, 6 + hash(i, 1, 53) * 70, 1);
    }
    shape([[0, 382], [82, 413], [119, 454], [181, 512], [0, 512]], monochrome ? "#283330" : "#263c34");
    ctx.restore();
  }

  // Lamprechter shop-front signage, redrawn from the owner's street photographs.
  // `metres` is the physical size used by the façade geometry; canvases stay power-of-two.
  const banner = Object.freeze({ canvas: Object.freeze([256, 1024]), metres: Object.freeze([1.2, 3.95]) });
  const facadeArt = Object.freeze({
    "sign-fotowelt": Object.freeze({ canvas: Object.freeze([2048, 256]), metres: Object.freeze([5.8, .72]) }),
    "banner-lamprechter": banner, "banner-fujifilm": banner, "banner-leica": banner,
    "banner-tamron": banner, "banner-druck": banner,
    "banner-fotobook": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([6.8, 3.1]) }),
    "banner-service": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([4.2, 3.1]) }),
    "opening-hours": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.42, .6]) }),
    "poster-camera": Object.freeze({ canvas: Object.freeze([512, 1024]), metres: Object.freeze([.6, .93]) }),
    "poster-calendar": Object.freeze({ canvas: Object.freeze([512, 1024]), metres: Object.freeze([.6, .93]) }),
  });
  const brand = { red: "#d51b3f", navy: "#2a3052", ink: "#1c1d24", white: "#f7f7f4" };
  const sans = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

  function paintFacadeArt(ctx, theme) {
    const spec = facadeArt[theme];
    if (!spec) return false;
    // Draw in centimetres of the real panel and stretch onto the canvas.
    const W = spec.metres[0] * 100, H = spec.metres[1] * 100;
    ctx.save();
    ctx.scale(ctx.canvas.width / W, ctx.canvas.height / H);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const rect = (x, y, w, h, color) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
    const text = (value, x, y, size, color, weight = "700", maxWidth = W * .9) => {
      ctx.fillStyle = color;
      ctx.font = weight + " " + size + "px " + sans;
      ctx.fillText(value, x, y, maxWidth);
    };
    const spaced = (value, x, y, size, color, spacing, weight = "600") => {
      ctx.font = weight + " " + size + "px " + sans;
      ctx.fillStyle = color;
      const widths = Array.from(value, char => ctx.measureText(char).width);
      const total = widths.reduce((sum, width) => sum + width, 0) + spacing * (widths.length - 1);
      let cursor = x - total / 2;
      ctx.textAlign = "left";
      Array.from(value).forEach((char, i) => { ctx.fillText(char, cursor, y); cursor += widths[i] + spacing; });
      ctx.textAlign = "center";
    };
    const vertical = (draw, x, y) => { ctx.save(); ctx.translate(x, y); ctx.rotate(-Math.PI / 2); draw(); ctx.restore(); };
    const circle = (x, y, r, color, stroke = 0) => {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (stroke) { ctx.lineWidth = stroke; ctx.strokeStyle = color; ctx.stroke(); }
      else { ctx.fillStyle = color; ctx.fill(); }
    };
    const rounded = (x, y, w, h, r, color) => {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const gradient = (top, bottom) => {
      const fill = ctx.createLinearGradient(0, 0, 0, H);
      fill.addColorStop(0, top);
      fill.addColorStop(1, bottom);
      return fill;
    };
    // The bracketed camera mark of the Lamprechter logo.
    const cameraMark = (x, y, s, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = s * .09;
      const half = s / 2, arm = s * .2;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.beginPath();
        ctx.moveTo(x + sx * half, y + sy * (half * .78 - arm));
        ctx.lineTo(x + sx * half, y + sy * half * .78);
        ctx.lineTo(x + sx * (half - arm), y + sy * half * .78);
        ctx.stroke();
      }
      circle(x, y + s * .02, s * .2, color, s * .09);
      rect(x - half * .62, y - half * .62 - s * .08, s * .16, s * .1, color);
    };
    const camera = (x, y, w, body, lens) => {
      rounded(x - w / 2, y - w * .3, w, w * .6, w * .06, body);
      rect(x - w * .2, y - w * .42, w * .4, w * .14, body);
      circle(x, y + w * .02, w * .26, "#0d0e10");
      circle(x, y + w * .02, w * .2, lens, w * .03);
      circle(x, y + w * .02, w * .1, "#273342");
      circle(x - w * .03, y - w * .03, w * .03, "rgba(255,255,255,.55)");
    };
    const stack = (lines, top, size, color, gap = 1.1) => lines.forEach((line, i) => text(line, W / 2, top + i * size * gap, size, color, "800"));

    if (theme === "sign-fotowelt") {
      const split = W * .455;
      rect(0, 0, W, H, brand.white);
      rect(0, 0, split, H, brand.navy);
      text("FOTOWELT", split / 2, H * .53, H * .44, brand.white, "700", split * .82);
      rect(split, 0, W - split, H * .62, brand.red);
      rect(split, H * .62, W - split, H * .38, brand.ink);
      rect(split, H * .6, W - split, H * .025, brand.white);
      text("LAMPRECHTER", split + (W - split) / 2, H * .33, H * .44, brand.white, "600", (W - split) * .86);
      cameraMark(split + H * .3, H * .81, H * .26, brand.white);
      spaced("PERFEKT IM BILD", split + (W - split) * .6, H * .815, H * .2, brand.white, H * .07);
    } else if (theme === "banner-lamprechter") {
      const split = W * .66;
      rect(0, 0, split, H, brand.red);
      rect(split, 0, W - split, H, brand.ink);
      rect(split - 1, 0, 2.2, H, brand.white);
      vertical(() => text("LAMPRECHTER", 0, 0, W * .4, brand.white, "600", H * .76), split / 2, H * .52);
      vertical(() => spaced("PERFEKT IM BILD", 0, 0, W * .17, brand.white, W * .055), split + (W - split) / 2, H * .36);
      vertical(() => cameraMark(0, 0, W * .22, brand.white), split + (W - split) / 2, H * .79);
    } else if (theme === "banner-fujifilm") {
      rect(0, 0, W, H, gradient("#202226", "#0e0f12"));
      for (let i = 0; i < 4; i++) circle(W * .62, H * .07, W * (.42 - i * .07), i % 2 ? "#3b3e44" : "#2a2c31", 1.2);
      text("FUJIFILM", W / 2, H * .085, W * .15, brand.white, "800");
      camera(W / 2, H * .31, W * .78, "#b9bcbf", "#5c6470");
      stack(["DEINE", "KAMERA", "EXPERTEN"], H * .56, W * .145, brand.white);
      ctx.save();
      ctx.translate(W * .58, H * .86);
      ctx.rotate(-.42);
      rounded(-W * .3, -H * .07, W * .6, H * .14, 6, "#eeeeea");
      rect(-W * .18, -H * .02, W * .36, H * .055, "#d8d8d3");
      ctx.restore();
    } else if (theme === "banner-leica") {
      rect(0, 0, W, H, gradient("#24262c", "#0f1013"));
      circle(W / 2, H * .085, W * .17, "#e2001a");
      ctx.font = "italic 700 " + W * .12 + "px Georgia, serif";
      ctx.fillStyle = brand.white;
      ctx.fillText("Leica", W / 2, H * .087);
      camera(W * .48, H * .25, W * .62, "#a9adb2", "#495260");
      ctx.strokeStyle = "#7a4a2c";
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(W * .1, H * .17);
      ctx.quadraticCurveTo(W * .3, H * .12, W * .22, H * .24);
      ctx.stroke();
      stack(["LEICA", "AUTHORIZED", "DEALER"], H * .46, W * .135, brand.white);
      circle(W * .45, H * .82, W * .32, "#1c1c20", 6);
      circle(W * .45, H * .82, W * .2, "#2c2a2a", 3);
    } else if (theme === "banner-tamron") {
      rect(0, 0, W, H, "#15171b");
      rounded(W * .1, H * .02, W * .8, H * .96, W * .08, "#24272c");
      for (const y of [.09, .14, .3, .36, .64, .7, .86]) rect(W * .1, H * y, W * .8, 1.6, "#3a3e45");
      text("TAMRON", W / 2, H * .055, W * .15, brand.white, "700");
      for (const [label, x] of [["105", .3], ["85", .5], ["70", .7]]) text(label, W * x, H * .24, W * .07, "#cfd2d6", "600");
      circle(W / 2, H * .3, 3, brand.white);
      stack(["DEINE", "OBJEKTIV", "BERATER"], H * .45, W * .13, brand.white);
      for (const [label, x] of [["18", .25], ["24", .42], ["20", .58], ["16", .75]]) text(label, W * x, H * .8, W * .06, "#b5b9bf", "600");
      text("TAMRON", W / 2, H * .93, W * .07, "#cfd2d6", "600");
    } else if (theme === "banner-druck") {
      rect(0, 0, W, H, gradient("#1e2a36", "#101820"));
      ctx.save();
      ctx.beginPath();
      ctx.rect(W * .08, H * .03, W * .84, H * .38);
      ctx.clip();
      rect(0, 0, W, H, "#4b6274");
      for (let i = 0; i < 26; i++) {
        const x = hash(i, 1, 211) * W, y = H * (.03 + hash(i, 2, 211) * .38);
        rect(x, y, 4 + hash(i, 3, 211) * 30, 1.5 + hash(i, 4, 211) * 4, "rgba(232,238,240,.75)");
      }
      ctx.restore();
      stack(["DEINE", "DRUCK", "PROFIS"], H * .5, W * .14, brand.white);
      rect(W * .08, H * .66, W * .84, H * .3, "#26333f");
      for (let i = 0; i < 18; i++) rect(W * (.1 + hash(i, 5, 223) * .7), H * (.68 + hash(i, 6, 223) * .26), 6, 2, "rgba(220,230,236,.5)");
    } else if (theme === "banner-fotobook") {
      const split = W * .42;
      rect(0, 0, W, H, "#ebe7e0");
      rect(0, 0, split, H, brand.red);
      ctx.textAlign = "left";
      const left = W * .045;
      text("KENNST DU", left, H * .2, H * .085, brand.white, "800", split * .9);
      text("fotobook?", left, H * .33, H * .12, brand.white, "800", split * .9);
      for (const [i, line] of ["Dein Fotobuch aus Tirol,", "handgefertigt bei", "Lamprechter in Innsbruck"].entries()) {
        text(line, left, H * (.53 + i * .065), H * .048, brand.white, "500", split * .9);
      }
      text("lamprechter.com/fotobook", left, H * .9, H * .04, brand.white, "600", split * .9);
      ctx.textAlign = "center";
      const prints = [["#3f7fb7", .46, .08, .2, .4, -.05], ["#e48a3c", .62, .14, .17, .3, .06], ["#8cc0e0", .8, .06, .16, .45, -.03],
        ["#c74e3f", .5, .55, .18, .34, .04], ["#f2d4b7", .7, .52, .24, .38, -.06], ["#5a8a4f", .88, .58, .1, .3, .05]];
      for (const [color, x, y, w, h, angle] of prints) {
        ctx.save();
        ctx.translate(W * x, H * (y + h / 2));
        ctx.rotate(angle);
        rect(-W * w / 2 - 3, -H * h / 2 - 3, W * w + 6, H * h + 6, brand.white);
        rect(-W * w / 2, -H * h / 2, W * w, H * h, color);
        ctx.restore();
      }
    } else if (theme === "banner-service") {
      const split = W * .56;
      rect(0, 0, split, H, brand.navy);
      rect(split, 0, W - split, H, "#f2f1ed");
      cameraMark(split / 2, H * .36, H * .22, brand.white);
      text("LAMPRECHTER", split / 2, H * .62, H * .085, brand.white, "600", split * .82);
      text("lamprechter.com", split / 2, H * .76, H * .05, "#c9cbd6", "500", split * .82);
      for (let i = 0; i < 6; i++) rect(split + W * .05, H * (.22 + i * .1), (W - split) * (.5 + hash(i, 7, 229) * .35), H * .03, "#9a9ca3");
    } else if (theme === "opening-hours") {
      rect(0, 0, W, H, brand.white);
      rect(W * .14, H * .06, W * .72, H * .09, brand.ink);
      rect(W * .42, H * .06, W * .44, H * .09, brand.red);
      text("LAMPRECHTER", W * .64, H * .105, H * .045, brand.white, "700", W * .4);
      text("ÖFFNUNGSZEITEN", W / 2, H * .36, H * .06, "#30333a", "700", W * .82);
      text("Mo–Fr  09.00 – 18.00 Uhr", W / 2, H * .47, H * .045, "#30333a", "500", W * .82);
      text("Sa  10.00 – 17.00 Uhr", W / 2, H * .55, H * .045, "#30333a", "500", W * .82);
      text("lamprechter.com", W / 2, H * .9, H * .035, "#5b5e66", "500", W * .7);
    } else if (theme === "poster-camera") {
      // Camera poster: a photographer in a white down jacket in front of an icy coast.
      rect(0, 0, W, H, gradient("#b9cdd9", "#4f7b94"));
      const shape = (points, color) => {
        ctx.beginPath();
        ctx.moveTo(...points[0]);
        for (const point of points.slice(1)) ctx.lineTo(...point);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      };
      shape([[0, 40], [9, 31], [16, 35], [26, 24], [35, 32], [46, 22], [60, 33], [60, 56], [0, 56]], "#8eaabb");
      shape([[22, 27], [26, 24], [30, 28], [27, 28], [25, 30]], "#eef3f6");
      shape([[42, 25], [46, 22], [51, 26], [47, 26], [45, 28]], "#eef3f6");
      shape([[0, 50], [14, 46], [32, 49], [60, 45], [60, 93], [0, 93]], "#3d6780");
      for (let i = 0; i < 14; i++) rect(hash(i, 1, 241) * 56, 52 + hash(i, 2, 241) * 30, 2 + hash(i, 3, 241) * 7, .35, "rgba(230,240,245,.5)");
      // Figure.
      shape([[36, 64], [41.5, 64], [41, 93], [36.5, 93]], "#2a2d33");
      shape([[42, 64], [47.5, 64], [47.5, 93], [43, 93]], "#30343a");
      rounded(31.5, 35, 19, 31, 6, "#f3f3f1");
      for (const y of [41, 47, 53, 59]) rect(32, y, 18, .45, "#d3d6d8");
      shape([[33, 38], [28.5, 50], [36, 50], [37, 42]], "#ecedeb");
      shape([[49, 38], [52.5, 50], [45, 50], [45, 42]], "#ecedeb");
      ctx.fillStyle = "#4a2f22";
      ctx.beginPath();
      ctx.ellipse(41, 26.5, 5.2, 6.6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#e2b49a";
      ctx.beginPath();
      ctx.ellipse(41.3, 28, 3.9, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      shape([[36.2, 25], [41, 20.5], [46, 24.5], [44, 23.6], [38.5, 24.4]], "#4a2f22");
      for (let k = 0; k < 7; k++) circle(35.4 - k * .1, 34 + k * 2.4, 1.35 - k * .06, k % 2 ? "#3f281d" : "#553726");
      rect(39.4, 27.4, 1, .45, "#5b3c2c");
      rect(42.6, 27.4, 1, .45, "#5b3c2c");
      rounded(35.5, 44.5, 9, 5.6, .8, "#141518");
      circle(41.5, 47.4, 2.1, "#2c3440");
      circle(41.5, 47.4, 1.1, "#56677a");
      rect(36.4, 43.4, 2.6, 1.2, "#141518");
      // Lettering and the advertised camera.
      ctx.textAlign = "left";
      ctx.font = "italic 800 6.2px Georgia, serif";
      ctx.fillStyle = "#cc0000";
      ctx.fillText("Canon", 4, 6.5);
      text("CREATED", 4, 14, 5.2, brand.white, "800", 30);
      text("TO EXPLORE", 4, 19.6, 5.2, brand.white, "800", 30);
      for (const [i, w] of [26, 22, 24].entries()) rect(4, 24 + i * 1.6, w, .55, "rgba(255,255,255,.75)");
      ctx.textAlign = "center";
      rounded(4, 72, 22, 13, 2.2, "#121316");
      rect(10, 69.5, 9, 3.5, "#121316");
      circle(15, 79, 5.6, "#0b0c0e");
      circle(15, 79, 4.3, "#3a4452", .7);
      circle(15, 79, 2.6, "#1c2633");
      circle(13.8, 77.8, .8, "rgba(255,255,255,.6)");
      rect(5.5, 73.3, 4, 1.4, "#c8102e");
      text("EOS R8 Mark II", 15, 88.5, 2.4, brand.white, "600", 22);
    } else if (theme === "poster-calendar") {
      // Lamprechter calendar campaign: headline, discount badge, sample photo and QR code.
      rect(0, 0, W, H, "#fbfaf7");
      rect(0, 0, W, 2.2, brand.red);
      rect(46, 3.6, 10, 6, brand.red);
      cameraMark(51, 6.6, 3.6, brand.white);
      ctx.textAlign = "left";
      for (const [i, line] of ["EIN JAHR", "NACH DEINEM", "GESCHMACK"].entries()) text(line, 4, 8 + i * 6.2, 5.4, "#b3122f", "800", 40);
      ctx.textAlign = "center";
      circle(48, 31, 8.4, brand.red);
      text("bis zu", 48, 26.6, 2.2, brand.white, "600");
      text("-70%", 48, 31, 5.4, brand.white, "800", 15);
      text("RABATT", 48, 35.4, 2.2, brand.white, "700");
      ctx.save();
      ctx.beginPath();
      ctx.rect(4, 40, 52, 34);
      ctx.clip();
      const sky = ctx.createLinearGradient(0, 40, 0, 62);
      sky.addColorStop(0, "#f2c9a0");
      sky.addColorStop(1, "#f7e6cf");
      ctx.fillStyle = sky;
      ctx.fillRect(4, 40, 52, 22);
      circle(20, 56, 3.4, "#fff3d6");
      rect(4, 58, 52, 8, "#6f9fb3");
      for (let i = 0; i < 10; i++) rect(4 + hash(i, 4, 251) * 48, 59 + hash(i, 5, 251) * 6, 3 + hash(i, 6, 251) * 6, .3, "rgba(255,255,255,.7)");
      rect(4, 66, 52, 8, "#e6d2b4");
      rounded(36, 49, 5, 17, 2.2, "#ffffff");
      circle(38.5, 47, 2, "#d9a888");
      ctx.fillStyle = "#6b4733";
      ctx.beginPath();
      ctx.ellipse(38.6, 46, 2.2, 1.6, 0, Math.PI, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      rect(4, 40, 52, .4, "#d9d6cf");
      text("KALENDERAKTION", W / 2, 78.5, 3.6, "#b3122f", "800", 50);
      rect(4, 81.6, 11, 9.6, brand.white);
      for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
        const finder = (r < 3 && c < 3) || (r < 3 && c > 5) || (r > 5 && c < 3);
        if (finder ? !(r % 6 === 1 && c % 6 === 1) : hash(r, c, 263) > .5) rect(4.4 + c * 1.1, 82 + r * 1.0, 1.1, 1.0, "#111");
      }
      ctx.textAlign = "left";
      text("Jetzt Fotokalender gestalten", 17.5, 84.5, 2.1, "#3a3d44", "700", 38);
      text("im Geschäft oder online", 17.5, 87.6, 2, "#5b5e66", "500", 38);
      text("lamprechter.com/kalender", 17.5, 90.4, 2, "#5b5e66", "500", 38);
      ctx.textAlign = "center";
    }
    ctx.restore();
    return true;
  }

  return Object.freeze({ size, surfaces: Object.freeze(surfaces), pixels, fineArt, facadeArt, paintFacadeArt });
}));
