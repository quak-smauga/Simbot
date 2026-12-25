---
title: Desktop (Electron)
description: apps/desktop — skorupa Electrona nad chat serverem. Okno główne, widget nad wszystkim, tray, skróty globalne, helper Swift.
sidebar:
  order: 4
status: implemented
sources:
  - apps/desktop/src/main.js
  - apps/desktop/src/preload.cjs
  - apps/desktop/src/server.js
  - apps/desktop/src/desktop.js
  - apps/desktop/src/secrets.js
  - apps/desktop/scripts/stage.mjs
  - apps/desktop/package.json
  - apps/desktop/helper/qwe-helper.swift
  - apps/chat/public/ui/widget.js
---

`apps/desktop` to **tylko skorupa**. Startuje chat (albo podpina się pod działający `qwe dev`) i ma dwa okna na ten sam adres — **widać jedno naraz: albo apkę, albo widget**. Runtime (chat + agent) pracuje niezależnie od okien. Nazwa aplikacji: `simbot`, Electron `45.2.3`.

```bash
qwe desktop          # okno główne (albo widget) + ikona w pasku menu
qwe desktop --mock   # bez kluczy
```

## Okna

| Okno | Adres | Cechy |
|---|---|---|
| **Główne** — apka | `/` | simy, rozmowy, kroki, panel zadania |
| **Widget** — tryb pulpitu | `/widget.html?session=…` | `type: 'panel'` (NSPanel, nie kradnie fokusu), `alwaysOnTop`, `frame: false`, `setContentProtection(true)` — **niewidoczny na zrzutach agenta**, więc agent nie kliknie we własny stop |

**Agent działa na hoście.** Desktop nie zmienia `QWE_AGENT_MODE`, więc domyślnie (`spawn`) chat podnosi agenta jako proces na tej samej maszynie. Tak jest prościej i tak musi być: Playwright potrzebuje widocznego okna do logowania usera, a helper Swift działa tylko na hoście. Agent w Dockerze (`QWE_AGENT_MODE=url`, `qwe run`) zostaje opcją dla przeglądarki, desktop jej nie używa. `qwe dev` w przeglądarce działa obok desktopu — Electron tylko się podpina.

Bezpieczeństwo okien: `contextIsolation`, bez `nodeIntegration`, ładowanie tylko z `127.0.0.1:<port>`, linki zewnętrzne przez `shell.openExternal`. Jedyny most UI ↔ Electron to `window.qwe` z preloadu — w zwykłej przeglądarce go nie ma i UI działa jak wcześniej. Zob. [Desktop API](/api/desktop/).

## Apka albo widget

Pokazanie jednego okna chowa drugie (`showMain()` woła `hideWidget()`, `showWidget()` chowa okno główne). Start: apka; z „Startuj bez okna” — widget.

