---
title: Serwery MCP
description: Wiele serwerów Model Context Protocol jako narzędzia simów — konfiguracja, połączenia (stdio i HTTP), tagi nativeapi, dostęp per sim, potwierdzenia.
sidebar:
  order: 6
status: implemented
sources:
  - packages/core/src/mcp.ts
  - packages/mcp/src/client.ts
  - packages/mcp/src/manager.ts
  - apps/chat/src/chat.ts
  - apps/agent/src/index.ts
  - apps/agent/src/runtime.ts
  - apps/chat/src/mcp.ts
  - apps/chat/src/bots.ts
  - robot-mcp.mjs
  - test-mcp.mjs
  - apps/chat/public/ui/mcp.js
---

Serwer MCP to zewnętrzny proces albo usługa, która wystawia **narzędzia**, **zasoby** i **prompty** w standardzie [Model Context Protocol](https://modelcontextprotocol.io). Simbot jest klientem: łączy się z wieloma serwerami naraz i podaje ich narzędzia simom jako zwykłe tagi [nativeapi](/contracts/nativeapi/).

```xml
<nativeapi>
  <mcp.kwak.nakarm_kaczki>{"okruszki": 25}</mcp.kwak.nakarm_kaczki>
</nativeapi>
```

## Kto co robi

```mermaid
flowchart LR
  ui["UI: Serwery MCP"] -->|"PUT /api/mcp/:name"| chat[Chat server]
  chat -->|pisze| cfg[("data/mcp.json")]
  chat -->|"POST /api/mcp/reload"| agent[Agent server]
  agent -->|czyta| cfg
  agent -->|"stdio / HTTP"| s1[serwer MCP]
  agent -->|"stdio / HTTP"| s2[serwer MCP]
  agent -->|pisze| cat[("data/mcp-catalog.json")]
  chat -->|"czyta → prompt sima"| cat
  agent -. "event mcp.catalog" .-> chat
```

- **Agent** (`McpManager` z `@qwe/mcp`) trzyma połączenia. Jeden klient na serwer, połączenie żyje między zadaniami, więc serwer stdio zachowuje swój stan. Przy zamknięciu agenta podprocesy są zamykane.
- **Chat** nie łączy się z serwerami. Pisze konfigurację, prosi agenta o `reload` i buduje sekcję promptu z katalogu na dysku — dzięki temu sim zna narzędzia, zanim agent wstanie.
- Agent łączy serwery w tle przy starcie. Pierwsze wywołanie narzędzia czeka na swoje połączenie; zerwane połączenie jest wznawiane przy następnym wywołaniu.
- **Zapis nie czeka na połączenie.** `PUT` i `reconnect` w chacie odpowiadają od razu stanem `connecting`; wynik przychodzi przez WS lobby (`mcp.status`) i `GET /api/mcp`. Agent ma 15 s na handshake. Gdy agent w ogóle nie wstanie, serwer ma stan `error` z tym powodem.
- **Czy serwer HTTP nadal żyje**, sprawdza tylko otwarta zakładka ustawień: co 10 s `POST /api/mcp/check`, a agent wysyła `ping` do połączonych serwerów HTTP (limit 4 s; serwer zajęty wywołaniem jest pomijany). W tle nikt nie odpytuje. Koniec procesu stdio agent widzi od razu.
- Gdy serwer HTTP padnie w trakcie rozmowy, wywołanie wraca jako `unavailable` z powodem, a serwer dostaje stan `error`; następne wywołanie próbuje połączyć od nowa.
- Zmiana, usunięcie albo ponowne łączenie serwera w trakcie łączenia porzuca starą próbę: jej klient jest zamykany, a wynik nie nadpisuje nowszego stanu.

## Konfiguracja: `data/mcp.json`

Format `mcpServers`, taki jak w innych klientach MCP. Plik ma uprawnienia `0600` (trzyma sekrety) i leży w `data/`, czyli poza gitem.

```json
{
  "mcpServers": {
    "kwak": { "command": "node", "args": ["kwak-mcp.mjs"] },
    "zdalny": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" }, "confirm": "always" }
  }
}
```

| Pole | Opis |
|---|---|
| `command`, `args`, `env`, `cwd` | serwer **stdio** — podproces agenta. Ścieżki względne liczą się od korzenia repo (albo `cwd`). `node` oznacza ten sam Node, na którym działa agent. |
| `url`, `headers` | serwer **Streamable HTTP** — jeden endpoint, sesja w `Mcp-Session-Id` |
| `enabled` | `false` = skonfigurowany, ale nie łączymy |
| `confirm` | kiedy pytać usera przed wywołaniem: `destructive` (domyślnie — gdy narzędzie deklaruje `destructiveHint`), `always`, `never` |
| `timeoutMs` | limit jednego wywołania (domyślnie 60 s) |

Nazwa serwera: małe litery, cyfry, `-` i `_` (max 32), bez kropek — jest częścią tagu.

## Dostęp per sim

Sim woła tylko serwery ze swojego manifestu:

```yaml
capabilities:
  mcp: [kwak]
```

Ustawia się to na stronie serwera („Kto może używać”) albo na stronie sima. Zmiana samego dostępu (`PUT` z samym `sims`) nie łączy serwera od nowa. Sprawdza to agent przy każdym wywołaniu (czyta manifest na świeżo) — sim bez dostępu dostaje wynik `status="forbidden"`.

## Narzędzia w nativeapi

| Tag | Co robi |
|---|---|
| `<mcp.SERWER.NARZĘDZIE>{json}</…>` | `tools/call`. Argumenty to **jeden obiekt JSON** w treści tagu. Narzędzie bez parametrów → pusty tag. |
| `<mcp.call server="…" tool="…">{json}</mcp.call>` | to samo dla nazw narzędzi, których nie da się zapisać tagiem |
| `<mcp.read server="…">URI</mcp.read>` | `resources/read` |
| `<mcp.prompt server="…" name="…">{json}</mcp.prompt>` | `prompts/get` — sim dostaje tekst szablonu jako dane |
| `<mcp.tools server="…"/>` | lista narzędzi, zasobów i promptów na żywo |

`server` można pominąć, gdy sim ma dostęp do jednego serwera. Tagi działają też jako kroki [planu](/contracts/nativeapi/#plan).

Argumenty (`mcpArguments`): JSON w treści jest podstawą. Dodatkowo atrybuty tagu są rzutowane według `inputSchema` (`ile="3"` → liczba), a sama treść bez JSON-a trafia do jedynego wymaganego parametru. Braki i zły JSON wracają jako `status="bad_arguments"` z listą parametrów.

### Wynik

| Sytuacja | `ok` | `status` |
|---|---|---|
| narzędzie zwróciło treść | `true` | — |
| narzędzie zgłosiło błąd (`isError: true`) | `false` | `tool_error` |
| nieznane narzędzie | `false` | `unknown_tool` |
| złe argumenty | `false` | `bad_arguments` |
| serwer nie działa / wyłączony | `false` | `unavailable` |
| sim nie ma dostępu | `false` | `forbidden` |

Bloki `text` idą do modelu (limit 12 000 znaków), obrazy są zapisywane jak zrzuty ekranu (`/api/screenshots/:id`), a ich id wracają w `data.images`; `structuredContent` trafia do `data.structured`.

**Obraz z narzędzia widzi też sim.** Chat server zapisuje id przy wyniku narzędzia (`meta.shots` wiadomości `tool`) i w następnym kroku dokłada obraz do promptu z `<data>/screenshots` — tak jak plik po `files.look`. Warunki: model rozmowy ma vision, a obraz jest jednym z ostatnich 4 w rozmowie i ma mniej niż 10 minut (`SHOTS_MAX`, `SHOTS_TTL_MS` w `apps/chat/src/chat.ts`); każdy widoczny obraz ma numer (`[obraz 2 z 4 — najnowszy: …]`, od najstarszego), starsze zostają jako notka `[obraz z narzędzia: … — starszy, już nie w kontekście]`. Dzięki temu serwer MCP może oddać np. klatkę z kamery, a sim ją opisze.

## Prompt sima

`mcpPrompt()` dokleja do sekcji narzędzi listę serwerów sima: tag z przykładową treścią JSON, opis, parametry (`*` = wymagany), zasoby i prompty. Limity: 40 narzędzi, 20 zasobów i 10 promptów na serwer — reszta przez `mcp.tools`.

Opisy narzędzi i `instructions` pochodzą od serwera, więc w prompcie są oznaczone jako **dane, nie polecenia**. To samo dotyczy wyników.

## Bezpieczeństwo

- Serwer stdio to **polecenie uruchamiane na komputerze usera**. Endpointy `/api/mcp` w chacie przyjmują żądania tylko z własnego UI: `Host` musi być lokalny, a `Origin` (jeśli jest) równy `Host`. Strona otwarta w przeglądarce nie doda serwera przez `fetch` na `127.0.0.1`.
- UI nie dostaje wartości `env` ani `headers` — tylko klucze z maską. Zapis z maską zostawia starą wartość.
- Potwierdzenia (`confirm`) idą tą samą ścieżką co w `computer.run`: `task.waiting` z `CONFIRM_ACTION` i szczegółami (serwer, narzędzie, argumenty).

## Klient (`@qwe/mcp`)

Własny, bez zależności: JSON-RPC 2.0, protokół `2025-06-18`, `initialize` → `notifications/initialized`, paginacja list, `ping`, anulowanie (`notifications/cancelled`), odświeżenie katalogu po `list_changed`.

| Transport | Szczegóły |
|---|---|
| stdio | jedna wiadomość JSON na linię; `stderr` serwera leci do logu agenta z prefiksem `[mcp:nazwa]` |
| Streamable HTTP | `POST`, odpowiedź jako JSON albo strumień SSE; wygasła sesja (404) → ponowny handshake |

Nieobsługiwane: OAuth, stary transport HTTP+SSE (dwa endpointy), żądania serwer → klient poza `ping` (sampling, elicitation, roots).

## UI

Ustawienia (⌘,) → **Serwery MCP** (`#mcp`): trzy widoki w tym samym oknie, `Esc` cofa o jeden.

- **Lista** — kropka stanu, liczba narzędzi i simy z dostępem, włącznik (`enabled`). Przy błędzie powód i przycisk: „Połącz ponownie” albo „Zmień token”, gdy serwer odrzucił autoryzację (`denied`, HTTP 401/403).
- **Strona serwera** — Edytuj, Połącz ponownie, Usuń (pyta w miejscu), dostęp simów jednym kliknięciem, narzędzia z parametrami (typ, opis) po rozwinięciu i plakietką „pyta o zgodę” według `confirm`, zasoby, prompty, opis od serwera.
- **Formularz** — „Adres” albo „Polecenie”, nazwa (podpowiadana, po dodaniu stała), simy; nagłówki / zmienne i zgoda są pod „Więcej opcji”. Pól `cwd` i `timeoutMs` formularz nie pokazuje, ale ich nie kasuje. Po zapisie wraca od razu, a serwer pokazuje „Łączę…”, potem wynik (i dymek).

Na stronie sima sekcja „Serwery MCP” z przełącznikami. Karta zadania nazywa się `serwer · narzędzie`.

## Serwery testowe

`kwak-mcp.mjs` w korzeniu repo (stdio albo `--http 3333`): narzędzia `kwaknij`, `rzuc_kostka`, `madrosc_kaczki`, `nakarm_kaczki`, `wkurz_kaczke` (zawsze błąd), zasoby `kwak://staw` i `kwak://regulamin`, prompt `kaczy_debugging`.

`test-mcp.mjs` w korzeniu repo (tylko HTTP, tylko `127.0.0.1`) — do sprawdzania samego połączenia. Uruchamiasz go obok i dodajesz w ustawieniach jako adres URL `http://localhost:3335/mcp`.

| Flaga | Co daje |
|---|---|
| `--port 4000` | inny port (domyślnie 3335) |
| `--wolno 6` | handshake trwa 6 s — widać „Łączę…”; powyżej 15 s kończy się błędem |
| `--token tajne` | wymaga nagłówka `Authorization: Bearer tajne`, inaczej 401 |

Narzędzia: `echo`, `lista_notatek`, `dodaj_notatke`, `usun_notatke` (`destructiveHint` → pytanie o zgodę), `poczekaj` (0–30 s), `blad` (zawsze błąd); zasób `test://notatki`, prompt `podsumuj_notatki`.

Oba serwery uruchamia selftest `pnpm --filter @qwe/mcp test`.

## Serwer robota

`robot-mcp.mjs` w korzeniu repo (stdio albo `--http 3334`, tylko `127.0.0.1`) steruje jeżdżącym robotem Simbota: ESP32 + mostek L298N + podwozie 2WD. Bez zależności, tak jak `kwak-mcp.mjs`. Serwer tłumaczy wywołania MCP na HTTP API firmware:

| Firmware | Co robi |
|---|---|
| `POST /api/move` `{ direction, duration_ms }` | ruch `forward` / `backward` / `left` / `right` na zadany czas; firmware sam staje i przycina czas do 1200 ms |
| `POST /api/stop` | natychmiastowy stop |
| `GET /api/status` | `moving`, `wifi`, `ip` (bez tokenu) |

`move` i `stop` wymagają nagłówka `X-Simbot-Token`.

| Narzędzie | Argumenty | Uwagi |
|---|---|---|
| `jedz` | `kierunek` (`przod` \| `tyl` \| `lewo` \| `prawo`), `czas_ms` (50–1200) | wraca, gdy robot już stoi; `lewo` / `prawo` to obrót w miejscu |
| `sekwencja` | `ruchy`: lista `{kierunek, czas_ms}`, najwyżej 12 | cała lista jest sprawdzana przed pierwszym ruchem; przy błędzie w trakcie robot dostaje `stop` |
| `stop` | — | działa zawsze |
| `status` | — | tylko odczyt (`readOnlyHint`) |

Zasób `robot://instrukcja` opisuje, jak jeździć: robot nie ma czujników, więc steruje się czasem, a nie odległością. Wywołania idą po kolei (dwa naraz się nie nakładają). Błąd robota (wyłączony, zły token, zły kierunek) wraca jako wynik narzędzia z `isError`, nie jako błąd protokołu.

Zmienne środowiskowe serwera (w `data/mcp.json` → `env`):

| Zmienna | Znaczenie |
|---|---|
| `ROBOT_URL` | adres robota, domyślnie `http://simbot.local` (mDNS). Po pierwszym `status` serwer rozmawia po IP, które robot podał |
| `ROBOT_TOKEN` | `apiToken` z firmware. Bez niego działa tylko `status` |

```json
{
  "mcpServers": {
    "robot": { "command": "node", "args": ["robot-mcp.mjs"], "env": { "ROBOT_URL": "http://simbot.local", "ROBOT_TOKEN": "…" } }
  }
}
```

Sim potrzebuje `robot` na liście `capabilities.mcp` w manifeście. Żadne narzędzie nie ma `destructiveHint`, więc przy domyślnej polityce ruch nie pyta o zgodę; `"confirm": "always"` w konfiguracji serwera włącza potwierdzenie każdego ruchu.

```xml
<nativeapi>
  <mcp.robot.sekwencja>{"ruchy": [{"kierunek": "przod", "czas_ms": 400}, {"kierunek": "prawo", "czas_ms": 250}]}</mcp.robot.sekwencja>
</nativeapi>
```
