---
title: process.exec (terminal)
description: Polecenia powłoki na komputerze usera — każde za jego zgodą w UI. Status, kod wyjścia, stdout i stderr wracają do sima.
sidebar:
  order: 5
status: implemented
sources:
  - plugins/process/src/index.ts
  - plugins/process/src/manager.ts
  - plugins/process/capability.yaml
  - apps/agent/src/runtime.ts
  - apps/chat/public/ui/cards.js
---

Capability `process` (`plugins/process`) daje simowi trzy proste narzędzia. Nie ma własnej pętli ani plannera: sim woła polecenie, dostaje wynik i sam decyduje, co dalej.

```xml
<nativeapi>
  <process.exec cwd="~/Projekty/strona" wait="120">npm test 2>&1 | tail -40</process.exec>
</nativeapi>
```

| Narzędzie | Atrybuty | Co robi |
|---|---|---|
| `process.exec` | `cwd`, `wait` (s, domyślnie 30, najwyżej 600; alias `timeout`) | uruchamia polecenie w powłoce (`/bin/bash -c`, a gdy go nie ma — `/bin/sh -c`) i czeka na koniec najwyżej `wait` sekund |
| `process.observe` | `id`, `wait` (s, domyślnie 0) | nowy output i stan procesu w tle; `wait` = ile poczekać na nowy output albo koniec |
| `process.terminate` | `id` | kończy proces w tle (SIGTERM do całej grupy, po 2 s SIGKILL) |

Treść tagu idzie do powłoki bez zmian: `&&`, `||`, `|`, `>`, `2>&1`, `<` działają wprost, bez escapowania (parser `<nativeapi>` czyta treść do tagu zamykającego; `&amp;` jest dekodowane).

Sim ma to narzędzie tylko wtedy, gdy `process` jest w `capabilities.builtin` jego manifestu (strona sima → „Co umie”). Nowe simy go nie dostają domyślnie.

## Zgoda usera

Każde `process.exec` zatrzymuje zadanie na `call.waitForUser("CONFIRM_ACTION", …)` z `meta.code` (całe polecenie) i `meta.deny: true`. Karta w wątku pokazuje polecenie w całości, katalog roboczy i limit czekania oraz dwa przyciski:

| Przycisk | Co się dzieje |
|---|---|
| **Zezwól** | `control resume` → polecenie rusza. Wykonują się dokładnie te wartości (polecenie, katalog), które user widział. |
| **Odrzuć** | `control deny` → `waitForUser` rzuca `UserDenied`, narzędzie oddaje `status="denied"`, zadanie biegnie dalej. Sim dostaje wynik z informacją, że nic nie zostało uruchomione. |

Stop w composerze dalej anuluje całe zadanie. `process.observe` i `process.terminate` nie pytają — dotyczą tylko procesów uruchomionych w tej rozmowie.

`QWE_PROCESS_CONFIRM=never` wyłącza pytanie (kontener, testy). Innej polityki (lista dozwolonych poleceń, „zezwalaj zawsze”) nie ma.

## Wynik

```
STATUS: failed · EXIT: 1 · CZAS: 1.2 s · ID: proc_3
CWD: /Users/…/data/sessions/ses_…/files
STDOUT:
…
STDERR:
…
```

| Status | Kiedy | `ok` |
|---|---|---|
| `completed` | kod wyjścia 0 | `true` |
| `failed` | kod wyjścia ≠ 0 albo polecenia nie dało się uruchomić | `false` |
| `running` | proces nie skończył się w czasie `wait` — działa dalej w tle | `true` |
| `timed_out` | przekroczył najdłuższy czas życia (`QWE_PROCESS_MAX_LIFE_S`) i został zabity | `false` |
| `cancelled` | zakończony przez `process.terminate` albo anulowanie zadania | `false` (`terminate`: `true`) |
| `denied` | user odrzucił polecenie | `false` |

Status idzie do `<nativeresult status="…">`. `ToolResult.data`: `{ processId, status, exitCode, durationMs, command, cwd, stdoutChars, stderrChars }`.

Output dla modelu jest przycinany (`QWE_PROCESS_OUTPUT_CHARS`, stderr do połowy limitu): zostaje początek i koniec, środek zastępuje linia z liczbą wyciętych znaków. `process.observe` oddaje tylko to, czego sim jeszcze nie widział.

## Katalog roboczy

Domyślnie folder plików rozmowy: `data/sessions/<sessionId>/files` — ten sam, który widzą [`files.*`](/capabilities/files/) i panel plików. `cwd` względne liczy się od niego; `~` i ścieżki bezwzględne są dozwolone (user widzi katalog w prośbie o zgodę). Nieistniejący katalog → błąd bez pytania usera.

## Procesy w tle

Proces, który nie skończy się w czasie `wait` (serwer, długi build), zostaje w `ProcessManager` (jeden na proces agenta) i żyje między zadaniami tej rozmowy. Kończy go `process.terminate`, limit `QWE_PROCESS_MAX_LIFE_S` albo zamknięcie agenta. Anulowanie zadania zabija tylko polecenie, na które zadanie właśnie czeka.

## Środowisko

Polecenie dostaje środowisko agenta **bez** zmiennych, których nazwa zawiera `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `CREDENTIAL`, i bez `QWE_LLM` (`scrubEnv`). Wejścia z klawiatury nie ma (`stdin` zamknięty) — polecenia interaktywne nie zadziałają.

:::caution[To nie jest piaskownica]
Polecenie działa z uprawnieniami usera, na jego komputerze. Jedyną barierą jest zgoda na każde polecenie.
:::

## Eventy i konfiguracja

Eventy: `process.started`, `process.exited`, `process.denied` — zob. [Eventy](/events/).

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `QWE_PROCESS_CONFIRM` | `always` | `never` = bez pytania usera |
| `QWE_PROCESS_MAX_LIFE_S` | `1800` | najdłuższe życie procesu (s) |
| `QWE_PROCESS_OUTPUT_CHARS` | `8000` | limit znaków stdout w wyniku dla modelu |

Testy: `pnpm --filter @qwe/plugin-process test` (prawdziwa powłoka, bez modelu). Tryb `--mock`: wiadomość „terminal: &lt;polecenie&gt;” → `<process.exec>`.
