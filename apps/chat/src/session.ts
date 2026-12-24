// SESSION (rozmowa) — maszyna stanów jednej rozmowy z wieloma simami. Żyje w procesie niezależnie od okna przeglądarki:
//   listening → (utterance → STT) → thinking → [working ⇄ waiting_user] → speaking → listening
// Wiadomość usera → parser @ → kolejka simów (każdy ma własny BotRunner) → sim może zawołać innego sima (@nazwa)
// albo usera (@imię → powiadomienie). Łańcuch sim→sim ma limit głębokości, żeby się nie zapętlić.
// Half-duplex: gdy sim mówi, VAD jest wyciszony. Podczas zadania agenta zwykłe wypowiedzi nie idą do LLM —
// transkrypcja trafia do command routera (zatrzymaj / wznów / anuluj / przejmuję kontrolę).
import { EventBus, nativeResult, markMentions, matchVoiceCommand, parseMentions, resolveTargets, voiceAddress, type AgentEvent, type LlmAdapter, type MentionAction, type MentionMark } from "@qwe/core";
import { EnergyVad, VoicePipeline, asVoiceBus, transcribe, type VoiceConfig } from "@qwe/voice";
import type { AgentLink } from "./agent-link.js";
import { SIMA, canEnterDesktop, conversationPrompt, type BotRegistry, type MemoryView } from "./bots.js";
import { msg as texts } from "./messages.js";
import { BotRunner, exchangeOf } from "./chat.js";
import type { ContextKeeper } from "./context.js";
import { LOCAL_TOOLS, recentConversations, runLocalTool, type RecapWriter } from "./recall.js";
import { join } from "node:path";
import { CAMERA_TOOLS, camera, runCameraTool } from "./camera.js";
import { viewPlace } from "@qwe/sandbox";
import { FILE_TOOLS, SCOPE_RE, fileKind, filesDir, listAll, resolveScope, runFileTool } from "./files.js";
import { UNDERSTAND_TOOLS, runUnderstand, understandInput } from "./understand.js";
import { prompt } from "./prompts.js";
import type { ReplyConfig } from "./reply.js";
import type { AgentState, ChatBus, ChatEvents } from "./events.js";
import { CHAIN_DEFAULT, TOOLS_DEFAULT, TOOLS_TASK, type Store } from "./store.js";

/** Eventy, których nie zapisujemy do bazy (za częste albo bez wartości przy odtwarzaniu). */
const NO_PERSIST = new Set(["session.title", "session.members", "session.workflow", "say.text", "say.start", "say.end", "assistant.message", "reply.done", "reply.removed", "user.text", "agent.state", "user.level", "voice.chunk", "voice.end", "voice.played", "voice.abort", "agent.thinking", "log", "user.utterance", "user.heard", "agent.event", "session.voice", "bot.turn", "mention.user", "mention.absent", "chain.limit", "desktop.mode", "session.stopped"]);
/** Z agent servera zapisujemy to, co UI odtwarza jako karty — także plan i kroki subagenta (bez nich panel po przeładowaniu gubił plan). */
const PERSIST_AGENT = /^(task\.|process\.(started|exited|denied|unavailable)|plan\.|step\.|web\.(started|completed|step|search|read)|tool\.|hello\.)/;
/** sim → sim → sim: tyle maks. ogniw po wiadomości usera. */
type QueueItem = { name: string; action: MentionAction; by: string; joined: boolean };
/** Migawka pamięci w prompcie odświeża się po takiej przerwie (cache promptu i tak już wygasł — odświeżenie nic nie kosztuje). */
const MEMORY_REFRESH_IDLE_MS = 5 * 60_000;

export interface SessionDeps {
  store: Store;
  llm: LlmAdapter;
  link: AgentLink;
  voice: VoiceConfig;
  bots: BotRegistry;
  /** Limit odpowiedzi i myślenie — funkcja, bo user zmienia je w trakcie rozmowy (menu tokenów). */
  reply: () => ReplyConfig;
  /** Katalog danych — folder rozmowy z plikami to <dataDir>/sessions/<id>/files. */
  dataDir: string;
  /** Kroczące streszczenie rozmowy (po turze, w tle). */
  context?: ContextKeeper;
  /** Recap rozmowy (do pamięci poprzednich rozmów) — po ciszy. */
  recaps?: RecapWriter;
  /** Zmiana widoczna na liście rozmów (snippet, nieprzeczytane, tytuł, skład) → lobby. */
  onListChange?: (id: string) => void;
}

