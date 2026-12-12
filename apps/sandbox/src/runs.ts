// PRZEBIEGI — jedno polecenie = jeden przebieg, cały jego stan leży w plikach (paths.ts). Daemon nic nie trzyma w pamięci:
// status wynika z tego, co jest na dysku i czy kontener, w którym przebieg ruszył, jeszcze żyje.
//
// Folder io/ jest zapisywalny z kontenera, więc traktujemy go jak dane niezaufane: czytamy bez podążania za dowiązaniami
// (O_NOFOLLOW), nowe pliki zakładamy z O_EXCL, a opis przebiegu (<run>.json) trzymamy poza zasięgiem kontenera.
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { ioDir, metaDir, workspaceDir } from "./paths.js";

export type RunStatus = "running" | "completed" | "failed" | "timed_out" | "cancelled" | "lost";

export interface RunMeta {
  id: string;
  session: string;
  cmd: string;
  /** względem /workspace; "" = korzeń */
  cwd: string;
  /** folder hosta zamontowany jako /workspace w chwili startu (folder rozmowy albo własny folder usera) */
  root?: string;
  timeoutS: number;
  startedAt: string;
  /** id kontenera, w którym przebieg ruszył — inny albo brak = przebieg przepadł */
  container: string;
}

export interface Run extends RunMeta {
  status: RunStatus;
  exitCode: number | null;
  durationMs: number | null;
  /** rozmiar pełnego logu w bajtach */
  outputBytes: number;
  /** stdout + stderr; długi = początek + koniec (truncated: true), całość pod `log` */
  output?: string;
  truncated?: boolean;
  /** pełny log na dysku hosta */
  log: string;
  /** pliki w folderze rozmowy zmienione od startu przebiegu (ścieżki względne; bez usuniętych) */
  changed?: string[];
}

const HEAD_BYTES = 1500;
const TAIL_BYTES = 4500;
const SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", ".cache"]);

export const newRunId = () => `r${Date.now().toString(36)}${randomBytes(5).toString("hex")}`;
const okId = (id: string) => /^r[a-z0-9]{8,40}$/.test(id);

