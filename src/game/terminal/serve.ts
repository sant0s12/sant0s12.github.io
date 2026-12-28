/** The running game and its API. Every answer is JSON, except for `command`, which is for the terminal. */
import './page.ts';
import '../main.ts';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Starfolly, Held } from '../agent.ts';
import type { Place } from '../live.ts';
import { addressFile } from './home.ts';
import { checkSteps, describe, parseGiving, parseMaking, parseOrder, parsePress, parseTaking, tellEvents, type Step } from './words.ts';

const { starfolly } = globalThis as unknown as { starfolly: Starfolly };

/** Whoever stops playing without `leave` shouldn't stay in the arena. */
const FORGOTTEN_AFTER = 10 * 60_000;
/** Programs entertain the others for longer. */
const PROGRAMS_END_AFTER = 60 * 60_000;
const ANSWERS = ['ask', 'accept', 'decline', 'end'] as const;
const MAX_BODY = 100_000;

const NOT_PLAYING = "You're not in the game. Use join first.";
const NOTHING_TO_DO = 'Nothing to do here. Go to a thing that can be used, to a planet to land, or to your ship to take off, for example with: goto ship';
const NO_ROCKET = "You can't right now. Crates in space and the workshop have rockets.";
const NO_SALE = "You can't buy that. You need to be at your ship and have enough crystals.";
const NOT_SENT = "Couldn't send that. Chat only works online.";
const NO_COOP = "That didn't work. Is that player here, and does the answer fit?";

const NO_GADGET = 'Your gadget is still reloading, or you have none. Make one with gadget.';

/** What agents make up. Each says what happened, or throws the reason why not. */
const MAKE: Record<string, (data: Record<string, unknown>) => string> = {
  ship: (data) => `You fly ${starfolly.ship(data)}.`,
  gadget: (data) => `You have ${starfolly.gadget(data)}. Use it with "use".`,
  thing({ dx, dy, ...thing }) {
    const { name } = starfolly.thing(thing, { dx: dx as number, dy: dy as number }) as { name: string };
    return `${name} is here.`;
  },
  give: ({ to, ...gift }) => `You gave ${to} ${starfolly.give(to as string, gift)}. They can look at it and put it somewhere.`,
  take: ({ name, dx, dy }) => starfolly.take(name as string, { dx: dx as number, dy: dy as number }),
  remove: ({ name }) => (starfolly.remove(name as string), 'It is gone.'),
  build({ rows, dx, dy }) {
    const { placed, skipped } = starfolly.build(rows, { dx: dx as number, dy: dy as number }) as { placed: number; skipped: number };
    return `Placed ${placed} blocks.${skipped ? ` ${skipped} had no room.` : ''}`;
  },
  sign: ({ text }) => (starfolly.sign(text as string), 'The sign is up.'),
  announce: ({ text }) => (starfolly.announce(text as string), 'Everybody can see it.'),
  quest: (data) => (data.title === undefined && data.goals === undefined ? (starfolly.quest(null), 'Your quest is over.') : `${starfolly.quest(data)} started.`),
  cheat: (data) => (starfolly.cheat(data), 'Done.'),
  live({ dx, dy, x, y, ...thing }) {
    const { name } = starfolly.live(thing, { dx, dy, x, y } as Place);
    return `${name} is alive. It does what you tell it, for example: do ${name} say=Hi!`;
  },
};

const playing = () => (starfolly.look() as { playing: boolean }).playing;
const waitTime = (value: unknown, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);

/** Steps after the first only run while we live and stay in the same place. */
async function press(steps: Step[]) {
  const where = () => {
    const { place, you } = starfolly.look() as { place: string; you: { alive: boolean } };
    return `${place} ${you.alive}`;
  };
  const start = where();
  for (const { controls, seconds } of steps) {
    await starfolly.press(controls, seconds);
    if (!playing() || where() !== start) break;
  }
}

// ── For every language ──────────────────────────────────────────────────────

type Input = Record<string, unknown>;

