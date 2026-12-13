// Web sürümünü uçtan uca, görünmez (headless) Chrome'da denetler: giriş penceresi, şifreli Origin için parola
// (yanlış ve doğru), notların Drive'dan belleğe inmesi, uygulama arayüzünün açılması, aynı Google oturumuyla Google
// Takvim'in kendiliğinden bağlanıp etkinliklerin Takvim ekranında görünmesi, web'de yapılan değişikliğin şifreli olarak
// Drive'a gitmesi ve hiçbir notun ağa ya da tarayıcı depolamasına yazılmaması. Google yerine sahte Drive ve Takvim
// kullanılır; derleme, service worker ve uygulama üretimdekiyle aynıdır. `--shots <klasör>` ekran görüntülerini kaydeder.

import { createServer, request as httpRequest, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { GoogleDrive } from "../../packages/core/src/drive-google.ts";
import { decryptFile, deriveKeys, keyCheck, newSalt, syncOrigin } from "../../packages/core/src/drive-sync.ts";
import { NodeStore } from "../../packages/core/src/node-store.ts";
import { startFakeDrive } from "../../packages/core/test/fake-drive.ts";
import { startFakeGoogleCalendar } from "../../packages/core/test/fake-google-calendar.ts";
import { buildWeb } from "../build-web.ts";
import { APP_HEADERS } from "../site-headers.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const shotsArg = process.argv.indexOf("--shots");
const shots = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;
const PASS = "mor dağlarda uzun bir yürüyüş";
const PASS_JS = PASS;

// 1. Masaüstü uygulaması gibi: şifreli kök ve bir not.
const fake = await startFakeDrive("deneme@example.com");
const cal = await startFakeGoogleCalendar("deneme@example.com");
// Sahte Gemini: model listesi ve her isteğe kısa bir metin cevap; gelen anahtar kaydedilir.
const geminiKeys: string[] = [];
const gemini: Server = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  geminiKeys.push(String(req.headers["x-goog-api-key"] ?? ""));
  res.setHeader("content-type", "application/json");
  if (req.url?.startsWith("/models?")) return res.end(JSON.stringify({ models: [{ name: "models/gemini-test-flash", supportedGenerationMethods: ["generateContent"] }] }));
  // Colloquium: bölüm dökümü ve notu toparlama (yapılandırılmış JSON).
  const reply = raw.includes("meeting recording")
    ? "[0:01] Ayşe: Webden döküm."
    : raw.includes("meeting note")
      ? JSON.stringify({ summary: "### Özet\n\n- Webden toparlandı", actions: [{ text: "Webden iş" }], email: { subject: "Web özeti", body: "Merhaba" } })
      : "Webden Gemini cevabı.";
  res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: reply }] }, finishReason: "STOP" }] }));
});
await new Promise<void>((r) => gemini.listen(0, "127.0.0.1", () => r()));
const geminiUrl = `http://127.0.0.1:${(gemini.address() as { port: number }).port}`;
const soon = Date.now() + 3600_000;
cal.events.set("t1", { id: "t1", etag: '"t1"', summary: "Takvim toplantısı", start: { dateTime: new Date(soon).toISOString() }, end: { dateTime: new Date(soon + 1800_000).toISOString() } });
const desk = await mkdtemp(path.join(tmpdir(), "nularche-desk-"));
const out = await mkdtemp(path.join(tmpdir(), "nularche-web-"));
const failures: string[] = [];
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? "✔" : "✘"} ${what}`);
  if (!ok) failures.push(what);
};
try {
  const d = new GoogleDrive({ clientId: "id", clientSecret: "s", refreshToken: "rt" }, { token: `${fake.url}/token`, api: `${fake.url}/drive/v3`, upload: `${fake.url}/upload/drive/v3` });
  const salt = newSalt();
  const keys = await deriveKeys(PASS, salt);
  const rootId = await d.createRoot("Nularche", { salt, check: keyCheck(keys) });
  const store = new NodeStore(desk);
  await store.ensureRoot();
  await store.create({ title: "Masaüstü planı", parentNodeId: null, body: "Bu not masaüstünde yazıldı. #plan" });
  await syncOrigin(desk, d, rootId, { host: "Masaüstü", keys });

  // 2. Web sürümünü sahte Drive girişiyle derle.
  await buildWeb(out, path.join(here, "web-e2e-entry.ts"));

  // 3. Sunucu: /app (tek sayfa), /fake → sahte Drive. /api ve /files ağa gelirse kaydedilir (gelmemeli).
  const network: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Sahte Google hizmetleri aynı kaynaktan (Drive: /fake, Takvim: /fakecal) sunulur.
    const target = url.pathname.startsWith("/fake/")
      ? { prefix: "/fake", base: fake.url }
      : url.pathname.startsWith("/fakecal/")
        ? { prefix: "/fakecal", base: cal.url }
        : url.pathname.startsWith("/fakegemini/")
          ? { prefix: "/fakegemini", base: geminiUrl }
          : null;
    if (target) {
      const to = new URL(target.base);
      const proxied = httpRequest({ host: to.hostname, port: to.port, method: req.method, path: url.pathname.slice(target.prefix.length) + url.search, headers: req.headers }, (r) => {
        const headers = { ...r.headers };
        if (headers.location) headers.location = headers.location.replace(target.base, `http://${req.headers.host}${target.prefix}`);
        res.writeHead(r.statusCode ?? 500, headers);
        r.pipe(res);
      });
      req.pipe(proxied);
      return;
    }
    if (url.pathname.startsWith("/app/")) {
      const rel = url.pathname.slice(5) || "index.html";
      const file = path.join(out, rel);
      try {
        if (!file.startsWith(out)) throw new Error("dışarı");
        const body = await readFile(file);
        const type = rel.endsWith(".js") ? "text/javascript" : rel.endsWith(".css") ? "text/css" : rel.endsWith(".png") ? "image/png" : rel.endsWith(".woff2") ? "font/woff2" : rel.endsWith(".html") ? "text/html" : "application/octet-stream";
        // Yayındaki /app başlıklarıyla (CSP dahil): kurallar uygulamayı ya da Google bağlantılarını engellememeli.
        res.writeHead(200, { "content-type": type, "cache-control": "no-store", ...Object.fromEntries(APP_HEADERS) });
        return res.end(body);
      } catch {
        if (!path.extname(rel)) {
          res.writeHead(200, { "content-type": "text/html" });
          return res.end(await readFile(path.join(out, "index.html")));
        }
      }
    }
    network.push(url.pathname);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://localhost:${(server.address() as { port: number }).port}`;

  const browser = await chromium.launch({ headless: true, ...(process.env.NULARCHE_CHROME ? { executablePath: process.env.NULARCHE_CHROME } : { channel: "chrome" }) });
  try {
    // Tek tarayıcı bağlamı: yeni sekmeler aynı depolamayı (IndexedDB) paylaşır, sekmenin oturum belleği ayrıdır.
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "tr-TR" });
    const page = await ctx.newPage();
    const errors: string[] = [];
    const csp: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => /Content Security Policy|Refused to (load|connect|execute|apply|frame)/i.test(m.text()) && csp.push(m.text()));
    await page.goto(`${base}/app/`);
    await page.waitForSelector(".nw-google");
    if (shots) await page.screenshot({ path: path.join(shots, "1-giris.png") });
    check(await page.locator(".nw-card h1").textContent() === "Nularche", "Nularche giriş penceresi görünüyor");
    await page.click(".nw-google");
    if (process.env.NULARCHE_DEBUG) page.on("console", (m) => console.log("console:", m.text()));
    page.on("crash", () => console.log("sayfa çöktü"));
    await page.waitForSelector(".nw-input, .nw-error", { timeout: 30_000 });
    const early = await page.$eval(".nw-error", (e) => e.textContent).catch(() => null);
    if (early) throw new Error(`giriş hatası: ${early}`);
    check((await page.locator(".nw-account").textContent()) === "deneme@example.com", "hesap adı gösteriliyor");
    if (shots) await page.screenshot({ path: path.join(shots, "2-parola.png") });
    await page.fill(".nw-input", "yanlış parola");
    await page.click(".nw-primary");
    await page.waitForSelector(".nw-error", { timeout: 30_000 });
    check(/yanlış/i.test((await page.locator(".nw-error").textContent()) ?? ""), "yanlış parola reddediliyor");
    await page.fill(".nw-input", PASS);
    await page.click(".nw-primary");
    await page.waitForSelector(".nw-shade", { state: "detached", timeout: 60_000 });
    await page.getByText("Masaüstü planı").first().waitFor({ timeout: 30_000 });
    check(true, "notlar çözülüp uygulama açıldı; masaüstündeki not görünüyor");
    const brand = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll("img")].filter((i) => i.src.endsWith("logo.png"));
      return { logos: imgs.length, broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).length, text: document.body.innerText };
    });
    check(brand.logos > 0 && brand.broken === 0, "logo yükleniyor");
    check(brand.text.includes("Origin · Nularche"), "Origin adı Drive'daki klasörün adı (Nularche)");
    if (shots) await page.screenshot({ path: path.join(shots, "3-uygulama.png") });

    // İkon seçicisi: işletim sisteminin çizebildiği bütün emojiler, kategoriler ve Türkçe arama.
    await page.getByText("Masaüstü planı").first().click();
    await page.getByRole("button", { name: "İkon ekle" }).click();
    const picker = page.getByTestId("emoji-picker");
    await picker.locator(".emoji-tabs").waitFor({ timeout: 20_000 });
    const emojiCount = await picker.locator(".emoji-list .emoji-grid button").count();
    check(emojiCount > 1000, `ikon seçicisi bütün emojileri gösteriyor (${emojiCount})`);
    check((await picker.locator(".emoji-tabs button").count()) === 9, "ikon seçicisinde dokuz kategori sekmesi var");
    await picker.locator(".emoji-search").fill("roket");
    check((await picker.locator(".emoji-grid button").first().textContent()) === "🚀", "Türkçe arama: \"roket\" 🚀 buluyor");
    await picker.locator(".emoji-search").press("Enter");
    await page.locator(".page-icon", { hasText: "🚀" }).waitFor({ timeout: 10_000 });
    check(await page.evaluate(async () => (await fetch("/api/nodes").then((r) => r.json())).nodes.some((n: { title: string; icon?: string }) => n.title === "Masaüstü planı" && n.icon === "🚀")), "seçilen emoji notun ikonu olarak kaydedildi");

    // Google Takvim: aynı oturumla kendiliğinden bağlandı, birincil takvim Takvim ekranında.
    const calStatus = await page.evaluate(async () => {
      const s = await window.nularcheWeb!.calendar.calendarStatus();
      return { google: s.accounts.google ?? null, links: s.links.map((l) => [l.provider, l.calendarId, l.dbId ?? null]) };
    });
    check(calStatus.google === "deneme@example.com", "Google Takvim hesabı girişle kendiliğinden bağlandı");
    check(calStatus.links.length === 1 && calStatus.links[0][0] === "google" && calStatus.links[0][1] === "deneme@example.com" && calStatus.links[0][2] === null, "birincil takvim görüntülemeye eklendi");
    await page.getByText("Takvim", { exact: true }).first().click();
    await page.getByText("Takvim toplantısı").first().waitFor({ timeout: 15_000 });
    check(true, "Google Takvim'deki etkinlik Takvim ekranında görünüyor");
    if (shots) await page.screenshot({ path: path.join(shots, "4-takvim.png") });
    const added = await page.evaluate(async () => {
      const c = window.nularcheWeb!.calendar;
      const view = (await c.calendarEvents()).calendars.find((v) => v.provider === "google")!;
      const start = Date.now() + 2 * 86_400_000;
      const r = await c.calendarEventSave(view.id, null, { title: "Webden etkinlik", when: { allDay: false, start, end: start + 3600_000 } });
      return r.ok;
    });
    check(added && [...cal.events.values()].some((e) => e.summary === "Webden etkinlik"), "web'den eklenen etkinlik Google Takvim'e yazıldı");

    // Ayarlar → Notlar ve Origin: Google Drive bağlı olarak görünür.
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByText("Notlar ve Origin", { exact: true }).first().click();
    const driveCard = page.getByTestId("web-drive");
    await driveCard.waitFor({ timeout: 10_000 });
    check(/deneme@example\.com/.test((await driveCard.textContent()) ?? "") && /Uçtan uca şifreli/.test((await driveCard.textContent()) ?? ""), "Ayarlar'da Google Drive bağlı ve şifreli görünüyor");
    if (shots) await page.screenshot({ path: path.join(shots, "5-ayarlar-drive.png") });
    await page.keyboard.press("Escape");

    // Nularche AI (Gemini): anahtar Ayarlar'da girilir, istek tarayıcıda işlenir, cevap pencerede görünür.
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Yapay zekâ" }).click();
    await page.getByPlaceholder(/Anahtarı buraya yapıştırın/).fill("AIza-web-test");
    await page.getByRole("button", { name: "Kaydet", exact: true }).click();
    await page.getByText("Otomatik mod açık", { exact: true }).waitFor({ timeout: 10_000 });
    check(geminiKeys.includes("AIza-web-test"), "Gemini anahtarı doğrulandı");
    if (shots) await page.screenshot({ path: path.join(shots, "6-yapay-zeka.png") });
    await page.keyboard.press("Escape");
    await page.getByText("Masaüstü planı").first().click();
    await page.locator(".claude-btn").click();
    await page.getByRole("button", { name: /Düzelt/ }).click();
    await page.getByText("Webden Gemini cevabı.").first().waitFor({ timeout: 20_000 });
    check(true, "Nularche AI isteği Gemini ile tarayıcıda işlendi ve cevap göründü");
    if (shots) await page.screenshot({ path: path.join(shots, "7-nularche-ai.png") });
    await page.locator(".nai-panel .icon-btn").last().click().catch(() => undefined);

    // 1.5: Eidolon, Hypomnema ve ses ayarları web'de de çalışır. Hafıza Origin'e (Drive'a eşitlenen) yazılır;
    // "yalnızca bu bilgisayarda" seçeneği web'de kapalıdır.
    check(await page.locator(".nai-eidolon canvas").count() === 1, "Eidolon sağ altta çiziliyor");
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Yapay zekâ" }).click();
    await page.getByTestId("voice-picker").waitFor({ timeout: 10_000 });
    check((await page.getByTestId("voice-picker").locator("button").count()) === 8, "ses seçicide sekiz Gemini sesi var");
    check((await page.getByTestId("voice-listen").count()) === 1, "anahtar girilince ses önizleme düğmesi görünüyor");
    await page.getByTestId("mem-text").fill("Cevapları madde madde severim");
    await page.getByTestId("mem-add").click();
    await page.getByTestId("mem-list").getByText("Cevapları madde madde severim").waitFor({ timeout: 10_000 });
    const memFile = await page.evaluate(async () => {
      const r = await fetch("/api/ai/memory");
      return r.ok ? ((await r.json()) as { location?: string; entries?: { text: string }[] }) : null;
    });
    check(!!memFile?.entries?.some((e) => e.text === "Cevapları madde madde severim") && memFile.location === "synced", "Hypomnema kaydı web'de Origin'e yazıldı");
    check(await page.getByRole("button", { name: "Yalnızca bu bilgisayarda" }).isDisabled(), "web'de yerel hafıza seçeneği kapalı");
    if (shots) await page.screenshot({ path: path.join(shots, "7b-hypomnema.png") });
    await page.keyboard.press("Escape");

    // Mnemon web'de: hatırlatıcı Origin'e (Drive'a eşitlenen dosyaya) yazılır ve Takvim'deki panelde görünür.
    await page.evaluate(async () => {
      await fetch("/api/reminders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Webden hatırlatıcı", due: Date.now() + 3_600_000 }) });
    });
    await page.getByText("Takvim", { exact: true }).first().click();
    await page.getByTestId("reminders-panel").getByText("Webden hatırlatıcı").waitFor({ timeout: 10_000 });
    check(true, "hatırlatıcı web'de oluşturuldu ve Takvim panelinde görünüyor");
    if (shots) await page.screenshot({ path: path.join(shots, "7c-mnemon.png") });

    // Colloquium web'de: toplantı notu Origin'e yazılır, sahte mikrofonla kaydedilir (bilgisayar sesi kapalı), bölüm
    // tarayıcıda Gemini ile yazıya dökülür ve not toparlanınca takip e-postası kartı görünür.
    const meetingId = await page.evaluate(async () => {
      const r = await fetch("/api/colloquium/meetings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Web toplantısı", start: Date.now(), lang: "tr" }) });
      return ((await r.json()) as { note: { id: string } }).note.id;
    });
    await page.evaluate((id) => (location.hash = id), meetingId);
    await page.getByTestId("col-bar").waitFor({ timeout: 10_000 });
    const sysBox = page.getByTestId("col-bar").locator("input[type=checkbox]");
    if (await sysBox.count()) await sysBox.uncheck();
    // Sistem mikrofon izni (macOS) beklemesin: yapay ses kaynağı.
    await page.evaluate(() => {
      (window as unknown as { nularcheTestMic: () => MediaStream }).nularcheTestMic = () => {
        const ac = new AudioContext();
        const osc = ac.createOscillator();
        const out = ac.createMediaStreamDestination();
        osc.connect(out);
        osc.start();
        return out.stream;
      };
    });
    await page.getByTestId("col-start").click();
    await page.getByTestId("col-privacy-ok").click();
    await page.getByTestId("col-stop").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(2500);
    await page.getByTestId("col-stop").click();
    await page.getByTestId("col-segments").getByText(/1\/1/).waitFor({ timeout: 30_000 });
    const tr = await page.evaluate(async (id) => {
      const n = (await (await fetch(`/api/nodes/${id}`)).json()) as { meeting: { transcript: string } };
      return ((await (await fetch(`/api/nodes/${n.meeting.transcript}`)).json()) as { body: string }).body;
    }, meetingId);
    check(tr.includes("**[0:01] Ayşe:** Webden döküm.") && /@\[audio\]\(\.\.\/\.\.\/Attachments\//.test(tr), "toplantı web'de kaydedildi ve bölüm yazıya döküldü");
    await page.getByTestId("nai-email").waitFor({ timeout: 20_000 });
    check(true, "toplantı notu web'de toparlandı (önizleme ve takip e-postası)");
    await page.locator(".nai-panel .icon-btn").last().click().catch(() => undefined);
    await page.getByTestId("col-transcript").click();
    const played = await page
      .waitForFunction(() => (document.querySelector(".audio-block audio") as HTMLAudioElement | null)?.readyState! >= 1, null, { timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
    check(played, "dökümdeki ses kaydı web'de yüklenip çalınabiliyor");
    await page.evaluate((id) => (location.hash = id), meetingId);
    if (shots) await page.screenshot({ path: path.join(shots, "7d-colloquium.png") });
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Toplantılar" }).click();
    await page.getByTestId("col-retention").waitFor({ timeout: 5000 });
    check((await page.getByText("Grapheus yalnızca masaüstü uygulamasında çalışır.").count()) === 1, "Ayarlar → Toplantılar web'de açılıyor (Grapheus yalnızca masaüstü)");
    await page.keyboard.press("Escape");

    // Web'de yeni not: arayüzün kullandığı API ile.
    const created = await page.evaluate(async () => {
      const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Web notu", parentNodeId: null, body: "tarayıcıda yazıldı" }) });
      return r.status;
    });
    check(created === 201, "web'de not oluşturuldu");
    const end = Date.now() + 15_000;
    let uploaded = false;
    while (!uploaded && Date.now() < end) {
      uploaded = [...fake.files.values()].some((f) => !f.trashed && f.name.endsWith(".nlce") && decryptFile(keys, new Uint8Array(f.data)).rel.endsWith(".md") && decryptFile(keys, new Uint8Array(f.data)).rel.includes("Web"));
      if (!uploaded) await new Promise((r) => setTimeout(r, 200));
    }
    check(uploaded, "yeni not şifreli olarak Drive'a gönderildi");
    check(![...fake.files.values()].some((f) => f.name.includes("Web notu") || f.data.toString("latin1").includes("tarayıcıda yazıldı")), "Drive'da not adı ve içeriği açık metin değil");
    const stored = await page.evaluate(async () => {
      const ls = Object.keys(localStorage).join(",");
      const values = Object.keys(localStorage).map((k) => localStorage.getItem(k) ?? "").join("\n") + document.cookie;
      const dbs = (await indexedDB.databases?.())?.length ?? 0;
      const caches = (await globalThis.caches?.keys())?.length ?? 0;
      return { ls, dbs, caches, values };
    });
    check(!stored.values.includes("AIza-web-test") && !stored.values.includes("web-token") && !stored.values.includes(PASS), "Gemini anahtarı, Google belirteci ve parola tarayıcı depolamasında ya da çerezde yok");
    check(stored.dbs === 0 && stored.caches === 0 && !/node|note|origin|key/i.test(stored.ls), `tarayıcı depolamasında not ya da anahtar yok (localStorage: ${stored.ls || "boş"})`);
    check(!network.some((p) => p.startsWith("/api/") || p.startsWith("/files/")), "hiçbir /api ya da /files isteği ağa gitmedi");
    check(errors.length === 0, `sayfada hata yok${errors.length ? `: ${errors.join("; ")}` : ""}`);
    check(csp.length === 0, `güvenlik kuralı (CSP) ihlali yok${csp.length ? `: ${csp.slice(0, 3).join(" | ")}` : ""}`);

    // Kilitle: bekleyen değişiklik gönderilir, bellek silinir, Nularche kilit ekranı gelir (Google'a yeniden girilmez).
    check(await page.getByTestId("web-session").isVisible(), "kenar çubuğunda Kilitle ve Çıkış düğmeleri var");
    await page.evaluate(async () => {
      await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Kilit öncesi", parentNodeId: null, body: "hemen kilitlendi" }) });
    });
    await page.getByTestId("web-session").getByText("Kilitle").click();
    await page.waitForSelector(".nw-lockscreen .nw-input", { timeout: 20_000 });
    check(true, "kilitleyince Nularche kilit ekranı geliyor (Google girişi istenmiyor)");
    if (shots) await page.screenshot({ path: path.join(shots, "8-kilit-ekrani.png") });
    const box = await page.evaluate(() => {
      const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const card = r(".nw-lockscreen");
      const input = r(".nw-lockscreen .nw-input");
      const button = r(".nw-lockscreen .nw-primary");
      return { cardMid: card.left + card.width / 2, input: [input.left, input.right], button: [button.left, button.right] };
    });
    const mid = (b: number[]) => (b[0] + b[1]) / 2;
    check(
      Math.abs(box.input[0] - box.button[0]) <= 1 && Math.abs(box.input[1] - box.button[1]) <= 1 && Math.abs(mid(box.input) - box.cardMid) <= 1,
      `kilit ekranında parola kutusu düğmeyle aynı genişlikte ve ortalı (kutu ${box.input.map(Math.round)}, düğme ${box.button.map(Math.round)})`,
    );
    check(
      [...fake.files.values()].some((f) => !f.trashed && f.name.endsWith(".nlce") && decryptFile(keys, new Uint8Array(f.data)).rel.includes("Kilit")),
      "kilitlemeden hemen önceki değişiklik Drive'a gönderildi",
    );
    check(await page.evaluate(() => !("nularcheWeb" in window)), "kilitliyken sayfada oturum ve not kalmadı");
    const held = await page.evaluate(() => Object.keys(sessionStorage).map((k) => sessionStorage.getItem(k) ?? "").join("\n"));
    check(!held.includes(PASS_JS) && !held.includes("Masaüstü planı"), "kilitliyken sekmede yalnızca erişim izni duruyor (parola ve not yok)");
    await page.fill(".nw-lockscreen .nw-input", "yanlış parola");
    await page.click(".nw-lockscreen .nw-primary");
    await page.waitForSelector(".nw-lockscreen .nw-error", { timeout: 30_000 });
    check(/yanlış/i.test((await page.locator(".nw-lockscreen .nw-error").textContent()) ?? ""), "kilit ekranında yanlış parola reddediliyor");
    await page.fill(".nw-lockscreen .nw-input", PASS_JS);
    await page.click(".nw-lockscreen .nw-primary");
    await page.getByText("Kilit öncesi").first().waitFor({ timeout: 60_000 });
    check(true, "parolayla kilit açıldı, notlar Google'a girmeden geri geldi");
    check(await page.evaluate(() => sessionStorage.length === 0), "kilit açılınca sekmede devredilen izin de kalmadı");

    // Crypta tam şifreleme: Ayarlar'dan bir Arche şifrelenir; Drive'a giden dosyalarda (Drive şifresi çözülse bile)
    // Arche'nin ve notlarının başlıkları, içerikleri ve ağaç yapısı okunamaz. Arche kapatılınca notları listeden kalkar,
    // parolayla açılınca geri gelir.
    await page.evaluate(async () => {
      const post = (body: unknown) => fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      const arche = await post({ title: "Gizli Defter", parentNodeId: null, body: "defterin gizli girişi" });
      const child = await post({ title: "Saklı Başlık", parentNodeId: arche.id, body: "saklı not içeriği" });
      await post({ title: "Derin Torun", parentNodeId: child.id, body: "torun içeriği" });
    });
    page.on("dialog", (d) => void d.accept());
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Güvenlik" }).click();
    const pick = page.getByTestId("arche-lock-pick");
    await pick.waitFor({ timeout: 20_000 });
    await page.waitForFunction(() => [...document.querySelectorAll("[data-testid=arche-lock-pick] option")].some((o) => o.textContent?.includes("Gizli Defter")), undefined, { timeout: 20_000 });
    await pick.selectOption({ label: "Gizli Defter" });
    const form = page.locator(".arche-lock-form");
    await form.locator("input").nth(0).fill("crypta parolası");
    await form.locator("input").nth(1).fill("crypta parolası");
    await form.locator("button[type=submit]").click();
    const row = page.getByTestId("arche-lock-row").first();
    await row.getByText("Gizli Defter").waitFor({ timeout: 60_000 });
    check(true, "Crypta: Arche ayarlardan şifrelendi ve açık görünüyor");
    await page.waitForTimeout(2500);
    const driveText = [...fake.files.values()]
      .filter((f) => !f.trashed && f.name.endsWith(".nlce"))
      .map((f) => {
        try {
          const { rel, data } = decryptFile(keys, new Uint8Array(f.data));
          return `${rel}\n${new TextDecoder().decode(data)}`;
        } catch {
          return "";
        }
      })
      .join("\n");
    const leaked = ["Gizli Defter", "Saklı Başlık", "Derin Torun", "defterin gizli", "saklı not", "torun içeriği", "Gizli-Defter"].filter((w) => driveText.includes(w));
    check(driveText.length > 0 && leaked.length === 0, `Crypta: Drive'a giden dosyalarda başlık, içerik ve ağaç okunamıyor${leaked.length ? `: ${leaked.join(", ")}` : ""}`);
    await row.getByRole("button", { name: "Kapat" }).click();
    await row.getByText("Şifreli Arche").waitFor({ timeout: 20_000 });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
    // Görünen yerler (bildirimler hariç: kullanıcının kendi işlemini onaylar ve kısa sürede kaybolur).
    const shown = (re: string) =>
      page.evaluate(
        (src) => [...document.querySelectorAll("body *")].filter((e) => e.children.length === 0 && !e.closest(".toast") && new RegExp(src).test(e.textContent ?? "")).length,
        re,
      );
    check((await shown("Saklı Başlık|Gizli Defter|Derin Torun")) === 0, "Crypta: kapalı Arche'nin başlıkları arayüzde görünmüyor");
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Güvenlik" }).click();
    const closedRow = page.getByTestId("arche-lock-row").first();
    await closedRow.getByRole("button", { name: "Aç" }).click();
    await closedRow.locator("input[type=password]").fill("crypta parolası");
    await closedRow.locator("button[type=submit]").click();
    await closedRow.getByText("Gizli Defter").waitFor({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => [...document.querySelectorAll("body *")].some((e) => e.children.length === 0 && !e.closest(".toast") && e.textContent === "Gizli Defter"),
      undefined,
      { timeout: 30_000 },
    );
    const tree = await page.evaluate(async () => {
      // Arayüzün kendi API katmanı (zarfları açan) ile ağaç: torun, alt notun altında.
      const r = await fetch("/api/nodes").then((x) => x.json());
      return r.nodes.filter((n: { sealed?: string }) => n.sealed).length;
    });
    check(tree === 3, `Crypta: parolayla açılınca Arche başlığıyla geri geldi; diskte 3 not mühürlü (${tree})`);

    // Sekme kapatılınca her şey gider: aynı tarayıcıda yeni sekme giriş penceresiyle açılır.
    const tab2 = await page.context().newPage();
    await tab2.goto(`${base}/app/`);
    await tab2.waitForSelector(".nw-google");
    check(!(await tab2.locator(".nw-lockscreen").count()), "güvenilmeyen tarayıcıda yeni sekme hiçbir şey hatırlamıyor (giriş penceresi)");
    await tab2.close();

    // Bu tarayıcıya güven: notların şifreli kopyası tarayıcıda; yeni sekmede kilit ekranından Drive beklenmeden açılır.
    await page.getByText("Ayarlar", { exact: true }).first().click();
    await page.getByRole("tab", { name: "Güvenlik" }).click();
    // Onay penceresinden ve şifreli kopya yazılınca işaretlenir (kontrollü kutu): tıkla ve oturumda güveni bekle.
    await page.getByTestId("web-trust").click();
    await page.waitForFunction(() => window.nularcheWeb?.trusted(), undefined, { timeout: 20_000 });
    await page.keyboard.press("Escape");
    await page.evaluate(async () => {
      await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Güven sonrası", parentNodeId: null, body: "yerel kopyada" }) });
    });
    await page.waitForTimeout(1500);
    const idb = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open("nularche-trusted");
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const all = await new Promise<{ id: string; data: ArrayBuffer }[]>((res) => {
        const r = db.transaction("files").objectStore("files").getAll();
        r.onsuccess = () => res(r.result);
      });
      db.close();
      const text = all.map((x) => new TextDecoder("latin1").decode(x.data) + x.id).join("");
      return { count: all.length, leaks: ["Masaüstü planı", "Güven sonrası", "yerel kopyada", "Masa"].some((w) => text.includes(w)) };
    });
    check(idb.count > 0 && !idb.leaks, `güvenilen kopya tarayıcıda şifreli (${idb.count} kayıt, adlar ve içerik okunamıyor)`);
    const tab3 = await page.context().newPage();
    const errors3: string[] = [];
    // Bu sekmenin Google Drive istekleri (sahte Drive /fake altında); ilk sekme kendi eşitlemesini sürdürür.
    const driveCalls: string[] = [];
    tab3.on("request", (r) => r.url().includes("/fake/") && driveCalls.push(r.url()));
    tab3.on("pageerror", (e) => errors3.push(e.message));
    await tab3.goto(`${base}/app/`);
    await tab3.waitForSelector(".nw-lockscreen .nw-input", { timeout: 20_000 });
    check(/güvenilir/.test((await tab3.locator(".nw-lockscreen").textContent()) ?? ""), "güvenilen tarayıcıda yeni sekme kilit ekranıyla açılıyor");
    await tab3.fill(".nw-lockscreen .nw-input", PASS_JS);
    await tab3.click(".nw-lockscreen .nw-primary");
    await tab3.getByText("Güven sonrası").first().waitFor({ timeout: 60_000 });
    check(true, "notlar Google Drive beklenmeden bu tarayıcıdaki kopyadan geldi");
    check(await tab3.locator(".nw-reauth").isVisible(), "Drive'ı bağlama çubuğu görünüyor");
    check((await tab3.evaluate(() => window.nularcheWeb!.driveConnected())) === false && driveCalls.length === 0, `Google'a bağlanmadan Drive'a hiç istek gitmedi${driveCalls.length ? `: ${driveCalls.length}` : ""}`);
    await tab3.locator(".nw-reauth button").click();
    await tab3.waitForFunction(() => window.nularcheWeb?.driveConnected() && window.nularcheWeb.driveStatus().state === "idle", undefined, { timeout: 30_000 });
    check(true, "Bağlan'a basınca Drive bağlandı ve eşitlendi");
    check(errors3.length === 0, `yeni sekmede hata yok${errors3.length ? `: ${errors3.join("; ")}` : ""}`);

    // Çıkış: güvenilen kopya da silinir.
    tab3.on("dialog", (d) => void d.accept());
    await tab3.getByTestId("web-session").getByText("Çıkış yap").click();
    await tab3.waitForSelector(".nw-google", { timeout: 20_000 });
    const left = await tab3.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
    check(!left.includes("nularche-trusted"), "çıkış yapınca bu tarayıcıdaki kopya silindi");
    await tab3.close();
  } finally {
    await browser.close();
    server.close();
  }
} finally {
  await fake.close();
  await cal.close();
  gemini.close();
  await rm(desk, { recursive: true, force: true });
  await rm(out, { recursive: true, force: true });
}
if (failures.length) process.exit(1);
console.log("Web sürümü uçtan uca çalışıyor.");
