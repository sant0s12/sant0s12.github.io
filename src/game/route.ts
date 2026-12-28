/**
 * Finds a way for agents who say where they want to go. They only see a small map
 * and think slowly, while people find their way with their eyes. On planets it
 * walks, flies with the jetpack and digs. Nothing here knows about the page.
 */
import {
  AIR, BRICK, COLUMNS, LAVA, ROWS, STONE, ORE, TILE, blockAt, deltaX, inLava, isSolid, wrapColumn, wrapX,
  type Pilot, type World,
} from './planets.ts';

/** `y` is the bottom, like for everything that stands somewhere */
export type Box = { x: number; y: number; width: number; height: number };
export type Steps = { move: number; up: boolean; fire: boolean; aim: number | null };
type Point = { x: number; y: number };
/** `cells` have to be free to get there. */
type Step = Point & { column: number; row: number; stands: boolean; cells: number[] };

const RUN = 82;
/** How far up one tank gets us, in half blocks, with something to spare */
const climbOf = (tank: number) => Math.min(60, Math.floor(tank * 40));
const BUCKET = 6;
const MOST_NODES = 260_000;

const cellAt = (column: number, row: number) => row * COLUMNS + wrapColumn(column);
const middleOf = (cell: number): Point => ({ x: (cell % COLUMNS) * TILE + TILE / 2, y: Math.floor(cell / COLUMNS) * TILE + TILE / 2 });

/** Whether we are there: touching it, or as close as `reach` */
export const isAt = (body: Point, goal: Box, reach: number) =>
  Math.abs(deltaX(body.x, goal.x)) <= goal.width / 2 + reach && body.y >= goal.y - goal.height - reach && body.y - 14 <= goal.y + reach;

export type Ground = {
  world: World;
  /** Solid things of players. Nobody digs through those. */
  things: Box[];
  tank: number;
  power: number;
  /** Places that didn't work out, and what trying them again costs */
  tried?: Map<number, number>;
};

