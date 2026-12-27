// Destiny tracker link: pure logic (destiny.mjs), the bridge rendering
// (extension/bridge-core.mjs) and the real table-server.mjs routes, run as a
// child process exactly like the DM runs it.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanDestinyPost, cleanSheet, cleanCard, destinyEvent, sheetLine, makeSeenSet } from "../destiny.mjs";
import { emptyLedger, planEvent, rollRuns, destinyCardHtml } from "../extension/bridge-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, "..", "table-server.mjs");
const REPO_ROOT = path.join(__dirname, "..");
const CODE = "TESTDS";

const sheet = (over = {}) => ({
  name: "Lirien",
  level: 3,
  species: "Elf",
  arcana: "XVII",
  arcanaName: "The Star",
  score: 9,
  potency: 3,
  points: 6,
  dice: [true, false, true, false, false],
  open: 3,
  vibs: [{ name: "Starfall", vp: 2 }],
  poolUsed: 2,
  pool: 9,
  exhaustion: 1,
  vibDc: 13,
  ...over,
});
const char = (over = {}) => ({ id: "c1", name: "Lirien", level: 3, points: 6, dice: [true, false, true, false, false], vibs: [], log: [], ...over });

// ---------- pure ----------
test("a sheet is bounded and typed; a nameless one is refused", () => {
  assert.equal(cleanSheet({ score: 3 }), null);
  const s = cleanSheet({ ...sheet(), points: 400, dice: [1, 0], arcana: "<script>", vibs: [{ name: "x".repeat(200), vp: 99 }] });
  assert.equal(s.points, 99);
  assert.deepEqual(s.dice, [true, false, false, false, false]);
  assert.equal(s.arcana, "0");
  assert.equal(s.vibs[0].name.length, 60);
  assert.equal(s.vibs[0].vp, 10);
});

test("a post needs a known kind; actions keep their own time, future clocks are clamped", () => {
  assert.equal(cleanDestinyPost({ kind: "nope" }), null);
  const now = 1_800_000_000_000;
  const p = cleanDestinyPost({ kind: "sync", actions: [{ id: "a", t: now - 5000, m: "d8 rolled 6" }, { id: "b", t: now + 9e9, m: "x" }, { id: "", m: "no id" }] }, now);
  assert.equal(p.actions.length, 2);
  assert.equal(p.actions[0].t, now - 5000);
  assert.equal(p.actions[1].t, now + 60_000);
});

test("the sheet line shows open slots and held dice only", () => {
  assert.equal(sheetLine(cleanSheet(sheet())), "Score 9 · Points 6 · d4● d6○ d8● · Vib 2/9 · Exhaustion 1");
});

test("the spy's action limit defaults to 200 when none is given", async () => {
  const { clampLimit } = await import("../destiny.mjs");
  assert.equal(clampLimit(null), 200);
  assert.equal(clampLimit("5"), 5);
  assert.equal(clampLimit("9999"), 500);
});

test("the seen set forgets its oldest ids past its bound", () => {
  const seen = makeSeenSet(2);
  seen.add("a");
  seen.add("b");
  seen.add("c");
  assert.equal(seen.has("a"), false);
  assert.equal(seen.has("c"), true);
});

// ---------- bridge rendering ----------
test("the bridge prints a connecting player's mini Destiny sheet with the card as portrait", () => {
  const ev = destinyEvent({ code: CODE, pseudo: "Sol", sheet: cleanSheet(sheet()), kind: "sheet", now: 1 });
  const plan = planEvent(emptyLedger(), ev);
  assert.equal(plan.action, "deliver");
  assert.match(plan.message, /✦ Lirien — Destiny · The Star · Level 3 Elf/);
  assert.match(plan.message, /Score 9 · Points 6 · Potency 3/);
  assert.match(plan.message, /Dice d4● d6○ d8●/);
  assert.match(plan.message, /Vibrations 2\/9: Starfall \(VP 2\)/);
  // shielded: AboveVTT must not turn "d4", "Score 9" or "−1" into roll buttons
  assert.match(plan.html, /^<span class="ignore-abovevtt-formating"><b>✦ Lirien/);
  assert.equal(plan.inject.player, "Lirien");
  assert.equal(plan.inject.img, "https://noirchicot.github.io/fh-phb/assets/img/tarot/major/thumbs/XVII.jpg");
  assert.equal("rollType" in plan.inject, false);
});