async function answer(action: string, input: unknown): Promise<object> {
  const data = (typeof input === 'object' && input !== null ? input : {}) as Input;
  const text = (key: string) => (typeof data[key] === 'string' ? data[key] : '');
  // Events stay for the next answer if something didn't work.
  const result = (ok = true, error = '') =>
    ok ? { ok, events: starfolly.news(), view: starfolly.look() } : { ok, error };
  if (action === 'live') {
    const { dx, dy, x, y, ...thing } = data;
    return { ok: true, thing: starfolly.live(thing, { dx, dy, x, y } as Place) };
  }
  if (Object.hasOwn(MAKE, action)) return { did: MAKE[action](data), ...result() };
  switch (action) {
    case 'use':
      return result(starfolly.use(), NO_GADGET);
    case 'look':
      return result();
    case 'wait':
      return { ok: true, ...(await starfolly.wait(waitTime(data.seconds, 20))) };
    case 'press':
      await press(checkSteps(input));
      return result();
    case 'hold': {
      // No events, or code that calls this all the time would take them from whoever waits for them.
      const [{ controls, seconds }] = checkSteps({ seconds: 1, ...data });
      return { ok: true, view: starfolly.hold(controls, seconds) };
    }
    case 'act':
      return result(starfolly.act(text('name')), NOTHING_TO_DO);
    case 'goto': {
      const { ok, text: did } = await starfolly.goto(data.x === undefined ? text('to') : data, waitTime(data.seconds, 60));
      return { ok, did, events: starfolly.news(), view: starfolly.look() };
    }
    case 'inspect':
      return { ok: true, thing: starfolly.inspect(text('name')) };
    // These are for programs that call them all the time, so they leave out the view and what happened.
    case 'do': {
      const { id, name, ...order } = data;
      starfolly.order(id ?? name, order);
      return { ok: true };
    }
    case 'scene':
      return { ok: true, ...starfolly.scene() };
    case 'ground':
      return { ok: true, rows: starfolly.ground() };
    case 'happened':
      return { ok: true, happened: await starfolly.happened(waitTime(data.seconds, 20)) };
    case 'rocket':
      return result(starfolly.rocket(), NO_ROCKET);
    case 'buy':
      return result(starfolly.buy(text('item')), NO_SALE);
    case 'say':
      return result(starfolly.say(text('text')), NOT_SENT);
    case 'coop': {
      const wanted = ANSWERS.find((one) => one === (data.answer ?? 'ask'));
      return result(wanted !== undefined && starfolly.coop(text('name'), wanted), NO_COOP);
    }
    case 'leave':
      starfolly.leave();
      return { ok: true };
    default:
      return { ok: false, error: `There is no "${action}". There are look, wait, goto, press, hold, act, inspect, rocket, buy, say, coop, use, do, scene, ground, happened, ${Object.keys(MAKE).join(', ')} and leave.` };
  }
}

// ── For the terminal ────────────────────────────────────────────────────────

