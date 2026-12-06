# Ticket: odchudzenie promptu sima (przy przerabianiu zachowania browsera)

Stan: do zrobienia razem z przeróbką `<browser>` / połączeniem z `<web>` (niebawem).

## Problem
`apps/chat/prompts/system.md` puchnie: plan z milestone'ami, reguła „narzędzie czy z głowy”, a sekcja `computer.run` była już bardzo długa (tryby, format raportu, zaufanie do raportu). Każda tura płaci za cały prompt, a model gorzej trzyma reguły zakopane w długim tekście.

## Pomysł
- W prompcie zostają tylko **zasady decyzji** (kiedy które narzędzie, czego nie robić, jak czytać ocenę planu).
- Szczegóły raportów (`TRYB`, `STATUS`, `PLAN`, `PRZEBIEG`, `ZEBRANE PO DRODZE`…) → do `notes` narzędzi w `capability.yaml` albo do samego raportu (linia „jak to czytać” w wyniku).
- Po zmianie: przejść scenariusze z [testing-metrics](testing-metrics.md) (gdy będą).
