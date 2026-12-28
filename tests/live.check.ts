/** Living things, the orders they get, and the programs behind them: `pnpm test` */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as P from '../src/game/planets.ts';
import { MOST_LIVE, Outbox, startProgram, type Happened, type LiveHost, type Person } from '../src/game/live.ts';
import { ThingWorld } from '../src/game/thing-world.ts';
import { checkOrder, checkThing, parseThingMade, type ThingMade } from '../src/game/things.ts';
import { Referee } from '../src/game/referee.ts';

const { TILE } = P;
const world = P.buildWorld(1);
const x = world.pads[1] * TILE;
const ground = world.ground[world.pads[1]] * TILE;

/** Two games that hear each other */
function player(id: string, at: number) {
  const pilot = P.makePilot(at, ground);
  const did: string[] = [];
  const happened: string[] = [];
  const nothing = () => {};
  const one = { id, pilot, did, happened, other: null as never as { things: ThingWorld; id: string }, things: null as never as ThingWorld };
  one.things = new ThingWorld({
    selfId: () => id, selfName: () => id, wild: () => false, isHidden: () => false, whereIs: (who) => (who === id ? pilot : null), around: () => [pilot],
    sendThing: (made) => void tell(one.other, id, made), sendAct: (thing, rule, value) => one.other.things.heard(thing, rule, value, 1, id),
    hurt: (n) => void did.push(`hurt ${n}`), heal: (n) => void did.push(`heal ${n}`), push: () => void did.push('push'), light: nothing, fast: nothing, give: (g) => void did.push(`give ${g.name}`), explode: nothing, shoot: nothing, sparks: nothing, defeated: nothing,
    teleport: () => void did.push('teleport'), happened: (thing, on, word, by) => void happened.push([thing.thing.name, on, word, by].filter(Boolean).join(' ')),
  });
  return one;
}
function tell(to: { things: ThingWorld }, from: string, made: ThingMade) {
  const heard = parseThingMade(JSON.parse(JSON.stringify(made)), false);
  assert.ok(heard?.kind === 'thing', 'arrives');
  to.things.add({ ...heard, by: from }, from);
}
const ann = player('Ann', x);
const bo = player('Bo', x + 20);
ann.other = bo;
bo.other = ann;
let now = 0;
const send = () => {
  const list = ann.things.orders((now += 200));
  return list.length ? bo.things.heardOrders('Ann', 1, JSON.parse(JSON.stringify(list)), 1) : null;
};

const ball = ann.things.bring({ name: 'Ball', rows: ['ww', 'ww'], rules: [{ when: 'used', tell: true }, { when: 'hears hello', say: 'Hi' }] }, 1, x, ground);
const theirs = bo.things.get(ball.id)!;
assert.ok(theirs.live && theirs.owner === 'Ann');

// Glides at the same speed for everybody, and only the last place counts.
ann.things.order(ball.id, { go: [x + 900, ground] });
ann.things.order(ball.id, { go: [x + 100, ground - 50], seconds: 1 });
ann.things.order(ball.id, { board: '3 : 2' });
assert.deepEqual(send(), { wrong: false, frees: [] });
for (let i = 0; i < 30; i++) for (const { things } of [ann, bo]) things.update(world, 1 / 60, false);
assert.ok(Math.abs(theirs.x - x - 50) < 2 && theirs.x === ball.x && theirs.board === '3 : 2');
for (let i = 0; i < 40; i++) bo.things.update(world, 1 / 60, false);
assert.ok(theirs.x === x + 100 && theirs.y === ground - 50 && !theirs.goal, 'stops there');

// Around the planet the short way
const edge = P.COLUMNS * TILE;
ann.things.order(ball.id, { put: [edge - 5, 100] });
ann.things.order(ball.id, { go: [10, 100], seconds: 1 });
ann.things.update(world, 0.5, false);
assert.ok(ball.x > edge - 1 || ball.x < 5);
ann.things.order(ball.id, { put: [x, ground] });
send();
assert.ok(theirs.x === x && theirs.y === ground);

