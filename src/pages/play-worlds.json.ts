import { COLUMNS, PLANETS, ROWS, TILE, buildWorld } from "@/game/planets";
import { COLOR_NAMES } from "@/game/creations";
import { WORLD } from "@/game/sim";

/** The planets as data, for players in other languages. See /play-protocol.md. */
export const GET = () =>
  Response.json({
    space: { size: WORLD },
    blockSize: TILE,
    columns: COLUMNS,
    rows: ROWS,
    blocks: { 0: "air", 1: "top", 2: "dirt", 3: "stone", 4: "ore", 5: "brick", 6: "lava", 7: "core, never breaks" },
    colors: COLOR_NAMES,
    planets: PLANETS.map(({ name, x, y, radius, gravity }, index) => {
      const { blocks, pads, ground, chests, relic } = buildWorld(index);
      return {
        name,
        x,
        y,
        radius,
        gravity,
        pads: pads.map((column) => ({ x: column * TILE + TILE / 2, y: ground[column] * TILE })),
        chests: chests.map(({ x, y }) => ({ x, y })),
        relic: { x: relic.x, y: relic.y },
        blocks: Array.from({ length: ROWS }, (_, row) => [...blocks.slice(row * COLUMNS, (row + 1) * COLUMNS)].join("")),
      };
    }),
  });
