// pnpm --filter @qwe/core test — bez API: parser, plan executor, json, command router.
import assert from "node:assert/strict";
import { ToolStreamParser, parseNativeBlock, withClosedTag } from "./nativeapi.js";
import { executePlan, validatePlan } from "./plan.js";
import { extractJson } from "./llm.js";
import { lexXml, elements } from "./lexer.js";
import { dataValue, executeMilestones, isEmptyData, milestoneReport, splitRunGoal, subagentContext, understandingBrief, validateMilestonePlan } from "./milestones.js";
import type { DataValue, MilestonePlan } from "./loop.js";
import type { ToolResult } from "./capability.js";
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

// ───────── milestone'y (design/agent-loop.md) ─────────

const YT = `<milestone id="m1" title="Znany stan repo">
    <repo id="a1"> <!-- subagent -->
      Znajdź slider na głównej.
      <data repo-list>lista video w sliderze</data>
      <req id="r1">Lista pobrana</req>
    </repo>
  </milestone>
  <milestone id="m2" title="Kanał i różnica" parallel>
    <web id="w1">Lista video na kanale <b>apokalipsis</b>
      <data id="yt-list">2 ostatnie</data>
      <req id="r3" kind="info">lista z datami</req>
    </web>
    <repo id="a2" data-in="repo-list, yt-list">Porównaj.
      <data id="new-videos">brakujące video</data>
      <req id="r4">Różnica ustalona</req>
    </repo>
  </milestone>
  <milestone id="m3" title="Strona pokazuje nowe" after="m2" run-if="new-videos">
    <repo id="a3" data-in="new-videos">Dodaj do slidera.<req>Nowe video w sliderze</req></repo>
    <web.query id="q1" after="a3">sprawdź</web.query>
  </milestone>
</nativeapi>`;

await test("lexer: gołe atrybuty, komentarze, niedomknięte tagi, '<' w tekście", () => {
  const top = elements(lexXml(`<data yt-list kind='x'>a < b</data><!-- c --><m><u>bez końca`));
  assert.equal(top[0].name, "data");
  assert.deepEqual(top[0].bare, ["yt-list"]);
  assert.equal(top[0].attrs.kind, "x");
  assert.deepEqual(top[0].children, ["a < b"]);
  assert.equal(top.length, 2);
  assert.equal(elements(top[1].children)[0].name, "u");
});

await test("milestones: parser — runy, calle, data/req, data-in, run-if, cel bez <data>/<req>", () => {
  const b = parseNativeBlock(YT);
  assert.equal(b?.kind, "milestones");
  if (b?.kind !== "milestones") return;
  assert.deepEqual(b.milestones.map((m) => m.id), ["m1", "m2", "m3"]);
  const [a1, w1, a2, a3, q1] = b.units;
  assert.equal(a1.kind, "run");
  assert.deepEqual(a1.dataOut, [{ id: "repo-list", desc: "lista video w sliderze" }]);
  assert.equal(a1.goal, "Znajdź slider na głównej.");
  assert.equal(w1.goal, "Lista video na kanale <b>apokalipsis</b>");
  assert.equal(w1.reqs[0].kind, "info");
  assert.deepEqual(a2.dataIn, ["repo-list", "yt-list"]);
  assert.deepEqual(b.milestones[2].runIf, { data: "new-videos" });
  assert.equal(a3.reqs[0].id, "r2"); // auto-id omija zajęte r1, r3, r4
  assert.equal(q1.kind, "call");
  assert.equal(q1.args._, "sprawdź");
  assert.equal(q1.args.after, undefined);
  assert.equal(validateMilestonePlan(b), null);
});

