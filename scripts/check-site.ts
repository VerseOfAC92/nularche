// nularche.verseofac.com'u (site/) gerçek içerik güvenliği politikasıyla (scripts/site-headers.ts) başsız Chrome'da açar
// ve sağ alttaki Eidolon'u kullanıcı gibi sınar: balon açılır, soru yanıtlanır; site dili değişince karşılama,
// yanıtlar, bağlantılar, öneriler ve bütün etiketler o dile geçer, kullanıcının yazdığı soru aynen kalır (iki yönde);
// mobil genişlikte sayfa yatay taşmaz; CSP ihlali ve sayfa hatası yoktur. `npm run check:site` (CI).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { projectRoot } from "../packages/core/src/config.ts";
import { KNOWLEDGE, UI } from "./site/knowledge.ts";
import { SITE_CSP } from "./site-headers.ts";

const site = path.join(projectRoot(), "site");
const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", png: "image/png", woff2: "font/woff2" };
let passed = 0;
const check = (ok: boolean, label: string) => {
  assert.ok(ok, label);
  passed++;
  console.log(`✔ ${label}`);
};

const browser = await chromium.launch({ headless: true, ...(process.env.NULARCHE_CHROME ? { executablePath: process.env.NULARCHE_CHROME } : { channel: "chrome" }) });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const problems: string[] = [];
  page.on("console", (m) => (m.type() === "error" || /Content Security Policy/i.test(m.text())) && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.route("http://nularche.test/**", async (route) => {
    const rel = new URL(route.request().url()).pathname.replace(/^\/$/, "/index.html").slice(1);
    try {
      const body = await readFile(path.join(site, rel));
      await route.fulfill({ status: 200, body, headers: { "content-type": TYPES[rel.split(".").pop() ?? ""] ?? "application/octet-stream", "content-security-policy": SITE_CSP } });
    } catch {
      await route.fulfill({ status: 404, body: "" });
    }
  });
  // İngilizce başlar (kayıtlı dil yok, tarayıcı dili İngilizce).
  await page.goto("http://nularche.test/");
  await page.evaluate(() => localStorage.removeItem("nlc-lang"));
  await page.reload();
  await page.locator(".eid-fab").click();
  const msgs = (p: Page) => p.locator(".eid-msg p").allTextContents();
  check((await msgs(page))[0] === UI.en.greeting, "balon İngilizce karşılamayla açılıyor");
  await page.locator(".eid-input").fill("Can I encrypt my notes?");
  await page.locator(".eid-input").press("Enter");
  const enc = KNOWLEDGE.find((e) => e.id === "encryption")!;
  await page.locator(".eid-msg.eid p", { hasText: enc.en.a.slice(0, 30) }).waitFor({ timeout: 5000 });
  check(true, "İngilizce soru doğru yanıtı buluyor");
  const drawn = await page.locator(".eid-canvas").evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });
  check(drawn > 500, "hologram maske çiziliyor");

  // Dil → Türkçe: her şey Türkçe, kullanıcının sorusu aynen.
  await page.locator("[data-lang-toggle]").click();
  await page.waitForFunction(() => document.documentElement.lang === "tr");
  const tr = await msgs(page);
  check(tr[0] === UI.tr.greeting, "dil Türkçe olunca karşılama Türkçe");
  check(tr[1] === "Can I encrypt my notes?", "kullanıcının yazdığı soru değişmiyor");
  check(tr[2] === enc.tr.a, "önceki yanıt Türkçe yeniden yazılıyor");
  check((await page.locator(".eid-link").first().textContent()) === enc.link!.tr, "yanıt bağlantısı Türkçe");
  const chipTexts = await page.locator(".eid-chip").allTextContents();
  const trQs = new Set(KNOWLEDGE.map((e) => e.tr.q));
  check(chipTexts.length > 0 && chipTexts.every((c) => trQs.has(c)), "öneri çipleri Türkçe");
  check((await page.locator(".eid-input").getAttribute("placeholder")) === UI.tr.placeholder, "giriş alanı Türkçe");
  check((await page.locator(".eid-subtitle").textContent()) === UI.tr.subtitle && (await page.locator(".eid-note").textContent()) === UI.tr.note, "başlık ve not Türkçe");
  check((await page.locator(".eid-fab").getAttribute("aria-label")) === UI.tr.open, "maske düğmesinin erişilebilir adı Türkçe");
  check((await page.locator(".eid-listen").first().textContent())!.includes(UI.tr.listen), "Dinle düğmesi Türkçe");

  // Türkçe soru, sonra İngilizceye dönüş.
  await page.locator(".eid-input").fill("Ücretsiz mi?");
  await page.locator(".eid-input").press("Enter");
  const price = KNOWLEDGE.find((e) => e.id === "price")!;
  await page.locator(".eid-msg.eid p", { hasText: price.tr.a.slice(0, 20) }).waitFor({ timeout: 5000 });
  await page.locator("[data-lang-toggle]").click();
  await page.waitForFunction(() => document.documentElement.lang === "en");
  const en = await msgs(page);
  check(en[0] === UI.en.greeting && en[2] === enc.en.a && en[3] === "Ücretsiz mi?" && en[4] === price.en.a, "İngilizceye dönünce bütün sohbet İngilizce, sorular aynen");
  const enQs = new Set(KNOWLEDGE.map((e) => e.en.q));
  check((await page.locator(".eid-chip").allTextContents()).every((c) => enQs.has(c)), "öneri çipleri İngilizce");

  // Bilinmeyen soru yanıt uydurmaz.
  await page.locator(".eid-input").fill("What's the weather like today?");
  await page.locator(".eid-input").press("Enter");
  await page.locator(".eid-msg.eid p", { hasText: UI.en.unknown.slice(0, 20) }).waitFor({ timeout: 5000 });
  check(true, "bilinmeyen soruda README'ye yönlendiriyor");

  // Escape kapatır.
  await page.locator(".eid-input").press("Escape");
  check(await page.locator(".eid-panel").isHidden(), "Escape balonu kapatıyor");

  // Mobil: yatay taşma yok, balon ekrana sığar.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator(".eid-fab").click();
  const m = await page.evaluate(() => {
    const p = document.querySelector(".eid-panel")!.getBoundingClientRect();
    return { sw: document.documentElement.scrollWidth, w: innerWidth, l: p.left, r: p.right, t: p.top };
  });
  check(m.sw <= m.w && m.l >= 0 && m.r <= m.w && m.t >= 0, `mobilde taşma yok (${JSON.stringify(m)})`);

  check(problems.length === 0, `CSP ihlali ve sayfa hatası yok${problems.length ? `: ${problems.join(" | ")}` : ""}`);
} finally {
  await browser.close();
}
console.log(`Site: ${passed} denetim geçti.`);
