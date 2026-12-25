// SEARCH — paleta ⌘K: rozmowy, simy, ustawienia i „zacznij rozmowę od tego tekstu”. Szuka w tym, co lista rozmów już ma
// (tytuł, ostatnia wypowiedź, simy), bez pytania serwera. ↑ ↓ Enter Esc.
import { esc, keys, modal, splitTitle, timeAgo } from './dom.js';
import { icon } from './icons.js';
import { settingsTabs } from './settings.js';

const RECENT = 5, FOUND = 8;
let input = null; // pole otwartej palety

/** `go`: { session(id), sim(name), settings(tab), start(text) }; `avatar(name, size)` → element albo null. */
export function openSearch(app, { avatar, go }) {
  if (input) { input.focus(); return; }
  if (document.querySelector('.modal')) return; // np. powitanie albo edytor — nie zasłaniamy
  modal((box, close) => {
    box.setAttribute('aria-label', 'Szukaj');
    box.innerHTML = `<div class="pal__in">${icon('search')}<input placeholder="Rozmowa, sim albo ustawienie…" aria-label="Szukaj" spellcheck="false" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="palList" />${keys('esc')}</div><div class="pal__list" id="palList" role="listbox"></div>`;
    const list = box.querySelector('.pal__list');
    input = box.querySelector('input');
    let items = [], cur = 0;

    const find = () => {
      const text = input.value.trim(), q = text.toLowerCase(), has = (...f) => f.some(x => (x || '').toLowerCase().includes(q));
      const out = [];
      app.sessions.filter(s => !q || has(s.title, s.snip, ...s.members)).slice(0, q ? FOUND : RECENT).forEach(s => {
        const who = s.members.find(m => m !== app.sima?.name);
        out.push({ group: 'Rozmowy', av: who, label: splitTitle(s.title).text || 'Nowa rozmowa', meta: timeAgo(s.updated_at), run: () => go.session(s.id) });
      });
      app.allBots().filter(b => (q ? has(b.name, b.description) : b === app.sima)).forEach(b => out.push({ group: 'Simy', av: b.name, label: b.name, meta: 'karta', run: () => go.sim(b.name) }));
      settingsTabs().filter(t => (q ? has(t.label, t.hint) : ['general', 'knowledge'].includes(t.id))).forEach(t => out.push({ group: 'Ustawienia', icon: t.icon, label: t.label, meta: '', run: () => go.settings(t.id) }));
      if (q) out.push({ group: 'Nowa rozmowa', icon: 'plus', label: `Zacznij: „${text}”`, meta: '', run: () => go.start(text) });
      return out;
    };
    const mark = i => {
      cur = Math.max(0, Math.min(i, items.length - 1));
      list.querySelectorAll('.pal__i').forEach((el, k) => { el.classList.toggle('on', k === cur); el.setAttribute('aria-selected', k === cur); });
      input.setAttribute('aria-activedescendant', `pal${cur}`);
    };
    const run = i => { const it = items[i]; if (!it) return; close(); it.run(); };
    const draw = () => {
      items = find();
      let g = '';
      list.innerHTML = items.map((it, i) => `${it.group !== g ? `<div class="pal__k">${(g = it.group)}</div>` : ''}<button class="pal__i" id="pal${i}" role="option" tabindex="-1"><span class="pal__a">${it.icon ? icon(it.icon, 17) : ''}</span><span class="pal__t">${esc(it.label)}</span><small>${it.meta}</small>${keys('↵')}</button>`).join('');
      list.querySelectorAll('.pal__i').forEach((el, i) => {
        const a = items[i].av && avatar(items[i].av, 22); if (a) el.querySelector('.pal__a').append(a);
        el.onclick = () => run(i);
        el.onmousemove = () => { if (i !== cur) mark(i); };
      });
      list.scrollTop = 0;
      mark(0);
    };
    input.oninput = draw;
    input.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark(cur + (e.key === 'ArrowDown' ? 1 : -1)); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }
      if (e.key === 'Enter') { e.preventDefault(); run(cur); }
    };
    draw();
  }, { cls: 'pal' }).then(() => { input = null; });
}
