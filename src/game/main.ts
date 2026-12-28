import { diagnostics } from './relays';
import { alertOwner, connect, relayStates, getHostKey, setHostKey, type Connection } from './net';
import { checkNetwork } from './punch';
import { AIR, COLUMNS, GUARDIAN, MOBS, PLANETS, TILE, blockAt, deltaX, isBuilt, wrapX, type RemoteEdit, type RemotePilot } from './planets';
import { BANNER_LENGTH, COLORS, LETTERS, type Sign } from './creations';
import { Making, type Scene, type Target } from './making';
import { Studio } from './studio';
import { allowSound } from './sound';
import { GiftCard } from './gift-card';
import type { Person } from './live';
import { REMOVED } from './thing-world';
import { Trip, type Goal } from './trip';
import { checkGift, describeThing, isFreeing, nameOfGift, parseThingMade, readGift, shortThing, type Gift, type Thing } from './things';
import { Coach } from './coach';
import { Referee } from './referee';
import { degrees, exposeToAgents, type CoopAnswer, type CoopState } from './agent';
import { SHOP, Surface, type FootInput, type Other, type Upgrade } from './surface';
import {
  paintPlanet,
  paintSky,
  putArrow,
  putDrawnShip,
  putBar,
  putCrate,
  putHeart,
  putRing,
  putRocket,
  putScenery,
  putShip,
  putSlot,
  tintOf,
  type Tint,
} from './art';
import {
  BOOST_TIME,
  CRATES,
  CRATE_DELAY,
  CRATE_RADIUS,
  HEAL,
  MAX_HP,
  MAX_ROCKETS,
  ROCKET_DAMAGE,
  ROCKET_RADIUS,
  RESPAWN_TIME,
  SHIP_RADIUS,
  botControls,
  cleanText,
  crateSpot,
  damageOf,
  delta,
  hits,
  makeBullet,
  makeRocket,
  packState,
  pickupOf,
  sideOf,
  spawnShip,
  stepBullet,
  stepRocket,
  stepShip,
  touches,
  wrap,
  type Bullet,
  type Controls,
  type RemoteState,
  type Rocket,
  type Ship,
} from './sim';

type Player = { name: string; isHost: boolean; isAgent: boolean; coop: CoopState; relayed: boolean; open: boolean; fouls: number; warnedAt: number; latency: number | null; hue: number; state: RemoteState | null; pilot: RemotePilot | null; seen: number };
type Spark = { x: number; y: number; vx: number; vy: number; life: number; smoke?: boolean };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const game = $('game');
const stage = $('stage');
const canvas = $<HTMLCanvasElement>('arena');
const ctx = canvas.getContext('2d')!;
const joinForm = $<HTMLFormElement>('join');
const nameInput = $<HTMLInputElement>('name');
const statusText = $('status');
const routePill = $('route');
const routeBox = routePill.parentElement!;
const latencyText = $('latency');
const scores = $('scores');
const chatLog = $('chat-log');
const chatForm = $<HTMLFormElement>('chat-form');
const chatInput = $<HTMLInputElement>('chat-input');
const fireButton = $('fire');
const rocketButton = $('rocket');
const actionButton = $('action');
const shopButton = $('shop-open');
const shopPanel = $('shop');
const coopButton = $('coop-open');
const coopPanel = $('coop');
const coopRequest = $('coop-request');
const createButton = $('create');
const gadgetButton = $('gadget');
const builder = $('builder');

const BOT = 'bot';
const SEND_INTERVAL = 1000 / 20;
/** Hidden tabs and locked phones stop sending. Treat those pilots as away. */
const AWAY_AFTER = 2500;

let connection: Connection | null = null;
let playing = false;
let session = 0; // increases on every start and leave, to drop late async results
let selfId = 'me';
let selfName = '';
let ship = spawnShip();
/** Only practice has a bot. */
let practising = false;
/** The arena where anything goes */
let wild = false;
let startedAt = 0;
let pace = 1;
let bot: Ship | null = null;
let botKills = 0;
let bullets: Bullet[] = [];
let sparks: Spark[] = [];
let rockets: Rocket[] = [];
let carried = 0;
let launched = 0;
let botRocketIn = 0;
const hintsShown = new Set<string>();
/** `wait` is the time until the crate shows up at its new spot. */
let crates: { round: number; wait: number }[] = [];
let players = new Map<string, Player>();
let referee = new Referee();
let lastFrame = 0;
let lastSend = 0;
let lastHud = 0;
let unread = 0;
let attempts = 0;

const pageTitle = document.title;

// ── Chat and status ─────────────────────────────────────────────────────────

function addLine(text: string, author?: { name: string; isHost: boolean; isAgent: boolean; isSelf?: boolean }) {
  // Agents don't have to hear themselves.
  if (!text.startsWith('·') && !author?.isSelf) agent.tell(author ? { from: author.name, text } : { text });
  const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 40;
  const line = document.createElement('li');
  if (author) {
    const who = document.createElement('strong');
    who.textContent = author.name;
    line.append(who);
    for (const role of [author.isHost && 'host', author.isAgent && 'agent']) {
      if (!role) continue;
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = role;
      line.append(' ', badge);
    }
    line.append(' ', text);
  } else {
    line.className = 'system';
    line.textContent = text;
  }
  chatLog.append(line);
  while (chatLog.childElementCount > 100) chatLog.firstElementChild!.remove();
  if (atBottom) chatLog.scrollTop = chatLog.scrollHeight;
}

function notifyHiddenTab() {
  if (!document.hidden) return;
  unread += 1;
  document.title = `(${unread}) ${pageTitle}`;
}

const nameOf = (id: string) =>
  id === selfId ? selfName : id === BOT ? 'Bot' : (players.get(id)?.name ?? 'Someone');

/** On planets, creatures and lava kill too. */
const describeKiller = (by: string) => {
  if (by === 'lava') return 'Lava';
  if (!by.startsWith('mob:')) return nameOf(by);
  const [, type, ...name] = by.split(':');
  return cleanText(name.join(':'), 20) || (MOBS[Number(type)]?.name ?? 'something');
};

/** Returns whether what a player sent follows the rules. If not, they hear why. */
function fair(id: string, wrong: string | null) {
  const player = players.get(id);
  if (!wrong || !player || wild) return wild || !wrong;
  player.fouls += 1;
  const now = performance.now();
  if (now - player.warnedAt > 2000) {
    player.warnedAt = now;
    connection?.sendFoul(id, wrong);
  }
  // A few can happen when messages get lost.
  if (player.fouls === 15) addLine(`${player.name} ${wrong}. Your game ignores whatever breaks the rules.`);
  return false;
}

const isAlly = (id: string) => players.get(id)?.coop === 'team';
/** The name over a ship or pilot */
const labelOf = ({ name, isHost, isAgent, coop }: Player) =>
  name + (isHost ? ' ★' : '') + (isAgent ? ' (agent)' : '') + (coop === 'team' ? ' · co-op' : '');
const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1);

function hideRoute() {
  routeBox.hidden = true;
  routePill.setAttribute('aria-expanded', 'false');
}

/** Shows whether players are connected directly or through relays. */
function showRoute() {
  const relayed = [...players.values()].filter((player) => player.relayed).length;
  if (players.size === 0) return hideRoute();
  routeBox.hidden = false;
  routePill.classList.toggle('relayed', relayed > 0);
  routePill.textContent = relayed === 0 ? 'Direct' : relayed === players.size ? 'Relay' : 'Mixed';
  latencyText.textContent = [...players.values()]
    .map(({ name, latency }) => {
      const label = players.size > 1 ? name : 'Latency';
      return `${label} ${latency === null ? '…' : `${Math.round(latency)} ms`}`;
    })
    .join('\n');
}

if (new URLSearchParams(location.search).has('debug')) {
  const report = [navigator.userAgent];
  const copyLog = $('copy-log');
  copyLog.hidden = false;
  copyLog.addEventListener('click', () => {
    const chat = [...chatLog.children].map((line) => line.textContent).filter((line) => !line?.startsWith('·'));
    navigator.clipboard.writeText([...report, '', ...chat].join('\n')).then(
      () => (copyLog.textContent = 'Copied'),
      () => (copyLog.textContent = "Couldn't copy"),
    );
    setTimeout(() => (copyLog.textContent = 'Copy log'), 2000);
  });
  diagnostics.log = (text) => {
    report.push(`${(performance.now() / 1000).toFixed(1)} ${text}`);
    addLine(`· ${text}`);
  };
}

/** In space, and still sending */
const isHere = (player: Player, now: number) => player.state !== null && now - player.seen < AWAY_AFTER;
const isLanded = (player: Player, now: number) => player.pilot !== null && now - player.seen < AWAY_AFTER;

function updateHud(now: number) {
  const rows = [{ name: 'You', kills: ship.kills }];
  if (bot) rows.push({ name: 'Bot', kills: botKills });
  let here = 0;
  for (const player of players.values()) {
    const present = isHere(player, now) || isLanded(player, now);
    if (present) here += 1;
    rows.push({ name: player.name + (present ? '' : ' (away)'), kills: (player.state ?? player.pilot)?.kills ?? 0 });
  }
  showRoute();
  scores.textContent = rows
    .sort((a, b) => b.kills - a.kills)
    .map((row) => `${row.name} ${row.kills}`)
    .join(' · ');
  if (connection) {
    statusText.textContent = here
      ? `${here + 1} pilots here`
      : attempts
        ? 'Found someone, connecting…'
        : 'Online, just you';
  }
}

// ── Joining and leaving ─────────────────────────────────────────────────────

