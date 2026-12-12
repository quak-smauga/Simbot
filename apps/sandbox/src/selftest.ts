// SELFTEST @qwe/sandbox — bez LLM. Część 1 (zawsze): ścieżki, nazwy, stan przebiegu z plików, odporność na dowiązania.
// Część 2 (tylko gdy działa Docker i jest obraz qwe/sandbox): prawdziwy daemon na tymczasowym katalogu danych —
// polecenia, kody wyjścia, limit czasu, zmienione pliki, izolacja (sieć, system plików, root), procesy w tle,
// restart daemona w trakcie przebiegu, wymiana kontenera.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxClient, SandboxClientError } from "./client.js";
import { DEFAULT_IMAGE, startDaemon } from "./daemon.js";
import { docker, dockerMaybe } from "./docker.js";
import { cleanCwd, containerName, ioDir, metaDir, sessionKey, workspaceDir } from "./paths.js";
import { changedSince, listRunIds, newRunId, readLog, viewRun, writeRun, type RunMeta } from "./runs.js";

let passed = 0;
const test = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "qwe-sbx-")));
const dataDir = join(tmp, "data");
const sid = "ses_test_1";

console.log("@qwe/sandbox — dysk");

await test("id rozmowy i katalog roboczy nie wychodzą poza swoje miejsce", () => {
  assert.equal(sessionKey("../../etc"), "etc");
  assert.equal(sessionKey("ses_a-1"), "ses_a-1");
  assert.equal(cleanCwd("../../x/./y/"), "x/y");
  assert.equal(cleanCwd("/workspace/app"), "app");
  assert.equal(cleanCwd("/workspace"), "");
  assert.equal(cleanCwd(undefined), "");
  assert.ok(workspaceDir(dataDir, "../x").startsWith(join(dataDir, "sessions")));
  assert.match(containerName(dataDir, sid), /^qwe-sbx-[0-9a-f]{8}-ses_test_1$/);
  assert.notEqual(containerName(dataDir, sid), containerName(join(tmp, "inne"), sid));
});

const meta = (over: Partial<RunMeta> = {}): RunMeta => ({ id: newRunId(), session: sid, cmd: "echo hej", cwd: "", timeoutS: 60, startedAt: new Date().toISOString(), container: "abc123def456", ...over });
const io = (m: RunMeta, ext: string, body = "") => writeFileSync(join(ioDir(dataDir, sid), `${m.id}.${ext}`), body);

await test("stan przebiegu wynika z plików i żywego kontenera", () => {
  mkdirSync(workspaceDir(dataDir, sid), { recursive: true });
  const m = meta();
  writeRun(dataDir, m);
  assert.equal(readFileSync(join(ioDir(dataDir, sid), `${m.id}.cmd`), "utf8"), "echo hej\n");
  assert.equal(viewRun(dataDir, m, "abc123def456aaaa").status, "running");
  assert.equal(viewRun(dataDir, m, null).status, "lost", "kontener nie działa");
  assert.equal(viewRun(dataDir, m, "ffff00000000").status, "lost", "inny kontener niż ten, w którym ruszył");
  io(m, "mark");
  io(m, "log", "hej\n");
  io(m, "exit", "0\n");
  const done = viewRun(dataDir, m, null, { output: true });
  assert.equal(done.status, "completed");
  assert.equal(done.exitCode, 0);
  assert.equal(done.output, "hej\n");
  assert.equal(done.outputBytes, 4);
  assert.ok(done.durationMs !== null && done.durationMs >= 0);

  const codes: [string, boolean, string][] = [["1", false, "failed"], ["124", false, "timed_out"], ["137", false, "timed_out"], ["143", true, "cancelled"], ["0", true, "completed"]];
  for (const [code, stopped, want] of codes) {
    const x = meta();
    writeRun(dataDir, x);
    io(x, "exit", code);
    if (stopped) writeFileSync(join(metaDir(dataDir, sid), `${x.id}.stop`), "");
    assert.equal(viewRun(dataDir, x, null).status, want, `kod ${code}${stopped ? " po stop" : ""}`);
  }
  assert.equal(listRunIds(dataDir, sid).length, 6);
  assert.throws(() => writeRun(dataDir, m), /EEXIST/, "id przebiegu nie da się nadpisać");
});

