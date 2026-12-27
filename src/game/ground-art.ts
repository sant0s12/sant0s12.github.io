/** Pixel art for the surface of planets. See art.ts for ships and space. */
import { COLORS, LETTERS } from './creations';
import { OUTLINE, makeCanvas, putSprite, seeded, type Tint } from './art';
import {
  AIR, BRICK, COLUMNS, CORE, DIRT, GUARDIAN, LAVA, MOBS, ORE, ROWS, TILE, TOP,
  PAINT, blockAt, crackShare, isBuilt, hash, isSolid, wrapColumn, type Mob, type World,
} from './planets';

type Ctx = CanvasRenderingContext2D;
/** Normal, light and dark */
type Shades = [string, string, string];

export type Theme = {
  sky: string[];
  hills: [string, string];
  top: Shades;
  dirt: Shades;
  stone: Shades;
  ore: [string, string];
  glow: string;
  slime: Record<string, string>;
  /** What floats through the air, and how fast it falls */
  weather: { color: string; fall: number; drift: number; count: number };
};

const slime = (r: string, p: string, d: string) => ({ r, p, d, w: '#fff', k: OUTLINE });

export const THEMES: Theme[] = [
  {
    sky: ['#1c0f1f', '#331526', '#54202c', '#7d3030', '#ab4a34', '#d2703d'],
    hills: ['#5e2530', '#431a29'],
    top: ['#a8452f', '#d8693f', '#7a2c2a'], dirt: ['#75383a', '#8d4a45', '#58282f'], stone: ['#54414f', '#6b5564', '#3e2f3d'],
    ore: ['#ffb02e', '#fff3a8'], glow: '#ff8a3c', slime: slime('#ff7a2e', '#ffd27a', '#b8401f'),
    weather: { color: '#ffb02e', fall: -16, drift: 12, count: 26 },
  },
  {
    sky: ['#0f2a45', '#15445c', '#1f6670', '#358a80', '#66b08a', '#a9d49a'],
    hills: ['#2b7a70', '#1e5c60'],
    top: ['#4fae4a', '#8ade62', '#2f7d45'], dirt: ['#7a5a3c', '#94704b', '#5d422d'], stone: ['#64707c', '#7f8c97', '#4a5561'],
    ore: ['#55e0c8', '#d6fff4'], glow: '#7df0b0', slime: slime('#5cc94f', '#c3f79a', '#2d7f3a'),
    weather: { color: '#d8f7a0', fall: 5, drift: 9, count: 16 },
  },
  {
    sky: ['#1a0f38', '#2f1858', '#53297a', '#833f98', '#b964ab', '#eb9bbd'],
    hills: ['#6e3a92', '#4e2a77'],
    top: ['#d36fc0', '#ffaee0', '#93478f'], dirt: ['#7b4b8f', '#9661a8', '#5c3672'], stone: ['#5a4f86', '#7468a3', '#423a69'],
    ore: ['#ff8af0', '#fff'], glow: '#f29bff', slime: slime('#c86bf0', '#f0c4ff', '#7a35a8'),
    weather: { color: '#ffd0f5', fall: -5, drift: 5, count: 22 },
  },
  {
    sky: ['#0b1836', '#142c56', '#234a7c', '#4273a3', '#74a3c8', '#b8d8ea'],
    hills: ['#5b84ad', '#3c6390'],
    top: ['#dcebf7', '#ffffff', '#a9c6e0'], dirt: ['#86a8c9', '#a5c3dd', '#6687ab'], stone: ['#566a90', '#7185ab', '#3f5075'],
    ore: ['#6fd6ff', '#e6fbff'], glow: '#8fe4ff', slime: slime('#6fb8ee', '#d8f3ff', '#3a71ad'),
    weather: { color: '#ffffff', fall: 26, drift: 14, count: 44 },
  },
];
const BRICKS: Shades = ['#8a8398', '#a8a1b5', '#635c72'];

// ── Terrain, painted in pieces that are kept until somebody digs there ──────

