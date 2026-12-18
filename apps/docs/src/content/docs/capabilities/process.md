---
title: process.exec (terminal)
description: Polecenia powłoki w piaskownicy rozmowy — kontener Linuksa bez sieci. Miejsce pracy wybiera user; status, kod wyjścia i wyjście wracają do sima, a wątek pokazuje je jako terminal.
sidebar:
  order: 5
status: implemented
sources:
  - plugins/process/src/index.ts
  - plugins/process/src/selftest.ts
  - plugins/process/capability.yaml
  - apps/sandbox/src/place.ts
  - apps/chat/src/index.ts
  - apps/chat/src/preview.ts
  - apps/chat/public/ui/cards.js
  - apps/chat/public/ui/terminal.js
---

Capability `process` (`plugins/process`) daje simowi trzy proste narzędzia. Nie ma własnej pętli ani plannera: sim woła polecenie, dostaje wynik i sam decyduje, co dalej. Polecenia nie działają na komputerze usera wprost, tylko w [piaskownicy](/components/sandbox/) — kontenerze tej rozmowy; plugin jest cienką warstwą nad klientem `@qwe/sandbox`.

```xml
<nativeapi>
  <process.exec cwd="src" wait="120">npm test 2>&1 | tail -40</process.exec>
</nativeapi>
```

| Narzędzie | Atrybuty | Co robi |
|---|---|---|
| `process.exec` | `cwd` (względem `/workspace`), `wait` (s, domyślnie 30, najwyżej 600; alias `timeout`) | uruchamia polecenie (`bash`) w kontenerze rozmowy i czeka na koniec najwyżej `wait` sekund |
| `process.observe` | `id`, `wait` (s, domyślnie 0) | nowe wyjście i stan polecenia w tle; `wait` = ile poczekać na koniec |
| `process.terminate` | `id` | przerywa polecenie w tle |

Treść tagu idzie do powłoki bez zmian: `&&`, `||`, `|`, `>`, `2>&1`, `<` działają wprost. Każde polecenie startuje od zera w `/workspace` (albo w `cwd`) — zmienne środowiska i `cd` nie przechodzą między poleceniami. Sieci w kontenerze nie ma, więc instalacja paczek nie zadziała.

Sim ma to narzędzie tylko wtedy, gdy `process` jest w `capabilities.builtin` jego manifestu (strona sima → „Co umie”). Nowe simy go nie dostają domyślnie.

## Miejsce pracy

`/workspace` to jedno z dwóch miejsc. Wybiera je **user** — plakietką pod polem wiadomości (`terminal.js`); sim nie ma narzędzia do zmiany miejsca i nie podaje ścieżek hosta.

| Miejsce | Co jest w `/workspace` | Zgoda domyślnie |
|---|---|---|
| **Folder rozmowy** (domyślne) | `<data>/sessions/<id>/files/` | bez pytania |
| **Własny folder** | folder usera z dysku (np. repozytorium) | pytanie przed każdym poleceniem |

Wybór leży w `<data>/sessions/<id>/sandbox/place.json` (`{ root, ask? }`; `apps/sandbox/src/place.ts`). Zapisuje go serwer chatu (`PUT /api/sessions/:id/terminal`), czyta daemon (co zamontować) i plugin (czy pytać). Zmiana folderu stawia kontener rozmowy od nowa przy następnym poleceniu.

`validateRoot()` odrzuca: ścieżkę względną, nieistniejącą albo niebędącą folderem, folder domowy i wszystko nad nim, folder danych Simbota, foldery systemowe (poza `/private/tmp` i `/private/var/folders`) oraz `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`, `~/.docker`, `~/.kube`, `~/Library`.

`cwd` w `process.exec` jest zawsze względne wobec `/workspace`; `~` i ścieżki bezwzględne (poza `/workspace/…`) są odrzucane bez uruchamiania.

## Zgoda usera

