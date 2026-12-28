/**
 * Things: whatever players and their agents add to the planets. A thing is a
 * drawing and a list of rules, "when this happens, do that". It's data and never
 * code, so everybody's game can check and run what somebody else came up with.
 * No DOM and no network.
 */
import {
  COLORS, COLOR_NAMES, asData, checkFields, checkGadget, checkPicture, checkShip, onlyKnown, words,
  type Field, type Gadget, type ShipDesign,
} from './creations.ts';
import { MOST_ORDERS } from './live.ts';
import { CRAWLER, CUSTOM, FLYER, PLANETS, SLIME, TILE, deltaX, isBlocked, moveBody, stepMob, wrapX, type Mob, type World } from './planets.ts';

export const THING_SIZE = { width: 32, height: 32, least: 1 };
/** Keeps a full planet small enough to tell a newcomer about. */
const MAX_TEXT = 6000;
const MAX_FRAMES = 4;
const MAX_LOOKS = 6;
const MAX_RULES = 16;
const MAX_PARTS = 4;
const MAX_NOTES = 24;
/** The look that a thing begins with */
export const START = 'start';

export const MOVES = ['stays', 'falls', 'hops', 'walks', 'flies', 'floats', 'follows'] as const;
export type Moves = (typeof MOVES)[number];
export const VOICES = ['square', 'triangle', 'sine', 'sawtooth', 'drum'] as const;
export type Voice = (typeof VOICES)[number];

export const THING_FIELDS: Field[] = [
  { name: 'size', min: 1, max: 4, start: 1, about: 'How many times bigger than drawn' },
  { name: 'hearts', min: 1, max: 60, start: 10, about: 'Hits it survives' },
  { name: 'speed', min: 1, max: 5, start: 2, about: 'How fast it moves' },
];

/** One or more drawings. More are an animation. */
export type Look = { frames: string[][]; solid: boolean };

/** What a rule can do. All of it happens at once. */
export type Rule = {
  when: string;
  /** Only while it has this look */
  if?: string;
  say?: string[];
  play?: string;
  voice?: Voice;
  push?: [number, number];
  heal?: number;
  hurt?: number;
  /** Blocks from the thing, or the name of another thing */
  teleport?: [number, number] | string;
  float?: number;
  fast?: number;
  give?: Gadget;
  become?: string;
  move?: [number, number];
  make?: string;
  at?: [number, number];
  shoot?: number;
  explode?: number;
  sparkle?: string;
  signal?: string;
  vanish?: true;
  /** Tells the program of a living thing. */
  tell?: true;
};

/** What a program tells a living thing to do now: the same as a rule, and a few more */
export type Order = Omit<Rule, 'when' | 'if'> & {
  /** Glides there, through everything */
  go?: [number, number];
  /** Units per second */
  speed?: number;
  seconds?: number;
  /** Is there at once */
  put?: [number, number];
  /** A text that stays above it, like a score */
  board?: string;
  /** Draws its normal look anew. */
  drawn?: Look;
  /** ID of the only player this happens to */
  to?: string;
};

export type Thing = {
  name: string;
  looks: Record<string, Look>;
  moves: Moves;
  /** Others can't look up what it does. */
  secret: boolean;
  glow: boolean;
  size: number;
  hearts: number;
  speed: number;
  /** Seconds until it's gone by itself. 0 stays. */
  life: number;
  rules: Rule[];
  /** Smaller things that it can make */
  parts: Record<string, Thing>;
};

// ── When ────────────────────────────────────────────────────────────────────

export const PLAIN_TRIGGERS = ['touched', 'near', 'used', 'shot', 'placed', 'gone'] as const;
type On = (typeof PLAIN_TRIGGERS)[number] | 'every' | 'after' | 'hears' | 'signal';
export type Trigger = { on: On; seconds: number; word: string };
const TRIGGER_HELP = '"when" is one of touched, near, used, shot, placed, gone, "every 2" (seconds), "after 3" (seconds after it changed its look), "hears hello" or "signal open".';

