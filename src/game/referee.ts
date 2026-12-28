/**
 * There is no server, so every game checks what the others send. What the rules
 * don't allow is ignored, and whoever sent it hears why. Allowances fill up over
 * time and are a bit more generous than the game itself, because messages can be
 * late or arrive all at once. No DOM and no network.
 */
import { supply } from './creations.ts';
import { BOMB, COLUMNS, PLANETS, SPIT, TILE, deltaX, type RemoteEdit, type RemotePilot, type RemoteZap } from './planets.ts';
import { SHIP_RADIUS, delta, type RemoteState } from './sim.ts';

/** How much of each thing at once, and how much comes back per second */
export const LIMITS = {
  shots: [8, 9],
  rockets: [4, 0.5],
  zaps: [12, 7],
  bombs: [4, 0.5],
  digging: [140, 45],
  building: [340, 12],
  signs: [4, 0.2],
  things: [20, 2],
  acts: [70, 30],
  orders: [70, 30],
  hearts: [6, 0.9],
} as const;

/** Distance to spare, and the most per second. Boosted ships fly 560, and pilots fall 320. */
const FLYING = [180, 640];
const WALKING = [90, 400];

/** A shot starts where the player is, give or take what the delay hides. */
const REACH = { ship: 260, pilot: 110, digging: 420 };
/** Hits in a row without a scratch, after which somebody seems invincible */
const TOO_MANY_HITS = 24;
/** Newcomers may tell what was dug and built before. */
const HISTORY_TIME = 60_000;
/** After a portal or trampoline, how long nobody wonders about moves and hearts */
const FREE_TIME = 2500;

type Kind = keyof typeof LIMITS;
type Player = {
  since: number;
  allowance: Record<Kind, ReturnType<typeof supply>>;
  ship: RemoteState | null;
  pilot: RemotePilot | null;
  unanswered: number;
  spare: number;
  movedAt: number;
  freeUntil: number;
};

const near = (planet: number, { x, y }: { x: number; y: number }, reach: number) =>
  Math.hypot(delta(PLANETS[planet].x, x), delta(PLANETS[planet].y, y)) < PLANETS[planet].radius + SHIP_RADIUS + reach;

const spotOf = (planet: number, index: number) => ({ planet, x: (index % COLUMNS) * TILE, y: Math.floor(index / COLUMNS) * TILE });

export class Referee {
  #players = new Map<string, Player>();

