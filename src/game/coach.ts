/** Teaches the game while playing: a short note next to each new thing, the first time a player meets it. */

type Spot = { x: number; y: number };
type Tip = { id: string; text: string; at: Spot | null; urgent: boolean };

const KEY = 'play-learned';
/** Seconds on the screen after which a note counts as read */
const READ = 6;
const PAUSE = 0.8;

export class Coach {
  #learned: Set<string>;
  #offers: Tip[] = [];
  #current: Tip | null = null;
  #seen = new Map<string, number>();
  #pause = 0;

  constructor() {
    try {
      this.#learned = new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
    } catch {
      this.#learned = new Set();
    }
  }

  knows(id: string) {
    return this.#learned.has(id);
  }

  /** Called on every frame that the thing is on the screen. `at` is in pixels of the art. */
  offer(id: string, text: string, at: Spot | null = null, urgent = false) {
    if (!this.#learned.has(id)) this.#offers.push({ id, text, at, urgent });
  }

  /** The player did it, so there's nothing left to explain. */
  learn(id: string) {
    if (this.#learned.has(id)) return;
    this.#learned.add(id);
    localStorage.setItem(KEY, JSON.stringify([...this.#learned]));
    if (this.#current?.id === id) this.#pause = PAUSE;
  }

  /** `size` is the number of real pixels per pixel of the art, `ratio` per CSS pixel. */
  draw(ctx: CanvasRenderingContext2D, dt: number, size: number, ratio: number, font: string) {
    const offers = this.#offers.splice(0);
    this.#pause -= dt;
    // Stays with one thing until it's read or out of sight.
    const tip = offers.find(({ urgent }) => urgent) ?? offers.find(({ id }) => id === this.#current?.id) ?? (this.#pause <= 0 ? offers[0] : undefined);
    this.#current = tip ?? null;
    if (!tip) return;
    const time = (this.#seen.get(tip.id) ?? 0) + dt;
    this.#seen.set(tip.id, time);
    if (time > READ) this.learn(tip.id);

    const { width, height } = ctx.canvas;
    ctx.font = `${Math.round(20 * ratio)}px ${font}`;
    ctx.textAlign = 'center';
    const most = Math.min(width - 40 * ratio, 270 * ratio);
    const lines = [''];
    for (const word of tip.text.split(' ')) {
      const longer = `${lines.at(-1)} ${word}`.trim();
      if (ctx.measureText(longer).width <= most) lines[lines.length - 1] = longer;
      else lines.push(word);
    }
    const line = 21 * ratio;
    const boxWidth = Math.max(...lines.map((text) => ctx.measureText(text).width)) + 24 * ratio;
    const boxHeight = lines.length * line + 14 * ratio;
    const at = tip.at ? { x: tip.at.x * size, y: tip.at.y * size } : null;
    const gap = 34 * ratio;
    const top = 124 * ratio; // below the buttons
    const below = at !== null && at.y - gap - boxHeight < top;
    const left = Math.min(width - boxWidth - 8 * ratio, Math.max(8 * ratio, (at?.x ?? width / 2) - boxWidth / 2));
    const up = at ? (below ? at.y + gap : at.y - gap - boxHeight) : height * 0.22;
    const y = Math.min(height - boxHeight - 8 * ratio, Math.max(top, up));
    const edge = 3 * ratio;
    const box = (grow: number, color: string) => {
      ctx.fillStyle = color;
      ctx.fillRect(left - grow, y, boxWidth + grow * 2, boxHeight);
      ctx.fillRect(left, y - grow, boxWidth, boxHeight + grow * 2);
      if (!at) return;
      // Steps that lead to the thing
      const x = Math.min(left + boxWidth - 12 * ratio, Math.max(left + 12 * ratio, at.x));
      for (let i = 0; i < 3; i++) {
        const half = (3 - i) * 3 * ratio + grow - edge;
        const from = below ? y - edge * (i + 2) : y + boxHeight + edge * (i + 1);
        if (half > 0) ctx.fillRect(x - half, from, half * 2, edge);
      }
    };
    ctx.globalAlpha = Math.min(1, time * 5, Math.max(0, READ - time) * 3 + 0.05);
    box(edge * 2, '#14101f');
    box(edge, '#ffd84a');
    box(0, '#232a5c');
    ctx.fillStyle = '#f4f3ff';
    lines.forEach((text, i) => ctx.fillText(text, left + boxWidth / 2, y + 7 * ratio + line * (i + 0.76)));
    ctx.globalAlpha = 1;
  }
}
