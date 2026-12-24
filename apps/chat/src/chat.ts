// BOT RUNNER — jedna tura jednego sima w rozmowie: historia (z bazy, z perspektywy TEGO sima) → LLM (stream) → say.*
// | <nativeapi> → task w agent serverze → <nativeresult> → LLM … → koniec tury. Nie wie nic o audio ani o UI.
//
// Rozmowa ma wielu simów, więc historia nie jest własnością runnera — buduje się z bazy przy każdej turze:
//   user               → user
//   assistant (ja)     → assistant (pełny tekst z blokiem)
//   assistant (inny)   → user, jako „@nazwa: tekst” (bez bloków — cudze narzędzia to nie moja sprawa)
//   tool (moje)        → user (<nativeresult>) — w całości tylko w bieżącej turze, starsze skrócone (context.ts)
//   tool (cudze)       → pomijam
// Tryb pulpitu (o.desktop): przed KAŻDYM wywołaniem modelu chat robi zrzut ekranu (agent: desktop.observe poza zadaniem).
// Pełny zrzut + elementy okna idą za punktem cache (tailParts) i żyją jeden krok; w historii zostaje wiersz „tool” z nagłówkiem
// i miniaturą (meta.screen) — treść historii nie zmienia się wstecz, więc prefiks dalej trafia w cache.
// Na początku: streszczenie starszej części rozmowy (jeśli jest). Sąsiednie tury tej samej roli sklejam, ale każdy kawałek
// zostaje osobnym blokiem (Turn.parts) — dzięki temu początek historii jest bajt w bajt taki sam co turę i łapie się w cache.
import { CLOSE_TAG, ToolStreamParser, escapeXml, nativeResult, newId, withClosedTag, type LlmAdapter, type Media, type MentionAction, type ModelCaps, type NativeBlock, type NativeCall, type PlanStep, type TaskUnderstanding, type Turn, MENTION_ACTIONS, tagMentions, type MentionMark } from "@qwe/core";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileParts, filesBudget } from "./files.js";
import type { AgentLink } from "./agent-link.js";
import type { ChatBus } from "./events.js";
import { CONTEXT, compactToolResult } from "./context.js";
import { msg } from "./messages.js";
import { nowText } from "./now.js";
import { prompt } from "./prompts.js";
import type { FoundConversation } from "./recall.js";
import { cutOf, usageView, type ReplyConfig, type ReplyCut, type ReplyUsage } from "./reply.js";

type LocalResult = { text: string; ok?: boolean; found?: FoundConversation[]; files?: string[]; /** obrazy z narzędzia (camera.look) — id w <data>/screenshots */ shots?: string[]; /** understand: znaczenie zadania — do karty w UI */ understanding?: TaskUnderstanding };
import type { MessageRow, Store } from "./store.js";

import { TOOLS_DEFAULT, TOOLS_TASK } from "./store.js";