  #get(id: string, now: number): Player {
    let player = this.#players.get(id);
    if (!player) {
      const allowance = Object.fromEntries(Object.entries(LIMITS).map(([kind, [size, perSecond]]) => [kind, supply(size, perSecond)]));
      player = { since: now, allowance: allowance as Player['allowance'], ship: null, pilot: null, unanswered: 0, spare: 0, movedAt: now, freeUntil: 0 };
      this.#players.set(id, player);
    }
    return player;
  }

  forget(id: string) {
    this.#players.delete(id);
  }

  /** The longer nobody heard from a player, the further they may have come. */
  #moves(player: Player, distance: number, [most, perSecond]: number[], now: number) {
    if (now < player.freeUntil) {
      player.spare = most;
      player.movedAt = now;
      return true;
    }
    const time = (now - player.movedAt) / 1000;
    // Late messages come in bursts, so what's saved up only goes away slowly.
    const saved = Math.min(player.spare, most + Math.max(0, player.spare - most) * Math.max(0, 1 - time * 2));
    const spare = saved + time * perSecond;
    if (distance > spare) return false;
    player.spare = spare - distance;
    player.movedAt = now;
    return true;
  }

  /** `before` are the hearts in the same place: ships and pilots have their own. */
  #hearts(player: Player, before: number | undefined, hp: number, now: number): string | null {
    if (before === undefined || hp === before) return null;
    if (hp < before) {
      player.unanswered = 0;
      return null;
    }
    // After dying, everyone starts with all hearts.
    return before === 0 || now < player.freeUntil || player.allowance.hearts.take(hp - before, now) ? null : 'heals too fast';
  }

  /** Every check returns what is wrong, or null if it's fine. */
  ship(id: string, state: RemoteState, now: number): string | null {
    const player = this.#get(id, now);
    const { ship, pilot } = player;
    const wrong = this.#hearts(player, ship?.hp, state.hp, now);
    if (wrong) return wrong;
    if (ship && ship.hp > 0) {
      const distance = Math.hypot(delta(ship.x, state.x), delta(ship.y, state.y));
      if (!this.#moves(player, distance, FLYING, now)) return 'flies faster than any ship';
    } else {
      if (pilot && !near(pilot.planet, state, REACH.ship + (now - player.movedAt) * 0.6)) return 'takes off from where it is not';
      player.spare = FLYING[0];
      player.movedAt = now;
    }
    player.ship = state;
    player.pilot = null;
    return null;
  }

  pilot(id: string, state: RemotePilot, now: number): string | null {
    const player = this.#get(id, now);
    const { ship, pilot } = player;
    if (pilot && pilot.planet !== state.planet) return 'changes planets without flying there';
    if (ship && !near(state.planet, ship, REACH.ship + (now - player.movedAt) * 0.6)) return 'lands on a planet from far away';
    const wrong = this.#hearts(player, pilot?.hp, state.hp, now);
    if (wrong) return wrong;
    if (pilot && pilot.hp > 0 && !pilot.aboard) {
      const distance = Math.hypot(deltaX(pilot.x, state.x), state.y - pilot.y);
      if (!this.#moves(player, distance, WALKING, now)) return 'moves faster than any pilot';
    } else {
      player.spare = WALKING[0];
      player.movedAt = now;
    }
    player.pilot = state;
    player.ship = null;
    return null;
  }

  shot(id: string, from: { x: number; y: number }, now: number, rocket = false): string | null {
    const player = this.#get(id, now);
    const { ship, allowance } = player;
    if (!ship) return 'shoots before saying where it is';
    if (ship.hp === 0) return 'shoots while it is shot down';
    if (Math.hypot(delta(ship.x, from.x), delta(ship.y, from.y)) > REACH.ship) return 'shoots from where it is not';
    if (!allowance[rocket ? 'rockets' : 'shots'].take(1, now)) return rocket ? 'launches too many rockets' : 'shoots too fast';
    return this.#untouchable(player);
  }

  /** `leads`: this player moves the creatures, so their shots come from there too. */
  zap(id: string, zap: RemoteZap, leads: boolean, now: number): string | null {
    const player = this.#get(id, now);
    if (zap.kind === SPIT) return leads ? null : 'shoots for creatures it does not move';
    const wrong = this.#near(player, zap, REACH.pilot, 'shoots');
    if (wrong) return wrong;
    if (!player.allowance[zap.kind === BOMB ? 'bombs' : 'zaps'].take(1, now)) return zap.kind === BOMB ? 'throws too many bombs' : 'shoots too fast';
    return this.#untouchable(player);
  }

  #near({ pilot }: Player, at: { planet: number; x: number; y: number }, reach: number, does: string): string | null {
    if (!pilot || pilot.planet !== at.planet) return `${does} on a planet where it is not`;
    if (pilot.hp === 0 || pilot.aboard) return `${does} while it can't`;
    return Math.hypot(deltaX(pilot.x, at.x), pilot.y - at.y) > reach ? `${does} from where it is not` : null;
  }

  /** Digging and building, only around the pilot */
  edit(id: string, planet: number, edits: RemoteEdit[], now: number): string | null {
    const player = this.#get(id, now);
    for (const { index } of edits) {
      const wrong = this.#near(player, spotOf(planet, index), REACH.digging, 'changes blocks');
      // The last shots may still fly while their owner dies.
      if (wrong && !wrong.endsWith("can't")) return wrong;
    }
    const built = edits.filter(({ block }) => block !== 0).length;
    if (built && !player.allowance.building.take(built, now)) return 'builds too fast';
    return player.allowance.digging.take(edits.length - built, now) ? null : 'digs too fast';
  }

  sign(id: string, planet: number, cell: number, now: number): string | null {
    const player = this.#get(id, now);
    return this.#near(player, spotOf(planet, cell), REACH.pilot, 'puts up signs') ?? (player.allowance.signs.take(1, now) ? null : 'puts up too many signs');
  }

  /** Puts a thing on a planet. Things make others too, wherever they are. */
  thing(id: string, planet: number, now: number): string | null {
    const player = this.#get(id, now);
    if (player.pilot?.planet !== planet) return 'puts things on a planet where it is not';
    return player.allowance.things.take(1, now) ? null : 'makes too many things';
  }

  /** Sets off a thing. `frees`: it may throw, carry or heal them. */
  act(id: string, planet: number, frees: boolean, now: number): string | null {
    const player = this.#get(id, now);
    if (player.pilot?.planet !== planet) return 'sets off things on a planet where it is not';
    if (!player.allowance.acts.take(1, now)) return 'sets off too many things';
    if (frees) player.freeUntil = now + FREE_TIME;
    return null;
  }

  /** A player's program plays their living things. */
  orders(id: string, planet: number, count: number, now: number): string | null {
    const player = this.#get(id, now);
    if (player.pilot?.planet !== planet) return 'plays things on a planet where it is not';
    return player.allowance.orders.take(count, now) ? null : 'gives too many orders';
  }

  /** Something threw or carried this player, through no fault of theirs. */
  free(id: string, now: number) {
    const player = this.#players.get(id);
    if (player) player.freeUntil = now + FREE_TIME;
  }

  /** A thing moved, threw or healed everybody close to it. */
  freeAll(planet: number, now: number) {
    for (const player of this.#players.values()) if (player.pilot?.planet === planet) player.freeUntil = now + FREE_TIME;
  }

  /** Somebody uses a gadget. `place` is a planet, or -1 for space. */
  gadget(id: string, place: number, at: { x: number; y: number }, now: number): string | null {
    const player = this.#get(id, now);
    if (place >= 0) return this.#near(player, { planet: place, ...at }, REACH.pilot, 'uses a gadget') ?? this.#untouchable(player);
    const { ship } = player;
    if (!ship || ship.hp === 0 || Math.hypot(delta(ship.x, at.x), delta(ship.y, at.y)) > REACH.ship) return 'uses a gadget from where it is not';
    return this.#untouchable(player);
  }

  /** Whether this player may still tell what happened before we came */
  history(id: string, now: number) {
    return now - this.#get(id, now).since < HISTORY_TIME;
  }

  /** We saw a clear hit. Whoever never loses a heart can't take any either. */
  hit(id: string, now: number) {
    this.#get(id, now).unanswered += 1;
  }

  #untouchable({ unanswered }: Player) {
    return unanswered >= TOO_MANY_HITS ? 'never loses a heart' : null;
  }
}