export class ChatSession {
  readonly bus: ChatBus = new EventBus<ChatEvents>();
  readonly vad: EnergyVad;
  readonly voice: VoicePipeline;
  private runners = new Map<string, BotRunner>();
  /** Simy, które skończyły wypowiedź w bieżącym przebiegu kolejki — po nim zapisują pamięć. */
  private spoke = new Set<string>();
  private state: AgentState = "idle";
  private taskId: string | null = null;
  private utterQueue: Promise<void> = Promise.resolve();
  private busy: Promise<void> = Promise.resolve();
  /** Pokolenie łańcucha: Stop/Esc i nowa wiadomość usera je podbijają — trwający łańcuch kończy się po bieżącej wypowiedzi. */
  private gen = 0;
  /** Kolejka zatrzymana na limicie łańcucha — „Kontynuuj” ją wznawia. */
  private pending: { queue: QueueItem[]; source: "stt" | "typed" } | null = null;
  private current: BotRunner | null = null;
  private currentBot: string | null = null;
  /** Pamięć w prompcie simów tej rozmowy — zamrożona, żeby nowy fakt w trakcie nie unieważniał cache promptu.
   *  Odświeża się przy nowym streszczeniu rozmowy albo po przerwie (> MEMORY_REFRESH_IDLE_MS). W samej rozmowie
   *  świeży fakt i tak jest w historii, więc sim go zna. */
  private mem: { seq: number; at: number; user: string[]; sims: Map<string, string[]> } | null = null;
  clients = 0;

  constructor(readonly id: string, private d: SessionDeps) {
    this.vad = new EnergyVad(d.voice.micSampleRate, d.voice.vad, d.voice.frameMs);
    this.voice = new VoicePipeline(asVoiceBus(this.bus), d.voice);
    this.voice.enabled = !!d.store.getSession(id)?.voice;

    this.vad.onLevel((rms, speaking) => this.bus.emit("user.level", { rms, speaking }));
    this.vad.onUtterance((u) => {
      this.bus.emit("user.heard", { durationMs: u.durationMs });
      this.bus.emit("user.utterance", u);
    });
    this.bus.on("user.utterance", (u) => (this.utterQueue = this.utterQueue.then(() => this.onUtterance(u.pcm, u.sampleRate, u.durationMs)).catch(() => {})));

    this.bus.on("say.start", () => this.setState("speaking"));
    this.bus.on("agent.state", ({ state, taskId }) => {
      if (taskId) this.taskId = taskId;
      if (state === "working" || state === "thinking") this.state = state;
    });
    this.bus.on("user.interrupt", () => this.interrupt());
    this.bus.on("session.voice", ({ on }) => {
      this.voice.enabled = on;
      d.store.setVoice(id, on);
      if (!on) this.bus.emit("voice.abort", {});
      // stan spoczynku idzie za głosem: bez tego po wyłączeniu głosu w nagłówku rozmowy zostawało „słucham”
      if (on && this.state === "idle") this.setState("listening");
      else if (!on && this.state === "listening") this.setState("idle");
    });
    this.bus.on("session.reset", () => {
      this.cancelAll();
      d.store.clearMessages(id);
      d.onListChange?.(id);
    });
    this.bus.on("agent.event", (e) => {
      if (e.type === "task.waiting") this.setState("waiting_user", e.taskId);
      else if (e.type === "task.resumed") this.setState("working", e.taskId);
    });
    // snippet + nieprzeczytane: sim powiedział, a nikt nie patrzy (albo zawołał usera)
    this.bus.on("assistant.message", ({ text, bot }) => {
      d.store.setSnip(id, `${bot}: ${text}`, this.clients === 0);
      d.onListChange?.(id);
    });
    this.bus.on("mention.user", () => {
      if (this.clients) return;
      d.onListChange?.(id);
    });

    // persystencja: wszystko poza szumem
    this.bus.onAny((name, payload) => {
      const n = String(name);
      if (n === "agent.event") {
        const e = payload as AgentEvent;
        if (PERSIST_AGENT.test(e.type)) d.store.addEvent(id, e.type, { ...e.data, stepId: e.stepId, planId: e.planId, seq: e.seq }, e.taskId, e.at);
        return;
      }
      if (NO_PERSIST.has(n)) return;
      if (n === "tool.result") {
        const p = payload as ChatEvents["tool.result"];
        d.store.addEvent(id, n, { callId: p.callId, ok: p.ok, ms: p.ms, bot: p.bot, found: p.found, shots: p.shots, understanding: p.understanding }, p.taskId);
        return;
      }
      d.store.addEvent(id, n, payload, this.taskId ?? undefined);
    });
  }

