---
title: Eventy
description: Koperta AgentEvent, katalog eventów według warstw i droga eventu agent → SSE → chat → WS → UI → SQLite.
status: implemented
sources:
  - packages/core/src/events.ts
  - apps/agent/src/runtime.ts
  - apps/chat/src/events.ts
  - apps/chat/src/session.ts
  - plugins/computer/src/executor.ts
---

Eventy to kręgosłup Simbota. Każdy moduł tylko emituje i słucha: nowe narzędzie albo nowa animacja = nowy event + subskrybent, bez grzebania w reszcie.

## Koperta

```ts
interface AgentEvent<T = Record<string, unknown>> {
  seq: number;        // monotoniczny w obrębie procesu agenta
  type: string;       // "task.started", "computer.action", …
  at: string;         // ISO
  sessionId?: string; // rozmowa — żeby nie mieszać rozmów
  taskId?: string;
  planId?: string;
  stepId?: string;
  data: T;
}
```

## Droga eventu

```mermaid
flowchart LR
  cap["capability<br/>call.emit()"] --> rt["AgentRuntime.emit()"]
  rt --> mem["MemoryEventStore<br/>(5000 w pamięci)"]
  mem --> jsonl[("data/agent-events.jsonl")]
  mem -- "SSE /api/events/stream" --> link["AgentLink (chat)"]
  link -- "po sessionId" --> bus["bus rozmowy<br/>agent.event"]
  bus --> ws["WS → UI<br/>karty, widget, kropka"]
  bus --> db[("SQLite events<br/>(wybrane)")]
```

Zasada obserwatora: **nie streamujemy każdego odczytu DOM**. Event, gdy zmieniła się sytuacja, agent podjął akcję, trzeba usera albo koniec. Screenshoty idą po `screenshotId`, nigdy w evencie.

## Katalog: agent server