Gdy zgoda jest wymagana, `process.exec` zatrzymuje zadanie na `call.waitForUser("CONFIRM_ACTION", …)` z `meta`: `code` (całe polecenie), `deny: true`, `danger` (polecenie wygląda na kasujące bez powrotu — `looksDestructive()`: `rm`, `git clean`, `git reset --hard`, `git checkout .`, `git push --force`, `find … -delete`, `dd of=`, `truncate`; to podpowiedź dla usera, nie bariera), `place` (`mode`, `name`, `path`) i `cwd`. Karta pokazuje polecenie w bloku terminala, folder, ostrzeżenie przy `danger` oraz:

| Element | Co się dzieje |
|---|---|
| **Zezwól** | `control resume` → polecenie rusza dokładnie w tej postaci, którą user widział |
| **Odrzuć** | `control deny` → `waitForUser` rzuca `UserDenied`, narzędzie oddaje `status="denied"`, zadanie biegnie dalej; sim dostaje informację, że nic nie zostało uruchomione |
| „nie pytaj więcej w tej rozmowie” | zaznaczone przy „Zezwól” → `PUT /api/sessions/:id/terminal { ask: false }` |

Kiedy pyta: `ask` z `place.json`, a gdy go nie ma — własny folder tak, folder rozmowy nie. Przełącznik „Pytaj przed każdym poleceniem” w wyborze miejsca ustawia `ask`; zmiana folderu go zeruje. `QWE_PROCESS_CONFIRM=always` wymusza pytanie zawsze, `never` wyłącza je całkiem (testy).

`process.observe` i `process.terminate` nie pytają — dotyczą tylko poleceń tej rozmowy.

## Wynik

```
STATUS: failed · EXIT: 1 · CZAS: 1.2 s · ID: rmxjg7atd95475dc151
MIEJSCE: folder rozmowy (/workspace)
WYJŚCIE (stdout + stderr):
…
ZMIENIONE PLIKI: a.py, wynik.txt
PODGLĄD: http://127.0.0.1:3180/ses_…/ — pliki z /workspace po HTTP, do otwarcia w przeglądarce
```

| Status | Kiedy | `ok` |
|---|---|---|
| `completed` | kod wyjścia 0 | `true` |
| `failed` | kod wyjścia ≠ 0 | `false` |
| `running` | polecenie nie skończyło się w czasie `wait` — działa dalej w tle | `true` |
| `timed_out` | przekroczyło najdłuższy czas życia (`QWE_PROCESS_MAX_LIFE_S`) | `false` |
| `cancelled` | przerwane przez `process.terminate`, „Stop” na karcie albo anulowanie zadania | `false` (`terminate`: `true`) |
| `lost` | kontener zniknął w trakcie (restart Dockera) | `false` |
| `denied` | user odrzucił polecenie | `false` |
| `unavailable` | piaskownica nie działa (Docker wyłączony, brak obrazu) — sim dostaje jasny komunikat i nie ponawia | `false` |

Status idzie do `<nativeresult status="…">` (`unavailable` jako `failed`). `ToolResult.data`: `{ processId, status, exitCode, durationMs, command, cwd, place, outputBytes, changed }`.

stdout i stderr są w jednym strumieniu (jeden log przebiegu). Wyjście dla modelu jest przycinane do `QWE_PROCESS_OUTPUT_CHARS`: zostaje początek i koniec. `process.observe` oddaje tylko to, czego sim jeszcze nie widział. `ZMIENIONE PLIKI` to pliki w miejscu pracy zmienione od startu polecenia.

## Podgląd w przeglądarce

Serwer uruchomiony w kontenerze (`http.server`, vite) **nie jest widoczny** z przeglądarki sima ani z komputera usera — kontener nie ma sieci. Przeglądarka sima nie otwiera też `file:` ani `data:`. Dlatego pliki miejsca pracy wystawia host: serwer chatu słucha na osobnym porcie (`preview.ts`, `QWE_PREVIEW_PORT`, domyślnie port chatu + 80):

```
http://127.0.0.1:3180/<rozmowa>/<ścieżka względem /workspace>
```

