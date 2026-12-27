/**
 * Sends and receives tunnel messages over the Nostr relays that Trystero has
 * already connected to for matchmaking. Sharing its connections saves phones
 * from opening more, and Trystero reopens them when they drop.
 */

/** A relay that asks us to slow down gets a break. */
const BREAK = 10_000;
/** After this long in the background, connections may look open but be dead. */
const STALE_AFTER = 4000;

/** Shows what happens to the connections, at /play?debug. */
export const diagnostics = { log: (_text: string) => {} };

type Source = {
  /** Trystero's current connections, by relay address. */
  sockets(): Record<string, WebSocket>;
  /** Replaces all connections with fresh ones. */
  reconnect(): void;
};
let source: Source = { sockets: () => ({}), reconnect: () => {} };
export function useRelays(from: Source) {
  source = from;
}

type Handler = (content: string, event: unknown) => void;

export class Relay {
  /** Average time until the relay confirms a message. */
  delay = Infinity;
  #name: string;
  #url: string;
  #socket: WebSocket | null = null;
  #listeners = new Map<string, { kind: number; handler: Handler }>();
  #sentAt = new Map<string, number>();
  #pausedUntil = 0;
  #confirmed = false;

  constructor(url: string) {
    this.#url = url;
    this.#name = new URL(url).hostname;
  }

  get ready() {
    this.#follow();
    return this.#socket !== null && Date.now() >= this.#pausedUntil;
  }

  listen(topic: string, kind: number, handler: Handler) {
    this.#listeners.set(topic, { kind, handler });
    this.#follow();
    this.#subscribe(topic);
  }

  unlisten(topic: string) {
    this.#listeners.delete(topic);
    this.#send(['CLOSE', topic]);
  }

  send(id: string, text: string) {
    if (this.#sentAt.size > 50) this.#sentAt.clear();
    this.#sentAt.set(id, Date.now());
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(text);
  }

  #send(message: unknown[]) {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }

  /** Switches to Trystero's current connection, which changes whenever it reconnects. */
  #follow() {
    const current = source.sockets()[this.#url];
    const open = current?.readyState === WebSocket.OPEN ? current : null;
    if (open === this.#socket) return;
    this.#socket?.removeEventListener('message', this.#onMessage);
    this.#socket = open;
    diagnostics.log(`${this.#name} ${open ? 'connected' : 'lost'}`);
    if (!open) return;
    this.#confirmed = false;
    open.addEventListener('message', this.#onMessage);
    for (const topic of this.#listeners.keys()) this.#subscribe(topic);
  }

  #subscribe(topic: string) {
    const { kind } = this.#listeners.get(topic)!;
    // Some relays keep messages for a while that nobody asked them to keep.
    this.#send(['REQ', topic, { kinds: [kind], '#x': [topic], since: Math.floor(Date.now() / 1000) - 5 }]);
  }

  #onMessage = ({ data }: MessageEvent) => {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!Array.isArray(message)) return;
    const [type, id, body, reason] = message;
    if (type === 'EVENT' && typeof body?.content === 'string') this.#listeners.get(id)?.handler(body.content, body);
    if (type === 'CLOSED' && this.#listeners.has(id)) this.#pause(`stopped listening: ${body}`);
    if (type !== 'OK' || !this.#sentAt.has(id)) return;
    const delay = Date.now() - this.#sentAt.get(id)!;
    this.#sentAt.delete(id);
    if (body === true) {
      this.delay = this.delay === Infinity ? delay : this.delay * 0.8 + delay * 0.2;
      if (!this.#confirmed) diagnostics.log(`${this.#name} accepts messages (${delay} ms)`);
      this.#confirmed = true;
    } else if (!/^duplicate/.test(String(reason))) this.#pause(`refused: ${reason}`);
  };

  #pause(why: string) {
    diagnostics.log(`${this.#name} ${why.slice(0, 90)}`);
    this.#pausedUntil = Date.now() + BREAK;
    setTimeout(() => {
      for (const topic of this.#listeners.keys()) this.#subscribe(topic);
    }, BREAK);
  }
}

const relays = new Map<string, Relay>();

export function getRelay(url: string) {
  let relay = relays.get(url);
  if (!relay) relays.set(url, (relay = new Relay(url)));
  return relay;
}

let hiddenAt = 0;
globalThis.document?.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (Date.now() - hiddenAt > STALE_AFTER) {
    diagnostics.log(`back after ${Math.round((Date.now() - hiddenAt) / 1000)} s`);
    source.reconnect();
  }
});
