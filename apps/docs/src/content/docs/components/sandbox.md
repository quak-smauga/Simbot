---
title: Piaskownica (sandboxd)
description: Daemon piaskownicy — osobny proces, który każdej rozmowie stawia kontener Dockera z jej folderem plików jako /workspace i uruchamia w nim polecenia. API po gnieździe unixowym, stan na dysku.
sidebar:
  order: 8
status: partial
sources:
  - apps/sandbox/src/daemon.ts
  - apps/sandbox/src/runs.ts
  - apps/sandbox/src/paths.ts
  - apps/sandbox/src/place.ts
  - apps/sandbox/src/docker.ts
  - apps/sandbox/src/client.ts
  - apps/sandbox/src/index.ts
  - apps/sandbox/src/selftest.ts
  - packages/cli/src/sandbox.ts
  - docker/sandbox.Dockerfile
  - docker/sandbox-run.sh
---

`qwe-sandboxd` (`apps/sandbox`) uruchamia polecenia simów. Korzysta z niego terminal sima ([`process.*`](/capabilities/process/)), komendy `qwe sandbox …` i klient `@qwe/sandbox`. `status: partial`, bo sieć jest wyłączona (bez instalacji paczek), a obraz buduje się ręcznie.

- Jedna rozmowa = jeden kontener. Wstaje leniwie, przy pierwszym poleceniu.
- `/workspace` w kontenerze to **miejsce pracy** rozmowy: domyślnie folder plików rozmowy (`<data>/sessions/<id>/files/`) albo folder wskazany przez usera; w obu przypadkach to także [korzeń plików rozmowy](/capabilities/files/) — panel plików i `files.*` patrzą na to samo miejsce (zob. „Miejsce pracy”).
- Daemon jest **osobnym procesem** i nie trzyma stanu w pamięci. Prawda leży w Dockerze (kontenery z etykietami) i na dysku (przebiegi). Restart chatu, agenta albo samego daemona niczego nie gubi.

## Co przeżywa co

| Zdarzenie | Skutek |
|---|---|
| Restart chatu / agenta / Electrona | nic — daemon i kontenery działają dalej |
| Daemon pada w trakcie polecenia | polecenie leci dalej w kontenerze; wynik czeka w plikach i jest do odczytania po starcie daemona |
| Restart Dockera albo komputera | kontenery znikają, procesy w tle giną. Pliki rozmowy i wyniki zakończonych przebiegów zostają; niedokończony przebieg ma stan `lost`; następne polecenie stawia nowy kontener |
| Rozmowa bez poleceń przez 30 min | kontener usuwany (`QWE_SANDBOX_IDLE_MIN`), pliki zostają |
| Usunięcie rozmowy | kontener usuwany przy najbliższych porządkach (co minutę) |
| Przebudowa obrazu | kontener wymieniany przy najbliższym poleceniu, o ile nic w nim nie leci |

## Izolacja

Kontener startuje z takimi ograniczeniami (`doEnsure()` w `daemon.ts`):

| Co | Jak |
|---|---|
| System plików | rootfs tylko do odczytu; zapis w `/workspace`, `/runs`, `/tmp` (256 MB) i `/home/sandbox` (512 MB) — dwa ostatnie w pamięci, znikają z kontenerem |
| Host | zamontowane są wyłącznie folder plików rozmowy i folder logów przebiegów; żadnego gniazda Dockera, kluczy ani reszty dysku |
| Sieć | brak (`--network none`) — `npm install` i `pip install` nie zadziałają |
| Uprawnienia | user `sandbox` (uid 1000), `--cap-drop ALL`, `no-new-privileges` |
| Zasoby | 2 GB pamięci, 2 CPU, 256 procesów (`QWE_SANDBOX_MEMORY`, `QWE_SANDBOX_CPUS`) |
| Czas | każde polecenie ma limit (domyślnie 60 s, maks. 3600 s) egzekwowany w kontenerze; po limicie ginie cała grupa procesów |

Na macOS Docker Desktop i OrbStack trzymają kontenery w maszynie wirtualnej z Linuksem, więc od hosta dzieli je też granica VM.

**Folder rozmowy to dane niezaufane.** Polecenie może w nim założyć dowiązanie do dowolnej ścieżki. Dlatego:

