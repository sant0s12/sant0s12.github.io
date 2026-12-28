/** Turns commands into controls, and what the agent sees into short text. */
import type { GameEvent, Held } from '../agent.ts';

export type Step = { controls: Held; seconds: number };

const MAX_SECONDS = 30;
const WORDS: Record<string, Held> = {
  left: { move: -1, turn: -1 },
  right: { move: 1, turn: 1 },
  up: { up: true },
  thrust: { thrust: 1 },
  fire: { fire: true },
};
const NUMBERS = ['heading', 'turn', 'thrust', 'move', 'aim'];

/** `thrust heading=90 1.5 then fire 1` */
export function parsePress(args: string[]): Step[] {
  const steps: Step[] = [];
  const words = args.flatMap((arg) => arg.trim().split(/[\s+]+/)).filter(Boolean);
  let step: Step = { controls: {}, seconds: 0 };
  const finish = () => {
    steps.push({ ...step, seconds: step.seconds || 0.5 });
    step = { controls: {}, seconds: 0 };
  };
  for (const word of words) {
    const [name, value] = word.toLowerCase().split('=');
    const amount = Number(value ?? name.replace(/s$/, ''));
    if (name === 'then') finish();
    else if (value === undefined && Object.hasOwn(WORDS, name)) Object.assign(step.controls, WORDS[name]);
    else if (value === undefined && amount > 0) step.seconds = Math.min(MAX_SECONDS, amount);
    else if (value && NUMBERS.includes(name) && Number.isFinite(amount)) Object.assign(step.controls, { [name]: amount });
    else throw new Error(`I don't know "${word}". Try: press right up fire aim=0 1.5`);
  }
  finish();
  return steps;
}

const CONTROLS: Record<string, string> = {
  heading: 'number', turn: 'number', thrust: 'number', move: 'number', aim: 'number', fire: 'boolean', up: 'boolean', seconds: 'number',
};

/** The same as data: `{ "thrust": 1, "heading": 90, "seconds": 1.5 }`, or a list of those */
export function checkSteps(data: unknown): Step[] {
  return (Array.isArray(data) ? data : [data]).slice(0, 50).map((step) => {
    if (typeof step !== 'object' || step === null) throw new Error('Send controls like {"thrust": 1, "heading": 90, "seconds": 1.5}');
    for (const [name, value] of Object.entries(step)) {
      if (!Object.hasOwn(CONTROLS, name)) throw new Error(`I don't know "${name}". There are ${Object.keys(CONTROLS).join(', ')}.`);
      if (value !== null && typeof value !== CONTROLS[name]) throw new Error(`"${name}" needs to be a ${CONTROLS[name]}.`);
    }
    const { seconds, ...controls } = step as Held & { seconds?: number | null };
    return { controls, seconds: Math.min(MAX_SECONDS, Math.max(0, seconds ?? 0.5)) };
  });
}

type Spot = { direction: number; distance: number };
type View = {
  playing: boolean;
  online: boolean;
  connecting: boolean;
  place: string;
  can: { land: string | null; takeOff: boolean; rocket: boolean };
  players: (Partial<Spot> & { name: string; agent: boolean; coop: string; place: string; hearts?: number; vx?: number; vy?: number; aboard?: boolean; shielded?: boolean })[];
  you: {
    name: string; gadget: { name: string; ready: boolean } | null; kills: number; rockets: number; crystals: number; relics: string[]; upgrades: string[]; shipHearts: number;
    alive: boolean; hearts: number; x: number; y: number; vx: number; vy: number;
    heading?: number; shielded?: boolean; boosting?: boolean; phase?: string; onGround?: boolean; fuel?: number;
  };
  planets?: (Spot & { name: string; relicFound: boolean })[];
  crates?: (Spot & { holds: string })[];
  rocketsAfterYou?: Spot[];
  bullets?: (Spot & { flying: number })[];
  ship?: Spot;
  relic?: (Spot & { name: string }) | null;
  lostCrystals?: (Spot & { amount: number }) | null;
  creatures?: (Spot & { kind: string; hearts: number })[];
  things?: (Spot & { name: string; by: string; look: string; usable: boolean; misses: string; says: string; solid: boolean; live: boolean; board: string })[];
  presents?: { from: string; name: string; kind: string }[];
  thingsFurtherAway?: (Spot & { name: string; by: string })[];
  signs?: (Spot & { text: string })[];
  blocks?: number;
  arena?: string;
  quest?: (Partial<Spot> & { title: string; by: string; step: number; of: number; goal: string; defeat?: string; place?: number }) | null;
  gadgetsAtYou?: (Spot & { what: string; flying: number })[];
  chests?: Spot[];
  shots?: (Spot & { flying: number })[];
  shop?: { item: string; about: string; cost: number }[];
  map?: string[];
};

