/**
 * Punches through a router that picks a random public port for every destination.
 *
 * One guess hits with odds of 1 in 64,000, so this plays the birthday paradox.
 * The player behind the strict router contacts every port of the other player from
 * many ports of their own, which leaves about a thousand ports open. The other
 * player tries random ports until one matches, usually within a few seconds.
 *
 * Browsers give one connection many ports if it has many unbundled media lines,
 * and those share one set of ICE credentials, so any line can answer any guess.
 * The lines never carry media. Once one gets through, the data channel is bundled
 * onto it and the others are stopped.
 *
 * The certificate is the one of the main connection, so the identity check that
 * Trystero runs covers this connection as well.
 */

/** `pick` is sent later, by the guessing side: its public port that got through. */
export type SwarmOffer = { ufrag: string; pwd: string; ip: string; ports: number[]; pick?: number };
type Options = {
  /** True on the side whose router picks random ports. */
  strict: boolean;
  certificate: RTCCertificate;
  remoteFingerprint: string;
  iceServers: RTCIceServer[];
  send(offer: SwarmOffer): void;
  onOpen(pc: RTCPeerConnection, channel: RTCDataChannel): void;
  onGiveUp(): void;
};

const STRICT_LINES = 64;
const GUESSING_LINES = 16;
/** Browsers check about 20 addresses per second on each line. */
const GUESSES_PER_TICK = 5;
const TICK = 250;
/** Trystero drops an unanswered attempt after 23 seconds, so leave time for the relay tunnel. */
const TIME_LIMIT = 14_000;

const isPort = (port: unknown) => Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535;

/** Players name the address to try, so never let one point us at a private network. */
export function isPublicAddress(ip: string) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || !parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
  const [a, b] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168)
  );
}

/**
 * Reads a public IPv4 address and port from an ICE candidate line. Browsers list
 * a device without NAT as "host" and may leave out the "srflx" line for it.
 */
export function parsePublicAddress(line: string) {
  const match = /candidate:\S+ 1 udp \d+ (\d+(?:\.\d+){3}) (\d+) typ (?:srflx|host)/i.exec(line);
  return match && isPublicAddress(match[1]) ? { ip: match[1], port: Number(match[2]) } : null;
}

export function parseSwarmOffer(data: unknown): SwarmOffer | null {
  if (typeof data !== 'object' || data === null) return null;
  const { ufrag, pwd, ip, ports, pick } = data as Record<string, unknown>;
  if (typeof ufrag !== 'string' || !/^[a-z0-9+/]{4,256}$/i.test(ufrag)) return null;
  if (typeof pwd !== 'string' || !/^[a-z0-9+/]{22,256}$/i.test(pwd)) return null;
  if (typeof ip !== 'string' || !isPublicAddress(ip)) return null;
  if (!Array.isArray(ports) || ports.length > GUESSING_LINES || !ports.every(isPort)) return null;
  if (pick !== undefined && !isPort(pick)) return null;
  return { ufrag, pwd, ip, ports, ...(pick === undefined ? {} : { pick: pick as number }) };
}

/**
 * Each side made an offer, and builds the other's answer from it locally, because
 * the two don't have the same number of lines.
 */
function answerTo(sdp: string, theirs: SwarmOffer, fingerprint: string, setup: string, bundle: string[] = []) {
  return sdp
    .replace(/a=group:BUNDLE.*\r\n/, bundle.length ? `a=group:BUNDLE ${bundle.join(' ')}\r\n` : '')
    .replace(/a=(candidate|end-of-candidates|ssrc|msid).*\r\n/g, '')
    .replace(/a=ice-ufrag:.*/g, `a=ice-ufrag:${theirs.ufrag}`)
    .replace(/a=ice-pwd:.*/g, `a=ice-pwd:${theirs.pwd}`)
    .replace(/a=fingerprint:.*/g, `a=fingerprint:${fingerprint}`)
    .replace(/a=setup:.*/g, `a=setup:${setup}`);
}