await test("długie wyjście: początek + koniec, całość w logu od dowolnego bajtu", () => {
  const m = meta();
  writeRun(dataDir, m);
  const body = Array.from({ length: 2000 }, (_, i) => `linia ${i}`).join("\n") + "\n";
  io(m, "log", body);
  io(m, "exit", "0");
  const r = viewRun(dataDir, m, null, { output: true });
  assert.equal(r.truncated, true);
  assert.ok(r.output!.startsWith("linia 0\n") && r.output!.endsWith("linia 1999\n") && r.output!.includes("pominięto"));
  assert.ok(r.output!.length < 7000);
  const a = readLog(dataDir, sid, m.id, 0, 100);
  const b = readLog(dataDir, sid, m.id, a.next, 1_000_000);
  assert.equal(a.text + b.text, body);
  assert.equal(b.next, Buffer.byteLength(body));
});

await test("pliki pisane z kontenera to dane niezaufane: dowiązania nie są czytane", () => {
  const secret = join(tmp, "sekret.txt");
  writeFileSync(secret, "TAJNE");
  const m = meta();
  writeRun(dataDir, m);
  symlinkSync(secret, join(ioDir(dataDir, sid), `${m.id}.log`));
  symlinkSync(secret, join(ioDir(dataDir, sid), `${m.id}.exit`));
  const r = viewRun(dataDir, m, "abc123def456", { output: true });
  assert.equal(r.output, "");
  assert.equal(r.status, "running", "dowiązanie jako .exit nie kończy przebiegu");
  assert.equal(readLog(dataDir, sid, m.id).text, "");
});