const triggers = new Map<string, Trigger>();
/** Reads `when`, like "touched", "every 2" or "hears hello". */
export function triggerOf(when: string): Trigger {
  let trigger = triggers.get(when);
  if (trigger) return trigger;
  const [, on, rest = ''] = /^(\w+)(?: (.+))?$/.exec(when) ?? [];
  const seconds = Number(rest.replace(/ ?(s|seconds?)$/, ''));
  if ((PLAIN_TRIGGERS as readonly string[]).includes(on) && !rest) trigger = { on: on as On, seconds: 0, word: '' };
  else if ((on === 'every' && seconds >= 1 && seconds <= 600) || (on === 'after' && seconds >= 0.2 && seconds <= 600)) trigger = { on, seconds, word: '' };
  else if ((on === 'hears' || on === 'signal') && rest) trigger = { on, seconds: 0, word: rest.toLowerCase() };
  else throw new Error(`I don't know "when": "${words(when, 30)}". ${TRIGGER_HELP}${on === 'every' ? ' "every" goes from 1 to 600.' : ''}`);
  if (triggers.size > 2000) triggers.clear();
  triggers.set(when, trigger);
  return trigger;
}

// ── Checking ────────────────────────────────────────────────────────────────

type Data = Record<string, unknown>;

/** An amount in a rule */
function amount(data: Data, key: string, min: number, max: number) {
  const value = data[key];
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`"${key}" goes from ${min} to ${max}.`);
  return Math.round(value * 100) / 100;
}
function pair(data: Data, key: string, most: number): [number, number] {
  const value = data[key];
  if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => typeof n === 'number' && Math.abs(n) <= most)) {
    throw new Error(`"${key}" is [right, down], each from -${most} to ${most}. Up is negative, like [0, -6].`);
  }
  return [Math.round(value[0] * 100) / 100, Math.round(value[1] * 100) / 100];
}
const word = (data: Data, key: string) => {
  const text = typeof data[key] === 'string' ? words(data[key], 20) : '';
  if (!text) throw new Error(`"${key}" needs a name.`);
  return text;
};

