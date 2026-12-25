---
title: Pliki rozmowy
description: Korzeń plików rozmowy (folder rozmowy albo własny folder usera — ten sam, w którym pracuje terminal), panel plików z obserwowaniem zmian, @[ścieżka], pliki w kontekście modelu (budżet) i lokalne narzędzia files.list / files.read / files.look.
sidebar:
  order: 6
status: implemented
sources:
  - apps/chat/src/files.ts
  - apps/chat/src/watch.ts
  - apps/chat/src/chat.ts
  - apps/chat/src/session.ts
  - apps/chat/public/ui/attach.js
  - apps/chat/public/ui/files.js
---

Rozmowa ma **jeden korzeń plików** — ten sam folder, który [piaskownica](/components/sandbox/) pokazuje terminalowi jako `/workspace` (`viewPlace().dir`):

| Miejsce pracy | Korzeń plików |
|---|---|
| folder rozmowy (domyślnie) | `<data>/sessions/<id>/files/` — znika razem z rozmową |
| własny folder usera (wybór w plakietce pod polem wiadomości) | ten folder, np. `~/code/projekt` |

Na korzeń patrzą panel plików, upload, `files.*`, `@[ścieżka]` i terminal — ścieżki względne są wszędzie te same. Zmiana miejsca pracy przełącza wszystko naraz. Korzeń wyznaczają `ChatSession.filesDir` i `rootOf()` w `index.ts`; funkcje w `files.ts` dostają go jako `dir`.

Nazwy plików w API, w `meta` wiadomości i w narzędziach to **ścieżki względne** (`przepisy/ciasta/szarlotka.md`). `cleanRel` usuwa `.`, `..`, puste segmenty i znaki sterujące, ale nazw nie przerabia — w folderze usera są `.env.example` i `[id].tsx`. Nowe nazwy z UI (upload, nowy folder) przechodzą dodatkowo przez `safeName` (bez `/ \ : * ? " < > |`, bez `[ ]` — zarezerwowane dla `@[…]`, bez kropki na początku).

Granice korzenia:

- odczyt i spis: dowiązanie, które po rozwinięciu wskazuje poza korzeń, jest pomijane w panelu i nieczytelne dla `files.*` (`inside()`),
- zapis, przeniesienie, usuwanie: najbliższy istniejący przodek ścieżki musi po rozwinięciu dowiązań leżeć w korzeniu (`guardWrite()`), inaczej błąd „ta ścieżka prowadzi poza miejsce pracy”,
- `.git` i `.DS_Store` nie są pokazywane; `node_modules`, `.venv`, `venv`, `__pycache__`, `.cache` widać jako foldery, ale spis rekurencyjny (szukanie, `files.list`, `@[folder]`) do środka nie wchodzi (`SKIP_DIRS`).

**Załączniki sprzed zmiany miejsca**: plik z wcześniejszej wiadomości, którego nie ma w obecnym korzeniu, jest szukany jeszcze w folderze rozmowy — dla miniatur w wątku (`GET …/files/:path`) i dla modelu (`fileParts(…, fallback)`).

## Panel plików

Przełącznik w nagłówku rozmowy (ikona folderu między awatarami simów a ⋮, licznik plików, ⇧⌘F). Na desktopie panel zajmuje prawą kolumnę (tę samą co panel komputera — gdy otwiera się zadanie, panel plików czeka pod spodem). Na telefonie wysuwa się z prawej.

| Co | Jak |
|---|---|
| Nawigacja | dwuklik / Enter = wejście; ‹ › (⌘[ ⌘]) = wstecz / dalej; okruszki; ⌘↑ = folder wyżej. Przejście w głąb wjeżdża z prawej, w górę — z lewej |
| Widoki | lista (nazwa · rozmiar · data; klik w nagłówek kolumny sortuje) albo siatka z miniaturami; wybór zapamiętany |
| Zaznaczanie | klik, ⌘klik, ⇧klik (zakres), ⌘A, strzałki (w siatce też ← →), Esc |
| Podgląd | Spacja: obraz, PDF, tekst (kod z kolorami składni według rozszerzenia); ← → między plikami, Esc zamyka |
| Zmiana nazwy | F2 albo klik w nazwę zaznaczonego; zaznacza nazwę bez rozszerzenia. Nowy folder (⇧⌘N) startuje w tym trybie |
| Przeciąganie | pliki z systemu → bieżący folder albo folder pod kursorem (bez zasłony drop-zone); wiersz → folder / okruszek = przeniesienie; wiersz → pole wiadomości = `@[ścieżka]` |
| Menu kontekstowe | Podgląd, Wspomnij w wiadomości (`@`), Zmień nazwę, Pobierz, Pokaż w Finderze, Usuń (⌫, z potwierdzeniem — trwale, nie do kosza) |
| Szukanie | po nazwach w całym korzeniu (bez `node_modules` itp.); wynik z folderem nadrzędnym |
| Własny folder | okruszek korzenia nosi nazwę folderu, nad okruszkami pasek ze ścieżką; usuwanie działa na plikach usera (trwale) |
| Pasek stanu | liczba elementów, zaznaczone, rozmiar; „Pokaż w Finderze” |

### Zmiany na żywo

Chat server obserwuje korzeń plików każdej rozmowy, na którą patrzy przynajmniej jeden klient WS (`FilesWatch` w `watch.ts`: `fs.watch` rekurencyjnie, start przy pierwszym kliencie, koniec po ostatnim). Zdarzenia z dysku skleja przez 200 ms i wysyła wiadomość WS `files.changed { dirs, all?, reset? }`:

