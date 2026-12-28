/**
 * The things that stand on the planets, and what they do. Whoever sets off a rule
 * tells everybody, and each player decides what it does to them. Rules that
 * nobody sets off, like "every 2", belong to the player who moves the creatures.
 */
import { putDrawn, putPicture } from './art.ts';
import { COLORS, supply, type Gadget } from './creations.ts';
import type { Lamp } from './ground-art.ts';
import { COLUMNS, CUSTOM, ROWS, TILE, deltaX, isBlocked, wrapX, zapHits, type Mob, type Pilot, type RemoteMob, type World, type Zap } from './planets.ts';
import { MOST_LIVE, Outbox } from './live.ts';
import { play } from './sound.ts';
import {
  START, boxOf, checkOrder, checkThing, frameOf, isFreeing, lookOf, makeMover, pushOut, stepMover, triggerOf,
  type Order, type Rule, type Thing, type ThingMade,
} from './things.ts';

export type Spot = { x: number; y: number };
export type Placed = {
  id: number; planet: number;
  /** The middle of its feet */
  x: number; y: number;
  thing: Thing;
  /** Who put it there, if they are still here */
  owner: string;
  /** Their name */
  by: string;
  look: string;
  hearts: number;
  mob: Mob | null;
  /** Where it was put, for the ones that move */
  home: Spot;
  /** Seconds since it looks like this, and since it was put there */
  since: number; age: number;
  hitAgo: number;
  said: string; saidFor: number;
  touching: boolean; close: boolean;
  /** Seconds until each rule may run again */
  waits: number[];
  facing: number;
  /** A program of its owner plays it. It's gone when they are. */
  live: boolean;
  board: string;
  /** Where it's gliding, and how fast */
  goal: (Spot & { speed: number }) | null;
};

type Host = {
  selfId(): string;
  selfName(): string;
  wild(): boolean;
  isHidden(id: string): boolean;
  /** Where somebody is on this planet */
  whereIs(id: string): Spot | null;
  /** Everybody on foot here, us included */
  around(): Spot[];
  sendThing(made: ThingMade): void;
  /** `rule` is the number of a rule, or one of the codes below. */
  sendAct(id: number, rule: number, value: number, to?: string): void;
  hurt(hearts: number, by: string): void;
  heal(hearts: number): void;
  push(x: number, y: number): void;
  teleport(to: Spot): void;
  light(seconds: number): void;
  fast(seconds: number): void;
  give(gadget: Gadget): void;
  explode(at: Spot, radius: number, mine: boolean): void;
  shoot(from: Spot, angle: number, owner: string, id: number): void;
  sparks(x: number, y: number, count: number, colors: string[]): void;
  /** Somebody shot it to pieces. */
  defeated(name: string, owner: string): void;
  /** For our own program: something happened to one of our living things. `by` is a player. */
  happened(one: Placed, on: string, word: string, by: string): void;
};

/** Codes instead of a rule */
const HIT = -1;
const BROKEN = -2;
export const REMOVED = -3;

export const MOST_THINGS = 40;
const MOST_MOVERS = 12;
const CLOSE = 60;
const HEARS = 220;
/** How far a living thing reaches a player that its program picked */
const PICKS = 240;
const GLIDE = 80;
/** Without a hit for this long, it's whole again. */
const HEALS_AFTER = 20;
const REACH = 420;

/** How things sign their shots and bites */
export const signOf = (name: string) => `mob:${CUSTOM}:${name}`;

const isPersonal = ({ when }: Rule) => ['touched', 'near', 'used', 'shot'].includes(triggerOf(when).on);

export class ThingWorld {
  #host: Host;
  #all = new Map<number, Placed>();
  /** Things that somebody took away, so nobody's memory brings them back */
  #gone = new Set<number>();
  /** Names of things that we attacked. Only those can hurt us. */
  #enemies = new Set<string>();
  /** Rules that run because of us */
  #budget = supply(30, 14);
  #outbox = new Outbox();
  #depth = 0;
  /** What we stood on, and where it was, to go along when it moves */
  #under: { id: number; x: number; top: number } | null = null;

  constructor(host: Host) {
    this.#host = host;
  }

