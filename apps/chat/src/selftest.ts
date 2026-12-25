// SELFTEST chatu — bez API i bez serwera. Pliki rozmowy (wspólny korzeń, watcher) oraz faza understand (wejście z zapisu rozmowy, normalizacja odpowiedzi modelu,
// raport dla sima, tryb mock, błąd modelu) i to, że <understand /> parsuje się jako wywołanie lokalnego narzędzia.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanRel, fileInfo, fileParts, listAll, listDir, makeDir, movePath, readFile, removePaths, saveFile } from "./files.js";
import { FilesWatch } from "./watch.js";
import { createLlm, parseNativeBlock, type LlmAdapter } from "@qwe/core";
import type { MessageRow } from "./store.js";
import { ReplySettings, cutOf, usageView } from "./reply.js";
import { INTERRUPTED, openTasks, reconcileTasks } from "./reconcile.js";
import { prompt } from "./prompts.js";
import { localDay, nowText } from "./now.js";
import { BotRunner } from "./chat.js";
import { msg as texts } from "./messages.js";
import { buildSystemPrompt, conversationPrompt, memoryPrompt, DEFAULT_USER } from "./bots.js";
import { mockUnderstanding, normalizeUnderstanding, runUnderstand, understandInput, understandingText, understandMaterial, UNDERSTAND } from "./understand.js";

let passed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};
const msg = (role: MessageRow["role"], author: string, content: string, meta?: object): MessageRow => ({ id: `m${Math.random()}`, session_id: "s", role, author, content, meta: meta ? JSON.stringify(meta) : null, created_at: "" });
const base = { summary: "", hint: "", user: "Kacper", sim: "sima", memory: { user: [], sim: [] }, skills: [], files: [] };

console.log("chat:");

await test("prompty: każdy plik z prompts/ składa się bez pustych znaczników; brak wartości albo pliku to błąd", () => {
  const user = { ...DEFAULT_USER, name: "Kacper", slug: "kacper" };
  const spec = { manifest: { name: "sima" }, capabilities: [], skills: [{ name: "deploy", description: "", body: "kosztuje $1 i {{COŚ}}" }], persona: "# Sima" };
  const sys = buildSystemPrompt(spec as never, user);
  assert.match(sys, /Jesteś simem o nazwie @sima/);
  assert.match(sys, /- <understand \/>[\s\S]*- <memory\.search>[\s\S]*- <files\.list>[\s\S]*- <camera\.look>[\s\S]*- <desktop\.enter\/>[\s\S]*otwórz bez potwierdzenia[\s\S]*confirm="true"/);
  // wyłącznik w ustawieniach sima: bez desktop.enter w prompcie
  assert.doesNotMatch(buildSystemPrompt({ ...spec, manifest: { name: "sima", desktop: false } } as never, user), /desktop\.enter/);
  assert.match(sys, /kosztuje \$1 i \{\{COŚ\}\}/); // wartość wstawiona do promptu nie jest już skanowana
  assert.deepEqual(sys.match(/\{\{[A-Z_]+\}\}/g), ["{{MEMORY}}"]);
  assert.equal(memoryPrompt("sima", "Kacper", { user: ["a"], sim: ["b"] }), "## Co wiesz o Kacper\nWspólna pamięć wszystkich simów — fakty zebrane z wcześniejszych rozmów.\n- a\n\n## Twoje notatki z pracy (tylko @sima)\n- b");
  const members = [{ name: "sima", description: "" }, { name: "ksiegowy", description: "faktury" }];
  const solo = conversationPrompt({ bot: "sima", members: [members[0]], user });
  assert.equal(solo.split("\n").length, 4);
  assert.match(solo, /Rozmawiasz z Kacper \(@kacper\)\. Jesteś jedynym simem w tej rozmowie\./);
  const room = conversationPrompt({ bot: "sima", members, user, camera: true, workflow: { name: "Faktury", body: "Krok 1\n\nKrok 2\n" }, recent: [{ title: "x", day: "2026-12-01" }] });
  assert.match(room, /W rozmowie są też inne simy: @ksiegowy \(faktury\)\.\nWiadomości w tej rozmowie widzisz jako <msg/);
  assert.match(room, /Kamera jest włączona[^\n]*\n## Workflow tej rozmowy: Faktury\nKrok 1\n\nKrok 2\n## Ostatnie wcześniejsze rozmowy[^\n]*\n- 2026-12-01 · x$/);
  // reszta plików: każdy da się złożyć, gdy dostanie swoje wartości
  const vars = { USER: "Kacper", USER_CALL: "Kacper", USER_SLUG: "kacper", BOT: "sima", ROLE: "", LINES: "- a", SKILLS: "s", MEMBERS: "", ROOM: "", OTHERS: "@x", NAME: "n", BODY: "b", SUMMARY: "s", BUDGET: 6, NOW: "dziś", TIME: "12:00:00", WHY: "brak mostu", EXIT: "- wyjście", TOOLS: "t", MAX_HOPS: 6, MEMORY: "m" };
  const dir = join(import.meta.dirname, "..", "prompts");
  const slugs = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3).split("\\").join("/"));
  assert.ok(slugs.length >= 28, `plików: ${slugs.length}`);
  for (const s of slugs) assert.ok(prompt(s, vars).trim(), s);
  assert.throws(() => prompt("turn/budget"), /brak wartości dla \{\{BUDGET\}\}/);
  assert.throws(() => prompt("nie-ma-takiego"), /brak promptu: prompts\/nie-ma-takiego\.md/);
});

