/**
 * Helps two browsers behind home or mobile routers reach each other.
 *
 * WebRTC already punches through routers that keep one public port per device
 * port. Stricter ("symmetric") routers pick a new port for every destination, so
 * the port a player advertises is not the one that will reach them. Carriers
 * often hand out ports from a small block though, so ports near the advertised
 * ones are worth trying. For routers that pick from the whole range, see swarm.ts.
 */
import { diagnostics } from './relays.ts';
import { Tunnel, type TunnelKey } from './tunnel.ts';
import { isPublicAddress, parsePublicAddress, parseSwarmOffer, startSwarm } from './swarm.ts';

/** Several operators, because spotting a strict router takes two different servers. */
export const stunServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.nextcloud.com:443' },
  { urls: 'stun:stun.sipgate.net:3478' },
];

const GUESSES = 160;

/** Ports closest to the ones already seen, nearest first. */
export function guessPorts(seen: number[], count = GUESSES): number[] {
  const known = new Set(seen);
  const guesses = new Set<number>();
  for (let step = 1; guesses.size < count && step < 65536; step++) {
    for (const port of seen) {
      for (const guess of [port + step, port - step]) {
        if (guess >= 1024 && guess <= 65535 && !known.has(guess) && guesses.size < count) guesses.add(guess);
      }
    }
  }
  return [...guesses];
}

/** Stands in for a data channel until we know which connection got through. */
class Channel extends EventTarget {
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  #real: RTCDataChannel | null = null;
  #closed = false;
  #threshold = 0;

