# Ticket: `<web>` bez wymogu dosłownych cytatów

Stan: decyzja podjęta 2026-12-06 — **usuwamy cytaty** (jak w `computer.run`). Do wdrożenia.

## Problem
`<web>` wymaga dowodu każdego wymagania dosłownym cytatem ze strony (kod sprawdza, że cytat jest w przeczytanym tekście). W `computer.run` cytaty usunęliśmy, bo blokowały wykonawcę (miał cenę na zrzucie, a krążył, szukając zdania do zacytowania). Dwie różne zasady dowodu utrudnią połączenie `<web>` i `<browser>` w jeden run z poziomem.

## Do zrobienia
- `plugins/web/src/agent.ts`: werdykt wymagania z odczytaną wartością i źródłem (`value` + `source`), bez `quote` jako warunku `met`; zostaje sprawdzenie, że źródło było naprawdę przeczytane.
- Prompt decydenta `<web>`, `capability.yaml` (opis raportu: „✓ potwierdzone cytatem” → „✓ odczytane ze źródła”), UI (`cards.js`, `webItems`: dowód).
- Testy `plugins/web` (dziś sprawdzają odrzucenie zmyślonego cytatu → zamienić na odrzucenie nieprzeczytanego źródła).
- Docs: `capabilities/web.md`, changelog.
