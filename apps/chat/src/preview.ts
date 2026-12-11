// PODGLĄD — miejsce pracy terminala po HTTP, dla przeglądarki sima i usera.
//
// Serwer postawiony w kontenerze piaskownicy nie jest widoczny z hosta (kontener nie ma sieci), a przeglądarka sima
// otwiera tylko http(s). Dlatego pliki miejsca pracy (folder rozmowy albo własny folder usera) wystawia host:
//   http://127.0.0.1:<port>/<rozmowa>/<ścieżka>
// Osobny port = osobny origin: strona napisana przez sima nie dzieli originu z UI chatu.
// Tylko odczyt, tylko pliki statyczne, tylko loopback.
import { createServer, type Server } from "node:http";
import { existsSync, realpathSync, statSync } from "node:fs";
import { join, normalize, sep } from "node:path";
import { serveStatic } from "@qwe/core";
import { viewPlace, writePreview } from "@qwe/sandbox";

const LOCAL = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

export interface PreviewOpts {
  dataDir: string;
  port: number;
  /** Czy taka rozmowa istnieje — nie serwujemy niczego dla zmyślonych id. */
  known: (sid: string) => boolean;
  log?: (line: string) => void;
}

export function startPreview(o: PreviewOpts): Server {
  const plain = (res: import("node:http").ServerResponse, status: number, text: string) => void res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }).end(text);
  const srv = createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return plain(res, 405, "tylko odczyt");
    // strona z internetu nie może trafić tu przez własną nazwę wskazującą na 127.0.0.1
    if (!LOCAL.test(req.headers.host ?? "")) return plain(res, 403, "tylko z tego komputera");
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return plain(res, 400, "zły adres");
    }
    const m = /^\/([\w-]+)(\/.*)?$/.exec(path);
    if (!m || !o.known(m[1]!)) return plain(res, 404, "nie ma takiej rozmowy");
    if (m[2] === undefined) return void res.writeHead(302, { location: `/${m[1]}/` }).end();
    const root = viewPlace(o.dataDir, m[1]!).dir;
    if (!existsSync(root)) return plain(res, 404, "miejsce pracy jest puste");
    let rel = normalize(m[2]).replace(/^[/\\]+/, "");
    if (rel.split(/[/\\]/).includes("..")) return plain(res, 403, "poza miejscem pracy");
    let file = join(root, rel);
    try {
      if (statSync(file).isDirectory()) {
        // względne linki strony liczą się od folderu — adres folderu musi kończyć się ukośnikiem
        if (!path.endsWith("/")) return void res.writeHead(302, { location: `${path}/` }).end();
        rel = join(rel, "index.html");
        file = join(root, rel);
      }
      // dowiązanie wskazujące poza miejsce pracy (plik stworzony przez polecenie) nie wychodzi na świat
      const real = realpathSync(file);
      const realRoot = realpathSync(root);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) return plain(res, 403, "poza miejscem pracy");
    } catch {
      return plain(res, 404, `nie ma pliku: ${rel || "index.html"}`);
    }
    res.setHeader("x-content-type-options", "nosniff");
    serveStatic(root, res, rel, "no-store");
  });
  srv.on("error", (e: NodeJS.ErrnoException) => {
    // zajęty port (drugi Simbot) → bierzemy dowolny wolny; adres i tak idzie do sima z pliku
    if (e.code === "EADDRINUSE" && o.port !== 0) return void srv.listen(0, "127.0.0.1");
    o.log?.(`podgląd: wyłączony (${e.message})`);
    writePreview(o.dataDir, null);
  });
  srv.on("listening", () => {
    const a = srv.address();
    const port = typeof a === "object" && a ? a.port : o.port;
    writePreview(o.dataDir, `http://127.0.0.1:${port}`);
    o.log?.(`  podgląd plików terminala → http://127.0.0.1:${port}/<rozmowa>/`);
  });
  srv.listen(o.port, "127.0.0.1");
  return srv;
}
