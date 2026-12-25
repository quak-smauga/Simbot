---
title: UI (przeglądarka)
description: apps/chat/public — vanilla JS bez bundlera. Moduły UI, karty zadań, widget, kropka, awatary.
sidebar:
  order: 7
status: implemented
sources:
  - apps/chat/public/index.html
  - apps/chat/public/widget.html
  - apps/chat/public/ui/app.js
  - apps/chat/public/ui/head.js
  - apps/chat/public/ui/settings.js
  - apps/chat/public/ui/search.js
  - apps/chat/public/ui/theme.js
  - apps/chat/public/ui/cards.js
  - apps/chat/public/ui/steps.js
  - apps/chat/public/ui/highlight.js
---

UI to statyczne pliki serwowane przez chat — **vanilla JS, ES modules, bez bundlera**. Ten sam kod działa w przeglądarce i w oknach Electrona (`window.qwe` istnieje tylko w desktopie).

## Moduły

| Plik | Odpowiada za |
|---|---|
| `app.js` | Główny widok: sidebar (simy + rozmowy), wątek, composer z `@`, panel work (desktop), głos, lobby WS. |
| `app.js` — sidebar | Rząd simów: Sima pierwsza (za kreską reszta), klik = karta sima; karta Simy nie ma „usuń sima”. Rozmowa: tytuł bez emoji, ostatnia wypowiedź (autor tylko w grupie), czas albo kropka stanu, małe awatary po prawej; rozmowa z samą Simą — bez awatara. × pojawia się w miejscu czasu, klik zamienia wiersz w pytanie „Usunąć?” (Anuluj / Usuń); Esc albo klik obok odwołuje. Cały pasek z imieniem na dole otwiera menu. |
| `head.js` | Góra czatu. Tytuł bez emoji, klik = zmiana nazwy w miejscu (Enter zapisuje, Esc cofa). Opis pod tytułem jest tylko wtedy, gdy sim pracuje (`working`) albo czeka na Ciebie (`waiting_user`), i gdy rozmowa ma workflow (klik otwiera jego wybór). Po prawej awatary simów (w rozmowie z samą Simą ikona „Dodaj sima”; do 4, na telefonie 2, reszta jako „+N”) → okienko: szukanie, simy w rozmowie (klik = karta sima, × = usuń), dodawanie, „Nowy sim…” od razu trafia do rozmowy. Menu ⋮: workflow (podstrona), zmiana nazwy, pliki w Finderze, wyczyść historię, usuń rozmowę; pytanie „na pewno?” w miejscu. `Esc` cofa o krok i nie przerywa sima. |
| `settings.js` | Okno ustawień (⌘,) z zakładkami: Ogólne (imię, awatar), Wygląd (motyw, układ listy rozmów), Wiedza (wspólna pamięć o userze), Workflowy, Serwery MCP, Kamera, Klucze API (tylko Electron). `openSettings(app, zakładka)`; adres `#mcp`, `#workflows`… otwiera zakładkę przy starcie. Także menu przy imieniu (`renderMeMenu`): Ustawienia, Wiedza, Kamera, przełącznik motywu, dashboard. Układ listy: `localStorage` `qwe.convs` = `two` \| `one`. |
| `search.js` | Paleta ⌘K (też lupa w sidebarze): rozmowy (tytuł, ostatnia wypowiedź, simy), karty simów, zakładki ustawień i „Zacznij: …” — nowa rozmowa z tekstem w polu, bez wysyłania. Szuka lokalnie, w liście rozmów. |
| `theme.js` | Motyw: wybór w `localStorage` `qwe.themePref` (`light` \| `dark` \| `auto`), wynik w `qwe.theme` (`light` \| `dark`) — z niego czyta widget. |
| `widget.js` / `widget.css` | Widget Electrona: kropka ↔ karta, stany, sterowanie zadaniem. Entry: `widget.html`. |
| `cards.js` | Karty zadań w wątku: skończone kroki (✓ + czas, ostatnie 3) i pod nimi bieżący jako shimmer z licznikiem; po końcu jedna linia podsumowania. Klik → szczegóły (desktop: panel obok, mobile: inline). Panel otwiera się sam tylko przy `task.waiting`; jego nagłówek (`panelHead()`, na pasku z ×) to awatar, tytuł w jednej linii i stan · czas · sim, a przy jednym narzędziu krok nie powtarza już nazwy. Karta samego terminala nie dotyka panelu obok — nie przejmuje go, nawet gdy otworzyła go wcześniejsza karta (`focus()` pomija `isTerm`). W panelu pod każdą akcją `computer.run` jest jej efekt (`outcome` z eventu: „PRZEKIEROWANO na …”, „bez zmian”, „trafiono w: …”), a etapy planu mają `✓` z dowodem (`zaliczony: URL …`), `?` niepotwierdzony albo `✗` niezrobiony z powodem. Zadanie ze statusem `partial` to w wątku `⚠ … · częściowo · 2/3 wymagań` (nie „błąd”); `computer.verify` jest w przebiegu jako „🔎 weryfikacja: …”. Kryteria `<done_when>` są wycinane z wyświetlanego celu. Eksportuje też `shimmer()` — `app.js` używa go do zaślepki „myśli…” pod simem przy `agent.state: thinking`, którą pierwsza delta `say.text` zamienia w odpowiedź. Rozwinięty wiersz karty i box szczegółów mają wspólne krawędzie (wiersz ma `margin-left: -8px` pod tło hover / fokus). Model karty z eventów `task.*`, `plan.*`, `step.*`, `tool.*`, `web.*`, `computer.*`. Obraz z wyniku narzędzia (`tool.result.shots`: `camera.look`, MCP) pokazuje się jako miniatura w wierszu karty i w pełnym rozmiarze w szczegółach. |
| `steps.js` | Lista kroków subagenta — wzór dla pętli (`<web>`, docelowo przeglądarka). Jeden wiersz na krok: bieżący jako shimmer z licznikiem, skończony z ✓ i krótką metą; wiersz z treścią rozwija się kliknięciem (Enter / spacja), treść siedzi w polu z własnym przewijaniem (`scrollBox`, maks. 220 px). Stan poza DOM-em, bo panel przerysowuje się w całości: co rozwinięte (`opened`), co już weszło (`seen` — animacja wejścia raz), przewinięcie pól (`keepScroll()` + `data-keep`). Eksport: `stepList()`, `scrollBox()`, `keepScroll()`. |
| `sims.js` | Dodawanie sima i strona sima: kim jest, co umie, jak pracuje (skille), co pamięta. |
| `pages.js` | Onboarding usera, wspólna pamięć o userze i workflowy (zakładki ustawień; workflowy: lista z plakietką limitu + edytor z przełącznikiem „simy wołają się bez Ciebie”: 3 · 10 · 30 · Do Stopu), puste stany. |
| `builder.js` / `avatar.js` | Konstruktor awatara i render awatara (kształt, oczy, usta, akcesoria, wzór, animacja). |
| `kropka.js` | Holograficzny torus (three.js) sterowany stanem rozmowy: listening, thinking, speaking, working… |
| `stage.js` | **Scena głosowa** — zastępuje kropkę, gdy głos jest włączony i w rozmowie są co najmniej dwa simy (`syncStage()` w `app.js`). Kafelek na sima: awatar, nazwa, pierścień w jego kolorze. Stan kafelka z eventów rozmowy: `bot.turn` → myśli (pierścień krąży), `say.start` → mówi (pierścień tętni od RMS odtwarzacza), `tool.call` → pracuje + plakietka z narzędziem (`toolLabel()`: `jedz · lewo 600 ms`, `patrzy` dla `camera.look`, `plan · N`), `tool.result` → plakietka z ✓/✗ gaśnie po 1,6 s, `agent.state` idle/listening → wszyscy w spoczynku. Pod kafelkami jedna linia napisu na żywo z `say.text` (początek kwestii, bo tekst wyprzedza głos). Kropka zostaje mała w rogu i świeci tylko w stanie `listening` (znak, że mikrofon słucha). Działa w panelu zadokowanym i na pełnym ekranie; czysto po stronie UI, bez nowych eventów. |
| `models.js` | Przycisk modelu pod polem wiadomości (prawa strona): menu z wyszukiwarką, Claude i Ollama (status, „Uruchom”, pobieranie modelu z paskiem postępu), podmenu „Model do narzędzi ›” (domyślnie ten sam). Ikona oka = model widzi obrazy; żółta kropka = model narzędzi bez vision albo Ollama wyłączona. |
| `tokens.js` | Przycisk tokenów obok modelu (`14,4k · limit 100k`, kółko = zapełnienie kontekstu) i menu w górę: licznik rozmowy z ostatniej wypowiedzi sima (cache / nowe / odpowiedź), limit odpowiedzi (gotowe wartości albo liczba, też `8k`), myślenie, „Przywróć z .env”. Powyżej 80% kontekstu ostrzeżenie. `cutNote()` — notka pod uciętą odpowiedzią z „Ustaw limit X i powtórz” (póki jest ostatnia w rozmowie). |
| `attach.js` | Załączniki: drop-zone na całe okno (tylko dla plików), wklejanie ⌘V, pasek miniatur 57 px nad polem (×, spinner, błąd), zmniejszanie obrazów do 1568 px przed wysłaniem (GIF bez zmian), miniatury w dymku wiadomości. Upload od razu do folderu rozmowy. |
| `app.js` — wyślij / Stop | `syncSend()`: przy pustym, nieaktywnym polu w spoczynku przycisk się chowa (`.cbox.is-rest`); wraca przy fokusie albo treści / załączniku; gdy simy myślą lub mówią albo w rozmowie trwa zadanie agenta (`cards.activeTask`: subagent, przeglądarka, komputer), a pole jest puste — Stop. Stop przy zadaniu w toku wysyła też `control cancel` dla tego taska (tytuł „Zatrzymaj zadanie”); Esc dalej tylko ucisza. |
| `editor.js` | Pole wiadomości: `contenteditable` z **atomowymi plakietkami** (sim z mini-awatarem, Ty, plik, folder) zamiast surowego `@[ścieżka]`. Treść to tylko tekst, `<br>` i `.tok` (formatowanie zablokowane w `beforeinput`, wklejanie i upuszczanie zawsze jako tekst). Zmiany idą przez `execCommand`, więc ⌘Z / ⇧⌘Z działa natywnie; Backspace kasuje plakietkę w całości. Ręcznie wpisane albo wklejone `@sim␣` / `@[plik]` zamienia się w plakietkę (poza `` `kodem` ``); kropka po plakietce sima otwiera akcje (`.task`). `value` serializuje do formatu wysyłki (`@nazwa`, `@nazwa.task`, `@[ścieżka]`) — WS `text` się nie zmienia, wzmianki dalej rozpoznaje serwer. Kopiowanie z pola daje ten sam tekst. Event `ed:change` po każdej zmianie. |
| `mentions.js` | Podpowiedzi `@` i `.akcja` w polu; pod simami pasujące pliki i foldery rozmowy, `@[` — same pliki. Wybór wstawia plakietkę przez `editor.insertToken()`. Sim spoza rozmowy ma opis „przejmie rozmowę”. |
| `app.js` — chip „Odpowiada” | Nad polem wiadomości: kto odpowie na wiadomość bez @ (prowadzący, awatar i kolor sima). Gdy w polu jest `@sim` — podgląd „Odpowie: @sim” / „@sim przejmie rozmowę”. Klik = wybór prowadzącego (WS `lead`), × = z powrotem Sima. Podgląd pomija `@` w kodzie, cytacie i cudzysłowie. Kilka zmian prowadzącego z rzędu = jedna linia w wątku. Wzmianki `@sim` w kolorze sima. Chip siedzi 3 px nad ramką pola, razem ze strzałką „na dół” unosi się nad wątkiem (bez tła pod spodem); gdy nie jesteś na dole wątku, treść łagodnie wtapia się w pole (gradient, `body[data-scrolled]`). |
| `welcome.js` | Tylko w Electronie: powitanie Simbot.app (klucz Anthropic → zgody macOS) i zakładka „Klucze API” w ustawieniach (też z menu aplikacji). Klucze idą przez `window.qwe.secrets` do pęku kluczy; do strony wraca tylko stan. Zob. [Desktop](/components/desktop/#dom-i-klucze). |
| `files.js` | Panel plików rozmowy po prawej (przełącznik w nagłówku obok ⋮, ⇧⌘F): okruszki, wstecz / dalej, lista i siatka, sortowanie, szukanie, zaznaczanie z klawiatury, podgląd (Spacja), zmiana nazwy w miejscu, nowy folder, przeciąganie (z systemu, między folderami, do pola wiadomości), menu kontekstowe, pasek stanu. Zob. [Pliki rozmowy](/capabilities/files/). |
| `terminal.js` | Plakietka miejsca pracy terminala pod polem wiadomości (lewa strona; tylko gdy któryś sim ma `process`): „Folder rozmowy” albo własny folder (żółta, ze ścieżką). Klik → wybór: folder rozmowy, ostatnio używane foldery (`localStorage`), pole na ścieżkę, przełącznik „Pytaj przed każdym poleceniem”. Zapis: `PUT /api/sessions/:id/terminal`. Kartę polecenia (blok terminala, zgoda, „Stop”) rysuje `cards.js` — w wątku, bez panelu work. |
| `camera.js` | Zakładka „Kamera” w ustawieniach: włącz / wyłącz, kod QR z adresem strony, instrukcja, podgląd ostatniej klatki (odpytuje `/api/camera` co 1 s). Zob. [Kamera z telefonu](/capabilities/camera/). |
| `public/cam.html` | Strona dla telefonu — serwowana tylko przez serwer kamery, nie przez chat server. |
| `markdown.js` | Render GFM na żywo, w trakcie streamu. Bloki kodu z kolorami składni; w niedomkniętym bloku koloruje skończone linie, ostatnia czeka na `\n`. |
| `highlight.js` | Kolory składni na highlight.js z `vendor/` (bez CDN) + własna gramatyka Ziga. `highlight(kod, język)` — bloki kodu i podgląd pliku, `shell(polecenie)` — terminal i zgoda: bash, a treść heredoca w języku interpretera, pliku docelowego albo znacznika (`<<PY`). Języka nie zgaduje: nieznany, brak albo kod powyżej 50 tys. znaków = zwykły tekst. Wyniki w cache (200). Bez DOM — testowany w `src/selftest.ts`. |
| `audio.js` | Mikrofon → PCM 16 kHz, odtwarzanie `voice.chunk`. |
| `net.js` | Połączenie WS z reconnectem. |
| `dom.js` | Helpery: `$`, `api()`, `toast`, `modal` (mogą leżeć jeden na drugim, Esc zamyka wierzchni), `confirmBox`, `keys()` (skrót jako klawisze), `isDesktop`; wzmianki: `holdMarks` / `fillMarks` (pigułki z `meta.mentions`, po pozycjach), `mentions()` (regex — stare wiadomości i streaming). |
| `logo.js` / `icons.js` | Logo (koło z oczami, mruga) i ikony (Lucide, ISC — zwendorowane ścieżki). |
| `app.css` / `desktop.css` | Tokeny (`html[data-theme=light\|dark]`) i style; `desktop.css` — tylko w Electronie. |

## Zasady wyglądu

Z nagłówka `app.css`: *mobile first, spokojnie i profesjonalnie*. **Chrom aplikacji = tusz na papierze**; kolory QUAK (`--q-red`, `--q-green`, `--q-blue`, `--q-yellow`, `--q-violet`…) służą tylko **stanom i awatarom** (każdy sim ma swój kolor). Wyjątek: kolory składni w kodzie (`--hl-*`), osobny zestaw na jasny i ciemny motyw; terminal zawsze bierze ciemny. Ten portal stosuje tę samą zasadę.