await test("milestones: walidacja — brak producenta, nieznany subagent, zły run-if, cykl", () => {
  const p = (x: string) => parseNativeBlock(x) as MilestonePlan;
  assert.match(validateMilestonePlan(p(`<milestone><web data-in="x">a</web></milestone>`))!, /"x", których nikt nie oddaje/);
  assert.match(validateMilestonePlan(p(YT), ["web", "web.query"])!, /nieznany subagent <repo> \(dostępni: web\)/);
  assert.match(validateMilestonePlan(p(`<milestone run-if="r9.success"><web>a</web></milestone>`))!, /nie ma wymagania "r9"/);
  assert.match(validateMilestonePlan(p(`<milestone><web id="a" data-in="y"><data id="x">.</data>a</web><web id="b" data-in="x"><data id="y">.</data>b</web></milestone>`))!, /cykl/);
  assert.match(validateMilestonePlan(p(`<milestone><web id="a">a</web><web id="a">b</web></milestone>`))!, /powtórzone id "a"/);
});

await test("stary <plan> dalej parsuje się jako plan", () => {
  assert.equal(parseNativeBlock(`<plan><web.query id="s1">q</web.query></plan>`)?.kind, "plan");
});

const runYT = async (newVideos: string | DataValue, fail?: string) => {
  const plan = parseNativeBlock(YT) as MilestonePlan;
  const started: string[] = [];
  const events: [string, Record<string, unknown>][] = [];
  let live = 0;
  let peak = 0;
  const state = await executeMilestones({
    plan,
    signal: new AbortController().signal,
    emit: (t, d) => events.push([t, d]),
    async run(u, dataIn): Promise<ToolResult> {
      started.push(u.id);
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 20));
      live--;
      if (u.id === fail) return { ok: false, text: "padło" };
      if (u.id === "a2") {
        assert.equal(dataIn["repo-list"].text, "v1, v2");
        assert.equal(dataIn["yt-list"].text, "v3, v2");
        return { ok: true, text: "porównane", out: { "new-videos": typeof newVideos === "string" ? { text: newVideos } : newVideos }, reqs: [{ id: "r4", status: "met", evidence: "v3 nie ma w repo" }] };
      }
      if (u.id === "a1") return { ok: true, text: "v1, v2", out: { "repo-list": { text: "v1, v2" } } };
      return { ok: true, text: u.id === "w1" ? "v3, v2" : "ok" }; // bez kontraktu runu: slot = cały wynik
    },
  });
  return { plan, state, started, events, peak };
};

await test("executor milestone'ów: a1 i w1 równolegle, dane płyną, m3 leci, gdy są nowe video", async () => {
  const { state, started, peak } = await runYT("v3");
  assert.equal(peak, 2);
  assert.deepEqual(started.slice(0, 2).sort(), ["a1", "w1"]);
  assert.deepEqual(started.slice(2), ["a2", "a3", "q1"]);
  assert.equal(state.data["yt-list"].text, "v3, v2");
  assert.equal(state.reqs.find((r) => r.id === "r4")?.status, "met");
  assert.equal(state.reqs.find((r) => r.id === "r1")?.status, "unconfirmed");
  assert.deepEqual(state.milestones.map((m) => m.status), ["achieved", "achieved", "achieved"]);
  assert.equal(state.eval, "done");
});

await test("executor milestone'ów: puste new-videos → m3 not_needed, eval done", async () => {
  const { plan, state, started, events } = await runYT("brak");
  assert.ok(!started.includes("a3") && !started.includes("q1"));
  assert.equal(state.milestones[2].status, "not_needed");
  assert.equal(state.units.find((u) => u.id === "a3")?.reason, "condition");
  assert.equal(state.eval, "done");
  assert.ok(events.some(([t, d]) => t === "milestone.skipped" && d.id === "m3"));
  const rep = milestoneReport(plan, state);
  assert.match(rep, /eval="done"/);
  assert.match(rep, /<milestone id="m3" title="Strona pokazuje nowe" status="not_needed"/);
  assert.match(rep, /<req id="r4" status="met">✓ Różnica ustalona — dowód: v3 nie ma w repo<\/req>/);
  assert.match(rep, /<data id="new-videos" by="a2" empty="true">/);
});

