// CAMERA — telefon jako oko simów. Osobny serwer HTTPS (własny certyfikat) na porcie QWE_CAM_PORT, widoczny w sieci
// lokalnej — reszta Simbota zostaje na 127.0.0.1. Wstaje dopiero, gdy user włączy kamerę w UI.
//   GET  /cam?t=<token>         strona na telefon: getUserMedia → co chwilę klatka JPEG
//   POST /cam/frame?t=<token>   surowy JPEG (ostatnia klatka trzymana w pamięci, nic nie nagrywamy)
// Po stronie Simbota (127.0.0.1, index.ts): GET/POST /api/camera, GET /api/camera/frame.
// Simy patrzą narzędziem <camera.look></camera.look> (lokalne, w chat serverze): świeża klatka → <data>/screenshots →
// model widzi ją w następnym kroku (ten sam tor co obrazy z wyników MCP: meta.shots).
import { execFileSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { nativeResult, newId, type NativeCall } from "@qwe/core";

export const CAMERA_TOOLS = new Set(["camera.look"]);
/** Opis narzędzia w prompcie systemowym (zawsze, jak files.*) — czy kamera jest teraz włączona, mówi kontekst rozmowy. */
export const CAMERA_USAGE = {
  usage: "<camera.look></camera.look> — spójrz przez kamerę telefonu usera: aktualna klatka trafi do Ciebie w następnym kroku",
  notes: "Działa tylko wtedy, gdy user włączył kamerę z telefonu (kontekst rozmowy mówi wtedy „Kamera jest włączona”). Każde spojrzenie to nowa, świeża klatka — patrz, gdy obraz jest potrzebny, nie zgaduj z pamięci.",
};
/** Linijka do kontekstu rozmowy — tylko gdy kamera jest włączona. */
export const CAMERA_PROMPT = "Kamera jest włączona: telefon usera nadaje obraz, możesz patrzeć narzędziem camera.look.";

const FRAME_MAX = 3 * 1024 * 1024;
/** Klatka starsza niż tyle = telefon przestał nadawać (uśpiony ekran, zamknięta karta). */
const STALE_MS = 5000;

export interface CameraStatus {
  on: boolean;
  /** Adres strony dla telefonu (z tokenem) — pierwszy adres w sieci lokalnej. */
  url: string | null;
  urls: string[];
  port: number;
  /** Kiedy przyszła ostatnia klatka (ms) i czy telefon nadal nadaje. */
  lastAt: number | null;
  live: boolean;
  error?: string;
}

const lanIps = () => Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i!.address);

export class Camera {
  private srv: Server | null = null;
  private token = "";
  private last: { buf: Buffer; at: number } | null = null;
  private waiters = new Set<() => void>();
  private error: string | undefined;
  private dir = "";
  private port = 3443;
  private page = "";
  private log: (level: "info" | "warn", message: string) => void = () => {};

  init(o: { dataDir: string; port: number; page: string; log: (level: "info" | "warn", message: string) => void }) {
    this.dir = join(o.dataDir, "camera");
    this.port = o.port;
    this.page = o.page;
    this.log = o.log;
  }

  get on() {
    return !!this.srv;
  }

  status(): CameraStatus {
    const urls = this.on ? lanIps().map((ip) => `https://${ip}:${this.port}/cam?t=${this.token}`) : [];
    const lastAt = this.last?.at ?? null;
    return { on: this.on, url: urls[0] ?? null, urls, port: this.port, lastAt, live: !!lastAt && Date.now() - lastAt < STALE_MS, error: this.error };
  }

