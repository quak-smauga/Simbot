# Agent loop: understand → plan → act → observe → evaluate

Projekt przebudowy pętli Simbota. Źródła: rozmowa o fazach (`agentic_loop_refactor_phase_understand.md`), notatki z kontraktami (`agentic_loop_refactor.md`), `evalupao.png` i obecny kod (`packages/core/src/nativeapi.ts`, `packages/core/src/plan.ts`, `apps/agent/src/runtime.ts`, `apps/chat/src/chat.ts`, `plugins/computer`, `plugins/web`).

| Faza | Kolor | Pytanie | Wejście → wyjście | Kto |
|---|---|---|---|---|
| **Understand** | 🔴 czerwony | Co ma zaistnieć? | surowy kontekst → `TaskUnderstanding` | chat (ma pamięć, recall, pliki) |
| **Plan** | 🟢 zielony | Jaki stan chcemy osiągnąć? | `TaskUnderstanding` → direct call albo milestone'y | sim (model rozmowy) |
| **Act** | 🔵 niebieski | Co zostaje uruchomione? | plan → runy subagentów i wywołania narzędzi | agent server (executor) |
| **Observe** | 🟡 żółty | Co się wydarzyło? | wyniki runów → `ExecutionState` (dane, wymagania z dowodem) | executor (kod), nie model |
| **Evaluate** | 🟣 perspektywa | Co z tego wynikło? | `ExecutionState` + cel → `done · continue · replan · clarify` | kod (twarde reguły) + sim (decyzja) |

Trzy zdania, których pilnujemy:

- **Understand ustala znaczenie, plan ustala drogę.** Planner nie zgaduje intencji z surowego promptu.
- **Milestone to stan świata, nie zadanie.** Run (subagent) albo call (narzędzie) to praca, `req` to dowód, milestone to rezultat.
- **Sukces narzędzia ≠ spełnione wymaganie.** Wymaganie jest spełnione tylko z dowodem (to, co już robi weryfikacja etapów w `computer.run`).

---

## 1. Co już mamy i jak to się mapuje

| Dziś | Jutro |
|---|---|
| `<nativeapi><web.query>…</web.query></nativeapi>` (direct) | zostaje bez zmian: prosta ścieżka, jedno wywołanie |
| `<plan>` z `id` / `after`, `executePlan` w `core/plan.ts` | `<milestone>` z runami, `data`, `req`, `data-in`, `run-if`; nowy executor grafu |
| `computer.run` z `<done_when>` (planner → etapy → weryfikacja dowodem → raport) | wzorzec dla każdego subagenta: `<browser>` = dzisiejszy `computer.run` w trybie przeglądarki |
| `<done_when>` | `<req>` (to samo pojęcie, nazwane wspólnie dla wszystkich subagentów) |
| `Stage.kind`: `state · action · info` + dowód (URL, krok, cytat) | `req` dostaje ten sam model dowodu, ogólny dla wszystkich runów |
| `web.query` (jedno wyszukiwanie) | `<web>`: subagent search → read → notes → done, z cytatami jako dowodem |
| `<nativeresult name="plan">` z `<step>` | `<nativeresult name="plan">` z milestone'ami, danymi i werdyktami wymagań (observe) |
| hop-loop w `BotRunner.respond` (do budżetu narzędzi) | zostaje: to jest pętla evaluate → continue po stronie sima |
| `runMixedPlan` (kroki lokalne + agent po kolei) | znika dla milestone'ów: lokalne narzędzia należą do understand; call w milestonie idzie przez ten sam most co dziś |

`computer.run` już ma w środku cały ten loop w małej skali (planner → decider → observe → verify). Przebudowa wyciąga ten wzór poziom wyżej i daje go wszystkim simom.

---

## 2. Understand

Sim zaczyna od zdania i pustego tagu:

```
Jasne, dodam. Najpierw zbiorę, co potrzebuję…
<nativeapi>
  <understand />
</nativeapi>
```

`<understand />` jest lokalnym narzędziem chatu (jak `memory.search`), bo tylko chat ma rozmowę, pamięć usera i sima, recall i pliki. To nie planner. Opcjonalnie treść tagu to podpowiedź sima, na czym się skupić (`<understand>chodzi o slider na głównej</understand>`).

**Wejście:** ostatnia wiadomość usera w całości (bez kompresji), historia rozmowy, pamięć (`memory.md`, notatki z pracy), workspace i jego pliki (`@[ścieżka]`), skille sima.

