---
title: understand — co właściwie zlecono
description: Pierwsza faza pętli agenta. Lokalne narzędzie chatu <understand />, które z prośby, rozmowy, pamięci i plików ustala stan docelowy, ograniczenia, założenia i pytania (TaskUnderstanding), zanim sim zaplanuje drogę.
sidebar:
  order: 5
status: implemented
sources:
  - apps/chat/src/understand.ts
  - apps/chat/prompts/understand.md
  - apps/chat/prompts/tools/understand.md
  - packages/core/src/loop.ts
  - apps/chat/src/session.ts
  - apps/chat/src/chat.ts
  - apps/chat/public/ui/cards.js
  - apps/chat/src/selftest.ts
  - apps/chat/src/agent-link.ts
  - apps/agent/src/runtime.ts
---

Pierwsza faza pętli **understand → plan → wykonanie**. Understand ustala **znaczenie** zadania, plan ustala **drogę**. To nie planner: nie wybiera narzędzi ani kroków.

## Jak sim to woła

```
Dobra, najpierw ogarnę, o co dokładnie chodzi.
<nativeapi>
  <understand />
</nativeapi>
```

Treść tagu to opcjonalna podpowiedź, na czym się skupić: `<understand>chodzi o slider na głównej</understand>`. Parser traktuje to jak zwykłe wywołanie narzędzia (`kind: "direct"`, nazwa `understand`).

Opis w `{{TOOLS}}` (`prompts/tools/understand.md`) mówi simowi, kiedy go używać:

- **Używaj** przed większym zadaniem: kilka narzędzi, przeglądarka albo komputer, zmiana czegoś u usera, długa albo zagmatwana prośba.
- **Pomijaj** przy prostym pytaniu i jednym wywołaniu („ile kosztuje bilet”).
- Zawsze jako pojedyncze wywołanie, nie w planie.

## Gdzie i z czego

Narzędzie lokalne chat servera (jak `memory.search`), bo tylko chat ma rozmowę, pamięć i pliki. `ChatSession.understandInput()` zbiera:

| Materiał | Skąd | Limit |
|---|---|---|
| prośba | ostatnia wiadomość usera, **w całości** | bez limitu |
| aktualna data i godzina | `nowText()` (`now.ts`) | — |
| podpowiedź sima | treść tagu | — |
| streszczenie rozmowy | `store.getSummary()` | 4000 znaków |
| ostatnie wiadomości przed prośbą | `store.messages()`: user i simy, bez wyników narzędzi; sim bez bloku `<nativeapi>` | 16 wiadomości, po 1500 znaków |
| pamięć o userze i notatki sima | migawka pamięci rozmowy (`memoryFor`) | — |
| umiejętności sima | nazwa + opis | — |
| pliki rozmowy | `listFiles(filesDir)` | 60 nazw |

Potem **jedno wywołanie** `llm.json` (slot `tools`) z promptem `apps/chat/prompts/understand.md`. W trybie `--mock` model nie jest wołany: `mockUnderstanding()` uznaje prośbę krótszą niż 4 słowa za `needs_clarification`, a resztę za `ready`.

## Kontrakt (`@qwe/core`, `loop.ts`)

```ts
type UnderstandStatus = "ready" | "needs_clarification" | "ambiguous";
interface TaskUnderstanding {
  status: UnderstandStatus;
  intent: string;          // po co
  desiredOutcome: string;  // stan świata, który ma zaistnieć — cel planu
  context: string;         // konkrety z rozmowy, pamięci i plików
  constraints: string[]; preferences: string[]; exclusions: string[];
  assumptions: string[];   // interpretacje bez potwierdzenia
  uncertainties: string[];
  questions: string[];     // tylko przy statusie innym niż ready
  interpretation: string;  // synteza w 1–3 zdaniach
  sources: string[];       // „prośba”, „rozmowa”, „pamięć o userze”, „plik X”…
}
```

Normalizacja (`normalizeUnderstanding`) przyjmuje pola w `snake_case` albo `camelCase`. Status spoza listy daje `ready`. Pytania są czyszczone przy `ready`. Niejasność bez pytań dostaje pytania z `uncertainties`, a jeśli i tych nie ma, status zmienia się na `ready`.

## Wynik dla sima

```
<nativeresult name="understand" ok="true" status="ready">
STATUS: ready
INTERPRETACJA: …
INTENCJA: …
STAN DOCELOWY: …
KONTEKST: …
OGRANICZENIA / PREFERENCJE / WYKLUCZENIA / ZAŁOŻENIA (nie fakty) / NIEPEWNE / PYTANIA DO USERA (listy, tylko niepuste)
ŹRÓDŁA: …
DALEJ: …
</nativeresult>
```

Linia `DALEJ` zależy od statusu:

- `ready` → jeśli wystarczy wiedza sima i materiał od usera (rozmowa, pliki), odpowiadaj od razu bez narzędzi; inaczej planuj: `STAN DOCELOWY` to cel planu, ograniczenia są twarde, istotne założenia powiedz userowi jednym zdaniem;
- `needs_clarification` → nie planuj i nie wołaj narzędzi, zadaj pytania;
- `ambiguous` → pytaj, jeśli pomyłka byłaby kosztowna albo nieodwracalna, inaczej działaj według interpretacji i powiedz, jak to zrozumiałeś.

Błąd modelu (np. brak JSON-a) nie przerywa tury: sim dostaje `ok="false"` z informacją, że ma planować z tego, co wie, albo zapytać.

## W UI

Karta lokalna w wątku (bez panelu obok), jak „przypominam sobie”. W trakcie widać shimmer „rozumiem zadanie: …”. Po końcu wiersz `rozumiem zadanie · jasne | trzeba dopytać | niejednoznaczne · intencja` (`?` w kolorze ostrzeżenia, gdy status nie jest `ready`). Rozwinięcie pokazuje interpretację, stan docelowy, kontekst, pytania do usera, listy i źródła. Dane przychodzą w `tool.result.understanding` (WS i zapis w historii rozmowy).

## Przekazanie wykonawcom

Wynik zostaje w `BotRunner` do końca tury (nowa wiadomość = od zera) i idzie z każdym taskiem do agenta: `POST /api/tasks { …, understanding }` → `Task.understanding` → `ToolCallContext.understanding` w każdym narzędziu, także w krokach planu. `computer.run`, `browser` i `web` dokładają go do kontekstu przez `subagentContext()` jako blok „zlecenie usera (faza understand)” (`understandingBrief()`):

```
PO CO (user): …interpretacja…
STAN DOCELOWY CAŁEGO ZADANIA: …
KONTEKST: …
NIE WOLNO: ograniczenia; wykluczone: …
WARTO: preferencje
ZAŁOŻENIA (niepotwierdzone): …
```

Pytań do usera i niepewności tam nie ma: to sprawa sima, nie wykonawcy. Sim nie przepisuje więc interpretacji w `context="…"`; daje tam tylko to, czego understand nie wie.

## Czego jeszcze nie ma

- Pętla understand → plan jest w prompcie sima, ale nie jest wymuszana w kodzie: sim może pominąć understand albo dać od razu pojedyncze wywołanie.
- Brak pętli zbierania kontekstu (`memory.search`, `files.read` w środku understand) i segmentacji bardzo długich promptów.
