// pnpm --filter @qwe/core test — bez API: parser, plan executor, json, command router.
import assert from "node:assert/strict";
import { ToolStreamParser, parseNativeBlock, withClosedTag } from "./nativeapi.js";
import { executePlan, validatePlan } from "./plan.js";
import { extractJson, toMessages } from "./llm.js";
import { toOllamaMessages } from "./ollama.js";
import { lexXml, elements } from "./lexer.js";
import { dataValue, splitRunGoal, subagentContext, understandingBrief } from "./subagent.js";
import { matchVoiceCommand, containsPhrase } from "./text.js";
import { markMentions, parseMentions, resolveTargets, tagMentions, userSlug, voiceAddress } from "./mentions.js";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  console.log(`  ✓ ${name}`);
  n++;
};

await test("stream parser: tekst przed tagiem leci na bieżąco, blok po", () => {
  const out: string[] = [];
  const p = new ToolStreamParser((d) => out.push(d));
  for (const d of ["Spoko, ", "sprawdzę. <", "nativeapi><web.query>bilet", " ZTM</web.query></nativeapi>"]) p.push(d);
  const b = p.finish();
  assert.equal(out.join(""), "Spoko, sprawdzę. ");
  assert.deepEqual(b, { kind: "direct", calls: [{ name: "web.query", args: { _: "bilet ZTM" } }] });
});

await test("stream parser: '<' w zwykłym tekście nie blokuje", () => {
  const out: string[] = [];
  const p = new ToolStreamParser((d) => out.push(d));
  p.push("a < b, ");
  p.push("czyli mniej.");
  assert.equal(p.finish(), null);
  assert.equal(out.join(""), "a < b, czyli mniej.");
});

await test("plan: tag = nazwa toola, id/after, '*' = wszystko wcześniej", () => {
  const b = parseNativeBlock(`<plan>
    <web.query id="s1">playwright docs</web.query>
    <web.query id="s2">playwright github</web.query>
    <computer.run id="c1" after="s1 s2">Otwórz dokumentację.</computer.run>
    <web.query after="*">x</web.query>
  </plan></nativeapi>`);
  assert.equal(b?.kind, "plan");
  if (b?.kind !== "plan") return;
  assert.equal(b.steps.length, 4);
  assert.deepEqual(b.steps[2].after, ["s1", "s2"]);
  assert.deepEqual(b.steps[3].after, ["s1", "s2", "c1"]);
  assert.equal(validatePlan(b.steps), null);
});

await test("plan: niedomknięty tag → bierze do końca", () => {
  const b = parseNativeBlock("<computer.run>Otwórz quak.com.pl i sprawdź podstrony");
  assert.equal(b?.kind, "direct");
  if (b?.kind === "direct") assert.match(b.calls[0].args._, /quak\.com\.pl/);
});

await test("withClosedTag domyka blok urwany stop_sequence", () => {
  assert.match(withClosedTag("x <nativeapi><web.query>q</web.query>"), /<\/nativeapi>$/);
});

await test("executor: niezależne kroki równolegle, zależny czeka, wynik dostępny", async () => {
  const b = parseNativeBlock(`<plan><a id="1">a</a><a id="2">b</a><b id="3" after="1 2">c</b></plan>`);
  if (b?.kind !== "plan") throw new Error("plan");
  const order: string[] = [];
  let concurrent = 0;
  let maxConcurrent = 0;
  const res = await executePlan({
    steps: b.steps,
    signal: new AbortController().signal,
    emit: () => {},
    async run(step, prior) {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((r) => setTimeout(r, 30));
      concurrent--;
      order.push(step.id);
      if (step.id === "3") assert.deepEqual(Object.keys(prior).sort(), ["1", "2"]);
      return { ok: true, text: `ok ${step.id}` };
    },
  });
  assert.equal(maxConcurrent, 2);
  assert.equal(order[2], "3");
  assert.ok(res.every((r) => r.status === "completed"));
});

await test("executor: fail zależności → skipped, plan.failed", async () => {
  const b = parseNativeBlock(`<plan><a id="1">a</a><b id="2" after="1">b</b></plan>`);
  if (b?.kind !== "plan") throw new Error("plan");
  const types: string[] = [];
  const res = await executePlan({
    steps: b.steps,
    signal: new AbortController().signal,
    emit: (t) => types.push(t),
    run: async () => ({ ok: false, text: "nope" }),
  });
  assert.equal(res[1].status, "skipped");
  assert.ok(types.includes("plan.failed"));
});