**Przebieg:** jedno wywołanie LLM (`llm.json`, slot `tools`) z promptem z rozmowy („You are NOT a planner…”). Opcjonalnie mała pętla zbierania kontekstu z narzędziami tylko do odczytu (`memory.search`, `files.list`, `files.read`), maks. kilka kroków. Długi prompt: segmenty → lokalne interpretacje → synteza, z dostępem do oryginału. Na start tylko jedno wywołanie.

**Kontrakt** (`@qwe/core`):

```ts
export type UnderstandStatus = "ready" | "needs_clarification" | "ambiguous";

export interface TaskUnderstanding {
  status: UnderstandStatus;
  intent: string;            // co user chce osiągnąć
  desiredOutcome: string;    // stan, który ma zaistnieć
  context: string;           // okoliczności: workspace, kanał z pamięci, wcześniejsze decyzje
  constraints: string[];     // nie wolno naruszyć
  preferences: string[];     // warto, ale nie bezwzględnie
  exclusions: string[];      // wprost wykluczone
  assumptions: string[];     // interpretacje agenta (nie fakty)
  uncertainties: string[];   // czego nie da się ustalić
  questions?: string[];      // tylko przy needs_clarification / ambiguous
  interpretation: string;    // synteza w zdaniach
  sources?: string[];        // skąd wziął kontekst (pamięć, plik, rozmowa)
}
```

**Wynik do sima:** `<nativeresult name="understand" status="ready">` z interpretacją i listami. Przy `needs_clarification` sim pyta usera (pytania są w wyniku), nie planuje.

**Zdarzenia:** `understand.started` · `understand.completed { status, intent, desiredOutcome, uncertainties }`.

Kiedy sim pomija understand: proste pytanie, jedno wywołanie (`bilet miesięczny Poznań`). Reguła w prompcie: understand przed każdym planem z milestone'ami.

**Stan po F3 (2026-12-06):** wdrożone jako zwykłe wywołanie lokalnego narzędzia (`kind: "direct"`, nazwa `understand`), bez osobnego `NativeBlock`. Kod: `apps/chat/src/understand.ts`, prompt `apps/chat/prompts/understand.md`, typ `TaskUnderstanding` w `core/loop.ts` (pole `questions` zawsze jest, puste przy `ready`). Zamiast eventów `understand.*` dane idą w `tool.result.understanding` (karta lokalna w wątku). Jeszcze nie ma: interpretacji w `context` subagentów i pętli zbierania kontekstu.

---

## 3. Plan: składnia

Dwie reprezentacje w jednej fazie:

- **direct:** `<nativeapi><web.query>…</web.query></nativeapi>`, jak dziś.
- **milestone'y:** graf stanów do osiągnięcia.

Wewnątrz milestone'a są dwa rodzaje dzieci, rozpoznawane po nazwie tagu:

| Tag | Rodzaj | Co to |
|---|---|---|
| bez kropki: `<web>`, `<browser>`, `<repo>`, `<terminal>`, `<robot>` | **run** | subagent z własną pętlą: dostaje cel, wymagania i dane, wraca z raportem, danymi i werdyktami |
| z kropką: `<web.query>`, `<camera.look>`, `<mcp.robot.jedz>` | **call** | jedno wywołanie narzędzia (directcall wewnątrz planu) |

Dzięki temu dzisiejszy łańcuch „robot jedzie → kamera patrzy” zostaje bez subagenta robota.

### Elementy

```
<milestone id title after? run-if?>   stan do osiągnięcia; grupuje pracę i jej warunki
  <RUN id? data-in? run-if?>          subagent; treść = cel
    <data id>opis</data>              co run ma oddać (nazwany slot)
    <req id kind?>warunek</req>       sprawdzalne wymaganie, każde z dowodem
  </RUN>
  <tool.name id? data-in? run-if?>…</tool.name>   call
  <req id>…</req>                     wymaganie milestone'a jako całości (opcjonalne)
</milestone>
```

| Atrybut | Znaczenie |
|---|---|
| `id` | milestone `m1`, run `w1`, req `r1`, data `yt-list`; unikalne w planie |
| `after="m1"` | kolejność bez przepływu danych (np. „najpierw zapisz, potem testuj”) |
| `data-in="repo-list,yt-list"` | run dostaje te dane, a zależność wynika z tego sama, bez `after` |
| `run-if="…"` | warunek uruchomienia (pkt 4) |
| `kind` przy `req` | `state · action · info` jak w `computer.run`; domyślnie zgaduje executor (`guessKind`) |

