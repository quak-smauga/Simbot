# TODO — pętla agenta (understand → plan → act → observe → evaluate)

Stan na 2026-12-06 (commity `f197516`, `9e92e00` i dane JSON + ocena z `?`). Osobne tickety: [`design/todo/`](todo/) — [testy i metryki](todo/testing-metrics.md), [odchudzenie promptu](todo/browser-prompt-trim.md), [`<web>` bez cytatów](todo/web-quotes.md), [drobne poprawki](todo/small-fixes.md). Punkt startowy dla nowego czatu: przeczytaj ten plik, potem `design/agent-loop.md` (projekt, fazy F0–F6, kontrakty).

## Co jest (działa, w testach)

| Faza / rzecz | Gdzie w kodzie | Docs |
|---|---|---|
| **F0** kontrakty, lexer, parser milestone'ów, walidacja | `packages/core/src/loop.ts`, `lexer.ts`, `milestones.ts`, `nativeapi.ts` | `contracts/nativeapi.md`, `components/core.md` |
| **F1** executor milestone'ów + observe + evaluate (kod) | `packages/core/src/milestones.ts` (`executeMilestones`, `milestoneReport`), `apps/agent/src/runtime.ts` (`runMilestones`) | `contracts/nativeapi.md`, `events.md` |
| **F2** subagent `<web>` (Tavily, pętla search → read → done, cytaty jako dowód) | `plugins/web/src/agent.ts`, `plugins/web/src/index.ts` | `capabilities/web.md` |
| UI kroków subagenta (lista rozwijana, shimmer, pole z przewijaniem) | `apps/chat/public/ui/steps.js`, `cards.js` (`webItems`) | `components/ui.md` |
| **F3** understand: `<understand />` → `TaskUnderstanding` | `apps/chat/src/understand.ts`, `apps/chat/prompts/understand.md`, karta w `cards.js` (`undHtml`) | `capabilities/understand.md` |
| **F4** `<browser>` jako run na `computer.run` (`<req>` → werdykty, `<data>` → `out`) | `plugins/computer/src/index.ts` (`browser`, `stageVerdicts`), `executor.ts` (`dataOut`, `trace.slots`) | `capabilities/computer.md` → „Run `<browser>`” |
| Understanding dla wykonawców (`call.understanding`) | `apps/chat/src/chat.ts` (`BotRunner.understanding`), `agent-link.ts`, `apps/agent/src/runtime.ts`, `core/milestones.ts` (`subagentContext`, `understandingBrief`, `splitRunGoal`) | `capabilities/understand.md` → „Przekazanie wykonawcom” |
| computer.run: czekanie na ładowanie (szkielet / spinner / pasek), blokada scrolla przy `LOADING` | `plugins/computer/src/observe-script.ts` (`LOADING_SRC`), `browser.ts` (`waitLoaded`), `executor.ts` | `capabilities/computer.md` |
| computer.run: etap „informacja” bez dosłownych cytatów (`value`) | `plugins/computer/src/executor.ts` (`verifyClaim`), `decider.ts` | `capabilities/computer.md` |
| **F5** milestone'y sekwencyjnie domyślnie (`parallel` / `after` wyłączają) | `packages/core/src/milestones.ts` (`parseMilestones`) | `contracts/nativeapi.md` |
| **F5** prompt sima: understand → plan z milestone'ami → odpowiedź wg `EVALUATE`; stary `<plan>` tylko do mieszania narzędzi lokalnych | `apps/chat/prompts/system.md` | `contracts/nativeapi.md` → „Prompt systemowy” |
| **F5** `browser` w `capability.yaml` (podział z `computer.run`) | `plugins/computer/capability.yaml` | `capabilities/computer.md` |
| **F5** karty etapów: status, sloty danych, checklista `req`, ocena planu; mock „na etapy” | `apps/chat/public/ui/cards.js` (`milestonesHtml`), `app.css` (`.ms*`), `packages/core/src/llm.ts` | `components/ui.md` |
| Dane JSON w slotach (`DATA_RULE`, `dataValue`, pusta lista = nic w `run-if`) i `done` z linią `NIEPOTWIERDZONE` | `packages/core/src/milestones.ts`, `plugins/web/src/agent.ts`, `plugins/computer/src/{decider,executor,index}.ts`, `cards.js` | `contracts/nativeapi.md` → „Dane ustrukturyzowane” |
| Parser: cudzysłów ASCII w wartości atrybutu nie rozsypuje tagu | `packages/core/src/nativeapi.ts` (`VAL_IN`), `lexer.ts` (`closingQuote`) | `contracts/nativeapi.md` |

