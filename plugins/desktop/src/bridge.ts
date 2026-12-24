// MOST do qwe-helper (Swift) — helper uruchamia aplikacja simbot (apps/desktop/src/desktop.js), więc zgody macOS należą do niej.
// Adres i token: env QWE_DESKTOP_URL + QWE_DESKTOP_TOKEN albo <data>/desktop-bridge.json (zapisuje go simbot przy starcie).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type Rpc = <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export class BridgeUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeUnavailable";
  }
}

export function bridgeRpc(o: { dataDir: string; env: Record<string, string | undefined> }): Rpc {
  const where = (): { url: string; token: string } => {
    const { QWE_DESKTOP_URL: url, QWE_DESKTOP_TOKEN: token } = o.env;
    if (url && token) return { url, token };
    const f = join(o.dataDir, "desktop-bridge.json");
    if (existsSync(f)) {
      try {
        const j = JSON.parse(readFileSync(f, "utf8")) as { url?: string; token?: string };
        if (j.url && j.token) return { url: j.url, token: j.token };
      } catch {
        /* uszkodzony plik = brak mostu */
      }
    }
    throw new BridgeUnavailable("pulpit niedostępny: działa tylko z aplikacją simbot (qwe desktop), sam serwer go nie ma");
  };
  return async <T>(cmd: string, args: Record<string, unknown> = {}) => {
    const b = where();
    const r = await fetch(`${b.url}/rpc`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${b.token}` }, body: JSON.stringify({ cmd, args }), signal: AbortSignal.timeout(35000) }).catch((e: Error) => {
      throw new BridgeUnavailable(`most do pulpitu nie odpowiada (${e.message}) — czy aplikacja simbot działa?`);
    });
    const j = (await r.json()) as { ok: boolean; result?: T; error?: string };
    if (!j.ok) throw new Error(j.error || `${cmd}: błąd`);
    return j.result as T;
  };
}