const COOP: Record<string, string> = { asked: 'you asked for co-op', wants: 'WANTS CO-OP WITH YOU', team: 'co-op partner' };
const at = ({ direction, distance }: Spot) => `${distance} away at ${direction}°`;
const speed = (vx = 0, vy = 0) => {
  const fast = Math.round(Math.hypot(vx, vy));
  return fast < 5 ? 'standing still' : `moving ${fast}/s towards ${(Math.round((Math.atan2(vy, vx) * 180) / Math.PI) + 360) % 360}°`;
};
/** Texts that other players wrote */
const quote = (text: string) => JSON.stringify(text);
const count = (amount: number, thing: string) => `${amount} ${thing}${amount === 1 ? '' : 's'}`;
const list = (title: string, items: string[] = []) => (items.length ? [`${title}: ${items.join('; ')}`] : []);

export function describe(seen: object): string {
  const view = seen as View;
  if (!view.playing) return "You're not in the game.";
  const { you, can } = view;
  const landed = view.map !== undefined;
  const lines: string[] = [];

  const state = !you.alive
    ? you.phase === 'down' ? 'landing' : you.phase === 'up' ? 'taking off' : 'DEAD, back in a moment'
    : [
        `${you.hearts} of 5 hearts`,
        landed ? (you.onGround ? 'on the ground' : 'in the air') : `pointing to ${you.heading}°`,
        speed(you.vx, you.vy),
        landed && `jetpack fuel ${you.fuel}`,
        you.shielded && 'shielded',
        you.boosting && 'boosting',
      ].filter(Boolean).join(', ');
  lines.push(`You (${landed ? `on ${view.place}` : 'in space'}): ${state}`);
  lines.push(
    [
      `Have: ${count(you.crystals, 'crystal')}, ${count(you.rockets, landed ? 'bomb' : 'rocket')}, ${count(you.kills, 'kill')}`,
      landed && `ship ${you.shipHearts} of 5 hearts`,
      you.upgrades.length && `upgrades: ${you.upgrades.join(', ')}`,
      landed && `${view.blocks} blocks to build`,
      you.gadget && `gadget ${quote(you.gadget.name)} ${you.gadget.ready ? 'ready' : 'reloading'}`,
      `relics ${you.relics.length} of 4${you.relics.length ? ` (${you.relics.join(', ')})` : ''}`,
    ].filter(Boolean).join(', '),
  );
  const options = [can.land && `land on ${can.land}`, can.takeOff && 'take off, buy', can.rocket && (landed ? 'throw a bomb' : 'launch a rocket')].filter(Boolean);
  if (options.length) lines.push(`Can: ${options.join(', ')}`);

  const players = view.players.map(({ name, agent, coop, place, hearts, direction, distance, vx, vy, aboard, shielded }) =>
    [
      `${name}${agent ? ' (agent)' : ''}`,
      place === 'away' ? 'away' : place === 'space' ? 'in space' : `on ${place}`,
      hearts !== undefined && count(hearts, 'heart'),
      distance !== undefined && at({ direction: direction!, distance }),
      vx !== undefined && speed(vx, vy),
      aboard && 'in the ship',
      shielded && 'shielded',
      COOP[coop],
    ].filter(Boolean).join(', '),
  );
  if (players.length) lines.push(...list('Players', players));
  else lines.push(!view.online ? 'Players: none, not connected' : view.connecting ? 'Players: connecting to somebody' : 'Players: nobody else yet');

  lines.push(...list('Presents for you', view.presents?.map((one) => `${quote(one.name)} (${one.kind}) from ${one.from}, take it with: take ${one.name}`)));
  if (view.quest) {
    const { title, by, step, of, goal, direction, distance } = view.quest;
    lines.push(`Quest ${quote(title)} by ${by}: goal ${step} of ${of} is ${quote(goal)}${distance === undefined ? '' : `, ${at({ direction: direction!, distance })}`}`);
  }
  lines.push(...list('Signs', view.signs?.map((one) => `${quote(one.text)} ${at(one)}`)));

  lines.push(...list('Rockets chasing you', view.rocketsAfterYou?.map(at)));
  const flying = (shot: Spot & { flying: number }) => `${at(shot)} flying to ${shot.flying}°`;
  lines.push(...list('Gadgets flying at you', view.gadgetsAtYou?.map((one) => `${quote(one.what)} ${flying(one)}`)));
  lines.push(...list('Bullets', view.bullets?.map(flying)), ...list('Shots at you', view.shots?.map(flying)));
  lines.push(...list('Creatures', view.creatures?.map((one) => `${one.kind}, ${count(one.hearts, 'heart')}, ${at(one)}`)));
  for (const one of view.things ?? []) {
    lines.push(`Thing ${quote(one.name)}, ${at(one)}${one.by ? `, by ${one.by}` : ''}${one.look === 'start' ? '' : `, looks ${quote(one.look)}`}${one.live ? ', alive' : ''}${one.board ? `, shows ${quote(one.board)}` : ''}${one.says ? `, says ${quote(one.says)}` : ''}${one.misses ? `, ${one.misses.toUpperCase()}` : ''}${one.solid ? ', solid' : ''}${one.usable ? ', USE IT WITH act' : ''}`);
  }
  lines.push(...list('Things further away', view.thingsFurtherAway?.map((one) => `${quote(one.name)} ${at(one)}`)));
  lines.push(...list('Planets', view.planets?.map((one) => `${one.name} ${at(one)}${one.relicFound ? ' (relic found)' : ''}`)));
  lines.push(...list('Crates', view.crates?.slice(0, 5).map((one) => `${one.holds} ${at(one)}`)));
  if (view.relic) lines.push(`Relic: ${view.relic.name}, ${at(view.relic)}`);
  if (view.lostCrystals) lines.push(`Your lost crystals: ${view.lostCrystals.amount}, ${at(view.lostCrystals)}`);
  lines.push(...list('Chests', view.chests?.map(at)));
  if (view.ship) lines.push(`Your ship: ${at(view.ship)}`);
  lines.push(...list('Workshop', view.shop?.map(({ item, about, cost }) => `${item} ${cost} crystals (${about})`)));
  if (view.map) lines.push(...view.map);
  return lines.join('\n');
}