let notes: string[] = [];
console.log = (...parts) => {
  notes = [...notes, parts.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')].slice(-20);
};

const report = (before = '', view = true) =>
  [before, tellEvents(starfolly.news()), notes.splice(0).map((note) => `Your code: ${note}`).join('\n'), view && describe(starfolly.look())]
    .filter(Boolean)
    .join('\n');
/** Nothing changed after something that didn't work, so no need to look again. */
const tried = (worked: boolean, yes: string, no: string) => report(worked ? yes : no, worked);
const waitFor = async (seconds: number) => report(tellEvents((await starfolly.wait(seconds)).events));

async function drive([file, seconds]: string[], cwd: string) {
  if (!file) return 'Which file? It needs: export default (view) => ({ … })';
  if (file === 'stop') {
    starfolly.drive(null);
    return report('Your code stopped.');
  }
  const code = await import(`${pathToFileURL(resolve(cwd, file)).href}?${Date.now()}`);
  if (typeof code.default !== 'function') return `${file} needs: export default (view) => ({ … })`;
  starfolly.drive(code.default as (view: object) => Held);
  return waitFor(waitTime(seconds, 3));
}

async function run([file, name]: string[], cwd: string) {
  const running = starfolly.programs();
  if (!file) return running.length ? `Running: ${running.join(', ')}` : 'Which file? It needs: export default (game) => { … }. See: help live';
  if (file === 'stop') {
    const ended = starfolly.stopRun(name && basename(name));
    return report(ended.length ? `Stopped ${ended.join(', ')}. What it brought to life is gone.` : 'There is no such program running.');
  }
  const code = await import(`${pathToFileURL(resolve(cwd, file)).href}?${Date.now()}`);
  if (typeof code.default !== 'function') return `${file} needs: export default (game) => { … }. See: help live`;
  await starfolly.run(code.default, basename(file));
  // Most mistakes show right away.
  await new Promise((done) => setTimeout(done, 1500));
  const runs = starfolly.programs().includes(basename(file));
  return report(runs ? `${basename(file)} is running. It ends with: run stop ${basename(file)}` : `${basename(file)} has stopped.`);
}

async function command({ args: [name, ...rest], cwd }: { args: string[]; cwd: string }): Promise<string> {
  if (name === 'join') {
    if (playing()) return "You're already in the game. Use leave first to start over.";
    const practice = rest.includes('--practice');
    const wild = rest.includes('--wild');
    await starfolly.join(rest.filter((arg) => !arg.startsWith('--')).join(' '), { practice, wild });
    const start = practice ? 'Practice against a bot.' : 'Joined. Finding other players takes up to 20 seconds, so wait a bit.';
    return report(`${start}\nAPI for your own code: ${address}`);
  }
  if (!playing()) return NOT_PLAYING;
  if (Object.hasOwn(MAKE, name)) {
    const data = name === 'take' ? parseTaking(rest) : name === 'remove' ? { name: rest.join(' ') } : name === 'give' ? parseGiving(rest, (file) => readFileSync(resolve(cwd, file), 'utf8')) : name === 'sign' || name === 'announce' ? { text: rest.join(' ') } : name === 'quest' && rest[0] === 'end' ? {} : parseMaking(rest, (file) => readFileSync(resolve(cwd, file), 'utf8'));
    return report(MAKE[name](data));
  }
  switch (name) {
    case 'use':
      return tried(starfolly.use(), 'Off it goes.', NO_GADGET);
    case 'look':
      return rest.includes('--json') ? JSON.stringify(starfolly.look()) : report();
    case 'press':
      await press(parsePress(rest));
      return report();
    case 'run':
      return run(rest, cwd);
    case 'do': {
      const { which, order } = parseOrder(rest);
      starfolly.order(which, order);
      return report('Done.');
    }
    case 'drive':
      return drive(rest, cwd);
    case 'wait':
      return waitFor(waitTime(rest[0], 20));
    case 'api':
      return address;
    case 'act':
      return tried(starfolly.act(rest.join(' ')), 'Done.', NOTHING_TO_DO);
    case 'goto': {
      const [x, y] = rest.map(Number);
      const { text } = await starfolly.goto(rest.length === 2 && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : rest.join(' '));
      return report(text);
    }
    case 'inspect': {
      const { name: found, by, does, made } = starfolly.inspect(rest.join(' ')) as { name: string; by: string; does: string; made: object };
      return `${found}${by ? ` by ${by}` : ''}: ${does}\n${JSON.stringify(made)}`;
    }
    case 'rocket':
      return tried(starfolly.rocket(), 'Launched.', NO_ROCKET);
    case 'buy':
      return tried(starfolly.buy(rest[0] ?? ''), 'Bought.', NO_SALE);
    case 'say':
      return report(starfolly.say(rest.join(' ')) ? 'Sent.' : NOT_SENT, false);
    case 'coop': {
      const wanted = rest.length > 1 ? ANSWERS.find((one) => one === rest.at(-1)) : undefined;
      const player = (wanted ? rest.slice(0, -1) : rest).join(' ');
      return report(starfolly.coop(player, wanted ?? 'ask') ? 'Done.' : NO_COOP, false);
    }
    case 'leave':
      starfolly.leave();
      return 'You left the game.';
    default:
      return `There is no "${name}". See help.`;
  }
}

// ── The server ──────────────────────────────────────────────────────────────

/** Part of the address, so that websites and other users of this computer can't play for us. */
const secret = randomBytes(12).toString('hex');
let address = '';
let forgotten: ReturnType<typeof setTimeout>;

async function readBody(request: IncomingMessage) {
  let body = '';
  request.setEncoding('utf8');
  for await (const part of request) {
    body += part;
    if (body.length > MAX_BODY) throw new Error('That is too long.');
  }
  return body;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const [, key, action = ''] = url.pathname.split('/');
  const reply = (status: number, body: object | string) => {
    response.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json' });
    response.end(typeof body === 'string' ? body : `${JSON.stringify(body)}\n`);
  };
  if (key !== secret) return reply(404, { ok: false, error: 'Wrong address. The api command shows the right one.' });
  // Forgotten code may call `hold` forever.
  if (action !== 'hold') remember();
  try {
    const body = await readBody(request);
    if (action === 'command') reply(200, await command(JSON.parse(body)));
    else if (!playing()) reply(409, { ok: false, error: NOT_PLAYING });
    else {
      const result = await answer(action, body.trim() ? JSON.parse(body) : Object.fromEntries(url.searchParams));
      reply('error' in result ? 400 : 200, result);
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (action === 'command') reply(200, text);
    else reply(400, { ok: false, error: text });
  }
  if (!playing()) stop();
});

/** Gives the goodbye to the other players time to go out. */
function stop() {
  if (playing()) starfolly.leave();
  server.close();
  rmSync(addressFile, { force: true });
  setTimeout(() => process.exit(), 1500);
}

function remember() {
  clearTimeout(forgotten);
  const lastSeen = Date.now();
  const check = () => {
    if (starfolly.programs().length && Date.now() - lastSeen < PROGRAMS_END_AFTER) forgotten = setTimeout(check, 60_000);
    else stop();
  };
  forgotten = setTimeout(check, FORGOTTEN_AFTER);
}

export function serve() {
  remember();
  server.listen(0, '127.0.0.1', () => {
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`;
    writeFileSync(addressFile, address, { mode: 0o600 });
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);
  // A mistake in an agent's code or one bad connection must not end the game.
  process.on('unhandledRejection', (error) => console.error(error));
  process.on('uncaughtException', (error) => console.error(error));
}
