import type { RoomError } from 'trystero';
import { gameConfig } from './config';
import { punchingConnection, stunServers } from './punch';
import { useRelays } from './relays';
import { createTunnelKey, tunnelInterval } from './tunnel';
import {
  MAX_DUG, PLANETS, packMobs, packPilot, parseDug, parseMobEnd, parseMobs, parsePilot, parseZap,
  type Mob, type RemoteMob, type RemotePilot, type RemoteZap,
} from './planets';
import { cleanText, parseCoop, parseCrates, type CoopMessage, parseLaunch, parseRocketEnd, type Launch, parseShot, parseState, rateLimiter, type RemoteState } from './sim';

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
  /** Like `state`, but for players who are on a planet. */
  pilot(id: string, pilot: RemotePilot): void;
  zap(id: string, zap: RemoteZap): void;
  dug(planet: number, blocks: number[]): void;
  /** All blocks that are gone, for players who just joined. */
  allDug(): { planet: number; blocks: number[] }[];
  mobs(id: string, planet: number, mobs: RemoteMob[]): void;
  mobEnd(id: string, end: { planet: number; id: number; type: number; x: number; y: number }): void;
  /** The player is an agent. */
  agent(id: string): void;
  coop(id: string, message: CoopMessage): void;
  /** Round trip in milliseconds. */
  latency(id: string, ms: number): void;
  attempts(count: number): void;
  error(error: RoomError): void;
};

const ignore = () => {};

/** For testing: /play?relay never connects directly. */
export const relayOnly = new URLSearchParams(location.search).has('relay');

let sockets: () => Record<string, WebSocket> = () => ({});
/** The relays we use, and whether each one is connected */
export const relayStates = () =>
  Object.entries(sockets()).map(([url, socket]) => ({ host: new URL(url).hostname, open: socket.readyState === WebSocket.OPEN }));

