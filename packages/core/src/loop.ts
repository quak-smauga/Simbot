// LOOP — kontrakty pętli: Requirement = sprawdzalny warunek z dowodem, Data = nazwany slot, który subagent oddaje (<data id>),
// TaskUnderstanding = wynik fazy understand. Kolejność pracy to <plan> z `after` (nativeapi.ts, plan.ts).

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

// ── UNDERSTAND ──
// Pierwsza faza pętli: co user właściwie zlecił (znaczenie), zanim sim zaplanuje drogę. Robi to chat (ma rozmowę, pamięć, pliki),
// jednym wywołaniem modelu — to NIE planner: nie wybiera narzędzi ani kroków.

/** ready = można planować · needs_clarification = bez odpowiedzi usera nie ruszymy · ambiguous = kilka sensownych odczytań. */
export type UnderstandStatus = "ready" | "needs_clarification" | "ambiguous";
export interface TaskUnderstanding {
  status: UnderstandStatus;
  /** Co user chce osiągnąć (po co). */
  intent: string;
  /** Stan świata, który ma zaistnieć — z niego sim układa plan. */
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
