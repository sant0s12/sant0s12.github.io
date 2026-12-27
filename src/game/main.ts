import { diagnostics } from './relays';
import { alertOwner, connect, relayOnly, getHostKey, setHostKey, type Connection } from './net';
import { checkNetwork } from './punch';
import { MOBS, PLANETS, wrapX, type RemotePilot } from './planets';
import { SHOP, Surface, type FootInput, type Other } from './surface';
import {
  paintPlanet,
  paintSky,
  putArrow,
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
  WORLD,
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
  type Pickup,
  type RemoteState,
  type Rocket,
  type Ship,
} from './sim';

type Player = { name: string; isHost: boolean; relayed: boolean; latency: number | null; hue: number; state: RemoteState | null; pilot: RemotePilot | null; seen: number };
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
let lastFrame = 0;
let lastSend = 0;
let lastHud = 0;
let unread = 0;
let attempts = 0;

const pageTitle = document.title;

// ── Chat and status ─────────────────────────────────────────────────────────

function addLine(text: string, author?: { name: string; isHost: boolean }) {
  const atBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 40;
  const line = document.createElement('li');
  if (author) {
    const who = document.createElement('strong');
    who.textContent = author.name;
    line.append(who);
    if (author.isHost) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'host';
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
const describeKiller = (by: string) =>
  by === 'lava' ? 'Lava' : by.startsWith('mob:') ? (MOBS[Number(by.slice(4))]?.name ?? 'something') : nameOf(by);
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

async function start(online: boolean) {
  const current = ++session;
  selfName = cleanText(nameInput.value, 20) || `Pilot ${Math.floor(Math.random() * 900 + 100)}`;
  localStorage.setItem('play-name', cleanText(nameInput.value, 20));
  selfId = 'me';
  ship = spawnShip();
  surface.reset();
  practising = !online;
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
  attempts = 0;
  chatLog.replaceChildren();
  playing = true;
  joinForm.hidden = true;
  game.classList.add('playing');
  document.documentElement.classList.add('in-arena');
  chatInput.disabled = !online;
  chatInput.placeholder = online ? 'Say something' : 'Join online to chat';
  statusText.textContent = online ? 'Connecting…' : 'Practice';
  stage.focus({ preventScroll: true });
  resize();
  lastFrame = performance.now();
  requestAnimationFrame(frame);
  if (!online) return;

  let peerProblemShown = false;
  try {
    const active = () => session === current;
    const opened = await connect(selfName, {
      join(id, isHost, relayed) {
        if (!active()) return;
        if (relayed) {
          const why = relayOnly ? 'Direct connections are off for testing' : 'Your networks block a direct connection';
          addLine(`${why}, so this runs over public relays, encrypted. Expect some lag.`);
        }
        players.set(id, { name: 'Someone', isHost, relayed, latency: null, hue: hueOf(id), state: null, pilot: null, seen: 0 });
        notifyHiddenTab();
      },
      leave(id) {
        if (!active() || !players.has(id)) return;
        addLine(`${nameOf(id)} left`);
        players.delete(id);
      },
      name(id, name) {
        const player = players.get(id);
        if (!active() || !player || !name || player.name === name) return;
        const first = player.name === 'Someone';
        player.name = name;
        if (first) addLine(`${name}${player.isHost ? ' (host)' : ''} joined`);
      },
      state(id, state) {
        const player = players.get(id);
        if (!active() || !player) return;
        player.state = state;
        player.pilot = null;
        player.seen = performance.now();
      },
      shot(id, shot) {
        if (active() && players.has(id)) bullets.push(makeBullet(shot.x, shot.y, shot.angle, id));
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
        notifyHiddenTab();
      },
      launch(id, launch) {
        if (active() && players.has(id)) rockets.push(makeRocket(launch, id));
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
        if (!active() || !player) return;
        if (player.pilot?.planet !== pilot.planet) {
          addLine(`${player.name} is landing on ${PLANETS[pilot.planet].name}`);
        }
        player.pilot = pilot;
        player.state = null;
        player.seen = performance.now();
      },
      zap(id, zap) {
        if (active() && players.has(id)) surface.zap(id, zap);
      },
      dug(planet, blocks) {
        if (active()) surface.dug(planet, blocks);
      },
      allDug: () => surface.changes(),
      mobs(id, planet, mobs) {
        if (active()) surface.mobs(id, planet, mobs);
      },
      mobEnd(id, { planet, id: mob, type, x, y }) {
        if (active()) surface.mobEnd(id, planet, mob, type, x, y);
      },
      crateRounds: () => crates.map((crate) => crate.round),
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
        if (error.code === 'relay-failed') addLine("Can't reach the matchmaking relays. Trying again.");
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
    selfId = opened.selfId;
    for (const flying of [...bullets, ...rockets]) if (flying.owner === 'me') flying.owner = selfId;
    if (!opened.selfIsHost) {
      alertOwner();
      addLine("I just got a ping that you're here. If I don't show up, write to me on LinkedIn.");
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

function leave() {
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

function controls(): Controls {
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
  const { turn, thrust, fire } = controls();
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
  if (event.target instanceof Element && event.target.closest('a, button, input')) return;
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

const onControl = (event: Event) => event.target instanceof Element && event.target.closest('button, form, #shop') !== null;
const moveMouse = (event: PointerEvent) => {
  const box = stage.getBoundingClientRect();
  mouse.x = event.clientX - box.left;
  mouse.y = event.clientY - box.top;
  mouse.until = performance.now() + 2500;
};
stage.addEventListener('pointerdown', (event) => {
  if (!playing || onControl(event)) return;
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
  if (event.pointerType === 'mouse') moveMouse(event);
  if (event.pointerId !== stick.pointer) return;
  const box = stage.getBoundingClientRect();
  stick.x = event.clientX - box.left;
  stick.y = event.clientY - box.top;
});
const releaseStick = (event: PointerEvent) => {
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
  if (!playing || carried === 0 || ship.respawn > 0) return;
  if (surface.active) {
    if (surface.bomb()) carried -= 1;
    return;
  }
  carried -= 1;
  ship.shield = 0;
  const now = performance.now();
  let target = '';
  let nearest = Infinity;
  for (const id of [BOT, ...players.keys()]) {
    const at = shipAt(id, now);
    if (!at) continue;
    const distance = Math.hypot(delta(ship.x, at.x), delta(ship.y, at.y));
    if (distance < nearest) [nearest, target] = [distance, id];
  }
  const rocket = makeRocket({ id: ++launched, target, x: ship.x, y: ship.y, angle: ship.angle }, selfId);
  rockets.push(rocket);
  connection?.sendLaunch(rocket);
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
  if (ship.shield > 0) return;
  hurt(ship, amount, from);
  if (ship.hp > 0) {
    const { engine, wing } = damageOf(ship.hp);
    const part = engine ? 'engine' : wing ? 'wing' : null;
    if (!part || hintsShown.has(part)) return;
    hintsShown.add(part);
    const side = ship.weakSide > 0 ? 'right' : 'left';
    addLine(
      part === 'engine'
        ? `Your ${side} engine is dead, so the ship pulls to the ${side}. Heart crates repair it.`
        : `You lost your ${side} wing, so you turn slower. Heart crates repair it.`,
    );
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

const surface = new Surface({
  selfId: () => selfId,
  tint: () => OWN,
  ship: () => ship,
  connection: () => connection,
  others() {
    const now = performance.now();
    const found = new Map<string, Other>();
    for (const [id, player] of players) {
      if (!isLanded(player, now)) continue;
      const pilot = player.pilot!;
      const age = Math.min(0.2, (now - player.seen) / 1000);
      const y = pilot.y + (pilot.grounded ? 0 : pilot.vy * age);
      found.set(id, { name: player.name, tint: tintOf(player.hue), pilot: { ...pilot, x: wrapX(pilot.x + pilot.vx * age), y } });
    }
    return found;
  },
  practising: () => practising,
  say: (text) => addLine(text),
  hint(key, text) {
    if (hintsShown.has(key)) return;
    hintsShown.add(key);
    addLine(text);
  },
  label: (text, x, y, size, color) => void labels.push({ text, x, y, size, color }),
  addRocket() {
    if (carried >= MAX_ROCKETS) return false;
    carried += 1;
    return true;
  },
  botDied() {
    ship.kills += 1;
    addLine('You killed the bot');
  },
  died(by) {
    if (by === BOT) botKills += 1;
    connection?.sendDeath(by);
    addLine(`${capitalize(describeKiller(by))} killed you`);
  },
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
function act() {
  if (!playing) return;
  if (surface.active) return surface.leave();
  const planet = planetBelow();
  if (planet < 0) return;
  // Nothing can follow us down there.
  for (const rocket of rockets) if (rocket.target === selfId) connection?.sendRocketEnd(rocket.owner, rocket.id, false);
  rockets = [];
  bullets = [];
  sparks = [];
  bot = null;
  hintsShown.add('land');
  surface.land(planet);
}

function toggleShop() {
  if (shopPanel.hidden && !surface.atShip) return;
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

function updateButtons() {
  const set = (button: HTMLElement, text: string) => {
    button.hidden = !text;
    if (text && button.textContent !== text) button.textContent = text;
  };
  const below = surface.active ? -1 : planetBelow();
  set(actionButton, surface.atShip ? 'Take off' : below >= 0 ? `Land on ${PLANETS[below].name}` : '');
  set(shopButton, surface.atShip ? 'Workshop' : '');
  if (!surface.atShip) shopPanel.hidden = true;
  updateShop();
  const weapon = surface.active ? 'Bomb' : 'Rocket';
  set(rocketButton, carried === 0 ? '' : carried > 1 ? `${weapon} ×${carried}` : weapon);
  if (below >= 0 && !hintsShown.has('land')) {
    hintsShown.add('land');
    const touch = matchMedia('(pointer: coarse)').matches;
    addLine(`You can land here. ${touch ? 'Tap Land' : 'Press F'} to explore ${PLANETS[below].name} on foot.`);
  }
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
    if (hintsShown.has(pickup)) return;
    hintsShown.add(pickup);
    const touch = matchMedia('(pointer: coarse)').matches;
    addLine(
      {
        rocket: `You picked up a rocket. ${touch ? 'Tap Rocket' : 'Press E'} to launch it.`,
        boost: 'Boost! You fly much faster for a few seconds.',
        health: `Repaired! You got up to ${HEAL} hearts back.`,
      }[pickup],
    );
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
  if (surface.active) {
    surface.update(dt, now, footControls(now));
    updateCrates(dt);
    bullets = [];
    rockets = [];
  } else {
    updateSpace(dt, now);
  }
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
    ship.respawn -= dt;
    if (ship.respawn <= 0) ship = spawnShip(ship.kills);
  } else {
    const bullet = stepShip(ship, controls(), dt, selfId);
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
    if (bullet.owner !== selfId && ship.respawn <= 0 && hits(bullet, ship.x, ship.y, dt)) {
      bullet.life = 0;
      explode(bullet.x, bullet.y, 5);
      damageShip(1, bullet.owner, ' shot you down', bullet);
    } else if (bullet.owner !== BOT && bot && bot.respawn <= 0 && hits(bullet, bot.x, bot.y, dt)) {
      bullet.life = 0;
      explode(bullet.x, bullet.y, 5);
      damageBot(1, bullet);
    } else {
      for (const [id, player] of players) {
        if (bullet.owner === id || !isHere(player, now) || player.state!.hp <= 0) continue;
        const position = remotePosition(player, now);
        if (!hits(bullet, position.x, position.y, dt)) continue;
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

function frame(now: number) {
  if (!playing) return;
  const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  update(dt, now);
  draw(now);
  requestAnimationFrame(frame);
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

function drawShip(at: Point, look: Drawable, tint: Tint, shielded: boolean, name = '') {
  if (look.thrusting) {
    const boosting = look.boosting || (look.boost ?? 0) > 0;
    // One flame per engine
    for (const side of [-3.6, 3.6]) {
      if (damageOf(look.hp).engine && Math.sign(side) === look.weakSide) continue;
      const engine = { x: at.x - Math.sin(look.angle) * side, y: at.y + Math.cos(look.angle) * side };
      drawFlame(engine, look.angle, 10, (boosting ? 12 : 4) + Math.random() * 4);
    }
  }
  putShip(pen, at.x, at.y, look.angle, tint, look.hp, look.weakSide);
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
  if (visible || hintsShown.has('land') || ship.respawn > 0) return;
  drawPointer(toScreen(PLANETS[nearest.i].x, PLANETS[nearest.i].y), PALE);
}

function drawWorld(now: number) {
  drawPlanets(now);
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
  for (const player of players.values()) {
    if (!isHere(player, now) || player.state!.hp <= 0) continue;
    const position = remotePosition(player, now);
    const at = toScreen(position.x, position.y);
    const tint = tintOf(player.hue);
    drawShip(at, player.state!, player.state!.golden ? GOLD : tint, player.state!.shielded, player.name + (player.isHost ? ' ★' : ''));
    drawPointer(at, tint);
  }
  const middle = toScreen(ship.x, ship.y);
  if (ship.respawn <= 0) {
    drawShip(middle, ship, surface.golden ? GOLD : OWN, ship.shield > 0);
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
  }
  if (playing) {
    drawHud();
    drawStick();
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(art, 0, 0, art.width * pixel, art.height * pixel);
  // Text is drawn at full size, or names would be unreadable.
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  for (const { text, x, y, size, color } of labels) {
    ctx.font = `${Math.round(size * ratio)}px ${FONT}`;
    ctx.lineWidth = 4 * ratio;
    ctx.strokeStyle = '#14101f';
    ctx.strokeText(text, x * pixel, y * pixel);
    ctx.fillStyle = color;
    ctx.fillText(text, x * pixel, y * pixel);
  }
}

// ── Setup ───────────────────────────────────────────────────────────────────

joinForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const button = (event as SubmitEvent).submitter as HTMLButtonElement | null;
  nameInput.blur();
  void start(button?.value !== 'practice');
});
$('leave').addEventListener('click', leave);
chatForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = cleanText(chatInput.value, 240);
  if (!text || !connection) return;
  connection.sendChat(text);
  addLine(text, { name: selfName, isHost: connection.selfIsHost });
  chatLog.scrollTop = chatLog.scrollHeight;
  chatInput.value = '';
  if (!players.size) addLine('Nobody else is here yet, so nobody will see that.');
});
document.addEventListener('visibilitychange', () => {
  releaseControls();
  if (document.hidden) return;
  unread = 0;
  document.title = pageTitle;
});
addEventListener('pagehide', () => connection?.leave());
// Restored from the back/forward cache: the connection is gone, so start over.
addEventListener('pageshow', (event) => {
  if (event.persisted && playing) leave();
});

nameInput.value = localStorage.getItem('play-name') ?? '';
new ResizeObserver(resize).observe(stage);
void document.fonts.load(`16px ${FONT}`);
resize();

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
