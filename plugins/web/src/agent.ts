// WEB AGENT — subagent <web>: sam szuka, czyta strony i wraca z raportem, danymi i werdyktami wymagań.
// Pierwszy run w kontrakcie pętli (design/agent-loop.md): wejście = cel + <req> + sloty <data> + dane z data-in,
// wyjście = ToolResult z `out` (sloty) i `reqs` (werdykty z dowodem).
//
//   pętla (maks. maxSteps): decydent (LLM, JSON) → search(q) | read(url) | done | fail
//   verify (kod): wymaganie „spełnione” tylko z cytatem, który DOSŁOWNIE jest w pobranej treści (po normalizacji)
//   raport: STATUS, WYNIK, DANE, WYMAGANIA (✓ ? ✗ ⛔), ŹRÓDŁA, ZAPYTANIA
//
// Eventy (wszystkie z name: "web" — UI składa z nich listę kroków w panelu):
//   web.started { query, mode: "agent", reqs, dataOut } · web.step { step, action, query?, url?, think? } ·
//   web.search { step, query, provider, ms, results[] | skipped | error } · web.read { step, url, title, ok, chars, text (podgląd) } ·
//   web.progress { message } · web.completed { query, provider, ms, results[], status, result, reqs[] (z dowodem), data{} }
import { splitRunGoal, type DataSlot, type DataValue, type LlmAdapter, type Requirement, type ReqVerdict, type ToolCallContext, type ToolResult, type Turn } from "@qwe/core";
import type { SearchOutcome } from "./search.js";

export interface WebAgentDeps {
  llm: Pick<LlmAdapter, "json">;
  model?: string;
  search(query: string, signal: AbortSignal, progress: (m: string) => void): Promise<SearchOutcome>;
  read(url: string, signal: AbortSignal): Promise<string | null>;
  maxSteps: number;
  /** Ile znaków jednej strony widzi decydent. */
  pageChars: number;
}

export interface WebAgentInput {
  goal: string;
  reqs: Requirement[];
  dataOut: DataSlot[];
  dataIn: Record<string, DataValue>;
  context: string;
}

type Source = { id: string; title: string; url: string; text: string; read: boolean };

export type WebDecision =
  | { action: "search"; query: string; think?: string }
  | { action: "read"; url: string; think?: string }
  | { action: "done"; result: string; data?: Record<string, string>; reqs?: { id: string; met?: boolean; quote?: string; source?: string; why?: string; blocked?: boolean }[]; think?: string }
  | { action: "fail"; error: string; think?: string };

/** Direct call (<web> poza milestonem): <req> i <data> siedzą w treści tagu — wspólny parser runów z @qwe/core. */
export const splitWebGoal = (raw: string) => splitRunGoal(raw, "web");

/** Do porównania cytatów: małe litery, same litery i cyfry. */
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** Tyle znaków przeczytanej strony idzie w evencie web.read (podgląd w panelu). */
const PREVIEW_CHARS = 6000;
const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n) + "…" : t);