const PIECE = 16;
const PIECES = COLUMNS / PIECE;

export class Terrain {
  #world: World;
  #pieces = new Map<number, HTMLCanvasElement>();

  /** Blocks whose color shouldn't show */
  #plain: (index: number) => boolean;

  constructor(world: World, plain: (index: number) => boolean) {
    this.#world = world;
    this.#plain = plain;
  }

  repaint() {
    this.#pieces.clear();
  }

  /** Has the piece with this block, and its neighbors, painted again. */
  changed(index: number) {
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      this.#pieces.delete(Math.floor((row + dy) / PIECE) * PIECES + Math.floor(wrapColumn(column + dx) / PIECE));
    }
  }

  draw(ctx: Ctx, left: number, top: number, width: number, height: number) {
    const size = PIECE * TILE;
    for (let py = Math.max(0, Math.floor(top / size)); py * size < top + height && py * PIECE < ROWS; py++) {
      for (let px = Math.floor(left / size); px * size < left + width; px++) {
        const key = py * PIECES + (((px % PIECES) + PIECES) % PIECES);
        let piece = this.#pieces.get(key);
        if (!piece) this.#pieces.set(key, (piece = this.#paint(key % PIECES, py)));
        ctx.drawImage(piece, px * size - left, py * size - top);
      }
    }
  }

  #paint(px: number, py: number) {
    const { canvas, ctx } = makeCanvas(PIECE * TILE, PIECE * TILE);
    for (let y = 0; y < PIECE; y++) {
      for (let x = 0; x < PIECE; x++) this.#block(ctx, px * PIECE + x, py * PIECE + y, x * TILE, y * TILE);
    }
    return canvas;
  }

  #block(ctx: Ctx, column: number, row: number, x: number, y: number) {
    const world = this.#world;
    const theme = THEMES[world.planet];
    const block = blockAt(world, column, row);
    const dot = (dx: number, dy: number, w: number, h: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(x + dx, y + dy, w, h);
    };
    const speckle = ([base, light, dark]: Shades, salt: number) => {
      dot(0, 0, TILE, TILE, base);
      for (let i = 0; i < 6; i++) {
        const [a, b] = [hash(column * 8 + i, row, salt), hash(column * 8 + i, row, salt + 1)];
        dot(Math.floor(a * 7), Math.floor(b * 8), i % 3 ? 2 : 1, 1, i % 2 ? light : dark);
      }
    };
    if (block === AIR || block === LAVA) {
      // The back wall of caves
      if (row > world.ground[column]) {
        const deep = row > world.ground[column] + 6;
        speckle(deep ? theme.stone : theme.dirt, 5);
        ctx.globalAlpha = 0.58;
        dot(0, 0, TILE, TILE, '#120d1e');
        ctx.globalAlpha = 1;
      }
      return;
    }
    if (isBuilt(block)) {
      dot(0, 0, TILE, TILE, this.#plain(row * COLUMNS + column) ? BRICKS[0] : COLORS[LETTERS[block - PAINT]]);
      dot(0, 0, TILE, 1, '#ffffff38');
      dot(0, TILE - 1, TILE, 1, '#00000038');
      dot(TILE - 1, 0, 1, TILE, '#00000022');
    } else if (block === BRICK) {
      const [base, light, dark] = BRICKS;
      dot(0, 0, TILE, TILE, base);
      for (const line of [0, 4]) {
        dot(0, line, TILE, 1, light);
        dot(0, line + 3, TILE, 1, dark);
        dot((line + column * 4) % 8 === 0 ? 3 : 7, line, 1, 4, dark);
      }
    } else if (block === CORE) {
      speckle(['#2a2438', '#3b3350', '#1b1726'], 3);
    } else {
      speckle(block === DIRT || block === TOP ? theme.dirt : theme.stone, 1);
    }
    if (block === ORE) {
      for (let i = 0; i < 3; i++) {
        const ox = 1 + Math.floor(hash(column, row, 20 + i) * 4);
        const oy = Math.floor(hash(column, row, 30 + i) * 3) + i * 2;
        dot(ox, oy, 2, 2, theme.ore[0]);
        dot(ox, oy, 1, 1, theme.ore[1]);
      }
    }
    const open = (dx: number, dy: number) => !isSolid(blockAt(world, column + dx, row + dy));
    if (block === TOP) {
      dot(0, 0, TILE, 3, theme.top[0]);
      for (let i = 0; i < TILE; i += 2) if (hash(column * 4 + i, row, 40) < 0.6) dot(i, 3, 1, 1 + (i % 4 ? 1 : 0), theme.top[0]);
      dot(0, 2, TILE, 1, theme.top[2]);
    }
    // Dark edges towards the open, light where the sun would hit
    if (open(-1, 0)) dot(0, 0, 1, TILE, OUTLINE);
    if (open(1, 0)) dot(TILE - 1, 0, 1, TILE, OUTLINE);
    if (open(0, 1)) dot(0, TILE - 1, TILE, 1, OUTLINE);
    if (open(0, -1)) {
      dot(0, 0, TILE, 1, OUTLINE);
      dot(open(-1, 0) ? 1 : 0, 1, TILE - (open(-1, 0) ? 1 : 0) - (open(1, 0) ? 1 : 0), 1, isBuilt(block) ? '#ffffff66' : block === TOP ? theme.top[1] : theme.stone[1]);
    }
    // Round off the corners
    for (const [dx, cx] of [[-1, 0], [1, TILE - 1]]) {
      for (const [dy, cy] of [[-1, 0], [1, TILE - 1]]) if (open(dx, 0) && open(0, dy)) ctx.clearRect(x + cx, y + cy, 1, 1);
    }
  }
}

