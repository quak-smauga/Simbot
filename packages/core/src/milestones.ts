// MILESTONES — parser, walidacja, executor (act), observe i evaluate planu z milestone'ami.
//
//   <milestone id="m2" title="Znany stan kanału">
//     <web id="w1">Lista video na kanale <data id="yt-list">2 ostatnie</data><req id="r3" kind="info">lista z datami</req></web>
//     <repo id="a2" data-in="repo-list,yt-list">Porównaj <data id="new-videos">brakujące</data></repo>
//   </milestone>
//   <milestone id="m3" run-if="new-videos">…</milestone>
//
// Zależności wynikają z danych (data-in), `after` tylko dla kolejności bez danych. Niezależne unity idą równolegle.
// Observe to kod: wynik unitu → dane, werdykty wymagań, status milestone'a. Evaluate (kod) daje done | replan | clarify | cancelled,
// a sim decyduje w następnym kroku.
import type { ToolResult } from "./capability.js";
import { elements, innerWithout, lexXml, textOf, type XmlNode } from "./lexer.js";
import type { Condition, DataSlot, DataValue, ExecutionState, Milestone, MilestonePlan, MilestoneStatus, PlanUnit, ReqKind, ReqVerdict, Requirement, SkipReason, TaskUnderstanding, UnitState } from "./loop.js";
import { nativeResult } from "./nativeapi.js";

const UNIT_RESERVED = new Set(["id", "after", "data-in", "run-if"]);
const KINDS = new Set<ReqKind>(["state", "action", "info"]);
const list = (s: string | undefined) => (s ?? "").split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

export function parseCondition(raw: string | undefined): Condition | undefined {
  let s = (raw ?? "").trim();
  if (!s) return undefined;
  const negate = s.startsWith("!");
  if (negate) s = s.slice(1).trim();
  const m = /^(.+)\.(met|unmet|success|failed)$/.exec(s);
  if (m) return { req: m[1], is: m[2] === "met" || m[2] === "success" ? "met" : "unmet", ...(negate ? { negate } : {}) };
  return { data: s, ...(negate ? { negate } : {}) };
}
export const conditionText = (c: Condition) => `${c.negate ? "!" : ""}${"data" in c ? c.data : `${c.req}.${c.is}`}`;

