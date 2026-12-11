// DOCKER — cienka nakładka na CLI `docker` (bez SDK, bez gniazda dockera w kodzie). Błędy rozróżniamy po treści.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export class SandboxError extends Error {
  constructor(
    public code: "docker_down" | "image_missing" | "bad_request" | "not_found" | "start_failed" | "docker_error",
    message: string,
  ) {
    super(message);
  }
}

/** launchd startuje z ubogim PATH — szukamy binarki także w typowych miejscach. */
function findDocker(): string {
  if (process.env.QWE_DOCKER_BIN) return process.env.QWE_DOCKER_BIN;
  const dirs = [...(process.env.PATH ?? "").split(":"), "/usr/local/bin", "/opt/homebrew/bin", join(homedir(), ".orbstack", "bin"), join(homedir(), ".docker", "bin")];
  for (const d of dirs) if (d && existsSync(join(d, "docker"))) return join(d, "docker");
  return "docker";
}
const DOCKER = findDocker();

export function docker(args: string[], timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(DOCKER, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout).trim());
      const msg = (String(stderr).trim() || err.message).split("\n").slice(-3).join(" ");
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return reject(new SandboxError("docker_down", "nie ma polecenia `docker` — zainstaluj Docker Desktop albo OrbStack"));
      if (/cannot connect to the docker daemon|is the docker daemon running|docker\.sock|error during connect/i.test(msg)) return reject(new SandboxError("docker_down", "Docker nie działa — uruchom Docker Desktop / OrbStack"));
      reject(new SandboxError("docker_error", msg));
    });
  });
}

/** Jak `docker`, ale „nie ma takiego obiektu” to null, nie błąd. */
export async function dockerMaybe(args: string[]): Promise<string | null> {
  try {
    return await docker(args);
  } catch (e) {
    if (e instanceof SandboxError && e.code === "docker_error" && /no such (object|container|image)/i.test(e.message)) return null;
    throw e;
  }
}