export function putCracks(ctx: Ctx, world: World, left: number, top: number) {
  for (const index of world.cracks.keys()) {
    const x = ((index % COLUMNS) * TILE - left + COLUMNS * TILE * 4) % (COLUMNS * TILE);
    const y = Math.floor(index / COLUMNS) * TILE - top;
    ctx.fillStyle = OUTLINE;
    const share = crackShare(world, index);
    ctx.fillRect(x + 3, y + 1, 1, 4);
    ctx.fillRect(x + 4, y + 4, 2, 1);
    if (share > 0.4) {
      ctx.fillRect(x + 1, y + 5, 3, 1);
      ctx.fillRect(x + 5, y + 2, 1, 2);
    }
  }
}

/** Lava only glows and moves, so it's drawn every time. */
export function putLava(ctx: Ctx, world: World, left: number, top: number, width: number, height: number, now: number) {
  for (let row = Math.floor(top / TILE); row * TILE < top + height; row++) {
    for (let column = Math.floor(left / TILE); column * TILE < left + width; column++) {
      if (blockAt(world, column, row) !== LAVA) continue;
      const x = column * TILE - left;
      const y = row * TILE - top;
      const surface = blockAt(world, column, row - 1) !== LAVA;
      ctx.fillStyle = surface ? '#ff7a2e' : '#d8432a';
      const lift = surface ? Math.round(Math.sin(now / 420 + column) + 1) : 0;
      ctx.fillRect(x, y + lift, TILE, TILE - lift);
      ctx.fillStyle = '#ffd24a';
      if (surface) ctx.fillRect(x, y + lift, TILE, 1);
      else if (hash(column, row, Math.floor(now / 700)) > 0.9) ctx.fillRect(x + 3, y + 3, 2, 1);
    }
  }
}

// ── Background ──────────────────────────────────────────────────────────────

const HILL_PERIOD = 512;

