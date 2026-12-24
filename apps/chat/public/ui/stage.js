// SCENA — rozmowa głosowa z kilkoma simami: kafelek na sima zamiast jednej kropki.
//   thinking → zawołany sim „myśli” (pierścień krąży), zanim padnie pierwsze słowo
//   speaking → pierścień w kolorze sima tętni od RMS odtwarzanego głosu
//   working  → plakietka z narzędziem („jedz · lewo 600 ms”, „patrzy”) na kafelku
// Pod kafelkami jedna linia napisu na żywo (kto + co właśnie mówi). Stan budowany z eventów rozmowy:
// bot.turn · say.* · tool.call / tool.result · agent.state.
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const AV = { idle: 'idle', thinking: 'thinking', speaking: 'speaking', working: 'working' };
const TOOL_PL = { 'camera.look': 'patrzy', 'memory.search': 'przypomina sobie', understand: 'myśli nad zadaniem', 'web.query': 'szuka', 'desktop.observe': 'patrzy na ekran', 'desktop.click': 'klika', 'desktop.type': 'pisze', 'desktop.press': 'pisze' };
const CAP_MAX = 220;

/** Wartość argumentu jako krótki tekst: liczby i słowa wprost, `*_ms` z jednostką, listy ruchów po przecinku. */
function argText(key, v) {
  if (v == null || v === '') return '';
  if (Array.isArray(v)) return v.map(x => (x && typeof x === 'object' ? argsText(x) : String(x))).filter(Boolean).join(', ');
  if (typeof v === 'object') return argsText(v);
  return /_ms$|^ms$/.test(key) ? `${v} ms` : String(v);
}
const argsText = a => Object.entries(a || {}).map(([k, v]) => argText(k, v)).filter(Boolean).join(' ');

/** Plakietka dla wywołania: „jedz · lewo 600 ms”, „patrzy”, „plan · 2”. */
export function toolLabel(block) {
  if (!block) return '';
  const list = block.kind === 'direct' ? block.calls || [] : block.steps || [];
  if (!list.length) return '';
  if (list.length > 1) return `plan · ${list.length}`;
  const c = list[0], name = String(c.name || '');
  if (TOOL_PL[name]) return TOOL_PL[name];
  const short = name.startsWith('mcp.') ? name.split('.').slice(2).join('.') || name : name;
  const args = argsText(c.args);
  const text = args ? `${short} · ${args}` : short;
  return text.length > 44 ? text.slice(0, 43) + '…' : text;
}

export function createStage(host, { avatar, color, getLevel }) {
  host.innerHTML = '<div class="stage__tiles"></div><div class="stage__cap" aria-live="off"></div>';
  const tilesEl = host.querySelector('.stage__tiles'), capEl = host.querySelector('.stage__cap');
  const tiles = new Map(); // bot → { el, av, badge, timer }
  let speaker = null, cap = { bot: null, text: '' }, raf = 0, running = false, smooth = 0;

  function setMembers(names) {
    if (names.join('|') === [...tiles.keys()].join('|')) return;
    for (const t of tiles.values()) clearTimeout(t.timer);
    tiles.clear(); tilesEl.innerHTML = '';
    tilesEl.dataset.n = String(Math.min(names.length, 6));
    for (const n of names) {
      const el = document.createElement('div');
      el.className = 'tile'; el.dataset.bot = n; el.dataset.state = 'idle';
      el.style.setProperty('--c', color(n) || 'var(--q-blue)');
      el.innerHTML = `<div class="tile__badge" hidden></div><div class="tile__av"><i class="tile__ring"></i></div><div class="tile__name">${esc(n)}</div>`;
      const av = avatar(n);
      if (av) el.querySelector('.tile__av').append(av);
      tilesEl.append(el);
      tiles.set(n, { el, av, badge: el.querySelector('.tile__badge'), timer: 0 });
    }
    if (speaker && !tiles.has(speaker)) speaker = null;
  }
  function set(bot, state) {
    const t = tiles.get(bot); if (!t) return;
    t.el.dataset.state = state;
    if (t.av) t.av.dataset.state = AV[state] || 'idle';
    if (state !== 'speaking') t.el.style.setProperty('--lv', '0');
  }
  /** Tura sima: on na pierwszym planie, reszta gaśnie. */
  function turn(bot) {
    for (const n of tiles.keys()) if (n !== bot) { set(n, 'idle'); badgeOff(n); }
    speaker = null;
    set(bot, 'thinking');
    host.dataset.active = bot;
  }
  function speak(bot) { speaker = bot; set(bot, 'speaking'); host.dataset.active = bot; cap = { bot, text: '' }; paintCap(); }
  function say(bot, delta) { if (cap.bot !== bot) cap = { bot, text: '' }; cap.text += delta; paintCap(); }
  function said(bot, text) { if (text) { cap = { bot, text }; paintCap(); } }
  function paintCap() {
    const flat = cap.text.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
    const text = flat.length > CAP_MAX ? flat.slice(0, CAP_MAX - 1) + '…' : flat; // tekst wyprzedza głos — pokazujemy początek kwestii
    capEl.innerHTML = cap.bot && text ? `<b style="color:${esc(color(cap.bot) || 'inherit')}">${esc(cap.bot)}</b>${esc(text)}` : '';
  }
  function tool(bot, label) {
    const t = tiles.get(bot); if (!t || !label) return;
    clearTimeout(t.timer);
    if (speaker === bot) speaker = null;
    set(bot, 'working'); host.dataset.active = bot;
    t.badge.textContent = label; t.badge.hidden = false; t.badge.className = 'tile__badge';
  }
  function toolEnd(bot, ok) {
    const t = tiles.get(bot); if (!t || t.badge.hidden) return;
    t.badge.classList.add(ok ? 'ok' : 'bad');
    if (t.el.dataset.state === 'working') set(bot, 'thinking');
    clearTimeout(t.timer);
    t.timer = setTimeout(() => badgeOff(bot), 1600); // zostaje chwilę — na filmie widać, co zrobił
  }
  function badgeOff(bot) { const t = tiles.get(bot); if (!t) return; clearTimeout(t.timer); t.badge.hidden = true; }
  /** Rozmowa wróciła do usera (słucham / gotowy): nikt nie jest na pierwszym planie. */
  function rest() { speaker = null; for (const n of tiles.keys()) set(n, 'idle'); delete host.dataset.active; }
  function clear() { rest(); for (const n of tiles.keys()) badgeOff(n); cap = { bot: null, text: '' }; paintCap(); }

  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const t = speaker && tiles.get(speaker); if (!t) return;
    const lv = Math.max(0, Math.min(1, getLevel()));
    smooth += (lv - smooth) * (lv > smooth ? 0.5 : 0.14);
    t.el.style.setProperty('--lv', smooth.toFixed(3));
  }
  return {
    setMembers, turn, speak, say, said, tool, toolEnd, rest, clear,
    start() { if (running) return; running = true; raf = requestAnimationFrame(frame); },
    stop() { running = false; cancelAnimationFrame(raf); },
  };
}
