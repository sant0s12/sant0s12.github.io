/**
 * The open door: players who don't run this game, but a program of their own in
 * any language. They send small signed events with plain JSON through the same
 * public relays that players meet on, and get ours the same way. The format is
 * described in protocol.md. Nothing is sent this way while no such player is here.
 */
import { getPublicKey, schnorr, utils } from '@noble/secp256k1';
import { getRelay, type Relay } from './relays.ts';
import { shareRelays, tunnelInterval } from './tunnel.ts';

export const OPEN_KIND = 25118;
export const openTopic = (room: string) => `starfolly-${room}`;
const SILENCE = 20_000;
const HELLO_EVERY = 5000;
const COPIES = 2;
const MOST_AT_ONCE = 30;
const MAX_CONTENT = 60_000;
/** Only the newest of these counts. */
const LATEST = new Set(['state', 'pilot', 'mobs']);

type Message = [name: string, data: unknown, to?: string];
type Event = { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string };

const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hashOf = async ({ pubkey, created_at, kind, tags, content }: Omit<Event, 'id' | 'sig'>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([0, pubkey, created_at, kind, tags, content]))));

/** What an event says, if it's well-formed. */
export function parseOpen(content: string): { browser: boolean; number: number; messages: Message[] } | null {
  if (content.length > MAX_CONTENT) return null;
  try {
    const data = JSON.parse(content);
    if (typeof data !== 'object' || data === null || !Array.isArray(data.m) || data.m.length > 100) return null;
    if (!data.m.every((one: unknown) => Array.isArray(one) && typeof one[0] === 'string')) return null;
    return { browser: typeof data.player === 'string', number: Number.isFinite(data.n) ? data.n : 0, messages: data.m };
  } catch {
    return null;
  }
}

type Handlers = {
  join(id: string): void;
  leave(id: string): void;
  message(id: string, name: string, data: unknown): void;
};

export class OpenDoor {
  #relays: Relay[];
  #topic: string;
  #player: string;
  #on: Handlers;
  #most: number;
  #key = utils.randomSecretKey();
  #pubkey = hex(getPublicKey(this.#key).slice(1));
  #here = new Map<string, { seen: number; number: number }>();
  #gone = new Map<string, number>();
  #known = new Set<string>();
  #queue: Message[] = [];
  #number = 0;
  #turn = 0;
  #lastSend = 0;
  #lastHello = 0;
  #ticker: ReturnType<typeof setInterval>;

  /** `player` is the ID that others know us by. */
  constructor(urls: string[], room: string, player: string, most: number, on: Handlers) {
    this.#topic = openTopic(room);
    this.#player = player;
    this.#most = most;
    this.#on = on;
    this.#relays = urls.map(getRelay);
    for (const relay of this.#relays) relay.listen(this.#topic, OPEN_KIND, (_, event) => void this.#receive(event as Event));
    this.#ticker = setInterval(() => this.#tick(), 25);
  }

  has(id: string) {
    return this.#here.has(id);
  }

  /** To everybody who came in through here, or to one of them */
  send(name: string, data: unknown, to?: string) {
    if (!this.#here.size) return;
    if (LATEST.has(name)) this.#queue = this.#queue.filter(([other]) => other !== name);
    this.#queue.push(to === undefined ? [name, data] : [name, data, to]);
  }

  close() {
    clearInterval(this.#ticker);
    if (this.#here.size) {
      this.#queue = [['leave', true]];
      void this.#publish(true);
      shareRelays(false);
    }
    for (const relay of this.#relays) relay.unlisten(this.#topic);
    this.#here.clear();
  }

  #tick() {
    const now = Date.now();
    for (const [id, { seen }] of this.#here) if (now - seen > SILENCE) this.#drop(id);
    // Notices new connections, and listens there too
    for (const relay of this.#relays) void relay.ready;
    if (!this.#here.size || !this.#queue.length || now - this.#lastSend < tunnelInterval()) return;
    this.#lastSend = now;
    const everywhere = now - this.#lastHello > HELLO_EVERY;
    if (everywhere) this.#lastHello = now;
    void this.#publish(everywhere).catch(() => {});
  }

  #drop(id: string) {
    this.#here.delete(id);
    this.#gone.set(id, Date.now());
    if (!this.#here.size) {
      this.#queue = [];
      shareRelays(false);
    }
    this.#on.leave(id);
  }

  async #publish(everywhere: boolean) {
    const content = JSON.stringify({ player: this.#player, n: ++this.#number, m: this.#queue.splice(0, MOST_AT_ONCE) });
    const event = { pubkey: this.#pubkey, created_at: Math.floor(Date.now() / 1000), kind: OPEN_KIND, tags: [['x', this.#topic]], content };
    const hash = await hashOf(event);
    const id = hex(hash);
    const text = JSON.stringify(['EVENT', { ...event, id, sig: hex(await schnorr.signAsync(hash, this.#key)) }]);
    const ready = this.#relays.filter((relay) => relay.ready).sort((a, b) => a.delay - b.delay);
    // Takes turns between the faster ones, so none of them gets too much
    const good = everywhere ? ready : ready.slice(0, Math.max(COPIES, Math.ceil(ready.length * 0.7)));
    for (let i = 0; i < (everywhere ? good.length : Math.min(COPIES, good.length)); i++) good[this.#turn++ % good.length].send(id, text);
  }

  async #receive(event: Event) {
    const { id, pubkey, content, sig } = event;
    if (typeof id !== 'string' || typeof pubkey !== 'string' || pubkey === this.#pubkey || this.#known.has(id)) return;
    this.#known.add(id);
    if (this.#known.size > 500) this.#known.delete(this.#known.values().next().value!);
    const said = parseOpen(content);
    // Other browsers reach us directly.
    if (!said || said.browser || Math.abs(Date.now() / 1000 - event.created_at) > 60) return;
    try {
      const hash = await hashOf(event);
      if (hex(hash) !== id || !(await schnorr.verifyAsync(fromHex(sig), hash, fromHex(pubkey)))) return;
    } catch {
      return;
    }
    const goodbye = said.messages.some(([name]) => name === 'leave');
    let player = this.#here.get(pubkey);
    if (!player) {
      // Late copies of the last words don't bring anybody back.
      if (goodbye || this.#here.size >= this.#most || Date.now() - (this.#gone.get(pubkey) ?? 0) < 2000) return;
      if (!said.messages.some(([name]) => name === 'name')) return;
      player = { seen: 0, number: -1 };
      if (!this.#here.size) shareRelays(true);
      this.#here.set(pubkey, player);
      this.#on.join(pubkey);
    }
    player.seen = Date.now();
    if (goodbye) return this.#drop(pubkey);
    const old = said.number < player.number;
    player.number = Math.max(player.number, said.number);
    for (const [name, data, to] of said.messages) {
      if (to !== undefined && to !== this.#player) continue;
      if (!(old && LATEST.has(name))) this.#on.message(pubkey, name, data);
    }
  }
}
