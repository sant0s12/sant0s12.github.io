import assert from 'node:assert/strict';
import { classifyNetwork, guessPorts, sharedSalt } from '../src/game/punch.ts';
import { goodRelays, inOrder, packBundle, unpackBundle } from '../src/game/tunnel.ts';
import { parsePublicAddress, parseSwarmOffer } from '../src/game/swarm.ts';
import {
  CRATES,
  MAX_HP,
  WORLD,
  cleanText,
  crateSpot,
  delta,
  hits,
  makeBullet,
  makeRocket,
  packState,
  parseCoop,
  parseCrates,
  parseLaunch,
  parseRocketEnd,
  parseShot,
  parseState,
  rateLimiter,
  sideOf,
  spawnShip,
  stepBullet,
  stepRocket,
  stepShip,
  touches,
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
assert.ok(wild.vx <= 560 && wild.hp === MAX_HP && wild.kills === 0);

assert.equal(cleanText('  hi\n\u202Ethere  ', 20), 'hi there');
assert.equal(cleanText('x'.repeat(50), 10).length, 10);
assert.equal(cleanText({ toString: () => 'x' }, 10), '');

const allow = rateLimiter(2, 1000);
assert.deepEqual([allow(0), allow(1), allow(2), allow(1500)], [true, true, false, true]);

// Port guessing stays in range, skips known ports and starts with the nearest.
assert.deepEqual(guessPorts([5000], 4), [5001, 4999, 5002, 4998]);
assert.ok(guessPorts([65535, 1024], 50).every((port) => port >= 1024 && port <= 65535));
assert.deepEqual(
  parsePublicAddress('a=candidate:1 1 udp 1677729535 203.0.113.5 4242 typ srflx raddr 0.0.0.0 rport 0'),
  { ip: '203.0.113.5', port: 4242 },
);
assert.equal(parsePublicAddress('candidate:1 1 udp 2113937151 abc.local 4242 typ host'), null);

// Network check. Devices without NAT only list "host" addresses.
const found = (address: string, port: number, type: string) => `candidate:1 1 udp 2113937151 ${address} ${port} typ ${type}`;
const kindOf = (...lines: string[]) => classifyNetwork(lines).kind;
assert.equal(kindOf(found('abc.local', 5000, 'host')), 'blocked');
assert.equal(kindOf(found('192.168.1.4', 5000, 'host'), found('fd00::1', 5000, 'host')), 'blocked');
assert.equal(kindOf(found('203.0.113.5', 5000, 'host')), 'open');
assert.equal(kindOf(found('203.0.113.5', 5000, 'srflx'), found('203.0.113.5', 5001, 'srflx')), 'strict');
assert.deepEqual(classifyNetwork([found('2a02:1210::5', 5000, 'host')]), { kind: 'open', ipv6: true });

// Both sides agree on the salt, although Firefox orders the lines differently.
const chrome = 'v=0\r\na=ice-ufrag:ab\r\na=ice-pwd:cd\r\na=ice-options:trickle\r\n';
const safari = 'v=0\r\na=ice-ufrag:ef\r\na=ice-pwd:gh\r\n';
const firefox = 'v=0\r\na=ice-pwd:cd\r\na=ice-ufrag:ab\r\n';
assert.equal(sharedSalt(chrome, safari), sharedSalt(safari, firefox));
assert.notEqual(sharedSalt(chrome, safari), sharedSalt(chrome, chrome));

// A rocket turns around and catches a ship that sits still, even across the edge of the world,
// but can't catch up with one that flies away (until that one has gone around the world).
const chase = (vx: number, angle: number, seconds: number) => {
  const rocket = makeRocket({ id: 1, target: 'b', x: 1500, y: 800, angle }, 'a');
  const prey = { x: 200, y: 800 };
  for (let i = 0; i < seconds * 60 && rocket.life > 0; i++) {
    prey.x = (prey.x + vx / 60) % WORLD;
    stepRocket(rocket, prey, 1 / 60);
    if (touches(rocket, prey, 21)) return true;
  }
  return false;
};
assert.equal(chase(0, Math.PI, 7), true);
assert.equal(chase(330, 0, 3), false);
// A boost makes a ship faster, and wears off.
const racer = spawnShip();
const go = { turn: 0, thrust: 1, fire: false, heading: null };
const topSpeed = (seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) stepShip(racer, go, 1 / 60, 'a');
  return Math.hypot(racer.vx, racer.vy);
};
const normal = topSpeed(5);
racer.boost = 4;
assert.ok(topSpeed(3) > normal * 1.5);
assert.equal(parseState(packState(racer))?.boosting, true);
assert.ok(topSpeed(4) < normal * 1.05);
// Damage makes a ship slower, clumsier, and pull towards the dead engine.
const fly = (hp: number, weakSide: number, input: Partial<typeof go>) => {
  const damaged = Object.assign(spawnShip(), { hp, weakSide, angle: 0 });
  let turned = 0;
  let fastest = 0;
  for (let i = 0; i < 180; i++) {
    const before = damaged.angle;
    stepShip(damaged, { ...go, ...input }, 1 / 60, 'a');
    turned += delta2(before, damaged.angle);
    fastest = Math.max(fastest, Math.hypot(damaged.vx, damaged.vy));
  }
  return { turned, fastest };
};
const delta2 = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
assert.equal(fly(4, 1, {}).turned, 0);
assert.ok(fly(2, 1, {}).turned > 1 && fly(2, -1, {}).turned < -1);
assert.ok(fly(2, 1, { turn: -1 }).turned < -4, 'can steer against the pull');
assert.ok(fly(1, 1, { turn: -1 }).turned < -4);
assert.ok(fly(2, 1, {}).fastest < fly(3, 1, {}).fastest);
const spins = [4, 3, 1].map((hp) => fly(hp, 1, { turn: 1, thrust: 0 }).turned);
assert.ok(spins[0] > spins[1] && spins[1] > spins[2]);
assert.equal(sideOf({ x: 5, y: 5, angle: 0 }, { x: 5, y: WORLD - 5 }), -1);
assert.equal(sideOf({ x: 5, y: 5, angle: Math.PI }, { x: 5, y: WORLD - 5 }), 1);
for (const weakSide of [1, -1]) assert.equal(parseState(packState({ ...spawnShip(), weakSide }))?.weakSide, weakSide);
// Crates move somewhere else every round, spread over the whole world.
const spots = Array.from({ length: 400 }, (_, i) => crateSpot(i % CRATES, i));
assert.ok(spots.every((p) => p.x >= 0 && p.x < WORLD && p.y >= 0 && p.y < WORLD));
for (const quarter of [0, 1, 2, 3]) {
  const share = spots.filter((p) => (p.x < WORLD / 2 ? 0 : 1) + (p.y < WORLD / 2 ? 0 : 2) === quarter).length;
  assert.ok(share > 60 && share < 140, `quarter ${quarter} has ${share}`);
}
assert.deepEqual(parseLaunch([1, 5, 6, 0, 'b']), { id: 1, x: 5, y: 6, angle: 0, target: 'b' });
for (const bad of [null, [1, 5, 6, 0], [1, NaN, 6, 0, 'b'], [1, 5, 6, 0, 7], [1, 5, 6, 0, 'x'.repeat(65)]]) {
  assert.equal(parseLaunch(bad), null);
}
assert.equal(parseCrates(Array(CRATES).fill(1.5)), null);
assert.equal(parseCrates([1]), null);
assert.equal(parseRocketEnd(['a', 1, 'yes']), null);

