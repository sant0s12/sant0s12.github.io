/** A card with something that an agent made for the player, or that came with a link: what it looks like, and what it does. */
import { COLORS } from './creations';
import { START, describeThing, nameOfGift, type Gift } from './things';

type Host = {
  /** Whether a thing can be put somewhere right now */
  canPut(): boolean;
  keep(gift: Gift): void;
  use(gift: Gift): void;
  change(gift: Gift): void;
};

export const rowsOf = (gift: Gift) => ('thing' in gift ? gift.thing.looks[START].frames[0] : 'ship' in gift ? gift.ship.rows : gift.gadget.rows);

/** A drawing, as large as fits into a square */
export function picture(rows: string[], size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  const cell = Math.max(1, Math.floor(size / Math.max(rows.length, rows[0].length)));
  canvas.width = rows[0].length * cell;
  canvas.height = rows.length * cell;
  const ctx = canvas.getContext('2d')!;
  rows.forEach((row, y) => [...row].forEach((letter, x) => {
    if (!COLORS[letter]) return;
    ctx.fillStyle = COLORS[letter];
    ctx.fillRect(x * cell, y * cell, cell, cell);
  }));
  return canvas;
}

export class GiftCard {
  #panel: HTMLElement;
  #host: Host;
  #waiting: { gift: Gift; from: string }[] = [];
  /** What the card shows, to only build it once */
  #shown = '';

  constructor(panel: HTMLElement, host: Host) {
    this.#panel = panel;
    this.#host = host;
  }

  offer(gift: Gift, from: string) {
    this.#waiting = [...this.#waiting, { gift, from }].slice(-5);
  }
  get empty() {
    return this.#panel.hidden;
  }
  /** Things from a link wait for the next game. */
  clear() {
    this.#waiting = this.#waiting.filter(({ from }) => !from);
    this.#panel.hidden = true;
    this.#shown = '';
  }

  update() {
    const canPut = this.#host.canPut();
    // What somebody brought themselves only shows where they can use it.
    const next = this.#waiting.find(({ gift, from }) => from || canPut || !('thing' in gift));
    const key = next ? `${this.#waiting.indexOf(next)} ${this.#waiting.length} ${next.from} ${nameOfGift(next.gift)} ${canPut}` : '';
    if (key === this.#shown) return;
    this.#shown = key;
    this.#panel.hidden = !next;
    if (next) this.#show(next, canPut);
  }

  #show(one: { gift: Gift; from: string }, canPut: boolean) {
    const { gift, from } = one;
    const button = (text: string, run: () => void, primary = false) => {
      const made = Object.assign(document.createElement('button'), { type: 'button', textContent: text, className: primary ? 'primary' : '' });
      made.addEventListener('click', () => {
        this.#waiting = this.#waiting.filter((other) => other !== one);
        this.update();
        run();
      });
      return made;
    };
    const title = document.createElement('strong');
    title.textContent = from ? `${from} made this for you: ${nameOfGift(gift)}` : nameOfGift(gift);
    const about = document.createElement('p');
    about.textContent = 'thing' in gift ? describeThing(gift.thing).slice(0, 6).join(' ') : 'ship' in gift ? 'A new look for your ship.' : 'A gadget for you to use.';
    const text = document.createElement('div');
    text.append(title, about);
    const top = document.createElement('div');
    top.className = 'top';
    top.append(picture(rowsOf(gift), 72), text);
    const keep = () => this.#host.keep(gift);
    const row = document.createElement('div');
    row.className = 'row';
    row.append(
      button('No', () => {}),
      button('Change', () => (keep(), this.#host.change(gift))),
      'thing' in gift && !canPut ? button('Keep it', keep, true) : button('thing' in gift ? 'Put it here' : 'ship' in gift ? 'Fly it' : 'Take it', () => (keep(), this.#host.use(gift)), true),
    );
    this.#panel.replaceChildren(top, row);
  }
}