/** Two rows of hills far away. They repeat after `HILL_PERIOD` pixels. */
export function paintHills(planet: number) {
  return THEMES[planet].hills.map((color, layer) => {
    const random = seeded(planet * 10 + layer);
    const { canvas, ctx } = makeCanvas(HILL_PERIOD, 220);
    const waves = [2, 3, 5, 9, 16].map((n) => ({ n, size: (random() * 34) / Math.sqrt(n), turn: random() * 7 }));
    ctx.fillStyle = color;
    for (let x = 0; x < HILL_PERIOD; x++) {
      let height = 60;
      for (const { n, size, turn } of waves) {
        const wave = Math.sin((x / HILL_PERIOD) * Math.PI * 2 * n + turn);
        // Frost and Cinder have pointed mountains, the others round hills.
        height += (planet % 3 === 0 ? 1 - Math.abs(wave) * 2 : wave) * size;
      }
      ctx.fillRect(x, Math.round(80 - height + layer * 22), 1, 220);
    }
    return canvas;
  });
}

export function putHills(ctx: Ctx, hills: HTMLCanvasElement[], width: number, horizon: number, cameraX: number) {
  hills.forEach((hill, layer) => {
    const start = -((((cameraX * (0.12 + layer * 0.13)) % HILL_PERIOD) + HILL_PERIOD) % HILL_PERIOD);
    for (let x = start; x < width; x += HILL_PERIOD) ctx.drawImage(hill, Math.round(x), Math.round(horizon + layer * 8 - 70));
  });
}

// ── Plants, chests and other things that stand around ───────────────────────

const plantCache = new Map<string, HTMLCanvasElement>();

function paintPlant(planet: number, kind: number) {
  const { canvas, ctx } = makeCanvas(40, 56);
  const theme = THEMES[planet];
  const random = seeded(planet * 50 + kind + 3);
  const dot = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };
  const blob = (cx: number, cy: number, r: number, colors: Shades) => {
    for (const [grow, shade] of [[1, 0], [0, 1]]) {
      for (let y = -r - 2; y <= r + 2; y++) {
        for (let x = -r - 2; x <= r + 2; x++) {
          const edge = r + grow + Math.sin(x * 1.7 + y * 1.1) * 0.6;
          if (Math.hypot(x, y * 1.25) > edge) continue;
          const lit = x + y < -r * 0.5 ? colors[1] : x + y > r * 0.6 ? colors[2] : colors[0];
          dot(cx + x, cy + y, 1, 1, shade ? (random() < 0.15 ? colors[2] : lit) : OUTLINE);
        }
      }
    }
  };
  const trunk = (height: number, color: string, dark: string) => {
    dot(18, 56 - height, 4, height, OUTLINE);
    dot(19, 56 - height, 2, height, color);
    dot(20, 56 - height, 1, height, dark);
  };
  if (kind === 2) {
    // Small growth, a bit different on every planet
    for (let i = 0; i < 5; i++) {
      const height = 3 + Math.floor(random() * 6);
      dot(13 + i * 3, 56 - height, 1, height, theme.top[i % 2 ? 2 : 0]);
      if (planet === 1 || planet === 2) dot(12 + i * 3, 55 - height, 3, 2, i % 2 ? '#ffe15a' : theme.glow);
    }
  } else if (planet === 0) {
    // Burnt trunks and black glass
    if (kind === 0) {
      trunk(30, '#4a3038', '#2f1f28');
      for (const [y, side] of [[30, -1], [36, 1], [42, -1]]) {
        for (let i = 0; i < 7; i++) dot(19 + side * (2 + i), y - i * 0.8, 2, 2, i < 6 ? '#3d2830' : theme.ore[0]);
      }
    } else {
      for (const [x, height] of [[12, 14], [18, 26], [24, 18]]) {
        for (let i = 0; i < height; i++) {
          const w = Math.max(1, Math.round((i / height) * 6));
          dot(x + 3 - w / 2 - 1, 56 - height + i, w + 2, 1, OUTLINE);
          dot(x + 3 - w / 2, 56 - height + i, w, 1, '#4c3a52');
          dot(x + 3 - w / 2, 56 - height + i, 1, 1, '#8a6a86');
        }
      }
    }
  } else if (planet === 1) {
    trunk(kind ? 26 : 34, '#8f6540', '#6b4a2e');
    blob(20, kind ? 24 : 18, kind ? 9 : 12, kind ? ['#3fae78', '#7de0a0', '#23785c'] : ['#3fae4c', '#7be06a', '#2a7d3c']);
    if (!kind) blob(11, 26, 6, ['#3fae4c', '#7be06a', '#2a7d3c']);
  } else if (planet === 2) {
    // Crystals, or a mushroom as tall as a tree
    if (kind === 0) {
      trunk(28, '#e9d5f5', '#b99fd0');
      blob(20, 24, 11, ['#e46fd0', '#ffb8ee', '#9a3f9a']);
      dot(9, 27, 23, 10, 'rgba(0,0,0,0)');
      ctx.clearRect(6, 29, 12, 14);
      ctx.clearRect(22, 29, 12, 14);
      for (const x of [13, 20, 26]) dot(x, 19 + (x % 3), 3, 2, '#fff0fb');
    } else {
      for (const [x, height, lean] of [[14, 18, -0.15], [20, 32, 0.05], [26, 20, 0.2]]) {
        for (let i = 0; i < height; i++) {
          const w = i < 4 ? i + 1 : 5;
          const px = x + lean * (height - i) - w / 2;
          dot(px - 1, 56 - height + i, w + 2, 1, OUTLINE);
          dot(px, 56 - height + i, w, 1, '#c877ee');
          dot(px, 56 - height + i, Math.ceil(w / 3), 1, '#f6d3ff');
          dot(px + w - 1, 56 - height + i, 1, 1, '#8740b5');
        }
      }
    }
  } else {
    // Snowy pines
    trunk(12, '#6b5040', '#4a3629');
    const layers = kind ? 3 : 4;
    for (let layer = 0; layer < layers; layer++) {
      const base = 48 - layer * 9;
      for (let i = 0; i < 12; i++) {
        const w = 2 + Math.round(i * (1.5 - layer * 0.2));
        dot(20 - w / 2 - 1, base - 12 + i, w + 2, 1, OUTLINE);
        dot(20 - w / 2, base - 12 + i, w, 1, i < 5 ? '#f4fbff' : i > 9 ? '#24506b' : '#35718a');
        if (i >= 5 && i < 8) dot(20 - w / 2, base - 12 + i, Math.ceil(w / 3), 1, '#dceefa');
      }
    }
  }
  return canvas;
}

