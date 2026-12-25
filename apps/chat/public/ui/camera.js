// CAMERA — zakładka „Kamera” w ustawieniach (settings.js): włącz / wyłącz, kod QR z adresem strony na telefon, podgląd tego, co widzą simy.
// Serwer: apps/chat/src/camera.ts (osobny port HTTPS z tokenem; reszta Simbota zostaje na tym komputerze).
import { api, esc } from './dom.js';

/** Odpytuje serwer, póki `box` jest w DOM. */
export function renderCamera(box) {
  let timer = null, shown = null;
  const draw = s => {
    const key = JSON.stringify([s.on, s.url, s.error]);
    if (key !== shown) {
      shown = key;
      box.innerHTML = `${s.error ? `<p class="cam__err">${esc(s.error)}</p>` : ''}
        ${s.on ? (s.url ? `<div class="cam">
            <div class="cam__qr">${s.qr || ''}</div>
            <div class="cam__side">
              <ol><li>Telefon w tym samym Wi-Fi co komputer.</li><li>Zeskanuj kod aparatem i otwórz stronę.</li><li>Przeglądarka ostrzeże o certyfikacie: wybierz „Pokaż szczegóły” → „odwiedź tę witrynę”.</li><li>Kliknij „Włącz kamerę” i zostaw ekran włączony.</li></ol>
              <input class="cam__url" readonly value="${esc(s.url)}" />
            </div>
          </div>
          <div class="cam__view"><img id="camImg" alt="" hidden /><span id="camState"></span></div>` : `<p class="cam__err">Komputer nie ma adresu w sieci lokalnej. Połącz go z Wi-Fi i włącz kamerę ponownie.</p>`) : ''}
        <button class="btn${s.on ? '' : ' btn--primary'}" id="camToggle">${s.on ? 'Wyłącz kamerę' : 'Włącz kamerę'}</button>`;
      box.querySelector('#camToggle').onclick = async e => { e.target.disabled = true; draw(await api.post('/api/camera', { on: !s.on }).catch(err => ({ ...s, error: err.message }))); };
      box.querySelector('.cam__url')?.addEventListener('focus', e => e.target.select());
    }
    const img = box.querySelector('#camImg'), st = box.querySelector('#camState');
    if (!st) return;
    st.textContent = s.live ? 'Telefon nadaje' : s.lastAt ? 'Telefon przestał nadawać (uśpiony ekran albo zamknięta strona)' : 'Czekam na telefon…';
    st.dataset.live = s.live ? '1' : '';
    if (s.live) { img.src = `/api/camera/frame?at=${s.lastAt}`; img.hidden = false; }
  };
  const poll = async () => { if (!box.isConnected) return clearInterval(timer); try { draw(await api.get('/api/camera')); } catch { /* serwer chwilowo milczy */ } };
  poll();
  timer = setInterval(poll, 1000);
}
