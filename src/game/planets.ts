/**
 * Planets you can land on: how they're built and how everything on them moves.
 * No DOM and no network. The terrain comes from whole-number noise, so every
 * browser builds exactly the same world and only changes have to be sent.
 *
 * Positions are in pixels of the art. `x` is the middle of a body, `y` its feet.
 */

import { creatureCost, type Creature } from './creations.ts';

export const TILE = 8;
export const COLUMNS = 192;
export const ROWS = 104;
/** Planets are round: walk far enough and you're back where you started. */
export const LENGTH = COLUMNS * TILE;

export const AIR = 0;
export const TOP = 1;
export const DIRT = 2;
export const STONE = 3;
export const ORE = 4;
export const BRICK = 5;
export const LAVA = 6;
export const CORE = 7;
/** Blocks that players placed: this plus the number of the color */
export const PAINT = 8;
export const PAINTS = 16;
/** Shots it takes to break each kind of block. What players built breaks with one. */
const HARDNESS = [0, 1, 1, 2, 2, 3, Infinity, Infinity];
const hardnessOf = (block: number) => HARDNESS[block] ?? 1;

export const SLIME = 0;
export const CRAWLER = 1;
export const FLYER = 2;
export const GUARDIAN = 3;
export const HUNTER = 4;
/** Made by a player, see `Creature` */
export const CUSTOM = 5;

export type Planet = {
  name: string;
  /** Where it is in space, in world units */
  x: number;
  y: number;
  radius: number;
  gravity: number;
  /** How fast you can change direction on the ground. Low is slippery. */
  grip: number;
  hills: number;
  lavaRow: number;
  mobs: number[];
  relic: string;
  hint: string;
};

export const PLANETS: Planet[] = [
  {
    name: 'Cinder', x: 330, y: 380, radius: 66, gravity: 430, grip: 900, hills: 13, lavaRow: ROWS - 33,
    mobs: [SLIME, CRAWLER, SLIME], relic: 'Ember Heart', hint: 'Lava runs deep here. Watch your step.',
  },
  {
    name: 'Verdia', x: 1230, y: 300, radius: 62, gravity: 430, grip: 900, hills: 9, lavaRow: ROWS - 8,
    mobs: [SLIME, SLIME, CRAWLER, FLYER], relic: 'First Seed', hint: 'Lush and full of caves. Something hops in the grass.',
  },
  {
    name: 'Lumen', x: 420, y: 1240, radius: 54, gravity: 215, grip: 900, hills: 16, lavaRow: ROWS - 8,
    mobs: [FLYER, FLYER, SLIME], relic: 'Singing Prism', hint: 'Gravity is weak here. Jump!',
  },
  {
    name: 'Frost', x: 1270, y: 1150, radius: 64, gravity: 430, grip: 210, hills: 11, lavaRow: ROWS - 8,
    mobs: [CRAWLER, FLYER, CRAWLER], relic: 'Frozen Star', hint: 'Ice everywhere. It takes a while to stop.',
  },
];

// ── Building a planet ───────────────────────────────────────────────────────

/** 0 to 1, the same in every browser */
export function hash(x: number, y: number, seed: number) {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = Math.imul(n ^ (n >>> 16), 2246822519);
  return ((n ^ (n >>> 15)) >>> 0) / 2 ** 32;
}

/** Smooth noise that repeats around the planet. `cells` is the number of bumps around it. */
function noise(column: number, row: number, cells: number, seed: number) {
  const size = COLUMNS / cells;
  const cx = Math.floor(column / size);
  const cy = Math.floor(row / size);
  const ease = (t: number) => t * t * (3 - 2 * t);
  const tx = ease(column / size - cx);
  const ty = ease(row / size - cy);
  const at = (x: number, y: number) => hash(x % cells, y, seed);
  const above = at(cx, cy) * (1 - tx) + at(cx + 1, cy) * tx;
  const below = at(cx, cy + 1) * (1 - tx) + at(cx + 1, cy + 1) * tx;
  return above * (1 - ty) + below * ty;
}

export const wrapX = (x: number) => ((x % LENGTH) + LENGTH) % LENGTH;
export const deltaX = (a: number, b: number) => wrapX(b - a + LENGTH / 2) - LENGTH / 2;
export const wrapColumn = (column: number) => ((column % COLUMNS) + COLUMNS) % COLUMNS;

type Spot = { x: number; y: number };

export type Edit = { block: number; changes: number };

export type World = {
  planet: number;
  blocks: Uint8Array;
  /** Damage on blocks that aren't broken yet, only known to whoever shoots at them */
  cracks: Map<number, number>;
  /** The first row below the open sky, for every column. Doesn't change when somebody digs. */
  ground: number[];
  /** Columns that are flat enough for a ship */
  pads: number[];
  chests: Spot[];
  /** Plants in caves, which glow */
  glows: (Spot & { kind: number })[];
  plants: { column: number; kind: number }[];
  relic: Spot;
  /** Can't be broken: the ground under ships, chests and relics */
  fixed: Set<number>;
  /** Nothing can be built here: landing places, and around chests and relics */
  keep: Set<number>;
  /**
   * What players changed. The higher number of changes wins, then the higher
   * block, so everyone ends up with the same, in whatever order they hear of it.
   */
  edits: Map<number, Edit>;
};

