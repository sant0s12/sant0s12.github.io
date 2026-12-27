/**
 * Connections to public Nostr relays. There is one per relay, shared by all
 * tunnels. Phones cut connections whenever the page is in the background, so
 * lost ones come back by themselves.
 */

const FIRST_RETRY = 500;
const LAST_RETRY = 8000;
/** A relay that asks us to slow down gets a break. */
const BREAK = 10_000;
/** After this long in the background, connections may look open but be dead. */
const STALE_AFTER = 4000;

/** Shows what happens to the connections, at /play?debug. */
export const diagnostics = { log: (_text: string) => {} };

export class Relay {
  /** Average time until the relay confirms a message. */
  delay = Infinity;
  #name: string;
  #url: string;
  #socket: WebSocket | null = null;
  #listeners = new Map<string, (content: string) => void>();
  #sentAt = new Map<string, number>();
  #retry = FIRST_RETRY;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pausedUntil = 0;
  #refused = false;

  constructor(url: string) {
    this.#url = url;
    this.#name = new URL(url).hostname;
  }

  get ready() {
    return this.#socket?.readyState === WebSocket.OPEN && Date.now() >= this.#pausedUntil;
  }

  listen(topic: string, kind: number, handler: (content: string) => void) {
    this.#kind = kind;
    this.#listeners.set(topic, handler);
    if (this.#socket?.readyState === WebSocket.OPEN) this.#subscribe(topic);
    else if (!this.#socket && this.#timer === undefined) this.#connect();
  }
  #kind = 0;

  unlisten(topic: string) {
    this.#listeners.delete(topic);
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(['CLOSE', topic]));
    if (!this.#listeners.size) this.#disconnect();
  }

  send(id: string, text: string) {
    if (this.#sentAt.size > 50) this.#sentAt.clear();
    this.#sentAt.set(id, Date.now());
    this.#socket?.send(text);
  }

  /** Starts over with a fresh connection. */
  restart() {
    this.#disconnect();
    this.#retry = FIRST_RETRY;
    if (this.#listeners.size) this.#connect();
  }

  #disconnect() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const socket = this.#socket;
    this.#socket = null;
    socket?.close();
  }

  #subscribe(topic: string) {
    this.#socket?.send(JSON.stringify(['REQ', topic, { kinds: [this.#kind], '#x': [topic] }]));
  }

  #connect() {
    this.#timer = undefined;
    if (this.#refused) return;
    const socket = new WebSocket(this.#url);
    this.#socket = socket;
    socket.onopen = () => {
      if (this.#socket !== socket) return;
      diagnostics.log(`${this.#name} connected`);
      for (const topic of this.#listeners.keys()) this.#subscribe(topic);
    };
    socket.onclose = () => {
      if (this.#socket !== socket) return;
      diagnostics.log(`${this.#name} lost`);
      this.#socket = null;
      if (!this.#listeners.size) return;
      this.#timer = setTimeout(() => this.#connect(), this.#retry);
      this.#retry = Math.min(this.#retry * 2, LAST_RETRY);
    };
    socket.onmessage = ({ data }) => {
      if (this.#socket === socket) this.#receive(data);
    };
  }

  #receive(data: unknown) {
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      return;
    }
    if (!Array.isArray(message)) return;
    const [type, id, body, reason] = message;
    if (type === 'EVENT' && typeof body?.content === 'string') this.#listeners.get(id)?.(body.content);
    if (type === 'OK' && this.#sentAt.has(id)) {
      const delay = Date.now() - this.#sentAt.get(id)!;
      this.#sentAt.delete(id);
      if (body === true) {
        this.delay = this.delay === Infinity ? delay : this.delay * 0.8 + delay * 0.2;
        this.#retry = FIRST_RETRY;
      }
    }
    if (type === 'OK' && body === false) this.#complaint(String(reason));
    if (type === 'CLOSED') this.#complaint(String(body), true);
  }

  #complaint(reason: string, unsubscribed = false) {
    if (/^duplicate/.test(reason)) return;
    diagnostics.log(`${this.#name}: ${reason.slice(0, 80)}`);
    if (/^(blocked|restricted|auth-required|pow)/.test(reason)) {
      this.#refused = true;
      this.#disconnect();
    } else {
      this.#pausedUntil = Date.now() + BREAK;
      if (unsubscribed) this.#socket?.close();
    }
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
  else if (Date.now() - hiddenAt > STALE_AFTER) for (const relay of relays.values()) relay.restart();
});
