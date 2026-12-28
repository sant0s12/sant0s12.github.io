/** Everything players make up: ships, gadgets in flight, quests and big announcements. Planets are in surface.ts. */
import { OUTLINE, putPicture, putRing, type Tint } from './art';
import {
  COLORS, checkGadget, checkQuest, checkShip, supply,
  type Gadget, type Goal, type Made, type Quest, type ShipDesign,
} from './creations';
import { blastOf, fire, pieces, radiusOf, stepShot, type Air, type Shot } from './flight';

/** Things a gadget can hit. `id` is a player, or something the game moves. */
export type Target = { id: string; kind: 'self' | 'player' | 'bot' | 'mob' | 'thing'; ally: boolean; x: number; y: number; halfWidth: number; halfHeight: number };

/** Where we are: in space or on a planet */
export type Scene = {
  /** -1 for space */
  place: number;
  air: Air;
  me: { x: number; y: number; aim: number; alive: boolean };
  targets(): Target[];
  screen(x: number, y: number): { x: number; y: number };
  /** Pixels of the art per unit */
  scale: number;
};

type Host = {
  selfId(): string;
  now(): number;
  scene(): Scene;
  tint(id: string): Tint;
  nameOf(id: string): string;
  say(text: string): void;
  label(text: string, x: number, y: number, size: number, color: string): void;
  send(made: Made): void;
  sendUse(use: number[], target: string): void;
  /** We got hit. */
  hurt(hearts: number, by: string, push: { x: number; y: number }, from: { x: number; y: number }): void;
  /** The bot, a creature or a thing got hit. */
  damage(target: Target, hearts: number, push: { x: number; y: number }): void;
  crack(x: number, y: number, power: number): void;
  blast(x: number, y: number, radius: number): void;
  /** Leaves a colored block. */
  trail(x: number, y: number, color: string): void;
  sparks(x: number, y: number, count: number, colors: string[]): void;
  wild(): boolean;
};

type Maker = {
  ship: ShipDesign | null;
  gadget: Gadget | null;
  hidden: boolean;
  uses: ReturnType<typeof supply> | null;
  banners: ReturnType<typeof supply>;
};
type Running = { by: string; quest: Quest; since: number; done: number; others: Map<string, number>; finished: number };
type Flying = Shot & { hits: Map<string, number>; path: { x: number; y: number }[]; };

/** One use never takes more hearts from anybody, however many pieces there are. */
const MOST_HEARTS = 3;
const GOAL_REACH = { space: 70, planet: 18 };
const BANNER_TIME = 5;
const MAX_FLYING = 250;

export class Making {
  #host: Host;
  #makers = new Map<string, Maker>();
  #shots: Flying[] = [];
  #place = -1;
  #quests: Running[] = [];
  #banner: { by: string; text: string; until: number } | null = null;
  ship: ShipDesign | null = null;
  gadget: Gadget | null = null;
  #readyAt = 0;

  constructor(host: Host) {
    this.#host = host;
  }

  reset() {
    this.#makers.clear();
    this.#shots = [];
    this.#quests = [];
    this.#banner = null;
    this.#readyAt = 0;
  }

