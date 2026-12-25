---
title: desktop.* (pulpit)
description: Proste akcje na pulpicie macOS wołane wprost przez sima — zrzut ekranu, klik, pisanie, klawisze, scroll, otwieranie aplikacji. Bez osobnego wykonawcy.
sidebar:
  order: 4
status: experimental
sources:
  - plugins/desktop/src/index.ts
  - plugins/desktop/src/bridge.ts
  - plugins/desktop/src/selftest.ts
  - plugins/desktop/capability.yaml
  - apps/chat/src/chat.ts
  - apps/chat/prompts/conversation/desktop.md
  - apps/desktop/src/desktop.js
  - apps/desktop/helper/qwe-helper.swift
---

Plugin `desktop` daje simowi ręce i oczy na pulpicie usera. To zwykłe narzędzia: sim woła je w swojej turze, ogląda zrzut i sam decyduje, co dalej. Nie ma tu plannera, decydenta ani własnej pętli — tak działał usunięty `computer.run`.

**Pulpit to tryb rozmowy, nie capability sima.** Agent server ładuje plugin zawsze, dla każdego sima. Poza trybem sim zna tylko `desktop.enter`; resztę narzędzi dostaje w trybie pulpitu.

## Tryb pulpitu

Tryb włącza się na dwa sposoby:

- **User**: wiadomość z widgetu albo przez przycisk widgetu w polu wiadomości (`⌘↵`) (WS `{ t: "text", desktop: true }` → `meta.desktop` wiadomości). Zwykła wiadomość z apki go wyłącza. Głos idzie za oknem, które trzyma mikrofon: wypowiedź z widgetu (WS `voice` z `desktop: true`) włącza tryb, z apki — wyłącza.
- **Sim**: `<desktop.enter/>` w trakcie tury. Apka zwija się do widgetu, a od następnego kroku sim dostaje zrzuty i narzędzia. `<desktop.exit/>` wraca do apki.

### desktop.enter / desktop.exit

| Narzędzie | Atrybuty | Co robi |
| --- | --- | --- |
| `desktop.enter` | `confirm="true"` (opcjonalnie) | włącza tryb pulpitu. Z `confirm` user najpierw widzi pytanie (`waitForUser("CONFIRM_ACTION", …, { deny: true })`); odmowa → `status="denied"`, tryb bez zmian |
| `desktop.exit` | — | wyłącza tryb; widget znika, wraca okno rozmowy |

- Opis `desktop.enter` jest w prompcie systemowym każdego sima (`prompts/tools/desktop-enter.md`): pewny, że chodzi o klikanie po pulpicie → bez potwierdzenia; tylko podejrzenie → `confirm="true"`.
- **Wyłącznik**: `desktop: false` w manifeście (ustawienia sima → „pulpit”). Opis znika z promptu, a wywołanie wraca jako błąd. Tryb włączony przez usera działa dalej.
- Samo przełączenie robi chat po udanym wyniku: `Session` zmienia tryb i wysyła event `desktop.mode { on, bot }`. Okno główne odpowiada `toDesktop(sessionId, true)`, widget — `openMain(sessionId)`.
- Bez wywołania agenta kończą się: `desktop.enter` w trybie pulpitu, `desktop.exit` poza nim, sim z wyłącznikiem i rozmowa bez okna aplikacji Simbot (przeglądarka — okna zgłaszają się przez WS `{ t: "shell" }`).
- Kontekst rozmowy mówi simowi, kto włączył tryb: po własnym `desktop.enter` ma wrócić przez `desktop.exit`, gdy skończy; gdy tryb włączył user, zostaje w widgecie.

```mermaid
sequenceDiagram
  participant C as chat (BotRunner)
  participant A as agent
  participant M as model
  loop każdy krok tury
    C->>A: POST /api/call desktop.observe thumb=640
    A-->>C: pełny zrzut + miniatura + elementy okna
    C->>M: historia (miniatury) + AKTUALNY EKRAN (pełny zrzut)
    M-->>C: odpowiedź albo blok desktop.*
    C->>A: zadanie z blokiem (jak każde narzędzie)
  end
```

