// @qwe/plugin-process — terminal sima: process.exec / process.observe / process.terminate.
// Proste narzędzia (bez własnej pętli): sim woła polecenie, dostaje status + kod wyjścia + wyjście + zmienione pliki i sam
// decyduje, co dalej. Polecenia NIE lecą na hoście: wykonuje je piaskownica rozmowy (apps/sandbox — kontener Dockera,
// bez sieci, z folderem pracy jako /workspace). Ten plugin jest cienką warstwą nad klientem @qwe/sandbox:
//   • miejsce pracy wybiera user (folder rozmowy albo własny folder) — plugin tylko je odczytuje,
//   • zgoda: w folderze rozmowy bez pytania, we własnym folderze przed każdym poleceniem (waitForUser + „Odrzuć”),
//   • wyjście płynie do UI na żywo (process.output), a przebieg żyje w piaskownicy niezależnie od agenta.
import { UserDenied, type CapabilityContext, type CapabilityDescriptor, type ToolCallContext, type ToolMap, type ToolResult } from "@qwe/core";
import { SandboxClientError, previewUrl, sandboxClient, viewPlace, type PlaceView, type Run, type SandboxClient } from "@qwe/sandbox";

export const descriptor: Partial<CapabilityDescriptor> = { name: "process" };

const num = (v: string | undefined, d: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== "" ? Math.min(max, Math.max(min, n)) : d;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wyjście dla modelu: początek + koniec, środek wycięty z informacją, ile. */
export function clipOutput(s: string, limit: number): string {
  const t = s.replace(/\s+$/, "");
  if (t.length <= limit) return t;
  const head = Math.floor(limit * 0.3);
  const tail = limit - head;
  return `${t.slice(0, head)}\n[… wycięto ${t.length - limit} znaków ze środka …]\n${t.slice(-tail)}`;
}

/** Polecenia, które kasują albo nadpisują bez powrotu — karta zgody dostaje ostrzeżenie. Podpowiedź dla usera, nie bariera. */
const DANGER = [/\brm\s+(-\w+\s+)*\S/, /\bgit\s+clean\b/, /\bgit\s+reset\s+--hard\b/, /\bgit\s+checkout\s+(--\s+)?\./, /\bgit\s+push\s+.*(--force|-f)\b/, /\bfind\b.*-delete\b/, /\bmv\s+.*\s+\/dev\/null/, /\bdd\s+.*\bof=/, /\btruncate\b/, />\s*\/workspace\/?\s*$/];
export const looksDestructive = (cmd: string) => DANGER.some((re) => re.test(cmd));

const where = (p: PlaceView) => (p.mode === "session" ? "folder rozmowy" : `folder usera ${p.path}`);

export function reportText(r: Run, place: PlaceView, limit: number, output = r.output ?? "", preview: string | null = null): string {
  const head = [`STATUS: ${r.status}`, `EXIT: ${r.exitCode ?? "—"}`, ...(r.durationMs === null ? [] : [`CZAS: ${(r.durationMs / 1000).toFixed(1)} s`]), `ID: ${r.id}`].join(" · ");
  const lines = [head, `MIEJSCE: ${where(place)}${r.cwd ? ` / ${r.cwd}` : ""} (w poleceniach: /workspace${r.cwd ? `/${r.cwd}` : ""})`];
  const out = clipOutput(output, limit);
  lines.push(out ? `WYJŚCIE (stdout + stderr):\n${out}` : "WYJŚCIE: (puste)");
  if (r.changed?.length) lines.push(`ZMIENIONE PLIKI: ${r.changed.slice(0, 40).join(", ")}${r.changed.length > 40 ? ` … (+${r.changed.length - 40})` : ""}`);
  // serwer w kontenerze nie jest widoczny z przeglądarki — pliki miejsca pracy wystawia host
  if (preview && (r.status === "completed" || r.status === "running")) lines.push(`PODGLĄD: ${preview}${r.cwd ? `${r.cwd}/` : ""} — pliki z /workspace po HTTP, do otwarcia w przeglądarce (np. ${preview}index.html)`);
  if (r.status === "running") lines.push(`Proces działa dalej w tle. <process.observe id="${r.id}" wait="10"/> pokaże nowe wyjście, <process.terminate id="${r.id}"/> go zakończy.`);
  if (r.status === "timed_out") lines.push("Proces przekroczył najdłuższy dozwolony czas życia i został zakończony.");
  if (r.status === "lost") lines.push("Piaskownica została zrestartowana i ten proces przepadł. Pliki zostały; uruchom polecenie jeszcze raz, jeśli jest potrzebne.");
  return lines.join("\n");
}

export interface ProcessToolsOptions {
  client: SandboxClient;
  dataDir: string;
  /** "auto" = według miejsca pracy rozmowy (place.confirm); "always" / "never" wymuszają (testy, kontener). */
  confirm: "auto" | "always" | "never";
  outputChars: number;
  /** Najdłuższe życie jednego polecenia w sekundach (limit egzekwuje piaskownica). */
  maxLifeS: number;
}

/** Ile wyjścia jednego przebiegu puszczamy eventami do UI; reszta jest w logu (karta doczytuje go przez chat server). */
const STREAM_BYTES = 256 * 1024;

export function processTools(o: ProcessToolsOptions): ToolMap {
  const c = o.client;
  const sidOf = (call: ToolCallContext) => (call.sessionId ?? "agent").replace(/[^\w-]/g, "") || "agent";
  /** Dokąd sim już doczytał wyjście przebiegu (dla process.observe: tylko nowe). */
  const seen = new Map<string, number>();

  const result = (r: Run, place: PlaceView, output?: string): ToolResult => ({
    ok: r.status === "completed" || r.status === "running",
    status: r.status,
    text: reportText(r, place, o.outputChars, output, previewUrl(o.dataDir, r.session)),
    data: { processId: r.id, status: r.status, exitCode: r.exitCode, durationMs: r.durationMs, command: r.cmd, cwd: r.cwd, place: place.mode, outputBytes: r.outputBytes, changed: r.changed ?? [] },
  });
  const emitEnd = (call: ToolCallContext, r: Run) => {
    if (r.status === "running") return;
    call.emit("process.exited", { name: "process", id: r.id, status: r.status, exitCode: r.exitCode, ms: r.durationMs, output: r.output ?? "", truncated: r.truncated === true, outputBytes: r.outputBytes, changed: r.changed ?? [] });
  };
  const unavailable = (call: ToolCallContext, e: unknown, cmd?: string): ToolResult => {
    const code = e instanceof SandboxClientError ? e.code : "error";
    const message = (e as Error).message;
    call.emit("process.unavailable", { name: "process", code, message, command: cmd });
    const hint = code === "docker_down" ? " Powiedz userowi, żeby uruchomił Dockera (Docker Desktop albo OrbStack) — bez niego terminal nie działa." : code === "image_missing" ? " Powiedz userowi, żeby przygotował piaskownicę: qwe sandbox build." : "";
    return { ok: false, status: "failed", text: `STATUS: unavailable\nTerminal jest niedostępny: ${message}.${hint} Nie ponawiaj polecenia, dopóki user tego nie naprawi.`, data: { status: "unavailable", code } };
  };

  /** Czeka na koniec przebiegu najwyżej `waitS`, po drodze puszcza nowe wyjście do UI. Abort → przebieg przerwany. */
  async function follow(call: ToolCallContext, sid: string, id: string, waitS: number, from = 0): Promise<{ run: Run; text: string }> {
    const until = Date.now() + waitS * 1000;
    let offset = from;
    let text = "";
    let status = "running";
    let drained = false;
    for (;;) {
      const chunk = await c.log(sid, id, offset);
      status = chunk.status;
      if (chunk.text) {
        if (offset < STREAM_BYTES) call.emit("process.output", { name: "process", id, offset, next: chunk.next, text: chunk.text });
        text += chunk.text;
        offset = chunk.next;
        if (chunk.next < chunk.size) continue; // jest więcej — doczytaj od razu
      }
      if (status !== "running") {
        // stan liczy się po odczycie logu — ostatnie linie mogły dojść między jednym a drugim; doczytaj do końca
        if (drained) break;
        drained = true;
        continue;
      }
      if (call.signal.aborted) return { run: await c.stop(sid, id), text };
      if (Date.now() >= until) break;
      await sleep(250);
    }
    seen.set(id, offset);
    return { run: await c.get(sid, id), text };
  }

  return {
    "process.exec": async (args, call) => {
      const command = (args._ ?? args.command ?? "").trim();
      if (!command) return { ok: false, text: "Puste polecenie. Wpisz je w treści tagu: <process.exec>ls -la</process.exec>." };
      const sid = sidOf(call);
      const place = viewPlace(o.dataDir, sid);
      const cwd = (args.cwd ?? "").trim();
      if (/^(~|\/)(?!workspace(\/|$))/.test(cwd)) return { ok: false, status: "failed", text: `cwd="${cwd}" wychodzi poza miejsce pracy. Terminal widzi tylko ${where(place)} jako /workspace — podaj ścieżkę względną albo pomiń cwd. Inne miejsce pracy może wybrać tylko user.` };
      const waitS = num(args.wait ?? args.timeout, 30, 0, 600);
      const ask = o.confirm === "always" || (o.confirm === "auto" && place.confirm);
      if (ask) {
        const danger = looksDestructive(command);
        try {
          // zgoda dotyczy dokładnie tego polecenia i miejsca — po wznowieniu wykonujemy te same wartości
          await call.waitForUser("CONFIRM_ACTION", "Uruchomić to polecenie?", {
            title: "Terminal", action: "process.exec", deny: true, code: command, danger,
            place: { mode: place.mode, name: place.name, path: place.path }, cwd,
            details: [{ label: "Miejsce", value: place.mode === "session" ? "folder rozmowy" : place.path + (cwd ? `/${cwd}` : "") }],
          });
        } catch (e) {
          if (!(e instanceof UserDenied)) throw e;
          call.emit("process.denied", { name: "process", command, cwd, place: { mode: place.mode, name: place.name, path: place.path } });
          return { ok: false, status: "denied", text: "STATUS: denied\nUser odrzucił to polecenie — nic nie zostało uruchomione. Nie ponawiaj go; zapytaj, co zmienić, albo zaproponuj inny sposób.", data: { status: "denied", command, cwd } };
        }
      }
      let run: Run;
      try {
        await c.ensureDaemon();
        run = await c.run(sid, { cmd: command, cwd, timeoutS: o.maxLifeS, waitS: 0 });
      } catch (e) {
        if (e instanceof SandboxClientError && e.code === "bad_request") return { ok: false, status: "failed", text: `Nie uruchomiono: ${e.message}.` };
        return unavailable(call, e, command);
      }
      call.emit("process.started", { name: "process", id: run.id, command, cwd: run.cwd, place: { mode: place.mode, name: place.name, path: place.path } });
      try {
        const f = await follow(call, sid, run.id, waitS);
        emitEnd(call, f.run);
        return result(f.run, place);
      } catch (e) {
        return unavailable(call, e, command);
      }
    },

    "process.observe": async (args, call) => {
      const id = (args.id ?? args.processId ?? args._ ?? "").trim();
      const sid = sidOf(call);
      const place = viewPlace(o.dataDir, sid);
      try {
        const first = await c.get(sid, id);
        const from = seen.get(id) ?? 0;
        const f = first.status === "running" ? await follow(call, sid, id, num(args.wait, 0, 0, 600), from) : { run: first, text: (await c.log(sid, id, from)).text };
        if (first.status !== "running") seen.set(id, f.run.outputBytes);
        emitEnd(call, f.run);
        // observe oddaje wyjście od poprzedniego odczytu, nie od początku
        return result(f.run, place, f.text);
      } catch (e) {
        if (e instanceof SandboxClientError && e.code === "not_found") return unknown(c, sid, id);
        return unavailable(call, e);
      }
    },

    "process.terminate": async (args, call) => {
      const id = (args.id ?? args.processId ?? args._ ?? "").trim();
      const sid = sidOf(call);
      const place = viewPlace(o.dataDir, sid);
      try {
        const r = await c.stop(sid, id);
        emitEnd(call, r);
        return { ...result(r, place), ok: true };
      } catch (e) {
        if (e instanceof SandboxClientError && e.code === "not_found") return unknown(c, sid, id);
        return unavailable(call, e);
      }
    },
  };
}

async function unknown(c: SandboxClient, sid: string, id: string): Promise<ToolResult> {
  const known = await c.list(sid).then((l) => l.slice(0, 8).map((r) => `${r.id} (${r.status})`), () => []);
  return { ok: false, text: `Nie ma procesu „${id}” w tej rozmowie. ${known.length ? `Ostatnie: ${known.join(", ")}.` : "Żaden proces nie był jeszcze uruchomiony."}` };
}

export function create(ctx: CapabilityContext): ToolMap {
  const env = ctx.env;
  const confirm = env.QWE_PROCESS_CONFIRM;
  return processTools({
    client: sandboxClient(ctx.dataDir),
    dataDir: ctx.dataDir,
    confirm: confirm === "always" || confirm === "never" ? confirm : "auto",
    outputChars: num(env.QWE_PROCESS_OUTPUT_CHARS, 8000, 500, 100_000),
    maxLifeS: num(env.QWE_PROCESS_MAX_LIFE_S, 1800, 5, 3600),
  });
}
