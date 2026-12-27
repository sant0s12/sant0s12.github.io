/** Pixel art, drawn from text grids and a bit of noise, so there are no image files. */

type Palette = Record<string, string>;
type Sprite = { rows: string[]; palette: Palette };

const OUTLINE = '#14101f';

const metal: Palette = { G: '#d5dae6', g: '#8d95ab', k: '#555b73', W: '#e9fbff', w: '#7fd8f2', v: '#3b8fc0' };

/** Three shades of one color: light, normal and dark. */
export type Tint = { light: string; base: string; dark: string };
export const tintOf = (hue: number, saturation = 65): Tint => ({
  light: `hsl(${hue} ${saturation}% 74%)`,
  base: `hsl(${hue} ${saturation}% 56%)`,
  dark: `hsl(${hue} ${saturation}% 37%)`,
});

// Everything points right.
const SHIP = [
  '..aab..........',
  '..babb.........',
  '..bbbbb........',
  'kggbbbbaa......',
  'kGgaaaaaaaa....',
  'kgGaaWWwaaaaG..',
  'kgGbbWwwvbbbbGG',
  'kgGbbwwvvbbbg..',
  'kgkcccccccc....',
  'kkkbbbbcc......',
  '..bbbcc........',
  '..bbcc.........',
  '..ccc..........',
];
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

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d')! };
}

const STEPS = 32;
const cache = new Map<string, HTMLCanvasElement>();