- Serwuje folder z `viewPlace()` — folder rozmowy albo własny folder usera. Folder → jego `index.html`.
- Tylko `GET`/`HEAD`, tylko `127.0.0.1` (nagłówek `Host` musi być lokalny), tylko istniejące rozmowy. Dowiązania wskazujące poza miejsce pracy → 403. `cache-control: no-store`.
- Same pliki statyczne: bez backendu i bez serwera deweloperskiego.
- Osobny port to osobny origin — strona napisana przez sima nie dzieli originu z UI chatu.

Sim dostaje adres w wyniku polecenia (linia `PODGLĄD:` przy `completed` i `running`). Chat zapisuje adres serwera w `<data>/sandbox/preview.json` (`writePreview()`), plugin czyta go przy każdym poleceniu (`previewUrl()`); gdy chat nie działa albo podgląd jest wyłączony, linii nie ma. UI: przy zmienionych plikach `.html` stopka karty ma link „podgląd … ↗”.

## Polecenia w tle

Polecenie, które nie skończy się w czasie `wait` (serwer, długi build), działa dalej w kontenerze — niezależnie od agenta, chatu i daemona. Kończy je `process.terminate`, „Stop” na karcie, limit `QWE_PROCESS_MAX_LIFE_S` albo usunięcie kontenera (bezczynność rozmowy). Anulowanie zadania przerywa tylko polecenie, na które zadanie właśnie czeka.

## Karta w wątku

Jedno polecenie = jedna karta. Karta samego terminala żyje **w wątku, pod wiadomościami** — także na desktopie nie otwiera panelu obok (`isTerm()` w `cards.js`, klasa `task--term`). Na żywo rozwija się, gdy polecenie rusza albo czeka na zgodę; po kodzie 0 zwija się sama, błąd i odmowa zostają otwarte; ręczny klik w wiersz wyłącza ten automat. Wiersz: `terminal · <polecenie>`, stan, czas. W rozwinięciu blok terminala: pasek (miejsce pracy, czas, stan, „Stop”), polecenie po `$`, wyjście na żywo z kursorem, stopka „zmienione:” z plikami (w folderze rozmowy klik otwiera plik w panelu plików) i „cały log”.

- Polecenie (także w pytaniu o zgodę) ma kolory składni: bash, a treść heredoca w swoim języku (`highlight.js` → `shell()`). Wyjście zostaje bez kolorów.
- Wyjście na żywo niesie `process.output`; UI trzyma do 200 tys. znaków na polecenie.
- Po przeładowaniu strony karta ma wycinek wyjścia z `process.exited`; pełny log daje `GET /api/sessions/:id/runs/:run/log`.
- Polecenie w tle po końcu zadania: karta co 2 s doczytuje log i stan tym samym endpointem.
- `process.unavailable` → zamiast terminala baner („Docker nie działa…”, „wymaga przygotowania: `qwe sandbox build`”).

## Eventy i konfiguracja

Eventy: `process.started`, `process.output`, `process.exited`, `process.denied`, `process.unavailable` — zob. [Eventy](/events/). REST chatu: [`/api/sessions/:id/terminal` i `/runs/…`](/api/chat-rest/).

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `QWE_PROCESS_CONFIRM` | `auto` | `auto` = według miejsca pracy i ustawienia rozmowy; `always` = pytaj zawsze; `never` = nigdy |
| `QWE_PROCESS_MAX_LIFE_S` | `1800` | najdłuższe życie polecenia (s, najwyżej 3600) |
| `QWE_PROCESS_OUTPUT_CHARS` | `8000` | limit znaków wyjścia w wyniku dla modelu |

Zmienne piaskownicy (obraz, limity, bezczynność): [Konfiguracja](/development/configuration/).

Testy: `pnpm --filter @qwe/plugin-process test` — 7 testów bez Dockera i 10 na żywej piaskownicy (gdy Docker i obraz `qwe/sandbox:1` są dostępne). Tryb `--mock`: wiadomość „terminal: &lt;polecenie&gt;” → `<process.exec>`.