- `files.*` i panel plików w chat serverze nie czytają ani nie pokazują ścieżek, które po rozwinięciu dowiązań leżą poza miejscem pracy (`inside()` w `apps/chat/src/files.ts`), i nie zapisują przez takie dowiązania (`guardWrite()`),
- daemon czyta pliki przebiegów bez podążania za dowiązaniami (`O_NOFOLLOW`), nowe zakłada z `O_EXCL`, a opis przebiegu trzyma w folderze, którego kontener nie widzi.

## Obraz

`docker/sandbox.Dockerfile` → `qwe/sandbox:1` (`qwe sandbox build`): Debian bookworm, Node 22, Python 3 z pip i venv, git, ripgrep, jq, curl, zip. Do obrazu trafia `qwe-run` (`docker/sandbox-run.sh`) — opakowanie każdego polecenia.

Kontener ma etykiety: `qwe.sandbox=1`, `qwe.sandbox.session=<id rozmowy>`, `qwe.sandbox.data=<skrót katalogu danych>` (dwa daemony na różnych `QWE_DATA_DIR` nie ruszają nawzajem swoich kontenerów), `qwe.sandbox.image=<id obrazu>`. Nazwa: `qwe-sbx-<skrót>-<id rozmowy>`.

## Miejsce pracy

`<data>/sessions/<id>/sandbox/place.json` (`{ root, ask? }`, `place.ts`) mówi, co jest w `/workspace`. Bez pliku albo z `root: null` — folder plików rozmowy; z `root` — ten folder hosta. Plik zapisuje serwer chatu po wyborze usera w UI (`writePlace()`, walidacja `validateRoot()`); daemon go tylko czyta (`viewPlace()`).
Kontener nosi etykietę `qwe.sandbox.root` z zamontowanym folderem. Gdy przy następnym poleceniu miejsce jest inne niż etykieta, `ensure` usuwa kontener i stawia nowy. Opis przebiegu zapamiętuje `root`, więc `changed` liczy się względem folderu, w którym polecenie działało.

`ask` to ustawienie zgody dla pluginu `process` (daemon go nie używa); zmiana `root` je zeruje.

## Przebieg

Jedno polecenie to jeden **przebieg**. Daemon zapisuje polecenie do pliku i woła `docker exec -d … qwe-run <id> <limit>`; od tej chwili polecenie nie zależy od daemona.

```
<data>/sessions/<id>/files/        → /workspace (albo folder z place.json)
<data>/sessions/<id>/sandbox/      tylko host: <run>.json (opis), <run>.stop, activity, place.json
<data>/sessions/<id>/sandbox/io/   → /runs: <run>.cmd  .log (stdout + stderr)  .mark  .pid  .exit
```

Stan wynika z plików (`viewRun()` w `runs.ts`):

| `status` | Kiedy |
|---|---|
| `running` | nie ma `.exit`, a kontener, w którym przebieg ruszył, działa |
| `completed` | kod wyjścia 0 |
| `failed` | kod różny od 0 |
| `timed_out` | kod 124 (limit czasu) albo 137 (dobity po limicie) |
| `cancelled` | przerwany przez `stop` |
| `lost` | nie ma `.exit` i tamtego kontenera już nie ma (restart Dockera, usunięcie) |

Wynik przebiegu (`Run`): `id`, `session`, `cmd`, `cwd`, `timeoutS`, `startedAt`, `container`, `status`, `exitCode`, `durationMs`, `outputBytes`, `log` (ścieżka pełnego logu na hoście) oraz — przy odczycie pojedynczego przebiegu — `output` (stdout + stderr; powyżej 6 KB początek 1,5 KB i koniec 4,5 KB, `truncated: true`) i `changed` (pliki w miejscu pracy zmienione od startu, do 200, bez `node_modules`, `.git`, `.venv`; usuniętych nie wykrywa).

Polecenie wykonuje `bash`: `&&`, potoki i przekierowania działają. Każde startuje od zera w `/workspace` (albo w `cwd`) — zmienne środowiska i `cd` nie przechodzą między poleceniami; stan trzyma się w plikach.

Daemon trzyma 200 ostatnich przebiegów rozmowy; starsze usuwa przy porządkach.

## API

HTTP po gnieździe unixowym `<data>/sandbox/sandboxd.sock` (prawa 0600, czyli tylko procesy tego usera; przeglądarka tam nie sięgnie). Do ręcznych prób: `curl --unix-socket data/sandbox/sandboxd.sock http://x/health`.

