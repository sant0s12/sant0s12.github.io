/** `window.starfolly`: lets agents play with the same controls as people. See agent-guide.md. */
import guide from './agent-guide.md?raw';
import thingsGuide from './things-guide.md?raw';

import liveGuide from './live-guide.md?raw';
import { startProgram, type Happened, type LiveHost, type Place, type Program } from './live';
import type { Ended } from './trip';

export type CoopState = 'none' | 'asked' | 'wants' | 'team';
export type CoopAnswer = 'ask' | 'accept' | 'decline' | 'end';
export type GameEvent = { from?: string; text: string };
/** `loud` events end a wait. `by` is who hit us, to merge hits in a row. */
type Queued = GameEvent & { loud: boolean; by?: string[] };

/** What an agent holds down. Angles in degrees. */
export type Held = {
  turn?: number;
  heading?: number | null;
  thrust?: number;
  fire?: boolean;
  move?: number;
  up?: boolean;
  aim?: number | null;
};

type Host = {
  join(name: string, online: boolean, wild: boolean): Promise<void>;
  leave(): void;
  playing(): boolean;
  look(): object;
  /** With a name, only that thing. Then it throws if it's not in reach. */
  act(name: string): boolean;
  /** Starts going somewhere. Throws if there is no such place. */
  travel(to: unknown): { next(now: number): Held | Ended };
  life: LiveHost;
  rocket(): boolean;
  buy(item: string): boolean;
  say(text: string): boolean;
  coop(name: string, answer: CoopAnswer): boolean;
  use(): boolean;
  /** These throw with a reason if something isn't allowed. */
  make: {
    ship(design: unknown): unknown;
    gadget(design: unknown): unknown;
    /** `dx` and `dy` are blocks from our feet, or null for right in front of us. */
    thing(thing: unknown, dx: number | null, dy: number): object;
    /** For another player, who decides whether to use it */
    give(name: string, gift: unknown): string;
    /** A present that somebody brought. Returns what it is. */
    take(name: string, dx: number | null, dy: number): string;
    /** What a thing does and how it's made */
    inspect(name: string): object;
    remove(name: string): void;
    build(rows: unknown, dx: number, dy: number): object;
    sign(text: string): void;
    announce(text: string): void;
    quest(quest: unknown): unknown;
    cheat(what: unknown): void;
  };
};

const MAX_EVENTS = 100;
const MAX_HAPPENED = 300;
const MOST_PROGRAMS = 5;
const DRIVE_INTERVAL = 50;

const number = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;
const radians = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? (value * Math.PI) / 180 : null;

/** Degrees from 0 to 359, the way agents see directions */
export const degrees = (angle: number) => ((Math.round((angle * 180) / Math.PI) % 360) + 360) % 360;

function inWords({ on, thing, player, word }: Happened) {
  const [who, what] = [player?.name ?? 'Somebody', thing!.name];
  if (on === 'gone') return player ? `${who} broke or removed ${what}` : `${what} is gone`;
  if (on === 'hears') return `${who} said ${JSON.stringify(word)} to ${what}`;
  if (on === 'near') return `${who} came close to ${what}`;
  if (on === 'signal') return `${what} got the signal ${JSON.stringify(word)}`;
  return ['touched', 'used', 'shot'].includes(on) ? `${who} ${on} ${what}` : `${what} noticed: ${on}`;
}

