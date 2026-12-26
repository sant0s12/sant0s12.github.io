/**
 * Helps two browsers behind home or mobile routers reach each other.
 *
 * WebRTC already punches through routers that keep one public port per device
 * port. Stricter ("symmetric") routers pick a new port for every destination, so
 * the port a player advertises is not the one that will reach them. Carriers
 * often hand out ports from a small block though, so ports near the advertised
 * ones are worth trying. Routers that pick from the whole range stay out of reach.
 */

/** Several operators, because spotting a strict router takes two different servers. */
export const stunServers: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.nextcloud.com:3478' },
  { urls: 'stun:stun.sipgate.net:3478' },
];

const GUESSES = 160;

/** Reads a public IPv4 address and port from an ICE candidate line. */
export function parsePublicAddress(line: string) {
  const match = /candidate:\S+ 1 udp \d+ (\d+(?:\.\d+){3}) (\d+) typ srflx/i.exec(line);
  return match ? { ip: match[1], port: Number(match[2]) } : null;
}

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

/** An RTCPeerConnection that tries nearby ports, and reports when it is trying to connect. */
export function punchingConnection(onAttempts: (active: number) => void) {
  const attempts = new Set<RTCPeerConnection>();
  const track = (pc: RTCPeerConnection, active: boolean) => {
    const before = attempts.size;
    if (active) attempts.add(pc);
    else attempts.delete(pc);
    if (attempts.size !== before) onAttempts(attempts.size);
  };

  return class extends RTCPeerConnection {
    #seen = new Map<string, Set<number>>();
    #guessed = false;

    constructor(config?: RTCConfiguration) {
      super(config);
      this.addEventListener('connectionstatechange', () => {
        if (['connected', 'failed', 'closed'].includes(this.connectionState)) track(this, false);
      });
    }

    async setRemoteDescription(description: RTCSessionDescriptionInit) {
      await super.setRemoteDescription(description);
      if (this.connectionState !== 'connected' && this.connectionState !== 'closed') track(this, true);
      for (const line of (description.sdp ?? '').split('\n')) this.#look(line);
    }

    async addIceCandidate(candidate?: RTCIceCandidateInit | null) {
      await super.addIceCandidate(candidate ?? undefined);
      if (candidate?.candidate) this.#look(candidate.candidate);
    }

    close() {
      track(this, false);
      super.close();
    }

    #look(line: string) {
      const address = parsePublicAddress(line);
      if (!address || this.#guessed) return;
      const ports = this.#seen.get(address.ip) ?? new Set();
      this.#seen.set(address.ip, ports.add(address.port));
      // Two public ports for one connection means the router is a strict one.
      if (ports.size < 2) return;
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
  };
}

export type Network = { kind: 'open' | 'strict' | 'blocked'; ipv6: boolean };

/** Finds out how reachable this device is, without contacting any player. */
export async function checkNetwork(): Promise<Network> {
  const pc = new RTCPeerConnection({ iceServers: stunServers });
  const ports = new Map<string, Set<number>>();
  let ipv6 = false;
  try {
    pc.createDataChannel('check');
    const done = new Promise<void>((resolve) => {
      setTimeout(resolve, 5000);
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) return resolve();
        const address = parsePublicAddress(candidate.candidate);
        if (address) ports.set(address.ip, (ports.get(address.ip) ?? new Set()).add(address.port));
        else if (/ typ srflx/.test(candidate.candidate)) ipv6 = true;
      };
    });
    await pc.setLocalDescription(await pc.createOffer());
    await done;
  } finally {
    pc.close();
  }
  const strict = [...ports.values()].some((set) => set.size > 1);
  return { kind: strict ? 'strict' : ports.size || ipv6 ? 'open' : 'blocked', ipv6 };
}
