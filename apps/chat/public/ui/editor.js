// EDITOR — pole wiadomości z atomowymi plakietkami (wzorzec Slack / Google Chat): wołany sim, Ty, plik albo folder
// wskakuje do pola jako plakietka z awatarem / ikoną, a nie surowy tekst „@[raporty/q3.pdf]”.
//
// To contenteditable, ale z twardymi regułami:
//   • treść = tekst + <br> + plakietki <span class="tok" contenteditable="false" data-raw="@ksiegowy">…</span> — nic więcej
//     (formatowanie ⌘B/⌘I zablokowane, wklejanie zawsze jako tekst, upuszczony tekst też);
//   • każda zmiana idzie przez execCommand (insertHTML / insertText / insertLineBreak) → natywne ⌘Z / ⇧⌘Z działa;
//   • plakietka jest atomowa: Backspace kasuje całą, strzałki ją przeskakują (zachowanie przeglądarki dla
//     contenteditable=false), kursor nie wchodzi do środka;
//   • `value` = serializacja do DZISIEJSZEGO formatu wysyłki („@ksiegowy”, „@ksiegowy.task”, „@[ścieżka]”) — serwer
//     (markMentions) zostaje jedynym źródłem prawdy, głos i wklejony tekst działają jak dawniej.
//
// API celowo przypomina textarea (value, focus, addEventListener na elemencie), żeby reszta UI nie musiała znać DOM-u pola.
import { esc } from './dom.js';