Testy: `pnpm -r test` (core 25, computer 36, web 6, mcp 14, chat 8), `pnpm --filter @qwe/plugin-computer test:browser` (prawdziwy Chromium), `pnpm -r typecheck`, `pnpm docs:build`. Podgląd UI bez API: konfiguracja `chat-mock` w `.claude/launch.json` (port 3198, `QWE_MOCK=1`; mock: „zrozum / przygotuj / zaplanuj” → `<understand />`, „zbadaj / ustal” → `<web>`, „… na etapy …” → plan z milestone'ami).

## Następne kroki

### F5 — prompt sima + karty milestone'ów
- [x] Prompt sima uczy planu z milestone'ami; `browser` w `capability.yaml`; karty etapów; milestone'y sekwencyjnie.
- [ ] **Test na żywym modelu**: czy sim sam robi understand → milestone'y, czy dobrze dzieli `<browser>` / `computer.run`, czy po `replan` daje plan tylko na brakujący kawałek.
- [ ] `<browser>` w panelu: przepiąć log `computer.*` na `steps.js` (jak `<web>`) i uprościć zdublowany nagłówek panelu.

### Ustalenia z rozmowy z Simbotem (do wdrożenia przy F5 / dalej)
- [x] **Milestone'y sekwencyjnie** domyślnie; `after` i gołe `parallel` wyłączają (F5).
- [x] (częściowo) dane JSON: pusta lista = nic, więc `run-if="diff"` jest pewne. Zostaje różnica liczona w kodzie.
- [ ] **`run-if` na wartości, nie na sukcesie**: `r4.met` jest za płaskie („zidentyfikowano różnicę” to sukces także przy braku różnic). Lepiej `run-if="diff"` (dane niepuste) albo wartość wymagania. `?` (unconfirmed) nie odpala kolejnego milestone'a.
- [ ] **Weryfikacja u właściwego wykonawcy**: „nowe video wyświetla się na stronie” sprawdza `<browser>`, nie `<repo>`.
- [x] **Dane ustrukturyzowane** (bez diffu w kodzie): listy jako `[{ "title", "url", "date"? }]`, klucz = `url`, różnica = zwykły diff w kodzie, nie ocena modelu. `DataValue.json` już jest w kontrakcie; trzeba go wypełniać w `<web>` i `<browser>`.

### `<web>` + `<browser>` = jeden run z poziomem
- [ ] Jeden sandbox, drabinka eskalacji w pętli subagenta: tekst (fetch / readability) → render (Playwright, tekst z DOM) → klikanie. Wspólna sesja (cookies) między poziomami.
- [ ] O eskalacji decyduje **pętla subagenta** (widzi placeholder / brak ceny na żywo). Sim daje najwyżej poziom startowy jako podpowiedź (`level="text|render|interact"`). Budżet kroków i limit eskalacji w kodzie. W raporcie: `POZIOM: tekst → render (powód: …)`.
- [ ] `web.query` zostaje osobno jako szybkie narzędzie bez pętli.
- [x] Decyzja: `<web>` też odchodzi od wymogu cytatu → ticket [web-quotes](todo/web-quotes.md). Było: czy `<web>` też odchodzi od wymogu cytatu (w `computer.run` cytaty usunięte, bo blokowały agenta; `<web>` czyta tylko tekst, więc tam problem nie wystąpił).

### Understand — dalej
- [ ] Pętla zbierania kontekstu w understand (`memory.search`, `files.read`, maks. kilka kroków).
- [ ] Segmentacja bardzo długich promptów.
- [ ] Obserwacja z testu: understand zgadł kanał z pamięci (Simlokatorzy), a właściwy był „Apokalipsa z Kacprem” (do ustalenia ze strony). Rozważyć regułę: nie zgadywać tego, co wykonawca ustali sam ze źródła.

### Później
- [ ] `<repo>` (workspace = wybrany folder repo) i `<terminal>` (curl / wget jako zerowy poziom drabinki; zgoda w UI na każdą akcję). Pobrane pliki i zrzuty → folder sesji, workspace tylko do kodu.
- [ ] Dane między planami.
- [ ] F6: dopięcie docsów (`architecture/lifecycle.md` dla pętli).

## Znane problemy / do sprawdzenia na żywo
- `<browser>`, `call.understanding` w `<web>` i nowe czekanie na ładowanie są sprawdzone testami i atrapami, nie na prawdziwym modelu.
- computer.run na Botlandzie: nakładki (galeria, „Powiadom o dostępności”) zjadały kroki. Do powtórki po usunięciu cytatów i fixie ładowania.
- Wykrywanie ładowania to heurystyka (klasy `skeleton/shimmer/loader/spinner`, animacje w nieskończoność). Szkielet o nietypowych klasach i bez animacji przejdzie niezauważony.

## Notatki usera (nie w repo)
`agentic_loop_refactor.md`, `agentic_loop_refactor_phase_plan.md`, `agentic_loop_refactor_phase_understand.md`, `evalupao.png`, `tavili-setup-prompt.md` — materiał źródłowy do projektu, celowo niezacommitowany.
