/**
 * Things players make: ships, gadgets, creatures, signs and quests. They are
 * only drawings, numbers and short texts, never code. The same functions check
 * what we make ourselves and what others send, so everybody has the same limits.
 * No DOM and no network.
 */
import { cleanText } from './sim.ts';

/** One letter per color, for all drawings and buildings */
export const COLORS: Record<string, string> = {
  k: '#1b1726', d: '#4a4560', s: '#a3a8bd', w: '#f4f6ff', r: '#e5304a', o: '#ff8a2e', y: '#ffe15a', l: '#8ade62',
  g: '#3a9a4a', t: '#2fb5a5', c: '#7fd8f2', b: '#3b6fe0', n: '#2c3480', p: '#8f4fd8', m: '#ff8ad8', u: '#8a5a34',
};
export const COLOR_NAMES = 'k black, d dark gray, s silver, w white, r red, o orange, y yellow, l lime, g green, t teal, c cyan, b blue, n navy, p purple, m pink, u brown';
export const LETTERS = Object.keys(COLORS);

type Data = Record<string, unknown>;
const asData = (data: unknown): Data => {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('This needs to be an object, like {"name": "…"}.');
  return data as Data;
};
const onlyKnown = (data: Data, known: string[]) => {
  const odd = Object.keys(data).find((key) => !known.includes(key));
  if (odd !== undefined) throw new Error(`I don't know "${cleanText(odd, 20)}". There are ${known.join(', ')}.`);
};
const words = (value: unknown, length: number) => cleanText(value, length);

/** Rows of color letters. A dot is empty. */
export function checkPicture(data: unknown, width: number, height: number, least: number): string[] {
  const given = typeof data === 'string' ? data.replace(/^\n+|\s+$/g, '').split('\n') : data;
  if (!Array.isArray(given) || !given.every((row) => typeof row === 'string')) throw new Error('A drawing is a list of rows, like ["..rr..", ".rwwr."].');
  if (given.length > height || given.some((row) => row.length > width)) throw new Error(`That drawing is too big. At most ${width} wide and ${height} high.`);
  const wide = Math.max(0, ...given.map((row) => row.length));
  const rows = given.map((row: string) => row.replaceAll(' ', '.').padEnd(wide, '.'));
  const text = rows.join('');
  const odd = [...text].find((letter) => letter !== '.' && !Object.hasOwn(COLORS, letter));
  if (odd !== undefined) throw new Error(`"${cleanText(odd, 1)}" is no color. A dot is empty, and there are ${COLOR_NAMES}.`);
  if (text.replaceAll('.', '').length < least) throw new Error(`That drawing is too empty to see. It needs at least ${least} pixels.`);
  return rows;
}

// ── Numbers with a price ────────────────────────────────────────────────────

export type Field = { name: string; min: number; max: number; start: number; about: string };

function checkFields<T>(data: Data, fields: Field[]): T {
  const result: Record<string, number> = {};
  for (const { name, min, max, start } of fields) {
    const value = data[name] ?? start;
    if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`"${name}" goes from ${min} to ${max}.`);
    result[name] = Math.round(value * 100) / 100;
  }
  return result as T;
}

const tooExpensive = (cost: number, budget: number, how: string) => new Error(`That costs ${cost} points, and you have ${budget}. ${how}`);
const round = (n: number) => Math.round(n * 10) / 10;

// ── Ships ───────────────────────────────────────────────────────────────────

export const SHIP_SIZE = { width: 23, height: 19, least: 40 };
export type ShipDesign = { name: string; rows: string[] };

/** Only the looks. Every ship flies the same and is as easy to hit. */
export function checkShip(input: unknown): ShipDesign {
  const data = asData(input);
  onlyKnown(data, ['name', 'rows']);
  return { name: words(data.name, 20) || 'a new ship', rows: checkPicture(data.rows, SHIP_SIZE.width, SHIP_SIZE.height, SHIP_SIZE.least) };
}

// ── Gadgets ─────────────────────────────────────────────────────────────────

