// pnpm --filter @qwe/plugin-desktop test — bez modelu i bez helpera: udawany most (rpc) + jeden prawdziwy przebieg HTTP.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserDenied, parseNativeBlock, readCapabilityYaml, type AgentEvent, type ToolCallContext } from "@qwe/core";
import { BridgeUnavailable, bridgeRpc, create, desktopTools, frontLine, normalizeKey, type Rpc } from "./index.js";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  console.log(`  ✓ ${name}`);
  n++;
};

type Wait = { reason: string; message: string; meta?: Record<string, unknown> };
const ctx = (o: { answer?: "allow" | "deny"; waits?: Wait[]; shots?: Buffer[]; signal?: AbortSignal } = {}): ToolCallContext => ({
  taskId: "t",
  sessionId: "s1",
  signal: o.signal ?? new AbortController().signal,
  priorResults: {},
  emit: (type, data = {}) => ({ type, data, seq: 0, at: "" }) as unknown as AgentEvent,
  waitForUser: async (reason, message, meta) => {
    o.waits?.push({ reason, message, meta });
    if (o.answer === "deny") throw new UserDenied();
  },
  checkpoint: async () => {},
  screenshots: { put: (buf) => (o.shots?.push(buf), `shot_${o.shots?.length ?? 0}`) },
});

/** Udawany helper: ekran Retina 1440×900 pt na drugim monitorze (x = 1440), zrzut 1280×800 px. */
const fake = (o: { front?: Record<string, unknown>; fronts?: Record<string, unknown>[]; openWaitMs?: number; screen?: boolean; ax?: boolean; activated?: boolean } = {}) => {
  const calls: [string, Record<string, unknown>][] = [];
  const front = o.front ?? { app: "Brave Browser", bundleId: "com.brave.Browser", window: "Kawa z Brazylii" };
  const rpc: Rpc = async <T>(cmd: string, args: Record<string, unknown> = {}) => {
    calls.push([cmd, args]);
    if (cmd === "frontmost") return (o.fronts?.length ? (o.fronts.length > 1 ? o.fronts.shift() : o.fronts[0]) : front) as T;
    if (cmd === "openApp") return { activated: o.activated ?? true, app: String(args.name ?? args.bundleId), reason: "macOS zablokował aktywację" } as T;
    if (cmd === "observe")
      return {
        frontmost: front,
        display: { name: "Studio Display", frame: { x: 1440, y: 0, width: 1440, height: 900 } },
        permissions: { screen: o.screen ?? true, accessibility: o.ax ?? true },
        elements: [
          { id: 1, role: "button", name: "Do koszyka", inViewport: true, box: [0.25, 0.5, 0.1, 0.05] },
          { id: 2, role: "textbox", name: "Szukaj", value: "kawa", inViewport: true, box: [0.5, 0.1, 0.2, 0.04] },
          { id: 3, role: "link", name: "Stopka", inViewport: false, box: [0.1, 1.4, 0.1, 0.02] },
        ],
        text: "# Kawa z Brazylii\nSantos 250 g",
        window: "Kawa z Brazylii",
        ...((o.screen ?? true) ? { screenshot: { jpeg: Buffer.from("jpeg").toString("base64"), width: 1280, height: 800 } } : {}),
      } as T;
    return { ok: true } as T;
  };
  return { rpc, calls, tools: desktopTools({ rpc, maxSide: 1280, settleMs: 0, openWaitMs: o.openWaitMs ?? 0, shrink: async (jpeg, side) => Buffer.from(`${jpeg.toString()}@${side}`) }) };
};
const only = (calls: [string, Record<string, unknown>][], cmd: string) => calls.filter(([c]) => c === cmd).map(([, a]) => a);

console.log("plugin-desktop selftest");

await test("capability.yaml i create() mają te same narzędzia", () => {
  const yaml = readCapabilityYaml(join(import.meta.dirname, "..")).tools.map((t) => t.name).sort();
  const made = Object.keys(create({ mock: true, dataDir: tmpdir(), agentsDir: tmpdir(), env: {}, llm: {} as never, log: () => {} })).sort();
  assert.deepEqual(made, yaml);
});

