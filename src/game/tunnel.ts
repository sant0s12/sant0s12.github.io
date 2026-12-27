/**
 * Last resort for players whose networks can't reach each other: carries the
 * encrypted connection over public Nostr relays, as ordinary web traffic.
 *
 * It uses the relays that matchmaking already chose, which are the same for both
 * players, and finds out which of them work well. Volunteers run these relays, so
 * messages are bundled, spread over the good relays, and of a kind they don't store.
 */
import { diagnostics, getRelay, type Relay } from './relays.ts';
import { getPublicKey, schnorr, utils } from '@noble/secp256k1';

const COPIES = 2;
/** Ephemeral events: relays pass them on without keeping them. */
const KIND = 25117;
const BUNDLE_EVERY = 130;
const HELLO_EVERY = 700;
/** How often a bundle goes to every relay, to notice which ones work. */
const PROBE_EVERY = 5000;
/** The other player may start later, after trying longer to connect directly. */
const CONNECT_LIMIT = 25_000;
const HEARD_RECENTLY = 12_000;
/** Relays this much slower than the fastest one are only used if there's nothing better. */
const SLOWER_BY = 250;
const MAX_RELAYS = 8;
/** Number of bundles that are signed in advance, and count as soon as they arrive. */
const OUT_OF_ORDER = 0xffffffff;
const SILENCE_LIMIT = 20_000;
/** A hidden page may be paused, or run its timers only once a minute. */
const HIDDEN_SILENCE_LIMIT = 75_000;
/** Longer gaps between ticks mean that this page was paused. */
const PAUSED = 3000;
/** Time to hear from the other player again after a pause. */
const WAKE_UP = 10_000;
/** How long to wait for a missing bundle before going on without it. */
const GAP_WAIT = 500;
const MAX_WAITING = 64;

const GOODBYE = 1;
const HIDDEN = 2;

type Bytes = Uint8Array<ArrayBuffer>;
const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string): Bytes => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

let openTunnels = 0;
/** Time between updates. Grows with the number of tunnels, so the relays never notice more players. */
export const tunnelInterval = () => BUNDLE_EVERY * Math.max(1, openTunnels);

/** Somebody else sends through the same relays, or stopped to. */
export const shareRelays = (starts: boolean) => void (openTunnels += starts ? 1 : -1);

export type TunnelKey = { privateKey: CryptoKey; publicKey: string };

/** One key pair per visit. The public half travels inside the signed handshake. */
export async function createTunnelKey(): Promise<TunnelKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  return {
    privateKey: pair.privateKey,
    publicKey: hex(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
  };
}

/**
 * Bundle layout: number (4 bytes), flags (1), relays the sender hears us on, one
 * bit each (1), then every message with its length (4) in front.
 */
export function packBundle(number: number, flags: number, heard: number, messages: Uint8Array[]): Bytes {
  const size = messages.reduce((sum, message) => sum + 4 + message.length, 6);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, number);
  bytes[4] = flags;
  bytes[5] = heard;
  let at = 6;
  for (const message of messages) {
    view.setUint32(at, message.length);
    bytes.set(message, at + 4);
    at += 4 + message.length;
  }
  return bytes;
}

export function unpackBundle(bytes: Bytes) {
  if (bytes.length < 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const messages: Bytes[] = [];
  let at = 6;
  while (at < bytes.length) {
    if (at + 4 > bytes.length) return null;
    const length = view.getUint32(at);
    if (at + 4 + length > bytes.length) return null;
    messages.push(bytes.slice(at + 4, at + 4 + length));
    at += 4 + length;
  }
  return { number: view.getUint32(0), flags: bytes[4], heard: bytes[5], messages };
}

type RelayState = { bit: number; delay: number };


/** Relays to send over: ones the other player hears us on, without the slow ones. */
export function goodRelays<T extends RelayState>(relays: T[], heard: number): T[] {
  const working = relays.filter((relay) => heard & relay.bit);
  if (!working.length) return relays;
  const fastest = Math.min(...working.map((relay) => relay.delay));
  const fast = working.filter((relay) => relay.delay <= fastest + SLOWER_BY);
  if (fast.length >= COPIES) return fast;
  return working.sort((a, b) => a.delay - b.delay).slice(0, COPIES);
}

/** Puts bundles back in order, drops copies, and skips ones that never arrive. */
export function inOrder<T>(deliver: (item: T) => void, wait = GAP_WAIT) {
  const waiting = new Map<number, T>();
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    while (waiting.has(next)) {
      const item = waiting.get(next)!;
      waiting.delete(next);
      next += 1;
      deliver(item);
    }
    clearTimeout(timer);
    timer = undefined;
    if (waiting.size) timer = setTimeout(skip, wait);
  };
  const skip = () => {
    next = Math.min(...waiting.keys());
    flush();
  };
  return {
    add(number: number, item: T) {
      if (number < next || waiting.has(number)) return;
      waiting.set(number, item);
      if (waiting.size > MAX_WAITING) skip();
      else if (number === next || timer === undefined) flush();
    },
    stop: () => clearTimeout(timer),
  };
}

