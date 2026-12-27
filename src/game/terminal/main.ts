/**
 * The game for agents, without a browser. `join` starts it in the background,
 * and every other command talks to it. See agent-guide.md.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import guide from '../agent-guide.md?raw';
import type { Dogfight, Held } from '../agent.ts';
import { address, folder } from './socket.ts';
import { describe, parsePress, tellEvents } from './words.ts';

type Request = { args: string[]; cwd: string };

const SERVE = '--serve';
const logFile = join(folder, 'log.txt');
/** Whoever stops playing without `leave` shouldn't stay in the arena. */
const FORGOTTEN_AFTER = 10 * 60_000;
const ANSWERS = ['ask', 'accept', 'decline', 'end'] as const;

// ── The game in the background ──────────────────────────────────────────────

async function serve() {
  await import('./page.ts');
  await import('../main.ts');
  const { dogfight } = globalThis as unknown as { dogfight: Dogfight };
  let notes: string[] = [];
  console.log = (...parts) => {
    notes = [...notes, parts.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')].slice(-20);
  };
  const playing = () => (dogfight.look() as { playing: boolean }).playing;

  const report = (before = '', view = true) =>
    [before, tellEvents(dogfight.news()), notes.splice(0).map((note) => `Your code: ${note}`).join('\n'), view && describe(dogfight.look())]
      .filter(Boolean)
      .join('\n');
  /** Nothing changed after something that didn't work, so no need to look again. */
  const tried = (worked: boolean, yes: string, no: string): [string, boolean] => [worked ? yes : no, worked];
  const waitFor = async (seconds: unknown, fallback: number) => {
    const { events } = await dogfight.wait(Number(seconds) > 0 ? Number(seconds) : fallback);
    return report(tellEvents(events));
  };
  /** Steps after the first only run while we live and stay on the same planet. */
  async function press(args: string[]) {
    const where = () => {
      const { place, you } = dogfight.look() as { place: string; you: { alive: boolean } };
      return `${place} ${you.alive}`;
    };
    const start = where();
    for (const { controls, seconds } of parsePress(args)) {
      await dogfight.press(controls, seconds);
      if (where() !== start) break;
    }
    return report();
  }
  async function drive([file, seconds]: string[], cwd: string) {
    if (!file) return 'Which file? It needs: export default (view) => ({ … })';
    if (file === 'stop') {
      dogfight.drive(null);
      return report('Your code stopped.');
    }
    const code = await import(`${pathToFileURL(resolve(cwd, file)).href}?${Date.now()}`);
    if (typeof code.default !== 'function') return `${file} needs: export default (view) => ({ … })`;
    dogfight.drive(code.default as (view: object) => Held);
    return waitFor(seconds, 3);
  }
  function coop(args: string[]) {
    const answer = ANSWERS.find((one) => one === args.at(-1)) ?? 'ask';
    const name = (args.length > 1 && answer === args.at(-1) ? args.slice(0, -1) : args).join(' ');
    return report(dogfight.coop(name, answer) ? 'Done.' : `That didn't work. Is "${name}" here, and does "${answer}" fit?`, false);
  }

  async function run({ args: [command, ...rest], cwd }: Request): Promise<string> {
    if (command === 'join') {
      if (playing()) return "You're already in the game. Use leave first to start over.";
      const practice = rest.includes('--practice');
      await dogfight.join(rest.filter((arg) => arg !== '--practice').join(' '), { practice });
      return report(practice ? 'Practice against a bot.' : 'Joined. Finding other players takes up to 20 seconds, so wait a bit.');
    }
    if (!playing()) return "You're not in the game. Use join first.";
    switch (command) {
      case 'look':
        return rest.includes('--json') ? JSON.stringify(dogfight.look()) : report();
      case 'press':
        return press(rest);
      case 'drive':
        return drive(rest, cwd);
      case 'wait':
        return waitFor(rest[0], 20);
      case 'act':
        return report(...tried(dogfight.act(), 'Done.', "Nothing to do here. Fly over a planet to land, or go back to your ship to take off."));
      case 'rocket':
        return report(...tried(dogfight.rocket(), 'Launched.', "You can't right now. Crates in space and the workshop have rockets."));
      case 'buy':
        return report(...tried(dogfight.buy(rest[0] ?? ''), 'Bought.', "You can't buy that. You need to be at your ship and have enough crystals."));
      case 'say':
        return report(dogfight.say(rest.join(' ')) ? 'Sent.' : "Couldn't send that. Chat only works online.", false);
      case 'coop':
        return coop(rest);
      case 'leave':
        dogfight.leave();
        return 'You left the game.';
      default:
        return `There is no "${command}". See help.`;
    }
  }

  /** Gives the goodbye to the other players time to go out. */
  const stop = () => {
    if (playing()) dogfight.leave();
    server.close();
    setTimeout(() => process.exit(), 1500);
  };
  let forgotten = setTimeout(stop, FORGOTTEN_AFTER);
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clearTimeout(forgotten);
    forgotten = setTimeout(stop, FORGOTTEN_AFTER);
    let text = '';
    socket.on('error', () => {});
    socket.setEncoding('utf8').on('data', (part) => (text += part));
    socket.on('end', async () => {
      try {
        socket.end(await run(JSON.parse(text)));
      } catch (error) {
        socket.end(`${error instanceof Error ? error.message : error}`);
      }
      if (!playing()) stop();
    });
  });
  if (process.platform !== 'win32') rmSync(address, { force: true });
  server.listen(address);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);
  // A mistake in an agent's code or one bad connection must not end the game.
  process.on('unhandledRejection', (error) => console.error(error));
}

// ── Commands ────────────────────────────────────────────────────────────────

/** Asks the running game. Null if there is none. */
const ask = (request: Request) =>
  new Promise<string | null>((done, failed) => {
    let answer = '';
    const socket = connect(address, () => socket.end(JSON.stringify(request)));
    socket.setEncoding('utf8');
    socket.on('data', (part) => (answer += part));
    socket.on('end', () => done(answer));
    socket.on('error', (error: NodeJS.ErrnoException) =>
      ['ENOENT', 'ECONNREFUSED'].includes(error.code ?? '') ? done(null) : failed(error),
    );
  });

function startGame() {
  const log = openSync(logFile, 'w', 0o600);
  spawn(process.execPath, [fileURLToPath(import.meta.url), SERVE], {
    detached: true,
    stdio: ['ignore', log, log],
    // Node only uses a proxy from the environment when it's told to.
    env: { ...process.env, NODE_USE_ENV_PROXY: '1' },
  }).unref();
  closeSync(log);
}

async function command(args: string[]) {
  if (!args.length || /^(--?)?h(elp)?$/.test(args[0])) return guide;
  const request = { args, cwd: process.cwd() };
  const answer = await ask(request);
  if (answer !== null) return answer;
  if (args[0] !== 'join') return "You're not in the game. Use join first.";
  startGame();
  for (let i = 0; i < 100; i++) {
    await new Promise((done) => setTimeout(done, 100));
    const first = await ask(request);
    if (first !== null) return first;
  }
  return `The game didn't start:\n${readFileSync(logFile, 'utf8').slice(-2000)}`;
}

if (typeof WebSocket === 'undefined') console.log('This needs Node 22 or newer.');
else if (process.argv[2] === SERVE) await serve();
else console.log(await command(process.argv.slice(2)));
