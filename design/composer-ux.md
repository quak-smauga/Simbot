# Kompozytor (pole wiadomości): co mamy, co boli, dokąd idziemy

> **Stan 28.11.2026 (wieczór):** wdrożone wprost w aplikacji, bez osobnego prototypu — `apps/chat/public/ui/editor.js` (wariant A), szybkie zmiany z §4.3–4.5 i plakietki z §4.1. Otwarte: jeden model pliku (§4.2 — tacka załączników została jak była), `picked` od klienta, test na dotyku i z dyktowaniem macOS.

Analiza i brief na przebudowę pola wiadomości Simbota. Stan kodu z 28.11.2026 (gałąź `feat/models-files-room`, po wprowadzeniu `meta.mentions` i `<mention>`). Cel: pole, które zachowuje się jak w Slacku czy Google Chat. Wołany sim albo wskazany plik **wskakuje do pola jako plakietka** (awatar albo ikona plus nazwa), a nie zostaje surowym tekstem `@[raporty/q3.pdf]`.

## 1. Co jest dziś

| Element | Gdzie | Jak działa |
|---|---|---|
| Pole tekstowe | `index.html` → `#cbox > textarea#input`; `app.js` (`send`, `autosize`, `syncSend`) | Zwykłe `textarea`, rośnie do 160 px. Enter wysyła, Shift+Enter dodaje nową linię. |
| Podpowiedzi `@` | `public/ui/mentions.js` (`attachMentions`) | `@` pokazuje simy (z awatarem), a pod nimi pasujące pliki. `@[` pokazuje same pliki. Wybór wstawia **surowy tekst**: `@ksiegowy ` albo `@[raporty/q3.txt]`. Po `@sim.` pojawiają się akcje (`.task`). |
| Załączniki | `public/ui/attach.js` (`initAttach`) | Drop na całe okno, wklejanie przez ⌘V, tacka miniaturek **wewnątrz** `.cbox` nad tekstem. Każdy plik od razu trafia do folderu rozmowy. Wiadomość niesie listę nazw (`files`). |
| Chip „Odpowiada: @sim” | `app.js` (`renderLead`, `leadMenu`), CSS `.lead` | Unosi się nad polem (`position: absolute`, bez tła). Pokazuje prowadzącego albo podgląd („Odpowie: @x” / „@x przejmie rozmowę”). Kliknięcie otwiera wybór prowadzącego, × przywraca Simę. |
| Wyślij / Stop | `#sendBtn`, `syncSend()` | Widoczny **zawsze**. Gdy nic nie wpisano, jest wyszarzony. Gdy simy myślą albo mówią, a pole jest puste, zamienia się w Stop. |
| Głos | `#voiceBtn` | Mikrofon zawsze widoczny w polu. |
| Pasek pod polem | `.cmeta` | Lewa strona: podpowiedź z kodem (`@sim` rozmawia · `@sim.task` zleca · `@[plik]` pokazuje · Shift+Enter). Prawa: wybór modelu (`models.js`). |
| Gradient nad polem | `.composer::before`, `body[data-scrolled]` | Treść wtapia się w pole, gdy nie jesteś na dole wątku. |

**Format wysyłki:** `{t:'text', text, files}`. Serwer sam rozpoznaje wzmianki (`markMentions()`, te same reguły co routing) i zapisuje je jako `meta.mentions`. To **jedyne źródło prawdy** dla pigułek w wątku i dla `<mention>` w prompcie. Patrz docs: Mentions → „Wzmianki jako dane”.

## 2. Co boli

1. **Surowa składnia w polu.** `@[raporty/q3.txt]` jest brzydkie i kruche: wystarczy skasować `]`, żeby wzmianka przestała działać. Do tego nie wiadomo, czy `@ksiegowy` w ogóle zostało rozpoznane, dopóki nie wyślesz (chip „Odpowie:” podpowiada tylko o simach).
2. **Dwa osobne pojęcia pliku.** Załącznik siedzi w tacce u góry, a wskazany plik to tekst `@[…]` w treści. Dla usera to jedno i to samo: „ten plik w tej wiadomości”.
3. **Pigułki pojawiają się dopiero po wysłaniu.** W wątku wzmianka wygląda ładnie (kolor sima, chip pliku), a w polu goło. Między „piszę” a „wysłałem” zmienia się wygląd.
4. **Wyślij jest zawsze na wierzchu**, także wtedy, gdy pole jest puste i nieaktywne. To szum.
5. **Chip „Odpowiada” wisi za wysoko.** Od pola dzieli go 6 px i luźny odstęp, więc wygląda jak osobny element, a nie część pola.
6. **Pasek z kodem pod polem** (`@sim.task`, `@[plik]`) uczy składni, której docelowo user nie powinien znać.

## 3. Jak to robią inni (wzorce, które userzy już znają)