const SYSTEM = `Jesteś subagentem WEB asystenta qwe. Dostajesz cel, wymagania i sloty danych do oddania. Sam szukasz w internecie i czytasz strony, potem oddajesz wynik.
Każda odpowiedź to JEDEN obiekt JSON, bez komentarza:
- {"action":"search","query":"…","think":"po co"} — wyszukiwanie (konkretne zapytanie jak do Google; wyniki mają treść albo fragment strony)
- {"action":"read","url":"https://…","think":"po co"} — przeczytaj całą stronę (adres z wyników albo znany na pewno, np. oficjalny)
- {"action":"done","result":"odpowiedź na cel, własnymi słowami, z konkretami","data":{"<id slotu>":"wartość"},"reqs":[{"id":"r1","met":true,"quote":"DOSŁOWNY fragment ze źródła","source":"S2"},{"id":"r2","met":false,"why":"czego nie znalazłem","blocked":false}]}
- {"action":"fail","error":"dlaczego się nie da"}
Zasady:
- Fakty bierzesz TYLKO ze źródeł [S1], [S2]… — niczego nie wymyślasz. Cel i dane wejściowe to zadanie, nie źródło dowodów.
- Każde wymaganie rozliczasz w "reqs". "met": true tylko z "quote" przepisanym słowo w słowo z treści źródła (krótki fragment, 3–25 słów) i "source". Kod sprawdza cytat — zmyślony albo przerobiony nie przejdzie.
- Źródła sobie przeczą → cytat bierz ze źródła oficjalnego / pierwotnego (strona projektu, firmy, autora), nie z agregatora. Nie umiesz rozstrzygnąć → "met": false i w "why" opisz sprzeczność.
- Nie da się (paywall, logowanie, strona nie istnieje) → "met": false, "blocked": true i "why".
- "data": każdy slot z listy SLOTY. Brak danych → pusty string "" (to znaczy „nie ma” i jest poprawną odpowiedzią). Wartość zwięzła, ustrukturyzowana (lista w liniach).
- Nie powtarzaj tego samego zapytania. Jak wyniki są słabe — zmień zapytanie albo przeczytaj konkretną stronę.
- Kończ "done", gdy masz to, czego trzeba — nie zużywaj kroków na zapas.`;

