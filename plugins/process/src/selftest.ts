// pnpm --filter @qwe/plugin-process test — bez modelu. Część 1 (zawsze): parser, wycinanie wyjścia, polecenia kasujące,
// raport dla sima, zgoda i odmowa (zgoda zależna od miejsca pracy). Część 2 (tylko gdy działa Docker i jest obraz
// qwe/sandbox): prawdziwa piaskownica — polecenia, wyjście na żywo, procesy w tle, własny folder usera, anulowanie.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserDenied, parseNativeBlock, type AgentEvent, type ToolCallContext } from "@qwe/core";
import { sandboxClient, viewPlace, workspaceDir, writePlace, type Run } from "@qwe/sandbox";
import { clipOutput, looksDestructive, processTools, reportText } from "./index.js";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  console.log(`  ✓ ${name}`);
  n++;
};

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "qwe-proc-")));
const dataDir = join(tmp, "data");
const sock = join(tmp, "s.sock");
process.env.QWE_SANDBOX_SOCK = sock;
const client = sandboxClient(dataDir);
type Wait = { reason: string; message: string; meta?: Record<string, unknown> };
/** Kontekst wywołania: `answer` = co user klika przy prośbie o zgodę. */
const ctx = (o: { answer?: "allow" | "deny" | "cancel"; session?: string; signal?: AbortSignal; waits?: Wait[]; events?: [string, Record<string, unknown>][] } = {}): ToolCallContext => ({
  taskId: "t",
  sessionId: o.session ?? "s1",
  signal: o.signal ?? new AbortController().signal,
  priorResults: {},
  emit: (type, data = {}) => (o.events?.push([type, data]), { type, data, seq: 0, at: "" } as AgentEvent),
  waitForUser: async (reason, message, meta) => {
    o.waits?.push({ reason, message, meta });
    if (o.answer === "deny") throw new UserDenied();
    if (o.answer === "cancel") throw new Error("anulowano");
  },
  checkpoint: async () => {},
  screenshots: { put: () => "x" },
});
const tools = (confirm: "auto" | "always" | "never" = "auto", maxLifeS = 60) => processTools({ client, dataDir, confirm, outputChars: 2000, maxLifeS });
const data = (r: { data?: unknown }) => r.data as { status: string; exitCode: number | null; processId: string; changed: string[]; place: string };
const types = (events: [string, Record<string, unknown>][]) => events.map((e) => e[0]).filter((t) => t !== "process.output");

console.log("process");

await test("parser: składnia powłoki w treści tagu dochodzi bez zmian", () => {
  const b = parseNativeBlock(`<process.exec cwd="./x" wait="5">ls -la | grep "a" && echo ok > out.txt 2>&1; cat < in.txt</process.exec>`);
  assert.equal(b?.kind, "direct");
  if (b?.kind !== "direct") return;
  assert.equal(b.calls[0].args._, `ls -la | grep "a" && echo ok > out.txt 2>&1; cat < in.txt`);
  assert.equal(b.calls[0].args.wait, "5");
});

await test("wycinanie wyjścia i polecenia kasujące", () => {
  assert.equal(clipOutput("krótki\n", 100), "krótki");
  const long = clipOutput(Array.from({ length: 500 }, (_, i) => `linia ${i}`).join("\n"), 400);
  assert.ok(long.startsWith("linia 0\n") && long.endsWith("linia 499") && /wycięto \d+ znaków/.test(long));
  for (const c of ["rm -rf dist", "cd x && rm plik.txt", "git clean -fdx", "git reset --hard HEAD~1", "find . -name '*.log' -delete", "git push --force origin main"]) assert.ok(looksDestructive(c), c);
  for (const c of ["npm test", "ls -la", "git status", "node build.mjs", "echo rm", "git push origin main"]) assert.ok(!looksDestructive(c), c);
});