export const PAD = 4; // columns on each side of the middle
const CHAMBER = { width: 24, height: 13 };
const RUIN = { width: 12, height: 7 };

export function buildWorld(planet: number): World {
  const { hills, lavaRow } = PLANETS[planet];
  const seed = planet * 1000 + 17;
  const blocks = new Uint8Array(COLUMNS * ROWS);
  const at = (column: number, row: number) => row * COLUMNS + wrapColumn(column);

  const ground = Array.from({ length: COLUMNS }, (_, x) => {
    const height = noise(x, 0, 4, seed) * 0.55 + noise(x, 0, 12, seed + 1) * 0.3 + noise(x, 0, 32, seed + 2) * 0.15;
    return Math.round(26 + (height - 0.5) * 3.2 * hills);
  });
  // Flat places for ships and ruins, evenly around the planet
  const pads = [0, 1, 2, 3, 4, 5].map((i) => i * 32 + 8);
  const ruins = [1, 4].map((i) => i * 32 + 24);
  const flat = new Set<number>();
  for (const [middles, reach] of [[pads, PAD], [ruins, RUIN.width / 2 + 1]] as const) {
    for (const middle of middles) {
      const level = ground[middle];
      for (let x = middle - reach; x <= middle + reach; x++) {
        ground[wrapColumn(x)] = level;
        flat.add(wrapColumn(x));
      }
    }
  }

  for (let x = 0; x < COLUMNS; x++) {
    const top = ground[x];
    const soil = 4 + Math.floor(noise(x, 9, 24, seed + 3) * 5);
    // Some caves reach the surface.
    const open = !flat.has(x) && noise(x, 50, 12, seed + 4) > 0.6;
    for (let y = top; y < ROWS; y++) {
      const depth = y - top;
      let block = depth === 0 ? TOP : depth < soil ? DIRT : STONE;
      const tunnel =
        Math.abs(noise(x, y, 14, seed + 5) - 0.5) < 0.05 || Math.abs(noise(x, y * 1.6, 10, seed + 6) - 0.5) < 0.045;
      const cavern = depth > 9 && noise(x, y * 1.4, 16, seed + 7) > 0.7;
      if ((tunnel || cavern) && (depth > 4 || open)) block = y >= lavaRow ? LAVA : AIR;
      else if (depth > 5 && noise(x, y, 64, seed + 8) > 0.86 - (depth / ROWS) * 0.12) block = ORE;
      if (y >= ROWS - 3) block = CORE;
      blocks[at(x, y)] = block;
    }
  }

  // Islands in the sky, where gravity is weak enough to reach them
  if (planet === 2) {
    for (let i = 0; i < 7; i++) {
      const middle = i * 27 + 22 + Math.floor(hash(i, 1, seed) * 8);
      const half = 4 + Math.floor(hash(i, 2, seed) * 4);
      const level = Math.max(3, ground[wrapColumn(middle)] - 15 - Math.floor(hash(i, 3, seed) * 5));
      for (let dx = -half; dx <= half; dx++) {
        const depth = 1 + Math.floor((half - Math.abs(dx)) * 0.7);
        for (let dy = 0; dy < depth; dy++) blocks[at(middle + dx, level + dy)] = dy === 0 ? TOP : dy === 2 ? ORE : DIRT;
      }
    }
  }

  const chests: Spot[] = [];
  for (const middle of ruins) {
    const floor = ground[middle];
    for (let dx = -RUIN.width / 2; dx <= RUIN.width / 2; dx++) {
      const wall = Math.abs(dx) === RUIN.width / 2;
      for (let dy = 1; dy <= RUIN.height; dy++) {
        // Doors on both sides, and a roof with holes
        const roof = dy === RUIN.height && hash(dx + 50, middle, seed) > 0.25;
        blocks[at(middle + dx, floor - dy)] = (wall && dy > 3) || roof ? BRICK : AIR;
      }
      blocks[at(middle + dx, floor)] = BRICK;
    }
    chests.push({ x: middle * TILE + TILE / 2, y: floor * TILE });
  }

  // The relic waits in a chamber deep down, opposite the first landing pad.
  const relicColumn = 88 + Math.floor(hash(3, 3, seed) * 30);
  const floor = ROWS - 15;
  for (let dx = -CHAMBER.width / 2; dx <= CHAMBER.width / 2; dx++) {
    for (let dy = 0; dy <= CHAMBER.height; dy++) {
      const edge = Math.abs(dx) === CHAMBER.width / 2 || dy === 0 || dy === CHAMBER.height;
      const door = Math.abs(dx) === CHAMBER.width / 2 && dy >= 1 && dy <= 3;
      blocks[at(relicColumn + dx, floor - dy)] = edge && !door ? BRICK : AIR;
    }
  }
  for (const dx of [-1, 0, 1]) blocks[at(relicColumn + dx, floor - 1)] = BRICK;
  const relic = { x: relicColumn * TILE + TILE / 2, y: (floor - 1) * TILE };

  const glows: World['glows'] = [];
  for (let y = 4; y < ROWS - 4; y++) {
    for (let x = 0; x < COLUMNS; x++) {
      if (y < ground[x] + 5 || blocks[at(x, y)] !== AIR) continue;
      const below = blocks[at(x, y + 1)];
      if (below === AIR || below === LAVA) continue;
      const spot = { x: x * TILE + TILE / 2, y: (y + 1) * TILE };
      const inChamber = Math.abs(deltaX(spot.x, relic.x)) < CHAMBER.width * 4 && Math.abs(y - floor + 6) < 8;
      if (inChamber) continue;
      const chance = hash(x, y, seed + 9);
      if (chance > 0.955) glows.push({ ...spot, kind: Math.floor(hash(x, y, seed + 10) * 2) });
      else if (chance < 0.022 && chests.length < 22) {
        const clear = chests.every((c) => Math.abs(deltaX(c.x, spot.x)) > 80 || Math.abs(c.y - spot.y) > 80);
        if (clear) chests.push(spot);
      }
    }
  }

  const plants: World['plants'] = [];
  for (let x = 0; x < COLUMNS; x += 1) {
    if (flat.has(x) || blocks[at(x, ground[x])] !== TOP || hash(x, 7, seed) > 0.3) continue;
    if (plants.length && x - plants[plants.length - 1].column < 3) continue;
    plants.push({ column: x, kind: Math.floor(hash(x, 8, seed) * 3) });
  }

  const fixed = new Set<number>();
  for (const pad of pads) for (let dx = -PAD; dx <= PAD; dx++) for (let dy = 0; dy < 2; dy++) fixed.add(at(pad + dx, ground[pad] + dy));
  for (const { x, y } of [...chests, relic]) fixed.add(at(Math.floor(x / TILE), y / TILE));

  const keep = new Set<number>();
  const free = (column: number, row: number, half: number, height: number) => {
    for (let dx = -half; dx <= half; dx++) for (let dy = 0; dy < height; dy++) keep.add(at(column + dx, row - dy));
  };
  for (const pad of pads) free(pad, ground[pad] - 1, PAD, 12);
  for (const { x, y } of chests) free(Math.floor(x / TILE), y / TILE - 1, 1, 2);
  free(relicColumn, relic.y / TILE - 1, 3, 4);

  return { planet, blocks, cracks: new Map(), ground, pads, chests, glows, plants, relic, fixed, keep, edits: new Map() };
}

