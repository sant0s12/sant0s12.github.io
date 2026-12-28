/** Pixel art, drawn from text grids and a bit of noise, so there are no image files. */

import { COLORS } from './creations.ts';
import { damageOf, type Pickup } from './sim.ts';

type Palette = Record<string, string>;
type Sprite = { rows: string[]; palette: Palette };

export const OUTLINE = '#14101f';

const metal: Palette = { G: '#d5dae6', g: '#8d95ab', k: '#555b73', W: '#e9fbff', w: '#7fd8f2', v: '#3b8fc0' };

/** Three shades of one color: light, normal and dark. */
export type Tint = { light: string; base: string; dark: string };
export const tintOf = (hue: number, saturation = 65): Tint => ({
  light: `hsl(${hue} ${saturation}% 74%)`,
  base: `hsl(${hue} ${saturation}% 56%)`,
  dark: `hsl(${hue} ${saturation}% 37%)`,
});

// Everything points right.
const ROCKET = [
  'cb.........',
  'bcb........',
  '.bGGGGGaa..',
  'kgGGGGGaabb',
  '.bgggggbb..',
  'bcb........',
  'cc.........',
];
const BOLT = ['....yy', '...yy.', '..yy..', '.yyyyy', '...yo.', '..yo..', '.yo...', '.o....'];
const HEART = ['.rr.rr.', 'rprrrrr', 'rprrrrr', 'rrrrrrd', '.rrrrd.', '..rrd..', '...d...'];
const ARROW = ['a....', 'aaa..', 'aaaaa', 'bbb..', 'b....'];
const CRATE = [
  'LLLLLLLLLLLLLL',
  'LMMMMMMMMMMMMD',
  'LMDDDDDDDDDDMD',
  'LMDmmmmmmmmDMD',
  'LMDmmmmmmmmDMD',
  'LMDmmmmmmmmDMD',
  'LMDnnnnnnnnDMD',
  'LMDmmmmmmmmDMD',
  'LMDmmmmmmmmDMD',
  'LMDmmmmmmmmDMD',
  'LMDnnnnnnnnDMD',
  'LMDDDDDDDDDDMD',
  'LMMMMMMMMMMMMD',
  'LDDDDDDDDDDDDD',
];
const wood: Palette = { L: '#d9a066', M: '#b07a45', D: '#6b4226', m: '#8a5a34', n: '#754a2a' };

const tinted = (rows: string[], tint: Tint): Sprite => ({
  rows,
  palette: { ...metal, a: tint.light, b: tint.base, c: tint.dark },
});

export function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d')! };
}

const STEPS = 64;
const cache = new Map<string, HTMLCanvasElement>();

/** Turns a grid and adds an outline. Each pixel blends 4×4 samples, which smooths the edges. */
function render({ rows, palette }: Sprite, angle: number) {
  const w = Math.max(...rows.map((row) => row.length));
  const h = rows.length;
  const cells = Array.from({ length: h + 2 }, (_, y) =>
    Array.from({ length: w + 2 }, (_, x) => {
      const at = (cx: number, cy: number) => palette[rows[cy - 1]?.[cx - 1] ?? '.'];
      return at(x, y) ?? ((at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) && OUTLINE);
    }),
  );
  const flat = makeCanvas(w + 2, h + 2);
  cells.forEach((row, y) =>
    row.forEach((color, x) => {
      if (!color) return;
      flat.ctx.fillStyle = color;
      flat.ctx.fillRect(x, y, 1, 1);
    }),
  );
  if (angle === 0) return flat.canvas;
  const source = flat.ctx.getImageData(0, 0, w + 2, h + 2).data;
  const size = Math.ceil(Math.hypot(w, h)) + 3;
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const SAMPLES = 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let i = 0; i < SAMPLES * SAMPLES; i++) {
        const dx = x + ((i % SAMPLES) + 0.5) / SAMPLES - size / 2;
        const dy = y + (Math.floor(i / SAMPLES) + 0.5) / SAMPLES - size / 2;
        const sx = Math.floor(dx * cos + dy * sin + w / 2 + 1);
        const sy = Math.floor(dy * cos - dx * sin + h / 2 + 1);
        if (sx < 0 || sy < 0 || sx >= w + 2 || sy >= h + 2) continue;
        const from = (sy * (w + 2) + sx) * 4;
        if (!source[from + 3]) continue;
        for (let c = 0; c < 3; c++) sum[c] += source[from + c];
        sum[3] += 1;
      }
      if (!sum[3]) continue;
      const to = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) image.data[to + c] = sum[c] / sum[3];
      image.data[to + 3] = (sum[3] / SAMPLES ** 2) * 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function cached(key: string, angle: number, make: (angle: number) => HTMLCanvasElement) {
  const step = ((Math.round((angle / (Math.PI * 2)) * STEPS) % STEPS) + STEPS) % STEPS;
  const id = `${key} ${step}`;
  let image = cache.get(id);
  if (!image) {
    // Players keep making new things, so this mustn't grow forever.
    if (cache.size > 4000) cache.clear();
    cache.set(id, (image = make((step / STEPS) * Math.PI * 2)));
  }
  return image;
}