test("the bridge prints an action line, escaped, and marks a late one", () => {
  const now = Date.now();
  const ev = destinyEvent({ code: CODE, pseudo: "Sol", sheet: cleanSheet(sheet()), kind: "action", now, action: { id: "a1", t: now - 3_600_000, m: "d8 rolled 6: <b>−6</b> Points", k: "loss", points: 0 } });
  const plan = planEvent(emptyLedger(), ev);
  assert.match(plan.message, /^Lirien — Destiny \(earlier, .+\) · d8 rolled 6: <b>−6<\/b> Points · Points 0$/);
  assert.doesNotMatch(plan.html, /<b>−6<\/b>/);
  assert.equal(planEvent(plan.nextLedger, ev).action, "ignore");
});

const vibCard = (over = {}) => ({
  kind: "vibration",
  title: "Pale Radiance",
  sub: "VP 3 Vibration · Moonbeam · Level 2 Evocation",
  arcana: "The Moon",
  n: "XVIII",
  fields: [["Casting Time", "Action"], ["Range/Area", "120 feet"], ["Attack/Save", "CON Save (DC 13)"]],
  text: "Each creature takes [[2d10]] Radiant damage.\n\nUsing a Higher-Level Spell Slot. The damage increases by 1d10 for each level above 2.",
  foot: "Cast as a Vibration: costs 1 Destiny Point.",
  ...over,
});

test("a shared card is bounded; a share without a card is refused", () => {
  assert.equal(cleanDestinyPost({ kind: "share" }), null);
  const p = cleanDestinyPost({ kind: "share", card: vibCard({ n: "../x", fields: [["a", "b"], "junk", ["c", "<i>d</i>"]], text: "x".repeat(9000) }) });
  assert.equal(p.card.n, "0");
  assert.equal(p.card.fields.length, 2);
  assert.equal(p.card.text.length, 6000);
  assert.equal(cleanCard({ title: "" }), null);
});

test("only [[rolls]] stay bare for AboveVTT; every other number is shielded", () => {
  assert.equal(rollRuns("takes [[2d10]] damage"), '<span class="ignore-abovevtt-formating">takes </span>2d10<span class="ignore-abovevtt-formating"> damage</span>');
  // a [[…]] that is not dice notation stays shielded text
  assert.equal(rollRuns("[[<b>]]"), '<span class="ignore-abovevtt-formating">&lt;b&gt;</span>');
  const html = destinyCardHtml(vibCard());
  assert.match(html, /<\/span>2d10<span/);
  assert.match(html, /<span class="ignore-abovevtt-formating">Using a Higher-Level Spell Slot\. The damage increases by 1d10/);
  assert.doesNotMatch(html, /<script/);
});

test("the bridge prints a shared card with the card's arcana as portrait", () => {
  const ev = destinyEvent({ code: CODE, pseudo: "Sol", sheet: cleanSheet(sheet()), kind: "card", card: cleanCard(vibCard()), now: 5, id: "destiny-card-Sol-x" });
  const plan = planEvent(emptyLedger(), ev);
  assert.equal(plan.action, "deliver");
  assert.equal(plan.message, "Pale Radiance · VP 3 Vibration · Moonbeam · Level 2 Evocation");
  assert.match(plan.html, /Pale Radiance/);
  assert.equal(plan.inject.img, "https://noirchicot.github.io/fh-phb/assets/img/tarot/major/thumbs/XVIII.jpg");
});

test("a card's pictures come from the site's own folder, and nowhere else", () => {
  const sky = ["ciel-telva-7.webp", "ciel-trien-2.webp", "ciel-forgon-3.webp", "ciel-ono-10.webp", "ciel-cerkato-1.webp"];
  assert.deepEqual(cleanCard(vibCard({ pics: sky })).pics, sky);
  assert.deepEqual(cleanCard(vibCard({ pics: ["../x.webp", "https://evil.example/a.png", "a.svg", 'a".png', "data:image/png;base64,AA", 7, "ok.png"] })).pics, ["ok.png"]);
  assert.deepEqual(cleanCard(vibCard({ pics: "ciel-telva-7.webp" })).pics, []);
  assert.deepEqual(cleanCard(vibCard()).pics, []);
  const html = destinyCardHtml(vibCard({ pics: [...sky, 'x" onerror="alert(1).png'] }));
  assert.equal(html.match(/<img /g).length, 5);
  assert.match(html, /<img src="https:\/\/noirchicot\.github\.io\/fh-phb\/characters\/img\/ciel-ono-10\.webp" alt="" style="[^"]*width:20%/);
  assert.doesNotMatch(html, /onerror/);
  assert.doesNotMatch(destinyCardHtml(vibCard()), /<img/);
});