const NOTE = /^([A-G][#b]?[1-7]|-)$/;

const RULE_KEYS = [
  'when', 'if', 'say', 'play', 'voice', 'push', 'heal', 'hurt', 'teleport', 'float', 'fast', 'give', 'become', 'move', 'make', 'at', 'shoot', 'explode',
  'sparkle', 'signal', 'vanish', 'tell',
];

function checkRule(input: unknown, looks: string[], parts: string[], wild: boolean): Rule {
  const data = asData(input);
  onlyKnown(data, RULE_KEYS);
  if (typeof data.when !== 'string') throw new Error(`Every rule needs a "when". ${TRIGGER_HELP}`);
  const when = words(data.when, 40);
  triggerOf(when);
  const rule: Rule = { when };
  const has = (key: string) => data[key] !== undefined && data[key] !== null && data[key] !== false;
  const look = (key: string) => {
    const name = word(data, key);
    if (!looks.includes(name)) throw new Error(`"${key}" needs one of its looks, and there is no "${name}". There are ${looks.join(', ')}.`);
    return name;
  };
  if (has('if')) rule.if = look('if');
  if (has('say')) {
    const say = (Array.isArray(data.say) ? data.say : [data.say]).slice(0, 12).map((text) => words(text, 80)).filter(Boolean);
    if (say.length) rule.say = say;
  }
  if (has('play')) {
    const notes = (Array.isArray(data.play) ? data.play.join(' ') : String(data.play)).trim().split(/[\s,]+/);
    const odd = notes.find((note) => !NOTE.test(note));
    if (odd !== undefined || notes.length > MAX_NOTES) throw new Error(`"play" is up to ${MAX_NOTES} notes like "C4 E4 G#4 -". A dash is a pause.${odd === undefined ? '' : ` "${words(odd, 10)}" is no note.`}`);
    rule.play = notes.join(' ');
  }
  if (has('voice')) {
    rule.voice = VOICES.find((voice) => voice === data.voice);
    if (!rule.voice) throw new Error(`"voice" is one of ${VOICES.join(', ')}.`);
  }
  if (has('push')) rule.push = pair(data, 'push', 10);
  if (has('heal')) rule.heal = Math.round(amount(data, 'heal', 1, 5));
  if (has('hurt')) rule.hurt = Math.round(amount(data, 'hurt', 1, 3));
  if (has('teleport')) rule.teleport = Array.isArray(data.teleport) ? pair(data, 'teleport', 200) : word(data, 'teleport');
  if (has('float')) rule.float = amount(data, 'float', 0.5, 30);
  if (has('fast')) rule.fast = amount(data, 'fast', 0.5, 30);
  if (has('give')) rule.give = checkGadget(data.give, wild);
  if (has('become')) rule.become = look('become');
  if (has('move')) rule.move = pair(data, 'move', 20);
  if (has('make')) {
    rule.make = word(data, 'make');
    if (!parts.includes(rule.make)) throw new Error(`"make" needs one of its "parts", and there is no "${rule.make}".${parts.length ? ` There are ${parts.join(', ')}.` : ' It has none.'}`);
  }
  if (has('at')) rule.at = pair(data, 'at', 20);
  if (has('shoot')) rule.shoot = Math.round(amount(data, 'shoot', 1, 5));
  if (has('explode')) rule.explode = amount(data, 'explode', 1, 4);
  if (has('sparkle')) {
    rule.sparkle = data.sparkle === true ? 'y' : String(data.sparkle);
    if (![...rule.sparkle].every((letter) => Object.hasOwn(COLORS, letter)) || rule.sparkle.length > 6) throw new Error(`"sparkle" is one or more colors, like "ry". There are ${COLOR_NAMES}.`);
  }
  if (has('signal')) rule.signal = word(data, 'signal').toLowerCase();
  if (has('vanish')) rule.vanish = true;
  if (has('tell')) rule.tell = true;
  if (!Object.keys(rule).some((key) => !['when', 'if', 'voice', 'at'].includes(key))) throw new Error(`The rule for "${when}" does nothing. Add something like "say", "push", "play" or "become".`);
  return rule;
}

export const BOARD_LENGTH = 80;
const ORDER_KEYS = ['id', 'go', 'speed', 'seconds', 'put', 'board', 'rows', 'to'];

/** Checks what a living thing should do now. */
export function checkOrder(input: unknown, thing: Thing, wild = false): Order {
  const data = asData(input);
  if (data.when !== undefined || data.if !== undefined) throw new Error('An order happens now, so it has no "when" and no "if". Those are for rules.');
  const order: Order = {};
  const has = (key: string) => data[key] !== undefined && data[key] !== null;
  const spot = (key: string): [number, number] => {
    const value = data[key];
    if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) throw new Error(`"${key}" is a place, [x, y].`);
    return [Math.round(wrapX(value[0]) * 10) / 10, Math.round(Math.max(-60, Math.min(840, value[1])) * 10) / 10];
  };
  if (has('go')) order.go = spot('go');
  if (has('speed')) order.speed = amount(data, 'speed', 1, 300);
  if (has('seconds')) order.seconds = amount(data, 'seconds', 0.05, 600);
  if (has('put')) order.put = spot('put');
  if (has('board')) order.board = words(data.board, BOARD_LENGTH);
  if (has('rows')) order.drawn = checkLook(data.rows, thing.looks[START].solid);
  if (has('to')) {
    if (typeof data.to !== 'string') throw new Error('"to" is a player.');
    order.to = data.to.slice(0, 64);
  }
  const rest = Object.entries(data).filter(([key, value]) => !ORDER_KEYS.includes(key) && value !== undefined && value !== null && value !== false);
  if (!rest.length) return order;
  const known = RULE_KEYS.filter((key) => !['when', 'if', 'tell'].includes(key));
  const odd = rest.find(([key]) => !known.includes(key));
  if (odd) throw new Error(`I don't know "${words(odd[0], 20)}". An order can have ${[...ORDER_KEYS.slice(1), ...known].join(', ')}.`);
  const { when: _when, ...rule } = checkRule({ ...Object.fromEntries(rest), when: 'placed' }, Object.keys(thing.looks), Object.keys(thing.parts), wild);
  return { ...order, ...rule };
}
/** Whether it may throw, carry or heal somebody, which isn't possible otherwise */
export const isFreeing = (does: Omit<Rule, 'when'>) => Boolean(does.teleport || does.heal || does.push || does.fast || does.float || does.move);

/** Rows, or a list of rows for an animation, or {"rows": …, "solid": false} */
function checkLook(input: unknown, solid: boolean): Look {
  const data = typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Data) : { rows: input };
  onlyKnown(data, ['rows', 'solid', 'frames']);
  const rows = data.frames ?? data.rows;
  const frames = Array.isArray(rows) && rows.length && rows.every(Array.isArray) ? rows : [rows];
  if (frames.length > MAX_FRAMES) throw new Error(`An animation has up to ${MAX_FRAMES} drawings.`);
  return { frames: frames.map((frame) => checkPicture(frame, THING_SIZE.width, THING_SIZE.height, THING_SIZE.least)), solid: typeof data.solid === 'boolean' ? data.solid : solid };
}

