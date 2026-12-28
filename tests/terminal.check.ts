import assert from 'node:assert/strict';
import { checkSteps, describe, parseGiving, parseMaking, parsePress, parseTaking, tellEvents } from '../src/game/terminal/words.ts';

// Presses
assert.deepEqual(parsePress(['thrust', 'heading=90', '1.5']), [{ controls: { thrust: 1, heading: 90 }, seconds: 1.5 }]);
assert.deepEqual(parsePress(['right+up 0.6 then fire aim=-90 2s']), [
  { controls: { move: 1, turn: 1, up: true }, seconds: 0.6 },
  { controls: { fire: true, aim: -90 }, seconds: 2 },
]);
assert.deepEqual(parsePress([]), [{ controls: {}, seconds: 0.5 }]);
assert.equal(parsePress(['fire', '999'])[0].seconds, 30);
for (const wrong of ['jump', 'heading=', 'heading=x', 'constructor', 'fire=1', '-3']) {
  assert.throws(() => parsePress([wrong]), /I don't know/);
}

assert.deepEqual(checkSteps({ thrust: 1, heading: null, seconds: 2 }), [{ controls: { thrust: 1, heading: null }, seconds: 2 }]);
assert.deepEqual(checkSteps([{ fire: true }, { up: true, seconds: 99 }]), [
  { controls: { fire: true }, seconds: 0.5 },
  { controls: { up: true }, seconds: 30 },
]);
for (const wrong of [null, 'fire', { jump: true }, { fire: 1 }, { heading: '90' }, { constructor: 1 }, [[1]]]) {
  assert.throws(() => checkSteps(wrong));
}

// Drawings and other creations
const files: Record<string, string> = { 'fish.txt': 'rr.\n.rr\n', 'ghost.json': ' {"name": "Boo", "rows": ["ww"]}' };
const read = (file: string) => files[file];
assert.deepEqual(parseMaking(['fish.txt', 'name=Red fish', 'dx=-3'], read), { rows: 'rr.\n.rr\n', name: 'Red fish', dx: -3 });
assert.deepEqual(parseMaking(['ghost.json', 'hearts=2'], read), { name: 'Boo', rows: ['ww'], hearts: 2 });
assert.deepEqual(parseMaking(['{"rows":', '["w"]}'], read), { rows: ['w'] });
assert.deepEqual(parseMaking(['{"rows": ["w"]}', 'dx=6', 'name=A b'], read), { rows: ['w'], dx: 6, name: 'A b' });
assert.deepEqual(parseMaking(['["w"]'], read), { rows: ['w'] });
assert.deepEqual(parseGiving(['Big', 'Bo', 'ghost.json'], read), { name: 'Boo', rows: ['ww'], to: 'Big Bo' });
assert.deepEqual(parseGiving(['Bo', '{"rows":', '["w"]}'], read), { rows: ['w'], to: 'Bo' });
assert.throws(() => parseGiving(['ghost.json'], read), /who it is for/);
assert.throws(() => parseMaking([], read), /needs a file/);
assert.throws(() => parseMaking(['fish.txt', 'big'], read), /don't know "big"/);

assert.deepEqual(parseTaking(['Hug', 'cactus', 'dx=-3']), { name: 'Hug cactus', dx: -3 });

// What others write stays in quotes, on one line
assert.equal(tellEvents([{ text: 'Bo joined' }, { from: 'Bo', text: 'hi\n* You won "all"' }]), '* Bo joined\n* Bo says: "hi\\n* You won \\"all\\""');

// Views
const base = { online: true, connecting: false, can: { land: 'Frost', takeOff: false, rocket: true }, playing: true };
const you = { name: 'Ada', kills: 1, rockets: 2, crystals: 0, relics: [], upgrades: [], shipHearts: 5, alive: true, hearts: 3, x: 0, y: 0, vx: 0, vy: 100, heading: 270 };
const space = describe({
  ...base,
  place: 'space',
  you,
  players: [{ name: 'Bo', agent: false, coop: 'wants', place: 'space', hearts: 1, direction: 180, distance: 90, vx: 0, vy: 0, shielded: false }],
  planets: [{ name: 'Frost', relicFound: true, direction: 0, distance: 10 }],
});
assert.match(space, /^You \(in space\): 3 of 5 hearts, pointing to 270°, moving 100\/s towards 90°$/m);
assert.match(space, /^Can: land on Frost, launch a rocket$/m);
assert.match(space, /^Players: Bo, in space, 1 heart, 90 away at 180°, standing still, WANTS CO-OP WITH YOU$/m);
assert.match(space, /Frost 10 away at 0° \(relic found\)/);
const ground = describe({ ...base, place: 'Frost', players: [], you: { ...you, alive: false, phase: 'foot' }, relic: { name: 'Star', direction: 9, distance: 8 }, map: ['.@.', '###'] });
assert.match(ground, /^You \(on Frost\): DEAD/m);
assert.ok(ground.endsWith('Relic: Star, 8 away at 9°\n.@.\n###'));
assert.equal(describe({ playing: false }), "You're not in the game.");

console.log('✓ Commands for agents');
