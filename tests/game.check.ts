import assert from 'node:assert/strict';
import { classifyNetwork, guessPorts, sharedSalt } from '../src/game/punch.ts';
import { goodRelays, inOrder, packBundle, unpackBundle } from '../src/game/tunnel.ts';
import { parsePublicAddress, parseSwarmOffer } from '../src/game/swarm.ts';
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
