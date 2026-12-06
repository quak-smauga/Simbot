# Ticket: testy na żywym modelu i metryki

Stan: odłożone (2026-12-06). Wracamy, gdy będzie flow z tworzeniem czegoś, co da się prosto zweryfikować (dziś brakuje do tego toolingu).

## Problem
Prompty i pętlę zmieniamy na wyczucie, a sprawdzamy dopiero ręcznymi testami Kacpra (robust, czasem pojedynczy test). Na prawdziwym modelu nie widzieliśmy jeszcze: `<browser>` jako runu, understanding w `<web>`, czekania na ładowanie, planu z milestone'ami.

## Pomysł
- Zestaw scenariuszy (prompt + oczekiwane zachowanie) puszczany na prawdziwym modelu; skrypt sprawdza tylko, **jakie narzędzia sim zawołał** (bez oceniania treści). Kilka groszy za przebieg.
- Pierwsze scenariusze:
  - plik z kartami tarota, „rozpisz symbolikę” → zero weba,
  - „co oznacza Saturn w 10. domu” → zero weba,
  - „ile kosztuje bilet ZTM Poznań” → web,
  - „kto wygrał wczorajszy mecz” → web,
  - slider na quak.com.pl vs kanał YT → `<understand />` → plan z milestone'ami (`<web>` / `<browser>`, `run-if` na danych).
- Metryki z przebiegu: liczba narzędzi, czas, tokeny, eval planu (`done / replan / clarify`), ile wymagań `✓ ? ✗`.
- Potem: flow, którego wynik da się sprawdzić kodem (plik w workspace, strona testowa) → asercja na wyniku, nie tylko na narzędziach.

## Gdzie
Nowy skrypt (np. `apps/chat/src/evals.ts` albo `pnpm eval`), scenariusze w pliku danych. Raport jako tabela w terminalu.