/** Checks a thing, whoever it's from, and fills in what's missing. Also takes what it returned before. */
export function checkThing(input: unknown, wild = false, isPart = false): Thing {
  const data = asData(input);
  onlyKnown(data, ['name', 'rows', 'looks', 'solid', 'moves', 'glow', 'secret', 'life', 'rules', 'parts', ...THING_FIELDS.map(({ name }) => name)]);
  if (isPart && Object.keys(asData(data.parts ?? {})).length) throw new Error('Parts have no "parts" of their own.');
  const solid = data.solid === true;
  const looks: Record<string, Look> = {};
  if (data.rows !== undefined) looks[START] = checkLook(data.rows, solid);
  for (const [key, look] of Object.entries(data.looks === undefined ? {} : asData(data.looks))) {
    const name = words(key, 20);
    if (name && !Object.hasOwn(looks, name) && /^[^_]/.test(name)) looks[name] = checkLook(look, solid);
  }
  if (!Object.hasOwn(looks, START)) throw new Error('A thing needs a drawing: "rows", like ["..rr..", ".rwwr."].');
  if (Object.keys(looks).length > MAX_LOOKS + 1) throw new Error(`A thing has up to ${MAX_LOOKS} "looks".`);
  const moves = MOVES.find((one) => one === (data.moves ?? 'stays'));
  if (!moves) throw new Error(`"moves" is one of ${MOVES.join(', ')}.`);
  const numbers = checkFields<Pick<Thing, 'size' | 'hearts' | 'speed'>>(data, THING_FIELDS);
  const parts: Record<string, Thing> = {};
  if (!isPart && data.parts !== undefined) {
    for (const [key, part] of Object.entries(asData(data.parts))) {
      const name = words(key, 20);
      if (name && /^[^_]/.test(name)) parts[name] = checkThing({ life: 20, ...asData(part), name: asData(part).name ?? name }, wild, true);
    }
  }
  if (Object.keys(parts).length > MAX_PARTS) throw new Error(`A thing has up to ${MAX_PARTS} "parts".`);
  const life = data.life ?? 0;
  if (typeof life !== 'number' || !(life >= 0 && life <= 600)) throw new Error('"life" goes from 0 (forever) to 600 seconds.');
  const rules = data.rules ?? [];
  if (!Array.isArray(rules) || rules.length > MAX_RULES) throw new Error(`"rules" is a list of up to ${MAX_RULES}, like [{"when": "touched", "say": "Hi!"}].`);
  const thing: Thing = {
    name: words(data.name, 20) || 'Thing', looks, moves, glow: data.glow === true, secret: data.secret === true,
    size: Math.round(numbers.size), hearts: Math.round(numbers.hearts), speed: numbers.speed, life: isPart && !life ? 20 : life,
    rules: rules.map((rule) => checkRule(rule, Object.keys(looks), Object.keys(parts), wild)), parts,
  };
  if (JSON.stringify(thing).length > MAX_TEXT) throw new Error(`That is too much for one thing. Use smaller drawings or fewer rules: at most ${MAX_TEXT} letters, and this has ${JSON.stringify(thing).length}.`);
  return thing;
}

/** Without what everything has anyway, the way people and agents write it */
export function shortThing(thing: Thing, isPart = false): Data {
  const { looks, parts, rules, moves, glow, secret, life, name, ...numbers } = thing;
  const start = looks[START];
  const drawing = ({ frames }: Look) => (frames.length > 1 ? frames : frames[0]);
  const others = Object.entries(looks).filter(([key]) => key !== START);
  return {
    name, rows: drawing(start),
    ...(start.solid ? { solid: true } : {}),
    ...(others.length ? { looks: Object.fromEntries(others.map(([key, look]) => [key, look.solid === start.solid ? drawing(look) : { rows: drawing(look), solid: look.solid }])) } : {}),
    ...(moves === 'stays' ? {} : { moves }), ...(glow ? { glow } : {}), ...(secret ? { secret } : {}), ...(life && !(isPart && life === 20) ? { life } : {}),
    ...Object.fromEntries(THING_FIELDS.filter(({ name: field, start: usual }) => numbers[field as 'size'] !== usual).map(({ name: field }) => [field, numbers[field as 'size']])),
    ...(rules.length ? { rules: rules.map((rule) => (rule.say?.length === 1 ? { ...rule, say: rule.say[0] } : rule)) } : {}),
    ...(Object.keys(parts).length ? { parts: Object.fromEntries(Object.entries(parts).map(([key, part]) => [key, shortThing(part, true)])) } : {}),
  };
}

// ── Presents ────────────────────────────────────────────────────────────────

/** What an agent can make for somebody */
export type Gift = { thing: Thing } | { ship: ShipDesign } | { gadget: Gadget };