// Only for who it's for, only close, and it frees them for the referee.
ann.things.order(ball.id, { push: [0, -5], to: 'Bo' });
assert.deepEqual(send(), { wrong: false, frees: ['Bo'] });
assert.deepEqual([bo.did.splice(0), ann.did.splice(0)], [['push'], []]);
ann.things.order(ball.id, { heal: 1 });
assert.deepEqual(send()!.frees, ['']);
assert.deepEqual([bo.did.splice(0), ann.did.splice(0)], [['heal 1'], ['heal 1']]);
bo.pilot.x = x + 400;
for (const order of [{ teleport: [0, -5] }, { teleport: [0, -5], to: 'Bo' }]) ann.things.order(ball.id, order);
send();
assert.deepEqual([bo.did.splice(0), ann.did.splice(0)], [[], ['teleport']], 'too far away');
bo.pilot.x = x + 10;
// Hurts nobody who didn't start it.
ann.things.order(ball.id, { hurt: 1, to: 'Bo' });
send();
assert.deepEqual(bo.did.splice(0), []);
bo.things.hit(ball.id, 1);
ann.things.order(ball.id, { hurt: 1, to: 'Bo' });
send();
assert.deepEqual(bo.did.splice(0), ['hurt 1']);

// Its program hears who did what.
bo.things.use(theirs);
bo.things.listen('Hello there', bo.pilot, 1);
assert.deepEqual(ann.happened.splice(0), ['Ball used Bo', 'Ball hears hello Bo']);

// New drawings, also of another size
ann.things.order(ball.id, { rows: ['rrr', 'rrr', 'rrr'] });
send();
assert.equal(theirs.thing.looks.start.frames[0].length, 3);

// Nobody else may give orders, or invent others.
for (const [who, order] of [['Bo', { say: 'x' }], ['Ann', { nonsense: 1 }], ['Ann', { go: ['a', 1] }], ['Ann', { heal: 99 }], ['Ann', { rows: ['z'.repeat(99)] }]] as const) {
  assert.ok(ann.things.heardOrders(who, 1, [{ id: ball.id, ...order }], 1).wrong, JSON.stringify(order));
}
assert.equal(bo.things.order(ball.id, { say: 'mine' }), null);
const plain = ann.things.place({ rows: ['w'] }, 1, x, ground);
assert.ok(bo.things.heardOrders('Ann', 1, [{ id: plain.id, say: 'x' }], 1).wrong, 'things without a program stay how they are');

// Newcomers hear about it from its owner only, and nobody remembers it.
assert.deepEqual([ann.things.export(true).length, ann.things.export().length, bo.things.export(true).length], [2, 1, 1]);
bo.things.left('Ann');
assert.ok(!bo.things.get(ball.id) && bo.things.get(plain.id), 'gone with its owner');
tell(bo, 'Ann', ann.things.export(true).find((made) => made.kind === 'thing' && made.live)!);
assert.equal(bo.things.get(ball.id)?.board, '3 : 2', 'and back again');

// Taking it away tells the program, unless it did that itself.
bo.things.remove(ball.id);
assert.deepEqual(ann.happened.splice(0), ['Ball gone Bo']);
for (let i = 0; i < MOST_LIVE; i++) ann.things.bring({ rows: ['w'] }, 1, x, ground);
assert.throws(() => ann.things.bring({ rows: ['w'] }, 1, x, ground), /12 living things/);
assert.throws(() => ann.things.bring({ rows: ['w'], moves: 'hops' }, 1, x, ground), /moves/);
assert.equal(parseThingMade({ kind: 'thing', id: 1, planet: 1, x: 1, y: 1, live: true, thing: { rows: ['w'], moves: 'hops' } }, false), null);
assert.equal(parseThingMade({ kind: 'orders', planet: 1, list: Array(17).fill({ id: 1 }) }, false), null);
assert.throws(() => checkOrder({ when: 'used', say: 'x' }, checkThing({ rows: ['w'] })), /no "when"/);

// However much a program wants, the others get what they can take.
const box = new Outbox();
const referee = new Referee();
referee.pilot('Ann', { planet: 1, x, y: ground, vx: 0, vy: 0, aim: 0, hp: 5, kills: 0, grounded: true } as never, 0);
let [messages, drawings] = [0, 0];
let last: Record<string, unknown> = {};
for (let ms = 0; ms < 20_000; ms += 16) {
  for (let id = 1; id <= 12; id++) box.add(id, { go: [ms, id], rows: ['w'] });
  try {
    box.add(1, { say: 'x' });
  } catch (error) {
    assert.match(String(error), /too many orders/);
  }
  const list = box.take(ms);
  if (!list.length) continue;
  messages += 1;
  drawings += list.filter(({ rows }) => rows).length;
  last = list[0];
  assert.equal(referee.orders('Ann', 1, list.length, ms + 100), null, `at ${ms}`);
}
assert.ok(messages > 80 && messages <= 160 && drawings < 90, `${messages} messages, ${drawings} drawings`);
assert.ok((last.go as number[])[0] > 18_000, 'nothing old');

