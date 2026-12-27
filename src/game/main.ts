import { diagnostics } from './relays';
import { alertOwner, connect, relayOnly, getHostKey, setHostKey, type Connection } from './net';
import { checkNetwork } from './punch';
import {
  BOOST_TIME,
  CRATES,
  CRATE_DELAY,
  CRATE_RADIUS,
  MAX_HP,
  MAX_ROCKETS,
  ROCKET_CRATES,
  ROCKET_DAMAGE,
  ROCKET_RADIUS,
  RESPAWN_TIME,
  SHIP_RADIUS,
  WORLD,
  botControls,
  cleanText,
  crateSpot,
  delta,
  hits,
  makeBullet,
  makeRocket,
  packState,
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

type Player = { name: string; isHost: boolean; relayed: boolean; latency: number | null; hue: number; state: RemoteState | null; seen: number };
type Spark = { x: number; y: number; vx: number; vy: number; life: number };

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
let rocketHintShown = false;
let boostHintShown = false;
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

const isHere = (player: Player, now: number) => player.state !== null && now - player.seen < AWAY_AFTER;

function updateHud(now: number) {
  const rows = [{ name: 'You', kills: ship.kills }];
  if (bot) rows.push({ name: 'Bot', kills: botKills });
  let here = 0;
  for (const player of players.values()) {
    const present = isHere(player, now);
    if (present) here += 1;
    rows.push({ name: player.name + (present ? '' : ' (away)'), kills: player.state?.kills ?? 0 });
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
  practising = !online;
  bot = null;
  botKills = 0;
  bullets = [];
  sparks = [];
  rockets = [];
  carried = 0;
  botRocketIn = 6;
  rocketHintShown = false;
  boostHintShown = false;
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
        players.set(id, { name: 'Someone', isHost, relayed, latency: null, hue: hueOf(id), state: null, seen: 0 });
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
        player.seen = performance.now();
      },
      shot(id, shot) {
        if (active() && players.has(id)) bullets.push(makeBullet(shot.x, shot.y, shot.angle, id));
      },
      death(id, killer) {
        const player = players.get(id);
        if (!active() || !player) return;
        if (player.state) explode(player.state.x, player.state.y);
        if (killer === selfId) ship.kills += 1;
        addLine(`${nameOf(killer)} shot down ${player.name}`);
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
  resize();
  draw(performance.now());
}

// ── Controls ────────────────────────────────────────────────────────────────

const keys = new Set<string>();
const stick = { pointer: -1, startX: 0, startY: 0, x: 0, y: 0 };
let firePointer = -1;
const STICK_RADIUS = 52;

function releaseControls() {
  keys.clear();
  stick.pointer = -1;
  firePointer = -1;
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

const GAME_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'KeyW', 'KeyA', 'KeyD']);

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

stage.addEventListener('pointerdown', (event) => {
  if (!playing || event.pointerType === 'mouse' || stick.pointer !== -1) return;
  if (event.target === fireButton || event.target === rocketButton) return;
  event.preventDefault();
  chatInput.blur(); // closes the on-screen keyboard
  const box = stage.getBoundingClientRect();
  stage.setPointerCapture(event.pointerId);
  stick.pointer = event.pointerId;
  stick.startX = stick.x = event.clientX - box.left;
  stick.startY = stick.y = event.clientY - box.top;
});
stage.addEventListener('pointermove', (event) => {
  if (event.pointerId !== stick.pointer) return;
  const box = stage.getBoundingClientRect();
  stick.x = event.clientX - box.left;
  stick.y = event.clientY - box.top;
});
const releaseStick = (event: PointerEvent) => {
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
// iOS ignores touch-action for some gestures and long presses.
stage.addEventListener('touchstart', (event) => playing && event.preventDefault(), { passive: false });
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
  if (id === selfId || id === 'me') return ship.respawn <= 0 ? ship : null;
  if (id === BOT) return bot && bot.respawn <= 0 ? bot : null;
  const player = players.get(id);
  return player && isHere(player, now) && player.state!.hp > 0 ? remotePosition(player, now) : null;
}

function launchRocket() {
  if (!playing || carried === 0 || ship.respawn > 0) return;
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

function damageShip(amount: number, owner: string, how: string) {
  if (ship.shield > 0) return;
  ship.hp -= amount;
  if (ship.hp > 0) return;
  ship.hp = 0;
  explode(ship.x, ship.y);
  ship.respawn = RESPAWN_TIME;
  ship.thrusting = false;
  carried = 0;
  if (owner === BOT) botKills += 1;
  connection?.sendDeath(owner);
  addLine(`${nameOf(owner)}${how}`);
}

function damageBot(amount: number) {
  if (!bot || bot.shield > 0) return;
  bot.hp -= amount;
  if (bot.hp > 0) return;
  explode(bot.x, bot.y);
  bot.respawn = RESPAWN_TIME;
  ship.kills += 1;
  addLine('You shot down the bot');
}

function updateCrates(dt: number) {
  crates.forEach((crate, i) => {
    if (crate.wait > 0) {
      crate.wait -= dt;
      return;
    }
    const isRocket = i < ROCKET_CRATES;
    if (ship.respawn > 0 || (isRocket && carried >= MAX_ROCKETS)) return;
    if (!touches(ship, crateSpot(i, crate.round), SHIP_RADIUS + CRATE_RADIUS)) return;
    if (isRocket) carried += 1;
    else ship.boost = BOOST_TIME;
    crate.round += 1;
    crate.wait = CRATE_DELAY;
    connection?.sendCrates(crates.map(({ round }) => round));
    if (!isRocket) {
      if (!boostHintShown) addLine('Boost! You fly much faster for a few seconds.');
      boostHintShown = true;
      return;
    }
    if (rocketHintShown) return;
    rocketHintShown = true;
    const touch = matchMedia('(pointer: coarse)').matches;
    addLine(`You picked up a rocket. ${touch ? 'Tap Rocket' : 'Press E'} to launch it.`);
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
    } else if (mine) damageShip(ROCKET_DAMAGE, rocket.owner, "'s rocket got you");
    else damageBot(ROCKET_DAMAGE);
  }
  rockets = rockets.filter((rocket) => rocket.life > 0);
}

function update(dt: number, now: number) {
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
      damageShip(1, bullet.owner, ' shot you down');
    } else if (bullet.owner !== BOT && bot && bot.respawn <= 0 && hits(bullet, bot.x, bot.y, dt)) {
      bullet.life = 0;
      explode(bullet.x, bullet.y, 5);
      damageBot(1);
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

  for (const spark of sparks) {
    spark.x = wrap(spark.x + spark.vx * dt);
    spark.y = wrap(spark.y + spark.vy * dt);
    spark.life -= dt;
  }
  sparks = sparks.filter((spark) => spark.life > 0);

  if (connection && now - lastSend >= SEND_INTERVAL) {
    lastSend = now;
    connection.sendState(packState(ship));
  }
  if (now - lastHud > 250) {
    lastHud = now;
    updateHud(now);
  }
  rocketButton.hidden = carried === 0;
  rocketButton.textContent = carried > 1 ? `Rocket ×${carried}` : 'Rocket';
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

let width = 0;
let height = 0;
let zoom = 1;
let colors = { ink: '#000', muted: '#888', accent: '#6046ff', danger: '#d1242f', boost: '#b45309', dark: false };

const stars = Array.from({ length: 130 }, () => ({
  x: Math.random() * WORLD,
  y: Math.random() * WORLD,
  size: Math.random() < 0.15 ? 2.5 : 1.5,
}));

function hueOf(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 360;
}

function readColors() {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  colors = {
    ink: read('--foreground'),
    muted: read('--text-muted'),
    accent: read('--primary'),
    danger: read('--background') === '#141413' ? '#ff6b6b' : '#d1242f',
    boost: read('--background') === '#141413' ? '#f5a524' : '#b45309',
    dark: read('--background') === '#141413',
  };
}

function resize() {
  width = stage.clientWidth;
  height = stage.clientHeight;
  const ratio = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  // Show a similar area on every screen, and never more than one world width.
  zoom = Math.max(Math.min(width, height) / 620, Math.max(width, height) / 1400);
  if (!playing) draw(performance.now());
}

const toScreen = (x: number, y: number) => ({
  x: width / 2 + delta(ship.x, x) * zoom,
  y: height / 2 + delta(ship.y, y) * zoom,
});

type Drawable = { angle: number; hp: number; thrusting: boolean; boost?: number; boosting?: boolean };

function drawShip(at: { x: number; y: number }, look: Drawable, color: string, shielded: boolean, name = '') {
  const size = Math.max(SHIP_RADIUS * zoom, 9);
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.save();
  ctx.rotate(look.angle);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(size * 1.15, 0);
  ctx.lineTo(-size * 0.85, size * 0.8);
  ctx.lineTo(-size * 0.45, 0);
  ctx.lineTo(-size * 0.85, -size * 0.8);
  ctx.closePath();
  ctx.stroke();
  if (look.thrusting) {
    const boosting = look.boosting || (look.boost ?? 0) > 0;
    if (boosting) ctx.strokeStyle = colors.boost;
    ctx.beginPath();
    ctx.moveTo(-size * 0.7, size * 0.35);
    ctx.lineTo(-size * (1.2 + Math.random() * 0.6) * (boosting ? 1.8 : 1), 0);
    ctx.lineTo(-size * 0.7, -size * 0.35);
    ctx.stroke();
  }
  ctx.restore();
  if (shielded) {
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, size * 1.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  const bar = size * 2.2;
  ctx.fillStyle = colors.muted;
  ctx.globalAlpha = 0.35;
  ctx.fillRect(-bar / 2, size * 1.9, bar, 3);
  ctx.globalAlpha = 1;
  ctx.fillStyle = color;
  ctx.fillRect(-bar / 2, size * 1.9, (bar * look.hp) / MAX_HP, 3);
  if (name) {
    ctx.font = '12px "Geist Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(name, 0, -size * 1.9);
  }
  ctx.restore();
}

function rocketShape(size: number) {
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.quadraticCurveTo(size * 0.5, -size * 0.4, -size * 0.5, -size * 0.32);
  ctx.lineTo(-size, -size * 0.7);
  ctx.lineTo(-size * 0.75, 0);
  ctx.lineTo(-size, size * 0.7);
  ctx.lineTo(-size * 0.5, size * 0.32);
  ctx.quadraticCurveTo(size * 0.5, size * 0.4, size, 0);
  ctx.closePath();
}

function drawRocket(at: { x: number; y: number }, angle: number, size: number, color: string) {
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  rocketShape(size);
  ctx.fill();
  ctx.restore();
}

function drawCrate(at: { x: number; y: number }, now: number, isRocket: boolean) {
  const size = Math.max(CRATE_RADIUS * zoom, 10);
  const color = isRocket ? colors.accent : colors.boost;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.lineDashOffset = now / 80;
  ctx.beginPath();
  ctx.arc(at.x, at.y, size * 1.25, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  if (isRocket) return drawRocket(at, -Math.PI / 4, size * 0.7, color);
  // Two chevrons
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (const x of [-0.45, 0.1]) {
    ctx.moveTo(at.x + size * x, at.y - size * 0.45);
    ctx.lineTo(at.x + size * (x + 0.4), at.y);
    ctx.lineTo(at.x + size * x, at.y + size * 0.45);
  }
  ctx.stroke();
}

/** Arrow at the edge of the view that points to an opponent outside it. */
function drawPointer(at: { x: number; y: number }, color: string) {
  const margin = 18;
  if (at.x > 0 && at.x < width && at.y > 0 && at.y < height) return;
  const dx = at.x - width / 2;
  const dy = at.y - height / 2;
  const fit = Math.min((width / 2 - margin) / Math.abs(dx || 1), (height / 2 - margin) / Math.abs(dy || 1));
  ctx.save();
  ctx.translate(width / 2 + dx * fit, height / 2 + dy * fit);
  ctx.rotate(Math.atan2(dy, dx));
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(9, 0);
  ctx.lineTo(-6, 7);
  ctx.lineTo(-6, -7);
  ctx.fill();
  ctx.restore();
}

function draw(now: number) {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = colors.muted;
  ctx.globalAlpha = 0.6;
  for (const star of stars) {
    const at = toScreen(star.x, star.y);
    ctx.fillRect(at.x, at.y, star.size, star.size);
  }
  ctx.globalAlpha = 1;
  if (!playing) return;

  const enemyColor = (hue: number) => `hsl(${hue} 70% ${colors.dark ? 68 : 38}%)`;

  ctx.fillStyle = colors.ink;
  for (const bullet of bullets) {
    const at = toScreen(bullet.x, bullet.y);
    ctx.beginPath();
    ctx.arc(at.x, at.y, Math.max(3 * zoom, 2), 0, Math.PI * 2);
    ctx.fill();
  }
  for (const spark of sparks) {
    const at = toScreen(spark.x, spark.y);
    ctx.globalAlpha = Math.max(0, spark.life / 0.7);
    ctx.fillRect(at.x - 1, at.y - 1, 2.5, 2.5);
  }
  ctx.globalAlpha = 1;

  crates.forEach((crate, i) => {
    const spot = crateSpot(i, crate.round);
    if (crate.wait <= 0) drawCrate(toScreen(spot.x, spot.y), now, i < ROCKET_CRATES);
  });
  for (const rocket of rockets) {
    const at = toScreen(rocket.x, rocket.y);
    const danger = rocket.target === selfId;
    const color = danger ? colors.danger : rocket.owner === selfId ? colors.accent : colors.muted;
    drawRocket(at, rocket.angle, Math.max(ROCKET_RADIUS * zoom, 9), color);
    if (danger) drawPointer(at, color);
  }

  if (bot && bot.respawn <= 0) {
    const at = toScreen(bot.x, bot.y);
    drawShip(at, bot, colors.muted, bot.shield > 0, 'Bot');
    drawPointer(at, colors.muted);
  }
  for (const player of players.values()) {
    if (!isHere(player, now) || player.state!.hp <= 0) continue;
    const position = remotePosition(player, now);
    const at = toScreen(position.x, position.y);
    const color = enemyColor(player.hue);
    drawShip(at, player.state!, color, player.state!.shielded, player.name + (player.isHost ? ' ★' : ''));
    drawPointer(at, color);
  }
  if (ship.respawn <= 0) {
    drawShip({ x: width / 2, y: height / 2 }, ship, colors.accent, ship.shield > 0);
    const size = Math.max(SHIP_RADIUS * zoom, 9);
    if (ship.boost > 0) {
      // Shrinks as the boost runs out
      ctx.strokeStyle = colors.boost;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, size * 2.6, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * ship.boost) / BOOST_TIME);
      ctx.stroke();
    }
    for (let i = 0; i < carried; i++) {
      drawRocket({ x: width / 2 + (i - (carried - 1) / 2) * 15, y: height / 2 + size * 1.9 + 14 }, -Math.PI / 2, 6, colors.accent);
    }
  } else {
    ctx.fillStyle = colors.ink;
    ctx.font = '600 18px "Geist Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Shot down. Back in a moment', width / 2, height / 2);
  }

  if (stick.pointer !== -1) {
    const dx = stick.x - stick.startX;
    const dy = stick.y - stick.startY;
    const reach = Math.min(1, STICK_RADIUS / (Math.hypot(dx, dy) || 1));
    ctx.strokeStyle = colors.muted;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(stick.startX, stick.startY, STICK_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = colors.accent;
    ctx.beginPath();
    ctx.arc(stick.startX + dx * reach, stick.startY + dy * reach, 20, 0, Math.PI * 2);
    ctx.fill();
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
new MutationObserver(() => {
  readColors();
  if (!playing) draw(performance.now());
}).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  readColors();
  if (!playing) draw(performance.now());
});
readColors();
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
