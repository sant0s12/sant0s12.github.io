/** Rules on planets: `pnpm test` */
import assert from 'node:assert/strict';
import { CREATURES, checkCreature } from '../src/game/creations.ts';
import * as P from '../src/game/planets.ts';

let seed = 1;
const random = () => ((seed = Math.imul(seed, 48271) & 0x7fffffff) || 1) / 0x7fffffff;
const dt = 1 / 60;

// ── Worlds ──
P.PLANETS.forEach((planet, i) => {
  const world = P.buildWorld(i);
  assert.deepEqual(world, P.buildWorld(i), 'everyone gets the same world');
  assert.ok(world.chests.length >= 5, `${planet.name} has chests`);
  assert.ok(world.blocks.includes(P.ORE));
  for (const pad of world.pads) {
    const y = world.ground[pad] * P.TILE;
    for (let dx = -P.PAD; dx <= P.PAD; dx++) {
      const index = world.ground[pad] * P.COLUMNS + P.wrapColumn(pad + dx);
      assert.ok(P.isSolid(world.blocks[index]), 'ships stand on solid ground');
      assert.equal(P.breakBlock(world, index), P.AIR, "which can't be dug away");
    }
    assert.ok(!P.isBlocked(world, pad * P.TILE + 4, y, 30, 30), `room for a ship on ${planet.name}`);
  }
  for (const spot of [...world.chests, world.relic]) {
    assert.ok(!P.isBlocked(world, spot.x, spot.y, 6, 6), 'chests and relics are not inside rock');
    assert.ok(P.isBlocked(world, spot.x, spot.y + 4, 2, 4), 'and stand on something');
  }
});

// ── Digging ──
{
  const world = P.buildWorld(1);
  const column = world.pads[0] + 12;
  const index = world.ground[column] * P.COLUMNS + column;
  assert.ok(P.crack(world, index, 1), 'soil breaks with one shot');
  assert.equal(P.breakBlock(world, index), P.TOP);
  assert.equal(P.breakBlock(world, index), P.AIR, 'only once');
  assert.deepEqual(world.edits.get(index), { block: P.AIR, changes: 1 });
  const core = (P.ROWS - 1) * P.COLUMNS;
  assert.equal(P.crack(world, core, 99), false, 'the core never breaks');
  const crater = P.blastBlocks(world, column * P.TILE, world.ground[column] * P.TILE + 20, P.BLAST_RADIUS);
  assert.ok(crater.length > 15 && crater.length < 60);
}

// ── Pilots ──
{
  const world = P.buildWorld(1);
  const pad = world.pads[2];
  const floor = world.ground[pad] * P.TILE;
  const make = () => P.makePilot(pad * P.TILE + 4, floor);
  const run = (pilot: P.Pilot, seconds: number, input: P.PilotInput) => {
    let highest = pilot.y;
    for (let t = 0; t < seconds; t += dt) {
      P.stepPilot(world, pilot, input, dt);
      highest = Math.min(highest, pilot.y);
    }
    return highest;
  };
  const still = make();
  run(still, 1, { move: 0, up: false });
  assert.equal(still.y, floor);
  assert.ok(still.grounded);
  const walker = make();
  run(walker, 0.4, { move: 1, up: false });
  assert.ok(walker.x > still.x + 20, 'walks');
  const jumper = make();
  run(jumper, 0.1, { move: 0, up: false });
  const hop = floor - run(jumper, 0.05, { move: 0, up: true });
  const flight = floor - run(jumper, 1.4, { move: 0, up: true });
  assert.ok(flight > 60 && flight < 200, `the jetpack lifts ${flight}, not forever (${hop})`);
  let lowest = 1;
  for (let step = 0; step < 90; step++) {
    P.stepPilot(world, jumper, { move: 0, up: true }, dt);
    lowest = Math.min(lowest, jumper.fuel);
  }
  assert.equal(lowest, 0, 'the fuel runs out');
}