function put(ctx: CanvasRenderingContext2D, key: string, sprite: () => Sprite, x: number, y: number, angle = 0) {
  const image = cached(key, angle, (turned) => render(sprite(), turned));
  ctx.drawImage(image, Math.round(x - image.width / 2), Math.round(y - image.height / 2));
}

/** Points along one side of the ship, which is mirrored for the other. It flies to the right. */
const WING = [[4, 1.5], [-3.5, 9], [-7.5, 9.5], [-5.5, 2]];
const FIN = [[-3, 1], [-7, 4], [-9, 4], [-7.5, 1]];
const HULL = [[11.5, 0], [6, 2.1], [-1, 3.1], [-7, 2.4], [-8, 0]];

/** What is left of a wing */
const STUMP = [[4, 1.5], [0.6, 4.9], [-1, 4.2], [-2.4, 6.3], [-3.9, 4.7], [-5.9, 5.6], [-5.5, 2]];
const BURNT = '#2c2536';

function renderShip(tint: Tint, angle: number, hp: number, weakSide: number) {
  const broken = damageOf(hp);
  const lostWing = (side: number) => broken.bothWings || (broken.wing && side === weakSide);
  const lostEngine = (side: number) => broken.engine && side === weakSide;
  const size = 27;
  const { canvas, ctx } = makeCanvas(size, size);
  ctx.translate(size / 2, size / 2);
  ctx.rotate(angle);
  ctx.lineJoin = 'round';
  const shape = (points: number[][], side: number) => {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y * side);
    ctx.closePath();
  };
  const fill = (points: number[][], side: number, color: string) => {
    shape(points, side);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const box = (x: number, y: number, width: number, height: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y - height / 2, width, height);
  };
  // The outline goes first, behind everything.
  ctx.strokeStyle = ctx.fillStyle = OUTLINE;
  ctx.lineWidth = 2;
  for (const side of [1, -1]) {
    for (const part of [lostWing(side) ? STUMP : WING, HULL, FIN]) {
      shape(part, side);
      ctx.stroke();
    }
    ctx.fillRect(-10, side * 3.6 - 2.2, 6, 4.4);
    if (!lostWing(side)) ctx.fillRect(-7, side * 8.8 - 1.7, 11, 3.4);
  }
  for (const side of [1, -1]) {
    // Light comes from the top left, so the sides change places as the ship turns.
    const lit = (Math.sin(angle) - Math.cos(angle)) * side * Math.SQRT1_2;
    const wing = lit > 0.35 ? tint.light : lit > -0.35 ? tint.base : tint.dark;
    if (lostWing(side)) {
      fill(STUMP, side, BURNT);
      fill([[4, 1.5], [1.2, 4], [-5.6, 4], [-5.5, 2]], side, wing);
    } else {
      fill(WING, side, wing);
      // A stripe across the wing
      fill([[0.3, 5.2], [-1.4, 6.9], [-6.9, 7.3], [-6.4, 5.4]], side, lit > 0 ? '#f4f6ff' : '#aeb5cc');
      box(-6, side * 8.8, 9, 1.5, lit > 0 ? metal.G : metal.g);
    }
    if (lostEngine(side)) {
      box(-8, side * 3.6, 4, 2.6, BURNT);
    } else {
      box(-9, side * 3.6, 5, 2.6, lit > 0 ? metal.g : metal.k);
      box(-9.2, side * 3.6, 1.4, 2.6, '#ff9d3c');
    }
    fill(HULL, side, lit > 0 ? tint.light : tint.base);
    fill([[11.5, 0], [7.2, 1.7], [7.2, 0]], side, lit > 0 ? '#f4f6ff' : metal.G);
  }
  box(-7, 0, 5, 1.2, tint.dark);
  // Scorch marks, more with every hit
  const marks = [[-2.5, 2.6, 2.4], [5.6, 0.9, 1.6], [-4.6, -1.6, 2.2], [0.2, -2.4, 2]];
  for (const [x, y, size] of marks.slice(0, Math.max(0, 5 - hp))) box(x, y * weakSide, size, size * 0.8, BURNT);
  ctx.fillStyle = OUTLINE;
  ctx.beginPath();
  ctx.ellipse(2.4, 0, 3.9, 2, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = metal.w;
  ctx.beginPath();
  ctx.ellipse(2.4, 0, 3.1, 1.4, 0, 0, Math.PI * 2);
  ctx.fill();
  box(3, 0, 1.7, 1.3, '#fff');
  return canvas;
}