// ── Blocks ──────────────────────────────────────────────────────────────────

export const blockAt = (world: World, column: number, row: number) =>
  row < 0 ? AIR : row >= ROWS ? CORE : world.blocks[row * COLUMNS + wrapColumn(column)];
export const isSolid = (block: number) => block !== AIR && block !== LAVA;
const solidAt = (world: World, x: number, y: number) =>
  isSolid(blockAt(world, Math.floor(x / TILE), Math.floor(y / TILE)));

/** Returns what was there, or air if there's nothing to break. */
export function breakBlock(world: World, index: number): number {
  const block = world.blocks[index];
  if (!isSolid(block) || block === CORE || world.fixed.has(index)) return AIR;
  change(world, index, AIR);
  return block;
}

function change(world: World, index: number, block: number) {
  world.edits.set(index, { block, changes: (world.edits.get(index)?.changes ?? 0) + 1 });
  world.blocks[index] = block;
  world.cracks.delete(index);
}

export const isBuilt = (block: number) => block >= PAINT;
export const canBuild = (world: World, index: number) => world.blocks[index] === AIR && !world.keep.has(index) && index >= COLUMNS;

/** Places a block of a color. Returns whether there was room. */
export function build(world: World, index: number, paint: number) {
  if (!canBuild(world, index)) return false;
  change(world, index, PAINT + paint);
  return true;
}

/** Takes over a change that somebody else made. Returns whether it was news. */
export function applyEdit(world: World, index: number, { block, changes }: Edit) {
  if (world.fixed.has(index) || (block !== AIR && world.keep.has(index)) || world.blocks[index] === CORE) return false;
  const old = world.edits.get(index);
  if (old && (old.changes > changes || (old.changes === changes && old.block >= block))) return false;
  world.edits.set(index, { block, changes });
  world.cracks.delete(index);
  const same = world.blocks[index] === block;
  world.blocks[index] = block;
  return !same;
}