/** `x` and `y` are the bottom middle. */
export function putPlant(ctx: Ctx, planet: number, kind: number, x: number, y: number) {
  const key = `${planet} ${kind}`;
  let image = plantCache.get(key);
  if (!image) plantCache.set(key, (image = paintPlant(planet, kind)));
  ctx.drawImage(image, x - 20, y - 56);
}

export function putGlow(ctx: Ctx, planet: number, kind: number, x: number, y: number) {
  const { glow } = THEMES[planet];
  ctx.fillStyle = kind ? '#e9e4d8' : OUTLINE;
  for (const [dx, height] of [[-2, 3], [1, 5]]) {
    ctx.fillStyle = '#e9e4d8';
    ctx.fillRect(x + dx, y - height, 1, height);
    ctx.fillStyle = glow;
    ctx.fillRect(x + dx - 1, y - height - (kind ? 1 : 2), 3, kind ? 1 : 2);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + dx - 1, y - height - (kind ? 1 : 2), 1, 1);
  }
}

const CHEST = ['.LLLLLLLLL.', 'LMMMyyMMMMD', 'LMMMyyMMMMD', 'DDDDyyDDDDD', 'LMMMkkMMMMD', 'LMMMMMMMMMD', 'LMMMMMMMMMD', 'DDDDDDDDDDD'];
const CHEST_OPEN = ['LMMMMMMMMMD', 'LkkkkkkkkkD', 'LkkkkkkkkkD', 'DDDDyyDDDDD', 'LMMMMMMMMMD', 'LMMMMMMMMMD', 'DDDDDDDDDDD'];
const WOOD = { L: '#d9a066', M: '#b07a45', D: '#6b4226', y: '#ffe15a', k: '#2a1a16' };
export const putChest = (ctx: Ctx, x: number, y: number, open: boolean) =>
  putSprite(ctx, `chest ${open}`, open ? CHEST_OPEN : CHEST, WOOD, x, y - 3);

