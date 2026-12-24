// MESSAGES — krótkie teksty dla modelu, które kod składa z danych: wyniki lokalnych narzędzi, notki w historii,
// materiał dla wywołań pomocniczych. Jeden obiekt `msg`, przestrzenie nazw według tematu, każdy tekst to nazwana funkcja:
//   msg.camera.off()                      msg.shot.numbered(2, 4, "shot_ab12")
// Podział z prompts/: długa proza, która instruuje model, leży w prompts/<slug>.md (prompts.ts); tutaj są teksty
// z parametrami i drobną logiką (odmiana, warianty). Funkcje dostają gotowe wartości — escapeXml, przycinanie i wybór
// wariantu po stanie zostają u wołającego. Znaczniki protokołu (<nativeresult>, <step>) składa @qwe/core.
import type { TaskUnderstanding } from "@qwe/core";
import type { UnderstandInput } from "./understand.js";

const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");
const section = (title: string, lines: string[]) => (lines.length ? `${title}:\n${bullets(lines)}` : "");
const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** To, co o pliku trzeba wiedzieć, żeby go opisać (podzbiór FileInfo). */
interface FileFacts {
  kind: "image" | "pdf" | "text" | "other";
  size: number;
  w?: number;
  h?: number;
  pages?: number;
  lines?: number;
}

