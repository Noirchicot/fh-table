const MAX_SEEN_IDS = 800;
const MAX_ROLLS = 400;
export const KEEPALIVE_MS = 20_000;

// Chrome terminates an otherwise-idle Manifest V3 service worker after roughly
// 30 seconds. A WebSocket connection alone is not enough: an application-level
// message has to cross it inside that window. The table server deliberately
// ignores client text frames, so this heartbeat has no feed semantics.
export const startWebSocketKeepAlive = (
  getSocket,
  { setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {},
) => {
  const timer = setIntervalFn(() => {
    const current = getSocket();
    if (current?.readyState === 1) current.send("keepalive");
  }, KEEPALIVE_MS);
  return () => clearIntervalFn(timer);
};

const text = (value, fallback = "") => {
  const out = typeof value === "string" ? value.trim() : value == null ? "" : String(value);
  return out.slice(0, 500) || fallback;
};

const number = (value) => {
  const out = Number(value);
  return Number.isFinite(out) ? out : null;
};

export const emptyLedger = () => ({ seenIds: [], rolls: {} });

export const normalizeLedger = (value) => {
  const seenIds = Array.isArray(value?.seenIds)
    ? value.seenIds.map((id) => text(id)).filter(Boolean).slice(-MAX_SEEN_IDS)
    : [];
  const rolls = {};
  if (value?.rolls && typeof value.rolls === "object" && !Array.isArray(value.rolls)) {
    for (const [key, row] of Object.entries(value.rolls).slice(-MAX_ROLLS)) {
      if (!key || !row || typeof row !== "object") continue;
      rolls[text(key)] = {
        rev: Math.max(0, Math.round(number(row.rev) ?? 0)),
        total: number(row.total),
        title: text(row.title, "Roll"),
        eventId: text(row.eventId),
      };
    }
  }
  return { seenIds, rolls };
};

export const escapeHtml = (value) =>
  text(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const outcomeLabel = (value) =>
  ({
    success: "SUCCESS",
    failure: "FAILURE",
    "critical-success": "CRITICAL SUCCESS",
    "critical-failure": "CRITICAL FAILURE",
  })[value] || "";

const displaySummary = (event) => {
  const display = event.display && typeof event.display === "object" ? event.display : {};
  const actor = text(event.actor?.character || event.actor?.pseudo, "Unknown actor");
  const title = text(display.title, event.type === "note" ? "Note" : "Roll");
  const total = number(display.total);
  const parts = Array.isArray(display.parts)
    ? display.parts
        .slice(0, 12)
        .map((part) => `${text(part?.k)} ${text(part?.v)}`.trim())
        .filter(Boolean)
    : [];
  const badges = Array.isArray(display.badges) ? display.badges.slice(0, 8).map((badge) => text(badge)).filter(Boolean) : [];
  return {
    actor,
    title,
    total,
    line: [
      `${actor} — ${title}${total == null ? "" : `: ${total}`}`,
      parts.join(" · "),
      badges.join(" · "),
    ]
      .filter(Boolean)
      .join(" · "),
  };
};

const checkSummary = (event) => {
  const intent = event.intent;
  const actor = text(event.actor?.character || event.actor?.pseudo, "Unknown actor");
  const check = text(intent.check, text(event.display?.title, "Check"));
  const ability = text(intent.ability);
  const total = number(intent.total) ?? number(event.display?.total);
  const natural = number(intent.natural);
  const dc = number(intent.dc);
  const verdict = outcomeLabel(intent.outcome);
  return {
    actor,
    title: check,
    total,
    line: [
      `${actor} — ${check}${ability ? ` (${ability})` : ""}${total == null ? "" : `: ${total}`}`,
      natural == null ? "" : `d20 ${natural}`,
      dc == null ? "" : `DC ${dc}`,
      verdict,
    ]
      .filter(Boolean)
      .join(" · "),
  };
};

export const summarizeEvent = (event) => {
  if (event?.intent?.kind === "check") return checkSummary(event);
  const summary = displaySummary(event || {});
  if (event?.intent?.kind) summary.line += ` · [${text(event.intent.kind)} intent: printed only]`;
  return summary;
};

export const chatHtml = (message) => `<span><b>FH</b> · ${escapeHtml(message)}</span>`;

// The fields `window.MB.inject_chat` itself reads (verified against AboveVTT's
// own MessageBroker.js, not guessed): `whisper`, `player`, `img`, `rollType`,
// `rollTitle` and `result`. All five are populated from the semantic `intent`
// layer and the actor's own portrait — never from `display`, which is a view
// model of unparseable strings (see summarizeEvent above).
//
// `whisper: ""` is sent explicitly rather than left absent: AboveVTT's own
// gate is `injected_data.whisper == window.PLAYER_NAME`, so an empty string
// reliably reads as "not a whisper to anyone in particular" — i.e. everyone —
// without depending on AboveVTT defaulting a missing key the same way.
// `sendTo: false` is likewise sent explicitly rather than omitted.
//
// `rollType`/`rollTitle`/`result` are only ever set for `intent.kind ===
// "check"` — the one shape FHPC actually produces today (plan §11.3). A
// "damage" or "spell" intent's shape is frozen but unverified against live
// AboveVTT rendering, so per the "omit rather than invent" rule this leaves
// them off entirely; summarizeEvent's printed line still carries the numbers.
const CHECK_ROLL_TYPE = "skill";

export const injectionFields = (event) => {
  const actor = event?.actor || {};
  const player = text(actor.character || actor.pseudo, "Fate's Hand");
  const avatarUrl = typeof actor.avatarUrl === "string" ? actor.avatarUrl : "";
  const img = /^https:\/\//i.test(avatarUrl) ? avatarUrl : "";
  const fields = { whisper: "", sendTo: false, player, img };
  const intent = event?.intent;
  if (!intent || intent.kind !== "check") return fields;
  // rollTitle "initiative" is a ROUTE, not a label: AboveVTT's
  // handle_injected_data sends such a roll into its initiative tracker (vault
  // note, Azmoria 2026-08-03). FHPC's sheet has a quick-roll literally named
  // "Initiative", so without this guard an ordinary initiative check would be
  // silently routed into a tracker integration nobody has verified live.
  // Deliberate routing can lift this guard later — behind a live check, not an
  // accident of naming.
  let rollTitle = text(intent.check, "Check");
  if (rollTitle.trim().toLowerCase() === "initiative") rollTitle = "Initiative roll";
  return {
    ...fields,
    rollType: CHECK_ROLL_TYPE,
    rollTitle,
    result: number(intent.total),
  };
};

// ---------- Destiny tracker (fh-table destiny.mjs, display.schema fh-destiny/1) ----------
// Two shapes: "sheet" (a player connected: their mini Destiny sheet) and
// "action" (one journal line from the tracker). Both are resolved text the
// tracker already computed; nothing here rolls or recomputes a rule.
const SIDES = [4, 6, 8, 10, 12];

const clock = (t) => {
  const d = new Date(Number(t));
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
};

export const isDestinyEvent = (event) => event?.display?.schema === "fh-destiny/1";

export const destinyLines = (event) => {
  const display = event.display || {};
  const actor = text(event.actor?.character || event.actor?.pseudo, "Unknown actor");
  if (display.kind === "sheet" && display.sheet && typeof display.sheet === "object") {
    const s = display.sheet;
    const score = number(s.score) ?? 0;
    const points = number(s.points) ?? 0;
    const open = number(s.open) ?? 0;
    const held = Array.isArray(s.dice) ? s.dice : [];
    const dice = SIDES.map((sd, i) => (i < open || held[i] ? `d${sd}${held[i] ? "●" : "○"}` : null)).filter(Boolean).join(" ");
    const vibs = Array.isArray(s.vibs) ? s.vibs.slice(0, 8).map((v) => `${text(v?.name)} (VP ${number(v?.vp) ?? 0})`).filter(Boolean) : [];
    const head = `✦ ${actor} — Destiny · ${text(s.arcanaName, "Arcana")} · Level ${number(s.level) ?? 1} ${text(s.species)}`.trim();
    const rows = [
      `Score ${score} · Points ${points}${points > score ? " (temporary)" : ""} · Potency ${number(s.potency) ?? 0}`,
      `Dice ${dice || "none"}`,
      `Vibrations ${number(s.poolUsed) ?? 0}/${number(s.pool) ?? 0}${vibs.length ? `: ${vibs.join(", ")}` : ""}`,
    ];
    if (number(s.exhaustion)) rows.push(`Exhaustion ${number(s.exhaustion)}`);
    return { head, rows };
  }
  const a = display.action || {};
  const m = text(a.m, text(display.parts?.[0]?.v, "Destiny action"));
  const late = display.late ? ` (earlier, ${clock(a.t)})` : "";
  const pts = number(a.points);
  return { head: `${actor} — Destiny${late}`, rows: [`${m}${pts == null ? "" : ` · Points ${pts}`}`] };
};

// AboveVTT turns any dice notation it finds in a game-log line into a roll
// button ("d6", "+2", "1d10"…) — its scanner (CoreFunctions.js
// should_roll_scan_text, AboveVTT 1.61 and later) skips text inside an element
// with this class. So every Destiny line is shielded, and only a card's real
// rolls, written [[2d10]] by the tracker, are left bare to become buttons.
export const AVTT_IGNORE = "ignore-abovevtt-formating";
const escRaw = (t) => String(t).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const shield = (t) => (t ? `<span class="${AVTT_IGNORE}">${escRaw(t)}</span>` : ""); // keeps the spaces around a roll

// AboveVTT also turns an area written its way — "20-foot-radius Sphere",
// "15-foot Cone", "20-foot Cube", "60-foot-long, 5-foot-wide Line",
// "10-foot-radius, 40-foot-high Cylinder" — into a button that places the
// AoE template on the map (CoreFunctions.js add_aoe_to_statblock), coloured
// by the damage type named later in the same paragraph. Cards write areas
// loosely ("20 ft. cube", "15-ft cone"), so each one is rewritten into that
// grammar and left bare; everything around it stays shielded. AboveVTT has
// no Emanation template, so an emanation (or an aura) becomes a Sphere of that radius,
// which it centres on the selected token. A bare radius ("sheds Dim Light in
// a 10-foot radius") is not an area and stays text. The Range/Area field
// stays plain: the button sits in the text.
const FT = String.raw`(\d{1,3})[\s-]?(?:foot|feet|ft\.?)`;
const cap = (w) => w[0].toUpperCase() + w.slice(1).toLowerCase();
const AREA_RULES = [
  [new RegExp(String.raw`\b${FT}[\s-]long,?\s+${FT}[\s-]wide\s+line\b`, "i"), (m) => `${m[1]}-foot-long, ${m[2]}-foot-wide Line`],
  [new RegExp(String.raw`\b${FT}[\s-]radius,?\s+${FT}[\s-]high\s+cylinder\b`, "i"), (m) => `${m[1]}-foot-radius, ${m[2]}-foot-high Cylinder`],
  [new RegExp(String.raw`\b${FT}[\s-]radius\s+(sphere|cylinder)\b`, "i"), (m) => `${m[1]}-foot-radius ${cap(m[2])}`],
  [new RegExp(String.raw`\b${FT}\s*-?\s*(cube|cone|line|sphere)\b`, "i"), (m) => `${m[1]}-foot ${cap(m[2])}`],
  [new RegExp(String.raw`\b${FT}\s*-?\s*(?:emanation|aura)\b`, "i"), (m) => `${m[1]}-foot-radius Sphere`],
];
const areaRuns = (t, rules = AREA_RULES) => {
  let rest = String(t ?? "");
  let out = "";
  for (;;) {
    let best = null;
    for (const [re, fmt] of rules) {
      const m = re.exec(rest);
      if (m && (!best || m.index < best.m.index)) best = { m, fmt };
    }
    if (!best) return out + shield(rest);
    out += shield(rest.slice(0, best.m.index)) + escapeHtml(best.fmt(best.m));
    rest = rest.slice(best.m.index + best.m[0].length);
  }
};

export const rollRuns = (t) =>
  String(t ?? "")
    .split(/\[\[([^\]]{1,40})\]\]/)
    .map((part, i) => (i % 2 ? (/^\d*d\d+(\s*[+-]\s*\d+)?$/.test(part.trim()) ? escapeHtml(part.trim()) : shield(part)) : areaRuns(part)))
    .join("");

export const destinyHtml = ({ head, rows }) =>
  `<span class="${AVTT_IGNORE}"><b>${escapeHtml(head)}</b>${rows.map((r) => `<br>${escapeHtml(r)}`).join("")}</span>`;

// A spell-style card (Vibration, Arcana power), styled inline: AboveVTT's
// sanitizer keeps class and style and allows div/table/p/b/em/span.
const DAMAGE_TYPES = ["Acid", "Bludgeoning", "Cold", "Fire", "Force", "Lightning", "Necrotic", "Piercing", "Poison", "Psychic", "Radiant", "Slashing", "Thunder"];
// A card's pictures sit side by side and make one image (the Moonkeeper's five
// moons are five strips of one sky). Only names from the site's own folder.
export const PICS = "https://noirchicot.github.io/fh-phb/characters/img/";
const pictures = (list) => {
  const l = (Array.isArray(list) ? list : []).filter((p) => /^[a-z0-9-]{1,55}\.(webp|jpg|png)$/.test(p)).slice(0, 6);
  return l.length
    ? `<div class="${AVTT_IGNORE}" style="display:flex;max-width:420px;border-radius:6px;overflow:hidden;background:#161c3d;margin:2px 0 6px">` +
      l.map((p) => `<img src="${PICS}${p}" alt="" style="display:block;width:${100 / l.length}%;height:auto;margin:0;border:0;border-radius:0">`).join("") +
      `</div>`
    : "";
};
// "Roll in VTT": the card holds a roll that is still to be made. AboveVTT turns
// a slash command inside this class into its own roll button, for the DM and for
// every player, and the tag in the title (rolls.mjs) lets roll-watch.mjs know the
// result again. The kind after the colon is what gives a damage roll its type.
// The shield around it matters: without it AboveVTT makes a rules link of the
// words it knows ("Stealth"), inside the command, and the title and tag are lost.
const SLASH = "abovevtt-slash-command-journal";
export const linkedRoll = (roll) => {
  const expr = text(roll?.expr);
  const title = text(roll?.title);
  const type = text(roll?.type, "roll");
  if (!/^\d{1,2}d[\dkhlmin+-]*[\dkhlmin]$/.test(expr) || !/^[\x20-\x7e]+ #[A-Z2-9]{3}$/.test(title) || /[/:()<>"]/.test(title) || !/^[a-z ]+$/.test(type)) return "";
  return (
    `<p style="margin:4px 0 2px"><span class="${AVTT_IGNORE}"><span class="${SLASH}">/r ${expr} ${escapeHtml(title)}:${cap(type)}</span></span></p>` +
    `<p class="${AVTT_IGNORE}" style="margin:0 0 4px;color:#6b6255;font-size:11px">Click to roll. The first result goes back to the sheet.</p>`
  );
};
// D&D Beyond's message reader stops on some characters beyond ASCII, and then a
// player's log misses the line: a linked roll is sent with none.
const asciiHtml = (html) => html.replace(/[^\x00-\x7e]/gu, (ch) => `&#${ch.codePointAt(0)};`);

export const destinyCardHtml = (card) => {
  const c = card || {};
  const linked = c.roll ? linkedRoll(c.roll) : "";
  const acc = c.kind === "power" ? "#8a6a2a" : "#5b3fa3";
  const head =
    `<div class="${AVTT_IGNORE}" style="border-bottom:1px solid ${acc}55;padding-bottom:3px;margin-bottom:4px">` +
    `<b style="color:${acc};font-size:15px">${escapeHtml(text(c.title))}</b>` +
    (c.sub || c.arcana ? `<br><em style="color:#6b6255;font-size:12px">${escapeHtml([c.sub, c.arcana].filter(Boolean).join(" · "))}</em>` : "") +
    `</div>`;
  const fields = Array.isArray(c.fields) ? c.fields : [];
  const pairs = [];
  for (let i = 0; i < fields.length; i += 2) pairs.push(fields.slice(i, i + 2));
  // Fields are headings: plain, shielded. An area's template button lives in
  // the spell text, where the card names the area.
  const value = (f) => `<b>${shield(text(f[1]))}</b>`;
  const dmg = fields.find((f) => /damage/i.test(text(f[0])))?.[1];
  const dmgType = DAMAGE_TYPES.find((d) => new RegExp(`\\b${d}\\b`, "i").test(text(dmg)));
  const grid = pairs.length
    ? `<table style="border-collapse:collapse;font-size:12px;margin:2px 0 4px;width:100%">` +
      pairs
        .map(
          (row) =>
            `<tr>${row
              .map(
                (f) =>
                  `<td style="padding:1px 6px 1px 0;vertical-align:top"><span class="${AVTT_IGNORE}" style="color:#8a7d66;font-size:10px">${escapeHtml(text(f[0]).toUpperCase())}</span><br>${value(f)}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("") +
      `</table>`
    : "";
  // the text of a linked roll only repeats its dice, for a table older than it
  const body = linked || String(c.text || "")
    .split(/\n\n+/)
    .filter((p) => p.trim())
    .map((p) => {
      const runs = rollRuns(p);
      // AboveVTT colours a template by the "<type> damage" that follows it in
      // the paragraph; a card that only says "fire and radiant" gets the
      // type from its Damage/Effect field, as hidden text after the area.
      const area = runs.split(/<span[^>]*>.*?<\/span>/).some((bare) => /-foot/.test(bare));
      const hint = area && dmgType && !/\b[a-z]+\s+damage\b/i.test(p)
        ? `<span class="${AVTT_IGNORE}" style="display:none"> ${dmgType} damage</span>`
        : "";
      return `<p style="margin:0 0 4px">${runs}${hint}</p>`;
    })
    .join("");
  const table = Array.isArray(c.table) && c.table.length
    ? `<table style="border-collapse:collapse;font-size:12px;margin:0 0 4px">` +
      c.table.map((r) => `<tr><td style="padding:0 10px 0 0">${shield(text(r[0]))}</td><td>${rollRuns(`[[${text(r[1])}]]`)}</td></tr>`).join("") +
      `</table>`
    : "";
  const note = c.note ? `<p style="margin:0 0 4px;font-style:italic">${rollRuns(c.note)}</p>` : "";
  const foot = c.foot
    ? `<div class="${AVTT_IGNORE}" style="color:#6b6255;font-size:11px;border-top:1px solid ${acc}33;padding-top:3px">${escapeHtml(c.foot)}</div>`
    : "";
  const html = `<div style="border-left:3px solid ${acc};padding-left:7px">${head}${pictures(c.pics)}${grid}${body}${table}${note}${foot}</div>`;
  return linked ? asciiHtml(html) : html;
};

const appendSeen = (ledger, id) => {
  const ids = ledger.seenIds.filter((known) => known !== id);
  ids.push(id);
  return ids.slice(-MAX_SEEN_IDS);
};

const trimRolls = (rolls) => Object.fromEntries(Object.entries(rolls).slice(-MAX_ROLLS));

export const planEvent = (rawLedger, event) => {
  const ledger = normalizeLedger(rawLedger);
  const id = text(event?.id);
  if (!id || event?.schema !== "fh-event/1" || !event?.actor?.pseudo) {
    return { action: "reject", reason: "Malformed fh-event/1", nextLedger: ledger };
  }
  if (ledger.seenIds.includes(id)) return { action: "ignore", reason: "duplicate-id", nextLedger: ledger };

  const key = text(event.rollId || id);
  const rev = Math.max(0, Math.round(number(event.rev) ?? 0));
  const previous = ledger.rolls[key] || null;
  const seenIds = appendSeen(ledger, id);
  if (previous && rev <= previous.rev) {
    return { action: "ignore", reason: "stale-revision", nextLedger: { ...ledger, seenIds } };
  }

  if (isDestinyEvent(event) && event.display?.kind === "card" && event.display.card) {
    const card = event.display.card;
    return {
      action: "deliver",
      revised: false,
      message: [text(card.title), text(card.sub), card.roll ? `to roll: ${text(card.roll.expr)} #${text(card.roll.tag)}` : ""].filter(Boolean).join(" · "),
      html: destinyCardHtml(card),
      linked: !!card.roll,
      inject: injectionFields(event),
      nextLedger: { seenIds, rolls: ledger.rolls },
    };
  }

  if (isDestinyEvent(event)) {
    const lines = destinyLines(event);
    return {
      action: "deliver",
      revised: false,
      message: [lines.head, ...lines.rows].join(" · "),
      html: destinyHtml(lines),
      inject: injectionFields(event),
      nextLedger: { seenIds, rolls: ledger.rolls },
    };
  }

  const summary = summarizeEvent(event);
  const revised = !!previous;
  const message = revised
    ? `UPDATE r${rev} · ${summary.line}${previous.total == null ? "" : ` · supersedes ${previous.total}`}`
    : summary.line;
  const nextLedger = {
    seenIds,
    rolls: trimRolls({
      ...ledger.rolls,
      [key]: { rev, total: summary.total, title: summary.title, eventId: id },
    }),
  };
  return { action: "deliver", revised, message, html: chatHtml(message), inject: injectionFields(event), nextLedger };
};

export const cleanCampaignCode = (value) => {
  const code = text(value).toUpperCase();
  return /^[A-Z0-9_-]{1,24}$/.test(code) ? code : "";
};

export const chooseAboveVttTab = (probes) => {
  const ready = (Array.isArray(probes) ? probes : []).filter((probe) => probe?.ready && probe?.connected && probe?.dm);
  if (!ready.length) {
    // Say WHICH check failed on the best candidate, so a refusal can be fixed
    // from the popup alone (AboveVTT changes its internals between versions).
    const list = Array.isArray(probes) ? probes : [];
    if (!list.length) return { ok: false, error: "No D&D Beyond campaign tab is open." };
    const best = list.find((p) => p?.ready && p?.dm) || list.find((p) => p?.ready) || list[0];
    const why = !best?.ready
      ? `AboveVTT is not loaded in this tab (${best?.detail || "window.MB.inject_chat missing"})`
      : !best?.dm
        ? "this AboveVTT tab is not the DM view"
        : `AboveVTT's game connection was not found (${best?.detail || "no detail"})`;
    return { ok: false, error: `No connected AboveVTT DM tab: ${why}.` };
  }
  if (ready.length === 1) return { ok: true, tabId: ready[0].tabId };
  const active = ready.filter((probe) => probe.active);
  if (active.length === 1) return { ok: true, tabId: active[0].tabId };
  return { ok: false, error: "Several connected AboveVTT DM tabs are open; keep only the table tab active." };
};