type Ctx = CanvasRenderingContext2D;

export function putShip(ctx: Ctx, x: number, y: number, angle: number, tint: Tint, hp: number, weakSide: number) {
  const key = `ship ${tint.base} ${hp} ${weakSide}`;
  const image = cached(key, angle, (turned) => renderShip(tint, turned, hp, weakSide));
  ctx.drawImage(image, Math.round(x - image.width / 2), Math.round(y - image.height / 2));
}
/** A ship that somebody drew. It loses the same parts as the others. */
export function putDrawnShip(ctx: Ctx, rows: string[], x: number, y: number, angle: number, hp: number, weakSide: number) {
  const broken = damageOf(hp);
  put(ctx, `drawn ${hp} ${weakSide} ${rows.join('/')}`, () => {
    const middle = (rows.length - 1) / 2;
    const damaged = rows.map((row, i) => {
      const side = Math.sign(i - middle);
      const out = Math.abs(i - middle) / (middle || 1);
      const lost = broken.bothWings || (broken.wing && side === weakSide);
      return [...row].map((letter, column) => {
        if (letter === '.') return letter;
        const ragged = (column * 7 + i * 3) % 5 < 2 ? 0.1 : 0;
        if (lost && out > 0.68 - ragged) return '.';
        if (lost && out > 0.5 - ragged) return 'k';
        if (broken.engine && side === weakSide && column < row.length * 0.22) return 'k';
        return hp < 5 && (column * 5 + i * 11) % 37 < 5 - hp ? 'k' : letter;
      }).join('');
    });
    return { rows: damaged, palette: COLORS };
  }, x, y, angle);
}

/** Any other drawing, made to fit into `size` pixels */
export function putPicture(ctx: Ctx, rows: string[], x: number, y: number, angle: number, size: number) {
  const image = cached(`picture ${rows.join('/')}`, angle, (turned) => render({ rows, palette: COLORS }, turned));
  const scale = size / Math.max(rows.length, rows[0].length);
  const [width, height] = [image.width * scale, image.height * scale];
  ctx.imageSmoothingEnabled = scale < 1;
  ctx.drawImage(image, Math.round(x - width / 2), Math.round(y - height / 2), Math.round(width), Math.round(height));
  ctx.imageSmoothingEnabled = false;
}
export const putDrawn = (ctx: Ctx, rows: string[], x: number, feet: number, facing: number) =>
  putSprite(ctx, `made ${rows.join('/')}`, rows, COLORS, x, feet - rows.length / 2, facing);

export const putRocket = (ctx: Ctx, x: number, y: number, angle: number, tint: Tint) =>
  put(ctx, `rocket ${tint.base}`, () => tinted(ROCKET, tint), x, y, angle);
export const putArrow = (ctx: Ctx, x: number, y: number, angle: number, tint: Tint) =>
  put(ctx, `arrow ${tint.base}`, () => tinted(ARROW, tint), x, y, angle);