/** The fastest way there. Null if there is none, `partial` if it only gets closer. */
export function findRoute({ world, things, tank, power, tried }: Ground, from: Point, goal: Box, reach: number): { steps: Step[]; partial: boolean } | null {
  const taken = new Set<number>();
  for (const box of things) {
    for (let row = Math.floor((box.y - box.height) / TILE); row <= Math.floor((box.y - 1) / TILE); row++) {
      for (let column = Math.floor((box.x - box.width / 2) / TILE); column <= Math.floor((box.x + box.width / 2 - 1) / TILE); column++) taken.add(cellAt(column, row));
    }
  }
  /** Seconds to make room there */
  const room = (column: number, row: number) => {
    if (row < 0) return 0;
    if (row >= ROWS) return Infinity;
    const cell = cellAt(column, row);
    if (taken.has(cell)) return Infinity;
    const block = world.blocks[cell];
    if (block === AIR) return 0;
    if (block === LAVA || world.fixed.has(cell) || (!isSolid(block))) return block === LAVA || isSolid(block) ? Infinity : 0;
    if (block > LAVA) return block === LAVA + 1 ? Infinity : 4; // somebody built that
    return 0.12 + Math.ceil((block === BRICK ? 3 : block === STONE || block === ORE ? 2 : 1) / power) * 0.22;
  };
  const stands = (column: number, row: number) => row + 1 >= ROWS || (row + 1 >= 0 && (isSolid(blockAt(world, column, row + 1)) || taken.has(cellAt(column, row + 1))));
  const hot = (column: number, row: number) => {
    for (let down = 1; down <= 5; down++) {
      const block = blockAt(world, column, row + down);
      if (block === LAVA) return 1.2;
      if (isSolid(block)) return 0;
    }
    return 0;
  };

  const most = climbOf(tank);
  const height = ROWS + 8;
  type Node = { column: number; row: number; climb: number; cost: number; from: Node | null; cells: number[]; side: number; stands: boolean };
  const keyOf = (column: number, row: number, climb: number) => (((row + 8) * COLUMNS + wrapColumn(column)) * 16) + Math.floor(climb / BUCKET);
  const best = new Float32Array(height * COLUMNS * 16).fill(Infinity);
  // A binary heap by cost and what's left
  const heap: { node: Node; rank: number }[] = [];
  const push = (node: Node, rank: number) => {
    let i = heap.push({ node, rank }) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heap[up].rank <= heap[i].rank) break;
      [heap[up], heap[i]] = [heap[i], heap[up]];
      i = up;
    }
  };
  const pop = () => {
    const [top] = heap;
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) {
        let small = i;
        for (const child of [2 * i + 1, 2 * i + 2]) if (child < heap.length && heap[child].rank < heap[small].rank) small = child;
        if (small === i) break;
        [heap[small], heap[i]] = [heap[i], heap[small]];
        i = small;
      }
    }
    return top.node;
  };
  const left = (column: number, row: number) => {
    const dx = Math.max(0, Math.abs(deltaX(column * TILE + 4, goal.x)) - goal.width / 2 - reach);
    const dy = Math.max(0, goal.y - goal.height - reach - (row + 1) * TILE, (row + 1) * TILE - 14 - goal.y - reach);
    return Math.max(dx / 82, dy / 150) + Math.min(dx, dy) / 400;
  };

  const start: Node = { column: Math.floor(from.x / TILE), row: Math.floor((from.y - 1) / TILE), climb: 0, cost: 0, from: null, cells: [], side: 0, stands: false };
  start.stands = stands(start.column, start.row);
  if (!start.stands) start.climb = Math.floor(most / 2);
  push(start, 0);
  best[keyOf(start.column, start.row, start.climb)] = 0;
  let closest = { node: start, far: left(start.column, start.row) };
  let found: Node | null = null;

  const go = (node: Node, column: number, row: number, needs: [number, number][], seconds: number, effort: number, side = 0) => {
    if (row < -6 || row >= ROWS) return;
    let cost = seconds;
    const cells: number[] = [];
    for (const [c, r] of needs) {
      const digging = room(c, r);
      if (digging === Infinity) return;
      if (digging) cells.push(cellAt(c, r));
      cost += digging;
    }
    const lands = stands(column, row);
    // Digging in the air costs fuel, too.
    const climb = lands ? 0 : node.climb + effort + (node.stands ? 0 : Math.ceil(cells.length * 8));
    if (climb > most && effort > 0) return;
    cost += node.cost + hot(column, row) + (tried?.get(cellAt(column, Math.max(0, row))) ?? 0);
    const key = keyOf(column, row, Math.min(climb, most));
    if (cost >= best[key] - 1e-6) return;
    best[key] = cost;
    push({ column: wrapColumn(column), row, climb: Math.min(climb, most), cost, from: node, cells, side, stands: lands }, cost + left(column, row));
  };

  for (let count = 0; heap.length && count < MOST_NODES; count++) {
    const node = pop();
    const { column: c, row: r } = node;
    if (node.cost > best[keyOf(c, r, node.climb)] + 1e-6) continue;
    const far = left(c, r);
    if (far < closest.far) closest = { node, far };
    if (isAt({ x: c * TILE + 4, y: (r + 1) * TILE }, goal, reach)) {
      if (node.stands || node.side === 9) {
        found = node;
        break;
      }
      // Somewhere to stand is better, if there is something close.
      push({ ...node, side: 9, cost: node.cost + 2, from: node.from }, node.cost + 2);
      best[keyOf(c, r, node.climb)] = Math.max(best[keyOf(c, r, node.climb)], node.cost + 2);
    }
    for (const way of [-1, 1]) {
      go(node, c + way, r, [[c + way, r], [c + way, r - 1]], 0.1, node.stands ? 1 : 2);
      if (node.stands) go(node, c + way, r - 1, [[c, r - 2], [c + way, r - 1], [c + way, r - 2]], 0.12, 2);
      if (!room(c + way, r - 1) && !room(c + way, r) && !room(c + way, r + 1)) go(node, c + way, r + 1, [], 0.1, 0);
      // Two columns wide, or it's too tight to get through
      go(node, c, r - 1, [[c, r - 1], [c, r - 2], [c + way, r - 1], [c + way, r - 2]], 0.075, 2, way);
      go(node, c, r + 1, [[c, r + 1], [c + way, r + 1]], 0.06, 0, way);
    }
  }

  const last = found ?? closest.node;
  if (!found && last === start) return null;
  const steps: Step[] = [];
  for (let node: Node | null = last; node; node = node.from) {
    steps.push({ column: node.column, row: node.row, x: wrapX(node.column * TILE + 4 + (Math.abs(node.side) === 1 ? node.side * 3 : 0)), y: (node.row + 1) * TILE, stands: node.stands, cells: node.cells });
  }
  return { steps: steps.reverse(), partial: !found };
}

