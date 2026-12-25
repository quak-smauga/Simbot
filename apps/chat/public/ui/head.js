// HEAD — góra czatu: tytuł (klik = zmiana nazwy), pod nim opis tylko wtedy, gdy sim pracuje albo czeka na Ciebie (i workflow, jeśli jest),
// po prawej awatary simów z okienkiem „kto w rozmowie” i krótkie menu ⋮. Dane trzyma app.js; tu tylko rysowanie i akcje.
import { $, api, esc, splitTitle, toast } from './dom.js';
import { cfgOf } from './builder.js';
import { makeAvatar, setState as setAvatarState } from './avatar.js';
import { icon } from './icons.js';
import { workflowEditor } from './pages.js';

const BUSY = { working: 'pracuje', waiting_user: 'czeka na Ciebie' }; // myślenie widać w wątku, głos ma własny panel
/** Stan rozmowy → stan awatara. */
export const AV_STATE = { idle: 'idle', listening: 'listening', thinking: 'thinking', speaking: 'speaking', working: 'working', waiting_user: 'confused' };
const smallMq = matchMedia('(max-width: 560px)'), touchMq = matchMedia('(hover: none)');

/** showSim(nazwa) · openSession(id) · afterDelete() · onRename() — nawigacja z app.js. */
export function initHead(app, { showSim, openSession, afterDelete, onRename }) {
  const dd = $('dd');
  let pop = null, page = null, ask = null, q = ''; // otwarte okienko: 'who' | 'menu', podstrona menu 'wf', pytanie 'clear' | 'del'
  let title = '', shown = null, by = null; // shown = rozmowa, którą rysuje nagłówek; by = sim, którego dotyczy stan
  const send = m => app.net && app.net.send(m);
  const botOf = n => app.allBots().find(b => b.name === n);
  const avatars = root => root.querySelectorAll('[data-av]').forEach(el => { const b = botOf(el.dataset.av); if (b) el.append(makeAvatar({ ...cfgOf(b.look), id: b.name }, +el.dataset.s)); });
  const av = (n, s) => `<span class="hav" data-av="${esc(n)}" data-s="${s}" style="width:${s}px;height:${s}px"></span>`;

  // ───────── pasek ─────────
  function render() {
    if (shown !== app.current) { shown = app.current; by = null; close(); }
    const m = app.members, who = $('whoBtn');
    if (m.length === 1 && m[0] === app.sima?.name) { who.className = 'ib'; who.title = 'Dodaj sima'; who.setAttribute('aria-label', 'Dodaj sima'); who.innerHTML = icon('user-plus'); }
    else {
      const max = smallMq.matches ? 2 : 4, n = m.length > max + 1 ? max : m.length; // „+1” zajmuje tyle co awatar, więc wtedy po prostu awatar
      who.className = 'pile'; who.title = m.map(x => '@' + x).join(' · '); who.setAttribute('aria-label', `Simy w rozmowie: ${m.join(', ')}`);
      who.innerHTML = m.slice(0, n).map(x => av(x, 24)).join('') + (m.length > n ? `<b>+${m.length - n}</b>` : '');
      avatars(who);
    }
    drawSub();
    if (pop) draw();
  }
  function drawSub() {
    const s = app.state, who = by || (app.members.length === 1 ? app.members[0] : null), parts = [];
    if (BUSY[s]) parts.push(`<span class="st" data-state="${s}"><i></i><span>${who ? `@${esc(who)} ${BUSY[s]}` : BUSY[s][0].toUpperCase() + BUSY[s].slice(1)}</span></span>`);
    if (app.workflow) parts.push(`<button class="wf" id="headWf" title="Workflow">${icon('workflow', 13)}<span>${esc(app.workflow.name)}</span></button>`);
    const el = $('headSub'), html = parts.join('<span>·</span>');
    el.hidden = !html;
    if (el.innerHTML !== html) el.innerHTML = html;
    $('whoBtn').querySelectorAll('.avatar').forEach(a => setAvatarState(a, !by || a.dataset.bot === by ? AV_STATE[s] || 'idle' : 'idle'));
  }
  function setState(_s, bot) { by = bot || by; if (app.state === 'idle' || app.state === 'listening') by = null; drawSub(); }

  // ───────── tytuł ─────────
  const name = $('titleBtn'), input = $('titleInput');
  function setTitle(t, pending) {
    $('titleWrap').classList.toggle('loading', !!pending);
    $('titleSk').hidden = !pending;
    if (!pending) { title = t || 'Nowa rozmowa'; name.textContent = splitTitle(title).text; }
  }
  let editing = null; // id rozmowy — zapis po kliknięciu w inną ma trafić do tej właściwej
  function rename() {
    if (!app.current) return;
    close();
    editing = app.current; input.value = splitTitle(title).text;
    name.hidden = true; input.hidden = false; input.focus(); input.select();
  }
  async function endRename(save) {
    if (!editing) return;
    const id = editing, v = input.value.trim(), back = document.activeElement === input;
    editing = null; input.hidden = true; name.hidden = false;
    if (back) name.focus({ preventScroll: true });
    if (!save || !v || v === splitTitle(title).text) return;
    if (id === app.current) setTitle(v);
    try { await api.patch(`/api/sessions/${id}`, { title: v }); } catch (e) { toast(e.message); }
    onRename();
  }
  name.onclick = rename;
  input.onblur = () => void endRename(true);
  input.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void endRename(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void endRename(false); } // bez tego Esc przerwałby też sima
  };

  // ───────── okienko: kto w rozmowie ─────────
  function person(n, lead) {
    const b = botOf(n), inn = app.members.includes(n);
    const side = !inn ? `<button class="p__x" data-act="add" data-n="${esc(n)}" title="Dodaj do rozmowy" aria-label="Dodaj @${esc(n)} do rozmowy">${icon('plus', 16)}</button>`
      : app.members.length > 1 ? `<button class="p__x rm" data-act="rm" data-n="${esc(n)}" title="Usuń z rozmowy" aria-label="Usuń @${esc(n)} z rozmowy">${icon('x', 15)}</button>` : '';
    return `<div class="p"><button class="p__m" data-act="${inn ? 'card' : 'add'}" data-n="${esc(n)}"${inn ? ' title="Karta sima"' : ''}>${av(n, 28)}<span><b>@${esc(n)}${lead ? '<i>odpowiada bez @</i>' : ''}</b>${b?.description ? `<small>${esc(b.description)}</small>` : ''}</span></button>${side}</div>`;
  }
  function peopleHtml() {
    const want = q.trim().toLowerCase().replace(/^@/, '');
    const ok = n => `${n} ${botOf(n)?.description || ''}`.toLowerCase().includes(want);
    const inn = app.members.filter(ok), out = app.allBots().map(b => b.name).filter(n => !app.members.includes(n) && ok(n));
    return `${inn.length ? `<div class="k">W rozmowie</div>${inn.map(n => person(n, app.members.length > 1 && n === app.members[0])).join('')}` : ''}${out.length ? `<div class="k">Dodaj</div>${out.map(n => person(n)).join('')}` : ''}${inn.length + out.length ? '' : '<div class="k">Nie ma takiego sima</div>'}`;
  }
  function drawPeople() { const l = $('ddList'), top = l.scrollTop; l.innerHTML = peopleHtml(); avatars(l); l.scrollTop = top; }

  // ───────── menu ⋮ ─────────
  const askHtml = (act, label, yes) => `<div class="dd__ask" role="group" aria-label="${label}"><span>${label}</span><button class="btn btn--sm" data-act="askNo">Anuluj</button><button class="btn btn--sm btn--bad" data-act="${act}">${yes}</button></div>`;
  function menuHtml() {
    const wf = app.workflow;
    if (page === 'wf') return `<button data-act="back">${icon('chevron-left')}<b>Workflow</b></button><hr/><div class="dd__scroll">${[{ id: '', name: 'Bez workflow' }, ...app.config.workflows].map(w => { const on = (wf?.id || '') === w.id; return `<button data-act="wf" data-n="${esc(w.id)}" aria-pressed="${on}"><span class="dd__l">${esc(w.name)}</span>${on ? icon('check', 16) : ''}</button>`; }).join('')}</div><hr/>${wf ? `<button data-act="wfEdit">${icon('pencil')}Edytuj ten workflow…</button>` : ''}<button data-act="wfNew">${icon('plus')}Nowy workflow…</button>`;
    return `<button data-act="wfPage">${icon('workflow')}<span class="dd__l">Workflow</span><small>${esc(wf?.name || 'brak')}</small>${icon('chevron-right', 16)}</button>
      <button data-act="rename">${icon('pencil')}Zmień nazwę</button>
      <button data-act="finder">${icon('folder-open')}Pokaż pliki w Finderze</button><hr/>
      ${ask === 'clear' ? askHtml('clear', 'Wyczyścić?', 'Wyczyść') : `<button data-act="askClear">${icon('brush')}Wyczyść historię</button>`}
      ${ask === 'del' ? askHtml('del', 'Usunąć?', 'Usuń') : `<button class="bad" data-act="askDel">${icon('trash-2')}Usuń rozmowę</button>`}`;
  }

  // ───────── otwieranie i akcje ─────────
  const btnOf = k => $(k === 'who' ? 'whoBtn' : 'ddBtn');
  /** Odświeża otwarte okienko (skład, workflow, podstrona) bez ponownego przenikania. */
  function draw(focus) {
    if (pop === 'who') {
      if (!$('ddQ')) { dd.innerHTML = `<label class="dd__q">${icon('search', 16)}<input id="ddQ" placeholder="Szukaj sima" aria-label="Szukaj sima" autocomplete="off" spellcheck="false" /></label><div class="dd__scroll" id="ddList"></div><hr/><button data-act="newSim">${icon('plus')}Nowy sim…</button>`; $('ddQ').oninput = e => { q = e.target.value; drawPeople(); }; }
      drawPeople();
    } else dd.innerHTML = menuHtml();
    if (focus) dd.querySelector(focus)?.focus({ preventScroll: true });
  }
  function open(k, sub = null) {
    close();
    pop = k; page = sub;
    dd.className = `dd dd--${k}`; dd.innerHTML = ''; dd.hidden = false;
    btnOf(k).setAttribute('aria-expanded', 'true');
    draw();
    if (k === 'who' && !touchMq.matches) $('ddQ').focus(); // na telefonie klawiatura zasłoniłaby listę
  }
  function close() {
    if (!pop) return;
    btnOf(pop).setAttribute('aria-expanded', 'false');
    pop = page = ask = null; q = ''; dd.hidden = true; dd.innerHTML = '';
  }
  const afterClick = () => { if (!touchMq.matches) $('ddQ')?.focus(); }; // kliknięty wiersz zaraz zniknie z listy
  const ACT = {
    add: n => { send({ t: 'member.add', bot: n }); afterClick(); },
    rm: n => { send({ t: 'member.remove', bot: n }); afterClick(); },
    card: n => { close(); showSim(n); },
    async newSim() { const id = app.current; close(); const b = await app.addSim({ quiet: true }); if (b && app.current === id) send({ t: 'member.add', bot: b.name }); },
    rename,
    async finder() { close(); try { await api.post(`/api/sessions/${app.current}/files/open`); } catch (e) { toast(e.message); } },
    wfPage() { page = 'wf'; ask = null; draw('[data-act="back"]'); },
    back() { page = null; draw('[data-act="wfPage"]'); },
    wf(id) { close(); if ((app.workflow?.id || '') !== id) send({ t: 'workflow', workflowId: id || null }); },
    async wfNew() { const s = app.current; close(); const w = await workflowEditor(app); if (w && app.current === s) send({ t: 'workflow', workflowId: w.id }); },
    async wfEdit() {
      const s = app.current, { id } = app.workflow; close();
      try {
        const full = (await api.get('/api/workflows')).workflows.find(x => x.id === id), r = await workflowEditor(app, full);
        if (app.current !== s) return;
        if (r === null) app.workflow = null; else if (r) app.workflow = { id: r.id, name: r.name };
        render();
      } catch (e) { toast(e.message); }
    },
    askClear() { ask = 'clear'; draw('[data-act="askNo"]'); },
    askDel() { ask = 'del'; draw('[data-act="askNo"]'); },
    askNo() { const k = ask === 'del' ? 'askDel' : 'askClear'; ask = null; draw(`[data-act="${k}"]`); },
    clear() { close(); app.net && app.net.reset(); openSession(app.current); },
    async del() { const id = app.current; close(); try { await api.del(`/api/sessions/${id}`); } catch (e) { return toast(e.message); } await afterDelete(id); },
  };
  dd.onclick = e => { const b = e.target.closest('[data-act]'); if (b) void ACT[b.dataset.act](b.dataset.n); };
  $('whoBtn').onclick = () => (pop === 'who' ? close() : open('who'));
  $('ddBtn').onclick = () => (pop === 'menu' ? close() : open('menu'));
  $('headSub').onclick = e => { if (e.target.closest('#headWf')) open('menu', 'wf'); };
  document.addEventListener('click', e => { if (pop && e.target.isConnected && !e.target.closest('#dd,#ddBtn,#whoBtn,#headWf')) close(); });
  // Esc cofa o jeden krok i nie idzie dalej: inaczej zamknięcie menu przerwałoby pracę sima
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !pop) return;
    e.preventDefault(); e.stopPropagation();
    if (ask) ACT.askNo(); else if (page) ACT.back(); else { const b = btnOf(pop); close(); b.focus({ preventScroll: true }); }
  }, true);
  smallMq.addEventListener('change', () => app.page === 'chat' && app.config && render());

  return { render, setTitle, setState, close };
}