const bolt: Palette = { y: '#ffe15a', o: '#f59a1c' };
export function putCrate(ctx: Ctx, x: number, y: number, pickup: Pickup, tint: Tint) {
  put(ctx, 'crate', () => ({ rows: CRATE, palette: wood }), x, y);
  if (pickup === 'rocket') putRocket(ctx, x, y, -Math.PI / 4, tint);
  else if (pickup === 'health') putHeart(ctx, x, y, true);
  else put(ctx, 'bolt', () => ({ rows: BOLT, palette: bolt }), x, y);
}

const fullHeart: Palette = { r: '#e5304a', p: '#ffb3bd', d: '#a3182f' };
const emptyHeart: Palette = { r: '#3a3450', p: '#4a4364', d: '#2b2640' };
export const putHeart = (ctx: Ctx, x: number, y: number, full: boolean) =>
  put(ctx, `heart ${full}`, () => ({ rows: HEART, palette: full ? fullHeart : emptyHeart }), x, y);

/** A sprite that never turns, but can face left. */
export function putSprite(ctx: Ctx, key: string, rows: string[], palette: Palette, x: number, y: number, facing = 1) {
  put(ctx, `${key} ${facing}`, () => ({ rows: facing < 0 ? rows.map((row) => [...row].reverse().join('')) : rows, palette }), x, y);
}

/** An inventory slot. */
export function putSlot(ctx: Ctx, x: number, y: number, size: number) {
  ctx.fillStyle = OUTLINE;
  ctx.fillRect(x + 1, y, size - 2, size);
  ctx.fillRect(x, y + 1, size, size - 2);
  ctx.fillStyle = '#6a7fd6';
  ctx.fillRect(x + 1, y + 1, size - 2, size - 2);
  ctx.fillStyle = '#34428f';
  ctx.fillRect(x + 2, y + 2, size - 3, size - 3);
}

/** A thin circle. `part` draws only that share of it, clockwise from the top. */
export function putRing(ctx: Ctx, x: number, y: number, radius: number, color: string, part = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * part);
  ctx.stroke();
}

export function putBar(ctx: Ctx, x: number, y: number, share: number) {
  const width = 16;
  const left = Math.round(x - width / 2);
  ctx.fillStyle = OUTLINE;
  ctx.fillRect(left - 1, y - 1, width + 2, 4);
  ctx.fillStyle = `hsl(${share * 120} 75% 48%)`;
  ctx.fillRect(left, y, Math.round(width * share), 2);
  ctx.fillStyle = `hsl(${share * 120} 80% 68%)`;
  ctx.fillRect(left, y, Math.round(width * share), 1);
}

// ── Background ──────────────────────────────────────────────────────────────

const SKY = ['#0b0a22', '#110f30', '#1a1642', '#251e55', '#332767', '#453177', '#5a3d84'];
/** Even rows and columns of a small pattern, to blend two colors without new ones. */
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

export function paintSky(width: number, height: number, colors = SKY) {
  const { canvas, ctx } = makeCanvas(width, height);
  for (let y = 0; y < height; y++) {
    const shade = (y / height) * (colors.length - 1);
    const index = Math.floor(shade);
    ctx.fillStyle = colors[index];
    ctx.fillRect(0, y, width, 1);
    ctx.fillStyle = colors[index + 1] ?? colors[index];
    for (let x = 0; x < width; x++) {
      if (shade - index > (DITHER[(y % 4) * 4 + (x % 4)] + 0.5) / 16) ctx.fillRect(x, y, 1, 1);
    }
  }
  return canvas;
}

/** Repeatable random numbers, so the scenery looks the same on every visit. */
export function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Makes the outer corners of the steps along an edge see-through, so curves look smooth. */
function soften({ canvas, ctx }: ReturnType<typeof makeCanvas>) {
  const { width, height } = canvas;
  const image = ctx.getImageData(0, 0, width, height);
  const solid = image.data.filter((_, i) => i % 4 === 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!solid[y * width + x]) continue;
      let around = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx >= 0 && ny >= 0 && nx < width && ny < height && solid[ny * width + nx]) around += 1;
        }
      }
      image.data[(y * width + x) * 4 + 3] = Math.min(1, around / 6.5) * 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/** Fades scenery into the sky, so it isn't mistaken for something to avoid. */
