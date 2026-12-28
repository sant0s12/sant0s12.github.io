/** Everything that happens after landing on a planet. main.ts runs space. */
import {
  OUTLINE, makeCanvas, paintSky, putArrow, putDrawn, putDrawnShip, putHeart, putRocket, putShip, putSlot, tintOf, type Tint,
} from './art';
import {
  THEMES, Terrain, paintHills, putChest, putCracks, putCrystal, putGem, putGlow, putHills, putLava, putLight, putMob,
  putPilot, putPlant, putRelic, putSatchel, putSign, type Lamp,
} from './ground-art';
import { LETTERS, SIGN_LENGTH, checkPicture, BUILD_SIZE, supply, type Gadget, type Sign } from './creations';
import type { Place } from './live.ts';
import { ThingWorld, signOf, type Placed } from './thing-world';
import { START, boxOf, checkThing, lookOf, frameOf, type Thing, type ThingMade } from './things';
import type { Connection } from './net';
import {
  AIR, BLAST_RADIUS, BOMB, COLUMNS, CUSTOM, FUEL, ROWS, GUARDIAN, HUNTER, LAVA, LENGTH, MOBS, ORE, PILOT_HP, PLAIN, PLANETS, SPIT, STRONG, TILE,
  applyEdit, blastBlocks, blockAt, breakBlock, build, canBuild, isSolid, spreadMobs, wrapColumn, buildWorld, canSee, crack, deltaX, findDen, inLava, isBlocked, makeMob, makePilot, makeZap,
  moveBody, stepMob, stepPilot, stepZap, wrapX, zapHits,
  type Body, type Mob, type RemoteEdit, type Pilot, type RemoteMob, type RemotePilot, type RemoteZap, type World, type Zap,
} from './planets';
import { MAX_HP, cleanText, type Ship } from './sim';

export type FootInput = {
  /** -1 to 1 */
  move: number;
  up: boolean;
  fire: boolean;
  /** Where the player points, if anywhere */
  aim: number | null;
  /** In pixels of the art, from the top left */
  mouse: { x: number; y: number } | null;
};

/** `open`: runs a program of its own, which may not move creatures. */
export type Other = { name: string; tint: Tint; ally: boolean; open: boolean; pilot: RemotePilot };

type Host = {
  selfId(): string;
  tint(): Tint;
  ship(): Ship;
  connection(): Connection | null;
  /** Everyone else who is on some planet right now */
  others(): Map<string, Other>;
  practising(): boolean;
  say(text: string): void;
  /** Explains something new, next to it. Agents only read what isn't in their guide. */
  tip(id: string, text: string, at: { x: number; y: number } | null, forAgents?: boolean): void;
  /** The player did it already. */
  learn(id: string): void;
  label(text: string, x: number, y: number, size: number, color: string): void;
  addRocket(): boolean;
  botDied(): void;
  died(by: string): void;
  /** We lost hearts, but live. */
  hurt(by: string, hearts: number): void;
  takeOff(planet: number): void;
  isHidden(id: string): boolean;
  /** We run a rule of a thing. */
  setOff(id: number, rule: number): void;
  /** The drawing of somebody's ship */
  shipRows(id: string): string[] | null;
  /** Somebody shot a thing to pieces. */
  defeated(name: string, owner: string): void;
  selfName(): string;
  sendOrders(planet: number, orders: Record<string, unknown>[]): void;
  happened(one: Placed, on: string, word: string, by: string): void;
  sendThing(made: ThingMade): void;
  give(gadget: Gadget): void;
  signed(signs: Sign[]): void;
  wild(): boolean;
  /** Whether we're busy making something */
  drawing(): boolean;
  /** Draws what flies around between the creatures and the light. */
  drawExtras(pen: CanvasRenderingContext2D, now: number): void;
  goal(): { name: string; x: number; y: number } | null;
  isAlly(id: string): boolean;
  /** We found the relic of this planet, so partners here get it too. */
  foundRelic(planet: number): void;
};

type Spark = { x: number; y: number; vx: number; vy: number; life: number; color: string; size: number; falls: boolean };
type Drop = Body & { kind: 'crystal' | 'heart' | 'rocket'; age: number };

/** Blocks to build with. They come back over time. */
const BLOCKS = 300;
const BLOCKS_PER_SECOND = 8;
const BUILD_REACH = 400;
/** How far creatures stay from things that stand here, and how close to one players are left alone */
const KEPT = 150;
const SHELTER = 110;
/** How far a thing throws, per step of `push` */
const PUSH = 46;
const SIGNS_KEPT = 60;
const cellOf = (x: number, y: number) => Math.floor(y / TILE) * COLUMNS + wrapColumn(Math.floor(x / TILE));
const spotOf = (cell: number) => ({ x: (cell % COLUMNS) * TILE + TILE / 2, y: (Math.floor(cell / COLUMNS) + 1) * TILE });

export type Upgrade = 'repair' | 'rocket' | 'blaster' | 'jet' | 'rapid';
export const SHOP: { id: Upgrade; name: string; about: string; cost: number; once: boolean }[] = [
  { id: 'repair', name: 'Repair ship', about: 'All hearts back', cost: 3, once: false },
  { id: 'rocket', name: 'Rocket', about: 'Also blows up rock', cost: 3, once: false },
  { id: 'jet', name: 'Bigger jetpack', about: 'Fly twice as long', cost: 10, once: true },
  { id: 'blaster', name: 'Drill blaster', about: 'Double damage, digs faster', cost: 15, once: true },
  { id: 'rapid', name: 'Rapid cannons', about: 'Your ship shoots faster', cost: 20, once: true },
];

/** Something outside the view, shown at its edge */
type Guide = [spot: { x: number; y: number }, tint: Tint, name: string];

const touch = () => matchMedia('(pointer: coarse)').matches;
const GOLD = tintOf(46, 90);
const GRAY = tintOf(225, 12);
const BOT = 'bot';
const MOB_INTERVAL = 125;
const GUARDIAN_BREAK = 150; // seconds until it returns
const SHIP_REACH = 32;
/** Pilots step out beside the ship, where they can be seen. */
const STEP_OUT = 19;
const GEM_COLORS = ['#ffffff', '#d6fff4'];

export class Surface {
  #host: Host;
  #worlds: (World | undefined)[] = [];
  #terrains: Terrain[] = [];
  #hills: HTMLCanvasElement[][] = [];
  #sky: { key: string; canvas: HTMLCanvasElement } | null = null;

  /** The planet we're on, or -1 */
  planet = -1;
  phase: 'down' | 'foot' | 'up' = 'down';
  pilot: Pilot = makePilot(0, 0);
  crystals = 0;
  upgrades = new Set<Upgrade>();
  relics = new Set<number>();
  shipX = 0;
  /** Faster than normal only in the wild arena */
  pace = 1;
  #progress = 0;
  #opened = new Set<string>();
  #drops: Drop[] = [];
  #zaps: Zap[] = [];
  #mobs: Mob[] = [];
  /** Where the player who runs the creatures says they are */
  #goals = new Map<number, RemoteMob>();
  #sparks: Spark[] = [];
  #satchel: { planet: number; x: number; y: number; amount: number } | null = null;
  #guardianBack = PLANETS.map(() => 0);
  /** A Guardian that was left alone keeps its wounds. */
  #guardianHp = PLANETS.map(() => MOBS[GUARDIAN].hp);
  #lastMobSend = 0;
  #nextMob = 2;
  #nextId = 1;
  #botIn = 0;
  #healIn = 0;
  #leads = false;
  #camera = { x: 0, y: 0 };
  #flash = 0;
  #supply = supply(BLOCKS, BLOCKS_PER_SECOND);
  /** Blocks waiting to be sent, so that a line of them is one message */
  #changed = new Set<number>();
  #signs: Sign[] = [];
  /** What players and their agents came up with */
  readonly things: ThingWorld;
  #light = 0;
  #fast = 0;
  /** A thing that is about to be put somewhere, in pixels of the art */
  ghost: { thing: Thing; x: number; y: number } | null = null;
  /** Who built what, to hide it if we want to */
  #builders = PLANETS.map(() => new Map<number, string>());

