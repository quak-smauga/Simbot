// @qwe/plugin-web — capability "web": tool web.query (jedno szukanie) i subagent <web> (pętla: szuka, czyta, wraca z dowodami).
// Eventy web.query: web.started { query } · web.progress { message } · web.completed { provider, ms, results[] (lekkie) }
// Eventy <web>: patrz agent.ts.
import { subagentContext, type CapabilityContext, type CapabilityDescriptor, type ToolMap } from "@qwe/core";
import { fetchReadable, mockSearch, search, toPromptText, type SearchConfig } from "./search.js";
import { mockWebDecider, runWebAgent, splitWebGoal } from "./agent.js";

export { search, toPromptText, parseDuckHtml } from "./search.js";
export { toReadable, stripHtml, clip } from "./readable.js";
export { runWebAgent, splitWebGoal, mockWebDecider } from "./agent.js";
export type { WebAgentDeps, WebAgentInput, WebDecision } from "./agent.js";

export const descriptor: Partial<CapabilityDescriptor> = { name: "web" };

export function create(ctx: CapabilityContext): ToolMap {
  const e = ctx.env;
  const cfg: SearchConfig = {
    provider: (e.SEARCH_PROVIDER as SearchConfig["provider"]) || "auto",
    tavilyKey: e.TAVILY_API_KEY ?? "",
    braveKey: e.BRAVE_API_KEY ?? "",
    maxResults: Number(e.SEARCH_MAX_RESULTS ?? 5),
    fetchPages: Number(e.SEARCH_FETCH_PAGES ?? 3),
    pageChars: Number(e.SEARCH_PAGE_CHARS ?? 3500),
    timeoutMs: Number(e.SEARCH_TIMEOUT_MS || 8000),
  };
  const agent = {
    llm: ctx.mock ? mockWebDecider() : ctx.llm,
    model: e.QWE_WEB_MODEL || e.QWE_EXECUTOR_MODEL || undefined,
    maxSteps: Number(e.QWE_WEB_MAX_STEPS || 6),
    pageChars: cfg.pageChars,
    // subagent czyta strony sam (read), więc w wyszukiwaniu wystarczą treści od providera + 2 strony
    search: (q: string, signal: AbortSignal, progress: (m: string) => void) => (ctx.mock ? mockSearch(q, progress) : search(q, { ...cfg, fetchPages: Math.min(cfg.fetchPages, 2) }, progress, signal)),
    read: (url: string, signal: AbortSignal) => (ctx.mock ? new Promise<string>((r) => setTimeout(() => r(`Strona testowa ${url}.\n\n` + Array.from({ length: 24 }, (_, i) => `Akapit ${i + 1}. To jest dłuższa treść testowa, żeby było widać przewijane pole z zawartością strony w panelu.`).join("\n\n")), 900)) : fetchReadable(url, cfg.pageChars * 2, signal)),
  };
  return {
    // subagent (run): w milestonie dostaje wymagania i sloty w call.unit; jako direct call — <req>/<data> w treści tagu
    web: async (args, call) => {
      const own = call.unit ? { goal: (args._ ?? "").trim(), reqs: call.unit.reqs, dataOut: call.unit.dataOut } : splitWebGoal(args._ ?? "");
      if (!own.goal) return { ok: false, text: "Pusty cel dla <web>." };
      // kontekst: context="…" od sima + faza understand tej tury (data-in idzie osobno, jako DANE WEJŚCIOWE)
      return runWebAgent({ ...own, dataIn: call.unit?.dataIn ?? {}, context: subagentContext({ own: args.context, understanding: call.understanding }) }, call, agent);
    },
    "web.query": async (args, call) => {
      const query = (args._ ?? args.query ?? "").trim();
      if (!query) return { ok: false, text: "Puste zapytanie." };
      call.emit("web.started", { query });
      const progress = (message: string) => call.emit("web.progress", { message });
      const out = ctx.mock ? await mockSearch(query, progress) : await search(query, cfg, progress, call.signal);
      const light = out.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet.slice(0, 200), read: !!r.content }));
      call.emit("web.completed", { query, provider: out.provider, ms: out.ms, results: light });
      return { ok: true, text: toPromptText(out), data: { query, provider: out.provider, results: light } };
    },
  };
}
