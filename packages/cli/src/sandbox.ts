// qwe sandbox — obsługa daemona piaskownicy (apps/sandbox) z terminala: stan, start / stop, obraz, polecenie na próbę,
// autostart przez launchd. Pełny opis: docs → components/sandbox.
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";
import { QWE_HOME, REPO_ROOT, escapeXml } from "@qwe/core";
import { daemonCommand, sandboxClient, type Run } from "@qwe/sandbox";
import { sh, shOut } from "./sh.js";

const LABEL = "dev.qwe.sandboxd";
const plistPath = () => resolve(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);

export const SANDBOX_HELP = `  qwe sandbox                     stan daemona piaskownicy, Dockera i kontenerów rozmów
  qwe sandbox start | stop | serve   daemon w tle / zatrzymaj / na pierwszym planie (kontenery zostają)
  qwe sandbox build               obraz qwe/sandbox (node, python, git, rg, jq)
  qwe sandbox exec <rozmowa> [--cwd D] [--timeout S] -- <polecenie>   polecenie w kontenerze rozmowy
  qwe sandbox runs <rozmowa> | log <rozmowa> <przebieg> | kill <rozmowa> <przebieg> | rm <rozmowa>
  qwe sandbox install | uninstall   autostart daemona przez launchd (login + po awarii)`;

function printRun(r: Run) {
  if (r.output) process.stdout.write(r.output.endsWith("\n") ? r.output : r.output + "\n");
  const time = r.durationMs === null ? "" : ` · ${(r.durationMs / 1000).toFixed(1)} s`;
  console.error(`── ${r.id} · ${r.status}${r.exitCode === null ? "" : ` (kod ${r.exitCode})`}${time}${r.changed?.length ? ` · zmienione: ${r.changed.slice(0, 8).join(", ")}${r.changed.length > 8 ? " …" : ""}` : ""}`);
  if (r.truncated || r.status === "running") console.error(`   log: ${r.log}`);
}

