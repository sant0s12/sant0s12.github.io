import type { RoomError } from 'trystero';
import { gameConfig } from './config';
import { punchingConnection, stunServers } from './punch';
import { useRelays } from './relays';
import { createTunnelKey, tunnelInterval } from './tunnel';
import { cleanText, parseCrates, parseLaunch, parseRocketEnd, type Launch, parseShot, parseState, rateLimiter, type RemoteState } from './sim';

export const NAME_LENGTH = 20;
export const CHAT_LENGTH = 240;
const HOST_KEY = 'play-host-key';

type Handlers = {
  join(id: string, isHost: boolean, relayed: boolean): void;
  leave(id: string): void;
  name(id: string, name: string): void;
  state(id: string, state: RemoteState): void;
  shot(id: string, shot: { x: number; y: number; angle: number }): void;
  death(id: string, killer: string): void;
  chat(id: string, text: string): void;
  /** How many players we have found but not reached yet. */
  launch(id: string, launch: Launch): void;
  rocketEnd(id: string, end: { owner: string; id: number; shotDown: boolean }): void;
  crates(rounds: number[]): void;
  /** Our own rounds, for players who just joined. */
  crateRounds(): number[];
  /** Round trip in milliseconds. */
  latency(id: string, ms: number): void;
  attempts(count: number): void;
  error(error: RoomError): void;
};

const ignore = () => {};

/** For testing: /play?relay never connects directly. */
export const relayOnly = new URLSearchParams(location.search).has('relay');