/** Weakens a block. Returns true once it should break. */
export function crack(world: World, index: number, power: number) {
  const hardness = hardnessOf(world.blocks[index]);
  if (!isSolid(world.blocks[index]) || hardness === Infinity || world.fixed.has(index)) return false;
  const damage = (world.cracks.get(index) ?? 0) + power;
  world.cracks.set(index, damage);
  return damage >= hardness;
}
export const crackShare = (world: World, index: number) =>
  Math.min(1, (world.cracks.get(index) ?? 0) / hardnessOf(world.blocks[index]));

/** All blocks a blast at this point breaks */
export function blastBlocks(world: World, x: number, y: number, radius: number) {
  const found: number[] = [];
  const reach = Math.ceil(radius / TILE);
  const [cx, cy] = [Math.floor(x / TILE), Math.floor(y / TILE)];
  for (let row = Math.max(0, cy - reach); row <= Math.min(ROWS - 1, cy + reach); row++) {
    for (let column = cx - reach; column <= cx + reach; column++) {
      const distance = Math.hypot((column + 0.5) * TILE - x, (row + 0.5) * TILE - y);
      const block = blockAt(world, column, row);
      if (distance < radius && isSolid(block) && block !== CORE) found.push(row * COLUMNS + wrapColumn(column));
    }
  }
  return found;
}

/** Whether nothing solid is between two points */
export function canSee(world: World, ax: number, ay: number, bx: number, by: number) {
  const dx = deltaX(ax, bx);
  const dy = by - ay;
  const steps = Math.ceil(Math.hypot(dx, dy) / 4);
  for (let i = 1; i < steps; i++) if (solidAt(world, ax + (dx * i) / steps, ay + (dy * i) / steps)) return false;
  return true;
}

// ── Moving around ───────────────────────────────────────────────────────────

export type Body = { x: number; y: number; vx: number; vy: number; width: number; height: number; grounded: boolean };

export function isBlocked(world: World, x: number, y: number, width: number, height: number) {
  for (let row = Math.floor((y - height) / TILE); row <= Math.floor((y - 0.01) / TILE); row++) {
    for (let column = Math.floor((x - width / 2) / TILE); column <= Math.floor((x + width / 2 - 0.01) / TILE); column++) {
      if (isSolid(blockAt(world, column, row))) return true;
    }
  }
  return false;
}

export const inLava = (world: World, body: Body) =>
  blockAt(world, Math.floor(body.x / TILE), Math.floor((body.y - 2) / TILE)) === LAVA;

/** Moves a body and stops it at blocks. It walks up single blocks by itself. Returns true if a wall stopped it. */
export function moveBody(world: World, body: Body, dt: number) {
  const steps = Math.max(1, Math.ceil((Math.max(Math.abs(body.vx), Math.abs(body.vy)) * dt) / 4));
  const part = dt / steps;
  const { width, height } = body;
  let stopped = false;
  const wasGrounded = body.grounded;
  body.grounded = false;
  for (let i = 0; i < steps; i++) {
    const x = body.x + body.vx * part;
    if (!isBlocked(world, x, body.y, width, height)) body.x = x;
    else if (wasGrounded && body.vy >= 0 && !isBlocked(world, x, body.y - TILE, width, height)) {
      body.x = x;
      body.y -= TILE;
    } else {
      body.vx = 0;
      stopped = true;
    }
    const y = body.y + body.vy * part;
    if (!isBlocked(world, body.x, y, width, height)) {
      body.y = y;
      continue;
    }
    if (body.vy > 0) {
      body.y = Math.floor(y / TILE) * TILE;
      // Only if that spot is free, or a body inside a wall would jump upwards
      if (isBlocked(world, body.x, body.y, width, height)) body.y = Math.min(y, Math.ceil(body.y / TILE) * TILE);
      body.grounded = true;
    }
    body.vy = 0;
  }
  body.x = wrapX(body.x);
  if (body.y < height - 60) {
    body.y = height - 60;
    body.vy = Math.max(0, body.vy);
  }
  return stopped;
}

export const PILOT_HP = 5;
export const PILOT_WIDTH = 7;
export const PILOT_HEIGHT = 14;
const RUN = 82;
const JUMP = 160;
const JET = 760;
export const FUEL = [1.1, 2];

export type Pilot = Body & {
  hp: number;
  aim: number;
  fuel: number;
  jetting: boolean;
  cooldown: number;
  /** Can't be hurt for this long */
  safe: number;
  respawn: number;
};

export type PilotInput = { move: number; up: boolean };

export function makePilot(x: number, y: number): Pilot {
  return {
    x, y, vx: 0, vy: 0, width: PILOT_WIDTH, height: PILOT_HEIGHT, grounded: false,
    hp: PILOT_HP, aim: 0, fuel: FUEL[0], jetting: false, cooldown: 0, safe: 2, respawn: 0,
  };
}

