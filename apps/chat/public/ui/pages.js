// PAGES — profil usera (onboarding), workflowy (lista + edytor), puste stany.
import { $, api, confirmBox, esc, modal, timeAgo, toast } from './dom.js';
import { makeAvatar, randomConfig } from './avatar.js';
import { cfgOf, renderBuilder } from './builder.js';

/** Profil: imię + awatar. locked = onboarding (nie da się zamknąć bez imienia). */
export function profileDialog(app, { locked = false } = {}) {
  const me = app.config.me;
  const cfg = me.name ? cfgOf(me.look) : randomConfig(); // pierwszy raz: losowy awatar na dzień dobry
  return modal((box, close) => {
    box.innerHTML = `<h3>${locked ? 'Cześć! Jak masz na imię?' : 'Twój profil'}</h3><p>${locked ? 'Simy będą się tak do Ciebie zwracać, a @imię to Twój adres w rozmowie — tak simy wołają Cię, gdy potrzebują decyzji.' : 'Imię i awatar widzą simy i Ty w rozmowie.'}</p>
      <div class="form"><label class="field"><span>imię</span><input id="pfName" value="${esc(me.name)}" placeholder="np. Kacper" autocomplete="given-name" /></label><div id="pfBuilder"></div></div>
      ${locked ? '' : '<div class="pf-mem" id="pfMem"></div>'}
      <div class="modal__foot"><span class="muted" id="pfErr"></span>${locked ? '' : '<button class="btn" data-c>Anuluj</button>'}<button class="btn btn--primary" data-ok>${locked ? 'Dalej' : 'Zapisz'}</button></div>`;
    renderBuilder(box.querySelector('#pfBuilder'), cfg, () => {}, { compact: true });
    if (!locked) renderUserMemory(box.querySelector('#pfMem'));
    const name = box.querySelector('#pfName');
    const ok = async () => {
      const n = name.value.trim();
      if (!n) { box.querySelector('#pfErr').textContent = 'podaj imię'; name.focus(); return; }
      const { color, ...avatar } = cfg;
      try { app.config.me = await api.put('/api/me', { name: n, look: { color, avatar } }); close(app.config.me); } catch (e) { box.querySelector('#pfErr').textContent = e.message; }
    };
    name.onkeydown = e => { if (e.key === 'Enter') ok(); };
    box.querySelector('[data-c]') && (box.querySelector('[data-c]').onclick = () => close(undefined));
    box.querySelector('[data-ok]').onclick = ok;
  }, { locked, wide: true });
}

/** Wspólna pamięć o userze (fakty, które znają wszystkie simy): lista z usuwaniem pojedynczych linii i „wyczyść wszystko”. */
async function renderUserMemory(host) {
  let lines = [];
  try { lines = (await api.get('/api/me/memory')).lines; } catch { /* brak */ }
  const save = async next => { try { lines = (await api.put('/api/me/memory', { lines: next })).lines; } catch (e) { toast(e.message); } draw(); };
  const draw = () => {
    host.innerHTML = `<div class="pf-mem__head"><b>Co simy o Tobie wiedzą</b><span class="muted">${lines.length ? `${lines.length} ${lines.length === 1 ? 'fakt' : lines.length % 10 >= 2 && lines.length % 10 <= 4 && (lines.length % 100 < 10 || lines.length % 100 >= 20) ? 'fakty' : 'faktów'}` : ''}</span><span class="sp"></span>${lines.length ? '<button class="btn btn--sm btn--ghost" type="button" data-clear>wyczyść</button>' : ''}</div>
      <p class="muted">Wspólna pamięć wszystkich simów — zbierana sama z rozmów. Usuń, co nieaktualne albo czego nie chcesz, żeby wiedziały.</p>
      ${lines.length ? `<ul class="memlist">${lines.map((m, i) => { const mm = /^(\d{4}-\d{2}-\d{2}) · (.*)$/.exec(m); return `<li><span>${esc(mm ? mm[2] : m)}</span><small>${mm ? mm[1] : ''}</small><button type="button" data-i="${i}" title="Zapomnij">×</button></li>`; }).join('')}</ul>` : '<div class="muted">Jeszcze nic. Opowiedz simom o sobie — zapamiętają.</div>'}`;
    host.querySelectorAll('[data-i]').forEach(b => b.onclick = () => save(lines.filter((_, i) => i !== Number(b.dataset.i))));
    const c = host.querySelector('[data-clear]'); if (c) c.onclick = async () => { if (await confirmBox('Wyczyścić pamięć o Tobie?', 'Simy zapomną wszystkie zebrane fakty o Tobie. Ich notatki z pracy zostają.', 'Wyczyść')) save([]); };
  };
  draw();
}