export interface BotRunnerOptions {
  sessionId: string;
  bot: string;
  bus: ChatBus;
  llm: LlmAdapter;
  link: AgentLink;
  store: Store;
  /** Prompt systemowy sima (cache'owany po stronie API) — funkcja, bo sim może się zmienić (skill.save, edycja). */
  system: () => string;
  /** Kontekst rozmowy (członkowie, workflow) — zmienny, idzie poza cache. */
  context: () => string;
  /** ElevenLabs voiceId sima (puste = domyślny). */
  voice: () => string;
  /** Limit odpowiedzi i myślenie — czytane przy każdym wywołaniu modelu. */
  reply: () => ReplyConfig;
  /** Folder plików rozmowy + co potrafi model rozmowy (pliki w kontekście: obraz/PDF/tekst albo odnośnik). */
  /** korzeń plików rozmowy — funkcja, bo user może zmienić miejsce pracy w trakcie rozmowy */
  filesDir?: () => string;
  /** folder rozmowy: tu leżą załączniki sprzed zmiany miejsca */
  attachDir?: string;
  /** Folder obrazów z wyników narzędzi (agent: `data/screenshots`) — sim widzi je w następnym kroku, jeśli model ma vision. */
  shotsDir?: string;
  /** Czy narzędzie jest lokalne (wtedy także plan z samych takich kroków wykonuje się tutaj). */
  isLocal?: (name: string) => boolean;
  caps?: () => ModelCaps;
  /** Tryb pulpitu w tej turze: zrzut ekranu przed każdym krokiem (zasady i narzędzia desktop.* dokłada kontekst rozmowy). */
  desktop?: () => boolean;
  /** Sim sam zmienił tryb w tej turze (udane desktop.enter / desktop.exit) — rozmowa przełącza tryb i okna. */
  onDesktop?: (on: boolean) => void;
  /** Simy w pokoju, gdy jest ich więcej niż jeden (wtedy historia idzie w <msg from to>); null = rozmowa 1:1. */
  room?: () => string[] | null;
  /** Wzmianki w tekście (meta.mentions) — przy zapisie odpowiedzi i dla starych wiadomości bez meta. `from` = sim. */
  mark?: (text: string, from?: string) => MentionMark[];
  /** Narzędzia wykonywane w chat serverze (memory.search, files.*, understand). Zwraca <nativeresult> albo null, gdy to nie lokalne narzędzie. */
  local?: (call: NativeCall) => Promise<LocalResult | null> | LocalResult | null;
  /** Budżet narzędzi na jedną wypowiedź (workflow rozmowy); bez niego TOOLS_DEFAULT, a dla zlecenia TOOLS_TASK. */
  tools?: (action: MentionAction) => number;
  /** Po skończonej turze (ostatnia odpowiedź bez bloku): wymiana user→…→sim do pamięci. */
  onTurnDone?: (exchange: Turn[]) => void;
}

export class BotRunner {
  private abort?: AbortController;
  private turn = 0;
  /** Aktualnie wykonywany task w agent serverze (do komend głosowych / przycisków). */
  activeTaskId: string | null = null;
  /** Wynik <understand /> w tej turze — idzie z każdym taskiem do agenta, subagenci dokładają go do kontekstu. Nowa tura = od zera. */
  private understanding: TaskUnderstanding | undefined;

  constructor(private o: BotRunnerOptions) {}

  /** Zamknięcie rozmowy / reset: przerwij turę i anuluj zadanie w agencie. */
  cancel() {
    this.abort?.abort();
    if (this.activeTaskId) void this.o.link.control(this.activeTaskId, "cancel");
  }

  /**
   * Esc / barge-in / „przestań mówić”: przerywa mówienie i myślenie, ale NIE zadanie komputera w toku — to anuluje się
   * tylko wprost (Anuluj, ⌃⌥Esc, „anuluj zadanie”). Inaczej Esc w trakcie logowania kończył udane zadanie jako „anulowano”.
   * Zwraca true, jeśli tura czeka na zadanie (nic nie przerwano).
   */
  interrupt(): boolean {
    if (this.activeTaskId) return true;
    this.abort?.abort();
    return false;
  }