### Przykład z notatek, w tej składni

```xml
<nativeapi>
  <milestone id="m1" title="Znany stan repo">
    <repo id="a1">
      Znajdź slider z video na stronie głównej i odczytaj, jakie video zawiera.
      <data id="repo-list">lista video w sliderze (od najnowszego)</data>
      <req id="r1">Lista video ze slidera jest pobrana</req>
      <req id="r2">Ustalone najnowsze video w repo</req>
    </repo>
  </milestone>

  <milestone id="m2" title="Znany stan kanału i różnica">
    <web id="w1">
      Aktualna lista video na kanale (adres z pamięci: youtube.com/@apokalipsis).
      <data id="yt-list">co najmniej 2 ostatnie video: tytuł, url, data</data>
      <req id="r3" kind="info">Pobrana lista z kanału, z datami</req>
    </web>
    <repo id="a2" data-in="repo-list,yt-list">
      Porównaj ostatnie video na kanale z listą w repo.
      <data id="new-videos">video z kanału, których nie ma w repo (pusto, gdy repo jest aktualne)</data>
      <req id="r4">Różnica względem repo jest ustalona</req>
    </repo>
  </milestone>

  <milestone id="m3" title="Strona pokazuje najnowsze video" run-if="new-videos">
    <repo id="a3" data-in="new-videos">
      Dodaj brakujące video do slidera.
      <req id="r5">Nowe video jest w sliderze na stronie</req>
    </repo>
    <browser id="b1" after="a3">
      Zrób zrzut slidera na stronie głównej.
      <data id="screenshot">zrzut slidera</data>
      <req id="r6">Zrzut pokazuje nowe video</req>
    </browser>
    <terminal id="t1" data-in="screenshot">
      Zapisz zrzut w workspace.
      <req id="r7">Plik zrzutu istnieje w workspace</req>
    </terminal>
  </milestone>
</nativeapi>
```

Graf, który wychodzi z danych, a nie z kolejności tagów:

```
a1 (repo-list) ──┐
                 ├──> a2 (new-videos) ──> [m3 jeśli new-videos] a3 ──> b1 (screenshot) ──> t1
w1 (yt-list) ────┘
```

`a1` i `w1` idą równolegle, bo nic ich nie łączy.

### Poprawki względem zarysu w notatkach

1. **`<data repo-list>` → `<data id="repo-list">`.** Atrybut bez wartości łamie dzisiejszy `parseAttrs`. Lexer przyjmie oba zapisy (gołe słowo = `id`), w prompcie uczymy pełnego.
2. **`run-if="r4.success"` nic nie rozstrzyga.** `r4` („różnica ustalona”) jest spełnione także wtedy, gdy repo jest aktualne, więc `m3` i tak by poleciał. Warunek musi mówić o stanie świata, czyli o danych: `run-if="new-videos"` (niepuste). Wymaganie mówi „zrobione i udowodnione”, warunek mówi „czy jest co robić”. To dwie różne rzeczy.
3. **`after="m1"` na `m2` było niepotrzebne.** Blokowało `web`, który od repo nie zależy. Zależności wynikają z `data-in`, a `after` zostaje tylko dla kolejności bez danych (np. `b1` po `a3`).
4. **`<repo>` i `<terminal>` w tej iteracji nie istnieją.** Plan, który ich używa, walidator odrzuci z listą dostępnych subagentów (jak dziś nieznane narzędzie). Ten przykład zadziała w całości dopiero, gdy będą.

---

## 4. Kontrakty planu (`@qwe/core`)

