---
title: Chat server
description: apps/chat — rozmowy w SQLite, simy, pętla LLM per sim, głos, AgentLink, WebSocket i UI.
sidebar:
  order: 2
status: implemented
sources:
  - apps/chat/src/index.ts
  - apps/chat/src/hub.ts
  - apps/chat/src/session.ts
  - apps/chat/src/chat.ts
  - apps/chat/src/bots.ts
  - apps/chat/src/agent-link.ts
  - apps/chat/src/models.ts
  - apps/chat/src/reply.ts
  - apps/chat/src/files.ts
  - apps/chat/src/camera.ts
  - apps/chat/src/prompts.ts
  - apps/chat/src/messages.ts
  - apps/chat/src/now.ts
---

Serce aplikacji. Trzyma rozmowy i simy, rozmawia z modelem, prowadzi głos, zleca zadania agentowi i serwuje UI. Port `3100`.

## Struktura

```mermaid
flowchart TB
  idx["index.ts<br/>HTTP API + statyczne UI"] --> hub
  wsg["ws.ts<br/>WS gateway"] --> hub
  hub["hub.ts — SessionHub<br/>żywe rozmowy + lobby + AgentLink"] --> sess
  hub --> link["agent-link.ts — AgentLink"]
  hub --> recap["recall.ts — RecapWriter"]
  hub --> ctx["context.ts — ContextKeeper"]
  sess["session.ts — ChatSession<br/>maszyna stanów rozmowy"] --> runner["chat.ts — BotRunner<br/>tura jednego sima"]
  sess --> voice["@qwe/voice<br/>VAD · STT · TTS"]
  runner --> bots["bots.ts — BotRegistry<br/>simy, prompt, pamięć"]
  runner --> link
  idx --> store["store.ts — Store<br/>SQLite"]
  sess --> store
```

## Pliki

