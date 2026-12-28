// "Roll in VTT": the tag and its rules (rolls.mjs), the clickable line and the
// reading of its result (extension/), and the table's routes, run for real.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanIds, cleanReport, cleanRoll, makeRollDesk, naturalOf, reportLine, rollTitle, ROLL_TTL_MS, TAG_RE } from "../rolls.mjs";
import { cleanCard } from "../destiny.mjs";
import { destinyCardHtml, emptyLedger, linkedRoll, planEvent } from "../extension/bridge-core.mjs";
import { watchRolls } from "../extension/roll-watch.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const CODE = "TESTRV";
const EXTENSION = `chrome-extension://${"a".repeat(32)}`;

// ---------- the roll and its title ----------
test("only the expressions the sheet writes go through", () => {
  for (const expr of ["1d20+7", "2d20kh1+7", "2d20kl1-2", "4d6min3+5", "2d8+1d6-1d4+3", "1d100", "12d6"]) assert.equal(cleanRoll({ expr, type: "check" }).expr, expr);
  assert.equal(cleanRoll({ expr: " 1D20 + 7 ", type: "Slashing Damage" }).expr, "1d20+7");
  for (const expr of ["", "7", "+1d20", "1d20+", "1d7", "100d6", "1d20!", "1d20ro<3", "2d20kh2", "{1d20,1d8}", "1d20/2", "1d20+7 <b>", "1d20+1+1+1+1+1+1+1+1+1+1+1+1", 5, null]) assert.equal(cleanRoll({ expr, type: "check" }), null, String(expr));
  assert.equal(cleanRoll({ expr: "1d8", type: "Fire damage" }).type, "fire damage");
  assert.equal(cleanRoll({ expr: "1d8", type: "check:Stealth" }).type, "roll");
  assert.equal(cleanCard({ kind: "roll", title: "x", roll: { expr: "1d20", type: "save" } }).roll.type, "save");
  assert.equal("roll" in cleanCard({ kind: "roll", title: "x", roll: { expr: "/r 1d20" } }), false);
});

