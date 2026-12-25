// SETTINGS — okno ustawień: Ogólne, Wygląd, Wiedza, Workflowy, Serwery MCP, Kamera, Klucze API (tylko Electron).
// Każda zakładka rysuje się do własnego, świeżego hosta: po zmianie zakładki stary host znika z DOM (isConnected), więc
// spóźnione odpowiedzi i odpytywanie (kamera) same się kończą. Zmiany zapisują się od razu; wyjątek: klucze (restart chatu).
import { api, esc, keys, modal, toast } from './dom.js';
import { makeAvatar } from './avatar.js';
import { avatarBuilder, cfgOf } from './builder.js';
import { renderCamera } from './camera.js';
import { icon } from './icons.js';
import { renderMcp } from './mcp.js';
import { renderUserMemory, renderWorkflows } from './pages.js';
import { theme } from './theme.js';
import { keysDialog } from './welcome.js';

/** Układ listy rozmów: 'two' (tytuł + ostatnia wypowiedź) | 'one' (sam tytuł). */
export const layout = { get value() { return localStorage.getItem('qwe.convs') === 'one' ? 'one' : 'two'; }, set(v) { localStorage.setItem('qwe.convs', v); } };

const TABS = [
  { id: 'general', icon: 'settings', label: 'Ogólne', hint: 'imię awatar profil', lead: 'Jak simy się do Ciebie zwracają.', draw: general },
  { id: 'look', icon: 'paintbrush', label: 'Wygląd', hint: 'motyw ciemny jasny układ', lead: 'Zmiana działa od razu.', draw: look },
  { id: 'knowledge', icon: 'book-open', label: 'Wiedza', hint: 'pamięć fakty o mnie', lead: 'Co simy o Tobie wiedzą. Wspólna pamięć wszystkich simów, zbierana sama z rozmów.', draw: (_app, host) => renderUserMemory(host) },
  { id: 'workflows', icon: 'workflow', label: 'Workflowy', hint: 'scenariusze', group: true, lead: 'Scenariusze dla simów: dopinasz do rozmowy, a simy wiedzą, kto za co odpowiada i co wymaga Twojego potwierdzenia.', draw: renderWorkflows },
  { id: 'mcp', icon: 'plug', label: 'Serwery MCP', hint: 'narzędzia', ownHead: true, draw: renderMcp },
  { id: 'camera', icon: 'camera', label: 'Kamera', hint: 'telefon qr', lead: 'Telefon staje się okiem simów: sim patrzy narzędziem camera.look i dostaje aktualną klatkę. Nic nie jest nagrywane.', draw: (_app, host) => renderCamera(host) },
  { id: 'keys', icon: 'key', label: 'Klucze API', hint: 'anthropic elevenlabs', electron: true, lead: 'Klucze trzyma pęk kluczy macOS (zaszyfrowane), nie plik w repo. Po zapisie Simbot uruchomi się ponownie w tle.', draw: (app, host) => keysDialog(app, { host }) },
];
export const settingsTabs = () => TABS.filter(t => !t.electron || window.qwe?.secrets);

let win = null; // otwarte okno: { tab, show(id) }

/** Otwiera okno na zakładce (albo przełącza już otwarte). */
export function openSettings(app, id = 'general') {
  const tab = settingsTabs().some(t => t.id === id) ? id : 'general';
  if (win) { win.show(tab); return; }
  const before = app.config.me;
  modal(box => {
    box.setAttribute('aria-label', 'Ustawienia');
    box.innerHTML = `<nav class="set__nav">${settingsTabs().map(t => `${t.group ? '<i></i>' : ''}<button data-tab="${t.id}">${icon(t.icon, 17)}${t.label}</button>`).join('')}</nav><div class="set__pane"></div>`;
    const pane = box.querySelector('.set__pane');
    win = {
      tab,
      show(next) {
        const t = settingsTabs().find(x => x.id === next);
        this.tab = next;
        box.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === next; b.classList.toggle('on', on); on ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'); if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
        pane.innerHTML = `${t.ownHead ? '' : `<h2>${t.label}</h2><p class="set__lead">${t.lead}</p>`}<div class="set__body"></div>`; // ownHead: zakładka ma podstrony i sama rysuje nagłówek
        pane.scrollTop = 0;
        const host = pane.querySelector('.set__body');
        Promise.resolve(t.draw(app, host)).catch(e => { if (host.isConnected) host.innerHTML = `<div class="muted">${esc(e.message)}</div>`; });
      },
    };
    box.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => win.show(b.dataset.tab));
    win.show(tab);
  }, { cls: 'set', closeBtn: true, focus: false }).then(() => {
    win = null;
    if (app.config.me !== before) app.onMeChanged(); // imię albo awatar: wątek pokazuje je przy Twoich wiadomościach
  });
}
/** Serwer MCP zmienił stan: odśwież zakładkę, jeśli jest otwarta. */
export function refreshMcp(app) {
  const host = document.querySelector('.set__body');
  if (win?.tab === 'mcp' && host) renderMcp(app, host).catch(() => {}); // następna próba i tak za chwilę
}