| Plik | Odpowiada za |
|---|---|
| `index.ts` | Boot, konfiguracja, wszystkie [endpointy REST](/api/chat-rest/), statyczne `public/`, `/healthz`. |
| `hub.ts` | `SessionHub`: rejestr żywych `ChatSession` po id, lobby (`session.updated/removed`, `notify`, `agent.status`), jeden `AgentLink` na proces. |
| `session.ts` | `ChatSession`: stan rozmowy, dispatch `@`, kolejka simów i łańcuch (max 3), głos half-duplex, command router w trakcie pracy komputera, `control(op)`, zapis eventów. |
| `chat.ts` | `BotRunner`: historia z perspektywy sima → LLM stream → `say.*` / `<nativeapi>` → task → `<nativeresult>` → LLM. |
| `bots.ts` | `BotRegistry`: simy z `agents/`, prompt systemowy (kontrakt + persona + skille + narzędzia + pamięć + kontekst rozmowy), CRUD, profil usera, auto-tworzenie Simy. |
| `context.ts` | Co z rozmowy idzie do modelu: skracanie starych wyników, kroczące streszczenie. |
| `recall.ts` | Recap rozmów po ciszy, przegląd zaległych, lokalne narzędzie `memory.search`. |
| `understand.ts` | Lokalne narzędzie `<understand />`: prośba + rozmowa + pamięć + pliki → `TaskUnderstanding` (jedno wywołanie `llm.json`, prompt `prompts/understand.md`). Zob. [understand](/capabilities/understand/). |
| `models.ts` | Wybór modeli: `GET/PUT /api/llm`, start Ollamy, pobieranie modeli; zapis w `settings["llm"]`, przekazanie agentowi (`AgentLink.setLlm`). |
| `reply.ts` | Limit odpowiedzi i myślenie (`ReplySettings`): env jako start, nadpisanie z UI w `settings["reply"]`, czytane przy każdym wywołaniu modelu. Także zużycie (`usageView`) i powód ucięcia (`cutOf`) zapisywane w `meta` wiadomości. |
| `files.ts` | Folder plików rozmowy (`<data>/sessions/<id>/files`, z podfolderami): zapis, lista (`listDir`, `listAll`), nowy folder, przeniesienie, usunięcie, wymiary obrazów, `@[ścieżka]` (`resolveScope`), pliki w kontekście (budżet), narzędzia `files.list` / `files.read` / `files.look`. Zob. [Pliki rozmowy](/capabilities/files/). |
| `preview.ts` | Podgląd miejsca pracy terminala po HTTP na osobnym porcie (`QWE_PREVIEW_PORT`): `GET /<rozmowa>/<ścieżka>` — tylko odczyt, tylko loopback. Zob. [process.exec](/capabilities/process/). |
| `camera.ts` | Kamera z telefonu: osobny serwer HTTPS z tokenem (`QWE_CAM_PORT`), ostatnia klatka w pamięci, narzędzie `camera.look`. Zob. [Kamera z telefonu](/capabilities/camera/). |
| `agent-link.ts` | `ensure()` (spawn albo `/health`), `submit()` (POST + czekanie na terminalny event), jedno SSE na cały chat. |
| `store.ts` | SQLite: schemat, migracje, zapytania. Zob. [Dane](/architecture/data/). |
| `ws.ts` | [WebSocket](/api/chat-ws/): mirror busa rozmowy, binarne audio, lobby. |
| `events.ts` | `ChatEvents` — typowana mapa eventów in-process. |
| `prompts.ts` | `prompt(slug, vars)`: czyta `prompts/<slug>.md` i podstawia `{{ZNACZNIKI}}`. Zob. [Prompty](#prompty). |
| `now.ts` | `nowText()` — data i godzina dla modelu, `localDay()` — dzień w pamięci i na liście rozmów; strefa komputera, nie UTC. |
| `messages.ts` | `msg` — krótkie teksty dla modelu składane z danych (wyniki lokalnych narzędzi, notki w historii). Zob. [Prompty](#prompty). |
| `prompts/*.md` | Prompty: proza, która instruuje model. `prompts/system.md` to [kontrakt sima](/contracts/nativeapi/#prompt-systemowy). |

## Prompty

Teksty dla modelu są w dwóch miejscach, poza logiką: proza, która instruuje model, w `apps/chat/prompts/<slug>.md`, a krótkie teksty z parametrami w `src/messages.ts` (niżej). Slug to ścieżka pliku bez `.md` (`recap`, `turn/budget`). `prompt(slug, vars)` z `src/prompts.ts` czyta plik i podstawia znaczniki `{{WIELKIE_LITERY}}`:

- plik jest czytany przy każdym wywołaniu — poprawka w `.md` działa od następnej tury, bez restartu (prompt systemowy sima jest dodatkowo trzymany w `BotRegistry` do przeładowania sima albo zmiany profilu usera);
- podstawienie jest jednoprzebiegowe: wartość wstawiona do promptu (skill, pamięć, workflow) nie jest już skanowana;
- znacznik bez wartości i brak pliku to błąd (`prompt turn/budget: brak wartości dla {{BUDGET}}`), a nie dziura w prompcie;
- końcowe puste linie pliku są obcinane.

| Slug | Składa | Do czego |
|---|---|---|
| `system` | `buildSystemPrompt()` | Kontrakt sima. Znaczniki: `{{BOT}}`, `{{USER}}`, `{{USER_SLUG}}`, `{{TOOLS}}`, `{{MAX_HOPS}}`, `{{SKILLS}}`, `{{MEMORY}}`. |
| `tools/desktop-enter` | `buildSystemPrompt()` | Opis `desktop.enter` — u każdego sima, chyba że manifest ma `desktop: false`. |
| `tools/understand`, `tools/memory-search`, `tools/files`, `tools/camera` | `buildSystemPrompt()` | Opisy narzędzi chat servera, które ma każdy sim — dopisywane do `{{TOOLS}}`. |
| `system/skills` | `buildSystemPrompt()` | Sekcja umiejętności (`{{SKILLS}}`). |
| `system/memory-user`, `system/memory-sim` | `memoryPrompt()` | Sekcje pamięci wstawiane w `{{MEMORY}}`. |
| `conversation`, `conversation/members`, `conversation/solo`, `conversation/room`, `conversation/camera`, `conversation/desktop` (+ `desktop-by-sim` / `desktop-by-user`), `conversation/workflow`, `conversation/recent` | `conversationPrompt()` | Kontekst rozmowy: kto w niej jest, zasady pokoju z kilkoma simami, kamera, workflow, ostatnie rozmowy. |
| `turn/now` | `BotRunner.respond()` | Aktualna data, dzień tygodnia i godzina w strefie komputera (`nowText()` z `now.ts`), liczone przy każdym wywołaniu modelu. W ogonie za punktem cache; tę samą datę dostaje `understand`. |
| `turn/mode-voice`, `turn/mode-text` | `BotRunner.respond()` | Tryb bieżącej wiadomości (ogon za punktem cache). |
| `turn/summary` | `BotRunner.history()` | Opakowanie streszczenia starszej części rozmowy. |
| `turn/screen`, `turn/screen-off` | `BotRunner.lookAtScreen()` | Tryb pulpitu: nagłówek aktualnego ekranu albo notka, że ekran jest niedostępny (ogon za punktem cache). |
| `turn/budget` | `BotRunner.respond()` | Informacja dla sima, że budżet narzędzi się skończył. |
| `turn/continue` | `ChatSession` | Informacja dla sima, że user kliknął „Kontynuuj” i jest nowy budżet. |
| `understand` | `understand()` | Prompt fazy [understand](/capabilities/understand/). |
| `understand/next-ready`, `understand/next-needs_clarification`, `understand/next-ambiguous` | `understandingText()` | Linia `DALEJ:` w wyniku `understand`, według statusu. |
| `remember` | `BotRegistry.remember()` | Zbieranie faktów do [pamięci](/capabilities/memory/) po turze. |
| `recap` | `RecapWriter.write()` | Podsumowanie rozmowy i propozycja tytułu. |
| `summarize` | `ContextKeeper.maybeSummarize()` | Kroczące streszczenie rozmowy. |
| `title` | `ChatSession.autoTitle()` | Tytuł rozmowy z pierwszej wiadomości. |
| `sima` | `BotRegistry.reloadAll()` | Persona Simy — zapisywana do `persona.md`, gdy folder Simy jest zakładany. |

### Messages

Teksty, które kod składa z danych, są w jednym obiekcie `msg` (`src/messages.ts`). Każdy tekst to nazwana funkcja w przestrzeni nazw tematu, więc w logice zostaje wywołanie, a nie szablon z interpolacją: `msg.camera.off()`, `msg.shot.numbered(2, 4, id)`. Funkcje dostają gotowe wartości — `escapeXml`, przycinanie i wybór wariantu po stanie robi wołający.

| Przestrzeń | Teksty |
|---|---|
| `msg.task` | Wynik zadania albo kroku planu, gdy agent nie oddał własnego tekstu: błąd, anulowanie, przerwanie, `EVALUATE: replan`. |
| `msg.tool` | Nieznane narzędzie. |
| `msg.scope` | Notka o `@[ścieżka]` przed plikami w historii. |
| `msg.shot` | Numer obrazu z wyniku narzędzia („obraz 2 z 4”) i notka o klatce, której już nie ma. |
| `msg.camera` | Wyniki `camera.look`. |
| `msg.files` | Opis pliku, odnośniki i pliki w treści wiadomości, wyniki `files.list` / `files.read` / `files.look`. |
| `msg.recall` | Wyniki `memory.search`. |
| `msg.recap`, `msg.context`, `msg.memory` | Materiał (wiadomość usera) dla wywołań `recap`, `summarize`, `remember`; skrót starego wyniku narzędzia. |
| `msg.understand` | Materiał dla modelu, raport dla sima, błąd. |

Poza `prompts/` i `msg` zostają: teksty trybu `--mock`, komunikaty dla usera (błędy, logi, UI) oraz dopisek trybu `@sim.task` (`MENTION_ACTIONS` w `@qwe/core`).

## Prompt systemowy sima

Składany w `BotRegistry.systemPrompt()`:

1. `prompts/system.md` — kontrakt: jak mówić (głos vs tekst), `@`, narzędzia i `<nativeapi>`.
2. `{{TOOLS}}` — `toolsPrompt()` z deskryptorów capability, które sim ma w manifeście, plus `understand`, `memory.search`, `files.*` i `camera.look` (`prompts/tools/*.md`).
3. Skille sima (`skills/*.md`).
4. `persona.md`.
5. Migawka pamięci (fakty o userze + notatki sima) i lista ostatnich rozmów.

Poza cache'owanym blokiem dochodzi `conversationPrompt()`: kto jest w rozmowie, workflow rozmowy i tryb bieżącej wiadomości (głos / tekst, `@sim.task`).

## Rozmowa żyje bez okna

`ChatSession` nie zależy od podłączonych klientów. Zamknięcie karty przeglądarki tylko resetuje VAD; zadanie w tle dojeżdża, wiadomości i eventy trafiają do bazy, `unread` rośnie, a sim wołający `@user` w rozmowie, na którą nikt nie patrzy, wysyła `notify` do lobby.