export const GADGET_SIZE = { width: 11, height: 11, least: 1 };
export const GADGET_FIELDS: Field[] = [
  { name: 'damage', min: 0, max: 3, start: 1, about: 'Hearts it takes' },
  { name: 'speed', min: 1, max: 10, start: 5, about: 'How fast it flies' },
  { name: 'size', min: 1, max: 10, start: 3, about: 'How easily it hits' },
  { name: 'count', min: 1, max: 8, start: 1, about: 'How many at once' },
  { name: 'spread', min: 0, max: 360, start: 30, about: 'Degrees between the first and the last' },
  { name: 'life', min: 0.3, max: 5, start: 1.5, about: 'Seconds it flies' },
  { name: 'curve', min: -10, max: 10, start: 0, about: 'Turns to one side' },
  { name: 'homing', min: 0, max: 5, start: 0, about: 'Follows the closest enemy' },
  { name: 'bounce', min: 0, max: 5, start: 0, about: 'Times it bounces off rock' },
  { name: 'split', min: 0, max: 8, start: 0, about: 'Pieces it breaks into' },
  { name: 'blast', min: 0, max: 3, start: 0, about: 'Size of the explosion' },
  { name: 'push', min: 0, max: 5, start: 1, about: 'How far it throws whoever it hits' },
  { name: 'reload', min: 1, max: 10, start: 3, about: 'Seconds between two uses. More gives more points.' },
];
type GadgetNumbers = Record<'damage' | 'speed' | 'size' | 'count' | 'spread' | 'life' | 'curve' | 'homing' | 'bounce' | 'split' | 'blast' | 'push' | 'reload', number>;
export type Gadget = GadgetNumbers & {
  name: string;
  rows: string[];
  /** The color of blocks it leaves behind, or empty */
  trail: string;
};

export function gadgetCost(gadget: GadgetNumbers & { trail: string }) {
  const { damage, size, homing, blast, push, bounce, count, split, speed, life, trail } = gadget;
  const each = damage * 2 + size * 0.4 + homing + blast * 1.5 + push * 0.3 + bounce * 0.3;
  return round(each * (1 + (count - 1) * 0.35 + split * 0.3) + speed * 0.4 + life * 0.4 + (trail ? 2 : 0));
}
export const gadgetBudget = (reload: number, wild: boolean) => (wild ? 1000 : round(8 + reload * 1.5));

/** In the wild arena, there are no prices. */
export function checkGadget(input: unknown, wild = false): Gadget {
  const data = asData(input);
  onlyKnown(data, ['name', 'rows', 'trail', ...GADGET_FIELDS.map(({ name }) => name)]);
  const fields = wild ? GADGET_FIELDS.map((field) => (field.name === 'reload' ? { ...field, min: 0.3 } : field)) : GADGET_FIELDS;
  const numbers = checkFields<GadgetNumbers>(data, fields);
  for (const whole of ['damage', 'count', 'bounce', 'split'] as const) numbers[whole] = Math.round(numbers[whole]);
  const trail = data.trail ?? '';
  if (typeof trail !== 'string' || (trail && !Object.hasOwn(COLORS, trail))) throw new Error(`"trail" is one color: ${COLOR_NAMES}.`);
  const gadget = { name: words(data.name, 20) || 'Gadget', rows: checkPicture(data.rows ?? ['yy', 'yy'], GADGET_SIZE.width, GADGET_SIZE.height, GADGET_SIZE.least), trail, ...numbers };
  const cost = gadgetCost(gadget);
  const budget = gadgetBudget(gadget.reload, wild);
  if (cost > budget) throw tooExpensive(cost, budget, 'Make something smaller, or raise "reload" for more points.');
  return gadget;
}

// ── Creatures ───────────────────────────────────────────────────────────────

export const CREATURE_SIZE = { width: 20, height: 20, least: 12 };
export const CREATURE_BUDGET = 20;
export const MOVES = ['hops', 'walks', 'flies', 'guards', 'stands'] as const;
export type Moves = (typeof MOVES)[number];
export const CREATURE_FIELDS: Field[] = [
  { name: 'hearts', min: 1, max: 60, start: 5, about: 'Hits it survives' },
  { name: 'speed', min: 1, max: 5, start: 2, about: 'How fast it is' },
  { name: 'damage', min: 0, max: 2, start: 1, about: 'Hearts it takes. 0 is harmless.' },
  { name: 'shoots', min: 0, max: 5, start: 0, about: 'Shots at once' },
];
type CreatureNumbers = Record<'hearts' | 'speed' | 'damage' | 'shoots', number>;
export type Creature = CreatureNumbers & {
  name: string;
  rows: string[];
  moves: Moves;
  /** What it says to whoever comes close */
  says: string;
};

export const creatureCost = ({ hearts, speed, damage, shoots, moves }: CreatureNumbers & { moves: Moves }) =>
  round(hearts * 0.3 + (moves === 'stands' ? 0 : speed) + damage * 3 + shoots * 2.5 + (moves === 'flies' || moves === 'guards' ? 1 : 0));