export function stepPilot(world: World, pilot: Pilot, input: PilotInput, dt: number, tank = FUEL[0]) {
  const { gravity, grip } = PLANETS[world.planet];
  const lava = inLava(world, pilot);
  const change = (pilot.grounded ? grip : 380) * dt;
  const target = input.move * RUN * (lava ? 0.5 : 1);
  pilot.vx += Math.max(-change, Math.min(change, target - pilot.vx));
  pilot.jetting = false;
  if (input.up) {
    if (pilot.grounded || lava) pilot.vy = lava ? -90 : -JUMP;
    else if (pilot.fuel > 0 && pilot.vy > -120) {
      pilot.vy -= (JET + gravity * 0.4) * dt;
      pilot.fuel = Math.max(0, pilot.fuel - dt);
      pilot.jetting = true;
    }
  }
  if (pilot.grounded) pilot.fuel = Math.min(tank, pilot.fuel + dt * 2.5);
  pilot.vy = Math.min(lava ? 60 : 320, pilot.vy + gravity * dt);
  pilot.cooldown = Math.max(0, pilot.cooldown - dt);
  pilot.safe = Math.max(0, pilot.safe - dt);
  moveBody(world, pilot, dt);
}

// ── Shots ───────────────────────────────────────────────────────────────────

export const PLAIN = 0;
export const STRONG = 1;
/** Fired by a creature */
export const SPIT = 2;
export const BOMB = 3;
export const BLAST_RADIUS = 27;

export type Zap = { x: number; y: number; vx: number; vy: number; life: number; owner: string; kind: number };

const ZAP_SPEED = [340, 380, 130, 230];
const ZAP_LIFE = [0.8, 0.9, 2.2, 1.6];

export const makeZap = (x: number, y: number, angle: number, kind: number, owner: string): Zap => ({
  x, y, owner, kind, vx: Math.cos(angle) * ZAP_SPEED[kind], vy: Math.sin(angle) * ZAP_SPEED[kind], life: ZAP_LIFE[kind],
});

/** Moves a shot. Returns the indexes of the blocks it hit: the one in its way and the closest one beside it. */
export function stepZap(world: World, zap: Zap, dt: number): number[] {
  if (zap.kind === BOMB) zap.vy += 90 * dt;
  const steps = Math.ceil((Math.hypot(zap.vx, zap.vy) * dt) / 3);
  for (let i = 0; i < steps; i++) {
    zap.x += (zap.vx * dt) / steps;
    zap.y += (zap.vy * dt) / steps;
    const column = Math.floor(zap.x / TILE);
    const row = Math.floor(zap.y / TILE);
    if (!isSolid(blockAt(world, column, row))) continue;
    zap.life = 0;
    const flat = Math.abs(zap.vx) > Math.abs(zap.vy);
    const next = flat
      ? [column, row + (zap.y / TILE - row > 0.5 ? 1 : -1)]
      : [column + (zap.x / TILE - column > 0.5 ? 1 : -1), row];
    const hit = [[column, row], next].filter(([c, r]) => r >= 0 && r < ROWS && isSolid(blockAt(world, c, r)));
    zap.x = wrapX(zap.x);
    return hit.map(([c, r]) => r * COLUMNS + wrapColumn(c));
  }
  zap.x = wrapX(zap.x);
  zap.life -= dt;
  return [];
}

export const zapHits = (zap: Zap, body: { x: number; y: number; width: number; height: number }) =>
  Math.abs(deltaX(zap.x, body.x)) < body.width / 2 + 3 && zap.y > body.y - body.height - 2 && zap.y < body.y + 2;

// ── Creatures ───────────────────────────────────────────────────────────────

/** What a player made up, and where it lives */
export type Made = { creature: Creature; owner: string; x: number; y: number };
export type Mob = Body & { id: number; type: number; hp: number; timer: number; facing: number; clock: number; reload?: number; made?: Made };

export const MOBS = [
  { name: 'a slime', hp: 3, width: 11, height: 8, damage: 1, loot: 2 },
  { name: 'a crawler', hp: 4, width: 13, height: 8, damage: 1, loot: 3 },
  { name: 'a stinger', hp: 2, width: 10, height: 8, damage: 1, loot: 2 },
  { name: 'the Guardian', hp: 60, width: 26, height: 26, damage: 2, loot: 14 },
  { name: 'Bot', hp: 5, width: PILOT_WIDTH, height: PILOT_HEIGHT, damage: 0, loot: 4 },
  { name: 'a creature', hp: 60, width: 14, height: 10, damage: 0, loot: 0 },
];
/** Hearts, size, damage and crystals, also of creatures that players made */
export const statsOf = ({ type, made }: Pick<Mob, 'type' | 'made'>) => {
  if (!made) return MOBS[type];
  const { creature } = made;
  return {
    name: creature.name, hp: creature.hearts, width: Math.max(4, creature.rows[0].length - 2), height: Math.max(4, creature.rows.length - 1),
    damage: creature.damage, loot: Math.min(12, Math.ceil(creatureCost(creature) / 4)),
  };
};