  #maker(id: string) {
    let maker = this.#makers.get(id);
    if (!maker) this.#makers.set(id, (maker = { ship: null, gadget: null, hidden: false, uses: null, banners: supply(2, 0.12) }));
    return maker;
  }

  // ── Ours ──

  setShip(input: unknown) {
    this.ship = input === null ? null : checkShip(input);
    if (this.ship) this.#host.send({ kind: 'ship', ship: this.ship });
    return this.ship;
  }

  setGadget(input: unknown) {
    this.gadget = input === null ? null : checkGadget(input, this.#host.wild());
    if (this.gadget) this.#host.send({ kind: 'gadget', gadget: this.gadget });
    return this.gadget;
  }

  /** What newcomers need to know from us */
  introduction(): Made[] {
    const own = this.#quests.find(({ by }) => by === this.#host.selfId());
    return [
      ...(this.ship ? [{ kind: 'ship' as const, ship: this.ship }] : []),
      ...(this.gadget ? [{ kind: 'gadget' as const, gadget: this.gadget }] : []),
      ...(own ? [{ kind: 'quest' as const, quest: own.quest }] : []),
    ];
  }

  /** 0 when it's ready, 1 right after using it */
  get reloading() {
    return this.gadget ? Math.max(0, Math.min(1, (this.#readyAt - this.#host.now()) / (this.gadget.reload * 1000))) : 0;
  }

  use(): boolean {
    const { gadget } = this;
    const scene = this.#host.scene();
    const { me } = scene;
    if (!gadget || !me.alive || this.reloading > 0) return false;
    this.#readyAt = this.#host.now() + gadget.reload * 1000;
    let target = '';
    let nearest = scene.place < 0 ? 900 : 260;
    for (const one of scene.targets()) {
      if (one.kind === 'self' || one.kind === 'thing' || one.ally) continue;
      const distance = Math.hypot(...scene.air.delta(me, one));
      if (distance < nearest) [nearest, target] = [distance, one.id];
    }
    const [x, y, aim] = [Math.round(me.x), Math.round(me.y), Math.round(me.aim * 100) / 100];
    this.#launch(gadget, x, y, aim, this.#host.selfId(), target, scene);
    this.#host.sendUse([scene.place, x, y, aim], target);
    return true;
  }

  #launch(gadget: Gadget, x: number, y: number, aim: number, owner: string, target: string, scene: Scene) {
    const hits = new Map<string, number>();
    for (const shot of fire(gadget, x, y, aim, owner, target, scene.air.zoom)) this.#shots.push({ ...shot, hits, path: [] });
    this.#shots = this.#shots.slice(-MAX_FLYING);
  }

  banner(text: string) {
    this.#host.send({ kind: 'banner', text });
    this.#banner = { by: this.#host.selfId(), text, until: this.#host.now() + BANNER_TIME * 1000 };
  }

  /** Starts a quest for everybody else, or ends ours. */
  quest(input: unknown, places: number): Quest | null {
    const quest = input === null ? null : checkQuest(input, places);
    this.#startQuest(this.#host.selfId(), quest);
    this.#host.send({ kind: 'quest', quest });
    return quest;
  }

  // ── The others' ──

  /** Returns false if it's too much. */
  heard(id: string, made: Made): boolean {
    const maker = this.#maker(id);
    const name = this.#host.nameOf(id);
    if (made.kind === 'ship') {
      if (!maker.hidden && maker.ship?.name !== made.ship.name) this.#host.say(`${name} flies ${made.ship.name}`);
      maker.ship = made.ship;
    } else if (made.kind === 'gadget') {
      if (!maker.hidden && maker.gadget?.name !== made.gadget.name) this.#host.say(`${name} has a gadget: ${made.gadget.name}`);
      if (maker.gadget?.reload !== made.gadget.reload) maker.uses = null;
      maker.gadget = made.gadget;
    } else if (made.kind === 'banner') {
      if (!maker.banners.take(1, this.#host.now())) return false;
      if (maker.hidden) return true;
      this.#banner = { by: id, text: made.text, until: this.#host.now() + BANNER_TIME * 1000 };
      this.#host.say(`${name} announces: ${made.text}`);
    } else if (made.kind === 'quest') this.#startQuest(id, made.quest);
    else if (made.kind === 'reached') this.#reached(id, made.of, made.goals);
    return true;
  }

  /** Whether somebody may use their gadget again */
  mayUse(id: string): boolean {
    const maker = this.#maker(id);
    if (!maker.gadget) return false;
    maker.uses ??= supply(2, 1.1 / maker.gadget.reload);
    return maker.uses.take(1, this.#host.now());
  }

  used(id: string, place: number, x: number, y: number, aim: number, target: string) {
    const scene = this.#host.scene();
    const { gadget } = this.#maker(id);
    if (gadget && place === scene.place) this.#launch(gadget, x, y, aim, id, target, scene);
  }

  left(id: string) {
    this.#makers.delete(id);
    this.#quests = this.#quests.filter(({ by }) => by !== id);
    for (const { others } of this.#quests) others.delete(id);
  }

  isHidden = (id: string) => this.#makers.get(id)?.hidden ?? false;
  hide(id: string, hidden: boolean) {
    this.#maker(id).hidden = hidden;
    if (hidden && this.#banner?.by === id) this.#banner = null;
  }

  shipOf(id: string): ShipDesign | null {
    if (id === this.#host.selfId()) return this.ship;
    const maker = this.#makers.get(id);
    return maker && !maker.hidden ? maker.ship : null;
  }
  gadgetOf = (id: string) => this.#makers.get(id)?.gadget ?? null;

  // ── Quests ──

  #startQuest(by: string, quest: Quest | null) {
    const { say, nameOf, selfId, now } = this.#host;
    const before = this.#quests.find((one) => one.by === by);
    this.#quests = this.#quests.filter((one) => one !== before);
    if (quest) this.#quests.push({ by, quest, since: now(), done: 0, others: new Map(), finished: 0 });
    if (by === selfId() || this.isHidden(by)) return;
    if (quest) say(`${nameOf(by)} started a quest: ${quest.title}. First: ${quest.goals[0].name}`);
    else if (before) say(`${before.quest.title} is over.`);
  }

  /** The newest one of somebody else, until we're through */
  get #current() {
    return this.#quests.findLast(({ by, quest, done }) => by !== this.#host.selfId() && !this.isHidden(by) && done < quest.goals.length);
  }

  #reached(id: string, of: string, goals: number) {
    const { nameOf, say, now } = this.#host;
    const running = this.#quests.find(({ by }) => by === of);
    if (!running || this.isHidden(of) || goals <= (running.others.get(id) ?? 0) || goals > running.quest.goals.length) return;
    running.others.set(id, goals);
    const { title, goals: all } = running.quest;
    if (goals < all.length) return say(`${nameOf(id)} is at ${goals} of ${all.length} in ${title}`);
    running.finished += 1;
    say(`${nameOf(id)} finished ${title} ${running.finished === 1 ? 'first, ' : ''}after ${Math.round((now() - running.since) / 1000)} seconds!`);
  }

  #advance(running: Running) {
    const { quest, by } = running;
    const { say, send, now } = this.#host;
    running.done += 1;
    send({ kind: 'reached', of: by, goals: running.done });
    const next = quest.goals[running.done];
    if (next) return say(`${quest.title}: ${running.done} of ${quest.goals.length} done. Next: ${next.name}`);
    running.finished += 1;
    say(`You finished ${quest.title} ${running.finished === 1 ? 'first, ' : ''}after ${Math.round((now() - running.since) / 1000)} seconds!`);
  }

  /** A thing is broken. */
  defeated(name: string, owner: string) {
    for (const running of this.#quests) {
      const goal = running.quest.goals[running.done];
      if (running.by === owner && running === this.#current && goal && 'defeat' in goal && goal.defeat.toLowerCase() === name.toLowerCase()) this.#advance(running);
    }
  }

  #goalHere(goal: Goal | undefined, scene: Scene) {
    return goal && 'x' in goal && goal.place === scene.place ? goal : null;
  }

  // ── Every frame ──

  update(dt: number) {
    const scene = this.#host.scene();
    const { air, place, me } = scene;
    if (place !== this.#place) {
      this.#place = place;
      this.#shots = [];
    }
    const running = this.#current;
    const goal = this.#goalHere(running?.quest.goals[running.done], scene);
    if (running && goal && me.alive && Math.hypot(...air.delta(me, goal)) < GOAL_REACH[place < 0 ? 'space' : 'planet']) this.#advance(running);

    if (!this.#shots.length) return;
    const targets = scene.targets();
    const self = this.#host.selfId();
    const born: Flying[] = [];
    for (const shot of this.#shots) {
      const mine = shot.owner === self;
      const { gadget } = shot;
      shot.path.push({ x: shot.x, y: shot.y });
      if (shot.path.length > 9) shot.path.shift();
      const solid = stepShot(shot, targets.find(({ id }) => id === shot.target) ?? null, dt, air);
      if (gadget.trail && mine && place >= 0) this.#host.trail(shot.x, shot.y, gadget.trail);
      const reach = radiusOf(shot, air.zoom);
      const own = targets.find(({ id }) => id === shot.owner);
      const hit = targets.find((one) => {
        if (one.id === shot.owner || one.id === shot.skip || one.ally || (own?.ally && one.kind === 'self')) return false;
        const [dx, dy] = air.delta(shot, one);
        return Math.abs(dx) < one.halfWidth + reach && Math.abs(dy) < one.halfHeight + reach;
      });
      if (solid && mine && (gadget.damage || gadget.blast)) this.#host.crack(solid.x, solid.y, gadget.damage + 1);
      if (hit) {
        shot.life = 0;
        this.#strike(shot, hit, shot.vx, shot.vy);
      }
      if (shot.life > 0) continue;
      this.#host.sparks(shot.x, shot.y, 5, ['#ffffff', '#fff3a8']);
      const blast = shot.piece ? 0 : blastOf(gadget, air.zoom);
      if (blast) {
        this.#host.sparks(shot.x, shot.y, 14 * gadget.blast, ['#fff3a8', '#ffb02e', '#e5482d']);
        if (mine && place >= 0) this.#host.blast(shot.x, shot.y, blast);
        for (const one of targets) {
          const [dx, dy] = air.delta(shot, one);
          if (one !== hit && one.id !== shot.owner && !one.ally && !(own?.ally && one.kind === 'self') && Math.hypot(dx, dy) < blast + one.halfHeight) this.#strike(shot, one, dx, dy);
        }
      }
      for (const piece of pieces(shot, air.zoom, hit?.id)) born.push({ ...piece, hits: shot.hits, path: [] });
    }
    this.#shots = [...this.#shots, ...born].filter(({ life }) => life > 0).slice(-MAX_FLYING);
  }

  #strike(shot: Flying, target: Target, dx: number, dy: number) {
    const { damage, push } = shot.gadget;
    const taken = shot.hits.get(target.id) ?? 0;
    const hearts = Math.min(damage, target.kind === 'self' ? MOST_HEARTS - taken : damage);
    shot.hits.set(target.id, taken + hearts);
    const length = Math.hypot(dx, dy) || 1;
    const force = (push * 55 * (shot.piece ? 0.4 : 1)) / length;
    const throws = { x: dx * force, y: dy * force };
    if (target.kind === 'self') this.#host.hurt(hearts, shot.owner, throws, shot);
    // Whoever hits a thing tells the others.
    else if (target.kind !== 'player' && (target.kind !== 'thing' || shot.owner === this.#host.selfId())) this.#host.damage(target, hearts, throws); // players count their own hearts
  }

  // ── Drawing ──

  /** Where the current goal is, for an arrow. Secret quests only have their clue. */
  get goal(): { name: string; x: number; y: number } | null {
    const running = this.#current;
    return running && !running.quest.secret ? this.#goalHere(running.quest.goals[running.done], this.#host.scene()) : null;
  }

  drawShots(pen: CanvasRenderingContext2D) {
    const { screen, scale, air } = this.#host.scene();
    for (const shot of this.#shots) {
      const { gadget } = shot;
      const at = screen(shot.x, shot.y);
      const size = Math.max(2, radiusOf(shot, air.zoom) * 2 * scale);
      const hidden = this.isHidden(shot.owner);
      const color = COLORS[gadget.trail] ?? '#fff3a8';
      shot.path.forEach((point, i) => {
        const spot = screen(point.x, point.y);
        pen.globalAlpha = (i / shot.path.length) * (gadget.trail ? 0.9 : 0.35);
        pen.fillStyle = color;
        pen.fillRect(spot.x - 1, spot.y - 1, 2, 2);
      });
      pen.globalAlpha = 1;
      if (hidden) {
        pen.fillStyle = OUTLINE;
        pen.fillRect(Math.round(at.x - size / 2), Math.round(at.y - size / 2), Math.ceil(size), Math.ceil(size));
        pen.fillStyle = color;
        pen.fillRect(Math.round(at.x - size / 2) + 1, Math.round(at.y - size / 2) + 1, Math.ceil(size) - 2, Math.ceil(size) - 2);
      } else putPicture(pen, gadget.rows, at.x, at.y, Math.atan2(shot.vy, shot.vx) + shot.life * 6, size);
    }
  }

  drawGoal(pen: CanvasRenderingContext2D, now: number) {
    const { goal } = this;
    if (!goal) return;
    const scene = this.#host.scene();
    const at = scene.screen(goal.x, goal.y);
    const radius = GOAL_REACH[scene.place < 0 ? 'space' : 'planet'] * scene.scale * (0.9 + Math.sin(now / 250) * 0.08);
    putRing(pen, at.x, at.y, radius, '#ffe15a');
    putRing(pen, at.x, at.y, radius * 0.6, '#ff8ad8');
    this.#host.label(goal.name, at.x, at.y - radius - 5, 19, '#ffe15a');
  }

  get announcing() {
    return this.#banner !== null && this.#host.now() < this.#banner.until;
  }

  /** Announcements and the current goal, below the buttons. `unit` is the size of a CSS pixel. */
  drawTexts(width: number, unit: number) {
    const { label, nameOf, selfId } = this.#host;
    const running = this.#current;
    if (running) {
      const { quest, done } = running;
      label(`${quest.title} ${done + 1}/${quest.goals.length}: ${quest.goals[done].name}`, width / 2, 138 * unit, 19, '#ffe15a');
    }
    if (!this.#banner || !this.announcing) return;
    const { by, text } = this.#banner;
    const wide = (width / unit) * 1.9;
    label(text, width / 2, 172 * unit, Math.max(16, Math.min(38, wide / text.length)), '#ffffff');
    // So that nobody takes it for the game itself
    label(`– ${by === selfId() ? 'you' : nameOf(by)}`, width / 2, 192 * unit, 17, '#cfd3ff');
  }

  /** For agents */
  view() {
    const scene = this.#host.scene();
    const running = this.#current;
    const goal = running?.quest.goals[running.done];
    const here = this.goal;
    return {
      quest: running && goal
        ? {
            title: running.quest.title, by: this.#host.nameOf(running.by), step: running.done + 1, of: running.quest.goals.length, goal: goal.name,
            ...('defeat' in goal ? { defeat: goal.defeat } : {}),
            ...(here ? { x: here.x, y: here.y } : {}),
            ...('x' in goal && !running.quest.secret ? { place: goal.place } : {}),
          }
        : null,
      incoming: this.#shots.filter(({ owner }) => owner !== this.#host.selfId()).slice(0, 12).map(({ x, y, vx, vy, gadget }) => ({ what: gadget.name, x, y, vx, vy })),
      scene,
    };
  }
}
