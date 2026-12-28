/** The panel where people draw ships, gadgets and things, get help from an AI, and pick colors to build with. */
import {
  COLORS, GADGETS, GADGET_FIELDS, GADGET_SIZE, LETTERS, SHIPS, SHIP_SIZE,
  gadgetBudget, gadgetCost, type Field, type Gadget,
} from './creations';
import { picture } from './gift-card';
import { setSound, soundOn } from './sound';
import {
  ASK_LENGTH, MOVES, PLAIN_TRIGGERS, START, THINGS, THING_FIELDS, THING_SIZE,
  checkThing, describeRule, linkOf, readGift, shortThing,
  type Gift, type Thing,
} from './things';
import guide from './things-guide.md?raw';

type Kind = 'ship' | 'gadget';
type Tab = 'things' | 'build' | Kind | 'cheats';
type Draft = Record<string, unknown> & { name: string; rows: string[] };
type Data = Record<string, unknown>;

type Host = {
  onPlanet(): boolean;
  wild(): boolean;
  /** These throw with a reason if it isn't allowed. */
  ship(design: unknown): void;
  gadget(design: unknown): void;
  /** Lets the player choose where it goes. */
  place(thing: Thing): void;
  thingsHere(): { id: number; thing: Thing; by: string }[];
  removeThing(id: number): void;
  /** Agents in the arena, who can make things for us */
  agents(): { id: string; name: string }[];
  ask(id: string, text: string, thing: Thing | null): void;
  build(color: string): void;
  cheat(what: Record<string, unknown>): void;
};

const KEY = 'play-studio';
const THINGS_KEY = 'play-things';
const MOST_THINGS = 40;
const SIZES = { ship: SHIP_SIZE, gadget: GADGET_SIZE };
const PRESETS: Record<Kind, Record<string, unknown>[]> = { ship: SHIPS, gadget: GADGETS };
const FIELDS: Record<Kind, Field[]> = { ship: [], gadget: GADGET_FIELDS };
const TITLES: Record<Tab, string> = { things: 'Things', build: 'Build', ship: 'Ship', gadget: 'Gadget', cheats: 'Cheats' };
const DONE: Record<Kind, string> = { ship: 'Fly it', gadget: 'Take it' };
const CHEATS: [string, Record<string, unknown>][] = [
  ['Heal', { heal: true }],
  ['Shield', { shield: 5 }],
  ['Rockets', { rockets: true }],
  ['999 crystals', { crystals: 999 }],
  ['Double speed', { speed: 2 }],
  ['Normal speed', { speed: 1 }],
  ['Warp to somebody', { warp: 'anyone' }],
];