/**
 * Limit łańcucha sim→sim: ile razy simy mogą się zawołać bez Ciebie. Chipy zamiast pola liczbowego — typowe wybory od razu
 * widać i nie da się wpisać bzdury. null = domyślny (3), max = „Do Stopu” (bezpiecznik po stronie serwera).
 */
const CHAIN_HINT = {
  default: 'Krótka wymiana — potem simy czekają na Ciebie (w wątku pojawi się „Kontynuuj”).',
  10: 'Dłuższa narada, np. księgowy ↔ audytor sprawdzają się nawzajem.',
  30: 'Długa praca w parze, np. kameramen ↔ kierowca krok po kroku.',
  max: 'Grają, aż klikniesz Stop albo napiszesz. Bezpiecznik: 100 wymian.',
};
const chainChoices = app => { const { default: d = 3, max = 100 } = app.config.chain || {}; return [{ v: null, label: String(d), hint: CHAIN_HINT.default }, { v: 10, label: '10', hint: CHAIN_HINT[10] }, { v: 30, label: '30', hint: CHAIN_HINT[30] }, { v: max, label: 'Do Stopu', hint: CHAIN_HINT.max }]; };
const toolsChoices = app => { const { default: d = 8, task = 30, max = 200 } = app.config.tools || {}; return [{ v: null, label: String(d), hint: `Zwykła wypowiedź: do ${d} narzędzi; zlecenie (@sim.task): do ${task}. Potem sim mówi, na czym stanął, i czeka na „Kontynuuj”.` }, { v: 30, label: '30', hint: 'Dłuższa samodzielna praca, np. sim sam patrzy przez kamerę i jedzie krok po kroku.' }, { v: max, label: 'Do Stopu', hint: `Pracuje, aż skończy albo klikniesz Stop. Bezpiecznik: ${max} narzędzi.` }]; };
/** Plakietka na liście workflowów — tylko gdy limit nie jest domyślny. */
export const chainBadge = (app, chain) => (chain == null ? '' : chain >= (app.config.chain?.max ?? 100) ? '↻ do Stopu' : `↻ ${chain}`);

/** Edytor workflow (nowy albo istniejący). Zwraca zapisany workflow. */
export function workflowEditor(app, wf) {
  return modal((box, close) => {
    const choices = chainChoices(app);
    let chain = wf ? wf.chain ?? null : null;
    const tchoices = toolsChoices(app);
    let tools = wf ? wf.tools ?? null : null;
    if (tools != null && !tchoices.some(c => c.v === tools)) tchoices.splice(tchoices.length - 1, 0, { v: tools, label: String(tools), hint: 'Twój limit.' });
    // wartość spoza chipów (np. przeniesiona z dawnej linii „łańcuch: 20”) — pokazujemy ją jako dodatkowy chip
    if (chain != null && !choices.some(c => c.v === chain)) choices.splice(choices.length - 1, 0, { v: chain, label: String(chain), hint: 'Twój limit.' });
    box.innerHTML = `<h3>${wf ? 'Workflow' : 'Nowy workflow'}</h3><p>Instrukcja dla simów w rozmowie: kto za co odpowiada, w jakiej kolejności, co wymaga potwierdzenia. Trafia do promptu każdego sima w tej rozmowie.</p>
      <div class="form"><label class="field"><span>nazwa</span><input id="wfName" value="${esc(wf?.name || '')}" placeholder="np. Faktura z kontrolą" /></label>
      <div class="field"><span>simy wołają się bez Ciebie</span><div class="seg" id="wfChain" role="radiogroup">${choices.map(c => `<button type="button" role="radio" data-v="${c.v ?? ''}">${esc(c.label)}${c.v === null ? '<i> · domyślnie</i>' : ''}</button>`).join('')}</div><small class="muted" id="wfChainHint"></small></div>
      <div class="field"><span>narzędzi w jednej wypowiedzi sima</span><div class="seg" id="wfTools" role="radiogroup">${tchoices.map(c => `<button type="button" role="radio" data-v="${c.v ?? ''}">${esc(c.label)}${c.v === null ? '<i> · domyślnie</i>' : ''}</button>`).join('')}</div><small class="muted" id="wfToolsHint"></small></div>
      <label class="field"><span>treść (markdown)</span><textarea id="wfBody" style="min-height:220px" placeholder="1. @ksiegowy wystawia fakturę w inFakcie.&#10;2. Zanim kliknie „Wystaw”, @audytor sprawdza kontrahenta, kwoty i VAT.&#10;3. Audytor woła @kacper do potwierdzenia.">${esc(wf?.body || '')}</textarea></label></div>
      <div class="modal__foot"><span class="muted" id="wfErr"></span>${wf ? '<button class="btn btn--danger" data-del>Usuń</button>' : ''}<button class="btn" data-c>Anuluj</button><button class="btn btn--primary" data-ok>Zapisz</button></div>`;
    const paint = () => {
      box.querySelectorAll('#wfChain [data-v]').forEach(b => b.setAttribute('aria-checked', String((b.dataset.v === '' ? null : Number(b.dataset.v)) === chain)));
      box.querySelector('#wfChainHint').textContent = choices.find(c => c.v === chain)?.hint || '';
      box.querySelectorAll('#wfTools [data-v]').forEach(b => b.setAttribute('aria-checked', String((b.dataset.v === '' ? null : Number(b.dataset.v)) === tools)));
      box.querySelector('#wfToolsHint').textContent = tchoices.find(c => c.v === tools)?.hint || '';
    };
    box.querySelectorAll('#wfChain [data-v]').forEach(b => b.onclick = () => { chain = b.dataset.v === '' ? null : Number(b.dataset.v); paint(); });
    box.querySelectorAll('#wfTools [data-v]').forEach(b => b.onclick = () => { tools = b.dataset.v === '' ? null : Number(b.dataset.v); paint(); });
    paint();
    box.querySelector('[data-c]').onclick = () => close(undefined);
    box.querySelector('[data-ok]').onclick = async () => {
      const name = box.querySelector('#wfName').value.trim(), body = box.querySelector('#wfBody').value;
      if (!name) { box.querySelector('#wfErr').textContent = 'podaj nazwę'; return; }
      try { const w = wf ? await api.patch(`/api/workflows/${wf.id}`, { name, body, chain, tools }) : await api.post('/api/workflows', { name, body, chain, tools }); await app.loadConfig(); close(w); } catch (e) { box.querySelector('#wfErr').textContent = e.message; }
    };
    const del = box.querySelector('[data-del]'); if (del) del.onclick = async () => { if (!(await confirmBox('Usunąć workflow?', `„${wf.name}” zniknie z rozmów, które go mają.`))) return; await api.del(`/api/workflows/${wf.id}`); await app.loadConfig(); close(null); };
  }, { wide: true });
}

