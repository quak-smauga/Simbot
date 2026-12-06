// UNDERSTAND — pierwsza faza pętli (understand → plan → act → observe → evaluate, design/agent-loop.md).
//   Sim woła <understand /> (opcjonalnie z podpowiedzią w treści), zanim zaplanuje większe zadanie. Chat zbiera to, co tylko on ma:
//   prośbę usera w całości (bez kompresji historii), rozmowę, pamięć o userze, notatki i umiejętności sima, pliki rozmowy —
//   i jednym wywołaniem modelu (slot „tools”, JSON) ustala ZNACZENIE zadania: co ma zaistnieć, w jakich warunkach, co jest
//   założeniem, a czego nie wiadomo. To nie planner: nie wybiera narzędzi ani kroków. Drogę układa sim w następnym kroku.
//   Wynik: <nativeresult name="understand" status="…"> dla sima + `understanding` w tool.result dla karty w UI.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { nativeResult, type LlmAdapter, type NativeCall, type TaskUnderstanding, type UnderstandStatus } from "@qwe/core";
import type { MemoryView } from "./bots.js";
import type { MessageRow } from "./store.js";

export const UNDERSTAND = {
  /** Tyle ostatnich wiadomości (przed prośbą) idzie w całości; starsze są w streszczeniu rozmowy. */
  historyMessages: 16,
  /** Limit jednej wiadomości z historii (prośba usera idzie zawsze w całości). */
  messageChars: 1500,
  summaryChars: 4000,
  maxFiles: 60,
  maxTokens: 1500,
};

export const UNDERSTAND_TOOLS = new Set(["understand"]);

export const UNDERSTAND_USAGE = {
  usage: "<understand /> — ustala, CO właściwie zostało zlecone: stan docelowy, ograniczenia, założenia, niejasności (z rozmowy, pamięci i plików). Treść tagu = opcjonalna podpowiedź, na czym się skupić",
  notes:
    "Użyj NAJPIERW, zanim zaplanujesz większe zadanie: kilka narzędzi, przeglądarka/komputer, zmiana czegoś u usera, długa albo zagmatwana prośba. Pomiń przy prostym pytaniu i jednym wywołaniu („ile kosztuje bilet”). Zawsze jako pojedyncze wywołanie, nie w planie. Wynik: STATUS ready → planuj, a STAN DOCELOWY to cel planu; needs_clarification → nie planuj, zadaj userowi PYTANIA; ambiguous → zapytaj, jeśli pomyłka byłaby kosztowna, inaczej działaj wg INTERPRETACJI i powiedz jednym zdaniem, jak to zrozumiałeś. Wynik sam trafia do wykonawców w tej turze (computer.run, web) jako kontekst „zlecenie usera” — nie przepisuj go w context=\"…\"; tam dawaj tylko to, czego understand nie wie.",
};

export interface UnderstandInput {
  /** Ostatnia wiadomość usera — w całości. */
  request: string;
  /** Podpowiedź sima z treści tagu. */
  hint: string;
  user: string;
  sim: string;
  /** Streszczenie wcześniejszej części rozmowy. */
  summary: string;
  /** Ostatnie wiadomości PRZED prośbą. */
  history: { who: string; text: string }[];
  memory: MemoryView;
  skills: { name: string; description: string }[];
  files: string[];
}