/** Loaded on demand, so nobody downloads the networking code without joining. */
export async function connect(name: string, isAgent: boolean, on: Handlers) {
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

  sockets = getRelaySockets;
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
  const pilots = room.makeAction<number[]>('pilot');
  const zaps = room.makeAction<number[]>('zap');
  const digs = room.makeAction<number[]>('dug');
  const mobs = room.makeAction<number[]>('mobs');
  const mobEnds = room.makeAction<number[]>('mobend');
  const agents = room.makeAction<boolean>('agent');
  const coops = room.makeAction<string | number>('coop');

  type Limits = Record<'chat' | 'shot' | 'rocket' | 'crates' | 'zap' | 'dug' | 'mobs' | 'coop', (n: number) => boolean>;
  const limits = new Map<string, Limits>();
  const allow = (id: string, kind: keyof Limits) => {
    let limit = limits.get(id);
    if (!limit) {
      limit = {
        chat: rateLimiter(6, 6000),
        shot: rateLimiter(12, 1000),
        rocket: rateLimiter(8, 5000),
        crates: rateLimiter(10, 5000),
        zap: rateLimiter(45, 1000),
        dug: rateLimiter(80, 3000),
        mobs: rateLimiter(30, 1000),
        coop: rateLimiter(6, 10_000),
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
  pilots.onMessage((data, { peerId }) => {
    const pilot = parsePilot(data);
    if (pilot) on.pilot(peerId, pilot);
  });
  zaps.onMessage((data, { peerId }) => {
    const zap = parseZap(data);
    if (zap && allow(peerId, 'zap')) on.zap(peerId, zap);
  });
  digs.onMessage((data, { peerId }) => {
    const dug = parseDug(data);
    if (dug && allow(peerId, 'dug')) on.dug(dug.planet, dug.blocks);
  });
  mobs.onMessage((data, { peerId }) => {
    const update = parseMobs(data);
    if (update && allow(peerId, 'mobs')) on.mobs(peerId, update.planet, update.mobs);
  });
  mobEnds.onMessage((data, { peerId }) => {
    const end = parseMobEnd(data);
    if (end && allow(peerId, 'mobs')) on.mobEnd(peerId, end);
  });
  agents.onMessage((data, { peerId }) => {
    if (data === true && allow(peerId, 'chat')) on.agent(peerId);
  });
  coops.onMessage((data, { peerId }) => {
    const message = parseCoop(data, PLANETS.length);
    if (message !== null && allow(peerId, 'coop')) on.coop(peerId, message);
  });
  room.onPeerJoin(({ peerId, userId }) => {
    // Trystero has already checked that the peer owns the key behind userId.
    on.join(peerId, hostId !== '' && userId === hostId, isRelayed(peerId));
    void measure(peerId);
    // Before the name, so they know it when they announce us.
    if (isAgent) agents.send(true, { target: peerId }).catch(ignore);
    names.send(name, { target: peerId }).catch(ignore);
    crates.send(on.crateRounds(), { target: peerId }).catch(ignore);
    for (const { planet, blocks } of on.allDug()) sendDug(planet, blocks, { target: peerId });
  });
  room.onPeerLeave(({ peerId }) => {
    limits.delete(peerId);
    on.leave(peerId);
  });
  room.onError(on.error);

  const isRelayed = (peerId: string) =>
    (room.getPeers()[peerId]?.connection as { relayed?: boolean } | null)?.relayed === true;
  type Sender = { send(data: number[], options: { target: string[] }): Promise<unknown> };
  /** Relays get fewer updates than direct connections: one every `pause` times their normal interval. */
  const paced = (pause: number) => {
    let lastRelayed = 0;
    return (action: Sender, data: number[]) => {
      const relayed: string[] = [];
      const direct: string[] = [];
      for (const id of Object.keys(room.getPeers())) (isRelayed(id) ? relayed : direct).push(id);
      if (direct.length) action.send(data, { target: direct }).catch(ignore);
      const now = performance.now();
      if (!relayed.length || now - lastRelayed < tunnelInterval() * pause) return;
      lastRelayed = now;
      action.send(data, { target: relayed }).catch(ignore);
    };
  };
  const sendPosition = paced(1);
  const sendCreatures = paced(2);
  const sendDug = (planet: number, blocks: number[], options?: { target: string }) => {
    for (let i = 0; i < blocks.length; i += MAX_DUG) {
      digs.send([planet, ...blocks.slice(i, i + MAX_DUG)], options).catch(ignore);
    }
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
    sendState: (state: number[]) => sendPosition(states, state),
    sendPilot: (pilot: RemotePilot) => sendPosition(pilots, packPilot(pilot)),
    sendZap: ({ planet, x, y, angle, kind }: RemoteZap) =>
      void zaps.send([planet, Math.round(x), Math.round(y), Math.round(angle * 1000) / 1000, kind]).catch(ignore),
    sendDug: (planet: number, blocks: number[]) => sendDug(planet, blocks),
    sendMobs: (planet: number, list: Mob[]) => sendCreatures(mobs, packMobs(planet, list)),
    sendMobEnd: (planet: number, id: number, type: number, x: number, y: number) =>
      void mobEnds.send([planet, id, type, Math.round(x), Math.round(y)]).catch(ignore),
    sendShot: (x: number, y: number, angle: number) => void shots.send([x, y, angle]).catch(ignore),
    sendDeath: (killer: string) => void deaths.send(killer).catch(ignore),
    sendLaunch: ({ id, x, y, angle, target }: Launch) =>
      void launches.send([id, Math.round(x), Math.round(y), angle, target]).catch(ignore),
    sendRocketEnd: (owner: string, id: number, shotDown: boolean) =>
      void rocketEnds.send([owner, id, shotDown]).catch(ignore),
    sendCrates: (rounds: number[]) => void crates.send(rounds).catch(ignore),
    sendChat: (text: string) => void chats.send(text).catch(ignore),
    sendCoop: (id: string, message: CoopMessage) => void coops.send(message, { target: id }).catch(ignore),
    leave: () => {
      clearInterval(measuring);
      room.leave().catch(ignore);
    },
  };
}

export type Connection = Awaited<ReturnType<typeof connect>>;

/** Pushes "somebody joined" to the site owner's phone, at most every 10 minutes per browser. */
export function alertOwner(isAgent: boolean) {
  const { ntfyTopic, alertHostname } = gameConfig;
  if (!ntfyTopic || location.hostname !== alertHostname) return;
  const last = Number(localStorage.getItem('play-alerted'));
  if (Date.now() - last < 10 * 60_000) return;
  fetch('https://ntfy.sh/', {
    method: 'POST',
    body: JSON.stringify({
      topic: ntfyTopic,
      title: isAgent ? 'An agent joined your arena' : 'Someone joined your arena',
      message: `Tap to play against ${isAgent ? 'it' : 'them'}.`,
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
