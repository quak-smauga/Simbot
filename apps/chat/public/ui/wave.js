// FALA — pole wiadomości, gdy głos jest włączony: mówisz, więc nie piszesz. Zamiast zachęty do pisania linia kropek;
// od poziomu głosu (RMS mikrofonu albo odtwarzanego sima) kropki rosną w słupki.
//   listening → kropki stoją, przy Twoim głosie słupki w kolorze głównym
//   thinking / working → po kropkach biegnie światło, bez wychylenia
//   speaking → słupki w kolorze sima, który mówi
//   muted    → kropki przygaszone
export function createWave(canvas, { getState, getLevel, getColor }) {
  const ctx = canvas.getContext('2d');
  let raf = 0, lvl = 0, ph = 0;
  function frame() {
    raf = requestAnimationFrame(frame);
    const w = canvas.clientWidth, h = canvas.clientHeight, d = devicePixelRatio || 1, t = performance.now() / 1000;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(h * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(h * d); }
    ctx.setTransform(d, 0, 0, d, 0, 0); ctx.clearRect(0, 0, w, h);
    const st = getState();
    const target = st === 'listening' || st === 'speaking' ? Math.max(0, Math.min(1, getLevel(st))) : 0;
    lvl += (target - lvl) * (target > lvl ? 0.35 : 0.08); ph += 0.05 + lvl * 0.1;
    const css = getComputedStyle(canvas);
    ctx.fillStyle = (st === 'speaking' && getColor()) || (lvl > 0.04 || st === 'speaking' ? css.getPropertyValue('--q-violet') : css.getPropertyValue('--ink-3'));
    const gap = 7, n = Math.max(2, Math.floor((w - 4) / gap)), mid = h / 2;
    for (let i = 0; i < n; i++) {
      const env = Math.sin(Math.PI * i / (n - 1));
      const a = lvl * env * Math.sin(i * 0.42 - ph) * (0.6 + 0.4 * Math.sin(i * 0.17 + ph * 0.7));
      ctx.globalAlpha = st === 'muted' ? 0.3 : st === 'thinking' || st === 'working' ? 0.3 + 0.7 * Math.max(0, Math.sin(i * 0.22 - t * 5)) ** 3 : 0.55 + 0.45 * Math.min(1, lvl * 2);
      const hh = 2.8 + Math.abs(a) * 24;
      ctx.beginPath(); ctx.roundRect(2 + i * gap - 1.4, mid - hh / 2, 2.8, hh, 1.4); ctx.fill();
    }
  }
  return {
    start() { if (!raf) raf = requestAnimationFrame(frame); },
    stop() { cancelAnimationFrame(raf); raf = 0; lvl = 0; },
  };
}