/** Wypowiedź sima bez bloku narzędzi (meta.spoken albo tekst przed <nativeapi>). */
const spokenOf = (m: MessageRow) => {
  try {
    const meta = m.meta ? (JSON.parse(m.meta) as { spoken?: string }) : {};
    if (typeof meta.spoken === "string") return meta.spoken;
  } catch {
    /* — */
  }
  return m.content.replace(/<nativeapi>[\s\S]*$/, "").trim();
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Wejście understand z zapisu rozmowy: prośba = ostatnia wiadomość usera, historia = wiadomości przed nią (bez wyników narzędzi). */
export function understandInput(o: { messages: MessageRow[]; summary: string; hint: string; user: string; sim: string; memory: MemoryView; skills: { name: string; description: string }[]; files: string[] }): UnderstandInput {
  let at = -1;
  for (let i = o.messages.length - 1; i >= 0; i--) if (o.messages[i].role === "user") { at = i; break; }
  const request = at >= 0 ? o.messages[at].content.trim() : "";
  const before = (at >= 0 ? o.messages.slice(0, at) : o.messages).filter((m) => m.role !== "tool");
  const history = before
    .slice(-UNDERSTAND.historyMessages)
    .map((m) => ({ who: m.role === "user" ? o.user || "user" : `@${m.author}`, text: clip(m.role === "user" ? m.content.trim() : spokenOf(m), UNDERSTAND.messageChars) }))
    .filter((h) => h.text);
  return { request, hint: o.hint.trim(), user: o.user, sim: o.sim, summary: clip(o.summary.trim(), UNDERSTAND.summaryChars), history, memory: o.memory, skills: o.skills.map((s) => ({ name: s.name, description: s.description })), files: o.files.slice(0, UNDERSTAND.maxFiles) };
}

/** Materiał dla modelu — sekcje tylko, gdy niepuste. */
export function understandMaterial(i: UnderstandInput): string {
  const out: string[] = [`## Prośba (${i.user || "user"}, ostatnia wiadomość, w całości)\n${i.request || "(brak — sim woła understand bez nowej wiadomości)"}`];
  if (i.hint) out.push(`## Podpowiedź sima @${i.sim}, na czym się skupić\n${i.hint}`);
  if (i.summary) out.push(`## Wcześniej w rozmowie (streszczenie)\n${i.summary}`);
  if (i.history.length) out.push(`## Ostatnie wiadomości przed prośbą\n${i.history.map((h) => `${h.who}: ${h.text}`).join("\n\n")}`);
  if (i.memory.user.length) out.push(`## Co wiadomo o ${i.user || "userze"} (pamięć)\n${i.memory.user.map((m) => `- ${m}`).join("\n")}`);
  if (i.memory.sim.length) out.push(`## Notatki z pracy @${i.sim}\n${i.memory.sim.map((m) => `- ${m}`).join("\n")}`);
  if (i.skills.length) out.push(`## Umiejętności @${i.sim}\n${i.skills.map((s) => `- ${s.name}${s.description ? ` — ${s.description}` : ""}`).join("\n")}`);
  if (i.files.length) out.push(`## Pliki w folderze rozmowy\n${i.files.map((f) => `- ${f}`).join("\n")}`);
  return out.join("\n\n");
}

const STATUSES: UnderstandStatus[] = ["ready", "needs_clarification", "ambiguous"];
const str = (v: unknown, n = 600) => (typeof v === "string" ? clip(v.replace(/\s+/g, " ").trim(), n) : "");
const list = (v: unknown, max = 8) => (Array.isArray(v) ? v.map((x) => str(x, 240)).filter(Boolean).slice(0, max) : []);

/** Odpowiedź modelu → kontrakt. Pola snake_case albo camelCase; status spoza listy → ready; pytania tylko przy niejasności. */
export function normalizeUnderstanding(raw: unknown, i: UnderstandInput): TaskUnderstanding {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  let status: UnderstandStatus = STATUSES.includes(r.status as UnderstandStatus) ? (r.status as UnderstandStatus) : "ready";
  const uncertainties = list(r.uncertainties);
  const assumptions = list(r.assumptions);
  let questions = status === "ready" ? [] : list(r.questions, 3);
  // niejasność bez pytania nic nie da simowi — pytamy o to, czego nie wiadomo; a jak i tego brak, to jednak „ready”
  if (status !== "ready" && !questions.length) questions = uncertainties.slice(0, 3).map((u) => (u.endsWith("?") ? u : `${u}?`));
  if (status !== "ready" && !questions.length) status = "ready";
  const intent = str(r.intent) || clip(i.request.replace(/\s+/g, " "), 200);
  return {
    status,
    intent,
    desiredOutcome: str(r.desired_outcome ?? r.desiredOutcome) || intent,
    context: str(r.context, 1500),
    constraints: list(r.constraints),
    preferences: list(r.preferences),
    exclusions: list(r.exclusions),
    assumptions,
    uncertainties,
    questions,
    interpretation: str(r.interpretation, 800) || intent,
    sources: list(r.sources),
  };
}

/** Tryb --mock: bez modelu. Krótka, niekonkretna prośba → needs_clarification; reszta → ready z prośbą jako celem. */
export function mockUnderstanding(i: UnderstandInput): TaskUnderstanding {
  const words = i.request.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 1);
  const vague = words.length < 4 || /\b(to samo|coś tam|jakoś|whatever)\b/i.test(i.request);
  const intent = clip(i.request.replace(/\s+/g, " ").trim(), 200) || "nie wiadomo";
  return {
    status: vague ? "needs_clarification" : "ready",
    intent,
    desiredOutcome: vague ? "" : `Zrobione: ${intent}`,
    context: i.history.length ? `w rozmowie ${i.history.length} wcześniejszych wiadomości` : "",
    constraints: [],
    preferences: [],
    exclusions: [],
    assumptions: vague ? [] : ["tryb testowy (mock) — interpretacja dosłowna"],
    uncertainties: vague ? ["co dokładnie ma powstać"] : [],
    questions: vague ? ["Co dokładnie mam zrobić i jaki ma być efekt?"] : [],
    interpretation: vague ? "Prośba jest za krótka, żeby ustalić cel." : `Chodzi o: ${intent}`,
    sources: ["prośba"],
  };
}

