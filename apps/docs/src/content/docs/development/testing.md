---
title: Testy i debugowanie
description: Selftesty bez API, tryb mock, dashboard agenta, logi eventów i najczęstsze problemy.
sidebar:
  order: 2
status: implemented
sources:
  - packages/core/src/selftest.ts
  - plugins/computer/src/selftest.ts
  - packages/mcp/src/selftest.ts
  - plugins/web/src/selftest.ts
  - apps/chat/src/selftest.ts
  - apps/sandbox/src/selftest.ts
  - package.json
---

## Testy

```bash
pnpm test        # wszystkie pakiety z "test"
```

| Pakiet | Co sprawdza (bez API) |
|---|---|
| `@qwe/core` (`src/selftest.ts`) | parser strumienia i bloków `<nativeapi>`, executor planu (równoległość, `after`, skip, cykle), lexer (z cudzysłowem ASCII w wartości atrybutu), milestone'y sekwencyjnie domyślnie (`parallel`, `after`), dane JSON (`dataValue`, pusta lista w `run-if`), linia `NIEPOTWIERDZONE` przy `done`, `splitRunGoal`, `subagentContext` / `understandingBrief`, plany z milestone'ami (parser, walidacja, dane, `run-if` → `not_needed`, skip zależności, `clarify`, anulowanie), `extractJson`, command router, mentions, slug usera |
| `@qwe/plugin-computer` (`src/selftest.ts`) | executor na atrapie przeglądarki i skryptowanym decydencie: raport przy anulowaniu (z wynikiem zebranym po drodze), wykrywanie pętli i okrążeń X → Y → Z → X, powtarzanie tej samej intencji mimo zmian strony (xkcd /random), błąd kliku zasłoniętego nakładką i opis zasłonięcia w obserwacji, przekazanie kontroli userowi (czekanie ≠ anulowanie), efekt akcji (przekierowanie, spóźniona nawigacja, punkt trafienia `click_at`), etapy zaliczane z warunku planu, strona startowa poza odwiedzonymi, weryfikacja `done` (dowód-krok, dowód-cytat, podejście naprawcze, `blocked`, informacja bez cytatu), `<done_when>` (wycinanie z celu, wymaganie zgubione przez planner, replan) |
| `@qwe/plugin-computer` (`src/browsertest.ts`, osobno: `pnpm --filter @qwe/plugin-computer test:browser`) | obserwacja i akcje na **prawdziwym Chromium** (headless) i lokalnych stronach-atrapach, bez sieci: OVERLAY mierzony próbkowaniem (pełnoekranowa reklama, pasek w przezroczystym kontenerze, okno zgód z dwóch warstw, zwykła treść na elemencie), tekst idący za widokiem, `ELEMENTS_TRUNCATED`, CAPTCHA tylko widoczna, czekanie na zmianę adresu w SPA, ikony bez tekstu, `click_at` z punktem trafienia (także wewnątrz ramki), reklama w ramce z innego originu zamykana po numerze, nowa karta po kliknięciu, ładowanie (cena pod szkieletem dochodząca po 1,5 s, spinner, który nie znika → `LOADING` potem `LOADING_STUCK`, klasa `skeleton` na gotowej treści). Wymaga `playwright install chromium`, dlatego nie jest częścią `pnpm test` |
| `@qwe/plugin-web` (`src/selftest.ts`) | subagent `<web>` na skryptowanym decydencie i atrapie wyszukiwarki: `<req>`/`<data>` z treści direct calla, pętla search → read → done, cytat sprawdzany w kodzie (prawdziwy = `met`, zmyślony = `unconfirmed`), `blocked` → `partial`, budżet kroków i powtórzone zapytania, puste dane w milestonie → następny `not_needed` |
| `@qwe/chat` (`src/selftest.ts`) | prompty z `prompts/` (każdy plik się składa, brak wartości albo pliku to błąd, wstawiona wartość nie jest skanowana), `msg` (numer klatki, opis pliku), faza understand: prośba w całości i historia bez wyników narzędzi, materiał dla modelu (tylko niepuste sekcje), normalizacja odpowiedzi (status, pytania), raport `DALEJ` zależny od statusu, tryb mock i błąd modelu, `<understand />` w parserze, mock sima woła understand i odpowiada interpretacją albo pytaniem; sprzątanie tasków przerwanych wyłączeniem serwera (`reconcile.ts`) |
| `@qwe/sandbox` (`src/selftest.ts`) | zawsze: ścieżki i nazwy z id rozmowy, stan przebiegu z plików (`running` / `completed` / `failed` / `timed_out` / `cancelled` / `lost`), wycinek długiego wyjścia i log od bajtu, dowiązania w plikach przebiegu nieczytane, zmienione pliki. **Tylko gdy działa Docker i jest obraz `qwe/sandbox:1`** (inaczej ta część jest pomijana z komunikatem): prawdziwy daemon na tymczasowym katalogu — leniwy start kontenera, kody wyjścia, katalog roboczy, izolacja (brak sieci, rootfs tylko do odczytu, brak uprawnień, host niewidoczny), limit czasu z dziećmi, proces w tle z logiem na żywo i `stop`, restart daemona w trakcie przebiegu, utrata kontenera |
| `@qwe/mcp` (`src/selftest.ts`) | prawdziwy serwer testowy `kwak-mcp.mjs` po stdio i po HTTP: handshake, katalog na dysku, sekcja promptu, wywołania przez tagi, argumenty (JSON / atrybuty / sama treść), błąd narzędzia, nieznane narzędzie, zasoby, prompty, dostęp per sim, potwierdzenia, stan między wywołaniami |