export function checkGift(input: unknown, wild = false): Gift {
  const data = asData(input);
  if (data.ship !== undefined) return { ship: checkShip(data.ship) };
  if (data.gadget !== undefined) return { gadget: checkGadget(data.gadget, wild) };
  return { thing: checkThing(data.thing ?? data, wild) };
}
export const nameOfGift = (gift: Gift) => ('thing' in gift ? gift.thing : 'ship' in gift ? gift.ship : gift.gadget).name;

/** The pieces of a text that could be JSON, however much is written around them */
function* objects(text: string) {
  for (let from = text.indexOf('{'); from >= 0; from = text.indexOf('{', from + 1)) {
    let depth = 0;
    let inText = false;
    for (let i = from; i < text.length; i++) {
      const letter = text[i];
      if (inText && letter === '\\') i += 1;
      else if (letter === '"') inText = !inText;
      else if (!inText && letter === '{') depth += 1;
      else if (!inText && letter === '}' && --depth === 0) {
        yield text.slice(from, i + 1);
        from = i;
        break;
      }
    }
  }
}

/** What's behind #thing= in a link: JSON the way browsers write it, or packed */
function unpack(link: string) {
  let text = link;
  try {
    text = decodeURIComponent(link);
  } catch {
    // Not written by a browser
  }
  if (text.startsWith('{')) return text;
  const packed = /^[\w-]+/.exec(text)?.[0] ?? '';
  return new TextDecoder().decode(Uint8Array.from(atob(packed.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0)));
}

/** Finds a thing in a link, in JSON, or in the whole answer of a chatbot. */
export function readGift(text: string, wild = false): Gift {
  const sources: string[] = [];
  const link = /#thing=(.+)$/s.exec(text)?.[1];
  if (link) {
    try {
      sources.push(unpack(link.trim()));
    } catch {
      // Chatbots sometimes get these wrong. There may be JSON next to it.
    }
  }
  // Phones like to turn quotes into nicer ones, and chatbots leave commas behind.
  sources.push(text, text.replace(/[“”„]/g, '"').replace(/,\s*([}\]])/g, '$1'));
  let problem = '';
  for (const source of sources) {
    for (const json of objects(source)) {
      let data: Data;
      try {
        data = JSON.parse(json);
      } catch {
        continue;
      }
      if (!['rows', 'looks', 'thing', 'ship', 'gadget'].some((key) => Object.hasOwn(data, key))) continue;
      try {
        return checkGift(data, wild);
      } catch (error) {
        problem ||= error instanceof Error ? error.message : String(error);
      }
    }
  }
  throw new Error(problem || 'There is no thing in there. It should have a part that starts with { and ends with }, and all of it.');
}

/** The part of a link after the page */
export function linkOf(gift: Gift): string {
  const data = 'thing' in gift ? shortThing(gift.thing) : gift;
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return `#thing=${btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`;
}

// ── In words ────────────────────────────────────────────────────────────────

const quoted = (text: string) => `“${text}”`;
const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items.join(''));

export function describeWhen(when: string) {
  const { on, seconds, word: said } = triggerOf(when);
  switch (on) {
    case 'touched': return 'When you touch it';
    case 'near': return 'When you come close';
    case 'used': return 'When you use it';
    case 'shot': return 'When you shoot it';
    case 'placed': return 'When it appears';
    case 'gone': return 'When it breaks';
    case 'every': return `Every ${seconds === 1 ? 'second' : `${seconds} seconds`}`;
    case 'after': return `${seconds} ${seconds === 1 ? 'second' : 'seconds'} after it changed`;
    case 'hears': return `When you say ${quoted(said)} near it`;
    case 'signal': return `On the signal ${quoted(said)}`;
  }
}

