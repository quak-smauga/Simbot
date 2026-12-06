// Sprzątanie tasków przerwanych wyłączeniem serwera. Task bez eventu końcowego (task.succeeded|failed|cancelled) wisiał w UI
// jako „pracuje” z rosnącym czasem. Przy wejściu do rozmowy pytamy agenta o każdy taki task:
//   zna i pracuje → zostaje · skończony → dopisujemy jego koniec · nie zna (albo nie odpowiada, a task jest sprzed startu chatu) → task.failed.
import type { EventRow } from "./store.js";

const TERMINAL = new Set(["task.succeeded", "task.failed", "task.cancelled"]);
const AGENT_DONE: Record<string, string> = { succeeded: "task.succeeded", failed: "task.failed", cancelled: "task.cancelled" };
export const INTERRUPTED = "przerwane — serwer został wyłączony w trakcie zadania";

/** Taski bez eventu końcowego → czas ostatniego eventu. Eventy po końcu (np. tool.result z taskId) taska nie otwierają. */
export function openTasks(events: Pick<EventRow, "type" | "task_id" | "at">[]): Map<string, string> {
  const open = new Map<string, string>();
  for (const e of events) {
    if (!e.task_id) continue;
    if (TERMINAL.has(e.type)) open.delete(e.task_id);
    else if (e.type === "task.enqueued" || e.type === "task.started" || open.has(e.task_id)) open.set(e.task_id, e.at);
  }
  return open;
}

export interface ReconcileDeps {
  events(sessionId: string): Pick<EventRow, "type" | "task_id" | "at">[];
  addEvent(sessionId: string, type: string, data: unknown, taskId?: string): void;
  /** Stan w agencie: "running" itd., "missing" = nie zna, null = nie odpowiada. */
  taskState(taskId: string): Promise<string | null>;
  /** Start tego procesu chatu (ISO). */
  startedAt: string;
}

/** Zwraca, ile tasków domknięto. */
export async function reconcileTasks(sessionId: string, d: ReconcileDeps): Promise<number> {
  let closed = 0;
  await Promise.all(
    [...openTasks(d.events(sessionId))].map(async ([taskId, lastAt]) => {
      const st = await d.taskState(taskId);
      if (st && AGENT_DONE[st]) {
        d.addEvent(sessionId, AGENT_DONE[st], st === "failed" ? { error: "zadanie skończyło się bez połączenia z chatem" } : {}, taskId);
        closed++;
      } else if (st === "missing" || (st === null && lastAt < d.startedAt)) {
        d.addEvent(sessionId, "task.failed", { error: INTERRUPTED, interrupted: true }, taskId);
        closed++;
      }
    }),
  );
  return closed;
}