| Wzorzec | Slack | Google Chat | Discord | Linear / Notion | Claude / ChatGPT |
|---|---|---|---|---|---|
| `@` → lista z awatarami | ✓ | ✓ | ✓ | ✓ | (pliki, narzędzia) |
| Wybrana osoba = **plakietka w polu** (atomowa: Backspace kasuje całą, strzałki ją przeskakują) | ✓ | ✓ | ✓ (niebieski tekst) | ✓ | — |
| Załączniki jako **karty nad tekstem**, w ramce pola | ✓ | ✓ | ✓ | — | ✓ |
| Plik wskazany w treści jako plakietka z ikoną | (kanały, linki) | ✓ (Drive) | — | ✓ | ✓ (np. `@plik` w Cursorze) |
| Wyślij **pojawia się dopiero, gdy jest treść** | aktywny tylko z treścią | ✓ | (Enter, bez przycisku) | — | ✓ (strzałka szarzeje) |
| Kopiowanie plakietki daje tekst `@nazwa` | ✓ | ✓ | ✓ | ✓ | — |

**Wniosek:** standardem jest **pole z atomowymi plakietkami** plus **karty załączników w ramce pola** plus przycisk wysyłania, który ożywa dopiero wtedy, gdy jest co wysłać.

## 4. Kierunek (propozycja)

### 4.1 Plakietki w polu
- Wybór z listy `@` wstawia **plakietkę**, nie tekst:
  - **sim:** mini-awatar i `@nazwa` w kolorze sima, jak w wątku;
  - **Ty:** jak `mention--me`;
  - **plik i folder:** ikona i nazwa, jak `mention--file`.
- Plakietka jest **atomowa**. Backspace tuż za nią kasuje całą, strzałki ją przeskakują, a kursor nie wchodzi do środka.
- **Akcja `.task`:** plakietka sima ma przełącznik „zadanie”, np. kliknięcie albo `.` zaraz po plakietce.
- **Ręcznie wpisane `@ksiegowy` + spacja** zamienia się w plakietkę, jeśli taki sim istnieje. Tak robi Slack. Serwer i tak rozpoznaje goły tekst, więc to tylko lepszy podgląd.
- **Wklejony tekst `@ksiegowy` / `@[ścieżka]`** też staje się plakietką.
- **Kopiowanie z pola i z wątku** daje tekst `@nazwa` / `@[ścieżka]`.

### 4.2 Jeden model „plik w wiadomości”
- Załączniki (drop, ⌘V, wybór z dysku) i pliki wskazane przez `@` to **ta sama rzecz**: plik z folderu rozmowy przy tej wiadomości.
- **Opcja A (bliżej Slacka):** wszystko jako karty nad tekstem, wewnątrz ramki pola. `@plik` w treści dodaje kartę i zostawia w zdaniu plakietkę.
- **Opcja B (bliżej Notion i Cursora):** obrazy jako karty z miniaturą, a pozostałe pliki jako plakietki w treści.
- Do rozstrzygnięcia w prototypie. Ja skłaniam się ku **A**: jedno miejsce, gdzie widać, co leci z wiadomością.

### 4.3 Przycisk wysyłania
| Stan | Mikrofon | Wyślij |
|---|---|---|
| puste pole, brak fokusu, simy w spoczynku | widoczny | **schowany** (pole wygląda jak spokojny pasek) |
| fokus albo jest treść / karta | widoczny | widoczny; wyszarzony, gdy nie ma czego wysłać |
| simy myślą albo mówią, puste pole | widoczny | **Stop** (zawsze, niezależnie od fokusu) |

Przycisk pojawia się płynnie (szerokość i przezroczystość), bez skoku tekstu. Na dotyku zostaje widoczny, gdy klawiatura jest otwarta.

### 4.4 Chip „Odpowiada” bliżej pola
- **Szybka zmiana:** odstęp nad polem z 6 px na 2–3 px, a chip lekko „wchodzi” na górną krawędź ramki.
- **Wariant do prototypu:** chip jako pierwszy rząd **wewnątrz** ramki pola (jak „Odpowiadasz w wątku” w Slacku). Wtedy z definicji jest częścią pola i nie potrzebuje tła.

### 4.5 Pasek pod polem
- Zamiast ściągi z kodem: krótka podpowiedź tylko przy pustym polu i fokusie, np. „@ zawoła sima albo plik · Shift+Enter nowa linia”.
- Wybór modelu zostaje po prawej.

## 5. Technika (do decyzji w prototypie)

| Podejście | Za | Przeciw |
|---|---|---|
| **A. Własny `contenteditable`** z plakietkami `<span contenteditable="false" data-kind data-id>` | pełna kontrola wyglądu (awatar, ikona), bez zależności, pasuje do vanilla JS bez bundlera | znane pułapki: polskie znaki przez kompozycję (`compositionstart/end`), kursor obok węzłów niedytowalnych (Chromium/Safari), cofanie (⌘Z), wklejanie (sanityzacja do tekstu), mobile |
| **B. `textarea` + warstwa podświetleń pod spodem** (jak GitHub, react-mentions) | tekst zostaje tekstem, kompozycja i cofanie działają natywnie | plakietka nie może być szersza od tekstu, więc **awatar się nie zmieści**; to nie jest wzorzec, którego chcemy |
| **C. Biblioteka** (ProseMirror/Tiptap mention, Lexical) | dojrzała obsługa pułapek z A | brak bundlera (moduły z `public/ui`, `vendor/` tylko dla three.js), dodatkowe ~100 KB, obcy model danych |

