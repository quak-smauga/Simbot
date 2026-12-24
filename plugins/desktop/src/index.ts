// @qwe/plugin-desktop — pulpit macOS jako proste narzędzia sima: desktop.observe / click / move / drag / scroll / type / press / open / wait.
// Bez własnej pętli i bez osobnego modelu: sim woła akcje wprost w swojej turze (understand → plan → act → observe → eval),
// patrzy na zrzut i sam decyduje, co dalej. Ten plugin tylko:
//   • przelicza piksele ostatniego zrzutu na punkty ekranu (Retina, drugi monitor),
//   • pilnuje kolejności (jeden pulpit = jedna akcja naraz) i pauzy / stopu między akcjami,
//   • w aplikacjach chronionych (Terminal, Ustawienia, hasła) prosi usera o zgodę przed każdą akcją zmieniającą stan.
// Ręce i oczy: qwe-helper (Swift) za mostem HTTP w aplikacji simbot — patrz bridge.ts.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserDenied, type CapabilityContext, type CapabilityDescriptor, type ToolCallContext, type ToolMap, type ToolResult } from "@qwe/core";
import { BridgeUnavailable, bridgeRpc, type Rpc } from "./bridge.js";

export { BridgeUnavailable, bridgeRpc, type Rpc } from "./bridge.js";

export const descriptor: Partial<CapabilityDescriptor> = { name: "desktop" };

/** Aplikacje, w których KAŻDA akcja zmieniająca stan wymaga zgody usera. */
export const GUARDED_APPS: Record<string, string> = {
  "com.apple.Terminal": "Terminal",
  "com.googlecode.iterm2": "iTerm",
  "dev.warp.Warp-Stable": "Warp",
  "com.apple.systempreferences": "Ustawienia systemowe",
  "com.apple.SystemPreferences": "Ustawienia systemowe",
  "com.apple.keychainaccess": "Pęk kluczy",
  "com.apple.Passwords": "Hasła",
  "com.1password.1password": "1Password",
  "com.agilebits.onepassword7": "1Password",
  "com.bitwarden.desktop": "Bitwarden",
};
const GUARDED_NAMES = /terminal|iterm|warp|ustawienia|system settings|system preferences|preferencje|keychain|pęk kluczy|hasła|passwords|1password|bitwarden/i;

interface Front {
  app?: string;
  bundleId?: string;
  window?: string;
  /** na wierzchu jest samo okno simbota */
  self?: boolean;
}
interface RawElement {
  id: number;
  role: string;
  name: string;
  value?: string;
  disabled?: boolean;
  inViewport?: boolean;
  /** ramka w ułamkach wybranego ekranu: [x, y, w, h] */
  box?: [number, number, number, number];
}
interface RawObserve {
  frontmost: Front;
  display: { name?: string; frame: { x: number; y: number; width: number; height: number } };
  permissions: { screen: boolean; accessibility: boolean };
  elements?: RawElement[];
  text?: string;
  window?: string;
  screenshot?: { jpeg: string; width: number; height: number };
  screenshotError?: string;
}
/** Ostatni zrzut: do niego odnoszą się współrzędne akcji. */
interface Seen {
  frame: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
}

