# Ticket: drobne poprawki (spisane 2026-12-06)

- [ ] **`cards.js` → `steps.js`**: plik ma ponad 500 linii sklejanego HTML-a. Etapy milestone'ów i log `<browser>` (`computer.*`) przepiąć na `stepList` z `steps.js`, tak jak `<web>`; uprościć zdublowany nagłówek panelu.
- [ ] **Understand nie zgaduje tego, co ustali wykonawca**: w teście zgadł kanał z pamięci (Simlokatorzy), a właściwy był na stronie. Jedno zdanie w `apps/chat/prompts/understand.md`: „nie zgaduj tego, co wykonawca ustali sam ze źródła — zostaw to jako niepewne”.
- [ ] **Dane między planami**: po `replan` gotowe dane z poprzedniego planu idą dalej tylko jako tekst w celu. Docelowo `data-in` może wskazać dane z poprzedniego planu tej tury (np. `data-in="prev:yt-list"`).
