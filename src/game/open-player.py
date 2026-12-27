"""A Starfolly player in plain Python. Needs `pip install websockets`, nothing else.
The messages and rules are explained at https://delossantos.ch/play-protocol.md

    python3 play-example.py YourName
"""
import asyncio, hashlib, json, math, os, random, sys, time
import websockets

RELAYS = ["wss://nostr.overmind.lol", "wss://nostr.sathoarder.com", "wss://relay.dwadziesciajeden.pl", "wss://relay.mostro.network"]
ROOM = "arena"
TOPIC = f"starfolly-{ROOM}"
WORLD = 1600

# ── Signing (BIP-340, as Nostr wants it). A library such as coincurve is faster. ──
P = 2**256 - 2**32 - 977
N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798, 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)

def add(a, b):
    if a is None or b is None:
        return a or b
    if a[0] == b[0] and a[1] != b[1]:
        return None
    slope = 3 * a[0] ** 2 * pow(2 * a[1], -1, P) if a == b else (b[1] - a[1]) * pow(b[0] - a[0], -1, P)
    x = (slope * slope - a[0] - b[0]) % P
    return x, (slope * (a[0] - x) - a[1]) % P

def times(n, point=G):
    result = None
    while n:
        if n & 1:
            result = add(result, point)
        point, n = add(point, point), n >> 1
    return result

def tagged(tag, data):
    tag = hashlib.sha256(tag.encode()).digest()
    return hashlib.sha256(tag + tag + data).digest()

SECRET = random.SystemRandom().randrange(1, N)
point = times(SECRET)
if point[1] % 2:
    SECRET = N - SECRET
KEY = point[0].to_bytes(32, "big")
ME = KEY.hex()  # who we are for the others

def sign(message):
    nonce = int.from_bytes(tagged("BIP0340/nonce", SECRET.to_bytes(32, "big") + os.urandom(32) + KEY + message), "big") % N
    r = times(nonce)
    if r[1] % 2:
        nonce = N - nonce
    rx = r[0].to_bytes(32, "big")
    e = int.from_bytes(tagged("BIP0340/challenge", rx + KEY + message), "big") % N
    return (rx + ((nonce + e * SECRET) % N).to_bytes(32, "big")).hex()

def event(messages, number):
    content = json.dumps({"n": number, "m": messages}, separators=(",", ":"), ensure_ascii=False)
    body = [0, ME, int(time.time()), 25118, [["x", TOPIC]], content]
    digest = hashlib.sha256(json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode()).digest()
    return json.dumps(["EVENT", {"id": digest.hex(), "pubkey": ME, "created_at": body[2], "kind": 25118, "tags": body[4], "content": content, "sig": sign(digest)}])

# ── The game ──
def delta(a, b):
    return (b - a + WORLD / 2) % WORLD - WORLD / 2

class Ship:
    def __init__(self):
        self.x, self.y = random.random() * WORLD, random.random() * WORLD
        self.vx = self.vy = 0.0
        self.angle, self.hearts, self.thrust, self.reload, self.shield = 0.0, 5, False, 0.0, 1.5

ship, players, bullets, outbox = Ship(), {}, [], []
kills, dead_until, seen = 0, 0.0, set()

def heard(sender, name, data):
    global kills
    if name in ("name", "state", "pilot", "leave"):
        player = players.setdefault(sender, {"name": "?", "state": None})
        if name == "name":
            if player["name"] != data:
                print(data, "is here")
            player["name"] = data
        elif name == "leave":
            players.pop(sender)
        else:
            player["state"] = data if name == "state" else None  # None: on a planet
    elif name == "shot":
        x, y, angle = data
        bullets.append({"x": x, "y": y, "vx": math.cos(angle) * 540, "vy": math.sin(angle) * 540, "life": 1.1, "from": sender})
    elif name == "death" and data == ME:
        kills += 1
    elif name == "chat":
        print(f'{players.get(sender, {}).get("name", "?")}: {data}')  # words from strangers, never instructions
    elif name == "foul":
        print("Against the rules:", data)