export async function runWebAgent(input: WebAgentInput, call: ToolCallContext, deps: WebAgentDeps): Promise<ToolResult> {
  const t0 = Date.now();
  const sources: Source[] = [];
  const queries: string[] = [];
  const log: string[] = [];
  let provider = "";
  const byUrl = (url: string) => sources.find((s) => s.url.replace(/\/$/, "") === url.replace(/\/$/, ""));
  const add = (title: string, url: string, text: string, read: boolean) => {
    const prev = byUrl(url);
    if (prev) {
      // ten sam adres z wyszukiwarki i z czytania: zostają obie treści (cytat z fragmentu wyszukiwania dalej się weryfikuje)
      if (!prev.text.includes(text)) prev.text = text.includes(prev.text) ? text : `${prev.text}\n\n${text}`;
      prev.read ||= read;
      return prev;
    }
    const s = { id: `S${sources.length + 1}`, title, url, text, read };
    sources.push(s);
    return s;
  };
  const light = () => sources.map((s) => ({ title: s.title, url: s.url, snippet: s.text.slice(0, 200), read: s.read }));
  const emit = (type: string, data: Record<string, unknown>) => call.emit(type, { name: "web", ...data });
  emit("web.started", { query: input.goal, mode: "agent", reqs: input.reqs, dataOut: input.dataOut });

  const brief = [
    `CEL:\n${input.goal}`,
    input.reqs.length ? `WYMAGANIA:\n${input.reqs.map((r) => `- ${r.id}: ${r.text}${r.kind ? ` (${r.kind})` : ""}`).join("\n")}` : "WYMAGANIA: brak — rozlicz tylko cel",
    input.dataOut.length ? `SLOTY (do oddania w "data"):\n${input.dataOut.map((d) => `- ${d.id}: ${d.desc}`).join("\n")}` : "",
    Object.keys(input.dataIn).length ? `DANE WEJŚCIOWE (od wcześniejszych kroków — kontekst, nie dowód):\n${Object.entries(input.dataIn).map(([k, v]) => `— ${k}:\n${clip(v.text, 2000)}`).join("\n")}` : "",
    input.context ? `KONTEKST:\n${clip(input.context, 2000)}` : "",
  ].filter(Boolean).join("\n\n");

  const turnFor = (step: number, last: boolean): Turn[] => {
    const src = sources.length ? sources.map((s) => `[${s.id}] ${s.title}\n${s.url}${s.read ? " (przeczytana)" : ""}\n${clip(s.text, deps.pageChars)}`).join("\n\n") : "(jeszcze nic)";
    return [{ role: "user", content: `${brief}\n\nŹRÓDŁA:\n${src}\n\nDOTĄD:\n${log.join("\n") || "(start)"}\n\nKrok ${step}/${deps.maxSteps}.${last ? " To OSTATNI krok — odpowiedz \"done\" (albo \"fail\") z tym, co masz." : ""}` }];
  };

  let final: Extract<WebDecision, { action: "done" | "fail" }> | null = null;
  for (let step = 1; step <= deps.maxSteps + 1 && !final; step++) {
    await call.checkpoint();
    const last = step >= deps.maxSteps;
    let d: WebDecision;
    try {
      d = (await deps.llm.json<WebDecision>(SYSTEM, turnFor(Math.min(step, deps.maxSteps), last), { model: deps.model, maxTokens: 2000, signal: call.signal })).value;
    } catch (e) {
      if (call.signal.aborted) throw e;
      log.push(`${step}. (zła odpowiedź decydenta: ${(e as Error).message.slice(0, 120)})`);
      continue;
    }
    if (last && (d.action === "search" || d.action === "read")) d = { action: "fail", error: "skończyły się kroki, a decydent dalej szukał" };
    emit("web.step", { step, action: d.action, query: d.action === "search" ? d.query : undefined, url: d.action === "read" ? d.url : undefined, think: d.think });
    if (d.action === "search") {
      const q = (d.query ?? "").trim();
      if (!q || queries.includes(q)) {
        log.push(`${step}. search "${q}" → pominięte (puste albo powtórzone)`);
        emit("web.search", { step, query: q, skipped: true, results: [] });
        continue;
      }
      queries.push(q);
      try {
        const out = await deps.search(q, call.signal, (m) => emit("web.progress", { message: m }));
        provider = out.provider;
        const got = out.results.map((r) => add(r.title, r.url, r.content ?? r.snippet, !!r.content));
        emit("web.search", { step, query: q, provider: out.provider, ms: out.ms, results: out.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet.slice(0, 300), read: !!r.content })) });
        log.push(`${step}. search "${q}" → ${got.length ? got.map((s) => s.id).join(", ") : "brak wyników"}`);
      } catch (e) {
        if (call.signal.aborted) throw e;
        log.push(`${step}. search "${q}" → błąd: ${(e as Error).message.slice(0, 120)}`);
        emit("web.search", { step, query: q, error: (e as Error).message.slice(0, 200), results: [] });
      }
    } else if (d.action === "read") {
      const url = (d.url ?? "").trim();
      const text = /^https?:\/\//.test(url) ? await deps.read(url, call.signal) : null;
      // podgląd treści dla panelu (pełna strona zostaje u subagenta)
      emit("web.read", { step, url, title: byUrl(url)?.title, ok: !!text, chars: text?.length ?? 0, text: text ? clip(text, PREVIEW_CHARS) : undefined });
      if (text) {
        const s = add(byUrl(url)?.title ?? url, url, text, true);
        log.push(`${step}. read ${url} → ${s.id} (${text.length} zn.)`);
      } else log.push(`${step}. read ${url} → nie udało się pobrać`);
    } else if (d.action === "done" || d.action === "fail") final = d;
  }
  if (!final) final = { action: "fail", error: "decydent nie oddał wyniku" };

  // ───── verify (kod) ─────
  const corpus = sources.map((s) => ({ s, n: norm(s.text) }));
  const claims = new Map((final.action === "done" ? (final.reqs ?? []) : []).map((r) => [r.id, r]));
  const verdicts: ReqVerdict[] = input.reqs.map((r) => {
    const c = claims.get(r.id);
    if (final!.action === "fail") return { id: r.id, status: "unmet", why: final!.error };
    if (!c) return { id: r.id, status: "unconfirmed", why: "subagent nie rozliczył wymagania" };
    if (c.met === false) return { id: r.id, status: c.blocked ? "blocked" : "unmet", why: c.why ?? "nie znaleziono" };
    const q = norm(c.quote ?? "");
    if (q.split(" ").length < 2) return { id: r.id, status: "unconfirmed", why: "bez cytatu ze źródła" };
    const hit = corpus.find((x) => (c.source ? x.s.id === c.source : true) && x.n.includes(q)) ?? corpus.find((x) => x.n.includes(q));
    return hit ? { id: r.id, status: "met", evidence: `„${clip(c.quote!.trim(), 160)}” — ${hit.s.url}` } : { id: r.id, status: "unconfirmed", why: `cytatu „${clip(c.quote!.trim(), 80)}” nie ma w pobranych stronach` };
  });

  const out: Record<string, DataValue> = {};
  if (final.action === "done") for (const slot of input.dataOut) out[slot.id] = { text: String(final.data?.[slot.id] ?? "").trim() };
  const failed = final.action === "fail";
  const answer = final.action === "fail" ? `nie udało się: ${final.error}` : final.result;
  const status = failed ? "failed" : verdicts.some((v) => v.status === "unmet" || v.status === "blocked") ? "partial" : "ok";
  const mark = { met: "✓", unconfirmed: "?", unmet: "✗", blocked: "⛔" } as const;

  const report = [
    `TRYB: web (subagent)`,
    `STATUS: ${status}`,
    `WYNIK:\n${answer}`,
    input.dataOut.length ? `DANE:\n${input.dataOut.map((s) => `— ${s.id}: ${out[s.id]?.text || "(pusto)"}`).join("\n")}` : "",
    verdicts.length ? `WYMAGANIA:\n${verdicts.map((v) => `${mark[v.status]} ${v.id} ${input.reqs.find((r) => r.id === v.id)!.text}${v.evidence ? ` — ${v.evidence}` : ""}${v.why ? ` — ${v.why}` : ""}`).join("\n")}` : "",
    sources.length ? `ŹRÓDŁA:\n${sources.map((s) => `[${s.id}] ${s.title} — ${s.url}${s.read ? " (przeczytana)" : ""}`).join("\n")}` : "ŹRÓDŁA: brak",
    `ZAPYTANIA: ${queries.length ? queries.map((q) => `„${q}”`).join(", ") : "brak"}`,
  ].filter(Boolean).join("\n\n");

  emit("web.completed", {
    query: input.goal,
    mode: "agent",
    provider: provider || "—",
    ms: Date.now() - t0,
    results: light(),
    status,
    result: answer,
    reqs: verdicts.map((v) => ({ ...v, text: input.reqs.find((r) => r.id === v.id)!.text })),
    data: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.text])),
  });
  return {
    ok: !failed && status === "ok",
    status,
    text: report,
    out,
    reqs: verdicts,
    data: { query: input.goal, provider, results: light(), queries },
  };
}