/** Turns a grid by whole pixels, then adds the outline, so it's crisp at every angle. */
function render({ rows, palette }: Sprite, angle: number) {
  const w = Math.max(...rows.map((row) => row.length));
  const h = rows.length;
  const size = Math.ceil(Math.hypot(w, h)) + 3;
  const { canvas, ctx } = makeCanvas(size, size);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (x: number, y: number) => {
    const dx = x + 0.5 - size / 2;
    const dy = y + 0.5 - size / 2;
    const color = rows[Math.floor(dy * cos - dx * sin + h / 2)]?.[Math.floor(dx * cos + dy * sin + w / 2)];
    return color && color !== '.' ? palette[color] : undefined;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const color = at(x, y) ?? ((at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) && OUTLINE);
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return canvas;
}

function put(ctx: CanvasRenderingContext2D, key: string, sprite: () => Sprite, x: number, y: number, angle = 0) {
  const step = ((Math.round((angle / (Math.PI * 2)) * STEPS) % STEPS) + STEPS) % STEPS;
  const id = `${key} ${step}`;
  let image = cache.get(id);
  if (!image) cache.set(id, (image = render(sprite(), (step / STEPS) * Math.PI * 2)));
  ctx.drawImage(image, Math.round(x - image.width / 2), Math.round(y - image.height / 2));
}

type Ctx = CanvasRenderingContext2D;

export const putShip = (ctx: Ctx, x: number, y: number, angle: number, tint: Tint) =>
  put(ctx, `ship ${tint.base}`, () => tinted(SHIP, tint), x, y, angle);
export const putRocket = (ctx: Ctx, x: number, y: number, angle: number, tint: Tint) =>
  put(ctx, `rocket ${tint.base}`, () => tinted(ROCKET, tint), x, y, angle);
export const putArrow = (ctx: Ctx, x: number, y: number, angle: number, tint: Tint) =>
  put(ctx, `arrow ${tint.base}`, () => tinted(ARROW, tint), x, y, angle);

const bolt: Palette = { y: '#ffe15a', o: '#f59a1c' };
export function putCrate(ctx: Ctx, x: number, y: number, isRocket: boolean, tint: Tint) {
  put(ctx, 'crate', () => ({ rows: CRATE, palette: wood }), x, y);
  if (isRocket) putRocket(ctx, x, y, -Math.PI / 4, tint);
  else put(ctx, 'bolt', () => ({ rows: BOLT, palette: bolt }), x, y);
}

const fullHeart: Palette = { r: '#e5304a', p: '#ffb3bd', d: '#a3182f' };
const emptyHeart: Palette = { r: '#3a3450', p: '#4a4364', d: '#2b2640' };
export const putHeart = (ctx: Ctx, x: number, y: number, full: boolean) =>
  put(ctx, `heart ${full}`, () => ({ rows: HEART, palette: full ? fullHeart : emptyHeart }), x, y);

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

/** A circle of single pixels. `part` draws only that share of it, clockwise from the top. */
export function putRing(ctx: Ctx, x: number, y: number, radius: number, color: string, part = 1) {
  ctx.fillStyle = color;
  const count = Math.ceil(radius * 8);
  for (let i = 0; i < count * part; i++) {
    const angle = (i / count) * Math.PI * 2 - Math.PI / 2;
    ctx.fillRect(Math.round(x + Math.cos(angle) * radius), Math.round(y + Math.sin(angle) * radius), 1, 1);
  }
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

export function paintSky(width: number, height: number) {
  const { canvas, ctx } = makeCanvas(width, height);
  for (let y = 0; y < height; y++) {
    const shade = (y / height) * (SKY.length - 1);
    const index = Math.floor(shade);
    ctx.fillStyle = SKY[index];
    ctx.fillRect(0, y, width, 1);
    ctx.fillStyle = SKY[index + 1] ?? SKY[index];
    for (let x = 0; x < width; x++) {
      if (shade - index > (DITHER[(y % 4) * 4 + (x % 4)] + 0.5) / 16) ctx.fillRect(x, y, 1, 1);
    }
  }
  return canvas;
}

/** Repeatable random numbers, so the scenery looks the same on every visit. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
    return ((n ^ (n >>> 14)) >>> 0) / 2 ** 32;
  };
}

const TILE = 6;
type Block = 'grass' | 'dirt' | 'stone' | 'gold';
const BLOCKS: Record<Block, [string, string, string]> = {
  grass: ['#8a5f3f', '#a3744e', '#6d4930'],
  dirt: ['#8a5f3f', '#a3744e', '#6d4930'],
  stone: ['#77798a', '#9294a5', '#5a5c6d'],
  gold: ['#77798a', '#f2c94c', '#5a5c6d'],
};

/** A floating island of blocks. `haze` (0..1) fades it into the sky. */
function paintIsland(seed: number, columns: number, haze: number) {
  const random = seeded(seed);
  const top = 6;
  const rows = top + 4 + Math.ceil(columns / 3);
  const { canvas, ctx } = makeCanvas(columns * TILE + 2, rows * TILE + 2);
  const dot = (x: number, y: number, color: string, w = 1, h = 1) => {
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, y + 1, w, h);
  };
  const grid: (Block | undefined)[][] = Array.from({ length: rows }, () => []);
  const ground: number[] = [];
  let surface = top;
  for (let x = 0; x < columns; x++) {
    if (random() < 0.35) surface = Math.min(top + 1, Math.max(top - 1, surface + (random() < 0.5 ? -1 : 1)));
    ground[x] = surface;
    const middle = 1 - Math.abs((x + 0.5) / columns - 0.5) * 2;
    const depth = 1 + Math.round(middle * (columns / 3) + random() * 1.4);
    for (let i = 0; i < depth && surface + i < rows; i++) {
      const rocky = i > 1 + random() * 2;
      grid[surface + i][x] = i === 0 ? 'grass' : !rocky ? 'dirt' : random() < 0.12 ? 'gold' : 'stone';
    }
  }

  // A tree or two
  for (let x = 2; x < columns - 2; x += 4 + Math.floor(random() * 4)) {
    const px = x * TILE + 2;
    const base = ground[x] * TILE;
    const height = 12 + Math.floor(random() * 7);
    dot(px - 1, base - height, OUTLINE, 4, height);
    dot(px, base - height, '#8f6540', 2, height);
    dot(px + 1, base - height, '#6b4a2e', 1, height);
    const leaves = 7;
    const cy = base - height;
    for (const [grow, colors] of [[1, [OUTLINE]], [0, ['#2f8f3e', '#3fae4c', '#57c95c']]] as const) {
      for (let dy = -leaves - 1; dy <= leaves; dy++) {
        for (let dx = -leaves - 1; dx <= leaves + 1; dx++) {
          const edge = leaves - 0.6 + grow + Math.sin(dx * 1.9 + dy * 1.3 + x) * 0.7;
          if (Math.hypot(dx, dy * 1.2) > edge || cy + dy < 0) continue;
          const light = colors.length === 1 ? 0 : dy - dx * 0.4 < -2 ? 2 : random() < 0.25 ? 0 : 1;
          dot(px + dx, cy + dy, colors[light] ?? colors[0]);
        }
      }
    }
  }

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const block = grid[y][x];
      if (!block) continue;
      const [base, light, dark] = BLOCKS[block];
      const [px, py] = [x * TILE, y * TILE];
      dot(px, py, base, TILE, TILE);
      for (let i = 0; i < 5; i++) {
        const color = random() < (block === 'gold' ? 0.75 : 0.5) ? light : dark;
        dot(px + Math.floor(random() * (TILE - 1)), py + Math.floor(random() * TILE), color, random() < 0.5 ? 2 : 1, 1);
      }
      if (!grid[y - 1]?.[x]) dot(px, py - 1, OUTLINE, TILE, 1);
      if (!grid[y + 1]?.[x]) dot(px, py + TILE, OUTLINE, TILE, 1);
      if (!grid[y][x - 1]) dot(px - 1, py, OUTLINE, 1, TILE);
      if (!grid[y][x + 1]) dot(px + TILE, py, OUTLINE, 1, TILE);
      if (block !== 'grass') continue;
      dot(px, py, '#3fae4c', TILE, 2);
      dot(px, py, '#7be06a', TILE, 1);
      for (let i = 0; i < TILE; i += 2) if (random() < 0.6) dot(px + i, py + 2, '#2f8f3e');
    }
  }
  ctx.globalCompositeOperation = 'source-atop';
  ctx.globalAlpha = haze;
  ctx.fillStyle = '#251e55';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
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
  return canvas;
}

/** Each layer repeats after this many pixels, which is more than any screen shows. */
const PERIOD = 900;
const MARGIN = 130;

function makeScenery() {
  const random = seeded(7);
  const spread = <T>(count: number, make: (i: number) => T) =>
    Array.from({ length: count }, (_, i) => ({ x: random() * PERIOD, y: random() * PERIOD, item: make(i) }));
  // On a loose grid, so islands neither overlap nor leave big gaps.
  const islands = (cells: number, haze: number, smallest: number) =>
    Array.from({ length: cells * cells }, (_, i) => ({
      x: ((i % cells) + 0.1 + random() * 0.45) * (PERIOD / cells),
      y: (Math.floor(i / cells) + 0.1 + random() * 0.55) * (PERIOD / cells),
      item: paintIsland(i * 31 + cells, smallest + Math.floor(random() * 7), haze),
    }));
  return {
    stars: spread(420, () => ({ color: ['#fff', '#cfd3ff', '#8f8fce', '#8f8fce'][Math.floor(random() * 4)], big: random() < 0.07 })),
    moon: paintMoon(),
    far: islands(5, 0.72, 5),
    near: islands(3, 0.45, 9),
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