await test("przykład z opisu parsuje się jako trzy wywołania", () => {
  const b = parseNativeBlock(`<desktop.click x="412" y="230"/><desktop.type text="quak" enter="1"/><desktop.observe/>`);
  assert.equal(b?.kind, "direct");
  if (b?.kind !== "direct") return;
  assert.deepEqual(b.calls.map((c) => [c.name, c.args.x ?? c.args.text ?? ""]), [["desktop.click", "412"], ["desktop.type", "quak"], ["desktop.observe", ""]]);
});

await test("observe: zrzut jako obraz, elementy w pikselach zrzutu, tylko widoczne", async () => {
  const f = fake();
  const shots: Buffer[] = [];
  const r = await f.tools["desktop.observe"]({}, ctx({ shots }));
  assert.equal(r.ok, true);
  assert.deepEqual((r.data as { images: string[] }).images, ["shot_1"]);
  assert.equal(shots[0].toString(), "jpeg");
  assert.match(r.text, /zrzut 1280×800 px/);
  assert.match(r.text, /NA WIERZCHU: Brave Browser — Kawa z Brazylii/);
  assert.match(r.text, /\[1\] button „Do koszyka” · 384,420/);
  assert.match(r.text, /\[2\] textbox „Szukaj” = kawa · 768,96/);
  assert.doesNotMatch(r.text, /Stopka/);
  assert.deepEqual(only(f.calls, "observe")[0], { maxSide: 1280, quality: 0.6, maxElements: 80 });
});

await test("klik: piksele zrzutu → punkty ekranu (skala i przesunięcie monitora)", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx());
  const r = await f.tools["desktop.click"]({ x: "640", y: "400" }, ctx());
  assert.equal(r.ok, true);
  assert.match(r.text, /Klik w \(640, 400\)\.\nNA WIERZCHU: Brave Browser/);
  assert.deepEqual(only(f.calls, "click")[0], { x: 1440 + 720, y: 450, count: 1 });
  await f.tools["desktop.click"]({ x: "0", y: "0", button: "right" }, ctx());
  assert.deepEqual(only(f.calls, "click")[1], { x: 1440, y: 0, button: "right", count: 1 });
  await f.tools["desktop.click"]({ el: "1" }, ctx());
  assert.deepEqual(only(f.calls, "press")[0], { element: 1 });
});

await test("klik bez zrzutu albo poza zrzutem = błąd dla sima, bez ruchu myszy", async () => {
  const f = fake();
  const a = await f.tools["desktop.click"]({ x: "10", y: "10" }, ctx());
  assert.equal(a.ok, false);
  assert.match(a.text, /najpierw <desktop\.observe\/>/);
  await f.tools["desktop.observe"]({}, ctx());
  const b = await f.tools["desktop.click"]({ x: "2000", y: "10" }, ctx());
  assert.match(b.text, /poza zrzutem 1280×800/);
  const c = await f.tools["desktop.click"]({ x: "abc" }, ctx());
  assert.match(c.text, /podaj x i y/);
  assert.equal(only(f.calls, "click").length, 0);
});