// ---------- the real server ----------
const startFakeWorker = () =>
  new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        requests.push({ method: req.method, pathname: new URL(req.url, "http://x").pathname });
        res.writeHead(req.url.startsWith(`/party/${CODE}`) && req.method === "GET" ? 200 : 200, { "Content-Type": "application/json" });
        res.end(req.url === `/party/${CODE}` ? JSON.stringify({ builds: [] }) : JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({ origin: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((r) => server.close(r)) }));
  });

let nextPort = 18951;
const spawnTable = (workerOrigin, archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-destiny-test-"))) => {
  const port = nextPort++;
  const child = spawn(process.execPath, [SERVER_PATH, CODE, "--port", String(port), "--no-tunnel", "--archive-dir", archiveDir, "--worker-origin", workerOrigin], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GM_TOKEN: "test-token" },
  });
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return { child, port, archiveDir, base: `http://127.0.0.1:${port}` };
};
const waitHealthy = async (base) => {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("never healthy");
};
const stop = (child) => new Promise((r) => (child.exitCode !== null ? r() : (child.on("exit", r), child.kill("SIGTERM"))));
const post = (url, body, headers = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://noirchicot.github.io", ...headers }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));

const openFeed = (port) =>
  new Promise((resolve) => {
    const frames = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/feed/${CODE}/ws`, { headers: { Origin: `http://127.0.0.1:${port}` } });
    ws.addEventListener("message", (m) => frames.push(JSON.parse(m.data)));
    ws.addEventListener("open", () => resolve({ frames, close: () => ws.close() }));
  });

test("hello → sheet + actions reach the feed, the Mac copy and the spy; nothing reaches the Worker", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    const now = Date.now();
    const feed = await openFeed(t.port);
    const before = worker.requests.length;
    const r = await post(`${t.base}/destiny/${CODE}/Sol`, {
      kind: "hello",
      sheet: sheet(),
      char: char(),
      actions: [{ id: "a1", t: now - 1000, m: "d8 rolled 3: −3 Points", k: "loss", points: 6 }],
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.added, 1);
    assert.equal(r.body.refresh, null);

    // A resent action (lost answer) is not printed twice; a second hello within 10 min posts no new sheet.
    const again = await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "hello", sheet: sheet(), actions: [{ id: "a1", t: now - 1000, m: "d8 rolled 3: −3 Points" }] });
    assert.equal(again.body.added, 0);

    await new Promise((res) => setTimeout(res, 150));
    // The server replays its recent session log (data/) to a new socket: keep this run's frames only.
    const kinds = feed.frames.filter((f) => Date.parse(f.event.ts) >= now - 50).map((f) => f.event.display.kind);
    assert.deepEqual(kinds, ["action", "sheet"]);
    assert.equal(feed.frames[1].event.type, "note");
    feed.close();

    // Zero cloud traffic for any of this — every mirrored event is a KV write.
    assert.deepEqual(worker.requests.slice(before), []);

    const saved = JSON.parse(fs.readFileSync(path.join(t.archiveDir, CODE, "destiny", "Sol.json"), "utf8"));
    assert.equal(saved.sheet.name, "Lirien");
    assert.equal(saved.char.id, "c1");
    const month = new Date().toISOString().slice(0, 7);
    const lines = fs.readFileSync(path.join(t.archiveDir, CODE, "destiny", `actions-${month}.jsonl`), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);

    const spy = await (await fetch(`${t.base}/destiny/${CODE}`)).json();
    assert.equal(spy.players.length, 1);
    assert.equal(spy.players[0].online, true);
    assert.equal(spy.actions[0].m, "d8 rolled 3: −3 Points");

    // The tracker can read the DM's copy back (restore after lost data).
    const back = await (await fetch(`${t.base}/destiny/${CODE}/Sol`)).json();
    assert.equal(back.found, true);
    assert.equal(back.char.id, "c1");
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("Send refresh: queued on the Mac, delivered at the next ping, cleared once applied", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char({ points: 6 }) });
    // The player later loses Points by mistake; the DM's copy is newer than what he wants back? He sends his copy.
    const q = await fetch(`${t.base}/destiny/${CODE}/Sol/refresh`, { method: "POST", headers: { "X-FH-Spy": "1" } }).then((r) => r.json());
    assert.ok(q.pendingRefresh.id);
    const ping = await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "ping" });
    assert.equal(ping.body.refresh.id, q.pendingRefresh.id);
    assert.equal(ping.body.refresh.char.points, 6);
    const ack = await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "refresh-applied", refreshId: q.pendingRefresh.id });
    assert.equal(ack.body.refresh, null);
    const spy = await (await fetch(`${t.base}/destiny/${CODE}`)).json();
    assert.equal(spy.players[0].lastRefresh.outcome, "applied");
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("a different character under the same pseudo keeps the old copy as a backup", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char({ id: "old" }) });
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet({ name: "New" }), char: char({ id: "new" }) });
    const files = fs.readdirSync(path.join(t.archiveDir, CODE, "destiny"));
    const bak = files.filter((f) => f.endsWith(".bak.json"));
    assert.equal(bak.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(t.archiveDir, CODE, "destiny", bak[0]), "utf8")).char.id, "old");
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("Send to game log: the card reaches the feed and the spy, still nothing reaches the Worker", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    const now = Date.now();
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char() });
    const feed = await openFeed(t.port);
    const before = worker.requests.length;
    const r = await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "share", card: vibCard() });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 150));
    const cards = feed.frames.filter((f) => Date.parse(f.event.ts) >= now - 50 && f.event.display.kind === "card");
    assert.equal(cards.length, 1);
    assert.equal(cards[0].event.display.card.title, "Pale Radiance");
    feed.close();
    assert.deepEqual(worker.requests.slice(before), []);
    const spy = await (await fetch(`${t.base}/destiny/${CODE}`)).json();
    assert.equal(spy.actions.at(-1).k, "card");
    assert.match(spy.actions.at(-1).m, /^Sent to the game log: Pale Radiance/);
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("Remove takes a player off the table without deleting anything", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char({ id: "old" }) });
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char({ id: "new" }) });
    await post(`${t.base}/destiny/${CODE}/Ana`, { kind: "sync", sheet: sheet({ name: "Ana" }), char: char({ id: "a" }) });
    // Only from the DM's own browser:
    assert.equal((await fetch(`${t.base}/destiny/${CODE}/Sol/remove`, { method: "POST" })).status, 403);
    const r = await fetch(`${t.base}/destiny/${CODE}/Sol/remove`, { method: "POST", headers: { "X-FH-Spy": "1" } }).then((x) => x.json());
    assert.equal(r.ok, true);
    assert.equal(r.moved.length, 2); // the copy and its .bak
    const dir = path.join(t.archiveDir, CODE, "destiny");
    assert.equal(fs.existsSync(path.join(dir, "Sol.json")), false);
    assert.equal(fs.readdirSync(path.join(dir, "removed")).length, 2);
    const spy = await (await fetch(`${t.base}/destiny/${CODE}`)).json();
    assert.deepEqual(spy.players.map((p) => p.pseudo), ["Ana"]);
    // A tracker still joined comes back at its next contact.
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "ping" });
    const spy2 = await (await fetch(`${t.base}/destiny/${CODE}`)).json();
    assert.equal(spy2.players.length, 2);
    assert.equal((await fetch(`${t.base}/destiny/${CODE}/Nobody/remove`, { method: "POST", headers: { "X-FH-Spy": "1" } })).status, 404);
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("the spy and its controls refuse anything that did not come from this Mac's own browser", async () => {
  const worker = await startFakeWorker();
  const t = spawnTable(worker.origin);
  try {
    await waitHealthy(t.base);
    await post(`${t.base}/destiny/${CODE}/Sol`, { kind: "sync", sheet: sheet(), char: char() });
    // Through the tunnel (Cloudflare headers):
    assert.equal((await fetch(`${t.base}/destiny/${CODE}`, { headers: { "cf-connecting-ip": "1.2.3.4" } })).status, 403);
    assert.equal((await fetch(`${t.base}/spy`, { headers: { "cf-ray": "abc" } })).status, 403);
    // Another web page in the DM's browser:
    assert.equal((await fetch(`${t.base}/destiny/${CODE}/Sol/refresh`, { method: "POST", headers: { "X-FH-Spy": "1", Origin: "https://evil.example" } })).status, 403);
    // A simple cross-site form post cannot add the custom header:
    assert.equal((await fetch(`${t.base}/destiny/${CODE}/Sol/refresh`, { method: "POST" })).status, 403);
    // The real thing:
    const page = await fetch(`${t.base}/spy`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /ACTIVITY SPY/);
  } finally {
    await stop(t.child);
    await worker.close();
    fs.rmSync(t.archiveDir, { recursive: true, force: true });
  }
});

