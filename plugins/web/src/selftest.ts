// pnpm --filter @qwe/plugin-web test — bez sieci i bez modelu: subagent <web> na atrapach decydenta i wyszukiwarki.
import assert from "node:assert/strict";
import { executeMilestones, parseNativeBlock, type AgentEvent, type MilestonePlan, type ToolCallContext, type Turn } from "@qwe/core";
import { runWebAgent, splitWebGoal, type WebAgentDeps, type WebDecision } from "./agent.js";

let n = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  console.log(`  ✓ ${name}`);
  n++;
};

const ctx = (events: [string, Record<string, unknown>][] = []): ToolCallContext => ({
  taskId: "t",
  signal: new AbortController().signal,
  priorResults: {},
  emit: (type, data = {}) => (events.push([type, data]), { type, data, seq: 0, at: "" } as AgentEvent),
  waitForUser: async () => {},
  checkpoint: async () => {},
  screenshots: { put: () => "x" },
});

/** Decydent ze skryptu; zapisuje, co widział. */
const scripted = (steps: WebDecision[], seen: string[] = []): WebAgentDeps["llm"] => ({
  async json<T>(_s: string, h: Turn[]) {
    seen.push(h.at(-1)!.content);
    const v = steps.shift() ?? { action: "fail", error: "koniec skryptu" };
    return { value: v as T, raw: "", usage: { input: 0, output: 0 } };
  },
});

const PAGE = "Apokalipsis — kanał. Najnowszy film: „Koniec świata w praktyce” dodany 3 grudnia 2026. Wcześniej: „Jeźdźcy” z 20 listopada 2026.";
const deps = (llm: WebAgentDeps["llm"], maxSteps = 4): WebAgentDeps => ({
  llm,
  maxSteps,
  pageChars: 3000,
  search: async (q) => ({ provider: "fake", query: q, ms: 1, results: [{ title: "Apokalipsis — YouTube", url: "https://youtube.com/@apokalipsis/videos", snippet: "kanał", content: q.includes("pusto") ? undefined : "kanał" }] }),
  read: async (url) => (url.includes("apokalipsis") ? PAGE : null),
});

await test("splitWebGoal: <req>, <done_when>, <data> z treści direct calla", () => {
  const s = splitWebGoal(`Najnowsze video na kanale.\n<req>tytuł i data</req>\n<done_when kind="info">link</done_when>\n<data yt-list>2 ostatnie</data>`);
  assert.equal(s.goal, "Najnowsze video na kanale.");
  assert.deepEqual(s.reqs, [{ id: "r1", text: "tytuł i data" }, { id: "r2", text: "link", kind: "info" }]);
  assert.deepEqual(s.dataOut, [{ id: "yt-list", desc: "2 ostatnie" }]);
});

await test("pętla: search → read → done; cytat ze strony = met, dane w slotach, raport", async () => {
  const seen: string[] = [];
  const ev: [string, Record<string, unknown>][] = [];
  const r = await runWebAgent(
    { goal: "najnowsze video", reqs: [{ id: "r1", text: "tytuł najnowszego" }], dataOut: [{ id: "yt-list", desc: "2 ostatnie" }], dataIn: { "repo-list": { text: "Jeźdźcy" } }, context: "" },
    ctx(ev),
    deps(
      scripted(
        [
          { action: "search", query: "apokalipsis youtube" },
          { action: "read", url: "https://youtube.com/@apokalipsis/videos" },
          { action: "done", result: "Najnowszy: Koniec świata w praktyce (3.12.2026).", data: { "yt-list": "Koniec świata w praktyce — 2026-12-03\nJeźdźcy — 2026-11-20" }, reqs: [{ id: "r1", met: true, quote: "Najnowszy film: „Koniec świata w praktyce”", source: "S1" }] },
        ],
        seen,
      ),
    ),
  );
  assert.equal(r.status, "ok");
  assert.equal(r.ok, true);
  assert.equal(r.reqs![0].status, "met");
  assert.match(r.reqs![0].evidence!, /youtube\.com\/@apokalipsis/);
  assert.match(r.out!["yt-list"].text, /^Koniec świata/);
  assert.match(seen[0], /DANE WEJŚCIOWE[\s\S]*repo-list:\nJeźdźcy/);
  assert.match(seen[2], /\[S1\][^\n]*\n.*\(przeczytana\)\n.*Koniec świata/);
  assert.match(r.text, /STATUS: ok[\s\S]*✓ r1 tytuł najnowszego — „Najnowszy film/);
  const read = ev.find(([t]) => t === "web.read")![1];
  assert.equal(read.name, "web");
  assert.match(String(read.text), /Koniec świata/);
  const end = ev.at(-1)![1] as { result: string; reqs: { text: string; evidence?: string }[]; data: Record<string, string> };
  assert.match(end.result, /Najnowszy/);
  assert.equal(end.reqs[0].text, "tytuł najnowszego");
  assert.match(end.data["yt-list"], /Jeźdźcy/);
  assert.deepEqual(ev.map(([t]) => t).filter((t) => t !== "web.progress"), ["web.started", "web.step", "web.search", "web.step", "web.read", "web.step", "web.completed"]);
});

