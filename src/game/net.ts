import type { RoomError } from 'trystero';
import { OpenDoor } from './open';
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
  /** `open`: runs a program of its own, see open.ts. */
  join(id: string, isHost: boolean, relayed: boolean, open: boolean): void;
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
  dug(id: string, planet: number, blocks: number[]): void;
  /** All blocks that are gone, for players who just joined. */
  allDug(): { planet: number; blocks: number[] }[];
  mobs(id: string, planet: number, mobs: RemoteMob[]): void;
  mobEnd(id: string, end: { planet: number; id: number; type: number; x: number; y: number }): void;
  /** The player is an agent. */
  agent(id: string): void;
  coop(id: string, message: CoopMessage): void;
  /** They ignored something from us, because of the rules. */
  foul(id: string, reason: string): void;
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

  const isRelayed = (peerId: string) =>
    (room.getPeers()[peerId]?.connection as { relayed?: boolean } | null)?.relayed === true;
  type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
  type Hear = (data: unknown, peerId: string) => void;
  const heard = new Map<string, Hear>();
  let door: OpenDoor | undefined;
  /** One kind of message. Goes to everybody, or only to `target`, whichever way they came in. */
  const channel = (name: string, hear: Hear) => {
    const action = room.makeAction<Json>(name);
    action.onMessage((data, { peerId }) => hear(data, peerId));
    heard.set(name, hear);
    return {
      send(data: Json, target?: string) {
        if (target === undefined || door?.has(target)) door?.send(name, data, target);
        if (target === undefined || !door?.has(target)) action.send(data, target === undefined ? undefined : { target }).catch(ignore);
      },
      /** Relayed players get fewer updates than direct ones: one every `pause` times the normal interval. */
      paced(pause: number) {
        let lastRelayed = 0;
        return (data: Json) => {
          door?.send(name, data);
          const relayed: string[] = [];
          const direct: string[] = [];
          for (const id of Object.keys(room.getPeers())) (isRelayed(id) ? relayed : direct).push(id);
          if (direct.length) action.send(data, { target: direct }).catch(ignore);
          const now = performance.now();
          if (!relayed.length || now - lastRelayed < tunnelInterval() * pause) return;
          lastRelayed = now;
          action.send(data, { target: relayed }).catch(ignore);
        };
      },
    };
  };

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

  const names = channel('name', (data, peerId) => {
    if (allow(peerId, 'chat')) on.name(peerId, cleanText(data, NAME_LENGTH));
  });
  const states = channel('state', (data, peerId) => {
    const state = parseState(data);
    if (state) on.state(peerId, state);
  });
  const shots = channel('shot', (data, peerId) => {
    const shot = parseShot(data);
    if (shot && allow(peerId, 'shot')) on.shot(peerId, shot);
  });
  const deaths = channel('death', (data, peerId) => {
    if (typeof data === 'string' && allow(peerId, 'chat')) on.death(peerId, data);
  });
  const chats = channel('chat', (data, peerId) => {
    const text = cleanText(data, CHAT_LENGTH);
    if (text && allow(peerId, 'chat')) on.chat(peerId, text);
  });
  const launches = channel('rocket', (data, peerId) => {
    const launch = parseLaunch(data);
    if (launch && allow(peerId, 'rocket')) on.launch(peerId, launch);
  });
  const rocketEnds = channel('rocketend', (data, peerId) => {
    const end = parseRocketEnd(data);
    if (end && allow(peerId, 'shot')) on.rocketEnd(peerId, end);
  });
  const crates = channel('crates', (data, peerId) => {
    const rounds = parseCrates(data);
    if (rounds && allow(peerId, 'crates')) on.crates(rounds);
  });
  const pilots = channel('pilot', (data, peerId) => {
    const pilot = parsePilot(data);
    if (pilot) on.pilot(peerId, pilot);
  });
  const zaps = channel('zap', (data, peerId) => {
    const zap = parseZap(data);
    if (zap && allow(peerId, 'zap')) on.zap(peerId, zap);
  });
  const digs = channel('dug', (data, peerId) => {
    const dug = parseDug(data);
    if (dug && allow(peerId, 'dug')) on.dug(peerId, dug.planet, dug.blocks);
  });
  const mobs = channel('mobs', (data, peerId) => {
    const update = parseMobs(data);
    if (update && allow(peerId, 'mobs')) on.mobs(peerId, update.planet, update.mobs);
  });
  const mobEnds = channel('mobend', (data, peerId) => {
    const end = parseMobEnd(data);
    if (end && allow(peerId, 'mobs')) on.mobEnd(peerId, end);
  });
  const agents = channel('agent', (data, peerId) => {
    if (data === true && allow(peerId, 'chat')) on.agent(peerId);
  });
  const coops = channel('coop', (data, peerId) => {
    const message = parseCoop(data, PLANETS.length);
    if (message !== null && allow(peerId, 'coop')) on.coop(peerId, message);
  });
  const fouls = channel('foul', (data, peerId) => {
    if (allow(peerId, 'chat')) on.foul(peerId, cleanText(data, 100));
  });
  const welcome = (peerId: string) => {
    // Before the name, so they know it when they announce us.
    if (isAgent) agents.send(true, peerId);
    names.send(name, peerId);
    crates.send(on.crateRounds(), peerId);
    for (const { planet, blocks } of on.allDug()) sendDug(planet, blocks, peerId);
  };
  room.onPeerJoin(({ peerId, userId }) => {
    // Trystero has already checked that the peer owns the key behind userId.
    on.join(peerId, hostId !== '' && userId === hostId, isRelayed(peerId), false);
    void measure(peerId);
    welcome(peerId);
  });
  room.onPeerLeave(({ peerId }) => {
    limits.delete(peerId);
    on.leave(peerId);
  });
  room.onError(on.error);

  const sendPosition = states.paced(1);
  const sendPilot = pilots.paced(1);
  const sendCreatures = mobs.paced(2);
  const sendDug = (planet: number, blocks: number[], target?: string) => {
    for (let i = 0; i < blocks.length; i += MAX_DUG) digs.send([planet, ...blocks.slice(i, i + MAX_DUG)], target);
  };

  /** Round trip to every player. Slow enough not to bother the relays. */
  const measure = (peerId: string) =>
    room
      .ping(peerId)
      .then((ms) => on.latency(peerId, ms))
      .catch(ignore);
  const measuring = setInterval(() => Object.keys(room.getPeers()).forEach(measure), 4000);

  const { peerId: selfId } = await room.getSelf();
  door = new OpenDoor(relays, roomId, selfId, maxPlayers, {
    join(id) {
      on.join(id, false, true, true);
      welcome(id);
    },
    leave(id) {
      limits.delete(id);
      on.leave(id);
    },
    message: (id, name, data) => heard.get(name)?.(data, id),
  });

  return {
    selfId,
    selfIsHost,
    sendState: (state: number[]) => sendPosition(state),
    sendPilot: (pilot: RemotePilot) => sendPilot(packPilot(pilot)),
    sendZap: ({ planet, x, y, angle, kind }: RemoteZap) =>
      zaps.send([planet, Math.round(x), Math.round(y), Math.round(angle * 1000) / 1000, kind]),
    sendDug: (planet: number, blocks: number[]) => sendDug(planet, blocks),
    sendMobs: (planet: number, list: Mob[]) => sendCreatures(packMobs(planet, list)),
    sendMobEnd: (planet: number, id: number, type: number, x: number, y: number) =>
      mobEnds.send([planet, id, type, Math.round(x), Math.round(y)]),
    sendShot: (x: number, y: number, angle: number) => shots.send([x, y, angle]),
    sendDeath: (killer: string) => deaths.send(killer),
    sendLaunch: ({ id, x, y, angle, target }: Launch) =>
      launches.send([id, Math.round(x), Math.round(y), angle, target]),
    sendRocketEnd: (owner: string, id: number, shotDown: boolean) =>
      rocketEnds.send([owner, id, shotDown]),
    sendCrates: (rounds: number[]) => crates.send(rounds),
    sendChat: (text: string) => chats.send(text),
    /** Tells a player why we ignored something. */
    sendFoul: (id: string, reason: string) => fouls.send(reason, id),
    sendCoop: (id: string, message: CoopMessage) => coops.send(message, id),
    leave: () => {
      clearInterval(measuring);
      door?.close();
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
    ;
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