async function start(online: boolean, name = nameInput.value, anythingGoes = false) {
  const current = ++session;
  selfName = cleanText(name, 20) || `Pilot ${Math.floor(Math.random() * 900 + 100)}`;
  if (!agent.active) localStorage.setItem('play-name', cleanText(name, 20));
  selfId = 'me';
  startedAt = performance.now();
  presents = [];
  ship = spawnShip();
  surface.reset();
  practising = !online;
  wild = anythingGoes;
  pace = surface.pace = 1;
  making.reset();
  if (online && !wild) recallWorlds();
  bot = null;
  botKills = 0;
  bullets = [];
  sparks = [];
  rockets = [];
  carried = 0;
  botRocketIn = 6;
  hintsShown.clear();
  // Everyone moves to the highest round, so players who meet agree on the spots.
  crates = Array.from({ length: CRATES }, () => ({ round: Math.floor(Math.random() * 1000), wait: 0 }));
  players = new Map();
  referee = new Referee();
  attempts = 0;
  chatLog.replaceChildren();
  playing = true;
  joinForm.hidden = true;
  game.classList.add('playing');
  document.documentElement.classList.add('in-arena');
  updateCoop();
  chatInput.disabled = !online;
  createButton.hidden = agent.active;
  chatInput.placeholder = online ? 'Say something' : 'Join online to chat';
  statusText.textContent = online ? 'Connecting…' : 'Practice';
  stage.focus({ preventScroll: true });
  resize();
  lastFrame = performance.now();
  cancelAnimationFrame(nextFrame);
  nextFrame = requestAnimationFrame(frame);
  tickInBackground();
  if (!online) return;

  let peerProblemShown = false;
  try {
    const active = () => session === current;
    const opened = await connect(selfName, agent.active, wild, {
      join(id, isHost, relayed, open) {
        if (!active()) return;
        if (relayed && !open && !hintsShown.has('relayed')) {
          hintsShown.add('relayed');
          addLine('No direct connection is possible here, so this runs over public relays, encrypted. Expect some lag.');
        }
        players.set(id, { name: 'Someone', isHost, isAgent: false, coop: 'none', relayed, open, fouls: 0, warnedAt: 0, latency: null, hue: hueOf(id), state: null, pilot: null, seen: 0 });
        notifyHiddenTab();
      },
      leave(id) {
        if (!active() || !players.has(id)) return;
        addLine(`${nameOf(id)} left`);
        players.delete(id);
        referee.forget(id);
        making.left(id);
        surface.things.left(id);
        broughtAt.delete(id);
        updateCoop();
      },
      name(id, name) {
        const player = players.get(id);
        if (!active() || !player || !name || player.name === name) return;
        const first = player.name === 'Someone';
        player.name = name;
        updateCoop();
        if (first) {
          addLine(`${name}${player.isHost ? ' (host)' : player.isAgent ? ' (agent)' : ''} joined`);
        }
      },
      state(id, state) {
        const player = players.get(id);
        const now = performance.now();
        if (!active() || !player || !fair(id, referee.ship(id, state, now))) return;
        player.state = state;
        player.pilot = null;
        player.seen = now;
      },
      shot(id, shot) {
        if (active() && players.has(id) && fair(id, referee.shot(id, shot, performance.now()))) bullets.push(makeBullet(shot.x, shot.y, shot.angle, id));
      },
      death(id, killer) {
        const player = players.get(id);
        if (!active() || !player) return;
        if (player.state) explode(player.state.x, player.state.y);
        if (player.pilot) surface.fell(player.pilot);
        if (killer === selfId) ship.kills += 1;
        addLine(`${capitalize(describeKiller(killer))} ${player.pilot ? 'killed' : 'shot down'} ${player.name}`);
      },
      chat(id, text) {
        const player = players.get(id);
        if (!active() || !player) return;
        addLine(text, player);
        agent.happened({ on: 'say', thing: null, player: personOf(id), word: text });
        notifyHiddenTab();
      },
      launch(id, launch) {
        if (active() && players.has(id) && fair(id, referee.shot(id, launch, performance.now(), true))) rockets.push(makeRocket(launch, id));
      },
      rocketEnd(id, end) {
        // Only the player a rocket was chasing knows how it ended.
        const rocket = rockets.find((r) => r.owner === end.owner && r.id === end.id && r.target === id);
        if (!active() || !rocket) return;
        rocket.life = 0;
        explode(rocket.x, rocket.y, 12);
        if (end.shotDown && rocket.owner === selfId) addLine(`${nameOf(id)} destroyed your rocket`);
      },
      crates(rounds) {
        if (!active()) return;
        rounds.forEach((round, i) => {
          if (round <= crates[i].round) return;
          // One round ahead means somebody just took it.
          crates[i] = { round, wait: round === crates[i].round + 1 ? CRATE_DELAY : 0 };
        });
      },
      pilot(id, pilot) {
        const player = players.get(id);
        if (!active() || !player || !fair(id, referee.pilot(id, pilot, performance.now()))) return;
        if (player.pilot?.planet !== pilot.planet) {
          addLine(`${player.name} is landing on ${PLANETS[pilot.planet].name}`);
        }
        player.pilot = pilot;
        player.state = null;
        player.seen = performance.now();
      },
      zap(id, zap) {
        if (!active() || !players.has(id) || !fair(id, referee.zap(id, zap, surface.planet !== players.get(id)!.pilot?.planet || !surface.active || surface.isLeader(id) || surface.things.get(zap.mob ?? -1) !== undefined, performance.now()))) return;
        surface.zap(id, zap);
      },
      edits(id, planet, edits) {
        const now = performance.now();
        if (!active() || !players.has(id)) return;
        const old = referee.history(id, now);
        if (old || fair(id, referee.edit(id, planet, edits, now))) surface.edited(planet, edits, old ? '' : id);
      },
      allEdits: () => surface.changes(),
      made(id, made) {
        const now = performance.now();
        if (!active() || !players.has(id)) return;
        const { things } = surface;
        if (made.kind === 'thing') {
          const old = made.old && referee.history(id, now);
          if (things.isGone(made.id)) return things.remind(made.id, id);
          if (!old && !fair(id, referee.thing(id, made.planet, now))) return;
          // Whoever brought it before can still be here.
          const maker = old ? undefined : things.makerOf(made);
          // Living things only ever belong to whoever tells about them.
          const by = old && !made.live ? made.by : (maker?.by ?? nameOf(id));
          const placed = things.add({ ...made, by }, made.live || by === nameOf(id) ? id : (maker?.owner ?? ''));
          if (placed?.live && !making.isHidden(id) && made.planet === surface.planet) {
            // A program may bring many at once.
            if (now - (broughtAt.get(id) ?? -Infinity) > 30_000) addLine(`${by} brought ${made.thing.name} to life`);
            broughtAt.set(id, now);
            return;
          }
          if (placed && !old && !made.thing.life && made.planet === surface.planet && !making.isHidden(id)) addLine(`${by} made ${made.thing.name}`);
        } else if (made.kind === 'orders') {
          // The first ones can come before the things they are for.
          if (!made.list.some((one) => things.get(one.id)) || !fair(id, referee.orders(id, made.planet, made.list.length, now))) return;
          const { wrong, frees } = things.heardOrders(id, made.planet, made.list, surface.planet);
          freeFor(frees, made.planet);
          if (wrong) fair(id, 'gives orders that are not allowed');
        } else if (made.kind === 'ask') {
          if (agent.active) agent.tell({ text: `${nameOf(id)} wants you to make a thing for them: ${JSON.stringify(made.text)}.${made.thing ? ` It should be a new version of ${JSON.stringify(shortThing(made.thing))}` : ''} Answer with: give ${JSON.stringify(nameOf(id))} thing.json` });
        } else if (made.kind === 'gift') {
          if (making.isHidden(id)) return;
          addLine(`${nameOf(id)} has ${nameOfGift(made.gift)} for you`);
          notifyHiddenTab();
          if (agent.active) {
            presents = [...presents, { from: nameOf(id), gift: made.gift }].slice(-10);
            agent.tell({ text: `Take it with: take ${nameOfGift(made.gift)}` });
          } else giftCard.offer(made.gift, nameOf(id));
        } else if (made.kind === 'signs') {
          const signs = made.signs.map((sign) => ({ ...sign, by: made.fresh ? id : '' }));
          if (!made.fresh) {
            if (referee.history(id, now)) surface.addSigns(signs.filter((sign) => !surface.signs.some(({ planet, cell }) => planet === sign.planet && cell === sign.cell)));
          } else if (signs.length === 1 && fair(id, referee.sign(id, signs[0].planet, signs[0].cell, now))) surface.addSigns(signs);
        } else if (!making.heard(id, made)) fair(id, 'announces too much');
      },
      act(id, thing, rule, value) {
        const placed = surface.things.get(thing);
        if (!active() || !players.has(id) || !placed) return;
        // Right after joining, the others correct what we remember, wherever they are.
        const corrects = rule === REMOVED && performance.now() - startedAt < 60_000;
        if (!corrects && !fair(id, referee.act(id, placed.planet, surface.things.freesUp(thing, rule), performance.now()))) return;
        freeIfMoved(thing, rule);
        surface.things.heard(thing, rule, value, surface.planet, id);
      },
      introduction: () => [
        ...making.introduction(),
        ...(surface.signs.length ? [{ kind: 'signs' as const, signs: surface.signs, fresh: false }] : []),
        ...surface.things.export(true),
      ],
      use(id, place, x, y, aim, target) {
        if (!active() || !players.has(id)) return;
        if (!wild && !making.mayUse(id)) return void fair(id, 'uses a gadget before it is ready, or without having one');
        if (fair(id, referee.gadget(id, place, { x, y }, performance.now()))) making.used(id, place, x, y, aim, target);
      },
      mobs(id, planet, mobs) {
        if (active()) surface.mobs(id, planet, mobs);
      },
      mobEnd(id, { planet, id: mob, type, x, y }) {
        if (active()) surface.mobEnd(id, planet, mob, type, x, y);
      },
      crateRounds: () => crates.map((crate) => crate.round),
      agent(id) {
        const player = players.get(id);
        if (active() && player) player.isAgent = true;
      },
      coop(id, message) {
        const player = players.get(id);
        if (!active() || !player) return;
        if (typeof message !== 'number') heardCoop(id, player, message);
        else if (player.coop === 'team') surface.shareRelic(message, player.name);
      },
      foul(id, reason) {
        // Programs of their own are what this is for, but a bug of ours would show here too.
        if (active() && players.has(id)) diagnostics.log(`${nameOf(id)} ignored something: ${reason}`);
      },
      latency(id, ms) {
        const player = players.get(id);
        if (active() && player) player.latency = ms;
      },
      attempts(count) {
        if (active()) attempts = count;
      },
      error(error) {
        if (!active()) return;
        diagnostics.log(`matchmaking: ${error.code}, ${error.message}`);
        if (error.code === 'room-full') addLine('The arena is full right now. You can still practice offline.');
        if (error.code === 'relay-failed' && !relayStates().some(({ open }) => open)) {
          const hosts = relayStates().map(({ host }) => host).join(', ');
          addLine(
            agent.active
              ? `Can't reach any relay, so you won't meet anybody. Your network may block them. Whoever runs you would have to allow ${hosts}. Practice works without them.`
              : "Can't reach the matchmaking relays. Trying again.",
          );
        }
        if (error.code === 'peer-connect-failed' && !peerProblemShown) {
          peerProblemShown = true;
          addLine(
            "Someone is here, but we couldn't connect you, even through relays. Reloading or another network may help.",
          );
        }
      },
    });
    if (!active()) return opened.leave();
    connection = opened;
    surface.things.rename(selfId, opened.selfId);
    selfId = opened.selfId;
    for (const made of making.introduction()) opened.sendMade(made);
    for (const flying of [...bullets, ...rockets]) if (flying.owner === 'me') flying.owner = selfId;
    if (!opened.selfIsHost) {
      alertOwner(agent.active);
    }
    void reportNetwork(active);
  } catch (error) {
    console.error(error);
    if (session !== current) return;
    statusText.textContent = 'Offline';
    addLine("Couldn't go online. You can still practice offline.");
  }
}

/** Shows how reachable this device is, at /play?debug. */
async function reportNetwork(active: () => boolean) {
  if (!new URLSearchParams(location.search).has('debug')) return;
  const network = await checkNetwork().catch(() => null);
  if (!network || !active()) return;
  addLine(`Network check: ${network.kind}, IPv6 ${network.ipv6 ? 'yes' : 'no'} (${network.details})`);
}

const WORLDS_KEY = 'play-worlds';
const MOST_REMEMBERED = 6000;

/** There's no server, so what people built lives on in the browsers of everyone who was there. */
function rememberWorlds() {
  if (!connection || wild) return;
  const edits = surface.changes().flatMap(({ planet, edits }) =>
    // Holes close again, but what was built and torn down stays that way.
    edits.filter(({ block, changes }) => block !== AIR || changes > 1).map(({ index, block, changes }) => [planet, index, block, changes]),
  );
  try {
    localStorage.setItem(WORLDS_KEY, JSON.stringify({ edits: edits.slice(-MOST_REMEMBERED), signs: surface.signs, things: surface.things.export().map((made) => (made.kind === 'thing' ? { ...made, thing: shortThing(made.thing) } : made)), gone: surface.things.gone }));
  } catch {
    // No room, or not allowed
  }
}

function recallWorlds() {
  try {
    const { edits, signs, things, gone } = JSON.parse(localStorage.getItem(WORLDS_KEY) ?? '{}') as { edits?: number[][]; signs?: Sign[]; things?: unknown[]; gone?: number[] };
    PLANETS.forEach((_, planet) => {
      const here = (edits ?? []).filter((one) => one[0] === planet).map(([, index, block, changes]): RemoteEdit => ({ index, block, changes }));
      if (here.length) surface.edited(planet, here, '');
    });
    surface.addSigns((signs ?? []).map((sign) => ({ ...sign, by: '' })));
    surface.things.forget(gone ?? []);
    for (const one of things ?? []) {
      const made = parseThingMade(one, false);
      if (made?.kind === 'thing') surface.things.add(made, '');
    }
  } catch {
    localStorage.removeItem(WORLDS_KEY);
  }
}
setInterval(rememberWorlds, 15_000);

function leave() {
  rememberWorlds();
  stopBuilding();
  studio.close();
  giftCard.clear();
  createButton.hidden = gadgetButton.hidden = true;
  agent.stop();
  session += 1;
  connection?.leave();
  connection = null;
  playing = false;
  joinForm.hidden = false;
  game.classList.remove('playing');
  document.documentElement.classList.remove('in-arena');
  chatInput.disabled = true;
  statusText.textContent = 'Not connected';
  scores.textContent = '';
  hideRoute();
  releaseControls();
  tickInBackground();
  players = new Map();
  updateCoop();
  shopPanel.hidden = actionButton.hidden = shopButton.hidden = rocketButton.hidden = true;
  resize();
  draw(performance.now());
}

// ── Controls ────────────────────────────────────────────────────────────────

const keys = new Set<string>();
/** Only used on planets, to aim. `until` is when it stops to, so the keyboard takes over again. */
const mouse = { x: 0, y: 0, down: false, until: 0 };
const stick = { pointer: -1, startX: 0, startY: 0, x: 0, y: 0 };
let firePointer = -1;
const STICK_RADIUS = 52;

function releaseControls() {
  keys.clear();
  stick.pointer = -1;
  firePointer = -1;
  mouse.down = false;
  fireButton.classList.remove('pressed');
}

function controls(now: number): Controls {
  if (agent.active) return agent.controls(now);
  const down = (...codes: string[]) => codes.some((code) => keys.has(code));
  const result: Controls = {
    turn: (down('ArrowRight', 'KeyD') ? 1 : 0) - (down('ArrowLeft', 'KeyA') ? 1 : 0),
    thrust: down('ArrowUp', 'KeyW') ? 1 : 0,
    fire: down('Space') || firePointer !== -1,
    heading: null,
  };
  if (stick.pointer !== -1) {
    const dx = stick.x - stick.startX;
    const dy = stick.y - stick.startY;
    const push = Math.min(1, Math.hypot(dx, dy) / STICK_RADIUS);
    if (push > 0.2) {
      result.heading = Math.atan2(dy, dx);
      // A light push only aims, a firm one also thrusts.
      result.thrust = push > 0.5 ? push : 0;
    }
  }
  return result;
}