export function makeMob(id: number, type: number, x: number, y: number, made?: Made): Mob {
  const { hp, width, height } = statsOf({ type, made });
  return { made, id, type, x: wrapX(x), y, vx: 0, vy: 0, width, height, grounded: false, hp, timer: 1, facing: 1, clock: 0 };
}

type Prey = { x: number; y: number };

const PACE = [0, 0.55, 0.8, 1.1, 1.5, 2];

/** Creatures that players made move like the others, only slower or faster. */
function stepMade(world: World, mob: Mob, made: Made, prey: Prey | null, dt: number, random: () => number): number[] {
  const { creature } = made;
  const near = prey && Math.hypot(deltaX(mob.x, prey.x), prey.y - mob.y) < 260 ? prey : null;
  const reload = Math.max(1.2, 2.6 - creature.speed * 0.25);
  if (creature.moves === 'guards') {
    // Around its home, a bit towards whoever comes close
    const angle = mob.clock * 0.7 * PACE[creature.speed];
    const towards = near ? Math.max(-40, Math.min(40, deltaX(made.x, near.x) * 0.4)) : 0;
    const goal = { x: made.x + towards + Math.cos(angle) * 34, y: made.y - 14 + Math.sin(angle * 2) * 9 };
    mob.vx = deltaX(mob.x, goal.x) * 1.6 * PACE[creature.speed];
    mob.vy = (goal.y - mob.y) * 1.6 * PACE[creature.speed];
    mob.clock += dt;
    moveBody(world, mob, dt);
  } else if (creature.moves === 'stands') {
    mob.vx *= Math.exp(-8 * dt);
    mob.vy = Math.min(320, mob.vy + PLANETS[world.planet].gravity * dt);
    mob.clock += dt;
    moveBody(world, mob, dt);
  } else {
    const type = { hops: SLIME, walks: CRAWLER, flies: FLYER }[creature.moves];
    const timer = mob.timer;
    mob.made = undefined;
    mob.type = type;
    stepMob(world, mob, near, dt * PACE[creature.speed], random);
    mob.type = CUSTOM;
    mob.made = made;
    if (type !== SLIME) mob.timer = timer;
  }
  if (near && Math.abs(deltaX(mob.x, near.x)) > 2) mob.facing = Math.sign(deltaX(mob.x, near.x));
  mob.reload = (mob.reload ?? reload) - dt;
  const top = mob.y - mob.height / 2;
  if (!creature.shoots || mob.reload > 0 || !near || !canSee(world, mob.x, top, near.x, near.y - 7)) return [];
  mob.reload = reload;
  const aim = Math.atan2(near.y - 7 - top, deltaX(mob.x, near.x));
  return Array.from({ length: creature.shoots }, (_, i) => aim + (i - (creature.shoots - 1) / 2) * 0.28);
}