export function exposeToAgents(host: Host) {
  let held: Held = {};
  let driver: ((view: object) => Held) | null = null;
  let lastDrive = 0;
  let trip: { next(now: number): Held | Ended; done(how: Ended): void } | null = null;
  const stopTrip = (text = 'You did something else on the way.') => {
    const old = trip;
    trip = null;
    if (old) held = {};
    old?.done({ ok: false, text });
  };
  let holdUntil = 0; // code outside of the game steers, see `hold`
  let presses = 0; // a newer press ends an older one early
  let events: Queued[] = [];
  let acting = false; // what follows from the agent's own command is no news
  let wake: (() => void) | null = null;
  let active = false;
  const programs = new Map<string, Program>();
  /** For programs outside of the game */
  let happened: Happened[] = [];
  let wakeOutside: (() => void) | null = null;
  let askedAt = -Infinity;
  const stopPrograms = (name?: string) => {
    const wanted = [...programs].filter(([one]) => name === undefined || one === name);
    for (const [one, program] of wanted) {
      programs.delete(one);
      program.stop();
    }
    return wanted.map(([one]) => one);
  };

  const sleep = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  const add = (event: Queued) => {
    events.push(event);
    if (events.length > MAX_EVENTS) events.shift();
    if (event.loud) wake?.();
  };
  const own = (run: () => boolean) => {
    if (!host.playing()) return false;
    acting = true;
    try {
      return run();
    } finally {
      acting = false;
    }
  };
  /** Everything since the last time, oldest first */
  const news = () => events.splice(0).map(({ from, text }): GameEvent => (from === undefined ? { text } : { from, text }));
  const needGame = () => {
    if (!host.playing()) throw new Error("You're not in the game. Call starfolly.join(name) first.");
  };

  const making = <T>(run: () => T): T => {
    needGame();
    acting = true;
    try {
      return run();
    } finally {
      acting = false;
    }
  };

  const api = {
    help: () => `${guide}\n${thingsGuide}\n${liveGuide}`,
    async join(name: string, { practice = false, wild = false } = {}) {
      if (host.playing()) {
        host.leave();
        await sleep(1.5); // for the goodbye
      }
      held = {};
      driver = null;
      events = [];
      happened = [];
      active = true;
      await host.join(String(name ?? ''), !practice, wild);
      return host.look();
    },
    look: () => host.look(),
    async press(controls: Held, seconds?: number) {
      needGame();
      stopTrip();
      driver = null;
      held = { ...controls };
      const current = ++presses;
      if (seconds === undefined) return host.look();
      await sleep(number(seconds, 0, 30));
      if (current === presses) held = {};
      return host.look();
    },
    /** Like `press`, but returns at once, for code that keeps calling it. Lets go by itself if that code stops. */
    hold(controls: Held, seconds = 1) {
      needGame();
      stopTrip();
      driver = null;
      held = { ...controls };
      const time = number(seconds, 0, 30) * 1000;
      const current = ++presses;
      holdUntil = performance.now() + time;
      setTimeout(() => current === presses && (held = {}), time);
      return host.look();
    },
    drive(run: ((view: object) => Held) | null) {
      needGame();
      stopTrip();
      presses += 1;
      held = {};
      driver = run;
    },
    /** Goes to a planet, place, thing or player, or to `{ x, y }`, and says how it ended. Anything else you hold stops it. */
    async goto(to: unknown, seconds = 60): Promise<Ended> {
      needGame();
      if (!active) throw new Error('Only for agents. Join with starfolly.join(name).');
      const way = host.travel(to);
      stopTrip();
      driver = null;
      presses += 1;
      held = {};
      return new Promise((resolve) => {
        const mine = { next: (now: number) => way.next(now), done: resolve };
        trip = mine;
        setTimeout(() => trip === mine && stopTrip("You're still on the way. The same goto goes on."), number(seconds, 1, 110) * 1000);
      });
    },
    /** Runs a program that plays living things: `(game) => { … }`. See live-guide.md. */
    async run(code: (game: Program['game']) => unknown, name = 'program') {
      needGame();
      if (typeof code !== 'function') throw new Error('A program is a function: (game) => { … }');
      stopPrograms(name);
      if (programs.size >= MOST_PROGRAMS) throw new Error(`At most ${MOST_PROGRAMS} programs at once.`);
      const program = startProgram(host.life, (text, stopped) => {
        console.error(text);
        add({ text: `A mistake in ${name}: ${text}${stopped ? ' That was too often, so it was stopped.' : ''}`, loud: true });
        if (stopped) programs.delete(name);
      });
      programs.set(name, program);
      try {
        await code(program.game);
      } catch (error) {
        if (programs.get(name) === program) stopPrograms(name);
        throw error;
      }
    },
    /** Ends one, or all of them, and what they brought to life. */
    stopRun: (name?: string) => stopPrograms(name),
    programs: () => [...programs.keys()],
    /** The same for programs that run somewhere else */
    live: (thing: unknown, place: Place = {}) => making(() => host.life.live(thing, place)),
    order(which: unknown, order: Record<string, unknown>) {
      needGame();
      const one = host.life.things().find(({ id, name }) => id === which || name.toLowerCase() === String(which).toLowerCase());
      if (!one) throw new Error(`You have no living thing called ${JSON.stringify(which)}.`);
      if (!host.life.order(one.id, order)) throw new Error('You need to be on foot on its planet.');
    },
    scene: () => ({ players: host.life.people(), things: host.life.things() }),
    /** What is solid on this planet: rows of `#` and `.`, one per block */
    ground: () => Array.from({ length: 104 }, (_, row) => Array.from({ length: 192 }, (_, column) => (host.life.solid(column * 8 + 1, row * 8 + 1) ? '#' : '.')).join('')),
    async happened(seconds = 20) {
      askedAt = performance.now();
      if (!happened.length) {
        await Promise.race([sleep(number(seconds, 0, 60)), new Promise<void>((resolve) => (wakeOutside = resolve))]);
        wakeOutside = null;
      }
      return happened.splice(0);
    },
    act: (name = '') => own(() => host.act(String(name))),
    rocket: () => own(() => host.rocket()),
    buy: (item: string) => own(() => host.buy(String(item))),
    say: (text: string) => own(() => host.say(String(text))),
    coop: (name: string, answer: CoopAnswer = 'ask') => own(() => host.coop(String(name), answer)),
    use: () => own(() => host.use()),
    ship: (design: unknown) => making(() => host.make.ship(design)),
    gadget: (design: unknown) => making(() => host.make.gadget(design)),
    thing: (thing: unknown, { dx = null as number | null, dy = 0 } = {}) => making(() => host.make.thing(thing, dx, dy)),
    give: (name: string, gift: unknown) => making(() => host.make.give(String(name ?? ''), gift)),
    take: (name = '', { dx = null as number | null, dy = 0 } = {}) => making(() => host.make.take(String(name), dx, dy)),
    inspect: (name: string) => making(() => host.make.inspect(String(name ?? ''))),
    remove: (name: string) => making(() => host.make.remove(String(name ?? ''))),
    /** `dx` and `dy` are blocks from our feet. */
    build: (rows: unknown, { dx = 2, dy = 0 } = {}) => making(() => host.make.build(rows, dx, dy)),
    sign: (text: string) => making(() => host.make.sign(String(text ?? ''))),
    announce: (text: string) => making(() => host.make.announce(String(text ?? ''))),
    quest: (quest: unknown) => making(() => host.make.quest(quest)),
    cheat: (what: unknown) => making(() => host.make.cheat(what)),
    news,
    async wait(seconds = 20) {
      if (!events.some(({ loud }) => loud)) {
        await Promise.race([sleep(number(seconds, 0, 120)), new Promise<void>((resolve) => (wake = resolve))]);
        wake = null;
      }
      return { events: news(), view: host.look() };
    },
    leave: () => host.leave(),
  };
  Object.assign(globalThis, { starfolly: api });

  return {
    api,
    /** Something happened to a living thing, or somebody said something. */
    happened(event: Happened) {
      if (!active && !programs.size) return;
      const plays = [...programs.values()].find((program) => event.thing && program.owns(event.thing.id));
      if (plays) return plays.tell(event);
      for (const program of programs.values()) if (!event.thing) program.tell(event);
      happened = [...happened, event].slice(-MAX_HAPPENED);
      wakeOutside?.();
      // Whoever plays by hand hears it like everything else.
      if (event.thing && performance.now() - askedAt > 60_000) this.tell({ text: inWords(event) });
    },
    /** Whether this game was started by an agent */
    get active() {
      return active;
    },
    /** Chat and everything else that happens */
    tell(event: GameEvent) {
      if (active) add({ ...event, loud: !acting });
    },
    /** Merged, and no reason to interrupt an agent whose own code is already fighting */
    hit(by: string, hearts: number) {
      if (!active) return;
      const last = events.at(-1);
      const names = [...new Set([...(last?.by ?? []), by])];
      if (last?.by) events.pop();
      add({ text: `Hit by ${names.join(' and ')}. ${hearts} ${hearts === 1 ? 'heart' : 'hearts'} left.`, loud: !driver && performance.now() > holdUntil, by: names });
    },
    stop() {
      stopTrip('You left the game.');
      stopPrograms();
      active = false;
      held = {};
      driver = null;
      wake?.();
    },
    /** What the agent holds right now, checked and in radians */
    controls(now: number) {
      if (trip && now - lastDrive >= DRIVE_INTERVAL) {
        lastDrive = now;
        const current = trip;
        let next: Held | Ended;
        try {
          next = current.next(now);
        } catch (error) {
          console.error(error);
          next = { ok: false, text: String(error) };
        }
        // Landing and the like can end it on the way.
        if ('ok' in next) {
          trip = null;
          held = {};
          current.done(next);
        } else held = next;
      } else if (driver && now - lastDrive >= DRIVE_INTERVAL) {
        lastDrive = now;
        try {
          held = driver(host.look()) ?? {};
        } catch (error) {
          console.error(error);
          driver = null;
          held = {};
          this.tell({ text: `Your drive function failed and was stopped: ${error}` });
        }
      }
      return {
        turn: number(held.turn, -1, 1),
        thrust: number(held.thrust, 0, 1),
        heading: radians(held.heading),
        fire: held.fire === true,
        move: number(held.move, -1, 1),
        up: held.up === true,
        aim: radians(held.aim),
      };
    },
  };
}

export type Starfolly = ReturnType<typeof exposeToAgents>['api'];
