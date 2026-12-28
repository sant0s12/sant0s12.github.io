/** `window.starfolly`: lets agents play with the same controls as people. See agent-guide.md. */
import guide from './agent-guide.md?raw';
import thingsGuide from './things-guide.md?raw';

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
  act(): boolean;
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
    remove(name: string): void;
    build(rows: unknown, dx: number, dy: number): object;
    sign(text: string): void;
    announce(text: string): void;
    quest(quest: unknown): unknown;
    cheat(what: unknown): void;
  };
};

const MAX_EVENTS = 100;
const DRIVE_INTERVAL = 50;

const number = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 0;
const radians = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? (value * Math.PI) / 180 : null;

/** Degrees from 0 to 359, the way agents see directions */
export const degrees = (angle: number) => ((Math.round((angle * 180) / Math.PI) % 360) + 360) % 360;

export function exposeToAgents(host: Host) {
  let held: Held = {};
  let driver: ((view: object) => Held) | null = null;
  let lastDrive = 0;
  let holdUntil = 0; // code outside of the game steers, see `hold`
  let presses = 0; // a newer press ends an older one early
  let events: Queued[] = [];
  let acting = false; // what follows from the agent's own command is no news
  let wake: (() => void) | null = null;
  let active = false;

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
    help: () => `${guide}\n${thingsGuide}`,
    async join(name: string, { practice = false, wild = false } = {}) {
      if (host.playing()) {
        host.leave();
        await sleep(1.5); // for the goodbye
      }
      held = {};
      driver = null;
      events = [];
      active = true;
      await host.join(String(name ?? ''), !practice, wild);
      return host.look();
    },
    look: () => host.look(),
    async press(controls: Held, seconds?: number) {
      needGame();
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
      presses += 1;
      held = {};
      driver = run;
    },
    act: () => own(() => host.act()),
    rocket: () => own(() => host.rocket()),
    buy: (item: string) => own(() => host.buy(String(item))),
    say: (text: string) => own(() => host.say(String(text))),
    coop: (name: string, answer: CoopAnswer = 'ask') => own(() => host.coop(String(name), answer)),
    use: () => own(() => host.use()),
    ship: (design: unknown) => making(() => host.make.ship(design)),
    gadget: (design: unknown) => making(() => host.make.gadget(design)),
    thing: (thing: unknown, { dx = null as number | null, dy = 0 } = {}) => making(() => host.make.thing(thing, dx, dy)),
    give: (name: string, gift: unknown) => making(() => host.make.give(String(name ?? ''), gift)),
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
      active = false;
      held = {};
      driver = null;
      wake?.();
    },
    /** What the agent holds right now, checked and in radians */
    controls(now: number) {
      if (driver && now - lastDrive >= DRIVE_INTERVAL) {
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
