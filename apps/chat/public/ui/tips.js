// DYMKI — własne zamiast `title`. Pokazują się dopiero, gdy kursor RUSZY się nad elementem i postoi 0,5 s;
// samo pojawienie się okna pod kursorem (powrót z widgetu) niczego nie wywołuje. Treść: `data-tip`, skrót: `data-tip-key`.
export function initTips() {
  let el = null, timer = 0, box = null;
  const hide = () => { clearTimeout(timer); el = null; box?.remove(); box = null; };
  document.addEventListener('pointermove', e => {
    const hit = e.target.closest?.('[data-tip]') || null;
    if (hit === el) return;
    hide(); el = hit;
    if (!hit) return;
    timer = setTimeout(() => {
      if (!hit.isConnected || !hit.dataset.tip) return;
      box = document.createElement('div'); box.className = 'tip'; box.setAttribute('role', 'tooltip');
      box.append(hit.dataset.tip);
      if (hit.dataset.tipKey) { const k = document.createElement('kbd'); k.textContent = hit.dataset.tipKey; box.append(k); }
      document.body.append(box);
      const r = hit.getBoundingClientRect(), b = box.getBoundingClientRect();
      box.style.left = Math.max(8, Math.min(innerWidth - b.width - 8, r.left + r.width / 2 - b.width / 2)) + 'px';
      box.style.top = (r.top - b.height - 8 < 8 ? r.bottom + 8 : r.top - b.height - 8) + 'px';
    }, 500);
  });
  for (const t of ['pointerdown', 'keydown', 'scroll']) document.addEventListener(t, hide, true);
  addEventListener('blur', hide);
}
