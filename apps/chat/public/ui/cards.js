// CARDS — zadania w chacie. W timeline: kompaktowy wiersz (.trow) + rozwijane szczegóły (mobile).
// Na desktopie szczegóły idą do panelu obok (work) — `onFocus(card)` dostaje tę samą pełną treść (.full).
// Model karty budowany z eventów agent servera: task.* · plan.* · step.* · tool.* · web.* · computer.*
import { icon } from './icons.js';
import { keepScroll, scrollBox, stepList } from './steps.js';
const esc = s => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** czas: 820ms · 2,4 s · 1:09 · 1:02:05 (powyżej minuty zegar, nie „69431,2 s”) */
const ms = n => { if (n == null) return ''; if (n < 1000) return `${n}ms`; if (n < 60000) return `${(n / 1000).toFixed(1).replace('.', ',')} s`; const s = Math.floor(n / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
/** czas zdarzenia: `at` z eventu (historia), inaczej teraz */
const ts = e => (e && e.at && Date.parse(e.at)) || Date.now();
/** licznik „ile już trwa” pod shimmerem: pusty przez pierwsze 3 s, potem 4 s · 1:05 */
const since = n => { const s = Math.floor(n / 1000); return s < 3 ? '' : s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const SHIM_MS = 1800;
/** Shimmer: tekst z przelatującym błyskiem + licznik. Ujemne opóźnienie = animacja ciągnie się dalej mimo przerysowania innerHTML. */
export const shimmer = (text, from) => `<span class="shim" style="animation-delay:-${Date.now() % SHIM_MS}ms">${esc(text)}</span><span class="tst__t" data-since="${from || Date.now()}">${since(Date.now() - (from || Date.now()))}</span>`;
setInterval(() => { const now = Date.now(); document.querySelectorAll('[data-since]').forEach(el => { el.textContent = since(now - Number(el.dataset.since)); }); }, 500);
const plural = n => (n === 1 ? 'krok' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'kroki' : 'kroków');
/** cel bez kryteriów <done_when> (te są w planie jako etapy) */
const goalText = v => String(v ?? '').replace(/<(done_when|req|data)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/\s+/g, ' ').trim();
const argOf = a => goalText(a && (a._ || a.query || a.task || a.goal));
const STATE_PL = { queued: 'w kolejce', running: 'pracuje', waiting_user: 'czeka na Ciebie', paused: 'pauza', succeeded: 'gotowe', partial: 'częściowo', failed: 'błąd', cancelled: 'anulowane', pending: 'budzę agenta' };
const STEP_PL = { pending: '·', running: '…', completed: '✓', partial: '⚠', failed: '✗', skipped: '–', waiting_user: '⏸' };
const REASON_PL = { LOGIN_REQUIRED: '🔐 Zaloguj się', CONFIRM_ACTION: '⚠️ Potwierdź', CAPTCHA: '🧩 Captcha', USER_CONTROL: '🖱 Masz kontrolę', OTHER: '✋ Potrzebna pomoc' };
const KIND_PL = { 'process.exec': 'terminal', 'process.observe': 'terminal · podgląd', 'process.terminate': 'terminal · stop', 'web.query': 'szukam', web: 'szukam w sieci', 'computer.run': 'przeglądarka', 'memory.search': 'przypominam sobie', understand: 'rozumiem zadanie', plan: 'plan' };
// computer.run to dwa różne środowiska: wbudowana przeglądarka (domyślnie) i cały komputer usera (target="desktop") — w UI nazywamy je osobno
const isDesktop = (args, t) => (t && t.mode ? t.mode === 'desktop' : String((args && args.target) || '').trim().toLowerCase() === 'desktop');
// narzędzia MCP: mcp.<serwer>.<narzędzie> → „serwer · narzędzie”; ogólne (mcp.call/read/prompt/tools) biorą serwer z atrybutu
const MCP_PL = { 'mcp.read': 'zasób', 'mcp.prompt': 'prompt', 'mcp.tools': 'lista narzędzi' };
const mcpKind = (name, args) => { const a = args || {}; if (name === 'mcp.call') return `${a.server || 'mcp'} · ${a.tool || '?'}`; if (MCP_PL[name]) return `${a.server || 'mcp'} · ${MCP_PL[name]}`; const m = /^mcp\.([^.]+)\.(.+)$/.exec(name); return m ? `${m[1]} · ${m[2]}` : name; };
// <browser> (run) to computer.run w przeglądarce na kontrakcie runu — te same eventy computer.*, więc w karcie to jedno narzędzie
const toolName = n => (n === 'browser' ? 'computer.run' : n);
const kindName = (name, args, t) => (name === 'computer.run' ? (isDesktop(args, t) ? 'komputer' : 'przeglądarka') : name.startsWith('mcp.') ? mcpKind(name, args || (t && t.args)) : KIND_PL[name] || name);
/** Narzędzia chat servera (bez agenta): karta minimalna — bez panelu obok, wynik w rozwinięciu pod wierszem. */
const LOCAL = new Set(['memory.search', 'understand']);
// understand: znaczenie zadania przed planem — status po polsku i kolor kropki na karcie
const UND_PL = { ready: 'jasne', needs_clarification: 'trzeba dopytać', ambiguous: 'niejednoznaczne' };
const isUnd = card => !!(card.calls[0] && card.calls[0].name === 'understand');
// plan z milestone'ami: etapy (stan świata do osiągnięcia), wymagania z werdyktem, sloty danych
const MS_IC = { pending: '·', active: '…', achieved: '✓', partial: '⚠', not_needed: '–', failed: '✗', blocked: '⛔' };
const MS_PL = { pending: 'czeka', active: 'w toku', achieved: 'osiągnięty', partial: 'częściowo', not_needed: 'niepotrzebny', failed: 'nie wyszło', blocked: 'zablokowany' };
const EVAL_PL = { done: 'gotowe — sim odpowiada z wyników', replan: 'do poprawki — sim dostał, czego brakuje', clarify: 'trzeba dopytać — coś jest zablokowane', cancelled: 'anulowane' };
const REQ_ICON = { met: '✓', unconfirmed: '?', unmet: '✗', blocked: '⛔' };
/** Etapy z plan.started / bloku: { id, title, after, runIf, units, reqs: [{ id, text, kind, unit?, status }] }. */
const toMilestones = (ms, units) => (ms || []).map(m => ({ id: m.id, title: m.title || m.id, after: m.after || [], runIf: m.runIf, units: m.units || [], status: 'pending', reason: null,
  reqs: [...(units || []).filter(u => u.milestone === m.id).flatMap(u => (u.reqs || []).map(r => ({ ...r, unit: u.id }))), ...(m.reqs || [])].map(r => ({ ...r, status: 'pending' })) }));

export const skeleton = ({ lines = 3, block = false } = {}) =>
  `<div class="sk-stack">${block ? '<span class="sk sk--block"></span>' : ''}${Array.from({ length: lines }, (_, i) => `<span class="sk sk--line ${['sk--w80', 'sk--w60', 'sk--w40'][i % 3]}"></span>`).join('')}</div>`;

/** Terminal z biegnącym poleceniem trzyma widok na końcu wyjścia (po każdym przerysowaniu). */
export const stickTerms = root => root && root.querySelectorAll('.term__body[data-live]').forEach(b => { b.scrollTop = b.scrollHeight; });

export function createCards({ container, onControl, onFocus, shotUrl, avatarFor, sessionId = () => '', previewUrl = () => '' }) {
  const cards = new Map();
  /** karty bez taskId (narzędzia chat servera: memory.search, files.*, camera.look) — nie siedzą w `cards`, a muszą dalej reagować na klik */
  const locals = [];
  let pending = null;
  let focused = null;

  // jedna delegacja na wszystkie przyciski (timeline + panel work, także sklonowana treść)
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-op]');
    if (b && b.dataset.task) {
      e.preventDefault();
      // zgoda na polecenie terminala z „nie pytaj więcej w tej rozmowie” → najpierw ustawienie rozmowy (terminal.js), potem wznowienie
      const noAsk = b.dataset.op === 'resume' && b.closest('.needs')?.querySelector('[data-noask]:checked');
      if (noAsk) document.dispatchEvent(new CustomEvent('qwe:terminal-noask'));
      onControl(b.dataset.op, b.dataset.task); return;
    }
    const stop = e.target.closest('[data-run-stop]');
    if (stop) { e.preventDefault(); stop.disabled = true; fetch(`/api/sessions/${encodeURIComponent(sessionId())}/runs/${stop.dataset.runStop}/stop`, { method: 'POST' }).then(() => pollRuns()); return; }
    const row = e.target.closest('.tsteps');
    if (row) {
      const card = [...cards.values(), ...locals].find(c => c.el === row.parentElement) || (pending && pending.el === row.parentElement ? pending : null);
      if (!card) return;
      card.el.classList.toggle('open');
      card.autoOpen = false; card.touched = true;
      if (!card.local && !isTerm(card)) focus(card, true);
    }
  });

  document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('tsteps')) { e.preventDefault(); e.target.click(); } });

  function newCard() {
    const el = document.createElement('div');
    el.className = 'task';
    container.appendChild(el);
    return { taskId: null, callId: null, bot: null, kind: 'direct', state: 'pending', calls: [], steps: [], tools: new Map(), order: [], waiting: null, parts: null, error: null, startedAt: Date.now(), ms: null, el };
  }
  function toolFor(card, key, name) {
    let t = card.tools.get(key);
    if (!t) { t = { key, name, at: Date.now(), status: 'running', log: [], shots: [], wsteps: [], final: null, results: null, progress: null, result: null, ok: null, goal: null, query: null, url: null, title: null }; card.tools.set(key, t); card.order.push(key); }
    return t;
  }
  const key = e => e.stepId || e.name;
  // terminal: narzędzie process.* trzyma przebiegi (t.runs) — polecenie, miejsce, wyjście na żywo, wynik
  const procTool = (card, e) => { const t = toolFor(card, key({ ...e, name: card.tools.has('process.observe') ? 'process.observe' : card.tools.has('process.terminate') ? 'process.terminate' : 'process.exec' }), 'process.exec'); t.runs = t.runs || []; return t; };
  const procRun = (t, id) => t.runs.find(r => r.id === id) || (t.runs.push({ id, out: '', next: 0, status: 'running', at: Date.now() }), t.runs.at(-1));
  const OUT_MAX = 200000;
  /** Karta samego terminala żyje w wątku, pod wiadomościami — nie w panelu obok. */
  const isTerm = card => !card.local && card.kind !== 'plan' && !card.mstones && (card.calls.length > 0 || card.tools.size > 0) && card.calls.every(c => c.name.startsWith('process.')) && [...card.tools.values()].every(t => t.runs || t.unavailable || t.name.startsWith('process.'));
  const fresh = e => Date.now() - ts(e) < 8000;
  /** Na żywo: polecenie rusza → karta się rozwija (strumień); kod 0 → zwija się sama; błąd zostaje otwarty. Ręczny klik wyłącza automat. */
  const termOpen = (card, e) => { if (fresh(e) && !card.touched && !card.el.classList.contains('open')) { card.el.classList.add('open'); card.autoOpen = true; } };
  const termSettle = card => {
    if (!card.autoOpen || !isTerm(card)) return;
    const runs = [...card.tools.values()].flatMap(t => t.runs || []);
    if (runs.length && runs.every(r => r.status === 'completed')) { card.el.classList.remove('open'); card.autoOpen = false; }
  };
  const webTool = (card, e) => { const nm = e.name === 'web' ? 'web' : 'web.query'; return toolFor(card, key({ ...e, name: nm }), nm); };
  function focus(card, user = false) {
    focused = card;
    onFocus && onFocus(card, user);
  }

  function handle(type, e) {
    let card = e.taskId ? cards.get(e.taskId) : null;
    if (type === 'tool.call' && e.block) {
      pending = newCard();
      pending.callId = e.callId; pending.kind = e.block.kind; pending.bot = e.bot || null;
      if (e.block.kind === 'direct') pending.calls = e.block.calls.map(c => ({ ...c, name: toolName(c.name) }));
      else pending.steps = (e.block.steps || e.block.units || []).map(s => ({ ...s, name: toolName(s.name), status: 'pending' }));
      if (e.block.kind === 'milestones') { pending.kind = 'plan'; pending.mstones = toMilestones(e.block.milestones, e.block.units); pending.data = {}; }
      pending.local = pending.calls.length > 0 && pending.calls.every(c => LOCAL.has(c.name));
      if (pending.local) { pending.state = 'running'; pending.el.classList.add('local'); locals.push(pending); render(pending); return true; }
      locals.push(pending);
      render(pending); focus(pending);
      return true;
    }
    if (type === 'tool.result' && e.callId && !e.name) {
      const c = [...cards.values(), ...locals].find(c => c.callId === e.callId) || (pending && pending.callId === e.callId ? pending : null);
      if (c && !['succeeded', 'partial', 'failed', 'cancelled'].includes(c.state)) {
        const done = () => { c.state = e.ok ? 'succeeded' : 'failed'; c.ms = e.ms; if (e.found) c.found = e.found; if (e.understanding) c.understanding = e.understanding; if (e.shots && e.shots.length) c.shotIds = e.shots; render(c); };
        // lokalne szukanie trwa milisekundy — postać „myśli” chwilę, żeby było widać, że coś się działo
        const left = c.local ? 800 - (Date.now() - c.startedAt) : 0;
        left > 0 ? setTimeout(done, left) : done();
      }
      // obrazy z wyniku (camera.look, MCP) także na karcie, którą zamknął już task agenta
      if (c && e.shots && e.shots.length && !c.shotIds) { c.shotIds = e.shots; render(c); }
      if (c && !c.taskId && pending === c) pending = null;
      return true;
    }
    if (!e.taskId) return false;
    if (type === 'task.enqueued') {
      card = pending && !pending.taskId ? pending : newCard();
      pending = null;
      card.taskId = e.taskId; card.kind = e.kind || card.kind; card.state = 'queued';
      cards.set(e.taskId, card);
      render(card); focus(card);
      return true;
    }
    if (!card) { card = newCard(); card.taskId = e.taskId; cards.set(e.taskId, card); }
    switch (type) {
      case 'task.started': card.state = 'running'; card.startedAt = e.at ? Date.parse(e.at) : Date.now(); break;
      case 'task.waiting': card.state = 'waiting_user'; card.waiting = { reason: e.reason, message: e.message, screenshotId: e.screenshotId, url: e.url, action: e.action, details: e.details, deny: e.deny === true, code: e.code, danger: e.danger === true, place: e.place, cwd: e.cwd }; if (!card.el.classList.contains('open')) { card.el.classList.add('open'); card.autoOpen = true; } if (!isTerm(card)) focus(card, 'ask'); break;
      case 'task.resumed': card.state = 'running'; card.waiting = null; if (card.autoOpen) { card.el.classList.remove('open'); card.autoOpen = false; } break;
      case 'task.paused': card.state = 'paused'; break;
      // partial = narzędzie oddało wynik, ale nie wszystko się udało (computer.run: niespełnione wymagania) — to nie „błąd”
      case 'task.succeeded': { const bad = (e.parts || []).filter(p => !p.ok); card.state = e.ok !== false ? 'succeeded' : bad.length && bad.every(p => p.status === 'partial') ? 'partial' : 'failed'; } card.parts = e.parts || []; card.waiting = null; card.ms = ts(e) - card.startedAt; termSettle(card); if (card.mstones && card.eval && card.eval !== 'done' && card.eval !== 'cancelled') card.state = 'partial'; break;
      case 'task.failed': card.state = 'failed'; card.error = e.error; card.waiting = null; termSettle(card); break;
      case 'task.cancelled': card.state = 'cancelled'; card.waiting = null; break;
      case 'plan.started': card.kind = 'plan'; card.steps = (e.steps || []).map(s => { const u = (e.units || []).find(x => x.id === s.id) || {}; return { ...s, name: toolName(s.name), status: 'pending', args: (card.steps.find(x => x.id === s.id) || {}).args, dataIn: u.dataIn, dataOut: u.dataOut, ...(e.kind === 'milestones' ? { after: (u.dataIn || []).map(d => `dane ${d}`) } : {}) }; });
        if (e.kind === 'milestones') { card.mstones = toMilestones(e.milestones, e.units); card.data = card.data || {}; card.eval = null; }
        break;
      case 'plan.completed': case 'plan.failed': if (e.kind === 'milestones') { card.eval = e.eval; card.unconfirmed = e.unconfirmed || []; } break;
      case 'plan.invalid': card.planError = e.error; break;
      case 'milestone.started': case 'milestone.achieved': case 'milestone.skipped': case 'milestone.failed': {
        const m = card.mstones && card.mstones.find(x => x.id === e.id); if (!m) break;
        m.status = type === 'milestone.started' ? 'active' : e.status || (type === 'milestone.achieved' ? 'achieved' : type === 'milestone.skipped' ? 'not_needed' : 'failed'); m.reason = e.reason || null; m.at = m.at || ts(e); if (type !== 'milestone.started') m.end = ts(e);
        break;
      }
      case 'req.verdict': { const m = card.mstones && card.mstones.find(x => x.id === e.milestone); const r = m && m.reqs.find(x => x.id === e.id); if (r) Object.assign(r, { status: e.status, evidence: e.evidence, why: e.why }); break; }
      case 'data.produced': if (card.data) card.data[e.id] = { by: e.by, empty: !!e.empty, preview: e.preview || '', items: e.items }; break;
      case 'step.started': { const s = card.steps.find(x => x.id === e.stepId) || (card.steps.push({ id: e.stepId, name: e.name, after: [] }), card.steps.at(-1)); s.status = 'running'; s.args = e.args || s.args; break; }
      // plan z milestone'ami: unity to kroki karty (pełne karty milestone'ów — F5)
      case 'unit.started': { const s = card.steps.find(x => x.id === e.stepId) || (card.steps.push({ id: e.stepId, name: e.name, after: [] }), card.steps.at(-1)); s.status = 'running'; s.args = e.args || s.args; break; }
      case 'unit.completed': case 'unit.failed': case 'unit.skipped': { const s = card.steps.find(x => x.id === e.stepId); if (s) { s.status = type === 'unit.completed' ? (e.status === 'partial' ? 'partial' : 'completed') : type.split('.')[1]; s.ms = e.ms; s.error = e.error || e.why; } break; }
      case 'step.completed': case 'step.failed': case 'step.skipped': { const s = card.steps.find(x => x.id === e.stepId); if (s) { s.status = type.split('.')[1]; s.ms = e.ms; s.error = e.error; } break; }
      case 'tool.call': { const t = toolFor(card, key({ ...e, name: toolName(e.name) }), toolName(e.name)); t.args = e.args; t.status = 'running'; t.at = ts(e); break; }
      case 'tool.result': { const t = toolFor(card, key({ ...e, name: toolName(e.name) }), toolName(e.name)); t.status = e.ok ? 'completed' : 'failed'; t.ok = e.ok; t.ms = e.ms; if (e.error) t.log.push({ err: e.error }); break; }
      // web.* z name "web" = subagent <web> (lista kroków w t.wsteps); bez name = pojedyncze web.query
      case 'web.started': { const t = webTool(card, e); t.query = e.query; if (t.name === 'web') { t.goal = e.query; t.at = ts(e); } else t.progress = 'szukam…'; break; }
      case 'web.progress': { const t = webTool(card, e); if (t.name === 'web') { const cur = t.wsteps.at(-1); if (cur && cur.status === 'running') cur.progress = e.message; } else t.progress = e.message; break; }
      case 'web.completed': {
        const t = webTool(card, e); t.results = e.results || [];
        if (t.name === 'web') {
          t.final = { status: e.status, result: e.result, reqs: e.reqs || [], data: e.data || {} };
          const cur = t.wsteps.at(-1);
          if (cur && cur.status === 'running') { cur.status = e.status === 'failed' ? 'failed' : e.status === 'partial' ? 'partial' : 'done'; cur.end = ts(e); }
          t.partial = e.status === 'partial'; t.result = e.result;
        } else t.progress = `${e.provider} · ${ms(e.ms)}`;
        break;
      }
      case 'web.step': {
        const t = webTool(card, e); const prev = t.wsteps.at(-1);
        if (prev && prev.status === 'running') { prev.status = 'done'; prev.end = ts(e); }
        t.wsteps.push({ n: e.step, action: e.action, query: e.query, url: e.url, think: e.think, status: 'running', at: ts(e) });
        break;
      }
      case 'web.search': case 'web.read': {
        const t = webTool(card, e); const st = t.wsteps.findLast(x => x.n === e.step) || t.wsteps.at(-1); if (!st) break;
        st.end = ts(e);
        if (type === 'web.search') { st.results = e.results || []; st.provider = e.provider; st.error = e.error; st.status = e.error ? 'failed' : e.skipped ? 'skipped' : 'done'; }
        else { st.ok = e.ok; st.chars = e.chars; st.text = e.text; st.title = e.title; st.status = e.ok ? 'done' : 'failed'; }
        break;
      }
      case 'computer.started': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.goal = e.goal; t.mode = e.mode; break; }
      case 'computer.observation': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.url = e.url; t.title = e.title; if (e.screenshotId) { t.shots.push({ id: e.screenshotId, url: e.url, title: e.title }); if (t.shots.length > 12) t.shots.shift(); } break; }
      case 'computer.action': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); const last = t.log.at(-1); if (last && last.step === e.step && last.label === e.label) { last.status = e.status; last.error = e.error; if (e.outcome) last.outcome = e.outcome; } else t.log.push({ step: e.step, label: e.label, status: e.status, error: e.error, think: e.think, at: ts(e) }); if (t.log.length > 40) t.log.shift(); break; }
      case 'computer.completed': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.result = e.result; t.partial = e.status === 'partial'; t.ok = !t.partial; break; }
      case 'computer.verify': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); const miss = (e.unmet || []).map(u => `${u.title}${u.why ? ` (${u.why})` : ''}`).join('; '); t.log.push({ label: e.repair ? `🔎 weryfikacja: jeszcze nie koniec — brakuje: ${miss}. Wykonawca dostaje ${e.steps || 'kilka'} kroków na poprawkę` : e.ok && !miss ? '🔎 weryfikacja: wszystkie wymagania potwierdzone' : `🔎 weryfikacja: ${e.ok ? 'niepotwierdzone' : 'nie wszystko zrobione'} — ${miss}`, status: 'completed', at: ts(e) }); break; }
      case 'computer.failed': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.result = e.error; t.ok = false; break; }
      case 'computer.cancelled': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.result = 'anulowane przez Ciebie — sim dostał raport z tego, co zdążył zrobić'; t.ok = false; break; }
      case 'computer.note': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.log.push({ label: `📝 ${e.text}`, status: 'completed', at: ts(e) }); if (t.log.length > 40) t.log.shift(); break; }
      case 'computer.plan': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.plan = { stages: e.stages || [], budget: e.budget, est: e.estimatedSteps }; t.log.push({ label: e.alreadyDone ? '🧭 cel już spełniony na ekranie — nic do klikania' : `🧭 ${e.replan ? 'nowy plan' : 'plan'}: ${(e.stages || []).length} etap(y) · ~${e.estimatedSteps} kroków (limit ${e.budget})${e.why ? ` — ${e.why}` : ''}`, status: 'completed', at: ts(e) }); break; }
      case 'computer.stage': {
        const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run');
        // done = zaliczony (auto: przez executor z warunku planu, by = dowód) · unconfirmed = zadanie skończone bez zaliczenia etapu · skipped = stare zapisy
        const status = ['done', 'unconfirmed', 'unmet'].includes(e.status) ? e.status : 'skipped';
        const st = t.plan?.stages.find(x => x.id === e.id); if (st) { st.status = status; st.by = e.by; st.why = e.why; }
        const nx = t.plan?.stages.find(x => x.id === e.next); if (nx && nx.status !== 'done') nx.status = 'doing';
        t.log.push({ label: status === 'done' ? `✓ etap ${e.id}: ${e.title}${e.auto ? ` — zaliczony automatycznie${e.by ? ` (${e.by})` : ''}` : e.by && e.by !== 'decydent' ? ` — ${e.by}` : ''}` : status === 'unconfirmed' ? `? etap ${e.id} niepotwierdzony: ${e.title}${e.why ? ` — ${e.why}` : ''}` : status === 'unmet' ? `✗ etap ${e.id} niezrobiony: ${e.title}${e.why ? ` — ${e.why}` : ''}` : `– etap ${e.id} pominięty: ${e.title}`, status: 'completed', at: ts(e) });
        break;
      }
      case 'computer.resumed': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.log.push({ label: '▶ wznowione — sprawdzam, co się zmieniło', status: 'completed', at: ts(e) }); break; }
      case 'computer.loop': { const t = toolFor(card, key({ ...e, name: 'computer.run' }), 'computer.run'); t.log.push({ label: `🔁 ${e.description}${e.strategyChange ? ' — zmieniam strategię' : ''}`, status: 'failed', error: 'pętla', at: ts(e) }); break; }
      case 'process.started': { const t = procTool(card, e); const r = procRun(t, e.id); Object.assign(r, { command: e.command, cwd: e.cwd, place: e.place, status: 'running', at: ts(e) }); termOpen(card, e); break; }
      case 'process.output': { const t = procTool(card, e); const r = procRun(t, e.id); if (e.offset >= r.next) { r.out += e.text; r.next = e.next || r.next; if (r.out.length > OUT_MAX) { r.out = r.out.slice(-OUT_MAX / 2); r.cut = true; } } break; }
      case 'process.exited': {
        const t = procTool(card, e); const r = procRun(t, e.id);
        Object.assign(r, { status: e.status, exitCode: e.exitCode, ms: e.ms, changed: e.changed || [], bytes: e.outputBytes });
        // z historii nie ma strumienia — wyjście bierzemy z wycinka w evencie końca
        if (!r.out || e.truncated || (e.output || '').length >= r.out.length) { r.out = e.output || ''; r.cut = e.truncated === true; }
        t.ok = e.status === 'completed'; t.result = e.status === 'completed' ? null : e.status === 'failed' ? `kod ${e.exitCode}` : PROC_PL[e.status] || e.status;
        break;
      }
      case 'process.denied': { termOpen(card, e); const t = procTool(card, e); t.runs.push({ id: `denied-${t.runs.length}`, command: e.command, cwd: e.cwd, place: e.place, status: 'denied', out: '', next: 0 }); t.ok = false; t.result = 'odrzucone'; break; }
      case 'process.unavailable': { termOpen(card, e); const t = procTool(card, e); t.unavailable = { code: e.code, message: e.message }; t.ok = false; t.result = 'terminal niedostępny'; break; }
      default:
        if (type.startsWith('plan.')) break;
        { const t = toolFor(card, key({ ...e, name: e.name || type.split('.')[0] + '.*' }), e.name || type); t.log.push({ label: `${type}` }); }
    }
    render(card);
    return true;
  }

  // ── widoki ──
  function mainTool(card) { return [...card.tools.values()].find(t => t.name === 'computer.run') || [...card.tools.values()][0] || null; }
  function kindOf(card) {
    if (card.mstones) return `plan · ${card.mstones.length} ${card.mstones.length === 1 ? 'etap' : card.mstones.length < 5 ? 'etapy' : 'etapów'}`;
    if (card.kind === 'plan') return `plan · ${card.steps.length}`;
    const tools = [...card.tools.values()];
    const names = card.calls.length ? card.calls.map(c => kindName(c.name, c.args, tools.find(t => t.name === c.name))) : tools.map(t => kindName(t.name, t.args, t));
    // jedno polecenie terminala: w wierszu od razu widać, co poszło
    const cmd = names.length === 1 && names[0] === 'terminal' ? argOf(card.calls[0] ? card.calls[0].args : tools[0] && tools[0].args) || (tools[0] && tools[0].runs && tools[0].runs[0] && tools[0].runs[0].command) : '';
    return (cmd ? `terminal · ${cmd.length > 70 ? cmd.slice(0, 68) + '…' : cmd}` : names.join(' + ')) || 'zadanie';
  }
  function labelOf(card) {
    if (card.local && isUnd(card)) {
      const u = card.understanding;
      return u ? `${UND_PL[u.status] || u.status} · ${u.intent}` : (card.calls[0].args && card.calls[0].args._) || 'co ma zaistnieć';
    }
    if (card.local) {
      const q = (card.calls[0] && card.calls[0].args && card.calls[0].args._) || 'ostatnie rozmowy';
      if (!card.found) return q;
      return card.found.length ? `${q} · ${card.found.length} ${card.found.length === 1 ? 'rozmowa' : card.found.length < 5 ? 'rozmowy' : 'rozmów'}` : `${q} · nic`;
    }
    const t = mainTool(card);
    if (card.state === 'waiting_user' && card.waiting) return `${REASON_PL[card.waiting.reason] || 'potrzebna pomoc'} — ${card.waiting.message}`;
    if (t && t.name === 'computer.run') {
      const last = t.log.at(-1);
      if (['running', 'paused'].includes(card.state) && last) return last.label;
      if (t.result) return t.result;
      if (t.title) return t.title;
    }
    if (t && t.name === 'web') { const cur = webItems(t, card).at(-1); return (t.final && t.final.result) || (cur && cur.label) || t.goal || ''; }
    if (t && t.name === 'web.query') return t.results ? `${t.results.length} wyn. · ${t.query}` : t.progress || t.query || '';
    const arg = goalText(card.calls[0] && card.calls[0].args && card.calls[0].args._);
    return arg || STATE_PL[card.state] || '';
  }

  /** Kroki karty jako linie: { label, bad, skipped, ms | at+end }. computer.run rozpisany na akcje z logu. */
  function linesOf(card) {
    const toolLines = (t, label) => {
      if (t && t.name === 'computer.run' && t.log.length) return t.log.map((a, i) => ({ label: a.err || a.label, bad: !!a.err || a.status === 'failed', at: a.at, end: t.log[i + 1] && t.log[i + 1].at, act: !!a.step }));
      if (t && t.name === 'web') return webItems(t, card).map(i => ({ label: i.label, at: i.at, end: i.end, bad: i.status === 'failed', act: !i.virtual }));
      if (t && t.name === 'web.query') return [{ label: t.results ? `${t.query} · ${t.results.length} wyn.` : `szukam: ${t.query || argOf(t.args)}`, ms: t.ms, at: t.at }];
      return [{ label, ms: t && t.ms, at: t && t.at, bad: !!t && t.ok === false }];
    };
    const L = [];
    if (card.mstones) {
      for (const m of card.mstones) {
        if (m.status === 'pending') continue;
        for (const id of m.units) {
          const s = card.steps.find(x => x.id === id); if (!s || s.status === 'pending') continue;
          const t = card.tools.get(s.id);
          const arg = argOf(s.args) || (t && (t.goal || t.query)) || '';
          if (s.status === 'running' && t && t.name === 'computer.run' && t.log.length) L.push(...toolLines(t));
          else if (s.status === 'running' && t && t.name === 'web') L.push(...toolLines(t).slice(-1));
          else L.push({ label: `${kindName(s.name, s.args, t)}${arg ? `: ${arg}` : ''}`, ms: s.ms, bad: s.status === 'failed', skipped: s.status === 'skipped' });
        }
        if (m.status !== 'active') L.push({ label: `etap ${MS_PL[m.status]}: ${m.title}`, bad: ['failed', 'blocked'].includes(m.status), skipped: m.status === 'not_needed', at: m.at, end: m.end, act: false });
      }
    } else if (card.kind === 'plan') {
      for (const s of card.steps) {
        if (s.status === 'pending') continue;
        const t = s.id ? card.tools.get(s.id) : null;
        const arg = argOf(s.args) || (t && (t.goal || t.query)) || '';
        if (s.status === 'running' && t && t.name === 'computer.run' && t.log.length) L.push(...toolLines(t));
        else L.push({ label: `${kindName(s.name, s.args, t)}${arg ? `: ${arg}` : ''}`, ms: s.ms, bad: s.status === 'failed', skipped: s.status === 'skipped' });
      }
    } else {
      const tools = [...card.tools.values()];
      if (tools.length) for (const t of tools) { const arg = argOf(t.args) || t.goal || ''; L.push(...toolLines(t, `${kindName(t.name, t.args, t)}${arg ? `: ${arg}` : ''}`)); }
      else for (const c of card.calls) { const arg = argOf(c.args); L.push({ label: `${kindName(c.name, c.args)}${arg ? `: ${arg}` : ''}` }); }
    }
    return L;
  }
  const MAX_DONE = 3;
  const row = (cls, ic, label, t = '', extra = '') => `<div class="tst ${cls}"><span class="tst__ic">${ic}</span><span class="tst__l">${esc(label)}</span>${t ? `<span class="tst__t">${t}</span>` : ''}${extra}</div>`;
  const nowRow = (card, label, from, extra) => { const fresh = label !== card.lastNow; card.lastNow = label; return `<div class="tst tst--now${fresh ? ' tst--in' : ''}"><span class="tst__ic"><i></i></span>${shimmer(label, from)}${extra}</div>`; };
  /** W wątku: skończone kroki (✓ + czas, ostatnie 3) i pod nimi bieżący jako shimmer. Po zakończeniu — jedna linia podsumowania. */
  function stepsHtml(card) {
    const chev = `<span class="tst__chev">${icon('chevron-right', 14)}</span>`;
    const t = mainTool(card);
    const shot = t && t.shots && t.shots.at(-1);
    const lastShot = shot ? shot.id : card.shotIds && card.shotIds.at(-1);
    const thumb = lastShot ? `<img class="tst__thumb" src="${shotUrl(lastShot)}" alt="" />` : '';
    const ended = ['succeeded', 'partial', 'failed', 'cancelled'].includes(card.state);
    if (card.local) {
      const what = isUnd(card) ? 'rozumiem zadanie' : 'przypominam sobie';
      if (!ended) return nowRow(card, `${what}: ${labelOf(card)}`, card.startedAt, chev);
      const st = card.understanding && card.understanding.status !== 'ready' ? ' tst--clarify' : '';
      return row(`tst--end tst--${card.state}${st}`, card.state !== 'succeeded' ? '✗' : st ? '?' : '✓', `${what} · ${labelOf(card)}`, '', chev);
    }
    const L = linesOf(card);
    if (ended) {
      // „N kroków” = akcje wykonawcy; notatki, etapy i plan to wpisy w przebiegu, nie kroki
      const n = L.filter(l => l.act !== false).length;
      // częściowo: ile wymagań (etapów planu) potwierdzonych — klik pokazuje, czego brakuje
      const reqs = (t && t.plan && t.plan.stages) || (t && t.final && t.final.reqs) || [];
      const allReqs = card.mstones ? card.mstones.flatMap(m => m.reqs) : reqs;
      const part = allReqs.length ? ` · ${allReqs.filter(q => q.status === 'done' || q.status === 'met').length}/${allReqs.length} wymagań` : '';
      if (card.mstones) {
        const ok = card.mstones.filter(m => m.status === 'achieved' || m.status === 'not_needed').length;
        const txt = card.state === 'cancelled' ? `${kindOf(card)} · anulowane` : `${kindOf(card)} · ${ok}/${card.mstones.length} osiągnięte${part}`;
        const bad = card.eval === 'replan' || card.eval === 'clarify' || card.state === 'failed';
        return row(`tst--end tst--${bad && card.state === 'succeeded' ? 'partial' : card.state}${card.eval === 'clarify' ? ' tst--clarify' : ''}`, card.state === 'cancelled' ? '–' : card.eval === 'done' ? '✓' : card.eval === 'clarify' ? '?' : bad ? '⚠' : '✓', card.planError ? `plan odrzucony · ${card.planError}` : txt, card.ms != null ? ms(card.ms) : '', thumb + chev);
      }
      const txt = card.state === 'succeeded' ? `${kindOf(card)}${n > 1 ? ` · ${n} ${plural(n)}` : ''}` : card.state === 'partial' ? `${kindOf(card)} · częściowo${part}` : card.state === 'failed' ? `${kindOf(card)} · ${card.error || (t && t.result) || 'błąd'}` : `${kindOf(card)} · anulowane`;
      return row(`tst--end tst--${card.state}`, card.state === 'succeeded' ? '✓' : card.state === 'partial' ? '⚠' : card.state === 'failed' ? '✗' : '–', txt, card.ms != null ? ms(card.ms) : '', thumb + chev);
    }
    const stopped = card.state === 'waiting_user' || card.state === 'paused';
    const cur = !stopped && L.length ? L.pop() : null;
    const seen = card.shown || 0; card.shown = L.length;
    // subagent z listą kroków w panelu: w wątku tylko bieżący krok (shimmer) — klik otwiera panel
    if (t && t.name === 'web' && card.kind !== 'plan') L.length = 0;
    let done = L.map((l, i) => row(`tst--done${l.bad ? ' tst--bad' : ''}${i >= seen ? ' tst--in' : ''}`, l.bad ? '✗' : l.skipped ? '–' : '✓', l.label, l.ms != null ? ms(l.ms) : l.at && l.end > l.at ? ms(l.end - l.at) : ''));
    if (done.length > MAX_DONE) done = [row('tst--more', '⋯', `${done.length - MAX_DONE} wcześniej`), ...done.slice(-MAX_DONE)];
    let tail;
    if (card.state === 'waiting_user') { card.lastNow = null; tail = row('tst--ask', '<i></i>', card.waiting ? `${REASON_PL[card.waiting.reason] || REASON_PL.OTHER} — ${card.waiting.message}` : STATE_PL.waiting_user, '', chev); }
    else if (card.state === 'paused') { card.lastNow = null; tail = row('tst--paused', '⏸', STATE_PL.paused, '', chev); }
    else tail = nowRow(card, cur ? cur.label : { pending: 'budzę agenta…', queued: 'w kolejce…' }[card.state] || 'zaczynam…', (cur && cur.at) || card.startedAt, thumb + chev);
    return done.join('') + tail;
  }

  function render(card) {
    card.el.dataset.s = card.state;
    card.el.classList.toggle('task--term', isTerm(card));
    keepScroll(card.el, `<div class="tsteps" role="button" tabindex="0" title="szczegóły">${stepsHtml(card)}</div><div class="tdet"><div><div class="full">${fullHtml(card)}</div></div></div>`);
    stickTerms(card.el);
    if (focused === card) onFocus && onFocus(card, false);
  }

  /** Rozwinięcie karty „przypominam sobie”: znalezione rozmowy (data, tytuł, simy, o czym). */
  function recallHtml(card) {
    if (!card.found) return skeleton({ lines: 2 });
    if (!card.found.length) return '<div class="recall__none">Nic pasującego we wcześniejszych rozmowach.</div>';
    return `<ul class="recall">${card.found.map(f => `<li><a href="#${esc(f.id)}" data-open-session="${esc(f.id)}"><span class="recall__t">${esc(f.title)}</span><span class="recall__d">${esc(f.day)}${f.members && f.members.length ? ' · ' + f.members.map(m => '@' + esc(m)).join(' ') : ''}</span></a>${f.about ? `<p>${esc(f.about)}</p>` : ''}</li>`).join('')}</ul>`;
  }

  /** Rozwinięcie karty understand: interpretacja, stan docelowy, kontekst i listy (tylko niepuste). */
  function undHtml(card) {
    const u = card.understanding;
    if (!u) return card.state === 'failed' ? '<div class="recall__none">Nie udało się ustalić znaczenia zadania — sim planuje z tego, co wie.</div>' : skeleton({ lines: 3 });
    const field = (k, v) => (v ? `<div class="und__f"><span class="und__k">${k}</span><p>${esc(v)}</p></div>` : '');
    const list = (k, xs, cls = '') => (xs && xs.length ? `<div class="und__f ${cls}"><span class="und__k">${k}</span><ul>${xs.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '');
    return `<div class="und" data-st="${esc(u.status)}">` +
      `<p class="und__i">${esc(u.interpretation)}</p>` +
      field('stan docelowy', u.desiredOutcome) + field('kontekst', u.context) +
      list('pytania do Ciebie', u.questions, 'und__q') + list('ograniczenia', u.constraints) + list('wykluczone', u.exclusions) +
      list('preferencje', u.preferences) + list('założenia', u.assumptions) + list('niepewne', u.uncertainties) +
      (u.sources && u.sources.length ? `<div class="und__src">źródła: ${u.sources.map(esc).join(' · ')}</div>` : '') + '</div>';
  }

  /** Plan z milestone'ami: etap = nagłówek (status, tytuł, kolejność, warunek), jego unity (`unit` = renderStep / renderFlowStep), sloty danych i checklista wymagań. */
  function milestonesHtml(card, unit) {
    let h = card.planError ? `<div class="result bad">plan odrzucony przed startem: ${esc(card.planError)}</div>` : '';
    for (const m of card.mstones) {
      const meta = [`#${m.id}`, m.after.length ? `po ${m.after.join(', ')}` : '', m.runIf ? `tylko gdy ${m.runIf}` : ''].filter(Boolean).join(' · ');
      h += `<section class="ms" data-s="${esc(m.status)}"><div class="ms__h"><span class="ms__ic">${MS_IC[m.status] || '·'}</span><b>${esc(m.title)}</b><small>${esc(meta)}</small><em>${MS_PL[m.status] || esc(m.status)}${m.at && m.end > m.at ? ` · ${ms(m.end - m.at)}` : ''}</em></div>`;
      if (m.reason && m.status !== 'achieved') h += `<div class="ms__why">${esc(m.reason)}</div>`;
      if (m.status !== 'not_needed') {
        h += '<div class="ms__units">';
        for (const id of m.units) {
          const s = card.steps.find(x => x.id === id); if (!s) continue;
          h += unit(s);
          const slots = (s.dataOut || []).map(d => { const v = card.data && card.data[d.id]; return `<div class="ms__slot" data-s="${v ? (v.empty ? 'empty' : 'ok') : 'wait'}"><span>${esc(d.id)}</span><p>${v ? (v.empty ? 'pusto — nic nie ma' : `${v.items != null ? `<b>${v.items} ${v.items === 1 ? 'pozycja' : v.items % 10 >= 2 && v.items % 10 <= 4 && (v.items % 100 < 12 || v.items % 100 > 14) ? 'pozycje' : 'pozycji'}</b> · ` : ''}${esc(v.preview)}`) : esc(d.desc || 'czeka na wynik')}</p></div>`; }).join('');
          if (slots) h += `<div class="ms__data">${slots}</div>`;
        }
        h += '</div>';
      }
      if (m.reqs.length && m.status !== 'not_needed') h += `<ul class="sl__reqs ms__reqs">${m.reqs.map(r => `<li data-s="${esc(r.status)}"><span>${REQ_ICON[r.status] || '·'}</span><div>${esc(r.text || r.id)} <small class="ms__rid">${esc(r.id)}${r.kind ? ` · ${esc(r.kind)}` : ''}</small>${r.evidence ? `<small>${esc(r.evidence)}</small>` : ''}${r.why && r.status !== 'met' ? `<small>${esc(r.why)}</small>` : ''}</div></li>`).join('')}</ul>`;
      h += '</section>';
    }
    if (card.eval) h += `<div class="ms__eval" data-e="${esc(card.eval)}"${card.unconfirmed && card.unconfirmed.length ? ' data-unc' : ''}>ocena planu: ${EVAL_PL[card.eval] || esc(card.eval)}${card.unconfirmed && card.unconfirmed.length ? ` · niepotwierdzone: ${card.unconfirmed.map(esc).join(', ')} — sim powie, czego nie sprawdzono` : ''}</div>`;
    return `<div class="mss">${h}</div>`;
  }

  /** Obrazy z wyniku narzędzia (camera.look, MCP) — w rozwinięciu karty i w panelu obok. */
  const shotsHtml = card => (card.shotIds && card.shotIds.length ? `<div class="cshots">${card.shotIds.map(id => `<a href="${shotUrl(id)}" target="_blank" rel="noopener"><img src="${shotUrl(id)}" alt="obraz z narzędzia" loading="lazy" /></a>`).join('')}</div>` : '');

  function fullHtml(card) {
    if (card.local) return isUnd(card) ? undHtml(card) : recallHtml(card);
    if (isTerm(card)) {
      // terminal w wątku: sam blok terminala (i zgoda), bez ramki kroku i bez Pauza/Anuluj — „Stop” jest na pasku
      let h = card.waiting ? needsHtml(card) : '';
      h += [...card.tools.values()].map(t => procHtml(t, card)).join('');
      if (card.error && card.state === 'failed') h += `<div class="result bad">${esc(card.error)}</div>`;
      return h;
    }
    let body = '';
    if (card.state === 'pending') body += skeleton({ lines: 2 });
    else if (card.mstones) body += milestonesHtml(card, s => renderStep(card, s));
    else if (card.kind === 'plan') body += card.steps.map(s => renderStep(card, s)).join('');
    else body += (card.calls.length ? card.calls : [...card.tools.values()].map(t => ({ name: t.name, args: t.args }))).map((c, i) => renderStep(card, { id: null, name: c.name, args: c.args, status: toolStatus(card, c.name), idx: i })).join('');
    if (card.waiting) {
      body += needsHtml(card);
    }
    body += shotsHtml(card);
    if (card.error && card.state === 'failed') body += `<div class="result bad">${esc(card.error)}</div>`;
    const live = ['queued', 'running', 'paused'].includes(card.state);
    if (live && card.taskId) body += `<div class="btns">${card.state === 'paused' ? `<button class="btn btn--primary" data-op="resume" data-task="${card.taskId}">Wznów</button>` : `<button class="btn" data-op="pause" data-task="${card.taskId}">Pauza</button>`}<button class="btn btn--danger" data-op="cancel" data-task="${card.taskId}">Anuluj</button></div>`;
    return body;
  }
  /** „Czeka na Ciebie”: powód, komunikat, dane z ekranu (przy potwierdzeniu), Tak / Anuluj. */
  function needsHtml(card) {
    const w = card.waiting;
    if (w.action === 'process.exec') return needsTermHtml(card);
    const rows = Array.isArray(w.details) && w.details.length ? `<dl class="needs__rows">${w.details.map(d => `<div><dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd></div>`).join('')}</dl>` : '';
    // code = treść do zatwierdzenia w całości (polecenie terminala); deny = odmowa wraca do sima, zadanie biegnie dalej
    const code = w.code ? `<pre class="needs__code">${esc(w.code)}</pre>` : '';
    const no = w.deny ? `<button class="btn" data-op="deny" data-task="${card.taskId}">Odrzuć</button>` : `<button class="btn btn--danger" data-op="cancel" data-task="${card.taskId}">Anuluj</button>`;
    return `<div class="needs"><div class="needs__title">${REASON_PL[w.reason] || REASON_PL.OTHER}</div><div class="needs__msg">${esc(w.message)}</div>${code}${rows}` +
      `<div class="btns"><button class="btn btn--primary" data-op="resume" data-task="${card.taskId}">${w.deny ? 'Zezwól' : w.reason === 'CONFIRM_ACTION' ? 'Tak, wykonaj' : 'Zrobione — wznów'}</button>${no}</div></div>`;
  }
  /** Zgoda na polecenie terminala: całe polecenie w terminalu, miejsce, ostrzeżenie przy kasowaniu, Zezwól / Odrzuć. */
  function needsTermHtml(card) {
    const w = card.waiting;
    const p = w.place || {};
    const where = p.mode === 'folder' ? `folderze <b>${esc(p.path)}${w.cwd ? '/' + esc(w.cwd) : ''}</b>` : 'folderze rozmowy';
    return `<div class="needs needs--term"><div class="needs__title">Uruchomić to polecenie?</div><div class="needs__msg">${card.bot ? `@${esc(card.bot)}` : 'Sim'} chce je wykonać w ${where}.${w.danger ? ' <b class="needs__danger">Usuwa albo nadpisuje pliki — tego nie da się cofnąć.</b>' : ''}</div>` +
      `<div class="term"><div class="term__body"><span class="ps">$ </span><span class="cmd">${esc(w.code)}</span></div></div>` +
      `<div class="btns"><button class="btn btn--primary" data-op="resume" data-task="${card.taskId}">Zezwól</button><button class="btn" data-op="deny" data-task="${card.taskId}">Odrzuć</button><label class="needs__noask"><input type="checkbox" data-noask> nie pytaj więcej w tej rozmowie</label></div></div>`;
  }
  const PROC_PL = { running: 'działa', completed: 'kod 0', failed: 'kod', timed_out: 'limit czasu', cancelled: 'przerwane', lost: 'przepadło', denied: 'odrzucone' };
  const PLACE_IC = { session: 'app-window', folder: 'folder' };
  /** Jeden przebieg jako terminal: pasek (miejsce, czas, stan, Stop), wyjście, stopka ze zmienionymi plikami. */
  function termHtml(r, card) {
    const p = r.place || { mode: 'session', name: 'Folder rozmowy' };
    const live = r.status === 'running';
    const bg = live && ['succeeded', 'partial', 'failed', 'cancelled'].includes(card.state);
    const cls = live ? 'run' : r.status === 'completed' ? 'ok' : r.status === 'denied' || r.status === 'cancelled' ? '' : 'bad';
    const st = live ? `<span class="spinner"></span> ${bg ? 'w tle' : 'działa'}` : r.status === 'completed' ? '✓ kod 0' : r.status === 'failed' ? `✗ kod ${esc(r.exitCode)}` : r.status === 'denied' || r.status === 'cancelled' ? PROC_PL[r.status] : `✗ ${PROC_PL[r.status] || esc(r.status)}`;
    const time = live ? `<span class="term__t" data-since="${r.at}"></span>` : r.ms != null ? `<span class="term__t">${ms(r.ms)}</span>` : '';
    const log = sessionId() && !String(r.id).startsWith('denied') ? `/api/sessions/${encodeURIComponent(sessionId())}/runs/${esc(r.id)}/log` : '';
    const body = r.status === 'denied' ? '<span class="d">Nie uruchomiono — odrzucone przez Ciebie.</span>' : (r.cut && log ? `<span class="cut">… wcześniejsze wyjście pominięte · <a href="${log}" target="_blank" rel="noopener">pokaż cały log</a> …</span>` : '') + esc(r.out) + (live ? '<span class="cur"></span>' : !r.out ? '<span class="d">(brak wyjścia)</span>' : '');
    // strony zmienione przez polecenie: link do podglądu po HTTP (serwer chatu wystawia miejsce pracy)
    const pv = previewUrl();
    const pages = pv && r.changed ? r.changed.filter(f => /\.html?$/i.test(f)).slice(0, 3) : [];
    const foot = [r.changed && r.changed.length ? `<span>zmienione:</span> ${r.changed.slice(0, 12).map(f => `<button class="tchip" data-term-file="${esc(f)}" title="Pokaż w panelu plików">${esc(f)}</button>`).join(' ')}${r.changed.length > 12 ? ` <span>+${r.changed.length - 12}</span>` : ''}` : '', pages.map(f => `<a class="tlink" href="${esc(pv + f.split('/').map(encodeURIComponent).join('/'))}" target="_blank" rel="noopener" title="Otwórz ${esc(f)} w przeglądarce">podgląd ${esc(f.split('/').pop())} ↗</a>`).join(' '), log && !live && r.out ? `<span class="term__sp"></span><a href="${log}" target="_blank" rel="noopener">cały log</a>` : ''].filter(Boolean).join('');
    return `<div class="term" data-run="${esc(r.id)}"><div class="term__bar"><span class="term__where" title="${esc(p.path || '')}">${icon(PLACE_IC[p.mode] || 'folder', 13)} ${esc(p.name || '')}${r.cwd ? ` <span class="d">/ ${esc(r.cwd)}</span>` : ''}</span><span class="term__sp"></span>${time}<span class="term__st ${cls}">${st}</span>${live ? `<button class="term__btn" data-run-stop="${esc(r.id)}">Stop</button>` : ''}</div>` +
      `<div class="term__body" data-keep="term:${esc(r.id)}"${live ? ' data-live' : ''}>${r.command ? `<span class="ps">$ </span><span class="cmd">${esc(r.command)}</span>\n` : ''}${body}</div>${foot ? `<div class="term__foot">${foot}</div>` : ''}</div>`;
  }
  function procHtml(t, card) {
    if (t.unavailable) return `<div class="tbanner"><i></i><span>${t.unavailable.code === 'docker_down' ? 'Docker nie działa — terminal jest wyłączony.' : t.unavailable.code === 'image_missing' ? 'Terminal wymaga jednorazowego przygotowania.' : 'Terminal jest niedostępny.'}<small>${t.unavailable.code === 'docker_down' ? 'Uruchom Docker Desktop albo OrbStack. Rozmowa działa dalej bez terminala.' : t.unavailable.code === 'image_missing' ? 'W terminalu systemu: qwe sandbox build (ok. 2 min).' : esc(t.unavailable.message || '')}</small></span></div>`;
    return (t.runs || []).map(r => termHtml(r, card)).join('');
  }
  /** Procesy w tle i po przeładowaniu strony: karta sama doczytuje log i stan (strumień eventów skończył się razem z zadaniem). */
  async function pollRuns() {
    const sid = sessionId(); if (!sid) return;
    for (const card of cards.values()) {
      if (!['succeeded', 'partial', 'failed', 'cancelled'].includes(card.state)) continue;
      for (const t of card.tools.values()) for (const r of t.runs || []) {
        if (r.status !== 'running' || r.polling) continue;
        r.polling = true;
        try {
          const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/runs/${r.id}/log?from=${r.next || 0}`);
          if (res.ok) {
            const text = await res.text();
            const status = res.headers.get('x-run-status') || 'running';
            if (text) { r.out = (r.out + text).slice(-OUT_MAX); r.next = Number(res.headers.get('x-next-offset')) || r.next; }
            if (status !== 'running') r.status = status;
            if (text || status !== 'running') { render(card); document.dispatchEvent(new CustomEvent('qwe:files-changed')); } // proces w tle mógł coś zapisać → panel plików
          } else if (res.status === 404) { r.status = 'lost'; render(card); }
        } catch { /* chat offline — następna próba */ }
        r.polling = false;
      }
    }
  }
  setInterval(pollRuns, 2000);
  function toolStatus(card, name) {
    const t = [...card.tools.values()].find(t => t.name === name);
    if (t) return t.status;
    return card.state === 'running' ? 'running' : card.state === 'succeeded' || card.state === 'partial' ? 'completed' : card.state === 'failed' || card.state === 'cancelled' ? 'failed' : 'pending';
  }
  function renderStep(card, s) {
    const t = s.id ? card.tools.get(s.id) : [...card.tools.values()].find(t => t.name === s.name);
    const status = s.status === 'partial' ? 'partial' : t && t.status !== 'running' ? t.status : s.status;
    const arg = goalText(s.args && (s.args._ || s.args.query || s.args.task)) || (t && (t.goal || t.query)) || '';
    const part = card.parts && card.parts.find(p => (s.id ? p.stepId === s.id : p.name === s.name));
    let inner = `<div class="step__name"><b>${esc(s.name)}</b>${s.id ? `<span>#${esc(s.id)}</span>` : ''}${s.after && s.after.length ? `<span>← ${s.after.map(esc).join(', ')}</span>` : ''}${s.ms ? `<span>${ms(s.ms)}</span>` : ''}</div>`;
    if (arg && !s.name.startsWith('process.')) inner += `<div class="step__arg">${esc(arg)}</div>`;
    if (t) inner += renderTool(t, status, card);
    else if (status === 'running' || status === 'pending') inner += skeleton({ lines: 2 });
    if (status === 'skipped' && s.error) inner += `<div class="step__line">${esc(s.error)}</div>`;
    if (part && part.text && (!t || (t.name !== 'computer.run' && t.name !== 'web' && !t.runs && !t.unavailable && !(t.name === 'web.query' && t.results)))) inner += `<div class="result${part.ok ? '' : ' bad'}">${esc(part.text.slice(0, 500))}${part.text.length > 500 ? '…' : ''}</div>`;
    return `<div class="step" data-s="${status}"><div class="step__icon">${STEP_PL[status] || '·'}</div><div>${inner}</div></div>`;
  }
  function renderTool(t, status, card) {
    let h = '';
    if (t.runs || t.unavailable) return procHtml(t, card);
    if (t.name === 'web') return webList(t, card, 't');
    if (t.name === 'web.query') {
      if (!t.results) h += status === 'running' ? `<div class="step__line"><span class="spinner"></span>${esc(t.progress || 'szukam…')}</div>${skeleton({ lines: 3 })}` : '';
      else h += `<ul class="results">${t.results.map(r => `<li><span class="ok">${r.read ? '✓' : ''}</span><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a><small>${esc(hostOf(r.url))}</small></li>`).join('') || '<li><small>brak wyników</small></li>'}</ul>`;
    } else if (t.name === 'computer.run') {
      const shot = t.shots.at(-1);
      h += shot ? `<div class="shot"><img src="${shotUrl(shot.id)}" alt="" loading="lazy" /><div class="shot__url">${esc(shot.title ? `${shot.title} — ` : '')}${esc(shot.url || '')}</div></div>` : status === 'running' ? skeleton({ lines: 1, block: true }) : '';
      if (t.log.length) h += `<div class="actions">${t.log.slice(-5).map(a => a.err ? `<div class="err">✗ ${esc(a.err)}</div>` : `<div class="${a.status === 'started' ? 'cur' : a.status === 'failed' ? 'err' : ''}">${a.step ? `${a.step}. ` : ''}${esc(a.label)}${a.status === 'failed' ? ` — ${esc(a.error || 'błąd')}` : a.status === 'started' ? ' …' : ''}${a.think ? ` <span class="think">· ${esc(a.think)}</span>` : ''}</div>`).join('')}</div>`;
      if (t.result) h += `<div class="result${t.ok ? '' : t.partial ? ' part' : ' bad'}">${esc(t.result)}</div>`;
    } else if (t.log.length) h += `<div class="actions">${t.log.slice(-5).map(a => `<div>${esc(a.label || a.err)}</div>`).join('')}</div>`;
    return h;
  }
  const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

  // ── subagent <web>: lista kroków (steps.js) ──
  const chars = n => (n >= 1000 ? `${(n / 1000).toFixed(1).replace('.', ',')} tys. zn.` : `${n} zn.`);
  const pathOf = u => { try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + (x.pathname === '/' ? '' : x.pathname)).slice(0, 60); } catch { return u || ''; } };
  const REQ_IC = { met: '✓', unconfirmed: '?', unmet: '✗', blocked: '⛔' };
  const think = s => (s.think ? `<div class="sl__think">${esc(s.think)}</div>` : '');
  /** Kroki subagenta jako pozycje listy. Między krokami (model decyduje) — pozycja „myślę” z shimmerem. */
  function webItems(t, card) {
    const live = !['succeeded', 'partial', 'failed', 'cancelled'].includes(card.state);
    const scope = `${card.taskId || card.callId}:${t.key}`;
    const items = t.wsteps.map((s, i) => {
      const it = { id: `${s.n}-${i}`, status: s.status === 'running' && !live ? 'skipped' : s.status, at: s.at, end: s.end };
      const took = s.end > s.at && s.status !== 'running' ? ms(s.end - s.at) : '';
      if (s.action === 'search') {
        it.label = `szukam: ${s.query || ''}`;
        it.meta = s.status === 'running' ? '' : s.status === 'skipped' ? 'powtórzone' : s.error ? 'błąd' : `${(s.results || []).length} wyn.${took ? ` · ${took}` : ''}`;
        const list = s.results && s.results.length ? `<ul class="sl__src">${s.results.map(r => `<li><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a><small>${esc(hostOf(r.url))}${r.read ? ' · z treścią' : ''}</small>${r.snippet ? `<p>${esc(r.snippet)}</p>` : ''}</li>`).join('')}</ul>` : s.error ? `<div class="sl__note bad">${esc(s.error)}</div>` : s.status === 'skipped' ? '<div class="sl__note">To zapytanie już było — pominięte.</div>' : s.status !== 'running' ? '<div class="sl__note">Brak wyników.</div>' : '';
        it.detail = think(s) + list;
      } else if (s.action === 'read') {
        it.label = `czytam: ${pathOf(s.url)}`;
        it.meta = s.status === 'running' ? '' : s.ok === false ? 'nie udało się' : `${chars(s.chars || 0)}${took ? ` · ${took}` : ''}`;
        it.detail = think(s) + (s.url ? `<a class="sl__link" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title && s.title !== s.url ? s.title : pathOf(s.url))}</a>` : '') + (s.text ? scrollBox(s.text, `${scope}:${it.id}`) + (s.chars > s.text.length ? `<div class="sl__note">podgląd: pierwsze ${chars(s.text.length)} z ${chars(s.chars)}</div>` : '') : s.ok === false ? '<div class="sl__note bad">Strony nie udało się pobrać.</div>' : '');
      } else {
        const f = t.final;
        const failed = s.action === 'fail' || (f && f.status === 'failed');
        it.label = !f ? 'składam wynik' : failed ? 'nie udało się' : f.status === 'partial' ? 'wynik · częściowy' : 'wynik';
        if (f) {
          const met = f.reqs.filter(r => r.status === 'met').length;
          it.meta = f.reqs.length ? `${met}/${f.reqs.length} wymagań` : '';
          it.open = true;
          it.detail = (f.result ? scrollBox(f.result, `${scope}:${it.id}:r`, failed ? 'bad' : '') : '') +
            (f.reqs.length ? `<ul class="sl__reqs">${f.reqs.map(r => `<li data-s="${esc(r.status)}"><span>${REQ_IC[r.status] || '·'}</span><div>${esc(r.text || r.id)}${r.evidence ? `<small>${esc(r.evidence)}</small>` : ''}${r.why && r.status !== 'met' ? `<small>${esc(r.why)}</small>` : ''}</div></li>`).join('')}</ul>` : '') +
            Object.entries(f.data).map(([k, v]) => `<div class="sl__slot"><span>${esc(k)}</span>${v ? scrollBox(v, `${scope}:${it.id}:d:${k}`) : '<div class="sl__note">pusto — nie ma</div>'}</div>`).join('');
        } else it.detail = think(s);
      }
      return it;
    });
    // model myśli nad następnym krokiem: nic nie „biegnie”, a zadanie trwa
    if (live && card.state !== 'waiting_user' && card.state !== 'paused' && !t.final && !items.some(i => i.status === 'running')) {
      const last = t.wsteps.at(-1);
      items.push({ id: `think-${items.length}`, virtual: true, status: 'running', label: items.length ? 'decyduję, co dalej' : 'analizuję zadanie', at: (last && last.end) || t.at });
    }
    return items;
  }
  const webList = (t, card, target) => stepList(webItems(t, card), { scope: `${card.taskId || card.callId}:${t.key}`, target, shimmer });

  // ── panel work (desktop): cały przebieg zadania, nie tylko ostatnie 5 akcji ──
  function panelHtml(card) {
    const t = mainTool(card);
    const live = ['queued', 'running', 'paused', 'pending'].includes(card.state);
    const elapsed = card.ms != null ? ms(card.ms) : live ? ms(Date.now() - card.startedAt) : '';
    const steps = card.mstones ? [] : card.kind === 'plan' ? card.steps : (card.calls.length ? card.calls : [...card.tools.values()].map(t => ({ name: t.name, args: t.args }))).map((c, i) => ({ id: null, name: c.name, args: c.args, status: toolStatus(card, c.name), idx: i }));
    let h = `<div class="flow"><div class="flow__head"><span class="flow__av"></span><div style="min-width:0;flex:1"><div class="flow__title">${esc(kindOf(card))}${card.bot ? ` <span style="color:var(--ink-3);font-weight:400">· @${esc(card.bot)}</span>` : ''}</div>
      <div class="flow__sub"><span class="chip" data-s="${card.state}"><i></i>${STATE_PL[card.state] || card.state}</span>${elapsed ? `<span>·</span><span class="mono">${elapsed}</span>` : ''}${card.mstones ? `<span>·</span><span>${card.steps.length} ${plural(card.steps.length)}</span>` : card.kind === 'plan' ? `<span>·</span><span>${card.steps.length} kroków</span>` : ''}</div></div></div>`;
    if (card.waiting) h += needsHtml(card);
    if (card.mstones) h += milestonesHtml(card, s => renderFlowStep(card, s));
    else h += `<div class="flow__steps">${steps.length ? steps.map(st => renderFlowStep(card, st)).join('') : card.state === 'pending' ? `<div class="flow__empty">budzę agenta…</div>` : ''}</div>`;
    h += shotsHtml(card);
    if (card.error && card.state === 'failed') h += `<div class="result bad">${esc(card.error)}</div>`;
    if (live && card.taskId) h += `<div class="btns">${card.state === 'paused' ? `<button class="btn btn--primary" data-op="resume" data-task="${card.taskId}">Wznów</button>` : `<button class="btn" data-op="pause" data-task="${card.taskId}">Pauza</button>`}<button class="btn btn--danger" data-op="cancel" data-task="${card.taskId}">Anuluj</button></div>`;
    return h + '</div>';
  }
  function renderFlowStep(card, s) {
    const t = s.id ? card.tools.get(s.id) : [...card.tools.values()].find(t => t.name === s.name);
    const status = s.status === 'partial' ? 'partial' : t && t.status !== 'running' ? t.status : s.status;
    const arg = goalText(s.args && (s.args._ || s.args.query || s.args.task)) || (t && (t.goal || t.query)) || '';
    const part = card.parts && card.parts.find(p => (s.id ? p.stepId === s.id : p.name === s.name));
    let inner = `<div class="fstep__name"><b>${esc(kindName(s.name, s.args, t))}</b><small>${esc(s.name)}${s.id ? ` #${esc(s.id)}` : ''}${s.after && s.after.length ? ` ← ${s.after.map(esc).join(', ')}` : ''}${s.ms ? ` · ${ms(s.ms)}` : ''}</small></div>`;
    if (arg && !s.name.startsWith('process.')) inner += `<div class="fstep__arg">${esc(arg)}</div>`;
    if (t) inner += renderToolFull(t, status, card);
    else if (status === 'running' || status === 'pending') inner += skeleton({ lines: 2 });
    if (status === 'skipped' && s.error) inner += `<div class="step__line">${esc(s.error)}</div>`;
    if (part && part.text && (!t || (t.name !== 'computer.run' && t.name !== 'web' && !t.runs && !t.unavailable && !(t.name === 'web.query' && t.results)))) inner += `<div class="result${part.ok ? '' : ' bad'}">${esc(part.text.slice(0, 1200))}${part.text.length > 1200 ? '…' : ''}</div>`;
    return `<div class="fstep" data-s="${status}"><div class="fstep__dot">${STEP_PL[status] || '·'}</div><div>${inner}</div></div>`;
  }
  function renderToolFull(t, status, card) {
    let h = '';
    if (t.runs || t.unavailable) return procHtml(t, card);
    if (t.name === 'web') return webList(t, card, 'p');
    if (t.name === 'web.query') {
      if (!t.results) h += status === 'running' ? `<div class="step__line"><span class="spinner"></span>${esc(t.progress || 'szukam…')}</div>${skeleton({ lines: 3 })}` : '';
      else h += `<ul class="results">${t.results.map(r => `<li><span class="ok">${r.read ? '✓' : ''}</span><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.title)}</a><small>${esc(hostOf(r.url))}</small></li>`).join('') || '<li><small>brak wyników</small></li>'}</ul>`;
    } else if (t.name === 'computer.run') {
      const shot = t.shots.at(-1);
      h += shot ? `<div class="shot" data-shot><img src="${shotUrl(shot.id)}" alt="" /><div class="shot__url">${esc(shot.title ? `${shot.title} — ` : '')}${esc(shot.url || '')}</div></div>` : status === 'running' ? skeleton({ lines: 1, block: true }) : '';
      if (t.plan?.stages.length) h += `<div class="flog">${t.plan.stages.map(st => `<div class="${st.status === 'doing' ? 'cur' : ''}"><span>${st.status === 'done' ? '✓' : st.status === 'unconfirmed' ? '?' : st.status === 'unmet' ? '✗' : st.status === 'skipped' ? '–' : st.status === 'doing' ? '→' : '·'}</span><span>${esc(st.title)}${st.status === 'done' && st.by ? `<div class="think">zaliczony: ${esc(st.by)}</div>` : st.status === 'unconfirmed' ? `<div class="think">niepotwierdzone${st.why ? `: ${esc(st.why)}` : ''}</div>` : st.status === 'unmet' ? `<div class="think">niezrobione${st.why ? `: ${esc(st.why)}` : ''}</div>` : st.doneWhen ? `<div class="think">zrobione, gdy: ${esc(st.doneWhen)}</div>` : ''}</span></div>`).join('')}</div>`;
      if (t.shots.length > 1) h += `<div class="shots">${t.shots.map((sh, i) => `<img src="${shotUrl(sh.id)}" alt="" class="${i === t.shots.length - 1 ? 'on' : ''}" data-url="${esc(sh.url || '')}" data-title="${esc(sh.title || '')}" loading="lazy" />`).join('')}</div>`;
      if (t.log.length) h += `<div class="flog">${t.log.map(a => a.err ? `<div class="err"><span>✗</span><span>${esc(a.err)}</span></div>` : `<div class="${a.status === 'started' ? 'cur' : a.status === 'failed' ? 'err' : ''}"><span>${a.step || ''}</span><span>${esc(a.label)}${a.status === 'failed' ? ` — ${esc(a.error || 'błąd')}` : a.status === 'started' ? ' …' : ''}${a.think ? `<div class="think">${esc(a.think)}</div>` : ''}${a.outcome && a.status !== 'failed' ? `<div class="think outcome">→ ${esc(a.outcome.length > 240 ? a.outcome.slice(0, 240) + '…' : a.outcome)}</div>` : ''}</span></div>`).join('')}</div>`;
      if (t.result) h += `<div class="result${t.ok ? '' : t.partial ? ' part' : ' bad'}">${esc(t.result)}</div>`;
    } else if (t.log.length) h += `<div class="flog">${t.log.map(a => `<div><span></span><span>${esc(a.label || a.err)}</span></div>`).join('')}</div>`;
    return h;
  }
  // miniatury w panelu: klik = podmiana dużego zrzutu
  document.addEventListener('click', e => {
    const img = e.target.closest('.shots img'); if (!img) return;
    const box = img.closest('.fstep')?.querySelector('[data-shot]'); if (!box) return;
    box.querySelector('img').src = img.src; box.querySelector('.shot__url').textContent = `${img.dataset.title ? img.dataset.title + ' — ' : ''}${img.dataset.url}`;
    img.parentElement.querySelectorAll('img').forEach(x => x.classList.toggle('on', x === img));
  });

  return {
    handle,
    fullHtml,
    panelHtml,
    kindOf,
    stickTerms,
    clear() { cards.clear(); locals.length = 0; pending = null; focused = null; },
    /** pokaż zadanie w panelu obok (handoff z widgetu) */
    focusTask(taskId) { const c = cards.get(taskId); if (!c) return false; focus(c, true); c.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); return true; },
    get focused() { return focused; },
    get activeTask() { return [...cards.values()].find(c => ['running', 'waiting_user', 'paused', 'queued'].includes(c.state)) || null; },
  };
}