  // ── skład rozmowy ──
  get members(): string[] {
    return (this.d.store.getSession(this.id)?.members ?? []).filter((m) => this.d.bots.get(m));
  }
  /** Prowadzący = pierwszy sim (odpowiada bez @). */
  get lead(): string | undefined {
    return this.members[0];
  }
  /** `by` = slug usera albo nazwa sima, który zawołał (@). Dodany przez usera od razu prowadzi. */
  addMember(name: string, by = this.d.bots.getUser().slug) {
    if (!this.d.bots.get(name)) throw new Error(`nieznany sim: ${name}`);
    const m = this.members;
    if (m.includes(name)) return;
    const byUser = by === this.d.bots.getUser().slug;
    this.d.store.setMembers(this.id, byUser ? [name, ...m] : [...m, name]);
    this.bus.emit("session.members", { members: this.members, joined: name, by, ...(byUser && m[0] ? { lead: name, prev: m[0] } : {}) });
    this.bus.emit("log", { level: "info", message: `[rozmowa] @${name} dołącza (@${by})` });
    this.d.onListChange?.(this.id);
  }
  /**
   * Prowadzący (odpowiada na wiadomości bez @) = pierwszy członek. Zmienia go user: @sim w wiadomości, chip „Odpowiada”
   * nad polem albo dodanie sima. Sim wołający innego sima prowadzącego nie zmienia.
   */
  setLead(name: string, by = this.d.bots.getUser().slug) {
    const m = this.members;
    if (!m.includes(name) || m[0] === name) return;
    this.d.store.setMembers(this.id, [name, ...m.filter((x) => x !== name)]);
    this.bus.emit("session.members", { members: this.members, lead: name, prev: m[0], by });
    this.d.onListChange?.(this.id);
  }
  /**
   * @sim spoza rozmowy zawołany przez usera → przejmuje rozmowę: wchodzi jako prowadzący, a Sima (pośrednik) wychodzi.
   * Inni simy-specjaliści zostają. User chce specjalisty — rozmawia z nim, nie przez Simę.
   */
  takeOver(names: string[], by = this.d.bots.getUser().slug) {
    const fresh = names.filter((n) => this.d.bots.get(n) && !this.members.includes(n));
    if (!fresh.length) return;
    const before = this.members;
    const keep = before.filter((m) => m !== SIMA || names.includes(SIMA));
    const left = before.find((m) => !keep.includes(m));
    this.d.store.setMembers(this.id, [...fresh, ...keep]);
    if (left) this.runners.delete(left);
    fresh.forEach((name, i) => this.bus.emit("session.members", { members: this.members, joined: name, by, ...(i === 0 ? { lead: fresh[0], prev: before[0], ...(left ? { left } : {}) } : {}) }));
    this.bus.emit("log", { level: "info", message: `[rozmowa] ${fresh.map((n) => "@" + n).join(", ")} przejmuje rozmowę${left ? ` (zamiast @${left})` : ""}` });
    this.d.onListChange?.(this.id);
  }
  removeMember(name: string) {
    const m = this.members.filter((x) => x !== name);
    this.d.store.setMembers(this.id, m);
    this.runners.delete(name);
    this.bus.emit("session.members", { members: m, left: name });
    this.d.onListChange?.(this.id);
  }
  setWorkflow(workflowId: string | null) {
    const w = workflowId ? this.d.store.getWorkflow(workflowId) : undefined;
    if (workflowId && !w) throw new Error("nieznany workflow");
    this.d.store.setWorkflow(this.id, w ? w.id : null);
    this.bus.emit("session.workflow", { workflowId: w ? w.id : null, name: w?.name });
    this.d.onListChange?.(this.id);
  }
  get workflow() {
    const id = this.d.store.getSession(this.id)?.workflow_id;
    return id ? (this.d.store.getWorkflow(id) ?? null) : null;
  }