const TOKEN_RE = /(^|[^\p{L}\p{N}_@`])(@\[([^\]\n]{1,300})\]|@([a-z0-9][a-z0-9-]*)(?:\.([a-z]+))?)/giu;

/**
 * resolve(spec) → HTML wnętrza plakietki albo null, gdy to nie jest znany sim / istniejący plik (wtedy zostaje tekst).
 *   spec: { kind: 'name', id, action? } | { kind: 'path', id }
 */
export function createEditor(el, { resolve }) {
  el.setAttribute('contenteditable', 'true');
  el.setAttribute('role', 'textbox');
  el.setAttribute('aria-multiline', 'true');
  el.spellcheck = true;

  // ── plakietki ──
  const rawOf = spec => (spec.kind === 'path' ? `@[${spec.id}]` : `@${spec.id}${spec.action ? '.' + spec.action : ''}`);
  /** HTML plakietki (albo null → nie plakietka). Tekst kopiowany z pola bierze data-raw (patrz copy niżej). */
  function tokenHtml(spec) {
    const inner = resolve(spec);
    if (!inner) return null;
    return `<span class="tok" contenteditable="false" data-raw="${esc(rawOf(spec))}" data-kind="${spec.kind}" data-id="${esc(spec.id)}"${spec.action ? ` data-action="${esc(spec.action)}"` : ''}>${inner}</span>`;
  }
  /** Zwykły tekst → HTML pola: znane @nazwy i istniejące @[ścieżki] jako plakietki, reszta jako tekst (nowe linie → <br>). */
  function htmlFromText(text) {
    let out = '', at = 0;
    const plain = t => esc(t).replace(/\n/g, '<br>');
    for (const m of text.matchAll(TOKEN_RE)) {
      const start = m.index + m[1].length;
      // @ w `kodzie` to omawianie, nie wołanie — nieparzysta liczba backticków przed nim w tej linii
      const line = text.slice(text.lastIndexOf('\n', start - 1) + 1, start);
      if ((line.match(/`/g) || []).length % 2) continue;
      const html = tokenHtml(m[3] != null ? { kind: 'path', id: m[3].trim() } : { kind: 'name', id: m[4].toLowerCase(), action: m[5] ? m[5].toLowerCase() : undefined });
      if (!html) continue;
      out += plain(text.slice(at, start)) + html;
      at = start + m[2].length;
    }
    return out + plain(text.slice(at));
  }

  // ── serializacja ──
  function serialize(node = el) {
    let s = '';
    for (const n of node.childNodes) {
      if (n.nodeType === 3) s += n.nodeValue.replace(/\u00a0/g, ' ');
      else if (n.nodeType !== 1) continue;
      else if (n.classList.contains('tok')) s += n.dataset.raw;
      else if (n.tagName === 'BR') s += '\n';
      else s += (s && !s.endsWith('\n') && /^(DIV|P)$/.test(n.tagName) ? '\n' : '') + serialize(n); // DIV: gdyby przeglądarka sama zawinęła linię
    }
    return s;
  }
  const isEmpty = () => !el.querySelector('.tok') && !serialize().trim();
  /** Chromium zostawia <br> w „pustym” polu — wtedy :empty nie łapie i znika placeholder. */
  const tidy = () => { if (isEmpty() && el.childNodes.length && !serialize()) el.replaceChildren(); el.classList.toggle('is-empty', isEmpty()); };

  // ── kursor ──
  const sel = () => { const s = getSelection(); return s && s.rangeCount && el.contains(s.anchorNode) ? s : null; };
  function caretToEnd() { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  function ensureCaret() { el.focus(); if (!sel()) caretToEnd(); }
  /** Tekst w bieżącym węźle tekstowym przed kursorem (do podpowiedzi @ i auto-plakietek); null, gdy kursor nie stoi w tekście. */
  function before() {
    const s = sel();
    if (!s || !s.isCollapsed || s.anchorNode.nodeType !== 3) return null;
    return { node: s.anchorNode, offset: s.anchorOffset, text: s.anchorNode.nodeValue.slice(0, s.anchorOffset) };
  }
  /** Zaznacz `len` znaków przed kursorem (w tym samym węźle tekstowym) — do podmiany przez execCommand. */
  function selectBefore(len) {
    const b = before();
    if (!b || len > b.offset) return false;
    const r = document.createRange(); r.setStart(b.node, b.offset - len); r.setEnd(b.node, b.offset);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return true;
  }
  const exec = (cmd, v) => document.execCommand(cmd, false, v);
  const changed = () => { tidy(); el.dispatchEvent(new CustomEvent('ed:change')); };

  /** Wstaw plakietkę w miejscu kursora (zastępując `replace` znaków przed nim); bez dopasowania — wstawia surowy tekst. */
  function insertToken(spec, { replace = 0, space = true } = {}) {
    ensureCaret();
    if (replace) selectBefore(replace);
    const html = tokenHtml(spec);
    // spacja po plakietce: kursor ma gdzie stanąć, a następne słowo nie skleja się z wzmianką
    if (html) exec('insertHTML', html + (space ? '&nbsp;' : ''));
    else exec('insertText', rawOf(spec) + (space ? ' ' : ''));
    changed();
  }
  /** Wstaw tekst (z rozpoznaniem plakietek), np. „Wspomnij” z panelu plików albo wklejenie. */
  function insertText(text, { replace = 0 } = {}) {
    ensureCaret();
    if (replace) selectBefore(replace);
    exec('insertHTML', htmlFromText(text));
    changed();
  }

  // ── reguły wejścia ──
  const ALLOWED = /^(insertText|insertCompositionText|insertReplacementText|insertLineBreak|insertParagraph|insertFromPaste|insertFromDrop|insertFromYank|delete|history)/;
  el.addEventListener('beforeinput', e => {
    if (!ALLOWED.test(e.inputType)) e.preventDefault(); // formatBold, formatItalic, insertOrderedList…
    else if (e.inputType === 'insertParagraph') { e.preventDefault(); exec('insertLineBreak'); } // nowa linia = <br>, nie <div>
  });
  el.addEventListener('paste', e => {
    if (e.clipboardData?.files?.length) return; // pliki ze schowka bierze attach.js (zrzut ekranu ⌘V)
    e.preventDefault();
    const t = e.clipboardData?.getData('text/plain');
    if (t) insertText(t.replace(/\r\n?/g, '\n'));
  });
  el.addEventListener('drop', e => {
    const t = e.dataTransfer?.getData('text/plain');
    if (!t || [...(e.dataTransfer.types || [])].includes('Files')) return;
    e.preventDefault();
    // kursor w miejsce upuszczenia
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && el.contains(r.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
    insertText(t);
  });
  // kopiowanie / wycinanie: plakietka → „@nazwa” / „@[ścieżka]” (to samo, co poleci w wiadomości)
  const copy = e => {
    const s = sel();
    if (!s || s.isCollapsed) return;
    const box = document.createElement('div');
    box.append(s.getRangeAt(0).cloneContents());
    e.clipboardData.setData('text/plain', serialize(box));
    e.preventDefault();
    if (e.type === 'cut') { exec('delete'); changed(); }
  };
  el.addEventListener('copy', copy);
  el.addEventListener('cut', copy);

  el.addEventListener('input', e => {
    // ręcznie wpisane „@ksiegowy␣” / „@[plik]” → plakietka (jak w Slacku); serwer i tak rozpozna goły tekst
    // (dyktowanie i autouzupełnianie wstawiają kilka znaków naraz — patrzymy na koniec wstawki, nie na pojedynczy znak)
    const d = e.data || '';
    if (!e.isComposing && /^insert(Text|ReplacementText|CompositionText)$/.test(e.inputType || '') && d) {
      const b = before();
      if (b && /[ \u00a0]$/.test(d)) {
        const m = /(^|[^\p{L}\p{N}_@`])@([a-z0-9][a-z0-9-]*)(?:\.([a-z]+))?[ \u00a0]$/iu.exec(b.text);
        if (m && !((b.text.match(/`/g) || []).length % 2)) {
          const spec = { kind: 'name', id: m[2].toLowerCase(), action: m[3] ? m[3].toLowerCase() : undefined };
          if (tokenHtml(spec)) insertToken(spec, { replace: m[0].length - m[1].length });
        }
      } else if (b && d.endsWith(']')) {
        const m = /(^|[^\p{L}\p{N}_@`])@\[([^\]\n]{1,300})\]$/u.exec(b.text);
        if (m && tokenHtml({ kind: 'path', id: m[2].trim() })) insertToken({ kind: 'path', id: m[2].trim() }, { replace: m[0].length - m[1].length });
      } else if (b && d === '.' && /^[ \u00a0]\.$/.test(b.text.slice(-2)) && b.offset === 2) {
        // kropka zaraz po „plakietka␣” = akcja (@sim.task): plakietka wraca do tekstu „@sim.”, żeby lista akcji mogła ją dokończyć
        const prev = b.node.previousSibling;
        if (prev && prev.nodeType === 1 && prev.classList.contains('tok') && prev.dataset.kind === 'name' && !prev.dataset.action) {
          const r = document.createRange(); r.setStartBefore(prev); r.setEnd(b.node, 2);
          const s = getSelection(); s.removeAllRanges(); s.addRange(r);
          exec('insertText', `${prev.dataset.raw}.`);
        }
      }
    }
    changed();
  });

  tidy();
  return {
    el,
    get value() { return serialize(); },
    set value(text) { el.innerHTML = text ? htmlFromText(text) : ''; changed(); },
    get empty() { return isEmpty(); },
    before, insertToken, insertText,
    focus() { ensureCaret(); },
    blur() { el.blur(); },
    /** Plakietki w polu (do podglądu „Odpowie: @x”). */
    tokens() { return [...el.querySelectorAll('.tok')].map(t => ({ kind: t.dataset.kind, id: t.dataset.id, action: t.dataset.action })); },
  };
}
