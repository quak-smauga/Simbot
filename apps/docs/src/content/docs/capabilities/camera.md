---
title: Kamera z telefonu
description: Telefon jako oko simów — osobny serwer HTTPS ze stroną kamery, ostatnia klatka w pamięci, lokalne narzędzie camera.look.
sidebar:
  order: 7
status: implemented
sources:
  - apps/chat/src/camera.ts
  - apps/chat/src/session.ts
  - apps/chat/src/chat.ts
  - apps/chat/public/cam.html
  - apps/chat/public/ui/camera.js
---

Telefon w tej samej sieci Wi-Fi otwiera stronę Simbota, daje jej kamerę i co ~0,4 s wysyła klatkę JPEG. Simbot trzyma **tylko ostatnią klatkę, w pamięci** — nic nie nagrywa. Sim patrzy narzędziem `camera.look`.

```mermaid
flowchart LR
  P[Telefon: /cam, getUserMedia] -- "POST /cam/frame (HTTPS, token)" --> C[Camera: ostatnia klatka]
  U[UI: menu → Kamera z telefonu] -- "/api/camera (127.0.0.1)" --> C
  S[Sim: camera.look] --> C
  C -- "<data>/screenshots/shot_….jpg → meta.shots" --> M[model w następnym kroku]
```

## Dwa serwery

| | Adres | Kto wchodzi |
|---|---|---|
| Chat server | `127.0.0.1:QWE_CHAT_PORT` | tylko ten komputer — bez zmian |
| Serwer kamery | `0.0.0.0:QWE_CAM_PORT` (domyślnie `3443`), HTTPS | telefon w sieci lokalnej, **tylko z tokenem** |

Serwer kamery wstaje dopiero po włączeniu kamery w UI (menu ⋯ → „Kamera z telefonu”) i gaśnie po wyłączeniu albo z chat serverem. Obsługuje wyłącznie:

| Metoda | Ścieżka | Opis |
|---|---|---|
| `GET` | `/cam?t=<token>` | strona dla telefonu (`public/cam.html`) |
| `POST` | `/cam/frame?t=<token>` | surowy JPEG, maks. 3 MB; inne dane → 400 |

Bez poprawnego tokenu każda ścieżka zwraca 403. Token jest losowy, nowy przy każdym włączeniu kamery — stary adres przestaje działać.

**HTTPS**: przeglądarka daje kamerę tylko bezpiecznej stronie, więc Simbot generuje własny certyfikat (`openssl`, pliki w `<data>/camera/`, nowy po zmianie adresu IP komputera). Telefon pokaże ostrzeżenie — trzeba je raz zaakceptować.

## Strona na telefonie

`getUserMedia` z tylną kamerą (lista obiektywów do wyboru, gdy telefon ma ich kilka), klatka skalowana do 1280 px dłuższego boku, JPEG 0,72, `POST` co 0,4 s (następna dopiero po odpowiedzi). Blokada wygaszania ekranu przez `navigator.wakeLock`, gdy przeglądarka ją ma — uśpiony ekran zatrzymuje kamerę.

## Po stronie Simbota

| Metoda | Ścieżka | Opis |
|---|---|---|
| `GET` | `/api/camera` | `{ on, url, urls, port, lastAt, live, error?, qr }` — `qr` to SVG z adresem strony, `live` = klatka młodsza niż 5 s |
| `POST` | `/api/camera` | `{ on: boolean }` włącza / wyłącza serwer kamery |
| `GET` | `/api/camera/frame` | ostatnia klatka (`image/jpeg`) — podgląd w okienku |

Wszystkie trzy tylko z UI Simbota (`fromOwnUi`).

## Narzędzie `camera.look`

Lokalne narzędzie chat servera (jak `files.*`), opisane w prompcie systemowym każdego sima. Gdy kamera jest włączona, kontekst rozmowy dostaje linię „Kamera jest włączona”.

```xml
<camera.look></camera.look>
```

- Czeka na klatkę zrobioną **po** wywołaniu (do 4 s) — „spójrz po ruchu” pokazuje stan po ruchu, nie sprzed.
- Klatka jest zapisywana do `<data>/screenshots/` i trafia do modelu w następnym kroku jako `meta.shots` — ten sam tor co obrazy z wyników [MCP](/capabilities/mcp/); sim widzi naraz 4 ostatnie obrazy (także po kolejnej wiadomości usera; klatka starsza niż 10 minut wraca do notki), ponumerowane od najstarszego (`[obraz 3 z 4: …]`, ostatni z dopiskiem „najnowszy”).
- Klatka jest też na karcie narzędzia w wątku (miniatura, po kliknięciu pełny obraz) — event `tool.result` niesie `shots`.
- W jednym planie można połączyć ruch i spojrzenie (`mcp.robot.jedz` → `camera.look`): kroki wykonują się po kolei, to jedno wywołanie z budżetu.
- Kamera wyłączona, telefon nie nadaje albo model bez vision → wynik `ok="false"` z opisem, co user ma zrobić.

## Ograniczenia

- Jeden telefon naraz (ostatnia klatka wygrywa). Bez dźwięku i bez nagrywania.
- Każdy sim w rozmowie może patrzeć — nie ma jeszcze przełącznika per sim.
- Klatki z `camera.look` zostają w `<data>/screenshots/`.
