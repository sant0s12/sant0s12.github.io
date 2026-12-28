/** Standing on things that move, and portals with one end: `pnpm test` */
import assert from 'node:assert/strict';
import * as P from '../src/game/planets.ts';
import { ThingWorld } from '../src/game/thing-world.ts';

const world = P.buildWorld(1);
const { TILE } = P;
const x = world.pads[1] * TILE;
const ground = world.ground[world.pads[1]] * TILE;
let pilot = P.makePilot(x, ground - 80);
const nothing = () => {};
const things: ThingWorld = new ThingWorld({
  selfId: () => 'me', selfName: () => 'Me', wild: () => false, isHidden: () => false, whereIs: () => pilot, around: () => [pilot],
  sendThing: nothing, sendAct: nothing, hurt: nothing, heal: nothing, push: nothing, light: nothing, fast: nothing, give: nothing, explode: nothing, shoot: nothing, sparks: nothing, defeated: nothing, happened: nothing,
  teleport: (to) => void Object.assign(pilot, to),
});
const run = (seconds: number, input = { move: 0, up: false }) => {
  for (let i = 0; i < seconds * 60; i++) {
    const before = { x: pilot.x, y: pilot.y };
    P.stepPilot(world, pilot, input as never, 1 / 60, 1);
    things.meet(world, pilot, before);
    things.update(world, 1 / 60, true);
  }
};
const floor = ['ssssssssssssssss', 'dddddddddddddddd'];

// A lift takes us up and down again, one step at a time, whether the steps are small or big.
for (const step of [1, 3, 6]) {
  things.reset();
  pilot = P.makePilot(x, ground - 80);
  const lift = things.place({ rows: floor, solid: true, looks: { up: floor }, rules: [{ when: 'used', if: 'start', become: 'up', move: [0, -step] }, { when: 'used', if: 'up', become: 'start', move: [0, step] }] }, 1, x, ground - 40);
  run(2);
  assert.equal(pilot.y, ground - 42, 'stands on it');
  for (const down of [step, 0, step]) {
    things.use(lift);
    run(0.5);
    assert.equal(pilot.y, ground - 42 - down * TILE, `goes along by ${step}`);
  }
  run(0.2, { move: 0, up: true });
  assert.ok(pilot.y < lift.y - 12, 'can jump off');
}

// Sideways, and on something that flies by itself
things.reset();
pilot = P.makePilot(x, ground - 80);
const ferry = things.place({ rows: floor, solid: true, rules: [{ when: 'every 1', move: [2, 0] }] }, 1, x, ground - 40);
run(3.5);
assert.ok(Math.abs(P.deltaX(ferry.x, pilot.x)) < 8 && pilot.y === ground - 42 && ferry.x > x + 30, 'the ferry');
things.reset();
pilot = P.makePilot(x, ground - 110);
const whale = things.place({ rows: floor, solid: true, size: 3, moves: 'flies', speed: 2 }, 1, x, ground - 80);
run(1.2);
const start = whale.x;
let far = 0;
for (let i = 0; i < 40; i++) {
  run(0.1);
  far = Math.max(far, Math.abs(P.deltaX(start, whale.x)));
  assert.ok(pilot.grounded && Math.abs(pilot.y - (whale.y - 6)) < 3, 'rides the whale');
}
assert.ok(far > 5, 'the whale moves');

// One portal says that it needs another one. Two work.
things.reset();
pilot = P.makePilot(x, ground);
const portal = { name: 'Portal', rows: ['pp', 'pp'], rules: [{ when: 'used', teleport: 'portal' }] };
const one = things.place(portal, 1, x, ground);
assert.ok(things.isHalf(one));
things.use(one);
assert.equal(one.said, 'needs a second one');
const two = things.place(portal, 1, x + 100, ground);
assert.ok(one.saidFor === 0 && !things.isHalf(one) && !things.isHalf(two));
things.use(one);
assert.equal(pilot.x, x + 100);

// Creatures stay away from what stands here, but not from pets or fireworks.
assert.ok(things.isKept(1, x + 50, ground, 100) && !things.isKept(1, x + 500, ground, 100));
things.reset();
things.place({ rows: ['r'], moves: 'follows' }, 1, x, ground);
things.place({ rows: ['r'], life: 5 }, 1, x, ground);
assert.ok(!things.isKept(1, x, ground, 100));

console.log('✓ Standing on things');
