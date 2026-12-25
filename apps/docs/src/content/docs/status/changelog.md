---
title: Changelog architektury
description: Istotne zmiany architektury i kontraktów — nie każdy commit, tylko to, co zmienia sposób działania systemu.
sidebar:
  order: 2
---

Tu trafiają zmiany, po których **ktoś musiałby inaczej rozumieć system**: nowy proces, nowy kanał, zmiana kontraktu, nowa capability, nowy event w katalogu. Najnowsze na górze.

## 2026-12-25 — serwery MCP: nowy widok i sprawdzanie, czy żyją

- `POST /api/mcp/check` (chat i agent): `ping` połączonych serwerów HTTP. Woła go tylko otwarta zakładka ustawień, co 10 s.
- Serwer HTTP, który padł w trakcie wywołania, dostaje stan `error`, a wynik narzędzia `status="unavailable"`. Wcześniej zostawał „połączony”.
- `denied` w stanie serwera (HTTP 401/403); `tools[].params` w `GET /api/mcp` to teraz obiekty z typem i opisem, nie same nazwy (`tools[].required` usunięte).
- `PUT /api/mcp/:name` z samym `sims` zmienia dostęp bez łączenia od nowa.
- Zakładka „Serwery MCP”: lista z włącznikiem, strona serwera i formularz w tym samym oknie zamiast drugiego okna.

## 2026-12-25 — zamknięcie okna nie otwiera widgetu

- Czerwona kropka i `⌘W` tylko chowają okno główne; runtime pracuje dalej, zostaje pasek menu i Dock. Nowy tryb `hidden` w `qwe:mode`: schowana apka zwalnia mikrofon i głośnik.

## 2026-12-25 — serwery MCP łączą się w tle

- `PUT /api/mcp/:name` i `POST /api/mcp/:name/reconnect` odpowiadają od razu stanem `connecting`; wynik przez `mcp.status`. Wcześniej żądanie (i okno w UI) czekało na agenta i handshake.
- Agent porzuca próbę połączenia, gdy serwer zmieni się albo zniknie w jej trakcie.
- Nowy `test-mcp.mjs`: serwer HTTP z opóźnieniem (`--wolno`) i tokenem (`--token`).

## 2026-12-25 — okno ustawień i szukanie ⌘K

- Strony „Workflowy” i „Serwery MCP” oraz okna profilu, kamery i kluczy są teraz zakładkami jednego okna ustawień (`settings.js`). `#mcp` i `#workflows` dalej działają — otwierają zakładkę. Wspólna pamięć o userze przeszła z profilu do zakładki „Wiedza”.
- Pole „Szukaj rozmowy” zastąpiła paleta ⌘K (`search.js`); `qwe:find` otwiera ją zamiast pokazywać pole.
- Motyw „jak w systemie”: IPC `app:theme` przyjmuje też `system`; nowy klucz `qwe.themePref`, `qwe.theme` trzyma motyw wynikowy.
- Sima ma swoją kartę (`#sim/sima`), bez usuwania.

## 2026-12-24 — ruch względny, przeciąganie po punktach i `desktop.hold` (gry, rysowanie)

- `desktop.drag` przyjmuje teraz `points` (2–200 punktów, jedno pociągnięcie — także rysowanie łamanej); stare `x`, `y`, `to_x`, `to_y` usunięte. Helper: komenda `trace`.
- `desktop.click` i `desktop.drag` mają `hold="…"` (klik / przeciąganie z wciśniętym klawiszem); helper dokłada trzymane modyfikatory do każdego zdarzenia.
- `desktop.move` ma wariant względny (`dx`, `dy`); nowe narzędzie `desktop.hold` (trzymanie klawiszy / przycisku myszy przez zadany czas, opcjonalnie z ruchem).
- Helper: komendy `look`, `down`, `up`; wymaga przebudowania (`pnpm --filter @qwe/desktop helper`).

## 2026-12-24 — głos w widgecie i karta zgody

- Widget z włączonym głosem pokazuje torus zamiast kropki i sam trzyma mikrofon oraz głośnik; apka oddaje je, gdy się chowa, i bierze z powrotem po powrocie. Nowy kanał IPC `qwe:mode`.
- WS `voice` ma pole `desktop`: wypowiedzi z widgetu idą w trybie pulpitu, z apki — jako zwykła rozmowa (wcześniej głos nie zmieniał trybu).
- Stan spoczynku idzie za głosem: wyłączenie głosu zmienia `listening` na `idle` od razu.
- Karta zgody w widgecie pokazuje całą treść do zatwierdzenia i ma „Zezwól” / „Odrzuć”; `desktop.type` w aplikacji chronionej wysyła do zgody pełny wpisywany tekst (`code`), a nie skrót.

## 2026-12-24 — sim sam przechodzi w tryb pulpitu (`desktop.enter` / `desktop.exit`)

- **Nowe narzędzia** w pluginie `desktop`: `desktop.enter` (opcjonalnie `confirm="true"` — pytanie do usera) i `desktop.exit`. Chat po udanym wyniku przełącza tryb w środku tury; okna idą za eventem `desktop.mode`.
- **Każdy sim ma `desktop.enter` w prompcie systemowym.** Wyłącznik: `desktop: false` w `AgentManifest.yaml` (nowe pole), w UI ustawienia sima → „pulpit”; `PATCH /api/bots/:name` przyjmuje `desktop`.
- WS: okna Electrona wysyłają `{ t: "shell" }`; w przeglądarce `desktop.enter` wraca jako błąd.
- Mock: „wejdź na pulpit” → `desktop.enter` (z „zapytaj” — `confirm`), po nim `desktop.exit`.
- Opis `understand` nie wspomina już o „przeglądarce/komputerze” starego `computer.run`.

## 2026-12-24 — Stop zatrzymuje całą turę

- Przy narzędziach wołanych wprost (tryb pulpitu: jeden blok = jedno krótkie zadanie) dotychczasowy Stop anulował najwyżej bieżące zadanie, a sim szedł dalej następnym blokiem. Do tego `activeTaskId` runnera zostawał po pierwszym zadaniu, więc `interrupt` do końca tury nic nie przerywał.
- **Nowe**: WS `{ t: "stop" }` i `op: "stop"` w `POST /api/sessions/:id/control` → `Session.stop()`: koniec myślenia, mowy, łańcucha simów i zadania w toku.
- Stop wołają: przycisk wysyłki w apce, przycisk **Stop** na karcie widgetu (zawsze widoczny podczas pracy), `⌃⌥Esc` / „Zatrzymaj wszystko” (każda rozmowa poza spoczynkiem, nie tylko `working`), komenda głosowa anulowania.
- `desktop.open` czeka (do 5 s) na okno aplikacji / załadowaną stronę, zanim odda wynik.
- „Otwórz w apce” w widgecie nie otwiera już panelu bocznego z ostatnim skończonym zadaniem — tylko z trwającym albo nieudanym.
- Stop w trakcie tury wysyła event `session.stopped`; widget pokazuje kartę „Zatrzymane” zamiast cicho zwijać się do kropki.
- W trybie pulpitu anulowane zadanie kończy turę. Poza nim sim po anulowaniu nadal mówi, co zdążył zrobić. Esc (`interrupt`) bez zmian: ucisza, nie rusza zadania w toku.

## 2026-12-24 — tryb pulpitu: zrzut co krok i `desktop.*` w turze