await test("scroll, drag, move, type, press", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx());
  await f.tools["desktop.scroll"]({}, ctx());
  await f.tools["desktop.scroll"]({ direction: "up", amount: "100", x: "640", y: "400" }, ctx());
  await f.tools["desktop.scroll"]({ direction: "right" }, ctx());
  assert.deepEqual(only(f.calls, "scroll"), [{ dy: -400 }, { x: 2160, y: 450, dy: 100 }, { dx: -400 }]);
  assert.equal((await f.tools["desktop.scroll"]({ direction: "bok" }, ctx())).ok, false);
  assert.match((await f.tools["desktop.drag"]({ points: "0,0 80,0" }, ctx())).text, /Przeciągnięte z \(0, 0\) do \(80, 0\)/);
  assert.equal((await f.tools["desktop.drag"]({ x: "0", y: "0", to_x: "80", to_y: "0" }, ctx())).ok, false); // stary zapis już nie działa
  await f.tools["desktop.move"]({ x: "320", y: "200" }, ctx());
  assert.deepEqual(only(f.calls, "move").at(-1), { x: 1800, y: 225 });
  const t = await f.tools["desktop.type"]({ text: "quak", enter: "1" }, ctx());
  assert.match(t.text, /Wpisane 4 znaków \+ Enter/);
  await f.tools["desktop.type"]({ _: "z treści" }, ctx());
  assert.deepEqual(only(f.calls, "type"), [{ text: "quak" }, { text: "z treści" }]);
  assert.equal((await f.tools["desktop.type"]({}, ctx())).ok, false);
  await f.tools["desktop.press"]({ key: "Meta+Shift+T", times: "2" }, ctx());
  assert.deepEqual(only(f.calls, "key"), [{ combo: "enter" }, { combo: "cmd+shift+t" }, { combo: "cmd+shift+t" }]);
  assert.equal(normalizeKey("Control + A"), "ctrl+a");
  assert.equal(normalizeKey("ArrowDown"), "arrowdown");
});

await test("open: aplikacja, adres, aplikacja, która nie wyszła na wierzch", async () => {
  const f = fake();
  assert.match((await f.tools["desktop.open"]({ _: "Brave Browser" }, ctx())).text, /Brave Browser na wierzchu/);
  await f.tools["desktop.open"]({ _: "com.apple.Notes" }, ctx());
  await f.tools["desktop.open"]({ _: "https://quak.com.pl" }, ctx());
  assert.deepEqual(only(f.calls, "openApp"), [{ name: "Brave Browser" }, { bundleId: "com.apple.Notes" }]);
  assert.deepEqual(only(f.calls, "openURL"), [{ url: "https://quak.com.pl" }]);
  const g = fake({ activated: false });
  const r = await g.tools["desktop.open"]({ _: "Notatki" }, ctx());
  assert.equal(r.ok, false);
  assert.match(r.text, /nie wyszedł na wierzch/);
});

await test("click / drag z hold: klawisz wciśnięty na czas akcji i zawsze puszczony", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx());
  const r = await f.tools["desktop.click"]({ x: "640", y: "400", hold: "Shift" }, ctx());
  assert.match(r.text, /Klik w \(640, 400\) z wciśniętym shift/);
  assert.deepEqual(f.calls.filter(([c]) => ["down", "click", "up"].includes(c)).map(([c]) => c), ["down", "click", "up"]);
  assert.deepEqual(only(f.calls, "down"), [{ key: "shift" }]);
  assert.match((await f.tools["desktop.click"]({ el: "1", hold: "cmd" }, ctx())).text, /Kliknięty element \[1\] z wciśniętym cmd/);
  assert.deepEqual(only(f.calls, "press"), [{ element: 1, mouse: true, count: 1 }]);
  assert.deepEqual(only(f.calls, "down").at(-1), { key: "cmd" });
  await f.tools["desktop.drag"]({ points: "0,0 80,0", hold: "shift+alt" }, ctx());
  assert.deepEqual(only(f.calls, "down").slice(2), [{ key: "shift" }, { key: "alt" }, { button: "left" }]);
  assert.equal(f.calls.filter(([c]) => c === "up").length, 3);
});