await test("zmienione pliki: po mtime, bez node_modules i bez wchodzenia w dowiązania", () => {
  const ws = workspaceDir(dataDir, sid);
  mkdirSync(join(ws, "src"), { recursive: true });
  mkdirSync(join(ws, "node_modules", "x"), { recursive: true });
  writeFileSync(join(ws, "stary.txt"), "");
  utimesSync(join(ws, "stary.txt"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  writeFileSync(join(ws, "src", "nowy.js"), "");
  writeFileSync(join(ws, "node_modules", "x", "index.js"), "");
  symlinkSync(tmp, join(ws, "wyjscie"));
  assert.deepEqual(changedSince(ws, Date.now() - 5000), ["src/nowy.js"]);
  rmSync(ws, { recursive: true, force: true });
});

// ── część 2: żywy Docker ──────────────────────────────────────────────────────────────────────────
const image = process.env.QWE_SANDBOX_IMAGE ?? DEFAULT_IMAGE;
const dockerUp = await docker(["version", "--format", "{{.Server.Version}}"], 5000).then(() => true, () => false);
const hasImage = dockerUp && !!(await dockerMaybe(["image", "inspect", "--format", "{{.Id}}", image]));
if (!hasImage) {
  console.log(`  – część z Dockerem pominięta: ${dockerUp ? `brak obrazu ${image} (qwe sandbox build)` : "Docker nie działa"}`);
} else {
  console.log("@qwe/sandbox — Docker");
  rmSync(join(dataDir, "sessions"), { recursive: true, force: true });
  // gniazdo w krótkiej ścieżce (limit ~104 bajtów); katalog testu w /private/var/… bywa za długi
  const sock = join(tmp, "s.sock");
  let daemon = await startDaemon({ dataDir, sock, log: () => {} });
  process.env.QWE_SANDBOX_SOCK = sock;
  const c = sandboxClient(dataDir);
  const ws = workspaceDir(dataDir, sid);
  try {
    await test("daemon odpowiada, drugi na tym samym gnieździe nie wstanie", async () => {
      const h = await c.health();
      assert.ok(h?.docker.ok && h.imageReady);
      await assert.rejects(startDaemon({ dataDir, sock, log: () => {} }), /już działa/);
    });

    await test("pierwsze polecenie samo stawia kontener; folder rozmowy to /workspace", async () => {
      mkdirSync(ws, { recursive: true });
      writeFileSync(join(ws, "dane.txt"), "z hosta\n");
      const r = await c.run(sid, { cmd: "pwd && cat dane.txt && id -u && echo 'console.log(6*7)' > a.js && node a.js" });
      assert.equal(r.status, "completed", r.output);
      assert.equal(r.output, "/workspace\nz hosta\n1000\n42\n");
      assert.deepEqual(r.changed, ["a.js"]);
      assert.equal(readFileSync(join(ws, "a.js"), "utf8"), "console.log(6*7)\n");
      assert.ok(r.durationMs !== null);
      assert.equal((await c.ensure(sid)).created, false, "kontener zostaje między poleceniami");
    });

    await test("kod wyjścia, stderr, python, katalog roboczy", async () => {
      const bad = await c.run(sid, { cmd: "echo na-stderr >&2; exit 3" });
      assert.equal(bad.status, "failed");
      assert.equal(bad.exitCode, 3);
      assert.equal(bad.output, "na-stderr\n");
      mkdirSync(join(ws, "app"));
      const py = await c.run(sid, { cmd: "python3 -c 'import os; print(os.getcwd())' | tr a-z A-Z", cwd: "app" });
      assert.equal(py.output, "/WORKSPACE/APP\n");
      await assert.rejects(c.run(sid, { cmd: "true", cwd: "nie-ma" }), (e: SandboxClientError) => e.code === "bad_request");
      await assert.rejects(c.run(sid, { cmd: "  " }), (e: SandboxClientError) => e.code === "bad_request");
    });

    await test("izolacja: bez sieci, bez roota, zapis tylko w /workspace, /tmp i domu", async () => {
      const r = await c.run(sid, {
        cmd: [
          "touch /etc/x 2>/dev/null && echo ROOTFS-RW || echo rootfs-ro",
          "touch /usr/local/bin/x 2>/dev/null && echo USR-RW || echo usr-ro",
          "touch /tmp/x ~/x && echo tmp-i-dom-ok",
          "node -e \"fetch('https://example.com').then(()=>console.log('SIEC'),()=>console.log('bez-sieci'))\"",
          "ls /sys/class/net | grep -c '^eth'",
          "grep -c CapEff:.0000000000000000 /proc/self/status",
          "ls /Users 2>/dev/null | wc -l | tr -d ' '",
        ].join("\n"),
        timeoutS: 30,
      });
      assert.equal(r.output, "rootfs-ro\nusr-ro\ntmp-i-dom-ok\nbez-sieci\n0\n1\n0\n", r.output);
    });

    await test("limit czasu ubija polecenie razem z dziećmi", async () => {
      const r = await c.run(sid, { cmd: "(sleep 300 &) ; sleep 300", timeoutS: 2 });
      assert.equal(r.status, "timed_out");
      assert.equal(r.exitCode, 124);
      const ps = await c.run(sid, { cmd: "pgrep -c sleep || true" });
      assert.equal(ps.output!.trim(), "1", "został tylko `sleep infinity` kontenera");
    });

    await test("proces w tle: od razu „running”, log na żywo, stop", async () => {
      const r = await c.run(sid, { cmd: "for i in 1 2 3 4 5 6 7 8 9; do echo tik $i; sleep 1; done", timeoutS: 60, waitS: 0 });
      assert.equal(r.status, "running");
      await new Promise((x) => setTimeout(x, 2500));
      const a = await c.log(sid, r.id);
      assert.match(a.text, /^tik 1\ntik 2\n/);
      assert.equal(a.status, "running");
      const live = (await c.list(sid)).find((x) => x.id === r.id);
      assert.equal(live?.status, "running");
      const stopped = await c.stop(sid, r.id);
      assert.equal(stopped.status, "cancelled");
      const b = await c.log(sid, r.id, a.next);
      assert.ok(!b.text.includes("tik 9"));
      assert.equal(b.status, "cancelled");
    });

    await test("daemon pada w trakcie przebiegu — wynik czeka na dysku", async () => {
      const r = await c.run(sid, { cmd: "sleep 3; echo przetrwalem", waitS: 0 });
      await daemon.close();
      assert.equal(await c.health(), null);
      await new Promise((x) => setTimeout(x, 1000));
      daemon = await startDaemon({ dataDir, sock, log: () => {} });
      const done = await c.get(sid, r.id, 20);
      assert.equal(done.status, "completed");
      assert.equal(done.output, "przetrwalem\n");
    });

    await test("kontener znika (restart Dockera) — przebieg „lost”, następne polecenie stawia nowy, pliki zostają", async () => {
      const r = await c.run(sid, { cmd: "sleep 100", waitS: 0 });
      await docker(["rm", "-f", containerName(dataDir, sid)]);
      assert.equal((await c.get(sid, r.id)).status, "lost");
      const again = await c.run(sid, { cmd: "cat a.js" });
      assert.equal(again.output, "console.log(6*7)\n");
    });

    await test("usunięcie kontenera rozmowy zostawia pliki i wyniki", async () => {
      assert.equal(await c.remove(sid), true);
      assert.equal(await c.remove(sid), false);
      assert.ok(existsSync(join(ws, "a.js")));
      assert.ok((await c.list(sid)).length >= 8);
      assert.equal((await c.health())!.sessions.length, 0);
    });
  } finally {
    await docker(["rm", "-f", containerName(dataDir, sid)]).catch(() => "");
    await daemon.close();
  }
}

rmSync(tmp, { recursive: true, force: true });
console.log(`@qwe/sandbox: ${passed} OK`);