/** The same controls, for a pilot on foot */
function footControls(now: number): FootInput {
  if (agent.active) return { ...agent.controls(now), mouse: null };
  const { turn, thrust, fire } = controls(now);
  const down = keys.has('ArrowDown') || keys.has('KeyS');
  const onArt = ratio / pixel;
  const result: FootInput = {
    move: turn,
    up: thrust > 0,
    fire: fire || mouse.down,
    aim: turn || down || thrust ? Math.atan2(down ? 1 : thrust && !turn ? -1 : 0, turn) : null,
    mouse: mouse.down || now < mouse.until ? { x: mouse.x * onArt, y: mouse.y * onArt } : null,
  };
  if (stick.pointer === -1) return result;
  const dx = (stick.x - stick.startX) / STICK_RADIUS;
  const dy = (stick.y - stick.startY) / STICK_RADIUS;
  if (Math.hypot(dx, dy) < 0.25) return { ...result, move: 0, up: false };
  return {
    ...result,
    move: Math.abs(dx) < 0.25 ? 0 : Math.max(-1, Math.min(1, dx * 1.3)),
    up: dy < -0.45,
    aim: Math.atan2(dy, dx),
  };
}

const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyD', 'KeyS']);

addEventListener('keydown', (event) => {
  if (!playing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target === chatInput) {
    if (event.key === 'Escape') stage.focus({ preventScroll: true });
    return;
  }
  if (event.target instanceof Element && event.target.closest('a, button, input, select, textarea, summary')) return;
  if (event.key === 'Enter' && !chatInput.disabled) {
    event.preventDefault();
    chatInput.focus();
  } else if (GAME_KEYS.has(event.code)) {
    event.preventDefault();
    keys.add(event.code);
  } else if (event.code === 'KeyE' && !event.repeat) {
    event.preventDefault();
    launchRocket();
  } else if (event.code === 'KeyF' && !event.repeat) {
    event.preventDefault();
    act();
  } else if (event.code === 'KeyG' && !event.repeat) {
    event.preventDefault();
    making.use();
  } else if (event.code === 'KeyQ' && !event.repeat) {
    event.preventDefault();
    toggleShop();
  }
});
// Phones can't hover, so a tap shows the latency too.
routePill.addEventListener('click', () => {
  routePill.setAttribute('aria-expanded', String(routePill.getAttribute('aria-expanded') !== 'true'));
});
document.addEventListener('pointerdown', ({ target }) => {
  if (target !== routePill) routePill.setAttribute('aria-expanded', 'false');
});
addEventListener('keyup', (event) => keys.delete(event.code));
addEventListener('blur', releaseControls);
chatInput.addEventListener('focus', releaseControls);

const onControl = (event: Event) => event.target instanceof Element && event.target.closest('button, form, #shop, #coop, #coop-request, #studio, #builder, #gift') !== null;
const moveMouse = (event: PointerEvent) => {
  const box = stage.getBoundingClientRect();
  mouse.x = event.clientX - box.left;
  mouse.y = event.clientY - box.top;
  mouse.until = performance.now() + 2500;
};
stage.addEventListener('pointerdown', (event) => {
  if (!playing || onControl(event)) return;
  if (building || surface.ghost) {
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    drawing = event.pointerId;
    return drawAt(event);
  }
  if (event.pointerType === 'mouse') {
    if (!surface.active || event.button !== 0) return;
    moveMouse(event);
    mouse.down = true;
    stage.setPointerCapture(event.pointerId);
    return;
  }
  if (stick.pointer !== -1) return;
  event.preventDefault();
  chatInput.blur(); // closes the on-screen keyboard
  const box = stage.getBoundingClientRect();
  stage.setPointerCapture(event.pointerId);
  stick.pointer = event.pointerId;
  stick.startX = stick.x = event.clientX - box.left;
  stick.startY = stick.y = event.clientY - box.top;
});
stage.addEventListener('pointermove', (event) => {
  if (building || surface.ghost) return event.pointerId === drawing ? drawAt(event) : undefined;
  if (event.pointerType === 'mouse') moveMouse(event);
  if (event.pointerId !== stick.pointer) return;
  const box = stage.getBoundingClientRect();
  stick.x = event.clientX - box.left;
  stick.y = event.clientY - box.top;
});
const releaseStick = (event: PointerEvent) => {
  if (event.pointerId === drawing) drawing = -1;
  if (event.pointerType === 'mouse') mouse.down = false;
  if (event.pointerId === stick.pointer) stick.pointer = -1;
};
stage.addEventListener('pointerup', releaseStick);
stage.addEventListener('pointercancel', releaseStick);

fireButton.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  fireButton.setPointerCapture(event.pointerId);
  firePointer = event.pointerId;
  fireButton.classList.add('pressed');
});
const releaseFire = (event: PointerEvent) => {
  if (event.pointerId !== firePointer) return;
  firePointer = -1;
  fireButton.classList.remove('pressed');
};
fireButton.addEventListener('pointerup', releaseFire);
fireButton.addEventListener('pointercancel', releaseFire);
rocketButton.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  launchRocket();
});
gadgetButton.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  making.use();
});
createButton.addEventListener('click', () => {
  stopBuilding();
  coopPanel.hidden = shopPanel.hidden = true;
  coach.learn('create');
  studio.toggle();
});
coopButton.addEventListener('click', () => {
  coopPanel.hidden = !coopPanel.hidden;
  updateCoop();
});
actionButton.addEventListener('click', () => act());
shopButton.addEventListener('click', () => toggleShop());
for (const item of SHOP) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.item = item.id;
  const about = document.createElement('small');
  about.textContent = item.about;
  const cost = document.createElement('span');
  button.append(item.name, cost, about);
  button.addEventListener('click', () => {
    surface.buy(item.id);
    updateShop();
  });
  shopPanel.append(button);
}
// iOS ignores touch-action for some gestures and long presses.
stage.addEventListener('touchstart', (event) => playing && !onControl(event) && event.preventDefault(), { passive: false });
stage.addEventListener('contextmenu', (event) => playing && event.preventDefault());

// ── Building by hand ────────────────────────────────────────────────────────

/** The color to build with, or empty */
let building = '';
let drawing = -1;
/** Somebody put one end of a portal, and is walking to where the other goes. */
let otherEnd = false;
/** What others made for the agent that plays here */
/** When each player last brought something to life, to say it only once */
const broughtAt = new Map<string, number>();
let presents: { from: string; gift: Gift }[] = [];

/** Draws blocks, or moves the thing that's about to be placed. */
function drawAt(event: PointerEvent) {
  const box = stage.getBoundingClientRect();
  const size = ratio / pixel;
  const [x, y] = [(event.clientX - box.left) * size, (event.clientY - box.top) * size];
  if (surface.ghost) Object.assign(surface.ghost, { x, y });
  else surface.buildAt(x, y, building);
}

/** What a lift does to everybody on it is no foul of theirs. */
function freeIfMoved(id: number, rule: number) {
  const { things } = surface;
  const planet = things.get(id)?.planet;
  if (planet !== undefined && things.isForAll(id, rule) && things.freesUp(id, rule)) referee.freeAll(planet, performance.now());
}

/** The same for orders of a program. An empty name is everybody. */
function freeFor(ids: string[], planet: number) {
  const now = performance.now();
  if (ids.includes('')) referee.freeAll(planet, now);
  else for (const id of ids) referee.free(id, now);
}

/** Who did something, for programs */
const personOf = (id: string) => (id ? (people().find((one) => one.id === id) ?? { id, name: nameOf(id) }) : null);
/** Everybody on foot on our planet */
function people(): Person[] {
  if (!surface.active || surface.phase !== 'foot') return [];
  const person = (id: string, name: string, isAgent: boolean, { x, y, vx, vy, hp }: { x: number; y: number; vx: number; vy: number; hp: number }) =>
    ({ id, name, agent: isAgent, me: id === selfId, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, vx: Math.round(vx), vy: Math.round(vy), hearts: hp });
  const others = [...landedPlayers()].filter(([, { pilot }]) => pilot.planet === surface.planet && !pilot.aboard && pilot.hp > 0);
  return [
    ...(surface.pilot.respawn > 0 ? [] : [person(selfId, selfName, agent.active, surface.pilot)]),
    ...others.map(([id, { pilot }]) => person(id, nameOf(id), players.get(id)!.isAgent, pilot)),
  ];
}

/** Lets somebody choose where a thing goes, as often as they like. */
function startPlacing(thing: Thing) {
  if (!(surface.active && surface.phase === 'foot')) {
    addLine(`Land on a planet to put ${thing.name} there.`);
    return;
  }
  stopBuilding();
  studio.close();
  surface.showGhost(thing, art.width);
  builder.hidden = false;
  const row = document.createElement('div');
  row.className = 'row';
  const text = document.createElement('span');
  text.textContent = 'Drag it to its place';
  const button = (label: string, run: () => void, primary = false) => {
    const made = document.createElement('button');
    made.type = 'button';
    made.textContent = label;
    if (primary) made.className = 'primary';
    made.addEventListener('click', run);
    return made;
  };
  const done = button('Cancel', stopBuilding);
  const put = button('Put it here', () => {
    try {
      const placed = surface.putGhost();
      if (!placed) return;
      if (surface.things.isHalf(placed)) {
        surface.ghost = null;
        otherEnd = true;
        text.textContent = `One more ${thing.name}! Walk to where this one should lead.`;
        done.textContent = 'Later';
        put.replaceWith(button('Put it here', () => startPlacing(thing), true));
        return;
      }
      text.textContent = 'There it is. Another one?';
      done.textContent = 'Done';
    } catch (error) {
      text.textContent = error instanceof Error ? error.message : String(error);
    }
  }, true);
  row.append(text, done, put);
  builder.replaceChildren(row);
}

function stopBuilding() {
  building = '';
  drawing = -1;
  surface.ghost = null;
  otherEnd = false;
  builder.hidden = true;
}

function startBuilding(color: string) {
  building = color;
  builder.hidden = false;
  const swatches = LETTERS.map((letter) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'swatch';
    button.style.backgroundColor = COLORS[letter];
    button.setAttribute('aria-label', letter);
    button.setAttribute('aria-pressed', String(letter === color));
    button.addEventListener('click', () => startBuilding(letter));
    return button;
  });
  const palette = document.createElement('div');
  palette.className = 'palette';
  palette.append(...swatches);
  const row = document.createElement('div');
  row.className = 'row';
  const left = document.createElement('span');
  left.id = 'blocks-left';
  const sign = document.createElement('button');
  sign.type = 'button';
  sign.textContent = 'Sign';
  sign.addEventListener('click', () => {
    stopBuilding();
    chatInput.disabled = false;
    chatInput.value = '/sign ';
    chatInput.focus();
  });
  const done = document.createElement('button');
  done.type = 'button';
  done.className = 'primary';
  done.textContent = 'Done';
  done.addEventListener('click', stopBuilding);
  row.append(left, sign, done);
  builder.replaceChildren(palette, row);
}

// ── Simulation ──────────────────────────────────────────────────────────────

function explode(x: number, y: number, count = 22) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 40 + Math.random() * 180;
    sparks.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life: 0.7 });
  }
}

/** Where a remote ship probably is now, given its last known velocity. */
function remotePosition(player: Player, now: number) {
  const { x, y, vx, vy } = player.state!;
  const age = Math.min(0.25, (now - player.seen) / 1000);
  return { x: wrap(x + vx * age), y: wrap(y + vy * age) };
}

function shoot(bullet: Bullet | null) {
  if (bullet) bullets.push(bullet);
}

/** Ships that can be chased, by ID. */
function shipAt(id: string, now: number): { x: number; y: number } | null {
  if (id === selfId || id === 'me') return !surface.active && ship.respawn <= 0 ? ship : null;
  if (id === BOT) return bot && bot.respawn <= 0 ? bot : null;
  const player = players.get(id);
  return player && isHere(player, now) && player.state!.hp > 0 ? remotePosition(player, now) : null;
}

function launchRocket() {
  if (!playing || carried === 0 || ship.respawn > 0) return false;
  coach.learn(surface.active ? 'bomb' : 'launch');
  if (surface.active) {
    if (!surface.bomb()) return false;
    carried -= 1;
    return true;
  }
  carried -= 1;
  ship.shield = 0;
  const now = performance.now();
  let target = '';
  let nearest = Infinity;
  for (const id of [BOT, ...players.keys()]) {
    if (isAlly(id)) continue;
    const at = shipAt(id, now);
    if (!at) continue;
    const distance = Math.hypot(delta(ship.x, at.x), delta(ship.y, at.y));
    if (distance < nearest) [nearest, target] = [distance, id];
  }
  const rocket = makeRocket({ id: ++launched, target, x: ship.x, y: ship.y, angle: ship.angle }, selfId);
  rockets.push(rocket);
  connection?.sendLaunch(rocket);
  return true;
}

type Flying = { x: number; y: number };

/** Takes health and lets parts break off on the side that was hit. */
function hurt(target: Ship, amount: number, from: Flying) {
  const before = damageOf(target.hp);
  if (!before.wing) target.weakSide = sideOf(target, from);
  target.hp -= amount;
  const after = damageOf(target.hp);
  if (after.wing !== before.wing || after.engine !== before.engine || after.bothWings !== before.bothWings) {
    explode(target.x, target.y, 14);
  }
}