| Skąd | Co | Efekt |
|---|---|---|
| apka: **przycisk widgetu** (ikona przy strzałce wysyłki) albo `⌘↵`, z treścią | wysyła wiadomość jak zwykle i chowa okno | widget od razu na karcie „pracuje” w tej rozmowie |
| apka: to samo przy pustym polu | chowa okno | sim pracuje → karta „pracuje”; spoczynek → pole polecenia w widgecie |
| apka: zamknięcie okna (`⌘W`, czerwone światło) | chowa okno, runtime pracuje dalej | nic na ekranie; zostaje ikona w pasku menu i Dock (klik otwiera apkę) |
| widget: **„Apka”** w nagłówku karty, w polu polecenia i przy kropce (po najechaniu), **„Otwórz w apce ⌘⇧W”** przy wyniku | `openMain(sessionId, taskId)` | apka na tej rozmowie, widget znika; zadanie w panelu bocznym tylko, gdy jeszcze trwa albo nie wyszło |
| sim: `<desktop.enter/>` / `<desktop.exit/>` | event `desktop.mode` | apka → widget na karcie „pracuje” / widget → apka ([szczegóły](/capabilities/desktop/#desktopenter--desktopexit)) |
| gdziekolwiek: `⌘⇧W`, tray, klik w Docku | przełączenie | apka ⇄ widget (Dock zawsze otwiera apkę) |
| gdziekolwiek: `⌥Space` | polecenie w widgecie | apka się chowa |

Przycisk widgetu jest tylko w Electronie (`#deskBtn`, sama ikona); w przeglądarce go nie ma. Co zrobi w danym stanie pola, mówi jego dymek (`tips.js`: własny, pokazuje się dopiero po ruchu kursora i 0,5 s, więc nie wyskakuje sam po powrocie z widgetu) oraz podpowiedź pod polem, która zmienia się ze stanem (pusto / treść / sim pracuje / głos). Wiadomość wysłana tym przyciskiem albo z widgetu idzie w [trybie pulpitu](/capabilities/desktop/#tryb-pulpitu): sim dostaje zrzut ekranu przed każdym krokiem i narzędzia `desktop.*`.

## Widget

```mermaid
stateDiagram-v2
  direction LR
  compact: kropka (compact)
  expanded: karta (expanded)
  compact --> expanded: agent czeka na Ciebie / klik / ⌥Space
  expanded --> compact: zwiń / Esc
  state expanded {
    polecenie
    pracuje
    czeka_na_Ciebie
    gotowe_lub_błąd
  }
```

- **Kolor plakietki** = stan: niebieski pracuje · żółty czeka na Ciebie · czerwony błąd / ktoś woła · szary wstrzymane.
- Polecenie wysłane z apki (przyciskiem widgetu albo `⌘↵`) albo z widgetu → karta „pracuje”. Gdy agent czeka na Ciebie, widget rozwija się według ustawienia: rozwiń / tylko plakietka / tylko ikona w trayu. Przy otwartej apce nie pojawia się wcale — prośba jest w wątku.
- **Wynik zostaje na ekranie**, aż go zamkniesz: karta „gotowe” ma „Następne polecenie” i „Otwórz w apce”. Błąd zadania, którego nie zlecałeś z widgetu, zostaje na plakietce, aż go obejrzysz.
- Karta „pracuje” ma zawsze **Stop** (cała tura, także gdy sim akurat myśli między krokami). Po Stopie — z widgetu, apki albo `⌃⌥Esc` — widget pokazuje kartę „Zatrzymane” (event `session.stopped`) z „Następne polecenie” i „Otwórz w apce”; Wstrzymaj / Wznów dotyczą zadania w toku. Widzi też inne rozmowy, w których simy pracują.
- **Przeciąganie** za kropkę albo nagłówek; przykleja się do krawędzi, nie wyjeżdża poza ekran; pozycja i monitor zapamiętane, odłączony monitor → wraca na dostępny.
- **Schowany widget ≠ zatrzymany agent.** Schować go można z menu kontekstowego (zostaje tray).
- **Zgoda w widgecie** (prośby z „Odrzuć”: polecenie terminala, akcja w aplikacji chronionej, `desktop.enter confirm`): nagłówek z pytaniem, zdanie o tym, co sim chce zrobić, a treść do zatwierdzenia (polecenie, wpisywany tekst) w ramce pismem maszynowym — w całości, zawijana, bez wielokropka; powyżej 8 linii ramka się przewija i pokazuje „jeszcze N linii ↓”. Przyciski „Zezwól ↵” i „Odrzuć” (`control` `resume` / `deny`); przy poleceniu kasującym pliki czerwone ostrzeżenie.
- **Głos w widgecie**: gdy rozmowa ma włączony głos, kropkę (i awatar w nagłówku kart) zastępuje torus z `kropka.js` — reaguje na mikrofon, myślenie i mowę sima. Mikrofon i głośnik trzyma tylko okno na ekranie (`qwe:mode`): po przejściu do widgetu apka wycisza swój mikrofon (po zamknięciu okna też), widget otwiera własny i zgłasza się przez WS `voice` z `desktop: true`, więc każda wypowiedź idzie w trybie pulpitu; po powrocie do apki widget zwalnia mikrofon, a apka bierze głos z powrotem. Głos włącza / wyłącza przycisk mikrofonu w polu polecenia; przy włączonym głosie ikona pulsuje, a puste pole polecenia pokazuje te same słupki głosu co apka (`wave.js`) — wpisany tekst je zdejmuje i zostaje w polu.
- **Głos w apce**: zaczyna się jako panel nad wątkiem (pełny ekran na życzenie, `F`); panel ma „wycisz” (mikrofon przestaje wysyłać, rozmowa głosowa trwa) obok „zakończ”. Gdy głos jest włączony, a pole wiadomości puste i bez fokusu, zamiast pola widać linię kropek, które rosną w słupki od poziomu głosu (`wave.js`); klik w linię wraca do pisania.
- „Apka” / „Popraw” / „Otwórz w apce” otwiera okno główne dokładnie na tej rozmowie; panel boczny z zadaniem tylko, gdy zadanie jeszcze trwa albo nie wyszło — po skończonej robocie powrót wygląda jak z traya.

## Tray i menu

Przejdź do widgetu / Otwórz simbot · Polecenie… · Nowa rozmowa · Wstrzymaj wszystko · Zatrzymaj wszystko · Ustawienia · Zakończ. Prawy klik na kropce: podobne menu z „Otwórz simbot” i „Schowaj widget”. Ikona traya ma stany: idle, mruga, pracuje, czeka (`assets/tray-*Template.png`).

**Ustawienia** (`~/Library/Application Support/simbot/desktop.json`):

| Ustawienie | Wartości |
|---|---|
| Gdy agent czeka na Ciebie (w trybie widgetu) | rozwiń widget (domyślnie) · tylko plakietka na kropce · tylko ikona |
| Uruchamiaj przy logowaniu | tak / nie |
| Startuj bez okna (tylko widget) | tak / nie |
| Komputer: ekran agenta | aktywny (z oknem na wierzchu) albo konkretny monitor |
| Komputer: uprawnienia | stan i nadawanie: Nagrywanie ekranu, Dostępność |
| Klucze API… | ustawienia w aplikacji na zakładce „Klucze API” |
| Pokaż dane w Finderze | otwiera dom usera (`QWE_HOME`) |

## Simbot.app (build)

```bash
pnpm app        # release/mac/Simbot.app
pnpm app:dmg    # release/Simbot-<wersja>.dmg
```

Dwa etapy:

1. **`scripts/stage.mjs` → `apps/desktop/build/runtime`** (~25 MB, < 1 s). esbuild pakuje chat, agenta i każdy plugin w jeden plik (warunek `development` = źródła `.ts` wprost, bez `tsc`), w **tym samym układzie katalogów co monorepo** — ścieżki liczone od `REPO_ROOT` (prompty, `public/`, `plugins/<nazwa>`) działają bez zmian. Obok: `public/`, `prompts/`, `capability.yaml`, `node_modules/playwright{,-core}` (jedyna zależność poza bundlem, kopiowana z magazynu pnpm), helper Swift (budowany, jeśli go nie ma) i domyślne simy z `examples/` (nigdy `agents/` z repo — tam jest pamięć simów).
2. **electron-builder** (`build` w `apps/desktop/package.json`): `src/` + `assets/` w `app.asar`, runtime jako `Resources/runtime`, Electron z `node_modules` (bez pobierania), podpis ad-hoc (`identity: "-"`), `NSMicrophoneUsageDescription`.

W paczce (`app.isPackaged`): `ROOT` = `Resources/runtime`, chat i agent działają na **binarce Simbota w trybie Node** (`ELECTRON_RUN_AS_NODE=1`, Node 24 z `node:sqlite`) — bez osobnego Node. PATH dostaje `/opt/homebrew/bin` i `/usr/local/bin` (aplikacja z Docka ma tylko `/usr/bin:/bin`). Serwery MCP startują w domu usera; `node` w ich komendzie = Node agenta.

Ograniczenia dziś: podpis ad-hoc (bez Developer ID i notaryzacji — na innym Macu Gatekeeper zapyta; zgody macOS mogą wymagać ponownego nadania po przebudowie), Chromium dla `computer.run` z cache Playwrighta (`~/Library/Caches/ms-playwright`) albo `QWE_COMPUTER_CHANNEL=chrome`, tylko architektura maszyny, na której budujesz.

## Dom i klucze

Dom usera (`QWE_HOME`): w repo korzeń repo, w spakowanej aplikacji `~/Library/Application Support/simbot` — zob. [Konfiguracja](/development/configuration/#dom-usera-qwe_home).

**Klucze API** (`secrets.js`): Anthropic, ElevenLabs, Tavily, Brave. Szyfrowane przez `safeStorage` (klucz szyfrujący w pęku kluczy macOS) w `~/Library/Application Support/simbot/secrets.json` — zawsze w `userData`, także w trybie dev, nigdy w repo. Przed startem chatu `applySecrets()` wkłada je do env procesu; chat i agent dziedziczą je i wygrywają z `.env` (bo `loadDotenv()` nie nadpisuje ustawionych zmiennych). Usunięty klucz → wraca wartość z shella albo `.env`. Zmiana kluczy = restart procesu chatu (`restartServer()`) i przeładowanie okien; gdy desktop jest podpięty pod osobne `qwe dev`, nie restartuje cudzego procesu i mówi, co zrobić.

**Pierwsze uruchomienie** (`public/ui/welcome.js`): w Electronie, bez `--mock`, gdy simy nie mają żadnego modelu (`/api/config` → `llm: "mock"`) — okno „Cześć! Tu Simbot.”: klucz Anthropic (sprawdzany od razu), opcjonalne klucze, potem zgody macOS (stan odświeżany co 2,5 s, można pominąć). „Pomiń klucz” = modele z Ollamy (`localStorage qwe.welcome.skipKey`). Potem jak dawniej: imię i awatar.

## Skróty

| Skrót | Działanie | Zmienna |
|---|---|---|
| `⌥Space` | polecenie w widgecie z dowolnego miejsca | `QWE_SHORTCUT_WIDGET` |
| `⌃⌥Esc` | zatrzymaj wszystko: `stop` w każdej rozmowie, która nie jest w spoczynku | `QWE_SHORTCUT_STOP` |
| `⌘⇧W` | przełącz apka ⇄ widget | — |
| `⌘↵` (w polu wiadomości) | wyślij i przejdź do widgetu (przycisk widgetu) | — |
| `⌘N` / `⌘K` | nowa rozmowa / szukaj rozmowy | — |

## Helper Swift i tryb desktop

`helper/qwe-helper.swift` — natywne ręce i oczy agenta na macOS (ScreenCaptureKit, CGEvent, Accessibility). Uruchamia go Electron, więc zgody macOS należą do *simbot*. Agent woła go przez **desktop bridge** (HTTP + token). Opis akcji: [computer → target desktop](/capabilities/computer/#target-desktop-macos). Protokół: [Desktop API](/api/desktop/).

```bash
pnpm --filter @qwe/desktop helper   # swiftc → helper/build/qwe-helper (wystarczą Command Line Tools, Xcode niepotrzebny)
pnpm --filter @qwe/desktop icons    # ikony aplikacji i traya
```

:::caution[Niepodpisany build]
Dev build nie jest podpisany — uprawnienia TCC dostaje `Electron.app` z `node_modules` i po każdej aktualizacji Electrona trzeba je nadać ponownie. Do dystrybucji potrzebne są Developer ID i notaryzacja (zob. [Roadmapa](/status/roadmap/)).
:::
