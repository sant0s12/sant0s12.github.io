/** Pure game rules: no DOM and no network, so they can be tested in Node. */

export const WORLD = 1600; // square world that wraps at the edges
export const SHIP_RADIUS = 15;
export const MAX_HP = 5;
export const BULLET_SPEED = 540;
export const BULLET_LIFE = 1.1;
export const FIRE_COOLDOWN = 0.22;
export const RESPAWN_TIME = 2;
export const SHIELD_TIME = 1.5;

export const MAX_ROCKETS = 3;
export const ROCKET_DAMAGE = 3;
export const ROCKET_RADIUS = 11;
export type Pickup = 'rocket' | 'boost' | 'health';
const PICKUPS: Pickup[] = [
  ...Array<Pickup>(5).fill('rocket'),
  ...Array<Pickup>(3).fill('boost'),
  ...Array<Pickup>(3).fill('health'),
];
export const CRATES = PICKUPS.length;
/** What a crate holds never changes, only where it is. */
export const pickupOf = (crate: number) => PICKUPS[crate];
export const HEAL = 2;
export const CRATE_RADIUS = 14;
export const CRATE_DELAY = 10;
export const BOOST_TIME = 4;

/** Slower and less agile than a ship, so it can be dodged. */
const ROCKET_SPEED = 285;
const ROCKET_TURN = 2.3;
const ROCKET_LIFE = 7;

const TURN_SPEED = 4.4;
const THRUST = 380;
const DRAG = 0.55;
const MAX_SPEED = 330;
const BOOST_THRUST = 2.2;
/** How hard a dead engine pulls: turning speed with keys, and how far off a joystick aims. */
const PULL = 1.3;
const PULL_AIM = 0.35;
const BOOST_SPEED = 560;

export type Ship = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  hp: number;
  kills: number;
  thrusting: boolean;
  shield: number;
  respawn: number;
  cooldown: number;
  /** Seconds of boost left. */
  boost: number;
  /** The side that breaks first: 1 is right, -1 is left. */
  weakSide: number;
  clock: number;
};

/** What no longer works. The first wing and the engine break on the weak side. */
export const damageOf = (hp: number) => ({ wing: hp <= 3, engine: hp <= 2, bothWings: hp <= 1 });

/** The side of a ship that something hit it on. */
export const sideOf = (ship: Pick<Ship, 'x' | 'y' | 'angle'>, from: { x: number; y: number }) =>
  Math.cos(ship.angle) * delta(ship.y, from.y) - Math.sin(ship.angle) * delta(ship.x, from.x) >= 0 ? 1 : -1;

export type Bullet = { x: number; y: number; vx: number; vy: number; life: number; owner: string };

/** `turn` is -1..1. `heading`, used by the joystick, overrides it. */
export type Controls = { turn: number; thrust: number; fire: boolean; heading: number | null };

export const wrap = (n: number) => ((n % WORLD) + WORLD) % WORLD;

/** Shortest signed distance from a to b in the wrapping world. */
export const delta = (a: number, b: number) => wrap(b - a + WORLD / 2) - WORLD / 2;

export const angleDelta = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function spawnShip(kills = 0, random = Math.random): Ship {
  return {
    x: random() * WORLD,
    y: random() * WORLD,
    vx: 0,
    vy: 0,
    angle: random() * Math.PI * 2,
    hp: MAX_HP,
    kills,
    thrusting: false,
    shield: SHIELD_TIME,
    respawn: 0,
    cooldown: 0,
    boost: 0,
    weakSide: 1,
    clock: 0,
  };
}

