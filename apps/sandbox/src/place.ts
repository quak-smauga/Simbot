// MIEJSCE PRACY rozmowy — gdzie polecenia widzą /workspace: w folderze plików rozmowy (domyślnie) albo we własnym
// folderze usera. Zapis leży w <data>/sessions/<id>/sandbox/place.json: pisze go chat server po wyborze usera w UI,
// czytają daemon (co zamontować) i plugin process (czy pytać o zgodę). Kontener tego pliku nie widzi, a API daemona nie
// przyjmuje ścieżek — sim nie ma jak zmienić miejsca.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { metaDir, sandboxHome, sessionKey, workspaceDir } from "./paths.js";

export interface Place {
  /** własny folder usera (ścieżka bezwzględna na hoście); null = folder plików rozmowy */
  root: string | null;
  /** pytać usera o zgodę przed każdym poleceniem; brak = domyślnie: we własnym folderze tak, w folderze rozmowy nie */
  ask?: boolean;
}
export interface PlaceView extends Place {
  mode: "session" | "folder";
  /** krótka nazwa do UI: „Folder rozmowy” albo nazwa folderu */
  name: string;
  /** ścieżka do pokazania: z „~” zamiast katalogu domowego */
  path: string;
  /** czy polecenia czekają na zgodę (po rozwinięciu wartości domyślnej) */
  confirm: boolean;
  /** folder na hoście, który kontener widzi jako /workspace */
  dir: string;
}

const placeFile = (dataDir: string, sid: string) => join(metaDir(dataDir, sid), "place.json");
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/**
 * Sprawdza folder wybrany przez usera. Zwraca ścieżkę po rozwinięciu dowiązań albo rzuca z powodem.
 * Nie wolno: katalog domowy i wszystko nad nim (w środku są klucze i hasła), katalog danych Simbota, katalogi systemowe.
 */
export function validateRoot(dataDir: string, input: string): string {
  const raw = input.trim().replace(/^~(?=\/|$)/, homedir());
  if (!raw || !isAbsolute(raw)) throw new Error("podaj pełną ścieżkę folderu (od / albo ~)");
  if (!existsSync(raw) || !statSync(raw).isDirectory()) throw new Error("nie ma takiego folderu");
  const real = realpathSync(raw);
  const home = realpathSync(homedir());
  if (inside(real, home)) throw new Error("to katalog domowy albo folder nad nim — wybierz konkretny folder projektu");
  const data = existsSync(dataDir) ? realpathSync(dataDir) : resolve(dataDir);
  if (inside(real, data) || inside(data, real)) throw new Error("ten folder zawiera dane Simbota albo leży w nich — wybierz inny");
  for (const sys of ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/var", "/private", "/dev", "/proc", "/sys", "/Applications"]) if (inside(sys, real) && !inside("/private/tmp", real) && !inside("/private/var/folders", real)) throw new Error("to folder systemowy");
  for (const hidden of [".ssh", ".gnupg", ".aws", ".config", ".docker", ".kube", "Library"]) if (inside(join(home, hidden), real)) throw new Error(`~/${hidden} trzyma klucze i ustawienia — wybierz folder projektu`);
  return real;
}

export function readPlace(dataDir: string, sid: string): Place {
  try {
    const p = JSON.parse(readFileSync(placeFile(dataDir, sid), "utf8")) as Partial<Place>;
    return { root: typeof p.root === "string" && p.root ? p.root : null, ...(typeof p.ask === "boolean" ? { ask: p.ask } : {}) };
  } catch {
    return { root: null };
  }
}

/** Zapis wyboru usera. `root` przechodzi przez validateRoot; null = powrót do folderu rozmowy. */
export function writePlace(dataDir: string, sid: string, p: { root?: string | null; ask?: boolean | null }): PlaceView {
  const cur = readPlace(dataDir, sid);
  const next: Place = { root: cur.root, ...(cur.ask === undefined ? {} : { ask: cur.ask }) };
  if (p.root !== undefined) {
    next.root = p.root === null || p.root === "" ? null : validateRoot(dataDir, p.root);
    // inne miejsce = pytanie o zgodę wraca do wartości domyślnej dla tego miejsca
    if (next.root !== cur.root) delete next.ask;
  }
  if (p.ask === null) delete next.ask;
  else if (typeof p.ask === "boolean") next.ask = p.ask;
  mkdirSync(metaDir(dataDir, sid), { recursive: true });
  writeFileSync(placeFile(dataDir, sid), JSON.stringify(next, null, 2));
  return viewPlace(dataDir, sid);
}

/** Miejsce pracy rozmowy w postaci dla UI, daemona i pluginu. Zniknięty folder usera → wracamy do folderu rozmowy. */
export function viewPlace(dataDir: string, sid: string): PlaceView {
  const p = readPlace(dataDir, sid);
  const ok = !!p.root && existsSync(p.root) && statSync(p.root).isDirectory();
  const home = homedir();
  if (ok) {
    const root = p.root!;
    return { root, ...(p.ask === undefined ? {} : { ask: p.ask }), mode: "folder", name: basename(root) || root, path: inside(home, root) ? "~" + root.slice(home.length) : root, confirm: p.ask ?? true, dir: root };
  }
  return { root: null, ...(p.ask === undefined ? {} : { ask: p.ask }), mode: "session", name: "Folder rozmowy", path: "/workspace", confirm: p.ask ?? false, dir: workspaceDir(dataDir, sid) };
}

// ── podgląd: serwer chatu wystawia miejsce pracy po HTTP (apps/chat/src/preview.ts), bo serwer w kontenerze nie ma sieci ──
const previewFile = (dataDir: string) => join(sandboxHome(dataDir), "preview.json");

/** Chat zapisuje adres swojego serwera podglądu (null = wyłączony); plugin `process` czyta go przy każdym poleceniu. */
export function writePreview(dataDir: string, base: string | null): void {
  try {
    if (!base) return void rmSync(previewFile(dataDir), { force: true });
    mkdirSync(sandboxHome(dataDir), { recursive: true });
    writeFileSync(previewFile(dataDir), JSON.stringify({ base, pid: process.pid }));
  } catch {
    /* podgląd jest dodatkiem — bez pliku sim po prostu nie dostanie adresu */
  }
}

/** Adres podglądu miejsca pracy rozmowy (`http://127.0.0.1:<port>/<rozmowa>/`) albo null, gdy chat go nie wystawia. */
export function previewUrl(dataDir: string, sid: string): string | null {
  try {
    const p = JSON.parse(readFileSync(previewFile(dataDir), "utf8")) as { base?: string; pid?: number };
    if (!p.base || !p.pid) return null;
    process.kill(p.pid, 0); // plik po chacie, który padł → rzuca
    return `${p.base.replace(/\/+$/, "")}/${sessionKey(sid)}/`;
  } catch {
    return null;
  }
}
