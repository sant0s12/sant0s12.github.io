/**
 * Just enough of a browser to run the game in Node: nothing is drawn, and other
 * players are only reached through the relays, because Node has no WebRTC.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folder } from './home.ts';

const nothing = () => {};

/** Pretends to paint. */
const pen = new Proxy({} as Record<string | symbol, unknown>, {
  get(target, key) {
    if (key === 'getImageData' || key === 'createImageData') {
      return (...size: number[]) => {
        const [width, height] = size.slice(-2);
        return { width, height, data: new Uint8ClampedArray(width * height * 4) };
      };
    }
    return target[key] ?? (() => pen);
  },
});

/** Stands in for every element of the page. */
class Part extends EventTarget {
  hidden = false;
  disabled = false;
  textContent = '';
  className = '';
  value = '';
  type = '';
  placeholder = '';
  width = 0;
  height = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollHeight = 0;
  childElementCount = 0;
  firstElementChild = null;
  children = [];
  onclick = null;
  setPointerCapture = nothing;
  dataset = {};
  style = { setProperty: nothing };
  classList = { add: nothing, remove: nothing, toggle: nothing };
  append = nothing;
  replaceChildren = nothing;
  setAttribute = nothing;
  focus = nothing;
  blur = nothing;
  remove = nothing;
  querySelectorAll = () => [];
  querySelector = () => new Part();
  getContext = () => pen;
  get parentElement() {
    return new Part();
  }
}

const parts = new Map<string, Part>();
const page = Object.assign(new EventTarget(), {
  hidden: false,
  visibilityState: 'visible',
  title: '',
  documentElement: new Part(),
  fonts: { load: async () => [] },
  createElement: () => new Part(),
  getElementById(id: string) {
    // Nobody draws by hand here.
    if (!parts.has(id)) parts.set(id, Object.assign(new Part(), { hidden: id === 'studio' }));
    return parts.get(id);
  },
});

/** Remembered between games, so the owner of the site isn't alerted every time. */
const memoryFile = join(folder, 'memory.json');
const memory = new Map<string, string>(existsSync(memoryFile) ? JSON.parse(readFileSync(memoryFile, 'utf8')) : []);

const letters = (count: number) => randomBytes(count).toString('hex').slice(0, count);
const fingerprint = randomBytes(32).toString('hex').toUpperCase().match(/../g)!.join(':');

type Description = { type: string; sdp: string };

/**
 * Describes a connection the way browsers do, but never opens it. That's enough
 * for Trystero to introduce the players, who then use the relays (see tunnel.ts).
 */
class NoDirectConnection extends EventTarget {
  static generateCertificate = async () => ({});
  #closed = false;
  #signaling = 'stable';
  #local: Description | null = null;
  #remote: Description | null = null;
  #ufrag = letters(8);
  #pwd = letters(24);

  // Getters like in browsers, because punch.ts puts its own on top.
  get connectionState() {
    return this.#closed ? 'closed' : 'new';
  }
  get iceConnectionState() {
    return this.connectionState;
  }
  get iceGatheringState() {
    return 'complete';
  }
  get signalingState() {
    return this.#closed ? 'closed' : this.#signaling;
  }
  get localDescription() {
    return this.#local;
  }
  get remoteDescription() {
    return this.#remote;
  }
  createDataChannel() {
    return Object.assign(new EventTarget(), { readyState: 'connecting', close: nothing });
  }
  async setLocalDescription(wanted?: Description) {
    if (wanted?.type === 'rollback') {
      this.#local = null;
      this.#signaling = 'stable';
      return;
    }
    const answers = this.#signaling === 'have-remote-offer';
    this.#local = { type: answers ? 'answer' : 'offer', sdp: this.#describe(answers) };
    this.#signaling = answers ? 'stable' : 'have-local-offer';
  }
  async setRemoteDescription(description: Description) {
    this.#remote = description;
    this.#signaling = description.type === 'offer' ? 'have-remote-offer' : 'stable';
  }
  async addIceCandidate() {}
  close() {
    this.#closed = true;
  }
  #describe(answers: boolean) {
    const mid = (answers && /^a=mid:(\S+)/m.exec(this.#remote!.sdp)?.[1]) || '0';
    return [
      'v=0',
      `o=- ${parseInt(randomBytes(6).toString('hex'), 16)} 2 IN IP4 127.0.0.1`,
      's=-',
      't=0 0',
      `a=group:BUNDLE ${mid}`,
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      `a=ice-ufrag:${this.#ufrag}`,
      `a=ice-pwd:${this.#pwd}`,
      'a=ice-options:trickle',
      `a=fingerprint:sha-256 ${fingerprint}`,
      `a=setup:${answers ? 'active' : 'actpass'}`,
      `a=mid:${mid}`,
      'a=sctp-port:5000',
      'a=max-message-size:262144',
      '',
    ].join('\r\n');
  }
}

const events = new EventTarget();
Object.assign(globalThis, {
  window: globalThis,
  document: page,
  // `relay` turns direct connections off.
  location: new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/play?relay`, import.meta.env.SITE),
  localStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem(key: string, value: string) {
      memory.set(key, value);
      writeFileSync(memoryFile, JSON.stringify([...memory]));
    },
  },
  devicePixelRatio: 1,
  matchMedia: () => ({ matches: false }),
  requestAnimationFrame: (run: (now: number) => void) => setTimeout(() => run(performance.now()), 16),
  cancelAnimationFrame: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
  ResizeObserver: class {
    observe() {}
  },
  RTCPeerConnection: NoDirectConnection,
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
});