export const msg = {
  /** Wyniki zadań i kroków planu, gdy agent albo narzędzie nie oddały własnego tekstu. */
  task: {
    notRun: () => "nie wykonano",
    error: (what: string) => `Błąd: ${what}`,
    cancelledEarly: () => "STATUS: cancelled_by_user\nZadanie anulowane, zanim narzędzie cokolwiek oddało.",
    interrupted: () => "przerwane przez usera",
  },

  tool: {
    unknown: (name: string) => `Nieznane narzędzie: ${name}`,
    unknownLocal: (name: string) => `Nieznane narzędzie lokalne: ${name}`,
  },

  /** @[ścieżka] w wiadomości usera — notka przed plikami w historii. */
  scope: {
    ref: (path: string, type: "dir" | "file", count: number) => `@[${path}] (${type === "dir" ? `folder, ${count} pl.` : "plik"})`,
    now: (refs: string) => `[user wskazał: ${refs} — treść poniżej, w miarę budżetu]`,
    earlier: (refs: string) => `[user wskazał wtedy: ${refs}; zajrzyj przez files.list / files.read / files.look]`,
  },

  /** Obrazy z wyników narzędzi w historii. `n` liczone od 1, od najstarszego z widocznych. */
  shot: {
    numbered: (n: number, total: number, id: string) => `[obraz ${n} z ${total}${total > 1 ? (n === total ? " — najnowszy" : n === 1 ? " — najstarszy z widocznych" : "") : ""}: ${id}]`,
    missing: (id: string, why: "gone" | "old") => `[obraz z narzędzia: ${id} — ${why === "gone" ? "plik zniknął" : "starszy, już nie w kontekście"}]`,
  },

  screen: {
    /** Ekran w historii trybu pulpitu: krótki nagłówek (elementy i pełny zrzut były tylko w kroku, w którym był aktualny). */
    row: (time: string, head: string) => `[ekran o ${time} — wcześniejszy, miniatura do porównania]\n${head}`,
    noVision: () => "Ten model nie widzi obrazów — pracuj na liście ELEMENTY i tekście okna.",
    already: () => "Już jesteś w trybie pulpitu — aktualny ekran masz na końcu wiadomości, działaj narzędziami desktop.*.",
    notIn: () => "Nie jesteś w trybie pulpitu — nie ma z czego wracać.",
    disabled: () => "Ten sim ma wyłączone samodzielne przechodzenie w tryb pulpitu (ustawienia sima). Powiedz userowi, że może włączyć tryb sam: przycisk „Na pulpicie” przy wysyłce.",
    noShell: () => "Tryb pulpitu działa tylko w aplikacji Simbot na Macu (okno + widget) — ta rozmowa jest otwarta w przeglądarce.",
  },

  camera: {
    noVision: () => "Ten model nie widzi obrazów — do kamery potrzebny jest model z vision.",
    off: () => "Kamera nie jest włączona. Poproś usera, żeby włączył ją w Simbocie (menu → Kamera z telefonu) i otworzył stronę kamery na telefonie.",
    silent: () => "Kamera jest włączona, ale telefon nie przysłał klatki. Poproś usera, żeby sprawdził stronę kamery na telefonie (otwarta karta, ekran nie uśpiony).",
    frame: (time: string) => `Klatka z kamery (${time}) — poniżej.`,
  },

  files: {
    describe: (f: FileFacts) => {
      if (f.kind === "image") return `obraz${f.w ? ` ${f.w}×${f.h}` : ""}, ${size(f.size)}`;
      if (f.kind === "pdf") return `PDF, ${f.pages} str., ${size(f.size)}`;
      if (f.kind === "text") return `tekst${f.lines ? `, ${f.lines} linii` : ""}, ${size(f.size)}`;
      return `plik, ${size(f.size)}`;
    },
    /** Jak zajrzeć do pliku — końcówka odnośnika. */
    open: {
      look: (name: string) => `zajrzyj: <files.look>${name}</files.look>`,
      read: (name: string) => `przeczytaj: <files.read>${name}</files.read>`,
      noVision: () => "ten model nie widzi obrazów",
      noPdf: () => "ten model nie czyta PDF",
      unknown: () => "tego formatu nie umiesz otworzyć",
    },
    /** Odnośnik do pliku, którego treści nie ma w wiadomości. */
    ref: (name: string, about: string, how: string) => `[plik: ${name} — ${about}; ${how}]`,
    image: (name: string) => `[obraz: ${name}]`,
    pdf: (name: string) => `[PDF: ${name}]`,
    /** Plik tekstowy w treści wiadomości. `cut` = nie zmieścił się cały. */
    content: (name: string, lines: number | undefined, body: string, cut: boolean) => `<plik name="${name}"${lines ? ` lines="${lines}"` : ""}>\n${body}${cut ? "\n… (ucięte — resztę przeczytaj przez files.read z lines)" : ""}\n</plik>`,
    overflow: (refs: string[]) => `Załączone pliki, które nie zmieściły się w tej wiadomości (sięgnij po nie narzędziami, jeśli są potrzebne):\n${refs.join("\n")}`,
    attached: (refs: string[]) => `Załączone pliki:\n${refs.join("\n")}`,
    gone: (names: string[]) => `[nie ma już w plikach rozmowy: ${names.join(", ")}]`,

    /** Wyniki files.list. */
    list: {
      dir: (path: string, items: number | undefined) => `- ${path}/ (folder, ${items} el.)`,
      file: (name: string, about: string) => `- ${name} — ${about}`,
      bare: (path: string) => `- ${path}`,
      noFolder: (folder: string) => `Nie ma folderu „${folder}”. Sprawdź <files.list></files.list>.`,
      emptyFolder: (folder: string) => `Folder ${folder} jest pusty.`,
      empty: () => "W plikach rozmowy nic jeszcze nie ma.",
    },
    noFile: (name: string) => `Nie ma pliku „${name}” w plikach rozmowy. Sprawdź <files.list></files.list>.`,
    /** Wyniki files.look. */
    look: {
      noVision: (name: string) => `${name}: ten model nie widzi obrazów. Powiedz userowi, że do obrazów potrzebny jest model z vision.`,
      noPdf: (name: string) => `${name}: ten model nie czyta PDF.`,
      unknownFormat: (name: string, about: string) => `${name}: nie umiesz otworzyć tego formatu (${about}).`,
      below: (name: string, about: string) => `${name} (${about}) — poniżej.`,
    },
    /** Wyniki files.read. */
    read: {
      notText: (name: string, about: string) => `${name}: to nie jest plik tekstowy (${about}).`,
      more: (o: { from: number; to: number; total: number; nextTo: number; name: string }) => `… linie ${o.from}–${o.to} z ${o.total}. Dalej: <files.read lines="${o.to + 1}-${o.nextTo}">${o.name}</files.read>`,
    },
  },

  /** memory.search — wcześniejsze rozmowy. */
  recall: {
    none: () => "Brak wcześniejszych rozmów.",
    miss: (query: string, recent: { title: string; day: string }[]) => `Nic nie znalazłem we wcześniejszych rozmowach dla: ${query}. Najnowsze rozmowy: ${recent.map((r) => `„${r.title}” (${r.day})`).join(", ")}.`,
    noRecap: () => "(bez podsumowania — tylko fragmenty)",
    conversation: (o: { day: string; title: string; sims: string[]; about: string; snippets: string[] }) =>
      `<rozmowa data="${o.day}" tytul="${o.title}" simy="${o.sims.map((s) => `@${s}`).join(" ")}">\n${o.about}${o.snippets.length ? `\nFragmenty:\n${bullets(o.snippets)}` : ""}\n</rozmowa>`,
  },

  /** Recap rozmowy — materiał dla modelu (instrukcja: prompts/recap.md). */
  recap: {
    input: (title: string, summary: string, transcript: string) => `TYTUŁ: ${title}\n\n${summary ? `NOTATKI ZE STARSZEJ CZĘŚCI:\n${summary}\n\n` : ""}ROZMOWA:\n${transcript}`,
  },

  /** Kontekst rozmowy: skróty starych wyników, transkrypt do streszczenia (instrukcja: prompts/summarize.md). */
  context: {
    compacted: (name: string, attrs: string, inner: string) => `<nativeresult name="${name}"${attrs} skrot="tak">\n(wynik z wcześniejszej tury, skrócony — ważne rzeczy są w odpowiedzi po nim)\n${inner}\n</nativeresult>`,
    sources: (sources: string[]) => `źródła:\n${sources.join("\n")}`,
    usedTools: (sim: string, names: string[]) => `(@${sim} użył narzędzi: ${names.join(", ") || "narzędzie"})`,
    summarizeInput: (summary: string, transcript: string) => `DOTYCHCZASOWE NOTATKI:\n${summary || "(brak)"}\n\nKOLEJNY FRAGMENT ROZMOWY:\n${transcript}`,
  },

  /** Pamięć po turze — materiał dla modelu (instrukcja: prompts/remember.md). */
  memory: {
    input: (o: { user: string[]; sim: string[]; bot: string; summary: string; exchange: string }) =>
      [`PAMIĘĆ USER:\n${bullets(o.user) || "(pusta)"}`, `PAMIĘĆ SIM (@${o.bot}):\n${bullets(o.sim) || "(pusta)"}`, o.summary ? `STRESZCZENIE ROZMOWY (kontekst):\n${o.summary}` : "", `OSTATNIA WYMIANA:\n${o.exchange}`].filter(Boolean).join("\n\n"),
  },

  understand: {
    /** Materiał dla modelu (instrukcja: prompts/understand.md) — sekcje tylko, gdy niepuste. */
    material: (i: UnderstandInput, now = "") => {
      const out: string[] = [`## Prośba (${i.user || "user"}, ostatnia wiadomość, w całości)\n${i.request || "(brak — sim woła understand bez nowej wiadomości)"}`];
      if (now) out.push(`## Teraz\n${now}`);
      if (i.hint) out.push(`## Podpowiedź sima @${i.sim}, na czym się skupić\n${i.hint}`);
      if (i.summary) out.push(`## Wcześniej w rozmowie (streszczenie)\n${i.summary}`);
      if (i.history.length) out.push(`## Ostatnie wiadomości przed prośbą\n${i.history.map((h) => `${h.who}: ${h.text}`).join("\n\n")}`);
      if (i.memory.user.length) out.push(`## Co wiadomo o ${i.user || "userze"} (pamięć)\n${bullets(i.memory.user)}`);
      if (i.memory.sim.length) out.push(`## Notatki z pracy @${i.sim}\n${bullets(i.memory.sim)}`);
      if (i.skills.length) out.push(`## Umiejętności @${i.sim}\n${bullets(i.skills.map((s) => `${s.name}${s.description ? ` — ${s.description}` : ""}`))}`);
      if (i.files.length) out.push(`## Pliki rozmowy\n${bullets(i.files)}`);
      return out.join("\n\n");
    },
    /** Raport dla sima. `next` = linia DALEJ według statusu (prompts/understand/next-<status>.md). */
    report: (u: TaskUnderstanding, next: string) =>
      [
        `STATUS: ${u.status}`,
        `INTERPRETACJA: ${u.interpretation}`,
        `INTENCJA: ${u.intent}`,
        u.desiredOutcome ? `STAN DOCELOWY: ${u.desiredOutcome}` : "",
        u.context ? `KONTEKST: ${u.context}` : "",
        section("OGRANICZENIA", u.constraints),
        section("PREFERENCJE", u.preferences),
        section("WYKLUCZENIA", u.exclusions),
        section("ZAŁOŻENIA (nie fakty)", u.assumptions),
        section("NIEPEWNE", u.uncertainties),
        section("PYTANIA DO USERA", u.questions),
        u.sources.length ? `ŹRÓDŁA: ${u.sources.join(", ")}` : "",
        next,
      ]
        .filter(Boolean)
        .join("\n"),
    failed: (reason: string) => `Nie udało się ustalić znaczenia zadania (${reason}). Planuj z tego, co wiesz z rozmowy; jeśli czegoś kluczowego brakuje — zapytaj usera.`,
  },
};