```bash
pnpm typecheck   # tsc we wszystkich pakietach
```

## Tryb mock

`qwe dev --mock` / `qwe desktop --mock` / `QWE_MOCK=1` — skryptowany LLM, ton zamiast głosu, udawany search, skryptowany subagent `<web>` (napisz „zbadaj …” albo „ustal …”: szukanie → czytanie → wynik z jednym potwierdzonym i jednym niepotwierdzonym wymaganiem), plan z milestone'ami (napisz „… na etapy …”: `<web>` → `<browser>` z `data-in` → `web.query` z `run-if`; karty etapów), skryptowany computer (w tym skryptowany decydent desktopu). Dobry do UI, kart, widgetu i przepływów human-in-the-loop.

## Gdzie patrzeć

| Co | Gdzie |
|---|---|
| Eventy agenta na żywo | `http://127.0.0.1:7777/dashboard/` |
| Eventy agenta (log) | `data/agent-events.jsonl`, `GET /api/events?since=0&sessionId=…` |
| Stan tasków | `GET :7777/api/tasks?sessionId=…`, `GET :7777/api/tasks/:id` |
| Co widzi manifest | `qwe inspect agents/<sim>` |
| Odtworzenie rozmowy | `GET :3100/api/sessions/:id` (wiadomości + eventy) |
| Baza | `sqlite3 data/chat.db` |
| Logi procesów | terminal `qwe dev` (chat i agent piszą na stdout/stderr) |
| Electron | Widok → Narzędzia dewelopera (w oknie głównym i widgecie) |

## Częste problemy

**Port 3100 zajęty przez coś innego** — Electron sprawdza `GET /api/config`; jeśli odpowiada nie-qwe, pokaże błąd. Zmień `QWE_CHAT_PORT`.

**Electron nie może uruchomić chatu** — ustaw `QWE_NODE=/ścieżka/do/node` (Node ≥ 22.13). `qwe desktop` robi to sam.

**Nowy plugin sima nie działa** — restart agenta; unia capability ładuje się na starcie.

**Computer nie startuje przeglądarki** — `pnpm --filter @qwe/plugin-computer exec playwright install chromium` albo `QWE_COMPUTER_CHANNEL=chrome`.

**Desktop: brak helpera** — `pnpm --filter @qwe/desktop helper`. Brak zgód → tray → Ustawienia → Komputer: uprawnienia, potem restart aplikacji.

**Zgody macOS zniknęły po aktualizacji Electrona** — niepodpisany build: TCC przypina zgody do `Electron.app` z `node_modules`; nadaj je ponownie.
