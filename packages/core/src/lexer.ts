// LEXER — drzewo z tagów w <nativeapi>. Tolerancyjny, bo pisze go model w strumieniu:
//   - atrybuty: k="v", k='v' i gołe k (<data yt-list> → { "yt-list": "" }, bare: ["yt-list"])
//   - komentarze <!-- … --> pomijane
//   - niedomknięty tag zamyka się na końcu wejścia, zamknięcie „przez” otwarte dzieci zamyka też dzieci
//   - zamknięcie bez otwarcia i „<” bez sensu (a < b) zostają tekstem
// Każdy węzeł zna swoje położenie w źródle — treść elementu można wyciąć dosłownie (cel runu z zagnieżdżonymi tagami).

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  /** Atrybuty bez wartości, w kolejności (pierwszy = nazwa w <data yt-list>). */
  bare: string[];
  children: (XmlNode | string)[];
  /** Położenie w źródle: [outerStart, outerEnd) całego elementu, [innerStart, innerEnd) treści. */
  outerStart: number;
  innerStart: number;
  innerEnd: number;
  outerEnd: number;
}

const NAME = /[A-Za-z_][\w.:-]*/y;
const SPACE = /\s*/y;
const ATTR_NAME = /[A-Za-z_][\w.:-]*/y;

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/**
 * Koniec wartości atrybutu. Model pisze cudzysłów w środku bez escapowania (context="na stronie jest "Apokalipsa z Kacprem"") —
 * pierwszy cudzysłów nie może zamykać, bo reszta tagu rozsypałaby się na osobne elementy. Zamyka ten, po którym tag sensownie
 * idzie dalej: `>`, `/>`, kolejny atrybut `nazwa=` albo gołe atrybuty i `>`. Żaden nie pasuje → pierwszy (jak dawniej).
 */
const AFTER_VALUE = /^(?:\s*\/?>|\s+[\w-]+\s*=|(?:\s+[\w-]+)+\s*\/?>)/;
function closingQuote(src: string, q: string, from: number): number {
  const first = src.indexOf(q, from);
  for (let at = first; at !== -1; at = src.indexOf(q, at + 1)) if (AFTER_VALUE.test(src.slice(at + 1, at + 200))) return at;
  return first;
}

type OpenTag = { name: string; attrs: Record<string, string>; bare: string[]; selfClose: boolean; end: number };

/** Próba odczytu tagu otwierającego od `at` (src[at] === "<"). null = to nie tag. */
function readOpen(src: string, at: number): OpenTag | null {
  NAME.lastIndex = at + 1;
  const nm = NAME.exec(src);
  if (!nm) return null;
  let i = NAME.lastIndex;
  const attrs: Record<string, string> = {};
  const bare: string[] = [];
  for (;;) {
    SPACE.lastIndex = i;
    SPACE.exec(src);
    const ws = SPACE.lastIndex > i;
    i = SPACE.lastIndex;
    if (src.startsWith("/>", i)) return { name: nm[0], attrs, bare, selfClose: true, end: i + 2 };
    if (src[i] === ">") return { name: nm[0], attrs, bare, selfClose: false, end: i + 1 };
    if (!ws) return null;
    ATTR_NAME.lastIndex = i;
    const an = ATTR_NAME.exec(src);
    if (!an) return null;
    i = ATTR_NAME.lastIndex;
    SPACE.lastIndex = i;
    SPACE.exec(src);
    if (src[SPACE.lastIndex] === "=") {
      i = SPACE.lastIndex + 1;
      SPACE.lastIndex = i;
      SPACE.exec(src);
      i = SPACE.lastIndex;
      const q = src[i];
      if (q !== '"' && q !== "'") return null;
      const close = closingQuote(src, q, i + 1);
      if (close === -1) return null;
      attrs[an[0]] = decode(src.slice(i + 1, close));
      i = close + 1;
    } else {
      attrs[an[0]] = "";
      bare.push(an[0]);
    }
  }
}

/** Całe wejście → lista węzłów najwyższego poziomu (tekst między nimi jako stringi). */
export function lexXml(src: string): (XmlNode | string)[] {
  const root: XmlNode = { name: "#root", attrs: {}, bare: [], children: [], outerStart: 0, innerStart: 0, innerEnd: src.length, outerEnd: src.length };
  const stack: XmlNode[] = [root];
  let text = "";
  const flush = () => {
    if (text) stack[stack.length - 1].children.push(decode(text));
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      text += src.slice(i);
      break;
    }
    text += src.slice(i, lt);
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end === -1 ? src.length : end + 3;
      continue;
    }
    if (src[lt + 1] === "/") {
      NAME.lastIndex = lt + 2;
      const nm = NAME.exec(src);
      const gt = nm ? src.indexOf(">", NAME.lastIndex) : -1;
      const depth = nm ? stack.map((n) => n.name).lastIndexOf(nm[0]) : -1;
      if (nm && gt !== -1 && /^\s*$/.test(src.slice(NAME.lastIndex, gt)) && depth > 0) {
        flush();
        while (stack.length > depth) {
          const n = stack.pop()!;
          n.innerEnd = lt; // dzieci zamykane „przez” rodzica kończą się tam, gdzie on
          n.outerEnd = n.name === nm[0] ? gt + 1 : lt;
        }
        i = gt + 1;
        continue;
      }
      text += "<";
      i = lt + 1;
      continue;
    }
    const open = readOpen(src, lt);
    if (!open) {
      text += "<";
      i = lt + 1;
      continue;
    }
    flush();
    const node: XmlNode = { name: open.name, attrs: open.attrs, bare: open.bare, children: [], outerStart: lt, innerStart: open.end, innerEnd: open.end, outerEnd: open.end };
    stack[stack.length - 1].children.push(node);
    if (!open.selfClose) stack.push(node);
    i = open.end;
  }
  flush();
  while (stack.length > 1) {
    const n = stack.pop()!;
    n.innerEnd = src.length;
    n.outerEnd = src.length;
  }
  return root.children;
}

export const isNode = (x: XmlNode | string): x is XmlNode => typeof x !== "string";
export const elements = (xs: (XmlNode | string)[]) => xs.filter(isNode);

/** Treść elementu dosłownie ze źródła, bez wskazanych dzieci (np. <data>/<req> wycięte z celu runu). */
export function innerWithout(src: string, n: XmlNode, drop: (c: XmlNode) => boolean): string {
  let out = "";
  let at = n.innerStart;
  for (const c of elements(n.children)) {
    if (!drop(c)) continue;
    out += src.slice(at, c.outerStart);
    at = c.outerEnd;
  }
  out += src.slice(at, n.innerEnd);
  return decode(out.replace(/<!--[\s\S]*?(-->|$)/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Sam tekst elementu (dzieci-elementy rozwinięte do ich tekstu). */
export function textOf(n: XmlNode): string {
  return n.children
    .map((c) => (typeof c === "string" ? c : textOf(c)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}