await test("lexer: gołe atrybuty, komentarze, niedomknięte tagi, '<' w tekście", () => {
  const top = elements(lexXml(`<data yt-list kind='x'>a < b</data><!-- c --><m><u>bez końca`));
  assert.equal(top[0].name, "data");
  assert.deepEqual(top[0].bare, ["yt-list"]);
  assert.equal(top[0].attrs.kind, "x");
  assert.deepEqual(top[0].children, ["a < b"]);
  assert.equal(top.length, 2);
  assert.equal(elements(top[1].children)[0].name, "u");
});

await test("dane: lista → JSON i tekst po jednej pozycji na linię, tekst JSON parsowany, zwykły tekst bez zmian", () => {
  const list = dataValue([{ title: "A", url: "https://x/a" }, { title: "B", url: "https://x/b" }]);
  assert.deepEqual(list.json, [{ title: "A", url: "https://x/a" }, { title: "B", url: "https://x/b" }]);
  assert.equal(list.text, '[\n{"title":"A","url":"https://x/a"},\n{"title":"B","url":"https://x/b"}\n]');
  assert.deepEqual(dataValue(list.text).json, list.json); // tekst slotu z executora wraca jako JSON
  assert.deepEqual(dataValue("[]"), { text: "[]", json: [] });
  assert.deepEqual(dataValue("[nie json"), { text: "[nie json" });
  assert.deepEqual(dataValue(""), { text: "" });
});

await test("plan: subagent w kroku zachowuje <req> i <data> w treści", () => {
  const b = parseNativeBlock(`<plan><web id="s1">Znajdź sklepy.<data id="offers">nazwa, cena</data><req id="r1">3 sklepy</req></web><browser id="s2" after="s1">Sprawdź cenę.</browser></plan>`);
  if (b?.kind !== "plan") throw new Error("plan");
  assert.deepEqual(b.steps.map((s) => [s.name, s.id, s.after]), [["web", "s1", []], ["browser", "s2", ["s1"]]]);
  assert.deepEqual(splitRunGoal(b.steps[0].args._, "web"), { goal: "Znajdź sklepy.", reqs: [{ id: "r1", text: "3 sklepy" }], dataOut: [{ id: "offers", desc: "nazwa, cena" }] });
});

await test("tailParts: kawałki i obrazy za punktem cache, przed tail (Anthropic i Ollama)", () => {
  const img = { kind: "image" as const, data: Buffer.from("X"), mime: "image/jpeg", name: "a.jpg" };
  const m = toMessages([{ role: "user", content: "hej", parts: ["hej"] }], { cacheHistory: true, tailParts: ["EKRAN:", img, "elementy"], tail: "[teraz]" });
  const blocks = m[0]!.content as { type: string; text?: string; cache_control?: unknown }[];
  assert.deepEqual(blocks.map((b) => b.type), ["text", "text", "image", "text", "text"]);
  assert.deepEqual(blocks.map((b) => !!b.cache_control), [true, false, false, false, false]);
  assert.equal(blocks[4]!.text, "[teraz]");
  // po odpowiedzi asystenta ogon jest osobną wiadomością usera
  assert.equal(toMessages([{ role: "user", content: "a" }, { role: "assistant", content: "b" }], { tailParts: [img] }).length, 3);
  const o = toOllamaMessages("SYS", [{ role: "user", content: "hej" }], "[teraz]", ["EKRAN:", img]);
  assert.deepEqual(o[1], { role: "user", content: "hej\n\nEKRAN:\n\n[teraz]", images: [Buffer.from("X").toString("base64")] });
});

await test("extractJson: wyciąga obiekt z gadania modelu", () => {
  assert.deepEqual(extractJson('Jasne:\n```json\n{"action":"click","target":3,"why":"bo \\"tak\\""}\n``` dzięki'), { action: "click", target: 3, why: 'bo "tak"' });
});

await test("command router: frazy sterujące z tolerancją STT, zwykłe zdanie → null", () => {
  assert.equal(matchVoiceCommand("ej zatrzymaj komputer na chwilę"), "pause");
  assert.equal(matchVoiceCommand("ok zalogowałem się"), "resume");
  assert.equal(matchVoiceCommand("przejmuje kontrole"), "take_control");
  assert.equal(matchVoiceCommand("anuluj to zadanie"), "cancel");
  assert.equal(matchVoiceCommand("ile kosztuje bilet"), null);
  assert.equal(matchVoiceCommand("start"), null);
  assert.equal(matchVoiceCommand("no stop stop"), null);
  assert.ok(containsPhrase("pa simlokatorzy", "pa simlokatorzy"));
});

