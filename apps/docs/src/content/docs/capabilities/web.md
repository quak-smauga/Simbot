---
title: web.query i subagent <web>
description: Wyszukiwanie w internecie z łańcuchem providerów (tavily → brave → duckduckgo), czytanie stron przez readability i subagent <web>, który szuka w pętli i dowodzi wymagań cytatami.
sidebar:
  order: 2
status: implemented
sources:
  - plugins/web/src/index.ts
  - plugins/web/src/search.ts
  - plugins/web/src/readable.ts
  - plugins/web/src/agent.ts
  - plugins/web/capability.yaml
---

```xml
<nativeapi>
  <web.query>bilet miesięczny ZTM Poznań cena 2026</web.query>
</nativeapi>
```

Jedno zapytanie w tagu, konkretne jak do Google. Wynik: lista źródeł z treścią stron gotową dla LLM.

## Jak działa

```mermaid
flowchart LR
  q[zapytanie] --> prov{"SEARCH_PROVIDER=auto"}
  prov -->|klucz| tav[Tavily<br/>ma własny content]
  prov -->|klucz| brave[Brave]
  prov -->|zawsze| ddg[DuckDuckGo HTML<br/>bez klucza]
  tav & brave & ddg --> top["pierwsze N wyników"]
  top --> fetch["fetch strony → readability → clip"]
  fetch --> res["ToolResult: tekst + źródła"]
```

1. Provider: `auto` = tavily → brave → duckduckgo (pierwszy dostępny / działający).
2. Dla pierwszych `SEARCH_FETCH_PAGES` wyników: pobranie strony, `@mozilla/readability` + `linkedom`, przycięcie do `SEARCH_PAGE_CHARS`.
3. Eventy: `web.started` → `web.progress` → `web.completed`.

Nowy provider = jedna funkcja `(query, n) → SearchResult[]` i wpis w `PROVIDERS` (`search.ts`).

## Konfiguracja

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `SEARCH_PROVIDER` | `auto` | `auto` · `tavily` · `brave` · `duckduckgo` |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | — | opcjonalne |
| `SEARCH_MAX_RESULTS` | `5` | wyników z wyszukiwarki |
| `SEARCH_FETCH_PAGES` | `3` | ile stron pobrać i przeczytać |
| `SEARCH_PAGE_CHARS` | `3500` | limit treści na stronę |

## Subagent `<web>`