// Nobody gets stuck in rock or falls out of the world, whatever they press.
P.PLANETS.forEach((_, i) => {
  const world = P.buildWorld(i);
  for (let round = 0; round < 6; round++) {
    const pilot = P.makePilot(world.pads[round] * P.TILE + 4, world.ground[world.pads[round]] * P.TILE);
    let input = { move: 1, up: false };
    for (let step = 0; step < 4000; step++) {
      if (step % 40 === 0) input = { move: Math.floor(random() * 3) - 1, up: random() < 0.4 };
      P.stepPilot(world, pilot, input, dt);
      assert.ok(!P.isBlocked(world, pilot.x, pilot.y, pilot.width, pilot.height), `stuck at ${pilot.x}, ${pilot.y}`);
      assert.ok(pilot.x >= 0 && pilot.x < P.LENGTH && pilot.y < P.ROWS * P.TILE);
      if (step % 15 === 0) {
        const zap = P.makeZap(pilot.x, pilot.y - 7, random() * 7, P.STRONG, 'me');
        while (zap.life > 0) for (const index of P.stepZap(world, zap, dt)) if (P.crack(world, index, 2)) P.breakBlock(world, index);
      }
    }
  }
});

// ── Creatures ──
P.PLANETS.forEach((_, i) => {
  const world = P.buildWorld(i);
  const prey = { x: world.pads[1] * P.TILE, y: world.ground[world.pads[1]] * P.TILE };
  for (const type of [P.SLIME, P.CRAWLER, P.FLYER, P.HUNTER]) {
    let found = 0;
    let closer = 0;
    for (let round = 0; round < 8; round++) {
      const den = P.findDen(world, prey, type, random);
      if (!den) continue;
      found += 1;
      const mob = P.makeMob(1, type, den.x, den.y);
      const start = Math.hypot(P.deltaX(mob.x, prey.x), mob.y - prey.y);
      let nearest = start;
      for (let step = 0; step < 60 * 14; step++) {
        P.stepMob(world, mob, prey, dt, random);
        assert.ok(!P.isBlocked(world, mob.x, mob.y, mob.width, mob.height), `${P.MOBS[type].name} is stuck`);
        nearest = Math.min(nearest, Math.hypot(P.deltaX(mob.x, prey.x), mob.y - prey.y));
      }
      if (nearest < start * 0.6) closer += 1;
    }
    assert.ok(found >= 5, `room for ${P.MOBS[type].name} on ${P.PLANETS[i].name}: ${found}`);
    assert.ok(closer >= 1, `${P.MOBS[type].name} finds its prey on ${P.PLANETS[i].name}`);
  }
  const guardian = P.makeMob(2, P.GUARDIAN, world.relic.x, world.relic.y - 40);
  const near = { x: world.relic.x - 60, y: world.relic.y };
  let shots = 0;
  for (let step = 0; step < 600; step++) shots += P.stepMob(world, guardian, near, dt, random).length;
  assert.ok(shots > 9, 'the Guardian shoots');
  assert.ok(Math.abs(P.deltaX(world.relic.x, guardian.x)) < 100, 'and stays with its relic');
});

// ── Messages ──
{
  const pilot: P.RemotePilot = {
    planet: 2, x: 100.5, y: 200, vx: 30, vy: -20, aim: 1.5, hp: 4, kills: 3, jetting: true, grounded: false,
    aboard: false, golden: true, safe: false, leads: true, shipX: 300, shipHeight: 0,
  };
  assert.deepEqual(P.parsePilot(P.packPilot(pilot)), pilot);
  const packed = P.packPilot(pilot);
  for (const bad of [null, 'x', [], packed.slice(1), [9, ...packed.slice(1)], [0.5, ...packed.slice(1)], [NaN, ...packed.slice(1)]]) {
    assert.equal(P.parsePilot(bad), null);
  }
  assert.ok(P.parsePilot([0, 1e9, 1e9, 1e9, 1e9, 0, 99, -5, 0, -1e9, 1e9])!.x < P.LENGTH);
  assert.ok(P.parseZap([1, 5, 5, 0, P.BOMB]));
  assert.equal(P.parseZap([1, 5, 5, 0, 7]), null);
  const edits = [{ index: 5000, block: P.PAINT + 3, changes: 1 }, { index: 5001, block: P.AIR, changes: 2 }];
  assert.deepEqual(P.parseEdits(P.packEdits(1, edits)), { planet: 1, edits });
  for (const bad of [[1, -1, 0, 1], [1, P.COLUMNS * P.ROWS, 0, 1], [1, 5, P.STONE, 1], [1, 5, 0, 0], [1, 5, 0], [1, 5, 24, 1], [1, ...Array(3 * (P.MAX_EDITS + 1)).fill(1)]]) {
    assert.equal(P.parseEdits(bad), null, `${bad.slice(0, 4)}`);
  }
  const mobs = [P.makeMob(7, P.SLIME, 10, 20), P.makeMob(8, P.GUARDIAN, 30, 40)];
  assert.equal(P.parseMobs(P.packMobs(3, mobs))!.mobs[1].type, P.GUARDIAN);
  assert.deepEqual(P.parseMobs([3]), { planet: 3, mobs: [] });
  assert.equal(P.parseMobs([3, 1, 99, 0, 0, 0, 0]), null);
  assert.equal(P.parseMobs([3, 1]), null);
  assert.ok(P.parseMobEnd([1, 7, P.SLIME, 5, 5]));
  assert.equal(P.parseMobEnd([1, 7, 42, 5, 5]), null);
}