await test("mentions: @sim, @sim.task, @user, nieznany, spoza rozmowy, bez @ → prowadzący", () => {
  const ms = parseMentions("@ksiegowy.task wystaw fakturę, @audytor patrz, mail@x.pl to nie mention, @Kacper?");
  assert.deepEqual(ms.map((m) => [m.name, m.action]), [["ksiegowy", "task"], ["audytor", "ask"], ["kacper", "ask"]]);
  const o = { members: ["ksiegowy"], known: ["ksiegowy", "audytor", "simson"], user: "kacper" };
  const t = resolveTargets("@ksiegowy.task wystaw, @audytor sprawdź, @nikt hej, @kacper", o);
  // @audytor jest znany, ale nie ma go w rozmowie → nie odpowiada (tylko `absent`)
  assert.deepEqual(t.bots, [{ name: "ksiegowy", action: "task", joined: false }]);
  assert.deepEqual(t.absent, ["audytor"]);
  assert.equal(t.userMentioned, true);
  assert.deepEqual(t.unknown, ["nikt"]);
  // user woła tylko kogoś spoza rozmowy → odpowiada prowadzący, a wołany jest w `absent`
  const only = resolveTargets("@audytor zerknij", o);
  assert.deepEqual(only.bots, [{ name: "ksiegowy", action: "ask", joined: false }]);
  assert.deepEqual(only.absent, ["audytor"]);
  assert.deepEqual(resolveTargets("cześć", o).bots, [{ name: "ksiegowy", action: "ask", joined: false }]);
  // adopt (wiadomość usera w chat serverze): wołany spoza rozmowy dołącza i odpowiada sam, bez prowadzącego
  const adopted = resolveTargets("@audytor.task zerknij", { ...o, adopt: true });
  assert.deepEqual(adopted.bots, [{ name: "audytor", action: "task", joined: true }]);
  assert.deepEqual(adopted.absent, []);
  // …ale sim nie wciąga nikogo spoza rozmowy, nawet z adopt
  assert.deepEqual(resolveTargets("@audytor zerknij", { ...o, adopt: true, from: "ksiegowy" }).absent, ["audytor"]);
  // sim pisze: bez @ nikt nie odpowiada, sam siebie nie woła
  assert.deepEqual(resolveTargets("robię @ksiegowy @simson", { ...o, from: "ksiegowy" }).bots, []);
  assert.deepEqual(resolveTargets("Robię. @simson sprawdź", { ...o, members: ["ksiegowy", "simson"], from: "ksiegowy" }).bots, [{ name: "simson", action: "ask", joined: false }]);
  assert.deepEqual(parseMentions("@audytor: sprawdziłem. @kacper potwierdzasz?").map((m) => m.name), ["kacper"]);
  // omawianie funkcji nie woła: `@sim` w kodzie, blok ```, cytat >
  const talk = "Chip `Prowadzi: @ksiegowy` nad polem.\n```\n@audytor sprawdź\n```\n> @simson pisał wcześniej\nA wołam @ksiegowy.task wprost";
  assert.deepEqual(parseMentions(talk).map((m) => [m.name, m.action]), [["ksiegowy", "task"]]);
  assert.equal(talk.slice(parseMentions(talk)[0].index, parseMentions(talk)[0].index + 9), "@ksiegowy");
  assert.deepEqual(resolveTargets("dyskusja o `@audytor` i tyle", { ...o, from: "ksiegowy" }).bots, []);
  assert.equal(resolveTargets("cześć", o).defaulted, true);
  assert.equal(resolveTargets("@ksiegowy cześć", o).defaulted, false);
  // cudzysłów to też omawianie: „@sima → @ksiegowy” (tak księgowy niechcący zawołał Simę)
  assert.deepEqual(parseMentions("linia „@sima → @ksiegowy” w wątku, \"@audytor\" też nie, a @simson tak").map((m) => m.name), ["simson"]);
  // spacja po wzmiance (Enter w autocomplete) nie zmienia wyniku
  assert.deepEqual(resolveTargets("@ksiegowy ", o).bots, resolveTargets("@ksiegowy", o).bots);
  // dwa @ w jednej wiadomości: odpowiadają po kolei, prowadzić będzie pierwszy (session.setLead(bots[0]))
  const two = { ...o, members: ["ksiegowy", "simson"] };
  assert.deepEqual(resolveTargets("@simson test 1 @ksiegowy test 2", two).bots.map((b) => b.name), ["simson", "ksiegowy"]);
  // sim: @ w środku zdania to wzmianka, woła tylko @ na początku zdania/linii/punktu
  const room = { ...o, members: ["ksiegowy", "sima"], known: [...o.known, "sima"], from: "ksiegowy" };
  assert.deepEqual(resolveTargets("Ostatnią wiadomość napisał @sima i nikogo nie zawołał.", room).bots, []);
  assert.deepEqual(resolveTargets("Gotowe. @sima, sprawdź sumy.", room).bots.map((b) => b.name), ["sima"]);
  assert.deepEqual(resolveTargets("Plan:\n- @sima poszukaj kursu", room).bots.map((b) => b.name), ["sima"]);
  assert.deepEqual(resolveTargets("Jasne, przekazuję pałeczkę. **@sima** zamknij", room).bots.map((b) => b.name), ["sima"]);
  // user woła z dowolnego miejsca zdania
  assert.deepEqual(resolveTargets("a teraz niech @ksiegowy policzy", o).bots.map((b) => b.name), ["ksiegowy"]);
  // głos: nazwa sima na początku transkrypcji (też wołacz i „hej”)
  assert.equal(voiceAddress("Księgowy, policz VAT", ["sima", "ksiegowy"]), "ksiegowy");
  assert.equal(voiceAddress("hej Simo co tam", ["sima", "ksiegowy"]), "sima");
  assert.equal(voiceAddress("policz to księgowy", ["sima", "ksiegowy"]), null);
  assert.equal(userSlug("Kacper Walczak"), "kacper");
  assert.equal(userSlug("Łukasz"), "lukasz");
  assert.equal(userSlug(""), "ty");
});