function damageShip(amount: number, owner: string, how: string, from: Flying) {
  if (ship.shield > 0 || isAlly(owner)) return;
  hurt(ship, amount, from);
  if (ship.hp > 0) {
    agent.hit(nameOf(owner), ship.hp);
    return;
  }
  ship.hp = 0;
  explode(ship.x, ship.y);
  ship.respawn = RESPAWN_TIME;
  ship.thrusting = false;
  carried = 0;
  if (owner === BOT) botKills += 1;
  connection?.sendDeath(owner);
  addLine(`${nameOf(owner)}${how}`);
}

function damageBot(amount: number, from: Flying) {
  if (!bot || bot.shield > 0) return;
  hurt(bot, amount, from);
  if (bot.hp > 0) return;
  explode(bot.x, bot.y);
  bot.respawn = RESPAWN_TIME;
  ship.kills += 1;
  addLine('You shot down the bot');
}

/** The planet below the ship, or -1 */
const planetBelow = () =>
  ship.respawn > 0 ? -1 : PLANETS.findIndex(({ x, y, radius }) => touches(ship, { x, y }, radius + SHIP_RADIUS));

/** Everyone else who is on a planet */
function landedPlayers() {
  const now = performance.now();
  const found = new Map<string, Other>();
  for (const [id, player] of players) {
    if (!isLanded(player, now)) continue;
    const pilot = player.pilot!;
    const age = Math.min(0.2, (now - player.seen) / 1000);
    const y = pilot.y + (pilot.grounded ? 0 : pilot.vy * age);
    found.set(id, { name: labelOf(player), ally: player.coop === 'team', open: player.open, tint: tintOf(player.hue), pilot: { ...pilot, x: wrapX(pilot.x + pilot.vx * age), y } });
  }
  return found;
}

const coach = new Coach();

function scene(): Scene {
  const now = performance.now();
  const targets = (): Target[] => {
    const half = SHIP_RADIUS * 0.8;
    if (!surface.active) {
      const list: Target[] = ship.respawn > 0 ? [] : [{ id: selfId, kind: 'self', ally: false, x: ship.x, y: ship.y, halfWidth: half, halfHeight: half }];
      if (bot && bot.respawn <= 0) list.push({ id: BOT, kind: 'bot', ally: false, x: bot.x, y: bot.y, halfWidth: half, halfHeight: half });
      for (const [id, player] of players) {
        if (isHere(player, now) && player.state!.hp > 0) list.push({ id, kind: 'player', ally: isAlly(id), ...remotePosition(player, now), halfWidth: half, halfHeight: half });
      }
      return list;
    }
    const { pilot, mobs } = surface.view();
    const list: Target[] = surface.phase === 'foot' && pilot.respawn <= 0 ? [{ id: selfId, kind: 'self', ally: false, x: pilot.x, y: pilot.y - 7, halfWidth: 3.5, halfHeight: 7 }] : [];
    for (const [id, { pilot: other, ally }] of landedPlayers()) {
      if (other.planet === surface.planet && !other.aboard && other.hp > 0) list.push({ id, kind: 'player', ally, x: other.x, y: other.y - 7, halfWidth: 3.5, halfHeight: 7 });
    }
    for (const mob of mobs) list.push({ id: `mob:${mob.id}`, kind: 'mob', ally: false, x: mob.x, y: mob.y - mob.height / 2, halfWidth: mob.width / 2, halfHeight: mob.height / 2 });
    for (const one of surface.things.targets(surface.planet)) list.push({ id: `thing:${one.id}`, kind: 'thing', ally: false, x: one.x, y: one.y - one.height / 2, halfWidth: one.width / 2, halfHeight: one.height / 2 });
    return list;
  };
  if (surface.active) {
    const { pilot, phase } = surface;
    return {
      place: surface.planet, targets, screen: surface.toScreen, scale: 1,
      me: { x: pilot.x, y: pilot.y - 7, aim: pilot.aim, alive: phase === 'foot' && pilot.respawn <= 0 },
      air: { zoom: 1, solid: surface.solid, wrap: (shot) => void (shot.x = wrapX(shot.x)), delta: (a, b) => [deltaX(a.x, b.x), b.y - a.y] },
    };
  }
  return {
    place: -1, targets, screen: toScreen, scale,
    me: { x: ship.x, y: ship.y, aim: ship.angle, alive: ship.respawn <= 0 },
    air: {
      zoom: 2, solid: () => false,
      wrap: (shot) => void ([shot.x, shot.y] = [wrap(shot.x), wrap(shot.y)]),
      delta: (a, b) => [delta(a.x, b.x), delta(a.y, b.y)],
    },
  };
}

const making: Making = new Making({
  selfId: () => selfId,
  now: () => performance.now(),
  scene,
  tint: (id) => (id === selfId ? OWN : tintOf(players.get(id)?.hue ?? 0)),
  nameOf,
  say: (text) => addLine(text),
  label: (text, x, y, size, color) => void labels.push({ text, x, y, size, color }),
  send: (made) => connection?.sendMade(made),
  sendUse: (use, target) => connection?.sendUse(use, target),
  hurt(hearts, by, push, from) {
    if (surface.active) return surface.hurtBy(hearts, by, push);
    if (ship.shield > 0) return;
    if (hearts > 0) damageShip(hearts, by, `'s ${making.gadgetOf(by)?.name ?? 'gadget'} got you`, from);
    ship.vx += push.x * 1.5;
    ship.vy += push.y * 1.5;
  },
  damage(target, hearts, push) {
    if (target.kind === 'thing') return surface.hitThing(Number(target.id.slice(6)), hearts);
    if (target.kind === 'mob') return surface.hitMob(Number(target.id.slice(4)), hearts, push);
    if (!bot) return;
    if (hearts > 0) damageBot(hearts, bot);
    bot.vx += push.x * 1.5;
    bot.vy += push.y * 1.5;
  },
  crack: (x, y, power) => surface.crackAt(x, y, power),
  blast: (x, y, radius) => surface.blastAt(x, y, radius),
  trail: (x, y, color) => surface.trail(x, y, color),
  sparks: (x, y, count, colors) => (surface.active ? surface.sparks(x, y, count, colors) : explode(x, y, count)),
  wild: () => wild,
});

const studio = new Studio($('studio'), {
  onPlanet: () => surface.active && surface.phase === 'foot',
  wild: () => wild,
  ship: (design) => void making.setShip(design),
  gadget: (design) => void making.setGadget(design),
  place: startPlacing,
  thingsHere: () => surface.things.on(surface.planet).map(({ id, thing, by }) => ({ id, thing, by })),
  removeThing: (id) => surface.things.remove(id),
  agents: () => [...players].filter(([, { isAgent }]) => isAgent).map(([id, { name }]) => ({ id, name })),
  ask(id, text, thing) {
    connection?.sendMade({ kind: 'ask', text, thing }, id);
    addLine(`You asked ${nameOf(id)} for: ${text}`);
  },
  build: startBuilding,
  cheat: (what) => void cheat(what),
});

/** What agents and links bring, to look at before it's used */
const giftCard: GiftCard = new GiftCard($('gift'), {
  canPut: () => playing && surface.active && surface.phase === 'foot',
  keep: (gift) => studio.keep(gift),
  use(gift) {
    if ('thing' in gift) startPlacing(gift.thing);
    else if ('ship' in gift) making.setShip(gift.ship);
    else making.setGadget(gift.gadget);
  },
  change(gift) {
    stopBuilding();
    coopPanel.hidden = shopPanel.hidden = true;
    studio.change(gift);
  },
});

/** Something in the link of this page */
function openLink() {
  if (!location.hash.startsWith('#thing=')) return;
  const note = $('link-note');
  note.hidden = false;
  try {
    const gift = readGift(location.href);
    studio.keep(gift);
    giftCard.offer(gift, '');
    note.textContent = `${nameOfGift(gift)} is in your collection. ${'thing' in gift ? 'Land on a planet to put it there.' : 'Join to use it.'}`;
  } catch (error) {
    note.textContent = error instanceof Error ? error.message : String(error);
  }
  // Or reloading would bring it again
  history.replaceState(null, '', location.pathname + location.search);
}
addEventListener('hashchange', openLink);

/** Only in the arena where anything goes */
function cheat(input: unknown) {
  if (!wild) throw new Error('Cheating only works in the wild arena.');
  const { warp, heal, shield, rockets: more, crystals, speed, ...rest } = (input ?? {}) as Record<string, unknown>;
  if (Object.keys(rest).length) throw new Error(`I don't know "${Object.keys(rest)[0]}". There are warp, heal, shield, rockets, crystals and speed.`);
  const { pilot } = surface;
  if (heal) ship.hp = pilot.hp = MAX_HP;
  if (Number(shield) > 0) ship.shield = pilot.safe = Math.min(60, Number(shield));
  if (more) carried = MAX_ROCKETS;
  if (Number(crystals) > 0) surface.crystals = Math.min(9999, Math.round(Number(crystals)));
  if (Number(speed) > 0) pace = surface.pace = Math.min(5, Number(speed));
  if (warp === undefined) return;
  const to = Array.isArray(warp) ? { x: Number(warp[0]), y: Number(warp[1]) } : scene().targets().find(({ id, kind }) => kind !== 'self' && kind !== 'mob' && kind !== 'thing' && (warp === 'anyone' || nameOf(id).toLowerCase() === String(warp).toLowerCase()));
  if (!to || !Number.isFinite(to.x) || !Number.isFinite(to.y)) throw new Error('"warp" is [x, y], or the name of somebody in the same place.');
  if (surface.active) Object.assign(pilot, { x: wrapX(to.x), y: Math.min(COLUMNS * TILE, to.y), vx: 0, vy: 0 });
  else Object.assign(ship, { x: wrap(to.x - 60), y: wrap(to.y) });
}

const surface: Surface = new Surface({
  selfId: () => selfId,
  tint: () => OWN,
  ship: () => ship,
  connection: () => connection,
  others: landedPlayers,
  practising: () => practising,
  say: (text) => addLine(text),
  tip,
  learn: (id) => coach.learn(id),
  label: (text, x, y, size, color) => void labels.push({ text, x, y, size, color }),
  isAlly,
  foundRelic(planet) {
    for (const [id, { coop }] of players) if (coop === 'team') connection?.sendCoop(id, planet);
  },
  addRocket() {
    if (carried >= MAX_ROCKETS) return false;
    carried += 1;
    return true;
  },
  botDied() {
    ship.kills += 1;
    addLine('You killed the bot');
  },
  hurt: (by, hearts) => agent.hit(describeKiller(by), hearts),
  died(by) {
    if (by === BOT) botKills += 1;
    connection?.sendDeath(by);
    addLine(`${capitalize(describeKiller(by))} killed you`);
  },
  isHidden: (id) => making.isHidden(id),
  setOff: (id, rule) => freeIfMoved(id, rule),
  shipRows: (id) => making.shipOf(id)?.rows ?? null,
  defeated: (name, owner) => making.defeated(name, owner),
  selfName: () => selfName,
  sendThing: (made) => connection?.sendMade(made),
  sendOrders: (planet, list) => connection?.sendMade({ kind: 'orders', planet, list: list as { id: number }[] }),
  happened: (one, on, word, by) => agent.happened({ on, thing: { id: one.id, name: one.thing.name }, player: personOf(by), word }),
  give(gadget) {
    if (making.gadget?.name === gadget.name) return;
    making.setGadget(gadget);
    addLine(`You got ${gadget.name}`);
  },
  signed: (signs) => connection?.sendMade({ kind: 'signs', signs, fresh: true }),
  wild: () => wild,
  drawing: () => studio.open,
  drawExtras(pen, now) {
    making.drawGoal(pen, now);
    making.drawShots(pen);
  },
  goal: () => making.goal,
  takeOff(planet) {
    // Leaves upwards, with a shield for the first moments
    const { x, y, radius } = PLANETS[planet];
    const { kills, hp, weakSide } = ship;
    const speed = 160;
    ship = { ...spawnShip(kills), hp, weakSide, x, y: wrap(y - radius - 40), vx: 0, vy: -speed, angle: -Math.PI / 2 };
    lastFrame = performance.now();
  },
});

/** Lands or takes off. */
function act(name = '') {
  if (!playing) return false;
  if (name && !/^(land|take ?off|leave)$/i.test(name)) {
    if (surface.active && surface.useThing(name)) return true;
    const found = surface.active && surface.things.find(name, surface.planet, surface.pilot);
    throw new Error(!found ? `There is no ${JSON.stringify(name)} on this planet.` : `${found.thing.name} is out of reach, or has nothing to use right now. Try: goto ${found.thing.name}`);
  }
  if (surface.active) {
    if (!name && surface.useThing()) return true;
    const ready = surface.atShip;
    surface.leave();
    return ready;
  }
  const planet = planetBelow();
  if (planet < 0) return false;
  // Nothing can follow us down there.
  for (const rocket of rockets) if (rocket.target === selfId) connection?.sendRocketEnd(rocket.owner, rocket.id, false);
  rockets = [];
  bullets = [];
  sparks = [];
  bot = null;
  coach.learn('land');
  surface.land(planet);
  return true;
}

function toggleShop() {
  if (shopPanel.hidden && !surface.atShip) return;
  coach.learn('workshop');
  shopPanel.hidden = !shopPanel.hidden;
  updateShop();
}

