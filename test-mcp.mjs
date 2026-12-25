#!/usr/bin/env node
// TEST-MCP — serwer MCP do sprawdzania połączenia i UI w simbocie. Zero zależności, tylko 127.0.0.1.
//
//   node test-mcp.mjs                 → http://localhost:3335/mcp
//   node test-mcp.mjs --port 4000     → inny port
//   node test-mcp.mjs --wolno 6       → handshake trwa 6 s (stan „Łączę…”); klient czeka najwyżej 15 s
//   node test-mcp.mjs --token tajne   → wymaga nagłówka „Authorization: Bearer tajne” (bez niego 401)
//
// Ctrl+C = serwer znika (stan błędu po „Połącz ponownie”). Kaczka z większą liczbą żartów: kwak-mcp.mjs.
import http from "node:http";
import { randomUUID } from "node:crypto";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const PORT = Number(arg("port", 3335));
const SLOW = Number(arg("wolno", 0));
const TOKEN = arg("token", "");
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535 || !(SLOW >= 0) || TOKEN === undefined) {
  console.error("użycie: node test-mcp.mjs [--port 3335] [--wolno SEKUNDY] [--token SEKRET]");
  process.exit(1);
}

const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
const log = (...a) => console.log(new Date().toLocaleTimeString("pl-PL"), ...a);
const text = (t) => ({ content: [{ type: "text", text: t }] });
const notes = new Map([[1, "kupić mleko"], [2, "oddzwonić do Zenka"]]);
let nextNote = 3;
const noteList = () => [...notes].map(([id, t]) => `${id}. ${t}`).join("\n") || "(brak notatek)";
const obj = (properties = {}, required = []) => ({ type: "object", properties, required });

const tools = [
  { name: "echo", description: "Zwraca podany tekst.", annotations: { readOnlyHint: true }, inputSchema: obj({ tekst: { type: "string" } }, ["tekst"]), run: ({ tekst }) => text(String(tekst)) },
  { name: "lista_notatek", description: "Pokazuje wszystkie notatki.", annotations: { readOnlyHint: true }, inputSchema: obj(), run: () => text(noteList()) },
  { name: "dodaj_notatke", description: "Dodaje notatkę i zwraca jej numer.", inputSchema: obj({ tresc: { type: "string", description: "Treść notatki" } }, ["tresc"]), run: ({ tresc }) => { notes.set(nextNote, String(tresc)); return text(`dodana jako ${nextNote++}`); } },
  { name: "usun_notatke", description: "Usuwa notatkę. Simbot powinien najpierw zapytać o zgodę.", annotations: { destructiveHint: true }, inputSchema: obj({ id: { type: "integer" } }, ["id"]), run: ({ id }) => { if (!notes.delete(Number(id))) throw new Error(`nie ma notatki ${id}`); return text(`usunięta: ${id}`); } },
  { name: "poczekaj", description: "Odpowiada dopiero po podanej liczbie sekund (0–30).", annotations: { readOnlyHint: true }, inputSchema: obj({ sekundy: { type: "number", minimum: 0, maximum: 30 } }, ["sekundy"]), run: async ({ sekundy }) => { const s = Math.min(30, Math.max(0, Number(sekundy) || 0)); await sleep(s); return text(`minęło ${s} s`); } },
  { name: "blad", description: "Zawsze kończy się błędem.", annotations: { readOnlyHint: true }, inputSchema: obj(), run: () => { throw new Error("zamierzony błąd testowy"); } },
];
const resources = [{ uri: "test://notatki", name: "notatki", description: "Notatki jako tekst", mimeType: "text/plain" }];
const prompts = [{ name: "podsumuj_notatki", description: "Prosi o podsumowanie notatek" }];

const rpcError = (code, message) => Object.assign(new Error(message), { code });
async function handle(method, params = {}) {
  switch (method) {
    case "initialize":
      if (SLOW) log(`łączy się ${params.clientInfo?.name ?? "klient"} — czekam ${SLOW} s`);
      await sleep(SLOW);
      return { protocolVersion: params.protocolVersion ?? "2025-06-18", capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "test-mcp", title: "Serwer testowy", version: "1.0.0" }, instructions: "Serwer do testów: notatki, opóźnienia i błędy." };
    case "ping": return {};
    case "tools/list": return { tools: tools.map(({ run, ...t }) => t) };
    case "tools/call": {
      const t = tools.find((x) => x.name === params.name);
      if (!t) throw rpcError(-32602, `nie ma narzędzia ${params.name}`);
      try { return await t.run(params.arguments ?? {}); }
      catch (e) { return { ...text(e.message), isError: true }; }
    }
    case "resources/list": return { resources };
    case "resources/read":
      if (params.uri !== "test://notatki") throw rpcError(-32002, `nie ma zasobu ${params.uri}`);
      return { contents: [{ uri: params.uri, mimeType: "text/plain", text: noteList() }] };
    case "prompts/list": return { prompts };
    case "prompts/get":
      if (params.name !== "podsumuj_notatki") throw rpcError(-32602, `nie ma promptu ${params.name}`);
      return { messages: [{ role: "user", content: { type: "text", text: `Podsumuj w jednym zdaniu:\n${noteList()}` } }] };
    default: throw rpcError(-32601, `nieznana metoda ${method}`);
  }
}

const sessions = new Set();
const server = http.createServer(async (req, res) => {
  const send = (status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(body === undefined ? undefined : JSON.stringify(body));
  const fail = (status, message, id = null, code = -32600) => send(status, { jsonrpc: "2.0", id, error: { code, message } });
  if (new URL(req.url, "http://x").pathname !== "/mcp") return fail(404, "endpoint to /mcp");
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) { log("401 — brak albo zły token"); return fail(401, "zły token"); }
  const sid = req.headers["mcp-session-id"];
  if (req.method === "DELETE") { sessions.delete(sid); log("klient się rozłączył"); return res.writeHead(200).end(); }
  if (req.method !== "POST") return res.writeHead(405, { allow: "POST, DELETE" }).end();
  let msg;
  try {
    let body = "";
    for await (const d of req) body += d;
    msg = JSON.parse(body);
  } catch { return fail(400, "to nie jest JSON", null, -32700); }
  if (typeof msg?.method !== "string") return res.writeHead(202).end();
  if (msg.method !== "initialize" && !sessions.has(sid)) return fail(404, "nieznana sesja", msg.id ?? null);
  if (msg.id === undefined) return res.writeHead(202).end();
  log(msg.method, msg.method === "tools/call" ? `${msg.params?.name} ${JSON.stringify(msg.params?.arguments ?? {})}` : "");
  try {
    const result = await handle(msg.method, msg.params);
    if (msg.method !== "initialize") return send(200, { jsonrpc: "2.0", id: msg.id, result });
    if (res.destroyed) return log("klient nie doczekał połączenia");
    const id = randomUUID();
    sessions.add(id);
    log("połączony");
    send(200, { jsonrpc: "2.0", id: msg.id, result }, { "mcp-session-id": id });
  } catch (e) { fail(200, e.message, msg.id, e.code ?? -32603); }
});
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `port ${PORT} jest zajęty — podaj inny: --port 3336` : e.message); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => log(`serwer testowy: http://localhost:${PORT}/mcp${SLOW ? ` · łączy się ${SLOW} s` : ""}${TOKEN ? " · wymaga tokenu" : ""}`));