// ── The programs in the guide work ──
const guide = readFileSync(new URL('../src/game/live-guide.md', import.meta.url), 'utf8');
const programs = [...guide.matchAll(/```js\n(.*?)```/gs)].map(([, code]) => code);
assert.equal(programs.length, 2);
const load = async (code: string) => (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default;

function stage(people: Person[]) {
  const things = new Map<number, ReturnType<LiveHost['live']>>();
  const orders: Record<string, unknown>[] = [];
  const mistakes: string[] = [];
  const host: LiveHost = {
    live(input, place) {
      const { name } = checkThing(input);
      const one = { id: things.size + 1, name, x: place.x ?? x, y: place.y ?? ground, width: 8, height: 8, look: 'start', hearts: 1, board: '' };
      things.set(one.id, one);
      return one;
    },
    order(id, order) {
      const { to: _to, ...rest } = order;
      checkOrder(rest, checkThing({ rows: ['w'] }));
      const one = things.get(id)!;
      const spot = (order.go ?? order.put) as number[] | undefined;
      if (spot) [one.x, one.y] = spot;
      orders.push({ name: one.name, ...order });
      return true;
    },
    end: (id) => void things.delete(id), things: () => [...things.values()], people: () => people,
    solid: (px, py) => P.isSolid(P.blockAt(world, Math.floor(px / TILE), Math.floor(py / TILE))), say: () => true,
  };
  return { things, orders, mistakes, program: startProgram(host, (text) => mistakes.push(text)) };
}
const person = (name: string, at: number): Person => ({ id: name, name, agent: false, me: name === 'Me', x: at, y: ground, vx: 0, vy: 0, hearts: 5 });

// Somebody runs after the ball until it's in.
const me = person('Me', x);
const match = stage([me]);
await (await load(programs[0]))(match.program.game);
assert.equal(match.things.size, 6);
const floor = [...match.things.values()].find(({ name }) => name === 'Goal')!.y;
for (let i = 0; i < 400 && !match.orders.some(({ say }) => say === 'GOAL!'); i++) {
  const football = [...match.things.values()].find(({ name }) => name === 'Ball')!;
  const away = P.deltaX(me.x, football.x);
  me.vx = Math.sign(away) * 82;
  me.x = P.wrapX(me.x + Math.max(-2, Math.min(2, away)));
  me.y = floor;
  await new Promise((done) => setTimeout(done, 25));
}
assert.deepEqual(match.mistakes, []);
assert.ok(match.orders.some(({ say }) => say === 'GOAL!') && match.orders.some(({ board }) => board === '1'), 'a goal');
match.program.stop();
assert.equal(match.things.size, 0, 'takes everything along');

const shop = stage([me]);
await (await load(programs[1]))(shop.program.game);
const used: Happened = { on: 'used', thing: { id: 1, name: 'Shopkeeper' }, player: person('Bo', x), word: '' };
for (let i = 0; i < 4; i++) shop.program.tell(used);
assert.deepEqual(shop.orders.map(({ say }) => say), ['Hello Bo! Come back a bit more often.', 'Hello Bo! Come back a bit more often.', 'For you, Bo!', 'Sold out!']);
shop.program.stop();

// Mistakes are told once, and a program that keeps failing ends.
const broken = stage([me]);
broken.program.game.make({ rows: ['w'] }, {});
broken.program.game.on('say', () => { throw new Error('Oops'); });
broken.program.game.on('say', async () => { throw new Error('Later'); });
for (let i = 0; i < 12; i++) broken.program.tell({ on: 'say', thing: null, player: null, word: 'x' });
await new Promise((done) => setTimeout(done, 5));
assert.ok(broken.things.size === 0 && broken.mistakes.length <= 3 && broken.mistakes[0] === 'Oops', broken.mistakes.join());

console.log('✓ Living things');