  reset() {
    this.#all.clear();
    this.#gone.clear();
    this.#enemies.clear();
    this.#under = null;
    this.#outbox.clear();
  }

  // ── What there is ──

  on(planet: number) {
    return [...this.#all.values()].filter((one) => one.planet === planet);
  }
  get all() {
    return [...this.#all.values()];
  }
  get gone() {
    return [...this.#gone];
  }
  get(id: number) {
    return this.#all.get(id);
  }
  /** Those that we attacked */
  isEnemy = (name: string) => this.#host.wild() || this.#enemies.has(name);
  #visible(planet: number) {
    return this.on(planet).filter(({ owner }) => !this.#host.isHidden(owner));
  }

  /** What to remember. For a newcomer also our own living things: nobody else may tell about those. */
  export(forNewcomer = false): ThingMade[] {
    return this.all
      .filter(({ thing, live, owner }) => (live ? forNewcomer && owner === this.#host.selfId() : !thing.life))
      .map(({ id, planet, thing, look, by, mob, home, x, y, live, board }) => ({ kind: 'thing', id, planet, x: Math.round(mob ? home.x : x), y: Math.round(mob ? home.y : y), look, by, old: true, thing, ...(live ? { live, board } : {}) }));
  }

  forget(ids: number[]) {
    for (const id of ids) this.#gone.add(id);
    while (this.#gone.size > 300) this.#gone.delete(this.#gone.values().next().value!);
  }

  // ── Coming and going ──

  place(input: unknown, planet: number, x: number, y: number): Placed {
    const thing = checkThing(input, this.#host.wild());
    this.#checkRoom(planet, thing);
    return this.#create(thing, planet, x, y);
  }

  /** Puts something there that our program plays. */
  bring(input: unknown, planet: number, x: number, y: number): Placed {
    const thing = checkThing(input, this.#host.wild());
    if (thing.moves !== 'stays') throw new Error('Your program moves a living thing, so leave out "moves" and give it orders like {"go": [x, y]}.');
    if (this.all.filter(({ live, owner }) => live && owner === this.#host.selfId()).length >= MOST_LIVE) throw new Error(`You already have ${MOST_LIVE} living things. Remove one first.`);
    this.#checkRoom(planet, thing);
    return this.#create(thing, planet, x, y, undefined, true);
  }

  #checkRoom(planet: number, thing: Thing) {
    const here = this.on(planet);
    if (here.length >= MOST_THINGS) throw new Error(`There are already ${MOST_THINGS} things on this planet. Remove one first.`);
    if (thing.moves !== 'stays' && here.filter(({ mob }) => mob).length >= MOST_MOVERS) throw new Error(`There are already ${MOST_MOVERS} moving things on this planet. Remove one first.`);
  }

  #create(thing: Thing, planet: number, x: number, y: number, by = this.#host.selfName(), live = false) {
    const id = Math.floor(Math.random() * 1e9);
    const made = { kind: 'thing' as const, id, planet, x: Math.round(wrapX(x)), y: Math.round(y), look: START, by, old: false, thing, ...(live ? { live: true as const, board: '' } : {}) };
    const placed = this.add(made, this.#host.selfId())!;
    this.#host.sendThing(made);
    this.#setOff(placed, 'placed');
    return placed;
  }

  add({ id, planet, x, y, look, by, thing, live = undefined, board = '' }: Extract<ThingMade, { kind: 'thing' }>, owner: string): Placed | null {
    if (this.#all.has(id) || this.#gone.has(id) || this.on(planet).length >= MOST_THINGS + 5) return null;
    if (live && (!owner || this.all.filter((one) => one.live && one.owner === owner).length >= MOST_LIVE)) return null;
    const placed: Placed = {
      id, planet, x, y, thing, owner, by, look, hearts: thing.hearts, mob: thing.moves === 'stays' ? null : makeMover(id, thing, x, y), home: { x, y },
      since: 0, age: 0, hitAgo: 0, said: '', saidFor: 0, touching: false, close: false, waits: thing.rules.map(({ when }) => triggerOf(when).seconds), facing: 1,
      live: live === true, board, goal: null,
    };
    this.#all.set(id, placed);
    // What it asked for may be here now
    for (const other of this.#all.values()) if (other.said.startsWith('needs a ') && !this.#misses(other)) other.saidFor = 0;
    this.#host.sparks(x, y - 8, 14, ['#ffffff', '#ff8ad8', '#7fd8f2', '#ffe15a']);
    return placed;
  }

  /** Somebody still has a thing that is gone. */
  remind(id: number, player: string) {
    this.#host.sendAct(id, REMOVED, 0, player);
  }

  /** The closest one with this name */
  find(name: string, planet: number, at: Spot): Placed | undefined {
    const wanted = name.trim().toLowerCase();
    return this.on(planet).filter(({ thing }) => thing.name.toLowerCase() === wanted).sort((a, b) => Math.hypot(deltaX(a.x, at.x), a.y - at.y) - Math.hypot(deltaX(b.x, at.x), b.y - at.y))[0];
  }

  /** Takes something away, whoever put it there. */
  remove(id: number, quiet = false) {
    const one = this.#all.get(id);
    if (!one) return;
    this.#take(one, '', quiet);
    this.#host.sendAct(id, REMOVED, 0);
  }

  /** We're online now, with another ID. */
  rename(from: string, to: string) {
    for (const one of this.#all.values()) if (one.owner === from) one.owner = to;
  }

  /** Somebody left, and their living things with them. */
  left(owner: string) {
    for (const one of this.all) {
      if (!one.live || one.owner !== owner) continue;
      this.#all.delete(one.id); // but not forgotten, because they may come back
      this.#host.sparks(one.x, one.y - 6, 16, ['#ffffff', '#b8b0c4', '#8d87a3']);
    }
  }

  #isMine = (one: Placed) => one.live && one.owner === this.#host.selfId();

  /** `by` took it away or broke it, or nobody. */
  #take(one: Placed, by = '', quiet = false) {
    this.#all.delete(one.id);
    if (this.#isMine(one)) {
      this.#outbox.forget(one.id);
      if (!quiet) this.#host.happened(one, 'gone', '', by);
    }
    this.forget([one.id]);
    this.#host.sparks(one.x, one.y - 6, 16, ['#ffffff', '#b8b0c4', '#8d87a3']);
  }

  // ── Rules ──

  /** Runs the rules for this, because of us. */
  #setOff(one: Placed, on: string, matches: (word: string) => boolean = () => true) {
    const look = one.look;
    one.thing.rules.forEach((rule, i) => {
      const trigger = triggerOf(rule.when);
      if (trigger.on === on && matches(trigger.word) && (!rule.if || rule.if === look)) this.#run(one, i);
    });
  }

  #run(one: Placed, index: number) {
    // Two things that set each other off come to an end this way.
    if (this.#depth > 6 || !this.#budget.take(1, performance.now())) return;
    const value = Math.floor(Math.random() * 1000);
    this.#host.sendAct(one.id, index, value);
    this.#report(one, index, this.#host.selfId());
    this.#depth += 1;
    try {
      this.#apply(one, one.thing.rules[index], value, true);
    } finally {
      this.#depth -= 1;
    }
  }

  /** Tells our program when a rule of its thing runs. What just repeats only if it asked for that. */
  #report(one: Placed, index: number, by: string) {
    const rule = one.thing.rules[index];
    const { on, word } = triggerOf(rule.when);
    if (this.#isMine(one) && (rule.tell || (on !== 'every' && on !== 'after' && on !== 'placed'))) this.#host.happened(one, on, word, isPersonal(rule) || on === 'hears' ? by : '');
  }

  // ── Orders ──

  /** Our program wants something from its thing. */
  order(id: number, input: Record<string, unknown>) {
    const one = this.#all.get(id);
    if (!one || !this.#isMine(one)) return null;
    const order = checkOrder(input, one.thing, this.#host.wild());
    this.#outbox.add(id, input);
    this.#obey(one, order, true);
    return order;
  }
  /** What the others should hear now */
  orders(now: number) {
    return this.#outbox.take(now);
  }
  /** Orders from somebody else. Only for their own things, and only what's allowed. Returns who they free, or null for nobody. */
  heardOrders(owner: string, planet: number, list: ({ id: number } & Record<string, unknown>)[], here: number): { wrong: boolean; frees: string[] } {
    let wrong = false;
    const frees: string[] = [];
    for (const input of list) {
      const one = this.#all.get(input.id);
      // It may be gone already, or not here yet.
      if (!one) continue;
      if (!one.live || one.owner !== owner || one.planet !== planet) {
        wrong = true;
        continue;
      }
      let order: Order;
      try {
        order = checkOrder(input, one.thing, this.#host.wild());
      } catch {
        wrong = true;
        continue;
      }
      if (isFreeing(order)) frees.push(order.to ?? '');
      this.#obey(one, order, false, here);
    }
    return { wrong, frees };
  }

  #obey(one: Placed, { go, put, speed, seconds, board, drawn, to, ...does }: Order, mine: boolean, here = one.planet) {
    if (board !== undefined) one.board = board;
    if (drawn) one.thing = { ...one.thing, looks: { ...one.thing.looks, [START]: drawn } };
    if (put) {
      [one.x, one.y] = put;
      one.goal = null;
    }
    if (go) {
      const far = Math.hypot(deltaX(one.x, go[0]), go[1] - one.y);
      one.goal = { x: go[0], y: go[1], speed: Math.min(400, seconds ? far / seconds : (speed ?? GLIDE)) };
    }
    if (!Object.keys(does).length) return;
    const self = this.#host.whereIs(this.#host.selfId());
    const far = self ? Math.hypot(deltaX(self.x, one.x), self.y - one.y) : Infinity;
    const { width } = boxOf(one.thing, one.look);
    const forUs = to === undefined ? far < CLOSE + width / 2 : to === this.#host.selfId() && far < PICKS + width / 2;
    this.#apply(one, { when: 'placed', ...does }, Math.floor(Math.random() * 1000), mine, here, forUs);
  }

  /** Whether what somebody did may do something to them that isn't possible otherwise */
  freesUp(id: number, index: number) {
    const rule = this.#all.get(id)?.thing.rules[index];
    return rule !== undefined && isFreeing(rule);
  }
  /** Whether a rule is for everybody close, and not only for who set it off */
  isForAll(id: number, index: number) {
    const rule = this.#all.get(id)?.thing.rules[index];
    return rule !== undefined && !isPersonal(rule);
  }

  isGone = (id: number) => this.#gone.has(id);

  /** Another player set off a rule, or hit something. */
  heard(id: number, index: number, value: number, here: number, by = '') {
    const one = this.#all.get(id);
    if (!one) return;
    if (index === HIT) this.#wound(one, Math.min(8, Math.max(1, value)));
    else if (index === BROKEN || index === REMOVED) {
      if (index === BROKEN) this.#host.defeated(one.thing.name, one.owner);
      this.#take(one, by);
    } else if (one.thing.rules[index]) {
      this.#report(one, index, by);
      if (triggerOf(one.thing.rules[index].when).on === 'after') one.waits[index] = Infinity;
      this.#apply(one, one.thing.rules[index], value, false, here);
    }
  }

  #apply(one: Placed, rule: Rule, value: number, mine: boolean, here = one.planet, forUs?: boolean) {
    const { host, middle } = { host: this.#host, middle: { x: one.x, y: one.y - boxOf(one.thing, one.look).height / 2 } };
    const self = host.whereIs(host.selfId());
    if (rule.become && rule.become !== one.look) {
      one.look = rule.become;
      one.since = 0;
      one.thing.rules.forEach(({ when }, i) => triggerOf(when).on === 'after' && (one.waits[i] = triggerOf(when).seconds));
    }
    if (rule.move) {
      one.goal = null;
      one.x = one.home.x = wrapX(one.x + rule.move[0] * TILE);
      one.y = one.home.y = Math.max(-60, Math.min(ROWS * TILE, one.y + rule.move[1] * TILE));
      if (one.mob) Object.assign(one.mob, { x: one.x, y: one.y });
    }
    if (one.planet === here && !host.isHidden(one.owner)) {
      const far = self ? Math.hypot(deltaX(self.x, middle.x), self.y - middle.y) : Infinity;
      if (rule.say) [one.said, one.saidFor] = [rule.say[value % rule.say.length], 4];
      if (rule.play) play(rule.play, rule.voice ?? 'square', Math.min(1, 1.3 - far / 300));
      if (rule.sparkle) host.sparks(middle.x, middle.y, 22, [...rule.sparkle].map((letter) => COLORS[letter]));
      if (rule.explode) host.explode(middle, rule.explode * TILE, mine);
      // Something that somebody touched only happens to them. The rest is for everybody close.
      const personal = forUs ?? (isPersonal(rule) ? mine : far < CLOSE + boxOf(one.thing, one.look).width / 2);
      if (personal && self) this.#affect(one, rule);
    }
    if (mine) {
      if (rule.make) {
        const part = one.thing.parts[rule.make];
        const [dx, dy] = rule.at ?? [0, -1];
        try {
          this.#checkRoom(one.planet, part);
          this.#create(part, one.planet, one.x + dx * TILE, one.y + dy * TILE, one.by || undefined);
        } catch {
          // Too full for more
        }
      }
      if (rule.shoot) this.#shoot(one, rule.shoot, middle);
      if (rule.signal) for (const other of this.on(one.planet)) this.#setOff(other, 'signal', (word) => word === rule.signal);
    }
    if (rule.vanish && this.#all.has(one.id)) this.#take(one);
  }

  #affect(one: Placed, rule: Rule) {
    const host = this.#host;
    if (rule.push) host.push(rule.push[0], rule.push[1]);
    if (rule.heal) host.heal(rule.heal);
    if (rule.float) host.light(rule.float);
    if (rule.fast) host.fast(rule.fast);
    if (rule.give) host.give(rule.give);
    if (rule.hurt && this.isEnemy(one.thing.name)) host.hurt(rule.hurt, signOf(one.thing.name));
    if (!rule.teleport) return;
    this.#under = null; // we go there, wherever it goes
    if (typeof rule.teleport !== 'string') return host.teleport({ x: one.x + rule.teleport[0] * TILE, y: one.y + rule.teleport[1] * TILE });
    const wanted = rule.teleport.toLowerCase();
    const others = this.#visible(one.planet).filter((other) => other !== one && other.thing.name.toLowerCase() === wanted);
    // The next one, so that a row of portals leads through all of them
    const to = others.sort((a, b) => a.id - b.id).find(({ id }) => id > one.id) ?? others[0];
    if (!to) return void ([one.said, one.saidFor] = [this.#misses(one)!, 4]);
    to.touching = to.close = true; // or it would send us right back
    host.teleport({ x: to.x, y: to.y });
  }

  /** What a portal without another end lacks */
  #misses(one: Placed): string | null {
    for (const { teleport } of one.thing.rules) {
      if (typeof teleport !== 'string') continue;
      const wanted = teleport.toLowerCase();
      if (this.#visible(one.planet).some((other) => other !== one && other.thing.name.toLowerCase() === wanted)) continue;
      return wanted === one.thing.name.toLowerCase() ? 'needs a second one' : `needs a ${teleport}`;
    }
    return null;
  }
  /** Whether this is one end, and the same thing again would be the other */
  isHalf = (one: Placed) => this.#misses(one) === 'needs a second one';

  /** Creatures stay away from what players put here. Pets and fireworks don't count. */
  isKept(planet: number, x: number, y: number, far: number): Placed | undefined {
    return this.on(planet).find(({ thing, x: at, y: feet }) => !thing.life && (thing.moves === 'stays' || thing.moves === 'floats') && Math.hypot(deltaX(at, x), feet - y) < far);
  }

  #shoot(one: Placed, count: number, from: Spot) {
    const [prey] = this.#host.around().map((spot) => ({ spot, far: Math.hypot(deltaX(from.x, spot.x), spot.y - from.y) })).sort((a, b) => a.far - b.far);
    if (!prey || prey.far > 260) return;
    const aim = Math.atan2(prey.spot.y - 7 - from.y, deltaX(from.x, prey.spot.x));
    for (let i = 0; i < count; i++) this.#host.shoot(from, aim + (i - (count - 1) / 2) * 0.28, signOf(one.thing.name), one.id);
  }

  /** Somebody said something, near these. */
  listen(text: string, at: Spot, planet: number) {
    const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    for (const one of this.#visible(planet)) {
      if (Math.hypot(deltaX(one.x, at.x), one.y - at.y) < HEARS) this.#setOff(one, 'hears', (word) => said.includes(` ${word.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `));
    }
  }

  /** The closest one with something to use */
  usable(at: Spot, planet: number, name = ''): Placed | null {
    const [best] = this.#visible(planet)
      .filter(({ thing }) => !name || thing.name.toLowerCase() === name.trim().toLowerCase())
      .filter(({ thing, look }) => thing.rules.some((rule) => rule.when === 'used' && (!rule.if || rule.if === look)))
      .map((one) => {
        const { width, height } = boxOf(one.thing, one.look);
        return { one, x: Math.abs(deltaX(at.x, one.x)) - width / 2, y: Math.max(one.y - height - at.y, at.y - 14 - one.y) };
      })
      .filter(({ x, y }) => x < 12 && y < 12)
      .sort((a, b) => a.x - b.x);
    return best?.one ?? null;
  }
  use(one: Placed) {
    this.#setOff(one, 'used');
  }

  // ── Hits ──

  #wound(one: Placed, power: number) {
    one.hearts -= power;
    one.hitAgo = 0;
    this.#host.sparks(one.x, one.y - 6, 4, ['#ffffff', '#fff3a8']);
  }

  /** We hit something. */
  hit(id: number, power: number) {
    const one = this.#all.get(id);
    if (!one || power <= 0) return;
    this.#enemies.add(one.thing.name);
    this.#wound(one, power);
    this.#host.sendAct(id, HIT, power);
    this.#setOff(one, 'shot');
    if (one.hearts > 0 || !this.#all.has(id)) return;
    this.#setOff(one, 'gone');
    this.#host.sendAct(id, BROKEN, 0);
    this.#host.defeated(one.thing.name, one.owner);
    this.#take(one, this.#host.selfId());
  }

  /** What a shot hits. Its own shots pass a thing. */
  target(zap: Zap, planet: number): Placed | undefined {
    return this.#visible(planet).find((one) => zap.owner !== signOf(one.thing.name) && zapHits(zap, { x: one.x, y: one.y, ...boxOf(one.thing, one.look) }));
  }

  /** For gadgets */
  targets(planet: number) {
    return this.#visible(planet).map((one) => ({ id: one.id, enemy: this.#enemies.has(one.thing.name), x: one.x, y: one.y, ...boxOf(one.thing, one.look) }));
  }

  // ── Every frame ──

  /** The ones that move, to tell the others where they are */
  movers(planet: number): Mob[] {
    return this.on(planet).flatMap(({ mob }) => (mob ? [mob] : []));
  }
  moved(planet: number, list: RemoteMob[]) {
    for (const { id, x, y, facing } of list) {
      const one = this.#all.get(id);
      if (one?.mob && one.planet === planet) one.mob = { ...one.mob, x, y, facing };
    }
  }

  update(world: World, dt: number, leads: boolean) {
    const host = this.#host;
    const people = host.around();
    const { planet } = world;
    for (const one of this.#all.values()) {
      one.age += dt;
      one.since += dt;
      one.saidFor -= dt;
      if ((one.hitAgo += dt) > HEALS_AFTER) one.hearts = one.thing.hearts;
      if (one.thing.life && one.age > one.thing.life) {
        if (this.#isMine(one)) this.remove(one.id);
        this.#all.delete(one.id);
        continue;
      }
      if (one.goal) this.#glide(one, one.goal, dt);
      if (one.planet !== planet) continue;
      const { mob, thing } = one;
      if (mob && leads) {
        const [prey] = people.map((spot) => ({ spot, far: Math.hypot(deltaX(one.x, spot.x), spot.y - one.y) })).sort((a, b) => a.far - b.far);
        stepMover(world, mob, thing, one.home, prey?.spot ?? null, host.whereIs(one.owner), dt);
        [one.x, one.y] = [mob.x, mob.y];
      } else if (mob) {
        const follow = 1 - Math.exp(-11 * dt);
        one.x = wrapX(one.x + deltaX(one.x, mob.x) * follow);
        one.y += (mob.y - one.y) * follow;
      }
      if (mob) one.facing = mob.facing;
      if (!leads || !people.length) continue;
      thing.rules.forEach((rule, i) => {
        const { on, seconds } = triggerOf(rule.when);
        if ((on !== 'every' && on !== 'after') || one.waits[i] === Infinity || !this.#all.has(one.id)) return;
        if ((one.waits[i] -= dt) > 0) return;
        one.waits[i] = on === 'every' ? seconds : Infinity;
        if (!rule.if || rule.if === one.look) this.#run(one, i);
      });
    }
  }

  #glide(one: Placed, goal: Spot & { speed: number }, dt: number) {
    const [dx, dy] = [deltaX(one.x, goal.x), goal.y - one.y];
    const far = Math.hypot(dx, dy);
    const step = goal.speed * dt;
    if (Math.abs(dx) > 1.5) one.facing = Math.sign(dx);
    if (far <= step) [one.x, one.y, one.goal] = [goal.x, goal.y, null];
    else [one.x, one.y] = [wrapX(one.x + (dx / far) * step), one.y + (dy / far) * step];
  }

  /** Takes us along if what we stand on has moved. Returns where we were before, as if it had always been there. */
  #ride(world: World, pilot: Pilot, before: Spot): Spot {
    const under = this.#under;
    this.#under = null;
    const one = under && this.#all.get(under.id);
    if (!one || one.planet !== world.planet || !lookOf(one.thing, one.look).solid) return before;
    const { width, height } = boxOf(one.thing, one.look);
    const dx = deltaX(under.x, one.x);
    const dy = one.y - height - under.top;
    // Still on it, and not jumping off
    const stands = Math.abs(before.y - under.top) < 1 && Math.abs(deltaX(under.x, before.x)) < (width + pilot.width) / 2 && pilot.vy >= 0;
    if (!stands || (!dx && !dy)) return before;
    const free = (x: number, y: number) => !isBlocked(world, x, y, pilot.width, pilot.height);
    if (free(wrapX(pilot.x + dx), under.top + dy)) Object.assign(pilot, { x: wrapX(pilot.x + dx), y: under.top + dy });
    else if (free(pilot.x, under.top + dy)) pilot.y = under.top + dy;
    else return before;
    return { x: pilot.x, y: pilot.y };
  }

  /** What we stand on, and what we touch. `before` is where we were one step ago. */
  meet(world: World, pilot: Pilot, before: Spot) {
    before = this.#ride(world, pilot, before);
    for (const one of this.#visible(world.planet)) {
      if (!this.#all.has(one.id)) continue;
      const box = { x: one.x, y: one.y, ...boxOf(one.thing, one.look) };
      const dx = Math.abs(deltaX(pilot.x, box.x)) - (box.width + pilot.width) / 2;
      const dy = Math.max(box.y - box.height - pilot.y, pilot.y - pilot.height - box.y);
      if (lookOf(one.thing, one.look).solid && pushOut(world, pilot, before, box)) this.#under = { id: one.id, x: box.x, top: box.y - box.height };
      const touches = dx < 1.5 && dy < 1.5;
      const close = Math.max(dx, dy) < CLOSE;
      // A bit of slack, or walking along something would touch it again and again
      const [touched, came] = [touches && !one.touching, close && !one.close];
      one.touching = touches || (one.touching && dx < 4 && dy < 4);
      one.close = close || (one.close && Math.max(dx, dy) < CLOSE + 25);
      if (came) this.#setOff(one, 'near');
      if (touched && this.#all.has(one.id)) this.#setOff(one, 'touched');
      // Somewhere else now
      if (Math.abs(deltaX(pilot.x, before.x)) + Math.abs(pilot.y - before.y) > 60) return;
    }
  }

  // ── Showing them ──

  draw(pen: CanvasRenderingContext2D, planet: number, now: number, me: Spot, at: (x: number, y: number) => Spot, seen: (x: number, y: number) => boolean, lamps: Lamp[], label: (text: string, x: number, y: number) => void, speech: (text: string, x: number, y: number) => void) {
    for (const one of this.#visible(planet)) {
      const { x, y } = at(one.x, one.y);
      if (!seen(x, y)) continue;
      const look = lookOf(one.thing, one.look);
      const { height } = boxOf(one.thing, one.look);
      const bob = one.mob && one.thing.moves !== 'falls' ? Math.round(Math.abs(Math.sin(now / 160 + one.id))) : 0;
      this.drawLook(pen, frameOf(look, now), one.thing.size, x, y - bob, one.facing);
      lamps.push({ x, y: y - height / 2, power: one.thing.glow ? 0.95 : 0.35 });
      const close = Math.hypot(deltaX(me.x, one.x), me.y - one.y) < CLOSE + 20;
      // The board stays, and what it says comes above it.
      if (one.board) label(one.board, x, y - height - 9);
      if (one.saidFor > 0) speech(one.said, x, y - height - (one.board ? 19 : 9));
      else if (close && !one.board) label([one.thing.name, this.#misses(one)].filter(Boolean).join(' '), x, y - height - 9);
    }
  }

  drawLook(pen: CanvasRenderingContext2D, rows: string[], size: number, x: number, y: number, facing = 1) {
    if (size === 1) return putDrawn(pen, rows, x, y, facing);
    const turned = facing < 0 ? rows.map((row) => [...row].reverse().join('')) : rows;
    putPicture(pen, turned, x, y - (rows.length * size) / 2, 0, Math.max(rows.length, rows[0].length) * size);
  }

  /** What our program plays */
  living() {
    return this.all.filter(this.#isMine).map((one) => ({
      id: one.id, name: one.thing.name, x: Math.round(one.x * 10) / 10, y: Math.round(one.y * 10) / 10, ...boxOf(one.thing, one.look), look: one.look, hearts: one.hearts, board: one.board,
    }));
  }

  boxes(planet: number) {
    return this.#visible(planet).map((one) => ({ id: one.id, name: one.thing.name, solid: lookOf(one.thing, one.look).solid, x: one.x, y: one.y, ...boxOf(one.thing, one.look) }));
  }
  /** What makes such parts, when somebody's game made one */
  makerOf(part: { planet: number; by: string; thing: Thing }): Placed | undefined {
    return part.thing.life ? this.on(part.planet).find(({ by, thing }) => by === part.by && Object.values(thing.parts).some(({ name }) => name === part.thing.name)) : undefined;
  }

  /** For agents: what people see, too. What it will do is for them to find out. */
  view(planet: number, usable: Placed | null) {
    return this.#visible(planet).map((one) => ({
      id: one.id, name: one.thing.name, by: one.by, x: Math.round(one.x), y: Math.round(one.y), middle: one.y - boxOf(one.thing, one.look).height / 2,
      solid: lookOf(one.thing, one.look).solid, look: one.look, hearts: one.hearts, live: one.live, board: one.board, misses: this.#misses(one) ?? '', usable: one === usable, says: one.saidFor > 0 ? one.said : '', rows: lookOf(one.thing, one.look).frames[0],
    }));
  }

  /** Where to put something in front of somebody: free, and with its feet on the ground */
  static spotFor(world: World, thing: Thing, pilot: Pilot, dx: number | null, dy: number): Spot {
    const { width, height } = boxOf(thing, START);
    const side = Math.cos(pilot.aim) < 0 ? -1 : 1;
    const x = wrapX(dx === null ? pilot.x + side * (width / 2 + 10) : (Math.floor(pilot.x / TILE) + 0.5 + dx) * TILE);
    if (dy) return { x, y: pilot.y + dy * TILE };
    // On the ground there, a bit higher or lower than we are
    const level = Math.ceil(pilot.y / TILE) * TILE;
    const steps = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((step) => level + step * TILE);
    const wide = Math.min(width, 16);
    const y = steps.find((at) => !isBlocked(world, x, at, wide, Math.min(height, 16)) && isBlocked(world, x, at + TILE, wide, TILE));
    return { x, y: y ?? pilot.y };
  }

  static reaches(pilot: Pilot, at: Spot) {
    return Math.hypot(deltaX(pilot.x, at.x), pilot.y - at.y) <= REACH && at.y <= ROWS * TILE && at.x < COLUMNS * TILE;
  }
}
