/** The panel where people draw ships, gadgets and creatures, and pick colors to build with. */
import {
  COLORS, CREATURES, CREATURE_BUDGET, CREATURE_FIELDS, CREATURE_SIZE, GADGETS, GADGET_FIELDS, GADGET_SIZE, LETTERS, MOVES, SHIPS, SHIP_SIZE,
  creatureCost, gadgetBudget, gadgetCost, type Creature, type Field, type Gadget,
} from './creations';

type Kind = 'ship' | 'gadget' | 'creature';
type Tab = 'build' | Kind | 'cheats';
type Draft = Record<string, unknown> & { name: string; rows: string[] };

type Host = {
  onPlanet(): boolean;
  wild(): boolean;
  /** These throw with a reason if it isn't allowed. */
  ship(design: unknown): void;
  gadget(design: unknown): void;
  summon(creature: unknown): void;
  build(color: string): void;
  cheat(what: Record<string, unknown>): void;
};

const KEY = 'play-studio';
const SIZES = { ship: SHIP_SIZE, gadget: GADGET_SIZE, creature: CREATURE_SIZE };
const PRESETS: Record<Kind, Record<string, unknown>[]> = { ship: SHIPS, gadget: GADGETS, creature: CREATURES };
const FIELDS: Record<Kind, Field[]> = { ship: [], gadget: GADGET_FIELDS, creature: CREATURE_FIELDS };
const TITLES: Record<Tab, string> = { build: 'Build', ship: 'Ship', gadget: 'Gadget', creature: 'Creature', cheats: 'Cheats' };
const DONE: Record<Kind, string> = { ship: 'Fly it', gadget: 'Take it', creature: 'Summon' };
const CHEATS: [string, Record<string, unknown>][] = [
  ['Heal', { heal: true }],
  ['Shield', { shield: 5 }],
  ['Rockets', { rockets: true }],
  ['999 crystals', { crystals: 999 }],
  ['Double speed', { speed: 2 }],
  ['Normal speed', { speed: 1 }],
  ['Warp to somebody', { warp: 'anyone' }],
];

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, set: Record<string, unknown> = {}, ...parts: (string | Node)[]): HTMLElementTagNameMap[K] => {
  const element = Object.assign(document.createElement(tag), set);
  element.append(...parts);
  return element;
};

/** Puts a drawing in the middle of an empty grid. */
function centered(rows: string[], width: number, height: number): string[][] {
  const grid = Array.from({ length: height }, () => Array<string>(width).fill('.'));
  const [left, top] = [(width - rows[0].length) >> 1, (height - rows.length) >> 1];
  rows.forEach((row, y) => [...row].forEach((letter, x) => grid[y + top] && (grid[y + top][x + left] = letter)));
  return grid;
}

/** Without the empty space around it */
function trimmed(grid: string[][]): string[] {
  const used = grid.map((row) => row.some((letter) => letter !== '.'));
  const [top, bottom] = [used.indexOf(true), used.lastIndexOf(true)];
  if (top < 0) return [];
  const columns = grid[0].map((_, x) => grid.some((row) => row[x] !== '.'));
  return grid.slice(top, bottom + 1).map((row) => row.slice(columns.indexOf(true), columns.lastIndexOf(true) + 1).join(''));
}

export class Studio {
  #panel: HTMLElement;
  #host: Host;
  #tab: Tab = 'build';
  #color = 'r';
  #mirror = true;
  #drafts: Record<Kind, Draft>;