/** Wnętrze <nativeapi> → plan z milestone'ami, albo null, gdy nie ma w nim <milestone>. */
export function parseMilestones(src: string): MilestonePlan | null {
  let top = elements(lexXml(src));
  const wrap = top.find((n) => n.name === "plan" && elements(n.children).some((c) => c.name === "milestone"));
  if (wrap) top = elements(wrap.children);
  const ms = top.filter((n) => n.name === "milestone");
  if (!ms.length) return null;

  // id podane wprost są zajęte, zanim nadamy automatyczne
  const used = new Set<string>();
  const walk = (n: XmlNode) => {
    if (n.attrs.id) used.add(n.attrs.id);
    elements(n.children).forEach(walk);
  };
  ms.forEach(walk);
  const counters: Record<string, number> = {};
  const fresh = (prefix: string) => {
    let id: string;
    do id = `${prefix}${(counters[prefix] = (counters[prefix] ?? 0) + 1)}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
  const req = (n: XmlNode): Requirement => {
    const kind = (n.attrs.kind ?? "").trim() as ReqKind;
    return { id: n.attrs.id || fresh("r"), text: textOf(n), ...(KINDS.has(kind) ? { kind } : {}) };
  };

  const milestones: Milestone[] = [];
  const units: PlanUnit[] = [];
  // id milestone'ów najpierw: domyślna kolejność odwołuje się do poprzedniego
  const mids = ms.map((m) => m.attrs.id || fresh("m"));
  ms.forEach((m, i) => {
    const mid = mids[i];
    // sekwencyjnie domyślnie: bez `after` milestone czeka na poprzedni; `after="…"` albo gołe `parallel` wyłącza tę regułę
    const after = "after" in m.attrs ? list(m.attrs.after) : m.bare.includes("parallel") || "parallel" in m.attrs || !i ? [] : [mids[i - 1]];
    const ml: Milestone = { id: mid, title: (m.attrs.title ?? "").trim(), after, units: [], reqs: [] };
    const cond = parseCondition(m.attrs["run-if"]);
    if (cond) ml.runIf = cond;
    for (const el of elements(m.children)) {
      if (el.name === "req") {
        ml.reqs.push(req(el));
        continue;
      }
      if (el.name === "data") continue; // dane bez unitu nie mają producenta — walidacja i tak by to odrzuciła
      const own = elements(el.children);
      const goal = innerWithout(src, el, (c) => c.name === "data" || c.name === "req");
      const args: Record<string, string> = {};
      for (const [k, v] of Object.entries(el.attrs)) if (!UNIT_RESERVED.has(k) && !el.bare.includes(k)) args[k] = v;
      args._ = goal;
      const u: PlanUnit = {
        id: el.attrs.id || fresh("u"),
        kind: el.name.includes(".") ? "call" : "run",
        name: el.name,
        goal,
        args,
        dataIn: list(el.attrs["data-in"]),
        dataOut: own.filter((c) => c.name === "data").map((c) => ({ id: c.attrs.id || c.bare[0] || "", desc: textOf(c) })),
        reqs: own.filter((c) => c.name === "req").map(req),
        after: list(el.attrs.after),
        milestone: mid,
      };
      const uc = parseCondition(el.attrs["run-if"]);
      if (uc) u.runIf = uc;
      units.push(u);
      ml.units.push(u.id);
    }
    milestones.push(ml);
  });
  return { kind: "milestones", milestones, units };
}

// ───────── walidacja i graf ─────────

interface Graph {
  units: Map<string, PlanUnit>;
  milestones: Map<string, Milestone>;
  /** data id → unit, który je oddaje */
  producer: Map<string, string>;
  /** req id → unit (albo null dla wymagań milestone'a) */
  reqOwner: Map<string, { unit: string | null; milestone: string }>;
  /** unit → unity, na których zakończenie czeka (dane, after, run-if — własne i milestone'a) */
  deps: Map<string, Set<string>>;
}

function graph(plan: MilestonePlan): Graph {
  const units = new Map(plan.units.map((u) => [u.id, u]));
  const milestones = new Map(plan.milestones.map((m) => [m.id, m]));
  const producer = new Map<string, string>();
  for (const u of plan.units) for (const d of u.dataOut) if (!producer.has(d.id)) producer.set(d.id, u.id);
  const reqOwner = new Map<string, { unit: string | null; milestone: string }>();
  for (const u of plan.units) for (const r of u.reqs) reqOwner.set(r.id, { unit: u.id, milestone: u.milestone });
  for (const m of plan.milestones) for (const r of m.reqs) reqOwner.set(r.id, { unit: null, milestone: m.id });
  const condDeps = (c: Condition | undefined, out: Set<string>) => {
    if (!c) return;
    if ("data" in c) {
      const p = producer.get(c.data);
      if (p) out.add(p);
    } else {
      const o = reqOwner.get(c.req);
      if (o?.unit) out.add(o.unit);
      else if (o) for (const x of milestones.get(o.milestone)?.units ?? []) out.add(x);
    }
  };
  const afterDeps = (ids: string[], out: Set<string>) => {
    for (const a of ids) {
      if (units.has(a)) out.add(a);
      else for (const x of milestones.get(a)?.units ?? []) out.add(x);
    }
  };
  const deps = new Map<string, Set<string>>();
  for (const u of plan.units) {
    const s = new Set<string>();
    for (const d of u.dataIn) {
      const p = producer.get(d);
      if (p) s.add(p);
    }
    afterDeps(u.after, s);
    condDeps(u.runIf, s);
    const m = milestones.get(u.milestone);
    if (m) {
      afterDeps(m.after, s);
      condDeps(m.runIf, s);
    }
    deps.set(u.id, s);
  }
  return { units, milestones, producer, reqOwner, deps };
}

/** null = plan poprawny; inaczej powód (wraca do sima, żeby poprawił plan). `known` = nazwy subagentów i narzędzi w runtime. */
export function validateMilestonePlan(plan: MilestonePlan, known?: string[]): string | null {
  const ids = new Map<string, string>();
  const claim = (id: string, what: string) => {
    if (!id) return `${what} bez id`;
    const prev = ids.get(id);
    if (prev) return `powtórzone id "${id}" (${prev} i ${what})`;
    ids.set(id, what);
    return null;
  };
  for (const m of plan.milestones) {
    const e = claim(m.id, `milestone`);
    if (e) return e;
    if (!m.units.length) return `milestone ${m.id} nie ma żadnej pracy (unitu)`;
  }
  for (const u of plan.units) {
    const e = claim(u.id, `<${u.name}>`);
    if (e) return e;
  }
  const reqIds = new Set<string>();
  for (const r of [...plan.units.flatMap((u) => u.reqs), ...plan.milestones.flatMap((m) => m.reqs)]) {
    if (reqIds.has(r.id) || ids.has(r.id)) return `powtórzone id wymagania "${r.id}"`;
    reqIds.add(r.id);
  }
  const dataIds = new Map<string, string>();
  for (const u of plan.units)
    for (const d of u.dataOut) {
      if (!d.id) return `<data> bez id w ${u.id} — pisz <data id="nazwa">opis</data>`;
      if (dataIds.has(d.id)) return `dane "${d.id}" oddają dwa unity (${dataIds.get(d.id)} i ${u.id})`;
      dataIds.set(d.id, u.id);
    }
  const known_ = known ? new Set(known) : null;
  for (const u of plan.units) {
    if (known_ && !known_.has(u.name)) {
      const runs = known!.filter((n) => !n.includes("."));
      return u.kind === "run"
        ? `nieznany subagent <${u.name}> (dostępni: ${runs.length ? runs.join(", ") : "na razie żaden — użyj narzędzi"})`
        : `nieznane narzędzie <${u.name}> (dostępne: ${known!.filter((n) => n.includes(".")).join(", ")})`;
    }
    for (const d of u.dataIn) {
      if (!dataIds.has(d)) return `${u.id} bierze dane "${d}", których nikt nie oddaje`;
      if (dataIds.get(d) === u.id) return `${u.id} bierze własne dane "${d}"`;
    }
    for (const a of u.after) if (!ids.has(a)) return `${u.id} czeka na nieistniejące "${a}"`;
  }
  for (const m of plan.milestones) for (const a of m.after) if (!ids.has(a)) return `milestone ${m.id} czeka na nieistniejące "${a}"`;
  const checkCond = (c: Condition | undefined, where: string) => {
    if (!c) return null;
    if ("data" in c) return dataIds.has(c.data) ? null : `run-if w ${where}: nie ma danych "${c.data}" (warunek to <data id> albo rX.met / rX.unmet)`;
    return reqIds.has(c.req) ? null : `run-if w ${where}: nie ma wymagania "${c.req}"`;
  };
  for (const m of plan.milestones) {
    const e = checkCond(m.runIf, m.id);
    if (e) return e;
  }
  for (const u of plan.units) {
    const e = checkCond(u.runIf, u.id);
    if (e) return e;
  }
  // cykl?
  const g = graph(plan);
  const st = new Map<string, number>();
  const visit = (id: string): string | null => {
    const s = st.get(id) ?? 0;
    if (s === 1) return id;
    if (s === 2) return null;
    st.set(id, 1);
    for (const d of g.deps.get(id) ?? []) {
      const c = visit(d);
      if (c) return c;
    }
    st.set(id, 2);
    return null;
  };
  for (const u of plan.units) {
    const c = visit(u.id);
    if (c) return `cykl zależności przy ${c}`;
  }
  return null;
}

// ───────── act + observe + evaluate ─────────

export interface MilestoneRunOptions {
  plan: MilestonePlan;
  signal: AbortSignal;
  /** Wykonaj unit; `dataIn` = wartości slotów, które bierze. */
  run(unit: PlanUnit, dataIn: Record<string, DataValue>): Promise<ToolResult>;
  emit(type: string, data: Record<string, unknown>): void;
}

/** „Puste” dane = nie ma czego robić (run-if fałszywy). Gdy slot ma `json`, decyduje tylko on (pusta lista / null / pusty obiekt) — tekst „Nie znaleziono nowych filmów” nie udaje danych. Bez `json` — tekst. */
const EMPTY = /^(?:|-+|none|null|brak|nic|pusto|\[\]|\{\})$/i;
export const isEmptyData = (v: DataValue | undefined) => {
  if (!v) return true;
  if (v.json !== undefined) return v.json === null || (Array.isArray(v.json) ? !v.json.length : typeof v.json === "object" ? !Object.keys(v.json as object).length : String(v.json).trim() === "");
  return EMPTY.test(v.text.trim());
};

/** Reguła dla wykonawców (prompt): jak oddawać sloty danych. */
export const DATA_RULE =
  'Lista rzeczy → tablica JSON obiektów z polami z opisu slotu, np. [{"title":"…","url":"…","date":"…"}]; nic nie ma → [] (pusta lista to jedyny sposób powiedzenia „brak”). Pojedyncza wartość → zwykły tekst; nie znaleziono → "".';

/**
 * Wartość slotu od wykonawcy → DataValue. Tablica / obiekt (także jako tekst JSON) → `json` + `text` z jedną pozycją na linię
 * (dalej czytelne dla modelu i nadal parsowalne); reszta → `text`.
 */
export function dataValue(raw: unknown): DataValue {
  let json: unknown;
  if (raw !== null && typeof raw === "object") json = raw;
  else {
    const t = String(raw ?? "").trim();
    if (/^[[{]/.test(t)) {
      try {
        json = JSON.parse(t);
      } catch {
        /* zwykły tekst */
      }
    }
    if (json === undefined) return { text: t };
  }
  const text = Array.isArray(json) ? (json.length ? `[\n${json.map((x) => JSON.stringify(x)).join(",\n")}\n]` : "[]") : JSON.stringify(json);
  return { text, json };
}

const DONE: UnitState["status"][] = ["completed", "partial", "failed", "skipped"];
const preview = (t: string, n = 160) => (t.length > n ? t.slice(0, n) + "…" : t).replace(/\s+/g, " ");

export async function executeMilestones(o: MilestoneRunOptions): Promise<ExecutionState> {
  const { plan } = o;
  const g = graph(plan);
  const us = new Map<string, UnitState>(plan.units.map((u) => [u.id, { id: u.id, name: u.name, milestone: u.milestone, status: "pending", ms: 0 }]));
  const data: ExecutionState["data"] = {};
  const verdicts = new Map<string, ExecutionState["reqs"][number]>();
  const mStatus = new Map<string, MilestoneStatus>(plan.milestones.map((m) => [m.id, "pending"]));
  const mReason = new Map<string, string>();
  const running = new Map<string, Promise<void>>();
  const reqText = new Map<string, Requirement>([...plan.units.flatMap((u) => u.reqs), ...plan.milestones.flatMap((m) => m.reqs)].map((r) => [r.id, r]));

  o.emit("plan.started", {
    kind: "milestones",
    milestones: plan.milestones.map((m) => ({ id: m.id, title: m.title, after: m.after, runIf: m.runIf && conditionText(m.runIf), units: m.units, reqs: m.reqs })),
    units: plan.units.map((u) => ({ id: u.id, name: u.name, kind: u.kind, milestone: u.milestone, dataIn: u.dataIn, dataOut: u.dataOut, reqs: u.reqs, after: [...(g.deps.get(u.id) ?? [])] })),
    // UI planu (karty) zna kroki — unity w tej samej postaci
    steps: plan.units.map((u) => ({ id: u.id, name: u.name, after: [...(g.deps.get(u.id) ?? [])], milestone: u.milestone })),
  });

  const verdict = (r: Requirement, v: Omit<ReqVerdict, "id">, milestone: string, unit?: string) => {
    const full = { id: r.id, text: r.text, milestone, ...(unit ? { unit } : {}), ...v };
    verdicts.set(r.id, full);
    o.emit("req.verdict", { id: r.id, text: r.text, milestone, unit, status: v.status, evidence: v.evidence, why: v.why });
  };

  const skip = (u: PlanUnit, reason: SkipReason, why: string) => {
    const s = us.get(u.id)!;
    s.status = "skipped";
    s.reason = reason;
    s.why = why;
    o.emit("unit.skipped", { id: u.id, stepId: u.id, name: u.name, milestone: u.milestone, reason, why });
    if (reason === "dependency") for (const r of u.reqs) verdict(r, { status: "unmet", why }, u.milestone, u.id);
    settleMilestone(u.milestone);
  };

  /** Status milestone'a z jego unitów i wymagań; event, gdy wszystko w nim skończone. */
  const settleMilestone = (mid: string) => {
    const m = g.milestones.get(mid)!;
    const states = m.units.map((id) => us.get(id)!);
    if (!states.every((s) => DONE.includes(s.status))) return;
    if (!["pending", "active"].includes(mStatus.get(mid)!)) return;
    const mine = [...verdicts.values()].filter((v) => v.milestone === mid);
    let st: MilestoneStatus;
    let reason = "";
    if (states.every((s) => s.status === "skipped" && s.reason === "condition")) {
      st = "not_needed";
      reason = states[0]?.why ?? "warunek niespełniony";
    } else if (states.some((s) => s.reason === "cancelled")) {
      st = "failed";
      reason = "anulowane przez usera";
    } else if (mine.some((v) => v.status === "blocked")) {
      st = "blocked";
      reason = mine.filter((v) => v.status === "blocked").map((v) => `${v.id}: ${v.why ?? "zablokowane"}`).join("; ");
    } else if (states.some((s) => s.status === "failed" || (s.status === "skipped" && s.reason === "dependency"))) {
      st = "failed";
      reason = states.filter((s) => s.status === "failed" || s.reason === "dependency").map((s) => `${s.id}: ${s.why ?? "błąd"}`).join("; ");
    } else if (states.some((s) => s.status === "partial") || mine.some((v) => v.status === "unmet")) {
      st = "partial";
      reason = mine.filter((v) => v.status === "unmet").map((v) => `${v.id} niespełnione`).join("; ") || "unit oddał wynik częściowy";
    } else st = "achieved";
    // wymagania całego milestone'a nie mają swojego wykonawcy — bez dowodu zostają niepotwierdzone
    if (st !== "not_needed") for (const r of m.reqs) verdict(r, st === "achieved" || st === "partial" ? { status: "unconfirmed", why: "wymaganie milestone'a — nikt go osobno nie sprawdza" } : { status: "unmet", why: reason }, mid);
    mStatus.set(mid, st);
    if (reason) mReason.set(mid, reason);
    o.emit(st === "achieved" ? "milestone.achieved" : st === "not_needed" ? "milestone.skipped" : "milestone.failed", { id: mid, title: m.title, status: st, reason: reason || undefined });
  };

  const unitOk = (id: string) => {
    const s = us.get(id)!;
    return s.status === "completed" || s.status === "partial" || (s.status === "skipped" && s.reason === "condition");
  };
  const unitBroken = (id: string) => {
    const s = us.get(id)!;
    return s.status === "failed" || (s.status === "skipped" && s.reason !== "condition");
  };
  /** Warunek: true / false, albo "broken", gdy jego źródło się nie udało. */
  const cond = (c: Condition): boolean | "broken" => {
    let v: boolean;
    if ("data" in c) {
      const p = g.producer.get(c.data)!;
      if (unitBroken(p)) return "broken";
      v = !isEmptyData(data[c.data]);
    } else {
      const r = verdicts.get(c.req);
      const owner = g.reqOwner.get(c.req);
      if (!r && owner?.unit && unitBroken(owner.unit)) return "broken";
      v = c.is === "met" ? r?.status === "met" : r?.status === "unmet" || r?.status === "blocked";
    }
    return c.negate ? !v : v;
  };

  /** Unit, którego zależności są już skończone: start, pominięcie (warunek / zależność) albo nic. */
  const decide = (u: PlanUnit): "start" | "wait" | "skipped" => {
    const deps = [...(g.deps.get(u.id) ?? [])];
    if (!deps.every((d) => DONE.includes(us.get(d)!.status))) return "wait";
    const m = g.milestones.get(u.milestone)!;
    // kolejność: milestone'y, na które czekamy, muszą być osiągnięte, częściowe albo niepotrzebne
    for (const a of [...m.after, ...u.after]) {
      if (g.units.has(a)) {
        if (!unitOk(a)) return skip(u, "dependency", `pominięty — ${a} się nie udało`), "skipped";
      } else {
        const ms = mStatus.get(a);
        if (ms === "failed" || ms === "blocked") return skip(u, "dependency", `pominięty — milestone ${a} się nie udał`), "skipped";
      }
    }
    for (const d of u.dataIn) {
      const p = g.producer.get(d)!;
      if (unitBroken(p)) return skip(u, "dependency", `pominięty — brak danych "${d}" (${p} się nie udało)`), "skipped";
      if (us.get(p)!.status === "skipped") return skip(u, "condition", `nie trzeba — "${d}" nie powstało (${p} niepotrzebny)`), "skipped";
    }
    for (const [c, where] of [[m.runIf, `milestone ${m.id}`], [u.runIf, u.id]] as const) {
      if (!c) continue;
      const v = cond(c);
      if (v === "broken") return skip(u, "dependency", `pominięty — nie da się sprawdzić warunku ${conditionText(c)}`), "skipped";
      if (!v) return skip(u, "condition", `nie trzeba — warunek ${conditionText(c)} (${where}) niespełniony`), "skipped";
    }
    return "start";
  };

  const observe = (u: PlanUnit, r: ToolResult, ms: number) => {
    const s = us.get(u.id)!;
    s.ms = ms;
    s.result = r;
    s.status = r.status === "partial" ? "partial" : r.ok ? "completed" : "failed";
    if (s.status === "failed") s.why = preview(r.text, 300);
    // dane: subagent oddaje `out`; narzędzie bez kontraktu runu (np. web.query) — każdy zadeklarowany slot = jego wynik
    if (s.status !== "failed") {
      for (const slot of u.dataOut) {
        const v: DataValue | undefined = r.out ? r.out[slot.id] : { text: r.text };
        if (!v) continue;
        data[slot.id] = { ...v, by: u.id };
        o.emit("data.produced", { id: slot.id, by: u.id, empty: isEmptyData(v), preview: preview(v.text), ...(Array.isArray(v.json) ? { items: v.json.length } : {}) });
      }
    }
    // wymagania: werdykty subagenta; reszta — niepotwierdzone (unit skończył) albo niespełnione (unit padł)
    const given = new Map((r.reqs ?? []).map((v) => [v.id, v]));
    for (const req of u.reqs) {
      const v = given.get(req.id);
      verdict(req, v ? { status: v.status, evidence: v.evidence, why: v.why } : s.status === "failed" ? { status: "unmet", why: s.why } : { status: "unconfirmed", why: "wykonawca nie oddał dowodu" }, u.milestone, u.id);
    }
    o.emit(s.status === "failed" ? "unit.failed" : "unit.completed", { id: u.id, stepId: u.id, name: u.name, milestone: u.milestone, status: s.status, ms, error: s.status === "failed" ? s.why : undefined, data: r.data });
    settleMilestone(u.milestone);
  };

  const launch = (u: PlanUnit) => {
    const s = us.get(u.id)!;
    s.status = "running";
    if (mStatus.get(u.milestone) === "pending") {
      mStatus.set(u.milestone, "active");
      o.emit("milestone.started", { id: u.milestone, title: g.milestones.get(u.milestone)!.title });
    }
    const dataIn: Record<string, DataValue> = {};
    for (const d of u.dataIn) dataIn[d] = data[d] ?? { text: "" };
    o.emit("unit.started", { id: u.id, stepId: u.id, name: u.name, kind: u.kind, milestone: u.milestone, args: u.args, dataIn: Object.keys(dataIn) });
    const t0 = Date.now();
    const p = (async () => {
      try {
        observe(u, await o.run(u, dataIn), Date.now() - t0);
      } catch (e) {
        observe(u, { ok: false, text: (e as Error).message, status: "failed" }, Date.now() - t0);
      } finally {
        running.delete(u.id);
      }
    })();
    running.set(u.id, p);
  };

  for (;;) {
    if (o.signal.aborted) {
      await Promise.allSettled(running.values());
      for (const u of plan.units) if (us.get(u.id)!.status === "pending") skip(u, "cancelled", "anulowane przez usera");
      break;
    }
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const u of plan.units) {
        if (us.get(u.id)!.status !== "pending") continue;
        const d = decide(u);
        if (d === "start") launch(u);
        if (d !== "wait") progressed = true;
      }
    }
    if (plan.units.every((u) => DONE.includes(us.get(u.id)!.status))) break;
    if (!running.size) throw new Error("plan utknął (brak unitów gotowych do startu)");
    await Promise.race(running.values());
  }
  for (const m of plan.milestones) settleMilestone(m.id);

  const milestones = plan.milestones.map((m) => ({ id: m.id, title: m.title, status: mStatus.get(m.id)!, ...(mReason.get(m.id) ? { reason: mReason.get(m.id) } : {}) }));
  const ev: ExecutionState["eval"] = o.signal.aborted
    ? "cancelled"
    : milestones.some((m) => m.status === "blocked")
      ? "clarify"
      : milestones.every((m) => m.status === "achieved" || m.status === "not_needed")
        ? "done"
        : "replan";
  const state: ExecutionState = { milestones, units: plan.units.map((u) => us.get(u.id)!), reqs: [...reqText.keys()].map((id) => verdicts.get(id)).filter((v): v is NonNullable<typeof v> => !!v), data, eval: ev };
  o.emit(ev === "done" ? "plan.completed" : "plan.failed", {
    kind: "milestones",
    eval: ev,
    milestones,
    units: state.units.map((s) => ({ id: s.id, name: s.name, status: s.status, reason: s.reason, ms: s.ms })),
    reqs: state.reqs.map((v) => ({ id: v.id, status: v.status })),
    ...(ev === "done" && unconfirmed(state).length ? { unconfirmed: unconfirmed(state).map((v) => v.id) } : {}),
  });
  return state;
}

// ───────── raport dla sima (observe → <nativeresult>) ─────────

const MARK: Record<string, string> = { met: "✓", unconfirmed: "?", unmet: "✗", blocked: "⛔" };
const EVAL_HINT: Record<ExecutionState["eval"], string> = {
  done: "EVALUATE: done — wszystkie milestone'y osiągnięte albo niepotrzebne. Odpowiedz userowi na podstawie wyników i danych.",
  replan: "EVALUATE: replan — coś się nie udało albo jest częściowe. Powiedz userowi, co jest, i jeśli ma sens, daj nowy plan TYLKO na brakujący kawałek (gotowe dane przekaż w celu albo w context).",
  clarify: "EVALUATE: clarify — coś jest zablokowane (logowanie, uprawnienia, brak informacji). Zapytaj usera, zamiast zgadywać.",
  cancelled: "EVALUATE: cancelled — user anulował. Powiedz krótko, co zdążyło się zrobić.",
};
const attr = (s: string) => s.replace(/"/g, "'").replace(/\s+/g, " ");

/** Wymagania „?” w osiągniętych milestone'ach — plan jest `done`, ale tego nikt nie potwierdził. */
export const unconfirmed = (state: ExecutionState) => state.reqs.filter((v) => v.status === "unconfirmed" && state.milestones.find((m) => m.id === v.milestone)?.status === "achieved");

export function milestoneReport(plan: MilestonePlan, state: ExecutionState): string {
  const unc = state.eval === "done" ? unconfirmed(state) : [];
  const out: string[] = [
    EVAL_HINT[state.eval] +
      (unc.length ? `\nNIEPOTWIERDZONE (?): ${unc.map((v) => `${v.id} — ${v.text}`).join("; ")}. Tego nikt nie sprawdził: nie podawaj jako pewnik, powiedz userowi jednym zdaniem, czego nie potwierdzono. Nie powtarzaj planu tylko po to, żeby to sprawdzić — chyba że od tego zależy odpowiedź.` : ""),
  ];
  for (const m of state.milestones) {
    const pm = plan.milestones.find((x) => x.id === m.id)!;
    const head = `<milestone id="${m.id}"${m.title ? ` title="${attr(m.title)}"` : ""} status="${m.status}"${m.reason ? ` reason="${attr(m.reason)}"` : ""}`;
    if (m.status === "not_needed") {
      out.push(`${head}/>`);
      continue;
    }
    const body: string[] = [];
    for (const id of pm.units) {
      const s = state.units.find((x) => x.id === id)!;
      const text = s.status === "skipped" ? (s.why ?? "pominięty") : (s.result?.text ?? s.why ?? "");
      body.push(`<unit id="${s.id}" name="${s.name}" status="${s.status}"${s.reason ? ` reason="${s.reason}"` : ""}${s.result?.status && s.result.status !== "ok" ? ` result="${s.result.status}"` : ""}>\n${text}\n</unit>`);
    }
    for (const v of state.reqs.filter((r) => r.milestone === m.id))
      body.push(`<req id="${v.id}" status="${v.status}">${MARK[v.status]} ${v.text}${v.evidence ? ` — dowód: ${v.evidence}` : ""}${v.why && v.status !== "met" ? ` — ${v.why}` : ""}</req>`);
    out.push(`${head}>\n${body.join("\n")}\n</milestone>`);
  }
  for (const [id, v] of Object.entries(state.data)) {
    const unitText = state.units.find((u) => u.id === v.by)?.result?.text;
    if (v.text === unitText) out.push(`<data id="${id}" by="${v.by}" same-as="wynik ${v.by}"/>`);
    else out.push(`<data id="${id}" by="${v.by}"${isEmptyData(v) ? ` empty="true"` : ""}>\n${v.text}\n</data>`);
  }
  return nativeResult("plan", out.join("\n\n"), { ok: String(state.eval === "done"), eval: state.eval });
}


// ── wspólne dla subagentów (run) ──

/**
 * Run wołany jako direct call (poza milestonem): <req>, <done_when> i <data> siedzą w treści tagu — wyciągamy je lexerem.
 * W milestonie to samo daje parser planu (ToolCallContext.unit), więc subagent bierze stamtąd.
 */
export function splitRunGoal(raw: string, tag = "run"): { goal: string; reqs: Requirement[]; dataOut: DataSlot[] } {
  const src = `<${tag}>${raw}</${tag}>`;
  const root = elements(lexXml(src))[0];
  if (!root) return { goal: raw.trim(), reqs: [], dataOut: [] };
  const kids = elements(root.children);
  const rq = kids.filter((c) => c.name === "req" || c.name === "done_when");
  // wymaganie bez id dostaje kolejne wolne rN — bez kolizji z jawnymi id
  const used = new Set(rq.map((c) => c.attrs.id).filter(Boolean));
  let n = 0;
  const next = () => {
    while (used.has(`r${++n}`));
    return `r${n}`;
  };
  const reqs = rq.map((c) => ({ id: c.attrs.id || next(), text: textOf(c), ...(["state", "action", "info"].includes(c.attrs.kind) ? { kind: c.attrs.kind as ReqKind } : {}) }));
  const dataOut = kids.filter((c) => c.name === "data").map((c) => ({ id: c.attrs.id || c.bare[0] || "", desc: textOf(c) })).filter((d) => d.id);
  return { goal: innerWithout(src, root, (c) => ["req", "done_when", "data"].includes(c.name)), reqs, dataOut };
}

/** Faza understand jako tekst dla wykonawcy: po co, stan docelowy, twarde granice, założenia. Bez pytań do usera — to nie jego sprawa. */
export function understandingBrief(u: TaskUnderstanding | undefined): string {
  if (!u) return "";
  const list = (t: string, xs: string[]) => (xs.length ? `${t}: ${xs.join("; ")}` : "");
  return [
    `PO CO (user): ${u.interpretation || u.intent}`,
    u.desiredOutcome ? `STAN DOCELOWY CAŁEGO ZADANIA: ${u.desiredOutcome}` : "",
    u.context ? `KONTEKST: ${u.context}` : "",
    list("NIE WOLNO", [...u.constraints, ...u.exclusions.map((x) => `wykluczone: ${x}`)]),
    list("WARTO", u.preferences),
    list("ZAŁOŻENIA (niepotwierdzone)", u.assumptions),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Kontekst dla subagenta z czterech źródeł, każde podpisane: atrybut context="…" od sima, faza understand tej tury,
 * dane z data-in (milestone) albo wyniki wcześniejszych kroków starego <plan>. To podpowiedź, nie instrukcja — przycięte.
 */
export function subagentContext(o: { own?: string; understanding?: TaskUnderstanding; dataIn?: Record<string, DataValue>; prior?: Record<string, ToolResult>; max?: number }): string {
  const max = o.max ?? 1500;
  const cut = (t: string) => (t.length > max ? `${t.slice(0, max)}…` : t);
  const dataIds = new Set(Object.keys(o.dataIn ?? {}));
  return [
    o.own?.trim() ? `— od sima (rozmowa):\n${cut(o.own.trim())}` : "",
    o.understanding ? `— zlecenie usera (faza understand):\n${understandingBrief(o.understanding)}` : "",
    ...Object.entries(o.dataIn ?? {}).map(([id, v]) => `— dane „${id}”:\n${cut(v.text)}`),
    // w milestonie runtime podaje data-in także jako priorResults — bez dubli
    ...Object.entries(o.prior ?? {}).filter(([id]) => !dataIds.has(id)).map(([id, r]) => `— krok ${id}:\n${cut(r.text)}`),
  ]
    .filter(Boolean)
    .join("\n\n");
}
