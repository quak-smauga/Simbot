// TERMINAL — miejsce pracy terminala w rozmowie: plakietka pod polem wiadomości + wybór.
// „Folder rozmowy” (brudnopis, polecenia bez pytania) albo własny folder usera (żółta plakietka, pyta o każde polecenie).
// Wybiera tylko user: PUT /api/sessions/:id/terminal. Sim nie ma narzędzia do zmiany miejsca.
import { icon } from './icons.js';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const RECENT = 'qwe.terminal.recent';
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT) || '[]').filter(x => typeof x === 'string').slice(0, 5); } catch { return []; } };
const remember = path => { try { localStorage.setItem(RECENT, JSON.stringify([path, ...recent().filter(p => p !== path)].slice(0, 5))); } catch { /* prywatne okno */ } };

export function initTerminal({ btn, host, session }) {
  let place = null;
  let preview = '';
  let pop = null;
  const api = (method, body) => fetch(`/api/sessions/${encodeURIComponent(session())}/terminal`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) }));

  function paint() {
    btn.hidden = !place;
    if (!place) return;
    btn.dataset.mode = place.mode;
    btn.title = place.mode === 'folder' ? `Terminal pracuje w Twoim folderze ${place.path} — ${place.confirm ? 'pyta o każde polecenie' : 'bez pytania'}` : `Terminal pracuje w plikach tej rozmowy${place.confirm ? ' — pyta o każde polecenie' : ''}`;
    btn.innerHTML = `${icon(place.mode === 'folder' ? 'folder' : 'app-window', 13)}<b>${esc(place.name)}</b>${place.mode === 'folder' ? `<span class="where__path">${esc(place.path)}</span>` : ''}${icon('chevron-down', 12)}`;
  }
  async function refresh() {
    close();
    if (!session()) { place = null; return paint(); }
    const sid = session();
    const r = await api('GET').catch(() => null);
    if (sid !== session()) return;
    place = r && r.ok && r.data.enabled ? r.data.place : null;
    preview = (r && r.ok && r.data.preview) || '';
    paint();
  }
  async function set(body, { keepOpen = false } = {}) {
    const r = await api('PUT', body).catch(() => null);
    if (!r || !r.ok) return (r && r.data.error) || 'nie udało się zapisać';
    place = r.data.place;
    if (place.mode === 'folder') remember(place.path);
    paint();
    keepOpen ? draw() : close();
    return null;
  }

  function draw() {
    if (!pop) return;
    const folder = place.mode === 'folder';
    const item = (attrs, ic, title, sub, on) => `<button class="wpop__i${on ? ' on' : ''}" ${attrs}><span class="wpop__ic">${icon(ic, 15)}</span><span><b>${title}</b>${sub}</span><span class="wpop__tick">${on ? icon('check', 14) : ''}</span></button>`;
    const others = recent().filter(p => !folder || p !== place.path).slice(0, 3);
    pop.innerHTML =
      item('data-root=""', 'app-window', 'Folder rozmowy', '<small>Brudnopis tej rozmowy — pliki widać w panelu plików. Polecenia idą bez pytania.</small>', !folder) +
      (folder ? item(`data-root="${esc(place.path)}"`, 'folder', esc(place.name), `<small class="wpop__path">${esc(place.path)}</small><small>Sim może zmieniać i kasować pliki w tym folderze.</small>`, true) : '') +
      others.map(p => item(`data-root="${esc(p)}"`, 'folder', esc(p.split('/').filter(Boolean).pop() || p), `<small class="wpop__path">${esc(p)}</small>`, false)).join('') +
      `<div class="wpop__sep"></div><form class="wpop__form"><span class="wpop__ic">${icon('folder-plus', 15)}</span><input class="wpop__in" name="root" placeholder="Inny folder: ~/code/projekt" autocomplete="off" spellcheck="false" aria-label="Ścieżka folderu" /><button class="btn btn--sm" type="submit">Użyj</button></form><div class="wpop__err" hidden></div>` +
      `<div class="wpop__sep"></div><div class="wpop__row"><span>Pytaj przed każdym poleceniem</span><span class="wseg"><button data-ask="1" class="${place.confirm ? 'on' : ''}">Tak</button><button data-ask="0" class="${place.confirm ? '' : 'on'}">Nie</button></span></div>` +
      `<div class="wpop__note">Polecenia działają w piaskownicy: reszta dysku i sieć są odcięte w obu trybach.</div>`;
  }
  function open() {
    if (pop || !place) return;
    pop = document.createElement('div');
    pop.className = 'wpop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Gdzie pracuje terminal');
    host.appendChild(pop);
    btn.setAttribute('aria-expanded', 'true');
    draw();
    pop.addEventListener('click', async e => {
      const it = e.target.closest('[data-root]');
      if (it) { const err = await set({ root: it.dataset.root || null }); if (err) fail(err); return; }
      const ask = e.target.closest('[data-ask]');
      if (ask) { e.preventDefault(); await set({ ask: ask.dataset.ask === '1' }, { keepOpen: true }); }
    });
    pop.addEventListener('submit', async e => {
      e.preventDefault();
      const v = pop.querySelector('.wpop__in').value.trim();
      if (!v) return;
      const err = await set({ root: v });
      if (err) fail(err);
    });
  }
  const fail = msg => { const el = pop && pop.querySelector('.wpop__err'); if (el) { el.hidden = false; el.textContent = msg; } };
  function close() { if (!pop) return; pop.remove(); pop = null; btn.setAttribute('aria-expanded', 'false'); }

  btn.onclick = () => (pop ? close() : open());
  document.addEventListener('mousedown', e => { if (pop && !pop.contains(e.target) && !btn.contains(e.target)) close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && pop) { close(); btn.focus(); } });
  // „nie pytaj więcej w tej rozmowie” przy zgodzie na polecenie (cards.js)
  document.addEventListener('qwe:terminal-noask', () => { if (session()) void set({ ask: false }); });
  return { refresh, get place() { return place; }, get preview() { return preview; } };
}