await test("raport dla sima: status, kod, miejsce, wyjście, zmienione pliki, podpowiedź dla procesu w tle", () => {
  const run = (over: Partial<Run>): Run => ({ id: "rabc12345678", session: "s1", cmd: "npm test", cwd: "", timeoutS: 60, startedAt: "", container: "c", status: "completed", exitCode: 0, durationMs: 1234, outputBytes: 3, log: "", output: "ok\n", changed: ["a.js"], ...over });
  const place = viewPlace(dataDir, "s1");
  const done = reportText(run({}), place, 2000);
  assert.doesNotMatch(done, /PODGLĄD/, "bez serwera podglądu nie ma linii PODGLĄD");
  assert.match(reportText(run({ cwd: "app" }), place, 2000, undefined, "http://127.0.0.1:3180/ses_x/"), /PODGLĄD: http:\/\/127\.0\.0\.1:3180\/ses_x\/app\/ /);
  assert.doesNotMatch(reportText(run({ status: "failed", exitCode: 1 }), place, 2000, undefined, "http://127.0.0.1:3180/ses_x/"), /PODGLĄD/);
  assert.match(done, /^STATUS: completed · EXIT: 0 · CZAS: 1\.2 s · ID: rabc12345678\nMIEJSCE: folder rozmowy \(w poleceniach: \/workspace\)\nWYJŚCIE \(stdout \+ stderr\):\nok\nZMIENIONE PLIKI: a\.js$/);
  const bg = reportText(run({ status: "running", exitCode: null, durationMs: null, cwd: "app", changed: undefined, output: "" }), place, 2000);
  assert.match(bg, /MIEJSCE: folder rozmowy \/ app \(w poleceniach: \/workspace\/app\)/);
  assert.match(bg, /WYJŚCIE: \(puste\)/);
  assert.match(bg, /process\.observe id="rabc12345678"/);
  assert.match(reportText(run({ status: "lost", exitCode: null }), place, 2000), /przepadł/);
});

const project = join(tmp, "projekt");
mkdirSync(project);

await test("miejsce pracy: folder rozmowy bez pytania, własny folder pyta; user może to przestawić", () => {
  assert.deepEqual([viewPlace(dataDir, "s1").mode, viewPlace(dataDir, "s1").confirm], ["session", false]);
  const v = writePlace(dataDir, "s2", { root: project });
  assert.deepEqual([v.mode, v.confirm, v.name, v.dir], ["folder", true, "projekt", project]);
  assert.equal(writePlace(dataDir, "s2", { ask: false }).confirm, false);
  assert.equal(writePlace(dataDir, "s2", { root: null }).confirm, false, "powrót do folderu rozmowy");
  assert.equal(writePlace(dataDir, "s2", { root: project }).confirm, true, "nowe miejsce = pytanie wraca do domyślnego");
  assert.equal(writePlace(dataDir, "s1", { ask: true }).confirm, true);
  writePlace(dataDir, "s1", { ask: null });
  for (const bad of ["wzgledna", "/", process.env.HOME!, join(process.env.HOME!, ".ssh"), "/etc", dataDir, join(tmp, "nie-ma")]) assert.throws(() => writePlace(dataDir, "s3", { root: bad }), Error, bad);
});

await test("zgoda we własnym folderze: całe polecenie, miejsce, ostrzeżenie przy kasowaniu; odmowa → denied bez uruchamiania", async () => {
  const waits: Wait[] = [];
  const events: [string, Record<string, unknown>][] = [];
  const r = await tools()["process.exec"]({ _: "rm -rf dist && echo x > odmowa.txt", cwd: "" }, ctx({ session: "s2", answer: "deny", waits, events }));
  assert.equal(waits.length, 1);
  assert.equal(waits[0].reason, "CONFIRM_ACTION");
  assert.equal(waits[0].meta?.code, "rm -rf dist && echo x > odmowa.txt");
  assert.equal(waits[0].meta?.deny, true);
  assert.equal(waits[0].meta?.danger, true);
  assert.equal((waits[0].meta?.place as { mode: string }).mode, "folder");
  assert.equal(r.status, "denied");
  assert.equal(r.ok, false);
  assert.ok(!existsSync(join(project, "odmowa.txt")));
  assert.deepEqual(types(events), ["process.denied"]);
});

await test("anulowanie zadania przy prośbie o zgodę idzie dalej jako wyjątek (nie jako odmowa)", async () => {
  await assert.rejects(() => tools()["process.exec"]({ _: "echo x" }, ctx({ session: "s2", answer: "cancel" })), /anulowano/);
});