/** `drawing.txt name=Goldfish`, a JSON file, or JSON right away. `read` opens a file. */
export function parseMaking(args: string[], read: (file: string) => string): Record<string, unknown> {
  const starts = args[0]?.trimStart().startsWith('{');
  // Values can also follow after JSON.
  const end = starts ? args.findLastIndex((arg) => !/^\w+=[^"]*$/.test(arg)) + 1 : args.length;
  const text = args.slice(0, end).join(' ').trim();
  if (starts) return addValues(JSON.parse(text), args.slice(end));
  if (text.startsWith('[')) return { rows: JSON.parse(text) };
  const [file, ...more] = args;
  if (!file) throw new Error('This needs a file with a drawing or JSON, or the JSON itself. See help.');
  const content = read(file);
  const data = content.trimStart().startsWith('{') ? JSON.parse(content) : { rows: content };
  return addValues(data, more);
}

/** `name=Goldfish dx=3` */
function addValues(data: Record<string, unknown>, values: string[]) {
  for (const part of values) {
    const [, name, value] = /^(\w+)=(.*)$/s.exec(part) ?? [];
    if (!name) throw new Error(`I don't know "${part}". Add values like name=Goldfish.`);
    data[name] = value !== '' && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return data;
}

/** `Bo trampoline.json`. The name can have spaces, and what it is starts at the first file or `{`. */
export function parseGiving(args: string[], read: (file: string) => string): Record<string, unknown> {
  const start = args.findIndex((arg, i) => i > 0 && (arg.trimStart().startsWith('{') || /\.\w+$/.test(arg)));
  if (start < 0) throw new Error('Say who it is for and what it is, like: give Bo trampoline.json');
  return { ...parseMaking(args.slice(start), read), to: args.slice(0, start).join(' ') };
}

/** `Shop keeper say=Hello there! board=Shop`, or `Ball {"go": [640, 288]}`. Values can have spaces. */
export function parseOrder(args: string[]): { which: string; order: Record<string, unknown> } {
  const start = args.findIndex((arg, i) => i > 0 && /^(\{|\w+=)/.test(arg.trimStart()));
  if (start < 0) throw new Error('Say which one, and what it should do, like: do Ball {"go": [640, 288]} or: do Ball say=Hi!');
  const which = args.slice(0, start).join(' ');
  const text = args.slice(start).join(' ').trim();
  if (text.startsWith('{')) return { which, order: JSON.parse(text) };
  const order: Record<string, unknown> = {};
  for (const part of text.split(/\s+(?=\w+=)/)) {
    const [, key, value] = /^(\w+)=(.*)$/s.exec(part)!;
    // Names and texts stay as they are, also if they are numbers.
    order[key] = ['say', 'board', 'to', 'become', 'make', 'signal', 'play'].includes(key) ? value : JSON.parse(value);
  }
  return { which, order };
}
/** `Hug cactus dx=3`: a present, and maybe where it goes */
export function parseTaking(args: string[]): Record<string, unknown> {
  const spots = args.filter((arg) => /^d[xy]=-?\d+$/.test(arg)).map((arg) => arg.split('='));
  return { name: args.filter((arg) => !/^d[xy]=/.test(arg)).join(' '), ...Object.fromEntries(spots.map(([key, value]) => [key, Number(value)])) };
}

/** Quotes what others write, so it can't pass as part of the game's own text. */
export const tellEvents = (events: GameEvent[]) =>
  events.map(({ from, text }) => (from === undefined ? `* ${text}` : `* ${from} says: ${JSON.stringify(text)}`)).join('\n');
