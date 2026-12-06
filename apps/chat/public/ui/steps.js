// STEPS — prosta lista kroków subagenta: jeden wiersz na krok, rozwijany, jeśli ma coś w środku.
// Wzór dla wszystkich pętli (web, potem przeglądarka): bieżący krok = shimmer, skończone = ✓ + krótka meta,
// treść (wyniki, strona, raport) w rozwinięciu, w polu z własnym przewijaniem — panel obok nie rośnie w nieskończoność.
//
// Panel i karta przerysowują się w całości (innerHTML) przy każdym zdarzeniu, więc stan trzymamy poza DOM-em:
//   opened — co user rozwinął / zwinął (klucz → bool), seen — które wiersze już weszły (animacja wejścia tylko raz),
//   keepScroll() — podmiana HTML z zachowaniem przewinięcia pól [data-keep].
import { icon } from './icons.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const opened = new Map();
const seen = new Set();
const IC = { done: '✓', failed: '✗', skipped: '–', partial: '⚠', pending: '·' };

/**
 * items: [{ id, status: running|done|failed|skipped|partial|pending, label, meta?, at?, detail? (html), open? (domyślnie rozwinięty) }]
 * scope: unikalny klucz listy (zadanie + narzędzie); target: gdzie rysowana ("t" wątek, "p" panel) — osobne animacje wejścia.
 * shimmer(label, from): html bieżącego kroku (tekst z błyskiem + licznik czasu).
 */
export function stepList(items, { scope, target = 'p', shimmer }) {
  return `<div class="sl">${items.map(it => {
    const k = `${scope}:${it.id}`;
    const has = !!it.detail;
    const open = has && (opened.has(k) ? opened.get(k) : !!it.open);
    const sk = `${target}:${k}`;
    const fresh = !seen.has(sk);
    seen.add(sk);
    const run = it.status === 'running';
    const text = run ? shimmer(it.label, it.at) : `<span class="sl__l">${esc(it.label)}</span>`;
    return `<div class="sl__item${has ? ' has-det' : ''}${open ? ' open' : ''}${fresh ? ' sl--in' : ''}" data-s="${it.status}">` +
      `<div class="sl__row"${has ? ` role="button" tabindex="0" aria-expanded="${open}" data-sl="${esc(k)}"` : ''}>` +
      `<span class="sl__ic">${run ? '<i></i>' : IC[it.status] || '·'}</span>${text}` +
      `${it.meta ? `<span class="sl__m">${esc(it.meta)}</span>` : ''}${has ? `<span class="sl__chev">${icon('chevron-right', 14)}</span>` : ''}</div>` +
      (has ? `<div class="sl__det"><div><div class="sl__in">${it.detail}</div></div></div>` : '') +
      `</div>`;
  }).join('')}</div>`;
}

/** Pole z treścią do przewijania. `keep` = stały klucz, żeby przerysowanie nie zrzucało przewinięcia na górę. */
export const scrollBox = (text, keep, cls = '') => `<div class="sl__box ${cls}" data-keep="${esc(keep)}" tabindex="0">${esc(text)}</div>`;

/** Podmiana HTML z zachowaniem przewinięcia pól [data-keep]. */
export function keepScroll(el, html) {
  const pos = new Map();
  el.querySelectorAll('[data-keep]').forEach(b => { if (b.scrollTop) pos.set(b.dataset.keep, b.scrollTop); });
  el.innerHTML = html;
  if (pos.size) el.querySelectorAll('[data-keep]').forEach(b => { const y = pos.get(b.dataset.keep); if (y) b.scrollTop = y; });
}

// klik / Enter / spacja na wierszu: rozwiń od razu w DOM-ie (animacja) i zapamiętaj na następne przerysowania
const toggle = row => {
  const item = row.parentElement;
  const open = !item.classList.contains('open');
  item.classList.toggle('open', open);
  row.setAttribute('aria-expanded', String(open));
  opened.set(row.dataset.sl, open);
};
document.addEventListener('click', e => { const row = e.target.closest('.sl__row[data-sl]'); if (row) toggle(row); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.sl__row[data-sl]')) { e.preventDefault(); toggle(e.target); } });