await test("puste polecenie i cwd poza miejscem pracy → błąd bez pytania usera i bez piaskownicy", async () => {
  const waits: Wait[] = [];
  const t = tools("always");
  assert.match((await t["process.exec"]({ _: "  " }, ctx({ waits }))).text, /Puste polecenie/);
  assert.match((await t["process.exec"]({ _: "ls", cwd: "~/Documents" }, ctx({ waits }))).text, /wychodzi poza miejsce pracy/);
  assert.match((await t["process.exec"]({ _: "ls", cwd: "/etc" }, ctx({ waits }))).text, /wychodzi poza miejsce pracy/);
  assert.equal(waits.length, 0);
});

// ── część 2: żywa piaskownica ─────────────────────────────────────────────────────────────────────
const { startDaemon, DEFAULT_IMAGE, docker, dockerMaybe } = await import("@qwe/sandbox/daemon");
const dockerUp = await docker(["version", "--format", "{{.Server.Version}}"], 5000).then(() => true, () => false);
const hasImage = dockerUp && !!(await dockerMaybe(["image", "inspect", "--format", "{{.Id}}", process.env.QWE_SANDBOX_IMAGE ?? DEFAULT_IMAGE]));
if (!hasImage) {
  console.log(`  – część z piaskownicą pominięta: ${dockerUp ? "brak obrazu qwe/sandbox (qwe sandbox build)" : "Docker nie działa"}`);
  await test("bez piaskownicy: czytelny wynik dla sima i event dla UI, zamiast wyjątku", async () => {
    const events: [string, Record<string, unknown>][] = [];
    const down = processTools({ client: { ...client, ensureDaemon: async () => { throw Object.assign(new Error("Docker nie działa"), { code: "docker_down" }); } } as typeof client, dataDir, confirm: "never", outputChars: 2000, maxLifeS: 60 });
    const r = await down["process.exec"]({ _: "ls" }, ctx({ events }));
    assert.equal(r.ok, false);
    assert.match(r.text, /Terminal jest niedostępny/);
    assert.deepEqual(types(events), ["process.unavailable"]);
  });
} else {
  const daemon = await startDaemon({ dataDir, sock, log: () => {} });
  try {
    await test("exec w folderze rozmowy: bez pytania, kod 0, wyjście, zmienione pliki, eventy ze strumieniem", async () => {
      const waits: Wait[] = [];
      const events: [string, Record<string, unknown>][] = [];
      const r = await tools()["process.exec"]({ _: "echo siema && pwd && printf 'a\\nb\\nc\\n' | grep -c . > ile.txt && cat ile.txt" }, ctx({ waits, events }));
      assert.equal(waits.length, 0);
      assert.equal(r.status, "completed", r.text);
      assert.equal(data(r).exitCode, 0);
      assert.match(r.text, /WYJŚCIE \(stdout \+ stderr\):\nsiema\n\/workspace\n3/);
      assert.match(r.text, /ZMIENIONE PLIKI: ile\.txt/);
      assert.equal(readFileSync(join(workspaceDir(dataDir, "s1"), "ile.txt"), "utf8").trim(), "3");
      assert.deepEqual(types(events), ["process.started", "process.exited"]);
      const out = events.filter((e) => e[0] === "process.output").map((e) => e[1].text).join("");
      assert.equal(out, "siema\n/workspace\n3\n");
      const end = events.at(-1)![1];
      assert.deepEqual([end.status, end.exitCode, end.changed], ["completed", 0, ["ile.txt"]]);
    });

    await test("exec: kod ≠ 0 → failed z kodem i stderr; brak podfolderu → błąd bez uruchamiania", async () => {
      const r = await tools()["process.exec"]({ _: "echo zle >&2; exit 3" }, ctx());
      assert.equal(r.ok, false);
      assert.equal(r.status, "failed");
      assert.equal(data(r).exitCode, 3);
      assert.match(r.text, /zle/);
      assert.match((await tools()["process.exec"]({ _: "ls", cwd: "nie-ma-takiego" }, ctx())).text, /Nie uruchomiono: nie ma folderu/);
    });

    await test("środowisko polecenia nie ma kluczy agenta ani sieci", async () => {
      process.env.QWE_TEST_API_KEY = "tajne";
      const r = await tools()["process.exec"]({ _: `echo "[$QWE_TEST_API_KEY][$ANTHROPIC_API_KEY]"; ls /sys/class/net | grep -c '^eth'` }, ctx());
      assert.match(r.text, /\[\]\[\]\n0/);
    });

    await test("własny folder: po „Zezwól” polecenie działa w folderze usera, nie w folderze rozmowy", async () => {
      writeFileSync(join(project, "README.md"), "# projekt\n");
      const waits: Wait[] = [];
      const r = await tools()["process.exec"]({ _: "cat README.md && echo x > nowy.txt" }, ctx({ session: "s2", answer: "allow", waits }));
      assert.equal(waits.length, 1);
      assert.equal(r.status, "completed", r.text);
      assert.match(r.text, /MIEJSCE: folder usera .*projekt/);
      assert.match(r.text, /# projekt/);
      assert.ok(existsSync(join(project, "nowy.txt")));
      assert.ok(!existsSync(join(workspaceDir(dataDir, "s2"), "nowy.txt")));
      assert.deepEqual(data(r).changed, ["nowy.txt"]);
      assert.equal(data(r).place, "folder");
    });

    await test("zmiana miejsca pracy przełącza /workspace od następnego polecenia", async () => {
      writePlace(dataDir, "s2", { root: null });
      const r = await tools()["process.exec"]({ _: "ls | wc -l | tr -d ' '" }, ctx({ session: "s2" }));
      assert.match(r.text, /WYJŚCIE \(stdout \+ stderr\):\n0/);
      assert.match(r.text, /MIEJSCE: folder rozmowy/);
    });

    await test("proces w tle: po wait → running z ID; observe oddaje tylko nowe wyjście; terminate kończy", async () => {
      const t = tools();
      const events: [string, Record<string, unknown>][] = [];
      const r = await t["process.exec"]({ _: "echo start; sleep 2; echo srodek; sleep 60", wait: "1" }, ctx({ events }));
      assert.equal(r.status, "running");
      assert.equal(r.ok, true);
      assert.match(r.text, /start/);
      assert.match(r.text, /process\.observe id="r[a-z0-9]+"/);
      const id = data(r).processId;
      const o = await t["process.observe"]({ id, wait: "3" }, ctx());
      assert.equal(o.status, "running");
      assert.match(o.text, /srodek/);
      assert.ok(!/WYJŚCIE[^\n]*\nstart/.test(o.text), "stare wyjście nie wraca drugi raz");
      const k = await t["process.terminate"]({ id }, ctx({ events }));
      assert.equal(k.status, "cancelled");
      assert.deepEqual(types(events), ["process.started", "process.exited"]);
      assert.equal((await t["process.observe"]({ id }, ctx())).status, "cancelled");
    });

    await test("proces z innej rozmowy jest niewidoczny", async () => {
      const t = tools();
      const r = await t["process.exec"]({ _: "sleep 30", wait: "0" }, ctx({ session: "a" }));
      const o = await t["process.observe"]({ id: data(r).processId }, ctx({ session: "b" }));
      assert.equal(o.ok, false);
      assert.match(o.text, /Nie ma procesu/);
      await t["process.terminate"]({ id: data(r).processId }, ctx({ session: "a" }));
    });

    await test("anulowanie zadania w trakcie polecenia przerywa proces", async () => {
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 1200);
      const r = await tools()["process.exec"]({ _: "sleep 30", wait: "20" }, ctx({ signal: ac.signal }));
      assert.equal(r.status, "cancelled");
    });

    await test("najdłuższy czas życia → timed_out", async () => {
      const r = await tools("never", 2)["process.exec"]({ _: "sleep 30", wait: "10" }, ctx());
      assert.equal(r.status, "timed_out");
      assert.equal(r.ok, false);
    });

    await test("długie wyjście: początek i koniec zostają, środek wycięty", async () => {
      const r = await tools()["process.exec"]({ _: "seq 1 5000" }, ctx());
      assert.match(r.text, /WYJŚCIE \(stdout \+ stderr\):\n1\n2\n/);
      assert.match(r.text, /pominięto \d+ bajtów|wycięto \d+ znaków/);
      assert.match(r.text, /4999\n5000/);
    });
  } finally {
    for (const s of ["s1", "s2", "a", "b"]) await client.remove(s).catch(() => false);
    await daemon.close();
  }
}

rmSync(tmp, { recursive: true, force: true });
console.log(`process: ${n} testów OK`);
process.exit(0);
