/** `window.dogfight`: lets agents play with the same controls as people. See agent-guide.md. */
import guide from './agent-guide.md?raw';

export type CoopState = 'none' | 'asked' | 'wants' | 'team';
export type CoopAnswer = 'ask' | 'accept' | 'decline' | 'end';
export type GameEvent = { from?: string; text: string };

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
  join(name: string, online: boolean): Promise<void>;
  leave(): void;
  playing(): boolean;
  look(): object;
  act(): boolean;
  rocket(): boolean;
  buy(item: string): boolean;
  say(text: string): boolean;
  coop(name: string, answer: CoopAnswer): boolean;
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
  let presses = 0; // a newer press ends an older one early
  let events: GameEvent[] = [];
  let wake: (() => void) | null = null;
  let active = false;

  const sleep = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
  const needGame = () => {
    if (!host.playing()) throw new Error("You're not in the game. Call dogfight.join(name) first.");
  };

  const api = {
    help: () => guide,
    async join(name: string, { practice = false } = {}) {
      if (host.playing()) host.leave();
      held = {};
      driver = null;
      events = [];
      active = true;
      await host.join(String(name ?? ''), !practice);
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
    drive(run: ((view: object) => Held) | null) {
      needGame();
      presses += 1;
      held = {};
      driver = run;
    },
    act: () => host.playing() && host.act(),
    rocket: () => host.playing() && host.rocket(),
    buy: (item: string) => host.playing() && host.buy(String(item)),
    say: (text: string) => host.playing() && host.say(String(text)),
    coop: (name: string, answer: CoopAnswer = 'ask') => host.playing() && host.coop(String(name), answer),
    async wait(seconds = 20) {
      if (!events.length) {
        await Promise.race([sleep(number(seconds, 0, 120)), new Promise<void>((resolve) => (wake = resolve))]);
        wake = null;
      }
      const happened = events;
      events = [];
      return { events: happened, view: host.look() };
    },
    leave: () => host.leave(),
  };
  Object.assign(window, { dogfight: api });

  return {
    /** Whether this game was started by an agent */
    get active() {
      return active;
    },
    /** Chat and everything else that happens */
    tell(event: GameEvent) {
      if (!active) return;
      events.push(event);
      if (events.length > MAX_EVENTS) events.shift();
      wake?.();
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