| Metoda i ścieżka | Co robi |
|---|---|
| `GET /health` | `{ ok, version, pid, dataDir, image, idleMin, docker: { ok, version \| error }, imageReady, sessions: [{ session, container, id, state }] }` |
| `POST /shutdown` | zatrzymuje daemona; kontenery zostają |
| `POST /sessions/:id/ensure` | kontener rozmowy istnieje i działa → `{ session, container, id, created }` |
| `POST /sessions/:id/runs` | `{ cmd, cwd?, timeoutS?, waitS? }` → `Run`. Sam stawia kontener. Czeka na wynik do `waitS` (domyślnie do końca); `waitS: 0` oddaje od razu `running` — proces w tle |
| `GET /sessions/:id/runs` | 50 ostatnich przebiegów, bez `output` |
| `GET /sessions/:id/runs/:run?waitS=N` | przebieg z `output` i `changed`; `waitS` > 0 czeka na koniec |
| `GET /sessions/:id/runs/:run/log?from=N` | tekst logu od bajtu `N` (do 256 KB). Nagłówki: `x-next-offset`, `x-log-size`, `x-run-status` — podgląd na żywo przez odpytywanie |
| `POST /sessions/:id/runs/:run/stop` | TERM dla grupy procesów polecenia, po 5 s KILL → `Run` |
| `DELETE /sessions/:id` | usuwa kontener; pliki i wyniki zostają → `{ removed }` |

Daemon nie przyjmuje ścieżek hosta. Dostaje id rozmowy i sam wyprowadza foldery (`paths.ts`); `cwd` to ścieżka względna w folderze rozmowy.

Błędy: `{ error: { code, message } }`.

| `code` | HTTP | Kiedy |
|---|---|---|
| `docker_down` | 503 | Docker nie działa albo nie ma polecenia `docker` |
| `image_missing` | 409 | brak obrazu — `qwe sandbox build` |
| `bad_request` | 400 | puste polecenie, nieistniejący `cwd`, złe id rozmowy |
| `not_found` | 404 | nie ma takiego przebiegu albo ścieżki |
| `start_failed` | 500 | polecenie nie wystartowało w kontenerze w 5 s |
| `docker_error` | 502 | inny błąd Dockera |

## Klient

`@qwe/sandbox` eksportuje `sandboxClient(dataDir)`: `health()`, `ensureDaemon()`, `ensure(sid)`, `run(sid, { cmd, cwd, timeoutS, waitS })`, `get(sid, run, waitS)`, `list(sid)`, `log(sid, run, from)`, `stop(sid, run)`, `remove(sid)`, `shutdown()`. Z tego samego wejścia: `readPlace`, `writePlace`, `viewPlace`, `validateRoot` (miejsce pracy) oraz `writePreview`, `previewUrl` (adres [podglądu po HTTP](/capabilities/process/) w `<data>/sandbox/preview.json`). `@qwe/sandbox/daemon` eksportuje `startDaemon()` (testy stawiają daemona w procesie).

`ensureDaemon()` sprawdza `/health`; gdy daemon nie odpowiada, stawia go w tle jako **odłączony** proces (wyjście do `<data>/sandbox/sandboxd.log`) i czeka do 15 s. Daemon postawiony w ten sposób przeżywa zamknięcie procesu, który go postawił.

## Uruchamianie

| Jak | Kiedy |
|---|---|
| `ensureDaemon()` z klienta / `qwe sandbox exec` | sam z siebie, przy pierwszym użyciu |
| `qwe sandbox start` / `stop` | ręcznie, w tle |
| `qwe sandbox serve` | na pierwszym planie, z logiem w terminalu |
| `qwe sandbox install` / `uninstall` | LaunchAgent `dev.qwe.sandboxd` w `~/Library/LaunchAgents`: start przy logowaniu i po awarii (macOS) |

Pod jednym gniazdem działa jeden daemon: drugi start kończy się od razu z komunikatem, że daemon już działa. Przy starcie i co minutę daemon robi porządki: usuwa kontenery zatrzymane, bez ruchu i po usuniętych rozmowach.

Komendy: [CLI](/components/cli/). Zmienne: [Konfiguracja](/development/configuration/#piaskownica).