export function checkCreature(input: unknown, wild = false): Creature {
  const data = asData(input);
  onlyKnown(data, ['name', 'rows', 'moves', 'says', ...CREATURE_FIELDS.map(({ name }) => name)]);
  const numbers = checkFields<CreatureNumbers>(data, CREATURE_FIELDS);
  for (const whole of ['hearts', 'damage', 'shoots'] as const) numbers[whole] = Math.round(numbers[whole]);
  const moves = MOVES.find((one) => one === (data.moves ?? 'hops'));
  if (!moves) throw new Error(`"moves" is one of ${MOVES.join(', ')}.`);
  const creature = {
    name: words(data.name, 20) || 'Creature', moves, says: words(data.says ?? '', 80), ...numbers,
    rows: checkPicture(data.rows, CREATURE_SIZE.width, CREATURE_SIZE.height, CREATURE_SIZE.least),
  };
  const cost = creatureCost(creature);
  if (cost > CREATURE_BUDGET && !wild) throw tooExpensive(cost, CREATURE_BUDGET, 'Fewer hearts, less damage or less speed would help.');
  return creature;
}

// ── Buildings, signs and quests ─────────────────────────────────────────────

export const BUILD_SIZE = { width: 40, height: 24, least: 1 };
export const SIGN_LENGTH = 80;
export const BANNER_LENGTH = 60;

/** `place` is the number of a planet, or -1 for space. Or a creature to defeat. */
export type Goal = { name: string; place: number; x: number; y: number } | { name: string; defeat: string };
export type Quest = {
  title: string;
  /** Without arrows, so the names are clues */
  secret: boolean;
  goals: Goal[];
};
export const MAX_GOALS = 8;