export function describeRule(rule: Rule): string {
  const does: string[] = [];
  if (rule.push) does.push(Math.abs(rule.push[1]) >= Math.abs(rule.push[0]) ? (rule.push[1] < 0 ? 'throws you up' : 'pushes you down') : 'pushes you aside');
  if (rule.teleport) does.push(typeof rule.teleport === 'string' ? `takes you to ${rule.teleport}` : 'takes you somewhere else');
  if (rule.heal) does.push('heals you');
  if (rule.hurt) does.push('hurts, if you attacked it before');
  if (rule.float) does.push('makes you light');
  if (rule.fast) does.push('makes you fast');
  if (rule.give) does.push(`gives you ${rule.give.name}`);
  if (rule.say) does.push(rule.say.length > 1 ? `says something like ${quoted(rule.say[0])}` : `says ${quoted(rule.say[0])}`);
  if (rule.play) does.push(rule.play.includes(' ') ? 'plays a tune' : 'plays a note');
  if (rule.make) does.push(`makes ${rule.make}`);
  if (rule.shoot) does.push('shoots');
  if (rule.explode) does.push('blows up the ground');
  if (rule.move) does.push('moves');
  if (rule.become) does.push(rule.become === START ? 'changes back' : `changes to ${quoted(rule.become)}`);
  if (rule.signal) does.push(`sends the signal ${quoted(rule.signal)}`);
  if (rule.sparkle) does.push('sparkles');
  if (rule.vanish) does.push('disappears');
  if (rule.tell) does.push('tells the program that plays it');
  return `${describeWhen(rule.when)}${rule.if ? `, and it looks like ${quoted(rule.if)}` : ''}, it ${list(does)}.`;
}

const MOVING: Record<Moves, string> = {
  stays: 'It stays where you put it', falls: 'It falls to the ground', hops: 'It hops around', walks: 'It walks around', flies: 'It flies around',
  floats: 'It floats around its place', follows: 'It follows whoever put it there',
};
export function describeThing(thing: Thing): string[] {
  const { moves, looks, life, rules } = thing;
  const basics = `${MOVING[moves]}${looks[START].solid ? ', and you can stand on it' : ''}${life ? `. It's gone after ${life} seconds` : ''}.`;
  return [basics, ...(thing.secret ? ['Its maker keeps the rest a secret.'] : rules.map(describeRule))];
}

// ── In the world ────────────────────────────────────────────────────────────

/** The drawing at a time, animated */
export const frameOf = ({ frames }: Look, now: number) => frames[Math.floor(now / 220) % frames.length];
export const lookOf = (thing: Thing, look: string) => (Object.hasOwn(thing.looks, look) ? thing.looks[look] : thing.looks[START]);
export function boxOf(thing: Thing, look: string) {
  const [rows] = lookOf(thing, look).frames;
  return { width: rows[0].length * thing.size, height: rows.length * thing.size };
}

const PACE = (speed: number) => 0.2 + speed * 0.36;
/** For the ones that walk or fly around, so big ones don't get stuck everywhere */
const MOST_WIDE = 24;

export function makeMover(id: number, thing: Thing, x: number, y: number): Mob {
  const { width, height } = boxOf(thing, START);
  return {
    id, type: CUSTOM, x: wrapX(x), y, vx: 0, vy: 0, width: Math.max(4, Math.min(MOST_WIDE, width - 2)), height: Math.max(4, Math.min(MOST_WIDE, height - 1)),
    grounded: false, hp: 1, timer: 1, facing: 1, clock: 0,
  };
}

type Spot = { x: number; y: number };
/** Moves a thing that isn't fixed. `prey` is who is close, `friend` who it belongs to. */
export function stepMover(world: World, mob: Mob, thing: Thing, home: Spot, prey: Spot | null, friend: Spot | null, dt: number, random = Math.random) {
  const pace = PACE(thing.speed);
  const near = prey && Math.hypot(deltaX(mob.x, prey.x), prey.y - mob.y) < 200 ? prey : null;
  const { gravity } = PLANETS[world.planet];
  if (thing.moves === 'floats') {
    mob.clock += dt;
    const angle = mob.clock * 0.7 * pace;
    mob.vx = deltaX(mob.x, home.x + Math.cos(angle) * 26) * 1.6;
    mob.vy = (home.y + Math.sin(angle * 2) * 7 - mob.y) * 1.6;
    mob.x = wrapX(mob.x + mob.vx * dt);
    mob.y += mob.vy * dt;
  } else if (thing.moves === 'falls') {
    mob.vx *= Math.exp(-(mob.grounded ? 8 : 1) * dt);
    mob.vy = Math.min(320, mob.vy + gravity * dt);
    moveBody(world, mob, dt);
  } else if (thing.moves === 'follows') {
    const target = friend ?? near;
    const dx = target ? deltaX(mob.x, target.x) : 0;
    const dy = target ? target.y - mob.y : 0;
    mob.vy = Math.min(320, mob.vy + gravity * dt);
    const wanted = Math.abs(dx) > 26 ? Math.sign(dx) * Math.min(150, 45 * pace + Math.abs(dx) * 0.8) : 0;
    mob.vx += Math.max(-600 * dt, Math.min(600 * dt, wanted - mob.vx));
    const stuck = moveBody(world, mob, dt);
    if (stuck && mob.grounded) mob.vy = -170;
    // Pets find their way somehow.
    if (target && (Math.abs(dx) > 260 || Math.abs(dy) > 150) && !isBlocked(world, target.x, target.y, mob.width, mob.height)) Object.assign(mob, { x: wrapX(target.x), y: target.y, vx: 0, vy: 0 });
    if (Math.abs(dx) > 3) mob.facing = Math.sign(dx);
    return;
  } else {
    const type = { hops: SLIME, walks: CRAWLER, flies: FLYER, stays: SLIME }[thing.moves];
    mob.type = type;
    stepMob(world, mob, near, dt * pace, random);
    mob.type = CUSTOM;
  }
  if (Math.abs(mob.vx) > 3) mob.facing = Math.sign(mob.vx);
}