/** What a rule can start with and do, and what to write next to it */
const WHEN: [string, string, string?][] = [
  ['touched', 'I touch it'], ['near', 'I come close'], ['used', 'I use it'], ['shot', 'I shoot it'], ['hears', 'I say…', 'hello'],
  ['every', 'every… seconds', '5'], ['after', 'after… seconds', '3'], ['signal', 'it gets the signal…', 'open'], ['placed', 'it is put there'], ['gone', 'it breaks'],
];
const DO: [string, string, string?][] = [
  ['say', 'say…', 'Hi!'], ['play', 'play notes…', 'C4 E4 G4'], ['push', 'throw me (right, down)', '0 -7'], ['teleport', 'take me to the next…', 'Portal'], ['heal', 'heal me', '1'],
  ['hurt', 'hurt attackers', '1'], ['float', 'make me light (seconds)', '6'], ['fast', 'make me fast (seconds)', '6'], ['become', 'change its look to…', ''], ['make', 'make its part…', ''],
  ['shoot', 'shoot', '3'], ['explode', 'explode', '2'], ['sparkle', 'sparkle in colors', 'yrc'], ['signal', 'send the signal…', 'open'], ['move', 'move (right, down)', '0 -3'], ['vanish', 'disappear'],
];

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, set: Record<string, unknown> = {}, ...parts: (string | Node)[]): HTMLElementTagNameMap[K] => {
  const element = Object.assign(document.createElement(tag), set);
  element.append(...parts);
  return element;
};
const press = (textContent: string, onclick: () => void, className = '') => make('button', { type: 'button', textContent, onclick, className });
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** For any AI: the guide, what the player wants, and how to answer */
function promptFor(wish: string, thing: Data | null) {
  const page = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/play`, location.href).href;
  return `Make a thing for me in the game Starfolly. ${thing ? `Change this one: ${JSON.stringify(thing)}\n\nWhat I want: ` : 'This is what I want: '}${wish || 'Surprise me with something fun.'}

Answer with the finished JSON in one code block, and one sentence about what it does. I'll copy your answer and paste it into the game. If you can run code, also give me a link that I can tap: ${page}#thing= followed by the JSON as base64url. Here is how things work:

${guide}`;
}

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

/** The same size as before, or larger if something was drawn around it */
function inLine(grid: string[][], before: string[]): string[] {
  const [left, top] = [(grid[0].length - before[0].length) >> 1, (grid.length - before.length) >> 1];
  const [xs, ys] = [[left, left + before[0].length - 1], [top, top + before.length - 1]];
  grid.forEach((row, y) => row.forEach((letter, x) => letter !== '.' && (xs.push(x), ys.push(y))));
  return grid.slice(Math.min(...ys), Math.max(...ys) + 1).map((row) => row.slice(Math.min(...xs), Math.max(...xs) + 1).join(''));
}

/** The first drawing of a thing */
const shortRows = (data: Data) => checkThing(data, true).looks[START].frames[0];

export class Studio {
  #panel: HTMLElement;
  #host: Host;
  #tab: Tab = 'things';
  #color = 'r';
  #mirror = true;
  #drafts: Record<Kind, Draft>;
  /** The collection, newest first, the way it's written in JSON */
  #things: Data[] = structuredClone(THINGS);
  #chosen = 0;
  #wish = '';
  /** The look and drawing being edited */
  #look = START;
  #frame = 0;
  #editing = false;

  constructor(panel: HTMLElement, host: Host) {
    this.#panel = panel;
    this.#host = host;
    const first = (kind: Kind) => structuredClone(PRESETS[kind][0]) as Draft;
    this.#drafts = { ship: first('ship'), gadget: first('gadget') };
    try {
      const { ship, gadget } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (ship) this.#drafts.ship = ship;
      if (gadget) this.#drafts.gadget = gadget;
      const things: unknown = JSON.parse(localStorage.getItem(THINGS_KEY) ?? 'null');
      if (Array.isArray(things) && things.length) this.#things = things.filter((thing) => this.#isFine(thing));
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

  #isFine(thing: unknown) {
    try {
      return Boolean(checkThing(thing, true));
    } catch {
      return false;
    }
  }

  #saveThings() {
    this.#things = this.#things.slice(0, MOST_THINGS);
    try {
      localStorage.setItem(THINGS_KEY, JSON.stringify(this.#things));
    } catch {
      // No room, or not allowed
    }
  }

  /** Puts something into the collection, or makes it the current ship or gadget design. */
  keep(gift: Gift) {
    if ('thing' in gift) {
      const text = JSON.stringify(shortThing(gift.thing));
      this.#things = [JSON.parse(text), ...this.#things.filter((one) => JSON.stringify(one) !== text)];
      this.#pick(0);
      this.#editing = false;
      this.#saveThings();
      if (this.open && this.#tab === 'things') this.#show();
      return;
    }
    if ('ship' in gift) this.#drafts.ship = structuredClone(gift.ship);
    else this.#drafts.gadget = structuredClone(gift.gadget);
    localStorage.setItem(KEY, JSON.stringify(this.#drafts));
  }
  /** Opens something that `keep` just got. */
  change(gift: Gift) {
    this.#tab = 'thing' in gift ? 'things' : 'ship' in gift ? 'ship' : 'gadget';
    this.#editing = true;
    this.#panel.hidden = false;
    this.#show();
  }

  #pick(index: number) {
    this.#chosen = index;
    this.#look = START;
    this.#frame = 0;
  }

  #show() {
    const tabs = (['things', 'build', 'ship', 'gadget', ...(this.#host.wild() ? ['cheats'] : [])] as Tab[]).map((tab) => {
      const button = make('button', { type: 'button', textContent: TITLES[tab], onclick: () => ((this.#tab = tab), this.#show()) });
      button.setAttribute('aria-pressed', String(tab === this.#tab));
      return button;
    });
    const close = make('button', { type: 'button', textContent: '✕', onclick: () => this.close() });
    close.setAttribute('aria-label', 'Close');
    const body = this.#tab === 'things' ? this.#thingsTab() : this.#tab === 'build' ? this.#build() : this.#tab === 'cheats' ? this.#cheats() : this.#editor(this.#tab);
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

  // ── Things ──

  #thingsTab() {
    const { agents, thingsHere, removeThing, onPlanet, place, ask } = this.#host;
    const scroll = () => {
      const { scrollTop } = this.#panel;
      this.#show();
      this.#panel.scrollTop = scrollTop;
    };
    this.#chosen = Math.min(this.#chosen, this.#things.length - 1);
    const current = this.#things[this.#chosen] ?? null;
    let thing: Thing | null = null;
    try {
      thing = current && checkThing(current, this.#host.wild());
    } catch {
      // Only from the wild arena, or half finished
    }

    // Help from an AI
    const about = make('p', { className: 'note' });
    const tell = (text: string, wrong = false) => {
      about.textContent = text;
      about.classList.toggle('wrong', wrong);
    };
    const wish = make('textarea', { rows: 2, maxLength: ASK_LENGTH, value: this.#wish, placeholder: 'A cactus that hugs you', oninput: () => (this.#wish = wish.value) });
    wish.setAttribute('aria-label', 'What should it be?');
    const change = make('input', { type: 'checkbox' });
    const base = () => (change.checked && current ? current : null);
    const helpers = agents().map(({ id, name }) =>
      press(`Ask ${name}`, () => {
        if (!wish.value.trim()) return tell('Write what you want first.', true);
        ask(id, wish.value.trim(), change.checked ? thing : null);
        this.#wish = wish.value = '';
        tell(`${name} got your wish. You can keep playing, and it will show up.`);
      }, 'primary'),
    );
    const copy = press('Copy for your AI', () => {
      navigator.clipboard.writeText(promptFor(wish.value.trim(), base())).then(
        () => tell('Copied. Paste it into Claude or any other AI chat, copy the whole answer, and come back.'),
        () => tell("Couldn't copy.", true),
      );
    }, helpers.length ? '' : 'primary');
    const take = (text: string) => {
      try {
        const gift = readGift(text, this.#host.wild());
        this.keep(gift);
        this.#editing = false;
        if (!('thing' in gift)) this.change(gift);
        else {
          this.#show();
          this.#panel.querySelector('.card')?.scrollIntoView({ block: 'center' });
        }
      } catch (error) {
        tell(reason(error), true);
      }
    };
    const paste = press('Paste the answer', () => {
      // Without permission or on older browsers, people paste into a field instead.
      const field = () => {
        const input = make('textarea', { rows: 3, placeholder: 'Paste the answer or a link here', oninput: () => input.value.includes('}') || input.value.includes('#thing=') ? take(input.value) : undefined });
        input.setAttribute('aria-label', 'Answer');
        paste.replaceWith(input);
        input.focus();
      };
      if (!navigator.clipboard?.readText) return field();
      navigator.clipboard.readText().then(take, field);
    });

    const cards = this.#things.map((one, i) => {
      const button = press('', () => {
        this.#pick(i);
        this.#editing = false;
        scroll();
      }, 'pick');
      const look = shortRows(one);
      button.append(picture(look, 40), make('span', {}, String(one.name ?? 'Thing')));
      button.setAttribute('aria-pressed', String(i === this.#chosen));
      return button;
    });
    const fresh = press('+ New', () => {
      this.#things.unshift({ name: 'My thing', rows: ['....', '.mm.', '.mm.', '....'], rules: [{ when: 'touched', say: 'Hi!' }] });
      this.#pick(0);
      this.#editing = true;
      this.#saveThings();
      scroll();
    }, 'pick');

    const card: Node[] = [];
    if (current) {
      const hint = make('p', { className: 'note' });
      const share = press('Share', () => {
        if (!thing) return;
        const link = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/play${linkOf({ thing })}`, location.href).href;
        navigator.clipboard.writeText(link).then(() => (hint.textContent = 'Link copied. Whoever opens it gets this thing.'), () => (hint.textContent = "Couldn't copy."));
      });
      const actions = [
        press(this.#editing ? 'Done' : 'Change', () => ((this.#editing = !this.#editing), scroll())),
        share,
        press('Delete', () => {
          this.#things.splice(this.#chosen, 1);
          this.#pick(0);
          if (!this.#things.length) this.#things = structuredClone(THINGS);
          this.#saveThings();
          scroll();
        }),
        press('Put it here', () => {
          try {
            const ready = checkThing(this.#things[this.#chosen], this.#host.wild());
            if (!onPlanet()) return void (hint.textContent = 'Land on a planet first. Things only stand there.');
            this.close();
            place(ready);
          } catch (error) {
            hint.textContent = reason(error);
            hint.classList.add('wrong');
          }
        }, 'primary'),
      ];
      const rules = make('ul', {}, ...(thing?.rules ?? []).map((rule) => make('li', {}, describeRule(rule))));
      card.push(make('div', { className: 'card' }, make('strong', {}, String(current.name ?? 'Thing')), ...(this.#editing ? this.#thingEditor(current, scroll) : [rules]), hint, make('div', { className: 'presets' }, ...actions)));
    }

    if (this.#editing && current) return card;

    const here = onPlanet() ? thingsHere() : [];
    const sound = make('input', { type: 'checkbox', checked: soundOn(), onchange: () => setSound(sound.checked) });
    return [
      make('p', {}, 'What should it be? An AI can make it for you.'),
      wish,
      ...(current ? [make('label', { className: 'check' }, change, ` Change ${String(current.name ?? 'Thing')} instead of making a new one`)] : []),
      make('div', { className: 'presets' }, ...helpers, copy, paste),
      about,
      make('div', { className: 'shelf' }, fresh, ...cards),
      ...card,
      ...(here.length
        ? [make('details', {}, make('summary', {}, `On this planet: ${here.length}`), ...here.map(({ id, thing: one, by }) =>
            make('div', { className: 'here' }, make('span', {}, `${one.name}${by ? ` by ${by}` : ''}`), ...(one.secret ? [] : [press('Copy', () => (this.keep({ thing: one }), this.#show()))]), press('Remove', () => (removeThing(id), scroll())))))]
        : []),
      make('label', { className: 'check' }, sound, ' Sound'),
    ];
  }

  /** Changes `data` right away, whenever the result is allowed. */
  #thingEditor(data: Data, refresh: () => void): Node[] {
    const note = make('p', { className: 'note' });
    const text = make('textarea', { rows: 8, spellcheck: false });
    const written = () => JSON.stringify(data, null, 1);
    const apply = (change: (copy: Data) => void, redraw = false) => {
      const copy = structuredClone(data);
      try {
        change(copy);
        checkThing(copy, this.#host.wild());
      } catch (error) {
        note.textContent = reason(error);
        note.classList.add('wrong');
        return false;
      }
      for (const key of Object.keys(data)) delete data[key];
      Object.assign(data, copy);
      note.textContent = '';
      this.#saveThings();
      text.value = written();
      if (redraw) refresh();
      return true;
    };

    // Drawings: the normal look, the others, and all their steps
    const full = checkThing(data, true);
    if (!full.looks[this.#look]) this.#look = START;
    this.#frame = Math.min(this.#frame, full.looks[this.#look].frames.length - 1);
    const drawings = Object.entries(full.looks).flatMap(([look, { frames }]) => frames.map((_, frame) => ({ look, frame, title: frames.length > 1 ? `${look}, step ${frame + 1}` : look })));
    const setFrames = (copy: Data, look: string, frames: string[][]) => {
      const rows = frames.length > 1 ? frames : frames[0];
      if (look === START && copy.rows !== undefined) copy.rows = rows;
      else {
        const looks = copy.looks as Data;
        const old = looks[look];
        looks[look] = typeof old === 'object' && old !== null && !Array.isArray(old) ? { ...old, rows, frames: undefined } : rows;
        if ((looks[look] as Data).frames === undefined && !Array.isArray(looks[look])) delete (looks[look] as Data).frames;
      }
    };
    const { frames } = full.looks[this.#look];
    const which = make('select', { onchange: () => (([this.#look, this.#frame] = [drawings[which.selectedIndex].look, drawings[which.selectedIndex].frame]), refresh()) }, ...drawings.map(({ title }) => make('option', { textContent: title })));
    which.selectedIndex = drawings.findIndex(({ look, frame }) => look === this.#look && frame === this.#frame);
    const more = press('+ Look', () => {
      let n = 2;
      while (full.looks[`look ${n}`]) n += 1;
      const look = `look ${n}`;
      if (apply((copy) => (copy.looks = { ...(copy.looks as Data), [look]: structuredClone(frames[this.#frame]) }))) {
        [this.#look, this.#frame] = [look, 0];
        refresh();
      }
    });
    const step = press('+ Step', () => {
      if (apply((copy) => setFrames(copy, this.#look, [...frames, frames[this.#frame]]))) {
        this.#frame = frames.length;
        refresh();
      }
    });

    const rows = frames[this.#frame];
    const largest = Math.max(rows.length, rows[0].length);
    const side = [12, 16, 24, 32].find((n) => n >= largest + 2) ?? THING_SIZE.width;
    // One drawing only keeps what's drawn, but several have to stay in line.
    const single = drawings.length === 1;
    const canvas = this.#canvas(rows, side, side, false, (grid) => {
      const drawn = single ? trimmed(grid) : inLine(grid, rows);
      if (drawn.length) apply((copy) => setFrames(copy, this.#look, frames.map((frame, i) => (i === this.#frame ? drawn : frame))));
    });

    const field = (name: string, label: string, control: HTMLElement) => (control.setAttribute('name', name), make('label', {}, `${label} `, control));
    const name = make('input', { maxLength: 20, value: String(data.name ?? ''), autocomplete: 'off', oninput: () => apply((copy) => (copy.name = name.value)) });
    const moves = make('select', { onchange: () => apply((copy) => (copy.moves = moves.value)) }, ...MOVES.map((move) => make('option', { value: move, textContent: move })));
    moves.value = full.moves;
    const check = (key: 'solid' | 'glow' | 'secret', label: string, checked: boolean) => {
      const input = make('input', { type: 'checkbox', checked, onchange: () => apply((copy) => (copy[key] = input.checked)) });
      return make('label', { className: 'check' }, input, ` ${label}`);
    };
    const slider = ({ name: key, min, max, start, about }: Field) => {
      const value = make('b', {}, String(data[key] ?? start));
      const input = make('input', { type: 'range' });
      Object.assign(input, { min: String(min), max: String(max), step: '1', value: String(data[key] ?? start) });
      input.oninput = () => ((value.textContent = input.value), apply((copy) => (copy[key] = Number(input.value))));
      return make('label', { className: 'slider' }, make('span', {}, `${key[0].toUpperCase()}${key.slice(1)} `, value, make('small', {}, about)), input);
    };

    // Rules in words, and a line to add one
    const rules = full.rules.map((rule, i) => {
      const remove = press('✕', () => apply((copy) => (copy.rules as unknown[]).splice(i, 1), true));
      remove.setAttribute('aria-label', 'Remove this rule');
      return make('div', { className: 'here' }, make('span', {}, describeRule(rule)), remove);
    });
    const option = ([value, title]: [string, string, string?]) => make('option', { value, textContent: title });
    const when = make('select', {}, ...WHEN.map(option));
    const whenValue = make('input', { maxLength: 30, autocomplete: 'off' });
    const act = make('select', {}, ...DO.map(option));
    const actValue = make('input', { maxLength: 120, autocomplete: 'off' });
    const example = (list: typeof DO, select: HTMLSelectElement, input: HTMLInputElement) => {
      let usual = list.find(([key]) => key === select.value)?.[2];
      if (select.value === 'become') usual = Object.keys(full.looks).at(-1);
      if (select.value === 'make') usual = Object.keys(full.parts)[0] ?? '';
      input.hidden = usual === undefined;
      input.value = usual ?? '';
    };
    when.onchange = () => example(WHEN, when, whenValue);
    act.onchange = () => example(DO, act, actValue);
    example(WHEN, when, whenValue);
    example(DO, act, actValue);
    const add = press('Add rule', () => {
      const start = (PLAIN_TRIGGERS as readonly string[]).includes(when.value) ? when.value : `${when.value} ${whenValue.value}`;
      const raw = actValue.value.trim();
      const pair = raw.split(/[\s,]+/).map(Number);
      const key = act.value;
      const value = key === 'vanish' ? true : key === 'push' || key === 'move' || (key === 'teleport' && pair.length === 2 && pair.every(Number.isFinite)) ? pair : ['say', 'play', 'teleport', 'become', 'make', 'sparkle', 'signal'].includes(key) ? raw : Number(raw);
      apply((copy) => {
        const list = (copy.rules ??= []) as Data[];
        // The same moment, so it belongs together
        const same = list.find((rule) => rule.when === start && !rule.if && rule[key] === undefined);
        if (same) same[key] = value;
        else list.push({ when: start, [key]: value });
      }, true);
    });

    text.value = written();
    text.setAttribute('aria-label', 'The thing as text');
    text.onchange = () => {
      try {
        const next = shortThing(checkThing(JSON.parse(text.value), this.#host.wild()));
        apply((copy) => {
          for (const key of Object.keys(copy)) delete copy[key];
          Object.assign(copy, next);
        }, true);
      } catch (error) {
        note.textContent = reason(error);
        note.classList.add('wrong');
      }
    };
    const palette = () => this.#palette((letter) => {
      this.#color = letter;
      this.#panel.querySelector('.palette')!.replaceWith(palette());
    }, true);
    return [
      make('div', { className: 'line' }, which, more, step),
      canvas, palette(),
      field('name', 'Name', name), field('moves', 'It', moves),
      check('solid', 'You can stand on it', full.looks[START].solid), check('glow', 'It glows', full.glow), check('secret', 'Keep secret what it does', full.secret),
      ...THING_FIELDS.map(slider),
      make('div', { className: 'rules' }, ...rules),
      make('div', { className: 'line' }, 'When ', when, whenValue), make('div', { className: 'line' }, 'then ', act, actValue), add,
      note,
      make('details', {}, make('summary', {}, 'As text, for everything else'), text),
    ];
  }

  #canvas(rows: string[], width: number, height: number, arrow: boolean, changed: (grid: string[][]) => void, mirror = false) {
    const grid = centered(rows.length ? rows : ['.'], width, height);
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
      // Everything flies to the right.
      ctx.fillStyle = '#ffffff40';
      if (arrow) ctx.fillRect(width * cell - 5, (height * cell) / 2 - 6, 4, 12);
    };
    paint();
    const draw = (event: PointerEvent) => {
      if (event.type === 'pointerdown') canvas.setPointerCapture(event.pointerId);
      else if (!canvas.hasPointerCapture(event.pointerId)) return;
      const box = canvas.getBoundingClientRect();
      const x = Math.floor(((event.clientX - box.left) / box.width) * width);
      const y = Math.floor(((event.clientY - box.top) / box.height) * height);
      if (grid[y]?.[x] === undefined || (event.type === 'pointermove' && grid[y][x] === this.#color)) return;
      grid[y][x] = this.#color;
      if (mirror && this.#mirror) grid[height - 1 - y][x] = this.#color;
      paint();
      changed(grid);
    };
    canvas.addEventListener('pointerdown', draw);
    canvas.addEventListener('pointermove', draw);
    canvas.setAttribute('aria-label', 'Drawing');
    return canvas;
  }

  #editor(kind: Kind) {
    const draft = this.#drafts[kind];
    const { width, height } = SIZES[kind];
    const note = make('p', { className: 'note' });
    const go = make('button', { type: 'button', className: 'primary', textContent: DONE[kind] });
    const judge = () => {
      note.classList.remove('wrong');
      if (kind === 'ship') return (note.textContent = 'Only the looks change. All ships fly the same.');
      const values: Record<string, unknown> = { ...Object.fromEntries(FIELDS[kind].map(({ name, start }) => [name, start])), trail: '', ...draft };
      const [cost, budget] = [gadgetCost(values as unknown as Gadget), gadgetBudget(Number(values.reload), this.#host.wild())];
      note.textContent = this.#host.wild() ? 'No limits here.' : `${cost} of ${budget} points`;
      note.classList.toggle('wrong', cost > budget);
    };
    const keep = () => {
      localStorage.setItem(KEY, JSON.stringify(this.#drafts));
      judge();
    };
    const canvas = this.#canvas(draft.rows, width, height, true, (grid) => ((draft.rows = trimmed(grid)), keep()), kind === 'ship');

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
    const empty = make('button', { type: 'button', textContent: 'Empty', onclick: () => ((draft.rows = []), keep(), this.#show()) });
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
        else this.#host.gadget(draft);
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
