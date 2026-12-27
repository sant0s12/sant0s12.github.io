/** How gadgets fly, in space and on planets. No DOM and no network. */
import type { Gadget } from './creations.ts';

export type Shot = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  bounces: number;
  /** The piece of something bigger */
  piece: boolean;
  owner: string;
  /** Who it follows, or empty */
  target: string;
  /** Pieces don't hit again what broke them. */
  skip: string;
  gadget: Gadget;
};

/** What differs between space and planets */
export type Air = {
  /** Things are bigger in space. */
  zoom: number;
  wrap(shot: Shot): void;
  delta(from: Spot, to: Spot): [dx: number, dy: number];
  solid(x: number, y: number): boolean;
};
type Spot = { x: number; y: number };

const PIECE_LIFE = 0.7;

export const radiusOf = ({ gadget, piece }: Shot, zoom: number) => (1.5 + gadget.size * 0.9) * (piece ? 0.45 : 1) * zoom;
export const speedOf = (gadget: Gadget, zoom: number) => (60 + gadget.speed * 32) * zoom;
export const blastOf = (gadget: Gadget, zoom: number) => gadget.blast * 11 * zoom;

export function fire(gadget: Gadget, x: number, y: number, angle: number, owner: string, target: string, zoom: number): Shot[] {
  const speed = speedOf(gadget, zoom);
  const spread = (gadget.spread * Math.PI) / 180;
  // A full circle has no end, so the last one must not cover the first.
  const steps = gadget.spread === 360 ? gadget.count : gadget.count - 1;
  return Array.from({ length: gadget.count }, (_, i) => {
    const turn = angle + (gadget.count > 1 ? (i / steps - 0.5) * spread : 0);
    return { x, y, vx: Math.cos(turn) * speed, vy: Math.sin(turn) * speed, life: gadget.life, bounces: gadget.bounce, piece: false, owner, target, skip: '', gadget };
  });
}

/** Moves a shot. Returns where it hit something solid, if it did. */
export function stepShot(shot: Shot, target: Spot | null, dt: number, air: Air): Spot | null {
  const { gadget } = shot;
  shot.life -= dt;
  let turn = shot.piece ? 0 : ((gadget.curve * 22 * Math.PI) / 180) * dt;
  if (target && gadget.homing) {
    const [dx, dy] = air.delta(shot, target);
    const off = Math.atan2(dy, dx) - Math.atan2(shot.vy, shot.vx);
    const most = ((gadget.homing * 45 * Math.PI) / 180) * dt;
    turn += Math.max(-most, Math.min(most, Math.atan2(Math.sin(off), Math.cos(off))));
  }
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  [shot.vx, shot.vy] = [shot.vx * cos - shot.vy * sin, shot.vx * sin + shot.vy * cos];
  const steps = Math.max(1, Math.ceil((Math.hypot(shot.vx, shot.vy) * dt) / 4));
  for (let i = 0; i < steps; i++) {
    const [dx, dy] = [(shot.vx * dt) / steps, (shot.vy * dt) / steps];
    if (!air.solid(shot.x + dx, shot.y + dy)) {
      shot.x += dx;
      shot.y += dy;
      continue;
    }
    const hit = { x: shot.x + dx, y: shot.y + dy };
    if (!shot.bounces) {
      shot.life = 0;
      air.wrap(shot);
      return hit;
    }
    shot.bounces -= 1;
    const [side, above] = [air.solid(shot.x + dx, shot.y), air.solid(shot.x, shot.y + dy)];
    if (side || !above) shot.vx = -shot.vx;
    if (above || !side) shot.vy = -shot.vy;
  }
  air.wrap(shot);
  return null;
}

/** What is left when a shot ends */
export function pieces(shot: Shot, zoom: number, skip = ''): Shot[] {
  const { gadget } = shot;
  if (shot.piece || !gadget.split) return [];
  const start = Math.atan2(shot.vy, shot.vx);
  const speed = Math.max(90 * zoom, speedOf(gadget, zoom) * 0.8);
  // A bit back, out of what it hit
  const [x, y] = [shot.x - Math.cos(start) * 3, shot.y - Math.sin(start) * 3];
  return Array.from({ length: gadget.split }, (_, i) => {
    const angle = start + ((i + 0.5) / gadget.split) * Math.PI * 2;
    return { ...shot, x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: PIECE_LIFE, piece: true, skip };
  });
}