const clamp = (value: number, most: number) => Math.max(-most, Math.min(most, value));

/** Follows a route, and looks for another one when something is in the way. */
export class Walker {
  #steps: Step[] = [];
  #at = 0;
  #goal: Point | null = null;
  #partial = false;
  #tried = new Map<number, number>();
  /** When we last got somewhere */
  #progress = 0;
  #failures = 0;
  #resting = false;

  /** What to press now, or why it's over */
  next(ground: Omit<Ground, 'tried'>, pilot: Pilot, goal: Box, reach: number, now: number, fixed: Box[] = []): Steps | 'there' | 'stuck' {
    const { world, tank } = ground;
    if (isAt(pilot, goal, reach)) return 'there';
    const moved = !this.#goal || Math.hypot(deltaX(this.#goal.x, goal.x), this.#goal.y - goal.y) > 20;
    if (moved && now - this.#progress > 400 || !this.#steps.length) this.#plan(ground, pilot, goal, reach, now);
    if (now - this.#progress > 2600) {
      if (++this.#failures > 7) return 'stuck';
      const next = this.#steps[Math.min(this.#at + 1, this.#steps.length - 1)];
      if (next) for (const row of [next.row - 1, next.row]) this.#tried.set(cellAt(next.column, Math.max(0, row)), 3 * this.#failures);
      this.#plan(ground, pilot, goal, reach, now);
    }
    if (!this.#steps.length) return 'stuck';

    // Where on the way we are
    for (let i = Math.min(this.#steps.length - 1, this.#at + 8); i > this.#at; i--) {
      const { x, y, stands, cells } = this.#steps[i];
      if (Math.abs(deltaX(pilot.x, x)) > 5 || Math.abs(pilot.y - y) > (stands ? 3 : 6) || this.#steps.slice(this.#at + 1, i + 1).some((step) => step.cells.some((cell) => isSolid(world.blocks[cell]))) || (cells.length && !stands && pilot.grounded && y < pilot.y - 3)) continue;
      this.#at = i;
      this.#progress = now;
      this.#failures = Math.max(0, this.#failures - 0.1);
      break;
    }
    if (this.#at >= this.#steps.length - 1) {
      if (this.#partial && this.#failures > 1) return 'stuck';
      if (this.#partial) this.#failures += 1;
      this.#plan(ground, pilot, goal, reach, now);
      if (this.#steps.length < 2) return this.#partial || !this.#steps.length ? 'stuck' : { move: clamp(deltaX(pilot.x, goal.x) / 8, 1), up: false, fire: false, aim: null };
    }
    const next = this.#steps[this.#at + 1];
    const here = this.#steps[this.#at];
    // Fell off, or was thrown somewhere else
    if (Math.abs(deltaX(pilot.x, next.x)) > 34 || pilot.y - next.y > 60 || next.y - pilot.y > 60) {
      this.#plan(ground, pilot, goal, reach, now);
      return { move: 0, up: inLava(world, pilot), fire: false, aim: null };
    }

    // Dig from where we stand, as far as we'll fly.
    let aim: number | null = null;
    const eye = { x: pilot.x, y: pilot.y - 7 };
    let digsNext = false;
    for (let i = this.#at + 1; i < Math.min(this.#steps.length, this.#at + (pilot.grounded ? 22 : 4)); i++) {
      const step = this.#steps[i];
      for (const cell of step.cells) {
        if (!isSolid(world.blocks[cell])) continue;
        if (i <= this.#at + 1) digsNext = true;
        const spot = middleOf(cell);
        if (aim !== null || !this.#hits(world, eye, spot, cell) || fixed.some((box) => passes(eye, spot, box))) continue;
        aim = Math.atan2(spot.y - eye.y, deltaX(eye.x, spot.x));
      }
      if (step.stands && i > this.#at + 2) break;
    }
    const digs = aim !== null;
    if (digs) this.#progress = Math.max(this.#progress, now - 1500);

    // A full tank before a long way up
    let climbs = 0;
    for (let i = this.#at + 1; i < this.#steps.length && !this.#steps[i].stands; i++) climbs = Math.max(climbs, here.y - this.#steps[i].y);
    if (pilot.grounded && climbs > 24 && pilot.fuel < tank * 0.97) this.#resting = true;
    if (pilot.fuel >= tank * 0.97 || !pilot.grounded) this.#resting = false;
    if (this.#resting) this.#progress = Math.max(this.#progress, now - 1500);

    const waits = this.#resting || (digs && pilot.grounded && (digsNext || climbs > 8));
    const dx = deltaX(pilot.x, next.x);
    const later = this.#steps[Math.min(this.#steps.length - 1, this.#at + 3)];
    const goesOn = Math.sign(deltaX(next.x, later.x)) === Math.sign(dx) && Math.abs(deltaX(next.x, later.x)) > 10;
    const wanted = waits && Math.abs(dx) < 9 && !(next.y > pilot.y && Math.abs(dx) > 2) ? 0 : digsNext && Math.abs(next.y - pilot.y) < 5 ? clamp(dx * 5, 25) : goesOn ? Math.sign(dx) * RUN : clamp(dx * 7, RUN);
    const soon = pilot.y + pilot.vy * 0.09;
    const rises = next.y < pilot.y - 2;
    // Single steps up are walked.
    const walksUp = pilot.grounded && next.stands && here.stands && pilot.y - next.y <= TILE + 1;
    const up = inLava(world, pilot) || (!waits && !walksUp && (rises ? soon > next.y - 3 : !pilot.grounded && !next.stands && soon > next.y + 1));
    return { move: clamp((wanted - pilot.vx * 0.5) / (RUN * 0.5), 1), up, fire: digs, aim };
  }

  #plan(ground: Omit<Ground, 'tried'>, pilot: Pilot, goal: Box, reach: number, now: number) {
    const route = findRoute({ ...ground, tried: this.#tried }, pilot, goal, reach);
    this.#steps = route?.steps ?? [];
    this.#partial = route?.partial ?? true;
    this.#at = 0;
    this.#goal = { x: goal.x, y: goal.y };
    this.#progress = now;
  }

  /** Whether a shot there hits this block, and not another one before it */
  #hits(world: World, from: Point, to: Point, cell: number) {
    const dx = deltaX(from.x, to.x);
    const dy = to.y - from.y;
    const far = Math.hypot(dx, dy);
    if (far > 230) return false;
    for (let at = 0; at <= far; at += 2) {
      const [column, row] = [Math.floor((from.x + (dx * at) / far) / TILE), Math.floor((from.y + (dy * at) / far) / TILE)];
      if (isSolid(blockAt(world, column, row))) return cellAt(column, row) === cell;
    }
    return true;
  }
}

/** Whether a straight line goes through a box */
export function passes(from: Point, to: Point, box: Box) {
  const [dx, dy] = [deltaX(from.x, to.x), to.y - from.y];
  const steps = Math.ceil(Math.hypot(dx, dy) / 3);
  for (let i = 0; i <= steps; i++) {
    const [x, y] = [from.x + (dx * i) / steps, from.y + (dy * i) / steps];
    if (Math.abs(deltaX(x, box.x)) < box.width / 2 + 2 && y < box.y + 2 && y > box.y - box.height - 2) return true;
  }
  return false;
}

/** Flies a ship somewhere and brakes in time. `dx` and `dy` lead there, and nothing slows us down if `through`. */
export function steerShip(ship: { vx: number; vy: number; angle: number }, dx: number, dy: number, through = false) {
  const far = Math.hypot(dx, dy) || 1;
  const speed = through ? 300 : Math.min(300, Math.sqrt(2 * 190 * far) * 0.85);
  const [wx, wy] = [(dx / far) * speed - ship.vx, (dy / far) * speed - ship.vy];
  const heading = Math.atan2(wy, wx);
  const off = Math.abs(Math.atan2(Math.sin(heading - ship.angle), Math.cos(heading - ship.angle)));
  const much = Math.hypot(wx, wy);
  return { heading, thrust: off < 0.5 && much > 12 ? Math.min(1, much / 50) : 0 };
}
