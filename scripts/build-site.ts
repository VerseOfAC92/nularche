// nularche.verseofac.com için statik site dosyalarını üretir: gizlilik sayfası PRIVACY.md'den, ana sayfadaki stil ve
// betik adreslerinin sürüm damgası, görseller
// docs/screenshots/site (README görsellerinin çerçevesiz kopyaları; bkz. scripts/frame-screenshots.ts) ve build/icon.png'den. Ana sayfa (site/index.html) elle yazılır. Üretilen dosyalar depoya
// işlenir; Cloudflare Pages `site/` klasörünü derleme yapmadan yayınlar. `--check` yalnızca güncel olup
// olmadıklarını denetler (CI).

import { headersFile } from "./site-headers.ts";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { Marked } from "marked";
import { projectRoot } from "../packages/core/src/config.ts";

const root = projectRoot();
const site = path.join(root, "site");
const check = process.argv.includes("--check");

/** Ana sayfadaki görseller: yayın adı → kaynak. */
export const SITE_IMAGES: Record<string, string> = {
  "assets/logo.png": "packages/web/public/logo.png",
  "assets/hero.png": "docs/screenshots/site/atrium-lavender.png",
  "assets/fonts/nularche-font.woff2": "packages/web/src/studio/fonts/nularche-font.woff2",
  "assets/security.png": "docs/screenshots/site/security-light.png",
  "assets/lectio.png": "docs/screenshots/site/lectio-light.png",
  "assets/codex.png": "docs/screenshots/site/codex-light.png",
  "assets/anamnesis.png": "docs/screenshots/site/anamnesis-light.png",
  "assets/organise.png": "docs/screenshots/site/archipelago-lavender.png",
  "assets/eidolon.png": "docs/screenshots/site/eidolon-dark.png",
  "assets/colloquium.png": "docs/screenshots/site/colloquium-dark.png",
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function privacyPage(markdown: string, css = "/assets/site.css"): string {
  const marked = new Marked({ gfm: true });
  const body = String(marked.parse(markdown, { async: false }));
  const updated = /\*Last updated: ([^*]+)\*/.exec(markdown)?.[1] ?? "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy Policy · Nularche</title>
<meta name="description" content="How Nularche handles your data, including Google Drive and Google Calendar. Last updated: ${esc(updated)}.">
<link rel="icon" href="/assets/logo.png">
<link rel="stylesheet" href="${css}">
</head>
<body class="doc">
<header class="bar"><a class="brand" href="/"><img src="/assets/logo.png" alt="" width="32" height="32"> Nularche</a><nav><a href="/">Home</a><a href="https://github.com/VerseOfAC92/nularche/releases/latest">Download</a></nav></header>
<main class="prose">
${body}
</main>
<footer class="foot"><p>© 2026 VerseOfAC · <a href="/">Nularche</a> · <a href="https://github.com/VerseOfAC92/nularche">Source code</a> · <a href="mailto:verseofac@gmail.com">verseofac@gmail.com</a></p></footer>
</body>
</html>
`;
}

/**
 * Önbellek: stil ve betik dosyalarının adresine içeriklerinin özeti eklenir (`site.css?v=…`). Dosya değişince adres de
 * değişir; siteyi daha önce açmış tarayıcılar eski dosyayı kullanmaz.
 */
const stamp = async (rel: string, data?: string) => `/${rel}?v=${createHash("sha256").update(data ?? (await readFile(path.join(site, rel)))).digest("hex").slice(0, 10)}`;

/** Sağ alttaki Eidolon: uygulamadaki çizim koduyla tek dosyada derlenir (scripts/site/eidolon-site.ts). */
const eidolon = await build({
  entryPoints: [path.join(root, "scripts/site/eidolon-site.ts")],
  bundle: true,
  write: false,
  minify: true,
  format: "iife",
  target: "es2020",
  legalComments: "none",
  logLevel: "silent",
});
const EIDOLON_JS = eidolon.outputFiles[0].text;
const CSS = await stamp("assets/site.css");
const JS = await stamp("assets/site.js");
const EID = await stamp("assets/eidolon.js", EIDOLON_JS);
const index = (await readFile(path.join(site, "index.html"), "utf8"))
  .replace(/\/assets\/site\.css(\?v=\w+)?/g, CSS)
  .replace(/\/assets\/site\.js(\?v=\w+)?/g, JS)
  .replace(/\/assets\/eidolon\.js(\?v=\w+)?/g, EID);

const outputs: [string, string | Buffer][] = [
  ["_headers", headersFile()],
  ["index.html", index],
  ["assets/eidolon.js", EIDOLON_JS],
  ["privacy/index.html", privacyPage(await readFile(path.join(root, "PRIVACY.md"), "utf8"), CSS)],
];
for (const [to, from] of Object.entries(SITE_IMAGES)) outputs.push([to, await readFile(path.join(root, from))]);

let stale = 0;
for (const [rel, data] of outputs) {
  const file = path.join(site, rel);
  const current = await readFile(file).catch(() => null);
  const same = current !== null && Buffer.compare(current, Buffer.isBuffer(data) ? data : Buffer.from(data)) === 0;
  if (same) continue;
  stale++;
  if (check) {
    console.error(`Güncel değil: site/${rel}`);
    continue;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
}
if (check && stale) {
  console.error("Siteyi güncellemek için: node scripts/build-site.ts");
  process.exit(1);
}
console.log(check ? "Site güncel." : `Site: ${stale} dosya yazıldı.`);