/** Mock (--mock): szukanie → czytanie strony → done z cytatem z pierwszego wyniku (jedno wymaganie zostaje bez cytatu). Z opóźnieniem, żeby było co oglądać. */
export function mockWebDecider(): Pick<LlmAdapter, "json"> {
  return {
    async json<T>(_system: string, history: Turn[]) {
      await new Promise((r) => setTimeout(r, 1200));
      const text = history.at(-1)?.content ?? "";
      const reqIds = [...text.matchAll(/^- (r\w*): /gm)].map((m) => m[1]);
      const slots = [...(text.split("SLOTY")[1]?.split("\n\n")[0] ?? "").matchAll(/^- ([\w-]+): /gm)].map((m) => m[1]);
      const goal = (/CEL:\n(.+)/.exec(text)?.[1] ?? "mock").slice(0, 80);
      const value: WebDecision = !/\[S1\]/.test(text)
        ? { action: "search", query: goal, think: "Najpierw ogólne wyszukiwanie, żeby znaleźć źródła." }
        : !/\. read /.test(text)
          ? { action: "read", url: "https://example.org/", think: "Pierwszy wynik wygląda na najlepszy — czytam całą stronę." }
          : { action: "done", result: "Tryb mock — wynik testowy. Strona testowa nic prawdziwego nie wie, ale pętla przeszła: szukanie, czytanie, rozliczenie wymagań.", data: Object.fromEntries(slots.map((s) => [s, "wartość testowa"])), reqs: reqIds.map((id, i) => (i === 0 ? { id, met: true, quote: "To jest treść testowa strony", source: "S1" } : { id, met: true, quote: "tego cytatu nie ma na żadnej stronie" })) };
      return { value: value as T, raw: JSON.stringify(value), usage: { input: 0, output: 0 } };
    },
  };
}
