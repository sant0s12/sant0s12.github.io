import assert from 'node:assert/strict';
import * as C from '../src/game/creations.ts';
import { fire, pieces, stepShot, type Air } from '../src/game/flight.ts';

// The examples are allowed, and arrive the way they were sent.
for (const ship of C.SHIPS) assert.deepEqual(C.parseMade({ kind: 'ship', ship: C.checkShip(ship) }, false, 4, 100), { kind: 'ship', ship: C.checkShip(ship) });
for (const design of C.GADGETS) {
  const gadget = C.checkGadget(design);
  assert.deepEqual(C.parseMade({ kind: 'gadget', gadget }, false, 4, 100), { kind: 'gadget', gadget }, gadget.name);
}
for (const creature of C.CREATURES) assert.equal(C.checkCreature(creature).name, creature.name);

// Whoever breaks a limit hears which one.
const dot = ['yy'];
assert.throws(() => C.checkGadget({ rows: dot, damage: 3, count: 8, reload: 1 }), /costs .* points/);
assert.ok(C.checkGadget({ rows: dot, damage: 3, count: 8, reload: 1 }, true), 'the wild arena has no prices');
assert.throws(() => C.checkGadget({ rows: dot, damage: 9 }), /from 0 to 3/);
assert.throws(() => C.checkGadget({ rows: dot, damage: NaN }), /from 0 to 3/);
assert.throws(() => C.checkGadget({ rows: dot, run: 'alert(1)' }), /don't know "run"/);
assert.throws(() => C.checkShip({ rows: ['q'.repeat(20)] }), /no color/);
assert.throws(() => C.checkShip({ rows: ['r'.repeat(50)] }), /too big/);
assert.throws(() => C.checkShip({ rows: ['r'] }), /too empty/);
assert.throws(() => C.checkCreature({ ...C.CREATURES[0], hearts: 60 }), /costs/);
assert.throws(() => C.checkQuest({ title: 'A', goals: [{ name: 'x', place: 9, x: 1, y: 1 }] }, 4), /goal/);
assert.deepEqual(C.checkQuest({ title: 'A', goals: [{ defeat: 'Dragon' }] }, 4).goals, [{ name: 'Defeat Dragon', defeat: 'Dragon' }]);
for (const bad of [null, [], 'ship', {}, { kind: 'ship' }, { kind: 'summon', id: 1 }, { kind: 'signs', signs: 5 }, { kind: 'banner', text: ' ' }, { kind: 'reached', of: 1, goals: 1 }]) {
  assert.equal(C.parseMade(bad, false, 4, 100), null);
}
const blocks = C.supply(10, 2);
assert.ok(blocks.take(10, 0) && !blocks.take(1, 400) && blocks.take(1, 600), 'comes back over time');

// Flight
const box: Air = { zoom: 1, wrap() {}, delta: (a, b) => [b.x - a.x, b.y - a.y], solid: (x, y) => Math.abs(x) > 100 || Math.abs(y) > 100 };
const fly = (design: object, target: { x: number; y: number } | null, check: (shot: ReturnType<typeof fire>[0]) => boolean) => {
  const [shot] = fire(C.checkGadget({ rows: dot, damage: 0, ...design }), 0, 0, 0, 'me', 't', 1);
  while (shot.life > 0) {
    stepShot(shot, target, 1 / 60, box);
    if (check(shot)) return true;
  }
  return false;
};
assert.ok(!fly({ bounce: 5, life: 5, speed: 9 }, null, ({ x, y }) => box.solid(x, y)), 'bounces and stays inside');
assert.ok(fly({ homing: 5, life: 4, speed: 2 }, { x: 10, y: 60 }, ({ x, y }) => Math.hypot(x - 10, y - 60) < 6), 'finds its target');
assert.ok(!fly({ life: 4, speed: 2 }, { x: 10, y: 60 }, ({ x, y }) => Math.hypot(x - 10, y - 60) < 6), 'only with homing');
const [banana] = fire(C.checkGadget(C.GADGETS[0]), 0, 0, 0, 'me', '', 1);
assert.equal(pieces(banana, 1).length, 8);
assert.equal(pieces(pieces(banana, 1)[0], 1).length, 0, 'pieces stay whole');

console.log('✓ Creations');