```ts
export interface DataSlot { id: string; desc: string }

export type ReqKind = "state" | "action" | "info";
export interface Requirement { id: string; text: string; kind?: ReqKind }

/** Subagent (pętla) albo pojedyncze narzędzie. */
export interface PlanUnit {
  id: string;
  kind: "run" | "call";
  name: string;                 // "web" | "browser" | "web.query" | "camera.look" …
  goal: string;                 // treść tagu bez <data>/<req>
  args: Record<string, string>; // pozostałe atrybuty (target, context …)
  dataIn: string[];
  dataOut: DataSlot[];
  reqs: Requirement[];
  after: string[];              // id unitów albo milestone'ów
  runIf?: Condition;
  milestone: string;
}

export interface Milestone {
  id: string;
  title: string;
  after: string[];
  runIf?: Condition;
  units: string[];
  reqs: Requirement[];          // wymagania całego milestone'a (opcjonalne)
}

/** Na start tylko: dane niepuste, negacja, status wymagania. Bez języka wyrażeń. */
export type Condition =
  | { data: string; negate?: boolean }                     // run-if="new-videos" | "!new-videos"
  | { req: string; is: "met" | "unmet"; negate?: boolean }; // run-if="r4.met"

export interface MilestonePlan { kind: "milestones"; milestones: Milestone[]; units: PlanUnit[] }
export type NativeBlock =
  | { kind: "direct"; calls: NativeCall[] }
  | { kind: "understand"; hint: string }
  | MilestonePlan;
```

**Walidacja przed startem** (rozszerzenie `validatePlan`): unikalne id; każdy `data-in` ma dokładnie jednego producenta; `after` i `run-if` wskazują na istniejące rzeczy; brak cykli (krawędzie z `after` i `data-in` razem); każda nazwa runu i callu jest zarejestrowana. Błąd walidacji wraca do sima jako `<nativeresult name="plan" ok="false">` z powodem, więc sim poprawia plan w następnym hopie.

### Kontrakt subagenta (run)

Każdy subagent to capability z toolem, który przyjmuje `RunInput` i oddaje `RunResult`. Pętla w środku (planner, decider, verify) jest jego sprawą.

```ts
export interface RunInput {
  goal: string;
  reqs: Requirement[];
  dataIn: Record<string, DataValue>;
  dataOut: DataSlot[];
  context: string;              // od sima (atrybut context) + understanding.interpretation
}

export interface DataValue { text: string; json?: unknown; files?: string[]; shots?: string[] }

export type ReqStatus = "met" | "unconfirmed" | "unmet" | "blocked";
export interface ReqVerdict { id: string; status: ReqStatus; evidence?: string; why?: string }

export interface RunResult extends ToolResult {
  status: "ok" | "partial" | "cancelled_by_user" | "failed";
  data: Record<string, DataValue>;  // id slotu → wartość; brak wartości = slot pusty
  reqs: ReqVerdict[];
  report: string;                    // pełny raport dla sima (dzisiejszy raport computer.run)
}
```

Rejestracja w `capability.yaml`: nowe pole `agents:` obok `tools:` (np. `name: web`, `usage`, `notes`). `toolsPrompt` buduje z nich sekcję „Subagenci” w prompcie sima. To zmiana kontraktu capability, więc idą docsy i changelog.

`computer.run` dostaje cienką nakładkę: `<browser>` → `runComputerTask({ goal, required: reqs, context })`. Etapy z `req` już dziś mają typ i dowód, a zostaje tylko oddać `data` (z notatek i wyniku) oraz `reqs` jako werdykty.

**Stan po F4 (2026-12-06):** narzędzie `browser` w `plugins/computer/src/index.ts` (bez wpisu w yaml do F5). Sloty `<data>` oddaje decydent w `"done".data`, werdykty z etapów (`stageVerdicts`). `TaskUnderstanding` idzie z chatu w `POST /api/tasks` i jest w `ToolCallContext.understanding`; kontekst wykonawców składa `subagentContext()` (`core/milestones.ts`). Bez osobnego `RunInput/RunResult` — wystarczyły `call.unit` + `ToolResult.out/reqs`.

---

## 5. Act: executor milestone'ów

Nowy `executeMilestones` w `core` (obok, potem zamiast `executePlan`). Zasady jak dziś: niezależne rzeczy idą równolegle, executor nie jest mądrzejszy niż musi.

```
dopóki są unity bez wyniku:
  gotowy unit = wszystkie data-in mają wartość ∧ after zakończone ∧ milestone nie jest pominięty
  przed startem: run-if (unitu i milestone'a) → fałsz = skipped(reason: "condition"), to NIE błąd
  producent danych failed/blocked → konsumenci skipped(reason: "dependency")
  uruchom gotowe równolegle; wynik → observe
```

Statusy unitu: `pending · running · waiting_user · completed · partial · failed · skipped`.
Statusy milestone'a: `pending · active · achieved · not_needed · failed · blocked`, gdzie `not_needed` = `run-if` fałszywy (repo było aktualne).