assert.equal(parseCoop('ask', 4), 'ask');
assert.equal(parseCoop(3, 4), 3);
for (const bad of ['hug', 4, -1, 1.5, null, ['ask']]) assert.equal(parseCoop(bad, 4), null);

// Tunnel bundles survive a round trip, and come out once and in order.
const bundle = unpackBundle(packBundle(7, 1, 5, [new Uint8Array([1, 2]), new Uint8Array()]))!;
assert.deepEqual([bundle.number, bundle.flags, bundle.heard, bundle.messages.map((m) => m.length)], [7, 1, 5, [2, 0]]);
assert.equal(unpackBundle(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 9, 1])), null);
const relays = [{ bit: 1, delay: 90 }, { bit: 2, delay: 200 }, { bit: 4, delay: 3000 }, { bit: 8, delay: 50 }];
const bits = (heard: number) => goodRelays(relays, heard).map((relay) => relay.bit);
assert.deepEqual(bits(7), [1, 2]); // 8 isn't heard, 4 is slow
assert.deepEqual(bits(5), [1, 4]);
assert.deepEqual(bits(0), [1, 2, 4, 8]);
const order: number[] = [];
const sorter = inOrder<number>((item) => order.push(item), 20);
for (const n of [0, 2, 1, 1, 0, 4, 5]) sorter.add(n, n);
assert.deepEqual(order, [0, 1, 2]);
await new Promise((resolve) => setTimeout(resolve, 60)); // 3 never arrives
assert.deepEqual(order, [0, 1, 2, 4, 5]);

// Swarm offers come from other players: private targets and malformed data are refused.
const swarmOffer = { ufrag: 'abcd1234', pwd: 'a'.repeat(24), ip: '203.0.113.5', ports: [4242] };
assert.deepEqual(parseSwarmOffer(swarmOffer), swarmOffer);
for (const ip of ['10.0.0.1', '192.168.1.1', '127.0.0.1', '172.20.0.1', '169.254.1.1', '999.1.1.1', '1.1.1']) {
  assert.equal(parseSwarmOffer({ ...swarmOffer, ip }), null);
}
assert.equal(parseSwarmOffer({ ...swarmOffer, ufrag: 'ab\r\na=x' }), null);
assert.equal(parseSwarmOffer({ ...swarmOffer, ports: [80] }), null);

console.log('✓ Game rules');