**Rekomendacja:** A, ale najpierw **prototyp** w `design/composer-proto.html` (wzór: `design/loaders.html`). Przed wpięciem w aplikację prototyp musi przejść listę z §7. Jeśli pułapki kompozycji i kursora się mnożą, przechodzimy na C.

**Format wysyłki zostaje bez zmian:** `{t:'text', text, files}`, gdzie `text` ma zwykłe `@nazwa` / `@[ścieżka]`. Edytor tylko **serializuje** plakietki do tej składni. Serwer dalej sam rozpoznaje wzmianki (`markMentions`), więc głos, wklejony tekst i stare klienty działają jak dziś. Jedna funkcja `serialize(editor) → text` i jedna `hydrate(text) → editor` (szkic po edycji albo cofnięcie wysłania). Do rozważenia na później: klient wysyła też `picked` (pozycje plakietek), a serwer traktuje je jako potwierdzenie wołania. To pomysł Simy „woła tylko wybrane z listy”, ale **nie w pierwszym kroku**.

## 6. Brief dla Fable (zadanie)

**Zakres:**
1. Szybkie zmiany bez prototypu:
   - chip „Odpowiada” bliżej pola (§4.4);
   - Wyślij chowa się przy pustym, nieaktywnym polu (§4.3);
   - pasek pod polem bez ściągi z kodem (§4.5).
2. Prototyp `design/composer-proto.html` z plakietkami (§4.1) i kartami plików (§4.2), sprawdzony z listą z §7.
3. Po akceptacji: wpięcie w `app.js`, `mentions.js` i `attach.js`. Podpowiedzi `@` wstawiają plakietki, a załączniki stają się kartami w ramce pola.

**Pliki:**
- `apps/chat/public/index.html` (`#composer`, `#cbox`, `#lead`)
- `apps/chat/public/ui/app.js` (`send`, `autosize`, `syncSend`, `renderLead`, `calledIn`)
- `apps/chat/public/ui/mentions.js`, `apps/chat/public/ui/attach.js`, `apps/chat/public/ui/dom.js` (`simPill`, `filePill`: ten sam wygląd w polu i w wątku)
- `apps/chat/public/ui/app.css` (`.composer`, `.cbox`, `.lead`, `.mention*`, `.tray*`, `.cmeta`)

**Ograniczenia:**
- **Środowisko:** vanilla ES modules bez bundlera, Node 22.14. Nie podbijać Astro do 7.
- **Dokumentacja:** zmiana UI oznacza aktualizację `apps/docs` (`components/ui.md`, w razie potrzeby `contracts/mentions.md`) i `pnpm docs:build` (patrz `CLAUDE.md`).
- **Format wysyłki** i `meta.mentions` po stronie serwera się nie zmieniają.
- **Chip „Odpowiada”** dalej liczy podgląd z treści: `calledIn()` ma czytać plakietki, nie tylko regex.
- **Electron:** pole działa tak samo w Simbot.app. Skróty ⌥Space i Esc nie mogą się zgubić.

## 7. Kryteria odbioru (lista do prototypu i wdrożenia)

- [ ] `@` + wybór z listy daje plakietkę z awatarem. Backspace za nią kasuje ją całą, a ←/→ ją przeskakują.
- [ ] Polskie znaki (ą, ę, ł, ż, ź, ć, ń, ó, ś) wpisane z klawiatury i dyktowane przez macOS nie gubią się i nie rozbijają plakietek.
- [ ] ⌘Z / ⇧⌘Z cofają i przywracają także wstawienie plakietki.
- [ ] Wklejenie tekstu z `@ksiegowy` / `@[ścieżka]` tworzy plakietki. Wklejenie HTML ze strony daje czysty tekst.
- [ ] Kopiowanie zaznaczenia z plakietkami daje `@nazwa` / `@[ścieżka]`.
- [ ] Enter wysyła, Shift+Enter dodaje nową linię, a Enter przy otwartej liście `@` wybiera pozycję.
- [ ] Wysłany `text` jest identyczny jak dziś dla tej samej treści, więc serwer, `meta.mentions` i pigułki w wątku działają bez zmian.
- [ ] Załącznik (drop / ⌘V) i `@plik` dają tę samą kartę. Karta ma ×, postęp wysyłania i błąd.
- [ ] Wyślij: schowany przy pustym, nieaktywnym polu; widoczny przy fokusie albo treści; Stop zawsze, gdy simy pracują. Bez skoku układu.
- [ ] Chip „Odpowiada” przy polu, bez tła pod spodem. Podgląd „Odpowie: @x” reaguje na plakietki.
- [ ] Ciemny i jasny motyw, szerokość od 375 px do desktopu, Electron (Simbot.app).
