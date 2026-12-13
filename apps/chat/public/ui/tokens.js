// TOKENY — przycisk obok modelu: ile tokenów zajmuje rozmowa (zużycie ostatniej wypowiedzi sima) i limit jednej odpowiedzi.
// Menu w górę: licznik z podziałem, limit (gotowe wartości albo własna liczba), myślenie. Zapis od razu, działa od następnej
// odpowiedzi we wszystkich rozmowach. Serwer: `reply` w GET /api/llm, PUT /api/llm/reply; zużycie: `reply.done` i meta wiadomości.
import { $, api, toast } from './dom.js';
import { icon } from './icons.js';
import { llmData, onLlm, setReply } from './models.js';

const S = { open: false, usage: null };
const CLOUD = [1200, 8000, 32000, 100000], LOCAL = [500, 1200, 2000, 4000, 8000];

export const full = n => Math.round(n).toLocaleString('pl-PL', { useGrouping: 'always' });
const num = (n, d) => n.toLocaleString('pl-PL', { maximumFractionDigits: d });
const short = n => n >= 1e6 ? num(n / 1e6, 1) + 'M' : n >= 1000 ? num(n / 1000, n < 1e5 ? 1 : 0) + 'k' : String(Math.round(n));
/** „20 000”, „8k”, „1,2k” → liczba; śmieci → null. */
const parse = s => {
  const m = /^(\d+(?:[.,]\d+)?)(k?)$/i.exec(s.replace(/\s/g, ''));
  if (!m) return null;
  return Math.round(m[2] ? Number(m[1].replace(',', '.')) * 1000 : Number(m[1].replace(/[.,]/g, '')));
};
const used = () => (S.usage ? S.usage.cache + S.usage.fresh + S.usage.output : 0);
const isLocal = d => d.chat.provider === 'ollama';
const limitOf = r => Math.min(r.maxTokens, r.cap);
const tight = d => !!d.chat.ctx && used() / d.chat.ctx > 0.8;
/** Następny sensowny limit po ucięciu; null = model nie przyjmie już więcej. */
const nextLimit = limit => {
  const d = llmData(); if (!d?.reply) return null;
  const n = Math.min(d.reply.cap, (isLocal(d) ? LOCAL : CLOUD).find(x => x >= limit * 2) ?? d.reply.cap);
  return n > limit ? n : null;
};

/** Zużycie ostatniej wypowiedzi (z `reply.done` albo z historii); null = rozmowa bez odpowiedzi. */
export function setUsage(u) { S.usage = u || null; render(); }

function renderButton() {
  const b = $('tokBtn'), d = llmData();
  if (!b) return;
  b.hidden = !d?.reply;
  if (b.hidden) return;
  const ctx = d.chat.ctx, p = ctx ? Math.min(1, used() / ctx) : 0, c = 2 * Math.PI * 8;
  b.classList.toggle('warn', tight(d));
  b.title = `W rozmowie: ${full(used())}${ctx ? ` z ${full(ctx)}` : ''} tokenów\nLimit odpowiedzi: ${full(limitOf(d.reply))}`;
  b.innerHTML = `<svg class="tkring" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><circle cx="10" cy="10" r="8" stroke-dasharray="${p ? Math.max(p * c, 2.5) : 0} ${c}"/></svg><span class="mpick__t">${short(used())}</span><span class="tk__lim">· limit ${short(limitOf(d.reply))}</span>${icon('chevron-down', 13)}`;
}

function menuHtml(d) {
  const u = S.usage, r = d.reply, ctx = d.chat.ctx, local = isLocal(d), lim = limitOf(r);
  const presets = local ? LOCAL.filter(n => n <= r.cap) : [...CLOUD.filter(n => n < r.cap), r.cap];
  const always = d.chat.thinking === 'always', none = d.chat.thinking === 'none';
  const think = none ? 'Przy modelach lokalnych wyłączone.'
    : always ? `Ten model myśli zawsze. ${r.thinking ? 'Wyłącz, żeby myślał krócej.' : 'Teraz krótko, włącz, żeby myślał dłużej.'}`
    : `Wolniejszy start.${r.thinking ? ` Dostaje ${full(r.reserve)} tokenów ponad limit.` : ''}`;
  return `<div class="mmenu__p tk">
    <div class="tk__s">
      <div class="tk__h"><b>W rozmowie</b><span class="tk__v"><b>${full(used())}</b>${ctx ? ` z ${short(ctx)}` : ''}</span></div>
      <div class="tk__bar${tight(d) ? ' warn' : ''}">${u && ctx ? `<i style="width:${Math.min(100, used() / ctx * 100)}%"></i>` : ''}</div>
      ${u ? `<dl class="tk__rows"><div><dt>Wejście z cache</dt><dd>${full(u.cache)}</dd></div><div><dt>Wejście nowe</dt><dd>${full(u.fresh)}</dd></div><div><dt>Ostatnia odpowiedź</dt><dd>${full(u.output)}</dd></div></dl>` : '<p class="tk__n">Policzymy po pierwszej odpowiedzi.</p>'}
      ${tight(d) ? `<p class="tk__n warn">Zostało ${full(Math.max(0, ctx - used()))} tokenów.${local ? ' Model lokalny zacznie gubić początek rozmowy.' : ''}</p>` : ''}
    </div>
    <div class="tk__s">
      <div class="tk__h"><label for="tkLim">Limit odpowiedzi</label><input class="tk__in" id="tkLim" value="${full(lim)}" data-was="${lim}" autocomplete="off" /></div>
      <div class="tk__pre">${presets.map(n => `<button type="button" data-l="${n}" aria-pressed="${lim === n}" title="${full(n)}">${!local && n === r.cap ? 'Maks.' : short(n)}</button>`).join('')}</div>
      <p class="tk__n">${r.maxTokens > r.cap ? `Ustawione ${full(r.maxTokens)}, ten model przyjmie najwyżej ${full(r.cap)}.` : 'To sufit jednej odpowiedzi. Płacisz tylko za to, co model napisze.'}</p>
    </div>
    <div class="tk__s">
      <div class="tk__h"><b id="tkThL">${always ? 'Dłuższe myślenie' : 'Myślenie przed odpowiedzią'}</b><button class="tk__sw" id="tkThink" type="button" role="switch" aria-labelledby="tkThL" aria-checked="${!none && r.thinking}"${none ? ' disabled' : ''}></button></div>
      <p class="tk__n">${think}</p>
    </div>
    <div class="tk__f"><span>Działa od następnej odpowiedzi</span>${r.changed ? '<button type="button" id="tkReset">Przywróć z .env</button>' : ''}</div>
  </div>`;
}