/** Otwarcie pliku z io/ do odczytu: tylko zwykły plik, bez dowiązań. Nie ma / nie wolno → null. */
function openIo(path: string): number | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (fstatSync(fd).isFile()) return fd;
    closeSync(fd);
  } catch {
    /* brak pliku albo dowiązanie */
  }
  return null;
}
function readIo(path: string, from = 0, max = 64 * 1024): { buf: Buffer; size: number; mtimeMs: number } | null {
  const fd = openIo(path);
  if (fd === null) return null;
  try {
    const st = fstatSync(fd);
    const start = Math.min(Math.max(0, from), st.size);
    const buf = Buffer.alloc(Math.min(max, st.size - start));
    const got = buf.length ? readSync(fd, buf, 0, buf.length, start) : 0;
    return { buf: buf.subarray(0, got), size: st.size, mtimeMs: st.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

export function writeRun(dataDir: string, meta: RunMeta) {
  mkdirSync(ioDir(dataDir, meta.session), { recursive: true });
  writeFileSync(join(metaDir(dataDir, meta.session), `${meta.id}.json`), JSON.stringify(meta, null, 2), { flag: "wx" });
  writeFileSync(join(ioDir(dataDir, meta.session), `${meta.id}.cmd`), meta.cmd.endsWith("\n") ? meta.cmd : meta.cmd + "\n", { flag: "wx" });
}
export function dropRun(dataDir: string, sid: string, id: string) {
  if (!okId(id)) return;
  rmSync(join(metaDir(dataDir, sid), `${id}.json`), { force: true });
  rmSync(join(metaDir(dataDir, sid), `${id}.stop`), { force: true });
  for (const ext of ["cmd", "log", "mark", "pid", "exit", "exit.tmp"]) rmSync(join(ioDir(dataDir, sid), `${id}.${ext}`), { force: true });
}
export function readMeta(dataDir: string, sid: string, id: string): RunMeta | null {
  if (!okId(id)) return null;
  try {
    return JSON.parse(readFileSync(join(metaDir(dataDir, sid), `${id}.json`), "utf8")) as RunMeta;
  } catch {
    return null;
  }
}
/** Id przebiegów rozmowy, od najnowszego (id zaczyna się od czasu). */
export function listRunIds(dataDir: string, sid: string): string[] {
  const dir = metaDir(dataDir, sid);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.slice(0, -5))
    .filter(okId)
    .sort()
    .reverse();
}
export const markStopped = (dataDir: string, sid: string, id: string) => writeFileSync(join(metaDir(dataDir, sid), `${id}.stop`), "");
export function readPid(dataDir: string, sid: string, id: string): number | null {
  const r = readIo(join(ioDir(dataDir, sid), `${id}.pid`), 0, 32);
  const n = r ? Number(r.buf.toString("utf8").trim()) : NaN;
  return Number.isInteger(n) && n > 1 ? n : null;
}
export const hasExit = (dataDir: string, sid: string, id: string) => existsSync(join(ioDir(dataDir, sid), `${id}.exit`));

/** Kawałek logu od bajtu `from` (do odpytywania na żywo). */
export function readLog(dataDir: string, sid: string, id: string, from = 0, max = 256 * 1024): { text: string; next: number; size: number } {
  const r = okId(id) ? readIo(join(ioDir(dataDir, sid), `${id}.log`), from, max) : null;
  if (!r) return { text: "", next: 0, size: 0 };
  const start = Math.min(Math.max(0, from), r.size);
  return { text: r.buf.toString("utf8"), next: start + r.buf.length, size: r.size };
}

function excerpt(path: string): { output: string; truncated: boolean; bytes: number } {
  const head = readIo(path, 0, HEAD_BYTES + TAIL_BYTES);
  if (!head) return { output: "", truncated: false, bytes: 0 };
  if (head.size <= HEAD_BYTES + TAIL_BYTES) return { output: head.buf.toString("utf8"), truncated: false, bytes: head.size };
  const tail = readIo(path, head.size - TAIL_BYTES, TAIL_BYTES)!;
  const cut = head.size - HEAD_BYTES - TAIL_BYTES;
  return { output: `${head.buf.subarray(0, HEAD_BYTES).toString("utf8")}\n… (pominięto ${cut} bajtów — całość w logu) …\n${tail.buf.toString("utf8")}`, truncated: true, bytes: head.size };
}

/** Pliki w folderze rozmowy z mtime ≥ `sinceMs`. Nie wchodzi w dowiązania ani w node_modules / .git; limit wpisów. */
export function changedSince(root: string, sinceMs: number, max = 200): string[] {
  const out: string[] = [];
  let seen = 0;
  const walk = (rel: string) => {
    let names: string[];
    try {
      names = readdirSync(join(root, rel));
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (out.length >= max || ++seen > 20_000) return;
      const r = rel ? `${rel}/${n}` : n;
      let st;
      try {
        st = lstatSync(join(root, r));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(n)) walk(r);
      } else if (st.isFile() && st.mtimeMs >= sinceMs) out.push(r);
    }
  };
  walk("");
  return out;
}

/**
 * Stan przebiegu z dysku. `liveContainer` = id działającego teraz kontenera rozmowy (null = nie ma / nie działa).
 * Czasy liczymy z mtime plików pisanych w kontenerze (mark → exit): jeden zegar, niezależny od zegara hosta.
 */
export function viewRun(dataDir: string, meta: RunMeta, liveContainer: string | null, opts: { output?: boolean } = {}): Run {
  const io = ioDir(dataDir, meta.session);
  const logPath = join(io, `${meta.id}.log`);
  const exit = readIo(join(io, `${meta.id}.exit`), 0, 32);
  const mark = readIo(join(io, `${meta.id}.mark`), 0, 0);
  const stopped = existsSync(join(metaDir(dataDir, meta.session), `${meta.id}.stop`));
  const code = exit ? Number(exit.buf.toString("utf8").trim()) : NaN;
  const exitCode = Number.isInteger(code) ? code : null;
  let status: RunStatus;
  if (exit) status = exitCode === 0 ? "completed" : stopped ? "cancelled" : exitCode === 124 || exitCode === 137 ? "timed_out" : "failed";
  else status = liveContainer && sameContainer(liveContainer, meta.container) ? "running" : "lost";
  const run: Run = {
    ...meta,
    status,
    exitCode,
    durationMs: exit && mark ? Math.max(0, Math.round(exit.mtimeMs - mark.mtimeMs)) : null,
    outputBytes: readIo(logPath, 0, 0)?.size ?? 0,
    log: logPath,
  };
  if (opts.output) {
    const ex = excerpt(logPath);
    run.output = ex.output;
    run.truncated = ex.truncated;
    if (mark && status !== "running") run.changed = changedSince(meta.root ?? workspaceDir(dataDir, meta.session), mark.mtimeMs);
  }
  return run;
}
export const sameContainer = (a: string, b: string) => !!a && !!b && (a.startsWith(b) || b.startsWith(a));
