/** Finding a way on planets and in space: `pnpm test` */
import assert from 'node:assert/strict';
import * as P from '../src/game/planets.ts';
import * as S from '../src/game/sim.ts';
import { Walker, isAt, steerShip, type Box } from '../src/game/route.ts';

const { TILE } = P;
const DT = 1 / 60;
const many = process.argv.includes('--many');

/** Plays it like the game does: 20 decisions a second, and shots that break blocks */
function walk(world: P.World, from: { x: number; y: number }, goal: Box, reach: number, tank = P.FUEL[0]) {
  const pilot = P.makePilot(from.x, from.y);
  const walker = new Walker();
  let zaps: P.Zap[] = [];
  let steps = { move: 0, up: false, fire: false, aim: null as number | null };
  let burnt = 0;
  for (let tick = 0; tick < 90 * 60; tick++) {
    if (tick % 3 === 0) {
      const next = walker.next({ world, things: [], tank, power: 1 }, pilot, goal, reach, tick * DT * 1000);
      if (typeof next === 'string') return { result: next, seconds: tick * DT, burnt, pilot };
      steps = next;
    }
    P.stepPilot(world, pilot, steps, DT, tank);
    if (P.inLava(world, pilot)) burnt += DT;
    if (steps.fire && steps.aim !== null && pilot.cooldown <= 0) {
      pilot.cooldown = 0.21;
      zaps.push(P.makeZap(pilot.x, pilot.y - 7, steps.aim, P.PLAIN, 'me'));
    }
    for (const zap of zaps) for (const index of P.stepZap(world, zap, DT)) if (P.crack(world, index, 1)) world.blocks[index] = P.AIR;
    zaps = zaps.filter(({ life }) => life > 0);
  }
  return { result: 'late', seconds: 90, burnt, pilot };
}

let seed = 7;
const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
/** Somewhere to stand, in caves too */
function somewhere(world: P.World) {
  for (;;) {
    const [column, row] = [Math.floor(random() * P.COLUMNS), 20 + Math.floor(random() * 75)];
    const spot = { x: column * TILE + 4, y: (row + 1) * TILE };
    if (!P.isBlocked(world, spot.x, spot.y, 7, 14) && P.isSolid(P.blockAt(world, column, row + 1)) && !P.inLava(world, { ...spot } as never)) return spot;
  }
}
const small = (spot: { x: number; y: number }): Box => ({ ...spot, width: 10, height: 10 });

let [tries, there, seconds] = [0, 0, 0];
const failed: string[] = [];
for (let planet = 0; planet < 4; planet++) {
  for (let i = 0; i < (many ? 40 : 7); i++) {
    const world = P.buildWorld(planet);
    const ship = { x: world.pads[0] * TILE, y: world.ground[world.pads[0]] * TILE };
    const from = i % 2 ? somewhere(world) : ship;
    // Out of caves back to the ship, to the relic, and all over the place
    const goal = i % 7 === 6 ? small(world.relic) : i % 4 === 1 ? small(ship) : small(somewhere(world));
    const { result, seconds: took, burnt, pilot } = walk(world, from, goal, 6);
    tries += 1;
    seconds += took;
    if (result === 'there' && isAt(pilot, goal, 6) && burnt < 0.4) there += 1;
    else failed.push(`${P.PLANETS[planet].name} ${Math.round(from.x)},${from.y} to ${Math.round(goal.x)},${goal.y}: ${result}, ${took.toFixed(0)} s, in lava ${burnt.toFixed(1)} s, at ${Math.round(pilot.x)},${Math.round(pilot.y)}`);
  }
}
if (many) console.log(there, 'of', tries, (seconds / tries).toFixed(1), 's each', failed.join('\n'));
assert.ok(there >= tries * 0.9, `${there} of ${tries}\n${failed.join('\n')}`);

// In space: gets there, stops, and doesn't circle around it.
for (const [vx, vy] of [[0, 0], [300, 0], [-200, 250], [0, -330]]) {
  const ship = S.spawnShip();
  Object.assign(ship, { x: 200, y: 200, vx, vy, angle: 1 });
  const goal = { x: 900, y: 700 };
  let arrived = -1;
  for (let tick = 0; tick < 900; tick++) {
    const [dx, dy] = [S.delta(ship.x, goal.x), S.delta(ship.y, goal.y)];
    const { heading, thrust } = steerShip(ship, dx, dy);
    S.stepShip(ship, { turn: 0, thrust, heading, fire: false }, DT, 'me');
    if (arrived < 0 && Math.hypot(dx, dy) < 40) arrived = tick * DT;
  }
  assert.ok(arrived > 0 && arrived < 8 && Math.hypot(S.delta(ship.x, goal.x), S.delta(ship.y, goal.y)) < 45, `stops at the goal, ${arrived}`);
}

console.log('✓ Finding a way');