Pierwszy **run** w kontrakcie pętli (zob. [plan z milestone'ami](/contracts/nativeapi/#plan-z-milestoneami)). Sam szuka, czyta strony i wraca z raportem, danymi i werdyktami wymagań.

```xml
<nativeapi>
  <web>Najnowsza wersja LTS Node.js i data wydania.
    <req>podany numer najnowszej wersji LTS</req>
    <req>podana data wydania tej wersji</req>
    <data id="node-lts">wersja i data wydania</data>
  </web>
</nativeapi>
```

- **Direct call:** `<req>` (albo `<done_when>`) i `<data>` siedzą w treści tagu, a `splitWebGoal()` wyciąga je lexerem.
- **W milestonie:** wymagania, sloty i dane wejściowe przychodzą w `ToolCallContext.unit`.

```mermaid
flowchart LR
  in["cel + req + sloty + data-in"] --> dec{"decydent (LLM, JSON)"}
  dec -->|search| s["search() → źródła S1…"]
  dec -->|read| r["fetchReadable(url) → źródło"]
  s & r --> dec
  dec -->|done / fail| v["verify (kod): cytat dosłownie w pobranej treści?"]
  v --> out["ToolResult: text (raport) · out (sloty) · reqs (werdykty)"]
```

1. **Pętla** (`QWE_WEB_MAX_STEPS`, domyślnie 6). Decydent widzi cel, wymagania, sloty, dane wejściowe, wszystkie źródła (`[S1]`… przycięte do `SEARCH_PAGE_CHARS`) i log kroków. Każdy krok to jedna akcja:
   - `search` — wyszukiwarka z łańcucha providerów, z dociągnięciem treści najwyżej 2 stron;
   - `read` — cała strona, do 2 × `SEARCH_PAGE_CHARS`;
   - `done` albo `fail`.

   Powtórzone zapytanie jest pomijane. Na ostatnim kroku `search` lub `read` zamienia się w `fail`.
2. **Verify (kod)** rozlicza każde wymaganie:
   - `met`: tylko z cytatem (min. 2 słowa), który po normalizacji (małe litery, same litery i cyfry) występuje w treści pobranego źródła;
   - `unconfirmed`: zmyślony cytat, brak cytatu albo brak rozliczenia;
   - `unmet` albo `blocked` (paywall, logowanie): gdy decydent sam zgłosi, że się nie da.
3. **Status** (`ToolResult.status`):
   - `ok`: nic `unmet` ani `blocked`;
   - `partial`: coś `unmet` albo `blocked` (wtedy `ok: false`);
   - `failed`: decydent skończył `fail` albo skończyły się kroki.
4. **Sloty** z `done.data` trafiają do `ToolResult.out`. Pusty string oznacza „nie ma” i robi `run-if` fałszywym.
5. **Raport** dla sima: `TRYB`, `STATUS`, `WYNIK`, `DANE`, `WYMAGANIA` (✓ ? ✗ ⛔ z dowodem: cytat + adres), `ŹRÓDŁA`, `ZAPYTANIA`.

Tryb `--mock`: atrapa wyszukiwarki i decydenta (jedno szukanie, potem `done` z cytatem z wyniku testowego).


Kontekst decydenta (`KONTEKST`): `context="…"` od sima i [faza understand](/capabilities/understand/) tej tury (`subagentContext()`); dane z `data-in` idą osobno jako `DANE WEJŚCIOWE`. Wymagania i sloty z treści direct calla wyciąga wspólny `splitRunGoal()` z `@qwe/core`. Sloty: lista jako tablica JSON obiektów, nic nie ma → `[]` (`DATA_RULE`); `out[id]` to `dataValue()` — z `json`, gdy wykonawca oddał listę.

### Eventy `<web>`

Wszystkie niosą `name: "web"` — po tym UI odróżnia subagenta od pojedynczego `web.query`.

| Event | Pola |
|---|---|
| `web.started` | `query` (cel), `mode: "agent"`, `reqs`, `dataOut` |
| `web.step` | `step`, `action` (`search` · `read` · `done` · `fail`), `query`, `url`, `think` |
| `web.search` | `step`, `query`, `provider`, `ms`, `results[]` (`title`, `url`, `snippet`, `read`); zamiast wyników `skipped: true` (powtórzone zapytanie) albo `error` |
| `web.read` | `step`, `url`, `title`, `ok`, `chars`, `text` (podgląd: pierwsze 6000 znaków) |
| `web.progress` | `message` |
| `web.completed` | `query`, `mode`, `provider`, `ms`, `results[]`, `status`, `result`, `reqs[]` (`id`, `text`, `status`, `evidence`, `why`), `data` (slot → tekst) |

### W UI

- **W wątku:** jedna linia z shimmerem — bieżący krok (`analizuję zadanie`, `szukam: …`, `czytam: …`, `decyduję, co dalej`, `składam wynik`). Klik otwiera panel obok. Po końcu: `szukam w sieci · N kroków`, przy `partial` z licznikiem wymagań.
- **W panelu:** lista kroków (`steps.js`). Każdy krok rozwija się, jeśli ma treść:
  - szukanie — uzasadnienie i wyniki z fragmentami;
  - czytanie — uzasadnienie, link i treść strony w polu z przewijaniem;
  - wynik (rozwinięty od razu) — odpowiedź, wymagania z dowodem i sloty danych.
- Te same eventy są zapisywane w SQLite, więc lista odtwarza się po przeładowaniu rozmowy.

### Konfiguracja `<web>`

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `QWE_WEB_MODEL` | `QWE_EXECUTOR_MODEL` | model decydenta |
| `QWE_WEB_MAX_STEPS` | `6` | kroki pętli (search / read / done) |

W kontekście starszych tur wynik jest skracany do listy źródeł (`[n] tytuł + adres`) — zob. [Kontekst modelu](/architecture/data/#kontekst-modelu).