  get attached() {
    return this.#real !== null;
  }
  get readyState(): RTCDataChannelState {
    return this.#closed ? 'closed' : (this.#real?.readyState ?? 'connecting');
  }
  get bufferedAmount() {
    return this.#real?.bufferedAmount ?? 0;
  }
  get bufferedAmountLowThreshold() {
    return this.#threshold;
  }
  set bufferedAmountLowThreshold(value: number) {
    this.#threshold = value;
    if (this.#real) this.#real.bufferedAmountLowThreshold = value;
  }

  /** Uses an open channel from now on. */
  attach(channel: RTCDataChannel | Tunnel) {
    const real = channel as RTCDataChannel;
    if (this.#real || this.#closed) return;
    this.#real = real;
    real.binaryType = 'arraybuffer';
    real.bufferedAmountLowThreshold = this.#threshold;
    real.onmessage = ({ data }) => this.onmessage?.({ data });
    real.onbufferedamountlow = () => this.dispatchEvent(new Event('bufferedamountlow'));
    real.onclose = () => this.#end();
    real.onerror = (event) => {
      this.onerror?.(event);
      this.dispatchEvent(new Event('error'));
    };
    this.onopen?.();
    this.dispatchEvent(new Event('open'));
  }
  send(data: ArrayBuffer) {
    if (!this.#real) throw new DOMException('Not open yet', 'InvalidStateError');
    this.#real.send(data);
  }
  close() {
    this.#real?.close();
    this.#end();
  }
  #end() {
    if (this.#closed) return;
    this.#closed = true;
    this.onclose?.();
    this.dispatchEvent(new Event('close'));
  }
}

const SWARM = 'swarm ';
/** Time the normal way gets before the swarm starts. */
const HEAD_START = 2500;
/** Extra time before giving up on a direct connection when a swarm can't help. */
const PATIENCE = 4000;
/** Carries the tunnel key in the session description. Trystero signs all fingerprints, so nobody can swap it. */
const KEY_LINE = /^a=fingerprint:x-tunnel ([0-9a-f]{130})\r?\n?/m;
/** Sent by players who can't connect directly at all, so nobody waits for that. */
const RELAY_ONLY = 'a=x-relay-only\r\n';
/** Limits how much checking other players can make this browser do. */
const MAX_SWARMS = 6;

/**
 * An RTCPeerConnection for Trystero that also tries nearby ports, and a swarm of
 * ports when only one of the two routers is strict. If no direct way works, it
 * falls back to public relays.
 */
export function punchingConnection(certificate: RTCCertificate, tunnelKey: TunnelKey, relays: string[], onAttempts: (active: number) => void) {
  const attempts = new Set<RTCPeerConnection>();
  const track = (pc: RTCPeerConnection, active: boolean) => {
    const before = attempts.size;
    if (active) attempts.add(pc);
    else attempts.delete(pc);
    if (attempts.size !== before) onAttempts(attempts.size);
  };
  let swarmsLeft = MAX_SWARMS;
  let swarmRunning = false;

  return class extends RTCPeerConnection {
    #local = new Map<string, Set<number>>();
    #remote = new Map<string, Set<number>>();
    #guessed = false;
    #channel = new Channel();
    #delivered = false;
    #swarm: ReturnType<typeof startSwarm> | null = null;
    #swarmActive = false;
    #winner: RTCPeerConnection | null = null;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #ended = false;
    #theirKey = '';
    #relayOnly: boolean;
    #skipDirect = false;
    #tunnel: Tunnel | null = null;

    constructor(config?: RTCConfiguration) {
      super({ ...config, certificates: [certificate] });
      this.#relayOnly = config?.iceTransportPolicy === 'relay';

      // Hide a failed first connection while the swarm may still get through.
      const state = <T extends string>(real: () => T, winner: (pc: RTCPeerConnection) => T, trying: T) => () => {
        if (this.#ended) return real();
        if (this.#winner) return winner(this.#winner);
        if (this.#tunnel?.readyState === 'open') return 'connected' as T;
        const value = real();
        return this.#pending && (value === 'failed' || value === 'disconnected') ? trying : value;
      };
      let onChannel: ((event: { channel: unknown }) => void) | null = null;
      Object.defineProperties(this, {
        connectionState: { get: state(() => super.connectionState, (pc) => pc.connectionState, 'connecting') },
        iceConnectionState: {
          get: state(() => super.iceConnectionState, (pc) => pc.iceConnectionState, 'checking'),
        },
        localDescription: {
          get: () => withKey(super.localDescription, tunnelKey.publicKey, this.#relayOnly ? RELAY_ONLY : ''),
        },
        remoteDescription: { get: () => withKey(super.remoteDescription, this.#theirKey) },
        ondatachannel: {
          get: () => onChannel,
          set: (handler) => {
            onChannel = handler;
          },
        },
      });

      this.addEventListener('connectionstatechange', () => {
        if (['connected', 'failed', 'closed'].includes(this.connectionState)) track(this, false);
      });
      this.addEventListener('icecandidate', ({ candidate }) => {
        const address = candidate && parsePublicAddress(candidate.candidate);
        if (address) remember(this.#local, address);
      });
      this.addEventListener('datachannel', ({ channel }) => {
        if (channel.readyState === 'open') this.#use(channel);
        else channel.onopen = () => this.#use(channel);
      });
      this.#deliver = () => {
        if (this.#delivered) return;
        this.#delivered = true;
        onChannel?.({ channel: this.#channel });
      };
    }
    #deliver: () => void;

    /** True when the players could only reach each other through relays. */
    get relayed() {
      return this.#tunnel !== null && this.#tunnel.readyState === 'open';
    }

    /** Another way to connect is running or still to come. */
    get #pending() {
      return !this.#channel.attached && (this.#timer !== undefined || this.#swarmActive || this.#tunnel !== null);
    }

    // Trystero only uses what Channel implements.
    createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
      const real = super.createDataChannel(label, options);
      real.onopen = () => this.#use(real);
      this.#delivered = true;
      return this.#channel as unknown as RTCDataChannel;
    }

    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      const sdp = description.sdp ?? '';
      this.#theirKey = KEY_LINE.exec(sdp)?.[1] ?? '';
      if (sdp.includes(RELAY_ONLY.trim())) this.#skipDirect = true;
      try {
        await super.setRemoteDescription({ type: description.type, sdp: sdp.replace(KEY_LINE, '').replace(RELAY_ONLY, '') });
      } catch (error) {
        diagnostics.log(`can't use ${description.type}: ${error}`);
        throw error;
      }
      diagnostics.log(`got ${description.type} from a player${this.#theirKey ? '' : ', without a relay key'}`);
      if (this.#channel.attached || this.#ended) return;
      track(this, true);
      for (const line of sdp.split('\n')) this.#look(line);
      this.#timer ??= this.#relayOnly || this.#skipDirect
        ? setTimeout(() => this.#skipToTunnel(), 300)
        : setTimeout(() => this.#considerSwarm(), HEAD_START);
    }

    async addIceCandidate(candidate?: RTCIceCandidateInit | null) {
      const line = candidate?.candidate ?? '';
      if (line.startsWith(SWARM)) return this.#receiveSwarm(line.slice(SWARM.length));
      await super.addIceCandidate(candidate ?? undefined);
      this.#look(line);
    }

    close() {
      if (this.#ended) return;
      this.#ended = true;
      clearTimeout(this.#timer);
      track(this, false);
      this.#swarm?.stop();
      this.#endSwarm();
      this.#winner?.close();
      this.#tunnel?.close();
      super.close();
    }

    #use(channel: RTCDataChannel | Tunnel) {
      if (this.#channel.attached || this.#ended) return;
      clearTimeout(this.#timer);
      if (channel !== this.#tunnel) this.#tunnel?.close();
      if (!this.#winner) this.#swarm?.stop();
      this.#endSwarm();
      track(this, false);
      this.#deliver();
      this.#channel.attach(channel);
    }

    #look(line: string) {
      const address = parsePublicAddress(line);
      if (!address) return;
      const ports = remember(this.#remote, address);
      // Two public ports for one connection means the router is a strict one.
      if (this.#guessed || ports.size < 2 || !isPublicAddress(address.ip)) return;
      this.#guessed = true;
      for (const port of guessPorts([...ports])) {
        super
          .addIceCandidate({
            candidate: `candidate:9 1 udp 1677729535 ${address.ip} ${port} typ srflx raddr 0.0.0.0 rport 0`,
            sdpMLineIndex: 0,
          })
          .catch(() => {});
      }
    }

    /** The tunnel needs both descriptions, and the answering side sets its own a bit later. */
    #skipToTunnel() {
      if (this.signalingState === 'stable') this.#startTunnel();
      else this.#timer = setTimeout(() => this.#skipToTunnel(), 300);
    }

    #considerSwarm() {
      if (isStrict(this.#local) !== isStrict(this.#remote)) this.#startSwarm();
      if (!this.#swarmActive) this.#timer = setTimeout(() => this.#startTunnel(), PATIENCE);
    }

    /** Only runs once the direct ways have failed. */
    #startTunnel() {
      this.#timer = undefined;
      if (this.#tunnel || this.#channel.attached || this.#ended) return;
      if (!this.#theirKey) return this.dispatchEvent(new Event('connectionstatechange'));
      this.#tunnel = new Tunnel({
        relays,
        own: tunnelKey,
        theirPublicKey: this.#theirKey,
        salt: sharedSalt(super.localDescription?.sdp ?? '', super.remoteDescription?.sdp ?? ''),
        onOpen: (tunnel) => this.#use(tunnel),
        onGiveUp: () => {
          this.#tunnel = null;
          if (!this.#ended) this.dispatchEvent(new Event('connectionstatechange'));
        },
      });    }

    #startSwarm() {
      const ip = this.#local.keys().next().value;
      const fingerprint = /^a=fingerprint:(.+?)\r?$/m.exec(this.remoteDescription?.sdp ?? '')?.[1];
      if (this.#swarm || this.#channel.attached || this.#ended || !ip || !fingerprint) return;
      if (swarmRunning || swarmsLeft <= 0) return;
      swarmsLeft -= 1;
      swarmRunning = this.#swarmActive = true;
      this.#swarm = startSwarm(ip, {
        strict: isStrict(this.#local),
        certificate,
        remoteFingerprint: fingerprint,
        iceServers: stunServers,
        send: (offer) => {
          // Travels as an ICE candidate, so Trystero encrypts and delivers it.
          const candidate = { candidate: SWARM + JSON.stringify(offer), sdpMid: '0', sdpMLineIndex: 0 };
          this.onicecandidate?.({ candidate: { toJSON: () => candidate } } as unknown as RTCPeerConnectionIceEvent);
        },
        onOpen: (pc, channel) => {
          this.#winner = pc;
          for (const type of ['connectionstatechange', 'iceconnectionstatechange']) {
            pc.addEventListener(type, () => this.dispatchEvent(new Event(type)));
          }
          this.#use(channel);
        },
        onGiveUp: () => {
          this.#endSwarm();
          this.#startTunnel();
        },
      });
    }

    #endSwarm() {
      if (this.#swarmActive) swarmRunning = this.#swarmActive = false;
    }

    #receiveSwarm(text: string) {
      let offer;
      try {
        offer = parseSwarmOffer(JSON.parse(text));
      } catch {}
      // Only the strict side sends no ports. Two of a kind can't help each other.
      if (!offer || (offer.ports.length === 0) === isStrict(this.#local)) return;
      this.#startSwarm();
      if (this.#swarmActive) clearTimeout(this.#timer);
      void this.#swarm?.receive(offer);
    }
  };
}

/**
 * The same text on both sides of a connection. Browsers write these lines in
 * different orders (Firefox puts the password first), so the order can't matter.
 */
export function sharedSalt(local: string, remote: string) {
  const lines = `${local}\n${remote}`.match(/a=ice-(?:ufrag|pwd):\S+/g) ?? [];
  return [...new Set(lines)].sort().join('|');
}

const withKey = (description: RTCSessionDescription | null, key: string, more = '') =>
  description && key
    ? { type: description.type, sdp: `${description.sdp}a=fingerprint:x-tunnel ${key}\r\n${more}` }
    : description;

function remember(seen: Map<string, Set<number>>, { ip, port }: { ip: string; port: number }) {
  const ports = seen.get(ip) ?? new Set<number>();
  seen.set(ip, ports.add(port));
  return ports;
}

const isStrict = (seen: Map<string, Set<number>>) => [...seen.values()].some((ports) => ports.size > 1);

export type Network = { kind: 'open' | 'strict' | 'blocked'; ipv6: boolean; details: string };

/** Judges a network by the ICE candidates that a browser found on it. */
export function classifyNetwork(candidates: string[]): Omit<Network, 'details'> {
  const seen = new Map<string, Set<number>>();
  let ipv6 = false;
  for (const line of candidates) {
    const address = parsePublicAddress(line);
    if (address) remember(seen, address);
    // Public IPv6 addresses start with 2 or 3. They usually need no NAT, so browsers may only list them as "host".
    if (/candidate:\S+ 1 udp \d+ [23][0-9a-f]{3}:\S+ \d+ typ (srflx|host)/i.test(line)) ipv6 = true;
  }
  return { kind: isStrict(seen) ? 'strict' : seen.size || ipv6 ? 'open' : 'blocked', ipv6 };
}

/** Finds out how reachable this device is, without contacting any player. */
export async function checkNetwork(): Promise<Network> {
  const pc = new RTCPeerConnection({ iceServers: stunServers });
  const candidates: string[] = [];
  const errors = new Set<string>();
  let finished = false;
  try {
    pc.createDataChannel('check');
    pc.addEventListener('icecandidateerror', (event) => {
      const { url, errorCode } = event as RTCPeerConnectionIceErrorEvent;
      errors.add(`${url.replace(/^stun:|\?.*$/g, '')} ${errorCode}`);
    });
    const done = new Promise<void>((resolve) => {
      setTimeout(resolve, 9000);
      pc.addEventListener('icecandidate', ({ candidate }) => {
        if (candidate?.candidate) candidates.push(candidate.candidate);
      });
      pc.addEventListener('icegatheringstatechange', () => {
        if (pc.iceGatheringState !== 'complete') return;
        finished = true;
        resolve();
      });
    });
    await pc.setLocalDescription(await pc.createOffer());
    await done;
  } finally {
    pc.close();
  }
  // Counts only, so that players can share this line without sharing addresses.
  const count = (type: string) => candidates.filter((line) => line.includes(` typ ${type}`)).length;
  const details = [
    `${count('host')} local`,
    `${count('srflx')} public`,
    finished ? 'finished' : 'timed out',
  ];
  // Browsers report errors for some routes even when others work, so only show them if nothing did.
  if (!count('srflx')) details.push(errors.size ? `errors: ${[...errors].join(', ')}` : 'no errors');
  return { ...classifyNetwork(candidates), details: details.join('; ') };
}