export function checkQuest(input: unknown, places: number): Quest {
  const data = asData(input);
  onlyKnown(data, ['title', 'secret', 'goals']);
  const title = words(data.title, 40);
  if (!title) throw new Error('A quest needs a "title".');
  if (!Array.isArray(data.goals) || !data.goals.length || data.goals.length > MAX_GOALS) throw new Error(`A quest has 1 to ${MAX_GOALS} "goals".`);
  const goals = data.goals.map((one): Goal => {
    const goal = asData(one);
    onlyKnown(goal, ['name', 'place', 'x', 'y', 'defeat']);
    if (goal.defeat !== undefined) {
      const defeat = words(goal.defeat, 20);
      if (!defeat) throw new Error('"defeat" is the name of a creature.');
      return { name: words(goal.name, 60) || `Defeat ${defeat}`, defeat };
    }
    const { place, x, y } = goal;
    const isPlace = Number.isInteger(place) && (place as number) >= -1 && (place as number) < places;
    if (!isPlace || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error('A goal needs a "name", and "x" and "y" or a creature to "defeat".');
    return { name: words(goal.name, 60) || 'Goal', place: place as number, x: Math.round(x as number), y: Math.round(y as number) };
  });
  return { title, secret: data.secret === true, goals };
}

// ── What players tell each other about them ─────────────────────────────────

export type Sign = { planet: number; cell: number; text: string; by: string };
export const MAX_SIGNS = 60;

export type Made =
  | { kind: 'ship'; ship: ShipDesign }
  | { kind: 'gadget'; gadget: Gadget }
  | { kind: 'summon'; id: number; planet: number; x: number; y: number; creature: Creature }
  | { kind: 'signs'; signs: Sign[]; fresh: boolean }
  | { kind: 'banner'; text: string }
  | { kind: 'quest'; quest: Quest | null }
  /** Reached this many goals of the quest of a player */
  | { kind: 'reached'; of: string; goals: number };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const whole = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < max;

/** Anyone can send anything, so this checks everything again. */
export function parseMade(input: unknown, wild: boolean, places: number, cells: number): Made | null {
  try {
    const data = asData(input);
    switch (data.kind) {
      case 'ship':
        return { kind: 'ship', ship: checkShip(data.ship) };
      case 'gadget':
        return { kind: 'gadget', gadget: checkGadget(data.gadget, wild) };
      case 'summon':
        if (!whole(data.id, 1e9) || !whole(data.planet, places) || !finite(data.x) || !finite(data.y)) return null;
        return { kind: 'summon', id: data.id, planet: data.planet, x: data.x, y: data.y, creature: checkCreature(data.creature, wild) };
      case 'signs': {
        if (!Array.isArray(data.signs) || data.signs.length > MAX_SIGNS) return null;
        const signs = data.signs.map((sign: Data): Sign | null => {
          const text = words(sign?.text, SIGN_LENGTH);
          return text && whole(sign.planet, places) && whole(sign.cell, cells) ? { planet: sign.planet, cell: sign.cell, text, by: words(sign.by, 20) } : null;
        });
        return { kind: 'signs', signs: signs.filter((sign) => sign !== null), fresh: data.fresh === true };
      }
      case 'banner': {
        const text = words(data.text, BANNER_LENGTH);
        return text ? { kind: 'banner', text } : null;
      }
      case 'quest':
        return { kind: 'quest', quest: data.quest === null ? null : checkQuest(data.quest, places) };
      case 'reached':
        return typeof data.of === 'string' && whole(data.goals, MAX_GOALS + 1) ? { kind: 'reached', of: data.of.slice(0, 64), goals: data.goals } : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Refills over time. Receivers use the same, with some extra for lag. */
export function supply(size: number, perSecond: number) {
  let left = size;
  let last = 0;
  const refill = (now: number) => {
    left = Math.min(size, left + (Math.max(0, now - last) / 1000) * perSecond);
    last = now;
    return Math.floor(left);
  };
  return {
    left: refill,
    take(amount: number, now: number) {
      if (refill(now) < amount) return false;
      left -= amount;
      return true;
    },
  };
}

// ── To start with ───────────────────────────────────────────────────────────

export const SHIPS: ShipDesign[] = [
  {
    name: 'Goldfish',
    rows: [
      '........ooo........', 'o......ooooo.......', 'oo...oooooooooo....', 'ooo.ooyoooyooooo...', '.oooooooooooowwoo..', '..ooooyoooyoowkooo.',
      '.ooooooooooooooooo.', 'ooo.ooyoooyoooooo..', 'oo...ooooooooooo...', 'o......ooooo.......', '........oo.........',
    ],
  },
  {
    name: 'Saucer',
    rows: ['......ccc......', '....ccwcccc....', '...ccwcccccc...', '.sssssssssssss.', 'ssysssysssyssss', '.ddddddddddddd.', '...ddddddddd...', '.....ppppp.....'],
  },
  {
    name: 'Pencil',
    rows: ['.................', 'mmssyyyyyyyyyy...', 'mmssyyyyyyyyyyuu.', 'mmssoooooooooouuk', 'mmssyyyyyyyyyyuu.', 'mmssyyyyyyyyyy...'],
  },
];

export const GADGETS: Record<string, unknown>[] = [
  { name: 'Giant banana', rows: ['.......u', '......yy', '.....yyy', '....yyy.', 'uyyyyyy.', '.yyyyy..', '..yyy...'], damage: 1, speed: 2, size: 9, split: 8, life: 1.6, push: 0, reload: 10 },
  { name: 'Boomerang', rows: ['uu....', '.uuu..', '..ouu.', '..ouu.', '.uuu..', 'uu....'], damage: 1, speed: 6, size: 5, curve: 8, life: 2.4, push: 3, reload: 2 },
  { name: 'Bouncy balls', rows: ['.mm.', 'mwmm', 'mmmm', '.mm.'], damage: 1, speed: 5, size: 2, count: 5, spread: 70, bounce: 5, life: 3, push: 0, reload: 6 },
  { name: 'Bridge maker', rows: ['ro', 'yg', 'bp'], damage: 0, speed: 3, size: 1, life: 1.5, push: 0, trail: 'm', reload: 1 },
  { name: 'Puffer', rows: ['..w..', '.www.', 'wwwww', '.www.', '..w..'], damage: 0, speed: 7, size: 6, push: 5, blast: 1, life: 0.8, reload: 1 },
];

export const CREATURES: Creature[] = [
  {
    name: 'Dragon', moves: 'guards', hearts: 25, speed: 2, damage: 1, shoots: 2, says: 'My treasure!',
    rows: [
      '...........l....', '.....g....lll...', '....ggg...lwkl..', '...ggggg..lllll.', '..gg.ggg..ll.rr.', '.gg...gg.lll....',
      'l.....gllllll...', 'll...llllyyll...', '.ll.lllyyyyll...', '..lllllyyyyl....', '....lll.lll.....', '....l.l.l.l.....',
    ],
  },
  {
    name: 'Mushroom', moves: 'stands', hearts: 5, speed: 1, damage: 0, shoots: 0, says: 'Have you seen the relic?',
    rows: ['...rrrr...', '.rrwwrrrr.', 'rrrwwrrwrr', 'rwrrrrrrrr', '.rrrrrrrr.', '...wwww...', '...kwkw...', '...wwww...', '...wwww...'],
  },
  {
    name: 'Ghost', moves: 'flies', hearts: 4, speed: 3, damage: 1, shoots: 0, says: 'Boo!',
    rows: ['..wwwww..', '.wwwwwww.', 'wwkwwkwww', 'wwkwwkwww', 'wwwwwwwww', 'wwwkkwwww', 'wwwwwwwww', 'wwwwwwwww', 'w.ww.ww.w'],
  },
];
