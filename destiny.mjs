// Fate's Hand — table server, Destiny tracker link (pure logic, no I/O).
//
// The Destiny tracker (fh-phb docs/destiny/) is a local-first PWA on each
// player's device. While the DM's table server runs, a tracker joined to the
// campaign (code + pseudo) sends it:
//   - its character record (so the DM's Mac keeps a copy and can send it back:
//     "Send refresh"), and
//   - the journal lines of every action since its last contact (batched, with
//     their original timestamps, so a tracker that was offline catches up).
// The server saves both to disk, shows them on the DM's activity spy page, and
// publishes each action as an fh-event/1 "note" into the LIVE feed, where the
// AboveVTT bridge prints it into the game log.
//
// None of this touches the cloud Worker: Destiny events are published with
// mirroring OFF, so they cost zero KV writes (the 1,000/day free quota).
// The only cloud call the tracker makes is ONE read of /table/:code to find
// the tunnel URL.

import { cleanText, clampInt } from "./lib.mjs";
import { cleanRoll } from "./rolls.mjs";

export const DESTINY_SCHEMA = "fh-destiny/1";
export const DESTINY_KINDS = new Set(["hello", "sync", "ping", "refresh-applied", "refresh-declined", "share"]);
export const MAX_DESTINY_BODY_BYTES = 96_000;
export const MAX_ACTIONS_PER_POST = 100;
export const ONLINE_MS = 3 * 60 * 1000; // a tracker pings every 60 s while open
export const SHEET_REPOST_MS = 10 * 60 * 1000; // a reconnect within 10 min re-posts no sheet

const SIDES = [4, 6, 8, 10, 12];
const TAROT_THUMB = "https://noirchicot.github.io/fh-phb/assets/img/tarot/major/thumbs/";
const ARCANA_RE = /^(0|[IVXL]{1,6})$/;

const int = (v, min, max, fallback = null) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};
const str = (v, max = 120) => cleanText(typeof v === "string" ? v : v == null ? "" : String(v), max);

// The mini sheet: everything the DM needs at a glance, bounded and typed. It
// is computed by the tracker (which owns the rules) and only validated here.
export const cleanSheet = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const name = str(raw.name, 40);
  if (!name) return null;
  const arcana = ARCANA_RE.test(String(raw.arcana || "")) ? String(raw.arcana) : "0";
  const dice = Array.isArray(raw.dice) ? raw.dice.slice(0, 5).map(Boolean) : [];
  while (dice.length < 5) dice.push(false);
  const vibs = Array.isArray(raw.vibs)
    ? raw.vibs.slice(0, 20).map((v) => ({ name: str(v?.name, 60), vp: int(v?.vp, 0, 10, 0) })).filter((v) => v.name)
    : [];
  return {
    name,
    level: int(raw.level, 1, 20, 1),
    species: str(raw.species, 30),
    arcana,
    arcanaName: str(raw.arcanaName, 40),
    score: int(raw.score, 0, 99, 0),
    potency: int(raw.potency, 0, 9, 0),
    points: int(raw.points, 0, 99, 0),
    dice,
    open: int(raw.open, 0, 5, 0),
    vibs,
    poolUsed: int(raw.poolUsed, 0, 99, 0),
    pool: int(raw.pool, 0, 99, 0),
    exhaustion: int(raw.exhaustion, 0, 6, 0),
    vibDc: int(raw.vibDc, 0, 40, null),
  };
};

// The full character record is opaque to the server (the tracker owns its
// shape); it is only size-bounded, kept, and handed back on "Send refresh".
export const cleanChar = (raw, maxBytes = 80_000) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  try {
    const text = JSON.stringify(raw);
    if (text.length > maxBytes) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export const cleanActions = (raw, now = Date.now()) => {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const a of raw.slice(-MAX_ACTIONS_PER_POST)) {
    const id = str(a?.id, 80);
    const m = str(a?.m, 300);
    if (!id || !m) continue;
    // A queued action keeps its own time; a clock far in the future is clamped.
    const t = int(a?.t, 0, now + 60_000, now);
    out.push({ id, t, m, k: str(a?.k, 12), points: int(a?.points, 0, 99, null) });
  }
  return out;
};

// A spell-style card the player chose to "Send to game log": a Vibration, an
// Arcana power or a roll. Plain strings only, bounded; in `text`, [[2d10]]
// marks a real roll (the bridge leaves it rollable, every other number is
// shielded from AboveVTT's dice scanner).
// A card may carry pictures: plain file names only, looked up by the bridge in
// the site's own image folder. A path, an address or data never gets through.
const PIC_RE = /^[a-z0-9]+(-[a-z0-9]+)*\.(webp|jpg|png)$/;
const CARD_KINDS = new Set(["vibration", "power", "roll"]);
export const cleanCard = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const title = str(raw.title, 80);
  if (!title) return null;
  const rows = (v, n, a, b) =>
    Array.isArray(v)
      ? v.slice(0, n).filter(Array.isArray).map((r) => [str(r[0], a), str(r[1], b)]).filter((r) => r[0] || r[1])
      : [];
  const roll = cleanRoll(raw.roll); // "Roll in VTT": the table adds its tag, see rolls.mjs
  const long = (v, max) => (typeof v === "string" ? v.replace(/\r/g, "").slice(0, max).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "") : "");
  return {
    kind: CARD_KINDS.has(raw.kind) ? raw.kind : "vibration",
    title,
    sub: str(raw.sub, 140),
    arcana: str(raw.arcana, 40),
    n: ARCANA_RE.test(String(raw.n || "")) ? String(raw.n) : "0",
    by: str(raw.by, 40),
    fields: rows(raw.fields, 8, 30, 160),
    text: long(raw.text, 6000),
    table: rows(raw.table, 12, 40, 20),
    note: long(raw.note, 400),
    foot: long(raw.foot, 400),
    pics: Array.isArray(raw.pics) ? raw.pics.filter((p) => typeof p === "string" && p.length <= 55 && PIC_RE.test(p)).slice(0, 6) : [],
    ...(roll ? { roll } : {}),
  };
};