/** `focus` = selektor, który po przerysowaniu ma dostać fokus (klik albo Enter w menu). */
function render(focus) {
  renderButton();
  let m = $('tokMenu');
  const d = llmData();
  if (!S.open || !d?.reply) { m && m.remove(); return; }
  if (!m) { m = document.createElement('div'); m.id = 'tokMenu'; m.className = 'mmenu'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', 'Tokeny'); $('composer').append(m); }
  else if (!focus && document.activeElement?.id === 'tkLim') return; // ktoś właśnie wpisuje liczbę — nie kasuj mu jej odświeżeniem
  m.innerHTML = menuHtml(d);
  if (focus) m.querySelector(focus)?.focus();
}

async function save(patch, focus) {
  try { setReply(await api.put('/api/llm/reply', patch)); if (focus) render(focus); return true; }
  catch (e) { toast(e.message); render(focus); return false; }
}
/** Liczba z pola, jeśli user ją zmienił: { maxTokens } albo {}. */
function typed() {
  const i = $('tkLim'), r = llmData()?.reply;
  if (!i || !r) return {};
  const n = parse(i.value);
  if (n == null || n === Number(i.dataset.was)) return {};
  return { maxTokens: Math.max(100, Math.min(n, r.cap)) };
}
const commit = focus => { const p = typed(); if (p.maxTokens) return void save(p, focus); $('tkLim').value = full(Number($('tkLim').dataset.was)); };

function close() { if (!S.open) return; S.open = false; render(); $('tokBtn').setAttribute('aria-expanded', 'false'); }

/**
 * Notka pod uciętą odpowiedzią: dlaczego się urwała i „Ustaw limit X i powtórz”. `body` = treść wiadomości w wątku albo null
 * (cały limit zjadło myślenie, nie ma czego pokazać) — wtedy zwraca samodzielny element do wstawienia.
 */
export function cutNote(body, cut, messageId, retry) {
  const el = document.createElement('div'); el.className = 'cut';
  const next = cut.reason === 'limit' ? nextLimit(cut.limit) : null;
  el.innerHTML = `<span>${cut.reason === 'context' ? 'Ucięte, bo skończył się kontekst modelu.' : `Ucięte na limicie ${full(cut.limit)} tokenów.`}</span>${next ? `<button type="button">Ustaw limit ${full(next)} i powtórz</button>` : ''}`;
  const b = el.querySelector('button');
  if (b) b.onclick = async () => {
    b.disabled = true;
    // limit mógł już zostać podniesiony w menu — wtedy tylko powtórz
    if (limitOf(llmData().reply) < next && !(await save({ maxTokens: next }))) { b.disabled = false; return; }
    retry(messageId);
  };
  const msg = body && body.closest('.msg');
  if (!msg) { el.dataset.mid = messageId; return el; }
  msg.dataset.mid = messageId;
  msg.querySelector('.msg__main').insertBefore(el, msg.querySelector('.msg__meta'));
  return el;
}

export function initTokens() {
  const b = $('tokBtn');
  if (!b) return;
  b.onclick = () => { if (S.open) return close(); S.open = true; b.setAttribute('aria-expanded', 'true'); render(); };
  const host = $('composer');
  const inMenu = e => e.target.closest('#tokMenu');
  // klik w przycisk nie zabiera fokusu polu: inaczej `change` przerysowałby menu pod kursorem i zgubił klik
  host.addEventListener('mousedown', e => { if (inMenu(e) && e.target.closest('button')) e.preventDefault(); });
  host.addEventListener('click', e => {
    if (!inMenu(e)) return;
    const t = e.target.closest('button');
    if (!t || t.disabled) return;
    if (t.dataset.l) return void save({ maxTokens: Number(t.dataset.l) }, `[data-l="${t.dataset.l}"]`);
    if (t.id === 'tkThink') return void save({ ...typed(), thinking: !llmData().reply.thinking }, '#tkThink');
    if (t.id === 'tkReset') return void save({ maxTokens: null, thinking: null }, '#tkLim');
  });
  host.addEventListener('focusin', e => { if (e.target.id === 'tkLim') e.target.select(); });
  host.addEventListener('change', e => { if (e.target.id === 'tkLim') commit(); });
  host.addEventListener('keydown', e => {
    if (!inMenu(e)) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); b.focus(); }
    if (e.key === 'Enter' && e.target.id === 'tkLim') { e.preventDefault(); commit('#tkLim'); }
  });
  // capture: przycisk modelu zatrzymuje propagację, a menu mają się wzajemnie zamykać
  document.addEventListener('click', e => { if (S.open && !e.target.closest('#tokMenu') && !e.target.closest('#tokBtn')) close(); }, true);
  onLlm(() => render());
  render();
}
