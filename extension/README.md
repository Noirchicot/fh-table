# Fate's Hand — AboveVTT Bridge (package 12b)

Chrome/Edge extension for the DM's machine. It subscribes to the table server on
loopback and posts **plain resolved text** into AboveVTT's game log. It never
sends slash commands or dice expressions, so AboveVTT never rolls a second,
divergent result.

## Load for the live test

1. Start `node table-server.mjs FH2` from the `fh-table` repo.
2. Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**,
   and select this `extension/` directory.
3. Open the campaign in AboveVTT as DM. A small `FH bridge · OFF` pill should be
   visible at bottom-left.
4. Open the extension popup, enter `FH2`, and choose **Connect**.
5. The popup, action badge, and page pill must all say `LIVE` before rolling.

If the table server, AboveVTT object, DM role, or AboveVTT game socket is missing,
the bridge shows `NOT DELIVERING` and refuses to advance its feed cursor. The
event is replayed after reconnection; it is never silently discarded.

## Local test without AboveVTT

Run a detached local server and the shared-core subscriber in separate shells:

```text
node table-server.mjs TEST --no-mirror --no-tunnel --port 8792
node extension/dev-harness.mjs TEST 8792
```

POST fake `fh-event/1` inputs to `/feed/TEST`. The harness prints exactly what
the extension will hand to AboveVTT. Repeated event ids print once; higher
revisions print an explicit `UPDATE ... supersedes ...` line.

## Compatibility contract

- Manifest V3, Chrome/Edge 116+.
- AboveVTT 1.59 source pin: `8bcadd82fd88eef31b40ba60b630aae5de5ceb7e`.
- Required AboveVTT internals: `window.MB.inject_chat`, `window.DM === true`,
  and a game connection: `window.diceRoller.ddbDispatch` (AboveVTT 1.62, checked
  2026-12-12) or, on older builds, an open `window.MB.ws`.
- Event contract: `fh-event/1`; machines read `intent`, while `display` remains
  a presentation fallback only.

## Destiny tracker (players' Destiny Tracker on the FH site)

Players open the tracker (`noirchicot.github.io/fh-phb/destiny/`), press
**Join table**, and enter the campaign code and their pseudo. While
`table-server.mjs` runs:

- the tracker finds the table with **one read** of the Worker's `/table/:code`
  (never a `list()`, never a write), then talks only to this Mac through the
  tunnel;
- when a player connects, their **mini Destiny sheet** is printed in the
  AboveVTT log (once per 10 minutes, not on every reload), then **one line per
  action** (Destiny die rolled, Points spent, Chaos, Awakening, Vibration cast…);
- **Send to game log** on a Vibration or an Arcana power in the tracker prints
  it as a spell-style card (casting time, range, duration, text). Casting a
  Vibration prints its card by itself. Only real rolls (the `2d10` of the
  damage) stay clickable roll buttons in AboveVTT: every other number is
  wrapped in AboveVTT's own `ignore-abovevtt-formating` class, which its dice
  scanner skips (AboveVTT 1.61 and later);
- a card may carry **pictures** (`pics`, six at most): file names only, read from
  the site's `characters/img/` folder and printed side by side as one image. The
  character sheet uses it for the Moonkeeper's sky (five strips, one per moon);
- actions done while the table was closed are queued on the player's device and
  sent at the next connection, marked "earlier, HH:MM";
- the copy of every character is saved in `~/fh-archive/<CODE>/destiny/`
  (`<pseudo>.json`, plus `actions-YYYY-MM.jsonl`). A different character sent
  under the same pseudo never overwrites it silently: the old file is kept as
  `<pseudo>.<date>.bak.json`.

**Activity spy:** open `http://127.0.0.1:8791/spy` on the Mac. One card per
player (Points, Score, dice, Vibrations, Exhaustion, online dot), the stream
of actions, and per player **Send refresh** (offers the player the copy saved
here; they confirm on their device at the tracker's next contact, within a
minute while it is open), **Sheet to log**, and **Remove** (click twice): the
player leaves the list and their files move to `destiny/removed/` — nothing is
deleted, and a player whose tracker is still joined comes back at their next
action. The spy and its buttons answer
only to this Mac's own browser, never through the tunnel.

Destiny events are published with mirroring **off**: they cost zero Cloudflare
KV writes. After pulling this version, reload the unpacked extension in
`chrome://extensions`.
