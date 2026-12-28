/** What every game checks about the others: `pnpm test` */
import assert from 'node:assert/strict';
import { Referee } from '../src/game/referee.ts';
import { PLANETS, PLAIN, BOMB, SPIT, COLUMNS } from '../src/game/planets.ts';
import * as S from '../src/game/sim.ts';

const state = (x: number, y: number, hp = 5) => S.parseState([x, y, 0, 0, 0, hp, 0, 0])!;
const dig = (index: number) => [{ index, block: 0, changes: 1 }];
const pilot = (planet: number, x: number, y: number, hp = 5, aboard = false) => ({
  planet, x, y, vx: 0, vy: 0, aim: 0, hp, kills: 0, jetting: false, grounded: true, aboard, golden: false, safe: false, leads: false, shipX: x, shipHeight: 0,
});

// A boosted ship on a bad connection: updates come in bursts, some late, some never.
{
  const referee = new Referee();
  for (let i = 0; i < 2000; i++) {
    if (i % 7 === 3 || (i > 500 && i < 540)) continue; // lost
    const sent = i * 50;
    const arrives = Math.ceil(sent / 400) * 400; // eight at once
    assert.equal(referee.ship('a', state(S.wrap((sent / 1000) * 560), 100), arrives), null, `update ${i}`);
  }
}
// Teleporting is ignored, and flying there after all is fine.
{
  const referee = new Referee();
  referee.ship('a', state(100, 100), 0);
  assert.equal(referee.ship('a', state(800, 100), 50), 'flies faster than any ship');
  assert.equal(referee.ship('a', state(110, 100), 100), null);
  assert.equal(referee.ship('a', state(700, 100), 1500), null);
  // Hopping around is no way around it.
  let distance = 0;
  let last = 700;
  for (let i = 1; i <= 200; i++) {
    const x = 700 + (i % 2) * 150;
    if (referee.ship('a', state(x, 100), 1500 + i * 50)) continue;
    distance += Math.abs(x - last);
    last = x;
  }
  assert.ok(distance < 10 * 640 + 700, `${distance} in 10 seconds`);
  // Whoever was shot down starts somewhere else.
  referee.ship('b', state(0, 0, 0), 0);
  assert.equal(referee.ship('b', state(800, 800), 50), null);
}
// Hearts
{
  const referee = new Referee();
  referee.ship('a', state(0, 0, 1), 0);
  assert.equal(referee.ship('a', state(0, 0, 5), 100), null, 'two crates');
  referee.ship('a', state(0, 0, 1), 200);
  assert.equal(referee.ship('a', state(0, 0, 5), 300), 'heals too fast');
}
// Shots
{
  const referee = new Referee();
  assert.ok(referee.shot('a', { x: 0, y: 0 }, 0));
  referee.ship('a', state(100, 100), 0);
  let fine = 0;
  for (let t = 0; t < 10_000; t += 132) if (!referee.shot('a', { x: 100, y: 100 }, t)) fine += 1;
  assert.equal(fine, Math.ceil(10_000 / 132), 'the fastest cannons');
  assert.equal(referee.shot('a', { x: 600, y: 100 }, 11_000), 'shoots from where it is not');
  for (let i = 0; i < 20; i++) referee.shot('a', { x: 100, y: 100 }, 12_000);
  assert.equal(referee.shot('a', { x: 100, y: 100 }, 12_000), 'shoots too fast');
  for (let i = 0; i < 24; i++) referee.hit('a', 20_000);
  assert.equal(referee.shot('a', { x: 100, y: 100 }, 20_000), 'never loses a heart');
  referee.ship('a', state(100, 100, 4), 20_000);
  assert.equal(referee.shot('a', { x: 100, y: 100 }, 20_000), null);
  referee.ship('a', state(100, 100, 0), 21_000);
  assert.ok(referee.shot('a', { x: 100, y: 100 }, 21_000));
}
// Planets
{
  const { x, y } = PLANETS[1];
  const referee = new Referee();
  referee.ship('a', state(x + 60, y), 0);
  assert.equal(referee.pilot('a', pilot(1, 50, 200, 5, true), 100), null);
  assert.equal(referee.pilot('a', pilot(1, 70, 200), 200), null, 'steps out');
  assert.equal(referee.pilot('a', pilot(1, 600, 200), 300), 'moves faster than any pilot');
  assert.equal(referee.pilot('a', pilot(2, 70, 200), 300), 'changes planets without flying there');
  const zap = { planet: 1, x: 70, y: 193, angle: 0, kind: PLAIN };
  assert.equal(referee.zap('a', zap, false, 300), null);
  assert.ok(referee.zap('a', { ...zap, x: 400 }, false, 300));
  assert.ok(referee.zap('a', { ...zap, kind: SPIT, x: 700 }, false, 300));
  assert.equal(referee.zap('a', { ...zap, kind: SPIT, x: 700 }, true, 300), null);
  for (let i = 0; i < 4; i++) assert.equal(referee.zap('a', { ...zap, kind: BOMB }, false, 400), null);
  assert.equal(referee.zap('a', { ...zap, kind: BOMB }, false, 400), 'throws too many bombs');
  assert.equal(referee.edit('a', 1, dig(30 * COLUMNS + 10), 400), null);
  assert.equal(referee.edit('a', 1, dig(30 * COLUMNS + 100), 400), 'changes blocks from where it is not');
  assert.equal(referee.thing('a', 1, 400), null);
  assert.equal(referee.thing('a', 2, 400), 'puts things on a planet where it is not');
  assert.equal(referee.act('a', 1, false, 400), null);
  assert.ok(referee.pilot('a', pilot(1, 700, 200), 450), 'no portal');
  assert.equal(referee.act('a', 1, true, 460), null);
  assert.equal(referee.pilot('a', pilot(1, 700, 200), 900), null, 'through a portal');
  referee.pilot('a', pilot(1, 700, 200), 2950);
  assert.ok(referee.pilot('a', pilot(1, 100, 200), 3200), 'only for a moment');
  assert.equal(referee.ship('a', state(x + 60, y), 4000), null, 'takes off');
  referee.ship('c', state(x + 800, y), 0);
  assert.equal(referee.pilot('c', pilot(1, 50, 200, 5, true), 100), 'lands on a planet from far away');
}

console.log('✓ The referee');