await test("data i godzina: strefa usera (nie UTC), dzień tygodnia; idą w ogonie każdej tury i do understand", async () => {
  const at = new Date("2026-12-18T23:05:00Z"); // w Warszawie już 19 grudnia, 00:05
  assert.equal(nowText(at, "Europe/Warsaw"), "sobota, 19 grudnia 2026, 00:05 (Europe/Warsaw)");
  assert.equal(localDay(at, "Europe/Warsaw"), "2026-12-19");
  assert.equal(localDay(at, "UTC"), "2026-12-18");
  assert.match(understandMaterial(understandInput({ ...base, messages: [msg("user", "Kacper", "na jutro")] }), "sobota"), /## Teraz\nsobota/);

  const seen: { system: string; extra?: string; tail?: string }[] = [];
  const llm = { stream: async (system: string, _h: unknown, _d: unknown, o: { systemExtra?: string; tail?: string }) => (seen.push({ system, extra: o.systemExtra, tail: o.tail }), { text: "hej", usage: { input: 1, output: 1 }, stopReason: "end_turn" }) };
  const store = { lastSeq: () => 0, messages: () => [], messagesSince: () => [], getSummary: () => ({ summary: "", upto: 0 }), addMessage: () => ({ id: "m" }) };
  const runner = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm, link: {}, store, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  await runner.respond("typed");
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.tail!, /^\[teraz: \p{L}+, \d+ \p{L}+ \d{4}, \d\d:\d\d \([^)]+\)\][^\n]*\n\[tryb: TEKST/u);
  assert.doesNotMatch(seen[0]!.system + seen[0]!.extra, /teraz:/); // poza prefiksem z cache
});