- **Wiadomość z widgetu albo przez „Na pulpicie” to tura w trybie pulpitu** (WS `text.desktop`, `meta.desktop`). Szczegóły: [desktop.* → Tryb pulpitu](/capabilities/desktop/#tryb-pulpitu).
- **Chat robi zrzut przed każdym wywołaniem modelu**: pełny obraz i elementy okna za punktem cache (`StreamOptions.tailParts`, nowe w `@qwe/core`), w historii nagłówek z miniaturą 640 px (`meta.screen`).
- **Agent**: `POST /api/call` — narzędzie poza zadaniem (bez taska i eventów), dziś tylko `desktop.observe`. Plugin `desktop` ładowany zawsze, niezależnie od manifestów.
- **`desktop` nie jest już capability do włączenia na simie** — zniknął z listy w ustawieniach sima i z promptu systemowego; narzędzia opisuje `prompts/conversation/desktop.md` tylko w trybie pulpitu.
- `desktop.observe` przyjmuje `thumb` i oddaje `data.thumb` oraz `data.head`. Nowy event czatu `desktop.screen`.

## 2026-12-24 — apka albo widget („Na pulpicie ⌘↵”)

- **Okno główne i widget są wymienne**: pokazanie jednego chowa drugie. Znika przełącznik „Widget” w nagłówku rozmowy i ustawienie `widgetVisible`. Zamknięcie okna głównego zostawia widget.
- **Przejście apka → widget**: przycisk „Na pulpicie ⌘↵” obok wysyłki (tylko Electron) wysyła wiadomość i chowa okno; widget od razu pokazuje pracę. Powrót: ↗ w karcie widgetu, „Otwórz w apce” przy wyniku, `⌘⇧W`, tray, Dock. Szczegóły: [Desktop → Apka albo widget](/components/desktop/#apka-albo-widget).
- **IPC**: nowe `toDesktop(sessionId, working)` / `app:to-desktop` i kanał `qwe:desktop`; znikają `toggleWidget()` / `app:toggle-widget` i `qwe:widget-visible`.
- Karta „gotowe” w widgecie nie zwija się sama i ma przyciski „Następne polecenie” / „Otwórz w apce”. Gdy apka jest otwarta, „agent czeka na Ciebie” nie pokazuje widgetu.
- **UI nie zna już `computer.*`**: karty, panel, widget, dashboard agenta i zapis eventów rozmowy (`PERSIST_AGENT`) — usunięte. Zapisane rozmowy z `computer.run` pokażą te wywołania jako zwykłą kartę narzędzia.

## 2026-12-24 — `computer.run` i `<browser>` usunięte, nowa capability `desktop`

- **Znika capability `computer`**: `computer.run` (przeglądarka Playwright i `target="desktop"`), subagent `<browser>`, planner, decydent, executor. Plugin leży poza gitem w `backup/plugins/computer`, do porównań. Razem z nim: zależność od Playwrighta (obraz runtime nie instaluje już Chromium, `stage.mjs` nie kopiuje `playwright`), zmienne `QWE_COMPUTER_*`, `QWE_PLANNER_MODEL`, `QWE_EXECUTOR_DESKTOP_MODEL`, sekcja „Przeglądarka i komputer” w prompcie sima i gałęzie `computer.run` w mocku LLM.
- **Nowa capability `desktop`** (`plugins/desktop`): `desktop.observe`, `click`, `move`, `drag`, `scroll`, `type`, `press`, `open`, `wait` — proste akcje wołane wprost przez sima, na tym samym moście do `qwe-helper`. Współrzędne to piksele ostatniego zrzutu. Szczegóły: [desktop.*](/capabilities/desktop/). Jeszcze niewpięta w tryb widgetu ani w prompt; do włączenia per sim.
- Domyślne capability nowego sima: `web`, `skills` (było `web`, `computer`, `skills`). Sim, który ma w manifeście nieistniejącą wbudowaną capability, ładuje się dalej — `loadAgentSpec` ją pomija z ostrzeżeniem w logu, zamiast rzucać błędem.
- Nowe zmienne: `QWE_DESKTOP_MAX_SIDE`, `QWE_DESKTOP_SETTLE_MS`.
- Zostało na później: UI nadal umie odtworzyć karty i eventy `computer.*` z zapisanych rozmów; reszta docsów (poza stroną `desktop.*`) opisuje jeszcze `computer.run`.

## 2026-12-18 — milestone'y usunięte, plan = `<plan>` z `after`

- **Znika blok `<milestone>`** i cały tor `kind: "milestones"`: parser, walidacja, executor, ocena `EVALUATE`, `data-in`, `run-if`, `parallel`, `Task.result.state` / `report`. `NativeBlock` to teraz `direct` albo `plan`. Jedynym planem jest DAG z `after`: kroki niezależne idą równolegle, zależne czekają.
- **Znikają eventy** `plan.invalid`, `milestone.*`, `unit.*`, `req.verdict`, `data.produced`. W zapisanych rozmowach UI je pomija: stary plan pokazuje się jako zwykła karta planu, bez etapów i stanów kroków.
- `ToolCallContext.unit` usunięte: `<web>` i `<browser>` biorą `<req>` i `<data>` zawsze z treści tagu. `<web>` dostaje teraz w kontekście wyniki wcześniejszych kroków planu (`priorResults`), jak `computer.run` i `<browser>`.
- `packages/core/src/milestones.ts` → `subagent.ts` (`splitRunGoal`, `subagentContext`, `understandingBrief`, `dataValue`, `DATA_RULE`). Prompt sima uczy tylko `<plan>`.
- Różnica w działaniu: krok zależny od wyniku `partial` jest pomijany (milestone'y puszczały go dalej).
- Karta planu w wątku (`planHtml`, style `.pl*`) usunięta razem z etapami; `<plan>` ma tę samą kartę co wcześniej, ze szczegółami w panelu obok.

## 2026-12-14 — prompty czatu w `apps/chat/prompts/`

- Wszystkie teksty pisane dla modelu wyszły z kodu czatu do `apps/chat/prompts/<slug>.md` (29 plików): opisy narzędzi chat servera, sekcje pamięci, kontekst rozmowy, tryb tury, streszczenie, budżet narzędzi, linie `DALEJ:` understand, notka po „Kontynuuj”, pamięć po turze (`remember`), `recap`, `summarize`, `title`, persona Simy. Kod składa je przez `prompt(slug, vars)` z nowego `apps/chat/src/prompts.ts`. Lista slugów: [Chat server → Prompty](/components/chat/#prompty).
- Krótkie teksty dla modelu, które kod składa z danych (wyniki `files.*`, `camera.look`, `memory.search`, notki o plikach i obrazach w historii, materiał dla `recap` / `summarize` / `remember` / `understand`), są w obiekcie `msg` w nowym `apps/chat/src/messages.ts` — nazwane funkcje zamiast szablonów w logice. Treść bez zmian.
- Pliki są czytane przy każdym wywołaniu — zmiana promptu działa od następnej tury. Znacznik bez wartości albo brak pliku to błąd.
- Treść promptów bez zmian, z trzema wyjątkami: między kontraktem a personą jest jedna pusta linia mniej, prompt `understand` nie kończy się znakiem nowej linii, a `$&` / `{{…}}` w treści skilla, pamięci albo workflow nie są już interpretowane przy wstawianiu.
- Znikają eksporty `UNDERSTAND_USAGE`, `MEMORY_SEARCH_USAGE`, `FILES_USAGE`, `CAMERA_USAGE`, `CAMERA_PROMPT`.

## 2026-12-13 — limit odpowiedzi i myślenie z UI, licznik tokenów

- `QWE_CHAT_MAX_TOKENS` i `QWE_CHAT_THINKING` to teraz wartości startowe. Zmiana w menu tokenów (`tokens.js`) → `PUT /api/llm/reply` → `settings["reply"]`; działa od następnej odpowiedzi we wszystkich rozmowach, bez restartu. `BotRunner` / `ChatSession` / `SessionHub` dostają `reply()` zamiast stałego `maxTokens`; `StreamOptions.thinking` nadpisuje ustawienie adaptera.
- **Nowe eventy rozmowy `reply.done { messageId, bot, usage?, cut? }` i `reply.removed { messageId }`**, nowa wiadomość WS `reply.retry`. `usage` i `cut` są też w `meta` wiadomości, więc licznik i notka o ucięciu przeżywają przeładowanie.
- `ModelCaps` ma `maxOut` i `thinking`; modele Claude mają kontekst 1M i odpowiedź do 128k (było wpisane 200k), także gdy zapisany wybór modelu powstał ze starą liczbą. Mock liczy zużycie na oko i respektuje limit. Makieta: `design/mockups/token-menu.html`.

## 2026-12-12 — plan z milestone'ami w wątku zamiast panelu obok

- Karta planu z etapami (`cards.js`, `planHtml`) żyje w wątku pod wiadomością sima: nagłówek, lista etapów i na dole wiersz z bieżącym krokiem; klik w ten wiersz rozwija kroki pod nim (w dół), klik w tytuł etapu — wymagania. Po końcu zwija się do nagłówka. Panel obok (work) nie otwiera się dla takich planów — także przy `task.waiting`; zgoda pojawia się pod krokiem, który na nią czeka. Pozostałe karty (pojedyncze narzędzia, stary plan) działają jak dotąd.
- Karta samego terminala nie przejmuje już panelu obok otwartego przez wcześniejszą kartę (wcześniej ten sam terminal był raz w wątku, raz w panelu).
- Kontrakt eventów bez zmian (`plan.*`, `milestone.*`, `unit.*`, `req.verdict`, `data.produced`); zmienia się tylko widok. Stary widok etapów (`milestonesHtml`, style `.ms*`) usunięty. Makiety: `design/mockups/milestones-simple.html` (wdrożona), `design/mockups/milestones-under-chat.html` (wcześniejsza wersja-drzewo).

## 2026-12-12 — wspólny korzeń plików i obserwowanie zmian

- **Jeden korzeń plików na rozmowę**: panel plików, upload, `files.*` i `@[ścieżka]` patrzą na miejsce pracy terminala (`viewPlace().dir`) — folder rozmowy albo własny folder usera. Wcześniej zawsze na `<data>/sessions/<id>/files`, więc po wyborze własnego folderu panel i `files.*` nie widziały tego, co terminal.
- `GET /api/sessions/:id/files` zwraca dodatkowo `place`; mutacje (`POST …/files`, `mkdir`, `move`, `delete`, `open`) działają na korzeniu. `cleanRel` nie przerabia już nazw (kropka na początku, `[ ]`); zapis przez dowiązanie poza korzeń jest odrzucany (`guardWrite`). Spis rekurencyjny nie wchodzi do `node_modules`, `.git`, `.venv` itp.
- Załącznik z pola wiadomości trafia do folderu otwartego w panelu (`&dir=`). Załączniki sprzed zmiany miejsca są dalej czytane z folderu rozmowy.
- **Nowy event rozmowy i wiadomość WS `files.changed { dirs, all?, reset? }`** — `apps/chat/src/watch.ts` obserwuje korzeń (`fs.watch` rekurencyjnie) dla rozmów z klientem WS; `reset` po zmianie miejsca pracy. Panel odświeża się na żywo; dotychczasowe odświeżenia ze zdarzeń zostają jako zapas.
- Karta terminala: chipy „zmienione” otwierają panel plików także we własnym folderze.

## 2026-12-11 — podgląd plików terminala po HTTP

- Nowy port w procesie chatu: `QWE_PREVIEW_PORT` (domyślnie port chatu + 80) — `apps/chat/src/preview.ts` wystawia miejsce pracy terminala jako `http://127.0.0.1:<port>/<rozmowa>/<ścieżka>` (tylko odczyt, tylko loopback, osobny origin). Powód: serwer w kontenerze nie ma sieci, a przeglądarka sima nie otwiera `file:` ani `data:`.
- Adres idzie do sima w wyniku `process.exec` (linia `PODGLĄD:`); chat zostawia go w `<data>/sandbox/preview.json`. `GET /api/sessions/:id/terminal` zwraca `preview`; karta terminala linkuje zmienione pliki `.html`.

## 2026-12-11 — terminal sima działa w piaskownicy, miejsce pracy wybiera user

- `process.exec` / `observe` / `terminate` nie uruchamiają już powłoki na komputerze usera: plugin `process` jest cienką warstwą nad klientem `@qwe/sandbox`, a polecenie idzie do kontenera rozmowy. `ProcessManager` usunięty; polecenia w tle żyją w kontenerze, niezależnie od agenta.
- **Miejsce pracy**: `/workspace` to folder plików rozmowy albo folder wskazany przez usera. Wybór w `<data>/sessions/<id>/sandbox/place.json` — zapisuje chat (`GET`/`PUT /api/sessions/:id/terminal`), czyta daemon i plugin. API daemona dalej nie przyjmuje ścieżek hosta. Kontener ma etykietę `qwe.sandbox.root`; zmiana miejsca stawia go od nowa.
- **Zgoda zależy od miejsca**: folder rozmowy — bez pytania, własny folder — przed każdym poleceniem; rozmowa może to zmienić (`ask`). `QWE_PROCESS_CONFIRM` ma nową wartość domyślną `auto` (było `always`).
- Nowe eventy `process.output` (wyjście na żywo, niezapisywane) i `process.unavailable`; `process.started` / `denied` niosą `place`, `process.exited` — `output`, `truncated`, `outputBytes`, `changed`. Nowe statusy narzędzia: `lost`, `unavailable`.
- Nowe endpointy chatu: `GET /api/sessions/:id/runs/:run/log`, `POST /api/sessions/:id/runs/:run/stop`. `@qwe/chat` zależy od `@qwe/sandbox`.
- UI: karta terminala na polecenie w wątku, bez panelu obok (blok terminala ze strumieniem, zmienione pliki, „Stop”) i plakietka miejsca pracy pod polem wiadomości (`terminal.js`).

## 2026-12-11 — daemon piaskownicy (`qwe-sandboxd`)

- Nowy proces: `apps/sandbox` — daemon, który każdej rozmowie stawia kontener Dockera (bez sieci, bez roota, rootfs tylko do odczytu, limity) z jej folderem plików jako `/workspace` i uruchamia w nim polecenia. Odłączony od chatu i agenta; stan w Dockerze i na dysku, więc restart któregokolwiek procesu niczego nie gubi.
- Nowy kanał: HTTP po gnieździe unixowym `<data>/sandbox/sandboxd.sock`; klient `@qwe/sandbox`, komendy `qwe sandbox …`, obraz `qwe/sandbox:1`.
- Nowe foldery rozmowy: `<data>/sessions/<id>/sandbox/` (opisy przebiegów) i `sandbox/io/` (polecenie, log, kod wyjścia).
- Folder plików rozmowy stał się miejscem, w którym pisze kod z piaskownicy: `files.*` i panel plików pomijają dowiązania wskazujące poza folder.
- Na razie sama infrastruktura — sim nie ma narzędzia, które jej używa.
## 2026-12-11 — terminal (`process.exec`) ze zgodą usera i odmowa w `waitForUser`

- Nowa capability `process` (`plugins/process`): `process.exec`, `process.observe`, `process.terminate` — polecenia powłoki na komputerze usera jako proste narzędzia sima (bez własnej pętli). Wynik: status, kod wyjścia, stdout, stderr; proces dłuższy niż `wait` działa dalej w tle. Katalog domyślny = folder plików rozmowy. Zob. [process.exec](/capabilities/process/).
- Każde `process.exec` czeka na zgodę: karta pokazuje całe polecenie (`meta.code`) i przyciski „Zezwól” / „Odrzuć”.
- **Odmowa to nie anulowanie.** Nowa operacja sterująca `deny` (`POST /api/tasks/:id/deny`, WS `control` z `op: "deny"`, `AgentRuntime.deny()`): `waitForUser` rzuca `UserDenied` (nowy eksport `@qwe/core`), task wraca do `running`, `task.resumed` niesie `denied: true`. Narzędzie, które nie łapie `UserDenied`, kończy się zwykłym błędem narzędzia. „Odrzuć” pokazuje się tylko przy `meta.deny: true` — `computer.run` i MCP bez zmian.
- Nowe eventy `process.started`, `process.exited`, `process.denied` (zapisywane w SQLite). Nowe env `QWE_PROCESS_CONFIRM`, `QWE_PROCESS_MAX_LIFE_S`, `QWE_PROCESS_OUTPUT_CHARS`.
- `process` jest na liście capability do włączenia na stronie sima; nowe simy nie mają go domyślnie. Agent ładuje capability przy starcie, więc po włączeniu potrzebny restart agenta.

## 2026-12-06 — dane jako JSON i „done” z niepotwierdzonymi

- Sloty danych `<web>` i `<browser>`: lista → tablica JSON (`DATA_RULE`, `dataValue()` w `@qwe/core`), nic nie ma → `[]`. `isEmptyData` przy slocie z `json` patrzy tylko na JSON — „Nie znaleziono nowych filmów” jako tekst przy `[]` nie odpala już `run-if`. `data.produced` dostał `items`.
- Evaluate: `done` z wymaganiami `?` → linia `NIEPOTWIERDZONE (?)` w raporcie dla sima i `plan.completed.unconfirmed`; UI pokazuje je przy ocenie planu.

## 2026-12-06 — narzędzie czy z głowy (mniej nadgorliwego weba)

- `prompts/system.md`: zamiast „czego nie wiesz na pewno (…fakty…) → narzędzie” reguła „Narzędzie czy z głowy”: zmienne i zewnętrzne rzeczy → narzędzie, wiedza stała i pewna → z głowy, niepewny detal oznaczony w odpowiedzi, plik od usera to materiał, web „dla pewności” tylko na prośbę o źródła albo przy kosztownej pomyłce. Powód: rozpiska symboliki kart z pliku odpaliła `<web>` dla każdej karty, a raport wniósł błędy.
- Understand `DALEJ` przy `ready`: najpierw „odpowiadaj od razu, bez narzędzi”, jeśli wystarczy wiedza i materiał, dopiero potem „zaplanuj”.
- Opis `<web>` i sekcja planu: „wynik ma być udowodniony” → „fakt zmienny lub sporny do potwierdzenia źródłem”; weryfikacja wąska (jedno konkretne twierdzenie).

## 2026-12-06 — Stop dla zadań i sprzątanie przerwanych tasków

- Przycisk Stop w composerze pokazuje się też wtedy, gdy w rozmowie trwa zadanie agenta (subagent `<web>`, przeglądarka, komputer), i anuluje je (`control cancel`). Esc dalej tylko ucisza simy.
- `GET /api/sessions/:id` najpierw domyka taski bez eventu końcowego (`apps/chat/src/reconcile.ts`, nowe `AgentLink.taskState()`): nieznane agentowi albo sprzed startu chatu przy niedostępnym agencie → `task.failed` z `interrupted: true`. Karta po wyłączeniu serwera w trakcie zadania nie wisi już jako „pracuje”.

## 2026-12-06 — plan z milestone'ami w prompcie sima, karty etapów (F5)

- Milestone'y są **domyślnie sekwencyjne**: parser daje milestone'owi bez `after` zależność od poprzedniego (`after: ["m1"]` w `plan.started`). `after="…"` i gołe `parallel` to wyłączają. Padnięty poprzedni → następne `skipped` (dependency).
- Prompt sima (`apps/chat/prompts/system.md`) uczy: `<understand />` → plan z milestone'ami → odpowiedź według `EVALUATE`. Stary `<plan>` zostaje w promptcie tylko do mieszania narzędzi lokalnych z innymi.
- `browser` trafił do `plugins/computer/capability.yaml` — sim widzi go w `{{TOOLS}}` obok `computer.run` (podział: run w planie i z danymi vs zwykłe zadanie / desktop).
- UI: karty etapów z `milestone.*`, `req.verdict`, `data.produced`, `plan.completed|failed` (ocena). Mock: „etap / milestone” → plan web → browser → web.query z `run-if`.
- Poprawka UI: karta `partial` nie zmienia się już w „błąd” po `tool.result` z chatu.

## 2026-12-06 — `<browser>` jako run i understand dla wykonawców (F4)

- Nowe narzędzie `browser` w capability `computer`: `computer.run` w przeglądarce na kontrakcie runu — `<req>` → etapy z dowodem → `ToolResult.reqs`, `<data id>` → `"done".data` decydenta → `ToolResult.out` (+ sekcja `DANE` w raporcie, `data.slots`). Jeszcze bez wpisu w `capability.yaml` (sim go nie widzi do czasu promptu z milestone'ami).
- `TaskUnderstanding` z fazy understand idzie z chatu z każdym taskiem (`POST /api/tasks { understanding }`) → `Task.understanding` → nowe pole `ToolCallContext.understanding`. `computer.run`, `browser` i `web` budują kontekst przez wspólne `subagentContext()` / `understandingBrief()` (`@qwe/core`); `splitRunGoal()` zastępuje parser `<req>`/`<data>` z `<web>`.
- Parser `<nativeapi>` i lexer: cudzysłów bez escapowania w środku wartości atrybutu nie zamyka jej (model pisał `context="… "QUAK" …"` i tag rozsypywał się na osobne narzędzia `done_when`).

## 2026-12-06 — faza understand (`<understand />`, F3)

- Nowe lokalne narzędzie chatu `understand` (`apps/chat/src/understand.ts`, prompt `prompts/understand.md`): prośba usera w całości, rozmowa, pamięć, umiejętności sima i pliki rozmowy → jedno wywołanie `llm.json` → `TaskUnderstanding` (kontrakt w `@qwe/core`, `loop.ts`). Sim dostaje `<nativeresult name="understand" status="ready|needs_clarification|ambiguous">` z linią `DALEJ` (planuj / pytaj).
- `tool.result` niesie `understanding` (WS i zapis w historii); karta lokalna „rozumiem zadanie” w wątku. Pierwszy selftest chatu (`pnpm --filter @qwe/chat test`).

## 2026-12-06 — computer.run bez dosłownych cytatów

- Etap `info` zalicza słowo decydenta z odczytaną wartością (`value` w `stage_done` i w `stages` przy `done`), także gdy informacja jest tylko na zrzucie. Znikają: `proof_quote`, `quote` w `stages`, sprawdzanie cytatu w tekście strony, sekcja `DOWODY Z EKRANU` w raporcie i status „? niepotwierdzone” dla informacji.
- Powód: na stronie produktu decydent miał cenę już w pierwszym kroku (zrzut, notatka), ale nie mógł zaliczyć etapu bez dosłownego fragmentu tekstu — przewijał i klikał w kółko, aż do „6 kroków bez postępu”. Etapy `action` dalej wymagają kroku, który zmienił stronę.

## 2026-12-06 — computer.run czeka na ładowanie zamiast przewijać

- Obserwacja przeglądarki wykrywa ładowanie w widoku (szkielet, spinner, pasek bez wartości, `aria-busy`, animacja w nieskończoność) i czeka do 4 s, zanim przeczyta stronę. Nowe pole `Observation.loading` i hinty `LOADING` / `LOADING_STUCK`.
- Executor przy hincie `LOADING` zamienia `scroll` decydenta na `wait` 2 s. Powód: na stronie produktu (Botland) cena dochodziła pod szkieletem po reszcie strony — tekst był czytany za wcześnie, bot przewijał w kółko i kończył „6 kroków bez postępu”.

## 2026-12-06 — lista kroków subagenta w UI

- Nowy moduł `public/ui/steps.js`: prosta, rozwijana lista kroków (shimmer na bieżącym, treść w polu z przewijaniem) — wzór dla pętli subagentów. Pierwszy użytkownik: `<web>`; w wątku zostaje jedna linia z shimmerem, która otwiera panel.
- Eventy `<web>` niosą teraz `name: "web"` i treść do pokazania: `web.search` ma `step` / `skipped` / `error`, `web.read` — `step`, `title`, `text` (podgląd 6000 znaków), `web.completed` — `result`, pełne `reqs[]` i `data`. `web.step`, `web.search`, `web.read` są zapisywane w SQLite (lista odtwarza się z historii).
- Poprawka w subagencie: przeczytanie strony nie nadpisuje już treści z wyszukiwarki dla tego samego adresu (cytat z fragmentu wyszukiwania dalej się weryfikuje).
- Tryb `--mock`: „zbadaj …” / „ustal …” → `<web>` z dwoma wymaganiami i slotem; atrapa decydenta robi szukanie → czytanie → wynik.

## 2026-12-06 — subagent `<web>` (F2)

- Capability `web` dostaje drugie narzędzie: `web` (tag bez kropki = run). Pętla: decydent (LLM, JSON) → `search` / `read` / `done` / `fail`. Wymagania weryfikowane w kodzie: `met` tylko z cytatem, który dosłownie występuje w pobranej treści. Oddaje `ToolResult.out` (sloty `<data>`) i `ToolResult.reqs` (werdykty z dowodem) — pierwszy unit, z którym milestone może być `achieved` z potwierdzonymi wymaganiami.
- Działa też jako direct call: `<req>` / `<done_when>` / `<data>` w treści tagu. Opis w `capability.yaml`, więc sim widzi `<web>` w swoich narzędziach.
- Nowe eventy `web.step`, `web.search`, `web.read`; `web.started` / `web.completed` z `mode: "agent"`. Nowe env `QWE_WEB_MODEL`, `QWE_WEB_MAX_STEPS`. Plugin ma własne testy (`pnpm --filter @qwe/plugin-web test`).

## 2026-12-06 — plan z milestone'ami (pętla understand → plan → act → observe → evaluate, F0–F1)

- Nowy rodzaj bloku `<nativeapi>`: `{ kind: "milestones" }` — `<milestone>` z unitami (call = narzędzie, run = subagent), `<data id>`, `<req id kind>`, `data-in`, `after`, `run-if`. Parser na nowym lexerze (`core/lexer.ts`), kontrakty w `core/loop.ts`, walidacja + executor + raport w `core/milestones.ts`. Projekt: `design/agent-loop.md`.
- Agent server wykonuje `kind: "milestones"` (`runMilestones`): walidacja z nazwami narzędzi runtime, zły plan → `<nativeresult eval="replan" error="invalid_plan">` zamiast błędu taska. `task.result` niesie `state` (observe) i `report` (gotowy `<nativeresult>`); chat oddaje `report` simowi.
- Kontrakt capability: `ToolResult.out` (sloty danych), `ToolResult.reqs` (werdykty wymagań), `ToolCallContext.unit`.
- Nowe eventy: `plan.invalid`, `milestone.*`, `unit.*`, `req.verdict`, `data.produced` (zapisywane w SQLite jak `plan.*`). Karty i widget pokazują unity jak kroki planu.
- Stary `<plan>` bez zmian (zostaje dla kompatybilności i planów z lokalnymi narzędziami). Prompt sima jeszcze nie uczy milestone'ów.

## 2026-11-29 — scena głosowa dla wielu simów

- Głos + co najmniej dwa simy w rozmowie → panel głosu pokazuje scenę (`public/ui/stage.js`): kafelek na sima, pierścień mówiącego, plakietka z bieżącym narzędziem, napis na żywo. Kropka zostaje mała w rogu jako znak mikrofonu. Tylko UI — eventy i kontrakt WS bez zmian. Rozmowa 1:1 dalej z kropką.

## 2026-11-29 — plan mieszany, obrazy na kartach, pamięć raz na przebieg

- Plan łączący narzędzia agenta z lokalnymi (`mcp.*` + `camera.look` / `files.*`) wykonuje się krok po kroku w chat serverze (`runMixedPlan()`); wcześniej lokalny krok kończył się błędem po stronie agenta.
- `tool.result` niesie `shots` (id obrazów z wyniku) — karta w wątku pokazuje miniaturę i pełny obraz. Karty narzędzi bez zadania agenta (`camera.look`, `files.*`) reagują na klik także wtedy, gdy nie są ostatnie.
- Pamięć (fakty o userze, notatki sima) zapisuje się raz na przebieg kolejki — wiadomość usera plus cały łańcuch simów — a nie po każdej wypowiedzi.

## 2026-11-28 — budżet narzędzi zamiast sztywnego limitu 3

- `MAX_HOPS = 3` zastąpione budżetem: 8 wywołań w zwykłej wypowiedzi, 30 przy `@sim.task`, pole workflow `workflows.tools` (do 200 = „Do Stopu”). Stałe `TOOLS_DEFAULT`, `TOOLS_TASK`, `TOOLS_MAX` w `store.ts`.
- Nowy event `tools.limit { bot, limit }` i WS `{ t: "tools.continue", bot }` — linia „Kontynuuj” w wątku; REST workflowów przyjmuje `tools`, `/api/config` zwraca `tools: { default, task, max }`.
- Obrazy z narzędzi (`meta.shots`) zostają w kontekście także po kolejnej wiadomości usera; wygasają po 10 minutach.

## 2026-11-28 — kamera z telefonu (`camera.look`)

- Nowy, opcjonalny **serwer kamery** w procesie chat servera: HTTPS na `QWE_CAM_PORT` (3443), widoczny w sieci lokalnej, tylko z tokenem; wstaje po włączeniu kamery w UI. Chat server zostaje na `127.0.0.1`.
- Telefon (`/cam`) wysyła klatki JPEG; Simbot trzyma ostatnią w pamięci. Nowe endpointy `GET/POST /api/camera`, `GET /api/camera/frame`.
- Nowe lokalne narzędzie simów `camera.look` — świeża klatka trafia do modelu torem `meta.shots`.
- Nowa zależność `qrcode` (kod QR z adresem strony).

## 2026-11-28 — obrazy z wyników MCP trafiają do modelu

- Blok `image` w wyniku narzędzia MCP był dotąd tylko pokazywany userowi. Teraz chat server zapisuje id obrazów przy wiadomości `tool` (`meta.shots`, z `data.images` wyniku) i dokłada je do promptu w następnym kroku — ostatnie 4 w turze, tylko dla modeli z vision.
- Bez nowych endpointów i eventów; `BotRunnerOptions.shotsDir` = `<data>/screenshots`.

## 2026-11-28 — pole wiadomości z plakietkami

- `public/ui/editor.js`: `textarea` zastąpione edytorem `contenteditable` z atomowymi plakietkami (sim z awatarem, Ty, plik, folder). Format wysyłki (WS `text`) bez zmian — edytor serializuje plakietki do `@nazwa` / `@[ścieżka]`.
- `mentions.js` wstawia plakietki; ręcznie wpisane i wklejone wzmianki też się zamieniają; kopiowanie daje tekst.
- Przycisk wysyłania chowa się przy pustym, nieaktywnym polu; chip „Odpowiada” bliżej ramki; pod polem krótka podpowiedź bez składni.
- Strony docsów: [UI](/components/ui/), [Mentions](/contracts/mentions/). Analiza: `design/composer-ux.md`.

## 2026-11-28 — wzmianki jako dane (`meta.mentions`, `<mention>`)

- Core: `markMentions()` (simy, user, pliki, foldery; zawołany vs `ref`) i `tagMentions()` → `<mention sim|user|file|folder="…">`; typy `MentionMark`, `MentionKind`.
- Chat: `meta.mentions` przy wiadomościach usera i simów (`Session.mark()`, `BotRunnerOptions.mark`); historia dla modelu z `<mention>` w cudzych wiadomościach; `to` w `<msg>` z wzmianek. Eventy `user.text` i `assistant.message` niosą `mentions`.
- UI: pigułki z `meta.mentions` po pozycjach (`holdMarks` / `fillMarks`) — `@` w kodzie i cudzysłowie zostaje tekstem, sim tylko wspomniany bez pigułki.
- Strony docsów: [Mentions](/contracts/mentions/), [WS](/api/chat-ws/), [UI](/components/ui/).

## 2026-11-28 — limit łańcucha jako pole workflow

- Kolumna `workflows.chain` (`null` = domyślnie 3, `CHAIN_MAX` = 100 = „Do Stopu”) zamiast linii `łańcuch:` w treści; migracja przenosi stare linie do pola i wycina je z tekstu. `chainLimitOf()` usunięte.
- REST: `POST/PATCH /api/workflows` przyjmują `chain`; `/api/config` zwraca `workflows[].chain` i `chain: { default, max }`.
- UI: w edytorze workflow przełącznik „simy wołają się bez Ciebie”: 3 · 10 · 30 · Do Stopu (z opisem pod spodem); plakietka „↻ …” na liście workflowów.
- Strony docsów: [Mentions](/contracts/mentions/), [REST](/api/chat-rest/), [Pojęcia](/overview/concepts/), [Cykl życia](/architecture/lifecycle/).

## 2026-11-28 — Simbot.app (electron-builder)

- `apps/desktop/scripts/stage.mjs`: runtime dla paczki (esbuild, układ jak w monorepo, playwright, helper, simy z `examples/`); electron-builder w `apps/desktop/package.json`; skróty `pnpm app`, `pnpm app:dmg`.
- Spakowana aplikacja: `ROOT` = `Resources/runtime`, chat i agent na binarce Simbota w trybie Node (`ELECTRON_RUN_AS_NODE`), PATH z Homebrew.
- Serwery MCP startują w domu usera (`QWE_HOME`), nie w katalogu kodu; `qwe home import` dopisuje `cwd` = repo serwerom ze ścieżkami względnymi.
- Zamknięcie aplikacji: po zatrzymaniu chatu `app.exit(0)` (drugie `app.quit()` w `will-quit` Electron 45 ignorował — proces wisiał).
- Strony docsów: [Desktop](/components/desktop/), [CLI](/components/cli/), [Konfiguracja](/development/configuration/).

## 2026-11-28 — klucze API w pęku kluczy, powitanie Simbot.app

- `apps/desktop/src/secrets.js`: klucze szyfrowane `safeStorage` (async API) w `userData/secrets.json`; Electron wkłada je do env chatu przed startem, zmiana = restart chatu i przeładowanie okien.
- Nowe IPC (invoke, tylko z okna głównego): `secrets:status|test|set`, `perms:status|request`; kanał `qwe:keys`. `window.qwe.secrets` / `window.qwe.perms`.
- UI: `welcome.js` — powitanie (klucz Anthropic sprawdzany od razu, opcjonalne klucze, zgody macOS) i „Klucze API” w menu. Menu aplikacji: Klucze API…, Pokaż dane w Finderze.
- Strony docsów: [Desktop](/components/desktop/), [Desktop API](/api/desktop/), [UI](/components/ui/), [CLI](/components/cli/), [Konfiguracja](/development/configuration/).

## 2026-11-28 — dom usera poza repo (`QWE_HOME`)

- Rozdzielone korzenie: `REPO_ROOT` (kod) i `QWE_HOME` (dane, simy, `.env`). W repo bez zmian; spakowany Simbot.app ustawia `~/Library/Application Support/simbot`.
- `ensureHome()`: pierwszy start w nowym domu zakłada `data/` i kopiuje domyślne simy, nie nadpisując istniejących. `QWE_AGENT_DIR` domyślnie podąża za `QWE_AGENTS_DIR`.
- CLI: `qwe home`, `qwe home import [--to] [--force]`; `pnpm qwe …` nie gubi już komendy przez doklejone `--`.
- Strony docsów: [Konfiguracja](/development/configuration/), [Dane](/architecture/data/).

## 2026-11-28 — Stop i limit łańcucha z workflow

- **Stop**: przycisk wysyłania zamienia się w Stop, gdy simy myślą/mówią (pole puste). `interrupt` (Stop/Esc) kończy teraz też łańcuch sim→sim; nowa wiadomość usera kończy łańcuch po bieżącej wypowiedzi.
- **Limit łańcucha z workflow**: `łańcuch: N` / `łańcuch: bez limitu` (bezpiecznik 100), domyślnie 3 (`chainLimitOf()` w `session.ts`, zamiast `MAX_CHAIN`).
- Nowy event `chain.limit { hops, limit, next, by }` i WS `{ t: "chain.continue" }` — linia „simy wymieniły N wiadomości bez Ciebie · Kontynuuj”.
- Strony docsów: [Mentions](/contracts/mentions/), [WS](/api/chat-ws/), [Eventy](/events/), [Pojęcia](/overview/concepts/).

## 2026-11-27 — `<msg from to>` w prompcie, sim woła tylko @ na początku zdania

- **Historia pokoju w znacznikach**: wiadomości usera i innych simów idą do modelu jako `<msg from="…" to="…">` zamiast `@nazwa: …`; `to` liczy aplikacja (u usera `meta.to` zapisane przy wiadomości). Nowa opcja `BotRunnerOptions.room`.
- **Sim woła sima tylko `@nazwa` otwierającą zdanie/linię** (`Mention.opens`); w środku zdania to wzmianka. Wcześniej „napisał @sima” wywoływał Simę.
- **Cudzysłów nie woła**: `„@sima → @ksiegowy”` maskowane w `maskQuoted()` (core i podgląd chipa w UI).
- **Głos**: `voiceAddress()` — „Księgowy, …”, „hej Simo, …” woła sima bez @.
- UI: kolejne zmiany prowadzącego z rzędu zwijają się w jedną linię „@a → @b · prowadzi”.
- Strony docsów: [Mentions](/contracts/mentions/), [Cykl życia](/architecture/lifecycle/).

## 2026-11-27 — prowadzący rozmowy, @ w kodzie nie woła

- **Prowadzący przyklejony**: `@sim` od usera zmienia prowadzącego (`members[0]`, `Session.setLead()`), kolejne wiadomości bez @ idą do niego. Sim wołający sima go nie zmienia. Dodany przez usera sim od razu prowadzi.
- WS `{ t: "lead", bot }`; `session.members` niesie `lead` i `prev`; `Targets.defaulted`.
- **`@` w `kodzie`, bloku ``` i cytacie `>` nie woła** (`maskQuoted()` w `packages/core/src/mentions.ts`, test regresji w selftest). Prompt rozmowy: `@nazwa` tylko, gdy sim ma odpowiedzieć.
- UI: chip „Odpowiada: @sim” nad polem (podgląd przed wysłaniem, wybór, ×), linie „@sima → @ksiegowy · prowadzi” w wątku, wzmianki w kolorze sima.
- Strony docsów: [Mentions](/contracts/mentions/), [WS](/api/chat-ws/), [UI](/components/ui/).

## 2026-11-27 — panel plików, @[ścieżka], @sim przejmuje rozmowę

- **Panel plików rozmowy** (`public/ui/files.js`): przełącznik w nagłówku obok ⋮, prawa kolumna (współdzielona z panelem komputera). Folder rozmowy ma teraz **podfoldery**; nazwy plików w API, `meta` i narzędziach to ścieżki względne.
- REST: `GET /api/sessions/:id/files` zwraca `{ dir, entries[] }` (`?dir=`, `?all=1`) zamiast `{ dir, files[] }`; upload przyjmuje `&dir=`; nowe `POST …/files/mkdir`, `…/move`, `…/delete`; `…/open` przyjmuje `{ path }`. PDF serwowany bez `CSP: sandbox`.
- **`@[ścieżka]`** w wiadomości usera: plik albo cały folder idzie do tej tury (`meta.scope`, ten sam budżet co załączniki). `files.list` przyjmuje podfolder. Plan z samych lokalnych narzędzi wykonuje się w chat serverze.
- **@sim spoza rozmowy od usera przejmuje rozmowę**: `resolveTargets({ adopt: true })` → `joined`, `Session.takeOver()` (Sima wychodzi, `session.members` z `joined` i `left`). Przycisk „Dodaj sima” w nagłówku i dialog „obok / zamiast Simy” usunięte.
- Obrazy zmniejszane do 1568 px (było 1600).
- Strony docsów: [Pliki rozmowy](/capabilities/files/), [Mentions](/contracts/mentions/), [REST](/api/chat-rest/), [UI](/components/ui/), [Chat](/components/chat/).

## 2026-11-27 — modele lokalne (Ollama) i pliki rozmowy

- **Wybór modeli w UI**: przycisk pod polem wiadomości. Jeden model do wszystkiego, opcjonalnie osobny do narzędzi (podmenu). Dostawcy: Claude i **Ollama** (`packages/core/src/ollama.ts`): status, start serwera, lista modeli z capabilities (`/api/show`: vision, kontekst), pobieranie z postępem.
- `createLlm()` zwraca `SwitchableLlm` (`caps()`, `select()`, `selection()`); `LlmAdapter.caps?()` mówi, czy model slotu widzi obrazy. Wybór w `settings["llm"]`, nowe endpointy `GET/PUT /api/llm`, `POST /api/llm/ollama/start|pull` (chat) i `GET/POST /api/llm` (agent); agent dostaje wybór też w env `QWE_LLM`. Nowe env: `QWE_OLLAMA_URL`, `QWE_OLLAMA_NUM_CTX`.
- computer: model narzędzi bez vision → decydent i planner bez zrzutu, tryb desktop zwraca błąd zamiast działać na ślepo.
- **Pliki rozmowy**: folder `<data>/sessions/<id>/files`, endpointy `/api/sessions/:id/files…`, WS `text` z `files[]`, `Turn.parts` z `Media` (obraz / PDF). Pliki w treści tylko w turze, w której przyszły (budżet tokenów), potem odnośniki. Nowe lokalne narzędzia `files.list`, `files.read`, `files.look`.
- UI: drop-zone, wklejanie, pasek miniatur nad polem, miniatury w dymku, „Otwórz folder plików” w menu rozmowy.
- Strony docsów: [Core](/components/core/), [Chat](/components/chat/), [UI](/components/ui/), [Pliki rozmowy](/capabilities/files/), [REST](/api/chat-rest/), [WS](/api/chat-ws/), [Agent API](/api/agent/), [Konfiguracja](/development/configuration/), [Dane](/architecture/data/).

## 2026-11-24 — computer: status mówi prawdę (faza 2)

Druga powtórka testów: na leafly etap „Filtr ustawiony” zaliczył się sam, bo planner dał mu warunek „adres zawiera /strains”, a raport twierdził, że filtr został użyty. Na xkcd etap „opis odczytany” zaliczył sam adres.

- **Typy etapów** (`Stage.kind`: `state` / `action` / `info`) i dowód zależny od typu: warunek na adres/tekst, krok zmieniający stronę, dosłowny cytat z tekstu strony. Warunek `check` działa już tylko dla `state`.
- **Weryfikacja `done`** w kodzie (event `computer.verify`): decydent rozlicza etapy w polu `stages`, executor sprawdza dowody. Braki → jedno podejście naprawcze (do 8 kroków), potem `partial` z listą. Status `ok` nie zależy już od słowa decydenta. Tylko przeglądarka.
- Nowe statusy etapu: `unmet` (obok `done`, `unconfirmed`); `computer.stage` niesie `kind`, `by`, `why`. `computer.completed` może mieć `status: partial` i `unmet[]`.
- **Raport**: sekcje `WYMAGANIA` (zamiast `PLAN`) i `DOWODY Z EKRANU`; `NIE ZADZIAŁAŁO` opisane jako potknięcia wykonawcy; `ToolResult.data.requirements`.
- **`<done_when>`** w treści `computer.run`: kryteria od sima, których planner nie może pominąć (`splitGoal`, `PlannerInput.required`, `Stage.req`). Opis w `capability.yaml`.
- Pamięć simów: reguła, że z potknięć wykonawcy nie zapisuje się nauczek o stronie (`apps/chat/src/bots.ts`).
- UI: `⚠ częściowo · N/M wymagań` zamiast „błąd”, weryfikacja w przebiegu; chat zapisuje `computer.verify`.
- Strony docsów: [Computer](/capabilities/computer/), [Eventy](/events/), [Testy](/development/testing/), [UI](/components/ui/).

## 2026-11-24 — computer: ramki, nowe karty i poprawki po powtórce testów

Powtórka trzech zadań po fazie 1: xkcd w 2 krokach, leafly bez fałszywego błędu, joemonster dalej z kłopotem. Z eventów i zrzutów: klik `click_at` trafił w „Zamknij X” i zamknął reklamę, a efekt akcji brzmiał „bez zmian”.

- **Ramki**: elementy z widocznych iframe'ów są na liście jako `[1001…]` (`PageElement.frame`); `click`, `type` i `hover` działają na nich po numerze, także między originami. `click_at` mówi, w co trafił wewnątrz ramki.
- **Nowe karty**: karta otwarta przez akcję executora jest zamykana i zgłaszana w efekcie akcji (`BrowserRuntime.takePopups`).
- **Efekt akcji** widzi nakładkę: „NAKŁADKA ZNIKNĘŁA” / „nakładka DALEJ zasłania N%”. Co najmniej 250 ms oddechu po akcji klikającej, bo skutek bywa spóźniony.
- Warunek etapu prawdziwy już w chwili planowania odpada (replan dał `text_contains: "serenad"` na stronie, na której to słowo już było, i etap „treść odczytana” zaliczył się sam).
- Błąd kliku rozróżnia reklamę od elementu z listy leżącego na wierzchu („kliknij [26]”).
- Czat: „N kroków” w podsumowaniu zadania liczy akcje, nie wpisy przebiegu.
- Strony docsów: [Computer](/capabilities/computer/), [Testy](/development/testing/).

## 2026-11-24 — computer: decydent dostaje prawdziwe informacje (faza 1)

Tło i dowody: `design/computer-flow.md` + `design/computer-flow-review.md` (trzy zadania testowe: joemonster, xkcd, leafly).

- **OVERLAY mierzony próbkowaniem** (siatka 12×9, `elementFromPoint`), tylko dla warstw `fixed` / `sticky` / dialog; mały pasek to nowy hint `STICKY_BANNER`. Poprzednia wersja (2026-11-20) liczyła prostokąt kontenera: po zamknięciu reklamy na joemonster.org dalej zgłaszała „zasłania 99% ekranu” i decydent 4× klikał w miejsce po X.
- **Efekt akcji**: `computer.action` po akcji to jeden event z `outcome` i `url` (wcześniej `completed` szedł przed obserwacją, bez efektu). Przekierowanie jest nazwane wprost — na xkcd `/random` decydent 3× losował, bo widział „→ ok” i inny adres niż wpisany. `click_at` zwraca, w co trafił.
- **Etapy**: nowe pole `check` w planie (`Stage.check`) — executor zalicza etap sam z adresu / tytułu / tekstu (`computer.stage` z `auto`, `by`). Status `skipped` zastąpiony przez `unconfirmed`; koniec kaskady „wcześniejsze etapy = pominięte”.
- **Tekst obserwacji** to treść w widoku (zmienia się po przewinięciu), nie pierwsze 1800 znaków dokumentu; `Observation.fullText` dla executora; hint `ELEMENTS_TRUNCATED`; ikony bez tekstu na liście elementów.
- `CAPTCHA_SUSPECTED` tylko przy widocznym widżecie; `click` w link czeka na zmianę adresu (SPA); strona startowa poza `ODWIEDZONE`, bieżąca oznaczona „TU JESTEŚ TERAZ”.
- Chat zapisuje `computer.plan`, `computer.stage` i `computer.resumed` — plan i etapy są w panelu także po przeładowaniu rozmowy.
- Nowy test na prawdziwej przeglądarce: `pnpm --filter @qwe/plugin-computer test:browser`.
- Strony docsów: [Computer](/capabilities/computer/), [Eventy](/events/), [Testy](/development/testing/), [UI](/components/ui/).

## 2026-11-20 — computer: nakładki i najpierw zrzut

- Obserwacja wykrywa zasłonięcie: `PageElement.occluded` („zasłonięty przez div.x”) i hint `OVERLAY` z ramką warstwy. Powód: na joemonster.org decydent 4× klikał link pod pełnoekranową reklamą / banerem zgód, bo lista elementów pokazywała go jako widoczny.
- Błąd kliku niesie powód z logu Playwrighta („klik zasłonięty — `<div …>` przechwytuje kliknięcie”) zamiast „Timeout 6000ms”.
- Prompt decydenta: najpierw zrzut — nakładkę zamknij (też `click_at` w X w iframe), treści nie widać → `wait`. Reguły o celach losowych skrócone do jednej linijki; cofnięta heurystyka nagłówków z `title` w id/klasie.
- Strony docsów: [Computer](/capabilities/computer/), [Testy](/development/testing/).

## 2026-11-19 — computer: powtarzanie mimo zmian strony

- Executor wykrywa **powtarzanie**: ta sama intencja (`navigate` albo klik w link pod ten sam adres, klik w ten sam przycisk) 3× od ostatniego zrobionego etapu → `computer.loop` z opisem „powtórzone N× (strona za każdym razem się zmieniała)”, nawet gdy każda akcja zmienia stronę. Nowe strony z powtarzania nie zerują licznika braku postępu. Powód: na xkcd `/random` executor 19 kroków losował komiksy, bo każdy „nowy” adres liczył się jako postęp.
- `PageElement.tooltip`: atrybut `title` obrazka osobno od `alt` (w obserwacji `dymek(title): "…"`).
- Prompty plannera i decydenta: cel losowy = pierwsza załadowana strona.
- Strony docsów: [Computer](/capabilities/computer/), [Testy](/development/testing/).

## 2026-11-17 — sprzątanie przed publicznym repo

- `agents/` jest poza gitem: simy, ich pamięć i skille zmieniają się w trakcie rozmów. Kompletny przykład sima (plugin `pantry`, skill, spiżarnia): `examples/kucharz`.
- Domyślny sim to `sima`: `QWE_DEFAULT_AGENT=sima`, `QWE_AGENT_DIR=./agents/sima` (wcześniej `default` — folder, którego nie było; działało tylko dzięki fallbackowi).
- `.env` działa teraz dla `QWE_CTX_TRIGGER_CHARS`, `QWE_CTX_KEEP`, `QWE_RECAP_IDLE_MS` i dla skrótów desktopu (`QWE_SHORTCUT_*`) — wcześniej czytane tylko ze środowiska. Wszystkie zmienne dla usera są w `.env.example`.
- Docker: obraz runtime instaluje `plugins/skills` (wcześniej brakowało jego `package.json` przy `pnpm install`), `apps/desktop` i `apps/docs` nie trafiają do obrazu.
- Plan Electrona (`docs/electron/PREP.md`) rozpisany na [Desktop](/components/desktop/) i [Roadmapę](/status/roadmap/) i usunięty. README skrócone — szczegóły tylko w docsach.
- Portal publikowany na GitHub Pages (`.github/workflows/docs.yml`), linki działają pod ścieżką repo.
- Licencja: MIT.

## 2026-11-17 — serwery MCP

- Nowy pakiet `packages/mcp` (`@qwe/mcp`): klient Model Context Protocol bez zależności (stdio + Streamable HTTP) i `McpManager` — wiele serwerów w procesie agenta. Modele, konfiguracja i prompt w `@qwe/core` (`mcp.ts`).
- Nowe pliki danych: `data/mcp.json` (konfiguracja, pisze chat) i `data/mcp-catalog.json` (katalog narzędzi, pisze agent).
- Nowe narzędzia nativeapi: `mcp.<serwer>.<narzędzie>`, `mcp.call`, `mcp.read`, `mcp.prompt`, `mcp.tools`. Runtime agenta rozwiązuje je dynamicznie (`RuntimeOptions.dynamicTool`).
- `AgentManifest.capabilities.mcp: string[]` — które serwery widzi sim.
- Endpointy: chat `GET /api/mcp`, `PUT/DELETE /api/mcp/:name`, `POST /api/mcp/:name/reconnect` (tylko z własnego UI); agent `GET /api/mcp`, `POST /api/mcp/reload`, `POST /api/mcp/:name/reconnect`.
- Eventy: `mcp.catalog` (agent) → `mcp.status` (lobby WS).
- UI: strona „Serwery MCP” (`#mcp`), sekcja na stronie sima, karty `serwer · narzędzie`.
- Kogo dotyczy: nic do migracji; agent (`apps/agent`) ma nową zależność workspace `@qwe/mcp` → `pnpm install`.
- Strony docsów: nowa [Serwery MCP](/capabilities/mcp/); zaktualizowane [AgentManifest](/contracts/agent-manifest/), [Chat REST](/api/chat-rest/), [Agent API](/api/agent/), [Chat WS](/api/chat-ws/), [Eventy](/events/), [Dane](/architecture/data/), [Testy](/development/testing/).

## 2026-11-17 — przeglądarka i komputer rozdzielone w `computer.run`

- Planner ma osobny prompt na tryb: przeglądarka (tylko strony, bez aplikacji i fokusu) i desktop. Wspólny prompt kazał przeglądarce planować etap „Brave na wierzchu”, którego nie da się tam zaliczyć.
- Etap planu ma nowy stan `skipped`; event `computer.stage` niesie `status: done | skipped`, a `computer.started` — `mode: browser | desktop`.
- Raport: pierwsza linia `TRYB`; w `PLAN` `–` = pominięty, `✗` tylko przy statusie innym niż `ok`; notatki z drogi oznaczone jako surowe (obowiązuje `WYNIK`).
- Kontrakt sima (`apps/chat/prompts/system.md`): w przeglądarce `ok` wystarcza — sim nie prosi usera o sprawdzanie ekranu; ostrożność tylko przy `target="desktop"`. Pamięć po turze zapisuje nauczki z zakresem (przeglądarka / desktop).
- UI: zadanie w przeglądarce nazywa się „przeglądarka”, na desktopie „komputer” (karta, panel, widget).
- Kogo dotyczy: konsumentów eventów `computer.*` i parserów raportu (nowa pierwsza linia). Bez migracji i bez nowych zmiennych env.
- Strony docsów zaktualizowane: [computer.run](/capabilities/computer/), [eventy](/events/).

## 2026-11-07 — Simbot Docs

- Powstał portal dokumentacji `apps/docs` (Astro + Starlight, Mermaid, Pagefind).
- Mapa repo → docs i zasady utrzymania: [Utrzymanie docsów](/maintenance/guide/).
- `llms.txt` dla agentów.

## 2026-11-06/07 — target desktop w `computer.run`

- `computer.run target="desktop"`: `DesktopDriver` z tym samym kontraktem co przeglądarka.
- `qwe-helper` (Swift: ScreenCaptureKit, CGEvent, Accessibility) uruchamiany przez Electron.
- Desktop bridge: HTTP + token, `data/desktop-bridge.json`.
- `GUARDED_APPS`: każda akcja w Terminalu, Ustawieniach i menedżerach haseł za potwierdzeniem.
- Tray: wybór ekranu agenta i uprawnienia macOS.

## 2026-11-06 — Electron, etap 1

- Nowy pakiet `apps/desktop`: okno główne, widget (`/widget.html`), tray, skróty globalne, `window.qwe` (preload).
- Electron podpina się pod działający chat albo go startuje; quit sprząta chat → agent → Chromium.
- `CONFIRM_ACTION` niesie `details` (dane do karty potwierdzenia, przepisane z ekranu).
- Baseline: kopia `qwe` sprzed migracji (`4444e3c`).

## Szablon wpisu

```md
## RRRR-MM-DD — krótki tytuł

- Co się zmieniło (proces / kanał / kontrakt / capability / event).
- Kogo dotyczy i co trzeba zrobić (migracja, nowa zmienna env).
- Strony docsów zaktualizowane: …
```
