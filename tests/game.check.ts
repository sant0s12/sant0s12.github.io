import assert from 'node:assert/strict';
import {
  MAX_HP,
  WORLD,
  cleanText,
  delta,
  hits,
  makeBullet,
  packState,
  parseShot,
  parseState,
  rateLimiter,
  spawnShip,
  stepBullet,
  stepShip,
} from '../src/game/sim.ts';

// The world wraps, and distances take the short way round.
assert.equal(delta(WORLD - 10, 10), 20);
assert.equal(delta(10, WORLD - 10), -20);

// A shot across the edge hits a ship on the other side.
const bullet = makeBullet(WORLD - 40, 100, 0, 'a');
for (let i = 0; i < 6; i++) stepBullet(bullet, 1 / 60);
assert.ok(hits(bullet, 30, 100, 1 / 60));
assert.ok(!hits(bullet, 30, 200, 1 / 60));

// Ships on the same spot can hit each other, even at a low frame rate.
const pointBlank = makeBullet(500, 500, 1, 'a');
stepBullet(pointBlank, 1 / 20);
assert.ok(hits(pointBlank, 500, 500, 1 / 20));

// Fire rate is limited, and ships can't exceed top speed.
const ship = spawnShip();
const full = { turn: 0, thrust: 1, fire: true, heading: null };
let shots = 0;
for (let i = 0; i < 600; i++) if (stepShip(ship, full, 1 / 60, 'a')) shots += 1;
assert.ok(shots > 35 && shots <= 46, `${shots} shots in 10 s`);
assert.ok(Math.hypot(ship.vx, ship.vy) < 340);

// State survives a round trip, and bad input from peers is rejected or clamped.
assert.equal(parseState(packState(ship))?.hp, MAX_HP);
for (const bad of [null, {}, [], [1, 2], Array(8).fill('x'), Array(8).fill(NaN), Array(8).fill(Infinity)]) {
  assert.equal(parseState(bad), null);
  assert.equal(parseShot(bad), null);
}
const wild = parseState([-5, 1e9, 1e9, -1e9, 99, 500, -3, 0])!;
assert.ok(wild.x >= 0 && wild.x < WORLD && wild.y >= 0 && wild.y < WORLD);
assert.ok(wild.vx < 400 && wild.hp === MAX_HP && wild.kills === 0);

assert.equal(cleanText('  hi\n\u202Ethere  ', 20), 'hi there');
assert.equal(cleanText('x'.repeat(50), 10).length, 10);
assert.equal(cleanText({ toString: () => 'x' }, 10), '');

const allow = rateLimiter(2, 1000);
assert.deepEqual([allow(0), allow(1), allow(2), allow(1500)], [true, true, false, true]);

console.log('✓ Game rules');
