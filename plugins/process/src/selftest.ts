// pnpm --filter @qwe/plugin-process test — prawdziwa powłoka, bez modelu: polecenia, zgoda / odmowa, procesy w tle, limity.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserDenied, parseNativeBlock, type AgentEvent, type ToolCallContext } from "@qwe/core";
import { ProcessManager, clipOutput, processTools, scrubEnv } from "./index.js";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  console.log(`  ✓ ${name}`);
  n++;
};

const dir = realpathSync(mkdtempSync(join(tmpdir(), "qwe-process-")));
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
const tools = (confirm: "always" | "never" = "never", manager = new ProcessManager({ maxLifeMs: 60_000, env: { PATH: process.env.PATH, MY_API_KEY: "tajne", ZWYKLA: "jawna" } })) => processTools({ manager, confirm, outputChars: 2000, defaultCwd: () => dir });
const data = (r: { data?: unknown }) => r.data as { status: string; exitCode: number | null; processId: string };

console.log("process");

await test("parser: składnia powłoki w treści tagu dochodzi bez zmian", () => {
  const b = parseNativeBlock(`<process.exec cwd="./x" wait="5">ls -la | grep "a" && echo ok > out.txt 2>&1; cat < in.txt</process.exec>`);
  assert.equal(b?.kind, "direct");
  if (b?.kind !== "direct") return;
  assert.equal(b.calls[0].args._, `ls -la | grep "a" && echo ok > out.txt 2>&1; cat < in.txt`);
  assert.equal(b.calls[0].args.wait, "5");
});

await test("exec: kod 0 → completed, stdout w wyniku, katalog domyślny", async () => {
  const r = await tools()["process.exec"]({ _: "echo siema && pwd" }, ctx());
  assert.equal(r.ok, true);
  assert.equal(r.status, "completed");
  assert.equal(data(r).exitCode, 0);
  assert.match(r.text, /EXIT: 0/);
  assert.match(r.text, /siema/);
  assert.ok(r.text.includes(dir));
});

await test("exec: kod ≠ 0 → failed z kodem i stderr", async () => {
  const r = await tools()["process.exec"]({ _: "echo zle >&2; exit 3" }, ctx());
  assert.equal(r.ok, false);
  assert.equal(r.status, "failed");
  assert.equal(data(r).exitCode, 3);
  assert.match(r.text, /STDERR:\nzle/);
});

await test("exec: potok, przekierowanie i && działają jak w powłoce", async () => {
  const r = await tools()["process.exec"]({ _: `printf 'a\\nb\\nc\\n' | grep -c . > ile.txt && cat ile.txt` }, ctx());
  assert.equal(r.status, "completed");
  assert.equal(readFileSync(join(dir, "ile.txt"), "utf8").trim(), "3");
});

await test("exec: klucze i tokeny agenta nie trafiają do środowiska polecenia", async () => {
  const r = await tools()["process.exec"]({ _: `echo "[$MY_API_KEY][$ZWYKLA]"` }, ctx());
  assert.match(r.text, /\[\]\[jawna\]/);
  assert.deepEqual(Object.keys(scrubEnv({ A_TOKEN: "x", GITHUB_SECRET: "y", HOME: "/h", QWE_LLM: "{}" })), ["HOME"]);
});

await test("zgoda: user widzi całe polecenie i katalog; po „Zezwól” polecenie się wykonuje", async () => {
  const waits: Wait[] = [];
  const cmd = "echo raz && echo dwa > zgoda.txt";
  const r = await tools("always")["process.exec"]({ _: cmd }, ctx({ answer: "allow", waits }));
  assert.equal(waits.length, 1);
  assert.equal(waits[0].reason, "CONFIRM_ACTION");
  assert.equal(waits[0].meta?.code, cmd);
  assert.equal(waits[0].meta?.deny, true);
  assert.deepEqual((waits[0].meta?.details as { value: string }[])[0].value, dir);
  assert.equal(r.status, "completed");
  assert.ok(existsSync(join(dir, "zgoda.txt")));
});