  /** Certyfikat dla adresów tej maszyny (openssl jest w macOS); nowy, gdy zmienił się adres w sieci. */
  private cert(): { key: Buffer; cert: Buffer } {
    mkdirSync(this.dir, { recursive: true });
    const key = join(this.dir, "key.pem");
    const cert = join(this.dir, "cert.pem");
    const sanFile = join(this.dir, "san.txt");
    const san = ["DNS:localhost", `DNS:${hostname()}`, "IP:127.0.0.1", ...lanIps().map((ip) => `IP:${ip}`)].join(",");
    if (!existsSync(key) || !existsSync(cert) || !existsSync(sanFile) || readFileSync(sanFile, "utf8") !== san) {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "800", "-subj", "/CN=Simbot kamera", "-addext", `subjectAltName=${san}`], { stdio: "ignore" });
      writeFileSync(sanFile, san);
    }
    return { key: readFileSync(key), cert: readFileSync(cert) };
  }

  async start(): Promise<CameraStatus> {
    if (this.srv) return this.status();
    this.error = undefined;
    try {
      const tls = this.cert();
      this.token = randomBytes(9).toString("base64url");
      const srv = createServer(tls, (req, res) => void this.handle(req, res).catch(() => res.writeHead(500).end()));
      await new Promise<void>((ok, fail) => {
        srv.once("error", fail);
        srv.listen(this.port, "0.0.0.0", ok);
      });
      this.srv = srv;
      this.log("info", `[kamera] włączona: ${this.status().url ?? `port ${this.port} (brak adresu w sieci lokalnej)`}`);
    } catch (e) {
      const m = (e as NodeJS.ErrnoException).code === "EADDRINUSE" ? `port ${this.port} jest zajęty (zmień QWE_CAM_PORT)` : (e as NodeJS.ErrnoException).code === "ENOENT" ? "nie znalazłem openssl (potrzebny do certyfikatu)" : (e as Error).message;
      this.error = `Kamera nie wstała: ${m}`;
      this.log("warn", `[kamera] ${this.error}`);
    }
    return this.status();
  }

  stop(): CameraStatus {
    this.srv?.close();
    this.srv?.closeAllConnections();
    this.srv = null;
    this.last = null;
    this.token = "";
    for (const w of this.waiters) w();
    return this.status();
  }

  private allowed(url: URL) {
    const a = Buffer.from(url.searchParams.get("t") ?? "");
    const b = Buffer.from(this.token);
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "https://x");
    const text = (code: number, body: string) => res.writeHead(code, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(body);
    if (!this.allowed(url)) return text(403, "Zły albo stary adres. Zeskanuj kod z Simbota jeszcze raz.");
    if (req.method === "GET" && url.pathname === "/cam") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" });
      return void res.end(readFileSync(this.page));
    }
    if (req.method === "POST" && url.pathname === "/cam/frame") {
      const chunks: Buffer[] = [];
      let n = 0;
      for await (const c of req) {
        n += (c as Buffer).length;
        if (n > FRAME_MAX) return text(413, "klatka za duża");
        chunks.push(c as Buffer);
      }
      const buf = Buffer.concat(chunks);
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return text(400, "to nie JPEG");
      this.last = { buf, at: Date.now() };
      for (const w of this.waiters) w();
      this.waiters.clear();
      return text(200, "ok");
    }
    text(404, "nie ma takiej strony");
  }

  /** Ostatnia klatka (podgląd w UI). */
  frame(): { buf: Buffer; at: number } | null {
    return this.last;
  }

  /** Klatka zrobiona PO wywołaniu (żeby „po ruchu” znaczyło po ruchu); gdy telefon milczy — null po `timeoutMs`. */
  async fresh(timeoutMs = 4000): Promise<Buffer | null> {
    if (!this.on) return null;
    const since = Date.now();
    if (!(this.last && this.last.at >= since)) {
      await new Promise<void>((done) => {
        const t = setTimeout(() => { this.waiters.delete(w); done(); }, timeoutMs);
        const w = () => { clearTimeout(t); done(); };
        this.waiters.add(w);
      });
    }
    return this.last && this.last.at >= since ? this.last.buf : null;
  }
}

export const camera = new Camera();

/** camera.look — lokalne narzędzie simów. `shots` = id klatki w <data>/screenshots (model zobaczy ją w następnym kroku). */
export async function runCameraTool(call: NativeCall, o: { dataDir: string; vision: boolean }): Promise<{ text: string; shots?: string[] }> {
  const no = (why: string) => ({ text: nativeResult(call.name, why, { ok: "false" }) });
  if (!o.vision) return no("Ten model nie widzi obrazów — do kamery potrzebny jest model z vision.");
  if (!camera.on) return no("Kamera nie jest włączona. Poproś usera, żeby włączył ją w Simbocie (menu → Kamera z telefonu) i otworzył stronę kamery na telefonie.");
  const buf = await camera.fresh();
  if (!buf) return no("Kamera jest włączona, ale telefon nie przysłał klatki. Poproś usera, żeby sprawdził stronę kamery na telefonie (otwarta karta, ekran nie uśpiony).");
  const id = newId("shot");
  const dir = join(o.dataDir, "screenshots");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jpg`), buf);
  return { text: nativeResult(call.name, `Klatka z kamery (${new Date().toLocaleTimeString("pl-PL")}) — poniżej.`, { ok: "true" }), shots: [id] };
}
