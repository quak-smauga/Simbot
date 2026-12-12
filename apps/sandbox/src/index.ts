// qwe-sandboxd — wejście procesu daemona. Uruchamia go `qwe sandbox start` (w tle), `qwe sandbox serve` (na pierwszym
// planie), klient przy pierwszym użyciu (ensureDaemon) albo launchd (`qwe sandbox install`).
import { resolve } from "node:path";
import { QWE_HOME, loadDotenv } from "@qwe/core";
import { AlreadyRunning, startDaemon } from "./daemon.js";

loadDotenv();
const dataDir = resolve(QWE_HOME, process.env.QWE_DATA_DIR || "./data");

try {
  const d = await startDaemon({ dataDir });
  const stop = () => void d.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  if (e instanceof AlreadyRunning) {
    console.log(e.message);
    process.exit(0);
  }
  console.error(`qwe-sandboxd: ${(e as Error).message}`);
  process.exit(1);
}