await test("tryb pulpitu: zrzut przed każdym krokiem — pełny za punktem cache, w historii nagłówek z miniaturą; narzędzia w kontekście rozmowy", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qwe-desk-"));
  const rows: (MessageRow & { seq: number })[] = [];
  const add = (role: MessageRow["role"], author: string, content: string, meta?: object) => (rows.push({ ...msg(role, author, content, meta), seq: rows.length + 1, created_at: new Date().toISOString() }), rows[rows.length - 1]!);
  const store = { lastSeq: () => rows.length, messagesSince: (_s: string, after = 0) => rows.filter((r) => r.seq > after), getSummary: () => ({ summary: "", seq: 0 }), addMessage: (_s: string, role: MessageRow["role"], author: string, content: string, meta?: object) => add(role, author, content, meta) };
  add("user", "kacper", "kliknij Do koszyka", { desktop: true });
  let n = 0;
  const calls: { name: string; args: Record<string, string> }[] = [];
  const link = {
    call: async (name: string, args: Record<string, string>) => {
      calls.push({ name, args });
      n++;
      writeFileSync(join(dir, `shot_full${n}.jpg`), `FULL${n}`);
      writeFileSync(join(dir, `shot_small${n}.jpg`), `SMALL${n}`);
      return { ok: true, text: `EKRAN: ekran · zrzut 1280×800 px\nNA WIERZCHU: Brave\nELEMENTY aktywnego okna:\n[1] button „Do koszyka” · 384,420 (krok ${n})`, data: { images: [`shot_full${n}`], thumb: `shot_small${n}`, head: "EKRAN: ekran · zrzut 1280×800 px\nNA WIERZCHU: Brave" } };
    },
    submit: async () => ({ ok: true, state: "succeeded", parts: [{ name: "desktop.click", ok: true, text: "Klik w (384, 420)." }] }),
  };
  type Part = string | { kind: string; data: Buffer };
  const seen: { history: { role: string; parts?: Part[] }[]; tailParts?: Part[] }[] = [];
  const llm = {
    stream: async (_sys: string, history: { role: string; parts?: Part[] }[], say: (d: string) => void, o: { tailParts?: Part[] }) => {
      seen.push({ history: structuredClone(history), tailParts: o.tailParts });
      const text = seen.length === 1 ? '<nativeapi><desktop.click x="384" y="420"/>' : "Dodane do koszyka.";
      say(text);
      return { text, usage: { input: 1, output: 1 }, stopReason: "end_turn" };
    },
  };
  const events: string[] = [];
  const runner = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: (name: string) => void events.push(name) }, llm, link, store, shotsDir: dir, caps: () => ({ vision: true }), desktop: () => true, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  assert.equal(await runner.respond("typed"), "Dodane do koszyka.");
  assert.equal(seen.length, 2);
  assert.deepEqual(calls, [{ name: "desktop.observe", args: { thumb: "640" } }, { name: "desktop.observe", args: { thumb: "640" } }]);
  // aktualny ekran: nagłówek, pełny obraz, elementy — za punktem cache, osobno w każdym kroku
  const text = (p: Part[]) => p.filter((x): x is string => typeof x === "string").join("\n");
  const images = (p: Part[]) => p.flatMap((x) => (typeof x === "string" ? [] : [Buffer.from(x.data).toString()]));
  for (const [i, s] of seen.entries()) {
    assert.match(text(s.tailParts!), /^AKTUALNY EKRAN \(\d\d:\d\d:\d\d\)/);
    assert.match(text(s.tailParts!), new RegExp(`Do koszyka” · 384,420 \\(krok ${i + 1}\\)`));
    assert.deepEqual(images(s.tailParts!), [`FULL${i + 1}`]);
  }
  // historia: tylko miniatury i nagłówki (bez listy elementów), a to, co model widział w kroku 1, w kroku 2 jest bajt w bajt takie samo
  const flat = (h: { role: string; parts?: Part[] }[]) => h.flatMap((t) => (t.parts ?? []).map((p) => `${t.role}:${typeof p === "string" ? p : `<${Buffer.from(p.data).toString()}>`}`));
  const h1 = flat(seen[0]!.history);
  const h2 = flat(seen[1]!.history);
  assert.deepEqual(h2.slice(0, h1.length), h1);
  assert.deepEqual(h2.filter((x) => /^user:<[A-Z]+\d>$/.test(x)), ["user:<SMALL1>", "user:<SMALL2>"]);
  assert.doesNotMatch(h2.join("\n"), /ELEMENTY|FULL/);
  assert.match(h2.join("\n"), /\[ekran o \d\d:\d\d:\d\d — wcześniejszy, miniatura do porównania\]\nEKRAN: ekran/);
  assert.equal(rows.filter((r) => r.role === "tool" && r.meta?.includes('"screen"')).length, 2);
  assert.equal(events.filter((e) => e === "desktop.screen").length, 2);

  // okno miniatur przesuwa się skokami (co 4), nie o jedną na krok — inaczej cache historii nie trafiałby nigdy
  const shown = async (count: number) => {
    while (rows.filter((r) => r.meta && JSON.parse(r.meta).screen).length < count) {
      const k = rows.length;
      writeFileSync(join(dir, `shot_t${k}.jpg`), `T${k}`);
      add("tool", "sima", "[ekran]", { screen: { thumb: `shot_t${k}` } });
    }
    return runner.history().flatMap((t) => (t.parts ?? []).filter((p) => typeof p !== "string")).length;
  };
  assert.deepEqual([await shown(8), await shown(9), await shown(12), await shown(13)], [8, 5, 8, 5]);

  // most niedostępny → notka zamiast ekranu, bez wiersza w historii
  const off = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm, link: { call: async () => ({ ok: false, status: "unavailable", text: "Aplikacja simbot nie działa." }) }, store, desktop: () => true, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  const before = rows.length;
  seen.length = 1; // następna odpowiedź modelu bez bloku
  await off.respond("typed");
  assert.match(text(seen[1]!.tailParts!), /^AKTUALNY EKRAN: niedostępny — Aplikacja simbot nie działa\./);
  assert.equal(rows.length, before + 1); // tylko odpowiedź sima

  // stop: anulowane zadanie kończy turę w trybie pulpitu (sim nie dostaje głosu, więc nie wyśle następnego bloku);
  // cancel() w trakcie zadania anuluje je w agencie i przerywa turę; po skończonym zadaniu Esc znów przerywa myślenie
  const control: string[] = [];
  let release!: (r: unknown) => void;
  const slow = { ...link, control: async (id: string, op: string) => (control.push(`${op}:${id}`), release({ ok: false, state: "cancelled", parts: [] }), {}), submit: (_b: unknown, _s: string, _a: string, onId: (id: string) => void) => (onId("task_1"), new Promise((r) => (release = r))) };
  const stopper = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm, link: slow, store, desktop: () => true, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  seen.length = 0; // pierwsza odpowiedź modelu znów z blokiem desktop.click
  const turn = stopper.respond("typed");
  while (!stopper.activeTaskId) await new Promise((r) => setTimeout(r, 5));
  assert.equal(stopper.interrupt(), true); // Esc nie rusza zadania w toku
  stopper.cancel();
  await turn;
  assert.deepEqual(control, ["cancel:task_1"]);
  assert.equal(seen.length, 1); // po stopie model nie został zawołany drugi raz
  assert.equal(stopper.activeTaskId, null);
  // „Anuluj” na samej karcie zadania (bez stop): w trybie pulpitu też koniec tury
  const carded = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm, link: { ...link, submit: async () => ({ ok: false, state: "cancelled", parts: [] }) }, store, desktop: () => true, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  seen.length = 0;
  await carded.respond("typed");
  assert.equal(seen.length, 1);
  // poza trybem pulpitu sim po anulowaniu mówi, co zdążył zrobić (jak dawniej)
  const plain = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm, link: { ...link, submit: async () => ({ ok: false, state: "cancelled", parts: [] }) }, store, desktop: () => false, system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  seen.length = 0;
  await plain.respond("typed");
  assert.equal(seen.length, 2);

  // sim sam wchodzi w tryb (desktop.enter) i wychodzi (desktop.exit) w jednej turze: zrzuty tylko między nimi, kontekst rozmowy odświeżony
  let mode = false;
  const flips: boolean[] = [];
  const script = ['<nativeapi><desktop.enter/>', '<nativeapi><desktop.click x="1" y="1"/>', "<nativeapi><desktop.exit/>", "Zrobione."];
  const steps: { extra: string; screen: boolean }[] = [];
  const llm2 = { stream: async (_s: string, _h: unknown, say: (d: string) => void, o: { systemExtra?: string; tailParts?: unknown[] }) => (steps.push({ extra: o.systemExtra ?? "", screen: !!o.tailParts?.length }), say(script[steps.length - 1]!), { text: script[steps.length - 1]!, usage: { input: 1, output: 1 }, stopReason: "end_turn" }) };
  const link2 = { ...link, submit: async (b: { calls: { name: string }[] }) => ({ ok: true, state: "succeeded", parts: b.calls.map((c) => ({ name: c.name, ok: true, text: "ok" })) }) };
  const self = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm: llm2, link: link2, store, desktop: () => mode, onDesktop: (on: boolean) => (flips.push(on), (mode = on)), system: () => "SYS", context: () => (mode ? "PULPIT" : "APKA"), voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  assert.equal(await self.respond("typed"), "Zrobione.");
  assert.deepEqual(flips, [true, false]);
  assert.deepEqual(steps, [{ extra: "APKA", screen: false }, { extra: "PULPIT", screen: true }, { extra: "PULPIT", screen: true }, { extra: "APKA", screen: false }]);
  // odmowa usera (ok=false) nie zmienia trybu
  const denied = new BotRunner({ sessionId: "s", bot: "sima", bus: { emit: () => {} }, llm: { stream: async (_s: string, _h: unknown, say: (d: string) => void) => { const t = flips.length++ === 2 ? '<nativeapi><desktop.enter confirm="true"/>' : "Ok, nie ruszam."; say(t); return { text: t, usage: { input: 1, output: 1 }, stopReason: "end_turn" }; } }, link: { ...link, submit: async () => ({ ok: false, state: "succeeded", parts: [{ name: "desktop.enter", ok: false, status: "denied", text: "nie" }] }) }, store, desktop: () => mode, onDesktop: () => assert.fail("tryb nie może się zmienić"), system: () => "SYS", context: () => "CTX", voice: () => "", reply: () => ({ maxTokens: 100 }) } as never);
  await denied.respond("typed");

  // prompt: zasady i narzędzia tylko w trybie pulpitu, bez desktop.observe; poza trybem ani słowa
  const conv = (desktop: boolean) => conversationPrompt({ bot: "sima", members: [{ name: "sima", description: "" }], user: { ...DEFAULT_USER, name: "Kacper" }, desktop });
  assert.match(conv(true), /## Tryb pulpitu[\s\S]*<desktop\.click x=[\s\S]*<desktop\.type /);
  assert.doesNotMatch(conv(true), /<desktop\.observe|<desktop\.enter/);
  assert.match(conv(true), /<desktop\.exit\/> — koniec pracy[\s\S]*włączył Kacper \(pisze z widgetu\)/);
  assert.match(conversationPrompt({ bot: "sima", members: [{ name: "sima", description: "" }], user: { ...DEFAULT_USER, name: "Kacper" }, desktop: true, desktopBy: "sim" }), /włączyłeś sam \(desktop\.enter\)/);
  assert.doesNotMatch(conv(false), /desktop\.|Tryb pulpitu/);
  rmSync(dir, { recursive: true, force: true });
});

