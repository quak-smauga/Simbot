// ŚCIEŻKI I NAZWY — jedyne miejsce, które wie, gdzie co leży. Daemon nie przyjmuje ścieżek od klienta: dostaje id rozmowy
// i sam wyprowadza z niego foldery (ten sam układ co pliki rozmowy w chat serverze: <data>/sessions/<id>/files).
//
//   <data>/sandbox/sandboxd.sock      gniazdo daemona (0600)
//   <data>/sandbox/sandboxd.log       log daemona, gdy wstał w tle
//   <data>/sessions/<id>/files/       → /workspace w kontenerze (folder plików rozmowy)
//   <data>/sessions/<id>/sandbox/     zapisy daemona, niewidoczne dla kontenera: <run>.json, <run>.stop, activity
//   <data>/sessions/<id>/sandbox/io/  → /runs w kontenerze: <run>.cmd .log .mark .pid .exit
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

export const sessionKey = (id: string) => String(id ?? "").replace(/[^\w-]/g, "");
/** Krótki skrót katalogu danych — dwa daemony (data i data-test) nie ruszają nawzajem swoich kontenerów. */
export const dataKey = (dataDir: string) => createHash("sha1").update(resolve(dataDir)).digest("hex").slice(0, 8);

export const sandboxHome = (dataDir: string) => join(resolve(dataDir), "sandbox");
export const socketPath = (dataDir: string) => process.env.QWE_SANDBOX_SOCK || join(sandboxHome(dataDir), "sandboxd.sock");
export const daemonLog = (dataDir: string) => join(sandboxHome(dataDir), "sandboxd.log");

export const sessionDir = (dataDir: string, sid: string) => join(resolve(dataDir), "sessions", sessionKey(sid));
export const workspaceDir = (dataDir: string, sid: string) => join(sessionDir(dataDir, sid), "files");
export const metaDir = (dataDir: string, sid: string) => join(sessionDir(dataDir, sid), "sandbox");
export const ioDir = (dataDir: string, sid: string) => join(metaDir(dataDir, sid), "io");

export const containerName = (dataDir: string, sid: string) => `qwe-sbx-${dataKey(dataDir)}-${sessionKey(sid)}`;

/** Katalog roboczy polecenia: ścieżka względna w /workspace, bez „..” i bez wychodzenia na zewnątrz. "" = korzeń. */
export function cleanCwd(cwd: unknown): string {
  return String(cwd ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/workspace(\/|$)/, "")
    .split("/")
    .map((x) => x.trim())
    .filter((x) => x && x !== "." && x !== "..")
    .join("/");
}
