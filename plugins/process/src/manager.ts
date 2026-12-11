// PROCESS MANAGER — uruchamianie poleceń powłoki, zbieranie outputu, cykl życia procesów.
// Bez wiedzy o zgodach i o rozmowie: to robi index.ts. Jeden menedżer na proces agenta; procesy w tle żyją między zadaniami.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

export type ProcessStatus = "running" | "completed" | "failed" | "timed_out" | "cancelled";

export interface ProcessSnapshot {
  processId: string;
  status: ProcessStatus;
  exitCode: number | null;
  /** Output od poprzedniego odczytu (exec = od startu). */
  stdout: string;
  stderr: string;
  durationMs: number;
  command: string;
  cwd: string;
}

interface Proc {
  id: string;
  owner: string;
  command: string;
  cwd: string;
  child: ChildProcess;
  status: ProcessStatus;
  exitCode: number | null;
  out: Stream;
  err: Stream;
  startedAt: number;
  endedAt?: number;
  /** Powód zabicia — rozstrzyga status po wyjściu procesu. */
  killedAs?: "cancelled" | "timed_out";
  life?: NodeJS.Timeout;
  exited: Promise<void>;
  /** Budzi czekających na output. */
  wake: Set<() => void>;
}

/** Bufor jednego strumienia: trzyma końcówkę (limit), pamięta, ile już oddano. */
class Stream {
  private buf = "";
  private total = 0;
  private seen = 0;
  constructor(private limit: number) {}
  push(s: string) {
    this.total += s.length;
    this.buf += s;
    if (this.buf.length > this.limit) this.buf = this.buf.slice(-this.limit);
  }
  /** Nowa treść od poprzedniego wywołania; `lost` = ile znaków wypadło z bufora, zanim ktoś je przeczytał. */
  take(): { text: string; lost: number } {
    const fresh = this.total - this.seen;
    const text = this.buf.slice(Math.max(0, this.buf.length - fresh));
    this.seen = this.total;
    return { text, lost: fresh - text.length };
  }
  get pending() {
    return this.total > this.seen;
  }
}

export interface ManagerOptions {
  /** Najdłuższe życie procesu; potem zabity jako timed_out. */
  maxLifeMs: number;
  /** Ile znaków outputu trzymać na strumień. */
  bufferChars?: number;
  env?: Record<string, string | undefined>;
  shell?: string;
}

const SECRET = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
/** Środowisko dla poleceń: bez kluczy i tokenów agenta (polecenie `env` nie może ich oddać modelowi). */
export function scrubEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SECRET.test(k) && k !== "QWE_LLM") out[k] = v;
  return out;
}

export class ProcessManager {
  private procs = new Map<string, Proc>();
  private n = 0;
  private shell: string;
  constructor(private o: ManagerOptions) {
    this.shell = o.shell ?? (existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh");
  }

  /** Uruchamia polecenie i czeka najwyżej `waitMs` na koniec. Po czasie proces działa dalej (status running). Abort → proces zabity. */
  async exec(owner: string, command: string, cwd: string, waitMs: number, signal?: AbortSignal, onStart?: (id: string) => void): Promise<ProcessSnapshot> {
    const id = `proc_${++this.n}`;
    const child = spawn(this.shell, ["-c", command], { cwd, env: scrubEnv(this.o.env ?? process.env), detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const limit = this.o.bufferChars ?? 200_000;
    const p: Proc = { id, owner, command, cwd, child, status: "running", exitCode: null, out: new Stream(limit), err: new Stream(limit), startedAt: Date.now(), exited: Promise.resolve(), wake: new Set() };
    const poke = () => { for (const w of [...p.wake]) w(); };
    child.stdout!.setEncoding("utf8").on("data", (s: string) => { p.out.push(s); poke(); });
    child.stderr!.setEncoding("utf8").on("data", (s: string) => { p.err.push(s); poke(); });
    p.exited = new Promise<void>((resolve) => {
      const end = (code: number | null, error?: Error) => {
        if (p.endedAt) return;
        p.endedAt = Date.now();
        clearTimeout(p.life);
        p.exitCode = code;
        if (error) p.err.push(`${error.message}\n`);
        p.status = p.killedAs ?? (code === 0 ? "completed" : "failed");
        poke();
        resolve();
      };
      child.on("error", (e) => end(null, e));
      child.on("close", (code) => end(code));
    });
    p.life = setTimeout(() => this.kill(p, "timed_out"), this.o.maxLifeMs);
    p.life.unref();
    this.procs.set(id, p);
    onStart?.(id);
    await this.wait(p, waitMs, signal, false);
    if (signal?.aborted && p.status === "running") {
      this.kill(p, "cancelled");
      await p.exited;
    }
    return this.snapshot(p);
  }

  /** Stan + nowy output. Czeka najwyżej `waitMs` na nowy output albo koniec. */
  async observe(owner: string, id: string, waitMs: number, signal?: AbortSignal): Promise<ProcessSnapshot | undefined> {
    const p = this.own(owner, id);
    if (!p) return undefined;
    if (p.status === "running" && !p.out.pending && !p.err.pending) await this.wait(p, waitMs, signal, true);
    return this.snapshot(p);
  }

  async terminate(owner: string, id: string): Promise<ProcessSnapshot | undefined> {
    const p = this.own(owner, id);
    if (!p) return undefined;
    if (p.status === "running") {
      this.kill(p, "cancelled");
      await p.exited;
    }
    return this.snapshot(p);
  }

  list(owner: string): { id: string; status: ProcessStatus; command: string }[] {
    return [...this.procs.values()].filter((p) => p.owner === owner).map((p) => ({ id: p.id, status: p.status, command: p.command }));
  }

  killAll() {
    for (const p of this.procs.values()) if (p.status === "running") this.signal(p, "SIGKILL");
  }

  private own(owner: string, id: string) {
    const p = this.procs.get(id);
    return p && p.owner === owner ? p : undefined;
  }

  private wait(p: Proc, ms: number, signal: AbortSignal | undefined, onOutput: boolean): Promise<void> {
    if (p.status !== "running" || ms <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(t);
        p.wake.delete(check);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const check = () => { if (p.status !== "running" || onOutput) done(); };
      const t = setTimeout(done, ms);
      p.wake.add(check);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private kill(p: Proc, as: "cancelled" | "timed_out") {
    if (p.status !== "running") return;
    p.killedAs = as;
    this.signal(p, "SIGTERM");
    setTimeout(() => { if (!p.endedAt) this.signal(p, "SIGKILL"); }, 2000).unref();
  }

  /** Sygnał do całej grupy (polecenie z potokiem albo && ma dzieci), a gdy grupy nie ma — do samego procesu. */
  private signal(p: Proc, sig: NodeJS.Signals) {
    const pid = p.child.pid;
    if (!pid) return;
    try {
      process.kill(-pid, sig);
    } catch {
      try { p.child.kill(sig); } catch { /* już nie żyje */ }
    }
  }

  private snapshot(p: Proc): ProcessSnapshot {
    const o = p.out.take();
    const e = p.err.take();
    const lost = (n: number) => (n ? `[… ${n} znaków wcześniejszego outputu przepadło …]\n` : "");
    return { processId: p.id, status: p.status, exitCode: p.exitCode, stdout: lost(o.lost) + o.text, stderr: lost(e.lost) + e.text, durationMs: (p.endedAt ?? Date.now()) - p.startedAt, command: p.command, cwd: p.cwd };
  }
}