await test("drag: po punktach jednym pociągnięciem — wciśnij, prowadź po punktach, puść; długie odcinki w kawałkach", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx()); // 1 px zrzutu = 1,125 pt, ekran zaczyna się w x = 1440
  const r = await f.tools["desktop.drag"]({ points: "0,0 80,0 80,400" }, ctx());
  assert.match(r.text, /Przeciągnięte po 3 punktach: \(0, 0\) → \(80, 400\)/);
  const seq = f.calls.filter(([c]) => ["move", "down", "trace", "up"].includes(c));
  assert.deepEqual(seq[0], ["move", { x: 1440, y: 0 }]);
  assert.deepEqual(seq[1], ["down", { button: "left" }]);
  assert.deepEqual(seq.at(-1), ["up", { all: true }]);
  const traced = only(f.calls, "trace").map((a) => (a.points as number[][])[0]);
  assert.deepEqual(traced[0], [1530, 0]); // 80 px → 90 pt, jeden kawałek
  assert.equal(traced.length, 1 + 4); // 450 pt w dół → 4 kawałki ≤ 120 pt
  assert.deepEqual(traced.at(-1), [1530, 450]);
  // złe dane: za mało punktów, nieparzyście, poza zrzutem — nic nie zostaje wciśnięte
  const g = fake();
  await g.tools["desktop.observe"]({}, ctx());
  for (const points of ["10,10", "10,10 20", "10,10 9999,20"]) assert.equal((await g.tools["desktop.drag"]({ points }, ctx())).ok, false);
  assert.equal(only(g.calls, "down").length, 0);
  // Stop w trakcie: przerywa i puszcza
  const ac = new AbortController();
  const s = fake();
  await s.tools["desktop.observe"]({}, ctx());
  ac.abort();
  await s.tools["desktop.drag"]({ points: "0,0 1000,0" }, ctx({ signal: ac.signal })).catch(() => {});
  assert.ok(only(s.calls, "trace").length <= 1);
  assert.equal(only(s.calls, "down").length, only(s.calls, "up").length);
});

await test("move dx/dy i hold: ruch względny w punktach ekranu, trzymanie zawsze kończy się puszczeniem", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx()); // zrzut 1280 px na ekranie 1440 pt → 1 px = 1,125 pt
  assert.match((await f.tools["desktop.move"]({ dx: "320", dy: "-80" }, ctx())).text, /o \(320, -80\)/);
  assert.deepEqual(only(f.calls, "look").map((a) => [a.dx, a.dy]), [[360, -90]]);
  assert.equal((await f.tools["desktop.move"]({ dx: "0" }, ctx())).ok, false);
  assert.equal((await f.tools["desktop.move"]({ x: "10", y: "10", dx: "5" }, ctx())).ok, false);

  const g = fake();
  const r = await g.tools["desktop.hold"]({ key: "w+Space", button: "left", ms: "60" }, ctx());
  assert.match(r.text, /Przytrzymane w \+ space \+ lewy przycisk myszy przez 60 ms; puszczone/);
  assert.deepEqual(g.calls.filter(([c]) => c === "down" || c === "up").map(([c, a]) => [c, a]), [["down", { key: "w" }], ["down", { key: "space" }], ["down", { button: "left" }], ["up", { all: true }]]);

  // idź i skręcaj: ruch w kawałkach, suma = całość
  const h = fake();
  await h.tools["desktop.hold"]({ key: "w", ms: "500", dx: "90" }, ctx());
  const parts = only(h.calls, "look");
  assert.equal(parts.length, 3);
  assert.ok(Math.abs(parts.reduce((s, a) => s + Number(a.dx), 0) - 90) < 1e-6);
  assert.deepEqual(only(h.calls, "up"), [{ all: true }]);

  // Stop w trakcie: nie czeka do końca i i tak puszcza
  const ac = new AbortController();
  const s = fake();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 30);
  await s.tools["desktop.hold"]({ key: "w", ms: "4000" }, ctx({ signal: ac.signal })).catch(() => {});
  assert.ok(Date.now() - t0 < 1000);
  assert.deepEqual(only(s.calls, "up"), [{ all: true }]);
  assert.equal((await fake().tools["desktop.hold"]({ ms: "100" }, ctx())).ok, false);
});