  /** Ile podłączonych okien to aplikacja Simbot (Electron) — tylko ona umie zwinąć się do widgetu. */
  shells = 0;
  private deskBy: "sim" | "user" = "user";
  /** Mikrofon trzyma widget (WS `voice` z `desktop: true`) — wypowiedzi usera idą w trybie pulpitu. */
  voiceDesktop = false;
  /** desktop.enter / desktop.exit: odmowa bez zadania w agencie, gdy nie ma sensu (null = puść do agenta, tam zgoda usera i wynik). */
  private desktopGate(bot: string, name: string): { text: string; ok: boolean } | null {
    const no = (text: string) => ({ text: nativeResult(name, text, { ok: "false" }), ok: false });
    if (name === "desktop.exit") return this.desktop ? null : no(texts.screen.notIn());
    if (this.desktop) return no(texts.screen.already());
    const spec = this.d.bots.get(bot);
    if (!spec || !canEnterDesktop(spec.manifest)) return no(texts.screen.disabled());
    if (!this.shells) return no(texts.screen.noShell());
    return null;
  }
  /** null = jeszcze nie wiadomo (po restarcie: z ostatniej wiadomości usera). */
  private desk: boolean | null = null;
  /** Tryb pulpitu: ostatnia wiadomość usera przyszła z widgetu albo przez „Na pulpicie” — tura dostaje zrzut ekranu i narzędzia desktop.*. */
  get desktop(): boolean {
    if (this.desk === null) {
      const last = this.d.store.messagesSince(this.id, 0).filter((m) => m.role === "user").pop();
      try {
        this.desk = !!(last?.meta && (JSON.parse(last.meta) as { desktop?: boolean }).desktop);
      } catch {
        this.desk = false;
      }
    }
    return this.desk;
  }

  private runner(bot: string): BotRunner {
    let r = this.runners.get(bot);
    if (!r) {
      r = new BotRunner({
        sessionId: this.id,
        bot,
        bus: this.bus,
        llm: this.d.llm,
        link: this.d.link,
        store: this.d.store,
        system: () => this.d.bots.systemPrompt(bot, this.memoryFor(bot)),
        context: () =>
          conversationPrompt({
            bot,
            members: this.members.map((n) => ({ name: n, description: this.d.bots.get(n)?.manifest.description ?? "" })),
            user: this.d.bots.getUser(),
            workflow: this.workflow,
            recent: this.recent(),
            camera: camera.on,
            desktop: this.desktop,
            desktopBy: this.deskBy,
          }),
        local: (call) =>
          call.name === "desktop.enter" || call.name === "desktop.exit"
            ? this.desktopGate(bot, call.name)
            : LOCAL_TOOLS.has(call.name)
            ? runLocalTool(this.d.store, call, this.id, this.d.bots.getUser().name)
            : FILE_TOOLS.has(call.name)
              ? runFileTool(this.filesDir, call, this.chatCaps())
              : CAMERA_TOOLS.has(call.name)
                ? runCameraTool(call, { dataDir: this.d.dataDir, vision: !!this.chatCaps().vision })
                : UNDERSTAND_TOOLS.has(call.name)
                  ? runUnderstand(this.d.llm, call, (hint) => this.understandInput(bot, hint))
                  : null,
        isLocal: (name) => LOCAL_TOOLS.has(name) || FILE_TOOLS.has(name) || CAMERA_TOOLS.has(name) || UNDERSTAND_TOOLS.has(name),
        filesDir: () => this.filesDir,
        attachDir: filesDir(this.d.dataDir, this.id),
        shotsDir: join(this.d.dataDir, "screenshots"),
        desktop: () => this.desktop,
        onDesktop: (on) => {
          // blok z kilkoma wywołaniami omija bramkę local() — tu druga, ta sama
          if (on && this.desktopGate(bot, "desktop.enter")) return;
          this.desk = on;
          this.deskBy = "sim";
          this.bus.emit("desktop.mode", { on, bot });
        },
        tools: (action) => this.workflow?.tools ?? (action === "task" ? TOOLS_TASK : TOOLS_DEFAULT),
        caps: () => this.chatCaps(),
        room: () => (this.members.length > 1 ? this.members : null),
        mark: (text, from) => this.mark(text, from),
        voice: () => this.d.bots.get(bot)?.manifest.look?.voice ?? "",
        reply: this.d.reply,
        // pamięć zapisujemy raz na cały przebieg (wiadomość usera + łańcuch simów), nie po każdej wypowiedzi — patrz runQueue
        onTurnDone: () => void this.spoke.add(bot),
      });
      this.runners.set(bot, r);
    }
    return r;
  }
  /** Materiał dla <understand />: prośba w całości, rozmowa, pamięć, umiejętności sima i pliki rozmowy. */
  private understandInput(bot: string, hint: string) {
    let files: string[] = [];
    try {
      files = listAll(this.filesDir).filter((e) => e.type === "file").slice(0, 300).map((e) => e.path);
    } catch {
      /* folder rozmowy jeszcze nie istnieje */
    }
    return understandInput({ messages: this.d.store.messages(this.id), summary: this.d.store.getSummary(this.id).summary, hint, user: this.d.bots.getUser().name, sim: bot, memory: this.memoryFor(bot), skills: this.d.bots.get(bot)?.skills ?? [], files });
  }
  /** Wzmianki w tekście (meta.mentions): simy, user, pliki i foldery tej rozmowy. `calls` = kogo user faktycznie zawołał. */
  mark(text: string, from?: string, calls?: string[]): MentionMark[] {
    if (!text.includes("@")) return [];
    const { bots } = this.d;
    return markMentions(text, { known: bots.names(), user: bots.getUser().slug, from, calls, file: (p) => fileKind(this.filesDir, p) });
  }
  /** Korzeń plików rozmowy = miejsce pracy terminala: folder rozmowy albo własny folder usera (place.json). */
  get filesDir() {
    return viewPlace(this.d.dataDir, this.id).dir;
  }
  /** Co potrafi model rozmowy (obrazy, PDF) — od tego zależy, jak pliki trafiają do kontekstu. */
  chatCaps() {
    return this.d.llm.caps?.("chat") ?? { provider: "anthropic" as const, model: "", vision: true, thinking: "optional" as const, mock: this.d.llm.mock };
  }
  get activeTaskId(): string | null {
    return this.current?.activeTaskId ?? this.taskId;
  }