  constructor(host: Host) {
    this.#host = host;
    const alive = () => this.phase === 'foot' && this.pilot.respawn <= 0;
    this.things = new ThingWorld({
      selfId: host.selfId,
      selfName: host.selfName,
      wild: host.wild,
      isHidden: host.isHidden,
      whereIs: (id) => {
        if (id === host.selfId()) return this.active && alive() ? this.pilot : null;
        const pilot = this.#here().get(id)?.pilot;
        return pilot && !pilot.aboard && pilot.hp > 0 ? pilot : null;
      },
      around: () => [...(alive() ? [this.pilot] : []), ...[...this.#here().values()].flatMap(({ pilot }) => (pilot.aboard || pilot.hp <= 0 ? [] : [pilot]))],
      sendThing: host.sendThing,
      sendAct: (id, rule, value, to) => {
        host.setOff(id, rule);
        host.connection()?.sendAct(id, rule, value, to);
      },
      hurt: (hearts, by) => this.#hurt(hearts, by, 0),
      heal: (hearts) => void (this.pilot.hp = Math.min(PILOT_HP, this.pilot.hp + hearts)),
      push: (x, y) => {
        const { pilot } = this;
        if (x) pilot.vx = x * PUSH;
        if (y) pilot.vy = y * PUSH;
        pilot.grounded = false;
      },
      teleport: ({ x, y }) => {
        const { pilot } = this;
        this.#burst(pilot.x, pilot.y - 7, 14, ['#ffffff', '#ff8ad8', '#8f4fd8']);
        Object.assign(pilot, { x: wrapX(x), y: Math.min(ROWS * TILE - 2 * TILE, Math.max(0, y)), vx: 0, vy: 0 });
        this.#freeSelf();
        this.#burst(pilot.x, pilot.y - 7, 14, ['#ffffff', '#ff8ad8', '#8f4fd8']);
      },
      light: (seconds) => void (this.#light = seconds),
      fast: (seconds) => void (this.#fast = seconds),
      give: host.give,
      explode: ({ x, y }, radius, mine) => {
        this.#burst(x, y, 40, ['#fff3a8', '#ffb02e', '#e5482d', '#6d6780'], 130);
        if (mine) this.#break(blastBlocks(this.#world, x, y, radius));
      },
      shoot: ({ x, y }, angle, owner, id) => this.#fire(x, y, angle, SPIT, owner, id),
      sparks: (x, y, count, colors) => this.#burst(x, y, count, colors),
      defeated: host.defeated,
      happened: host.happened,
    });
  }

  get active() {
    return this.planet >= 0;
  }
  get golden() {
    return this.relics.size === PLANETS.length;
  }
  get #world() {
    return this.#worldOf(this.planet);
  }
  get #tank() {
    return FUEL[this.upgrades.has('jet') ? 1 : 0];
  }
  get #shipY() {
    return this.#world.ground[Math.floor(this.shipX / TILE)] * TILE;
  }
  get #shipHeight() {
    if (this.phase === 'foot') return 0;
    const t = this.phase === 'down' ? 1 - this.#progress : this.#progress;
    return t * t * 260;
  }
  /** Close enough to the ship to use it */
  get atShip() {
    const { pilot } = this;
    if (!this.active || this.phase !== 'foot' || pilot.respawn > 0) return false;
    return Math.abs(deltaX(pilot.x, this.shipX)) < SHIP_REACH && Math.abs(pilot.y - this.#shipY) < 30;
  }

  /** Forgets everything, for a new game. */
  reset() {
    this.planet = -1;
    this.#signs = [];
    this.things.reset();
    this.ghost = null;
    this.#supply = supply(BLOCKS, BLOCKS_PER_SECOND);
    this.#builders = PLANETS.map(() => new Map());
    this.#worlds = [];
    this.#terrains = [];
    this.crystals = 0;
    this.upgrades.clear();
    this.relics.clear();
    this.#opened.clear();
    this.#satchel = null;
    this.#guardianBack = PLANETS.map(() => 0);
    this.#guardianHp = PLANETS.map(() => MOBS[GUARDIAN].hp);
    this.#clear();
  }

  #clear() {
    this.#drops = [];
    this.#zaps = [];
    this.#mobs = [];
    this.#sparks = [];
    this.#goals.clear();
    this.#light = this.#fast = 0;
    this.ghost = null;
    this.#leads = false;
  }