function updateShop() {
  if (shopPanel.hidden) return;
  for (const button of shopPanel.querySelectorAll('button')) {
    const item = SHOP.find(({ id }) => id === button.dataset.item)!;
    const owned = item.once && surface.upgrades.has(item.id);
    const useless = (item.id === 'repair' && ship.hp >= MAX_HP) || (item.id === 'rocket' && carried >= MAX_ROCKETS);
    button.disabled = owned || useless || surface.crystals < item.cost;
    button.querySelector('span')!.textContent = owned ? 'Owned' : useless ? 'Full' : `${item.cost} ◆`;
  }
}

const agent = exposeToAgents({
  join: (name, online, anythingGoes) => start(online, name, anythingGoes),
  leave: () => playing && leave(),
  playing: () => playing,
  look,
  act,
  travel: (to) => new Trip(goalOf(to), {
    see: () => ({
      planet: surface.active ? surface.planet : -1, alive: surface.active ? surface.phase !== 'foot' || surface.pilot.respawn <= 0 : ship.respawn <= 0,
      busy: surface.active && surface.phase !== 'foot', ship, foot: surface.active ? surface.walking : null,
    }),
    toward: (x, y) => ({ dx: delta(ship.x, x), dy: delta(ship.y, y) }),
    planet: (i) => PLANETS[i],
    land: () => !surface.active && act('land'),
    takeOff: () => surface.active && surface.atShip && act('leave'),
  }),
  life: {
    live(input, place) {
      const { id } = surface.bringThing(input, place);
      return surface.things.living().find((one) => one.id === id)!;
    },
    order(id, input) {
      const one = surface.things.get(id);
      if (!one || !surface.active || surface.phase !== 'foot' || one.planet !== surface.planet) return false;
      let { to } = input;
      if (to !== undefined && to !== null) {
        const wanted = String(typeof to === 'object' ? (to as { id?: unknown }).id : to);
        const known = players.has(wanted) || wanted === selfId ? wanted : [[selfId, { name: selfName }] as const, ...players].find(([, { name }]) => name.toLowerCase() === wanted.toLowerCase())?.[0];
        if (!known) throw new Error(`"to" is a player, and there is no ${JSON.stringify(wanted)}.`);
        to = known;
      }
      const order = surface.things.order(id, { ...input, ...(to ? { to } : {}) });
      if (order && isFreeing(order)) freeFor([order.to ?? ''], one.planet);
      return order !== null;
    },
    end: (id) => {
      if (surface.things.living().some((one) => one.id === id)) surface.things.remove(id, true);
    },
    things: () => surface.things.living(),
    people,
    solid: (x, y) => surface.solid(x, y),
    say,
  },
  rocket: launchRocket,
  buy: (item) => surface.active && SHOP.some(({ id }) => id === item) && surface.buy(item as Upgrade),
  say,
  make: {
    ship: (design) => making.setShip(design)?.name,
    gadget: (design) => making.setGadget(design)?.name,
    thing(input, dx, dy) {
      const { id, thing, x, y } = surface.putThing(input, dx, dy);
      return { id, name: thing.name, x: Math.round(x), y: Math.round(y) };
    },
    give(name, input) {
      const gift = checkGift(input, wild);
      const wanted = name.trim().toLowerCase();
      const [id] = [...players].find(([, player]) => player.name.toLowerCase() === wanted) ?? [];
      if (!id) throw new Error(`There is no player called ${JSON.stringify(name)} here.`);
      connection?.sendMade({ kind: 'gift', gift }, id);
      return nameOfGift(gift);
    },
    take(name, dx, dy) {
      const wanted = name.trim().toLowerCase();
      const present = presents.findLast(({ gift }) => !wanted || nameOfGift(gift).toLowerCase() === wanted);
      if (!present) throw new Error(presents.length ? `There is no such present. You have ${presents.map(({ gift }) => nameOfGift(gift)).join(', ')}.` : 'You have no presents.');
      const { gift } = present;
      if ('thing' in gift) surface.putThing(gift.thing, dx, dy);
      else if ('ship' in gift) making.setShip(gift.ship);
      else making.setGadget(gift.gadget);
      presents = presents.filter((one) => one !== present);
      return 'thing' in gift ? `${nameOfGift(gift)} is here.` : 'ship' in gift ? `You fly ${nameOfGift(gift)}.` : `You have ${nameOfGift(gift)}. Use it with "use".`;
    },
    inspect(name) {
      const present = presents.findLast(({ gift }) => nameOfGift(gift).toLowerCase() === name.trim().toLowerCase());
      const found = surface.active ? surface.things.find(name, surface.planet, surface.pilot) : undefined;
      if (present && !('thing' in present.gift)) return { name, by: present.from, does: '', made: present.gift };
      const thing = present && 'thing' in present.gift ? present.gift.thing : found?.thing;
      if (!thing) throw new Error(`There is no ${JSON.stringify(name)} here.`);
      const by = present?.from ?? found!.by;
      if (thing.secret && by !== selfName) throw new Error(`${by || 'Its maker'} keeps a secret how ${thing.name} works. Try it out!`);
      return { name: thing.name, by, does: describeThing(thing).join(' '), made: shortThing(thing) };
    },
    remove(name) {
      const found = surface.active && surface.things.find(name, surface.planet, surface.pilot);
      if (!found) throw new Error(`There is no ${JSON.stringify(name)} on this planet.`);
      surface.things.remove(found.id);
    },
    build: (rows, dx, dy) => surface.buildDrawing(rows, dx, dy),
    sign: (text) => surface.sign(text),
    announce,
    quest(input) {
      if (input === null) return void making.quest(null, PLANETS.length);
      // Places by name, and by default the one we're in
      const data = input as { goals?: Record<string, unknown>[] };
      const placeOf = ({ place }: Record<string, unknown>) =>
        place === undefined ? (surface.active ? surface.planet : -1) : place === 'space' ? -1 : typeof place === 'string' ? PLANETS.findIndex(({ name }) => name.toLowerCase() === place.toLowerCase()) || 0 : place;
      const goals = Array.isArray(data.goals) ? data.goals.map((goal) => (goal && typeof goal === 'object' && goal.defeat === undefined ? { ...goal, place: placeOf(goal) } : goal)) : data.goals;
      return making.quest({ ...data, goals }, PLANETS.length)?.title;
    },
    cheat,
  },
  use: () => making.use(),
  coop(name, answer) {
    const wanted = name.trim().toLowerCase();
    const found = [...players].filter(([, player]) => player.name.toLowerCase() === wanted);
    // With two of the same name, whoever this answer fits
    return found.some(([id]) => answerCoop(id, answer));
  },
});

const howTo = (tap: string, key: string) => (matchMedia('(pointer: coarse)').matches ? tap : key);

/** Agents read a guide instead, and only hear what isn't in there. */
function tip(id: string, text: string, at: Point | null = null, forAgents = false) {
  if (!agent.active && builder.hidden && !studio.open && giftCard.empty) coach.offer(id, text, at);
  else if (forAgents && !hintsShown.has(id)) {
    hintsShown.add(id);
    addLine(text);
  }
}

/** What to explain in space, most important first */
function teachSpace(now: number) {
  if (agent.active || ship.respawn > 0) return;
  const { width, height } = art;
  const own = toScreen(ship.x, ship.y);
  const inView = ({ x, y }: Point) => x > 8 && x < width - 8 && y > 40 && y < height - 8;
  if (Math.hypot(ship.vx, ship.vy) > 120) coach.learn('steer');
  if (ship.cooldown > 0) coach.learn('shoot');
  for (const rocket of rockets) {
    const at = toScreen(rocket.x, rocket.y);
    if (rocket.target === selfId && inView(at)) coach.offer('danger', 'This rocket is after you! Shoot it or dodge.', at, true);
  }
  coach.offer('steer', howTo('Drag anywhere to steer. Push further to fly.', '← → to turn, ↑ to fly'), own);
  if (!coach.knows('steer')) return;
  coach.offer('shoot', howTo('Hold Fire to shoot', 'Space to shoot'), own);
  if (!coach.knows('shoot')) return;
  const { wing, engine } = damageOf(ship.hp);
  const side = ship.weakSide > 0 ? 'right' : 'left';
  if (engine) coach.offer('engine', `Your ${side} engine is dead and pulls you to the ${side}. Find a heart crate.`, own);
  else if (wing) coach.offer('wing', `You lost your ${side} wing and turn slower. Heart crates repair it.`, own);
  if (carried > 0) coach.offer('launch', howTo('Tap Rocket. It follows the closest ship.', 'E launches your rocket. It follows the closest ship.'), own);
  const planet = planetBelow();
  if (planet >= 0) coach.offer('land', howTo(`Tap Land to explore ${PLANETS[planet].name}`, `F to land and explore ${PLANETS[planet].name}`), toScreen(PLANETS[planet].x, PLANETS[planet].y));
  crates.forEach((crate, i) => {
    const spot = crateSpot(i, crate.round);
    const at = toScreen(spot.x, spot.y);
    if (crate.wait > 0 || !inView(at)) return;
    const what = { rocket: 'A rocket! Fly over it.', boost: 'Fly over it for a short boost.', health: 'Repairs two hearts. Fly over it.' }[pickupOf(i)];
    coach.offer(pickupOf(i), what, at);
  });
  for (const player of players.values()) {
    if (!isHere(player, now) || player.state!.hp <= 0) continue;
    const at = toScreen(player.state!.x, player.state!.y);
    if (inView(at)) coach.offer('player', `${player.name} is here. Fight, chat, or ask for co-op.`, at);
  }
  if (coach.knows('planet')) coach.offer('create', 'Tap Create at the top to draw your own ship or gadget.', own);
  if (making.gadget) coach.offer('gadget', howTo(`Tap ${making.gadget.name} to use it`, `G to use ${making.gadget.name}`), own);
  PLANETS.forEach(({ x, y }) => {
    const at = toScreen(x, y);
    if (inView(at)) coach.offer('planet', 'You can land on planets. Fly there!', at);
  });
}

function updateButtons() {
  const set = (button: HTMLElement, text: string) => {
    button.hidden = !text;
    if (text && button.textContent !== text) button.textContent = text;
  };
  const below = surface.active ? -1 : planetBelow();
  const { usable } = surface;
  giftCard.update();
  set(actionButton, usable ? `Use ${usable.thing.name}` : surface.atShip ? 'Take off' : below >= 0 ? `Land on ${PLANETS[below].name}` : '');
  set(shopButton, surface.atShip ? 'Workshop' : '');
  if (!surface.atShip) shopPanel.hidden = true;
  updateShop();
  const weapon = surface.active ? 'Bomb' : 'Rocket';
  if ((building || surface.ghost || otherEnd) && !(surface.active && surface.phase === 'foot' && surface.pilot.respawn <= 0)) stopBuilding();
  if (building) $('blocks-left').textContent = `${surface.blocks} blocks. Draw above.`;
  gadgetButton.style.setProperty('--ready', `${Math.round((1 - making.reloading) * 100)}%`);
  set(gadgetButton, making.gadget && builder.hidden ? making.gadget.name : '');
  set(rocketButton, carried === 0 || !builder.hidden ? '' : carried > 1 ? `${weapon} ×${carried}` : weapon);
}

function updateCrates(dt: number) {
  crates.forEach((crate, i) => {
    if (crate.wait > 0) {
      crate.wait -= dt;
      return;
    }
    const pickup = pickupOf(i);
    if (ship.respawn > 0 || surface.active) return;
    // Leave it for somebody who can use it.
    if (pickup === 'rocket' && carried >= MAX_ROCKETS) return;
    if (pickup === 'health' && ship.hp >= MAX_HP) return;
    if (!touches(ship, crateSpot(i, crate.round), SHIP_RADIUS + CRATE_RADIUS)) return;
    if (pickup === 'rocket') carried += 1;
    else if (pickup === 'boost') ship.boost = BOOST_TIME;
    else ship.hp = Math.min(MAX_HP, ship.hp + HEAL);
    crate.round += 1;
    crate.wait = CRATE_DELAY;
    connection?.sendCrates(crates.map(({ round }) => round));
    coach.learn(pickup);
  });
}

function updateRockets(dt: number, now: number) {
  for (const rocket of rockets) {
    const target = shipAt(rocket.target, now);
    stepRocket(rocket, target, dt);
    if (Math.random() < dt * 40) {
      sparks.push({ x: rocket.x, y: rocket.y, vx: Math.random() * 40 - 20, vy: Math.random() * 40 - 20, life: 0.45 });
    }
    // Like bullets: whoever is chased decides, based on what they see.
    const mine = rocket.target === selfId;
    if (!mine && rocket.target !== BOT) continue;
    const shot = bullets.find(
      (bullet) => bullet.owner !== rocket.owner && bullet.life > 0 && hits(bullet, rocket.x, rocket.y, dt, ROCKET_RADIUS),
    );
    const impact = target !== null && touches(rocket, target, SHIP_RADIUS + 6);
    if (!shot && !impact) continue;
    if (shot) shot.life = 0;
    rocket.life = 0;
    explode(rocket.x, rocket.y, 12);
    if (mine) connection?.sendRocketEnd(rocket.owner, rocket.id, Boolean(shot));
    if (shot) {
      addLine(mine ? 'You destroyed a rocket' : 'The bot destroyed your rocket');
    } else if (mine) damageShip(ROCKET_DAMAGE, rocket.owner, "'s rocket got you", rocket);
    else damageBot(ROCKET_DAMAGE, rocket);
  }
  rockets = rockets.filter((rocket) => rocket.life > 0);
}