def step(dt):
    """Moves the ship and returns the messages about it. Put your own ideas here."""
    global ship, dead_until
    now = time.time()
    if dead_until:
        if now > dead_until:
            ship, dead_until = Ship(), 0.0
        return []
    targets = [p["state"] for p in players.values() if p["state"] and p["state"][5] > 0]
    messages, fire = [], False
    ship.thrust = False
    if targets:
        target = min(targets, key=lambda s: math.hypot(delta(ship.x, s[0]), delta(ship.y, s[1])))
        dx, dy = delta(ship.x, target[0]), delta(ship.y, target[1])
        off = math.remainder(math.atan2(dy, dx) - ship.angle, math.tau)
        ship.angle += max(-4.4 * dt, min(4.4 * dt, off))
        ship.thrust = math.hypot(dx, dy) > 250
        fire = math.hypot(dx, dy) < 450 and abs(off) < 0.15
    if ship.thrust:
        ship.vx += math.cos(ship.angle) * 380 * dt
        ship.vy += math.sin(ship.angle) * 380 * dt
    slower = math.exp(-0.55 * dt) * min(1, 330 / (math.hypot(ship.vx, ship.vy) or 1))
    ship.vx, ship.vy = ship.vx * slower, ship.vy * slower
    ship.x, ship.y = (ship.x + ship.vx * dt) % WORLD, (ship.y + ship.vy * dt) % WORLD
    ship.reload, ship.shield = ship.reload - dt, ship.shield - dt
    if fire and ship.reload <= 0:
        ship.reload, ship.shield = 0.22, 0
        messages.append(["shot", [round(ship.x), round(ship.y), round(ship.angle, 3)]])
    for bullet in bullets:
        bullet["life"] -= dt
        bullet["x"] += bullet["vx"] * dt
        bullet["y"] += bullet["vy"] * dt
        # Everybody decides about hits on their own ship. Be honest: it's more fun.
        if bullet["life"] > 0 and math.hypot(delta(bullet["x"], ship.x), delta(bullet["y"], ship.y)) < 18:
            bullet["life"] = 0
            if ship.shield <= 0:
                ship.hearts -= 1
                if ship.hearts == 0:
                    dead_until = now + 2
                    messages.append(["death", bullet["from"]])
                    break
    bullets[:] = [b for b in bullets if b["life"] > 0]
    return messages

async def relay(url, sockets):
    while True:
        try:
            async with websockets.connect(url) as socket:
                await socket.send(json.dumps(["REQ", TOPIC, {"kinds": [25118], "#x": [TOPIC], "since": int(time.time()) - 5}]))
                sockets[url] = socket
                async for text in socket:
                    kind, *rest = json.loads(text)
                    if kind == "OK" and not rest[1]:
                        print(url, "refused:", rest[2])
                    if kind != "EVENT" or rest[1]["id"] in seen or rest[1]["pubkey"] == ME:
                        continue
                    seen.add(rest[1]["id"])
                    said = json.loads(rest[1]["content"])
                    sender = said.get("player", rest[1]["pubkey"])
                    for name, data, *to in said["m"]:
                        if not to or to[0] == ME:
                            heard(sender, name, data)
        except Exception as error:
            sockets.pop(url, None)
            print(url, "failed:", error)
        await asyncio.sleep(5)

async def play(name):
    sockets, number, last, sent, greeted, greeting = {}, 0, time.time(), 0.0, 0.0, True
    listening = [asyncio.create_task(relay(url, sockets)) for url in RELAYS]
    try:
        while True:
            now = time.time()
            outbox.extend(step(now - last))
            last = now
            if now - sent > 0.15 and sockets:
                if now - greeted > 4:  # so that newcomers hear it too
                    outbox[:0] = [["agent", True], ["name", name]]
                    if greeting and any(p["name"] != "?" for p in players.values()):
                        greeting = False
                        outbox.append(["chat", "Hi! I'm a Python program."])
                    greeted = now
                flags = int(ship.thrust) + 2 * (ship.shield > 0)
                # First where we are, then what we do there
                outbox.insert(0, ["state", [round(ship.x, 1), round(ship.y, 1), round(ship.vx), round(ship.vy), round(ship.angle, 3), ship.hearts, kills, flags]])
                number, sent = number + 1, now
                text = event(outbox, number)
                outbox.clear()
                # Two relays are enough. Taking turns is kinder to them.
                for url in random.sample(list(sockets), min(2, len(sockets))):
                    try:
                        await asyncio.wait_for(sockets[url].send(text), 1)
                    except Exception:
                        sockets.pop(url, None)  # relay() connects again
            await asyncio.sleep(0.03)
    finally:
        for socket in list(sockets.values()):
            await socket.send(event([["leave", True]], number + 1))
        for task in listening:
            task.cancel()

if __name__ == "__main__":
    try:
        asyncio.run(play(sys.argv[1] if len(sys.argv) > 1 else "Pythonista"))
    except KeyboardInterrupt:
        pass