function addHaze({ canvas, ctx }: ReturnType<typeof makeCanvas>, haze: number) {
  soften({ canvas, ctx });
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = haze;
  ctx.fillStyle = '#251e55';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

/** From light to dark. */
const ROCKS = [
  ['#b4b3c4', '#8f8ea3', '#6b6a80', '#4b4a60'],
  ['#c09a7d', '#997459', '#735241', '#50382f'],
  ['#9aa6c9', '#7480a8', '#545e85', '#3b4263'],
];
const CRYSTALS = ['#7df0e0', '#f2c94c', '#e58bff'];

/** Light comes from the top left, like on the moon. */
function paintAsteroid(seed: number, radius: number, haze: number) {
  const random = seeded(seed);
  const size = Math.ceil(radius * 2.8) + 2;
  const layer = makeCanvas(size, size);
  const { ctx } = layer;
  const middle = size / 2;
  const colors = ROCKS[Math.floor(random() * ROCKS.length)];
  const crystal = CRYSTALS[Math.floor(random() * CRYSTALS.length)];
  const bumps = [2, 3, 5, 7].map((waves) => ({ waves, height: (0.22 * random()) / Math.sqrt(waves), turn: random() * 7 }));
  const stretch = 0.65 + random() * 0.35;
  const inside = (x: number, y: number) => {
    const dx = x + 0.5 - middle;
    const dy = (y + 0.5 - middle) / stretch;
    const angle = Math.atan2(dy, dx);
    const edge = bumps.reduce((sum, { waves, height, turn }) => sum + height * Math.sin(angle * waves + turn), 1);
    return Math.hypot(dx, dy) < radius * edge;
  };
  const craters = Array.from({ length: 2 + Math.floor(radius / 5) }, () => ({
    x: middle + (random() - 0.5) * radius * 1.3,
    y: middle + (random() - 0.5) * radius * 1.3 * stretch,
    r: 1.5 + random() * radius * 0.2,
  }));
  const hasCrystals = random() < 0.4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!inside(x, y)) {
        if (!inside(x - 1, y) && !inside(x + 1, y) && !inside(x, y - 1) && !inside(x, y + 1)) continue;
        ctx.fillStyle = OUTLINE;
      } else {
        let shade = 1.4 + (x - middle + (y - middle) / stretch) / radius + (random() - 0.5) * 0.7;
        for (const { x: cx, y: cy, r } of craters) {
          const distance = Math.hypot(x - cx, y - cy);
          // The far wall of a crater catches the light.
          if (distance < r) shade += x - cx + y - cy > r * 0.5 ? -0.8 : 1.1;
        }
        ctx.fillStyle = colors[Math.max(0, Math.min(3, Math.floor(shade)))];
        if (hasCrystals && random() < 0.03) ctx.fillStyle = crystal;
      }
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return addHaze(layer, haze);
}

const PLANETS = [
  { colors: ['#f6c48a', '#e29a5f', '#b96a4c', '#7c4344'], ring: '#e8d3a8' },
  { colors: ['#8fe3d2', '#4fb3b5', '#34788f', '#27476b'], ring: '' },
  { colors: ['#f2a3c7', '#cf6aa6', '#8f4489', '#572c66'], ring: '' },
  { colors: ['#b9d0ff', '#7f9ae6', '#5564b8', '#383d80'], ring: '#c9c0ea' },
];

