// MCP — zakładka „Serwery MCP” w ustawieniach (settings.js). Trzy widoki w tym samym oknie: lista (włącznik, przy błędzie powód
// i co zrobić), strona serwera (przyciski, dostęp simów, narzędzia z parametrami) i formularz (Adres / Polecenie).
// Łączy się agent; UI zapisuje i pokazuje stan. Dopóki zakładka jest otwarta, co 10 s pyta, czy serwery HTTP żyją (POST /api/mcp/check).
import { makeAvatar } from './avatar.js';
import { cfgOf } from './builder.js';
import { api, esc, toast } from './dom.js';
import { icon } from './icons.js';

const STATE_PL = { connected: 'Połączony', connecting: 'Łączę…', error: 'Błąd', disabled: 'Wyłączony', idle: 'Rozłączony', sleeping: 'Połączy się przy pierwszym użyciu' };
const CONFIRM_PL = { destructive: 'gdy narzędzie zmienia lub usuwa dane', always: 'zawsze', never: 'nigdy' };
const TYPE_PL = { string: 'tekst', number: 'liczba', integer: 'liczba całkowita', boolean: 'tak / nie', array: 'lista', object: 'obiekt' };
const LEAD = 'Dodatkowe narzędzia dla simów, np. kalendarz, notatki albo robot.';
const CHECK_MS = 10_000;
const plural = (n, one, few, many) => `${n} ${n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;
const toolsN = s => plural(s.tools.length, 'narzędzie', 'narzędzia', 'narzędzi');
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
const url = (name, tail = '') => `/api/mcp/${encodeURIComponent(name)}${tail}`;

/** "node kwak-mcp.mjs --flag 'dwa słowa'" → ["node", "kwak-mcp.mjs", "--flag", "dwa słowa"] */
function splitCommand(line) {
  const out = []; let cur = '', q = null, has = false;
  for (const ch of line.trim()) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) { out.push(cur); cur = ''; has = false; } }
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}
const joinCommand = c => [c.command, ...(c.args || [])].filter(Boolean).map(a => (/[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
const sourceOf = s => (s.transport === 'http' ? s.config.url : joinCommand(s.config));

/** Nazwa z adresu albo polecenia: mcp.linear.app → linear, npx -y @x/server-github → github. */
function guessName(kind, text) {
  let n = '';
  if (kind === 'url') {
    try { const h = new URL(text.trim()).hostname; n = /^(localhost|\[.*|[\d.]+)$/.test(h) ? 'lokalny' : h.replace(/^(mcp|api|www)\./, '').split('.')[0]; } catch { /* jeszcze nie adres */ }
  } else {
    const word = splitCommand(text).find(w => !w.startsWith('-') && !/^(node|npx|uvx|bunx|deno|run|python3?)$/.test(w)) || '';
    n = word.split('/').pop().replace(/\.(m?js|ts|py)$/, '').replace(/@.*$/, '').replace(/^(mcp-)?(server-)?|(-?mcp)?(-server)?$/g, '');
  }
  return n.toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[_-]+/, '').slice(0, 32);
}

// ───────── stan zakładki ─────────
let ui = { host: null };
const fresh = (app, host) => ({ app, host, servers: null, agent: '', page: 'list', name: '', tools: new Set(), ask: false, form: null, drawn: '', busy: false });
const waiting = new Set(); // zapisane albo łączone od nowa — czekają na wynik (dymek)
let version = 0; // rośnie z każdą zmianą i odczytem: spóźniona odpowiedź nie nadpisuje nowszej
const find = name => ui.servers?.find(s => s.name === name);

/** Rysuje zakładkę; na tym samym hoście tylko odświeża dane (widok, przewinięcie i formularz zostają). */
export async function renderMcp(app, host) {
  if (ui.host === host) return load();
  ui = fresh(app, host);
  host.onclick = e => { const b = e.target.closest('[data-act]'); if (b && host.contains(b)) ACT[b.dataset.act]?.(b); };
  host.oninput = onInput;
  host.onsubmit = e => { e.preventDefault(); void save(); };
  await load();
  void watch(host);
}

async function load() {
  const v = ++version, { host } = ui;
  const d = await api.get('/api/mcp');
  if (v === version && host.isConnected && ui.host === host) accept(d);
}

/** Pętla żyje tylko tak długo, jak otwarta zakładka: co 10 s sprawdza serwery HTTP, a gdy coś się łączy, co 2 s zagląda po wynik (zapas na zgubiony event). */
async function watch(host) {
  while (host.isConnected) {
    const joining = ui.servers?.some(s => s.state === 'connecting');
    try {
      if (joining) await load();
      else if (!document.hidden && ui.servers?.some(s => s.state === 'connected' && s.transport === 'http')) {
        const v = version, d = await api.post('/api/mcp/check');
        if (v === version && host.isConnected) accept(d);
      }
    } catch { /* następna próba za chwilę */ }
    await new Promise(r => setTimeout(r, joining ? 2000 : CHECK_MS));
  }
}

function accept(d) {
  ui.servers = d.servers; ui.agent = d.agent;
  for (const s of d.servers) {
    if (s.state === 'connecting' || !waiting.delete(s.name) || s.state === 'disabled') continue;
    toast(s.state === 'connected' ? `${s.name}: połączony, ${toolsN(s)}` : `${s.name}: ${s.error || STATE_PL[s.state] || s.state}`);
  }
  if (ui.page === 'server' && !find(ui.name)) go('list');
  else if (ui.page !== 'form') draw();
}
/** Odpowiedź na zapis dotyczy jednego serwera. */
function replace(s) {
  version++;
  const i = ui.servers.findIndex(x => x.name === s.name);
  if (i < 0) ui.servers.push(s); else ui.servers[i] = s;
}

// ───────── lista ─────────
const dot = s => `<i class="mcp-dot" data-state="${esc(s.state)}"></i>`;
const switchHtml = s => `<button class="mcp-sw" role="switch" aria-checked="${s.state !== 'disabled'}" data-act="toggle" data-n="${esc(s.name)}" aria-label="Włącz serwer ${esc(s.name)}"></button>`;
const fixHtml = s => (s.denied && s.transport === 'http' ? `<button class="btn btn--sm" data-act="token" data-n="${esc(s.name)}">Zmień token</button>` : `<button class="btn btn--sm" data-act="reconnect" data-n="${esc(s.name)}">Połącz ponownie</button>`);
function rowHtml(s) {
  const who = s.sims.length ? s.sims.map(n => '@' + n).join(', ') : 'żaden sim nie ma dostępu';
  const sub = s.state === 'error' ? cap(s.error || 'błąd połączenia') : ['connected', 'sleeping'].includes(s.state) && s.tools.length ? `${toolsN(s)} · ${who}` : STATE_PL[s.state] || s.state;
  return `<div class="mcp-row" data-state="${esc(s.state)}"><button class="mcp-row__m" data-act="open" data-n="${esc(s.name)}">${dot(s)}<span><b>${esc(s.name)}</b><small>${esc(sub)}</small></span></button>${s.state === 'error' ? fixHtml(s) : ''}${switchHtml(s)}<span class="mcp-chev">${icon('chevron-right', 16)}</span></div>`;
}
function listHtml() {
  const add = `<button class="btn btn--primary" data-act="new">${icon('plus', 16)}Dodaj serwer</button>`;
  if (!ui.servers.length) return `<div class="mcp-head"><h2>Serwery MCP</h2></div><p class="set__lead">${LEAD}</p><div class="mcp-empty"><b>Nie masz jeszcze żadnego serwera</b><p>Dodaj własny albo wypróbuj testową kaczkę, która umie kwakać i rzucać kostką.</p><div>${add}<button class="btn" data-act="duck">Dodaj testową kaczkę</button></div></div>`;
  return `<div class="mcp-head"><h2>Serwery MCP</h2>${add}</div><p class="set__lead">${LEAD}</p><div class="mcp-rows">${ui.servers.map(rowHtml).join('')}</div>${ui.servers.some(s => s.state === 'sleeping') ? '<p class="mcp-hint">Serwery z szarą kropką połączą się przy pierwszym użyciu.</p>' : ''}`;
}

// ───────── strona serwera ─────────
const simsHtml = (chosen, act) => `<div class="mcp-sims">${ui.app.allBots().map(b => `<button type="button" class="mcp-sim" data-act="${act}" data-k="${esc(b.name)}" aria-pressed="${chosen.includes(b.name)}"><span data-av="${esc(b.name)}"></span>@${esc(b.name)}</button>`).join('')}</div>`;
const asks = (s, t) => s.config.confirm === 'always' || ((s.config.confirm || 'destructive') === 'destructive' && t.destructive);
const typeOf = p => (p.enum ? p.enum.join(', ') : p.type.split('|').map(t => TYPE_PL[t] || t).join(' albo '));
function toolHtml(s, t) {
  const on = ui.tools.has(t.name), text = t.description || t.title;
  const rows = t.params.map(p => `<code>${esc(p.name)}</code><span>${esc([typeOf(p), p.description].filter(Boolean).join(', '))}${p.required ? '' : ' <i>(opcjonalne)</i>'}</span>`).join('');
  return `<div class="mcp-tool${on ? ' open' : ''}"><button data-act="tool" data-k="${esc(t.name)}" aria-expanded="${on}"><span><b>${esc(t.name)}</b>${asks(s, t) ? '<em>pyta o zgodę</em>' : ''}${text ? `<small>${esc(text)}</small>` : ''}</span><span class="mcp-chev">${icon('chevron-right', 16)}</span></button>${on ? `<div class="mcp-params">${rows || '<span class="all">Nie potrzebuje żadnych danych.</span>'}</div>` : ''}</div>`;
}
const plainRow = (name, text) => `<div class="mcp-tool"><div><b>${esc(name)}</b><small>${esc(text)}</small></div></div>`;
function serverHtml(s) {
  const tip = s.denied ? 'Token wygasł, jest zły albo go brakuje.' : s.transport === 'http' ? 'Sprawdź, czy serwer działa i czy adres jest dobry.' : 'Sprawdź polecenie i czy program jest zainstalowany.';
  const title = s.serverInfo && (s.serverInfo.title || s.serverInfo.name);
  return `<div class="mcp-head"><button class="ib" data-act="back" aria-label="Wróć do listy" title="Wróć">${icon('chevron-left', 20)}</button><h2>${esc(s.name)}</h2>${switchHtml(s)}</div>
    <div class="mcp-meta"><span>${dot(s)}${esc(STATE_PL[s.state] || s.state)}</span><code>${esc(sourceOf(s))}</code>${title && title !== s.name ? `<span>${esc(title)}${s.serverInfo.version ? ` ${esc(s.serverInfo.version)}` : ''}</span>` : ''}</div>
    ${s.state === 'error' ? `<div class="mcp-err"><p>${esc(cap(s.error || 'błąd połączenia'))}<small>${tip}</small></p>${fixHtml(s)}</div>` : ''}
    <div class="mcp-acts"><button class="btn" data-act="edit" data-n="${esc(s.name)}">${icon('pencil', 15)}Edytuj</button>${['disabled', 'error'].includes(s.state) ? '' : `<button class="btn" data-act="reconnect" data-n="${esc(s.name)}"${s.state === 'connecting' ? ' disabled' : ''}>Połącz ponownie</button>`}<span class="mcp-gap"></span>${ui.ask ? `<span>Usunąć serwer?</span><button class="btn" data-act="askNo">Anuluj</button><button class="btn btn--bad" data-act="remove" data-n="${esc(s.name)}">Usuń</button>` : '<button class="btn btn--danger" data-act="ask">Usuń</button>'}</div>
    <h3>Kto może używać</h3>${simsHtml(s.sims, 'access')}
    ${s.tools.length ? `<h3>Narzędzia <small>${s.tools.length}</small></h3>${s.tools.map(t => toolHtml(s, t)).join('')}` : ''}
    ${s.resources.length + s.prompts.length ? `<h3>Poza narzędziami</h3>${s.resources.map(r => plainRow(r.uri, ['zasób do odczytu', r.description].filter(Boolean).join(' · '))).join('')}${s.prompts.map(p => plainRow(p.name, ['gotowy prompt', p.description].filter(Boolean).join(' · '))).join('')}` : ''}
    ${s.instructions ? `<h3>Opis od serwera</h3><p class="mcp-note">${esc(s.instructions)}</p>` : ''}`;
}

// ───────── formularz ─────────
/** Adres i polecenie trzymają osobne wartości, więc przełączenie rodzaju niczego nie gubi. */
function formOf(server, from) {
  const c = server?.config || {};
  return { server, from, kind: server?.transport === 'stdio' ? 'cmd' : 'url', name: server?.name || '', named: !!server, src: { url: c.url || '', cmd: joinCommand(c) }, kv: { url: Object.entries(c.headers || {}), cmd: Object.entries(c.env || {}) }, confirm: c.confirm || 'destructive', sims: server ? [...server.sims] : ui.app.allBots().filter(b => b.name === 'sima').map(b => b.name), more: false };
}
const kvHtml = f => f.kv[f.kind].map(([k, v], i) => `<div class="mcp-kv"><input class="input mono" data-kv="${i}" data-p="0" value="${esc(k)}" placeholder="${f.kind === 'url' ? 'Authorization' : 'KLUCZ'}" aria-label="Nazwa" spellcheck="false" autocapitalize="off" /><input class="input mono" data-kv="${i}" data-p="1" value="${esc(v)}" placeholder="wartość" aria-label="Wartość" spellcheck="false" autocapitalize="off" autocomplete="off" /><button type="button" class="ib" data-act="kvDel" data-k="${i}" aria-label="Usuń wiersz">${icon('x', 15)}</button></div>`).join('') + `<button type="button" class="btn btn--sm" data-act="kvAdd">${icon('plus', 15)}Dodaj</button>`;
function formHtml() {
  const f = ui.form, http = f.kind === 'url';
  return `<div class="mcp-head"><button class="ib" data-act="cancel" aria-label="Wróć" title="Wróć">${icon('chevron-left', 20)}</button><h2>${f.server ? `Edycja: ${esc(f.server.name)}` : 'Nowy serwer'}</h2></div>
    <form class="mcp-form" novalidate>
      <div class="seg" role="group" aria-label="Rodzaj połączenia">${[['url', 'Adres'], ['cmd', 'Polecenie']].map(([k, l]) => `<button type="button" data-act="kind" data-k="${k}" aria-pressed="${f.kind === k}">${l}</button>`).join('')}</div>
      <div><label for="mcSrc">${http ? 'Adres serwera' : 'Polecenie'}</label><input class="input mono" id="mcSrc" value="${esc(f.src[f.kind])}" placeholder="${http ? 'http://localhost:3335/mcp' : 'npx -y @firma/mcp-server'}" spellcheck="false" autocapitalize="off" autocomplete="off" />${http ? '' : '<p class="mcp-hint">Simbot <b>uruchomi to na Twoim komputerze</b>. Dodawaj tylko polecenia, którym ufasz.</p>'}</div>
      <div><label for="mcName">Nazwa</label><input class="input" id="mcName" value="${esc(f.name)}" placeholder="np. kalendarz" spellcheck="false" autocapitalize="off" autocomplete="off"${f.server ? ' disabled' : ''} /></div>
      <div><span class="mcp-lbl">Kto może używać</span>${simsHtml(f.sims, 'formSim')}</div>
      <div><button type="button" class="mcp-more" data-act="more" aria-expanded="${f.more}"><span class="mcp-chev">${icon('chevron-right', 16)}</span>Więcej opcji</button></div>
      ${f.more ? `<div><span class="mcp-lbl">${http ? 'Nagłówki <small>np. token dostępu</small>' : 'Zmienne środowiskowe <small>np. klucz API</small>'}</span><div id="mcKv">${kvHtml(f)}</div></div>
      <div class="field"><label for="mcConfirm">Pytaj mnie o zgodę</label><select id="mcConfirm">${Object.entries(CONFIRM_PL).map(([v, l]) => `<option value="${v}"${f.confirm === v ? ' selected' : ''}>${l}</option>`).join('')}</select></div>` : ''}
      <div class="mcp-foot"><span id="mcErr" role="alert"></span><button type="button" class="btn" data-act="cancel">Anuluj</button><button class="btn btn--primary" id="mcSave">${f.server ? 'Zapisz' : 'Dodaj i połącz'}</button></div>
    </form>`;
}
const formError = t => { const el = ui.host.querySelector('#mcErr'); if (el) el.textContent = t; };
function onInput(e) {
  const f = ui.form, t = e.target;
  if (!f) return;
  if (t.id === 'mcConfirm') f.confirm = t.value;
  else if (t.id === 'mcName') { f.name = t.value; f.named = !!t.value; }
  else if (t.dataset.kv) f.kv[f.kind][+t.dataset.kv][+t.dataset.p] = t.value;
  else if (t.id === 'mcSrc') { f.src[f.kind] = t.value; if (!f.named) ui.host.querySelector('#mcName').value = f.name = guessName(f.kind, t.value); }
  formError('');
}
async function save() {
  const f = ui.form, old = f.server?.config || {}, src = f.src[f.kind].trim(), name = f.name.trim().toLowerCase();
  if (ui.busy) return;
  if (!src) return formError(f.kind === 'url' ? 'Podaj adres serwera' : 'Podaj polecenie');
  if (f.kind === 'url' && !/^https?:\/\/[^\s]+$/i.test(src)) return formError('Adres zaczyna się od http:// albo https://');
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) return formError('Nazwa: małe litery, cyfry, - i _');
  if (!f.server && find(name)) return formError('Masz już serwer o tej nazwie');
  const { command, args, env, url: _url, headers, ...rest } = old; // rest: enabled, cwd, timeoutMs — formularz ich nie pokazuje, więc zostają
  const pairs = Object.fromEntries(f.kv[f.kind].map(([k, v]) => [k.trim(), v.trim()]).filter(([k, v]) => k && v));
  const config = { ...rest, confirm: f.confirm };
  if (f.kind === 'url') Object.assign(config, { url: src, headers: pairs });
  else if (command && src === joinCommand(old)) Object.assign(config, { command, args, env: pairs });
  else { const [cmd, ...more] = splitCommand(src); Object.assign(config, { command: cmd, args: more, env: pairs }); }
  ui.busy = true; ui.host.querySelector('#mcSave').disabled = true;
  const err = await put(name, { config, sims: f.sims });
  ui.busy = false;
  if (ui.form !== f) return;
  if (err) { formError(err); const b = ui.host.querySelector('#mcSave'); if (b) b.disabled = false; return; }
  go(f.from, name);
}
/** Zapis serwera: odpowiedź przychodzi od razu, wynik łączenia później (mcp.status → refreshMcp). Zwraca treść błędu albo ''. */
async function put(name, body) {
  try {
    const { server } = await api.put(url(name), body);
    if (server.state === 'connecting') waiting.add(name);
    replace(server);
    if (body.sims) void ui.app.loadBots();
    return '';
  } catch (e) { return e.message; }
}

// ───────── rysowanie i akcje ─────────
const keyOf = el => el && ui.host.contains(el) ? el.id || [el.dataset.act, el.dataset.n, el.dataset.k, el.dataset.kv, el.dataset.p].join('|') : '';
function draw(focus) {
  const { host } = ui, s = ui.page === 'server' && find(ui.name);
  const html = ui.page === 'form' ? formHtml() : s ? serverHtml(s) : listHtml();
  if (html === ui.drawn && !focus) return; // odświeżenie bez zmian nie rusza strony
  const key = keyOf(document.activeElement);
  host.innerHTML = ui.drawn = html;
  host.querySelectorAll('[data-av]').forEach(el => { const b = ui.app.allBots().find(x => x.name === el.dataset.av); if (b) el.append(makeAvatar({ ...cfgOf(b.look), id: b.name }, 22)); });
  const el = focus ? host.querySelector(focus) : key && [...host.querySelectorAll('button,input,select')].find(x => keyOf(x) === key);
  if (el) el.focus({ preventScroll: true });
}
function go(page, name = '') {
  const from = ui.name;
  Object.assign(ui, { page, name, ask: false, form: page === 'form' ? ui.form : null });
  if (page !== 'form') ui.tools.clear();
  draw(page === 'form' ? '#mcSrc' : page === 'server' ? '[data-act="back"]' : from ? `[data-act="open"][data-n="${from}"]` : '[data-act="new"]');
  ui.host.closest('.set__pane')?.scrollTo(0, 0);
}
/** Po akcji na przycisku, który był na chwilę wyłączony: fokus wraca na niego (o ile user nie przeszedł gdzie indziej). */
function redraw(b) {
  ui.drawn = '';
  if (ui.page === 'form') return;
  const lost = [document.body, b].includes(document.activeElement);
  draw(); // draw(selektor) zabrałby fokus także wtedy, gdy przycisku już nie ma
  if (lost) [...ui.host.querySelectorAll(`[data-act="${b.dataset.act}"]`)].find(x => x.dataset.n === b.dataset.n && !x.disabled)?.focus({ preventScroll: true });
}
const flip = (list, x) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x]);
let accessQueue = Promise.resolve();
const ACT = {
  open: b => go('server', b.dataset.n),
  back: () => go('list'),
  new() { ui.form = formOf(null, 'list'); go('form'); },
  edit(b) { ui.form = formOf(find(b.dataset.n), 'server'); go('form', b.dataset.n); },
  token(b) {
    const f = ui.form = formOf(find(b.dataset.n), ui.page);
    f.more = true;
    if (!f.kv.url.length) f.kv.url.push(['Authorization', '']);
    go('form', b.dataset.n);
    const i = ui.host.querySelector('[data-kv="0"][data-p="1"]'); i.focus(); i.select();
  },
  cancel: () => go(ui.form.from, ui.form.server?.name),
  async toggle(b) {
    const s = find(b.dataset.n);
    b.disabled = true;
    const err = await put(s.name, { config: { ...s.config, enabled: s.state === 'disabled' } });
    if (err) toast(err);
    redraw(b);
  },
  async reconnect(b) {
    const name = b.dataset.n;
    b.disabled = true;
    try { const { server } = await api.post(url(name, '/reconnect')); waiting.add(name); replace(server); } catch (e) { toast(e.message); }
    redraw(b);
  },
  tool(b) { const k = b.dataset.k; ui.tools.has(k) ? ui.tools.delete(k) : ui.tools.add(k); draw(); },
  access(b) {
    const s = find(ui.name);
    s.sims = flip(s.sims, b.dataset.k); version++; draw();
    const sims = s.sims; // po kolei, żeby szybkie klikanie nie zapisało starszego wyboru na końcu
    accessQueue = accessQueue.then(async () => { await api.put(url(s.name), { sims }); await ui.app.loadBots(); }).catch(e => { toast(e.message); return load().catch(() => {}); });
  },
  ask() { ui.ask = true; draw('[data-act="askNo"]'); },
  askNo() { ui.ask = false; draw('[data-act="ask"]'); },
  async remove(b) {
    const name = b.dataset.n;
    b.disabled = true;
    try { await api.del(url(name)); } catch (e) { toast(e.message); b.disabled = false; return; }
    version++; waiting.delete(name);
    ui.servers = ui.servers.filter(s => s.name !== name);
    go('list'); toast(`Serwer ${name} usunięty`);
    void ui.app.loadBots();
  },
  async duck(b) { b.disabled = true; const err = await put('kwak', { config: { command: 'node', args: ['kwak-mcp.mjs'] }, sims: ['sima'] }); if (err) toast(err); ui.drawn = ''; draw(); },
  kind(b) { ui.form.kind = b.dataset.k; if (!ui.form.named) ui.form.name = guessName(ui.form.kind, ui.form.src[ui.form.kind]); draw('#mcSrc'); },
  formSim(b) { ui.form.sims = flip(ui.form.sims, b.dataset.k); b.setAttribute('aria-pressed', ui.form.sims.includes(b.dataset.k)); },
  more() { ui.form.more = !ui.form.more; draw('[data-act="more"]'); },
  kvAdd() { const kv = ui.form.kv[ui.form.kind]; kv.push(['', '']); draw(`[data-kv="${kv.length - 1}"][data-p="0"]`); },
  kvDel(b) { ui.form.kv[ui.form.kind].splice(+b.dataset.k, 1); draw('[data-act="kvAdd"]'); },
};
// Esc cofa o jeden krok, dopiero z listy zamyka ustawienia (faza przechwytywania: przed obsługą okna w dom.js)
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !ui.host?.isConnected || ui.page === 'list' || document.querySelectorAll('.modal').length !== 1) return;
  e.preventDefault(); e.stopPropagation();
  if (ui.ask) ACT.askNo(); else if (ui.page === 'form') ACT.cancel(); else ACT.back();
}, true);

/** Sekcja na stronie sima: przełączniki dostępu do serwerów. */
export async function renderSimMcp(el, bot, patch) {
  let servers = [];
  try { servers = (await api.get('/api/mcp')).servers; } catch { /* brak dostępu / stary serwer */ }
  if (!el.isConnected) return;
  el.innerHTML = servers.length
    ? `<div class="caps">${servers.map(s => { const on = bot.mcp.includes(s.name); return `<div class="cap ${on ? 'on' : 'off'}" data-mcp="${esc(s.name)}"><div class="cap__sw"></div><div><b>${esc(s.name)}</b><small>${esc((s.serverInfo && (s.serverInfo.title || s.serverInfo.name)) || (s.transport === 'http' ? s.config.url : joinCommand(s.config)))}${s.state === 'disabled' ? ' · wyłączony' : ''}</small>${s.tools.length ? `<div class="tools">${s.tools.slice(0, 8).map(t => esc(t.name)).join(' · ')}${s.tools.length > 8 ? ' …' : ''}</div>` : ''}</div></div>`; }).join('')}</div>`
    : '<div class="muted">Brak serwerów. Dodasz je w Ustawieniach (⌘,) → Serwery MCP.</div>';
  el.querySelectorAll('[data-mcp]').forEach(x => x.onclick = () => { const set = new Set(bot.mcp); set.has(x.dataset.mcp) ? set.delete(x.dataset.mcp) : set.add(x.dataset.mcp); patch({ mcp: [...set] }); });
}
