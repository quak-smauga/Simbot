// OBSERWOWANIE PLIKÓW — panel plików na żywo. Dla każdej rozmowy, na którą ktoś patrzy (klient WS), jeden watcher na
// korzeniu plików (folder rozmowy albo własny folder usera). Zdarzenia z dysku sklejamy przez chwilę i wysyłamy jako
// `files.changed { dirs }` — klient sam doczytuje listę (unieważnienie, nie diff), więc zgubione zdarzenie nic nie psuje.
// Watcher żyje tylko, gdy są klienci; zmiana miejsca pracy przepina go na nowy folder (retarget → reset: true).
import { mkdirSync, watch, type FSWatcher } from "node:fs";
import { SKIP_DIRS } from "./files.js";

export interface FilesChanged {
  dirs: string[];
  all?: boolean;
  reset?: boolean;
}
interface Slot {
  n: number;
  root: string;
  w: FSWatcher | null;
  dirs: Set<string>;
  t: NodeJS.Timeout | null;
}

/** Tyle czekamy na kolejne zdarzenia, zanim wyślemy paczkę. */
const DEBOUNCE_MS = 200;
/** Powyżej tylu folderów w paczce (npm install, git checkout) wysyłamy „odśwież wszystko”. */
const MAX_DIRS = 40;

export class FilesWatch {
  private slots = new Map<string, Slot>();
  constructor(
    private rootOf: (sid: string) => string,
    private emit: (sid: string, p: FilesChanged) => void,
    private debounceMs = DEBOUNCE_MS,
  ) {}

  /** Klient zaczął patrzeć na rozmowę. */
  retain(sid: string) {
    const s = this.slots.get(sid) ?? { n: 0, root: "", w: null, dirs: new Set<string>(), t: null };
    this.slots.set(sid, s);
    s.n++;
    if (!s.w) this.start(sid, s);
  }
  /** Klient przestał patrzeć; po ostatnim watcher znika. */
  release(sid: string) {
    const s = this.slots.get(sid);
    if (!s) return;
    if (--s.n <= 0) this.drop(sid);
  }
  /** User zmienił miejsce pracy: patrzymy na nowy folder, a UI wraca do korzenia. */
  retarget(sid: string) {
    const s = this.slots.get(sid);
    if (s) {
      this.stop(s);
      this.start(sid, s);
    }
    this.emit(sid, { dirs: [""], all: true, reset: true });
  }
  drop(sid: string) {
    const s = this.slots.get(sid);
    if (!s) return;
    this.stop(s);
    this.slots.delete(sid);
  }
  closeAll() {
    for (const sid of [...this.slots.keys()]) this.drop(sid);
  }

  private stop(s: Slot) {
    s.w?.close();
    s.w = null;
    if (s.t) clearTimeout(s.t);
    s.t = null;
    s.dirs.clear();
  }
  private start(sid: string, s: Slot) {
    try {
      s.root = this.rootOf(sid);
      mkdirSync(s.root, { recursive: true }); // folder rozmowy powstaje dopiero przy pierwszym pliku
      s.w = watch(s.root, { recursive: true, persistent: false }, (_type, file) => this.touch(sid, s, file ? String(file) : ""));
      // folder zniknął albo system odmówił → zostają odświeżenia ze zdarzeń rozmowy; następny klient spróbuje od nowa
      s.w.on("error", () => this.stop(s));
    } catch {
      s.w = null;
    }
  }
  private touch(sid: string, s: Slot, file: string) {
    const parts = file.replace(/\\/g, "/").split("/").filter(Boolean);
    const name = parts.pop() ?? "";
    if (name === ".DS_Store" || parts.some((p) => SKIP_DIRS.has(p))) return;
    s.dirs.add(parts.join("/"));
    if (s.t) return;
    s.t = setTimeout(() => {
      s.t = null;
      const dirs = [...s.dirs];
      s.dirs.clear();
      this.emit(sid, dirs.length > MAX_DIRS ? { dirs: [""], all: true } : { dirs });
    }, this.debounceMs);
    s.t.unref?.();
  }
}