// ── Co-op ───────────────────────────────────────────────────────────────────

/** Two players agree to it, and both keep track. With three, everyone asks everyone. */
function setCoop(id: string, player: Player, state: CoopState) {
  const before = player.coop;
  player.coop = state;
  if (state === 'team') {
    addLine(`You and ${player.name} play co-op now. You can't hurt each other, and share relics on the same planet.`);
    // What's already on its way doesn't count any more.
    for (const rocket of rockets) {
      if (rocket.owner !== id || rocket.target !== selfId) continue;
      rocket.life = 0;
      connection?.sendRocketEnd(rocket.owner, rocket.id, false);
    }
  } else if (before === 'team') addLine(`Co-op with ${player.name} is over.`);
  updateCoop();
}

/** Asks for co-op or answers. Returns whether that made sense. */
function answerCoop(id: string, answer: CoopAnswer): boolean {
  const player = players.get(id);
  if (!player || !connection) return false;
  const { coop } = player;
  // Two people who ask each other agree.
  if (coop === 'wants' && (answer === 'accept' || answer === 'ask')) {
    connection.sendCoop(id, 'accept');
    setCoop(id, player, 'team');
  } else if (coop === 'wants' && answer === 'decline') {
    connection.sendCoop(id, 'decline');
    setCoop(id, player, 'none');
  } else if (coop === 'none' && answer === 'ask') {
    connection.sendCoop(id, 'ask');
    addLine(`You asked ${player.name} to play co-op.`);
    setCoop(id, player, 'asked');
  } else if ((coop === 'team' || coop === 'asked') && answer === 'end') {
    connection.sendCoop(id, 'end');
    setCoop(id, player, 'none');
  } else return false;
  return true;
}

function heardCoop(id: string, player: Player, answer: CoopAnswer) {
  const { coop } = player;
  if (answer === 'ask' && coop === 'asked') {
    // Both asked at the same time.
    connection?.sendCoop(id, 'accept');
    setCoop(id, player, 'team');
  } else if (answer === 'ask' && coop === 'none') {
    addLine(`${player.name} wants to play co-op with you.`);
    notifyHiddenTab();
    setCoop(id, player, 'wants');
  } else if (answer === 'accept' && coop === 'asked') setCoop(id, player, 'team');
  else if (answer === 'decline' && coop === 'asked') {
    addLine(`${player.name} would rather not play co-op right now.`);
    setCoop(id, player, 'none');
  } else if (answer === 'end' && coop !== 'none') setCoop(id, player, 'none');
}

/** Shows the players to ask, and the first request without an answer. */
function updateCoop() {
  coopButton.hidden = players.size === 0;
  if (players.size === 0) coopPanel.hidden = true;
  const make = (text: string, id: string, answer: CoopAnswer) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', () => answerCoop(id, answer));
    return button;
  };
  coopPanel.replaceChildren(
    ...[...players].map(([id, player]) => {
      const row = document.createElement('div');
      const name = document.createElement('span');
      name.textContent = player.name + (player.isAgent ? ' (agent)' : '');
      row.append(name);
      if (player.coop === 'none') row.append(make('Co-op', id, 'ask'));
      else if (player.coop === 'asked') row.append(make('Take back', id, 'end'));
      else if (player.coop === 'team') row.append(make('End', id, 'end'));
      else row.append(make('Accept', id, 'accept'), make('No', id, 'decline'));
      const hide = document.createElement('button');
      hide.type = 'button';
      hide.textContent = making.isHidden(id) ? 'Show' : 'Hide';
      hide.title = 'Hides what this player makes: drawings, signs, announcements and the colors of buildings';
      hide.addEventListener('click', () => {
        making.hide(id, !making.isHidden(id));
        surface.repaint();
        updateCoop();
      });
      row.append(hide);
      return row;
    }),
  );
  const asking = [...players].find(([, { coop }]) => coop === 'wants');
  coopRequest.hidden = !asking;
  if (!asking) return coopRequest.replaceChildren();
  const text = document.createElement('span');
  text.textContent = `${asking[1].name}: co-op?`;
  const accept = make('Accept', asking[0], 'accept');
  accept.className = 'primary';
  coopRequest.replaceChildren(text, accept, make('No', asking[0], 'decline'));
}

/** Damaged ships trail smoke, and fire just before the end. */
function smoke(at: Flying, look: Pick<Ship, 'hp' | 'angle' | 'weakSide'>, dt: number) {
  if (look.hp <= 0 || look.hp > 3 || Math.random() > dt * (look.hp === 3 ? 7 : look.hp === 2 ? 22 : 32)) return;
  // From the dead engine
  const [cos, sin] = [Math.cos(look.angle), Math.sin(look.angle)];
  const side = look.weakSide * 8;
  sparks.push({
    x: wrap(at.x - cos * 15 - sin * side),
    y: wrap(at.y - sin * 15 + cos * side),
    vx: Math.random() * 30 - 15,
    vy: Math.random() * 30 - 15,
    life: 0.7,
    smoke: look.hp > 1 || Math.random() < 0.6,
  });
}

function update(dt: number, now: number) {
  if (practising && studio.open) return; // nobody waits for us there
  if (surface.active) {
    surface.update(dt, now, footControls(now));
    updateCrates(dt);
    bullets = [];
    rockets = [];
  } else {
    updateSpace(dt, now);
  }
  making.update(dt);
  if (connection && now - lastSend >= SEND_INTERVAL) {
    lastSend = now;
    if (surface.active) connection.sendPilot(surface.state(ship.kills));
    else connection.sendState(packState(ship, surface.golden));
  }
  if (now - lastHud > 250) {
    lastHud = now;
    updateHud(now);
  }
  updateButtons();
}

function updateSpace(dt: number, now: number) {
  if (practising && !bot) {
    bot = spawnShip();
    // Start within view, but not on top of the player.
    bot.x = wrap(ship.x + 380);
    bot.y = wrap(ship.y - 180);
  }

  if (ship.respawn > 0) {
    // Whoever is drawing comes back when they're done.
    if (!studio.open) ship.respawn -= dt;
    if (ship.respawn <= 0) ship = spawnShip(ship.kills);
  } else {
    const bullet = stepShip(ship, controls(now), dt * pace, selfId);
    shoot(bullet);
    if (bullet) connection?.sendShot(ship.x, ship.y, ship.angle);
    if (bullet && surface.upgrades.has('rapid')) ship.cooldown *= 0.6;
  }

  if (bot) {
    if (bot.respawn > 0) {
      bot.respawn -= dt;
      if (bot.respawn <= 0) bot = spawnShip();
    } else {
      const idle: Controls = { turn: 0.3, thrust: 0.3, fire: false, heading: null };
      const input = ship.respawn > 0 ? idle : botControls(bot, ship, now / 1000);
      shoot(stepShip(bot, input, dt, BOT));
      botRocketIn -= dt;
      if (botRocketIn <= 0 && ship.respawn <= 0) {
        botRocketIn = 9 + Math.random() * 5;
        rockets.push(makeRocket({ id: ++launched, target: selfId, x: bot.x, y: bot.y, angle: bot.angle }, BOT));
      }
    }
  }

  updateCrates(dt);
  for (const bullet of bullets) stepBullet(bullet, dt);
  updateRockets(dt, now);

  for (const bullet of bullets) {
    if (bullet.life <= 0) continue;
    // Everyone decides hits on their own ship, so what you dodge on screen misses you.
    if (bullet.owner !== selfId && !isAlly(bullet.owner) && ship.respawn <= 0 && hits(bullet, ship.x, ship.y, dt)) {
      bullet.life = 0;
      explode(bullet.x, bullet.y, 5);
      damageShip(1, bullet.owner, ' shot you down', bullet);
    } else if (bullet.owner !== BOT && bot && bot.respawn <= 0 && hits(bullet, bot.x, bot.y, dt)) {
      bullet.life = 0;
      explode(bullet.x, bullet.y, 5);
      damageBot(1, bullet);
    } else {
      for (const [id, player] of players) {
        if (bullet.owner === id || (bullet.owner === selfId && isAlly(id)) || !isHere(player, now) || player.state!.hp <= 0) continue;
        const position = remotePosition(player, now);
        if (!hits(bullet, position.x, position.y, dt)) continue;
        if (bullet.owner === selfId && !player.state!.shielded) referee.hit(id, now);
        bullet.life = 0; // only for show, the owner of that ship counts the damage
        explode(bullet.x, bullet.y, 5);
        break;
      }
    }
  }
  bullets = bullets.filter((bullet) => bullet.life > 0);

  if (ship.respawn <= 0) smoke(ship, ship, dt);
  if (bot && bot.respawn <= 0) smoke(bot, bot, dt);
  for (const player of players.values()) {
    if (isHere(player, now)) smoke(remotePosition(player, now), player.state!, dt);
  }
  for (const spark of sparks) {
    spark.x = wrap(spark.x + spark.vx * dt);
    spark.y = wrap(spark.y + spark.vy * dt);
    spark.life -= dt;
  }
  sparks = sparks.filter((spark) => spark.life > 0);
}

function step(now: number) {
  const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  update(dt, now);
}

let nextFrame = 0;
function frame(now: number) {
  if (!playing) return;
  step(now);
  draw(now);
  // Only one loop, also for whoever leaves and joins again at once
  cancelAnimationFrame(nextFrame);
  nextFrame = requestAnimationFrame(frame);
}

/** Browsers stop drawing hidden tabs, where agents often play. Timers in workers keep running. */
let ticker: Worker | null = null;
function tickInBackground() {
  const wanted = playing && agent.active && document.hidden;
  if (wanted === (ticker !== null)) return;
  if (ticker) {
    ticker.terminate();
    ticker = null;
    return;
  }
  ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 40)'])));
  ticker.onmessage = () => playing && document.hidden && step(performance.now());
}

// ── Drawing ─────────────────────────────────────────────────────────────────

/** World units per pixel of the art. Rounded, so every pixel has the same size on the screen. */
const PIXEL = 2.2;
const FONT = '"Jersey 15", "Geist Sans", sans-serif';
const OWN = tintOf(160, 70);
const GRAY = tintOf(225, 12);
const DANGER = tintOf(355, 85);
const GOLD = tintOf(46, 90);
const PALE = tintOf(225, 40);

/** Everything is drawn here first, then enlarged without smoothing. */
const art = document.createElement('canvas');
const pen = art.getContext('2d')!;
let sky: HTMLCanvasElement | null = null;
let planetImages: HTMLCanvasElement[] = [];
let ratio = 1; // device pixels per CSS pixel
let pixel = 2; // device pixels per pixel of the art
let scale = 1; // pixels of the art per world unit
/** The view in art pixels. Doesn't wrap, so the scenery doesn't jump at the edge of the world. */
const camera = { x: 0, y: 0, shipX: ship.x, shipY: ship.y };
let lastDraw = 0;
let labels: { text: string; x: number; y: number; size: number; color: string }[] = [];