  /** Lista ostatnich rozmów w kontekście — liczona raz na rozmowę (stabilny prefiks dla cache). */
  private recentCache: { title: string; day: string }[] | null = null;
  private recent() {
    return (this.recentCache ??= recentConversations(this.d.store, this.id));
  }

  private memoryFor(bot: string): MemoryView {
    const seq = this.d.store.getSummary(this.id).seq;
    const now = Date.now();
    if (!this.mem || this.mem.seq !== seq || now - this.mem.at > MEMORY_REFRESH_IDLE_MS) this.mem = { seq, at: now, user: this.d.bots.userMemory(), sims: new Map() };
    this.mem.at = now;
    if (!this.mem.sims.has(bot)) this.mem.sims.set(bot, this.d.bots.memoryView(bot).sim);
    return { user: this.mem.user, sim: this.mem.sims.get(bot)! };
  }

  /** Pamięć po turze — async, bez blokowania rozmowy; UI dostaje chip „zapamiętałem” (osobno: o userze / notatki sima). */
  private async remember(bot: string, exchange: Parameters<BotRegistry["remember"]>[1]) {
    try {
      const r = await this.d.bots.remember(bot, exchange, this.d.store.getSummary(this.id).summary);
      if (r.user.added.length || r.user.removed.length) this.bus.emit("memory.saved", { agent: bot, scope: "user", added: r.user.added, removed: r.user.removed });
      if (r.sim.added.length || r.sim.removed.length) this.bus.emit("memory.saved", { agent: bot, scope: "sim", added: r.sim.added, removed: r.sim.removed });
    } catch (e) {
      this.bus.emit("log", { level: "warn", message: `[memory] ${(e as Error).message}` });
    }
  }

  /** Event z agent servera (po sessionId) → bus sesji. */
  onAgentEvent(e: AgentEvent) {
    this.bus.emit("agent.event", e);
  }

  /** PCM s16le 16k z przeglądarki. */
  pushAudio(chunk: Buffer) {
    this.vad.push(chunk);
  }

  sendText(text: string, files: string[] = [], desktop = false) {
    this.handleText(text, "typed", files, desktop);
  }

  private async onUtterance(pcm: Buffer, sampleRate: number, durationMs: number) {
    const t0 = Date.now();
    let text: string;
    try {
      text = await transcribe({ pcm, sampleRate, durationMs }, this.d.voice);
    } catch (e) {
      this.bus.emit("log", { level: "error", message: `[stt] ${(e as Error).message}` });
      return;
    }
    this.bus.emit("log", { level: "info", message: `🗣 (${(durationMs / 1000).toFixed(1)}s, stt ${Date.now() - t0}ms) ${text || "<cisza>"}` });
    if (!text) return;
    this.handleText(text, "stt", [], this.voiceDesktop);
  }

  /** `desktop`: wiadomość z widgetu / „Na pulpicie” (tryb pulpitu); głos idzie za oknem, które słucha (`voiceDesktop`: widget → pulpit, apka → rozmowa). */
  private handleText(text: string, source: "stt" | "typed", files: string[] = [], desktop?: boolean) {
    // komputer pracuje → tylko komendy sterujące (głosem albo z pola tekstowego)
    if (this.state === "working" || this.state === "waiting_user") {
      const cmd = matchVoiceCommand(text);
      if (cmd) {
        this.bus.emit("user.command", { command: cmd, text });
        void this.command(cmd);
        return;
      }
      if (source === "stt") {
        this.bus.emit("log", { level: "info", message: `[router] komputer pracuje — ignoruję: "${text}"` });
        return;
      }
      this.bus.emit("log", { level: "warn", message: "komputer pracuje — napisz „zatrzymaj”, „wznów”, „anuluj” albo poczekaj na wynik" });
      return;
    }
    // nowa wiadomość ma pierwszeństwo: łańcuch simów kończy się po bieżącej wypowiedzi
    this.gen++;
    this.pending = null;
    const run = () => this.respondTo(text, source, files, desktop);
    this.busy = this.busy.then(run, run);
  }