await test("wzmianki jako dane: markMentions → <mention> (simy, user, pliki, ref, rozbrajanie)", () => {
  const known = ["sima", "ksiegowy"];
  const file = (p: string) => (p === "raporty" ? "folder" : p.endsWith(".pdf") ? "file" : null);
  // user: zawołani = calls; plik i folder z folderu rozmowy; nieistniejący plik i nieznany sim zostają tekstem
  const u = "@ksiegowy.task policz @[raporty/q3.pdf] i @[raporty], @nikt, @[brak.txt], pytaj @kacper";
  const um = markMentions(u, { known, user: "kacper", calls: ["ksiegowy"], file });
  assert.deepEqual(um.map((m) => [m.kind, m.id, m.action ?? "", m.ref ?? false]), [["sim", "ksiegowy", "task", false], ["file", "raporty/q3.pdf", "", false], ["folder", "raporty", "", false], ["user", "kacper", "", false]]);
  assert.equal(
    tagMentions(u, um),
    '<mention sim="ksiegowy" action="task">@ksiegowy.task</mention> policz <mention file="raporty/q3.pdf">@[raporty/q3.pdf]</mention> i <mention folder="raporty">@[raporty]</mention>, @nikt, @[brak.txt], pytaj <mention user="kacper">@kacper</mention>',
  );
  // sim: woła tylko @ na początku zdania, w środku zdania to ref; siebie nie oznacza; kod i cytat to nie wzmianki
  const s = "Napisał @sima wcześniej. @ksiegowy, sprawdź. A `@sima` w kodzie i „@ksiegowy” w cudzysłowie.";
  const sm = markMentions(s, { known, user: "kacper", from: "ksiegowy" });
  assert.deepEqual(sm.map((m) => [m.id, m.ref ?? false]), [["sima", true]]);
  assert.match(tagMentions(s, markMentions(s, { known, user: "kacper", from: "sima" })), /<mention sim="ksiegowy">@ksiegowy<\/mention>, sprawdź/);
  // ktoś wpisał znacznik ręcznie — nie udaje wzmianki
  assert.equal(tagMentions('patrz <mention sim="sima">x</mention>', []), 'patrz &lt;mention sim="sima">x&lt;/mention>');
  // przesunięte znaczniki (np. stara meta) — pomijane, tekst zostaje cały
  assert.equal(tagMentions("cześć", [{ kind: "sim", id: "sima", i: 2, n: 5 }]), "cześć");
});