  /** Historia z bazy z perspektywy tego sima: [streszczenie] + wiadomości po nim (stare wyniki narzędzi skrócone). */
  history(): Turn[] {
    const me = this.o.bot;
    const { store, sessionId } = this.o;
    const { summary, seq } = store.getSummary(sessionId);
    let rows = store.messagesSince(sessionId, seq);
    if (rows.length > CONTEXT.hardCap) rows = rows.slice(-CONTEXT.hardCap);
    // bieżąca tura = od ostatniej wiadomości usera; wcześniejsze wyniki narzędzi już „przerobione” w odpowiedziach
    let lastUser = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].role === "user") { lastUser = i; break; }

    const turns: Turn[] = [];
    const push = (role: Turn["role"], text: string, media: (string | Media)[] = []) => {
      const parts = [...media, ...(text ? [text] : [])];
      if (!parts.length) return;
      const plain = parts.filter((p): p is string => typeof p === "string").join("\n\n");
      const last = turns[turns.length - 1];
      if (last && last.role === role) {
        last.content += "\n\n" + plain;
        last.parts!.push(...parts);
      } else turns.push({ role, content: plain, parts });
    };
    // pliki: w bieżącej turze w treści (w budżecie), wcześniej — odnośniki (patrz files.ts)
    const caps = this.o.caps?.();
    // @[ścieżka] (meta.scope): w bieżącej turze pliki jak załączniki (ten sam budżet), wcześniej — jedna linijka
    const files = (m: MessageRow, inline: boolean) => {
      const meta = metaOf(m);
      const names = meta.files ?? [];
      const scope = meta.scope;
      if ((!names.length && !scope?.refs.length) || !this.o.filesDir || !caps) return [];
      const out: (string | Media)[] = [];
      if (scope?.refs.length) {
        const refs = scope.refs.map((r) => msg.scope.ref(r.path, r.type, r.count)).join(", ");
        out.push(inline ? msg.scope.now(refs) : msg.scope.earlier(refs));
      }
      const all = inline ? [...names, ...(scope?.files ?? []).filter((f) => !names.includes(f))] : names;
      if (all.length) out.push(...fileParts(this.o.filesDir(), all, caps, inline, filesBudget(caps), this.o.attachDir));
      return out;
    };
    // obrazy z wyników narzędzi (np. klatka z kamery po MCP): w bieżącej turze ostatnie SHOTS_MAX sztuk, starsze — sama notka
    // numer przy obrazie („2 z 4”, od najstarszego) — model łatwiej układa sekwencję: przed, ruch, po
    // okno nie zeruje się po wiadomości usera („co widzisz na ostatniej klatce?”); stare klatki wygasają po SHOTS_TTL_MS
    const fresh = Date.now() - SHOTS_TTL_MS;
    const live = rows.flatMap((m) => (m.role === "tool" && m.author === me && Date.parse(m.created_at) >= fresh ? (metaOf(m).shots ?? []) : [])).slice(-SHOTS_MAX);
    const shots = (m: MessageRow, i: number): (string | Media)[] => {
      const ids = metaOf(m).shots ?? [];
      if (!ids.length || !this.o.shotsDir || !caps?.vision) return [];
      const out: (string | Media)[] = [];
      for (const id of ids) {
        const n = live.indexOf(id);
        const media = n >= 0 ? readShot(this.o.shotsDir, id) : null;
        if (media) out.push(msg.shot.numbered(n + 1, live.length, id), media);
        else if (i > lastUser || n >= 0) out.push(msg.shot.missing(id, n >= 0 ? "gone" : "old"));
      }
      return out;
    };
    // tryb pulpitu: miniatury wcześniejszych ekranów. Okno przesuwa się skokami co SCREENS_STEP klatek (widać od STEP+1 do 2×STEP),
    // nie o jedną na krok — inaczej każdy krok zmieniałby początek historii i cache nie trafiałby nigdy.
    const screens = rows.flatMap((m) => (m.role === "tool" && m.author === me && metaOf(m).screen?.thumb ? [m.id] : []));
    const screensFrom = Math.max(0, (Math.ceil(screens.length / SCREENS_STEP) - 2) * SCREENS_STEP);
    const screenThumb = (m: MessageRow): Media[] => {
      const id = metaOf(m).screen?.thumb;
      if (!id || !this.o.shotsDir || !caps?.vision || screens.indexOf(m.id) < screensFrom) return [];
      const media = readShot(this.o.shotsDir, id);
      return media ? [media] : [];
    };
    if (summary) push("user", prompt("turn/summary", { SUMMARY: summary }));
    // w pokoju z kilkoma simami cudze wiadomości idą w <msg from to>: kto mówi i kogo naprawdę zawołał (routing aplikacji,
    // nie zgadywanie po gołym @). Jeden sim + user → zwykły tekst usera, jak dawniej.
    const room = this.o.room?.() ?? null;
    // cudze wiadomości: wzmianki jako <mention …> (z meta.mentions; stare wiadomości — liczone teraz, tymi samymi regułami)
    const marksOf = (m: MessageRow, text: string, from?: string) => metaOf(m).mentions ?? this.o.mark?.(text, from) ?? [];
    rows.forEach((m, i) => {
      if (m.role === "user") {
        const marks = marksOf(m, m.content);
        const body = tagMentions(m.content, marks);
        push("user", room ? msgTag(m.author, metaOf(m).to ?? callsOf(marks), body) : body, files(m, i === lastUser));
      } else if (m.role === "assistant") {
        if (m.author === me) push("assistant", m.content);
        else {
          const spoken = metaOf(m).spoken ?? m.content.replace(/<nativeapi>[\s\S]*$/, "").trim();
          const marks = marksOf(m, spoken, m.author);
          if (spoken) push("user", msgTag(m.author, callsOf(marks), tagMentions(spoken, marks)));
        }
      } else if (m.role === "tool" && m.author === me && metaOf(m).screen) push("user", m.content, screenThumb(m));
      else if (m.role === "tool" && m.author === me) push("user", i > lastUser ? m.content : compactToolResult(m.content), i > lastUser ? [...files(m, true), ...shots(m, i)] : shots(m, i));
    });
    while (turns.length && turns[0].role !== "user") turns.shift();
    return turns;
  }

  /**
   * Jedna tura sima. `source` = jak przyszła wiadomość usera (głos/tekst), `action` = tryb z @ (ask | task).
   * Zwraca tekst ostatniej wypowiedzi (do łańcucha @ i snippetu listy).
   */
  async respond(source: "stt" | "typed", action: MentionAction = "ask"): Promise<string> {
    const { bus, store, sessionId, bot } = this.o;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.turn++;
    this.understanding = undefined;
    bus.emit("agent.thinking", { turn: this.turn, bot });
    bus.emit("agent.state", { state: "thinking", bot });
    const mode = prompt(source === "stt" ? "turn/mode-voice" : "turn/mode-text");
    // kontekst rozmowy (skład, workflow) zmienia się rzadko → przed historią; godzina, tryb i akcja zmieniają się co turę → na końcu,
    // za punktem cache (inaczej każda zmiana trybu unieważniałaby cache całej historii)
    let systemExtra = this.o.context();
    // godzina liczona przy każdym wywołaniu modelu — tura z narzędziami potrafi trwać kilkanaście minut
    const tail = () => [prompt("turn/now", { NOW: nowText() }), mode, MENTION_ACTIONS[action].prompt].filter(Boolean).join("\n");
    const startSeq = store.lastSeq(sessionId); // wiadomość, na którą odpowiadamy (do pamięci po turze)
    let last = "";
    // czytane przy każdym kroku: sim może wejść w tryb pulpitu albo z niego wyjść w środku tury (desktop.enter / desktop.exit)
    const desk = () => !!this.o.desktop?.();
    try {
      const budget = this.o.tools?.(action) ?? (action === "task" ? TOOLS_TASK : TOOLS_DEFAULT);
      for (let hop = 0; hop <= budget; hop++) {
        if (signal.aborted) return last;
        const screen = desk() ? await this.lookAtScreen(signal) : undefined;
        if (signal.aborted) return last;
        const r = await this.streamOnce(signal, systemExtra, tail(), screen);
        last = r.text || last;
        if (!r.block) {
          if (!signal.aborted) this.o.onTurnDone?.(exchangeOf(store.messagesSince(sessionId, startSeq - 1), bot));
          return last;
        }
        if (hop === budget) {
          // budżet wyczerpany: sim mówi, na czym stanął; user może dać nowy budżet („Kontynuuj”)
          this.pushTool(prompt("turn/budget", { BUDGET: budget }));
          const end = await this.streamOnce(signal, systemExtra, tail());
          last = end.text || last;
          if (!signal.aborted) bus.emit("tools.limit", { bot, limit: budget });
          return last;
        }
        const res = await this.runBlock(r.block, signal);
        // zadanie skończone: Esc między krokami znów przerywa turę (activeTaskId chroni tylko zadanie w toku)
        this.activeTaskId = null;
        this.pushTool(res.text, res.files, res.shots);
        // tryb pulpitu: anulowane zadanie kończy turę — inaczej sim po „Anuluj” klikałby dalej następnym blokiem
        if (desk() && res.cancelled) return last;
        if (res.mode !== undefined && res.mode !== desk()) {
          this.o.onDesktop?.(res.mode);
          systemExtra = this.o.context(); // zasady i narzędzia trybu wchodzą / wychodzą z kontekstu od następnego kroku
        }
        bus.emit("agent.state", { state: "thinking", bot });
      }
      return last;
    } finally {
      this.activeTaskId = null;
    }
  }

  /**
   * Tryb pulpitu: świeży zrzut tuż przed wywołaniem modelu. Zwraca kawałki na koniec wiadomości (za punktem cache): pełny
   * obraz + elementy aktywnego okna. Do historii trafia tylko nagłówek z miniaturą. Błąd (brak mostu, zgód) = notka zamiast ekranu.
   */
  private async lookAtScreen(signal: AbortSignal): Promise<(string | Media)[]> {
    const { link, store, bus, sessionId, bot } = this.o;
    let r: Awaited<ReturnType<AgentLink["call"]>>;
    try {
      r = await link.call("desktop.observe", { thumb: String(SCREEN_THUMB) }, sessionId, bot, signal);
    } catch (e) {
      return [prompt("turn/screen-off", { WHY: (e as Error).message })];
    }
    if (!r.ok) return [prompt("turn/screen-off", { WHY: r.text })];
    const d = (r.data ?? {}) as { images?: string[]; thumb?: string; head?: string; app?: string; window?: string };
    const shot = shotsOf({ data: d })[0];
    const thumb = d.thumb && SHOT_ID.test(d.thumb) ? d.thumb : shot;
    const time = new Date().toLocaleTimeString("pl-PL");
    store.addMessage(sessionId, "tool", bot, msg.screen.row(time, d.head ?? r.text.split("\n").slice(0, 2).join("\n")), { screen: { ...(shot ? { shot } : {}), ...(thumb ? { thumb } : {}) } });
    bus.emit("desktop.screen", { bot, shot, thumb, app: d.app, window: d.window });
    const vision = !!this.o.caps?.()?.vision;
    const image = shot && vision && this.o.shotsDir ? readShot(this.o.shotsDir, shot) : null;
    return [prompt("turn/screen", { TIME: time }), ...(image ? [image] : []), ...(vision ? [] : [msg.screen.noVision()]), r.text];
  }

  /** Wynik narzędzia do historii. `files` = pliki, które model ma zobaczyć w następnym kroku (files.look); `shots` = obrazy z wyniku narzędzia. */
  private pushTool(text: string, files?: string[], shots?: string[]) {
    const meta = { ...(files?.length ? { files } : {}), ...(shots?.length ? { shots } : {}) };
    this.o.store.addMessage(this.o.sessionId, "tool", this.o.bot, text, Object.keys(meta).length ? meta : undefined);
  }

  private async streamOnce(signal: AbortSignal, systemExtra: string, tail: string, tailParts?: (string | Media)[]): Promise<{ block: NativeBlock | null; text: string }> {
    const { bus, llm, store, sessionId, bot } = this.o;
    let sayId: string | null = null;
    let spoken = "";
    const parser = new ToolStreamParser((delta) => {
      if (!delta.trim() && !sayId) return;
      if (!sayId) {
        sayId = newId("say");
        bus.emit("say.start", { sayId, bot, voice: this.o.voice() });
      }
      spoken += delta;
      bus.emit("say.text", { sayId, delta, bot });
    });
    let full = "";
    let usage: ReplyUsage | undefined;
    let cut: ReplyCut | undefined;
    const { maxTokens, thinking } = this.o.reply();
    try {
      const res = await llm.stream(this.o.system(), this.history(), (d) => parser.push(d), { signal, stopSequences: [CLOSE_TAG], maxTokens, thinking, systemExtra, tail, tailParts, cacheHistory: true });
      usage = usageView(res.usage);
      cut = cutOf(res.stopReason, res.usage, maxTokens, this.o.caps?.());
      if (cut) this.o.bus.emit("log", { level: "info", message: `odpowiedź @${bot} ucięta — ${cut.reason === "context" ? "skończył się kontekst modelu" : `limit ${maxTokens} tokenów`}` });
      if (res.usage.input || res.usage.cacheRead) this.o.bus.emit("log", { level: "info", message: `[llm @${bot}] wejście ${res.usage.input} + cache ${res.usage.cacheRead ?? 0} (zapis ${res.usage.cacheWrite ?? 0}) · wyjście ${res.usage.output}` });
      full = res.text;
    } catch (e) {
      if (signal.aborted) return { block: null, text: "" };
      bus.emit("agent.error", { message: (e as Error).message, bot });
      const sorry = "Coś mi się urwało w głowie, powtórz.";
      if (!sayId) {
        sayId = newId("say");
        bus.emit("say.start", { sayId, bot });
      }
      bus.emit("say.text", { sayId, delta: sorry, bot });
      bus.emit("say.end", { sayId, text: spoken + sorry, bot });
      return { block: null, text: spoken + sorry };
    }
    const block = parser.finish();
    const text = spoken.trim();
    if (sayId) bus.emit("say.end", { sayId, text, bot });
    const closed = withClosedTag(full);
    const mentions = text ? (this.o.mark?.(text, bot) ?? []) : [];
    if (block) cut = undefined; // narzędzie i tak rusza, sim zaraz mówi dalej
    const m = store.addMessage(sessionId, "assistant", bot, closed, { spoken: text, hasBlock: !!block, ...(mentions.length ? { mentions } : {}), ...(usage ? { usage } : {}), ...(cut ? { cut } : {}) });
    // przed assistant.message — UI wie jeszcze, do której wypowiedzi w wątku to należy
    bus.emit("reply.done", { messageId: m.id, bot, ...(usage ? { usage } : {}), ...(cut ? { cut } : {}) });
    if (text) bus.emit("assistant.message", { messageId: m.id, text, bot, ...(mentions.length ? { mentions } : {}) });
    return { block, text };
  }

  /** Blok → task w agent serverze (jako ten sim) → tekst <nativeresult> dla modelu. */
  private async runBlock(block: NativeBlock, signal: AbortSignal): Promise<{ text: string; files?: string[]; shots?: string[]; /** user anulował zadanie agenta */ cancelled?: boolean; /** sim zmienił tryb: true = desktop.enter, false = desktop.exit (ostatnie udane w bloku) */ mode?: boolean }> {
    const { bus, link, bot } = this.o;
    bus.emit("agent.state", { state: "working", bot });
    const isLocal = (name: string) => !!this.o.local && !!this.o.isLocal?.(name);
    // plan mieszany (np. mcp.robot.jedz → camera.look): agent nie zna lokalnych narzędzi, więc kroki idą po kolei —
    // lokalne tutaj, pozostałe jako osobne zadania agenta. Każdy krok ma własną kartę w wątku.
    if (block.kind === "plan" && block.steps.some((s) => isLocal(s.name)) && !block.steps.every((s) => isLocal(s.name))) return this.runMixedPlan(block.steps, signal);
    const callId = newId("call");
    const t0 = Date.now();
    bus.emit("tool.call", { callId, block, bot });
    let text: string;
    let ok = false;
    let shots: string[] = [];
    let byUser = false;
    let mode: boolean | undefined;
    // plan z samych lokalnych narzędzi (np. kilka files.read) — kroki po kolei tutaj, agent server ich nie zna
    if (block.kind === "plan" && this.o.local && this.o.isLocal && block.steps.length && block.steps.every((s) => this.o.isLocal!(s.name))) {
      const rs: LocalResult[] = [];
      for (const st of block.steps) rs.push((await this.o.local(st)) ?? { text: nativeResult(st.name, msg.task.notRun(), { ok: "false" }) });
      text = nativeResult("plan", rs.map((r, i) => `<step id="${block.steps[i].id}" name="${block.steps[i].name}" status="completed">\n${r.text}\n</step>`).join("\n\n"), { ok: "true" });
      const files = rs.flatMap((r) => r.files ?? []);
      const shots = rs.flatMap((r) => r.shots ?? []);
      bus.emit("tool.result", { callId, ok: true, ms: Date.now() - t0, text, bot, found: rs.flatMap((r) => r.found ?? []), shots });
      return { text, files, shots };
    }
    // lokalne narzędzia (memory.search, files.*) — bez agent servera
    if (block.kind === "direct" && this.o.local) {
      const local = await Promise.all(block.calls.map((c) => this.o.local!(c)));
      if (local.every((x) => x !== null)) {
        const rs = local as LocalResult[];
        text = rs.map((r) => r.text).join("\n\n");
        const found = rs.flatMap((r) => r.found ?? []);
        const files = rs.flatMap((r) => r.files ?? []);
        const shots = rs.flatMap((r) => r.shots ?? []);
        const understanding = rs.find((r) => r.understanding)?.understanding;
        if (understanding) this.understanding = understanding;
        bus.emit("tool.result", { callId, ok: rs.every((r) => r.ok !== false), ms: Date.now() - t0, text, bot, found, shots, ...(understanding ? { understanding } : {}) });
        return { text, files, shots };
      }
    }
    try {
      const r = await link.submit(block, this.o.sessionId, bot, (taskId) => {
        this.activeTaskId = taskId;
        bus.emit("agent.state", { state: "working", taskId, bot });
      }, { understanding: this.understanding });
      // pełny wynik narzędzi zawsze (także po anulowaniu: raport z tego, co zdążyło się zrobić), pod nazwą narzędzia
      ok = r.ok;
      byUser = r.state === "cancelled";
      for (const p of r.parts) if (p.ok && (p.name === "desktop.enter" || p.name === "desktop.exit")) mode = p.name === "desktop.enter";
      // obrazy oddane przez narzędzie (MCP: bloki image → data.images = id zrzutów) — model zobaczy je w następnym kroku
      shots = r.parts.flatMap(shotsOf);
      const cancelled = r.state === "cancelled" ? { task: "cancelled_by_user" } : {};
      if (block.kind === "direct") {
        text = r.parts.length ? r.parts.map((p) => nativeResult(p.name, p.text, { ok: String(p.ok), status: p.status, ...cancelled })).join("\n\n") : nativeResult(block.calls[0]?.name ?? "task", r.state === "cancelled" ? msg.task.cancelledEarly() : msg.task.error(r.error ?? r.state), { ok: "false", status: r.state === "cancelled" ? "cancelled_by_user" : "failed" });
      } else {
        const steps = r.parts.map((p) => `<step id="${p.stepId}" name="${p.name}" status="${p.status ?? (p.ok ? "completed" : "failed")}">\n${p.text}\n</step>`).join("\n\n");
        text = nativeResult("plan", steps || msg.task.error(r.error ?? r.state), { ok: String(r.ok), ...cancelled });
      }
    } catch (e) {
      text = nativeResult("task", msg.task.error(escapeXml((e as Error).message)));
    }
    bus.emit("tool.result", { callId, taskId: this.activeTaskId ?? undefined, ok, ms: Date.now() - t0, text, bot, shots });
    return { text, shots, cancelled: byUser, mode };
  }

  /** Plan z narzędziami lokalnymi i agenta: kroki po kolei, w kolejności z planu; błąd kroku nie zatrzymuje następnych (sim widzi status każdego). */
  private async runMixedPlan(steps: PlanStep[], signal: AbortSignal): Promise<{ text: string; files?: string[]; shots?: string[] }> {
    const { bus, link, bot } = this.o;
    const out: string[] = [];
    const files: string[] = [];
    const shots: string[] = [];
    let allOk = true;
    for (const st of steps) {
      if (signal.aborted) {
        out.push(`<step id="${st.id}" name="${st.name}" status="skipped">\n${msg.task.interrupted()}\n</step>`);
        allOk = false;
        continue;
      }
      const callId = newId("call");
      const t0 = Date.now();
      const call: NativeCall = { name: st.name, args: st.args };
      bus.emit("tool.call", { callId, block: { kind: "direct", calls: [call] }, bot });
      let text: string;
      let ok = false;
      let mine: string[] = [];
      let taskId: string | undefined;
      if (this.o.isLocal!(st.name)) {
        const r = (await this.o.local!(call)) ?? { text: nativeResult(st.name, msg.task.notRun(), { ok: "false" }) };
        text = r.text;
        ok = !/^<nativeresult[^>]*\bok="false"/.test(r.text);
        mine = r.shots ?? [];
        files.push(...(r.files ?? []));
      } else {
        try {
          const r = await link.submit({ kind: "direct", calls: [call] }, this.o.sessionId, bot, (id) => {
            this.activeTaskId = taskId = id;
            bus.emit("agent.state", { state: "working", taskId: id, bot });
          }, { understanding: this.understanding });
          const p = r.parts[0];
          ok = r.ok;
          text = p ? nativeResult(p.name, p.text, { ok: String(p.ok), status: p.status }) : nativeResult(st.name, msg.task.error(r.error ?? r.state), { ok: "false", status: r.state === "cancelled" ? "cancelled_by_user" : "failed" });
          mine = r.parts.flatMap(shotsOf);
        } catch (e) {
          text = nativeResult(st.name, msg.task.error(escapeXml((e as Error).message)), { ok: "false" });
        }
      }
      bus.emit("tool.result", { callId, taskId, ok, ms: Date.now() - t0, text, bot, shots: mine });
      shots.push(...mine);
      allOk &&= ok;
      out.push(`<step id="${st.id}" name="${st.name}" status="${ok ? "completed" : "failed"}">\n${text}\n</step>`);
    }
    return { text: nativeResult("plan", out.join("\n\n"), { ok: String(allOk) }), files, shots };
  }
}