test("areas are rewritten into AboveVTT's AoE grammar and left bare; the rest stays shielded", () => {
  const S = '<span class="ignore-abovevtt-formating">';
  assert.equal(rollRuns("in a 20 ft. cube"), `${S}in a </span>20-foot Cube`);
  assert.equal(rollRuns("a 15-ft cone of [[3d6]] cold"), `${S}a </span>15-foot Cone${S} of </span>3d6${S} cold</span>`);
  assert.match(rollRuns("a 60-foot-long, 5-foot-wide line"), /<\/span>60-foot-long, 5-foot-wide Line$/);
  assert.match(rollRuns("a 10-foot-radius, 40-foot-high cylinder"), /<\/span>10-foot-radius, 40-foot-high Cylinder$/);
  assert.match(rollRuns("a 20-foot-radius sphere"), /<\/span>20-foot-radius Sphere$/);
  // a bare range is not an area
  assert.equal(rollRuns("within 60 feet"), `${S}within 60 feet</span>`);
});

test("the Range/Area field stays plain; the template button sits in the text, emanations included", () => {
  const S = '<span class="ignore-abovevtt-formating">';
  const corona = destinyCardHtml(vibCard({
    fields: [["Range/Area", "Self (10-foot radius)"], ["Damage/Effect", "Fire"]],
    text: "Creatures in a 10-ft emanation around you: [[9d6]] fire and radiant (DEX save half).",
  }));
  assert.match(corona, new RegExp(`<b>${S}Self \\(10-foot radius\\)</span></b>`));
  assert.match(corona, new RegExp(`<p style="margin:0 0 4px">${S}Creatures in a </span>10-foot-radius Sphere${S} around you: </span>9d6`));
  assert.doesNotMatch(corona, /<td[^>]*>[^]*?display:none[^]*?<\/td>/);
  assert.match(rollRuns("a 15-foot Emanation"), /<\/span>15-foot-radius Sphere$/);
  assert.match(rollRuns("a 30-ft aura"), /<\/span>30-foot-radius Sphere$/);
  assert.match(destinyCardHtml(vibCard({ fields: [["Range/Area", "150 feet"]], text: "in a 20-foot-radius Sphere" })), new RegExp(`<b>${S}150 feet</span></b>`));
  // a light radius is not a template
  assert.match(rollRuns("It sheds Dim Light in a 10-foot radius."), /^<span class="ignore-abovevtt-formating">It sheds Dim Light in a 10-foot radius\.<\/span>$/);
});

test("an area in the text takes its colour from the Damage/Effect field when the text names no damage", () => {
  const html = destinyCardHtml(vibCard({ fields: [["Damage/Effect", "Fire"]], text: "Creatures in a 10-ft emanation around you: [[9d6]] fire and radiant." }));
  assert.match(html, /9d6<span class="ignore-abovevtt-formating"> fire and radiant\.<\/span><span class="ignore-abovevtt-formating" style="display:none"> Fire damage<\/span><\/p>/);
  // text that already says "<type> damage" keeps its own, and no area means no hint
  assert.doesNotMatch(destinyCardHtml(vibCard({ fields: [["Damage/Effect", "Fire"]], text: "in a 20-foot Cube, [[3d6]] cold damage" })), /display:none/);
  assert.doesNotMatch(destinyCardHtml(vibCard({ fields: [["Damage/Effect", "Fire"]], text: "One creature takes [[3d6]]." })), /display:none/);
});