Anulowanie, pauza i czekanie na usera bez zmian: `ToolCallContext` (`waitForUser`, `checkpoint`, `signal`).

**Zdarzenia** (zamiast `plan.*` / `step.*`):
`plan.started { milestones, units, edges }` · `milestone.started|achieved|skipped|failed { id, reason? }` ·
`unit.started|completed|failed|skipped { id, name, milestone, reason? }` · `data.produced { id, by, preview }` ·
`req.verdict { id, unit, status, evidence?, why? }` · `plan.completed|failed { state }`.

---

## 6. Observe

Observe to kod, nie model. Z każdego `RunResult` aktualizuje stan:

```ts
export interface ExecutionState {
  planId: string;
  milestones: { id: string; status: MilestoneStatus; reason?: string }[];
  units: { id: string; status: UnitStatus; ms: number; error?: string }[];
  reqs: (ReqVerdict & { unit?: string; milestone: string })[];
  data: Record<string, DataValue & { by: string }>;
}
```

Milestone jest `achieved`, gdy wszystkie jego unity są `completed` i każde jego `req` jest `met`. `unconfirmed` przy wymaganiu `info` (cytat z obrazka) nie psuje statusu, tak jak `isSoft` w `computer.run`. Call (narzędzie bez pętli) nie oddaje werdyktów, więc jego `req` zostaje `unconfirmed`, chyba że run, który go konsumuje, potwierdzi.

**Nowy `<nativeresult>`** dla sima (zamiast `<step>`):

```xml
<nativeresult name="plan" ok="false" eval="replan">
<milestone id="m1" status="achieved">
  <unit id="a1" name="repo" status="completed">…raport…</unit>
  <req id="r1" status="met">dowód: plik src/data/videos.ts, 6 wpisów</req>
</milestone>
<milestone id="m3" status="not_needed" reason="new-videos puste"/>
<data id="yt-list">…</data>
</nativeresult>
```

---

## 7. Evaluate

Dwa poziomy, żeby nie mnożyć wywołań LLM:

1. **Kod (twarde reguły)** liczy `eval` na końcu planu:
   - wszystkie milestone'y `achieved | not_needed` → `done`
   - `blocked` (logowanie, brak uprawnień) → `clarify` (dziś: `waitForUser` albo pytanie sima)
   - `failed | partial` przy czymś do poprawy → `replan`, z listą niespełnionych `req` i zebranymi danymi
2. **Sim** dostaje `<nativeresult eval="…">` i decyduje w następnym hopie: odpowiada userowi (`done`), daje nowy plan **tylko na brakujący kawałek**, z gotowymi danymi w `context` (`replan`), albo pyta (`clarify`). To jest dzisiejszy hop-loop w `BotRunner.respond`, więc evaluate nie potrzebuje nowej maszynerii, a budżet narzędzi dalej działa jako bezpiecznik.

Później, nie teraz: dane z poprzedniego planu dostępne w replanie przez `data-in="plan_x:yt-list"`, żeby nie powtarzać pracy.

---

## 8. Parser / lexer

Dzisiejszy `parseElements` jest regexem pierwszego poziomu. Milestone'y potrzebują zagnieżdżenia (`milestone > run > data|req`) i luźniejszych atrybutów. Proponuję mały lexer w `core/nativeapi.ts`:

- tokeny: `open(name, attrs)` · `close(name)` · `selfclose` · `text` · `comment` (`<!-- -->` pomijany)
- atrybuty: `k="v"`, `k='v'`, gołe `k` (→ `true`; w `<data>` pierwsze gołe = `id`)
- drzewo z tolerancją: niedomknięty tag zamykany na końcu bloku (jak dziś „do końca”), `&lt;` itp. dekodowane
- tagi nieznane w treści runu (np. `<b>` w celu) zostają tekstem celu
- `ToolStreamParser` bez zmian (tnie strumień na `<nativeapi>`), zmienia się tylko `parseNativeBlock`

Kompatybilność (stan po F1): `<plan>` zostaje osobnym `kind: "plan"` na starym executorze, bez konwersji. Bloki z `<milestone>` idą lexerem. Powód: plany z lokalnymi narzędziami chatu (robot → `camera.look`) działają tylko przez `runMixedPlan`, a milestone'y wykonuje w całości agent server. Połączenie obu: F5.