export async function renderWorkflowsPage(app) {
  const { workflows } = await api.get('/api/workflows');
  const page = $('page');
  page.innerHTML = `<div class="pg"><div class="pg__head"><div style="flex:1"><div class="pg__name">Workflowy</div><div class="muted" style="margin-top:4px">Scenariusze dla simów: dopinasz do rozmowy, a simy wiedzą, kto za co odpowiada i co wymaga Twojego potwierdzenia.</div><div class="pg__actions"><button class="btn btn--primary" id="wfNew">+ Nowy workflow</button></div></div></div>
    <section><div class="wfl">${workflows.length ? workflows.map(w => `<button class="wfr" data-id="${esc(w.id)}"><span style="min-width:0;flex:1"><b>${esc(w.name)}${chainBadge(app, w.chain) ? ` <em class="wfr__chain">${chainBadge(app, w.chain)}</em>` : ''}</b><small>${esc(w.body.split('\n').find(l => l.trim()) || 'pusty')}</small></span><span class="t">${timeAgo(w.updated_at)}</span></button>`).join('') : '<div class="muted">Jeszcze żadnego. Przykład: „@ksiegowy wystawia, @audytor sprawdza, potem woła mnie do potwierdzenia”.</div>'}</div></section></div>`;
  $('wfNew').onclick = async () => { await workflowEditor(app); renderWorkflowsPage(app); };
  page.querySelectorAll('.wfr').forEach(b => b.onclick = async () => { await workflowEditor(app, workflows.find(w => w.id === b.dataset.id)); renderWorkflowsPage(app); });
}

/** Pusty stan w głównym oknie (brak rozmów). */
export function renderEmpty(app) {
  const page = $('page');
  page.innerHTML = `<div class="pg"><div class="empty" style="margin-top:14vh"><div class="avs" id="emAvs"></div><h2>Zacznij rozmowę</h2><p>Nowa rozmowa startuje z Simą. Innego sima dodasz albo podmienisz już w rozmowie — w grupie adresujesz ich przez <code class="kbd">@nazwa</code>, a <code class="kbd">@nazwa.task</code> zleca zadanie.</p><div class="btns"><button class="btn btn--primary" id="emNew">+ Nowa rozmowa</button><button class="btn" id="emSim">+ Dodaj sima</button></div></div></div>`;
  app.allBots().slice(0, 4).forEach(b => $('emAvs').append(makeAvatar({ ...cfgOf(b.look), id: b.name, state: 'idle' }, 56)));
  $('emNew').onclick = () => app.quickSession();
  $('emSim').onclick = () => app.addSim();
}