- `dirs` — foldery względne, w których coś się zmieniło (`""` = korzeń); zmiany w `node_modules`, `.git` itp. są pomijane,
- `all: true` — ponad 40 folderów naraz (`npm install`, `git checkout`): odśwież wszystko,
- `reset: true` — user zmienił miejsce pracy (`PUT /api/sessions/:id/terminal`): watcher przepina się na nowy folder, panel wraca do korzenia, plakietka miejsca się odświeża (także w innych kartach).

To unieważnienie, nie diff: panel po sygnale sam doczytuje listę. Odświeżenie w tle idzie najwyżej raz na ok. 0,3 s, nie przerysowuje panelu, gdy nic się nie zmieniło, i czeka, gdy user zmienia nazwę albo przeciąga.

Zapas, gdy watcher nie działa (folder zniknął, system odmówił): panel odświeża się też po wysłaniu wiadomości, po uploadzie, po powrocie do okna, po wyniku narzędzia (`tool.result`), przy wyjściu i końcu polecenia terminala (`process.output`, `process.exited`), po końcu zadania oraz gdy karta terminala doczyta log procesu w tle.

## `@[ścieżka]` — plik albo folder w tej turze

`@[przepisy]` albo `@[przepisy/ciasta/szarlotka.md]` w wiadomości usera. Podpowiedzi: `@` pokazuje simy, a pod nimi pasujące pliki; `@[` — same pliki. Wstawia też „Wspomnij” w panelu i przeciągnięcie wiersza do pola.

- Chat server (`resolveScope`) rozwija folder do wszystkich plików w środku (rekurencyjnie, maks. 200) i zapisuje `meta.scope = { refs, files }`.
- W tej turze pliki ze `scope` idą do modelu jak załączniki (ten sam budżet, nadmiar jako spis), poprzedzone linią `[user wskazał: @[przepisy] (folder, 2 pl.) …]`. W kolejnych turach zostaje jedna linia z podpowiedzią narzędzi.
- Nieistniejąca ścieżka → ostrzeżenie w logu rozmowy; `@[…]` nie jest wołaniem sima.
- W wątku `@[…]` to chip; klik otwiera panel w tym miejscu.

## Jak plik trafia do rozmowy

1. UI wysyła plik od razu po dodaniu: `POST /api/sessions/:id/files?name=…&dir=…` (surowe bajty, maks. 25 MB). `dir` = folder otwarty w panelu plików — załącznik z pola wiadomości ląduje tam, gdzie user akurat jest (w korzeniu, gdy panel nie był otwierany). Obrazy PNG / JPEG / WebP zmniejsza wcześniej do 1568 px po dłuższym boku (także przy uploadzie przez panel).
2. Wiadomość niesie same ścieżki względne: `{ t: "text", text, files: ["szkice/wykres.png"] }`. Wiadomość może składać się z samych plików.
3. Wiadomość usera ma `meta.files`; UI rysuje miniatury w dymku.

## Co widzi model

| Kiedy | Co |
|---|---|
| Tura, w której plik przyszedł | plik w treści, dopóki mieści się w budżecie: obraz → blok obrazu, PDF → dokument (tylko Claude), tekst → `<plik name="…">…</plik>` (do 40 000 znaków) |
| Ponad budżet | spis: `[plik: nazwa — obraz 1568×882, 245 KB; zajrzyj: <files.look>…]` |
| Kolejne tury | tylko odnośnik jak wyżej — kontekst nie puchnie, cache zostaje stabilny |

Budżet na pliki w jednej turze: Claude ok. 20 000 tokenów; Ollama ¼ kontekstu (`num_ctx`). Koszt: obraz u Claude ≈ szer.×wys./750 (maks. 1600), w Ollamie 300; PDF 2000 / stronę; tekst znaki / 3,5.

Model bez vision dostaje przy obrazie notkę „ten model nie widzi obrazów”, a UI ostrzega przy dodaniu obrazka. PDF w Ollamie — notka, że model go nie czyta.

## Narzędzia

Lokalne (chat server, bez agenta), w prompcie każdego sima obok `memory.search`:

| Narzędzie | Co robi |
|---|---|
| `<files.list></files.list>` | pliki w korzeniu z podfolderami (bez zawartości `node_modules` itp.): ścieżka, typ, rozmiar, wymiary / strony / linie; `<files.list>przepisy</files.list>` — tylko ten podfolder |
| `<files.read lines="1-200">nazwa.txt</files.read>` | tekst pliku; `lines` opcjonalnie. Do 40 000 znaków naraz, z podpowiedzią, jak czytać dalej |
| `<files.look>nazwa.png</files.look>` | obraz albo PDF — wynik narzędzia ma `meta.files`, więc plik trafia do modelu w następnym kroku tej samej tury |

Narzędzia przyjmują ścieżki względne. Plan (`<plan>`) złożony z samych lokalnych narzędzi (np. kilka `files.read`) wykonuje się w chat serverze, krok po kroku — agent server ich nie zna. Plan **mieszany** (np. `mcp.robot.jedz`, potem `camera.look`) też idzie po kolei: lokalne kroki w chat serverze, pozostałe jako osobne zadania agenta; każdy krok ma własną kartę w wątku, a błąd jednego nie zatrzymuje następnych (`runMixedPlan()` w `chat.ts`).
