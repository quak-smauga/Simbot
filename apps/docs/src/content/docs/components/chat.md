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
| `prompts/*.md` | Wszystkie teksty pisane dla modelu. `prompts/system.md` to [kontrakt sima](/contracts/nativeapi/#prompt-systemowy). |

## Prompty

Każdy tekst pisany dla modelu leży w `apps/chat/prompts/<slug>.md`; w kodzie zostaje tylko składanie. Slug to ścieżka pliku bez `.md` (`recap`, `turn/budget`). `prompt(slug, vars)` z `src/prompts.ts` czyta plik i podstawia znaczniki `{{WIELKIE_LITERY}}`:

- plik jest czytany przy każdym wywołaniu — poprawka w `.md` działa od następnej tury, bez restartu (prompt systemowy sima jest dodatkowo trzymany w `BotRegistry` do przeładowania sima albo zmiany profilu usera);
- podstawienie jest jednoprzebiegowe: wartość wstawiona do promptu (skill, pamięć, workflow) nie jest już skanowana;
- znacznik bez wartości i brak pliku to błąd (`prompt turn/budget: brak wartości dla {{BUDGET}}`), a nie dziura w prompcie;
- końcowe puste linie pliku są obcinane.

| Slug | Składa | Do czego |
|---|---|---|
| `system` | `buildSystemPrompt()` | Kontrakt sima. Znaczniki: `{{BOT}}`, `{{USER}}`, `{{USER_SLUG}}`, `{{TOOLS}}`, `{{MAX_HOPS}}`, `{{SKILLS}}`, `{{MEMORY}}`. |
| `tools/understand`, `tools/memory-search`, `tools/files`, `tools/camera` | `buildSystemPrompt()` | Opisy narzędzi chat servera, które ma każdy sim — dopisywane do `{{TOOLS}}`. |
| `system/skills` | `buildSystemPrompt()` | Sekcja umiejętności (`{{SKILLS}}`). |
| `system/memory-user`, `system/memory-sim` | `memoryPrompt()` | Sekcje pamięci wstawiane w `{{MEMORY}}`. |
| `conversation`, `conversation/members`, `conversation/solo`, `conversation/room`, `conversation/camera`, `conversation/workflow`, `conversation/recent` | `conversationPrompt()` | Kontekst rozmowy: kto w niej jest, zasady pokoju z kilkoma simami, kamera, workflow, ostatnie rozmowy. |
| `turn/mode-voice`, `turn/mode-text` | `BotRunner.respond()` | Tryb bieżącej wiadomości (ogon za punktem cache). |
| `turn/summary` | `BotRunner.history()` | Opakowanie streszczenia starszej części rozmowy. |
| `turn/budget` | `BotRunner.respond()` | Informacja dla sima, że budżet narzędzi się skończył. |
| `understand` | `understand()` | Prompt fazy [understand](/capabilities/understand/). |
| `understand/next-ready`, `understand/next-needs_clarification`, `understand/next-ambiguous` | `understandingText()` | Linia `DALEJ:` w wyniku `understand`, według statusu. |
| `remember` | `BotRegistry.remember()` | Zbieranie faktów do [pamięci](/capabilities/memory/) po turze. |
| `recap` | `RecapWriter.write()` | Podsumowanie rozmowy i propozycja tytułu. |
| `summarize` | `ContextKeeper.maybeSummarize()` | Kroczące streszczenie rozmowy. |
| `title` | `ChatSession.autoTitle()` | Tytuł rozmowy z pierwszej wiadomości. |
| `sima` | `BotRegistry.reloadAll()` | Persona Simy — zapisywana do `persona.md`, gdy folder Simy jest zakładany. |

Poza `prompts/` zostają: nagłówki sekcji, w które kod układa dane (materiał `understand`, raport `understand`, transkrypty), treść wyników narzędzi oraz dopisek trybu `@sim.task` (`MENTION_ACTIONS` w `@qwe/core`).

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