// ───────── Ogólne ─────────
function general(app, host) {
  const me = app.config.me;
  host.innerHTML = `<div class="set__row"><label for="stName"><b>Imię</b><small>W rozmowie wołają Cię @${esc(me.slug)}</small></label><input class="input" id="stName" value="${esc(me.name)}" autocomplete="given-name" /></div>
    <div class="set__row"><div><b>Awatar</b><small>Widać go przy Twoim imieniu i w rozmowie</small></div><span data-av></span><button class="btn btn--sm" data-edit>Zmień</button></div>`;
  host.querySelector('[data-av]').append(makeAvatar({ ...cfgOf(me.look), id: '@me' }, 44));
  const save = async (name, cfg) => {
    const { color, ...avatar } = cfg;
    try { app.config.me = await api.put('/api/me', { name, look: { color, avatar } }); app.renderMe(); } catch (e) { toast(e.message); }
    if (host.isConnected) general(app, host);
  };
  const name = host.querySelector('#stName');
  name.onchange = () => { const n = name.value.trim(); if (!n) { name.value = me.name; toast('Imię nie może być puste'); return; } if (n !== me.name) save(n, cfgOf(me.look)); };
  name.onkeydown = e => { if (e.key === 'Enter') name.blur(); };
  host.querySelector('[data-edit]').onclick = async () => { const cfg = await avatarBuilder(cfgOf(app.config.me.look), { title: 'Twój awatar' }); if (cfg) save(app.config.me.name, cfg); };
}

// ───────── Wygląd ─────────
const lines = (...w) => w.map(([n, hi]) => `<u class="${hi ? 'hi' : ''}" style="width:${n}%"></u>`).join('');
const PAGE = lines([60, 1], [100], [80]);
function look(app, host) {
  const pic = (k, v, cur, label, inner) => `<button class="pic" data-k="${k}" data-v="${v}" aria-pressed="${cur === v}"><span class="pic__b">${inner}</span>${label}</button>`;
  host.innerHTML = `<h3>Motyw</h3><div class="pics">${pic('theme', 'light', theme.pref, 'Jasny', `<span class="pic--l">${PAGE}</span>`)}${pic('theme', 'dark', theme.pref, 'Ciemny', `<span class="pic--d">${PAGE}</span>`)}${pic('theme', 'auto', theme.pref, 'Jak w systemie', `<span class="pic--l">${PAGE}</span><span class="pic--d">${PAGE}</span>`)}</div>
    <h3>Lista rozmów</h3><div class="pics">${pic('layout', 'two', layout.value, 'Dwie linie', `<span>${lines([60, 1], [100], [50, 1], [85])}</span>`)}${pic('layout', 'one', layout.value, 'Jedna linia', `<span>${lines([60, 1], [75, 1], [50, 1], [65, 1])}</span>`)}</div>`;
  host.querySelectorAll('.pic').forEach(b => b.onclick = () => {
    if (b.dataset.k === 'theme') theme.set(b.dataset.v); else { layout.set(b.dataset.v); app.renderSessions(); }
    host.querySelectorAll(`[data-k="${b.dataset.k}"]`).forEach(x => x.setAttribute('aria-pressed', x === b));
  });
}

// ───────── menu przy imieniu ─────────
/** Skróty do najczęstszych rzeczy; reszta w oknie ustawień. `done()` zamyka menu. */
export function renderMeMenu(app, el, done) {
  const item = (tab, ic, label, hint = '') => `<button data-tab="${tab}">${icon(ic)}${label}${hint ? `<span class="sp"></span>${hint}` : ''}</button>`;
  el.innerHTML = `${item('general', 'settings', 'Ustawienia', keys('⌘', ','))}${item('knowledge', 'book-open', 'Wiedza')}${item('camera', 'camera', 'Kamera')}<hr/>
    <div class="menu__row">${icon('sun')}Motyw<span class="sp"></span><span class="seg seg--ic">${[['light', 'Jasny', 'sun'], ['dark', 'Ciemny', 'moon'], ['auto', 'Jak w systemie', 'monitor']].map(([v, l, ic]) => `<button data-theme-set="${v}" aria-pressed="${theme.pref === v}" aria-label="${l}" title="${l}">${icon(ic, 15)}</button>`).join('')}</span></div><hr/>
    <a href="${esc(app.config.agent.url)}/dashboard/" target="_blank" rel="noopener">${icon('activity')}Dashboard agenta<span class="sp"></span>${icon('external-link', 14)}</a>`;
  el.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { done(); openSettings(app, b.dataset.tab); });
  el.querySelectorAll('[data-theme-set]').forEach(b => b.onclick = () => { theme.set(b.dataset.themeSet); el.querySelectorAll('[data-theme-set]').forEach(x => x.setAttribute('aria-pressed', x === b)); });
  el.querySelector('a').onclick = done;
}