function hueOf(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function resize() {
  const [width, height] = [stage.clientWidth, stage.clientHeight];
  if (!width || !height) return;
  ratio = Math.min(3, devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  // Show a similar area on every screen, and never more than one world width.
  const zoom = Math.max(Math.min(width, height) / 620, Math.max(width, height) / 1400) * ratio;
  pixel = Math.max(1, Math.round(PIXEL * zoom));
  scale = zoom / pixel;
  art.width = Math.ceil(canvas.width / pixel);
  art.height = Math.ceil(canvas.height / pixel);
  sky = paintSky(art.width, art.height);
  planetImages = PLANETS.map(({ radius }, i) => paintPlanet(i, Math.round(radius * scale), 0));
  if (!playing) draw(performance.now());
}

/** Rounds after adding the camera, so things that stand still don't jitter. */
const toScreen = (x: number, y: number) => ({
  x: Math.floor(art.width / 2) + Math.round(camera.x + delta(ship.x, x) * scale) - Math.round(camera.x),
  y: Math.floor(art.height / 2) + Math.round(camera.y + delta(ship.y, y) * scale) - Math.round(camera.y),
});

type Point = { x: number; y: number };
type Drawable = { angle: number; hp: number; weakSide: number; thrusting: boolean; boost?: number; boosting?: boolean };

function drawFlame(at: Point, angle: number, from: number, length: number) {
  for (let i = 0; i < length; i++) {
    const reach = from + i;
    const wobble = Math.random() - 0.5;
    const x = Math.round(at.x - Math.cos(angle) * reach - Math.sin(angle) * wobble);
    const y = Math.round(at.y - Math.sin(angle) * reach + Math.cos(angle) * wobble);
    const size = i < length * 0.6 ? 2 : 1;
    pen.fillStyle = i < length * 0.3 ? '#fff3a8' : i < length * 0.65 ? '#ffb02e' : '#e5482d';
    pen.fillRect(x - 1, y - 1, size, size);
  }
}

function drawShip(at: Point, look: Drawable, tint: Tint, shielded: boolean, name = '', rows: string[] | null = null) {
  if (look.thrusting) {
    const boosting = look.boosting || (look.boost ?? 0) > 0;
    // One flame per engine
    for (const side of [-3.6, 3.6]) {
      if (damageOf(look.hp).engine && Math.sign(side) === look.weakSide) continue;
      const engine = { x: at.x - Math.sin(look.angle) * side, y: at.y + Math.cos(look.angle) * side };
      drawFlame(engine, look.angle, 10, (boosting ? 12 : 4) + Math.random() * 4);
    }
  }
  if (rows) putDrawnShip(pen, rows, at.x, at.y, look.angle, look.hp, look.weakSide);
  else putShip(pen, at.x, at.y, look.angle, tint, look.hp, look.weakSide);
  if (shielded) putRing(pen, at.x, at.y, 15, tint.light);
  if (look.hp < MAX_HP) putBar(pen, at.x, at.y + 17, look.hp / MAX_HP);
  if (name) labels.push({ text: name, x: at.x, y: at.y - 18, size: 19, color: tint.light });
}

/** Arrow at the edge of the view that points to something outside it. */
function drawPointer(at: Point, tint: Tint) {
  const { width, height } = art;
  if (at.x > 0 && at.x < width && at.y > 0 && at.y < height) return;
  const margin = 8;
  const dx = at.x - width / 2;
  const dy = at.y - height / 2;
  const fit = Math.min((width / 2 - margin) / Math.abs(dx || 1), (height / 2 - margin) / Math.abs(dy || 1));
  putArrow(pen, width / 2 + dx * fit, height / 2 + dy * fit, Math.atan2(dy, dx), tint);
}

function drawHud() {
  // The pilot has as many hearts as the ship.
  const hp = surface.active ? surface.pilot.hp : ship.hp;
  for (let i = 0; i < MAX_HP; i++) putHeart(pen, art.width - 10 - (MAX_HP - 1 - i) * 10, 10, i < hp);
  for (let i = 0; i < MAX_ROCKETS; i++) {
    putSlot(pen, 5 + i * 18, 5, 17);
    if (i < carried) putRocket(pen, 13.5 + i * 18, 13.5, -Math.PI / 4, OWN);
  }
}

function drawStick() {
  if (stick.pointer === -1) return;
  const size = ratio / pixel;
  const dx = stick.x - stick.startX;
  const dy = stick.y - stick.startY;
  const reach = Math.min(1, STICK_RADIUS / (Math.hypot(dx, dy) || 1));
  putRing(pen, stick.startX * size, stick.startY * size, STICK_RADIUS * size, '#cfd3ff');
  const x = Math.round((stick.startX + dx * reach) * size);
  const y = Math.round((stick.startY + dy * reach) * size);
  const radius = Math.round(18 * size);
  for (const [r, color] of [[radius, '#14101f'], [radius - 1, OWN.base]] as const) {
    pen.fillStyle = color;
    for (let row = -r; row <= r; row++) {
      const half = Math.round(Math.sqrt(r * r - row * row));
      pen.fillRect(x - half, y + row, half * 2 + 1, 1);
    }
  }
}

function drawPlanets(now: number) {
  let nearest = { distance: Infinity, i: 0 };
  let visible = false;
  PLANETS.forEach((planet, i) => {
    const at = toScreen(planet.x, planet.y);
    const image = planetImages[i];
    const reach = image.width / 2;
    const distance = Math.hypot(delta(ship.x, planet.x), delta(ship.y, planet.y));
    if (distance < nearest.distance) nearest = { distance, i };
    const landed = [...players.values()].filter((player) => isLanded(player, now) && player.pilot!.planet === i);
    // Whoever is down there can be found here.
    for (const player of landed) drawPointer(at, tintOf(player.hue));
    if (at.x < -reach || at.x > art.width + reach || at.y < -reach || at.y > art.height + reach) return;
    visible = true;
    pen.drawImage(image, Math.round(at.x - reach), Math.round(at.y - reach));
    const count = landed.length ? ` · ${landed.length} ${landed.length > 1 ? 'pilots' : 'pilot'}` : '';
    const y = at.y + Math.round(planet.radius * scale) + 13;
    labels.push({ text: planet.name + count, x: at.x, y, size: 21, color: '#cfd3ff' });
  });
  // Shows the way until the player has been on a planet.
  if (visible || coach.knows('land') || ship.respawn > 0) return;
  drawPointer(toScreen(PLANETS[nearest.i].x, PLANETS[nearest.i].y), PALE);
}

function drawWorld(now: number) {
  drawPlanets(now);
  making.drawGoal(pen, now);
  making.drawShots(pen);
  if (making.goal) drawPointer(toScreen(making.goal.x, making.goal.y), GOLD);
  crates.forEach((crate, i) => {
    if (crate.wait > 0) return;
    const spot = crateSpot(i, crate.round);
    const at = toScreen(spot.x, spot.y);
    putCrate(pen, at.x, at.y + Math.round(Math.sin(now / 350 + i) * 1.5), pickupOf(i), OWN);
  });
  for (const spark of sparks) {
    const at = toScreen(spark.x, spark.y);
    if (spark.smoke) {
      // Grows and fades
      const puff = Math.round(2 + (0.7 - spark.life) * 4);
      pen.globalAlpha = Math.min(0.75, spark.life * 1.6);
      pen.fillStyle = spark.life > 0.4 ? '#8d87a3' : '#b3adc6';
      pen.fillRect(Math.round(at.x - puff / 2), Math.round(at.y - puff / 2), puff, puff);
      pen.globalAlpha = 1;
      continue;
    }
    const size = spark.life > 0.3 ? 2 : 1;
    pen.fillStyle =
      spark.life > 0.5 ? '#fff3a8' : spark.life > 0.33 ? '#ffb02e' : spark.life > 0.16 ? '#e5482d' : '#6d6780';
    pen.fillRect(at.x, at.y, size, size);
  }
  for (const bullet of bullets) {
    const at = toScreen(bullet.x, bullet.y);
    const angle = Math.atan2(bullet.vy, bullet.vx);
    const colors = bullet.owner === selfId ? ['#fff', '#8be9ff', '#3b8fc0'] : ['#fff', '#ff9d7a', '#d8402f'];
    pen.lineWidth = 2;
    for (const [i, color] of [...colors.entries()].reverse()) {
      pen.strokeStyle = color;
      pen.beginPath();
      pen.moveTo(at.x - Math.cos(angle) * i * 2.2, at.y - Math.sin(angle) * i * 2.2);
      pen.lineTo(at.x - Math.cos(angle) * (i + 1) * 2.2, at.y - Math.sin(angle) * (i + 1) * 2.2);
      pen.stroke();
    }
  }
  for (const rocket of rockets) {
    const at = toScreen(rocket.x, rocket.y);
    const danger = rocket.target === selfId;
    const tint = danger ? DANGER : rocket.owner === selfId ? OWN : GRAY;
    drawFlame(at, rocket.angle, 6, 4 + Math.random() * 3);
    putRocket(pen, at.x, at.y, rocket.angle, tint);
    if (danger) drawPointer(at, tint);
  }

  if (bot && bot.respawn <= 0) {
    const at = toScreen(bot.x, bot.y);
    drawShip(at, bot, GRAY, bot.shield > 0, 'Bot');
    drawPointer(at, GRAY);
  }
  for (const [id, player] of players) {
    if (!isHere(player, now) || player.state!.hp <= 0) continue;
    const position = remotePosition(player, now);
    const at = toScreen(position.x, position.y);
    const tint = tintOf(player.hue);
    drawShip(at, player.state!, player.state!.golden ? GOLD : tint, player.state!.shielded, labelOf(player), making.shipOf(id)?.rows);
    drawPointer(at, tint);
  }
  const middle = toScreen(ship.x, ship.y);
  if (ship.respawn <= 0) {
    drawShip(middle, ship, surface.golden ? GOLD : OWN, ship.shield > 0, '', making.ship?.rows);
    // Shrinks as the boost runs out
    if (ship.boost > 0) putRing(pen, middle.x, middle.y, 19, '#ffb02e', ship.boost / BOOST_TIME);
  } else {
    labels.push({ text: 'Shot down. Back in a moment', ...middle, size: 28, color: '#ff8a8a' });
  }
}

function draw(now: number) {
  if (!sky) return;
  camera.x += delta(camera.shipX, ship.x) * scale;
  camera.y += delta(camera.shipY, ship.y) * scale;
  camera.shipX = ship.x;
  camera.shipY = ship.y;
  labels = [];
  if (playing && surface.active) {
    surface.draw(pen, art.width, art.height, now);
  } else {
    pen.drawImage(sky, 0, 0);
    putScenery(pen, art.width, art.height, camera.x, camera.y, now);
    if (playing) drawWorld(now);
    if (playing && !studio.open) teachSpace(now);
  }
  if (playing) {
    drawHud();
    making.drawTexts(art.width, ratio / pixel);
    drawStick();
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(art, 0, 0, art.width * pixel, art.height * pixel);
  // Text is drawn at full size, or names would be unreadable.
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  const taken: { x: number; y: number; width: number }[] = [];
  const height = 15 * ratio;
  for (const { text, x, y: wanted, size, color } of labels) {
    ctx.font = `${Math.round(size * ratio)}px ${FONT}`;
    // Moves up a bit instead of covering another one
    const width = ctx.measureText(text).width;
    let y = wanted;
    for (let i = 0; i < 4; i++) {
      const other = taken.find((one) => Math.abs(one.x - x * pixel) < (one.width + width) / 2 && Math.abs(one.y - y * pixel) < height);
      if (!other) break;
      y = (other.y - height) / pixel;
    }
    taken.push({ x: x * pixel, y: y * pixel, width });
    ctx.lineWidth = 4 * ratio;
    ctx.strokeStyle = '#14101f';
    ctx.strokeText(text, x * pixel, y * pixel);
    ctx.fillStyle = color;
    ctx.fillText(text, x * pixel, y * pixel);
  }
  if (playing && !making.announcing) coach.draw(ctx, Math.min(0.1, (now - lastDraw) / 1000), pixel, ratio, FONT);
  lastDraw = now;
}

// ── Agents ──────────────────────────────────────────────────────────────────

function announce(text: string) {
  const short = cleanText(text, BANNER_LENGTH);
  if (!short) throw new Error('An announcement needs a text.');
  making.banner(short);
}

function say(raw: string): boolean {
  const [, order, rest] = /^\/(sign|announce)(?:\s+(.*))?$/s.exec(raw.trim()) ?? [];
  if (order) {
    if (!rest) {
      addLine(`Write it like this: /${order} Hello!`);
      return false;
    }
    try {
      if (order === 'sign') surface.sign(rest);
      else announce(rest);
    } catch (error) {
      addLine(error instanceof Error ? error.message : String(error));
      return false;
    }
    return true;
  }
  const text = cleanText(raw, 240);
  if (!text || !connection) return false;
  connection.sendChat(text);
  surface.spoke(text);
  addLine(text, { name: selfName, isHost: connection.selfIsHost, isAgent: agent.active, isSelf: true });
  chatLog.scrollTop = chatLog.scrollHeight;
  if (!players.size) addLine('Nobody else is here yet, so nobody will see that.');
  return true;
}

/** What agents call places: `ship`, `relic`, `Verdia`, `space`, the name of a player or thing, or `{ x, y }` */
function goalOf(to: unknown): Goal {
  const here = surface.active ? surface.planet : -1;
  const spot = (name: string, x: number, y: number, reach: number, size = 8): Goal => ({ name, planet: here, reach, at: () => ({ x, y, width: size, height: size }) });
  if (typeof to === 'object' && to !== null) {
    const { x, y } = to as { x: unknown; y: unknown };
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Go where? A name, or "x" and "y".');
    return spot(`${x}, ${y}`, x as number, y as number, here < 0 ? 40 : 8);
  }
  const text = String(to ?? '').trim();
  const name = text.toLowerCase().replace(/^(my|the) (?=ship$|relic$)/, '');
  const now = performance.now();
  const planet = PLANETS.findIndex((one) => one.name.toLowerCase() === name);
  if (planet >= 0) return { name: PLANETS[planet].name, planet, reach: 0 };
  if (name === 'space') return { name, planet: -1, reach: 0 };
  // Names first, so that nobody is hidden behind a word
  const [id, player] = [...players].find(([, one]) => one.name.toLowerCase() === name) ?? [];
  if (id && player) {
    const landed = () => (isLanded(player, performance.now()) ? player.pilot : null);
    if (!landed() && !isHere(player, now)) throw new Error(`${player.name} is away.`);
    // They may take off and land somewhere else on the way.
    return {
      name: player.name,
      get planet() {
        return landed()?.planet ?? -1;
      },
      get reach() {
        return landed() ? 22 : 110;
      },
      at() {
        if (!players.has(id)) return null;
        if (!landed()) return isHere(player, performance.now()) ? { ...remotePosition(player, performance.now()), width: 0, height: 0 } : null;
        const pilot = landedPlayers().get(id)?.pilot ?? player.pilot!;
        return { x: pilot.x, y: pilot.y, width: 7, height: 14 };
      },
    };
  }
  if (here >= 0) {
    const seen = surface.view();
    const { pilot } = seen;
    const closest = <T extends { x: number; y: number }>(list: T[]) => [...list].sort((a, b) => Math.hypot(deltaX(pilot.x, a.x), a.y - pilot.y) - Math.hypot(deltaX(pilot.x, b.x), b.y - pilot.y))[0];
    const thing = surface.things.find(text, here, pilot);
    // Close enough to use it. It may move or change on the way.
    if (thing) return { name: thing.thing.name, planet: here, reach: 5, at: () => surface.things.boxes(here).find((one) => one.id === thing.id) ?? null };
    if (name === 'ship') return spot('your ship', seen.ship.x, seen.ship.y, 14);
    if (name === 'relic') {
      const { relic } = surface.view();
      if (!relic) throw new Error('You have the relic of this planet already.');
      // Whoever goes there should know what waits.
      return { name: 'the relic', planet: here, reach: 5, at: () => ({ x: relic.x, y: relic.y, ...(surface.walking.guarded ? { width: 260, height: 90 } : { width: 8, height: 8 }) }) };
    }
    const chest = name === 'chest' && closest(seen.chests);
    if (chest) return spot('the chest', chest.x, chest.y, 4);
    if (name === 'crystals' && seen.satchel) return spot('your crystals', seen.satchel.x, seen.satchel.y, 6);
  } else {
    if (name === 'ship') throw new Error("You're in your ship.");
    const kind = name.replace(/ crate$/, '');
    const crate = crates
      .flatMap((one, i) => (one.wait > 0 || (kind !== 'crate' && pickupOf(i) !== kind) ? [] : [{ i, round: one.round, ...crateSpot(i, one.round) }]))
      .sort((a, b) => Math.hypot(delta(ship.x, a.x), delta(ship.y, a.y)) - Math.hypot(delta(ship.x, b.x), delta(ship.y, b.y)))[0];
    if (crate) return { name: `the ${pickupOf(crate.i)} crate`, planet: -1, reach: 26, at: () => ({ x: crate.x, y: crate.y, width: 0, height: 0 }) };
  }
  const { quest } = making.view();
  if (name === 'goal' && quest) {
    if (quest.x === undefined) throw new Error(`The goal is ${JSON.stringify(quest.goal)}. You have to find out where that is.`);
    return spot('the goal', quest.x, quest.y!, here < 0 ? 40 : 8);
  }
  throw new Error(`I don't know where ${JSON.stringify(text)} is. There are planets, space, players, ${here < 0 ? 'crate, rocket, boost and health' : 'things, ship, relic, chest and crystals'}, goal, and x y.`);
}

const MAP_WIDTH = 41;
const MAP_HEIGHT = 25;

/** What an agent sees. Roughly what's on the screen, in words and numbers. */
function look() {
  const now = performance.now();
  if (!playing) return { playing: false };
  const below = surface.active ? -1 : planetBelow();
  const seen = surface.active ? surface.view() : null;
  const me = seen ? seen.pilot : ship;
  /** Direction and distance, in space or on the ground */
  const toward = (x: number, y: number) => {
    const dx = seen ? deltaX(me.x, x) : delta(me.x, x);
    const dy = seen ? y - me.y : delta(me.y, y);
    return { direction: degrees(Math.atan2(dy, dx)), distance: Math.round(Math.hypot(dx, dy)) };
  };
  const near = <T extends { distance: number }>(list: T[], reach: number, most: number) =>
    list.filter(({ distance }) => distance <= reach).sort((a, b) => a.distance - b.distance).slice(0, most);

  const others = [...players.entries()].flatMap(([id, player]) => {
    const base = { name: player.name, agent: player.isAgent, coop: player.coop };
    if (isHere(player, now)) {
      const at = remotePosition(player, now);
      const { hp, vx, vy, shielded } = player.state!;
      return { ...base, place: 'space', hearts: hp, ...(seen ? {} : { ...toward(at.x, at.y), vx, vy, shielded }) };
    }
    if (!isLanded(player, now)) return { ...base, place: 'away' };
    const { planet, x, y, hp, aboard } = landedPlayers().get(id)?.pilot ?? player.pilot!;
    const same = seen && planet === surface.planet;
    return { ...base, place: PLANETS[planet].name, hearts: hp, aboard, ...(same ? toward(x, y - 7) : {}) };
  });
  const enemyBot =
    bot && bot.respawn <= 0
      ? [{ name: 'Bot', agent: true, coop: 'none', place: 'space', hearts: bot.hp, ...toward(bot.x, bot.y), vx: Math.round(bot.vx), vy: Math.round(bot.vy), shielded: bot.shield > 0 }]
      : [];

  const { quest, incoming } = making.view();
  const common = {
    playing: true,
    online: connection !== null && relayStates().some(({ open }) => open),
    connecting: attempts > 0,
    place: seen ? PLANETS[surface.planet].name : 'space',
    can: {
      land: below >= 0 ? PLANETS[below].name : null,
      takeOff: surface.atShip,
      rocket: carried > 0,
    },
    arena: wild ? 'wild' : practising ? 'practice' : 'normal',
    players: [...others, ...enemyBot],
    presents: presents.map(({ from, gift }) => ({ from, name: nameOfGift(gift), kind: Object.keys(gift)[0] })),
    quest: quest && { ...quest, ...(quest.x !== undefined ? toward(quest.x, quest.y!) : {}) },
    gadgetsAtYou: near(incoming.map(({ what, x, y, vx, vy }) => ({ what, ...toward(x, y), flying: degrees(Math.atan2(vy, vx)) })), seen ? 250 : 600, 12),
  };
  const own = {
    gadget: making.gadget && { name: making.gadget.name, ready: making.reloading === 0 },
    name: selfName, kills: ship.kills, rockets: carried, crystals: surface.crystals,
    relics: [...surface.relics].map((i) => PLANETS[i].relic), upgrades: [...surface.upgrades], shipHearts: ship.hp,
  };

  if (!seen) {
    return {
      ...common,
      you: {
        ...own, alive: ship.respawn <= 0, hearts: ship.hp, heading: degrees(ship.angle),
        x: Math.round(ship.x), y: Math.round(ship.y), vx: Math.round(ship.vx), vy: Math.round(ship.vy),
        shielded: ship.shield > 0, boosting: ship.boost > 0,
      },
      planets: PLANETS.map(({ name, x, y }, i) => ({ name, relicFound: surface.relics.has(i), ...toward(x, y) })),
      crates: near(
        crates.flatMap((crate, i) => {
          const spot = crateSpot(i, crate.round);
          return crate.wait > 0 ? [] : [{ holds: pickupOf(i), ...toward(spot.x, spot.y) }];
        }),
        600, 11,
      ),
      rocketsAfterYou: rockets.filter(({ target }) => target === selfId).map(({ x, y }) => toward(x, y)),
      bullets: near(
        bullets.filter(({ owner }) => owner !== selfId && !isAlly(owner)).map(({ x, y, vx, vy }) => ({ ...toward(x, y), flying: degrees(Math.atan2(vy, vx)) })),
        400, 12,
      ),
    };
  }

  const { pilot, world, mobs, chests, relic, drops, shots, satchel } = seen;
  const left = Math.floor(pilot.x / TILE) - (MAP_WIDTH >> 1);
  const top = Math.floor((pilot.y - 1) / TILE) - (MAP_HEIGHT >> 1);
  const map = Array.from({ length: MAP_HEIGHT }, (_, row) =>
    Array.from({ length: MAP_WIDTH }, (_, column) => {
      const block = blockAt(world, left + column, top + row);
      const fixed = world.fixed.has((top + row) * COLUMNS + ((left + column + COLUMNS) % COLUMNS));
      return fixed ? '=' : isBuilt(block) ? '%' : '.###*#~='[block];
    }),
  );
  const mark = (spot: { x: number; y: number }, sign: string) => {
    const column = Math.floor((pilot.x + deltaX(pilot.x, spot.x)) / TILE) - left;
    const row = Math.floor((spot.y - 1) / TILE) - top;
    if (map[row]?.[column]) map[row][column] = sign;
  };
  for (const drop of drops) mark(drop, 'o');
  for (const sign of seen.signs) mark(sign, '?');
  for (const chest of chests) mark(chest, 'C');
  for (const thing of seen.things) mark(thing, 'T');
  if (relic) mark(relic, 'R');
  mark(seen.ship, 'S');
  for (const mob of mobs) mark(mob, mob.type === GUARDIAN ? 'G' : 'm');
  for (const { pilot: other } of landedPlayers().values()) if (other.planet === surface.planet && !other.aboard) mark(other, 'P');
  mark(pilot, '@');
  const things = near(seen.things.map(({ middle, x, y: _y, ...one }) => ({ ...one, ...toward(x, middle + 7) })), Infinity, 45);
  const closeThings = Math.min(8, things.filter(({ distance }) => distance <= 400).length);
  const view = near(mobs.map((mob) => ({ kind: MOBS[mob.type].name, hearts: mob.hp, ...toward(mob.x, mob.y - mob.height / 2 + 7) })), 260, 12);
  return {
    ...common,
    you: {
      ...own, alive: pilot.respawn <= 0 && surface.phase === 'foot', phase: surface.phase, hearts: pilot.hp,
      onGround: pilot.grounded, fuel: Math.round(pilot.fuel * 100) / 100, aim: degrees(pilot.aim),
      x: Math.round(pilot.x), y: Math.round(pilot.y), vx: Math.round(pilot.vx), vy: Math.round(pilot.vy),
    },
    ship: toward(seen.ship.x, seen.ship.y),
    relic: relic && { name: PLANETS[surface.planet].relic, ...toward(relic.x, relic.y) },
    lostCrystals: satchel && { amount: satchel.amount, ...toward(satchel.x, satchel.y) },
    creatures: view,
    chests: near(chests.map(({ x, y }) => toward(x, y)), 200, 5),
    shots: near(shots.map(({ x, y, vx, vy }) => ({ ...toward(x, y + 7), flying: degrees(Math.atan2(vy, vx)) })), 200, 10),
    signs: near(seen.signs.map(({ x, y, text }) => ({ text, ...toward(x, y) })), 260, 6),
    // What it's made of only for the closest ones, or this gets long
    things: things.slice(0, closeThings).map(({ rows, ...one }, i) => (i < 3 ? { ...one, rows } : one)),
    // The rest is still there, too
    thingsFurtherAway: things.slice(closeThings).map(({ name, by, direction, distance }) => ({ name, by, direction, distance })),
    blocks: seen.blocks,
    // Only where they can buy something
    shop: SHOP.filter(({ id }) => surface.atShip && !surface.upgrades.has(id)).map(({ id, name, about, cost }) => ({ item: id, name, about, cost })),
    blockSize: TILE,
    map: map.map((row) => row.join('')),
  };
}

// ── Setup ───────────────────────────────────────────────────────────────────

joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
  nameInput.blur();
  void start(button?.value !== 'practice', nameInput.value, button?.value === 'wild');
});
$('leave').addEventListener('click', leave);
chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!say(chatInput.value)) return;
  chatInput.value = '';
});
document.addEventListener('visibilitychange', () => {
  tickInBackground();
  releaseControls();
  if (document.hidden) return;
  unread = 0;
  document.title = pageTitle;
});
addEventListener('pagehide', () => {
  rememberWorlds();
  connection?.leave();
});
// Restored from the back/forward cache: the connection is gone, so start over.
addEventListener('pageshow', (event) => {
  if (event.persisted && playing) leave();
});