test("a title never holds what AboveVTT would read as something else", () => {
  assert.equal(rollTitle("Stealth", "Sol", "K7Q"), "Stealth - Sol #K7Q");
  assert.equal(rollTitle("Fire Bolt (Quickened): damage/heal #2", "Sol", "K7Q"), "Fire Bolt Quickened damage heal 2 - Sol #K7Q");
  assert.equal(rollTitle("Thieves’ Tools", "Élan DʼArc", "K7Q"), "Thieves' Tools - Elan D'Arc #K7Q");
  for (const label of ["+1 Longsword", "2nd Wind", "d20", "Xanathar", "D6 of luck", "min3", "ro2", "龍", ""]) assert.match(rollTitle(label, "Sol", "K7Q"), /^Roll\b/, label);
  assert.match(rollTitle("Initiative", "", "K7Q"), /^Initiative #K7Q$/); // never the bare word, which is a route into the combat tracker
});

test("a report needs a tag and a total; dice are kept as they fell", () => {
  const r = cleanReport({ title: "STEALTH - SOL #k7q", total: 21, by: "Eric", expr: "2d20kh1+7", dice: [{ f: 20, v: 5, out: true }, { f: 20, v: 14 }, { f: 7, v: 3 }, { f: 6, v: 9 }] });
  assert.equal(r.tag, "K7Q");
  assert.deepEqual(r.result.dice, [{ f: 20, v: 5, out: true }, { f: 20, v: 14 }]);
  assert.equal(naturalOf(r.result), 14);
  assert.equal(naturalOf({ dice: [{ f: 20, v: 1 }, { f: 20, v: 2 }] }), null);
  assert.equal(cleanReport({ title: "Stealth - Sol", total: 21 }), null);
  assert.equal(cleanReport({ title: "Stealth #K7QX", total: 21 }), null);
  assert.equal(cleanReport({ title: "Stealth #K7Q", total: "?" }), null);
});

// ---------- the desk ----------
test("the first result counts, the second does not, and nobody waits for nothing", async () => {
  let now = 1_800_000_000_000;
  const desk = makeRollDesk({ clock: () => now });
  const a = desk.open({ pseudo: "Sol", label: "Stealth", by: "Sol", expr: "1d20+7", type: "check" });
  const b = desk.open({ pseudo: "Sol", label: "Athletics", by: "Sol", expr: "1d20", type: "check" });
  assert.match(a.title, TAG_RE);
  assert.notEqual(a.tag, b.tag);
  const held = desk.wait("Sol", [a.id, b.id], 5_000);
  assert.equal(desk.waiting(), 1);
  assert.equal(desk.settle({ tag: a.tag, result: { total: 8, dice: [{ f: 20, v: 1 }] } }).first, true);
  const answer = await held.answer;
  assert.equal(answer[a.id].result.total, 8);
  assert.equal(answer[b.id].state, "open");
  assert.equal(desk.waiting(), 0);
  assert.equal(desk.settle({ tag: a.tag, result: { total: 27, dice: [{ f: 20, v: 20 }] } }).first, false);
  assert.equal(desk.view("Sol", [a.id])[a.id].result.total, 8);
  assert.equal(desk.view("Awen", [a.id])[a.id].state, "gone"); // another player's roll
  assert.equal(desk.settle({ tag: "ZZZ", result: {} }), null);
  const left = desk.wait("Sol", [b.id], 5_000);
  left.cancel(); // the sheet went away
  await left.answer;
  assert.equal(desk.waiting(), 0);
  now += ROLL_TTL_MS + 1;
  assert.equal((await desk.wait("Sol", [b.id], 5_000).answer)[b.id].state, "gone");
});

test("tags never meet, and the memory stays bounded", () => {
  let i = 0;
  const desk = makeRollDesk({ random: (n) => Math.floor(i++ / 6) % n }); // the same tag comes up twice in a row
  const tags = Array.from({ length: 12 }, () => desk.open({ pseudo: "Sol", label: "x", by: "Sol", expr: "1d20", type: "check" }).tag);
  assert.equal(new Set(tags).size, tags.length);
  const big = makeRollDesk();
  for (let k = 0; k < 600; k++) big.open({ pseudo: "Sol", label: "x", by: "Sol", expr: "1d20", type: "check" });
  assert.ok(big.size() <= 401);
  assert.deepEqual(cleanIds(`${"a".repeat(18)},${"a".repeat(18)},x,${"b".repeat(18)}`), ["a".repeat(18), "b".repeat(18)]);
});

test("the spy says who counted", () => {
  const roll = { label: "Stealth" };
  assert.equal(reportLine(roll, { total: 8, dice: [{ f: 20, v: 1 }] }, true), "Rolled in AboveVTT, Stealth: 8 (natural 1)");
  assert.equal(reportLine(roll, { total: 15, dice: [{ f: 20, v: 8 }] }, false), "Rolled again in AboveVTT, not counted, Stealth: 15");
});

// ---------- the line in the log ----------
test("the card becomes one AboveVTT roll button, ASCII only, and nothing of its text", () => {
  const card = cleanCard({ kind: "roll", title: "Épée, Longsword", sub: "d20 + 7 · Advantage", text: "[[2d20kh1+7]]", roll: { expr: "2d20kh1+7", type: "to hit" } });
  card.roll = { ...card.roll, tag: "K7Q", title: rollTitle(card.title, "Sol", "K7Q") };
  const html = destinyCardHtml(card);
  assert.match(html, /<span class="abovevtt-slash-command-journal">\/r 2d20kh1\+7 Epee Longsword - Sol #K7Q:To hit<\/span>/);
  // shielded: AboveVTT makes links of the rules words it knows, even inside a command ("Stealth")
  assert.match(html, /<span class="ignore-abovevtt-formating"><span class="abovevtt-slash-command-journal">/);
  assert.equal(html.match(/2d20kh1/g).length, 1);
  assert.doesNotMatch(html, /[^\x00-\x7e]/);
  assert.match(linkedRoll({ expr: "2d6+4", title: "Longsword - Sol #K7Q", type: "slashing damage" }), /:Slashing damage</);
  for (const bad of [{ expr: "1d20 <b>", title: "a #K7Q", type: "check" }, { expr: "1d20", title: "a/b #K7Q", type: "check" }, { expr: "1d20", title: "no tag", type: "check" }, null]) assert.equal(linkedRoll(bad), "");
  const event = { schema: "fh-event/1", id: "e1", actor: { pseudo: "Sol" }, type: "note", display: { schema: "fh-destiny/1", kind: "card", card } };
  assert.equal(planEvent(emptyLedger(), event).linked, true);
  // a card without a roll is what it was: its text, its characters
  const plain = destinyCardHtml(cleanCard({ kind: "roll", title: "Épée", text: "[[2d6]]" }));
  assert.match(plain, /Épée/);
  assert.match(plain, /2d6/);
});

// ---------- the result, read in the page ----------
const page = () => {
  const said = [], calls = [];
  const win = {
    location: { origin: "https://www.dndbeyond.com" },
    postMessage: (m) => said.push(m.roll),
    diceRoller: { ddbonmessage(e) { calls.push(["dice", this === win.diceRoller, e]); return "dice"; } },
    MB: {
      handle_injected_data(m) { calls.push(["line", this === win.MB, m]); return "line"; },
      decode_message_text: (t) => Buffer.from(t.replace("base64", ""), "base64").toString("utf8"),
    },
  };
  return { win, said, calls };
};
const inPage = (win, f) => {
  const before = globalThis.window;
  globalThis.window = win;
  try { return f(); } finally { globalThis.window = before; }
};
const fulfilled = (action, set, total) => ({ data: JSON.stringify({ eventType: "dice/roll/fulfilled", data: { action, context: { name: "Eric" }, rolls: [{ diceNotation: { set }, diceNotationStr: "2d20kh1+7", result: { total } }] } }) });

test("3D dice: the tagged roll is reported, AboveVTT's own work is untouched", () => {
  const { win, said, calls } = page();
  inPage(win, () => {
    assert.deepEqual(watchRolls(), { dice: true, line: true });
    const once = win.diceRoller.ddbonmessage;
    watchRolls();
    assert.equal(win.diceRoller.ddbonmessage, once); // never wrapped twice
    const event = fulfilled("Stealth - Sol #K7Q", [{ dieType: "d20", dice: [{ dieType: "d20", dieValue: 5, useInTotal: false }, { dieType: "d20", dieValue: 14, useInTotal: true }] }], 21);
    assert.equal(win.diceRoller.ddbonmessage(event), "dice");
    win.diceRoller.ddbonmessage(fulfilled("Stealth", [], 12)); // someone else's roll
    const twice = { data: event.data.replace('{"eventType"', '{"id":"m1","eventType"') };
    const before = said.length;
    win.diceRoller.ddbonmessage(twice);
    win.diceRoller.ddbonmessage(twice); // AboveVTT hands it over again: told once
    assert.equal(said.length, before + 1);
    said.pop();
    win.diceRoller.ddbonmessage({ data: "pong" });
    win.diceRoller.ddbonmessage({ data: "not json, fulfilled" }); // a fault of ours stays ours
  });
  assert.equal(calls.length, 6);
  assert.ok(calls.every((c) => c[1]));
  assert.deepEqual(said, [{ title: "Stealth - Sol #K7Q", total: 21, by: "Eric", expr: "2d20kh1+7", dice: [{ f: 20, v: 5, out: true }, { f: 20, v: 14, out: false }] }]);
});

test("3D dice off: the same, read from the line, plain or encoded", () => {
  const { win, said } = page();
  const line = (rollTitle, text) => ({ data: { injected_data: { player: "Awen", rollTitle, result: 16, text } } });
  const html = `<div class="x" title='2d6min3+1d8+4<br>[6, 3^]+[3]+4 = 16'><span class='aboveDiceOutput'>Longsword</span></div>`;
  inPage(win, () => {
    watchRolls();
    assert.equal(win.MB.handle_injected_data(line("Longsword - Sol #K7Q", html)), "line");
    win.MB.handle_injected_data(line("Longsword - Sol #K7Q", `base64${Buffer.from(html).toString("base64")}`));
    win.MB.handle_injected_data(line(undefined, "<b>our own card</b>"));
    win.MB.handle_injected_data(undefined);
  });
  assert.equal(said.length, 2);
  assert.deepEqual(said[1], said[0]);
  assert.deepEqual(said[0].dice, [{ f: 6, v: 6, out: false }, { f: 6, v: 3, out: false }, { f: 8, v: 3, out: false }]);
  assert.equal(said[0].by, "Awen");
});

test("a page where AboveVTT is not ready yet is left alone", () => {
  inPage({ location: {}, postMessage() {} }, () => assert.deepEqual(watchRolls(), { dice: false, line: false }));
});

// ---------- the table's routes ----------
const ask = (port, method, url, { headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers: { "Content-Type": "application/json", ...headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text || "null"), headers: res.headers }));
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });

