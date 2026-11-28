// MENTIONS — `@nazwa` i `@nazwa.akcja` w wiadomościach. Jedyny sposób adresowania w rozmowie z wieloma simami.
//   user:  "@ksiegowy.task wystaw fakturę, @audytor patrz na ręce"  → ksiegowy (task), potem audytor (ask)
//   bot:   "@kacper potwierdzasz?"                                  → powiadomienie dla usera
//   bot:   "@audytor sprawdź sumy"                                   → łańcuch: audytor odpowiada po księgowym
// Bez @ odpowiada prowadzący rozmowy (pierwszy członek) — „przyklejony”: zostaje nim sim, którego user zawołał ostatnio
// (chat server przestawia kolejność członków); sim wołający sima pożycza pałeczkę na jedną odpowiedź.
// @ w `kodzie`, bloku ```, cytacie „>” i w cudzysłowie to omawianie; sim woła sima tylko @ na początku zdania/linii, nie wołanie. Akcje to rejestr — `task` zmienia tryb odpowiedzi sima.
// @sim spoza rozmowy: od usera (adopt) → dołącza i odpowiada (chat server oddaje mu prowadzenie zamiast Simy);
// od sima → nie dołącza sam (trafia do `absent`).

export interface Mention {
  /** nazwa po @ (małe litery) */
  name: string;
  /** akcja po kropce (np. "task"); brak = zwykłe zwrócenie się */
  action: MentionAction;
  index: number;
  raw: string;
  /** na początku zdania albo linii („@ksiegowy, sprawdź…”) — tylko tak sim woła sima; „napisał @sima” to wzmianka */
  opens: boolean;
}

export type MentionAction = "ask" | "task";

export const MENTION_ACTIONS: Record<MentionAction, { label: string; hint: string; prompt: string }> = {
  ask: { label: "zapytaj", hint: "@sim …", prompt: "" },
  task: {
    label: "zleć zadanie",
    hint: "@sim.task …",
    prompt: "[tryb: ZADANIE — to zlecenie, nie pytanie. Wykonaj je narzędziami bez dopytywania (poza operacjami wrażliwymi, które i tak wymagają potwierdzenia), a na końcu krótko zaraportuj, co zrobione i co nie.]",
  },
};

const RE = /(^|[^\p{L}\p{N}_@])@([a-z0-9][a-z0-9-]*)(?:\.([a-z]+))?(:?)/giu;

/** Tekst w cudzysłowie w jednej linii: „…”, “…”, "…", «…» (do 160 znaków). */
const QUOTE_RE = /[„“"«][^„“”"«»\n]{0,160}[”“"»]/g;

/**
 * Fragmenty, w których @nazwa to omawianie, a nie wołanie: blok kodu ```…```, `kod w linii`, cytat (linia od „>”),
 * tekst w cudzysłowie („@sima → @ksiegowy”). Zamieniamy je na spacje tej samej długości — indeksy wzmianek zostają prawdziwe.
 */
export function maskQuoted(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return text
    .replace(/```[\s\S]*?(```|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/^[ \t]*>.*$/gm, blank)
    .replace(QUOTE_RE, blank);
}

/** `@nazwa: tekst` to cytat (tak sim widzi cudze wypowiedzi), nie wołanie — pomijamy. Tak samo @ w kodzie i cytacie. */
export function parseMentions(text: string): Mention[] {
  const out: Mention[] = [];
  const masked = maskQuoted(text);
  for (const m of masked.matchAll(RE)) {
    if (m[4]) continue;
    const action = (m[3] ?? "ask").toLowerCase();
    const index = (m.index ?? 0) + m[1].length;
    const before = masked.slice(Math.max(0, index - 80), index);
    const opens = /(^|[.!?…:;\n]|^\s*[-*•]|\n\s*[-*•]|\n\s*\d+[.)])[\s*_]*$/.test(before) || index === 0;
    out.push({ name: m[2].toLowerCase(), action: action in MENTION_ACTIONS ? (action as MentionAction) : "ask", index, raw: m[0].slice(m[1].length), opens });
  }
  return out;
}

export interface TargetOptions {
  /** simy w rozmowie (pierwszy = prowadzący) */
  members: string[];
  /** wszystkie znane simy (żeby odróżnić „nie ma w rozmowie” od „nie ma takiego sima”) */
  known: string[];
  /** slug usera (np. "kacper") */
  user: string;
  /** kto to napisał — sim nie odpowiada sam sobie */
  from?: string;
  /** znany sim spoza rozmowy dołącza (joined: true) zamiast trafić do absent — tak traktujemy @ od usera */
  adopt?: boolean;
}

export interface Targets {
  bots: { name: string; action: MentionAction; joined: boolean }[];
  userMentioned: boolean;
  unknown: string[];
  /** znane simy, których nie ma w tej rozmowie — wspomniane, ale nie odpowiadają */
  absent: string[];
  /** nikt nie został zawołany wprost — odpowiada prowadzący z urzędu */
  defaulted: boolean;
}

/** Kto ma odpowiedzieć na tę wiadomość. Bez @ → prowadzący (tylko gdy pisze user). */
export function resolveTargets(text: string, o: TargetOptions): Targets {
  const seen = new Set<string>();
  const bots: Targets["bots"] = [];
  const unknown: string[] = [];
  const absent: string[] = [];
  let userMentioned = false;
  for (const m of parseMentions(text)) {
    if (m.name === o.user) {
      userMentioned = true;
      continue;
    }
    if (m.name === o.from || seen.has(m.name)) continue;
    // sim woła sima tylko @nazwą otwierającą zdanie/linię; w środku zdania to wzmianka („jak pisał @sima…”)
    if (o.from && !m.opens) continue;
    if (!o.known.includes(m.name)) {
      unknown.push(m.name);
      continue;
    }
    seen.add(m.name);
    if (!o.members.includes(m.name)) {
      if (o.adopt && !o.from) bots.push({ name: m.name, action: m.action, joined: true });
      else absent.push(m.name);
      continue;
    }
    bots.push({ name: m.name, action: m.action, joined: false });
  }
  // nikt z rozmowy nie zawołany (także: same @ do simów spoza rozmowy) → odpowiada prowadzący; dotyczy tylko usera
  const defaulted = !bots.length && !o.from && !!o.members[0];
  if (defaulted) bots.push({ name: o.members[0], action: "ask", joined: false });
  return { bots, userMentioned, unknown, absent, defaulted };
}