await test("cudzysłów ASCII w wartości atrybutu nie rozsypuje tagu (context=\"…\"QUAK\"…\") — direct parser i lexer", () => {
  const raw = `<computer.run context="na stronie jest player "Apokalipsa z Kacprem" w sekcji "Simlokatorzy"">Sprawdź najnowsze video
  <done_when>podany tytuł</done_when>
  <done_when>podany adres</done_when></computer.run>`;
  const b = parseNativeBlock(raw);
  assert.equal(b?.kind, "direct");
  const calls = b?.kind === "direct" ? b.calls : [];
  assert.deepEqual(calls.map((c) => c.name), ["computer.run"], "jedno narzędzie, nie trzy");
  assert.equal(calls[0].args.context, 'na stronie jest player "Apokalipsa z Kacprem" w sekcji "Simlokatorzy"');
  assert.match(calls[0].args._, /^Sprawdź najnowsze video\s+<done_when>podany tytuł<\/done_when>/);
  // kilka atrybutów i zwykłe przypadki bez zmian
  const two = parseNativeBlock(`<computer.run target="desktop" context="a "b" c">cel</computer.run>`);
  assert.deepEqual(two?.kind === "direct" && two.calls[0].args, { _: "cel", target: "desktop", context: 'a "b" c' });
  const el = elements(lexXml(`<web context="kanał "QUAK" na YT" id="w1">cel</web>`))[0];
  assert.deepEqual(el.attrs, { context: 'kanał "QUAK" na YT', id: "w1" });
  assert.equal(elements(lexXml(`<data id="x" repo-list>opis</data>`))[0].attrs.id, "x");
});

await test("splitRunGoal: <req>, <done_when> i <data> z treści direct calla; cel bez nich", () => {
  const r = splitRunGoal(`Otwórz quak.com.pl i odczytaj video w sliderze.
  <data id="site-video">tytuł i adres video ze slidera</data>
  <req id="r1">odczytany tytuł video</req>
  <done_when>podany adres video</done_when>`, "browser");
  assert.equal(r.goal, "Otwórz quak.com.pl i odczytaj video w sliderze.");
  assert.deepEqual(r.reqs, [{ id: "r1", text: "odczytany tytuł video" }, { id: "r2", text: "podany adres video" }], "id bez kolizji z jawnym r1");
  assert.deepEqual(r.dataOut, [{ id: "site-video", desc: "tytuł i adres video ze slidera" }]);
});

await test("subagentContext: od sima, understand (bez pytań do usera) i wcześniejsze kroki planu", () => {
  const u = { status: "ready" as const, intent: "sprawdzić video", desiredOutcome: "wiadomo, czy video na stronie jest najnowsze", context: "kanał Apokalipsa z Kacprem", constraints: ["tylko odczyt"], preferences: [], exclusions: ["podstrony bloga"], assumptions: ["chodzi o najnowsze wgrane"], uncertainties: ["która podstrona"], questions: ["Który kanał?"], interpretation: "Porównać video na quak.com.pl z najnowszym na kanale.", sources: ["prośba"] };
  const b = understandingBrief(u);
  assert.match(b, /^PO CO \(user\): Porównać video/);
  assert.match(b, /NIE WOLNO: tylko odczyt; wykluczone: podstrony bloga/);
  assert.ok(!/Który kanał/.test(b), "pytania do usera nie idą do wykonawcy");
  const c = subagentContext({ own: "user ma otwartą stronę", understanding: u, prior: { s1: { ok: true, text: "wynik kroku" } } });
  assert.match(c, /^— od sima \(rozmowa\):\nuser ma otwartą stronę\n\n— zlecenie usera \(faza understand\):\nPO CO/);
  assert.match(c, /— krok s1:\nwynik kroku$/);
  assert.equal(subagentContext({}), "");
});

await test("manifest: nieznana wbudowana capability jest pomijana, ostrzeżenie raz na sima", async () => {
  const { createAgent, loadAgentSpec } = await import("./manifest.js");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "qwe-manifest-"));
  const warn = console.warn, seen: string[] = [];
  try {
    for (const name of ["ala", "ola"]) {
      createAgent(root, name, { builtin: ["web"] });
      const f = join(root, name, "AgentManifest.yaml");
      writeFileSync(f, readFileSync(f, "utf8").replace("- web", "- web\n    - zniknieta"));
    }
    console.warn = (m: string) => void seen.push(m);
    for (const name of ["ala", "ala", "ola", "ala"]) assert.deepEqual(loadAgentSpec(join(root, name)).capabilities.map((c) => c.ref), ["web"]);
    assert.deepEqual(seen.map((m) => /\] (\w+):.*"(\w+)"/.exec(m)!.slice(1)), [["ala", "zniknieta"], ["ola", "zniknieta"]]);
  } finally {
    console.warn = warn;
    rmSync(root, { recursive: true, force: true });
  }
});

console.log(`core: ${n} testów OK`);
