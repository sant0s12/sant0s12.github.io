/** Pure game rules: no DOM and no network, so they can be tested in Node. */

export const WORLD = 1600; // square world that wraps at the edges
export const SHIP_RADIUS = 15;
export const MAX_HP = 5;
export const BULLET_SPEED = 540;
export const BULLET_LIFE = 1.1;
export const FIRE_COOLDOWN = 0.22;
export const RESPAWN_TIME = 2;
export const SHIELD_TIME = 1.5;

const TURN_SPEED = 4.4;
const THRUST = 380;
const DRAG = 0.55;
const MAX_SPEED = 330;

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
};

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
  };
}

/** Advances a ship and returns the bullet it fired, if any. */
export function stepShip(ship: Ship, input: Controls, dt: number, owner: string): Bullet | null {
  ship.shield = Math.max(0, ship.shield - dt);
  ship.cooldown = Math.max(0, ship.cooldown - dt);

  const turn =
    input.heading === null
      ? input.turn * TURN_SPEED * dt
      : clamp(angleDelta(ship.angle, input.heading), -TURN_SPEED * 1.6 * dt, TURN_SPEED * 1.6 * dt);
  ship.angle = angleDelta(0, ship.angle + turn);
  ship.thrusting = input.thrust > 0;
  ship.vx += Math.cos(ship.angle) * THRUST * input.thrust * dt;
  ship.vy += Math.sin(ship.angle) * THRUST * input.thrust * dt;

  const drag = Math.exp(-DRAG * dt);
  const speed = Math.hypot(ship.vx, ship.vy);
  const scale = drag * (speed > MAX_SPEED ? MAX_SPEED / speed : 1);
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
export function hits(bullet: Bullet, x: number, y: number, dt: number) {
  const dx = delta(bullet.x, x);
  const dy = delta(bullet.y, y);
  const back = clamp(-(dx * bullet.vx + dy * bullet.vy) / BULLET_SPEED ** 2, 0, dt);
  return Math.hypot(dx + bullet.vx * back, dy + bullet.vy * back) < SHIP_RADIUS + 3;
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
};

export const packState = (s: Ship): number[] => [
  Math.round(s.x * 10) / 10,
  Math.round(s.y * 10) / 10,
  Math.round(s.vx),
  Math.round(s.vy),
  Math.round(s.angle * 1000) / 1000,
  s.hp,
  s.kills,
  (s.thrusting ? 1 : 0) | (s.shield > 0 ? 2 : 0),
];

export function parseState(data: unknown): RemoteState | null {
  if (!Array.isArray(data) || data.length !== 8 || !data.every(finite)) return null;
  const [x, y, vx, vy, angle, hp, kills, flags] = data as number[];
  return {
    x: wrap(x),
    y: wrap(y),
    vx: clamp(vx, -MAX_SPEED, MAX_SPEED),
    vy: clamp(vy, -MAX_SPEED, MAX_SPEED),
    angle: angleDelta(0, angle),
    hp: clamp(Math.round(hp), 0, MAX_HP),
    kills: clamp(Math.round(kills), 0, 9999),
    thrusting: (flags & 1) !== 0,
    shielded: (flags & 2) !== 0,
  };
}

export function parseShot(data: unknown): { x: number; y: number; angle: number } | null {
  if (!Array.isArray(data) || data.length !== 3 || !data.every(finite)) return null;
  const [x, y, angle] = data as number[];
  return { x: wrap(x), y: wrap(y), angle };
}

/** One line of text without control or direction-changing characters. */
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