export const cleanDestinyPost = (body, now = Date.now()) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const kind = DESTINY_KINDS.has(body.kind) ? body.kind : null;
  if (!kind) return null;
  const card = kind === "share" ? cleanCard(body.card) : null;
  if (kind === "share" && !card) return null;
  return {
    card,
    kind,
    client: str(body.client, 60),
    sheet: cleanSheet(body.sheet),
    char: cleanChar(body.char),
    actions: cleanActions(body.actions, now),
    refreshId: str(body.refreshId, 80),
  };
};

const diceText = (sheet) =>
  SIDES.map((sd, i) => (i < sheet.open || sheet.dice[i] ? `d${sd}${sheet.dice[i] ? "●" : "○"}` : null))
    .filter(Boolean)
    .join(" ");

export const sheetLine = (sheet) =>
  [
    `Score ${sheet.score}`,
    `Points ${sheet.points}${sheet.points > sheet.score ? " (temp)" : ""}`,
    diceText(sheet) || "no dice",
    `Vib ${sheet.poolUsed}/${sheet.pool}`,
    sheet.exhaustion ? `Exhaustion ${sheet.exhaustion}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

export const cardThumb = (arcana) => `${TAROT_THUMB}${encodeURIComponent(ARCANA_RE.test(arcana) ? arcana : "0")}.jpg`;

// fh-event/1 "note" for the feed. `display.schema` lets the AboveVTT bridge
// pick its Destiny rendering; `title`/`parts` keep any generic reader (the v1
// dock, the dev harness) readable without knowing this schema.
export const destinyEvent = ({ code, pseudo, sheet, kind, action, card, now = Date.now(), id }) => {
  const name = sheet?.name || pseudo;
  const base = {
    schema: "fh-event/1",
    ts: new Date(now).toISOString(),
    campaign: code,
    actor: { pseudo, character: name, ddbCharacterId: null, avatarUrl: cardThumb(sheet?.arcana) },
    type: "note",
    rollId: null,
    rev: 0,
    intent: null,
  };
  if (kind === "card") {
    return {
      ...base,
      actor: { ...base.actor, avatarUrl: cardThumb(card?.n || sheet?.arcana) },
      id: id || `destiny-card-${pseudo}-${now}`,
      display: {
        schema: DESTINY_SCHEMA,
        kind: "card",
        title: card.title,
        total: null,
        parts: [{ k: "", v: [card.title, card.sub].filter(Boolean).join(" — ") }],
        card,
      },
    };
  }
  if (kind === "sheet") {
    return {
      ...base,
      id: id || `destiny-sheet-${pseudo}-${now}`,
      display: {
        schema: DESTINY_SCHEMA,
        kind: "sheet",
        title: "Destiny",
        total: sheet.points,
        parts: [{ k: "", v: sheetLine(sheet) }],
        sheet,
      },
    };
  }
  return {
    ...base,
    id: `destiny-${pseudo}-${action.id}`,
    display: {
      schema: DESTINY_SCHEMA,
      kind: "action",
      title: "Destiny",
      total: null,
      parts: [{ k: "", v: action.m }],
      action: { m: action.m, k: action.k, t: action.t, points: action.points },
      late: now - action.t > 5 * 60 * 1000,
    },
  };
};

// Spy view of one player record (what /destiny/:code returns per player).
export const publicPlayer = (record, now = Date.now(), pending = null) => ({
  pseudo: record.pseudo,
  sheet: record.sheet || null,
  updatedAt: record.updatedAt || null,
  lastSeen: record.lastSeen || null,
  online: !!record.lastSeen && now - Date.parse(record.lastSeen) < ONLINE_MS,
  hasChar: !!record.char,
  pendingRefresh: pending ? { id: pending.id, at: pending.at } : null,
  lastRefresh: record.lastRefresh || null,
});

// Small dedupe set with a bound, for action ids already accepted.
export const makeSeenSet = (max = 5_000) => {
  const set = new Set();
  return {
    has: (id) => set.has(id),
    add: (id) => {
      set.add(id);
      if (set.size > max) set.delete(set.values().next().value);
    },
  };
};

export const clampLimit = (v) => (v == null || v === "" ? 200 : clampInt(v, 1, 500, 200));