/** What stands on a solid thing: puts a body back out of it. Returns whether it stands on top. */
export function pushOut(world: World, body: { x: number; y: number; vx: number; vy: number; width: number; height: number; grounded: boolean }, before: Spot, box: Spot & { width: number; height: number }): boolean {
  const dx = deltaX(box.x, body.x);
  const reach = (box.width + body.width) / 2;
  const top = box.y - box.height;
  if (Math.abs(dx) >= reach || body.y <= top || body.y - body.height >= box.y) return false;
  const free = (x: number, y: number) => !isBlocked(world, x, y, body.width, body.height);
  // Came from above, or only a small step up
  if ((before.y <= top + 3 || body.y - top <= TILE * 0.6) && body.vy >= 0 && free(body.x, top)) {
    Object.assign(body, { y: top, vy: 0, grounded: true });
    return true;
  }
  if (before.y - body.height >= box.y - 3 && free(body.x, box.y + body.height)) {
    Object.assign(body, { y: box.y + body.height, vy: Math.max(0, body.vy) });
    return false;
  }
  const x = box.x + (dx < 0 ? -reach : reach);
  if (free(x, body.y)) Object.assign(body, { x: wrapX(x), vx: 0 });
  return false;
}

// ── What players tell each other ────────────────────────────────────────────

export type ThingMade =
  | { kind: 'thing'; id: number; planet: number; x: number; y: number; look: string; by: string; old: boolean; thing: Thing; live?: true; board?: string }
  /** What a program tells its living things. Checked with the thing, by whoever has it. */
  | { kind: 'orders'; planet: number; list: ({ id: number } & Data)[] }
  /** Somebody wants an agent to make something, or to change this. */
  | { kind: 'ask'; text: string; thing: Thing | null }
  | { kind: 'gift'; gift: Gift };
export const ASK_LENGTH = 300;

const whole = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < max;

/** Undefined if this is about something else, null if it's not allowed */
export function parseThingMade(input: unknown, wild: boolean): ThingMade | null | undefined {
  const data = input as Data | null;
  if (typeof data !== 'object' || data === null || !['thing', 'ask', 'gift', 'orders'].includes(data.kind as string)) return undefined;
  try {
    if (data.kind === 'thing') {
      if (!whole(data.id, 1e9) || !whole(data.planet, PLANETS.length) || !Number.isFinite(data.x) || !Number.isFinite(data.y)) return null;
      const thing = checkThing(data.thing, wild);
      const live = data.live === true;
      if (live && thing.moves !== 'stays') return null;
      const look = typeof data.look === 'string' && Object.hasOwn(thing.looks, data.look) ? data.look : START;
      return { kind: 'thing', id: data.id, planet: data.planet, x: wrapX(data.x as number), y: Math.min(840, Math.max(-60, data.y as number)), look, by: words(data.by ?? '', 20), old: data.old === true, thing, ...(live ? { live, board: words(data.board ?? '', BOARD_LENGTH) } : {}) };
    }
    if (data.kind === 'orders') {
      const { planet, list } = data;
      if (!whole(planet, PLANETS.length) || !Array.isArray(list) || !list.length || list.length > MOST_ORDERS) return null;
      return list.every((one) => typeof one === 'object' && one !== null && whole(one.id, 1e9)) ? { kind: 'orders', planet, list } : null;
    }
    if (data.kind === 'gift') return { kind: 'gift', gift: checkGift(data.gift, wild) };
    const text = words(data.text, ASK_LENGTH);
    return text ? { kind: 'ask', text, thing: data.thing ? checkThing(data.thing, wild) : null } : null;
  } catch {
    return null;
  }
}

// ── To start with ───────────────────────────────────────────────────────────