await test("odmowa: status denied, nic się nie uruchamia, zadanie nie pada", async () => {
  const events: [string, Record<string, unknown>][] = [];
  const r = await tools("always")["process.exec"]({ _: "echo x > odmowa.txt" }, ctx({ answer: "deny", events }));
  assert.equal(r.ok, false);
  assert.equal(r.status, "denied");
  assert.ok(!existsSync(join(dir, "odmowa.txt")));
  assert.deepEqual(events.map((e) => e[0]), ["process.denied"]);
});

await test("anulowanie zadania przy prośbie o zgodę idzie dalej jako wyjątek (nie jako odmowa)", async () => {
  await assert.rejects(() => tools("always")["process.exec"]({ _: "echo x" }, ctx({ answer: "cancel" })), /anulowano/);
});

await test("zły katalog i puste polecenie → błąd bez pytania usera", async () => {
  const waits: Wait[] = [];
  const t = tools("always");
  assert.match((await t["process.exec"]({ _: "ls", cwd: "nie-ma-takiego" }, ctx({ waits }))).text, /nie istnieje/);
  assert.match((await t["process.exec"]({ _: "  " }, ctx({ waits }))).text, /Puste polecenie/);
  assert.equal(waits.length, 0);
});

await test("proces w tle: po wait → running z ID; observe oddaje tylko nowy output; terminate kończy", async () => {
  const t = tools();
  const events: [string, Record<string, unknown>][] = [];
  const r = await t["process.exec"]({ _: "echo start; sleep 0.4; echo srodek; sleep 30", wait: "0.2" }, ctx({ events }));
  assert.equal(r.status, "running");
  assert.equal(r.ok, true);
  assert.match(r.text, /start/);
  assert.match(r.text, /process\.observe id="proc_/);
  const id = data(r).processId;
  const o = await t["process.observe"]({ id, wait: "3" }, ctx());
  assert.equal(o.status, "running");
  assert.match(o.text, /srodek/);
  assert.ok(!o.text.includes("start"), "stary output nie wraca drugi raz");
  const k = await t["process.terminate"]({ id }, ctx({ events }));
  assert.equal(k.status, "cancelled");
  assert.deepEqual(events.map((e) => e[0]), ["process.started", "process.exited"]);
  assert.equal((await t["process.observe"]({ id }, ctx())).status, "cancelled");
});

await test("terminate zabija całą grupę (potok z dziećmi)", async () => {
  const t = tools();
  const r = await t["process.exec"]({ _: "sleep 30 | sleep 30", wait: "0.2" }, ctx());
  const t0 = Date.now();
  const k = await t["process.terminate"]({ id: data(r).processId }, ctx());
  assert.equal(k.status, "cancelled");
  assert.ok(Date.now() - t0 < 1500, "bez czekania na SIGKILL");
});

await test("proces z innej rozmowy jest niewidoczny", async () => {
  const t = tools();
  const r = await t["process.exec"]({ _: "sleep 30", wait: "0.1" }, ctx({ session: "a" }));
  const o = await t["process.observe"]({ id: data(r).processId }, ctx({ session: "b" }));
  assert.equal(o.ok, false);
  assert.match(o.text, /Nie ma procesu/);
  await t["process.terminate"]({ id: data(r).processId }, ctx({ session: "a" }));
});

await test("anulowanie zadania w trakcie polecenia zabija proces", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 150);
  const r = await tools()["process.exec"]({ _: "sleep 30", wait: "20" }, ctx({ signal: ac.signal }));
  assert.equal(r.status, "cancelled");
});

await test("najdłuższy czas życia → timed_out", async () => {
  const t = tools("never", new ProcessManager({ maxLifeMs: 200, env: { PATH: process.env.PATH } }));
  const r = await t["process.exec"]({ _: "sleep 30", wait: "5" }, ctx());
  assert.equal(r.status, "timed_out");
  assert.equal(r.ok, false);
});

await test("długi output: początek i koniec zostają, środek wycięty z liczbą znaków", async () => {
  const r = await tools()["process.exec"]({ _: "seq 1 2000" }, ctx());
  assert.match(r.text, /STDOUT:\n1\n2\n/);
  assert.match(r.text, /wycięto \d+ znaków/);
  assert.match(r.text, /1999\n2000/);
  assert.equal(clipOutput("krótki\n", 100), "krótki");
});

console.log(`process: ${n} testów OK`);
process.exit(0);
