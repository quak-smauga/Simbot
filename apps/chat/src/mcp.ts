// MCP w chacie — konfiguracja serwerów (plik <data>/mcp.json) i ich stan dla UI. Chat NIE łączy się z serwerami:
// robi to agent (McpManager). Chat pisze konfigurację, prosi agenta o reload i czyta katalog narzędzi do promptów.
//   GET    /api/mcp                    serwery: konfiguracja (sekrety zamaskowane), stan, narzędzia, które simy mają dostęp
//   POST   /api/mcp/check              jak GET, ale agent najpierw sprawdza, czy serwery HTTP żyją (UI woła przy otwartej zakładce)
//   PUT    /api/mcp/:name              { config, sims? } — dodaj / zmień; odpowiada od razu, łączy w tle. Samo { sims } zmienia dostęp bez łączenia
//   DELETE /api/mcp/:name              usuń (także z manifestów simów)
//   POST   /api/mcp/:name/reconnect    połącz od nowa (w tle)
// Łączenie w tle: stan „connecting” od razu w odpowiedzi, wynik przychodzi przez WS lobby (mcp.status) i GET /api/mcp.
//
// Serwer stdio to POLECENIE uruchamiane na komputerze usera, więc te endpointy przyjmują tylko żądania z naszego UI
// (ten sam origin, host lokalny) — strona otwarta w przeglądarce nie może dopisać serwera przez fetch na 127.0.0.1.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  json,
  mcpTransport,
  normalizeMcpServer,
  readJson,
  readMcpCatalog,
  readMcpConfig,
  writeMcpConfig,
  type JsonSchema,
  type McpServerConfig,
  type McpServerStatus,
  type Router,
} from "@qwe/core";
import type { AgentLink } from "./agent-link.js";
import type { BotRegistry } from "./bots.js";
import type { SessionHub } from "./hub.js";

const MASK = "••••••";
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