export function paintPlanet(kind: number, radius: number, haze: number) {
  const { colors, ring } = PLANETS[kind % PLANETS.length];
  const size = radius * 4 + 2;
  const layer = makeCanvas(size, size);
  const { ctx } = layer;
  const middle = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - middle;
      const dy = y + 0.5 - middle;
      const distance = Math.hypot(dx, dy);
      // A tilted ring: its lower half passes in front of the planet.
      const across = dy - dx * 0.3;
      const reach = Math.hypot(dx, across * 3.6) / radius;
      const onRing = ring && reach > 1.35 && reach < 1.85 && Math.abs(reach - 1.62) > 0.05;
      if (onRing && (across > 0 || distance > radius)) {
        ctx.fillStyle = ring;
      } else if (distance <= radius) {
        const bands = Math.sin(dy * 0.7 + Math.sin(dx * 0.25 + kind) * 1.2) * 0.35;
        const dither = (DITHER[(y % 4) * 4 + (x % 4)] / 16 - 0.5) * 0.8;
        const shade = 1.5 + ((dx + dy) / radius) * 1.1 + bands + dither;
        ctx.fillStyle = colors[Math.max(0, Math.min(3, Math.floor(shade)))];
      } else continue;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return addHaze(layer, haze);
}

function paintMoon() {
  const size = 40;
  const { canvas, ctx } = makeCanvas(size, size);
  const craters = [[14, 13, 4], [25, 22, 5], [13, 27, 3], [27, 10, 2]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x - 19.5, y - 19.5);
      if (distance > 18) continue;
      const crater = craters.some(([cx, cy, r]) => Math.hypot(x - cx, y - cy) < r);
      const shade = Math.hypot(x - 14, y - 14) > 19;
      ctx.fillStyle = crater ? (shade ? '#a9a5c4' : '#c9c6da') : shade ? '#c4c0d8' : '#eeecf5';
      ctx.fillRect(x, y, 1, 1);
    }
  }
  soften({ canvas, ctx });
  return canvas;
}

/** Each layer repeats after this many pixels, which is more than any screen shows. */
const PERIOD = 900;
const MARGIN = 130;

function makeScenery() {
  const random = seeded(7);
  const spread = <T>(count: number, make: (i: number) => T) =>
    Array.from({ length: count }, (_, i) => ({ x: random() * PERIOD, y: random() * PERIOD, item: make(i) }));
  // On a loose grid, so things neither overlap nor leave big gaps.
  const scatter = (cells: number, paint: (i: number) => HTMLCanvasElement) =>
    Array.from({ length: cells * cells }, (_, i) => ({
      x: ((i % cells) + 0.1 + random() * 0.5) * (PERIOD / cells),
      y: (Math.floor(i / cells) + 0.1 + random() * 0.5) * (PERIOD / cells),
      item: paint(i),
    }));
  return {
    stars: spread(420, () => ({ color: ['#fff', '#cfd3ff', '#8f8fce', '#8f8fce'][Math.floor(random() * 4)], big: random() < 0.07 })),
    moon: paintMoon(),
    far: scatter(6, (i) => paintAsteroid(i + 100, 4 + random() * 7, 0.6)),
    near: scatter(4, (i) => paintAsteroid(i + 200, 9 + random() * 13, 0.4)),
  };
}

let scenery: ReturnType<typeof makeScenery> | undefined;

const mod = (n: number) => ((n % PERIOD) + PERIOD) % PERIOD;

/** `cameraX` and `cameraY` are in pixels and don't wrap. */
export function putScenery(ctx: Ctx, width: number, height: number, cameraX: number, cameraY: number, now: number) {
  scenery ??= makeScenery();
  const { stars, moon, far, near } = scenery;
  for (const { x, y, item } of stars) {
    const sx = Math.round(mod(x - cameraX * 0.08));
    const sy = Math.round(mod(y - cameraY * 0.08));
    if (sx > width || sy > height) continue;
    ctx.fillStyle = item.color;
    ctx.fillRect(sx, sy, 1, 1);
    if (item.big && Math.sin(now / 600 + x) > -0.3) {
      ctx.fillRect(sx - 1, sy, 3, 1);
      ctx.fillRect(sx, sy - 1, 1, 3);
    }
  }
  ctx.drawImage(moon, Math.round(width * 0.72), Math.round(height * 0.14));
  for (const [layer, speed] of [[far, 0.22], [near, 0.45]] as const) {
    for (const { x, y, item } of layer) {
      const sx = Math.round(mod(x - cameraX * speed)) - MARGIN;
      const sy = Math.round(mod(y - cameraY * speed)) - MARGIN;
      if (sx < width && sy < height) ctx.drawImage(item, sx, sy);
    }
  }
}
