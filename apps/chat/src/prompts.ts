// PROMPTS — każdy tekst pisany dla modelu leży w apps/chat/prompts/<slug>.md, kod tylko je składa.
//   prompt("recap")                              → treść prompts/recap.md
//   prompt("turn/budget", { BUDGET: 6 })         → prompts/turn/budget.md z podstawionym {{BUDGET}}
// Plik czytany przy każdym wywołaniu (małe pliki, kilka na turę) — poprawka w .md działa od następnej tury, bez restartu.
// Znaczniki to {{WIELKIE_LITERY}}; podstawienie jest jednoprzebiegowe (wstawiona wartość nie jest już skanowana),
// a znacznik bez wartości to błąd — literówka w nazwie wychodzi od razu, a nie jako „{{X}}” w prompcie.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const DIR = resolve(import.meta.dirname, "..", "prompts");
const MARK = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;

export type PromptVars = Record<string, string | number>;

export function prompt(slug: string, vars: PromptVars = {}): string {
  let text: string;
  try {
    text = readFileSync(resolve(DIR, ...`${slug}.md`.split("/")), "utf8");
  } catch {
    throw new Error(`brak promptu: prompts/${slug}.md`);
  }
  return text.replace(/\n+$/, "").replace(MARK, (_, key: string) => {
    if (!(key in vars)) throw new Error(`prompt ${slug}: brak wartości dla {{${key}}}`);
    return String(vars[key]);
  });
}