/** Loaded on demand, so nobody downloads the networking code without joining. */
export async function connect(name: string, on: Handlers) {
  const { joinRoom, getRelaySockets, importUserIdentity, setRelayConnectivity } = await import('trystero');
  const { appId, roomId, maxPlayers, hostId, turn } = gameConfig;

  // Only the host keeps an identity. Visitors get a new one on every visit.
  const key = localStorage.getItem(HOST_KEY);
  const identity = key ? await importUserIdentity(key) : ('none' as const);
  const selfIsHost = typeof identity === 'object' && hostId !== '' && identity.userId === hostId;

  const certificate = await RTCPeerConnection.generateCertificate({
    name: 'ECDSA',
    namedCurve: 'P-256',
  } as EcKeyGenParams);

  useRelays({
    sockets: getRelaySockets,
    reconnect: () => {
      setRelayConnectivity('offline');
      setRelayConnectivity('auto');
    },
  });
  const relays: string[] = [];
  const room = joinRoom(
    {
      appId,
      identity,
      maxUsers: maxPlayers,
      rtcConfig: { iceServers: stunServers, iceTransportPolicy: relayOnly ? 'relay' : 'all' },
      rtcPolyfill: punchingConnection(certificate, await createTunnelKey(), relays, on.attempts),
      turnConfig: turn,
    },
    roomId,
  );
  // Filled before any player can connect. Both sides get the same list, in the same order.
  relays.push(...Object.keys(getRelaySockets()).sort());
  const names = room.makeAction<string>('name');
  const states = room.makeAction<number[]>('state');
  const shots = room.makeAction<number[]>('shot');
  const deaths = room.makeAction<string>('death');
  const chats = room.makeAction<string>('chat');
  const launches = room.makeAction<(number | string)[]>('rocket');
  const rocketEnds = room.makeAction<(number | string | boolean)[]>('rocketend');
  const crates = room.makeAction<number[]>('crates');

  type Limits = Record<'chat' | 'shot' | 'rocket' | 'crates', (n: number) => boolean>;
  const limits = new Map<string, Limits>();
  const allow = (id: string, kind: keyof Limits) => {
    let limit = limits.get(id);
    if (!limit) {
      limit = {
        chat: rateLimiter(6, 6000),
        shot: rateLimiter(12, 1000),
        rocket: rateLimiter(8, 5000),
        crates: rateLimiter(10, 5000),
      };
      limits.set(id, limit);
    }
    return limit[kind](performance.now());
  };

  names.onMessage((data, { peerId }) => {
    if (allow(peerId, 'chat')) on.name(peerId, cleanText(data, NAME_LENGTH));
  });
  states.onMessage((data, { peerId }) => {
    const state = parseState(data);
    if (state) on.state(peerId, state);
  });
  shots.onMessage((data, { peerId }) => {
    const shot = parseShot(data);
    if (shot && allow(peerId, 'shot')) on.shot(peerId, shot);
  });
  deaths.onMessage((data, { peerId }) => {
    if (typeof data === 'string' && allow(peerId, 'chat')) on.death(peerId, data);
  });
  chats.onMessage((data, { peerId }) => {
    const text = cleanText(data, CHAT_LENGTH);
    if (text && allow(peerId, 'chat')) on.chat(peerId, text);
  });
  launches.onMessage((data, { peerId }) => {
    const launch = parseLaunch(data);
    if (launch && allow(peerId, 'rocket')) on.launch(peerId, launch);
  });
  rocketEnds.onMessage((data, { peerId }) => {
    const end = parseRocketEnd(data);
    if (end && allow(peerId, 'shot')) on.rocketEnd(peerId, end);
  });
  crates.onMessage((data, { peerId }) => {
    const rounds = parseCrates(data);
    if (rounds && allow(peerId, 'crates')) on.crates(rounds);
  });
  room.onPeerJoin(({ peerId, userId }) => {
    // Trystero has already checked that the peer owns the key behind userId.
    on.join(peerId, hostId !== '' && userId === hostId, isRelayed(peerId));
    void measure(peerId);
    names.send(name, { target: peerId }).catch(ignore);
    crates.send(on.crateRounds(), { target: peerId }).catch(ignore);
  });
  room.onPeerLeave(({ peerId }) => {
    limits.delete(peerId);
    on.leave(peerId);
  });
  room.onError(on.error);

  const isRelayed = (peerId: string) =>
    (room.getPeers()[peerId]?.connection as { relayed?: boolean } | null)?.relayed === true;
  let lastRelayed = 0;
  /** Relays get fewer updates than direct connections. */
  const sendState = (state: number[]) => {
    const relayed: string[] = [];
    const direct: string[] = [];
    for (const id of Object.keys(room.getPeers())) (isRelayed(id) ? relayed : direct).push(id);
    if (direct.length) states.send(state, { target: direct }).catch(ignore);
    const now = performance.now();
    if (!relayed.length || now - lastRelayed < tunnelInterval()) return;
    lastRelayed = now;
    states.send(state, { target: relayed }).catch(ignore);
  };

  /** Round trip to every player. Slow enough not to bother the relays. */
  const measure = (peerId: string) =>
    room
      .ping(peerId)
      .then((ms) => on.latency(peerId, ms))
      .catch(ignore);
  const measuring = setInterval(() => Object.keys(room.getPeers()).forEach(measure), 4000);

  const { peerId: selfId } = await room.getSelf();

  return {
    selfId,
    selfIsHost,
    sendState,
    sendShot: (x: number, y: number, angle: number) => void shots.send([x, y, angle]).catch(ignore),
    sendDeath: (killer: string) => void deaths.send(killer).catch(ignore),
    sendLaunch: ({ id, x, y, angle, target }: Launch) =>
      void launches.send([id, Math.round(x), Math.round(y), angle, target]).catch(ignore),
    sendRocketEnd: (owner: string, id: number, shotDown: boolean) =>
      void rocketEnds.send([owner, id, shotDown]).catch(ignore),
    sendCrates: (rounds: number[]) => void crates.send(rounds).catch(ignore),
    sendChat: (text: string) => void chats.send(text).catch(ignore),
    leave: () => {
      clearInterval(measuring);
      room.leave().catch(ignore);
    },
  };
}

export type Connection = Awaited<ReturnType<typeof connect>>;

/** Pushes "somebody joined" to the site owner's phone, at most every 10 minutes per browser. */
export function alertOwner() {
  const { ntfyTopic, alertHostname } = gameConfig;
  if (!ntfyTopic || location.hostname !== alertHostname) return;
  const last = Number(localStorage.getItem('play-alerted'));
  if (Date.now() - last < 10 * 60_000) return;
  fetch('https://ntfy.sh/', {
    method: 'POST',
    body: JSON.stringify({
      topic: ntfyTopic,
      title: 'Someone joined your arena',
      message: 'Tap to play against them.',
      tags: ['rocket'],
      priority: 4,
      click: `https://${alertHostname}/play`,
    }),
    referrerPolicy: 'no-referrer',
    keepalive: true,
  })
    .then((response) => {
      if (response.ok) localStorage.setItem('play-alerted', String(Date.now()));
    })
    .catch(ignore);
}

/** Creates or loads the host's secret key and returns it with its public ID. */
export async function setHostKey(existing?: string) {
  const { createUserIdentity, exportUserIdentity, importUserIdentity } = await import('trystero');
  const identity = existing ? await importUserIdentity(existing) : await createUserIdentity();
  const key = existing ?? exportUserIdentity(identity);
  localStorage.setItem(HOST_KEY, key);
  return { key, id: identity.userId };
}
export const getHostKey = () => localStorage.getItem(HOST_KEY);
