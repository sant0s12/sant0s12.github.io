/** `goto` for agents: from wherever they are to a place, thing or player, also on another planet. */
import type { Pilot, World } from './planets.ts';
import { Walker, steerShip, type Box } from './route.ts';
import type { Held } from './agent.ts';

/** `planet` is -1 for space. `at` is null while nobody knows where it is, and missing if the planet itself is the goal. */
export type Goal = { name: string; planet: number; reach: number; at?: () => Box | null };
export type TripView = {
  /** -1 in space */
  planet: number;
  /** Landing, taking off or dead */
  busy: boolean;
  alive: boolean;
  ship: { x: number; y: number; vx: number; vy: number; angle: number };
  foot: { world: World; pilot: Pilot; tank: number; power: number; ship: Box; atShip: boolean; solid: Box[]; things: Box[]; threat: number | null } | null;
};
type Host = {
  see(): TripView;
  /** The way through space, around its edges */
  toward(x: number, y: number): { dx: number; dy: number };
  planet(index: number): { name: string; x: number; y: number; radius: number };
  land(): boolean;
  takeOff(): boolean;
};
export type Ended = { ok: boolean; text: string };

const degrees = (angle: number) => (angle * 180) / Math.PI;

export class Trip {
  #goal: Goal;
  #host: Host;
  #walker = new Walker();
  #planet: number;
  constructor(goal: Goal, host: Host) {
    this.#goal = goal;
    this.#host = host;
    this.#planet = host.see().planet;
  }

  /** What to hold now, or how it ended */
  next(now: number): Held | Ended {
    const { name, planet, reach, at } = this.#goal;
    const host = this.#host;
    const { planet: here, busy, alive, ship, foot } = host.see();
    if (!alive) return { ok: false, text: 'You died on the way.' };
    if (busy) return {};
    if (here !== this.#planet) {
      this.#planet = here;
      this.#walker = new Walker();
    }
    const there = here === planet;
    if (there && !at) return { ok: true, text: here < 0 ? "You're in space." : `You're on ${name}.` };
    const goal = there ? at!() : null;
    if (there && !goal) return { ok: false, text: `${name} is gone.` };

    if (foot) {
      // To another place, the ship comes first.
      if (!there && foot.atShip) return host.takeOff() ? {} : { ok: false, text: "Your ship can't take off now." };
      const box = goal ?? foot.ship;
      const { world, tank, power, pilot, solid, things, threat } = foot;
      const next = this.#walker.next({ world, things: solid.filter((one) => one.x !== box.x || one.y !== box.y), tank, power }, pilot, box, goal ? reach : 14, now, things);
      if (next === 'there') return goal ? { ok: true, text: `You're at ${name}.` } : {};
      if (next === 'stuck') return { ok: false, text: `I found no way to ${goal ? name : 'your ship'} from here. Maybe closer, or from another side.` };
      const { move, up, fire, aim } = next;
      return threat !== null && !fire ? { move, up, fire: true, aim: degrees(threat) } : { move, up, fire, aim: aim === null ? null : degrees(aim) };
    }

    const wanted = planet < 0 ? null : host.planet(planet);
    const { dx, dy } = host.toward(wanted?.x ?? goal!.x, wanted?.y ?? goal!.y);
    const far = Math.hypot(dx, dy);
    if (wanted && far < wanted.radius && host.land()) return {};
    if (!wanted && far < reach) return { ok: true, text: `You're at ${name}.` };
    const { heading, thrust } = steerShip(ship, dx, dy, !wanted && reach < 30);
    return { heading: degrees(heading), thrust };
  }
}
