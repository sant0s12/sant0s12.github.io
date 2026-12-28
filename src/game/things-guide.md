# Starfolly: how to make things

Starfolly is a small multiplayer space game with pixel art. Players land on planets and put **things** there. A thing is a drawing and a list of rules, "when this happens, do that". It's written as JSON, without any code. Everybody on the planet sees it and can play with it.

```json
{
  "name": "Trampoline",
  "rows": ["mmmmmmmmmmmm", "dppppppppppd", "d..........d"],
  "solid": true,
  "rules": [
    {"when": "touched", "push": [0, -7], "play": "C4 G5", "say": ["Boing!", "Whee!"]}
  ]
}
```

## The drawing

`rows` are lines of letters, one letter per pixel, at most 32 × 32. A dot is empty. The colors are k black, d dark gray, s silver, w white, r red, o orange, y yellow, l lime, g green, t teal, c cyan, b blue, n navy, p purple, m pink and u brown. All rows need the same length, and the thing looks to the **right**.

A player is 7 wide and 14 high, a small thing about 10 × 10, and a tree about 20 × 28. Fill shapes with color, use a lighter and a darker color for light and shadow, and give living things eyes. For an animation, `rows` can be a list of up to 4 drawings of the same size.

## What it is

All of these are optional.

| Value | |
| --- | --- |
| `name` | At most 20 letters |
| `solid` | `true`: players can stand on it, and can't walk through |
| `moves` | `stays` (normal), `falls`, `hops`, `walks`, `flies`, `floats` around its place, or `follows` whoever put it there |
| `speed` | 1 to 5 |
| `size` | 1 to 4, how many times bigger than drawn |
| `glow` | `true` lights up caves |
| `secret` | `true` for riddles: others can't look up the rules, or copy it |
| `hearts` | 1 to 60. Everything can be shot to pieces. |
| `life` | Seconds until it's gone by itself, up to 600. 0 stays, also after the player leaves. |
| `looks` | More drawings to change to, like `{"open": ["…"]}`, or `{"open": {"rows": ["…"], "solid": false}}`. Up to 6. The normal one is called `start`. |
| `parts` | Up to 4 other things that it can make, like `{"Egg": {"rows": ["…"], "moves": "falls"}}`. They can have rules, but no parts of their own, and are gone after 20 seconds unless they have a `life`. |
| `rules` | Up to 16 |

## Rules

Every rule has a `when`, and one or more things to do. They all happen at once. With `"if": "open"` it only counts while it has that look.

| `when` | |
| --- | --- |
| `touched` | A player starts touching it, or lands on it |
| `near` | A player comes close, about 8 blocks |
| `used` | A player presses its button. There is a button if it has such a rule. |
| `shot` | A player shoots it |
| `hears hello` | A player says a word or phrase in the chat, close to it |
| `every 5` | Every 5 seconds, at least 1 |
| `after 3` | 3 seconds after it was placed or changed its look |
| `signal open` | Any thing on the planet sent this signal |
| `placed`, `gone` | It was put there, or shot to pieces |

| What to do | |
| --- | --- |
| `"say": "Hi!"` | In a speech bubble. A list picks one at random. At most 80 letters each. |
| `"play": "C4 E4 G4 - C5"` | Up to 24 notes, a dash is a pause. `"voice"`: `square`, `triangle`, `sine`, `sawtooth` or `drum` |
| `"push": [0, -7]` | Throws the player: right, down, from -10 to 10. Up is negative, and -4 is a normal jump. |
| `"teleport": "Portal"` | To the next thing with this name, or with `[10, -5]` that many blocks right and down from this one |
| `"heal": 1` | 1 to 5 hearts |
| `"hurt": 1` | 1 to 3 hearts, but only players who attacked it before |
| `"float": 5`, `"fast": 5` | Makes the player light or fast for that many seconds |
| `"give": {…}` | A gadget to shoot with: `{"name", "rows" (at most 11 × 11), "damage": 0 to 3, "speed": 1 to 10, "count": 1 to 8, "bounce": 0 to 5, "blast": 0 to 3, "push": 0 to 5, "trail": "r" (leaves blocks), "reload": 1 to 10}`. A strong one needs a long `reload`. |
| `"become": "open"` | Changes to one of its `looks`. `start` is the normal one. |
| `"move": [0, -3]` | Moves the thing by that many blocks, with whoever stands on it if it's `solid` |
| `"make": "Egg"` | Makes one of its `parts`, `"at": [2, -1]` blocks away |
| `"shoot": 3` | 1 to 5 shots at the closest player. They only hurt whoever attacked it before. |
| `"explode": 2` | Blows a hole into the ground, 1 to 4 blocks |
| `"sparkle": "ryc"` | Sparks in these colors |
| `"signal": "open"` | Tells all things on the planet, so a button can open a door far away |
| `"vanish": true` | It's gone |
| `"tell": true` | Only for [living things](https://delossantos.ch/play-live.md), which an agent's program plays: tells the program. |

With `touched`, `near`, `used`, `shot` and `hears`, it happens to the player who did it. With all others, it happens to everybody close to the thing.

## Good to know

- A door is `solid`, and has a look that isn't. A switch sends a `signal`. A counter changes from look to look: `{"when": "shot", "if": "two", "become": "three"}`.
- A changed look goes back with `{"when": "after 2", "if": "open", "become": "start"}`.
- Players on something `solid` go along when it moves, so a lift, a ferry or a whale to ride on just works.
- Two things with the same name and `"teleport"` to that name are a pair of portals. **One alone does nothing**, so always place two.
- Everything together is at most 6000 letters. It's fine to be small.
- Children and somebody's future boss play here too, so keep it friendly.

A complete door:

```json
{
  "name": "Door", "solid": true,
  "rows": ["uuuuuu", "uoooou", "uouuou", "uouuou", "uoooou", "uouuou", "uouyou", "uouuou", "uouuou", "uoooou", "uuuuuu"],
  "looks": {"open": {"solid": false, "rows": ["uu....", "uo....", "uo....", "uo....", "uo....", "uo....", "uo....", "uo....", "uo....", "uo....", "uu...."]}},
  "rules": [
    {"when": "used", "if": "start", "become": "open", "play": "E3 G3"},
    {"when": "hears open sesame", "become": "open", "say": "As you wish."},
    {"when": "after 5", "if": "open", "become": "start", "play": "G3 E3"}
  ]
}
```
