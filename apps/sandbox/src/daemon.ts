// SANDBOXD — daemon piaskownicy. Osobny proces: przeżywa restart chatu i agenta; sam może paść i wstać bez strat, bo
// nie trzyma stanu w pamięci. Prawda leży w Dockerze (kontenery z etykietami) i na dysku (przebiegi, paths.ts / runs.ts).
//
//   jedna rozmowa = jeden kontener `qwe-sbx-<dane>-<rozmowa>`, stawiany leniwie przy pierwszym poleceniu
//   /workspace = folder plików rozmowy (ten sam, który widzi panel plików i files.*), /runs = logi przebiegów
//   bez sieci, bez roota, rootfs tylko do odczytu, limity pamięci / CPU / procesów
//   polecenie = `docker exec -d … qwe-run <id> <limit>`: leci w kontenerze niezależnie od daemona, wynik w plikach
//
// API: HTTP po gnieździe unixowym (0600) — tylko procesy tego usera, przeglądarka tam nie sięgnie. Kontrakt: client.ts.
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SandboxError, docker, dockerMaybe } from "./docker.js";
import { cleanCwd, containerName, dataKey, ioDir, metaDir, sandboxHome, sessionDir, sessionKey, socketPath, workspaceDir } from "./paths.js";
import { viewPlace } from "./place.js";
import { dropRun, hasExit, listRunIds, markStopped, newRunId, readLog, readMeta, readPid, sameContainer, viewRun, writeRun, type Run, type RunMeta } from "./runs.js";

export { SandboxError, docker, dockerMaybe } from "./docker.js";
export const VERSION = 1;
export const DEFAULT_IMAGE = "qwe/sandbox:1";

export interface DaemonOptions {
  dataDir: string;
  sock?: string;
  image?: string;
  /** po ilu minutach bez przebiegów kontener jest usuwany (pliki zostają) */
  idleMin?: number;
  memory?: string;
  cpus?: string;
  log?: (line: string) => void;
}
export interface SessionInfo {
  session: string;
  container: string;
  id: string;
  state: string;
}