await test("executor milestone'ów: błąd w1 → a2 i m3 pominięte (zależność), eval replan", async () => {
  const { state, started } = await runYT("v3", "w1");
  assert.ok(!started.includes("a2"));
  assert.equal(state.units.find((u) => u.id === "a2")?.reason, "dependency");
  assert.equal(state.units.find((u) => u.id === "a3")?.reason, "dependency");
  assert.deepEqual(state.milestones.map((m) => m.status), ["achieved", "failed", "failed"]);
  assert.equal(state.reqs.find((r) => r.id === "r3")?.status, "unmet");
  assert.equal(state.eval, "replan");
});

await test("milestones: sekwencyjnie domyślnie, parallel / after wyłączają", async () => {
  const plan = parseNativeBlock(`<milestone><web id="a">x</web></milestone><milestone><web id="b">y</web></milestone><milestone parallel><web id="c">z</web></milestone><milestone after="m1"><web id="d">w</web></milestone>`) as MilestonePlan;
  assert.deepEqual(plan.milestones.map((m) => m.after), [[], ["m1"], [], ["m1"]]);
  const order: string[] = [];
  let live = 0, peak = 0;
  await executeMilestones({ plan, signal: new AbortController().signal, emit: () => {}, run: async (u) => {
    order.push(u.id); peak = Math.max(peak, ++live);
    await new Promise((r) => setTimeout(r, 5)); live--;
    return { ok: true, text: "ok" };
  } });
  assert.ok(order.indexOf("b") > order.indexOf("a"));
  assert.ok(order.indexOf("d") > order.indexOf("a"));
  assert.deepEqual(order.slice(0, 2).sort(), ["a", "c"]);
  // błąd poprzedniego → następny pominięty (zależność)
  const p2 = parseNativeBlock(`<milestone><web id="a">x</web></milestone><milestone><web id="b">y</web></milestone>`) as MilestonePlan;
  const st = await executeMilestones({ plan: p2, signal: new AbortController().signal, emit: () => {}, run: async () => ({ ok: false, text: "padło" }) });
  assert.equal(st.units[1].reason, "dependency");
});

await test("executor milestone'ów: blocked → clarify; anulowanie → reszta skipped, cancelled", async () => {
  const plan = parseNativeBlock(`<milestone><web id="a">x<req id="r1">zalogowany</req></web></milestone><milestone after="m1"><web id="b">y</web></milestone>`) as MilestonePlan;
  const st = await executeMilestones({ plan, signal: new AbortController().signal, emit: () => {}, run: async () => ({ ok: true, status: "partial", text: "login", reqs: [{ id: "r1", status: "blocked", why: "wymaga logowania" }] }) });
  assert.equal(st.milestones[0].status, "blocked");
  assert.equal(st.units[1].reason, "dependency");
  assert.equal(st.eval, "clarify");
  const ac = new AbortController();
  const st2 = await executeMilestones({ plan, signal: ac.signal, emit: () => {}, run: async () => (ac.abort(), { ok: true, text: "x" }) });
  assert.equal(st2.units[1].reason, "cancelled");
  assert.equal(st2.eval, "cancelled");
});