/** Moves a creature towards its prey. Returns the angles it shoots at. */
export function stepMob(world: World, mob: Mob, prey: Prey | null, dt: number, random = Math.random): number[] {
  if (mob.made) return stepMade(world, mob, mob.made, prey, dt, random);
  const { gravity } = PLANETS[world.planet];
  mob.timer -= dt;
  mob.clock += dt;
  const dx = prey ? deltaX(mob.x, prey.x) : 0;
  const dy = prey ? prey.y - 7 - (mob.y - mob.height / 2) : 0;
  const distance = prey ? Math.hypot(dx, dy) : Infinity;
  if (prey && Math.abs(dx) > 2) mob.facing = Math.sign(dx);
  const shots: number[] = [];

  if (mob.type === GUARDIAN) {
    const home = world.relic;
    const angry = mob.hp < MOBS[GUARDIAN].hp / 2;
    const awake = prey !== null && Math.abs(deltaX(home.x, prey.x)) < 130 && Math.abs(prey.y - home.y) < 110;
    const goalX = awake ? deltaX(home.x, prey.x) * 0.5 + Math.cos(mob.clock * 0.9) * 42 : 0;
    const goalY = -34 + Math.sin(mob.clock * 1.7) * 17;
    const speed = angry ? 2.2 : 1.4;
    mob.vx = (Math.max(-72, Math.min(72, goalX)) - deltaX(home.x, mob.x)) * speed;
    mob.vy = (goalY - (mob.y - home.y)) * speed;
    mob.x = wrapX(mob.x + mob.vx * dt);
    mob.y += mob.vy * dt;
    if (!awake || mob.timer > 0) return shots;
    mob.timer = angry ? 1.1 : 1.7;
    const aim = Math.atan2(dy, dx);
    if (angry && random() < 0.4) for (let i = 0; i < 8; i++) shots.push(aim + (i * Math.PI) / 4);
    else for (const spread of angry ? [-0.5, -0.25, 0, 0.25, 0.5] : [-0.3, 0, 0.3]) shots.push(aim + spread);
    return shots;
  }

  if (mob.type === FLYER) {
    const speed = distance < 190 ? 62 : 26;
    const angle = prey ? Math.atan2(dy, dx) + Math.sin(mob.clock * 3) * 0.9 : mob.clock;
    mob.vx += (Math.cos(angle) * speed - mob.vx) * Math.min(1, dt * 2.5);
    mob.vy += (Math.sin(angle) * speed - mob.vy) * Math.min(1, dt * 2.5);
    if (moveBody(world, mob, dt)) mob.vy = -40;
    return shots;
  }

  mob.vy = Math.min(320, mob.vy + gravity * dt);
  if (mob.type === SLIME) {
    if (mob.grounded) {
      mob.vx *= Math.exp(-9 * dt);
      if (mob.timer <= 0) {
        mob.timer = 0.7 + random() * 0.9;
        mob.vx = (distance < 230 ? mob.facing : random() < 0.5 ? 1 : -1) * (45 + random() * 25);
        mob.vy = -110 - random() * 65;
      }
    }
    moveBody(world, mob, dt);
  } else if (mob.type === CRAWLER) {
    const charging = distance < 100 && Math.abs(dy) < 26;
    if (distance > 230) mob.facing = Math.sin(mob.clock * 0.5) > 0 ? 1 : -1;
    const speed = mob.facing * (charging ? 88 : 30);
    mob.vx += Math.max(-300 * dt, Math.min(300 * dt, speed - mob.vx));
    if (moveBody(world, mob, dt) && mob.grounded) mob.vy = -135;
  } else {
    // The bot, on foot
    const sees = prey !== null && distance < 170 && canSee(world, mob.x, mob.y - 8, prey.x, prey.y - 7);
    const speed = sees && distance < 60 ? -mob.facing * 45 : mob.facing * 66;
    mob.vx += Math.max(-600 * dt, Math.min(600 * dt, speed - mob.vx));
    const stuck = moveBody(world, mob, dt);
    if ((stuck || dy < -20) && mob.grounded) mob.vy = -JUMP;
    else if ((stuck || dy < -20) && mob.vy > -90) mob.vy -= (JET * 0.85 + gravity * 0.4) * dt;
    if (sees && mob.timer <= 0) {
      mob.timer = 0.55 + random() * 0.6;
      shots.push(Math.atan2(dy, dx) + (random() - 0.5) * 0.35);
    }
  }
  return shots;
}

/** Keeps creatures from standing inside each other. */
export function spreadMobs(world: World, mobs: Mob[], dt: number) {
  mobs.forEach((a, i) => {
    for (const b of mobs.slice(i + 1)) {
      if (a.type === GUARDIAN || b.type === GUARDIAN) continue;
      const dx = deltaX(a.x, b.x);
      const reach = (a.width + b.width) / 2;
      if (Math.abs(dx) >= reach || a.y - a.height > b.y || b.y - b.height > a.y) continue;
      const push = (reach - Math.abs(dx)) * Math.min(1, dt * 5);
      const side = dx || (a.id < b.id ? 1 : -1);
      for (const [mob, way] of [[a, -1], [b, 1]] as const) {
        const x = mob.x + Math.sign(side) * way * push * 0.5;
        if (!isBlocked(world, x, mob.y, mob.width, mob.height)) mob.x = wrapX(x);
      }
    }
  });
}

/** A free place for a creature near somebody, but not in plain sight */
export function findDen(world: World, near: Prey, type: number, random = Math.random): Spot | null {
  const { width, height } = MOBS[type];
  for (let i = 0; i < 24; i++) {
    const x = wrapX(near.x + (random() < 0.5 ? -1 : 1) * (190 + random() * 90));
    let row = Math.floor((near.y + (random() - 0.5) * 200) / TILE);
    if (isBlocked(world, x, row * TILE, width, height)) continue;
    while (row < ROWS && !isBlocked(world, x, (row + 1) * TILE, width, height)) row++;
    const y = row * TILE;
    if (row >= ROWS - 4 || inLava(world, { x, y: y + 2 } as Body) || Math.abs(y - near.y) > 170) continue;
    const { relic } = world;
    if (Math.abs(deltaX(relic.x, x)) < 110 && Math.abs(relic.y - y) < 110) continue;
    return { x, y: type === FLYER ? y - 12 : y };
  }
  return null;
}

// ── Messages from other browsers. Anyone can send anything, so check it all. ──

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const numbers = (data: unknown, least: number, most: number): data is number[] =>
  Array.isArray(data) && data.length >= least && data.length <= most && data.every(finite);
const isPlanet = (n: number) => Number.isInteger(n) && n >= 0 && n < PLANETS.length;
const limit = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const limitY = (y: number) => limit(y, -400, ROWS * TILE);

export type RemotePilot = {
  planet: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  aim: number;
  hp: number;
  kills: number;
  jetting: boolean;
  grounded: boolean;
  /** Still in the ship, or back in it */
  aboard: boolean;
  golden: boolean;
  safe: boolean;
  /** Moves the creatures for everybody */
  leads: boolean;
  shipX: number;
  /** Height of the ship above its landing place */
  shipHeight: number;
};