// ── wzmianki jako dane: meta.mentions przy wiadomości → pigułki w UI i <mention> w prompcie ──
// Tekst w bazie zostaje ludzki („@ksiegowy”, „@[raport.pdf]”) — kopiowanie, szukanie i pamięć widzą zwykły tekst.
// O tym, co jest wzmianką i czy woła, decyduje aplikacja przy zapisie (te same reguły co routing), nie zgadywanie po tekście.

export type MentionKind = "sim" | "user" | "file" | "folder";
export interface MentionMark {
  kind: MentionKind;
  /** nazwa sima / slug usera / ścieżka w folderze rozmowy */
  id: string;
  /** początek i długość w tekście (cały zapis: „@ksiegowy.task”, „@[a/b.pdf]”) */
  i: number;
  n: number;
  action?: MentionAction;
  /** sim tylko wspomniany, nie zawołany (np. „jak pisał @sima” w środku zdania sima) */
  ref?: true;
}
export interface MarkOptions {
  known: string[];
  user: string;
  /** kto pisze (sim) — wtedy woła tylko @ otwierające zdanie; brak = user */
  from?: string;
  /** user: simy, które aplikacja faktycznie zawołała (Targets.bots) — reszta to ref */
  calls?: string[];
  /** @[ścieżka] → plik / folder w folderze rozmowy; null = nie ma (zostaje zwykłym tekstem) */
  file?: (path: string) => "file" | "folder" | null;
}

const FILE_RE = /@\[([^\]\n]{1,300})\]/g;

/** Wzmianki w tekście (posortowane): simy, user, pliki i foldery — poza kodem, cytatem i cudzysłowem. */
export function markMentions(text: string, o: MarkOptions): MentionMark[] {
  const out: MentionMark[] = [];
  const masked = maskQuoted(text);
  if (o.file)
    for (const m of masked.matchAll(FILE_RE)) {
      const path = m[1].trim().replace(/^\/+|\/+$/g, "");
      const kind = path ? o.file(path) : null;
      if (kind) out.push({ kind, id: path, i: m.index ?? 0, n: m[0].length });
    }
  for (const m of parseMentions(text)) {
    if (m.name === o.user) out.push({ kind: "user", id: m.name, i: m.index, n: m.raw.length });
    else if (o.known.includes(m.name) && m.name !== o.from) {
      const call = o.from ? m.opens : o.calls ? o.calls.includes(m.name) : true;
      out.push({ kind: "sim", id: m.name, i: m.index, n: m.raw.length, ...(m.action !== "ask" ? { action: m.action } : {}), ...(call ? {} : { ref: true as const }) });
    }
  }
  return out.sort((a, b) => a.i - b.i);
}

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
/** Znaczniki wpisane przez kogoś w tekst nie mogą udawać naszych — rozbrajamy je. */
const defuse = (t: string) => t.replace(/<(\/?)mention\b/gi, "&lt;$1mention");

/**
 * Tekst + wzmianki → reprezentacja dla modelu: `<mention sim="ksiegowy">@ksiegowy</mention>`, `<mention sim="sima" ref>…`,
 * `<mention user="kacper">…`, `<mention file="raporty/q3.pdf">…`, `<mention folder="raporty">…`. Treść w środku = to, co widać.
 */
export function tagMentions(text: string, marks: MentionMark[]): string {
  let out = "";
  let at = 0;
  for (const m of marks) {
    if (m.i < at || m.i + m.n > text.length || text[m.i] !== "@") continue; // przesunięte / nakładające się — pomijamy
    out += defuse(text.slice(at, m.i));
    const a = m.kind === "sim" ? `sim="${attr(m.id)}"${m.action ? ` action="${m.action}"` : ""}${m.ref ? " ref" : ""}` : `${m.kind}="${attr(m.id)}"`;
    out += `<mention ${a}>${defuse(text.slice(m.i, m.i + m.n))}</mention>`;
    at = m.i + m.n;
  }
  return out + defuse(text.slice(at));
}

/**
 * Głos nie ma @ — transkrypcja „Księgowy, policz…” / „hej Simo, …” woła sima, gdy jego nazwa jest pierwszym słowem
 * (po ewentualnym „hej/ej/halo”). Wołacz na -o (Sima → Simo) też. Zwraca nazwę sima albo null.
 */
export function voiceAddress(text: string, known: string[]): string | null {
  const words = (text || "").trim().split(/\s+/).slice(0, 2).map((w) => userSlug(w.replace(/[^\p{L}\p{N}-]/gu, "")));
  const first = ["hej", "ej", "halo", "siema", "czesc"].includes(words[0]) ? words[1] : words[0];
  if (!first || first === "ty") return null;
  return known.find((n) => n === first || (n.endsWith("a") && first === n.slice(0, -1) + "o")) ?? null;
}

/** Slug do @ z imienia usera: "Kacper Walczak" → "kacper". */
export function userSlug(name: string): string {
  const s = (name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L")
    .toLowerCase()
    .trim()
    .split(/\s+/)[0]
    .replace(/[^a-z0-9-]/g, "");
  return s || "ty";
}
