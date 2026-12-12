// KLIENT sandboxd — dla chat servera, agenta i CLI. Rozmawia z daemonem po gnieździe unixowym; jak daemon nie odpowiada,
// stawia go w tle jako osobny, odłączony proces (przeżywa zamknięcie tego, kto go postawił).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { request } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { daemonLog, sandboxHome, socketPath } from "./paths.js";
import type { Run } from "./runs.js";

export type { Run, RunMeta, RunStatus } from "./runs.js";
export { containerName, socketPath, workspaceDir } from "./paths.js";
export { previewUrl, readPlace, validateRoot, viewPlace, writePlace, writePreview, type Place, type PlaceView } from "./place.js";

export interface SandboxHealth {
  ok: boolean;
  version: number;
  pid: number;
  dataDir: string;
  image: string;
  idleMin: number;
  docker: { ok: boolean; version?: string; error?: string };
  imageReady: boolean;
  sessions: { session: string; container: string; id: string; state: string }[];
}
export interface RunRequest {
  /** polecenie powłoki (bash): &&, potoki i przekierowania dozwolone */
  cmd: string;
  /** folder względem folderu rozmowy; domyślnie korzeń */
  cwd?: string;
  /** limit czasu polecenia w sekundach (1–3600, domyślnie 60); egzekwowany w kontenerze */
  timeoutS?: number;
  /** ile czekać na wynik (domyślnie do końca); 0 = od razu oddaj „running” — proces w tle */
  waitS?: number;
}
export class SandboxClientError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** Polecenie startu daemona: dist, jeśli chodzimy ze zbudowanego kodu; inaczej tsx na źródłach. */
export function daemonCommand(): { cmd: string; args: string[] } {
  if (import.meta.url.endsWith(".ts")) return { cmd: process.execPath, args: [fileURLToPath(import.meta.resolve("tsx/cli")), "--conditions=development", resolve(HERE, "index.ts")] };
  return { cmd: process.execPath, args: ["--no-warnings=ExperimentalWarning", resolve(HERE, "index.js")] };
}

export function sandboxClient(dataDir: string) {
  const sock = socketPath(dataDir);

  function call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string; json: T }> {
    return new Promise((resolvePromise, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ socketPath: sock, path, method, timeout: timeoutMs, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () => {
          const isJson = String(res.headers["content-type"] ?? "").includes("json");
          const json = isJson ? JSON.parse(text || "null") : null;
          if ((res.statusCode ?? 500) >= 400) return reject(new SandboxClientError(json?.error?.code ?? "error", json?.error?.message ?? text, res.statusCode));
          resolvePromise({ status: res.statusCode ?? 200, headers: res.headers, text, json: json as T });
        });
      });
      req.on("timeout", () => req.destroy(new SandboxClientError("timeout", `sandboxd nie odpowiedział w ${Math.round(timeoutMs / 1000)} s`)));
      req.on("error", (e) => reject(e instanceof SandboxClientError ? e : new SandboxClientError("daemon_down", `sandboxd nie odpowiada (${(e as Error).message})`)));
      req.end(payload);
    });
  }
  const sess = (sid: string) => `/sessions/${encodeURIComponent(sid)}`;

  const api = {
    sock,
    /** Stan daemona; null = nie działa. */
    health: () => call<SandboxHealth>("GET", "/health", undefined, 8000).then((r) => r.json, () => null),
    /** Daemon działa (wstaje w tle, jeśli trzeba). Zwraca jego stan. */
    async ensureDaemon(): Promise<SandboxHealth> {
      const up = await api.health();
      if (up) return up;
      mkdirSync(sandboxHome(dataDir), { recursive: true });
      const out = openSync(daemonLog(dataDir), "a");
      const { cmd, args } = daemonCommand();
      spawn(cmd, args, { detached: true, stdio: ["ignore", out, out], env: { ...process.env, QWE_DATA_DIR: dataDir } }).unref();
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 150));
        const h = existsSync(sock) ? await api.health() : null;
        if (h) return h;
      }
      throw new SandboxClientError("daemon_down", `sandboxd nie wstał w 15 s — log: ${daemonLog(dataDir)}`);
    },
    /** Zatrzymuje daemona. Kontenery i przebiegi lecą dalej. */
    shutdown: () => call("POST", "/shutdown").then(() => true, () => false),
    /** Kontener rozmowy istnieje i działa (run() robi to sam). */
    ensure: (sid: string) => call<{ session: string; container: string; id: string; created: boolean }>("POST", `${sess(sid)}/ensure`, {}, 90_000).then((r) => r.json),
    /** Uruchamia polecenie w kontenerze rozmowy. Czeka na wynik do waitS; dłuższe oddaje jako „running”. */
    run: (sid: string, r: RunRequest) => call<Run>("POST", `${sess(sid)}/runs`, r, ((r.waitS ?? (r.timeoutS ?? 60) + 10) + 100) * 1000).then((x) => x.json),
    /** Stan przebiegu z wycinkiem wyjścia; waitS > 0 = poczekaj na koniec. */
    get: (sid: string, id: string, waitS = 0) => call<Run>("GET", `${sess(sid)}/runs/${id}?waitS=${waitS}`, undefined, (waitS + 30) * 1000).then((x) => x.json),
    /** Ostatnie przebiegi rozmowy (bez wyjścia). */
    list: (sid: string) => call<Run[]>("GET", `${sess(sid)}/runs`).then((x) => x.json),
    /** Kawałek logu od bajtu `from`; `next` podaj w kolejnym wołaniu (podgląd na żywo). */
    log: (sid: string, id: string, from = 0) =>
      call<null>("GET", `${sess(sid)}/runs/${id}/log?from=${from}`).then((x) => ({ text: x.text, next: Number(x.headers["x-next-offset"] ?? from), size: Number(x.headers["x-log-size"] ?? 0), status: String(x.headers["x-run-status"] ?? "") })),
    /** Przerywa przebieg (cała grupa procesów). */
    stop: (sid: string, id: string) => call<Run>("POST", `${sess(sid)}/runs/${id}/stop`, {}, 40_000).then((x) => x.json),
    /** Usuwa kontener rozmowy. Pliki i wyniki przebiegów zostają. */
    remove: (sid: string) => call<{ removed: boolean }>("DELETE", sess(sid)).then((x) => x.json.removed),
  };
  return api;
}
export type SandboxClient = ReturnType<typeof sandboxClient>;