- **Kontekst rozmowy** dostaje `prompts/conversation/desktop.md`: zasady pracy na ekranie i opis narzędzi z `capability.yaml` (bez `desktop.observe` i `desktop.enter`). Czytany od nowa po zmianie trybu w środku tury.
- **Przed każdym wywołaniem modelu** chat robi zrzut przez `POST /api/call` agenta — poza zadaniem, bez karty i bez stanu „pracuje”.
- **Aktualny ekran** (pełny zrzut, `NA WIERZCHU`, `ELEMENTY`, `TEKST`) idzie na koniec wiadomości, za punktem cache (`StreamOptions.tailParts`), i żyje jeden krok.
- **W historii** zostaje wiersz `tool` z nagłówkiem (`EKRAN`, `NA WIERZCHU`) i miniaturą 640 px (`meta.screen = { shot, thumb }`). Treść historii nie zmienia się wstecz, więc prefiks dalej trafia w cache.
- **Okno miniatur** przesuwa się skokami co 4 klatki (widać od 5 do 8 ostatnich); starsze wiersze zostają bez obrazu.
- Sim nie woła `desktop.observe` — skutek akcji widzi na zrzucie przed następnym krokiem.
- Most niedostępny albo brak zgód macOS → zamiast ekranu notka `prompts/turn/screen-off.md`, sim mówi userowi, czego brakuje.
- Model bez vision dostaje same elementy i tekst okna.
- UI dostaje event `desktop.screen` (`bot`, `shot`, `thumb`, `app`, `window`); dziś nic go nie rysuje.

## Narzędzia

| Narzędzie | Atrybuty | Co robi |
| --- | --- | --- |
| `desktop.observe` | `thumb` (px, opcjonalnie) | zrzut wybranego ekranu, aplikacja i okno na wierzchu, klikalne elementy aktywnego okna, tekst okna |
| `desktop.click` | `x`, `y` albo `el`; `button="right"`, `count="2"`, `hold="shift"` | klik w punkt zrzutu albo w element `[N]` z listy; `hold` trzyma klawisz (lub kilka: `shift+alt`) na czas kliknięcia — z `el` klik idzie wtedy myszą w środek elementu (`press` z `mouse: true`), nie przez AXPress |
| `desktop.move` | `x`, `y` (do punktu zrzutu) **albo** `dx`, `dy` (o tyle pikseli od miejsca kursora; dx > 0 w prawo, dy > 0 w dół), opcjonalnie `ms` | kursor bez klikania; wariant `dx` / `dy` to ruch względny w małych krokach z deltą — obrót kamery w grach 3D |
| `desktop.drag` | `points` — `"x,y x,y …"` w pikselach zrzutu (2–200 punktów), opcjonalnie `hold="shift"` | przeciągnięcie jednym pociągnięciem: lewy przycisk w dół w pierwszym punkcie, kursor po kolejnych ze stałą prędkością (ok. 1 pt/ms, całość najwyżej 6 s), puszczenie w ostatnim — także po Stopie i błędzie. Dwa punkty = zwykłe przeciągnięcie, więcej = łamana (rysowanie) |
| `desktop.scroll` | `direction` (`down` · `up` · `left` · `right`), `amount` (px, domyślnie 400), opcjonalnie `x`, `y` | przewijanie pod kursorem albo w punkcie |
| `desktop.type` | `text` albo treść tagu; `enter="1"` | wpisuje tekst tam, gdzie jest fokus |
| `desktop.press` | `key` (np. `cmd+t`), `times` | klawisz albo skrót |
| `desktop.open` | treść tagu: nazwa aplikacji, bundle id albo `https://…` | uruchamia / przełącza aplikację albo otwiera adres w domyślnej przeglądarce; potem czeka do 5 s (`openWaitMs`), aż aplikacja ma okno albo tytuł okna przestaje wyglądać na ładowanie i się ustali, i podaje w wyniku, co jest na wierzchu — gdy nie zdąży, wynik mówi, że strona / okno może się jeszcze ładować |
| `desktop.hold` | `key` (kilka: `w+space`, także `shift` / `ctrl`) i/albo `button` (`left` · `right`), `ms` (50–5000, domyślnie 500), opcjonalnie `dx`, `dy` | trzyma klawisze / przycisk myszy przez `ms`, opcjonalnie przesuwając w tym czasie mysz, i puszcza — także po Stopie i błędzie (`up all`) |
| `desktop.wait` | `ms` (najwyżej 10000) | czeka |

