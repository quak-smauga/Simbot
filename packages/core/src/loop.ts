// LOOP — kontrakty pętli understand → plan → act → observe → evaluate (design/agent-loop.md).
//   Milestone = stan świata do osiągnięcia. Unit = praca: run (subagent z własną pętlą, tag bez kropki: <web>, <browser>)
//   albo call (jedno narzędzie, tag z kropką: <web.query>). Requirement = sprawdzalny warunek z dowodem. Data = nazwany slot,
//   który unit oddaje (<data id>) i który inne unity biorą (data-in) — z tego wynikają zależności.
import type { ToolResult } from "./capability.js";

export interface DataSlot {
  id: string;
  desc: string;
}
export interface DataValue {
  text: string;
  json?: unknown;
  files?: string[];
  shots?: string[];
}

/** Czym jest wymaganie — od tego zależy dowód: stan (adres/widok), akcja (krok, po którym coś się zmieniło), informacja (cytat). */
export type ReqKind = "state" | "action" | "info";
export interface Requirement {
  id: string;
  text: string;
  kind?: ReqKind;
}
/** met = z dowodem · unconfirmed = nikt nie potwierdził (nie znaczy „nie zrobione”) · unmet = nie zrobione · blocked = nie da się (logowanie, uprawnienia). */
export type ReqStatus = "met" | "unconfirmed" | "unmet" | "blocked";
export interface ReqVerdict {
  id: string;
  status: ReqStatus;
  evidence?: string;
  why?: string;
}

/** run-if: dane niepuste (`new-videos`, `!new-videos`) albo status wymagania (`r4.met`, `r4.unmet`). Bez języka wyrażeń. */
export type Condition = { data: string; negate?: boolean } | { req: string; is: "met" | "unmet"; negate?: boolean };

export interface PlanUnit {
  id: string;
  kind: "run" | "call";
  /** Subagent ("web", "browser") albo narzędzie ("web.query", "camera.look"). */
  name: string;
  /** Treść tagu bez <data>/<req>. */
  goal: string;
  /** Atrybuty poza id/after/data-in/run-if; `_` = goal. */
  args: Record<string, string>;
  dataIn: string[];
  dataOut: DataSlot[];
  reqs: Requirement[];
  /** id unitów albo milestone'ów — kolejność bez przepływu danych. */
  after: string[];
  runIf?: Condition;
  milestone: string;
}

export interface Milestone {
  id: string;
  title: string;
  after: string[];
  runIf?: Condition;
  units: string[];
  /** Wymagania całego milestone'a (poza unitami). */
  reqs: Requirement[];
}

export interface MilestonePlan {
  kind: "milestones";
  milestones: Milestone[];
  units: PlanUnit[];
}

export type UnitStatus = "pending" | "running" | "completed" | "partial" | "failed" | "skipped";
/** condition = run-if fałszywy (nie było czego robić — to nie błąd) · dependency = coś przed nim się nie udało · cancelled = user anulował. */
export type SkipReason = "condition" | "dependency" | "cancelled";
export type MilestoneStatus = "pending" | "active" | "achieved" | "not_needed" | "partial" | "failed" | "blocked";
/** Werdykt kodu po planie; ostateczną decyzję (odpowiedź, nowy plan, pytanie) podejmuje sim w następnym kroku. */
export type EvalDecision = "done" | "replan" | "clarify" | "cancelled";

export interface UnitState {
  id: string;
  name: string;
  milestone: string;
  status: UnitStatus;
  reason?: SkipReason;
  why?: string;
  ms: number;
  result?: ToolResult;
}

export interface ExecutionState {
  milestones: { id: string; title: string; status: MilestoneStatus; reason?: string }[];
  units: UnitState[];
  reqs: (ReqVerdict & { text: string; milestone: string; unit?: string })[];
  data: Record<string, DataValue & { by: string }>;
  eval: EvalDecision;
}

/** Co unit wie o swoim miejscu w planie (ToolCallContext.unit). Subagent bierze z tego wymagania i sloty do oddania. */
export interface UnitContext {
  id: string;
  kind: PlanUnit["kind"];
  milestone: string;
  reqs: Requirement[];
  dataIn: Record<string, DataValue>;
  dataOut: DataSlot[];
}

// ── UNDERSTAND ──
// Pierwsza faza pętli: co user właściwie zlecił (znaczenie), zanim sim zaplanuje drogę. Robi to chat (ma rozmowę, pamięć, pliki),
// jednym wywołaniem modelu — to NIE planner: nie wybiera narzędzi ani kroków.

/** ready = można planować · needs_clarification = bez odpowiedzi usera nie ruszymy · ambiguous = kilka sensownych odczytań. */
export type UnderstandStatus = "ready" | "needs_clarification" | "ambiguous";
export interface TaskUnderstanding {
  status: UnderstandStatus;
  /** Co user chce osiągnąć (po co). */
  intent: string;
  /** Stan świata, który ma zaistnieć — z niego sim robi milestone'y. */
  desiredOutcome: string;
  /** Okoliczności z rozmowy, pamięci i plików, potrzebne do zadania (nazwy, adresy, wcześniejsze ustalenia). */
  context: string;
  /** Czego nie wolno naruszyć. */
  constraints: string[];
  /** Co warto, ale nie bezwzględnie. */
  preferences: string[];
  /** Co user wprost wykluczył. */
  exclusions: string[];
  /** Interpretacje przyjęte bez potwierdzenia (nie fakty). */
  assumptions: string[];
  /** Czego nie da się ustalić z tego, co jest. */
  uncertainties: string[];
  /** Pytania do usera — przy needs_clarification i ambiguous. */
  questions: string[];
  /** Synteza w 1–3 zdaniach. */
  interpretation: string;
  /** Skąd kontekst: „rozmowa”, „pamięć o userze”, „plik raport.pdf”… */
  sources: string[];
}
