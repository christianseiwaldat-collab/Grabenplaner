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
    // Polished white marble in 40 cm squares with grey veins, as photographed inside the shop.
    // The tint offsets the cool shade light under the roof so the slabs read white, as in the photos.
    ceramic: { tileMetres: 2, rgb: [228, 228, 224], aggregate: .07, joints: 5, marble: true, seed: 89, tint: [1.42, 1.3, 1.14] },
    pegboard: { tileMetres: .4, rgb: [184, 186, 188], aggregate: .08, holes: 16, seed: 137 },
    // White 20 cm floor tiles with dark grout and 15 cm wall tiles in the WC block (owner photographs).
    "wc-tiles": { tileMetres: 1.2, rgb: [232, 232, 228], aggregate: .05, joints: 6, joint: .022, seed: 149, tint: [1.42, 1.32, 1.17] },
    "wall-tiles": { tileMetres: .9, rgb: [238, 238, 235], aggregate: .03, joints: 6, joint: .016, seed: 151, tint: [1.47, 1.36, 1.21] },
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
          const joint = material.joint ?? (name === "pavers" ? .012 : .008);
          value += (hash(column, row, seed + 8) - .5) * (material.marble ? 7 : 14);
          if (material.marble) {
            // Each slab gets its own vein direction; turbulence bends the veins like real stone.
            const angle = hash(column, row, seed + 12) * Math.PI;
            const turbulence = noise(u, v, 19, 19, seed + 5) + noise(u, v, 41, 41, seed + 6) * .5;
            const stripe = (across * Math.cos(angle) + down * Math.sin(angle)) * 3.1 + turbulence * 2.4 + hash(column, row, seed + 13) * 7;
            const vein = 1 - Math.abs(Math.sin(stripe * Math.PI));
            value -= Math.pow(vein, 14) * 46 + Math.pow(vein, 4) * 9;
            value += (noise(u, v, 13, 13, seed + 7) - .5) * 10;
            if (edge < .016) value -= 30;
          } else if (edge < joint) value -= 48;
          else if (edge < joint * 2) value += 11;
        }
        if (material.holes) {
          const cx = u * material.holes % 1 - .5, cy = v * material.holes % 1 - .5;
          const radius = Math.hypot(cx, cy);
          if (radius < .17) value -= 120;
          else if (radius < .22) value -= 22;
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

  // Shop-front signage, redrawn from the owner's street photographs. The company
  // name is never part of this file: the page passes the name from its settings.
  // `metres` is the physical size used by the façade geometry; canvases stay power-of-two.
  const banner = Object.freeze({ canvas: Object.freeze([256, 1024]), metres: Object.freeze([1.2, 3.95]) });
  const facadeArt = Object.freeze({
    "sign-fotowelt": Object.freeze({ canvas: Object.freeze([2048, 256]), metres: Object.freeze([5.1, .72]) }),
    "banner-brand": banner, "banner-fujifilm": banner, "banner-leica": banner,
    "banner-tamron": banner, "banner-druck": banner,
    "banner-fotobook": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([6.8, 3.1]) }),
    "banner-service": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([4.2, 3.1]) }),
    "opening-hours": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.42, .6]) }),
    "poster-camera": Object.freeze({ canvas: Object.freeze([512, 1024]), metres: Object.freeze([.6, .93]) }),
    "poster-calendar": Object.freeze({ canvas: Object.freeze([512, 1024]), metres: Object.freeze([.6, .93]) }),
    // Inside the shop, beside the staff door (owner photographs, December 2026).
    "exit-sign": Object.freeze({ canvas: Object.freeze([256, 128]), metres: Object.freeze([.36, .15]) }),
    "poster-passbild": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([1.2, .62]) }),
    "poster-bewerbung": Object.freeze({ canvas: Object.freeze([1024, 512]), metres: Object.freeze([1.2, .62]) }),
    "nature-band": Object.freeze({ canvas: Object.freeze([2048, 512]), metres: Object.freeze([4.6, .85]) }),
    "dji-screen": Object.freeze({ canvas: Object.freeze([512, 256]), metres: Object.freeze([.8, .5]) }),
    "dji-lightbox": Object.freeze({ canvas: Object.freeze([512, 512]), metres: Object.freeze([.94, .72]) }),
    "flyer-digital": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.15, .21]) }),
    "dnp-ds620": Object.freeze({ canvas: Object.freeze([512, 256]), metres: Object.freeze([.45, .23]) }),
    "dnp-ds40": Object.freeze({ canvas: Object.freeze([512, 256]), metres: Object.freeze([.45, .23]) }),
    "counter-front": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([3, .85]), stretch: true }),
    "counter-end": Object.freeze({ canvas: Object.freeze([256, 256]), metres: Object.freeze([.62, .85]), stretch: true }),
    "qr-card": Object.freeze({ canvas: Object.freeze([128, 256]), metres: Object.freeze([.08, .11]) }),
    "box-flash": Object.freeze({ canvas: Object.freeze([128, 256]), metres: Object.freeze([.12, .2]), stretch: true }),
    "box-camera": Object.freeze({ canvas: Object.freeze([256, 256]), metres: Object.freeze([.15, .15]), stretch: true }),
    "nature-band-east": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([2.6, .85]) }),
    "dji-lightbox-valley": Object.freeze({ canvas: Object.freeze([512, 512]), metres: Object.freeze([.94, .72]) }),
    "dji-strip": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([1.5, .37]) }),
    "dji-logo": Object.freeze({ canvas: Object.freeze([256, 256]), metres: Object.freeze([.5, .37]) }),
    "dji-sign": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.3, .4]) }),
    // WC block, cellar stair and passport-photo station south of the staff door (owner sketch and photographs).
    "poster-digitalisieren": Object.freeze({ canvas: Object.freeze([512, 1024]), metres: Object.freeze([.74, 1.28]) }),
    "door-print-cliff": Object.freeze({ canvas: Object.freeze([256, 1024]), metres: Object.freeze([.68, 1.86]) }),
    "note-close-door": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.21, .297]) }),
    "pass-studio-screen": Object.freeze({ canvas: Object.freeze([512, 256]), metres: Object.freeze([.53, .3]) }),
    "price-list": Object.freeze({ canvas: Object.freeze([128, 256]), metres: Object.freeze([.15, .24]) }),
    "poster-coaching": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.3, .42]) }),
    "poster-calendar-a3": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.3, .465]), paints: "poster-calendar" }),
    "owl-print": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.7, 1.0]) }),
    "tree-painting": Object.freeze({ canvas: Object.freeze([256, 256]), metres: Object.freeze([.62, .8]) }),
    "magazines-a": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([.74, .22]) }),
    "magazines-b": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([.74, .22]) }),
    "hazard-tape": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([1.9, .05]) }),
    "nikon-board": Object.freeze({ canvas: Object.freeze([256, 512]), metres: Object.freeze([.55, .95]) }),
    // Sales wall between the hardware floor and the Fotowelt (owner sketch and photographs, 6 December 2026).
    "panorama-waterfall": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([2.4, .68]), stretch: true }),
    "panorama-dolomites": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([2.4, .68]), stretch: true }),
    "panorama-hut": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([2.4, .68]), stretch: true }),
    "panorama-lake": Object.freeze({ canvas: Object.freeze([1024, 256]), metres: Object.freeze([2.4, .68]), stretch: true }),
    "cards-straps": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([1.1, .3]), stretch: true }),
    "cards-cleaning": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([1.1, .24]), stretch: true }),
    "cards-coopph": Object.freeze({ canvas: Object.freeze([512, 128]), metres: Object.freeze([1.0, .2]), stretch: true }),
    "pack-tripod": Object.freeze({ canvas: Object.freeze([128, 256]), metres: Object.freeze([.16, .3]), stretch: true }),
    "pack-hama": Object.freeze({ canvas: Object.freeze([128, 256]), metres: Object.freeze([.16, .3]), stretch: true }),
  });
  const brand = { red: "#d51b3f", navy: "#2a3052", ink: "#1c1d24", white: "#f7f7f4" };
  const sans = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

  let company = "Fotogeschäft";
  // Signs carry the short name: no legal form and no leading trade word.
  function setCompany(value) {
    const name = String(value || "").replace(/\b(gmbh|ges\.?m\.?b\.?h\.?|kg|og|ag|e\.?\s?u\.?)(?=\W|$).*$/i, "")
      .replace(/^(foto|photo)\s+/i, "").replace(/\s+/g, " ").trim();
    company = name || "Fotogeschäft";
    return company;
  }

  function paintFacadeArt(ctx, requested) {
    // Smaller prints of the same artwork reuse its painter and drawing size.
    const theme = facadeArt[requested]?.paints ?? requested, spec = facadeArt[theme];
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
    // The bracketed camera mark of the shop logo.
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
      text(company.toLocaleUpperCase("de-AT"), split + (W - split) / 2, H * .33, H * .44, brand.white, "600", (W - split) * .86);
      cameraMark(split + H * .3, H * .81, H * .26, brand.white);
      spaced("BILD UND DRUCK", split + (W - split) * .6, H * .815, H * .2, brand.white, H * .07);
    } else if (theme === "banner-brand") {
      const split = W * .66;
      rect(0, 0, split, H, brand.red);
      rect(split, 0, W - split, H, brand.ink);
      rect(split - 1, 0, 2.2, H, brand.white);
      vertical(() => text(company.toLocaleUpperCase("de-AT"), 0, 0, W * .4, brand.white, "600", H * .76), split / 2, H * .52);
      vertical(() => spaced("BILD UND DRUCK", 0, 0, W * .17, brand.white, W * .055), split + (W - split) / 2, H * .36);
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
      for (const [i, line] of ["Dein Fotobuch,", "handgefertigt bei", company].entries()) {
        text(line, left, H * (.53 + i * .065), H * .048, brand.white, "500", split * .9);
      }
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
      text(company.toLocaleUpperCase("de-AT"), split / 2, H * .62, H * .085, brand.white, "600", split * .82);
      for (let i = 0; i < 6; i++) rect(split + W * .05, H * (.22 + i * .1), (W - split) * (.5 + hash(i, 7, 229) * .35), H * .03, "#9a9ca3");
    } else if (theme === "opening-hours") {
      rect(0, 0, W, H, brand.white);
      rect(W * .14, H * .06, W * .72, H * .09, brand.ink);
      rect(W * .42, H * .06, W * .44, H * .09, brand.red);
      text(company.toLocaleUpperCase("de-AT"), W * .64, H * .105, H * .045, brand.white, "700", W * .4);
      text("ÖFFNUNGSZEITEN", W / 2, H * .36, H * .06, "#30333a", "700", W * .82);
      text("Mo–Fr  09.00 – 18.00 Uhr", W / 2, H * .47, H * .045, "#30333a", "500", W * .82);
      text("Sa  10.00 – 17.00 Uhr", W / 2, H * .55, H * .045, "#30333a", "500", W * .82);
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
      // Calendar campaign: headline, discount badge, sample photo and QR code.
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
      ctx.textAlign = "center";
    } else if (theme === "exit-sign") {
      rect(0, 0, W, H, "#0d9a52");
      ctx.strokeStyle = brand.white;
      ctx.lineWidth = .7;
      ctx.strokeRect(1, 1, W - 2, H - 2);
      ctx.strokeRect(3.5, 2.6, 6.4, 9.8);
      ctx.lineCap = "round";
      ctx.lineWidth = 1.4;
      const limb = points => { ctx.beginPath(); ctx.moveTo(...points[0]); for (const point of points.slice(1)) ctx.lineTo(...point); ctx.stroke(); };
      circle(15.6, 3.9, 1.25, brand.white);
      limb([[15, 5.6], [13.8, 8.8]]);
      limb([[14.9, 6.2], [17.2, 7.4], [18.4, 6.4]]);
      limb([[14.9, 6.2], [12.6, 7], [11.8, 8.4]]);
      limb([[13.8, 8.8], [16, 10.4], [15.6, 12.4]]);
      limb([[13.8, 8.8], [12.2, 11], [10.6, 11.4]]);
      rect(26.2, 2.6, 1.8, 5.8, brand.white);
      ctx.fillStyle = brand.white;
      ctx.beginPath();
      ctx.moveTo(22.6, 8.2);
      ctx.lineTo(31.6, 8.2);
      ctx.lineTo(27.1, 12.6);
      ctx.closePath();
      ctx.fill();
    } else if (theme === "poster-passbild" || theme === "poster-bewerbung") {
      // Service posters above the tripod wall; the portraits are drawn figures, not photographs.
      const person = (x, y, s, skin, hair, top, suit) => {
        if (suit) {
          rounded(x - 13 * s, y + 9 * s, 26 * s, 30 * s, 6 * s, top);
          ctx.fillStyle = "#f3f3f1";
          ctx.beginPath();
          ctx.moveTo(x - 3.4 * s, y + 8.6 * s); ctx.lineTo(x + 3.4 * s, y + 8.6 * s); ctx.lineTo(x, y + 17 * s);
          ctx.closePath(); ctx.fill();
          rect(x - .7 * s, y + 10 * s, 1.4 * s, 8 * s, "#33405a");
        } else {
          ctx.fillStyle = hair;
          ctx.beginPath(); ctx.ellipse(x, y + 4 * s, 8.6 * s, 13 * s, 0, 0, Math.PI * 2); ctx.fill();
          rounded(x - 12 * s, y + 10 * s, 24 * s, 28 * s, 7 * s, top);
        }
        rect(x - 2.2 * s, y + 4 * s, 4.4 * s, 6 * s, skin);
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.ellipse(x, y, 5.4 * s, 6.8 * s, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = hair;
        ctx.beginPath(); ctx.ellipse(x, y - 4.2 * s, 5.8 * s, suit ? 3.2 * s : 3.8 * s, 0, Math.PI, Math.PI * 2); ctx.fill();
        ctx.fillRect(x - 5.8 * s, y - 4.4 * s, 11.6 * s, 1.6 * s);
        ctx.strokeStyle = "rgba(60,30,30,.75)";
        ctx.lineWidth = .5 * s;
        ctx.beginPath(); ctx.arc(x, y + 1.6 * s, 2.2 * s, .2 * Math.PI, .8 * Math.PI); ctx.stroke();
        circle(x - 2 * s, y - .8 * s, .55 * s, "#2b2220");
        circle(x + 2 * s, y - .8 * s, .55 * s, "#2b2220");
      };
      rect(0, 0, W, H, gradient("#f1f2f3", "#cfd2d6"));
      rect(0, 0, W, 6.4, "#262a33");
      ctx.textAlign = "left";
      ctx.textAlign = "center";
      rect(W - 31, 1.2, 29, 7.6, brand.red);
      text(company.toLocaleUpperCase("de-AT"), W - 16.5, 4.2, 3.2, brand.white, "800", 26);
      text("BILD UND DRUCK", W - 16.5, 7.4, 1.3, brand.white, "600", 26);
      rect(0, 45, W, 17, "#f7f7f6");
      if (theme === "poster-passbild") {
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 6.4, W, 38.6); ctx.clip();
        person(86, 20, 1.15, "#e9c2a8", "#4a2a1f", "#2c4f98");
        ctx.restore();
        for (let k = 0; k < 4; k++) {
          ctx.save();
          ctx.translate(26 + k * 6, 26 - k * 1.2);
          ctx.rotate((k - 1.5) * .12);
          rect(-6, -8, 12, 16, "#fdfdfb");
          for (const [px, py] of [[-2.8, -3.6], [2.8, -3.6], [-2.8, 4], [2.8, 4]]) {
            rect(px - 2.2, py - 3, 4.4, 6, "#e7ecef");
            circle(px, py - .6, 1.2, "#d9b39a");
            rect(px - 1.8, py + .9, 3.6, 2.1, "#3e5b9f");
          }
          ctx.restore();
        }
        rounded(40, 30, 7, 9, 3, "#e9c2a8");
        spaced("SOFORT ZUM MITNEHMEN", W / 2, 50, 5.4, "#272a30", .9, "500");
        text("FÜR REISEPASS  |  FÜHRERSCHEIN  |  VISUM", W / 2, 55.6, 2.6, "#33363c", "600");
        text("PERSONALAUSWEIS  |  GESUNDHEITSKARTE", W / 2, 59.1, 2.6, "#33363c", "600");
      } else {
        ctx.save();
        ctx.beginPath(); ctx.rect(0, 6.4, W, 38.6); ctx.clip();
        person(34, 21, 1.15, "#8a5a3c", "#1d1715", "#20232b", true);
        rect(78, 10, 33, 33, "#fbfbfa");
        rect(80, 12, 29, 29, "#dfe3e8");
        ctx.beginPath(); ctx.rect(80, 12, 29, 29); ctx.clip();
        person(94.5, 24, .82, "#8a5a3c", "#1d1715", "#20232b", true);
        ctx.restore();
        rect(W / 2 - .2, 47, .4, 13, "#c9cbcf");
        ctx.textAlign = "left";
        text("HIGH CLASS", 6, 49.4, 3.6, "#272a30", "600", 52);
        text("BEWERBUNGSBILD", 6, 53.6, 3.6, "#272a30", "600", 52);
        text("MIT TERMINVEREINBARUNG", 6, 57.6, 2, "#4b4e55", "600", 52);
        ctx.textAlign = "right";
        text("EXPRESS", W - 6, 49.4, 3.6, "#272a30", "600", 52);
        text("BEWERBUNGSBILD", W - 6, 53.6, 3.6, "#272a30", "600", 52);
        text("GLEICH ZUM MITNEHMEN", W - 6, 57.6, 2, "#4b4e55", "600", 52);
        ctx.textAlign = "center";
      }
    } else if (theme === "nature-band") {
      // Alpine flower photographs mounted above the showcases.
      const flower = (x, y, r, petals, color, centre = "#e8c227") => {
        ctx.fillStyle = color;
        for (let k = 0; k < petals; k++) {
          const a = k / petals * Math.PI * 2 + x;
          ctx.beginPath();
          ctx.ellipse(x + Math.cos(a) * r * .55, y + Math.sin(a) * r * .55, r * .55, r * .25, a, 0, Math.PI * 2);
          ctx.fill();
        }
        circle(x, y, r * .22, centre);
      };
      const panelArea = (x, w, draw) => { ctx.save(); ctx.beginPath(); ctx.rect(x, 0, w, H); ctx.clip(); draw(); ctx.restore(); };
      panelArea(0, 62, () => {
        rect(0, 0, 62, H, gradient("#6d6f70", "#232526"));
        ctx.fillStyle = "#151617";
        ctx.beginPath(); ctx.ellipse(30, 40, 12, 15, 0, 0, Math.PI * 2); ctx.fill();
        rounded(14, 52, 34, 40, 9, "#151617");
        rect(24, 38, 16, 9, "#3a3c3e");
        circle(32, 42.5, 3.2, "#0b0b0c");
      });
      panelArea(62, 46, () => {
        rect(62, 0, 46, H, "#1d2416");
        for (let k = 0; k < 9; k++) {
          const x = 66 + hash(k, 1, 301) * 38, y = 22 + hash(k, 2, 301) * 56;
          rect(x - .4, y, .8, H - y, "#4c6a2c");
          ctx.fillStyle = k % 3 ? "#7a4fb4" : "#9a74cf";
          ctx.beginPath(); ctx.ellipse(x, y, 3.4, 5.6, 0, 0, Math.PI * 2); ctx.fill();
          circle(x, y - 1, 1.1, "#f0c330");
        }
      });
      panelArea(108, 36, () => {
        rect(108, 0, 36, H, gradient("#2f6fc4", "#a9cdf0"));
        rect(108, 62, 36, 23, "#5f7a3a");
        for (const [x, y] of [[118, 44], [131, 52], [124, 63]]) {
          rect(x - .5, y, 1, H - y, "#6f8f45");
          ctx.fillStyle = "#f4f0f6";
          ctx.beginPath(); ctx.ellipse(x, y, 5, 8, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = "#c9b6dd";
          ctx.beginPath(); ctx.ellipse(x + 1.6, y + 1, 2.6, 6.6, .2, 0, Math.PI * 2); ctx.fill();
          circle(x, y - 2, 1.2, "#f2b51d");
        }
      });
      panelArea(144, 186, () => {
        rect(144, 0, 186, H, gradient("#7fb1e4", "#e2edf6"));
        ctx.fillStyle = "#4f6b2e";
        ctx.beginPath(); ctx.moveTo(144, 30); ctx.lineTo(240, 2); ctx.lineTo(330, 0); ctx.lineTo(330, H); ctx.lineTo(144, H); ctx.closePath(); ctx.fill();
        for (let k = 0; k < 260; k++) {
          const x = 144 + hash(k, 3, 307) * 186, y = 8 + hash(k, 4, 307) * 77;
          if (y < 30 - (x - 144) * .29) continue;
          rect(x, y, .5, 2.2, hash(k, 6, 307) > .5 ? "#6d8a3d" : "#3e5524");
          if (hash(k, 5, 307) > .55) circle(x, y, .9 + hash(k, 7, 307) * 1.1, hash(k, 8, 307) > .4 ? "#f1d23d" : "#f6f4ee");
        }
        flower(296, 30, 8, 6, "#f8f7f2");
        flower(312, 18, 6, 6, "#f8f7f2");
        flower(282, 52, 7, 6, "#f8f7f2");
      });
      panelArea(330, 130, () => {
        rect(330, 0, 130, H, gradient("#2e3a26", "#151a12"));
        for (let k = 0; k < 14; k++) {
          const x = 336 + hash(k, 9, 311) * 120, y = 10 + hash(k, 10, 311) * 70;
          flower(x, y, 4 + hash(k, 11, 311) * 4, 5, k % 4 ? "#f3f1ea" : "#e9d4ee");
        }
      });
      for (const x of [62, 108, 144, 330]) rect(x - .3, 0, .6, H, "#e6e6e3");
    } else if (theme === "dji-screen" || theme === "dji-lightbox") {
      // Underwater campaign artwork with a diver and a compact drone.
      rect(0, 0, W, H, gradient("#0b3b52", "#04141f"));
      ctx.fillStyle = "rgba(160,220,240,.13)";
      for (let k = 0; k < 6; k++) {
        ctx.beginPath(); ctx.moveTo(W * (.1 + k * .16), 0); ctx.lineTo(W * (.16 + k * .16), 0); ctx.lineTo(W * (.02 + k * .2), H); ctx.lineTo(W * (k * .2 - .04), H); ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = "#3d6f7b";
      ctx.beginPath(); ctx.moveTo(W * .55, H); ctx.lineTo(W * .7, H * .35); ctx.lineTo(W * .82, H * .5); ctx.lineTo(W, H * .2); ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
      const diver = (x, y, s) => {
        ctx.fillStyle = "#0c1a20";
        ctx.beginPath(); ctx.ellipse(x, y, 2.4 * s, 6 * s, .3, 0, Math.PI * 2); ctx.fill();
        circle(x - 1.4 * s, y - 6.8 * s, 1.8 * s, "#0c1a20");
        rect(x - .5 * s, y + 4 * s, 1 * s, 7 * s, "#0c1a20");
        circle(x - 1.2 * s, y - 6.8 * s, .7 * s, "#f0f4f2");
      };
      diver(W * .38, H * .55, Math.min(W, H) / 40);
      if (theme === "dji-screen") {
        ctx.textAlign = "left";
        text("INTRODUCING", W * .06, H * .14, H * .045, "#d6e7ee", "600", W);
        text("DJI MINI 5 PRO", W * .06, H * .25, H * .1, "#f4f7f8", "700", W);
        const dx = W * .74, dy = H * .62, s = H * .06;
        rect(dx - 1.6 * s, dy - .5 * s, 3.2 * s, s, "#9aa2a6");
        for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          ctx.strokeStyle = "#7c8589"; ctx.lineWidth = s * .3;
          ctx.beginPath(); ctx.moveTo(dx, dy); ctx.lineTo(dx + ax * 2.6 * s, dy + ay * 1.2 * s); ctx.stroke();
          ctx.fillStyle = "rgba(200,210,214,.55)";
          ctx.beginPath(); ctx.ellipse(dx + ax * 2.6 * s, dy + ay * 1.2 * s - .3 * s, 1.6 * s, .3 * s, 0, 0, Math.PI * 2); ctx.fill();
        }
        ctx.textAlign = "center";
        text("dji", W * .9, H * .12, H * .1, "#f4f7f8", "800", W * .2);
      }
    } else if (theme === "flyer-digital") {
      rect(0, 0, W, H, "#141414");
      ctx.textAlign = "left";
      text("Wir digitalisieren", 1, 2.2, 1.55, "#f4f4f2", "800", W - 2);
      text("Top Qualität, zuverlässig, günstig", 1, 4, .72, "#d0d0cc", "600", W - 2);
      circle(4.2, 9, 2.6, "#d11d2b");
      ctx.textAlign = "center";
      text("Super 8", 4.2, 8.5, .62, "#fff", "800", 4.6);
      text("in FULL HD", 4.2, 9.5, .5, "#fff", "700", 4.6);
      ctx.textAlign = "left";
      ["Super 8", "Normal 8", "9,5 Pathé", "16mm Film", "35mm Kleinbild", "Videokassetten", "Dias", "Negative"].forEach((line, k) =>
        text(line, 8.4, 7 + k * 1.05, .6, "#cfcfcb", "600", 6.4));
      ctx.textAlign = "center";
      rect(0, 16.6, W, 3.4, "#2a2a2a");
      for (let k = 0; k < 9; k++) { rect(.6 + k * 1.6, 16.9, .8, .5, "#d9d9d6"); rect(.6 + k * 1.6, 19.2, .8, .5, "#d9d9d6"); }
    } else if (theme === "dnp-ds620" || theme === "dnp-ds40") {
      rect(0, 0, W, H, "#c99f69");
      rect(0, 0, W, .5, "#b48a55");
      ctx.textAlign = "left";
      text("DNP", 2, 4.4, 3.8, "#1f2c5c", "900", 14);
      text("PREMIUM DIGITAL", 2, 7.3, 1.1, "#1f2c5c", "700", 20);
      rect(1.2, 8.6, W - 2.4, H - 9.8, "#1f2c5c");
      text("MEDIA SET", 2.6, 12, 2.6, "#f3f3f1", "800", W - 5);
      text(theme === "dnp-ds620" ? "DS620SERIES(6x8)" : "DS40(4x6)", 2.6, 16.6, 3.6, "#f3f3f1", "800", W - 5);
      text(theme === "dnp-ds620" ? "152 x 203 mm · 400 prints" : "102 x 152 mm · 400 prints", 2.6, 20.6, 1.2, "#c9cfe2", "600", W - 5);
      ctx.textAlign = "center";
      rect(30, 1.4, 13, 5.8, "#efe7d8");
      for (let k = 0; k < 5; k++) rect(31 + k * 2.4, 2.4, 1.6, 1.6, "#4a4a4a");
    } else if (theme === "qr-card") {
      rect(0, 0, W, H, "#15161a");
      rect(0, 0, W, H * .22, brand.red);
      text(company.toLocaleUpperCase("de-AT"), W / 2, H * .11, H * .09, brand.white, "800", W * .9);
      rect(W * .18, H * .3, W * .64, W * .64, brand.white);
      const cell = W * .64 / 9;
      for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
        const finder = (r < 3 && c < 3) || (r < 3 && c > 5) || (r > 5 && c < 3);
        if (finder ? !(r % 6 === 1 && c % 6 === 1) : hash(r, c, 271) > .5) rect(W * .18 + c * cell, H * .3 + r * cell, cell, cell, "#111");
      }
      text("UNSERE AKTUELLEN", W / 2, H * .86, H * .055, "#e6e6e6", "700", W * .9);
      text("AKTIONEN", W / 2, H * .93, H * .055, "#e6e6e6", "700", W * .9);
    } else if (theme === "box-flash" || theme === "box-camera") {
      rect(0, 0, W, H, "#f6f6f4");
      rect(W * .08, H * .05, W * .35, H * .05, "#e8641c");
      if (theme === "box-flash") {
        rounded(W * .3, H * .18, W * .4, H * .22, W * .04, "#1d1e21");
        rect(W * .34, H * .21, W * .32, H * .14, "#3a3c40");
        rect(W * .4, H * .4, W * .2, H * .1, "#1d1e21");
        rounded(W * .33, H * .5, W * .34, H * .28, W * .05, "#232428");
        circle(W * .5, H * .62, W * .06, "#e8641c");
        text("V100", W / 2, H * .9, H * .07, "#2a2a2a", "800");
      } else {
        rounded(W * .18, H * .3, W * .64, H * .38, W * .05, "#1d1e21");
        rect(W * .36, H * .22, W * .28, H * .1, "#1d1e21");
        circle(W * .5, H * .5, W * .16, "#0d0e10");
        circle(W * .5, H * .5, W * .11, "#2f3a4a", W * .025);
        text("4K VIDEO", W / 2, H * .85, H * .08, "#2a2a2a", "800");
      }
    } else if (theme === "nature-band-east") {
      const zone = (x, w, draw) => { ctx.save(); ctx.beginPath(); ctx.rect(x, 0, w, H); ctx.clip(); draw(); ctx.restore(); };
      zone(0, 95, () => {
        rect(0, 0, 95, H, gradient("#f0a35c", "#2d4a6e"));
        ctx.fillStyle = "#1b2433";
        ctx.beginPath(); ctx.moveTo(0, 48); ctx.lineTo(28, 20); ctx.lineTo(52, 42); ctx.lineTo(72, 24); ctx.lineTo(95, 46); ctx.lineTo(95, 52); ctx.lineTo(0, 52); ctx.closePath(); ctx.fill();
        rect(0, 52, 95, 33, "#355a7c");
        for (let k = 0; k < 12; k++) rect(10 + hash(k, 1, 401) * 75, 55 + k * 2.3, 6 + hash(k, 2, 401) * 14, .6, "rgba(255,210,150,.5)");
      });
      zone(95, 85, () => {
        rect(95, 0, 85, H, gradient("#26301c", "#10150c"));
        for (let k = 0; k < 11; k++) {
          const x = 102 + hash(k, 3, 403) * 72, y = 14 + hash(k, 4, 403) * 62, r = 3 + hash(k, 5, 403) * 3;
          ctx.fillStyle = k % 3 ? "#f2d43a" : "#8e62c4";
          for (let p = 0; p < 5; p++) { const a = p / 5 * Math.PI * 2; circle(x + Math.cos(a) * r * .6, y + Math.sin(a) * r * .6, r * .5, ctx.fillStyle); }
          circle(x, y, r * .25, "#c9871c");
        }
      });
      zone(180, 120, () => {
        rect(180, 0, 120, H, gradient("#9a9c9e", "#3c3e40"));
        ctx.fillStyle = "#1f2021";
        ctx.beginPath(); ctx.ellipse(232, 34, 9, 12, 0, 0, Math.PI * 2); ctx.fill();
        rounded(214, 44, 36, 50, 10, "#1f2021");
        ctx.fillStyle = "#d8d9da";
        ctx.beginPath(); ctx.ellipse(262, 40, 10, 30, .3, 0, Math.PI * 2); ctx.fill();
      });
      for (const x of [95, 180]) rect(x - .3, 0, .6, H, "#e6e6e3");
    } else if (theme === "dji-lightbox-valley") {
      rect(0, 0, W, H, gradient("#bcd3e3", "#5d7d93"));
      ctx.fillStyle = "#4a6578";
      ctx.beginPath(); ctx.moveTo(0, H * .1); ctx.lineTo(W * .3, H * .55); ctx.lineTo(W * .45, H * .7); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(W, H * .05); ctx.lineTo(W * .62, H * .6); ctx.lineTo(W * .5, H * .7); ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "#2b3c48";
      ctx.beginPath(); ctx.moveTo(0, H * .7); ctx.lineTo(W * .48, H * .68); ctx.lineTo(W, H * .72); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
      for (let k = 0; k < 40; k++) {
        const y = H * (.72 + hash(k, 1, 409) * .28), x = W * (.3 + hash(k, 2, 409) * .4);
        rect(x - (y - H * .7) * .8, y, (y - H * .7) * 1.6 * hash(k, 3, 409), .5, "rgba(230,240,245,.55)");
      }
      const dx = W * .58, dy = H * .52, s = W * .045;
      for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) circle(dx + ax * 1.6 * s, dy + ay * 1.1 * s, s * 1.05, "#b9c2c8", s * .3);
      rounded(dx - s * .9, dy - s * .7, s * 1.8, s * 1.6, s * .3, "#3a3f44");
      circle(dx, dy + s * .2, s * .35, "#0d1014");
      circle(W * .4, H * .5, s * .5, "#2a3036");
    } else if (theme === "dji-strip" || theme === "dji-logo") {
      if (theme === "dji-strip") {
        rect(0, 0, W, H, gradient("#2e4f6c", "#0a1824"));
        for (let k = 0; k < 60; k++) circle(hash(k, 1, 419) * W, hash(k, 2, 419) * H, .2 + hash(k, 3, 419) * .7, "rgba(200,225,240,.5)");
        rounded(W * .52, H * .22, W * .1, H * .6, W * .02, "#1c1e21");
        circle(W * .57, H * .38, W * .03, "#0b0c0e");
        rect(W * .535, H * .55, W * .07, H * .2, "#5d87a8");
      } else {
        rect(0, 0, W, H, gradient("#a3a6a9", "#8d9093"));
        ctx.shadowColor = "rgba(230,245,255,.95)";
        ctx.shadowBlur = H * .12;
      }
      ctx.save();
      ctx.font = "italic 900 " + H * .42 + "px " + sans;
      ctx.fillStyle = "#f6fbff";
      ctx.fillText("dji", theme === "dji-strip" ? W * .16 : W / 2, H * .5);
      ctx.restore();
      ctx.shadowBlur = 0;
    } else if (theme === "dji-sign") {
      rect(0, 0, W, H, "#141518");
      ctx.textAlign = "left";
      text("dji  SDR TRANSMISSION 2", 2, 3, 1.5, "#f2f2f2", "800", W - 4);
      text("Drahtloser Video-Transceiver für mehrere Gruppen", 2, 5.3, .8, "#bdbdbd", "600", W - 4);
      ctx.textAlign = "center";
      rect(2, 7.5, W - 4, 9, "#23252a");
      rect(W * .55, 8.5, W * .3, 7, "#3a3d44");
      for (const [x, y, w, label] of [[2, 18, 12.5, "Auto Channel 2.0"], [15.5, 18, 12.5, "Sender/Empfänger"], [2, 27, 8, "Verbindung"], [11, 27, 8, "Ronin"], [20, 27, 8, "DCI 4K"]]) {
        rect(x, y, w, 8, "#202227");
        text(label, x + w / 2, y + 2, .75, "#d6d6d6", "700", w - 1);
      }
      text("DCI 4K", 24, 32.5, 1.2, "#f2f2f2", "800", 7);
      rect(0, H - 2, W, 2, "#d9d9d9");
    } else if (theme === "counter-front" || theme === "counter-end") {
      // Red perforated steel cladding of the sales counter.
      rect(0, 0, W, H, "#c51f2b");
      ctx.fillStyle = "#6e0f17";
      for (let y = 1.6; y < H; y += 2.2) for (let x = 1.6 + (Math.round(y / 2.2) % 2) * 1.1; x < W; x += 2.2) {
        ctx.beginPath(); ctx.arc(x, y, .55, 0, Math.PI * 2); ctx.fill();
      }
      rect(0, 0, W, 1.2, "#a8151f");
    } else if (theme === "poster-digitalisieren") {
      // Film-to-digital poster on the cellar door: navy bands, red logo box, reels and tapes passing into a screen.
      rect(0, 0, W, H, "#fbfbf9");
      rect(0, 0, W, 15, brand.navy);
      rect(0, H - 9, W, 9, brand.navy);
      for (const [i, x] of [6, 11.5, 17].entries()) { circle(x, 9.5, 2.2, brand.white, .35); rect(x - .7, 9, 1.4, 1, i === 1 ? "#d7d9e4" : brand.white); }
      rect(42, 5.5, 28, 7, brand.red);
      text(company.toLocaleUpperCase("de-AT"), 56, 8.3, 3.6, brand.white, "700", 26);
      rect(42, 12.5, 28, 3.3, brand.ink);
      spaced("BILD UND DRUCK", 58, 14.2, 1.6, brand.white, .45);
      cameraMark(44.5, 14.1, 2.2, brand.white);
      ctx.textAlign = "left";
      text("Wir digitalisieren Ihre Filme", 5, 27, 4.1, "#2a2d3a", "500", 64);
      text("& Videos in höchster Qualität", 5, 32.5, 4.1, "#2a2d3a", "500", 64);
      ctx.textAlign = "center";
      // Reels and cassettes on the left, arrow, television and laptop on the right.
      for (const [x, y, r] of [[10, 47, 5], [19, 46, 5.4], [27, 48, 4.8]]) {
        circle(x, y, r, "#8b8f97"); circle(x, y, r * .75, "#5d6169");
        for (let k = 0; k < 6; k++) circle(x + Math.cos(k) * r * .45, y + Math.sin(k) * r * .45, r * .14, "#c9cbd0");
        circle(x, y, r * .15, "#2b2d33");
      }
      for (const [x, y, w] of [[6, 53, 10], [15, 55, 12], [24, 53, 9]]) { rect(x, y, w, 5, "#26282e"); rect(x + w * .2, y + 1.3, w * .6, 2.2, "#55585f"); }
      ctx.fillStyle = "#1d3f8f";
      ctx.beginPath(); ctx.moveTo(31, 47); ctx.lineTo(39, 47); ctx.lineTo(39, 44); ctx.lineTo(45, 50); ctx.lineTo(39, 56); ctx.lineTo(39, 53); ctx.lineTo(31, 53); ctx.closePath(); ctx.fill();
      rect(46, 40, 24, 15, "#16181d");
      const screen = ctx.createLinearGradient(0, 41, 0, 54);
      screen.addColorStop(0, "#1b3d78"); screen.addColorStop(.6, "#3fa0b8"); screen.addColorStop(1, "#d9eef2");
      ctx.fillStyle = screen; ctx.fillRect(47, 41, 22, 13);
      circle(64, 46, 3.6, "#d6d8dc"); circle(64, 46, 1, "#8b8f97");
      rect(41, 58, 16, 9, "#2d3038"); rect(42, 59, 14, 7, "#5b8fd0"); rect(38, 67, 22, 1.6, "#8b8f97");
      rect(58, 62, 11, 5, "#a7abb2");
      // Film gauges and video formats.
      [["16 mm", 8], ["35 mm", 21], ["Normal 8", 35], ["Super 8", 50], ["9,5 mm", 64]].forEach(([label, x]) => {
        ctx.strokeStyle = "#2a2d3a"; ctx.lineWidth = .3; ctx.strokeRect(x - 6, 72, 12, 3.6);
        text(label, x, 73.9, 1.9, "#2a2d3a", "700", 11);
      });
      [["VHS", 9], ["Hi8", 21], ["VHS-C", 35], ["S-VHS", 51], ["VIDEO 2000", 65]].forEach(([label, x]) => text(label, x, 81, 3.3, "#1b1c22", "900", 13));
      [["MiniDV", 10], ["Betamax", 27], ["Video8", 46], ["Digital8", 62]].forEach(([label, x]) => text(label, x, 88.5, 3, "#1b1c22", "800", 15));
      text("Mehr Informationen hier im Geschäft", W / 2, 100, 3.3, "#2a2d3a", "700", 66);
      rect(0, 104, W, 1, brand.navy);
      text("Filme · Videos · Dias · Negative", W / 2, 112, 2.6, "#5b5e6b", "600", 60);
    } else if (theme === "door-print-cliff") {
      // Aluminium print on the WC door: a wooded sea cliff glowing at dusk above still water.
      const sky = ctx.createLinearGradient(0, 0, 0, H * .62);
      sky.addColorStop(0, "#132a6b"); sky.addColorStop(.55, "#2b4f9c"); sky.addColorStop(.86, "#8a6fa3"); sky.addColorStop(1, "#f08a4b");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H * .62);
      const water = ctx.createLinearGradient(0, H * .62, 0, H);
      water.addColorStop(0, "#c27a59"); water.addColorStop(.25, "#3f4f7a"); water.addColorStop(1, "#0d1424");
      ctx.fillStyle = water; ctx.fillRect(0, H * .62, W, H * .38);
      const cliff = [[0, 34], [10, 30], [17, 26], [24, 22], [31, 27], [38, 36], [45, 52], [50, 70], [54, 92], [57, 115], [56, H * .62], [0, H * .62]];
      ctx.fillStyle = "#4a2a1d";
      ctx.beginPath(); cliff.forEach((point, i) => ctx[i ? "lineTo" : "moveTo"](...point)); ctx.closePath(); ctx.fill();
      for (let i = 0; i < 18; i++) rect(8 + i * 2.6, 60 + i * 3.2, 30 - i, .7, "rgba(214,120,72,.45)");
      for (let i = 0; i < 9; i++) {
        const x = 6 + i * 4.2, top = 14 + hash(i, 7, 271) * 10;
        ctx.fillStyle = "#121a1f";
        ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x + 4, top + 16); ctx.lineTo(x - 4, top + 16); ctx.closePath(); ctx.fill();
      }
      ctx.save(); ctx.globalAlpha = .45; ctx.translate(0, H * 1.24); ctx.scale(1, -1);
      ctx.fillStyle = "#2a1912";
      ctx.beginPath(); cliff.forEach((point, i) => ctx[i ? "lineTo" : "moveTo"](...point)); ctx.closePath(); ctx.fill();
      ctx.restore();
      for (let i = 0; i < 14; i++) rect(hash(i, 1, 277) * W, H * .64 + hash(i, 2, 277) * 40, 6 + hash(i, 3, 277) * 14, .35, "rgba(255,190,140,.35)");
      for (const [x, y] of [[3, 3], [W - 3, 3], [3, H - 3], [W - 3, H - 3]]) circle(x, y, 1, "#c9ccd0");
    } else if (theme === "note-close-door") {
      rect(0, 0, W, H, "#f4f4f1");
      ctx.font = "2.3px 'Times New Roman', Times, serif";
      ctx.fillStyle = "#151515";
      ctx.textAlign = "left";
      ["Bitte die", "Türe", "schliessen!", "", "Danke!!!"].forEach((line, i) => ctx.fillText(line, 3.4, 5 + i * 3.1, W - 5));
      ctx.textAlign = "center";
      rect(8, 0, 5, 1.2, "rgba(220,220,210,.8)");
    } else if (theme === "pass-studio-screen") {
      // Passport-photo software on the station monitor: portrait on pale blue, tool panel at the right.
      rect(0, 0, W, H, "#e9eef5");
      rect(0, 0, W, 1.6, "#2c4a7c");
      rect(W * .74, 2.4, W * .24, H - 4, "#4a4f58");
      for (let i = 0; i < 6; i++) rect(W * .76, 4 + i * 2.6, W * .2, 1.6, i === 1 ? "#d9dde3" : "#6b717b");
      rect(2, 2.6, W * .7, H - 6.5, "#bcd4ee");
      ctx.fillStyle = "#3e2a20"; ctx.beginPath(); ctx.ellipse(16, 13, 6.4, 8.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#e3b79d"; ctx.beginPath(); ctx.ellipse(16.4, 12.4, 4.2, 5.4, 0, 0, Math.PI * 2); ctx.fill();
      rect(9, 18.5, 15, 7, "#3c86c8");
      ctx.textAlign = "left";
      text("silverlab", 3, H - 2.6, 2.2, "#c2185b", "700", 16);
      text("PASS STUDIO", 20, H - 2.6, 2, "#2c4a7c", "700", 18);
      ctx.textAlign = "center";
      rect(0, H - 1.2, W, 1.2, "#23262c");
    } else if (theme === "price-list") {
      rect(0, 0, W, H, "#fbf8f2");
      rect(0, 0, W, 2.4, "#e07a1f");
      text("PASSBILDER", W / 2, 1.3, 1.5, brand.white, "800", W - 1);
      for (let i = 0; i < 9; i++) {
        const y = 4 + i * 2.1;
        if (i === 4) { rect(0, y - .9, W, 1.8, "#f1c08a"); continue; }
        rect(1, y, 6 + (i % 3) * 1.5, .5, "#6d6a64");
        rect(W - 4, y, 3, .5, "#3b3935");
      }
    } else if (theme === "poster-coaching") {
      // Photo-coaching flyer: a woman behind a silver camera, headline in white on blue.
      rect(0, 0, W, H, "#f5f6f8");
      const bg = ctx.createLinearGradient(0, 0, W, 26);
      bg.addColorStop(0, "#1d5fa8"); bg.addColorStop(1, "#7fb4e6");
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, 27);
      rect(1.5, 1.5, 9, 3, brand.red);
      text(company.toLocaleUpperCase("de-AT"), 6, 3, 1.1, brand.white, "800", 8.4);
      ctx.fillStyle = "#e7b9a3"; ctx.beginPath(); ctx.ellipse(21, 13, 6, 8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#1c1c20"; ctx.beginPath(); ctx.ellipse(22, 8, 7, 6, 0, Math.PI, Math.PI * 2); ctx.fill();
      rect(15, 23, 13, 4, "#c0172f");
      rounded(14.5, 9.5, 10, 6.5, 1, "#d6d8dc");
      circle(19.5, 13, 2.6, "#2a2d33"); circle(19.5, 13, 1.4, "#6a7a90");
      ctx.textAlign = "left";
      text("ENDLICH", 2, 10, 3.4, brand.white, "900", 13);
      text("GUTE", 2, 14, 3.4, brand.white, "900", 13);
      text("FOTOS", 2, 18, 3.4, brand.white, "900", 13);
      text("DEIN FOTO-COACHING", 2, 30, 1.6, brand.navy, "800", 26);
      for (let i = 0; i < 4; i++) rect(2, 32.5 + i * 1.6, 16 + (i % 2) * 6, .5, "#8b8e96");
      ctx.textAlign = "center";
      rect(W - 8, 31, 6, 6, "#111"); rect(W - 7, 32, 4, 4, brand.white); rect(W - 6, 33, 2, 2, "#111");
    } else if (theme === "owl-print") {
      // Large wall print on the slat panel: a barn owl in flight against deep green.
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#0d1a0c"); bg.addColorStop(.45, "#3d5d2a"); bg.addColorStop(1, "#0d1a0c");
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      const wing = (sign) => {
        ctx.fillStyle = "#efe9de";
        ctx.beginPath(); ctx.moveTo(W / 2, 42); ctx.quadraticCurveTo(W / 2 + sign * 22, 18, W / 2 + sign * 30, 6);
        ctx.quadraticCurveTo(W / 2 + sign * 26, 32, W / 2 + sign * 8, 52); ctx.closePath(); ctx.fill();
        for (let k = 0; k < 6; k++) rect(W / 2 + sign * (10 + k * 3) - (sign < 0 ? 2.4 : 0), 22 + k * 2.4, 2.4, 9, "rgba(176,150,112,.55)");
      };
      wing(1); wing(-1);
      ctx.fillStyle = "#e9dfcf"; ctx.beginPath(); ctx.ellipse(W / 2, 54, 9, 16, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#f6f2ea"; ctx.beginPath(); ctx.ellipse(W / 2, 40, 7.5, 7, 0, 0, Math.PI * 2); ctx.fill();
      circle(W / 2 - 2.7, 40, 1.3, "#111"); circle(W / 2 + 2.7, 40, 1.3, "#111");
      rect(W / 2 - 4, 68, 2, 9, "#c9b48c"); rect(W / 2 + 2, 68, 2, 9, "#c9b48c");
      text("", W / 2, H - 4, 2, "#ffffff");
    } else if (theme === "tree-painting") {
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#0e2d63"); bg.addColorStop(1, "#1d5a8a");
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      rect(0, H * .78, W, H * .22, "#16314f");
      rect(29, 42, 3, 22, "#2a2016");
      for (const [x, y, r] of [[30, 34, 13], [22, 38, 9], [39, 37, 10], [31, 26, 9]]) circle(x, y, r, "#d4b626");
      for (let i = 0; i < 20; i++) circle(14 + hash(i, 1, 281) * 34, 22 + hash(i, 2, 281) * 22, 1 + hash(i, 3, 281) * 2, "#f0dc5a");
      text("", W / 2, H - 3, 2, "#fff");
    } else if (theme === "magazines-a" || theme === "magazines-b") {
      // A rack shelf of photo magazines and brochures, cover photographs and bold titles.
      rect(0, 0, W, H, "#b9bcc0");
      const covers = theme === "magazines-a"
        ? [["#1f2a22", "#4b7a3f", "FILTER-", "FOTOGRAFIE"], ["#f2f2f0", "#3d5f8a", "KLARE SICHT", "FERNGLÄSER"], ["#141518", "#7a2a2a", "EOS R", "KAMERAS"]]
        : [["#1b1d22", "#c0172f", "PLUS X", "1.000 €"], ["#f4f1ea", "#a04a2a", "PRAXIS-", "TIPPS"], ["#22262c", "#d38a3a", "VOLLFORMAT", "KOMPAKT"]];
      covers.forEach(([paper, photo, title, line], i) => {
        const x = 1.5 + i * 24.3;
        rect(x, 2, 22.5, H - 2, paper);
        const g = ctx.createLinearGradient(0, 7, 0, H);
        g.addColorStop(0, photo); g.addColorStop(1, "#0b0c0e");
        ctx.fillStyle = g; ctx.fillRect(x + 1.2, 8.5, 20, H - 9);
        text(title, x + 11.2, 4.4, 2.6, paper === "#f2f2f0" || paper === "#f4f1ea" ? "#1b1c22" : "#f4f4f2", "900", 20);
        text(line, x + 11.2, 13, 2.2, "#f7f7f4", "800", 19);
      });
    } else if (theme === "hazard-tape") {
      rect(0, 0, W, H, "#f2c418");
      ctx.fillStyle = "#151515";
      for (let x = -6; x < W + 6; x += 6) { ctx.beginPath(); ctx.moveTo(x, H); ctx.lineTo(x + 3, H); ctx.lineTo(x + 3 + H, 0); ctx.lineTo(x + H, 0); ctx.closePath(); ctx.fill(); }
    } else if (theme === "nikon-board") {
      // Camera-history board in the cellar stair: rows of small cameras on grey, yellow brand square.
      rect(0, 0, W, H, "#5c5f63");
      rect(2, 2, W - 4, H - 4, "#6c6f73");
      for (let r = 0; r < 14; r++) for (let c = 0; c < 6; c++) {
        if (r > 3 && r < 7 && c < 2) continue;
        const x = 5 + c * 8.2, y = 6 + r * 6.2;
        rounded(x, y, 6, 3.6, .6, hash(r, c, 283) > .4 ? "#16171a" : "#c9cbce");
        circle(x + 3, y + 2, 1.1, "#2f3236");
      }
      rect(5, 30, 13, 15, "#f6d000");
      text("Nikon", 11.5, 37.5, 3.6, "#111", "900", 12);
    } else if (theme.startsWith("panorama-")) {
      // Large landscape prints above the sales wall: Dolomite peaks, a waterfall, a mountain hut with
      // larches and a lake reflection, painted in layers with seeded ridgelines.
      const seed = { "panorama-waterfall": 301, "panorama-dolomites": 307, "panorama-hut": 311, "panorama-lake": 313 }[theme];
      const ridge = (base, amp, jag, s, step = 1.2) => {
        const points = [];
        for (let x = -2; x <= W + 2; x += step) {
          const broad = Math.sin(x / W * Math.PI * (1.3 + hash(s, 1, 1) * 1.4) + hash(s, 2, 1) * 6) * amp;
          const peaks = Math.pow(Math.abs(Math.sin(x / W * Math.PI * (3 + hash(s, 3, 1) * 3) + hash(s, 4, 1) * 6)), 3) * amp * 1.4;
          points.push([x, base - broad - peaks - (hash(Math.round(x * 3), s, 9) - .5) * jag]);
        }
        return points;
      };
      const fillRidge = (points, color, bottom = H) => {
        ctx.beginPath(); ctx.moveTo(-2, bottom);
        for (const point of points) ctx.lineTo(...point);
        ctx.lineTo(W + 2, bottom); ctx.closePath(); ctx.fillStyle = color; ctx.fill();
      };
      const forest = (y, height, color, density, s) => {
        ctx.fillStyle = color;
        for (let x = -2; x < W + 2; x += density) {
          const h = height * (.6 + hash(Math.round(x * 7), s, 5) * .6), yy = y + (hash(Math.round(x * 5), s, 6) - .5) * 2;
          ctx.beginPath(); ctx.moveTo(x, yy - h); ctx.lineTo(x + h * .28, yy); ctx.lineTo(x - h * .28, yy); ctx.closePath(); ctx.fill();
        }
        rect(-2, y - .2, W + 4, H - y + .4, color);
      };
      const sky = ctx.createLinearGradient(0, 0, 0, H * .6);
      sky.addColorStop(0, theme === "panorama-hut" ? "#3d6fb5" : "#2f6fc1");
      sky.addColorStop(1, theme === "panorama-lake" ? "#c9dcef" : "#a9c9ea");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 5; i++) {
        ctx.fillStyle = "rgba(255,255,255,.55)";
        ctx.beginPath(); ctx.ellipse(hash(i, 1, seed) * W, 6 + hash(i, 2, seed) * 10, 10 + hash(i, 3, seed) * 18, 1.6 + hash(i, 4, seed) * 2, 0, 0, Math.PI * 2); ctx.fill();
      }
      const far = ridge(H * .42, 9, 3.5, seed);
      fillRidge(far, "#9aa7b8");
      // Sunlit dolomite walls with snow in the gullies.
      const rock = ridge(H * .52, 13, 6, seed + 1, .9);
      fillRidge(rock, theme === "panorama-hut" ? "#b98a5f" : "#a99a8c");
      ctx.save();
      ctx.beginPath(); ctx.moveTo(-2, H); for (const point of rock) ctx.lineTo(...point); ctx.lineTo(W + 2, H); ctx.closePath(); ctx.clip();
      for (let i = 0; i < 70; i++) {
        const x = hash(i, 5, seed) * W, top = H * .2 + hash(i, 6, seed) * H * .3;
        rect(x, top, .5 + hash(i, 7, seed) * 1.2, 6 + hash(i, 8, seed) * 12, i % 3 ? "rgba(70,58,50,.35)" : "rgba(245,245,250,.55)");
      }
      ctx.restore();
      forest(H * .7, 7, "#2f4a2c", 1.3, seed + 2);
      if (theme === "panorama-lake") {
        // Mirror the peaks in a calm lake.
        const water = ctx.createLinearGradient(0, H * .72, 0, H);
        water.addColorStop(0, "#5f7f96"); water.addColorStop(1, "#1f3243");
        ctx.fillStyle = water; ctx.fillRect(0, H * .72, W, H * .28);
        ctx.save(); ctx.globalAlpha = .45; ctx.translate(0, H * 1.44); ctx.scale(1, -1);
        fillRidge(rock, "#a99a8c", H * .72); ctx.restore();
        for (let i = 0; i < 26; i++) rect(hash(i, 9, seed) * W, H * .75 + hash(i, 10, seed) * H * .23, 4 + hash(i, 11, seed) * 10, .3, "rgba(230,240,248,.35)");
        forest(H * .735, 3.5, "#243a24", 1, seed + 3);
      } else {
        const meadow = ctx.createLinearGradient(0, H * .72, 0, H);
        meadow.addColorStop(0, theme === "panorama-hut" ? "#8c8a3a" : "#5f7a34"); meadow.addColorStop(1, "#30461f");
        ctx.fillStyle = meadow; ctx.fillRect(0, H * .76, W, H * .24);
        forest(H * .9, 9, "#203520", 1.6, seed + 4);
      }
      if (theme === "panorama-waterfall") {
        // A white fall plunging over a mossy rock band on the left.
        rect(0, H * .25, W * .18, H * .75, "#33402a");
        const fall = ctx.createLinearGradient(W * .07, 0, W * .13, 0);
        fall.addColorStop(0, "rgba(255,255,255,0)"); fall.addColorStop(.5, "rgba(250,252,255,.95)"); fall.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = fall; ctx.fillRect(W * .06, H * .22, W * .08, H * .78);
        ctx.fillStyle = "rgba(235,242,248,.6)"; ctx.beginPath(); ctx.ellipse(W * .1, H * .95, W * .09, H * .1, 0, 0, Math.PI * 2); ctx.fill();
      }
      if (theme === "panorama-hut") {
        // Wooden alpine hut and golden larches in autumn light.
        rect(W * .3, H * .66, 14, 8, "#7a4b2a"); rect(W * .3, H * .66 + 4, 14, .6, "#4e2f1a");
        ctx.fillStyle = "#5a3a26"; ctx.beginPath(); ctx.moveTo(W * .3 - 1.5, H * .66); ctx.lineTo(W * .3 + 7, H * .66 - 5); ctx.lineTo(W * .3 + 15.5, H * .66); ctx.closePath(); ctx.fill();
        for (const [x, y] of [[3, 1.5], [6.5, 3.5], [10, 1.5]]) rect(W * .3 + x, H * .66 + y, 1.6, 1.8, "#e9d9a8");
        for (let i = 0; i < 9; i++) {
          const x = W * .5 + i * 7 + hash(i, 12, seed) * 4, h = 14 + hash(i, 13, seed) * 10, y = H * .78;
          ctx.fillStyle = i % 2 ? "#d48a1f" : "#e6a23a";
          ctx.beginPath(); ctx.moveTo(x, y - h); ctx.lineTo(x + h * .26, y); ctx.lineTo(x - h * .26, y); ctx.closePath(); ctx.fill();
        }
      }
      text("", W / 2, H - 2, 2, "#fff");
      for (let i = 1; i < 3; i++) rect(W * i / 3 - .15, 0, .3, H, "rgba(20,20,20,.25)");
    } else if (theme === "cards-straps" || theme === "cards-cleaning" || theme === "cards-coopph") {
      // A row of retail packs as they hang on the pegboard: strap boxes, cleaning blister cards, glove boxes.
      ctx.fillStyle = "rgba(0,0,0,0)";
      const count = theme === "cards-coopph" ? 8 : theme === "cards-straps" ? 8 : 10, gap = W * .012, w = (W - gap * (count + 1)) / count;
      rect(0, 0, W, H, theme === "cards-coopph" ? "#c9cbcd" : "#b4b6b8");
      for (let i = 0; i < count; i++) {
        const x = gap + i * (w + gap), r = hash(i, 1, theme.length * 37);
        if (theme === "cards-straps") {
          rect(x, 0, w, H, "#f1f0ec"); rect(x, 0, w, H * .12, "#d9d6cf");
          text(r > .5 ? "slide" : "slide lite", x + w / 2, H * .07, H * .06, "#3a3a3a", "600", w * .9);
          const strap = ["#5a4636", "#2b3440", "#6e2a2a", "#3c4a3a", "#7a6a55", "#1e1f22"][i % 6];
          ctx.fillStyle = "#c9c4ba"; ctx.fillRect(x + w * .18, H * .2, w * .64, H * .7);
          ctx.fillStyle = strap; ctx.beginPath(); ctx.moveTo(x + w * .35, H * .22); ctx.lineTo(x + w * .55, H * .22); ctx.lineTo(x + w * .62, H * .88); ctx.lineTo(x + w * .42, H * .88); ctx.closePath(); ctx.fill();
          rect(x + w * .3, H * .5, w * .4, H * .05, "#9a9a9a");
        } else if (theme === "cards-cleaning") {
          const brand = ["#0f5aa8", "#c8102e", "#0f5aa8", "#ffffff", "#c8102e"][i % 5];
          rect(x, H * .05, w, H * .9, "#f5f6f8"); rect(x, H * .05, w, H * .22, brand);
          text(brand === "#c8102e" ? "C" : "hama", x + w / 2, H * .16, H * .1, brand === "#ffffff" ? "#0f5aa8" : "#ffffff", "800", w * .8);
          circle(x + w / 2, H * .58, Math.min(w, H) * .26, ["#1b1c1f", "#2b2d30", "#3a3d42"][i % 3]);
          circle(x + w / 2, H * .58, Math.min(w, H) * .13, "#6a6e75");
        } else {
          rect(x, H * .08, w, H * .84, "#e9eaec");
          ctx.fillStyle = "#cfd2d6"; for (let k = 0; k < 6; k++) ctx.fillRect(x + w * .1, H * (.3 + k * .1), w * .8, H * .03);
          text("COOPH", x + w / 2, H * .2, H * .1, "#2a2b2e", "800", w * .8);
          rect(x + w * .1, H * .78, w * .8, H * .08, ["#d9c7a3", "#a9c1cf", "#c9a9a9", "#b7c9a9"][i % 4]);
        }
      }
    } else if (theme === "pack-tripod" || theme === "pack-hama") {
      // Hanging packs of phone tripods and mini tripods: printed box with a product photo and brand band.
      const hama = theme === "pack-hama";
      rect(0, 0, W, H, hama ? "#1366b3" : "#f4f4f2");
      rect(W * .38, 0, W * .24, H * .08, hama ? "#0b4d8a" : "#d8d8d4");
      rect(0, H * .1, W, H * .12, hama ? "#ffffff" : "#c8102e");
      text(hama ? "hama" : "Manfrotto", W / 2, H * .16, H * .07, hama ? "#1366b3" : "#ffffff", "800", W * .9);
      rect(W * .12, H * .3, W * .76, H * .52, hama ? "#e9f1f8" : "#ffffff");
      ctx.strokeStyle = "#16171a"; ctx.lineWidth = W * .05;
      ctx.beginPath(); ctx.moveTo(W * .5, H * .4); ctx.lineTo(W * .3, H * .78); ctx.moveTo(W * .5, H * .4); ctx.lineTo(W * .7, H * .78); ctx.moveTo(W * .5, H * .4); ctx.lineTo(W * .5, H * .8); ctx.stroke();
      rect(W * .36, H * .32, W * .28, H * .1, "#16171a");
      text(hama ? "Mini-Stativ" : "PIXI", W / 2, H * .9, H * .06, hama ? "#ffffff" : "#16171a", "700", W * .9);
    }
    ctx.restore();
    return true;
  }

  return Object.freeze({ size, surfaces: Object.freeze(surfaces), pixels, fineArt, facadeArt, paintFacadeArt, setCompany });
}));