Run w runtime (stan po F1) to narzędzie o nazwie bez kropki w `ToolMap` capability (np. klucz `"web"`). Dostaje `ToolCallContext.unit` (wymagania, dane, sloty), a oddaje `ToolResult.out` i `ToolResult.reqs`. Pole `agents:` w `capability.yaml` dochodzi w F2.

---

## 9. Subagent `<web>` (pierwszy nowy run)

Na wzór `computer.run`, ale bez przeglądarki: `web.query` + czytanie stron. Tavily jako provider (klucz jest, `SEARCH_PROVIDER=auto` już go wybiera).

```
plan (LLM): z celu i req → zapytania startowe
pętla (maks. N kroków, budżet z planu):
  decider (LLM, JSON): search(q) | read(url) | note(fakt + url + cytat) | done | fail
  search → Tavily (snippety + content); read → fetchReadable
verify (kod): każde req kind=info musi mieć cytat, który występuje dosłownie w pobranej treści (normText jak w computer)
raport: WYNIK, DANE (sloty dataOut), WYMAGANIA (✓ ? ✗), ŹRÓDŁA
```

Eventy: `web.started` · `web.search { q, provider, results }` · `web.read { url }` · `web.note { text, url }` · `web.completed { status, reqs }`.
`web.query` zostaje jako call do szybkich pytań.

---

## 10. Fazy wdrożenia

| # | Co | Gdzie | Gotowe, gdy |
|---|---|---|---|
| **F0** | Kontrakty + lexer + parser + walidacja | `core/nativeapi.ts`, nowy `core/loop.ts` (typy), `core/selftest.ts` | przykład z pkt 3 parsuje się do grafu, złe plany dostają czytelny błąd, stary `<plan>` przechodzi |
| **F1** | Executor milestone'ów + observe + eval (kod) + eventy | `core/milestones.ts`, `agent/runtime.ts` (`kind: "milestones"`) | selftest na atrapach: równoległość, `data-in`, `run-if` → `not_needed`, skip po błędzie, anulowanie |
| **F2** | `<web>` subagent na Tavily | `plugins/web` (`agents:` w yaml) | „lista 2 ostatnich video z kanału X” wraca z danymi i cytatami |
| **F3** | Understand | `apps/chat` (narzędzie lokalne), prompt `prompts/understand.md` | `<understand/>` → `TaskUnderstanding`, `needs_clarification` kończy się pytaniem sima |
| **F4** | `<browser>` = adapter `computer.run` na `RunInput/RunResult` | `plugins/computer` | `req` → etapy, `data` i werdykty w wyniku |
| **F5** | Prompt sima + nowy `<nativeresult>` + karty w UI (milestone'y, checklisty `req`, sloty danych) | `prompts/system.md`, `chat.ts`, `public/ui/cards.js` | sim sam robi understand → plan → odpowiada po evaluate |
| **F6** | Docsy + changelog | `apps/docs` (`contracts/nativeapi.md`, `contracts/capability.md`, `events.md`, `capabilities/web.md`, `architecture/lifecycle.md`) | `pnpm docs:build` przechodzi |
| później | `<repo>`, `<terminal>` (zgoda w UI na każdą akcję), dane między planami, segmentacja długich promptów w understand | | |

F0 i F1 są czysto w `core` i da się je przetestować bez modelu. F2 daje pierwszy prawdziwy run do testów na żywo, zanim ruszymy prompt sima.

---

## 11. Otwarte decyzje

1. **Kto pisze plan:** sim (model rozmowy, strumień, użytkownik widzi zdanie przed blokiem), czy osobny planner (`llm.json`) po understand. Rekomendacja: **sim**. Zostaje jeden głos i hop-loop, a understand daje mu kontekst. Osobny planner dopiero, gdy sim zacznie robić złe plany.
2. **`run-if` na danych, nie na wymaganiach** (pkt 3, poprawka 2). Rekomendacja: dane plus opcjonalnie `rX.met` / `rX.unmet`.
3. **`<plan>` w prompcie:** uczymy już tylko milestone'ów, stary zapis zostaje w parserze dla kompatybilności.
4. **Nazwy subagentów** jako tagi bez kropki (`web`, `browser`). Dzisiejsze capability `web` ma tool `web.query`, więc `<web>` i `<web.query>` się nie gryzą.