nameInput.value = localStorage.getItem('play-name') ?? '';
openLink();
for (const kind of ['pointerup', 'keydown']) addEventListener(kind, () => playing && !agent.active && allowSound());
new ResizeObserver(resize).observe(stage);
void document.fonts.load(`16px ${FONT}`);
resize();

// The guide is next to this page, also on staging.
const agentPrompt = $('agent-prompt');
agentPrompt.querySelector('span')!.textContent = new URL(`${import.meta.env.BASE_URL.replace(/\/$/, '')}/play-agents.md`, location.href).href;
const copyPrompt = $('copy-prompt');
copyPrompt.addEventListener('click', () => {
  navigator.clipboard.writeText(agentPrompt.textContent!.trim()).then(
    () => (copyPrompt.textContent = 'Copied'),
    () => (copyPrompt.textContent = "Couldn't copy"),
  );
  setTimeout(() => (copyPrompt.textContent = 'Copy'), 2000);
});

// Host setup, only shown at /play?host
if (new URLSearchParams(location.search).has('host')) {
  const panel = $<HTMLFormElement>('host-setup');
  const keyInput = $<HTMLInputElement>('host-key');
  const output = $('host-id');
  panel.hidden = false;
  const save = async (existing?: string) => {
    try {
      const { key, id } = await setHostKey(existing);
      keyInput.value = key;
      output.textContent = `Saved on this device. Your public host ID is ${id}`;
    } catch {
      output.textContent = "That key isn't valid.";
    }
  };
  panel.addEventListener('submit', (event) => {
    event.preventDefault();
    void save(keyInput.value.trim() || undefined);
  });
  const saved = getHostKey();
  if (saved) void save(saved);
}
