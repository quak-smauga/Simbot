// ODPOWIEDŹ SIMA — limit tokenów i myślenie. Wartości startowe z env (QWE_CHAT_MAX_TOKENS / QWE_CHAT_THINKING), zmiana z UI
// (menu tokenów pod polem wiadomości) w settings["reply"], wspólna dla wszystkich rozmów. Czytane przy każdej odpowiedzi → bez restartu.
import { thinkingReserve, type LlmUsage, type ModelCaps, type SwitchableLlm } from "@qwe/core";
import type { Store } from "./store.js";

export const REPLY_SETTING = "reply";
export const REPLY_MIN = 100;
/** Model spoza listy: nie znamy jego limitu — tyle pozwala ustawić UI. */
const UNKNOWN_MAX_OUT = 128_000;

export interface ReplyConfig {
  maxTokens: number;
  thinking: boolean;
}
export interface ReplyView extends ReplyConfig {
  /** Najwyższy limit dla obecnego modelu rozmowy (bez zapasu na myślenie). */
  cap: number;
  /** Zapas na myślenie ponad limit. */
  reserve: number;
  /** Wartości z .env i czy UI je nadpisuje. */
  env: ReplyConfig;
  changed: boolean;
}
/** Dlaczego odpowiedź się urwała: limit odpowiedzi albo koniec kontekstu modelu (Ollama). */
export interface ReplyCut {
  limit: number;
  reason: "limit" | "context";
}
/** Zużycie ostatniego wywołania modelu: wejście z cache, wejście nowe (z zapisem do cache) i odpowiedź. */
export interface ReplyUsage {
  cache: number;
  fresh: number;
  output: number;
}

export class ReplySettings {
  constructor(
    private store: Pick<Store, "getSetting" | "setSetting">,
    private llm: Pick<SwitchableLlm, "caps">,
    private env: ReplyConfig,
  ) {}

  private saved(): Partial<ReplyConfig> {
    return this.store.getSetting<Partial<ReplyConfig> | null>(REPLY_SETTING, null) ?? {};
  }
  view(): ReplyView {
    const c: ReplyConfig = { ...this.env, ...this.saved() };
    const caps = this.llm.caps("chat");
    const reserve = caps.thinking === "none" ? 0 : thinkingReserve(caps.model, c.thinking);
    return { ...c, cap: Math.max(REPLY_MIN, (caps.maxOut ?? UNKNOWN_MAX_OUT) - reserve), reserve, env: this.env, changed: c.maxTokens !== this.env.maxTokens || c.thinking !== this.env.thinking };
  }
  /** Do wywołania modelu: limit przycięty do tego, co model przyjmie. */
  current(): ReplyConfig {
    const v = this.view();
    return { maxTokens: Math.min(v.maxTokens, v.cap), thinking: v.thinking };
  }
  /** Zmienia tylko podane pola; null = z powrotem wartość z env. */
  update(p: { maxTokens?: number | null; thinking?: boolean | null }): ReplyView {
    const next = this.saved();
    if (p.thinking === null) delete next.thinking;
    else if (p.thinking !== undefined) {
      if (typeof p.thinking !== "boolean") throw new Error("thinking: true albo false");
      next.thinking = p.thinking;
    }
    if (p.maxTokens === null) delete next.maxTokens;
    else if (p.maxTokens !== undefined) {
      if (!Number.isInteger(p.maxTokens) || p.maxTokens < REPLY_MIN) throw new Error(`limit odpowiedzi: liczba całkowita od ${REPLY_MIN}`);
      next.maxTokens = p.maxTokens;
    }
    this.store.setSetting(REPLY_SETTING, Object.keys(next).length ? next : null);
    return this.view();
  }
}

export const usageView = (u: LlmUsage): ReplyUsage | undefined => {
  const v = { cache: u.cacheRead ?? 0, fresh: u.input + (u.cacheWrite ?? 0), output: u.output };
  return v.cache + v.fresh + v.output ? v : undefined;
};
/** Ollama zgłasza „length” także wtedy, gdy skończył się kontekst, a nie limit — wtedy podnoszenie limitu nic nie da. */
export const cutOf = (stopReason: string | null, usage: LlmUsage, limit: number, caps?: ModelCaps): ReplyCut | undefined =>
  stopReason !== "max_tokens" ? undefined : { limit, reason: caps?.provider === "ollama" && usage.output < limit ? "context" : "limit" };
