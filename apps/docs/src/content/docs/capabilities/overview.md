---
title: Przegląd
description: Narzędzia, które simy mają dziś — web, computer, skills, terminal, memory — i skąd się biorą.
sidebar:
  order: 1
status: implemented
sources:
  - plugins/web/capability.yaml
  - plugins/computer/capability.yaml
  - plugins/skills/capability.yaml
  - plugins/process/capability.yaml
  - apps/chat/src/recall.ts
---

| Tool | Capability | Gdzie się wykonuje | Stan |
|---|---|---|---|
| [`web.query`](/capabilities/web/) | `web` (`plugins/web`) | agent | Działa |
| [`computer.run`](/capabilities/computer/) | `computer` — usunięte z kodu (2026-12-24) | — | Wycofane |
| [`desktop.*`](/capabilities/desktop/) | plugin `desktop` (`plugins/desktop`) — tryb rozmowy, nie capability sima | agent + helper Swift; zrzut co krok robi chat | Eksperymentalne — bez próby z prawdziwym modelem |
| [`skill.save`](/capabilities/skills/) | `skills` (`plugins/skills`) | agent | Działa |
| [`process.exec` · `observe` · `terminate`](/capabilities/process/) | `process` (`plugins/process`) | agent → [piaskownica](/components/sandbox/) (kontener rozmowy; zgoda zależy od miejsca pracy) | Działa — świeże |
| [`memory.search`](/capabilities/memory/) | — (narzędzie lokalne) | chat server | Działa |
| [`understand`](/capabilities/understand/) | — (narzędzie lokalne) | chat server | Działa — świeże |
| [`mcp.<serwer>.<narzędzie>`](/capabilities/mcp/) | — (serwery MCP, `@qwe/mcp`) | agent | Działa — świeże |

## Skąd sim wie, co umie

```mermaid
flowchart LR
  m["AgentManifest.yaml<br/>capabilities.builtin: [web, computer, skills]"] --> p["BotRegistry.systemPrompt()"]
  y["capability.yaml<br/>tools[].usage / notes"] --> tp["toolsPrompt()"] --> p
  l["memory.search, understand<br/>(prompts/tools/*.md)"] --> p
  p --> prompt["{{TOOLS}} w prompcie sima"]
```

- Sim widzi tylko capability ze **swojego** manifestu, ale agent server ładuje unię capability wszystkich simów.
- `memory.search` i `understand` są dopisywane każdemu simowi i wykonywane w chacie (potrzebują bazy rozmów i pamięci).

## Własne narzędzia

Lokalny plugin w `agents/<name>/plugins/` albo paczka npm w `capabilities.packages`. Przewodnik: [Napisz własną capability](/capabilities/writing-plugins/).
