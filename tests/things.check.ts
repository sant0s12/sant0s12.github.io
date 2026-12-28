/** Things that players and agents make up: `pnpm test` */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as T from '../src/game/things.ts';
import * as P from '../src/game/planets.ts';

const dot = ['mm', 'mm'];
const simple = { name: 'Dot', rows: dot };

// The examples and the ones in the guide are allowed, and survive being shortened, sent and linked.
const guide = readFileSync(new URL('../src/game/things-guide.md', import.meta.url), 'utf8');
const written = [...guide.matchAll(/```json\n(.*?)```/gs)].map(([, json]) => JSON.parse(json));
assert.equal(written.length, 2);
for (const design of [...T.THINGS, ...written]) {
  const thing = T.checkThing(design);
  assert.deepEqual(T.checkThing(thing), thing, `${thing.name}, checked twice`);
  assert.deepEqual(T.checkThing(T.shortThing(thing)), thing, `${thing.name}, shortened`);
  assert.deepEqual(T.readGift(`https://example.com/play${T.linkOf({ thing })}`), { thing }, `${thing.name}, as a link`);
  const made = { kind: 'thing', id: 5, planet: 1, x: 100, y: 200, look: 'start', by: 'Bo', old: false, thing: T.shortThing(thing) };
  assert.deepEqual(T.parseThingMade(made, false), { ...made, thing });
  for (const sentence of T.describeThing(thing)) assert.ok(!/undefined|, it \.$/.test(sentence), sentence);
}

// Whatever people paste
const json = JSON.stringify(simple);
const found = { thing: T.checkThing(simple) };
for (const text of [
  json, `Here is your dot!\n\n\`\`\`json\n${json}\n\`\`\`\nUse {braces} if you like.`, `{"thing": ${json}}`, `Rows are like {this}: ${json}`,
  `https://x.y/play#thing=${encodeURIComponent(json)}`, `[Tap](https://x.y/play#thing=eyBicm9rZW4) or paste ${json}`,
  json.replaceAll('"', '”'), json.replace(']}', '],}'),
]) assert.deepEqual(T.readGift(text), found, text);
assert.ok('ship' in T.readGift(JSON.stringify({ ship: { name: 'Big', rows: Array(8).fill('rrrrrrrr') } })));
for (const [text, why] of [['hello', /no thing/], [json.slice(0, -1), /no thing/], ['{"rows": ["q"]}', /no color/], ['#thing=%%%', /no thing/]] as const) assert.throws(() => T.readGift(text), why, text);

// Mistakes are explained.
const rule = (one: object) => () => T.checkThing({ ...simple, looks: { open: dot }, parts: { Egg: { rows: dot } }, rules: [one] });
for (const [one, why] of [
  [{ when: 'licked', say: 'x' }, /"when" is one of/], [{ say: 'x' }, /needs a "when"/], [{ when: 'touched' }, /does nothing/], [{ when: 'touched', if: 'closed', say: 'x' }, /no "closed"/],
  [{ when: 'touched', become: 'closed' }, /There are start, open/], [{ when: 'touched', make: 'Dog' }, /There are Egg/], [{ when: 'every 0.1', say: 'x' }, /1 to 600/],
  [{ when: 'touched', push: 5 }, /right, down/], [{ when: 'touched', push: [0, -99] }, /-10 to 10/], [{ when: 'touched', heal: 99 }, /1 to 5/], [{ when: 'touched', play: 'H9' }, /no note/],
  [{ when: 'touched', run: 'alert(1)' }, /don't know "run"/], [{ when: 'touched', heal: NaN }, /1 to 5/], [{ when: 'constructor', say: 'x' }, /"when" is one of/], [{ when: 'touched', become: 'constructor' }, /no "constructor"/],
] as const) assert.throws(rule(one), why, JSON.stringify(one));
assert.throws(() => T.checkThing({ name: 'x' }), /needs a drawing/);
assert.throws(() => T.checkThing({ rows: Array(33).fill('r') }), /too big/);
assert.throws(() => T.checkThing({ ...simple, parts: { A: { ...simple, parts: { B: simple } } } }), /no "parts"/);
assert.throws(() => T.checkThing({ ...simple, rules: Array(17).fill({ when: 'touched', say: 'x' }) }), /up to 16/);
assert.throws(() => T.checkThing({ rows: Array(4).fill(Array(32).fill('r'.repeat(32))), looks: { a: Array(4).fill(Array(32).fill('r'.repeat(32))) } }), /too much/);
for (const bad of [{ kind: 'thing' }, { kind: 'thing', id: 1, planet: 9, x: 0, y: 0, thing: simple }, { kind: 'gift' }, { kind: 'ask', text: ' ' }, { kind: 'thing', id: 1, planet: 0, x: null, y: 0, thing: simple }]) assert.equal(T.parseThingMade(bad, false), null);
for (const other of [null, 5, [], { kind: 'ship' }]) assert.equal(T.parseThingMade(other, false), undefined);

// Moving things never get stuck in rock, and pets stay close.
for (const moves of T.MOVES.filter((one) => one !== 'stays' && one !== 'floats')) {
  const thing = T.checkThing({ rows: Array(10).fill('gggggggggg'), moves, speed: 4 });
  const world = P.buildWorld(1);
  const home = { x: world.pads[1] * P.TILE, y: world.ground[world.pads[1]] * P.TILE - 16 };
  const mob = T.makeMover(1, thing, home.x, home.y);
  const friend = { ...home };
  for (let step = 0; step < 1200; step++) {
    if (step < 600) friend.x += 0.6;
    T.stepMover(world, mob, thing, home, friend, friend, 1 / 60);
    assert.ok(!P.isBlocked(world, mob.x, mob.y, mob.width, mob.height), `${moves} is stuck`);
  }
  if (moves === 'follows') assert.ok(Math.abs(P.deltaX(mob.x, friend.x)) < 270);
}

// Standing on something solid
{
  const world = P.buildWorld(1);
  const ground = world.ground[world.pads[1]] * P.TILE;
  const box = { x: world.pads[1] * P.TILE, y: ground, width: 16, height: 12 };
  const pilot = P.makePilot(box.x, ground - 60);
  const input = { move: 0, up: false };
  let stands = false;
  for (let step = 0; step < 120; step++) {
    const before = { x: pilot.x, y: pilot.y };
    P.stepPilot(world, pilot, input as never, 1 / 60, 1);
    stands = T.pushOut(world, pilot, before, box);
  }
  assert.ok(stands && pilot.grounded && pilot.y === ground - 12, 'lands on top');
  for (let step = 0; step < 120; step++) {
    const before = { x: pilot.x, y: pilot.y };
    P.stepPilot(world, pilot, { move: step < 20 ? 1 : -1, up: false } as never, 1 / 60, 1);
    T.pushOut(world, pilot, before, box);
  }
  assert.ok(P.deltaX(box.x, pilot.x) >= 11, 'the side is a wall');
}

console.log('✓ Things');
