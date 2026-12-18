// KOLOROWANIE SKŁADNI — highlight.js z vendor/ (bez CDN, działa offline). Bez DOM: wchodzi tekst, wychodzi bezpieczny HTML.
//   • highlight(kod, język)  — bloki ``` w odpowiedziach, podgląd pliku (język z langOf(nazwa)),
//   • shell(polecenie)       — terminal i zgoda: bash, a treść heredoca w języku pliku docelowego albo interpretera.
// Języka nie zgadujemy (autodetekcja jest wolna i myli się) — nieznany albo brak = zwykły tekst.
// Treść zostaje co do znaku ta sama, dochodzą tylko <span class="hljs-…">. Kolory: --hl-* w app.css.
import hljs from '../vendor/highlight.min.js';
import dockerfile from '../vendor/highlight.dockerfile.min.js';

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Zig — highlight.js nie ma go w zestawie. */
const zig = h => ({
  name: 'Zig',
  keywords: {
    keyword: 'addrspace align allowzero and anyframe asm async await break callconv catch comptime const continue defer else enum errdefer error export extern fn for if inline linksection noalias noinline nosuspend opaque or orelse packed pub resume return struct suspend switch test threadlocal try union unreachable usingnamespace var volatile while',
    literal: 'true false null undefined',
    type: 'anyerror anyopaque anytype bool comptime_float comptime_int f16 f32 f64 f80 f128 isize noreturn type usize void c_char c_int c_uint c_long c_ulong c_short c_ushort c_longlong c_ulonglong c_longdouble',
  },
  contains: [
    { scope: 'comment', begin: /\/\//, end: /$/ },
    { scope: 'string', begin: /\\\\/, end: /$/ },
    h.QUOTE_STRING_MODE,
    { scope: 'string', match: /'(\\(x[\da-fA-F]{2}|u\{[\da-fA-F]+\}|.)|[^\\'\n])'/u },
    { scope: 'type', match: /\b[iu]\d+\b/ },
    { scope: 'built_in', match: /@[a-zA-Z_]\w*/ },
    { match: [/\bfn/, /\s+/, /[a-zA-Z_]\w*/], scope: { 1: 'keyword', 3: 'title.function' } },
    { scope: 'number', match: /\b(0x[\da-fA-F_]+(\.[\da-fA-F_]+)?([pP][+-]?\d+)?|0o[0-7_]+|0b[01_]+|\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?)\b/ },
  ],
});
hljs.registerLanguage('zig', zig);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerAliases(['jsonl', 'ndjson', 'json5'], { languageName: 'json' });
hljs.registerAliases(['conf', 'cfg', 'env', 'properties'], { languageName: 'ini' });

const MAX = 50_000; // dłuższy kod bez kolorów (kilkadziesiąt ms na blok i tysiące spanów)
const KEEP = 200;
const cache = new Map(); // wątek i karty przerysowują się w całości przy każdym evencie — nie licz tego samego drugi raz
function cached(key, make) {
  let v = cache.get(key);
  if (v === undefined) v = make(); else cache.delete(key);
  cache.set(key, v); // na koniec kolejki = ostatnio użyte
  if (cache.size > KEEP) cache.delete(cache.keys().next().value);
  return v;
}

function paint(code, lang) {
  try { return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value; } catch { return esc(code); }
}

/** Kod → HTML. `live` = blok jeszcze się pisze: kolorujemy skończone linie, ostatnia czeka na \n (praca raz na linię, nie co klatkę). */
export function highlight(code, lang, { live = false } = {}) {
  const s = String(code ?? '');
  if (!s || !lang || s.length > MAX || !hljs.getLanguage(lang)) return esc(s);
  if (live) {
    const cut = s.lastIndexOf('\n') + 1;
    return (cut ? highlight(s.slice(0, cut), lang) : '') + esc(s.slice(cut));
  }
  return cached(`${lang}\n${s}`, () => paint(s, lang));
}

/** Nazwa pliku → język ('' = nie wiadomo). */
export function langOf(name) {
  const base = String(name ?? '').split('/').pop().toLowerCase();
  if (/^(dockerfile|containerfile)(\.|$)/.test(base)) return 'dockerfile';
  if (/^(gnu)?makefile$/.test(base)) return 'makefile';
  if (/^\.env(\.|$)/.test(base)) return 'ini';
  const ext = base.includes('.') ? base.split('.').pop() : '';
  return ext && hljs.getLanguage(ext) ? ext : '';
}

const HEREDOC = /(?<!<)<<(-?)[ \t]*(['"]?)([A-Za-z_]\w*)\2/g;
const RUNS = [[/^python[\d.]*$/, 'python'], [/^(node|bun|deno)$/, 'javascript'], [/^tsx$/, 'typescript'], [/^(ba|z|da)?sh$/, 'bash'], [/^ruby$/, 'ruby'], [/^perl$/, 'perl'], [/^php$/, 'php'], [/^(psql|mysql|sqlite3)$/, 'sql']];
const MARKS = { py: 'python', python: 'python', js: 'javascript', ts: 'typescript', html: 'xml', svg: 'xml', xml: 'xml', css: 'css', json: 'json', sql: 'sql', sh: 'bash', bash: 'bash', yaml: 'yaml', yml: 'yaml', md: 'markdown', rust: 'rust', rs: 'rust', go: 'go', zig: 'zig', toml: 'ini' };

/** Język treści heredoca: interpreter (`python3 - <<X`), plik docelowy (`cat > a.py <<X`, `tee a.py <<X`), na końcu sam znacznik (`<<PY`). */
function heredocLang(line, at, mark) {
  const from = Math.max(...['&&', '||', ';', '|'].map(x => { const i = line.lastIndexOf(x, at); return i < 0 ? 0 : i + x.length; }));
  const rest = line.slice(from);
  const word = rest.trim().replace(/^((sudo|env|exec)\s+|\w+=\S*\s+)+/, '').split(/\s/)[0].split('/').pop();
  const run = RUNS.find(([re]) => re.test(word));
  if (run) return run[1];
  const file = /(?:^|[^\d&>])>{1,2}[ \t]*["']?([^\s"'|&;<>]+)/.exec(rest) || /\btee\s+(?:-\w+\s+)*["']?([^\s"'|&;<>-][^\s"'|&;<>]*)/.exec(rest);
  return (file && langOf(file[1])) || MARKS[mark.toLowerCase()] || '';
}

/** Polecenie terminala → HTML. */
export function shell(command) {
  const s = String(command ?? '');
  if (!s.includes('<<')) return highlight(s, 'bash');
  if (s.length > MAX) return esc(s);
  return cached(`heredoc\n${s}`, () => {
    const lines = s.split('\n');
    const out = []; // kawałki, które po sklejeniu \n dają z powrotem całe polecenie
    let sh = [];
    const flush = () => { if (sh.length) out.push(paint(sh.join('\n'), 'bash')); sh = []; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      sh.push(line);
      for (const m of line.matchAll(HEREDOC)) {
        const end = lines.findIndex((l, k) => k > i && (m[1] ? l.replace(/^\t+/, '') : l) === m[3]);
        if (end < 0) continue; // `$((1<<x))` albo urwane — to nie heredoc
        flush();
        const body = lines.slice(i + 1, end);
        if (body.length) out.push(highlight(body.join('\n'), heredocLang(line, m.index, m[3])));
        out.push(`<span class="hljs-string">${esc(lines[end])}</span>`);
        i = end;
      }
    }
    flush();
    return out.join('\n');
  });
}
