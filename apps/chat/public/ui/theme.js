// THEME — motyw: jasny / ciemny / jak w systemie. Wybór w `qwe.themePref`; w `qwe.theme` zawsze motyw wynikowy
// (light|dark), bo z niego czyta widget (widget.js, zdarzenie `storage`).
const mq = matchMedia('(prefers-color-scheme: dark)');

export const theme = {
  get pref() { return localStorage.getItem('qwe.themePref') || localStorage.getItem('qwe.theme') || 'auto'; },
  set(pref) { localStorage.setItem('qwe.themePref', pref); this.apply(); },
  apply() {
    const pref = this.pref, t = pref === 'auto' ? (mq.matches ? 'dark' : 'light') : pref;
    document.documentElement.dataset.theme = t;
    localStorage.setItem('qwe.themePref', pref);
    localStorage.setItem('qwe.theme', t);
    // Electron: vibrancy sidebaru idzie za motywem. 'system' oddaje sterowanie macOS — bez tego media query zostałoby przy
    // ostatnio wymuszonym motywie; po oddaniu przychodzi `change` i liczymy jeszcze raz.
    window.qwe && window.qwe.setTheme(pref === 'auto' ? 'system' : t);
  },
};
mq.addEventListener('change', () => { if (theme.pref === 'auto') theme.apply(); });
