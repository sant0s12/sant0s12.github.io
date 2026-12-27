/** Where a running game keeps its files. Only this user can open the folder. */
import { mkdirSync, statSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

const { username, uid } = userInfo();
/** STARFOLLY_ID lets several agents play on the same computer. */
const id = (process.env.STARFOLLY_ID ?? 'main').replace(/[^\w-]/g, '').slice(0, 20);

export const folder = join(tmpdir(), `starfolly-${username.replace(/[^\w-]/g, '')}-${id}`);
mkdirSync(folder, { recursive: true, mode: 0o700 });
const { uid: owner, mode } = statSync(folder);
if (process.platform !== 'win32' && (owner !== uid || mode & 0o077)) {
  throw new Error(`${folder} belongs to somebody else or is open to others. Remove it first.`);
}
/** Holds the address of the running game's API. */
export const addressFile = join(folder, 'address');
export const logFile = join(folder, 'log.txt');