await test("open: czeka na załadowaną stronę i okno aplikacji, z limitem", async () => {
  const brave = (window: string) => ({ app: "Brave Browser", bundleId: "com.brave.Browser", window });
  // przed otwarciem stara karta, potem „Nowa karta”, sam adres, wreszcie tytuł strony
  const f = fake({ openWaitMs: 4000, fronts: [brave("Kawa z Brazylii"), brave("Nowa karta - Brave"), brave("quak.com.pl/blog"), brave("quak.com.pl/blog"), brave("Blog — QUAK")] });
  const r = await f.tools["desktop.open"]({ _: "https://quak.com.pl/blog" }, ctx());
  assert.match(r.text, /Na wierzchu: Brave Browser — Blog — QUAK\./);
  assert.doesNotMatch(r.text, /może się jeszcze ładować/);
  assert.ok(only(f.calls, "frontmost").length >= 6, "czekał, aż tytuł się ustali");
  // strona nie zdążyła: wynik mówi o tym wprost, a czekanie kończy się na limicie
  const slow = fake({ openWaitMs: 700, fronts: [brave("Kawa z Brazylii"), brave("quak.com.pl")] });
  const t0 = Date.now();
  assert.match((await slow.tools["desktop.open"]({ _: "https://quak.com.pl" }, ctx())).text, /może się jeszcze ładować/);
  assert.ok(Date.now() - t0 < 1500);
  // aplikacja: okno pojawia się po chwili
  const app = fake({ openWaitMs: 4000, fronts: [{ app: "Notatki" }, { app: "Notatki" }, { app: "Notatki", window: "Zakupy" }] });
  assert.match((await app.tools["desktop.open"]({ _: "Notatki" }, ctx())).text, /Notatki na wierzchu — Zakupy\./);
  // Stop przerywa czekanie
  const ac = new AbortController();
  ac.abort();
  const st = Date.now();
  await fake({ openWaitMs: 4000, fronts: [{ app: "Notatki" }] }).tools["desktop.open"]({ _: "Notatki" }, ctx({ signal: ac.signal }));
  assert.ok(Date.now() - st < 300);
});

await test("aplikacja chroniona: zgoda przed akcją, odmowa = denied i brak akcji", async () => {
  const term = { app: "Terminal", bundleId: "com.apple.Terminal" };
  const f = fake({ front: term });
  await f.tools["desktop.observe"]({}, ctx());
  const waits: Wait[] = [];
  const ok = await f.tools["desktop.type"]({ text: "ls" }, ctx({ waits, answer: "allow" }));
  assert.equal(ok.ok, true);
  assert.deepEqual(waits.map((w) => [w.reason, w.message, w.meta]), [["CONFIRM_ACTION", "Terminal: wpisać ten tekst", { deny: true, title: "Terminal", code: "ls" }]]);
  const no = await f.tools["desktop.click"]({ x: "10", y: "10" }, ctx({ answer: "deny" }));
  assert.deepEqual([no.ok, no.status], [false, "denied"]);
  assert.equal(only(f.calls, "click").length, 0);
  // scroll i move nie zmieniają stanu — bez pytania
  const w2: Wait[] = [];
  await f.tools["desktop.scroll"]({}, ctx({ waits: w2 }));
  await f.tools["desktop.move"]({ x: "1", y: "1" }, ctx({ waits: w2 }));
  assert.equal(w2.length, 0);
  // otwarcie chronionej aplikacji też za zgodą
  const g = fake();
  const w3: Wait[] = [];
  const den = await g.tools["desktop.open"]({ _: "Terminal" }, ctx({ waits: w3, answer: "deny" }));
  assert.equal(den.status, "denied");
  assert.equal(only(g.calls, "openApp").length, 0);
});

await test("brak zgód macOS, brak zrzutu, okno simbota na wierzchu", async () => {
  const none = await fake({ screen: false, ax: false }).tools["desktop.observe"]({}, ctx());
  assert.deepEqual([none.ok, none.status], [false, "unavailable"]);
  const f = fake({ screen: false });
  const r = await f.tools["desktop.observe"]({}, ctx());
  assert.equal(r.ok, true);
  assert.deepEqual((r.data as { images: string[] }).images, []);
  assert.match(r.text, /brak zgody Nagrywanie ekranu/);
  assert.match(r.text, /zrzut 1440×900 px/, "bez zrzutu współrzędne = punkty ekranu");
  assert.match(frontLine({ app: "simbot", self: true }), /to okno simbota/);
});