```xml
<nativeapi>
  <desktop.click x="412" y="230"/>
  <desktop.type text="quak" enter="1"/>
  <desktop.observe/>
</nativeapi>
```

Wywołania z jednego bloku idą po kolei. Akcje nie robią zrzutu same; w trybie pulpitu nowy zrzut robi chat przed następnym krokiem, więc `desktop.observe` w bloku jest zbędne.

## Współrzędne

Wszystkie `x`, `y` to **piksele ostatniego zrzutu**, `(0,0)` w lewym górnym rogu. Plugin pamięta rozmiar zrzutu i ramkę ekranu z ostatniego `desktop.observe` i przelicza piksele na punkty globalne macOS (skala Retina, przesunięcie drugiego monitora). Akcja z punktem przed pierwszym zrzutem albo poza zrzutem wraca jako błąd, bez ruchu myszy.

Lista `ELEMENTY` w wyniku `desktop.observe` podaje środek każdego elementu w tych samych pikselach. `el="N"` naciska element przez Accessibility; numery są ważne do następnego zrzutu.

## Wynik

- `desktop.observe`: tekst (`EKRAN`, `NA WIERZCHU`, `ELEMENTY`, `TEKST`), `data.images = [id zrzutu]`, `data.head` (same linie `EKRAN` / `NA WIERZCHU` / uwagi) i — z `thumb="640"` — `data.thumb`: ta sama klatka pomniejszona przez `sips`. Gdy `sips` zawiedzie, miniatury nie ma i w historii zostaje pełny zrzut.
- Akcje: jedno zdanie o tym, co zrobiono, i linia `NA WIERZCHU` po akcji.
- `status="denied"` — user odmówił zgody. `status="unavailable"` — nie ma mostu (aplikacja simbot nie działa) albo brakuje obu zgód macOS.

## Zgody i bezpieczeństwo

- Gdy na wierzchu jest Terminal, iTerm, Warp, Ustawienia systemowe, Pęk kluczy, Hasła, 1Password albo Bitwarden, każda akcja zmieniająca stan (`click`, `drag`, `type`, `press`) czeka na zgodę usera (`waitForUser("CONFIRM_ACTION", …, { deny: true })`). `desktop.open` na taką aplikację też. `move`, `scroll`, `wait` i `observe` nie pytają.
- Przed każdą akcją jest `checkpoint()`: pauza wstrzymuje, anulowanie zadania przerywa.
- **Stop** (apka, widget, `⌃⌥Esc`, „anuluj” głosem) kończy całą turę. W trybie pulpitu anulowanie samego zadania (karta w wątku) też kończy turę — sim nie dostaje głosu, więc nie kliknie następnym blokiem.
- Jeden pulpit, jedna akcja naraz — plugin ustawia wywołania w kolejce.
- Zgody macOS (Nagrywanie ekranu, Dostępność) należą do aplikacji simbot. Bez Dostępności nie ma listy elementów, bez Nagrywania ekranu nie ma zrzutu; bez obu `desktop.observe` wraca jako `unavailable`.

## Most

Plugin woła `POST /rpc` mostu z [Desktop API](/api/desktop/#desktop-bridge). Adres i token: `QWE_DESKTOP_URL` + `QWE_DESKTOP_TOKEN` albo `<data>/desktop-bridge.json`. Który ekran i czego nie fotografować (widget) ustala most, nie sim.

## Konfiguracja

| Zmienna | Domyślnie | Znaczenie |
| --- | --- | --- |
| `QWE_DESKTOP_MAX_SIDE` | `1280` | dłuższy bok zrzutu w pikselach (448–2560) |
| `QWE_DESKTOP_SETTLE_MS` | `350` | ile czekać po akcji, zanim ekran się ustali (0–3000) |

## Testy

`pnpm --filter @qwe/plugin-desktop test` — udawany most: przeliczanie współrzędnych, zgody, kolejność, błędy mostu, miniatura. Tryb pulpitu (zrzut co krok, historia, okno miniatur, prompt) sprawdza `pnpm --filter @qwe/chat test`.