| Warstwa | Eventy | Ważne pola `data` |
|---|---|---|
| task | `task.enqueued` · `started` · `waiting` · `resumed` · `paused` · `succeeded` · `failed` · `cancelled` | `enqueued`: `kind`, `agent`, `calls`; `waiting`: `reason`, `message`, meta (np. `details`); `resumed`: `after`, `denied` (true = user kliknął „Odrzuć”); `succeeded`: `ok`, `parts` |
| plan | `plan.started` · `plan.completed` · `plan.failed` | `steps[]` (`id`, `name`, `after` / `status`, `ms`, `error`) |
| plan (milestone'y) | `plan.started` · `plan.invalid` · `plan.completed` · `plan.failed` | `kind: "milestones"`; `started`: `milestones[]` (`id`, `title`, `after`, `runIf`, `units`, `reqs`), `units[]` (`id`, `name`, `kind`, `milestone`, `dataIn`, `dataOut`, `reqs`, `after` = wszystkie zależności), `steps[]` (unity w postaci kroków, dla UI); `invalid`: `error`; `completed`/`failed`: `eval`, `milestones[]`, `units[]`, `reqs[]`, przy `done` z `?` — `unconfirmed[]` (id wymagań) |
| milestone | `milestone.started` · `milestone.achieved` · `milestone.skipped` · `milestone.failed` | `id`, `title`, `status` (`achieved` · `not_needed` · `partial` · `failed` · `blocked`), `reason` |
| unit | `unit.started` · `unit.completed` · `unit.failed` · `unit.skipped` | `id`, `stepId` (= `id`), `name`, `kind`, `milestone`, `args`, `dataIn` / `status`, `ms`, `error`, `data` / `reason` (`condition` · `dependency` · `cancelled`), `why` |
| req / data | `req.verdict` · `data.produced` | `req.verdict`: `id`, `text`, `milestone`, `unit`, `status`, `evidence`, `why`; `data.produced`: `id`, `by`, `empty`, `preview`, `items` (gdy slot to lista JSON) |
| step | `step.started` · `step.completed` · `step.failed` · `step.skipped` | `stepId`, `name`, `ms`, `data`, `error`, `reason` |
| tool | `tool.call` · `tool.result` | `name`, `args` / `ok`, `status`, `ms`, `data`, `error` |
| web | `web.started` · `web.progress` · `web.completed` | zapytanie, provider, źródła |
| web (subagent `<web>`, wszystkie z `name: "web"`) | `web.started` · `web.step` · `web.search` · `web.read` · `web.progress` · `web.completed` | `started`: `query` (cel), `mode: "agent"`, `reqs`, `dataOut`; `step`: `step`, `action` (`search` · `read` · `done` · `fail`), `query`, `url`, `think`; `search`: `step`, `query`, `provider`, `ms`, `results[]`, `skipped`, `error`; `read`: `step`, `url`, `title`, `ok`, `chars`, `text` (podgląd); `completed`: `status` (`ok` · `partial` · `failed`), `result`, `reqs[]` (`id`, `text`, `status`, `evidence`, `why`), `data`, `results[]` |
| computer | `computer.started` · `plan` · `stage` · `verify` · `observation` · `action` · `note` · `loop` · `resumed` · `completed` · `failed` · `cancelled` | `started`: `goal`, `maxSteps`, `mode` (`browser` \| `desktop`); `observation`: `url`, `title`, `screenshotId`, `hints`, `elements`; `action`: `step`, `action`, `label`, `status` (`started`, potem jeden event `completed` \| `failed` po nowej obserwacji), `error`, `outcome` (co akcja dała: „PRZEKIEROWANO na …”, „bez zmian”, „trafiono w: …”), `url` (adres po akcji); `plan`: `stages[]` (`id`, `title`, `doneWhen`, `kind`, `check`, `req`, `by`, `status`), `budget`; `stage`: `id`, `title`, `kind` (`state` \| `action` \| `info`), `status` (`done` \| `unconfirmed` \| `unmet`; `skipped` tylko w starych zapisach), `by` (dowód), `auto` (zaliczony przez executor z warunku planu), `why` (czemu nie zaliczono), `blocked`, `next`; `verify`: `ok`, `repair` (czy executor daje podejście naprawcze), `steps`, `unmet[]` (`id`, `title`, `kind`, `why`); `completed`: `result`, `steps`, `status` (`ok` \| `partial` — wynik jest, ale nie wszystkie wymagania), `unmet[]` |
| process (wszystkie z `name: "process"`) | `process.started` · `process.output` · `process.exited` · `process.denied` · `process.unavailable` | `started`: `id` (id przebiegu), `command`, `cwd`, `place` (`mode`: `session` · `folder`, `name`, `path`); `output`: `id`, `offset`, `next`, `text` — wyjście na żywo, **nie** zapisywane w SQLite (pierwsze 256 KB logu); `exited`: `id`, `status`, `exitCode`, `ms`, `output` (wycinek), `truncated`, `outputBytes`, `changed[]`; `denied`: `command`, `cwd`, `place` (user odrzucił, nic nie ruszyło); `unavailable`: `code` (`docker_down` · `image_missing` · …), `message`, `command`. Poza `output` zapisywane w SQLite |
| skills | `skill.saved` | `agent`, `name`, `description`, `path`, `chars` → chat przeładowuje prompt sima |
| mcp | `mcp.catalog` | `name`, `transport`, `state`, `error`, `tools`, `resources`, `prompts` — bez `taskId`; chat czyści cache promptów i wysyła `mcp.status` do lobby |

## Katalog: chat (in-process)

Typowana mapa `ChatEvents` w `apps/chat/src/events.ts`. Eventy agenta są re-emitowane na busie rozmowy jako `agent.event` (payload = cała koperta).

| Tor | Eventy |
|---|---|
| user | `user.utterance` · `user.heard` · `user.text` · `user.level` · `user.interrupt` · `user.command` |
| sim | `agent.state` · `bot.turn` · `agent.thinking` · `agent.error` · `reply.done` (`messageId`, `bot`, `usage?`: `cache` · `fresh` · `output`, `cut?`: `limit`, `reason`: `limit` · `context`) · `reply.removed` · `assistant.message` · `mention.user` · `mention.absent` · `chain.limit` · `tools.limit` |
| narzędzia | `tool.call` · `tool.result` (po stronie chatu: `callId`, `taskId`, `bot`, `found`, `shots`, `understanding`) |
| mowa | `say.start` · `say.text` · `say.end` · `voice.chunk` · `voice.end` · `voice.played` · `voice.abort` |
| rozmowa | `session.voice` · `session.title` · `session.reset` · `session.members` · `session.workflow` · `files.changed` · `memory.saved` |

`agent.state` ∈ `idle · listening · thinking · speaking · working · waiting_user` — napędza kropkę, widget i sidebar.

## Co jest zapisywane

| Gdzie | Co |
|---|---|
| `data/agent-events.jsonl` | wszystkie eventy agenta (append-only) |
| SQLite `events` | z agenta: `task.*`, `plan.*`, `step.*`, `milestone.*`, `unit.*`, `req.*`, `data.produced`, `tool.*`, `web.{started, completed, step, search, read}`, `computer.{started, needs_user, completed, failed, cancelled, action, observation, note, loop}`; bez szumu z chatu (`say.*`, `voice.*`, `user.level`, `agent.state`…) |

Zużycie i ucięcie odpowiedzi (`reply.done`) nie idą do `events`: są w `messages.meta` (`usage`, `cut`).

Po reloadzie UI odtwarza karty z `GET /api/sessions/:id` → `events`.

## Dodanie eventu

1. Emituj z capability: `call.emit("moja.rzecz", { … })` — koperta dostaje `taskId/sessionId/stepId` sama.
2. Jeśli UI ma go odtwarzać po reloadzie — dopisz prefiks do `PERSIST_AGENT` w `apps/chat/src/session.ts`.
3. Obsłuż w `apps/chat/public/ui/cards.js` (karta) albo `widget.js`.
4. Dopisz go do tabeli wyżej.
