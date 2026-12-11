// @qwe/plugin-process — terminal: process.exec / process.observe / process.terminate.
// Proste narzędzia dla sima (bez własnej pętli): sim woła polecenie, dostaje status + kod wyjścia + output i sam decyduje, co dalej.
// Każde process.exec czeka na zgodę usera (waitForUser CONFIRM_ACTION z całym poleceniem); odmowa wraca do sima jako status "denied".
import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { UserDenied, type CapabilityContext, type CapabilityDescriptor, type ToolCallContext, type ToolMap, type ToolResult } from "@qwe/core";
import { ProcessManager, type ProcessSnapshot } from "./manager.js";

export { ProcessManager, scrubEnv, type ProcessSnapshot, type ProcessStatus } from "./manager.js";

export const descriptor: Partial<CapabilityDescriptor> = { name: "process" };

const num = (v: string | undefined, d: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(max, Math.max(min, n)) : d;
};

/** Output dla modelu: początek + koniec, środek wycięty z informacją, ile. */
export function clipOutput(s: string, limit: number): string {
  const t = s.replace(/\s+$/, "");
  if (t.length <= limit) return t;
  const head = Math.floor(limit * 0.3);
  const tail = limit - head;
  return `${t.slice(0, head)}\n[… wycięto ${t.length - limit} znaków ze środka …]\n${t.slice(-tail)}`;
}

export function reportText(s: ProcessSnapshot, limit: number): string {
  const head = [`STATUS: ${s.status}`, `EXIT: ${s.exitCode ?? "—"}`, `CZAS: ${(s.durationMs / 1000).toFixed(1)} s`, `ID: ${s.processId}`].join(" · ");
  const lines = [head, `CWD: ${s.cwd}`];
  const out = clipOutput(s.stdout, limit);
  const err = clipOutput(s.stderr, Math.floor(limit / 2));
  lines.push(out ? `STDOUT:\n${out}` : "STDOUT: (pusto)");
  if (err) lines.push(`STDERR:\n${err}`);
  if (s.status === "running") lines.push(`Proces działa dalej w tle. <process.observe id="${s.processId}" wait="10"/> pokaże nowy output, <process.terminate id="${s.processId}"/> go zakończy.`);
  if (s.status === "timed_out") lines.push("Proces przekroczył najdłuższy dozwolony czas życia i został zakończony.");
  return lines.join("\n");
}

const result = (s: ProcessSnapshot, limit: number): ToolResult => ({
  ok: s.status === "completed" || s.status === "running",
  status: s.status,
  text: reportText(s, limit),
  data: { processId: s.processId, status: s.status, exitCode: s.exitCode, durationMs: s.durationMs, command: s.command, cwd: s.cwd, stdoutChars: s.stdout.length, stderrChars: s.stderr.length },
});

export interface ProcessToolsOptions {
  manager: ProcessManager;
  /** Domyślny katalog roboczy dla rozmowy (folder plików sesji). */
  defaultCwd: (call: ToolCallContext) => string;
  /** "always" = każde polecenie czeka na zgodę usera; "never" = bez pytania (kontener, testy). */
  confirm: "always" | "never";
  outputChars: number;
}

export function processTools(o: ProcessToolsOptions): ToolMap {
  const owner = (call: ToolCallContext) => call.sessionId ?? call.taskId;
  const emitEnd = (call: ToolCallContext, s: ProcessSnapshot) => {
    if (s.status !== "running") call.emit("process.exited", { name: "process", id: s.processId, status: s.status, exitCode: s.exitCode, ms: s.durationMs });
  };
  return {
    "process.exec": async (args, call) => {
      const command = (args._ ?? args.command ?? "").trim();
      if (!command) return { ok: false, text: "Puste polecenie. Wpisz je w treści tagu: <process.exec>ls -la</process.exec>." };
      const base = o.defaultCwd(call);
      const raw = (args.cwd ?? "").trim();
      const cwd = !raw ? base : raw === "~" || raw.startsWith("~/") ? join(homedir(), raw.slice(1)) : isAbsolute(raw) ? raw : resolve(base, raw);
      try {
        if (!statSync(cwd).isDirectory()) throw new Error("to nie katalog");
      } catch {
        return { ok: false, status: "failed", text: `Katalog roboczy nie istnieje: ${cwd}. Popraw cwd albo pomiń go (domyślnie: ${base}).` };
      }
      const waitS = num(args.wait ?? args.timeout, 30, 0, 600);
      if (o.confirm === "always") {
        try {
          // zgoda dotyczy dokładnie tego polecenia i katalogu — po wznowieniu wykonujemy te same wartości, których user nie mógł już podmienić
          await call.waitForUser("CONFIRM_ACTION", "Uruchomić to polecenie w terminalu?", { title: "Terminal", action: "process.exec", deny: true, code: command, details: [{ label: "Katalog", value: cwd }, { label: "Czekam na koniec", value: `do ${waitS} s` }] });
        } catch (e) {
          if (!(e instanceof UserDenied)) throw e;
          call.emit("process.denied", { name: "process", command, cwd });
          return { ok: false, status: "denied", text: "STATUS: denied\nUser odrzucił to polecenie — nic nie zostało uruchomione. Nie ponawiaj go; zapytaj, co zmienić, albo zaproponuj inny sposób.", data: { status: "denied", command, cwd } };
        }
      }
      const s = await o.manager.exec(owner(call), command, cwd, waitS * 1000, call.signal, (id) => call.emit("process.started", { name: "process", id, command, cwd }));
      emitEnd(call, s);
      return result(s, o.outputChars);
    },
    "process.observe": async (args, call) => {
      const id = (args.id ?? args.processId ?? args._ ?? "").trim();
      const s = await o.manager.observe(owner(call), id, num(args.wait, 0, 0, 600) * 1000, call.signal);
      if (!s) return unknown(o.manager, owner(call), id);
      emitEnd(call, s);
      return result(s, o.outputChars);
    },
    "process.terminate": async (args, call) => {
      const id = (args.id ?? args.processId ?? args._ ?? "").trim();
      const s = await o.manager.terminate(owner(call), id);
      if (!s) return unknown(o.manager, owner(call), id);
      emitEnd(call, s);
      return { ...result(s, o.outputChars), ok: true };
    },
  };
}

function unknown(m: ProcessManager, owner: string, id: string): ToolResult {
  const known = m.list(owner).map((p) => `${p.id} (${p.status})`);
  return { ok: false, text: `Nie ma procesu „${id}” w tej rozmowie. ${known.length ? `Procesy: ${known.join(", ")}.` : "Żaden proces nie był jeszcze uruchomiony."}` };
}

export function create(ctx: CapabilityContext): ToolMap {
  const env = ctx.env;
  const manager = new ProcessManager({ maxLifeMs: num(env.QWE_PROCESS_MAX_LIFE_S, 1800, 5, 86_400) * 1000, env });
  // agent kończy pracę → procesy w tle nie zostają osierocone
  process.once("exit", () => manager.killAll());
  return processTools({
    manager,
    confirm: env.QWE_PROCESS_CONFIRM === "never" ? "never" : "always",
    outputChars: num(env.QWE_PROCESS_OUTPUT_CHARS, 8000, 500, 100_000),
    defaultCwd: (call) => {
      // ten sam folder, co pliki rozmowy w chacie (files.*) — to, co polecenie zapisze, sim i user widzą jako pliki rozmowy
      const dir = call.sessionId ? join(ctx.dataDir, "sessions", call.sessionId.replace(/[^\w-]/g, ""), "files") : join(ctx.dataDir, "process");
      mkdirSync(dir, { recursive: true });
      return dir;
    },
  });
}
