// Fate's Hand — table server, "Roll in VTT" (pure logic, no I/O).
//
// A player picks "Roll in VTT" on the character sheet. The sheet posts a card
// that carries the roll (expression and kind); the table gives it a tag of
// three characters, which the bridge writes into the title of a clickable roll
// in the AboveVTT game log. Somebody clicks it THERE, with AboveVTT's own dice.
// The bridge recognises the tag in the result and reports the dice to this
// server, and the sheet, which is waiting, reads them and applies the rule.
//
// Two promises made here:
//   - only the FIRST result of a tag counts, so a second click on the same
//     button never gives a second Destiny Point;
//   - a result is accepted only for a tag this server gave out.

import crypto from "node:crypto";
import { cleanText } from "./lib.mjs";

export const ROLL_TTL_MS = 6 * 60 * 60 * 1000; // a button left in the log stays good for one session
export const MAX_ROLLS_KEPT = 400;
export const MAX_WAIT_MS = 25_000; // a complete answer, held: unlike SSE it crosses the Quick Tunnel
const MAX_WAITERS = 60;

// No 0/O, 1/I/L: the tag is also read by people, in the log and on the sheet.
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const TAG_RE = /#([A-HJKMNP-Z2-9]{3})(?![A-Za-z0-9])/i;

// The grammar the sheet needs, which AboveVTT's own dice reader accepts:
// 1d20+7 · 2d20kh1+7 · 2d20kl1-2 · 4d6min3+5 · 2d8+1d6-1d4+3
const TERM = String.raw`(?:(?:\d{1,2})d(?:100|20|12|10|8|6|4)(?:k[hl]1|min\d)?|\d{1,3})`;
const EXPR_RE = new RegExp(`^${TERM}(?:[+-]${TERM}){0,11}$`);
const DAMAGE = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
const TYPES = new Set(["check", "save", "to hit", "damage", "heal", "roll", ...DAMAGE.map((d) => `${d} damage`)]);

export const cleanRoll = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const expr = typeof raw.expr === "string" ? raw.expr.replace(/\s+/g, "").toLowerCase() : "";
  if (!/^\d{1,2}d/.test(expr) || !EXPR_RE.test(expr)) return null;
  const type = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  return { expr, type: TYPES.has(type) ? type : "roll" };
};

const ascii = (t) =>
  String(t ?? "")
    .replace(/[’‘ʼ´`]/g, "'")
    .replace(/[–—−]/g, "-")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "");

// The title AboveVTT shows above the result, and the only thread between the
// button and its result. AboveVTT reads "/r <expression> <title>:<kind>", so a
// title holds no slash, colon, bracket or angle, and must not start with
// anything it could take for the end of the expression (a digit, a sign, "x",
// "d6"…). ASCII only: D&D Beyond's message reader chokes on some characters.
export const rollTitle = (label, by, tag) => {
  const word = (t, max) => cleanText(ascii(t).replace(/[\s/:()[\]{}<>&"#*!,]+/g, " "), max);
  let title = [word(label, 48) || "Roll", word(by, 30)].filter(Boolean).join(" - ");
  if (!/^[a-wyz]/i.test(title) || /^(d\d|k[hl]\d|min\d|ro\d)/i.test(title)) title = `Roll ${title}`.trim();
  return `${title} #${tag}`;
};

// What the bridge reports. Dice are kept as they fell: faces, value, and
// whether the total dropped them (the other d20 of an Advantage).
export const cleanReport = (raw) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const tag = String(raw.title ?? "").match(TAG_RE)?.[1]?.toUpperCase();
  const total = Number(raw.total);
  if (!tag || !Number.isFinite(total)) return null;
  const dice = (Array.isArray(raw.dice) ? raw.dice : [])
    .slice(0, 60)
    .map((d) => ({ f: Math.round(Number(d?.f)), v: Math.round(Number(d?.v)), ...(d?.out ? { out: true } : {}) }))
    .filter((d) => [4, 6, 8, 10, 12, 20, 100].includes(d.f) && d.v >= 1 && d.v <= d.f);
  return {
    tag,
    result: {
      total: Math.max(-999, Math.min(9999, Math.round(total))),
      dice,
      by: cleanText(raw.by || "", 40),
      expr: cleanText(raw.expr || "", 120),
    },
  };
};

// The one d20 the total kept; null when the roll has none, or several.
export const naturalOf = (result) => {
  const kept = (result?.dice || []).filter((d) => d.f === 20 && !d.out);
  return kept.length === 1 ? kept[0].v : null;
};

export const makeRollDesk = ({ clock = Date.now, random = (n) => crypto.randomInt(n) } = {}) => {
  const rolls = new Map(); // id -> roll, oldest first
  const waiters = new Set();

  const sweep = () => {
    const limit = clock() - ROLL_TTL_MS;
    for (const [id, r] of rolls) {
      if (r.at >= limit && rolls.size <= MAX_ROLLS_KEPT) break;
      rolls.delete(id);
    }
  };
  const byTag = (tag) => [...rolls.values()].reverse().find((r) => r.tag === tag) || null;

  const open = ({ pseudo, label, by, expr, type }) => {
    sweep();
    let tag;
    do tag = Array.from({ length: 3 }, () => LETTERS[random(LETTERS.length)]).join("");
    while (byTag(tag));
    const roll = { id: crypto.randomBytes(9).toString("hex"), tag, pseudo, label: cleanText(label, 80), title: rollTitle(label, by, tag), expr, type, at: clock(), result: null };
    rolls.set(roll.id, roll);
    return roll;
  };

  // → { roll, first } · first is false for a second click: seen, not counted.
  const settle = ({ tag, result }) => {
    sweep();
    const roll = byTag(tag);
    if (!roll) return null;
    if (roll.result) return { roll, first: false };
    roll.result = { ...result, at: clock() };
    for (const w of [...waiters]) if (w.ids.includes(roll.id)) w.done();
    return { roll, first: true };
  };

  const view = (pseudo, ids) =>
    Object.fromEntries(
      ids.map((id) => {
        const r = rolls.get(id);
        if (!r || r.pseudo !== pseudo) return [id, { state: "gone" }];
        return [id, r.result ? { state: "done", result: r.result } : { state: "open" }];
      }),
    );

  // Answers as soon as one of the rolls has something to say, else after `ms`.
  const wait = (pseudo, ids, ms) => {
    sweep();
    const now = view(pseudo, ids);
    if (!ms || waiters.size >= MAX_WAITERS || Object.values(now).some((r) => r.state !== "open")) return { answer: Promise.resolve(now), cancel() {} };
    let w;
    const answer = new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(w);
        resolve(view(pseudo, ids));
      };
      const timer = setTimeout(done, Math.min(ms, MAX_WAIT_MS));
      w = { ids, done };
      waiters.add(w);
    });
    return { answer, cancel: () => w.done() };
  };

  return { open, settle, view, wait, size: () => rolls.size, waiting: () => waiters.size };
};

export const cleanIds = (raw) =>
  [...new Set(String(raw || "").split(","))].filter((id) => /^[0-9a-f]{18}$/.test(id)).slice(0, 12);

// One line for the DM's activity spy.
export const reportLine = (roll, result, first) => {
  const nat = naturalOf(result);
  const what = `${roll.label || "Roll"}: ${result.total}${nat === 20 || nat === 1 ? ` (natural ${nat})` : ""}`;
  return first ? `Rolled in AboveVTT, ${what}` : `Rolled again in AboveVTT, not counted, ${what}`;
};