const CRYSTAL = ['..a..', '.abb.', 'aabbc', 'aabbc', '.abc.', '..c..'];
export function putCrystal(ctx: Ctx, planet: number, x: number, y: number) {
  const [base, light] = THEMES[planet].ore;
  putSprite(ctx, `crystal ${planet}`, CRYSTAL, { a: light, b: base, c: base }, x, y);
}
/** Always the same one, for prices and the counter */
export const putGem = (ctx: Ctx, x: number, y: number) =>
  putSprite(ctx, 'gem', CRYSTAL, { a: '#d6fff4', b: '#55e0c8', c: '#2f9e94' }, x, y);

const SATCHEL = ['..DDD..', '.D...D.', 'MMMMMMM', 'MLLyLLD', 'MMMMMMD', '.DDDDD.'];
const SIGN = ['LLLLLLLLL', 'LkkkMkkMD', 'LMMMMMMMD', 'LkkMkkkMD', 'DDDDDDDDD', '....D....', '....D....', '....D....'];
export const putSign = (ctx: Ctx, x: number, y: number) => putSprite(ctx, 'sign', SIGN, WOOD, x, y - 3);
export const putSatchel = (ctx: Ctx, x: number, y: number) => putSprite(ctx, 'satchel', SATCHEL, WOOD, x, y);

const RELICS = [
  ['..rrr..', '.rrorr.', 'rroyorr', 'rroyorr', '.rrorr.', '..rrr..', '...r...'],
  ['...g...', '..ggo..', '.gyyg..', '.gyygg.', '.ggyyg.', '..gggg.', '...gg..'],
  ['...w...', '..wpp..', '.wwppv.', 'wwwppvv', '.wwppv.', '..wpv..', '...v...'],
  ['...w...', 'w..b..w', '.wbbbw.', 'wbbwbbw', '.wbbbw.', 'w..b..w', '...w...'],
];
const GEMS = {
  r: '#c22f2f', o: '#ff7a2e', y: '#ffe98a', g: '#4fae4a', w: '#ffffff', p: '#ff8af0', v: '#9a4fd0', b: '#6fd6ff',
};
export const putRelic = (ctx: Ctx, planet: number, x: number, y: number) =>
  putSprite(ctx, `relic ${planet}`, RELICS[planet], GEMS, x, y);

// ── Pilots and creatures ────────────────────────────────────────────────────

const HEAD = ['..aabb..', '.aabbbb.', '.abWwwwv', '.abwwwvv', '.bbbwvv.', '..cccc..'];
const BODY = ['GGabbb..', 'Ggabbbc.', 'gkabbbc.', 'gkbbbcc.', '.kbbcc..'];
const LEGS = [
  ['..bb.c..', '..bb.c..', '..kk.kk.'],
  ['..bbcc..', '.bb..cc.', '.kk...k.'],
  ['..bbc...', '..cbb...', '..kkk...'],
  ['..bbcc..', '.bbcc...', '.kkk....'],
];
const SUIT = { G: '#d5dae6', g: '#8d95ab', k: '#3a3f55', W: '#e9fbff', w: '#7fd8f2', v: '#3b8fc0' };

export type PilotLook = { aim: number; vx: number; grounded: boolean; jetting: boolean };

