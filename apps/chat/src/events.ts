// Eventy rozmowy (in-process bus). Tor użytkownika: mic.audio → vad → user.utterance → stt → user.text → dispatch (@).
// Tor sima: bot.turn → say.* (+ voice.*) | tool.call → (agent server: task.*, plan.*, step.*, web.*, process.*) → tool.result → sim.
// W rozmowie może być wielu simów — eventy sima niosą `bot` (kto mówi / pracuje).
// Eventy z agent servera przychodzą SSE i są re-emitowane 1:1 pod swoją nazwą (payload = AgentEvent).
import type { FoundConversation } from "./recall.js";
import type { ReplyCut, ReplyUsage } from "./reply.js";
import type { AgentEvent, EventBus, MentionAction, MentionMark, TaskUnderstanding } from "@qwe/core";
import type { VoiceEvents } from "@qwe/voice";

export type AgentState = "idle" | "listening" | "thinking" | "speaking" | "working" | "waiting_user";

export interface ChatEvents extends VoiceEvents {
  // ── użytkownik ──
  "user.utterance": { pcm: Buffer; sampleRate: number; durationMs: number };
  /** VAD zamknął wypowiedź — UI mruga, zanim przyjdzie transkrypcja. */
  "user.heard": { durationMs: number };
  "user.text": { text: string; source: "stt" | "typed"; messageId?: string; author: string; files?: string[]; mentions?: MentionMark[] };
  "user.level": { rms: number; speaking: boolean };
  "user.interrupt": {};
  "user.command": { command: string; text: string };

  // ── simy ──
  /** Stan rozmowy jako całości (do kropki / chipa) + który sim to powoduje. */
  "agent.state": { state: AgentState; taskId?: string; bot?: string };
  /** Sim zaczyna turę (po @ albo jako prowadzący). `by` = kto go zawołał (user albo inny sim). */
  "bot.turn": { bot: string; action: MentionAction; by: string; joined?: boolean };
  /** User wspomniał simy, których nie ma w rozmowie — nie odpowiadają; UI proponuje „dodaj”. */
  "mention.absent": { names: string[] };
  /** łańcuch sim→sim stanął na limicie (workflow: „łańcuch: N”); `next` czeka na „Kontynuuj” (WS `chain.continue`) */
  "chain.limit": { hops: number; limit: number; next: string[]; by: string };
  /** sim wyczerpał budżet narzędzi w jednej wypowiedzi; „Kontynuuj” (WS `tools.continue`) daje mu nowy budżet */
  "tools.limit": { bot: string; limit: number };
  "agent.thinking": { turn: number; bot: string };
  "agent.error": { message: string; bot?: string };
  "assistant.message": { messageId: string; text: string; bot: string; mentions?: MentionMark[] };
  /** Każda zapisana wypowiedź sima (także sam blok narzędzia): zużycie tokenów i ewentualne ucięcie. To samo w `meta` wiadomości. */
  "reply.done": { messageId: string; bot: string; usage?: ReplyUsage; cut?: ReplyCut };
  /** Ucięta odpowiedź usunięta, bo sim odpowiada jeszcze raz (WS `reply.retry`). */
  "reply.removed": { messageId: string };
  /** Sim zawołał usera (@imię) — powiadomienie. */
  "mention.user": { bot: string; text: string; messageId: string };

  // ── narzędzia (po stronie chatu: wywołanie → task w agent serverze → wynik) ──
  "tool.call": { callId: string; taskId?: string; block: unknown; bot: string };
  "tool.result": { callId: string; taskId?: string; ok: boolean; ms: number; text: string; bot: string; /** obrazy z wyniku (camera.look, MCP) — id w /api/screenshots/:id, do miniatury na karcie */ shots?: string[]; /** lokalne narzędzia (memory.search): co znaleziono — do rozwijanej karty w UI */ found?: FoundConversation[]; /** understand: znaczenie zadania (status, intencja, stan docelowy, założenia, pytania) — do karty w UI */ understanding?: TaskUnderstanding };

  /** Tryb pulpitu: zrzut ekranu, który sim dostał przed tym krokiem (id w /api/screenshots/:id; `thumb` = pomniejszony). */
  "desktop.screen": { bot: string; shot?: string; thumb?: string; app?: string; window?: string };
  /** Stop zatrzymał trwającą turę (przycisk, ⌃⌥Esc, głos) — `bot` = sim, który akurat pracował. Widget pokazuje kartę „Zatrzymane”. */
  "session.stopped": { bot: string | null };
  /** Sim sam zmienił tryb (desktop.enter / desktop.exit): okna Electrona przełączają się apka ⇄ widget. */
  "desktop.mode": { on: boolean; bot: string };

  // ── z agent servera (mirror) — nazwa = e.type, payload = cała koperta ──
  "agent.event": AgentEvent;

  // ── rozmowa ──
  "session.voice": { on: boolean };
  /** Tytuł: `pending` zanim LLM odpowie (UI pokazuje skeleton), potem emoji + tytuł. */
  "session.title": { title: string; emoji?: string; pending?: boolean };
  "session.reset": {};
  /** Skład rozmowy się zmienił (ktoś dołączył przez @, dodany ręcznie, usunięty). */
  "session.members": { members: string[]; joined?: string; left?: string; /** kto dodał: slug usera albo nazwa sima (@ w łańcuchu) */ by?: string; /** nowy prowadzący (members[0]) i poprzedni */ lead?: string; prev?: string };
  /** Pliki rozmowy zmieniły się na dysku (watch.ts). `dirs` = foldery względne ("" = korzeń); `all` = za dużo naraz, odśwież wszystko; `reset` = user zmienił miejsce pracy. */
  "files.changed": { dirs: string[]; all?: boolean; reset?: boolean };
  /** Workflow rozmowy zmieniony. */
  "session.workflow": { workflowId: string | null; name?: string };
  /** Pamięć sima po turze (async): co doszło / co wyleciało. */
  /** scope: user = wspólna pamięć o userze (wszystkie simy), sim = notatki tego sima. */
  "memory.saved": { agent: string; scope?: "user" | "sim"; added: string[]; removed: string[] };
}

export type ChatBus = EventBus<ChatEvents>;