// ── Building ──
{
  const [a, b] = [P.buildWorld(0), P.buildWorld(0)];
  const free = [...a.blocks.keys()].filter((index) => P.canBuild(a, index));
  assert.ok(free.length > 2000, 'room to build');
  assert.ok(!P.build(a, (a.ground[a.pads[0]] - 1) * P.COLUMNS + a.pads[0], 3), 'landing places stay free');
  // Two players change the same blocks at the same time, and hear of it in a different order.
  const spots = free.slice(500, 520);
  const sent: [P.World, number][] = [];
  for (let round = 0; round < 400; round++) {
    const world = random() < 0.5 ? a : b;
    const index = spots[Math.floor(random() * spots.length)];
    if (world.blocks[index] === P.AIR ? P.build(world, index, Math.floor(random() * P.PAINTS)) : P.breakBlock(world, index)) sent.push([world === a ? b : a, index]);
    if (random() < 0.3) {
      for (const [other, at] of sent.splice(0).reverse()) P.applyEdit(other, at, (other === a ? b : a).edits.get(at)!);
    }
  }
  for (const [other, at] of sent) P.applyEdit(other, at, (other === a ? b : a).edits.get(at)!);
  for (const index of spots) {
    P.applyEdit(a, index, b.edits.get(index) ?? { block: P.AIR, changes: 1 });
    P.applyEdit(b, index, a.edits.get(index) ?? { block: P.AIR, changes: 1 });
    assert.equal(a.blocks[index], b.blocks[index], 'both end up with the same');
  }
  const wall = free[700];
  P.build(a, wall, 0);
  assert.ok(P.isBuilt(a.blocks[wall]) && P.crack(a, wall, 1), 'one shot breaks it');
}

// ── Creatures that players made ──
for (const design of [...CREATURES, { ...CREATURES[0], moves: 'hops' }]) {
  const creature = checkCreature(design);
  const world = P.buildWorld(1);
  const prey = { x: world.pads[1] * P.TILE + 90, y: world.ground[world.pads[1]] * P.TILE };
  const home = { x: world.pads[1] * P.TILE, y: prey.y };
  const mob = P.makeMob(9, P.CUSTOM, home.x, home.y, { creature, owner: 'me', ...home });
  let shots = 0;
  for (let step = 0; step < 900; step++) {
    shots += P.stepMob(world, mob, prey, dt, random).length;
    assert.ok(mob.made && mob.type === P.CUSTOM);
    assert.ok(!P.isBlocked(world, mob.x, mob.y, mob.width, mob.height), `${creature.name} is stuck`);
  }
  assert.equal(shots > 0, creature.shoots > 0, `${creature.name} shoots`);
}
{
  const world = P.buildWorld(0);
  const y = world.ground[world.pads[0]] * P.TILE;
  const pile = [1, 2, 3].map((id) => P.makeMob(id, P.CRAWLER, world.pads[0] * P.TILE, y));
  for (let step = 0; step < 300; step++) P.spreadMobs(world, pile, dt);
  const xs = pile.map(({ x }) => x).sort((one, two) => one - two);
  assert.ok(xs[1] - xs[0] > 6 && xs[2] - xs[1] > 6, `they make room: ${xs}`);
}

console.log('✓ Planet rules');