/** `x` is the middle, `y` the feet. */
export function putPilot(ctx: Ctx, x: number, y: number, look: PilotLook, tint: Tint, now: number) {
  const facing = Math.cos(look.aim) >= 0 ? 1 : -1;
  const running = look.grounded && Math.abs(look.vx) > 12;
  const step = !look.grounded ? 3 : running ? [1, 2][Math.floor(now / 95) % 2] : 0;
  if (look.jetting) {
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = ['#fff3a8', '#ffb02e', '#e5482d', '#e5482d'][i];
      ctx.fillRect(x - facing * 4 + Math.round(Math.random() * 1.4 - 1), y - 4 + i * 2, i < 2 ? 2 : 1, 2);
    }
  }
  const rows = [...HEAD, ...BODY, ...LEGS[step]];
  putSprite(ctx, `pilot ${tint.base} ${step}`, rows, { ...SUIT, a: tint.light, b: tint.base, c: tint.dark }, x, y - 7, facing);
  // The blaster points where it shoots.
  const [cos, sin] = [Math.cos(look.aim), Math.sin(look.aim)];
  for (const [color, size] of [[OUTLINE, 3], ['#d5dae6', 1]] as const) {
    ctx.fillStyle = color;
    for (let i = 2; i < 8; i++) ctx.fillRect(Math.round(x + cos * i - size / 2), Math.round(y - 6 + sin * i - size / 2), size, size);
  }
}

const SLIMES = [
  ['...rrrrr...', '..rpprrrr..', '.rpprrrrrr.', '.rrwkrwkrr.', 'rrrwkrwkrrr', 'rrrrrrrrrrd', 'rrrrrrrrrdd', '.ddddddddd.'],
  ['...........', '...........', '..rrrrrrr..', '.rpprrrrrr.', 'rrrwkrwkrrr', 'rrrwkrwkrrd', 'rrrrrrrrrdd', 'ddddddddddd'],
];
const CRAWLERS = [
  ['..........yy.', '...rrrrr..y..', '.rrpprrrrkk..', 'rrpprrrrkwkk.', 'rrrrrrrrkkkky', 'ddddddddkkk..', '.k..k..k.....', 'k..k..k......'],
  ['..........yy.', '...rrrrr..y..', '.rrpprrrrkk..', 'rrpprrrrkwkk.', 'rrrrrrrrkkkky', 'ddddddddkkk..', '..k..k..k....', '..k...k..k...'],
];
const FLYERS = [
  ['pp.......pp', '.ppp...ppp.', '..pprrrpp..', '...rwrwr...', '...rkrkr...', '...rrrrd...', '....rdd....', '.....y.....'],
  ['...........', '...........', '...rrrrr...', '..prwrwrp..', '.pprkrkrpp.', 'pp.rrrrd.pp', '....rdd....', '.....y.....'],
];

export function putMob(ctx: Ctx, planet: number, mob: Mob, x: number, y: number, now: number, gray: Tint, aim: number) {
  const palette = { ...THEMES[planet].slime, y: '#ffe15a' };
  const frame = Math.floor(now / 130 + mob.id) % 2;
  if (mob.type === GUARDIAN) return putGuardian(ctx, planet, mob, x, y, now, aim);
  if (mob.type === 0) putSprite(ctx, `slime ${planet} ${mob.grounded}`, SLIMES[mob.grounded ? 1 : 0], palette, x, y - 4);
  else if (mob.type === 1) putSprite(ctx, `crawler ${planet} ${frame}`, CRAWLERS[frame], { ...palette, k: '#3a2c3f' }, x, y - 4, mob.facing);
  else if (mob.type === 2) putSprite(ctx, `flyer ${planet} ${frame}`, FLYERS[frame], palette, x, y - 4);
  else putPilot(ctx, x, y, { aim, vx: mob.vx, grounded: mob.grounded, jetting: !mob.grounded && mob.vy < 0 }, gray, now);
}