test("from the sheet to the log and back: one result, once, reported by the bridge alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-rolls-"));
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "table-server.mjs"), CODE, "--port", String(port), "--no-tunnel", "--no-mirror", "--archive-dir", dir], { cwd: dir, stdio: "ignore", env: { ...process.env, GM_TOKEN: "" } });
  const sockets = [];
  const bridge = (query) =>
    new Promise((resolve) => {
      const seen = [];
      const ws = new WebSocket(`ws://127.0.0.1:${port}/feed/${CODE}/ws${query}`, { headers: { Origin: EXTENSION } });
      sockets.push(ws);
      ws.addEventListener("message", (m) => seen.push(JSON.parse(m.data).event));
      ws.addEventListener("open", () => resolve(seen));
    });
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const share = () => ask(port, "POST", `/destiny/${CODE}/Sol`, { body: { kind: "share", client: "sheet", card: { kind: "roll", title: "Stealth", text: "[[1d20+7]]", roll: { expr: "1d20+7", type: "check" } } } });
  const report = (title, v, headers = { Origin: EXTENSION }) => ask(port, "POST", `/feed/${CODE}/roll`, { headers, body: { title, total: v + 7, by: "Eric", dice: [{ f: 20, v }] } });
  const wait = (ids, s) => ask(port, "GET", `/destiny/${CODE}/Sol/rolls?ids=${ids}&wait=${s}`);
  try {
    for (let i = 0; i < 80; i++) { try { await ask(port, "GET", "/health"); break; } catch { await pause(50); } }
    assert.equal((await share()).body.roll.bridge, 0);
    await bridge(""); // an extension older than 0.3.0
    const old = (await share()).body.roll;
    assert.deepEqual([old.reads, old.bridge], [false, 1]);
    const seen = await bridge("?rolls=1");
    const posted = (await share()).body.roll;
    assert.equal(posted.reads, true);
    await pause(100);
    const card = seen.at(-1).display.card;
    assert.equal(card.roll.title, `Stealth - Sol #${posted.tag}`);

    // refused: a web page, the tunnel, nobody at all
    for (const headers of [{ Origin: "https://noirchicot.github.io" }, { Origin: EXTENSION, "cf-ray": "x" }, {}]) assert.equal((await report(card.roll.title, 1, headers)).status, 403);
    assert.deepEqual((await wait(posted.id, 0)).body.rolls[posted.id], { state: "open" });

    const from = Date.now();
    const held = wait(posted.id, 20);
    await pause(150);
    assert.deepEqual((await report(card.roll.title, 1)).body, { ok: true, known: true, first: true });
    const back = (await held).body.rolls[posted.id];
    assert.ok(Date.now() - from < 5_000);
    assert.deepEqual([back.state, back.result.total, back.result.dice, back.result.by], ["done", 8, [{ f: 20, v: 1 }], "Eric"]);
    assert.deepEqual((await report(card.roll.title.toUpperCase(), 20)).body, { ok: true, known: true, first: false });
    assert.equal((await wait(posted.id, 0)).body.rolls[posted.id].result.total, 8);
    assert.equal((await report("Stealth - Sol #ZZZ", 3)).body.known, false);
    assert.equal((await wait("nonsense", 0)).status, 400);
    assert.equal((await wait("f".repeat(18), 20)).body.rolls["f".repeat(18)].state, "gone");

    const spy = (await ask(port, "GET", `/destiny/${CODE}`)).body.actions.filter((a) => a.k === "vtt").map((a) => a.m);
    assert.deepEqual(spy, ["Rolled in AboveVTT, Stealth: 8 (natural 1)", "Rolled again in AboveVTT, not counted, Stealth: 27 (natural 20)"]);
  } finally {
    for (const ws of sockets) ws.close();
    child.kill("SIGTERM");
    await new Promise((r) => child.on("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