async function deriveSide(shared: CryptoKey, salt: Bytes, receiver: string) {
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(`starfolly tunnel to ${receiver}`) },
    shared,
    384,
  );
  return {
    topic: hex(new Uint8Array(bits, 32, 16)),
    key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
  };
}

type Sealed = { id: string; text: string };
type Link = { relay: Relay; bit: number; lastHeard: number };

type Options = {
  /** In the same order on both sides. */
  relays: string[];
  own: TunnelKey;
  theirPublicKey: string;
  /** The same text on both sides, different for every connection. */
  salt: string;
  onOpen(tunnel: Tunnel): void;
  onGiveUp(): void;
};

/** Looks enough like an RTCDataChannel to take its place. */
export class Tunnel {
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  readyState: RTCDataChannelState = 'connecting';

  #options: Options;
  /** The same short code on both sides, to match their logs. */
  #code = '????';
  #log = (text: string) => diagnostics.log(`[${this.#code}] ${text}`);
  #unreadable = false;
  #links: Link[] = [];
  #turn = 0;
  /** Signed in advance, because a closing page has no time to do it. */
  #prepared = new Map<number, Sealed>();
  #onPageHide = () => {
    this.#sendPrepared(GOODBYE);
    this.close();
  };
  #onVisibility = () => {
    if (document.hidden) this.#sendPrepared(HIDDEN);
    else this.#lastProbe = 0;
  };
  #sent = 0;
  #queue: Uint8Array[] = [];
  #heardThem = false;
  #theyHear = 0;
  #lastProbe = 0;
  #lastHeard = 0;
  #started = Date.now();
  #lastTick = Date.now();
  #theyAreHidden = false;
  #lastBundle = 0;
  #ticker: ReturnType<typeof setInterval> | undefined;
  #signingKey = utils.randomSecretKey();
  #signer = '';
  #outgoing: Awaited<ReturnType<typeof deriveSide>> | null = null;
  #incoming: Awaited<ReturnType<typeof deriveSide>> | null = null;
  #sorter = inOrder<{ heard: number; messages: Bytes[] }>((bundle) => this.#deliver(bundle));

  constructor(options: Options) {
    this.#options = options;
    this.#start().catch((error) => {
      this.#log(`failed: ${error}`);
      this.close();
    });
  }

  get bufferedAmount() {
    return 0;
  }

  send(data: ArrayBuffer | ArrayBufferView) {
    if (this.readyState !== 'open') return;
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    this.#queue.push(view.slice());
  }

  close() {
    if (this.readyState === 'closed') return;
    const wasOpen = this.readyState === 'open';
    this.readyState = 'closed';
    if (wasOpen) openTunnels -= 1;
    clearInterval(this.#ticker);
    removeEventListener('pagehide', this.#onPageHide);
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#log(wasOpen ? 'ended' : 'closed before it worked');
    this.#sorter.stop();
    const finish = () => {
      for (const { relay } of this.#links) relay.unlisten(this.#incoming!.topic);
      this.#links = [];
    };
    if (this.#outgoing) void this.#publish(GOODBYE, true).then(finish, finish);
    else finish();
    if (wasOpen) this.onclose?.();
    else this.#options.onGiveUp();
  }

  async #start() {
    const { own, theirPublicKey, salt } = this.#options;
    const theirs = await crypto.subtle.importKey(
      'raw',
      fromHex(theirPublicKey),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    );
    const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, own.privateKey, 256);
    const shared = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits']);
    this.#outgoing = await deriveSide(shared, encoder.encode(salt), theirPublicKey);
    this.#incoming = await deriveSide(shared, encoder.encode(salt), own.publicKey);
    this.#signer = hex(getPublicKey(this.#signingKey).slice(1));
    if (this.readyState === 'closed') return;
    this.#lastHeard = Date.now();
    const urls = this.#options.relays.slice(0, MAX_RELAYS);
    if (!urls.length) return this.close();
    this.#code = [this.#incoming.topic, this.#outgoing.topic].sort().join('').slice(0, 4);
    this.#log(`started, ${urls.length} relays`);
    this.#links = urls.map((url, index) => ({ relay: getRelay(url), bit: 1 << index, lastHeard: -Infinity }));
    for (const link of this.#links) {
      link.relay.listen(this.#incoming.topic, KIND, (content) => void this.#receive(content, link));
    }
    this.#ticker = setInterval(() => this.#tick(), 25);
    addEventListener('pagehide', this.#onPageHide);
    document.addEventListener('visibilitychange', this.#onVisibility);
  }

  #tick() {
    const now = Date.now();
    const limit = this.#theyAreHidden ? HIDDEN_SILENCE_LIMIT : SILENCE_LIMIT;
    if (now - this.#lastTick > PAUSED) this.#lastHeard = Math.max(this.#lastHeard, now - limit + WAKE_UP);
    this.#lastTick = now;
    if (this.readyState === 'open' && now - this.#lastHeard > limit) return this.close();
    if (this.readyState === 'connecting' && now - this.#started > CONNECT_LIMIT) return this.close();
    if (!this.#links.some(({ relay }) => relay.ready)) return;
    // Players often try several connections at once. The spare ones go quiet once one works.
    const probe = now - this.#lastProbe >= (openTunnels > 0 ? PROBE_EVERY : HELLO_EVERY);
    if (!probe && (!this.#queue.length || now - this.#lastBundle < tunnelInterval())) return;
    this.#lastBundle = now;
    if (probe) this.#lastProbe = now;
    void this.#publish(document.hidden ? HIDDEN : 0, probe).catch((error) => this.#log(`can't send: ${error}`));
    if (!probe) return;
    for (const flag of [GOODBYE, HIDDEN]) {
      this.#seal(packBundle(OUT_OF_ORDER, flag, 0, [])).then(
        (sealed) => this.#prepared.set(flag, sealed),
        () => {},
      );
    }
  }

  #sendPrepared(flag: number) {
    const sealed = this.#prepared.get(flag);
    if (sealed) for (const { relay } of this.#links) if (relay.ready) relay.send(sealed.id, sealed.text);
  }

  async #publish(flags: number, everywhere: boolean) {
    const messages = this.#queue.splice(0);
    let heard = 0;
    for (const link of this.#links) if (Date.now() - link.lastHeard < HEARD_RECENTLY) heard |= link.bit;
    const { id, text } = await this.#seal(packBundle(this.#sent++, flags, heard, messages));
    const ready = this.#links
      .filter(({ relay }) => relay.ready)
      .map(({ relay, bit }) => ({ relay, bit, delay: relay.delay }));
    const good = everywhere ? ready : goodRelays(ready, this.#theyHear);
    const copies = everywhere ? ready.length : Math.min(COPIES, good.length);
    for (let i = 0; i < copies; i++) {
      good[this.#turn++ % good.length].relay.send(id, text);
    }
  }

  /** Encrypts and signs a bundle, ready to send to a relay. */
  async #seal(bundle: Bytes): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.#outgoing!.key, bundle));
    const content = btoa(Array.from([...iv, ...sealed], (byte) => String.fromCharCode(byte)).join(''));
    const createdAt = Math.floor(Date.now() / 1000);
    const tags = [['x', this.#outgoing!.topic]];
    const hash = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(JSON.stringify([0, this.#signer, createdAt, KIND, tags, content])),
      ),
    );
    const id = hex(hash);
    const sig = hex(await schnorr.signAsync(hash, this.#signingKey));
    const text = JSON.stringify([
      'EVENT',
      { id, pubkey: this.#signer, created_at: createdAt, kind: KIND, tags, content, sig },
    ]);
    return { id, text };
  }

  async #receive(content: string, link: Link) {
    try {
      const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
      const iv = bytes.slice(0, 12);
      const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, this.#incoming!.key, bytes.slice(12));
      const bundle = unpackBundle(new Uint8Array(opened));
      if (!bundle || this.readyState === 'closed') return;
      if (bundle.flags & GOODBYE) return this.close();
      link.lastHeard = this.#lastHeard = Date.now();
      this.#theyAreHidden = (bundle.flags & HIDDEN) !== 0;
      if (bundle.number === OUT_OF_ORDER) return;
      this.#sorter.add(bundle.number, bundle);
    } catch (error) {
      // Not from the other player, or damaged.
      if (!this.#unreadable) this.#log(`unreadable message: ${error}`);
      this.#unreadable = true;
    }
  }

  #deliver({ heard, messages }: { heard: number; messages: Bytes[] }) {
    if (this.readyState === 'closed') return;
    if (!this.#heardThem) {
      this.#heardThem = true;
      this.#log('hears the other player');
      this.#lastProbe = 0; // answer right away
    }
    this.#theyHear = heard;
    if (this.readyState === 'connecting' && heard) {
      this.readyState = 'open';
      openTunnels += 1;
      this.#log('works both ways');
      this.#options.onOpen(this);
    }
    for (const message of messages) this.onmessage?.({ data: message.buffer });
  }
}