/** A stone eye with plates turning around it */
function putGuardian(ctx: Ctx, planet: number, mob: Mob, x: number, y: number, now: number, aim: number) {
  const { slime: colors, stone, ore } = THEMES[planet];
  const cy = y - 13;
  const angry = mob.hp < MOBS[GUARDIAN].hp / 2;
  const disc = (dx: number, dy: number, r: number, color: string) => {
    ctx.fillStyle = color;
    for (let row = -r; row <= r; row++) {
      const half = Math.round(Math.sqrt(r * r - row * row));
      ctx.fillRect(Math.round(x + dx) - half, Math.round(cy + dy) + row, half * 2 + 1, 1);
    }
  };
  for (let i = 0; i < 6; i++) {
    const angle = now / (angry ? 420 : 900) + (i * Math.PI) / 3;
    const reach = 16 + Math.sin(now / 300 + i) * 1.5;
    const [px, py] = [Math.cos(angle) * reach, Math.sin(angle) * reach];
    disc(px, py, 4, OUTLINE);
    disc(px, py, 3, stone[0]);
    disc(px - 1, py - 1, 1, stone[1]);
  }
  disc(0, 0, 12, OUTLINE);
  disc(0, 0, 11, stone[2]);
  disc(-1, -1, 10, stone[0]);
  disc(-3, -4, 5, stone[1]);
  disc(0, 0, 8, OUTLINE);
  disc(0, 0, 7, '#f6f1e4');
  const [ex, ey] = [Math.cos(aim) * 3, Math.sin(aim) * 3];
  disc(ex, ey, 4, angry ? '#e5304a' : colors.r);
  disc(ex, ey, 2, OUTLINE);
  disc(ex - 1, ey - 2, 0, '#fff');
  if (angry && Math.floor(now / 90) % 3 === 0) disc(Math.random() * 20 - 10, Math.random() * 20 - 10, 1, ore[0]);
}

// ── Light ───────────────────────────────────────────────────────────────────

export type Lamp = { x: number; y: number; power: number };

const REACH = 12; // tiles around the view that can still shine into it
let light = new Float32Array(0);
let shade: ReturnType<typeof makeCanvas> | null = null;

/** Darkness underground, with light from the sky and lamps that gets weaker through rock. */
export function putLight(ctx: Ctx, world: World, left: number, top: number, width: number, height: number, lamps: Lamp[]) {
  const firstColumn = Math.floor(left / TILE) - REACH;
  const firstRow = Math.floor(top / TILE) - REACH;
  const columns = Math.ceil(width / TILE) + REACH * 2 + 1;
  const rows = Math.ceil(height / TILE) + REACH * 2 + 1;
  if (light.length !== columns * rows) light = new Float32Array(columns * rows);
  const loss = new Float32Array(columns * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      const [column, row] = [wrapColumn(firstColumn + x), firstRow + y];
      const block = blockAt(world, column, row);
      const solid = isSolid(block);
      light[i] = block === LAVA ? 0.85 : row <= world.ground[column] && !solid ? 1 : block === ORE ? 0.3 : 0;
      loss[i] = solid ? 0.15 : 0.05;
    }
  }
  for (const lamp of lamps) {
    const x = Math.floor((left + lamp.x) / TILE) - firstColumn;
    const y = Math.floor((top + lamp.y) / TILE) - firstRow;
    if (x < 0 || y < 0 || x >= columns || y >= rows) continue;
    light[y * columns + x] = Math.max(light[y * columns + x], lamp.power);
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const i = y * columns + x;
        if (x) light[i] = Math.max(light[i], light[i - 1] - loss[i]);
        if (y) light[i] = Math.max(light[i], light[i - columns] - loss[i]);
      }
    }
    for (let y = rows - 1; y >= 0; y--) {
      for (let x = columns - 1; x >= 0; x--) {
        const i = y * columns + x;
        if (x < columns - 1) light[i] = Math.max(light[i], light[i + 1] - loss[i]);
        if (y < rows - 1) light[i] = Math.max(light[i], light[i + columns] - loss[i]);
      }
    }
  }
  if (shade?.canvas.width !== columns || shade.canvas.height !== rows) shade = makeCanvas(columns, rows);
  const image = shade.ctx.createImageData(columns, rows);
  for (let i = 0; i < light.length; i++) {
    image.data[i * 4] = 10;
    image.data[i * 4 + 1] = 7;
    image.data[i * 4 + 2] = 22;
    image.data[i * 4 + 3] = (1 - Math.min(1, light[i] * 1.5)) * 232;
  }
  shade.ctx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(shade.canvas, firstColumn * TILE - left, firstRow * TILE - top, columns * TILE, rows * TILE);
  ctx.imageSmoothingEnabled = false;
}