const MAX_TIMEOUT_S = 3600;
const KEEP_RUNS = 200;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (v: unknown, def: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

export async function startDaemon(o: DaemonOptions): Promise<{ sock: string; close(): Promise<void> }> {
  const dataDir = o.dataDir;
  const sock = o.sock ?? socketPath(dataDir);
  const image = o.image ?? process.env.QWE_SANDBOX_IMAGE ?? DEFAULT_IMAGE;
  const idleMs = num(o.idleMin ?? process.env.QWE_SANDBOX_IDLE_MIN, 30, 1, 24 * 60) * 60_000;
  const memory = o.memory ?? process.env.QWE_SANDBOX_MEMORY ?? "2g";
  const cpus = o.cpus ?? process.env.QWE_SANDBOX_CPUS ?? "2";
  const log = o.log ?? ((line: string) => console.log(`${new Date().toISOString()} ${line}`));
  const dk = dataKey(dataDir);
  const LABEL = `qwe.sandbox.data=${dk}`;

  // ── Docker: co jest ───────────────────────────────────────────────────────────────────────────
  async function sessions(): Promise<SessionInfo[]> {
    const out = await docker(["ps", "-a", "--no-trunc", "--filter", `label=${LABEL}`, "--format", '{{.Label "qwe.sandbox.session"}}\t{{.Names}}\t{{.ID}}\t{{.State}}']);
    return out
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split("\t"))
      .map(([session, container, id, state]) => ({ session, container, id, state }));
  }
  const imageId = () => dockerMaybe(["image", "inspect", "--format", "{{.Id}}", image]);
  /** Id działającego kontenera rozmowy (null = nie ma albo stoi). */
  async function liveId(sid: string): Promise<string | null> {
    const out = await dockerMaybe(["inspect", "--format", "{{.Id}}\t{{.State.Running}}", containerName(dataDir, sid)]);
    if (!out) return null;
    const [id, running] = out.split("\t");
    return running === "true" ? id : null;
  }
  const touchActivity = (sid: string) => {
    mkdirSync(ioDir(dataDir, sid), { recursive: true });
    const f = join(metaDir(dataDir, sid), "activity");
    if (existsSync(f)) utimesSync(f, new Date(), new Date());
    else writeFileSync(f, "");
  };
  const activeRuns = (sid: string, containerId: string) =>
    listRunIds(dataDir, sid)
      .slice(0, 50)
      .filter((id) => !hasExit(dataDir, sid, id) && sameContainer(readMeta(dataDir, sid, id)?.container ?? "", containerId));

  // ── ensure: kontener rozmowy istnieje i działa (leniwie; równoległe wołania czekają na ten sam start) ────────────────
  const ensuring = new Map<string, Promise<{ id: string; created: boolean }>>();
  function ensure(sid: string): Promise<{ id: string; created: boolean }> {
    const running = ensuring.get(sid);
    if (running) return running;
    const p = doEnsure(sid).finally(() => ensuring.delete(sid));
    ensuring.set(sid, p);
    return p;
  }
  async function doEnsure(sid: string): Promise<{ id: string; created: boolean }> {
    const name = containerName(dataDir, sid);
    const want = await imageId();
    if (!want) throw new SandboxError("image_missing", `nie ma obrazu ${image} — zbuduj go: qwe sandbox build`);
    // miejsce pracy wybiera user (place.ts); klient API nie podaje ścieżek
    const root = viewPlace(dataDir, sid).dir;
    const cur = await dockerMaybe(["inspect", "--format", '{{.Id}}\t{{.State.Running}}\t{{index .Config.Labels "qwe.sandbox.image"}}\t{{index .Config.Labels "qwe.sandbox.root"}}', name]);
    if (cur) {
      const [id, isRunning, img, curRoot] = cur.split("\t");
      // działa na aktualnym obrazie → zostaje; na starym też, dopóki coś w nim leci (wymiana przy najbliższej okazji).
      // Inne miejsce pracy → zawsze od nowa: user przełączył folder, stare procesy nie mają już po co żyć.
      if (isRunning === "true" && curRoot === root && (img === want || activeRuns(sid, id).length)) return touchActivity(sid), { id, created: false };
      await docker(["rm", "-f", name]);
      log(`[sandbox] ${name}: ${isRunning !== "true" ? "stał" : curRoot !== root ? "inne miejsce pracy" : "nowy obraz"} → od nowa`);
    }
    mkdirSync(workspaceDir(dataDir, sid), { recursive: true });
    mkdirSync(ioDir(dataDir, sid), { recursive: true });
    const id = await docker(
      [
        "run", "-d", "--name", name, "--init",
        "--label", "qwe.sandbox=1", "--label", LABEL, "--label", `qwe.sandbox.session=${sid}`, "--label", `qwe.sandbox.image=${want}`, "--label", `qwe.sandbox.root=${root}`,
        "--user", "1000:1000",
        "--read-only",
        "--tmpfs", "/tmp:rw,exec,nosuid,nodev,size=256m",
        "--tmpfs", "/home/sandbox:rw,exec,nosuid,nodev,size=512m,uid=1000,gid=1000",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
        "--memory", memory, "--cpus", cpus, "--pids-limit", "256",
        "--network", "none",
        "--mount", `type=bind,source=${root},target=/workspace`,
        "--mount", `type=bind,source=${ioDir(dataDir, sid)},target=/runs`,
        "--workdir", "/workspace",
        image, "sleep", "infinity",
      ],
      60_000,
    );
    touchActivity(sid);
    log(`[sandbox] ${name}: wstał (${id.slice(0, 12)}) na ${root}`);
    return { id, created: true };
  }

  // ── przebiegi ─────────────────────────────────────────────────────────────────────────────────
  async function startRun(sid: string, body: Record<string, unknown>): Promise<Run> {
    const cmd = typeof body.cmd === "string" ? body.cmd : "";
    if (!cmd.trim()) throw new SandboxError("bad_request", "puste polecenie (pole cmd)");
    if (cmd.length > 100_000) throw new SandboxError("bad_request", "polecenie za długie (maks. 100 000 znaków) — zapisz skrypt do pliku i uruchom plik");
    const cwd = cleanCwd(body.cwd);
    const root = viewPlace(dataDir, sid).dir;
    const cwdHost = join(root, cwd);
    const timeoutS = Math.round(num(body.timeoutS, 60, 1, MAX_TIMEOUT_S));
    const c = await ensure(sid);
    if (cwd && !(existsSync(cwdHost) && statSync(cwdHost).isDirectory())) throw new SandboxError("bad_request", `nie ma folderu „${cwd}” w miejscu pracy`);
    const meta: RunMeta = { id: newRunId(), session: sid, cmd, cwd, root, timeoutS, startedAt: new Date().toISOString(), container: c.id };
    writeRun(dataDir, meta);
    try {
      await docker(["exec", "-d", "--workdir", cwd ? `/workspace/${cwd}` : "/workspace", containerName(dataDir, sid), "qwe-run", meta.id, String(timeoutS)]);
      // `exec -d` nie zgłasza błędu startu — przebieg ruszył dopiero, gdy opakowanie zapisało pid
      for (let i = 0; i < 100 && readPid(dataDir, sid, meta.id) === null && !hasExit(dataDir, sid, meta.id); i++) await sleep(50);
      if (readPid(dataDir, sid, meta.id) === null && !hasExit(dataDir, sid, meta.id)) throw new SandboxError("start_failed", "polecenie nie wystartowało w kontenerze (5 s)");
    } catch (e) {
      dropRun(dataDir, sid, meta.id);
      throw e;
    }
    touchActivity(sid);
    return waitRun(sid, meta.id, num(body.waitS, timeoutS + 10, 0, MAX_TIMEOUT_S + 10));
  }
  /** Czeka do `waitS` na koniec przebiegu; nie doczekał się → oddaje stan „running” (proces leci dalej). */
  async function waitRun(sid: string, id: string, waitS: number): Promise<Run> {
    const meta = readMeta(dataDir, sid, id);
    if (!meta) throw new SandboxError("not_found", `nie ma przebiegu ${id}`);
    const until = Date.now() + waitS * 1000;
    let live = await liveId(sid);
    for (let i = 0; !hasExit(dataDir, sid, id) && Date.now() < until && live; i++) {
      await sleep(100);
      if (i % 20 === 19) live = await liveId(sid);
    }
    return viewRun(dataDir, meta, live, { output: true });
  }
  async function stopRun(sid: string, id: string): Promise<Run> {
    const meta = readMeta(dataDir, sid, id);
    if (!meta) throw new SandboxError("not_found", `nie ma przebiegu ${id}`);
    const live = await liveId(sid);
    const pid = readPid(dataDir, sid, id);
    if (!hasExit(dataDir, sid, id) && live && sameContainer(live, meta.container) && pid) {
      markStopped(dataDir, sid, id);
      // TERM do `timeout` → przekazuje go całej grupie polecenia, po 5 s dobija KILL-em
      await docker(["exec", containerName(dataDir, sid), "kill", "-TERM", String(pid)]).catch(() => "");
      return waitRun(sid, id, 8);
    }
    return viewRun(dataDir, meta, live, { output: true });
  }
  async function removeSession(sid: string): Promise<boolean> {
    // `rm -f` nie zgłasza braku kontenera — sprawdzamy sami
    const name = containerName(dataDir, sid);
    if ((await dockerMaybe(["inspect", "--format", "{{.Id}}", name])) === null) return false;
    await docker(["rm", "-f", name]);
    return true;
  }

  // ── porządki: przy starcie i co minutę. Kontener bez ruchu znika; pliki i wyniki przebiegów zostają. ────────────────
  async function reap() {
    let list: SessionInfo[];
    try {
      list = await sessions();
    } catch {
      return; // Docker nie działa — nie ma czego sprzątać
    }
    for (const s of list) {
      const sid = sessionKey(s.session);
      let why = "";
      if (!sid || !existsSync(sessionDir(dataDir, sid))) why = "rozmowa usunięta";
      else if (s.state !== "running") why = `stan ${s.state}`;
      else if (!activeRuns(sid, s.id).length) {
        const f = join(metaDir(dataDir, sid), "activity");
        const io = ioDir(dataDir, sid);
        const last = Math.max(existsSync(f) ? statSync(f).mtimeMs : 0, ...(existsSync(io) ? readdirSync(io) : []).map((n) => statSync(join(io, n), { throwIfNoEntry: false })?.mtimeMs ?? 0));
        if (Date.now() - last > idleMs) why = `bez ruchu ${Math.round((Date.now() - last) / 60_000)} min`;
      }
      if (why) {
        await docker(["rm", "-f", s.container]).catch(() => "");
        log(`[sandbox] ${s.container}: usunięty (${why})`);
      }
      if (sid) for (const old of listRunIds(dataDir, sid).slice(KEEP_RUNS)) dropRun(dataDir, sid, old);
    }
  }

  async function health() {
    const base = { ok: true, version: VERSION, pid: process.pid, dataDir, image, idleMin: idleMs / 60_000 };
    try {
      const [ver, img, list] = await Promise.all([docker(["version", "--format", "{{.Server.Version}}"], 5000), imageId(), sessions()]);
      return { ...base, docker: { ok: true, version: ver }, imageReady: !!img, sessions: list };
    } catch (e) {
      return { ...base, docker: { ok: false, error: (e as Error).message }, imageReady: false, sessions: [] };
    }
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────────────────────────
  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    res.writeHead(status, { "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", ...headers });
    res.end(text);
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      let raw = "";
      req.on("data", (d) => ((raw += d), raw.length > 1_000_000 && req.destroy()));
      req.on("end", () => {
        try {
          resolve(raw ? JSON.parse(raw) : {});
        } catch {
          reject(new SandboxError("bad_request", "treść żądania to nie JSON"));
        }
      });
      req.on("error", reject);
    });

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://sandboxd");
    const m = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (m === "GET" && url.pathname === "/health") return send(res, 200, await health());
    if (m === "POST" && url.pathname === "/shutdown") {
      send(res, 200, { ok: true });
      return void setTimeout(() => void close().then(() => process.exit(0)), 50);
    }
    if (parts[0] !== "sessions" || !parts[1]) throw new SandboxError("not_found", `nie ma ${m} ${url.pathname}`);
    const sid = sessionKey(parts[1]);
    if (!sid || sid !== parts[1]) throw new SandboxError("bad_request", "złe id rozmowy");
    const [, , a, rid, b] = parts;
    if (m === "DELETE" && !a) return send(res, 200, { removed: await removeSession(sid) });
    if (m === "POST" && a === "ensure" && !rid) return send(res, 200, { session: sid, container: containerName(dataDir, sid), ...(await ensure(sid)) });
    if (a !== "runs") throw new SandboxError("not_found", `nie ma ${m} ${url.pathname}`);
    if (m === "POST" && !rid) return send(res, 200, await startRun(sid, await readBody(req)));
    if (m === "GET" && !rid) {
      const live = await liveId(sid).catch(() => null);
      const metas = listRunIds(dataDir, sid).slice(0, 50).map((id) => readMeta(dataDir, sid, id)).filter((x): x is RunMeta => !!x);
      return send(res, 200, metas.map((meta) => viewRun(dataDir, meta, live)));
    }
    if (m === "GET" && rid && !b) return send(res, 200, await waitRun(sid, rid, num(url.searchParams.get("waitS"), 0, 0, MAX_TIMEOUT_S)));
    if (m === "GET" && rid && b === "log") {
      const meta = readMeta(dataDir, sid, rid);
      if (!meta) throw new SandboxError("not_found", `nie ma przebiegu ${rid}`);
      const chunk = readLog(dataDir, sid, rid, num(url.searchParams.get("from"), 0, 0, Number.MAX_SAFE_INTEGER));
      const status = hasExit(dataDir, sid, rid) ? viewRun(dataDir, meta, null).status : viewRun(dataDir, meta, await liveId(sid).catch(() => null)).status;
      return send(res, 200, chunk.text, { "x-next-offset": String(chunk.next), "x-log-size": String(chunk.size), "x-run-status": status });
    }
    if (m === "POST" && rid && b === "stop") return send(res, 200, await stopRun(sid, rid));
    throw new SandboxError("not_found", `nie ma ${m} ${url.pathname}`);
  }

  const HTTP_STATUS: Record<SandboxError["code"], number> = { docker_down: 503, image_missing: 409, bad_request: 400, not_found: 404, start_failed: 500, docker_error: 502 };
  const server: Server = createServer((req, res) => {
    route(req, res).catch((e) => {
      const code = e instanceof SandboxError ? e.code : "docker_error";
      if (!(e instanceof SandboxError)) log(`[sandbox] błąd: ${(e as Error).stack ?? e}`);
      if (!res.headersSent) send(res, e instanceof SandboxError ? HTTP_STATUS[e.code] : 500, { error: { code, message: (e as Error).message } });
    });
  });

  // ── start: jeden daemon na gniazdo ─────────────────────────────────────────────────────────────
  if (Buffer.byteLength(sock) > 100) throw new Error(`ścieżka gniazda za długa (${Buffer.byteLength(sock)} > 100 bajtów): ${sock} — ustaw krótszą w QWE_SANDBOX_SOCK`);
  mkdirSync(sandboxHome(dataDir), { recursive: true });
  if (existsSync(sock)) {
    if (await ping(sock)) throw new AlreadyRunning(sock);
    rmSync(sock, { force: true }); // gniazdo po zabitym daemonie
  }
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(sock, resolve));
  chmodSync(sock, 0o600);
  const timer = setInterval(() => void reap(), 60_000);
  timer.unref();
  void reap();
  log(`[sandbox] daemon v${VERSION} na ${sock} (dane: ${dataDir}, obraz: ${image})`);

  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(sock, { force: true });
  }
  return { sock, close };
}

export class AlreadyRunning extends Error {
  constructor(sock: string) {
    super(`daemon już działa na ${sock}`);
  }
}

/** Czy pod gniazdem odpowiada daemon. */
export function ping(sock: string, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({ socketPath: sock, path: "/health", method: "GET", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
    req.end();
  });
}