  /** Limit łańcucha z workflow rozmowy (pole „Simy wołają się bez Ciebie”); bez workflow albo bez wyboru — CHAIN_DEFAULT. */
  chainLimit(): number {
    return this.workflow?.chain ?? CHAIN_DEFAULT;
  }

  /** „Kontynuuj” po limicie łańcucha: simy grają dalej od miejsca, w którym stanęły. */
  continueChain() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    const run = () => this.runQueue(p.queue, p.source);
    this.busy = this.busy.then(run, run);
  }

  /** „Kontynuuj” po wyczerpaniu budżetu narzędzi: ten sam sim dostaje nowy budżet i pracuje dalej. */
  continueTools(bot: string) {
    if (!this.members.includes(bot)) return;
    const run = async () => {
      this.d.store.addMessage(this.id, "tool", bot, prompt("turn/continue"));
      await this.runQueue([{ name: bot, action: "task", by: this.d.bots.getUser().slug, joined: false }], "typed");
    };
    this.busy = this.busy.then(run, run);
  }

  /** „Powtórz” pod uciętą odpowiedzią: wyrzuca ją i ten sam sim odpowiada jeszcze raz (zwykle już z wyższym limitem). Tylko ostatnia wiadomość rozmowy. */
  retryReply(messageId: string) {
    const run = async () => {
      const { store } = this.d;
      const last = store.messagesSince(this.id, store.lastSeq(this.id) - 1).at(-1);
      const cut = last?.meta ? (JSON.parse(last.meta) as { cut?: unknown }).cut : undefined;
      if (!last || last.id !== messageId || last.role !== "assistant" || !cut || !this.members.includes(last.author)) {
        this.bus.emit("log", { level: "warn", message: "tej odpowiedzi nie da się już powtórzyć — rozmowa poszła dalej" });
        return;
      }
      store.deleteMessage(messageId);
      this.bus.emit("reply.removed", { messageId });
      await this.runQueue([{ name: last.author, action: "ask", by: this.d.bots.getUser().slug, joined: false }], "typed");
    };
    this.busy = this.busy.then(run, run);
  }

  async command(cmd: ReturnType<typeof matchVoiceCommand>) {
    const id = this.activeTaskId;
    if (!id || !cmd) return;
    const op = cmd === "pause" || cmd === "take_control" ? "pause" : cmd === "resume" || cmd === "give_control" ? "resume" : "cancel";
    if (op === "cancel") return void this.stop();
    const r = await this.d.link.control(id, op);
    this.bus.emit("log", { level: "info", message: `[router] ${cmd} → ${op}: ${r.state ?? r.error}` });
  }

  async control(op: "pause" | "resume" | "cancel" | "deny" | "stop", taskId?: string) {
    if (op === "stop") return this.stop();
    const id = taskId ?? this.activeTaskId;
    if (!id) return { error: "brak aktywnego zadania" };
    return this.d.link.control(id, op);
  }

  /** Pierwsza wiadomość → emoji + krótki tytuł (osobne, małe wywołanie, równolegle z odpowiedzią). W mocku: z tekstu. */
  private async autoTitle(userText: string) {
    const row = this.d.store.getSession(this.id);
    if (!row || row.title !== "Nowa rozmowa") return;
    this.bus.emit("session.title", { title: row.title, pending: true });
    let title = "";
    let emoji = "";
    const clean = userText.replace(/@[a-z0-9-]+(\.[a-z]+)?/gi, "").replace(/\s+/g, " ").trim();
    try {
      if (this.d.llm.mock) {
        const words = clean.replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).slice(0, 4).join(" ");
        emoji = /faktur|przelew|zł/i.test(clean) ? "🧾" : /gr[aę]|zagraj/i.test(clean) ? "🎮" : /szukaj|sprawd|ile|co to/i.test(clean) ? "🔎" : /wejd|otw[óo]rz|stron/i.test(clean) ? "🌐" : "💬";
        title = words.charAt(0).toUpperCase() + words.slice(1);
      } else {
        const { value } = await this.d.llm.json<{ emoji?: string; title?: string }>(
          prompt("title"),
          [{ role: "user", content: clean.slice(0, 600) }],
          { maxTokens: 80 },
        );
        emoji = (value.emoji ?? "").trim().slice(0, 4);
        title = (value.title ?? "").trim().replace(/^["„]|["”]$/g, "").slice(0, 60);
      }
    } catch (e) {
      this.bus.emit("log", { level: "warn", message: `[title] ${(e as Error).message}` });
    }
    if (!title) title = clean.split(/\s+/).slice(0, 5).join(" ").slice(0, 60) || "Rozmowa";
    const full = emoji ? `${emoji} ${title}` : title;
    this.d.store.renameSession(this.id, full);
    this.bus.emit("session.title", { title: full, emoji });
    this.d.onListChange?.(this.id);
  }

  /** Wiadomość usera → zapis → parser @ → simy po kolei (+ łańcuch sim→sim). */
  private async respondTo(userText: string, source: "stt" | "typed", files: string[] = [], desktop?: boolean) {
    if (desktop !== undefined) {
      this.desk = desktop;
      this.deskBy = "user";
    }
    const { store, bots } = this.d;
    const user = bots.getUser();
    // @[ścieżka] → pliki z folderu rozmowy do tej tury
    const scope = userText.includes("@[") ? resolveScope(this.filesDir, userText) : null;
    if (scope?.missing.length) this.bus.emit("log", { level: "warn", message: `nie ma w plikach rozmowy: ${scope.missing.join(", ")}` });
    // kto odpowie: @sim w tekście (@[plik] to nie sim); głosem — nazwa sima na początku („Księgowy, …”)
    const known = bots.names();
    let routed = userText.replace(SCOPE_RE, " ");
    const spokenTo = source === "stt" && !parseMentions(routed).length ? voiceAddress(routed, known) : null;
    if (spokenTo) routed = `@${spokenTo} ${routed}`;
    const targets = resolveTargets(routed, { members: this.members, known, user: user.slug, adopt: true });
    const mentions = this.mark(userText, undefined, targets.bots.map((b) => b.name));
    const meta: Record<string, unknown> = { source, to: targets.bots.map((b) => b.name), ...(mentions.length ? { mentions } : {}) };
    if (files.length) meta.files = files;
    if (this.desktop) meta.desktop = true;
    if (scope?.refs.length) meta.scope = { refs: scope.refs, files: scope.files };
    const msg = store.addMessage(this.id, "user", user.slug, userText, meta);
    this.bus.emit("user.text", { text: userText, source, messageId: msg.id, author: user.slug, ...(files.length ? { files } : {}), ...(mentions.length ? { mentions } : {}) });
    const clip = files.length ? `📎 ${files.length > 1 ? `${files.length} pliki` : files[0]}${userText ? " · " : ""}` : "";
    store.setSnip(this.id, `${user.name || "ty"}: ${clip}${userText}`, false);
    this.d.onListChange?.(this.id);
    void this.autoTitle(userText || `pliki: ${files.join(", ")}`);

    // @sim spoza rozmowy (od usera) wchodzi i prowadzi — zamiast Simy
    const joining = targets.bots.filter((b) => b.joined).map((b) => b.name);
    if (joining.length) this.takeOver(joining, user.slug);
    // zawołany wprost (pierwszy z @) zostaje prowadzącym — kolejne wiadomości bez @ idą do niego
    else if (!targets.defaulted && targets.bots[0]) this.setLead(targets.bots[0].name, user.slug);
    if (targets.unknown.length) this.bus.emit("log", { level: "warn", message: `nie znam sima: ${targets.unknown.map((u) => "@" + u).join(", ")}` });
    if (targets.absent.length) this.bus.emit("mention.absent", { names: targets.absent });
    if (!targets.bots.length) {
      this.bus.emit("log", { level: "warn", message: "w tej rozmowie nie ma żadnego sima — dodaj kogoś albo napisz @nazwa" });
      return;
    }
    await this.runQueue(targets.bots.map((b) => ({ ...b, by: user.slug })), source);
  }

  /** Simy po kolei + łańcuch sim→sim (z limitem z workflow). Przerywa go Stop/Esc albo nowa wiadomość usera. */
  private async runQueue(queue: QueueItem[], source: "stt" | "typed") {
    const { store, bots } = this.d;
    const user = bots.getUser();
    const myGen = this.gen;
    const limit = this.chainLimit();
    const startSeq = store.lastSeq(this.id); // wiadomość, która uruchomiła ten przebieg (user albo „Kontynuuj”)
    this.spoke.clear();
    const overflow: QueueItem[] = [];
    let hops = 0;
    this.vad.setMuted(true);
    this.setState("thinking");
    try {
      while (queue.length && this.gen === myGen) {
        const t = queue.shift()!;
        if (!this.members.includes(t.name)) this.addMember(t.name, t.by);
        this.bus.emit("bot.turn", { bot: t.name, action: t.action, by: t.by, joined: t.joined });
        const r = this.runner(t.name);
        this.current = r;
        this.currentBot = t.name;
        const said = await r.respond(source, t.action);
        this.current = null;
        this.currentBot = null;
        await this.voice.waitPlayed();
        if (this.gen !== myGen) break; // Stop albo nowa wiadomość — nikogo dalej nie wołamy
        // sim zawołał kogoś? user → powiadomienie; inny sim → dołącza do kolejki (do limitu łańcucha)
        const next = resolveTargets(said, { members: this.members, known: bots.names(), user: user.slug, from: t.name });
        if (next.userMentioned) {
          const last = store.messagesSince(this.id, store.lastSeq(this.id) - 1).at(-1);
          this.bus.emit("mention.user", { bot: t.name, text: said, messageId: last?.id ?? "" });
        }
        for (const b of next.bots) {
          if (queue.some((q) => q.name === b.name) || overflow.some((q) => q.name === b.name)) continue;
          if (hops < limit) {
            queue.push({ ...b, by: t.name });
            hops++;
          } else overflow.push({ ...b, by: t.name });
        }
      }
      if (this.gen !== myGen) this.bus.emit("log", { level: "info", message: "[rozmowa] łańcuch simów zatrzymany" });
      else if (overflow.length) {
        this.pending = { queue: overflow, source };
        this.bus.emit("chain.limit", { hops, limit, next: overflow.map((q) => q.name), by: overflow[0].by });
      }
    } finally {
      // jedna migawka pamięci na sima: cała jego część przebiegu naraz (w łańcuchu 20 wypowiedzi = 1 zapis, nie 20)
      const rows = store.messagesSince(this.id, startSeq - 1);
      for (const b of this.spoke) void this.remember(b, exchangeOf(rows, b));
      this.spoke.clear();
      await new Promise((r) => setTimeout(r, 200));
      this.vad.setMuted(false);
      this.setState(this.voice.enabled ? "listening" : "idle");
      // rozmowa urosła? streść najstarszy kawałek — w tle, następna tura już go użyje
      void this.d.context?.maybeSummarize(this.id);
      this.d.recaps?.schedule(this.id);
    }
  }

  /** Esc / barge-in: cisza i koniec myślenia; zadanie komputera w toku zostaje (anuluje się tylko wprost). */
  private interrupt() {
    // Stop / Esc kończy też łańcuch simów (zadanie komputera trwa — to anuluje się tylko wprost)
    this.gen++;
    this.pending = null;
    const waiting = [...this.runners.values()].map((r) => r.interrupt()).some(Boolean);
    this.bus.emit("voice.abort", {});
    if (waiting) this.bus.emit("log", { level: "warn", message: "przerwane mówienie — zadanie komputera trwa dalej (Anuluj albo „anuluj zadanie”, żeby je zatrzymać)" });
  }
  /**
   * Stop (przycisk w apce i widgecie, ⌃⌥Esc, „anuluj” głosem): koniec całego przebiegu — myślenie, mówienie, łańcuch simów
   * i zadanie agenta w toku. Sim nie dostaje już głosu w tej turze, więc nie wyśle następnego bloku narzędzi.
   */
  stop(): { state: string } {
    const was = this.state;
    // coś faktycznie szło → okna dostają potwierdzenie (widget: karta „Zatrzymane”); Stop w spoczynku jest cichy
    if (was !== "idle" && was !== "listening") this.bus.emit("session.stopped", { bot: this.currentBot });
    this.gen++;
    this.pending = null;
    this.cancelAll();
    this.bus.emit("voice.abort", {});
    this.bus.emit("log", { level: "info", message: `[rozmowa] stop (${was})` });
    return { state: "stopped" };
  }
  cancelAll() {
    for (const r of this.runners.values()) r.cancel();
  }

  private setState(s: AgentState, taskId?: string) {
    if (taskId) this.taskId = taskId;
    if (this.state === s) return;
    this.state = s;
    this.bus.emit("agent.state", { state: s, taskId: this.taskId ?? undefined, bot: this.currentBot ?? undefined });
  }
  getState() {
    return this.state;
  }
}