await test("ten sam adres z wyszukiwarki i z czytania: cytat z fragmentu wyszukiwania dalej się liczy", async () => {
  const d = deps(scripted([{ action: "search", query: "q" }, { action: "read", url: "https://youtube.com/@apokalipsis/videos" }, { action: "done", result: "ok", reqs: [{ id: "r1", met: true, quote: "fragment tylko z wyszukiwarki" }] }]));
  d.search = async (q) => ({ provider: "fake", query: q, ms: 1, results: [{ title: "T", url: "https://youtube.com/@apokalipsis/videos", snippet: "s", content: "To jest fragment tylko z wyszukiwarki." }] });
  const r = await runWebAgent({ goal: "x", reqs: [{ id: "r1", text: "a" }], dataOut: [], dataIn: {}, context: "" }, ctx(), d);
  assert.equal(r.reqs![0].status, "met");
});

await test("verify: zmyślony cytat → unconfirmed; blocked → partial; brak rozliczenia → unconfirmed", async () => {
  const r = await runWebAgent(
    { goal: "x", reqs: [{ id: "r1", text: "a" }, { id: "r2", text: "b" }, { id: "r3", text: "c" }], dataOut: [], dataIn: {}, context: "" },
    ctx(),
    deps(scripted([{ action: "read", url: "https://youtube.com/@apokalipsis" }, { action: "done", result: "?", reqs: [{ id: "r1", met: true, quote: "najnowszy film to Kot w butach" }, { id: "r2", met: false, blocked: true, why: "paywall" }] }])),
  );
  assert.deepEqual(r.reqs!.map((v) => v.status), ["unconfirmed", "blocked", "unconfirmed"]);
  assert.equal(r.status, "partial");
  assert.equal(r.ok, false);
});

await test("budżet: decydent szuka w kółko → ostatni krok wymusza koniec, powtórzone zapytanie pominięte", async () => {
  const r = await runWebAgent(
    { goal: "x", reqs: [{ id: "r1", text: "a" }], dataOut: [], dataIn: {}, context: "" },
    ctx(),
    deps(scripted([{ action: "search", query: "q" }, { action: "search", query: "q" }, { action: "search", query: "q2" }, { action: "search", query: "q3" }]), 4),
  );
  assert.equal(r.status, "failed");
  assert.match(r.text, /skończyły się kroki/);
  assert.equal(r.reqs![0].status, "unmet");
  assert.match(r.text, /ZAPYTANIA: „q”, „q2”/);
});

await test("w milestonie: puste dane z <web> → następny milestone not_needed", async () => {
  const plan = parseNativeBlock(`<milestone id="m1"><web id="w1">nowe video?<data id="new">nowe video</data></web></milestone><milestone id="m2" run-if="new"><web.query id="q">x</web.query></milestone>`) as MilestonePlan;
  const st = await executeMilestones({
    plan,
    signal: new AbortController().signal,
    emit: () => {},
    run: async (u) =>
      u.name === "web"
        ? runWebAgent({ goal: u.goal, reqs: u.reqs, dataOut: u.dataOut, dataIn: {}, context: "" }, ctx(), deps(scripted([{ action: "done", result: "nic nowego", data: { new: "" } }])))
        : { ok: true, text: "nie powinno" },
  });
  assert.deepEqual(st.milestones.map((m) => m.status), ["achieved", "not_needed"]);
  assert.equal(st.eval, "done");
});

console.log(`web: ${n} testów OK`);