export async function sandboxCommand(argv: string[], dataDir: string) {
  const sub = argv[0] ?? "status";
  const dash = argv.indexOf("--");
  const rest = dash === -1 ? [] : argv.slice(dash + 1);
  const head = dash === -1 ? argv.slice(1) : argv.slice(1, dash);
  const opt = (name: string) => {
    const i = head.indexOf(`--${name}`);
    return i !== -1 ? head[i + 1] : undefined;
  };
  const pos = head.filter((a, i) => !a.startsWith("--") && !["--cwd", "--timeout", "--tag"].includes(head[i - 1] ?? ""));
  const c = sandboxClient(dataDir);
  const need = (v: string | undefined, what: string) => {
    if (!v) throw new Error(`podaj ${what} — patrz: qwe help`);
    return v;
  };

  switch (sub) {
    case "status": {
      const h = await c.health();
      if (!h) return console.log(`sandboxd: nie działa (gniazdo: ${c.sock})\n  start: qwe sandbox start`);
      console.log(`sandboxd: działa (pid ${h.pid}, gniazdo: ${c.sock})`);
      console.log(`  dane:    ${h.dataDir}`);
      console.log(`  docker:  ${h.docker.ok ? `działa (${h.docker.version})` : `✗ ${h.docker.error}`}`);
      console.log(`  obraz:   ${h.image}${h.docker.ok ? (h.imageReady ? "" : "  ✗ brak — qwe sandbox build") : ""}`);
      console.log(`  bez ruchu kontener znika po ${h.idleMin} min; pliki rozmowy zostają`);
      for (const s of h.sessions) console.log(`  • ${s.session}  ${s.container}  ${s.state}`);
      if (h.docker.ok && !h.sessions.length) console.log("  (żadna rozmowa nie ma teraz kontenera)");
      return;
    }
    case "start": {
      const h = await c.ensureDaemon();
      return console.log(`sandboxd: działa (pid ${h.pid}) — docker ${h.docker.ok ? "ok" : `✗ ${h.docker.error}`}`);
    }
    case "stop":
      return console.log((await c.shutdown()) ? "sandboxd: zatrzymany (kontenery zostają; sprzątnie je następny start)" : "sandboxd: nie działał");
    case "serve": {
      const { cmd, args } = daemonCommand();
      return sh(cmd, args, { env: { ...process.env, QWE_DATA_DIR: dataDir } });
    }
    case "build": {
      const tag = opt("tag") ?? process.env.QWE_SANDBOX_IMAGE ?? "qwe/sandbox:1";
      await sh("docker", ["build", "-f", resolve(REPO_ROOT, "docker", "sandbox.Dockerfile"), "-t", tag, resolve(REPO_ROOT, "docker")]);
      return console.log(`✓ ${tag} — działające kontenery przejdą na nowy obraz przy najbliższym poleceniu`);
    }
    case "exec": {
      const sid = need(pos[0], "id rozmowy");
      if (!rest.length) throw new Error("podaj polecenie po „--”, np.: qwe sandbox exec ses_x -- node -v");
      await c.ensureDaemon();
      const timeoutS = opt("timeout") ? Number(opt("timeout")) : undefined;
      const r = await c.run(sid, { cmd: rest.join(" "), cwd: opt("cwd"), timeoutS });
      printRun(r);
      process.exitCode = r.status === "completed" ? 0 : (r.exitCode ?? 1) || 1;
      return;
    }
    case "runs": {
      for (const r of await c.list(need(pos[0], "id rozmowy"))) console.log(`${r.id}  ${r.status.padEnd(9)}  ${r.startedAt}  ${r.cmd.split("\n")[0].slice(0, 80)}`);
      return;
    }
    case "log":
      return printRun(await c.get(need(pos[0], "id rozmowy"), need(pos[1], "id przebiegu")));
    case "kill":
      return printRun(await c.stop(need(pos[0], "id rozmowy"), need(pos[1], "id przebiegu")));
    case "rm":
      return console.log((await c.remove(need(pos[0], "id rozmowy"))) ? "kontener usunięty (pliki zostają)" : "ta rozmowa nie miała kontenera");

    case "install": {
      if (process.platform !== "darwin") throw new Error("launchd jest tylko na macOS — na innych systemach: qwe sandbox start");
      const { cmd, args } = daemonCommand();
      const logFile = resolve(dataDir, "sandbox", "sandboxd.log");
      mkdirSync(resolve(dataDir, "sandbox"), { recursive: true });
      mkdirSync(resolve(homedir(), "Library", "LaunchAgents"), { recursive: true });
      const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", QWE_HOME, QWE_DATA_DIR: dataDir };
      const xml = (s: string) => `<string>${escapeXml(s)}</string>`;
      writeFileSync(
        plistPath(),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${xml(LABEL)}
  <key>ProgramArguments</key>
  <array>${[cmd, ...args].map(xml).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key>${xml(v)}`).join("")}</dict>
  <key>WorkingDirectory</key>${xml(QWE_HOME)}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key>${xml(logFile)}
  <key>StandardErrorPath</key>${xml(logFile)}
</dict>
</plist>
`,
      );
      await c.shutdown(); // daemon postawiony ręcznie ustępuje temu z launchd
      const domain = `gui/${userInfo().uid}`;
      await shOut("launchctl", ["bootout", `${domain}/${LABEL}`]).catch(() => "");
      await sh("launchctl", ["bootstrap", domain, plistPath()]);
      return console.log(`✓ ${plistPath()}\n  daemon wstaje przy logowaniu i po awarii; log: ${logFile}\n  wyłączenie: qwe sandbox uninstall`);
    }
    case "uninstall": {
      await shOut("launchctl", ["bootout", `gui/${userInfo().uid}/${LABEL}`]).catch(() => "");
      const had = existsSync(plistPath());
      rmSync(plistPath(), { force: true });
      return console.log(had ? "✓ autostart wyłączony (kontenery zostają do sprzątnięcia przez następny start daemona)" : "autostart nie był włączony");
    }
    default:
      throw new Error(`nieznane: qwe sandbox ${sub}\n${SANDBOX_HELP}`);
  }
}
