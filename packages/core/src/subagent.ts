// SUBAGENT — wspólne dla narzędzi-subagentów (runów: <web>, <browser>; kontekst także computer.run).
// Wymagania <req> i sloty <data> siedzą w treści tagu; kontekst składa się z atrybutu context, fazy understand i wyników wcześniejszych kroków planu.
import type { ToolResult } from "./capability.js";
import { elements, innerWithout, lexXml, textOf } from "./lexer.js";
import type { DataSlot, DataValue, ReqKind, Requirement, TaskUnderstanding } from "./loop.js";

/** Reguła dla wykonawców (prompt): jak oddawać sloty danych. */
export const DATA_RULE =
  'Lista rzeczy → tablica JSON obiektów z polami z opisu slotu, np. [{"title":"…","url":"…","date":"…"}]; nic nie ma → [] (pusta lista to jedyny sposób powiedzenia „brak”). Pojedyncza wartość → zwykły tekst; nie znaleziono → "".';

/**
 * Wartość slotu od wykonawcy → DataValue. Tablica / obiekt (także jako tekst JSON) → `json` + `text` z jedną pozycją na linię
 * (dalej czytelne dla modelu i nadal parsowalne); reszta → `text`.
 */
export function dataValue(raw: unknown): DataValue {
  let json: unknown;
  if (raw !== null && typeof raw === "object") json = raw;
  else {
    const t = String(raw ?? "").trim();
    if (/^[[{]/.test(t)) {
      try {
        json = JSON.parse(t);
      } catch {
        /* zwykły tekst */
      }
    }
    if (json === undefined) return { text: t };
  }
  const text = Array.isArray(json) ? (json.length ? `[\n${json.map((x) => JSON.stringify(x)).join(",\n")}\n]` : "[]") : JSON.stringify(json);
  return { text, json };
}

/**
 * Treść runu → cel, wymagania i sloty: <req>, <done_when> i <data> wyciągamy lexerem. Tak samo w direct callu i w kroku <plan>.
 */
export function splitRunGoal(raw: string, tag = "run"): { goal: string; reqs: Requirement[]; dataOut: DataSlot[] } {
  const src = `<${tag}>${raw}</${tag}>`;
  const root = elements(lexXml(src))[0];
  if (!root) return { goal: raw.trim(), reqs: [], dataOut: [] };
  const kids = elements(root.children);
  const rq = kids.filter((c) => c.name === "req" || c.name === "done_when");
  // wymaganie bez id dostaje kolejne wolne rN — bez kolizji z jawnymi id
  const used = new Set(rq.map((c) => c.attrs.id).filter(Boolean));
  let n = 0;
  const next = () => {
    while (used.has(`r${++n}`));
    return `r${n}`;
  };
  const reqs = rq.map((c) => ({ id: c.attrs.id || next(), text: textOf(c), ...(["state", "action", "info"].includes(c.attrs.kind) ? { kind: c.attrs.kind as ReqKind } : {}) }));
  const dataOut = kids.filter((c) => c.name === "data").map((c) => ({ id: c.attrs.id || c.bare[0] || "", desc: textOf(c) })).filter((d) => d.id);
  return { goal: innerWithout(src, root, (c) => ["req", "done_when", "data"].includes(c.name)), reqs, dataOut };
}

/** Faza understand jako tekst dla wykonawcy: po co, stan docelowy, twarde granice, założenia. Bez pytań do usera — to nie jego sprawa. */
export function understandingBrief(u: TaskUnderstanding | undefined): string {
  if (!u) return "";
  const list = (t: string, xs: string[]) => (xs.length ? `${t}: ${xs.join("; ")}` : "");
  return [
    `PO CO (user): ${u.interpretation || u.intent}`,
    u.desiredOutcome ? `STAN DOCELOWY CAŁEGO ZADANIA: ${u.desiredOutcome}` : "",
    u.context ? `KONTEKST: ${u.context}` : "",
    list("NIE WOLNO", [...u.constraints, ...u.exclusions.map((x) => `wykluczone: ${x}`)]),
    list("WARTO", u.preferences),
    list("ZAŁOŻENIA (niepotwierdzone)", u.assumptions),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Kontekst dla subagenta z trzech źródeł, każde podpisane: atrybut context="…" od sima, faza understand tej tury,
 * wyniki wcześniejszych kroków <plan>. To podpowiedź, nie instrukcja — przycięte.
 */
export function subagentContext(o: { own?: string; understanding?: TaskUnderstanding; prior?: Record<string, ToolResult>; max?: number }): string {
  const max = o.max ?? 1500;
  const cut = (t: string) => (t.length > max ? `${t.slice(0, max)}…` : t);
  return [
    o.own?.trim() ? `— od sima (rozmowa):\n${cut(o.own.trim())}` : "",
    o.understanding ? `— zlecenie usera (faza understand):\n${understandingBrief(o.understanding)}` : "",
    ...Object.entries(o.prior ?? {}).map(([id, r]) => `— krok ${id}:\n${cut(r.text)}`),
  ]
    .filter(Boolean)
    .join("\n\n");
}