await test("understand: prośba = ostatnia wiadomość usera w całości; historia przed nią bez wyników narzędzi, sim bez bloku <nativeapi>", () => {
  const long = "Zaktualizuj slider na stronie. ".repeat(100);
  const i = understandInput({
    ...base,
    messages: [
      msg("user", "Kacper", "mamy kanał quak na YT"),
      msg("assistant", "sima", "Ok, sprawdzę.\n<nativeapi><web.query>quak</web.query></nativeapi>", { spoken: "Ok, sprawdzę." }),
      msg("tool", "sima", "<nativeresult name=\"web.query\">dużo treści</nativeresult>"),
      msg("assistant", "sima", "Kanał ma 40 filmów.\n<nativeapi><x/></nativeapi>"),
      msg("user", "Kacper", long),
    ],
  });
  assert.equal(i.request, long.trim());
  assert.deepEqual(i.history, [{ who: "Kacper", text: "mamy kanał quak na YT" }, { who: "@sima", text: "Ok, sprawdzę." }, { who: "@sima", text: "Kanał ma 40 filmów." }]);
  assert.ok(i.history.length <= UNDERSTAND.historyMessages);
});

await test("understand: materiał dla modelu ma tylko niepuste sekcje (pamięć, umiejętności, pliki, podpowiedź)", () => {
  const i = understandInput({ ...base, hint: "chodzi o slider", memory: { user: ["Kacper ma stronę quak.com.pl"], sim: [] }, skills: [{ name: "deploy", description: "jak wdrażać stronę" }], files: ["raport.pdf"], messages: [msg("user", "Kacper", "zrób update")] });
  const m = understandMaterial(i);
  assert.match(m, /## Prośba \(Kacper, ostatnia wiadomość, w całości\)\nzrób update/);
  assert.match(m, /## Podpowiedź sima @sima, na czym się skupić\nchodzi o slider/);
  assert.match(m, /## Co wiadomo o Kacper \(pamięć\)\n- Kacper ma stronę quak\.com\.pl/);
  assert.match(m, /- deploy — jak wdrażać stronę/);
  assert.match(m, /- raport\.pdf/);
  assert.ok(!/Notatki z pracy|Wcześniej w rozmowie|Ostatnie wiadomości/.test(m));
});

await test("understand: normalizacja — snake_case, zły status → ready, pytania tylko przy niejasności, niejasność bez pytań → pytania z NIEPEWNE", () => {
  const i = understandInput({ ...base, messages: [msg("user", "Kacper", "podmień video na stronie")] });
  const a = normalizeUnderstanding({ status: "ready", intent: "nowe video na stronie", desired_outcome: "slider pokazuje najnowsze video", questions: ["po co?"], constraints: ["nie ruszaj menu", 5, ""] }, i);
  assert.equal(a.status, "ready");
  assert.equal(a.desiredOutcome, "slider pokazuje najnowsze video");
  assert.deepEqual(a.questions, []);
  assert.deepEqual(a.constraints, ["nie ruszaj menu"]);
  assert.equal(normalizeUnderstanding({ status: "whatever" }, i).status, "ready");
  const b = normalizeUnderstanding({ status: "needs_clarification", uncertainties: ["który kanał"] }, i);
  assert.equal(b.status, "needs_clarification");
  assert.deepEqual(b.questions, ["który kanał?"]);
  assert.equal(b.intent, "podmień video na stronie", "brak intencji → prośba");
  assert.equal(normalizeUnderstanding({ status: "ambiguous" }, i).status, "ready", "niejasność bez pytań i niepewności nic nie daje simowi");
});

await test("understand: raport dla sima — sekcje, a DALEJ zależy od statusu (needs_clarification = nie planuj, pytaj)", () => {
  const i = understandInput({ ...base, messages: [msg("user", "Kacper", "x")] });
  const ready = understandingText(normalizeUnderstanding({ status: "ready", intent: "a", desired_outcome: "b", assumptions: ["c"] }, i));
  assert.match(ready, /^STATUS: ready\nINTERPRETACJA: a\nINTENCJA: a\nSTAN DOCELOWY: b\nZAŁOŻENIA \(nie fakty\):\n- c\nDALEJ: jeśli do STANU DOCELOWEGO wystarczy Twoja wiedza i materiał od usera .* odpowiadaj od razu, bez narzędzi\. Inaczej zaplanuj/);
  const ask = understandingText(normalizeUnderstanding({ status: "needs_clarification", intent: "a", questions: ["Które konto?"] }, i));
  assert.match(ask, /PYTANIA DO USERA:\n- Które konto\?\nDALEJ: NIE planuj/);
});

await test("understand: mock (bez modelu) i błąd modelu → wynik dla sima zamiast wyjątku", async () => {
  const input = (msgs: MessageRow[]) => () => understandInput({ ...base, messages: msgs });
  assert.equal(mockUnderstanding(understandInput({ ...base, messages: [msg("user", "Kacper", "zrób to")] })).status, "needs_clarification");
  const mock = createLlm({ chatModel: "x", executorModel: "x", mock: true });
  const r = await runUnderstand(mock, { name: "understand", args: { _: "" } }, input([msg("user", "Kacper", "przygotuj listę nowych video z kanału quak na stronę")]));
  assert.ok(r.ok && r.understanding?.status === "ready");
  assert.match(r.text, /^<nativeresult name="understand" ok="true" status="ready">\nSTATUS: ready/);
  const broken = { mock: false, json: async () => { throw new Error("model nie oddał JSON-a"); }, stream: async () => ({ text: "", stopReason: null, usage: { input: 0, output: 0 } }) } as LlmAdapter;
  const e = await runUnderstand(broken, { name: "understand", args: { _: "" } }, input([msg("user", "Kacper", "coś")]));
  assert.equal(e.ok, false);
  assert.match(e.text, /ok="false"[^>]*>\nNie udało się ustalić znaczenia zadania \(model nie oddał JSON-a\)/);
});

await test("understand: <understand /> i <understand>podpowiedź</understand> parsują się jako wywołanie lokalnego narzędzia", () => {
  assert.deepEqual(parseNativeBlock("\n  <understand />\n"), { kind: "direct", calls: [{ name: "understand", args: { _: "" } }] });
  assert.deepEqual(parseNativeBlock("<understand>chodzi o slider</understand>"), { kind: "direct", calls: [{ name: "understand", args: { _: "chodzi o slider" } }] });
});

await test("understand: mock sima woła <understand />, a po wyniku odpowiada interpretacją albo pytaniem", async () => {
  const llm = createLlm({ chatModel: "x", executorModel: "x", mock: true });
  const say = async (content: string) => (await llm.stream("", [{ role: "user", content }], () => {})).text;
  assert.match(await say("przygotuj nową sekcję na stronie"), /<nativeapi>\n {2}<understand \/>/);
  const ready = (await runUnderstand(llm, { name: "understand", args: { _: "" } }, () => understandInput({ ...base, messages: [msg("user", "Kacper", "przygotuj nową sekcję z video na stronie")] }))).text;
  assert.match(await say(ready), /^Rozumiem tak: Chodzi o: przygotuj nową sekcję/);
  const ask = (await runUnderstand(llm, { name: "understand", args: { _: "" } }, () => understandInput({ ...base, messages: [msg("user", "Kacper", "zrób to")] }))).text;
  assert.match(await say(ask), /^Zanim zacznę: Co dokładnie mam zrobić/);
});

await test("messages: numer klatki (najnowsza / najstarsza tylko przy kilku), brakująca klatka, opis pliku, wskazany folder", () => {
  assert.equal(texts.shot.numbered(1, 1, "s1"), "[obraz 1 z 1: s1]");
  assert.deepEqual([1, 2, 3].map((n) => texts.shot.numbered(n, 3, "s")), ["[obraz 1 z 3 — najstarszy z widocznych: s]", "[obraz 2 z 3: s]", "[obraz 3 z 3 — najnowszy: s]"]);
  assert.equal(texts.shot.missing("s1", "gone"), "[obraz z narzędzia: s1 — plik zniknął]");
  assert.equal(texts.shot.missing("s1", "old"), "[obraz z narzędzia: s1 — starszy, już nie w kontekście]");
  assert.equal(texts.files.describe({ kind: "image", size: 2048, w: 64, h: 32 }), "obraz 64×32, 2 KB");
  assert.equal(texts.files.describe({ kind: "text", size: 3 * 1024 * 1024, lines: 10 }), "tekst, 10 linii, 3.0 MB");
  assert.equal(texts.scope.now([texts.scope.ref("szkice", "dir", 3), texts.scope.ref("plan.md", "file", 1)].join(", ")), "[user wskazał: @[szkice] (folder, 3 pl.), @[plan.md] (plik) — treść poniżej, w miarę budżetu]");
});

await test("limit odpowiedzi: env jako start, zmiana z UI działa od razu, null wraca do env, limit przycięty do modelu", () => {
  const db = new Map<string, unknown>();
  const store = { getSetting: <T,>(k: string, f: T) => (db.has(k) ? (db.get(k) as T) : f), setSetting: (k: string, v: unknown) => void db.set(k, v) };
  const llm = createLlm({ chatModel: "claude-sonnet-5-5", executorModel: "x", mock: true, ollamaNumCtx: 16384 });
  const r = new ReplySettings(store, llm, { maxTokens: 100_000, thinking: true });
  assert.deepEqual(r.view(), { maxTokens: 100_000, thinking: true, cap: 124_000, reserve: 4000, env: { maxTokens: 100_000, thinking: true }, changed: false });
  r.update({ maxTokens: 8000 });
  assert.deepEqual(r.current(), { maxTokens: 8000, thinking: true });
  r.update({ thinking: false });
  assert.deepEqual([r.view().maxTokens, r.view().cap, r.view().changed], [8000, 128_000, true]);
  assert.throws(() => r.update({ maxTokens: 5 }));
  assert.throws(() => r.update({ maxTokens: 1.5 }));
  assert.equal(r.update({ maxTokens: null, thinking: null }).changed, false);
  llm.select({ chat: { provider: "ollama", model: "gemma3", ctx: 131_072 } });
  assert.equal(llm.caps("chat").ctx, 16384, "kontekst Ollamy = num_ctx, nie maksimum modelu");
  assert.deepEqual([r.view().maxTokens, r.current().maxTokens], [100_000, 16384], "ustawienie zostaje, do modelu idzie przycięte");
  llm.select({ chat: { provider: "anthropic", model: "claude-opus-5-5", ctx: 200_000 } });
  assert.deepEqual([llm.caps("chat").ctx, llm.caps("chat").thinking], [1_000_000, "always"], "stary zapisany wybór nie trzyma starych limitów");
});

await test("ucięta odpowiedź: limit albo kontekst (Ollama); zużycie z zapisem do cache jako nowe wejście; mock tnie na limicie", async () => {
  const u = { input: 10, output: 50, cacheRead: 100, cacheWrite: 5 };
  assert.deepEqual(usageView(u), { cache: 100, fresh: 15, output: 50 });
  assert.equal(usageView({ input: 0, output: 0 }), undefined);
  const local = { provider: "ollama" as const, model: "g", vision: false, thinking: "none" as const, mock: false };
  assert.equal(cutOf("end_turn", u, 50), undefined);
  assert.deepEqual(cutOf("max_tokens", u, 50), { limit: 50, reason: "limit" });
  assert.deepEqual(cutOf("max_tokens", u, 4000, local), { limit: 4000, reason: "context" });
  const llm = createLlm({ chatModel: "x", executorModel: "x", mock: true });
  const r = await llm.stream("", [{ role: "user", content: "abc ".repeat(20) }], () => {}, { maxTokens: 5 });
  assert.equal(r.stopReason, "max_tokens");
  assert.equal(r.usage.output, 5);
});

await test("sprzątanie tasków: bez końca i nieznany agentowi → task.failed (przerwane); skończony w agencie → jego koniec; pracujący → zostaje", async () => {
  const ev = (type: string, task_id: string | null, at = "2026-12-06T10:00:00.000Z") => ({ type, task_id, at });
  const events = [
    ev("task.enqueued", "t1"), ev("task.started", "t1"), ev("plan.started", "t1"), // serwer padł w trakcie
    ev("task.enqueued", "t2"), ev("task.succeeded", "t2"), ev("tool.result", "t2"), // skończony — tool.result po końcu nie otwiera
    ev("task.enqueued", "t3"), // agent mówi: cancelled
    ev("task.enqueued", "t4", "2026-12-06T12:00:00.000Z"), // świeży, agent nie odpowiada → zostaje
    ev("task.enqueued", "t5"), // agent: running → zostaje
    ev("user.text", null),
  ];
  assert.deepEqual([...openTasks(events).keys()], ["t1", "t3", "t4", "t5"]);
  const added: [string, unknown, string | undefined][] = [];
  const state: Record<string, string | null> = { t1: "missing", t3: "cancelled", t4: null, t5: "running" };
  const n = await reconcileTasks("s", { events: () => events, addEvent: (_s, type, data, taskId) => void added.push([type, data, taskId]), taskState: async (id) => state[id] ?? null, startedAt: "2026-12-06T11:00:00.000Z" });
  assert.equal(n, 2);
  assert.deepEqual(added.map(([t, , id]) => `${id}:${t}`).sort(), ["t1:task.failed", "t3:task.cancelled"]);
  assert.equal((added.find(([, , id]) => id === "t1")![1] as { error: string }).error, INTERRUPTED);
  // stary task, agent nie odpowiada (np. padł razem z chatem) → też przerwany
  const added2: string[] = [];
  await reconcileTasks("s", { events: () => [ev("task.started", "t9")], addEvent: (_s, type) => void added2.push(type), taskState: async () => null, startedAt: "2026-12-06T11:00:00.000Z" });
  assert.deepEqual(added2, ["task.failed"]);
});

// ───────── pliki rozmowy: wspólny korzeń (własny folder usera) i obserwowanie zmian ─────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "qwe-files-")));
try {
  const root = join(tmp, "projekt");
  const outside = join(tmp, "poza");
  mkdirSync(join(root, "src", "app"), { recursive: true });
  mkdirSync(join(root, "node_modules", "lib"), { recursive: true });
  mkdirSync(join(root, ".git"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(root, ".env.example"), "A=1\n");
  writeFileSync(join(root, "src", "app", "[id].tsx"), "export {}\n");
  writeFileSync(join(root, "node_modules", "lib", "index.js"), "x\n");
  writeFileSync(join(outside, "sekret.txt"), "nie dla sima\n");
  symlinkSync(outside, join(root, "wyjscie"));

  await test("pliki: nazwy z folderu usera zostają (kropka, nawiasy), „..” nie wychodzi poza korzeń", () => {
    assert.equal(cleanRel("src/app/[id].tsx"), "src/app/[id].tsx");
    assert.equal(cleanRel("../../etc/./passwd"), "etc/passwd");
    assert.equal(fileInfo(root, ".env.example")?.kind, "text");
    assert.equal(fileInfo(root, "src/app/[id].tsx")?.lines, 2);
    assert.equal(readFile(root, "../poza/sekret.txt"), null);
  });
  await test("pliki: spis pokazuje node_modules jako folder, ale do środka nie wchodzi; .git i dowiązanie na zewnątrz niewidoczne", () => {
    const top = listDir(root)!.map((e) => e.name);
    assert.deepEqual(top, ["node_modules", "src", ".env.example"]);
    const all = listAll(root).map((e) => e.path);
    assert.ok(all.includes("src/app/[id].tsx"));
    assert.ok(!all.some((p) => p.startsWith("node_modules/")));
    assert.equal(listDir(root, "wyjscie"), null);
    assert.equal(readFile(root, "wyjscie/sekret.txt"), null);
  });
  await test("pliki: zapis, przeniesienie i usuwanie przez dowiązanie poza korzeń są odrzucane", () => {
    assert.throws(() => saveFile(root, "a.txt", Buffer.from("x"), "wyjscie"), /poza miejsce pracy/);
    assert.throws(() => makeDir(root, "wyjscie", "nowy"), /poza miejsce pracy/);
    assert.throws(() => movePath(root, ".env.example", "wyjscie/env"), /poza miejsce pracy/);
    assert.throws(() => removePaths(root, ["wyjscie/sekret.txt"]), /poza miejsce pracy/);
    assert.ok(existsSync(join(outside, "sekret.txt")));
    assert.equal(saveFile(root, "notatka.md", Buffer.from("# hej\n"), "src").name, "src/notatka.md");
    assert.equal(removePaths(root, ["src/notatka.md"]), 1);
  });
  await test("pliki: załącznik sprzed zmiany miejsca czytany z folderu rozmowy (fallback)", () => {
    const conv = join(tmp, "rozmowa");
    mkdirSync(conv);
    writeFileSync(join(conv, "stary.txt"), "stara treść\n");
    const caps = { provider: "anthropic", vision: true } as never;
    const parts = fileParts(root, ["stary.txt", ".env.example", "brak.txt"], caps, true, 10_000, conv).join("\n");
    assert.match(parts, /stara treść/);
    assert.match(parts, /A=1/);
    assert.match(parts, /nie ma już w plikach rozmowy: brak\.txt/);
  });
  await test("watcher: zmiana na dysku → files.changed z folderem; node_modules pomijane; retarget → reset; po release cisza", async () => {
    const got: { dirs: string[]; all?: boolean; reset?: boolean }[] = [];
    let where = root;
    const w = new FilesWatch(() => where, (_sid, p) => void got.push(p), 60);
    const until = async (ok: () => boolean) => { for (let i = 0; i < 60 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); };
    w.retain("s");
    await new Promise((r) => setTimeout(r, 200)); // FSEvents potrzebuje chwili na start
    writeFileSync(join(root, "node_modules", "lib", "b.js"), "y\n");
    writeFileSync(join(root, "src", "nowy.ts"), "export {}\n");
    await until(() => got.length > 0);
    assert.ok(got.length > 0, "brak zdarzenia z watchera");
    const dirs = got.flatMap((g) => g.dirs);
    assert.ok(dirs.includes("src"), `foldery: ${dirs.join(",")}`);
    assert.ok(!dirs.some((d) => d.startsWith("node_modules")));
    const other = join(tmp, "inny");
    mkdirSync(other);
    where = other;
    got.length = 0;
    w.retarget("s");
    assert.deepEqual(got[0], { dirs: [""], all: true, reset: true });
    got.length = 0;
    writeFileSync(join(other, "x.txt"), "1\n");
    await until(() => got.length > 0);
    assert.deepEqual(got[0]?.dirs, [""]);
    w.release("s");
    got.length = 0;
    writeFileSync(join(other, "y.txt"), "2\n");
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(got.length, 0);
    w.closeAll();
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

await test("kolorowanie: treść co do znaku ta sama, HTML bezpieczny, heredok w języku pliku, nieznany język bez kolorów", async () => {
  const url = new URL("../public/ui/highlight.js", import.meta.url).href;
  const { highlight, shell, langOf } = (await import(url)) as { highlight(code: string, lang: string, o?: { live?: boolean }): string; shell(command: string): string; langOf(name: string): string };
  const text = (html: string) => html.replace(/<\/?span[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  const evil = 'const a = "<img src=x onerror=alert(1)>"; // &lt; </span><script>';
  for (const lang of ["js", "rust", "zig", "python", "html", "dockerfile", "toml", "", "brak-takiego"]) for (const live of [false, true]) {
    const code = `${evil}\nfn main() {}\n  x = 'ą'`;
    const html = highlight(code, lang, { live });
    assert.equal(text(html), code);
    assert.doesNotMatch(html, /<(?!\/?span)/);
  }
  assert.equal(highlight("let a = 1 < 2", "brak-takiego"), "let a = 1 &lt; 2");
  assert.match(highlight("pub fn main() !void {}", "zig"), /hljs-keyword">pub<.*title function_">main</);

  const commands = [
    "cat > gmo.py <<'PY'\nimport math\n\ndef prof(t):\n    return '<b>'\nPY\npython3 gmo.py && ls -l | head",
    "cat <<A > a.js; cat <<-B > b.html\nconst x = 1\nA\n\t<p>hej</p>\n\tB\necho ok",
    "python3 - <<EOF\nEOF", "echo $((1<<x))\necho 2", "cat <<EOF\nurwane", "grep x <<< \"$y\"", "",
  ];
  for (const c of commands) { assert.equal(text(shell(c)), c); assert.doesNotMatch(shell(c), /<(?!\/?span)/); }
  assert.match(shell(commands[0]!), /hljs-keyword">def</);
  assert.match(shell(commands[1]!), /hljs-keyword">const<[^]*hljs-name">p</);
  assert.match(shell("cd app && python3 - <<EOF\nimport os\nEOF"), /hljs-keyword">import</);
  assert.deepEqual(["src/a.TS", "Dockerfile", ".env.local", "Makefile", "rysunek.svg", "LICENSE", "a.xyz"].map(langOf), ["ts", "dockerfile", "ini", "makefile", "svg", "", ""]);
});

await test("mcp: zapis odpowiada od razu stanem „connecting”, wynik przychodzi z agenta; agent nie wstał → błąd z powodem", async () => {
  const { registerMcpRoutes } = await import("./mcp.js");
  const { EventBus, Router } = await import("@qwe/core");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  type Lobby = Parameters<typeof registerMcpRoutes>[1]["lobby"];
  const dataDir = mkdtempSync(join(tmpdir(), "qwe-chat-mcp-"));
  const lobby = new EventBus() as Lobby;
  let release = () => {};
  const agent = new Router();
  agent.post("/api/mcp/reload", (_q, res) => void (release = () => res.end("{}")));
  agent.get("/api/mcp", (_q, res) => void res.end(JSON.stringify({ servers: [{ name: "x", state: "connected" }] })));
  agent.post("/api/mcp/check", (_q, res) => void res.end(JSON.stringify({ servers: [{ name: "x", state: "error", error: "HTTP 401", denied: true }] })));
  const agentSrv = agent.listen(0, "127.0.0.1");
  await new Promise<void>((r) => (agentSrv.listening ? r() : agentSrv.once("listening", r)));
  const portOf = (s: typeof agentSrv) => (s.address() as { port: number }).port;
  let broken = false;
  const link = { get status() { return broken ? ("down" as const) : ("up" as const); }, url: `http://127.0.0.1:${portOf(agentSrv)}`, ensure: async () => { if (broken) throw new Error("agent nie wstał"); } };
  let access: unknown[] = [];
  const bots = { list: () => [], invalidatePrompts() {}, setMcpAccess(...a: unknown[]) { access = a; } } as unknown as Parameters<typeof registerMcpRoutes>[1]["bots"];
  const chat = new Router();
  registerMcpRoutes(chat, { dataDir, bots, link, lobby, log() {} });
  const srv = chat.listen(0, "127.0.0.1");
  await new Promise<void>((r) => (srv.listening ? r() : srv.once("listening", r)));
  const url = `http://127.0.0.1:${portOf(srv)}/api/mcp`;
  type S = { state: string; error?: string };
  const get = async () => ((await (await fetch(url)).json()) as { servers: S[] }).servers[0]!;
  const put = async () => ((await (await fetch(`${url}/x`, { method: "PUT", body: JSON.stringify({ config: { url: "http://127.0.0.1:9/mcp" } }) })).json()) as { server: S }).server;
  try {
    assert.equal((await put()).state, "connecting"); // agent jeszcze nie odpowiedział na reload
    assert.equal((await get()).state, "connecting"); // „connected” od agenta to stan sprzed zmiany
    lobby.emit("mcp.status", { name: "x", state: "connected" });
    assert.equal((await get()).state, "connected");
    release();
    // samo { sims }: zmienia dostęp, nie łączy od nowa i nie rusza konfiguracji
    const only = (await (await fetch(`${url}/x`, { method: "PUT", body: JSON.stringify({ sims: ["sima"] }) })).json()) as { server: S };
    assert.deepEqual([only.server.state, access], ["connected", ["x", ["sima"]]]);
    assert.equal((await fetch(`${url}/brak`, { method: "PUT", body: JSON.stringify({ sims: [] }) })).status, 404);
    // check: pyta agenta o żywe serwery; stan i „denied” idą do UI
    const checked = (await (await fetch(`${url}/check`, { method: "POST" })).json()) as { servers: (S & { denied: boolean })[] };
    assert.deepEqual([checked.servers[0]!.state, checked.servers[0]!.denied], ["error", true]);
    broken = true;
    const done = new Promise<{ state: string }>((r) => lobby.on("mcp.status", r));
    assert.equal((await put()).state, "connecting");
    assert.equal((await done).state, "error");
    assert.deepEqual([(await get()).state, (await get()).error], ["error", "agent nie wstał"]);
  } finally {
    release();
    srv.close(); srv.closeAllConnections();
    agentSrv.close(); agentSrv.closeAllConnections();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

console.log(`chat: ${passed} testów OK`);