/** Advances a ship and returns the bullet it fired, if any. */
export function stepShip(ship: Ship, input: Controls, dt: number, owner: string): Bullet | null {
  ship.shield = Math.max(0, ship.shield - dt);
  ship.cooldown = Math.max(0, ship.cooldown - dt);
  ship.boost = Math.max(0, ship.boost - dt);

  const broken = damageOf(ship.hp);
  ship.clock += dt;
  // The last engine cuts out for a moment every now and then.
  const power = broken.bothWings && ship.clock % 1.2 < 0.3 ? 0 : input.thrust * (broken.engine ? 0.7 : 1);
  ship.thrusting = power > 0;

  const agility = TURN_SPEED * (broken.bothWings ? 0.6 : broken.wing ? 0.78 : 1) * dt;
  // With one engine, the ship pulls towards the dead one.
  const pull = broken.engine ? ship.weakSide * power : 0;
  const turn =
    input.heading === null
      ? input.turn * agility + pull * PULL * dt
      : clamp(angleDelta(ship.angle, input.heading + pull * PULL_AIM), -agility * 1.6, agility * 1.6);
  ship.angle = angleDelta(0, ship.angle + turn);
  const thrust = THRUST * power * (ship.boost > 0 ? BOOST_THRUST : 1);
  ship.vx += Math.cos(ship.angle) * thrust * dt;
  ship.vy += Math.sin(ship.angle) * thrust * dt;

  const drag = Math.exp(-DRAG * dt);
  const speed = Math.hypot(ship.vx, ship.vy);
  const limit = (ship.boost > 0 ? BOOST_SPEED : MAX_SPEED) * (broken.engine ? 0.82 : 1);
  // Slows down gently when a boost runs out.
  const scale = drag * (speed > limit ? Math.max(limit / speed, Math.exp(-3 * dt)) : 1);
  ship.vx *= scale;
  ship.vy *= scale;
  ship.x = wrap(ship.x + ship.vx * dt);
  ship.y = wrap(ship.y + ship.vy * dt);

  if (!input.fire || ship.cooldown > 0) return null;
  ship.cooldown = FIRE_COOLDOWN;
  ship.shield = 0;
  return makeBullet(ship.x, ship.y, ship.angle, owner);
}

export function makeBullet(x: number, y: number, angle: number, owner: string): Bullet {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: wrap(x + cos * SHIP_RADIUS),
    y: wrap(y + sin * SHIP_RADIUS),
    vx: cos * BULLET_SPEED,
    vy: sin * BULLET_SPEED,
    life: BULLET_LIFE,
    owner,
  };
}

export function stepBullet(bullet: Bullet, dt: number) {
  bullet.x = wrap(bullet.x + bullet.vx * dt);
  bullet.y = wrap(bullet.y + bullet.vy * dt);
  bullet.life -= dt;
}

/** Checks the whole path of the last step, so point-blank shots can't skip past a ship. */
export function hits(bullet: Bullet, x: number, y: number, dt: number, radius = SHIP_RADIUS) {
  const dx = delta(bullet.x, x);
  const dy = delta(bullet.y, y);
  const back = clamp(-(dx * bullet.vx + dy * bullet.vy) / BULLET_SPEED ** 2, 0, dt);
  return Math.hypot(dx + bullet.vx * back, dy + bullet.vy * back) < radius + 3;
}

// ── Rockets ─────────────────────────────────────────────────────────────────

/** `target` is the ID of the ship it chases, or empty if there was none. */
export type Rocket = { id: number; owner: string; target: string; x: number; y: number; angle: number; life: number };
export type Launch = Pick<Rocket, 'id' | 'target' | 'x' | 'y' | 'angle'>;

export const makeRocket = (launch: Launch, owner: string): Rocket => ({ ...launch, owner, life: ROCKET_LIFE });

export function stepRocket(rocket: Rocket, target: { x: number; y: number } | null, dt: number) {
  if (target) {
    const aim = Math.atan2(delta(rocket.y, target.y), delta(rocket.x, target.x));
    rocket.angle = angleDelta(0, rocket.angle + clamp(angleDelta(rocket.angle, aim), -ROCKET_TURN * dt, ROCKET_TURN * dt));
  }
  rocket.x = wrap(rocket.x + Math.cos(rocket.angle) * ROCKET_SPEED * dt);
  rocket.y = wrap(rocket.y + Math.sin(rocket.angle) * ROCKET_SPEED * dt);
  rocket.life -= dt;
}

export const touches = (a: { x: number; y: number }, b: { x: number; y: number }, reach: number) =>
  Math.hypot(delta(a.x, b.x), delta(a.y, b.y)) < reach;

/**
 * Where a crate is. Each crate moves to its next spot when somebody takes it,
 * and everyone works out the same spots without a server.
 */
export function crateSpot(crate: number, round: number) {
  const random = (salt: number) => {
    let n = Math.imul(crate * 7919 + round * 104729 + salt, 2654435761) >>> 0;
    n = Math.imul(n ^ (n >>> 15), 2246822519) >>> 0;
    n = Math.imul(n ^ (n >>> 13), 3266489917) >>> 0;
    return ((n ^ (n >>> 16)) >>> 0) / 2 ** 32;
  };
  return { x: random(1) * WORLD, y: random(2) * WORLD };
}

