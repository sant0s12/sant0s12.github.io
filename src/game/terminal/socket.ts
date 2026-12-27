/** Where the commands reach the running game. Only this user can open it. */
import { mkdirSync, statSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

const { username, uid } = userInfo();
/** DOGFIGHT_ID lets several agents play on the same computer. */
const id = (process.env.DOGFIGHT_ID ?? 'main').replace(/[^\w-]/g, '').slice(0, 20);

export const folder = join(tmpdir(), `dogfight-${username.replace(/[^\w-]/g, '')}-${id}`);
mkdirSync(folder, { recursive: true, mode: 0o700 });
const { uid: owner, mode } = statSync(folder);
if (process.platform !== 'win32' && (owner !== uid || mode & 0o077)) {
  throw new Error(`${folder} belongs to somebody else or is open to others. Remove it first.`);
}
export const address =
  process.platform === 'win32' ? `\\\\.\\pipe\\dogfight-${username}-${id}` : join(folder, 'socket');