/** Wiadomość w historii pokoju: `<msg from="ksiegowy" to="sima">…</msg>`; `to` = kto został zawołany (pusto = nikt). */
export function msgTag(from: string, to: string[], body: string): string {
  return `<msg from="${from}"${to.length ? ` to="${to.join(" ")}"` : ""}>\n${body.replace(/<\/msg>/g, "<\\/msg>")}\n</msg>`;
}
/** Kogo wiadomość woła — zawołani simy z wzmianek (bez `ref`). */
function callsOf(marks: MentionMark[]): string[] {
  return [...new Set(marks.filter((m) => m.kind === "sim" && !m.ref).map((m) => m.id))];
}

/** Ile obrazów z wyników narzędzi sim widzi naraz w jednej turze (łańcuch z kamerą: przed / po + zapas). */
const SHOTS_MAX = 4;
/** Po tylu minutach klatka wraca do notki tekstowej (żeby stare obrazy nie jechały w każdej wiadomości bez końca). */
const SHOTS_TTL_MS = 10 * 60_000;
const SHOT_ID = /^[\w-]{1,80}$/;
/** Tryb pulpitu: dłuższy bok miniatury ekranu w historii (aktualny ekran idzie w pełnej rozdzielczości, poza historią). */
const SCREEN_THUMB = 640;
/** Tryb pulpitu: co ile klatek przesuwa się okno miniatur w historii. */
const SCREENS_STEP = 4;
/** Obrazy z wyniku narzędzia agenta (MCP: bloki image → data.images = id zrzutów). */
const shotsOf = (p: { data?: unknown }): string[] => { const im = (p.data as { images?: unknown } | undefined)?.images; return Array.isArray(im) ? im.filter((x): x is string => typeof x === "string" && SHOT_ID.test(x)) : []; };
function readShot(dir: string, id: string): Media | null {
  if (!SHOT_ID.test(id)) return null;
  for (const [ext, mime] of [["jpg", "image/jpeg"], ["png", "image/png"]] as const) {
    const f = join(dir, `${id}.${ext}`);
    if (existsSync(f)) return { kind: "image", data: readFileSync(f), mime, name: `${id}.${ext}` };
  }
  return null;
}

type Meta = { screen?: { shot?: string; thumb?: string }; to?: string[]; mentions?: MentionMark[]; spoken?: string; files?: string[]; shots?: string[]; scope?: { refs: { path: string; type: "dir" | "file"; count: number }[]; files: string[] } };
const metaOf = (m: MessageRow): Meta => {
  try {
    return m.meta ? (JSON.parse(m.meta) as Meta) : {};
  } catch {
    return {};
  }
};

/** Do pamięci: ostatnia wiadomość usera + to, co ten sim powiedział w tej turze (bez narzędzi). */
export function exchangeOf(rows: MessageRow[], bot: string): Turn[] {
  const out: Turn[] = [];
  for (const m of rows) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "assistant" && m.author === bot) out.push({ role: "assistant", content: metaOf(m).spoken ?? m.content });
  }
  const lastUser = out.map((t) => t.role).lastIndexOf("user");
  return lastUser === -1 ? out : out.slice(lastUser);
}