/** A beatable opponent: leads its aim a little, wobbles, and fires in bursts. */
export function botControls(bot: Ship, target: Ship, time: number): Controls {
  const dx = delta(bot.x, target.x);
  const dy = delta(bot.y, target.y);
  const distance = Math.hypot(dx, dy);
  const lead = (distance / BULLET_SPEED) * 0.6;
  const aim = Math.atan2(dy + target.vy * lead, dx + target.vx * lead) + Math.sin(time * 1.7) * 0.22;
  const error = angleDelta(bot.angle, aim);
  return {
    turn: clamp(error * 2, -0.65, 0.65),
    thrust: distance > 260 ? 0.6 : 0,
    fire: distance < 480 && Math.abs(error) < 0.2 && Math.sin(time * 2.3) > 0.1,
    heading: null,
  };
}

// ── Messages from other browsers. Anyone can send anything, so check it all. ──

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export type RemoteState = Pick<Ship, 'x' | 'y' | 'vx' | 'vy' | 'angle' | 'hp' | 'kills' | 'thrusting'> & {
  shielded: boolean;
  boosting: boolean;
  weakSide: number;
  /** Has found every relic */
  golden: boolean;
};

export const packState = (s: Ship, golden = false): number[] => [
  Math.round(s.x * 10) / 10,
  Math.round(s.y * 10) / 10,
  Math.round(s.vx),
  Math.round(s.vy),
  Math.round(s.angle * 1000) / 1000,
  s.hp,
  s.kills,
  (s.thrusting ? 1 : 0) | (s.shield > 0 ? 2 : 0) | (s.boost > 0 ? 4 : 0) | (s.weakSide > 0 ? 8 : 0) | (golden ? 16 : 0),
];

export function parseState(data: unknown): RemoteState | null {
  if (!Array.isArray(data) || data.length !== 8 || !data.every(finite)) return null;
  const [x, y, vx, vy, angle, hp, kills, flags] = data as number[];
  return {
    x: wrap(x),
    y: wrap(y),
    vx: clamp(vx, -BOOST_SPEED, BOOST_SPEED),
    vy: clamp(vy, -BOOST_SPEED, BOOST_SPEED),
    angle: angleDelta(0, angle),
    hp: clamp(Math.round(hp), 0, MAX_HP),
    kills: clamp(Math.round(kills), 0, 9999),
    thrusting: (flags & 1) !== 0,
    shielded: (flags & 2) !== 0,
    boosting: (flags & 4) !== 0,
    weakSide: (flags & 8) !== 0 ? 1 : -1,
    golden: (flags & 16) !== 0,
  };
}

export function parseShot(data: unknown): { x: number; y: number; angle: number } | null {
  if (!Array.isArray(data) || data.length !== 3 || !data.every(finite)) return null;
  const [x, y, angle] = data as number[];
  return { x: wrap(x), y: wrap(y), angle };
}

export function parseLaunch(data: unknown): Launch | null {
  if (!Array.isArray(data) || data.length !== 5) return null;
  const [id, x, y, angle, target] = data;
  if (![id, x, y, angle].every(finite) || typeof target !== 'string' || target.length > 64) return null;
  return { id, target, x: wrap(x), y: wrap(y), angle: angleDelta(0, angle) };
}

/** Which round every crate is in. */
export function parseCrates(data: unknown): number[] | null {
  if (!Array.isArray(data) || data.length !== CRATES) return null;
  return data.every((n) => Number.isInteger(n) && n >= 0 && n < 1e6) ? data : null;
}

/** How a rocket ended: which one, and whether it was shot down. */
export function parseRocketEnd(data: unknown): { owner: string; id: number; shotDown: boolean } | null {
  if (!Array.isArray(data) || data.length !== 3) return null;
  const [owner, id, shotDown] = data;
  if (typeof owner !== 'string' || !finite(id) || typeof shotDown !== 'boolean') return null;
  return { owner, id, shotDown };
}

/** One line of text without control or direction-changing characters. */
export const COOP = ['ask', 'accept', 'decline', 'end'] as const;
/** Co-op messages: an answer, or the number of a relic that a partner found */
export type CoopMessage = (typeof COOP)[number] | number;

export function parseCoop(data: unknown, relics: number): CoopMessage | null {
  if (typeof data === 'number') return Number.isInteger(data) && data >= 0 && data < relics ? data : null;
  return COOP.find((answer) => answer === data) ?? null;
}

export function cleanText(data: unknown, maxLength: number): string {
  if (typeof data !== 'string') return '';
  const text = data
    .slice(0, maxLength * 4)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .trim();
  return Array.from(text).slice(0, maxLength).join('');
}

/** Sliding-window limiter, used per peer for chat and shots. */
export function rateLimiter(max: number, windowMs: number) {
  let times: number[] = [];
  return (now: number) => {
    times = times.filter((t) => now - t < windowMs);
    if (times.length >= max) return false;
    times.push(now);
    return true;
  };
}