await test("dane: JSON z listą — pusta lista = nic nie ma (także gdy tekst brzmi jak dane), tekst JSON parsowany, zwykły tekst bez zmian", async () => {
  const list = dataValue([{ title: "A", url: "https://x/a" }, { title: "B", url: "https://x/b" }]);
  assert.deepEqual(list.json, [{ title: "A", url: "https://x/a" }, { title: "B", url: "https://x/b" }]);
  assert.equal(list.text, '[\n{"title":"A","url":"https://x/a"},\n{"title":"B","url":"https://x/b"}\n]');
  assert.deepEqual(dataValue(list.text).json, list.json); // tekst slotu z executora wraca jako JSON
  assert.equal(isEmptyData(dataValue([])), true);
  assert.equal(isEmptyData(dataValue("[]")), true);
  assert.equal(isEmptyData({ text: "Nie znaleziono nowych filmów", json: [] }), true);
  assert.equal(isEmptyData(dataValue("Nie znaleziono nowych filmów")), false); // bez JSON — tekst to dane (dlatego reguła każe oddać [])
  assert.equal(isEmptyData(dataValue("brak")), true);
  assert.deepEqual(dataValue("[nie json"), { text: "[nie json" });
  assert.deepEqual(dataValue(""), { text: "" });
  // run-if na pustej liście → m3 not_needed; na niepustej → leci, a event niesie liczbę pozycji
  const empty = await runYT(dataValue([]));
  assert.equal(empty.state.milestones[2].status, "not_needed");
  const one = await runYT(dataValue([{ title: "v3", url: "https://yt/v3" }]));
  assert.ok(one.started.includes("a3"));
  assert.ok(one.events.some(([t, d]) => t === "data.produced" && d.id === "new-videos" && d.items === 1 && d.empty === false));
});

await test("evaluate: done z wymaganiami „?” → linia NIEPOTWIERDZONE w raporcie i unconfirmed w plan.completed", async () => {
  const { plan, state, events } = await runYT("v3");
  assert.equal(state.eval, "done");
  const rep = milestoneReport(plan, state);
  assert.match(rep, /NIEPOTWIERDZONE \(\?\): r1 — Lista pobrana/);
  assert.match(rep, /nie podawaj jako pewnik/);
  const done = events.find(([t]) => t === "plan.completed")![1];
  assert.ok((done.unconfirmed as string[]).includes("r1"));
  // wszystko potwierdzone → bez linii
  const p2 = parseNativeBlock(`<milestone><web id="a">x<req id="r1">jest</req></web></milestone>`) as MilestonePlan;
  const st2 = await executeMilestones({ plan: p2, signal: new AbortController().signal, emit: () => {}, run: async () => ({ ok: true, text: "ok", reqs: [{ id: "r1", status: "met", evidence: "tak" }] }) });
  assert.doesNotMatch(milestoneReport(p2, st2), /NIEPOTWIERDZONE/);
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
  const talk = "Chip `Odpowiada: @ksiegowy` nad polem.\n```\n@audytor sprawdź\n```\n> @simson pisał wcześniej\nA wołam @ksiegowy.task wprost";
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

await test("subagentContext: od sima, understand (bez pytań do usera), data-in i kroki planu — bez dubli data-in w priorResults", () => {
  const u = { status: "ready" as const, intent: "sprawdzić video", desiredOutcome: "wiadomo, czy video na stronie jest najnowsze", context: "kanał Apokalipsa z Kacprem", constraints: ["tylko odczyt"], preferences: [], exclusions: ["podstrony bloga"], assumptions: ["chodzi o najnowsze wgrane"], uncertainties: ["która podstrona"], questions: ["Który kanał?"], interpretation: "Porównać video na quak.com.pl z najnowszym na kanale.", sources: ["prośba"] };
  const b = understandingBrief(u);
  assert.match(b, /^PO CO \(user\): Porównać video/);
  assert.match(b, /NIE WOLNO: tylko odczyt; wykluczone: podstrony bloga/);
  assert.ok(!/Który kanał/.test(b), "pytania do usera nie idą do wykonawcy");
  const c = subagentContext({ own: "user ma otwartą stronę", understanding: u, dataIn: { "yt-list": { text: "1. Robot — 3 dni temu" } }, prior: { "yt-list": { ok: true, text: "dubel" }, s1: { ok: true, text: "wynik kroku" } } });
  assert.match(c, /^— od sima \(rozmowa\):\nuser ma otwartą stronę\n\n— zlecenie usera \(faza understand\):\nPO CO/);
  assert.match(c, /— dane „yt-list”:\n1\. Robot/);
  assert.match(c, /— krok s1:\nwynik kroku$/);
  assert.ok(!/dubel/.test(c));
  assert.equal(subagentContext({}), "");
});

console.log(`core: ${n} testów OK`);
