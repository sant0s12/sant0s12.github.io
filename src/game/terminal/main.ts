/**
 * The game for agents, without a browser. `join` starts it in the background with
 * a small HTTP API on this computer, which any language can use. The other
 * commands are a shortcut for the same API. See agent-guide.md.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs';
import { Agent, request as send } from 'node:http';
import { fileURLToPath } from 'node:url';
import guide from '../agent-guide.md?raw';
import liveGuide from '../live-guide.md?raw';
import thingsGuide from '../things-guide.md?raw';
import { addressFile, logFile } from './home.ts';

const SERVE = '--serve';

/** Asks the running game. Null if there is none. */
function ask(args: string[]) {
  let address: string;
  try {
    address = readFileSync(addressFile, 'utf8');
  } catch {
    return null;
  }
  return new Promise<string | null>((done, failed) => {
    // An agent of our own, because the default one may send this to a proxy.
    const asking = send(`${address}/command`, { method: 'POST', agent: new Agent() }, (response) => {
      let answer = '';
      response.setEncoding('utf8');
      response.on('data', (part) => (answer += part));
      response.on('end', () => (response.statusCode === 404 ? done(null) : done(answer)));
      response.on('error', failed);
    });
    asking.on('error', (error: NodeJS.ErrnoException) => (error.code === 'ECONNREFUSED' ? done(null) : failed(error)));
    asking.end(JSON.stringify({ args, cwd: process.cwd() }));
  });
}

function startGame() {
  rmSync(addressFile, { force: true });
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
  if (!args.length || /^(--?)?h(elp)?$/.test(args[0])) return args[1] === 'things' ? thingsGuide : args[1] === 'live' ? liveGuide : guide;
  const answer = await ask(args);
  if (answer !== null) return answer;
  if (args[0] !== 'join') return "You're not in the game. Use join first.";
  startGame();
  for (let i = 0; i < 100; i++) {
    await new Promise((done) => setTimeout(done, 100));
    const first = await ask(args);
    if (first !== null) return first;
  }
  return `The game didn't start:\n${readFileSync(logFile, 'utf8').slice(-2000)}`;
}

if (typeof WebSocket === 'undefined') console.log('This needs Node 22 or newer.');
else if (process.argv[2] === SERVE) await import('./serve.ts').then(({ serve }) => serve());
else console.log(await command(process.argv.slice(2)));