  constructor(panel: HTMLElement, host: Host) {
    this.#panel = panel;
    this.#host = host;
    const first = (kind: Kind) => structuredClone(PRESETS[kind][0]) as Draft;
    this.#drafts = { ship: first('ship'), gadget: first('gadget'), creature: first('creature') };
    try {
      Object.assign(this.#drafts, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
    } catch {
      // Broken or not allowed: start with the examples
    }
  }

  get open() {
    return !this.#panel.hidden;
  }
  toggle(tab?: Tab) {
    if (tab) this.#tab = tab;
    this.#panel.hidden = !this.#panel.hidden;
    if (this.open) this.#show();
  }
  close() {
    this.#panel.hidden = true;
  }

  #show() {
    const tabs = (['build', 'ship', 'gadget', 'creature', ...(this.#host.wild() ? ['cheats'] : [])] as Tab[]).map((tab) => {
      const button = make('button', { type: 'button', textContent: TITLES[tab], onclick: () => ((this.#tab = tab), this.#show()) });
      button.setAttribute('aria-pressed', String(tab === this.#tab));
      return button;
    });
    const close = make('button', { type: 'button', textContent: '✕', onclick: () => this.close() });
    close.setAttribute('aria-label', 'Close');
    const body = this.#tab === 'build' ? this.#build() : this.#tab === 'cheats' ? this.#cheats() : this.#editor(this.#tab);
    this.#panel.replaceChildren(make('div', { className: 'tabs' }, ...tabs, close), ...body);
    this.#panel.scrollTop = 0;
  }

  #palette(pick: (letter: string) => void, eraser: boolean) {
    const buttons = [...LETTERS, ...(eraser ? ['.'] : [])].map((letter) => {
      const button = make('button', { type: 'button', className: letter === '.' ? 'swatch eraser' : 'swatch', onclick: () => pick(letter) });
      button.style.backgroundColor = COLORS[letter] ?? '';
      button.setAttribute('aria-label', letter === '.' ? 'Erase' : letter);
      button.setAttribute('aria-pressed', String(letter === this.#color));
      return button;
    });
    return make('div', { className: 'palette' }, ...buttons);
  }

  #build() {
    if (!this.#host.onPlanet()) return [make('p', {}, 'Land on a planet to build there.')];
    const start = (letter: string) => {
      this.#color = letter;
      this.close();
      this.#host.build(letter);
    };
    return [make('p', {}, 'Pick a color, then draw on the planet. Everybody can see it and walk on it.'), this.#palette(start, false)];
  }

  #cheats() {
    return [
      make('p', {}, 'Anything goes in this arena.'),
      make('div', { className: 'presets' }, ...CHEATS.map(([text, what]) => make('button', { type: 'button', textContent: text, onclick: () => (this.#host.cheat(what), this.close()) }))),
    ];
  }

  #editor(kind: Kind) {
    const draft = this.#drafts[kind];
    const { width, height } = SIZES[kind];
    const grid = centered(draft.rows.length ? draft.rows : ['.'], width, height);
    const cell = 12;
    const canvas = make('canvas', { width: width * cell, height: height * cell });
    const ctx = canvas.getContext('2d')!;
    const paint = () => {
      grid.forEach((row, y) =>
        row.forEach((letter, x) => {
          ctx.fillStyle = COLORS[letter] ?? ((x + y) % 2 ? '#1d2350' : '#171c42');
          ctx.fillRect(x * cell, y * cell, cell, cell);
        }),
      );
      // Everything flies or looks to the right.
      ctx.fillStyle = '#ffffff40';
      ctx.fillRect(width * cell - 5, (height * cell) / 2 - 6, 4, 12);
    };
    paint();
    const note = make('p', { className: 'note' });
    const go = make('button', { type: 'button', className: 'primary', textContent: DONE[kind] });
    const judge = () => {
      note.classList.remove('wrong');
      if (kind === 'ship') return (note.textContent = 'Only the looks change. All ships fly the same.');
      const values: Record<string, unknown> = { ...Object.fromEntries(FIELDS[kind].map(({ name, start }) => [name, start])), trail: '', moves: 'hops', ...draft };
      const [cost, budget] = kind === 'gadget'
        ? [gadgetCost(values as unknown as Gadget), gadgetBudget(Number(values.reload), this.#host.wild())]
        : [creatureCost(values as unknown as Creature), this.#host.wild() ? 1000 : CREATURE_BUDGET];
      note.textContent = this.#host.wild() ? 'No limits here.' : `${cost} of ${budget} points`;
      note.classList.toggle('wrong', cost > budget);
    };
    const keep = () => {
      draft.rows = trimmed(grid);
      localStorage.setItem(KEY, JSON.stringify(this.#drafts));
      judge();
    };
    const draw = (event: PointerEvent) => {
      if (event.type === 'pointerdown') canvas.setPointerCapture(event.pointerId);
      else if (!canvas.hasPointerCapture(event.pointerId)) return;
      const box = canvas.getBoundingClientRect();
      const x = Math.floor(((event.clientX - box.left) / box.width) * width);
      const y = Math.floor(((event.clientY - box.top) / box.height) * height);
      if (grid[y]?.[x] === undefined) return;
      grid[y][x] = this.#color;
      if (kind === 'ship' && this.#mirror) grid[height - 1 - y][x] = this.#color;
      paint();
      keep();
    };
    canvas.addEventListener('pointerdown', draw);
    canvas.addEventListener('pointermove', draw);
    canvas.setAttribute('aria-label', 'Drawing');

    const examples = PRESETS[kind].map((preset) =>
      make('button', {
        type: 'button',
        textContent: String(preset.name),
        onclick: () => {
          this.#drafts[kind] = structuredClone(preset) as Draft;
          localStorage.setItem(KEY, JSON.stringify(this.#drafts));
          this.#show();
        },
      }),
    );
    const empty = make('button', { type: 'button', textContent: 'Empty', onclick: () => (grid.forEach((row) => row.fill('.')), paint(), keep()) });
    const palette = () => this.#palette((letter) => {
      this.#color = letter;
      const old = this.#panel.querySelector('.palette')!;
      old.replaceWith(palette());
    }, true);

    const text = (name: string, label: string, length: number) =>
      make('label', {}, `${label} `, make('input', {
        maxLength: length, value: String(draft[name] ?? ''), autocomplete: 'off',
        oninput: (event: Event) => ((draft[name] = (event.target as HTMLInputElement).value), keep()),
      }));
    const slider = ({ name, min, max, start, about }: Field) => {
      const value = make('b', {}, String(draft[name] ?? start));
      const input = make('input', { type: 'range' });
      Object.assign(input, { min: String(min), max: String(max), step: Number.isInteger(min) ? '1' : '0.1', value: String(draft[name] ?? start) });
      input.oninput = () => {
        draft[name] = Number(input.value);
        value.textContent = input.value;
        keep();
      };
      return make('label', { className: 'slider' }, make('span', {}, `${name[0].toUpperCase()}${name.slice(1)} `, value, make('small', {}, about)), input);
    };
    const choice = (name: string, label: string, options: [string, string][]) => {
      const select = make('select', { onchange: () => ((draft[name] = select.value), keep()) }, ...options.map(([value, title]) => make('option', { value, textContent: title })));
      select.value = String(draft[name] ?? options[0][0]);
      return make('label', {}, `${label} `, select);
    };
    go.onclick = () => {
      try {
        if (kind === 'ship') this.#host.ship(draft);
        else if (kind === 'gadget') this.#host.gadget(draft);
        else this.#host.summon(draft);
        this.close();
      } catch (error) {
        note.textContent = error instanceof Error ? error.message : String(error);
        note.classList.add('wrong');
      }
    };
    judge();
    const extra =
      kind === 'gadget'
        ? [choice('trail', 'Leaves blocks', [['', 'No'], ...LETTERS.map((letter): [string, string] => [letter, `Color ${letter}`])])]
        : kind === 'creature'
          ? [choice('moves', 'What it does', MOVES.map((move) => [move, move])), text('says', 'Says', 80)]
          : [make('label', { className: 'check' }, make('input', { type: 'checkbox', checked: this.#mirror, onchange: () => (this.#mirror = !this.#mirror) }), ' Both sides the same')];
    return [
      make('div', { className: 'presets' }, ...examples, empty),
      canvas,
      palette(),
      text('name', 'Name', 20),
      ...extra,
      ...FIELDS[kind].map(slider),
      make('div', { className: 'finish' }, note, go),
    ];
  }
}
