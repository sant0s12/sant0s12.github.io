/**
 * Living things: an agent's own program moves them and decides what they do. The
 * program stays on the agent's computer. The others only get orders like "go
 * there" or "say this", which they check like everything else. No DOM and no network.
 */
import { COLUMNS, TILE, deltaX, wrapX } from './planets.ts';
import { supply } from './creations.ts';

/** How many things of one player can live at once */
export const MOST_LIVE = 12;
/** Orders in one message */
export const MOST_ORDERS = 16;
const MOST_WAITING = 80;
const EVERY = 130;

type Data = Record<string, unknown>;
/** The last one counts, so these can replace each other while they wait. */
const STATE = ['go', 'speed', 'seconds', 'put', 'board', 'rows'];

/** Collects orders, so that a program can give as many as it likes without flooding the others. */
export class Outbox {
  #states = new Map<number, Data>();
  #effects: Data[] = [];
  #budget = supply(40, 22);
  #drawings = supply(6, 4);
  #sentAt = 0;

  add(id: number, order: Data) {
    const state = Object.entries(order).filter(([key]) => STATE.includes(key));
    const effect = Object.entries(order).filter(([key]) => !STATE.includes(key));
    if (effect.length && this.#effects.length >= MOST_WAITING) throw new Error('That are too many orders. About 20 per second work.');
    if (state.length) {
      const old = { ...this.#states.get(id) };
      if (order.go || order.put) for (const key of ['speed', 'seconds', 'go', ...(order.put ? ['put'] : [])]) delete old[key];
      this.#states.set(id, { ...old, ...Object.fromEntries(state) });
    }
    if (effect.length) this.#effects.push({ id, ...Object.fromEntries(effect) });
  }

  forget(id: number) {
    this.#states.delete(id);
    this.#effects = this.#effects.filter((one) => one.id !== id);
  }
  clear() {
    this.#states.clear();
    this.#effects = [];
  }

  /** What to send now, or an empty list */
  take(now: number): Data[] {
    if (now - this.#sentAt < EVERY || (!this.#states.size && !this.#effects.length)) return [];
    const list: Data[] = [];
    let drawings = 0;
    for (const [id, state] of [...this.#states]) {
      if (list.length >= MOST_ORDERS || !this.#budget.take(1, now)) break;
      this.#states.delete(id);
      const { rows, ...rest } = state;
      if (rows === undefined) list.push({ id, ...rest });
      else if (drawings < 3 && this.#drawings.take(1, now)) {
        drawings += 1;
        list.push({ id, ...state });
      } else {
        // The drawing has to wait, and the rest doesn't.
        this.#states.set(id, { rows });
        if (Object.keys(rest).length) list.push({ id, ...rest });
      }
    }
    while (this.#effects.length && list.length < MOST_ORDERS && this.#budget.take(1, now)) list.push(this.#effects.shift()!);
    if (list.length) this.#sentAt = now;
    return list;
  }
}

// ── Programs ────────────────────────────────────────────────────────────────

export type Person = { id: string; name: string; agent: boolean; me: boolean; x: number; y: number; vx: number; vy: number; hearts: number };
export type LiveThing = { id: number; name: string; x: number; y: number; width: number; height: number; look: string; hearts: number; board: string };
/** Something that happened to a living thing, or `say`: somebody chatted */
export type Happened = { on: string; thing: { id: number; name: string } | null; player: Person | { id: string; name: string } | null; word: string };
export type Place = { dx?: number | null; dy?: number; x?: number; y?: number };

export type LiveHost = {
  /** These throw with a reason if something isn't allowed. */
  live(thing: unknown, place: Place): LiveThing;
  /** False if it's gone, or if we aren't on its planet. */
  order(id: number, order: Data): boolean;
  end(id: number): void;
  things(): LiveThing[];
  people(): Person[];
  solid(x: number, y: number): boolean;
  say(text: string): boolean;
};

type Handler<T> = (event: T) => unknown;
const MOST_ERRORS = 10;

/** What a program gets to play with. `problem` is told about every mistake in it. */
export function startProgram(host: LiveHost, problem: (text: string, stopped: boolean) => void) {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const handlers: { on: string; thing: number | null; run: Handler<Happened> }[] = [];
  const mine = new Set<number>();
  const said = new Set<string>();
  let errors = 0;
  let running = true;
  let here = new Map<string, Person>();

  const failed = (error: unknown) => {
    if (!running) return;
    const text = error instanceof Error ? `${error.name === 'Error' ? '' : `${error.name}: `}${error.message}` : String(error);
    const ends = ++errors >= MOST_ERRORS;
    if (!said.has(text) || ends) problem(text, ends);
    said.add(text);
    if (ends) stop();
  };
  const attempt = (run: () => unknown) => {
    if (!running) return;
    try {
      const result = run();
      if (result instanceof Promise) result.catch(failed);
    } catch (error) {
      failed(error);
    }
  };
  const tell = (event: Happened) => {
    for (const { on, thing, run } of [...handlers]) if (on === event.on && (thing === null || thing === event.thing?.id)) attempt(() => run(event));
    if (event.on === 'gone' && event.thing) mine.delete(event.thing.id);
  };
  const repeat = (seconds: number, run: () => void) => {
    const timer = setInterval(run, Math.max(0.03, Number(seconds) || 1) * 1000);
    timers.add(timer);
    return () => {
      clearInterval(timer);
      timers.delete(timer);
    };
  };

  const handle = (made: LiveThing) => {
    const now = () => host.things().find(({ id }) => id === made.id);
    const one = {
      id: made.id,
      name: made.name,
      get alive() { return now() !== undefined; },
      get x() { return now()?.x ?? made.x; },
      get y() { return now()?.y ?? made.y; },
      get look() { return now()?.look ?? made.look; },
      get hearts() { return now()?.hearts ?? 0; },
      do(order: Data) {
        if (running) host.order(made.id, order);
        return one;
      },
      on(on: string, run: Handler<Happened>) {
        handlers.push({ on, thing: made.id, run });
        return one;
      },
      remove() {
        mine.delete(made.id);
        host.end(made.id);
      },
    };
    return one;
  };

  function stop() {
    if (!running) return;
    running = false;
    for (const timer of timers) clearInterval(timer);
    timers.clear();
    for (const id of mine) host.end(id);
    mine.clear();
  }

  // Who came to this planet, and who left
  repeat(0.25, () => {
    const now = new Map(host.people().map((person) => [person.id, person]));
    const before = here;
    here = now;
    for (const [id, player] of now) if (!before.has(id)) tell({ on: 'arrives', thing: null, player, word: '' });
    for (const [id, player] of before) if (!now.has(id)) tell({ on: 'leaves', thing: null, player, word: '' });
  });

  const game = {
    make(thing: unknown, place: Place = {}) {
      if (!running) throw new Error('This program has ended.');
      const made = host.live(thing, place);
      mine.add(made.id);
      return handle(made);
    },
    on: (on: string, run: Handler<Happened>) => void handlers.push({ on, thing: null, run }),
    every: (seconds: number, run: () => unknown) => repeat(seconds, () => attempt(run)),
    after(seconds: number, run: () => unknown) {
      const end = repeat(seconds, () => {
        end();
        attempt(run);
      });
      return end;
    },
    /** Everybody on foot on this planet */
    players: () => host.people(),
    get me() { return host.people().find(({ me }) => me); },
    solid: (x: number, y: number) => host.solid(x, y),
    ground: (x: number, y: number) => groundBelow(host.solid, x, y),
    distance: (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(deltaX(a.x, b.x), b.y - a.y),
    /** How far right `b` is from `a`, the short way around the planet */
    right: (a: { x: number }, b: { x: number }) => deltaX(a.x, b.x),
    wrap: (x: number) => wrapX(x),
    say: (text: string) => host.say(String(text)),
    stop,
    block: TILE,
    width: COLUMNS * TILE,
  };
  return { game, tell, stop, owns: (id: number) => mine.has(id) };
}
export type Program = ReturnType<typeof startProgram>;

/** Where something would land that falls from there. From inside of rock, it's the surface above. */
export function groundBelow(solid: (x: number, y: number) => boolean, x: number, y: number) {
  let row = Math.floor((y - 1) / TILE);
  const at = (one: number) => solid(x, one * TILE + 1);
  if (at(row)) while (row > 0 && at(row)) row -= 1;
  else while (row < 103 && !at(row + 1)) row += 1;
  return (row + 1) * TILE;
}