await test("akcje idą po kolei, a anulowanie przerywa", async () => {
  const f = fake();
  await f.tools["desktop.observe"]({}, ctx());
  await Promise.all([f.tools["desktop.click"]({ x: "1", y: "1" }, ctx()), f.tools["desktop.type"]({ text: "a" }, ctx()), f.tools["desktop.press"]({ key: "enter" }, ctx())]);
  assert.deepEqual(f.calls.map(([c]) => c).filter((c) => ["click", "type", "key"].includes(c)), ["click", "type", "key"]);
  const ac = new AbortController();
  const stopped: ToolCallContext = { ...ctx({ signal: ac.signal }), checkpoint: async () => { throw new Error("anulowano"); } };
  ac.abort();
  await assert.rejects(f.tools["desktop.click"]({ x: "1", y: "1" }, stopped), /anulowano/);
});

await test("most: brak → unavailable; HTTP z tokenem; błąd helpera", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qwe-desk-"));
  const gone = desktopTools({ rpc: bridgeRpc({ dataDir: tmp, env: {} }), maxSide: 1280, settleMs: 0 });
  const r = await gone["desktop.observe"]({}, ctx());
  assert.deepEqual([r.ok, r.status], [false, "unavailable"]);
  assert.match(r.text, /aplikacją simbot/);
  const seenReq: unknown[] = [];
  const srv = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const j = JSON.parse(body) as { cmd: string };
    seenReq.push([req.headers.authorization, j]);
    res.end(JSON.stringify(j.cmd === "boom" ? { ok: false, error: "helper padł" } : { ok: true, result: { pong: true } }));
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  writeFileSync(join(tmp, "desktop-bridge.json"), JSON.stringify({ url, token: "tok" }));
  const rpc = bridgeRpc({ dataDir: tmp, env: {} });
  assert.deepEqual(await rpc("ping", { a: 1 }), { pong: true });
  assert.deepEqual(seenReq[0], ["Bearer tok", { cmd: "ping", args: { a: 1 } }]);
  await assert.rejects(rpc("boom"), /helper padł/);
  srv.close();
  await assert.rejects(bridgeRpc({ dataDir: tmp, env: { QWE_DESKTOP_URL: url, QWE_DESKTOP_TOKEN: "x" } })("ping"), BridgeUnavailable);
  rmSync(tmp, { recursive: true, force: true });
});

await test("observe thumb: ta sama klatka pomniejszona jako drugi obraz + nagłówek bez elementów (tryb pulpitu)", async () => {
  const f = fake();
  const shots: Buffer[] = [];
  const r = await f.tools["desktop.observe"]({ thumb: "640" }, ctx({ shots }));
  const d = r.data as { images: string[]; thumb?: string; head: string };
  assert.deepEqual(shots.map((b) => b.toString()), ["jpeg", "jpeg@640"]);
  assert.deepEqual([d.images, d.thumb], [["shot_1"], "shot_2"]);
  assert.equal(d.head, "EKRAN: Studio Display · zrzut 1280×800 px\nNA WIERZCHU: Brave Browser — Kawa z Brazylii");
  assert.ok(r.text.startsWith(d.head) && /ELEMENTY/.test(r.text));
  // bez thumb — jak dawniej, jeden obraz
  const plain = (await f.tools["desktop.observe"]({}, ctx())).data as { thumb?: string };
  assert.equal(plain.thumb, undefined);
});

await test("enter / exit: bez confirm od razu; confirm pyta usera, odmowa = denied", async () => {
  const f = fake();
  const waits: { reason: string; message: string; meta?: Record<string, unknown> }[] = [];
  assert.deepEqual([(await f.tools["desktop.enter"]({}, ctx({ waits }))).ok, waits.length], [true, 0]);
  const asked = await f.tools["desktop.enter"]({ confirm: "true" }, ctx({ waits }));
  assert.deepEqual([asked.ok, waits.length, waits[0]!.reason, waits[0]!.meta], [true, 1, "CONFIRM_ACTION", { deny: true }]);
  const no = await f.tools["desktop.enter"]({ confirm: "true" }, ctx({ answer: "deny" }));
  assert.deepEqual([no.ok, no.status], [false, "denied"]);
  assert.equal((await f.tools["desktop.exit"]({}, ctx())).ok, true);
  assert.equal(f.calls.length, 0); // samo przełączenie trybu nie rusza pulpitu
});

console.log(`ok — ${n} testów`);