export interface DesktopToolsOptions {
  rpc: Rpc;
  /** Pomniejszenie JPEG-a do `side` px na dłuższym boku (null = nie da się). Domyślnie `sips` z macOS; w testach podmieniane. */
  shrink?: (jpeg: Buffer, side: number) => Promise<Buffer | null>;
  /** Dłuższy bok zrzutu w pikselach. */
  maxSide: number;
  /** Ile czekać po akcji, zanim ekran się ustali (ms). */
  settleMs: number;
  /** desktop.open: ile najwyżej czekać na okno aplikacji / załadowaną stronę (ms). Domyślnie 5000; 0 = nie czekać. */
  openWaitMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** desktop.open: ile najwyżej czekamy na okno / stronę, co ile sprawdzamy i po ilu ms bez żadnej zmiany odpuszczamy. */
/** desktop.hold: najdłuższe trzymanie; desktop.move / hold: największy ruch w jednym wywołaniu (piksele zrzutu). */
const HOLD_MAX_MS = 5000;
/** desktop.drag: najwięcej punktów, długość kawałka między sprawdzeniami Stopu (pt) i limit czasu jednego pociągnięcia. */
const DRAW_MAX_POINTS = 200;
const DRAW_CHUNK = 120;
const DRAW_MAX_MS = 6000;
const LOOK_MAX_PX = 4000;
const OPEN_WAIT_MS = 5000;
const OPEN_POLL_MS = 250;
const OPEN_IDLE_MS = 2000;
const LOADING_TITLE = /^(|untitled|bez tytułu|new tab|nowa karta|start page|strona startowa|about:blank|ładowanie…?|loading…?)( [-–—] .*)?$/i;
const int = (v: string | undefined) => (v === undefined || v.trim() === "" || !Number.isFinite(Number(v)) ? undefined : Math.round(Number(v)));
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export const frontLine = (f: Front | null | undefined, window?: string) => {
  if (!f?.app) return "NA WIERZCHU: (nie wiadomo)";
  const win = window || f.window;
  return `NA WIERZCHU: ${f.app}${win ? ` — ${short(win, 80)}` : ""}${f.self ? " (to okno simbota, nie aplikacja docelowa — przełącz się przez desktop.open)" : ""}`;
};

/** Nazwy klawiszy z różnych konwencji („Meta+N”, „Control+A”, „ArrowDown”) → format helpera („cmd+n”). */
export const normalizeKey = (key: string) =>
  key
    .trim()
    .replace(/\s*\+\s*/g, "+")
    .replace(/\b(meta|command)\b/gi, "cmd")
    .replace(/\bcontrol\b/gi, "ctrl")
    .replace(/\boption\b/gi, "alt")
    .toLowerCase();

/** Miniatura przez `sips` (jest w każdym macOS — tam, gdzie działa helper). Błąd = brak miniatury, nie błąd narzędzia. */
export const sipsShrink = (jpeg: Buffer, side: number): Promise<Buffer | null> =>
  new Promise((done) => {
    let dir = "";
    try {
      dir = mkdtempSync(join(tmpdir(), "qwe-shot-"));
      const src = join(dir, "a.jpg");
      const out = join(dir, "b.jpg");
      writeFileSync(src, jpeg);
      execFile("sips", ["-Z", String(side), "-s", "format", "jpeg", "-s", "formatOptions", "60", src, "--out", out], { timeout: 5000 }, (err) => {
        let buf: Buffer | null = null;
        try {
          if (!err) buf = readFileSync(out);
        } catch {}
        rmSync(dir, { recursive: true, force: true });
        done(buf);
      });
    } catch {
      if (dir) rmSync(dir, { recursive: true, force: true });
      done(null);
    }
  });

export function desktopTools(o: DesktopToolsOptions): ToolMap {
  let seen: Seen | null = null;
  let lock: Promise<void> = Promise.resolve();

  /** Jeden pulpit: akcje idą po kolei, w kolejności wywołań. */
  const serial = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = lock;
    let release!: () => void;
    lock = new Promise((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  /** Piksele zrzutu → punkty globalne ekranu (tak, jak klika macOS). */
  const point = (args: Record<string, string>, kx = "x", ky = "y") => {
    const x = int(args[kx]);
    const y = int(args[ky]);
    if (x === undefined || y === undefined) throw new Error(`podaj ${kx} i ${ky} (piksele zrzutu)`);
    if (!seen) throw new Error("nie było jeszcze zrzutu — najpierw <desktop.observe/>, współrzędne odnoszą się do niego");
    if (x < 0 || y < 0 || x > seen.width || y > seen.height) throw new Error(`punkt (${x}, ${y}) jest poza zrzutem ${seen.width}×${seen.height}`);
    return { x: seen.frame.x + (x / seen.width) * seen.frame.width, y: seen.frame.y + (y / seen.height) * seen.frame.height, label: `(${x}, ${y})` };
  };

  /** Przesunięcie w pikselach zrzutu → punkty ekranu (bez zrzutu: 1:1). */
  const delta = (args: Record<string, string>) => {
    const dx = int(args.dx) ?? 0;
    const dy = int(args.dy) ?? 0;
    const k = seen ? seen.frame.width / seen.width : 1;
    return { dx: clamp(dx, -LOOK_MAX_PX, LOOK_MAX_PX) * k, dy: clamp(dy, -LOOK_MAX_PX, LOOK_MAX_PX) * k, label: `${dx}, ${dy}` };
  };

  /** hold="shift" (kilka: "shift+alt") przy kliku / przeciąganiu: klawisze trzymane na czas akcji. */
  const holdKeys = (args: Record<string, string>) => (args.hold ?? "").split(/[+,\s]+/).map((k) => normalizeKey(k)).filter(Boolean);
  /** Wciska klawisze, robi akcję, puszcza wszystko — także po błędzie. Chwila po wciśnięciu, żeby gra zdążyła je zauważyć. */
  const withHeld = async <T>(keys: string[], fn: () => Promise<T>): Promise<T> => {
    if (!keys.length) return fn();
    try {
      for (const key of keys) await o.rpc("down", { key });
      if (o.settleMs) await sleep(60);
      return await fn();
    } finally {
      await o.rpc("up", { all: true }).catch(() => {});
    }
  };

  const front = () => o.rpc<Front>("frontmost").catch(() => null);

  /**
   * Po desktop.open: czeka, aż okno na wierzchu się ustali — aplikacja ma już okno, strona dostała tytuł — żeby następna
   * akcja nie trafiła w pusty ekran. Krótko i z limitem: gdy się nie doczeka, sim i tak zobaczy stan na zrzucie.
   */
  const settle = async (call: ToolCallContext, ready: (f: Front) => boolean, before: Front | null): Promise<{ front: Front | null; ok: boolean }> => {
    const max = o.openWaitMs ?? OPEN_WAIT_MS;
    const key = (f: Front | null) => `${f?.app ?? ""}\n${f?.window ?? ""}`;
    const t0 = Date.now();
    let last: Front | null = null;
    let same = 0;
    while (Date.now() - t0 < max && !call.signal.aborted) {
      await sleep(OPEN_POLL_MS);
      const f = await front();
      same = f && key(f) === key(last) ? same + 1 : 0;
      last = f;
      if (f && !f.self && f.window && ready(f) && same >= 2) return { front: f, ok: true };
      // nic się nie ruszyło (ta sama strona już otwarta, brak dostępu do tytułów okien) — nie ma na co czekać
      if ((key(f) === key(before) || !f?.window) && Date.now() - t0 >= Math.min(OPEN_IDLE_MS, max)) break;
    }
    return { front: last, ok: false };
  };
  const onTop = (f: Front | null) => (f && !f.self ? ` Na wierzchu: ${f.app}${f.window ? ` — ${short(f.window, 80)}` : ""}.` : "");

  /** Aplikacja chroniona na wierzchu → zgoda usera przed akcją (odmowa = UserDenied). */
  /** `code` = treść, którą user zatwierdza w całości (wpisywany tekst) — karta zgody pokazuje ją bez skracania. */
  const guard = async (call: ToolCallContext, what: string, code?: string) => {
    const f = await front();
    const name = f?.bundleId ? GUARDED_APPS[f.bundleId] : undefined;
    if (name) await call.waitForUser("CONFIRM_ACTION", `${name}: ${what}`, { deny: true, title: name, ...(code ? { code } : {}) });
  };

  /** Wspólna otoczka akcji: kolejka, pauza / stop, zgoda, błędy jako wynik dla sima. `fn` zwraca opis tego, co zrobiono. */
  const action = (name: string, fn: (args: Record<string, string>, call: ToolCallContext) => Promise<string>) => (args: Record<string, string>, call: ToolCallContext): Promise<ToolResult> =>
    serial(async () => {
      try {
        await call.checkpoint();
        const done = await fn(args, call);
        if (o.settleMs) await sleep(o.settleMs);
        return { ok: true, text: `${done}\n${frontLine(await front())}` };
      } catch (e) {
        if (call.signal.aborted) throw e;
        if (e instanceof UserDenied) return { ok: false, status: "denied", text: "User odmówił tej akcji. Nie ponawiaj jej — zapytaj, co zrobić inaczej." };
        if (e instanceof BridgeUnavailable) return { ok: false, status: "unavailable", text: e.message };
        return { ok: false, text: `${name}: ${(e as Error).message}` };
      }
    });

  return {
    "desktop.observe": (args, call) =>
      serial(async (): Promise<ToolResult> => {
        try {
          await call.checkpoint();
          const raw = await o.rpc<RawObserve>("observe", { maxSide: o.maxSide, quality: 0.6, maxElements: 80 });
          if (!raw.permissions.screen && !raw.permissions.accessibility) return { ok: false, status: "unavailable", text: "Brak zgód macOS (Nagrywanie ekranu i Dostępność). Poproś usera: ikona simbota w pasku menu → Komputer: uprawnienia." };
          const shot = raw.screenshot;
          const d = raw.display.frame;
          seen = { frame: d, width: shot?.width ?? Math.round(d.width), height: shot?.height ?? Math.round(d.height) };
          const { width, height } = seen;
          const lines = [`EKRAN: ${raw.display.name ?? "ekran"} · zrzut ${width}×${height} px`, frontLine(raw.frontmost, raw.window)];
          if (!raw.permissions.screen) lines.push("UWAGA: brak zgody Nagrywanie ekranu — nie ma zrzutu, są tylko elementy i tekst.");
          if (raw.screenshotError) lines.push(`UWAGA: zrzut się nie udał (${short(raw.screenshotError, 120)}).`);
          if (!raw.permissions.accessibility) lines.push("UWAGA: brak zgody Dostępność — nie ma listy elementów; klikaj po współrzędnych ze zrzutu.");
          // nagłówek = to, co zostaje w historii rozmowy w trybie pulpitu; elementy i tekst okna są ważne tylko dla bieżącego kroku
          const head = lines.join("\n");
          const els = (raw.elements ?? []).filter((e) => e.box && e.inViewport !== false).slice(0, 60);
          if (els.length) {
            lines.push("ELEMENTY aktywnego okna ([N] rola „nazwa” · środek x,y):");
            for (const e of els) {
              const [bx, by, bw, bh] = e.box!;
              lines.push(`[${e.id}] ${e.role} „${e.name}”${e.value ? ` = ${short(e.value, 40)}` : ""}${e.disabled ? " (nieaktywny)" : ""} · ${Math.round((bx + bw / 2) * width)},${Math.round((by + bh / 2) * height)}`);
            }
          } else if (raw.permissions.accessibility) lines.push("ELEMENTY: aktywne okno nie wystawia elementów — klikaj po współrzędnych ze zrzutu albo używaj skrótów.");
          if (raw.text?.trim()) lines.push(`TEKST aktywnego okna:\n${short(raw.text.trim(), 1500)}`);
          const jpeg = shot ? Buffer.from(shot.jpeg, "base64") : null;
          const images = jpeg ? [call.screenshots.put(jpeg, "image/jpeg")] : [];
          // thumb="640": ta sama klatka pomniejszona — do historii (starsze ekrany w mniejszej rozdzielczości)
          const side = int(args.thumb);
          const small = jpeg && side ? await (o.shrink ?? sipsShrink)(jpeg, clamp(side, 160, 1280)) : null;
          const thumb = small ? call.screenshots.put(small, "image/jpeg") : undefined;
          return { ok: true, text: lines.join("\n"), data: { images, ...(thumb ? { thumb } : {}), head, app: raw.frontmost.app, window: raw.window ?? raw.frontmost.window, width, height } };
        } catch (e) {
          if (call.signal.aborted) throw e;
          if (e instanceof BridgeUnavailable) return { ok: false, status: "unavailable", text: e.message };
          return { ok: false, text: `desktop.observe: ${(e as Error).message}` };
        }
      }),

    "desktop.click": action("desktop.click", async (args, call) => {
      const right = (args.button ?? "").toLowerCase() === "right";
      const count = clamp(int(args.count) ?? 1, 1, 3);
      const el = int(args.el);
      const held = holdKeys(args);
      if (el !== undefined) {
        const withKeys = held.length ? ` z wciśniętym ${held.join(" + ")}` : "";
        await guard(call, `kliknąć element [${el}]${withKeys}`);
        // z hold: prawdziwy klik myszą w środek elementu — naciśnięcie przez Dostępność nie niesie trzymanych klawiszy
        if (held.length) await withHeld(held, () => o.rpc("press", { element: el, mouse: true, ...(right ? { button: "right" } : {}), count }));
        else await o.rpc("press", { element: el });
        return `Kliknięty element [${el}]${withKeys}.`;
      }
      const p = point(args);
      await guard(call, `kliknąć w punkt ${p.label}${held.length ? ` z wciśniętym ${held.join(" + ")}` : ""}`);
      await withHeld(held, () => o.rpc("click", { x: p.x, y: p.y, ...(right ? { button: "right" } : {}), count }));
      return `${right ? "Prawy klik" : count === 2 ? "Dwuklik" : count === 3 ? "Trzy kliknięcia" : "Klik"} w ${p.label}${held.length ? ` z wciśniętym ${held.join(" + ")}` : ""}.`;
    }),

    // Do punktu (x, y) albo O TYLE (dx, dy) — ruch względny czytają gry 3D (obrót kamery); piksele zrzutu → punkty ekranu.
    "desktop.move": action("desktop.move", async (args) => {
      if (args.dx !== undefined || args.dy !== undefined) {
        if (args.x !== undefined || args.y !== undefined) throw new Error("podaj x i y (do punktu) ALBO dx i dy (o tyle) — nie oba naraz");
        const d = delta(args);
        if (!d.dx && !d.dy) throw new Error("dx i dy są zerowe — podaj przesunięcie w pikselach (dx > 0 w prawo, dy > 0 w dół)");
        const ms = clamp(int(args.ms) ?? Math.round(Math.max(Math.abs(d.dx), Math.abs(d.dy)) * 0.8), 40, 1500);
        await o.rpc("look", { dx: d.dx, dy: d.dy, ms });
        return `Mysz przesunięta o (${d.label}) względem miejsca, w którym była.`;
      }
      const p = point(args);
      await o.rpc("move", { x: p.x, y: p.y });
      return `Kursor w ${p.label}.`;
    }),

    "desktop.scroll": action("desktop.scroll", async (args) => {
      const dir = (args.direction ?? "down").toLowerCase();
      if (!["down", "up", "left", "right"].includes(dir)) throw new Error(`direction="${dir}" — dozwolone: down, up, left, right`);
      const amount = clamp(int(args.amount) ?? 400, 1, 4000);
      const at = args.x !== undefined || args.y !== undefined ? point(args) : null;
      // koło myszy: dodatnie dy = w górę, dodatnie dx = w lewo
      const delta = dir === "down" ? { dy: -amount } : dir === "up" ? { dy: amount } : dir === "right" ? { dx: -amount } : { dx: amount };
      await o.rpc("scroll", { ...(at ? { x: at.x, y: at.y } : {}), ...delta });
      return `Przewinięte ${{ down: "w dół", up: "w górę", left: "w lewo", right: "w prawo" }[dir]} o ${amount} px${at ? ` w ${at.label}` : ""}.`;
    }),

    "desktop.type": action("desktop.type", async (args, call) => {
      const text = args.text ?? args._ ?? "";
      if (!text) throw new Error('pusty tekst — podaj text="…" albo treść tagu');
      const enter = ["1", "true"].includes((args.enter ?? "").toLowerCase());
      await guard(call, `wpisać ten tekst${enter ? " i nacisnąć Enter" : ""}`, text);
      await o.rpc("type", { text });
      if (enter) await o.rpc("key", { combo: "enter" });
      return `Wpisane ${text.length} znaków${enter ? " + Enter" : ""}.`;
    }),

    "desktop.press": action("desktop.press", async (args, call) => {
      const combo = normalizeKey(args.key ?? args._ ?? "");
      if (!combo) throw new Error('podaj key="…", np. enter albo cmd+t');
      const times = clamp(int(args.times) ?? 1, 1, 20);
      await guard(call, `nacisnąć ${combo}${times > 1 ? ` ×${times}` : ""}`);
      for (let i = 0; i < times; i++) {
        if (i) await sleep(60);
        await o.rpc("key", { combo });
      }
      return `Naciśnięte ${combo}${times > 1 ? ` ×${times}` : ""}.`;
    }),

    "desktop.open": action("desktop.open", async (args, call) => {
      const target = (args._ ?? args.app ?? args.url ?? "").trim();
      if (!target) throw new Error("podaj nazwę aplikacji albo adres https://…");
      if (/^https?:\/\//i.test(target)) {
        const before = await front();
        await o.rpc("openURL", { url: target });
        // w trakcie ładowania przeglądarka pokazuje w tytule sam adres albo „Nowa karta” — to jeszcze nie strona
        const bare = target.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").toLowerCase();
        const host = bare.split(/[/?#]/)[0];
        const loading = (w: string) => LOADING_TITLE.test(w) || w.toLowerCase().replace(/^https?:\/\/(www\.)?/, "").startsWith(host);
        const s = await settle(call, (f) => !loading(f.window ?? "") && (f.app !== before?.app || f.window !== before?.window), before);
        return `Otwarty adres ${short(target, 120)} w domyślnej przeglądarce.${onTop(s.front)}${s.ok ? "" : " Strona może się jeszcze ładować — sprawdź na zrzucie, zanim klikniesz."}`;
      }
      if (GUARDED_NAMES.test(target)) await call.waitForUser("CONFIRM_ACTION", `Otworzyć ${target}? (aplikacja chroniona — każda akcja za Twoją zgodą)`, { deny: true });
      const r = await o.rpc<{ activated?: boolean; reason?: string; app?: string }>("openApp", /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(target) ? { bundleId: target } : { name: target });
      if (r?.activated === false) throw new Error(`${r.app || target} nie wyszedł na wierzch (${r.reason || "macOS zablokował aktywację"}) — nie ponawiaj; poproś usera, żeby kliknął w okno tej aplikacji`);
      const s = await settle(call, () => true, null);
      return `${r?.app || target} na wierzchu${s.front?.window && !s.front.self ? ` — ${short(s.front.window, 80)}` : ""}.${s.ok ? "" : " Okno może się jeszcze otwierać — sprawdź na zrzucie."}`;
    }),

    // Tryb pulpitu włącza i wyłącza chat (po udanym wyniku tych narzędzi) — tu jest tylko zgoda usera i tekst dla sima.
    "desktop.enter": async (args, call): Promise<ToolResult> => {
      if (["1", "true", "yes", "tak"].includes((args.confirm ?? "").toLowerCase())) {
        try {
          await call.waitForUser("CONFIRM_ACTION", "Przejść w tryb pulpitu? Simbot zwinie się do widgetu, a sim zobaczy Twój ekran i zacznie na nim działać.", { deny: true });
        } catch (e) {
          if (e instanceof UserDenied) return { ok: false, status: "denied", text: "User nie zgodził się na tryb pulpitu. Nie ponawiaj — zapytaj, jak woli to zrobić." };
          throw e;
        }
      }
      return { ok: true, text: "Tryb pulpitu włączony: Simbot zwinięty do widgetu. Aktualny ekran dostajesz na końcu tej wiadomości — od teraz możesz używać narzędzi desktop.*.", data: { mode: "desktop" } };
    },
    "desktop.exit": async (): Promise<ToolResult> => ({ ok: true, text: "Tryb pulpitu wyłączony: Simbot wrócił do okna rozmowy. Powiedz userowi krótko, co zrobiłeś i na czym stanęło.", data: { mode: "app" } }),

    // Przeciągnięcie po punktach jednym pociągnięciem: wciśnij w pierwszym, przejedź po kolejnych, puść w ostatnim (dwa punkty =
    // zwykłe przeciągnięcie, więcej = suwak po łuku, zaznaczenie, rysunek). Zawsze puszcza.
    "desktop.drag": action("desktop.drag", async (args, call) => {
      const nums = (args.points ?? args._ ?? "").match(/-?\d+(?:\.\d+)?/g) ?? [];
      if (nums.length < 4 || nums.length % 2) throw new Error('podaj points="x,y x,y …" — co najmniej dwa punkty, piksele zrzutu');
      const held = holdKeys(args);
      if (nums.length / 2 > DRAW_MAX_POINTS) throw new Error(`za dużo punktów (najwyżej ${DRAW_MAX_POINTS} w jednym pociągnięciu) — podziel na kilka desktop.drag`);
      const pts = [];
      for (let i = 0; i < nums.length; i += 2) pts.push(point({ x: String(Math.round(Number(nums[i]))), y: String(Math.round(Number(nums[i + 1]))) }));
      await guard(call, pts.length === 2 ? `przeciągnąć z ${pts[0].label} do ${pts[1].label}` : `przeciągnąć po ${pts.length} punktach od ${pts[0].label}`);
      // kawałki ≤ DRAW_CHUNK pt: Stop działa od razu, a aplikacja dostaje równy strumień zdarzeń
      const path: [number, number][] = [];
      let length = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        length += d;
        const n = Math.max(1, Math.ceil(d / DRAW_CHUNK));
        for (let k = 1; k <= n; k++) path.push([a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n]);
      }
      const speed = Math.max(1, length / DRAW_MAX_MS); // pt/ms: zwykle 1, długie rysunki szybciej, żeby zmieścić się w limicie
      const pause = (ms: number) => (o.settleMs ? sleep(ms) : Promise.resolve());
      try {
        for (const key of held) await o.rpc("down", { key });
        await o.rpc("move", { x: pts[0].x, y: pts[0].y });
        await o.rpc("down", { button: "left" });
        await pause(70); // bez tej chwili aplikacje gubią początek kreski albo nie „podnoszą” przeciąganego elementu
        for (const p of path) {
          if (call.signal.aborted) break;
          await o.rpc("trace", { points: [p], speed });
        }
        await pause(50);
      } finally {
        await o.rpc("up", { all: true }).catch(() => {});
      }
      return pts.length === 2 ? `Przeciągnięte z ${pts[0].label} do ${pts[1].label}.` : `Przeciągnięte po ${pts.length} punktach: ${pts[0].label} → ${pts[pts.length - 1].label}.`;
    }),

    // Trzymanie klawiszy / przycisku przez `ms`, opcjonalnie z ruchem myszy w tym czasie. Zawsze puszcza — także po Stopie i błędzie.
    "desktop.hold": action("desktop.hold", async (args, call) => {
      const keys = (args.key ?? args.keys ?? "").split(/[+,\s]+/).map((k) => normalizeKey(k)).filter(Boolean);
      const button = (args.button ?? "").toLowerCase();
      if (button && button !== "left" && button !== "right") throw new Error('button: "left" albo "right"');
      if (!keys.length && !button) throw new Error('podaj key="w" (kilka: "w+space") i/albo button="left"');
      const ms = clamp(int(args.ms) ?? 500, 50, HOLD_MAX_MS);
      const d = delta(args);
      const what = [keys.length ? keys.join(" + ") : "", button ? `${button === "right" ? "prawy" : "lewy"} przycisk myszy` : ""].filter(Boolean).join(" + ");
      await guard(call, `przytrzymać ${what} przez ${ms} ms`);
      const stopped = new Promise<void>((r) => call.signal.addEventListener("abort", () => r(), { once: true }));
      try {
        for (const key of keys) await o.rpc("down", { key });
        if (button) await o.rpc("down", { button });
        if (d.dx || d.dy) {
          // ruch w kawałkach ≤ 200 ms, żeby Stop zadziałał od razu
          const n = Math.max(1, Math.ceil(ms / 200));
          let sx = 0;
          let sy = 0;
          for (let i = 1; i <= n && !call.signal.aborted; i++) {
            const tx = (d.dx * i) / n;
            const ty = (d.dy * i) / n;
            await o.rpc("look", { dx: tx - sx, dy: ty - sy, ms: ms / n });
            sx = tx;
            sy = ty;
          }
        } else await Promise.race([sleep(ms), stopped]);
      } finally {
        await o.rpc("up", { all: true }).catch(() => {});
      }
      return `Przytrzymane ${what} przez ${ms} ms${d.dx || d.dy ? `, mysz o (${d.label})` : ""}; puszczone.`;
    }),

    "desktop.wait": action("desktop.wait", async (args, call) => {
      const ms = clamp(int(args.ms) ?? 500, 0, 10000);
      await Promise.race([sleep(ms), new Promise((r) => call.signal.addEventListener("abort", r, { once: true }))]);
      return `Odczekane ${ms} ms.`;
    }),
  };
}

export function create(ctx: CapabilityContext): ToolMap {
  const n = (v: string | undefined, d: number, min: number, max: number) => (v && Number.isFinite(Number(v)) ? clamp(Number(v), min, max) : d);
  return desktopTools({
    rpc: bridgeRpc({ dataDir: ctx.dataDir, env: ctx.env }),
    maxSide: n(ctx.env.QWE_DESKTOP_MAX_SIDE, 1280, 448, 2560),
    settleMs: n(ctx.env.QWE_DESKTOP_SETTLE_MS, 350, 0, 3000),
  });
}