export const packPilot = (p: RemotePilot): number[] => [
  p.planet,
  Math.round(p.x * 10) / 10,
  Math.round(p.y * 10) / 10,
  Math.round(p.vx),
  Math.round(p.vy),
  Math.round(p.aim * 100) / 100,
  p.hp,
  p.kills,
  (p.jetting ? 1 : 0) | (p.grounded ? 2 : 0) | (p.aboard ? 4 : 0) | (p.golden ? 8 : 0) | (p.safe ? 16 : 0) | (p.leads ? 32 : 0),
  Math.round(p.shipX),
  Math.round(p.shipHeight),
];

export function parsePilot(data: unknown): RemotePilot | null {
  if (!numbers(data, 11, 11) || !isPlanet(data[0])) return null;
  const [planet, x, y, vx, vy, aim, hp, kills, flags, shipX, shipHeight] = data;
  return {
    planet,
    x: wrapX(x),
    y: limitY(y),
    vx: limit(vx, -200, 200),
    vy: limit(vy, -400, 400),
    aim,
    hp: limit(Math.round(hp), 0, PILOT_HP),
    kills: limit(Math.round(kills), 0, 9999),
    jetting: (flags & 1) !== 0,
    grounded: (flags & 2) !== 0,
    aboard: (flags & 4) !== 0,
    golden: (flags & 8) !== 0,
    safe: (flags & 16) !== 0,
    leads: (flags & 32) !== 0,
    shipX: wrapX(shipX),
    shipHeight: limit(shipHeight, 0, 400),
  };
}

/** `mob` is the creature it comes from, if one shot it. */
export type RemoteZap = { planet: number; x: number; y: number; angle: number; kind: number; mob?: number };

export function parseZap(data: unknown): RemoteZap | null {
  if (!numbers(data, 5, 6) || !isPlanet(data[0])) return null;
  const [planet, x, y, angle, kind, mob] = data;
  if (![PLAIN, STRONG, SPIT, BOMB].includes(kind)) return null;
  return { planet, x: wrapX(x), y: limitY(y), angle, kind, mob };
}

/** Changes sent at once. Longer lists are split. */
export const MAX_EDITS = 100;
/** Nobody changes one block more often than this. */
const MAX_CHANGES = 100_000;
export type RemoteEdit = Edit & { index: number };

export const packEdits = (planet: number, edits: RemoteEdit[]): number[] => [planet, ...edits.flatMap(({ index, block, changes }) => [index, block, changes])];

/** Which blocks changed: index, the new block, and how often it changed so far */
export function parseEdits(data: unknown): { planet: number; edits: RemoteEdit[] } | null {
  if (!numbers(data, 4, 1 + MAX_EDITS * 3) || !isPlanet(data[0]) || data.length % 3 !== 1) return null;
  const edits: RemoteEdit[] = [];
  for (let i = 1; i < data.length; i += 3) {
    const [index, block, changes] = data.slice(i, i + 3);
    if (![index, block, changes].every((n) => Number.isInteger(n) && n >= 0)) return null;
    if (index >= COLUMNS * ROWS || changes < 1 || changes > MAX_CHANGES) return null;
    if (block !== AIR && (block < PAINT || block >= PAINT + PAINTS)) return null;
    edits.push({ index, block, changes });
  }
  return { planet: data[0], edits };
}

export type RemoteMob = { id: number; type: number; x: number; y: number; facing: number; hp: number };
export const MAX_MOBS = 30;

export const packMobs = (planet: number, mobs: Mob[]): number[] => [
  planet,
  ...mobs.slice(-MAX_MOBS).flatMap((m) => [m.id, m.type, Math.round(m.x), Math.round(m.y), m.facing, m.hp]),
];

export function parseMobs(data: unknown): { planet: number; mobs: RemoteMob[] } | null {
  if (!numbers(data, 1, 1 + MAX_MOBS * 6) || !isPlanet(data[0]) || data.length % 6 !== 1) return null;
  const mobs: RemoteMob[] = [];
  for (let i = 1; i < data.length; i += 6) {
    const [id, type, x, y, facing, hp] = data.slice(i, i + 6);
    if (!Number.isInteger(type) || !MOBS[type]) return null;
    mobs.push({ id, type, x: wrapX(x), y: limitY(y), facing: facing < 0 ? -1 : 1, hp: limit(hp, 0, MOBS[type].hp) });
  }
  return { planet: data[0], mobs };
}

/** A creature died. */
export function parseMobEnd(data: unknown): { planet: number; id: number; type: number; x: number; y: number } | null {
  if (!numbers(data, 5, 5) || !isPlanet(data[0]) || !Number.isInteger(data[2]) || !MOBS[data[2]]) return null;
  return { planet: data[0], id: data[1], type: data[2], x: wrapX(data[3]), y: limitY(data[4]) };
}