let SYSTEM: string | null = null;
const system = () => (SYSTEM ??= readFileSync(resolve(import.meta.dirname, "..", "prompts", "understand.md"), "utf8"));

/** Jedno wywołanie modelu (slot tools). Rzuca, gdy model nie odda JSON-a. */
export async function understand(llm: LlmAdapter, i: UnderstandInput, signal?: AbortSignal): Promise<TaskUnderstanding> {
  if (llm.mock) return mockUnderstanding(i);
  const { value } = await llm.json<unknown>(system(), [{ role: "user", content: understandMaterial(i) }], { maxTokens: UNDERSTAND.maxTokens, signal });
  return normalizeUnderstanding(value, i);
}

const NEXT: Record<UnderstandStatus, string> = {
  ready: "DALEJ: jeśli do STANU DOCELOWEGO wystarczy Twoja wiedza i materiał od usera (rozmowa, pliki) — odpowiadaj od razu, bez narzędzi. Inaczej zaplanuj na tej podstawie — STAN DOCELOWY to cel planu, OGRANICZENIA i WYKLUCZENIA są twarde. Istotne ZAŁOŻENIA powiedz userowi jednym zdaniem.",
  needs_clarification: "DALEJ: NIE planuj i nie wołaj narzędzi. Zadaj userowi PYTANIA (krótko, naturalnie) i poczekaj na odpowiedź.",
  ambiguous: "DALEJ: jeśli pomyłka byłaby kosztowna albo nieodwracalna — zadaj PYTANIA. Inaczej działaj według INTERPRETACJI i powiedz userowi jednym zdaniem, jak to zrozumiałeś.",
};

/** Raport dla sima (treść <nativeresult name="understand">). */
export function understandingText(u: TaskUnderstanding): string {
  const sec = (title: string, xs: string[]) => (xs.length ? `${title}:\n${xs.map((x) => `- ${x}`).join("\n")}` : "");
  return [
    `STATUS: ${u.status}`,
    `INTERPRETACJA: ${u.interpretation}`,
    `INTENCJA: ${u.intent}`,
    u.desiredOutcome ? `STAN DOCELOWY: ${u.desiredOutcome}` : "",
    u.context ? `KONTEKST: ${u.context}` : "",
    sec("OGRANICZENIA", u.constraints),
    sec("PREFERENCJE", u.preferences),
    sec("WYKLUCZENIA", u.exclusions),
    sec("ZAŁOŻENIA (nie fakty)", u.assumptions),
    sec("NIEPEWNE", u.uncertainties),
    sec("PYTANIA DO USERA", u.questions),
    u.sources.length ? `ŹRÓDŁA: ${u.sources.join(", ")}` : "",
    NEXT[u.status],
  ]
    .filter(Boolean)
    .join("\n");
}

/** Lokalne narzędzie `understand` → <nativeresult> dla sima + `understanding` dla karty w UI. Błąd modelu nie blokuje sima. */
export async function runUnderstand(llm: LlmAdapter, call: NativeCall, input: (hint: string) => UnderstandInput): Promise<{ text: string; understanding?: TaskUnderstanding; ok: boolean }> {
  try {
    const u = await understand(llm, input(call.args._ ?? ""));
    return { text: nativeResult("understand", understandingText(u), { ok: "true", status: u.status }), understanding: u, ok: true };
  } catch (e) {
    return { text: nativeResult("understand", `Nie udało się ustalić znaczenia zadania (${(e as Error).message.slice(0, 160)}). Planuj z tego, co wiesz z rozmowy; jeśli czegoś kluczowego brakuje — zapytaj usera.`, { ok: "false" }), ok: false };
  }
}