/** Żądanie z naszego UI: Host lokalny (DNS rebinding) i Origin — jeśli jest — ten sam co Host (CSRF z obcej strony). */
export function fromOwnUi(req: IncomingMessage): boolean {
  const host = req.headers.host ?? "";
  if (!LOCAL_HOST.test(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true; // curl, Electron (ten sam origin przy GET), skrypty lokalne
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const mask = (m?: Record<string, string>) => (m ? Object.fromEntries(Object.keys(m).map((k) => [k, MASK])) : undefined);
/** Wartość z UI: maska = „bez zmian” → bierzemy starą. */
const unmask = (next: Record<string, string> | undefined, prev: Record<string, string> | undefined) =>
  next ? Object.fromEntries(Object.entries(next).map(([k, v]) => [k, v === MASK ? (prev?.[k] ?? "") : v]).filter(([, v]) => v !== "")) : undefined;

/** Parametry narzędzia dla UI: nazwa, typ, opis, czy wymagany. */
const params = (s: JsonSchema | undefined) =>
  Object.entries(s?.properties ?? {}).map(([name, p]) => ({
    name,
    type: Array.isArray(p.type) ? p.type.join("|") : (p.type ?? ""),
    enum: Array.isArray(p.enum) ? p.enum.slice(0, 12).map(String) : undefined,
    description: (p.description ?? "").slice(0, 300),
    required: s?.required?.includes(name) === true,
  }));

export interface McpDeps {
  dataDir: string;
  bots: BotRegistry;
  link: Pick<AgentLink, "status" | "url" | "ensure">;
  lobby: SessionHub["lobby"];
  log(level: "info" | "warn" | "error", message: string): void;
}

export function registerMcpRoutes(r: Router, d: McpDeps) {
  const deny = (req: IncomingMessage, res: ServerResponse) => {
    if (fromOwnUi(req)) return false;
    json(res, { error: "serwery MCP można zmieniać tylko z aplikacji simbot (lokalnie)" }, 403);
    return true;
  };

  /** Stan na żywo od agenta; null, gdy agent śpi (nie budzimy go samym otwarciem strony). */
  const live = async (check = false): Promise<McpServerStatus[] | null> => {
    if (d.link.status !== "up") return null;
    try {
      const j = (await (await fetch(`${d.link.url}/api/mcp${check ? "/check" : ""}`, { method: check ? "POST" : "GET", signal: AbortSignal.timeout(check ? 8000 : 2500) })).json()) as { servers?: McpServerStatus[] };
      return j.servers ?? null;
    } catch {
      if (check) return live(); // wolne sprawdzenie → ostatni znany stan
      return null;
    }
  };
  /** Serwery, które właśnie łączymy (nazwa → numer próby), i powód, gdy agent w ogóle nie przyjął zlecenia. */
  const pending = new Map<string, number>();
  const failed = new Map<string, string>();
  let attempt = 0;
  // wynik od agenta przychodzi przed końcem reload (ten czeka na wszystkie serwery)
  d.lobby.on("mcp.status", (e) => void (e.state !== "connecting" && pending.delete(e.name)));

  /** Zleca łączenie w tle i od razu wraca. */
  const connect = (name: string, job: () => Promise<void>) => {
    const n = ++attempt;
    pending.set(name, n);
    failed.delete(name);
    void job()
      .catch((e: Error) => {
        d.log("warn", `[mcp] ${name}: ${e.message}`);
        if (pending.get(name) === n && d.link.status !== "up") failed.set(name, e.message);
      })
      .finally(() => {
        d.bots.invalidatePrompts();
        if (pending.get(name) !== n) return; // wynik już ogłoszony albo trwa nowsza próba
        pending.delete(name);
        d.lobby.emit("mcp.status", { name, state: failed.has(name) ? "error" : "idle" });
      });
  };
  /** Obudź agenta i każ mu przeczytać plik; czeka na wynik połączeń. */
  const reload = async () => {
    await d.link.ensure();
    await fetch(`${d.link.url}/api/mcp/reload`, { method: "POST", signal: AbortSignal.timeout(25000) });
  };
  /** Agent tylko coś zamyka: gdy śpi, nie budzimy go — przeczyta plik przy starcie. */
  const sync = () => {
    d.bots.invalidatePrompts();
    if (d.link.status === "up") void reload().catch((e: Error) => d.log("warn", `[mcp] reload: ${e.message}`));
  };

  const view = (statuses: McpServerStatus[] | null) => {
    const cfg = readMcpConfig(d.dataDir).mcpServers;
    const cat = readMcpCatalog(d.dataDir);
    return Object.entries(cfg).map(([name, c]) => {
      const st = statuses?.find((s) => s.name === name);
      const k = cat[name];
      return {
        name,
        transport: mcpTransport(c),
        config: { ...c, env: mask(c.env), headers: mask(c.headers) },
        // agent śpi → „sleeping”: konfiguracja jest, połączy się przy pierwszym użyciu
        state: c.enabled === false ? "disabled" : pending.has(name) ? "connecting" : (st?.state ?? (failed.has(name) ? "error" : "sleeping")),
        error: pending.has(name) ? undefined : (st ? st.error : failed.get(name)),
        denied: !pending.has(name) && st?.denied === true,
        serverInfo: k?.serverInfo ?? null,
        instructions: k?.instructions ?? "",
        tools: (k?.tools ?? []).map((t) => ({ name: t.name, title: t.title ?? "", description: t.description ?? "", destructive: t.annotations?.destructiveHint === true, params: params(t.inputSchema) })),
        resources: (k?.resources ?? []).map((x) => ({ uri: x.uri, description: x.description ?? x.title ?? "" })),
        prompts: (k?.prompts ?? []).map((p) => ({ name: p.name, description: p.description ?? "" })),
        checkedAt: k?.at ?? null,
        sims: d.bots.list().filter((s) => (s.manifest.capabilities.mcp ?? []).includes(name)).map((s) => s.manifest.name),
      };
    });
  };

  r.get("/api/mcp", async (q, res) => {
    if (deny(q, res)) return;
    json(res, { servers: view(await live()), agent: d.link.status });
  });

  r.post("/api/mcp/check", async (q, res) => {
    if (deny(q, res)) return;
    json(res, { servers: view(await live(true)), agent: d.link.status });
  });

  r.put("/api/mcp/:name", async (q, res) => {
    if (deny(q, res)) return;
    const name = q.params.name.trim().toLowerCase();
    const body = await readJson<{ config?: McpServerConfig; sims?: string[] }>(q);
    try {
      const cfg = readMcpConfig(d.dataDir);
      const prev = cfg.mcpServers[name];
      if (!body.config && Array.isArray(body.sims)) {
        if (!prev) return json(res, { error: "nieznany serwer MCP" }, 404);
        d.bots.setMcpAccess(name, body.sims);
        return json(res, { server: view(await live()).find((s) => s.name === name), agent: d.link.status });
      }
      const next = body.config ?? {};
      cfg.mcpServers[name] = normalizeMcpServer(name, { ...next, env: unmask(next.env, prev?.env), headers: unmask(next.headers, prev?.headers) });
      writeMcpConfig(d.dataDir, cfg);
      if (Array.isArray(body.sims)) d.bots.setMcpAccess(name, body.sims);
      if (cfg.mcpServers[name].enabled === false) {
        pending.delete(name);
        sync();
      } else connect(name, reload);
      json(res, { server: view(null).find((s) => s.name === name), agent: d.link.status });
    } catch (e) {
      json(res, { error: (e as Error).message }, 400);
    }
  });

  r.delete("/api/mcp/:name", async (q, res) => {
    if (deny(q, res)) return;
    const cfg = readMcpConfig(d.dataDir);
    if (!cfg.mcpServers[q.params.name]) return json(res, { error: "nieznany serwer MCP" }, 404);
    delete cfg.mcpServers[q.params.name];
    writeMcpConfig(d.dataDir, cfg);
    d.bots.setMcpAccess(q.params.name, []);
    pending.delete(q.params.name);
    failed.delete(q.params.name);
    sync();
    json(res, { ok: true });
  });

  r.post("/api/mcp/:name/reconnect", async (q, res) => {
    if (deny(q, res)) return;
    const { name } = q.params;
    if (!readMcpConfig(d.dataDir).mcpServers[name]) return json(res, { error: "nieznany serwer MCP" }, 404);
    connect(name, async () => {
      await d.link.ensure();
      await fetch(`${d.link.url}/api/mcp/${encodeURIComponent(name)}/reconnect`, { method: "POST", signal: AbortSignal.timeout(25000) });
    });
    json(res, { server: view(null).find((s) => s.name === name), agent: d.link.status });
  });
}