  #worldOf(planet: number) {
    let world = this.#worlds[planet];
    if (!world) {
      world = this.#worlds[planet] = buildWorld(planet);
      this.#terrains[planet] = new Terrain(world, (index) => this.#isPlain(planet, index));
    }
    return world;
  }

  land(planet: number) {
    this.#clear();
    this.planet = planet;
    this.phase = 'down';
    this.#progress = 0;
    const world = this.#world;
    this.#hills[planet] ??= paintHills(planet);
    const taken = [...this.#here().values()].map(({ pilot }) => pilot.shipX);
    // Near the others, so nobody has to search for long, but not on top of them
    const pads = world.pads.map((column) => column * TILE + TILE / 2);
    const free = pads.filter((x) => taken.every((other) => Math.abs(deltaX(x, other)) > 60));
    const distance = (x: number) => Math.min(...taken.map((other) => Math.abs(deltaX(x, other))));
    const choices = free.length ? free : pads;
    this.shipX = taken.length
      ? choices.sort((a, b) => distance(a) - distance(b))[0]
      : choices[Math.floor(Math.random() * choices.length)];
    this.pilot = makePilot(this.shipX + STEP_OUT, this.#shipY);
    this.pilot.fuel = this.#tank;
    this.#camera = { x: this.shipX, y: this.#shipY - 200 };
    this.#botIn = 14;
    this.#nextMob = 3;
    this.#host.say(`Landing on ${PLANETS[planet].name}. ${PLANETS[planet].hint}`);
  }

  leave() {
    if (!this.atShip) return;
    this.phase = 'up';
    this.#progress = 0;
  }

  /** Returns whether the player could pay for it. */
  buy(id: Upgrade): boolean {
    const item = SHOP.find((one) => one.id === id)!;
    const ship = this.#host.ship();
    if (!this.atShip || this.crystals < item.cost || (item.once && this.upgrades.has(id))) return false;
    if (id === 'repair') {
      if (ship.hp >= MAX_HP) return false;
      ship.hp = MAX_HP;
    } else if (id === 'rocket') {
      if (!this.#host.addRocket()) return false;
    } else {
      this.upgrades.add(id);
    }
    this.crystals -= item.cost;
    this.#burst(this.shipX, this.#shipY - 20, 16, GEM_COLORS);
    return true;
  }

  /** What the others need to know about us */
  state(kills: number): RemotePilot {
    const { pilot } = this;
    const aboard = this.phase !== 'foot';
    return {
      planet: this.planet, x: pilot.x, y: pilot.y, vx: pilot.vx, vy: pilot.vy, aim: pilot.aim,
      hp: pilot.respawn > 0 ? 0 : pilot.hp, kills, jetting: pilot.jetting, grounded: pilot.grounded, aboard,
      golden: this.golden, safe: pilot.safe > 0.8, leads: this.#leads, shipX: this.shipX, shipHeight: this.#shipHeight,
    };
  }

  /** Everything an agent can see here */
  /** For agents on their way somewhere */
  get walking() {
    const { pilot, planet } = this;
    const things = this.things.boxes(planet);
    const [threat] = this.#mobs
      .map((mob) => ({ x: mob.x, y: mob.y - mob.height / 2 }))
      .filter((mob) => Math.hypot(deltaX(pilot.x, mob.x), mob.y - pilot.y) < 80 && canSee(this.#world, pilot.x, pilot.y - 7, mob.x, mob.y))
      .map((mob) => Math.atan2(mob.y - pilot.y + 7, deltaX(pilot.x, mob.x)));
    return {
      world: this.#world, pilot, tank: this.#tank, power: this.upgrades.has('blaster') ? 2 : 1, atShip: this.atShip,
      ship: { x: this.shipX, y: this.#shipY, width: 20, height: 14 }, solid: things.filter(({ solid }) => solid), things, threat: threat ?? null,
      guarded: this.#mobs.some(({ type }) => type === GUARDIAN),
    };
  }

  view() {
    const { pilot } = this;
    const world = this.#world;
    return {
      pilot, world,
      ship: { x: this.shipX, y: this.#shipY },
      relic: this.relics.has(this.planet) ? null : world.relic,
      chests: world.chests.filter((_, i) => !this.#opened.has(`${this.planet}:${i}`)),
      mobs: this.#mobs,
      shots: this.#zaps.filter((zap) => zap.owner !== this.#host.selfId() && !this.#host.isAlly(zap.owner)),
      drops: this.#drops,
      satchel: this.#satchel?.planet === this.planet ? this.#satchel : null,
      signs: this.#visibleSigns(),
      blocks: this.blocks,
      things: this.things.view(this.planet, this.usable),
    };
  }

  // ── What the others tell us ──

  /** A partner found the relic of this planet. */
  shareRelic(planet: number, name: string) {
    if (planet === this.planet && !this.relics.has(planet)) this.#takeRelic(`${name} found the ${PLANETS[planet].relic} for both of you!`);
  }

  /** Everything we know that changed, for somebody who just joined */
  changes(): { planet: number; edits: RemoteEdit[] }[] {
    return this.#worlds.flatMap((world, planet) =>
      world?.edits.size ? [{ planet, edits: [...world.edits].map(([index, edit]) => ({ index, ...edit })) }] : [],
    );
  }

  /** `by` is empty for what was there before. */
  edited(planet: number, edits: RemoteEdit[], by: string) {
    const world = this.#worldOf(planet);
    for (const { index, ...edit } of edits) {
      if (!applyEdit(world, index, edit)) continue;
      if (by) this.#builders[planet].set(index, by);
      this.#terrains[planet].changed(index);
      if (planet === this.planet && edits.length < 30 && edit.block === AIR) this.#crumble(index);
    }
    this.#freeSelf();
  }

  // ── Building ──

  /** Blocks we can place right now */
  get blocks() {
    return this.#host.wild() ? BLOCKS : this.#supply.left(performance.now());
  }

  /** Whether to show a block without the color its builder chose */
  #isPlain = (planet: number, index: number) => {
    const by = this.#builders[planet].get(index);
    return by !== undefined && this.#host.isHidden(by);
  };
  /** After somebody was hidden or shown again */
  repaint() {
    this.#terrains.forEach((terrain) => terrain.repaint());
  }

  /** Nobody gets walled in: somebody who stands in a new block is lifted on top. */
  #freeSelf() {
    if (!this.active || this.phase !== 'foot') return;
    const { pilot } = this;
    for (let i = 0; i < 20 && isBlocked(this.#world, pilot.x, pilot.y, pilot.width, pilot.height); i++) {
      if (i === 19) return;
      pilot.y = (Math.ceil(pilot.y / TILE) - 1) * TILE;
    }
  }

  #room(index: number) {
    const { x, y } = spotOf(index);
    const inside = (body: { x: number; y: number }) => Math.abs(deltaX(body.x, x)) < 8 && body.y > y - TILE && body.y - 14 < y;
    return canBuild(this.#world, index) && !inside(this.pilot) && ![...this.#here().values()].some(({ pilot }) => !pilot.aboard && inside(pilot));
  }

  #place(cells: [index: number, letter: string][]): number {
    const world = this.#world;
    const free = cells.filter(([index]) => this.#room(index));
    if (!free.length || (!this.#host.wild() && !this.#supply.take(free.length, performance.now()))) return 0;
    for (const [index, letter] of free) {
      build(world, index, LETTERS.indexOf(letter));
      this.#builders[this.planet].set(index, this.#host.selfId());
      this.#terrains[this.planet].changed(index);
      this.#changed.add(index);
    }
    return free.length;
  }

  #sendChanges() {
    if (!this.#changed.size) return;
    const { edits } = this.#world;
    this.#host.connection()?.sendEdits(this.planet, [...this.#changed].map((index) => ({ index, ...edits.get(index)! })));
    this.#changed.clear();
  }

  /**
   * Builds a drawing. Its lowest row stands on the height of our feet, `dy` blocks
   * lower. It starts `dx` blocks to the right, or ends that far to the left.
   */
  buildDrawing(input: unknown, dx: number, dy: number): { placed: number; skipped: number } {
    if (!this.#onFoot) throw new Error('You can only build on foot, on a planet.');
    const rows = checkPicture(input, BUILD_SIZE.width, BUILD_SIZE.height, BUILD_SIZE.least);
    if (!Number.isInteger(dx) || !Number.isInteger(dy)) throw new Error('"dx" and "dy" are whole numbers of blocks.');
    const column = Math.floor(this.pilot.x / TILE) + (dx < 0 ? dx - rows[0].length + 1 : dx);
    const row = Math.floor((this.pilot.y - 1) / TILE) + dy - rows.length + 1;
    const cells: [number, string][] = [];
    let wanted = 0;
    rows.forEach((line, i) =>
      [...line].forEach((letter, k) => {
        if (letter === '.') return;
        wanted += 1;
        const y = row + i;
        if (y < 1 || y >= 104) return;
        const index = y * COLUMNS + wrapColumn(column + k);
        const at = spotOf(index);
        if (Math.hypot(deltaX(this.pilot.x, at.x), this.pilot.y - at.y) <= BUILD_REACH) cells.push([index, letter]);
      }),
    );
    if (!cells.length) throw new Error('That is too far away.');
    const { blocks } = this;
    if (cells.length > blocks) throw new Error(`That needs ${cells.length} blocks, and you have ${blocks}. You get ${BLOCKS_PER_SECOND} per second, up to ${BLOCKS}.`);
    const placed = this.#place(cells);
    if (!placed) throw new Error('There is no room: rock, somebody, a landing place or a chest is in the way. Look at the map and change "dx" and "dy".');
    this.#sendChanges();
    return { placed, skipped: wanted - placed };
  }

  /** Builds where a finger or the mouse is, in pixels of the art. */
  buildAt(x: number, y: number, letter: string) {
    if (!this.#onFoot) return;
    const index = cellOf(wrapX(x + this.#left), y + this.#top);
    if (index >= 0 && index < COLUMNS * 104) this.#place([[index, letter]]);
  }

  trail(x: number, y: number, letter: string) {
    // One lower than the shot, so that people can walk on it
    if (this.#onFoot && y > 0) this.#place([[cellOf(x, y + TILE), letter]]);
  }

  get #onFoot() {
    return this.active && this.phase === 'foot' && this.pilot.respawn <= 0;
  }

  // ── Signs ──

  sign(text: string) {
    if (!this.#onFoot || !this.pilot.grounded) throw new Error('You need to stand on the ground of a planet.');
    const cell = cellOf(this.pilot.x, this.pilot.y - 1);
    const sign = { planet: this.planet, cell, text: cleanText(text, SIGN_LENGTH), by: this.#host.selfId() };
    if (!sign.text) throw new Error('A sign needs a text.');
    this.addSigns([sign]);
    this.#host.signed([sign]);
  }

  addSigns(signs: Sign[]) {
    for (const sign of signs) this.#signs = [...this.#signs.filter(({ planet, cell }) => planet !== sign.planet || cell !== sign.cell), sign].slice(-SIGNS_KEPT);
  }
  get signs(): Sign[] {
    return this.#signs;
  }

  /** The ones that still stand on something */
  #visibleSigns() {
    const { blocks } = this.#world;
    return this.#signs
      .filter(({ planet, cell }) => planet === this.planet && isSolid(blocks[cell + COLUMNS]) && !isSolid(blocks[cell]))
      .map((sign) => ({ ...sign, ...spotOf(sign.cell) }));
  }

  // ── Things ──

  /** Puts a thing on the planet, in front of us or `dx` and `dy` blocks from our feet. */
  putThing(input: unknown, dx: number | null = null, dy = 0) {
    if (!this.#onFoot) throw new Error('You can only put things on a planet, while you are on foot.');
    if (dx !== null && (!Number.isFinite(dx) || !Number.isFinite(dy))) throw new Error('"dx" and "dy" are blocks from your feet.');
    const thing = checkThing(input, this.#host.wild());
    const at = ThingWorld.spotFor(this.#world, thing, this.pilot, dx, dy);
    if (!ThingWorld.reaches(this.pilot, at)) throw new Error('That is too far away.');
    return this.things.place(thing, this.planet, at.x, at.y);
  }

  /** For a program: like `putThing`, or anywhere on the planet with `x` and `y` */
  bringThing(input: unknown, { dx = null, dy = 0, x, y }: Place) {
    if (this.phase !== 'foot') throw new Error('Living things need a planet, and you on it.');
    const thing = checkThing(input, this.#host.wild());
    if (x === undefined && y === undefined) {
      if (dx !== null && (!Number.isFinite(dx) || !Number.isFinite(dy))) throw new Error('"dx" and "dy" are blocks from your feet.');
      const at = ThingWorld.spotFor(this.#world, thing, this.pilot, dx, dy);
      return this.things.bring(thing, this.planet, at.x, at.y);
    }
    if (!Number.isFinite(x) || (y !== undefined && !Number.isFinite(y))) throw new Error('"x" and "y" are a place on the planet, like in your view.');
    return this.things.bring(thing, this.planet, x!, Math.max(-60, Math.min(ROWS * TILE, y ?? this.#world.ground[Math.floor(wrapX(x!) / TILE)] * TILE)));
  }

  /** Shows a thing before it's put somewhere, first next to us. */
  showGhost(thing: Thing, screen: number) {
    const { x, y } = ThingWorld.spotFor(this.#world, thing, this.pilot, null, 0);
    const { width, height } = boxOf(thing, START);
    this.ghost = { thing, x: Math.max(width / 2, Math.min(screen - width / 2, this.#sx(x))), y: Math.max(height, this.#sy(y) - 1) };
  }
  /** Puts it where the ghost is. Close to the ground, it stands on it. */
  putGhost() {
    if (!this.ghost) return null;
    if (!this.#onFoot) throw new Error('You can only put things on a planet, while you are on foot.');
    const { thing, x, y } = this.ghost;
    const at = this.#settle(x, y);
    if (!ThingWorld.reaches(this.pilot, at)) throw new Error('That is too far away.');
    return this.things.place(thing, this.planet, at.x, at.y);
  }
  #settle(x: number, y: number) {
    const [wx, wy] = [wrapX(x + this.#left), y + this.#top];
    const column = Math.floor(wx / TILE);
    const row = Math.floor(wy / TILE);
    // A bit above the finger, so it can be seen, and on the ground if that's near
    for (const down of [0, 1, 2, 3, -1, -2, -3]) {
      if (isSolid(blockAt(this.#world, column, row + down)) && !isSolid(blockAt(this.#world, column, row + down - 1))) return { x: wx, y: (row + down) * TILE };
    }
    return { x: wx, y: Math.round(wy) };
  }

  /** Something close that can be used */
  get usable() {
    if (!this.#onFoot) return null;
    const one = this.things.usable(this.pilot, this.planet);
    // At the ship, whichever is closer
    return one && this.atShip && Math.abs(deltaX(this.pilot.x, this.shipX)) < Math.abs(deltaX(this.pilot.x, one.x)) ? null : one;
  }
  /** With a name, only that one */
  useThing(name = '') {
    if (name && this.#onFoot) {
      const wanted = this.things.usable(this.pilot, this.planet, name);
      if (!wanted) return false;
      this.things.use(wanted);
      return true;
    }
    const one = this.usable;
    if (one) this.things.use(one);
    return one !== null;
  }
  /** We said something. */
  spoke(text: string) {
    if (this.#onFoot) this.things.listen(text, this.pilot, this.planet);
  }

  // ── For gadgets ──

  solid = (x: number, y: number) => this.active && isSolid(blockAt(this.#world, Math.floor(x / TILE), Math.floor(y / TILE)));
  toScreen = (x: number, y: number) => ({ x: this.#sx(x), y: this.#sy(y) });
  crackAt(x: number, y: number, power: number) {
    const index = cellOf(x, y);
    if (index >= 0 && index < COLUMNS * 104 && crack(this.#world, index, power)) this.#break([index]);
  }
  blastAt(x: number, y: number, radius: number) {
    this.#break(blastBlocks(this.#world, x, y, radius));
  }
  hurtBy(hearts: number, by: string, push: { x: number; y: number }) {
    const { pilot } = this;
    if (hearts > 0) this.#hurt(hearts, by, 0);
    if (pilot.respawn > 0) return;
    pilot.vx += push.x;
    pilot.vy += push.y - Math.abs(push.x) * 0.3;
  }
  hitThing(id: number, hearts: number) {
    this.things.hit(id, hearts);
  }
  hitMob(id: number, hearts: number, push: { x: number; y: number }) {
    const mob = this.#mobs.find((one) => one.id === id);
    if (!mob || !this.#leads) return;
    mob.hp -= hearts;
    if (mob.type === GUARDIAN) return;
    mob.vx += push.x;
    mob.vy += push.y;
  }
  sparks = (x: number, y: number, count: number, colors: string[]) => this.#burst(x, y, count, colors);

  /** How creatures sign their shots and bites */
  #mobName(id: number | undefined) {
    const thing = this.things.get(id ?? -1);
    if (thing) return signOf(thing.thing.name);
    const mob = this.#mobs.find((one) => one.id === id);
    return `mob:${mob ? mob.type : GUARDIAN}`;
  }

  zap(id: string, zap: RemoteZap) {
    if (zap.planet !== this.planet) return;
    this.#zaps.push(makeZap(zap.x, zap.y, zap.angle, zap.kind, zap.kind === SPIT ? this.#mobName(zap.mob) : id));
  }

  mobs(id: string, planet: number, mobs: RemoteMob[]) {
    if (planet !== this.planet || this.#leader() !== id) return;
    this.things.moved(planet, mobs.filter(({ type }) => type === CUSTOM));
    const wild = mobs.filter(({ type }) => type !== CUSTOM);
    this.#goals = new Map(wild.map((mob) => [mob.id, mob]));
    this.#mobs = wild.map((goal) => {
      const mob = this.#mobs.find((one) => one.id === goal.id) ?? makeMob(goal.id, goal.type, goal.x, goal.y);
      mob.hp = goal.hp;
      mob.facing = goal.facing;
      return mob;
    });
  }

  mobEnd(from: string, planet: number, id: number, type: number, x: number, y: number) {
    if (type === GUARDIAN) this.#guardianFell(planet, performance.now());
    if (planet !== this.planet || this.#leader() !== from) return;
    this.#mobs = this.#mobs.filter((mob) => mob.id !== id);
    this.#loot(type, x, y);
  }

  /** Another player on this planet died. */
  fell(pilot: RemotePilot) {
    if (pilot.planet === this.planet) this.#burst(pilot.x, pilot.y - 7, 22, ['#fff3a8', '#ffb02e', '#e5482d']);
  }

  // ── Every frame ──

  /** Everyone else on this planet */
  #here() {
    return new Map([...this.#host.others()].filter(([, { pilot }]) => pilot.planet === this.planet));
  }

  isLeader = (id: string) => this.active && this.#leader() === id;

  /** One player moves the creatures for everybody: whoever already does, or else the lowest ID. */
  #leader() {
    const here = [...this.#here()].filter(([, { pilot, open }]) => pilot.leads || (!pilot.aboard && !open));
    const ids = here.map(([id]) => id);
    const leading = here.filter(([, { pilot }]) => pilot.leads).map(([id]) => id);
    const self = this.phase === 'foot' ? [this.#host.selfId()] : [];
    if (this.#leads) leading.push(...self);
    return (leading.length ? leading : [...ids, ...self]).sort()[0];
  }

  update(dt: number, now: number, input: FootInput) {
    const { pilot } = this;
    const world = this.#world;
    this.#flash = Math.max(0, this.#flash - dt);
    if (this.phase === 'down') {
      this.#progress += dt / 1.6;
      this.#dust();
      if (this.#progress >= 1) {
        this.phase = 'foot';
        this.#burst(this.shipX, this.#shipY - 2, 18, ['#b8b0c4', '#8d87a3']);
      }
    } else if (this.phase === 'up') {
      this.#progress += dt / 1.2;
      this.#dust();
      if (this.#progress >= 1) {
        const from = this.planet;
        this.planet = -1;
        this.#clear();
        return this.#host.takeOff(from);
      }
    } else if (pilot.respawn > 0) {
      if (!this.#host.drawing()) pilot.respawn -= dt;
      if (pilot.respawn <= 0) {
        this.pilot = makePilot(this.shipX + STEP_OUT, this.#shipY);
        this.pilot.fuel = this.#tank;
      }
    } else {
      this.#light -= dt;
      this.#fast -= dt;
      const before = { x: pilot.x, y: pilot.y };
      if (this.#light > 0 && !pilot.grounded) pilot.vy -= PLANETS[this.planet].gravity * 0.75 * dt;
      stepPilot(world, pilot, input, dt * this.pace * (this.#fast > 0 ? 1.6 : 1), this.#tank);
      this.things.meet(world, pilot, before);
      if (inLava(world, pilot)) this.#hurt(1, 'lava', 0);
      this.#shoot(input);
      this.#touch(dt);
    }

    this.#moveMobs(dt, now);
    this.things.update(world, dt, this.#leads);
    const orders = this.things.orders(now).filter(({ id }) => this.things.get(id as number)?.planet === this.planet);
    if (orders.length) this.#host.sendOrders(this.planet, orders);
    this.#moveZaps(dt);
    this.#sendChanges();
    this.#moveDrops(dt);
    for (const spark of this.#sparks) {
      spark.x = wrapX(spark.x + spark.vx * dt);
      spark.y += spark.vy * dt;
      if (spark.falls) spark.vy += 260 * dt;
      spark.life -= dt;
    }
    this.#sparks = this.#sparks.filter((spark) => spark.life > 0);

    const [x, y] = this.phase === 'foot' ? [this.pilot.x, this.pilot.y - 12] : [this.shipX, this.#shipY - 24 - this.#shipHeight * 0.6];
    const follow = 1 - Math.exp(-9 * dt);
    this.#camera.x = wrapX(this.#camera.x + deltaX(this.#camera.x, x) * follow);
    this.#camera.y += (y - this.#camera.y) * follow;
  }

  /** Everyone to shoot at. Pilots seem closer than they are, so aiming prefers them to creatures. */
  #enemies() {
    const found = this.#mobs.map((mob) => ({ x: mob.x, y: mob.y - mob.height / 2, weight: mob.type === HUNTER ? 0.6 : 1 }));
    for (const one of this.things.targets(this.planet)) if (one.enemy) found.push({ x: one.x, y: one.y - one.height / 2, weight: 1 });
    for (const { pilot, ally } of this.#here().values()) {
      if (!ally && !pilot.aboard && pilot.hp > 0) found.push({ x: pilot.x, y: pilot.y - 7, weight: 0.6 });
    }
    return found;
  }

  #shoot({ aim, mouse, fire }: FootInput) {
    const { pilot } = this;
    const world = this.#world;
    const y = pilot.y - 7;
    if (mouse) {
      pilot.aim = Math.atan2(mouse.y - this.#sy(y), mouse.x - this.#sx(pilot.x));
    } else {
      // Helps to hit what the player roughly points at
      let best = aim === null ? 175 : 210;
      let target: number | null = null;
      for (const enemy of this.#enemies()) {
        const dx = deltaX(pilot.x, enemy.x);
        const angle = Math.atan2(enemy.y - y, dx);
        const distance = Math.hypot(dx, enemy.y - y) * enemy.weight;
        const off = aim === null ? 0 : Math.abs(Math.atan2(Math.sin(angle - aim), Math.cos(angle - aim)));
        if (distance >= best || off > 0.65 || !canSee(world, pilot.x, y, enemy.x, enemy.y)) continue;
        [best, target] = [distance, angle];
      }
      if (target !== null) pilot.aim = target;
      else if (aim !== null) pilot.aim = aim;
    }
    if (!fire || pilot.cooldown > 0) return;
    const strong = this.upgrades.has('blaster');
    pilot.cooldown = strong ? 0.17 : 0.21;
    this.#fire(pilot.x, y, pilot.aim, strong ? STRONG : PLAIN, this.#host.selfId());
  }

  #fire(x: number, y: number, angle: number, kind: number, owner: string, mob?: number) {
    this.#zaps.push(makeZap(x, y, angle, kind, owner));
    this.#host.connection()?.sendZap({ planet: this.planet, x, y, angle, kind, mob });
  }

  /** Rockets are bombs down here. Returns whether one was thrown. */
  bomb() {
    const { pilot } = this;
    if (this.phase !== 'foot' || pilot.respawn > 0) return false;
    this.#fire(pilot.x, pilot.y - 8, pilot.aim, BOMB, this.#host.selfId());
    return true;
  }

  /** Chests, relics, the ship, and whatever we dropped when we died */
  #touch(dt: number) {
    const { pilot } = this;
    const world = this.#world;
    const near = (spot: { x: number; y: number }, reach: number) =>
      Math.abs(deltaX(pilot.x, spot.x)) < reach && Math.abs(pilot.y - spot.y) < reach + 4;
    world.chests.forEach((chest, i) => {
      const key = `${this.planet}:${i}`;
      if (this.#opened.has(key) || !near(chest, 11)) return;
      this.#opened.add(key);
      this.#burst(chest.x, chest.y - 8, 14, ['#ffe15a', '#fff3a8']);
      this.#drop('crystal', chest.x, chest.y - 8, 4 + Math.floor(Math.random() * 4));
      if (Math.random() < 0.6) this.#drop('heart', chest.x, chest.y - 8);
      if (Math.random() < 0.45) this.#drop('rocket', chest.x, chest.y - 8);
    });
    const { relic } = world;
    if (!this.relics.has(this.planet) && near(relic, 13)) {
      if (this.#mobs.some((mob) => mob.type === GUARDIAN)) {
        this.#host.tip('locked', `The ${PLANETS[this.planet].relic} won't move while its Guardian lives.`, this.#spot(relic.x, relic.y - 12), true);
      } else {
        this.#takeRelic(`You found the ${PLANETS[this.planet].relic}!`);
        this.#host.foundRelic(this.planet);
      }
    }
    const satchel = this.#satchel;
    if (satchel?.planet === this.planet && near(satchel, 12)) {
      this.crystals += satchel.amount;
      this.#satchel = null;
      this.#host.say(`You got your ${satchel.amount} crystals back.`);
    }
    if (!this.atShip) return;
    this.#healIn -= dt;
    if (this.#healIn > 0 || pilot.hp >= PILOT_HP) return;
    this.#healIn = 1.2;
    pilot.hp += 1;
  }

  #takeRelic(text: string) {
    const { relic } = this.#world;
    this.relics.add(this.planet);
    this.crystals += 5;
    this.#flash = 0.5;
    this.#burst(relic.x, relic.y - 14, 50, ['#ffe15a', '#fff3a8', '#ffffff', ...THEMES[this.planet].ore]);
    this.#host.say(`${text} Relics: ${this.relics.size} of ${PLANETS.length}.`);
    if (this.golden) this.#host.say('All relics are yours. Your ship turns to gold, and everyone can see it.');
  }

  #hurt(amount: number, by: string, push: number) {
    const { pilot } = this;
    if (pilot.safe > 0 || pilot.respawn > 0 || this.phase !== 'foot') return;
    pilot.hp -= amount;
    pilot.safe = 0.75;
    this.#healIn = 4; // no healing in the middle of a fight
    pilot.vx += push;
    if (push || by === 'lava') pilot.vy = Math.min(pilot.vy, -110);
    this.#burst(pilot.x, pilot.y - 7, 8, ['#ffb3bd', '#e5304a']);
    if (pilot.hp > 0) return this.#host.hurt(by, pilot.hp);
    pilot.hp = 0;
    pilot.respawn = 2.5;
    this.#burst(pilot.x, pilot.y - 7, 26, ['#fff3a8', '#ffb02e', '#e5482d']);
    const lost = Math.ceil(this.crystals / 2);
    if (lost > 0) {
      this.crystals -= lost;
      // Not in lava, where nobody could get it back
      const safe = by === 'lava' ? { x: this.shipX, y: this.#shipY } : pilot;
      this.#satchel = { planet: this.planet, x: safe.x, y: safe.y, amount: lost };
    }
    this.#host.died(by);
  }

  // ── Creatures ──

  #moveMobs(dt: number, now: number) {
    const world = this.#world;
    const { pilot } = this;
    const connection = this.#host.connection();
    const lead = (this.#leads = this.#leader() === this.#host.selfId());
    const alive = this.phase === 'foot' && pilot.respawn <= 0;
    if (lead) {
      const prey = [...this.#here().values()].filter((o) => !o.pilot.aboard && o.pilot.hp > 0).map((o) => ({ x: o.pilot.x, y: o.pilot.y }));
      if (alive) prey.push({ x: pilot.x, y: pilot.y });
      const closest = (x: number, y: number) =>
        prey
          .map((p) => ({ p, d: Math.hypot(deltaX(x, p.x), p.y - y) }))
          .sort((a, b) => a.d - b.d)[0] as { p: { x: number; y: number }; d: number } | undefined;
      this.#spawn(world, prey, dt, now);
      for (const mob of this.#mobs) {
        const target = closest(mob.x, mob.y);
        // They leave alone what players built up, and whoever is there
        const wild = mob.type < GUARDIAN;
        const home = wild && this.things.isKept(this.planet, mob.x, mob.y, KEPT);
        const sheltered = wild && target && this.things.isKept(this.planet, target.p.x, target.p.y, SHELTER);
        const goal = home ? { x: wrapX(mob.x + (deltaX(home.x, mob.x) < 0 ? -200 : 200)), y: mob.y } : sheltered ? null : (target?.p ?? null);
        for (const angle of stepMob(world, mob, goal, dt)) {
          const y = mob.y - mob.height / 2;
          if (mob.type === HUNTER) this.#zaps.push(makeZap(mob.x, y, angle, PLAIN, BOT));
          else this.#fire(mob.x, y, angle, SPIT, this.#mobName(mob.id), mob.id);
        }
        if (target && target.d > 430 && mob.type !== HUNTER) mob.hp = Math.min(mob.hp, -1000);
      }
      spreadMobs(world, this.#mobs, dt);
      for (const mob of this.#mobs) {
        if (mob.hp > 0) continue;
        if (mob.hp <= -1000) continue;
        connection?.sendMobEnd(this.planet, mob.id, mob.type, mob.x, mob.y);
        if (mob.type === GUARDIAN) this.#guardianFell(this.planet, now);
        this.#loot(mob.type, mob.x, mob.y);
      }
      this.#mobs = this.#mobs.filter((mob) => mob.hp > 0);
      if (connection && now - this.#lastMobSend > MOB_INTERVAL && this.#here().size) {
        this.#lastMobSend = now;
        connection.sendMobs(this.planet, [...this.#mobs, ...this.things.movers(this.planet)]);
      }
    } else {
      for (const mob of this.#mobs) {
        const goal = this.#goals.get(mob.id);
        if (!goal) continue;
        const follow = 1 - Math.exp(-11 * dt);
        const dy = goal.y - mob.y;
        mob.vx = deltaX(mob.x, goal.x) * 8;
        mob.vy = dy * 8;
        mob.x = wrapX(mob.x + deltaX(mob.x, goal.x) * follow);
        mob.y += dy * follow;
        mob.grounded = Math.abs(dy) < 1 && isBlocked(world, mob.x, mob.y + 3, mob.width, 4);
      }
    }
    const guardian = this.#mobs.find((mob) => mob.type === GUARDIAN);
    if (guardian) this.#guardianHp[this.planet] = guardian.hp;
    if (!alive) return;
    for (const mob of this.#mobs) {
      const { damage } = MOBS[mob.type];
      const dx = deltaX(mob.x, pilot.x);
      const overlaps = pilot.y > mob.y - mob.height && pilot.y - pilot.height < mob.y;
      if (damage && overlaps && Math.abs(dx) < (mob.width + pilot.width) / 2 - 1) {
        this.#hurt(damage, this.#mobName(mob.id), (dx < 0 ? -1 : 1) * 130);
      }
    }
  }

  #spawn(world: World, prey: { x: number; y: number }[], dt: number, now: number) {
    const { relic } = world;
    const awake = prey.some((p) => Math.abs(deltaX(relic.x, p.x)) < 260 && Math.abs(relic.y - p.y) < 220);
    if (awake && now / 1000 >= this.#guardianBack[this.planet] && !this.#mobs.some((mob) => mob.type === GUARDIAN)) {
      const guardian = makeMob(this.#newId(), GUARDIAN, relic.x, relic.y - 40);
      guardian.hp = this.#guardianHp[this.planet];
      this.#mobs.push(guardian);
    }
    if (this.#host.practising() && prey.length && !this.#mobs.some((mob) => mob.type === HUNTER)) {
      this.#botIn -= dt;
      const den = this.#botIn <= 0 && findDen(world, prey[0], HUNTER);
      if (den) {
        this.#botIn = 16;
        this.#mobs.push(makeMob(this.#newId(), HUNTER, den.x, den.y));
      }
    }
    this.#nextMob -= dt;
    if (this.#nextMob > 0 || !prey.length) return;
    this.#nextMob = 2.5 + Math.random() * 3;
    const around = prey[Math.floor(Math.random() * prey.length)];
    const deep = around.y / TILE - world.ground[Math.floor(around.x / TILE)] > 12;
    // Around the ship it's quiet, so newcomers can look around and build.
    if (!deep && Math.abs(deltaX(around.x, this.shipX)) < 110) return;
    const near = this.#mobs.filter((mob) => mob.type < GUARDIAN && Math.abs(deltaX(mob.x, around.x)) < 300).length;
    if (near >= (deep ? 3 : 1) || this.#mobs.length > 6 || this.things.isKept(this.planet, around.x, around.y, SHELTER)) return;
    const types = PLANETS[this.planet].mobs;
    const type = types[Math.floor(Math.random() * types.length)];
    const den = findDen(world, around, type);
    if (den && Math.abs(deltaX(den.x, this.shipX)) > 170 && !this.things.isKept(this.planet, den.x, den.y, KEPT)) this.#mobs.push(makeMob(this.#newId(), type, den.x, den.y));
  }

  #guardianFell(planet: number, now: number) {
    this.#guardianBack[planet] = now / 1000 + GUARDIAN_BREAK;
    this.#guardianHp[planet] = MOBS[GUARDIAN].hp;
  }

  #newId() {
    // Random enough not to meet the ones of a player who leads later
    return ++this.#nextId * 1000 + Math.floor(Math.random() * 1000);
  }

  #loot(type: number, x: number, y: number) {
    const { slime, ore } = THEMES[this.planet];
    this.#burst(x, y - 6, type === GUARDIAN ? 70 : 16, type === GUARDIAN ? ['#fff', '#ffe15a', ...ore] : [slime.r, slime.p, slime.d]);
    this.#drop('crystal', x, y - 6, MOBS[type].loot);
    if (type === GUARDIAN) {
      this.#flash = 0.35;
      this.#drop('heart', x, y - 6, 3);
      this.#host.say(`The Guardian of ${PLANETS[this.planet].name} has fallen. Take the relic before it returns!`);
    } else if (Math.random() < 0.22) this.#drop('heart', x, y - 6);
    if (type === HUNTER) this.#host.botDied();
  }

  // ── Shots, blocks and loot ──

  #moveZaps(dt: number) {
    const world = this.#world;
    const self = this.#host.selfId();
    const { pilot } = this;
    const lead = this.#leads;
    const others = this.#here();
    for (const zap of this.#zaps) {
      const blocks = stepZap(world, zap, dt);
      const mine = zap.owner === self;
      const fromMob = zap.owner.startsWith('mob:') || zap.owner === BOT;
      let hit = blocks.length > 0;
      if (blocks.length && mine && zap.kind !== BOMB) {
        const power = zap.kind === STRONG ? 2 : 1;
        this.#break(blocks.filter((index) => crack(world, index, power)));
      }
      // Things only hurt whoever attacked them before.
      const fromThing = zap.owner.startsWith(`mob:${CUSTOM}:`);
      const friendly = !mine && (this.#host.isAlly(zap.owner) || (fromThing && !this.things.isEnemy(zap.owner.slice(6))));
      if (zap.life > 0 && !mine && !friendly && pilot.respawn <= 0 && this.phase === 'foot' && zapHits(zap, pilot)) {
        zap.life = 0;
        hit = true;
        if (zap.kind !== BOMB) this.#hurt(1, zap.owner, Math.sign(zap.vx) * 50);
      }
      if (zap.life > 0) {
        for (const [id, other] of others) {
          if (id === zap.owner || (mine && other.ally) || other.pilot.aboard || other.pilot.hp <= 0) continue;
          if (!zapHits(zap, { ...other.pilot, width: 7, height: 14 })) continue;
          zap.life = 0; // only for show, they count the damage
          hit = true;
        }
      }
      if (zap.life > 0 && !fromMob) {
        const mob = this.#mobs.find((one) => zapHits(zap, one));
        if (mob) {
          zap.life = 0;
          hit = true;
          if (lead && zap.kind !== BOMB) mob.hp -= zap.kind === STRONG ? 2 : 1;
          if (lead && mob.type !== GUARDIAN) mob.vx += Math.sign(zap.vx) * 45;
        }
      }
      const struck = zap.life > 0 && !fromMob && this.things.target(zap, this.planet);
      if (struck) {
        zap.life = 0;
        hit = true;
        if (mine && zap.kind !== BOMB) this.things.hit(struck.id, zap.kind === STRONG ? 2 : 1);
      }
      if (zap.kind === BOMB && zap.life <= 0) this.#explode(zap, mine, lead);
      else if (hit) this.#burst(zap.x, zap.y, 4, ['#fff3a8', '#ffffff']);
    }
    this.#zaps = this.#zaps.filter((zap) => zap.life > 0);
  }

  #explode(zap: Zap, mine: boolean, lead: boolean) {
    const { pilot } = this;
    this.#burst(zap.x, zap.y, 46, ['#fff3a8', '#ffb02e', '#e5482d', '#6d6780'], 150);
    if (mine) {
      this.#break(blastBlocks(this.#world, zap.x, zap.y, BLAST_RADIUS));
      for (const one of this.things.targets(this.planet)) {
        if (Math.hypot(deltaX(zap.x, one.x), one.y - one.height / 2 - zap.y) < 34 + one.width / 2) this.things.hit(one.id, 8);
      }
    }
    const dx = deltaX(zap.x, pilot.x);
    const dy = pilot.y - 7 - zap.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 34) {
      // Your own blast, or one of a partner, only throws you.
      if (!mine && !this.#host.isAlly(zap.owner)) this.#hurt(2, zap.owner, 0);
      pilot.vx += (dx / (distance || 1)) * 150;
      pilot.vy += (dy / (distance || 1)) * 190;
    }
    if (!lead) return;
    for (const mob of this.#mobs) {
      if (Math.hypot(deltaX(zap.x, mob.x), mob.y - mob.height / 2 - zap.y) < 34 + mob.width / 2) mob.hp -= 8;
    }
  }

  /** Breaks blocks ourselves and tells everyone. */
  #break(blocks: number[]) {
    const world = this.#world;
    for (const index of blocks) {
      const block = breakBlock(world, index);
      if (!block) continue;
      this.#changed.add(index);
      this.#terrains[this.planet].changed(index);
      this.#crumble(index);
      const [x, y] = [(index % (LENGTH / TILE)) * TILE + 4, Math.floor(index / (LENGTH / TILE)) * TILE + 6];
      if (block === ORE) this.#drop('crystal', x, y, 1);
    }
  }

  #crumble(index: number) {
    const columns = LENGTH / TILE;
    const { dirt, stone } = THEMES[this.planet];
    this.#burst((index % columns) * TILE + 4, Math.floor(index / columns) * TILE + 4, 5, [dirt[0], stone[0], stone[1]], 50);
  }

  #drop(kind: Drop['kind'], x: number, y: number, count = 1) {
    for (let i = 0; i < count && this.#drops.length < 150; i++) {
      this.#drops.push({
        kind, x, y, vx: Math.random() * 100 - 50, vy: -50 - Math.random() * 70, width: 4, height: 4, grounded: false, age: 0,
      });
    }
  }

  #moveDrops(dt: number) {
    const { pilot } = this;
    const world = this.#world;
    const { gravity } = PLANETS[this.planet];
    const alive = pilot.respawn <= 0 && this.phase === 'foot';
    for (const drop of this.#drops) {
      drop.age += dt;
      const dx = deltaX(drop.x, pilot.x);
      const dy = pilot.y - 7 - drop.y;
      const distance = Math.hypot(dx, dy);
      const wanted = drop.kind !== 'heart' || pilot.hp < PILOT_HP;
      if (alive && wanted && drop.age > 0.35 && distance < 46) {
        // Flies to the player, through walls if it has to
        drop.x = wrapX(drop.x + (dx / distance) * 190 * dt);
        drop.y += (dy / distance) * 190 * dt;
        if (distance > 9) continue;
        if (drop.kind === 'crystal') this.crystals += 1;
        else if (drop.kind === 'heart') pilot.hp = Math.min(PILOT_HP, pilot.hp + 1);
        else if (!this.#host.addRocket()) {
          drop.age = -3; // no room, try again later
          continue;
        }
        drop.age = Infinity;
        this.#burst(pilot.x, pilot.y - 8, 4, GEM_COLORS, 40);
        continue;
      }
      drop.vx *= Math.exp(-(drop.grounded ? 8 : 1) * dt);
      drop.vy = Math.min(200, drop.vy + gravity * dt);
      moveBody(world, drop, dt);
    }
    this.#drops = this.#drops.filter((drop) => drop.age < 60);
  }

  #burst(x: number, y: number, count: number, colors: readonly string[], speed = 100) {
    for (let i = 0; i < count && this.#sparks.length < 400; i++) {
      const angle = Math.random() * Math.PI * 2;
      const fast = Math.random() * speed;
      this.#sparks.push({
        x, y, vx: Math.cos(angle) * fast, vy: Math.sin(angle) * fast - speed * 0.3,
        life: 0.25 + Math.random() * 0.5, color: colors[Math.floor(Math.random() * colors.length)], size: Math.random() < 0.4 ? 2 : 1, falls: true,
      });
    }
  }

  /** Blown up by the engines while the ship is close to the ground */
  #dust() {
    if (this.#shipHeight > 50) return;
    for (let i = 0; i < 2; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      this.#sparks.push({
        x: this.shipX + side * 6, y: this.#shipY - 1, vx: side * (30 + Math.random() * 60), vy: -Math.random() * 25,
        life: 0.4 + Math.random() * 0.4, color: Math.random() < 0.5 ? '#b8b0c4' : '#8d87a3', size: 2, falls: false,
      });
    }
  }

  // ── Drawing ──

  #left = 0;
  #top = 0;
  #width = 0;
  #sx(x: number) {
    return Math.round(deltaX(this.#left + this.#width / 2, x) + this.#width / 2);
  }
  #sy(y: number) {
    return Math.round(y - this.#top);
  }

  #spot = (x: number, y: number) => ({ x: this.#sx(x), y: this.#sy(y) });

  /** What to explain here, most important first */
  #teach(width: number, height: number) {
    const { pilot, planet } = this;
    const world = this.#world;
    const { tip, learn } = this.#host;
    if (this.phase !== 'foot' || pilot.respawn > 0) return;
    const inView = ({ x, y }: { x: number; y: number }) => x > 8 && x < width - 8 && y > 44 && y < height - 8;
    const see = (id: string, text: string, x: number, y: number, forAgents = false) => {
      const at = this.#spot(x, y);
      if (inView(at)) tip(id, text, at, forAgents);
    };
    const own = this.#spot(pilot.x, pilot.y - 7);
    if (Math.abs(pilot.vx) > 60) learn('walk');
    if (pilot.jetting) learn('jet');
    if (pilot.cooldown > 0) learn('dig');
    for (const mob of this.#mobs) {
      if (mob.type === GUARDIAN) see('guardian', 'The Guardian. It has many hearts, but keeps its wounds.', mob.x, mob.y - 13);
      else if (mob.type !== HUNTER) see('creature', 'Creatures bite. Shoot them for crystals.', mob.x, mob.y - 6);
    }
    tip('walk', touch() ? 'Push sideways to walk' : '← → to walk', own);
    tip('jet', touch() ? 'Push up to jump, and hold to fly' : '↑ to jump, and hold to fly', own);
    tip('dig', touch() ? 'Hold Fire to shoot. It also digs where you push.' : 'Space or the mouse to shoot. It also digs, with ↓ straight down.', own);
    if (this.#satchel?.planet === planet) see('satchel', 'You dropped these crystals when you died. Get them back!', this.#satchel.x, this.#satchel.y - 4);
    if (this.atShip && this.crystals >= 3) tip('workshop', 'Spend your crystals in the workshop here', this.#spot(this.shipX, this.#shipY - 14));
    if (pilot.hp < PILOT_HP) see('heal', 'You heal at your ship', this.shipX, this.#shipY - 14);
    world.chests.forEach((chest, i) => {
      if (!this.#opened.has(`${planet}:${i}`)) see('chest', 'A chest! Walk to it.', chest.x, chest.y - 6);
    });
    const [column, row] = [Math.floor(pilot.x / TILE), Math.floor(pilot.y / TILE)];
    for (let i = 0; i < 13 * 9; i++) {
      const [x, y] = [column + (i % 13) - 6, row + Math.floor(i / 13) - 4];
      const block = blockAt(world, x, y);
      if (block === ORE) see('ore', 'Shoot this rock for crystals', x * TILE + 4, y * TILE + 4);
      if (block === LAVA) see('lava', "Lava. Don't touch it!", x * TILE + 4, y * TILE + 4);
    }
    if (this.atShip) tip('things', 'Tap Create to put things on this planet: a trampoline, a ghost, or whatever you like', own);
    if (!this.relics.has(planet)) tip('relic', 'The golden arrow leads to a relic, deep down. Find all four!', own);
  }

  draw(pen: CanvasRenderingContext2D, width: number, height: number, now: number) {
    const world = this.#world;
    const { planet, pilot } = this;
    this.#width = width;
    this.#left = Math.round(this.#camera.x - width / 2);
    this.#top = Math.min(Math.round(this.#camera.y - height / 2), 104 * TILE - height);
    const [left, top] = [this.#left, this.#top];

    const key = `${planet} ${width} ${height}`;
    if (this.#sky?.key !== key) this.#sky = { key, canvas: this.#paintSky(width, height) };
    pen.drawImage(this.#sky.canvas, 0, 0);
    putHills(pen, this.#hills[planet], width, height * 0.62 - (top + height / 2 - 26 * TILE) * 0.25, this.#camera.x);

    const lamps: Lamp[] = [];
    const guides: Guide[] = [];
    const visible = (x: number, y: number, margin = 60) => x > -margin && x < width + margin && y > -margin && y < height + margin;
    for (const { column, kind } of world.plants) {
      const [x, y] = [this.#sx(column * TILE + 4), this.#sy(world.ground[column] * TILE)];
      // Plants fall when the ground under them is gone.
      if (visible(x, y) && isSolid(blockAt(world, column, world.ground[column])) && blockAt(world, column, world.ground[column] - 1) === AIR) putPlant(pen, planet, kind, x, y + 1);
    }
    this.#terrains[planet].draw(pen, left, top, width, height);
    putLava(pen, world, left, top, width, height, now);
    putCracks(pen, world, left, top);
    for (const glow of world.glows) {
      const [x, y] = [this.#sx(glow.x), this.#sy(glow.y)];
      if (!visible(x, y, 90) || !isBlocked(world, glow.x, glow.y + 4, 2, 2)) continue;
      putGlow(pen, planet, glow.kind, x, y);
      lamps.push({ x, y: y - 5, power: 0.6 + Math.sin(now / 900 + glow.x) * 0.06 });
    }
    world.chests.forEach((chest, i) => {
      const [x, y] = [this.#sx(chest.x), this.#sy(chest.y)];
      if (!visible(x, y)) return;
      const open = this.#opened.has(`${planet}:${i}`);
      putChest(pen, x, y, open);
      if (!open) lamps.push({ x, y: y - 6, power: 0.42 });
    });

    const { relic } = world;
    const [rx, ry] = [this.#sx(relic.x), this.#sy(relic.y)];
    if (!this.relics.has(planet) && visible(rx, ry, 100)) {
      putRelic(pen, planet, rx, ry - 12 + Math.round(Math.sin(now / 400) * 2));
      lamps.push({ x: rx, y: ry - 12, power: 0.85 });
    }
    if (this.#satchel?.planet === planet) {
      const [x, y] = [this.#sx(this.#satchel.x), this.#sy(this.#satchel.y)];
      putSatchel(pen, x, y - 3 + Math.round(Math.sin(now / 300)));
      lamps.push({ x, y: y - 4, power: 0.6 });
    }

    const signs = this.#visibleSigns();
    for (const sign of signs) {
      const [x, y] = [this.#sx(sign.x), this.#sy(sign.y)];
      if (!visible(x, y)) continue;
      putSign(pen, x, y);
      lamps.push({ x, y: y - 6, power: 0.45 });
    }
    // Only the closest one is read, so they don't cover each other.
    const [read] = signs
      .map((sign) => ({ ...sign, distance: Math.hypot(deltaX(pilot.x, sign.x), pilot.y - sign.y) }))
      .filter(({ distance, by }) => distance < 44 && !this.#host.isHidden(by))
      .sort((a, b) => a.distance - b.distance);
    if (read) this.#speech(read.text, this.#sx(read.x), this.#sy(read.y) - 16, '#fff3a8');

    // Ships, ours last
    const others = this.#here();
    for (const [id, { pilot: other, tint, name }] of others) {
      this.#drawShip(pen, id, other.shipX, other.shipHeight, other.golden ? GOLD : tint, MAX_HP, lamps, other.aboard ? name : '');
    }
    this.#drawShip(pen, this.#host.selfId(), this.shipX, this.#shipHeight, this.golden ? GOLD : this.#host.tint(), this.#host.ship().hp, lamps, '');

    for (const drop of this.#drops) {
      const [x, y] = [this.#sx(drop.x), this.#sy(drop.y)];
      if (drop.kind === 'crystal') putCrystal(pen, planet, x, y - 3);
      else if (drop.kind === 'heart') putHeart(pen, x, y - 4, true);
      else putRocket(pen, x, y - 4, -Math.PI / 4, this.#host.tint());
    }
    this.things.draw(
      pen, planet, now, pilot, this.#spot, visible, lamps,
      (text, x, y) => this.#host.label(text, x, y, 17, '#ff8ad8'),
      (text, x, y) => this.#speech(text, x, y, '#ffffff'),
    );
    if (this.ghost) {
      const { thing, x, y } = this.ghost;
      const at = this.#settle(x, y);
      const spot = this.#spot(at.x, at.y);
      pen.globalAlpha = 0.6 + Math.sin(now / 150) * 0.2;
      this.things.drawLook(pen, frameOf(lookOf(thing, START), now), thing.size, spot.x, spot.y);
      pen.globalAlpha = 1;
      lamps.push({ ...spot, power: 1.2 });
    }
    for (const mob of this.#mobs) {
      const [x, y] = [this.#sx(mob.x), this.#sy(mob.y)];
      if (!visible(x, y)) continue;
      const aim = Math.atan2(pilot.y - 7 - (mob.y - mob.height / 2), deltaX(mob.x, pilot.x));
      putMob(pen, planet, mob, x, y, now, GRAY, aim);
      if (mob.type === GUARDIAN) lamps.push({ x, y: y - 13, power: 0.8 });
    }
    for (const { pilot: other, tint, name } of others.values()) {
      if (other.aboard || other.hp <= 0) continue;
      const [x, y] = [this.#sx(other.x), this.#sy(other.y)];
      if (!other.safe || Math.floor(now / 90) % 2) putPilot(pen, x, y, other, tint, now);
      lamps.push({ x, y: y - 7, power: 0.8 });
      if (visible(x, y, 10)) this.#host.label(name, x, y - 21, 19, tint.light);
      else guides.push([{ x: other.x, y: other.y - 7 }, tint, name]);
    }
    if (this.phase === 'foot' && pilot.respawn <= 0) {
      const [x, y] = [this.#sx(pilot.x), this.#sy(pilot.y)];
      if (pilot.safe <= 0 || Math.floor(now / 70) % 2) putPilot(pen, x, y, pilot, this.#host.tint(), now);
      lamps.push({ x, y: y - 7, power: 1.05 });
    }
    for (const zap of this.#zaps) this.#drawZap(pen, zap, lamps);
    this.#host.drawExtras(pen, now);
    for (const spark of this.#sparks) {
      pen.fillStyle = spark.color;
      pen.fillRect(this.#sx(spark.x), this.#sy(spark.y), spark.size, spark.size);
    }
    this.#drawWeather(pen, width, height, now);
    putLight(pen, world, left, top, width, height, lamps);
    this.#drawBars(pen);
    this.#drawGuides(pen, width, height, guides);
    this.#teach(width, height);
    if (this.#flash > 0) {
      pen.globalAlpha = Math.min(1, this.#flash * 1.6);
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, width, height);
      pen.globalAlpha = 1;
    }
    if (pilot.respawn > 0) this.#host.label('You died. Back at your ship in a moment', width / 2, height / 2, 24, '#ff8a8a');
  }

  /** What signs and creatures say, on up to three lines */
  #speech(text: string, x: number, y: number, color: string) {
    const lines = [''];
    for (const word of text.split(' ')) {
      if (`${lines.at(-1)} ${word}`.length > 28 && lines.at(-1)) lines.push(word);
      else lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
    }
    // From the bottom, because later ones make room upwards
    lines.reverse().forEach((line, i) => this.#host.label(line, x, y - i * 8, 18, color));
  }

  #paintSky(width: number, height: number) {
    const canvas = paintSky(width, height, THEMES[this.planet].sky);
    const ctx = canvas.getContext('2d')!;
    // Stars near the top, and the sun or a moon
    for (let i = 0; i < width / 5; i++) {
      const y = ((i * 7919) % 1000) / 1000;
      ctx.globalAlpha = 0.8 - y * 0.8;
      ctx.fillStyle = '#fff';
      ctx.fillRect((i * 104729) % width, Math.round(y * height * 0.55), 1, 1);
    }
    ctx.globalAlpha = 1;
    const sun = makeCanvas(41, 41);
    const color = ['#ffd27a', '#fff6cf', '#ffe3f4', '#f2fbff'][this.planet];
    for (const [radius, alpha] of [[20, 0.12], [16, 0.2], [12, 1]]) {
      sun.ctx.globalAlpha = alpha;
      sun.ctx.fillStyle = color;
      for (let y = -radius; y <= radius; y++) {
        const half = Math.round(Math.sqrt(radius * radius - y * y));
        sun.ctx.fillRect(20 - half, 20 + y, half * 2 + 1, 1);
      }
    }
    ctx.drawImage(sun.canvas, Math.round(width * 0.68), Math.round(height * 0.16));
    return canvas;
  }

  #drawShip(pen: CanvasRenderingContext2D, id: string, x: number, lift: number, tint: Tint, hp: number, lamps: Lamp[], name: string) {
    const ground = this.#world.ground[Math.floor(wrapX(x) / TILE)] * TILE;
    const [sx, sy] = [this.#sx(x), this.#sy(ground - lift)];
    if (sx < -40 || sx > this.#width + 40) return;
    if (lift > 0) {
      for (const side of [-4, 3]) {
        for (let i = 0; i < 9; i++) {
          pen.fillStyle = i < 3 ? '#fff3a8' : i < 6 ? '#ffb02e' : '#e5482d';
          const w = i < 6 ? 2 : 1;
          pen.fillRect(sx + side + Math.round(Math.random() - 0.5), sy - 4 + i * 2, w, 2);
        }
      }
    } else {
      // Landing gear
      pen.fillStyle = OUTLINE;
      for (const side of [-1, 1]) {
        pen.fillRect(sx + side * 6 - 1, sy - 5, 2, 4);
        pen.fillRect(sx + side * 6 - 2, sy - 1, 4, 1);
      }
    }
    const rows = this.#host.shipRows(id);
    if (rows) putDrawnShip(pen, rows, sx, sy - Math.round(rows[0].length / 2) - 2, -Math.PI / 2, hp, 1);
    else putShip(pen, sx, sy - 14, -Math.PI / 2, tint, hp, 1);
    lamps.push({ x: sx, y: sy - 14, power: 0.9 });
    if (name) this.#host.label(name, sx, sy - 32, 19, tint.light);
  }

  #drawZap(pen: CanvasRenderingContext2D, zap: Zap, lamps: Lamp[]) {
    const [x, y] = [this.#sx(zap.x), this.#sy(zap.y)];
    const angle = Math.atan2(zap.vy, zap.vx);
    lamps.push({ x, y, power: zap.kind === BOMB ? 0.8 : 0.55 });
    if (zap.kind === BOMB) return putRocket(pen, x, y, angle, this.#host.tint());
    const { r, p, d } = THEMES[this.planet].slime;
    const mine = zap.owner === this.#host.selfId();
    const colors = zap.kind === SPIT ? [p, r, d] : mine ? ['#fff', '#8be9ff', '#3b8fc0'] : ['#fff', '#ff9d7a', '#d8402f'];
    if (zap.kind === SPIT) {
      pen.fillStyle = d;
      pen.fillRect(x - 3, y - 2, 6, 4);
      pen.fillRect(x - 2, y - 3, 4, 6);
      pen.fillStyle = r;
      pen.fillRect(x - 2, y - 2, 4, 4);
      pen.fillStyle = p;
      pen.fillRect(x - 1, y - 2, 2, 2);
      return;
    }
    const size = zap.kind === STRONG ? 3 : 2;
    for (let i = 4; i >= 0; i--) {
      pen.fillStyle = colors[Math.ceil(i / 2)];
      pen.fillRect(Math.round(x - Math.cos(angle) * i * 1.4 - 1), Math.round(y - Math.sin(angle) * i * 1.4 - 1), size, size);
    }
  }

  #drawWeather(pen: CanvasRenderingContext2D, width: number, height: number, now: number) {
    const { color, fall, drift, count } = THEMES[this.planet].weather;
    const time = now / 1000;
    pen.fillStyle = color;
    for (let i = 0; i < count; i++) {
      const speed = 0.6 + ((i * 37) % 10) / 12;
      const wrapTo = (n: number, size: number) => ((n % size) + size) % size;
      const x = wrapTo(i * 97 + Math.sin(time * 0.7 + i) * drift - this.#left, width);
      const y = wrapTo(i * 61 + time * fall * speed - this.#top, height);
      // Only under the open sky
      const column = Math.floor(wrapX(this.#left + x) / TILE);
      if (this.#top + y > this.#world.ground[column] * TILE) continue;
      pen.fillRect(Math.round(x), Math.round(y), i % 4 ? 1 : 2, i % 4 ? 1 : 2);
    }
  }

  #drawBars(pen: CanvasRenderingContext2D) {
    const bar = (x: number, y: number, width: number, share: number, color: string) => {
      pen.fillStyle = OUTLINE;
      pen.fillRect(x - width / 2 - 1, y - 1, width + 2, 4);
      pen.fillStyle = color;
      pen.fillRect(x - width / 2, y, Math.round(width * Math.max(0, share)), 2);
    };
    for (const mob of this.#mobs) {
      const { hp } = MOBS[mob.type];
      if (mob.hp >= hp) continue;
      const wide = mob.type === GUARDIAN ? 34 : 12;
      bar(this.#sx(mob.x), this.#sy(mob.y - mob.height) - 7, wide, mob.hp / hp, '#e5304a');
    }
    const { pilot } = this;
    if (this.phase === 'foot' && pilot.respawn <= 0 && pilot.fuel < this.#tank * 0.98) {
      bar(this.#sx(pilot.x), this.#sy(pilot.y) + 4, 12, pilot.fuel / this.#tank, '#8be9ff');
    }
  }

  #pointer(pen: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, tint: Tint) {
    if (x > 4 && x < width - 4 && y > 4 && y < height - 4) return null;
    const [dx, dy] = [x - width / 2, y - height / 2];
    // Below the hearts and slots at the top
    const room = dy < 0 ? height / 2 - 42 : height / 2 - 9;
    const fit = Math.min((width / 2 - 9) / Math.abs(dx || 1), room / Math.abs(dy || 1));
    const at = { x: width / 2 + dx * fit, y: height / 2 + dy * fit };
    // Not behind the buttons on touch screens
    if (touch() && at.x > width - 88 && at.y > height - 125) at.x = width - 118;
    putArrow(pen, at.x, at.y, Math.atan2(dy, dx), tint);
    return at;
  }

  /** The way to the ship, the relic and other players, then crystals and relics */
  #drawGuides(pen: CanvasRenderingContext2D, width: number, height: number, guides: Guide[]) {
    const world = this.#world;
    const guide = ([spot, tint, name]: Guide) => {
      const at = this.#pointer(pen, this.#sx(spot.x), this.#sy(spot.y), width, height, tint);
      if (!at) return;
      const meters = Math.round(Math.hypot(deltaX(this.pilot.x, spot.x), spot.y - this.pilot.y) / TILE);
      const text = `${name} ${meters} m`;
      const half = Math.min(width / 2, text.length * 2.9); // about half as wide as the text
      const x = Math.min(width - half, Math.max(half, at.x));
      const y = at.y > height / 2 ? at.y - 9 : at.y + 14;
      this.#host.label(text, x, y, 17, tint.light);
    };
    if (this.phase === 'foot') {
      if (!this.relics.has(this.planet)) guides.unshift([{ x: world.relic.x, y: world.relic.y - 12 }, GOLD, 'Relic']);
      guides.unshift([{ x: this.shipX, y: this.#shipY - 14 }, this.#host.tint(), 'Ship']);
    }
    const goal = this.#host.goal();
    if (goal) guides.push([goal, GOLD, goal.name]);
    guides.forEach(guide);
    putGem(pen, 11, 32);
    this.#host.label(String(this.crystals), 22 + String(this.crystals).length, 35, 20, '#d6fff4');
    PLANETS.forEach((_, i) => {
      const x = width - 13 - (PLANETS.length - 1 - i) * 12;
      putSlot(pen, x - 5.5, 19, 11);
      if (this.relics.has(i)) putRelic(pen, i, x, 25);
    });
  }
}