const door = ['uuuuuuuu', 'uooooouu', 'uouuuouu', 'uouuuouu', 'uooooouu', 'uouuuouu', 'uouuyouu', 'uouuuouu', 'uooooouu', 'uuuuuuuu'];
export const THINGS: Data[] = [
  {
    name: 'Trampoline', solid: true, looks: { bent: ['................', 'd..............d', 'dmm..........mmd', 'd..mmmmmmmmmm..d', 'd..............d'] },
    rows: ['mmmmmmmmmmmmmmmm', 'dppppppppppppppd', 'd..............d', 'd..............d', 'd..............d'],
    rules: [{ when: 'touched', push: [0, -7], play: 'C4 G5', voice: 'sine', become: 'bent' }, { when: 'after 0.3', if: 'bent', become: 'start' }],
  },
  {
    name: 'Piano key', solid: true, glow: true, rows: ['wwwwwwww', 'wsssssww', 'wwwwwwww', 'dddddddd'], looks: { lit: ['yyyyyyyy', 'yoooooyy', 'yyyyyyyy', 'dddddddd'] },
    rules: [{ when: 'touched', play: 'C5', voice: 'triangle', become: 'lit', sparkle: 'yw' }, { when: 'after 0.4', if: 'lit', become: 'start' }],
  },
  {
    name: 'Door', rows: door, solid: true, looks: { open: { rows: door.map((row) => `${row.slice(0, 2)}......`), solid: false } },
    rules: [{ when: 'used', if: 'start', become: 'open', play: 'E3 G3' }, { when: 'after 4', if: 'open', become: 'start', play: 'G3 E3' }],
  },
  {
    name: 'Portal', glow: true,
    rows: [
      ['...pppp...', '..pmmmmp..', '.pmcccccmp', '.pmcwwwcmp', 'pmcwwwwcmp', 'pmcwwwwcmp', 'pmcwwwwcmp', '.pmcwwwcmp', '.pmcccccmp', '..pmmmmp..', '...pppp...'],
      ['...mmmm...', '..mccccm..', '.mcwwwwwcm', '.mcwcccwcm', 'mcwccccwcm', 'mcwccccwcm', 'mcwccccwcm', '.mcwcccwcm', '.mcwwwwwcm', '..mccccm..', '...mmmm...'],
    ],
    rules: [{ when: 'touched', teleport: 'Portal', play: 'C5 E5 G5 C6', voice: 'sine', sparkle: 'pmc' }],
  },
  {
    name: 'Ghost', moves: 'follows', speed: 3,
    rows: ['..wwwww..', '.wwwwwww.', 'wwwwkwwkw', 'wwwwkwwkw', 'wwwwwwwww', 'wwwwwkkww', 'wwwwwwwww', 'wwwwwwwww', 'w.ww.ww.w'],
    rules: [{ when: 'near', say: ['Boo!', 'Did I scare you?', 'I only look dangerous.', 'Take me with you!'] }, { when: 'hears hello', say: 'Hello yourself!', sparkle: 'w' }],
  },
  {
    name: 'Dragon', moves: 'floats', hearts: 30, speed: 3,
    rows: [
      '...........l....', '.....g....lll...', '....ggg...lwkl..', '...ggggg..lllll.', '..gg.ggg..ll.rr.', '.gg...gg.lll....',
      'l.....gllllll...', 'll...llllyyll...', '.ll.lllyyyyll...', '..lllllyyyyl....', '....lll.lll.....', '....l.l.l.l.....',
    ],
    rules: [
      { when: 'near', say: ['My treasure!', 'Shoot me and see what happens.'] }, { when: 'touched', hurt: 1, push: [4, -3] }, { when: 'every 2', shoot: 3 },
      { when: 'gone', explode: 2, sparkle: 'ryo', say: 'Ouch.' },
    ],
  },
  {
    name: 'Fireworks', solid: true, rows: ['..rr..', '.rwwr.', '.rrrr.', '.wwww.', '.rrrr.', '.wwww.', '.rrrr.', 'dddddd'],
    rules: [{ when: 'used', make: 'Rocket', at: [0, -2], play: 'C5 D5 E5 F5 G5', voice: 'sawtooth' }],
    parts: {
      Rocket: {
        rows: ['.r.', 'rrr', '.w.', '.w.', '.y.'], glow: true, life: 6,
        rules: [{ when: 'every 1', move: [0, -5], sparkle: 'yo' }, { when: 'after 3', explode: 1, sparkle: 'rycmlw', play: 'C6 G5 E5', vanish: true }],
      },
    },
  },
];