export function startSwarm(ip: string, options: Options) {
  const { strict, certificate, remoteFingerprint } = options;
  const pc = new RTCPeerConnection({
    iceServers: strict ? [] : options.iceServers,
    certificates: [certificate],
    bundlePolicy: 'max-compat', // one port per line until something is bundled
  });
  const setup = strict ? 'active' : 'passive';
  const ports = new Map<string, number>(); // line to public port, on the guessing side
  let mine: SwarmOffer;
  let theirs: SwarmOffer | null = null;
  let finished = false;
  let moving = false;
  let guessing: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    if (finished) return;
    finished = true;
    clearInterval(guessing);
    clearTimeout(deadline);
    pc.close();
  };
  const giveUp = () => {
    if (finished) return;
    stop();
    options.onGiveUp();
  };
  const deadline = setTimeout(giveUp, TIME_LIMIT);

  const addPort = (line: string, port: number) =>
    pc
      .addIceCandidate({
        candidate: `candidate:9 1 udp 1677729535 ${theirs!.ip} ${port} typ srflx raddr 0.0.0.0 rport 0`,
        sdpMid: line,
      })
      .catch(() => {});

  /** Puts the data channel on the line that got through, and stops the rest. */
  const moveTo = async (line: RTCRtpTransceiver) => {
    if (finished || moving) return;
    moving = true;
    clearInterval(guessing);
    const channel = pc.createDataChannel('data', { negotiated: true, id: 0 });
    channel.binaryType = 'arraybuffer';
    channel.onopen = () => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      options.onOpen(pc, channel);
    };
    for (const other of pc.getTransceivers()) if (other !== line) other.stop();
    await pc.setLocalDescription();
    const { sdp } = pc.localDescription!;
    const data = /m=application[^]*?a=mid:(\S+)/.exec(sdp)![1];
    await pc.setRemoteDescription({
      type: 'answer',
      sdp: answerTo(sdp, theirs!, remoteFingerprint, setup, [line.mid!, data]),
    });
  };

  const connectedLines = () => pc.getTransceivers().filter((line) => line.sender.transport?.state === 'connected');

  /** Several lines can match at once, so the guessing side picks one and names its port. */
  const check = () => {
    if (finished || moving || !theirs) return;
    const lines = connectedLines();
    if (!strict) {
      const line = lines.find(({ mid }) => ports.has(mid!));
      if (!line) return;
      options.send({ ...mine, pick: ports.get(line.mid!) });
      moveTo(line).catch(giveUp);
    } else if (theirs.pick !== undefined) {
      const line = lines.find(
        ({ sender }) => sender.transport!.iceTransport.getSelectedCandidatePair?.()?.remote?.port === theirs!.pick,
      );
      if (line) moveTo(line).catch(giveUp);
    }
  };
  pc.addEventListener('connectionstatechange', check);

  const ready = (async () => {
    for (let i = 0; i < (strict ? STRICT_LINES : GUESSING_LINES); i++) {
      pc.addTransceiver('audio', { direction: 'inactive' });
    }
    const gathered = new Promise<void>((resolve) => {
      if (strict) return resolve();
      setTimeout(resolve, 3000);
      pc.onicecandidate = ({ candidate }) => {
        const address = parsePublicAddress(candidate?.candidate ?? '');
        if (address && candidate?.sdpMid) ports.set(candidate.sdpMid, address.port);
        if (ports.size === GUESSING_LINES) resolve();
      };
    });
    await pc.setLocalDescription();
    await gathered;
    const { sdp } = pc.localDescription!;
    const values = (name: string) => new Set(Array.from(sdp.matchAll(new RegExp(`a=${name}:(\\S+)`, 'g')), (m) => m[1]));
    const [ufrags, pwds] = [values('ice-ufrag'), values('ice-pwd')];
    if (ufrags.size !== 1 || pwds.size !== 1) throw new Error('This browser gives every line its own credentials');
    mine = { ufrag: [...ufrags][0], pwd: [...pwds][0], ip, ports: [...ports.values()].filter(isPort) };
    if (!finished) options.send(mine);
  })();
  ready.catch(giveUp);

  const begin = async (offer: SwarmOffer) => {
    theirs = offer;
    await pc.setRemoteDescription({
      type: 'answer',
      sdp: answerTo(pc.localDescription!.sdp, theirs, remoteFingerprint, setup),
    });
    if (finished) return;
    const lines = pc.getTransceivers().map((line) => line.mid!);
    for (const { sender } of pc.getTransceivers()) sender.transport?.addEventListener('statechange', check);
    if (strict) {
      for (const line of lines) for (const port of theirs.ports) addPort(line, port);
      return;
    }
    guessing = setInterval(() => {
      for (const line of lines) {
        for (let i = 0; i < GUESSES_PER_TICK; i++) addPort(line, 1024 + Math.floor(Math.random() * 64512));
      }
    }, TICK);
  };

  return {
    stop,
    async receive(offer: SwarmOffer) {
      try {
        await ready;
        if (finished) return;
        if (!theirs) await begin(offer);
        if (offer.pick !== undefined) theirs!.pick = offer.pick;
        check();
      } catch {
        giveUp();
      }
    },
  };
}
