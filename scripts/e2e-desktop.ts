// Masaüstü uygulamasının uçtan uca duman testi (Playwright + Electron).
// Sahte bir ev klasörü kullanır: gerçek Claude/ChatGPT/Gemini ayarlarına dokunmaz.
// Akış: ilk açılış sihirbazı → ChatGPT seç → Bağla (sahte ~/.codex/config.toml) → AI aracı
// MCP ile bağlanınca "✓ Bağlandı" bildirimi → Nularche AI penceresi.
// Kullanım: node scripts/e2e-desktop.ts [--shots <klasör>]
// Not: paketli uygulamada Electron fuse'ları (Node inspector kapalı) Playwright'ın bağlanmasını
// engellediği için test kaynak koddan çalıştırılır.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createServer } from "node:http";
import { _electron as electron } from "playwright-core";
import { projectRoot } from "../packages/core/src/config.ts";
import { addProperty, defaultDatabase, serializeDatabase } from "../packages/core/src/database.ts";
import { startFakeDrive } from "../packages/core/test/fake-drive.ts";

const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const root = projectRoot();
const work = await mkdtemp(path.join(tmpdir(), "nularche-e2e-"));
const home = path.join(work, "home");
const userData = path.join(work, "ud");
const origin = path.join(work, "origin");
const shots = arg("--shots");
await mkdir(path.join(userData, "config"), { recursive: true });
await mkdir(origin, { recursive: true });
await writeFile(path.join(userData, "config", "settings.json"), JSON.stringify({ originDir: origin }));
if (shots) await mkdir(shots, { recursive: true });

// Sahte Gemini sunucusu: model listesi + önce update_node çağrısı, sonra metin cevap.
let geminiCalls = 0;
const colloquiumCalls: string[] = [];
const systems: string[] = [];
const gemini = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  res.setHeader("content-type", "application/json");
  if (req.url?.startsWith("/models?")) {
    return res.end(
      JSON.stringify({
        models: [
          { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
          { name: "models/gemini-3.6-flash", supportedGenerationMethods: ["generateContent"] },
        ],
      }),
    );
  }
  // En yeni model sürekli "yüksek talep" (503) verir; Nularche eski modele geçmeli.
  if (req.url?.includes("gemini-3.8-flash")) {
    res.statusCode = 503;
    return res.end(JSON.stringify({ error: { message: "This model is currently experiencing high demand." } }));
  }
  const body = JSON.parse(raw);
  // Colloquium: bölüm dökümü ve notu toparlama (sayılmaz; yukarıdaki AI adımı yalnızca kendi çağrılarını sayar).
  const lastText: string = body.contents?.[0]?.parts?.at(-1)?.text ?? "";
  if (lastText.includes("Transcribe this dictation")) {
    colloquiumCalls.push("dictate");
    return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Yarın saat onda arayacağım." }] }, finishReason: "STOP" }] }));
  }
  if (lastText.includes("meeting recording")) {
    colloquiumCalls.push("segment");
    return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "[0:01] Ayşe: Bütçeyi onaylıyoruz." }] }, finishReason: "STOP" }] }));
  }
  if (lastText.includes("meeting note")) {
    colloquiumCalls.push("enhance");
    const json = { summary: "### Özet\n\n- Bütçe onaylandı (0:01)", actions: [{ text: "Teklifi gönder", owner: "Ayşe" }], email: { subject: "Toplantı özeti", body: "Merhaba, teşekkürler." } };
    return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(json) }] }, finishReason: "STOP" }] }));
  }
  if (lastText.includes("preparation brief")) {
    colloquiumCalls.push("brief");
    return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "### Hazırlık\n\n- Geçen sefer bütçe konuşuldu." }] }, finishReason: "STOP" }] }));
  }
  geminiCalls++;
  systems.push(body.systemInstruction?.parts?.[0]?.text ?? "");
  const text: string = body.contents[0].parts[0].text;
  if (body.contents.length === 1) {
    const id = /id: ([\w-]+), revision: (\w+)/.exec(text)!;
    return res.end(
      JSON.stringify({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                { functionCall: { name: "update_node", args: { node: id[1], body: "Gemini tarafından düzeltilmiş içerik", base_revision: id[2] } } },
              ],
            },
          },
        ],
      }),
    );
  }
  res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "İçeriği düzelttim." }] }, finishReason: "STOP" }] }));
});
await new Promise<void>((r) => gemini.listen(0, "127.0.0.1", () => r()));
const geminiUrl = `http://127.0.0.1:${(gemini.address() as { port: number }).port}`;

// Sahte iCloud CalDAV sunucusu: keşif, takvim listesi, etkinlik sorgusu, PUT/GET.
const calFiles = new Map<string, { ics: string; etag: string }>([
  [
    "/1/calendars/home/uzak.ics",
    { etag: '"u"', ics: "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:uzak\r\nSUMMARY:Takvimden gelen\r\nDTSTART;VALUE=DATE:20991120\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n" },
  ],
]);
const calAuth = `Basic ${Buffer.from("me@icloud.com:abcd-efgh-ijkl-mnop").toString("base64")}`;
const caldav = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.headers.authorization !== calAuth) return res.writeHead(401).end();
  const ok = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const ms = (inner: string) => res.writeHead(207, { "content-type": "application/xml" }).end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`);
  const url = req.url ?? "/";
  if (req.method === "PROPFIND" && url === "/") return ms(ok("/", "<d:current-user-principal><d:href>/1/principal/</d:href></d:current-user-principal>"));
  if (req.method === "PROPFIND" && url === "/1/principal/") return ms(ok(url, "<c:calendar-home-set><d:href>/1/calendars/</d:href></c:calendar-home-set>"));
  if (req.method === "PROPFIND") return ms(ok("/1/calendars/home/", "<d:displayname>Ev</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>"));
  if (req.method === "REPORT") {
    return ms([...calFiles].map(([h, f]) => ok(h, `<d:getetag>${f.etag}</d:getetag><c:calendar-data>${f.ics.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:calendar-data>`)).join(""));
  }
  const file = calFiles.get(url);
  if (req.method === "GET") return file ? res.writeHead(200, { etag: file.etag }).end(file.ics) : res.writeHead(404).end();
  if (req.method === "PUT") {
    const etag = `"${calFiles.size + 1}"`;
    calFiles.set(url, { ics: body, etag });
    return res.writeHead(201, { etag }).end();
  }
  res.writeHead(405).end();
});
await new Promise<void>((r) => caldav.listen(0, "127.0.0.1", () => r()));
const caldavUrl = `http://127.0.0.1:${(caldav.address() as { port: number }).port}/`;

// Google Drive ve Google girişi yerine sahte sunucu (tek tıkla bağlanma, yükleme, indirme).
const fakeDrive = await startFakeDrive("me@gmail.com");

const app = await electron.launch({
  executablePath: path.join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
  // Sistem dilinden bağımsız olsun: ilk açılış Türkçe, sonra Ayarlar'dan İngilizceye geçilir.
  args: [root, "--lang=tr"],
  env: { ...process.env, HOME: home, NULARCHE_USER_DATA: userData, NULARCHE_E2E: "1", NULARCHE_GEMINI_API: geminiUrl, NULARCHE_CALDAV: caldavUrl,
    NULARCHE_GOOGLE_AUTH: `${fakeDrive.url}/auth`, NULARCHE_GOOGLE_TOKEN: `${fakeDrive.url}/token`,
    NULARCHE_DRIVE_API: `${fakeDrive.url}/drive/v3`, NULARCHE_DRIVE_UPLOAD: `${fakeDrive.url}/upload/drive/v3` },
});
const page = await app.firstWindow();
app.process().stderr?.on("data", (d) => process.env.E2E_VERBOSE && process.stderr.write(d));
page.on("console", (m) => process.env.E2E_VERBOSE && m.type() === "error" && console.error("[sayfa]", m.text()));
page.on("pageerror", (e) => console.error("[sayfa hatası]", e.message, e.stack?.split("\n").slice(0, 4).join(" | ")));
const shot = async (name: string) => shots && (await page.screenshot({ path: path.join(shots, `${name}.png`) }));

try {
  await page.getByText("Nularche'ye hoş geldiniz").waitFor({ timeout: 20_000 });
  await shot("1-hosgeldiniz");
  await page.getByRole("button", { name: "İleri" }).click();
  // Depolama: sistem uyarısı yerine sihirbaz adımı; Google ile tek tıkla bağlanınca Origin Drive'a eşitlenir.
  await page.getByText("Notlarınız nerede saklansın?").waitFor();
  await page.locator('[data-testid="storage-local"]').waitFor();
  assert.equal(await page.locator('[data-testid="storage-local"].on').count(), 1, "varsayılan bu bilgisayar olmalı");
  await page.locator('[data-testid="storage-drive"] .google-btn').click();
  await page.locator('[data-testid="storage-drive"].on').waitFor({ timeout: 15_000 });
  const driveRoot = [...fakeDrive.files.values()].find((f) => f.appProperties.nularcheOrigin === "1");
  assert.ok(driveRoot && fakeDrive.byPath(driveRoot.id, ".nularche/origin.json"), "Origin Drive'a yüklenmedi");
  await shot("1a-depolama");
  // Eşitlemeyi kapat: dosyalar iki tarafta da kalır.
  page.once("dialog", (d) => void d.accept());
  await page.locator('[data-testid="storage-drive"] button', { hasText: "eşitlemesini kapat" }).click();
  await page.locator('[data-testid="storage-local"].on').waitFor({ timeout: 5_000 });
  assert.ok(fakeDrive.byPath(driveRoot.id, ".nularche/origin.json"), "Drive'daki dosyalar silinmemeli");
  await page.getByRole("button", { name: "İleri" }).click();
  // 2.0: Nularche dili adımı tüm adları ve anlamlarını gösterir.
  await page.locator(".onboarding .glossary").waitFor();
  for (const term of ["Origin", "Arche", "Codex", "Axis", "Mosaic", "Lore", "Marginalia", "Epoch", "Ark"]) {
    assert.ok(await page.locator(".onboarding .gloss-row dt", { hasText: term }).count(), `sözlükte yok: ${term}`);
  }
  assert.ok(!/obsidian/i.test(await page.locator("body").innerText()), "arayüzde Obsidian geçmemeli");
  await shot("1b-nularche-dili");
  await page.getByRole("button", { name: "İleri" }).click();
  await page.getByRole("button", { name: /ChatGPT/ }).click();
  await page.getByText("ChatGPT uygulamasını açın").waitFor();
  await shot("2-chatgpt-secildi");
  await page.locator(".ai-howto").scrollIntoViewIfNeeded();
  await page.getByText("Nasıl bağlanır ve nasıl kullanılır?").waitFor();
  await shot("2b-rehber");
  await page.getByRole("button", { name: "Bağla", exact: true }).click();
  await page.getByText("Bağlantı kurulu").waitFor({ timeout: 10_000 });
  const toml = await readFile(path.join(home, ".codex/config.toml"), "utf8");
  assert.match(toml, /\[mcp_servers\.nularche\]/);
  assert.match(toml, /NULARCHE_ORIGIN = ".*origin"/);
  await shot("3-baglanti-yazildi");

  // AI aracını taklit et: config.toml'daki komutla MCP sunucusunu başlatıp "codex" olarak bağlan.
  const entry = toml.match(/command = "(.*)"\nargs = \[ "(.*)" \]/);
  assert.ok(entry, toml);
  const client = new Client({ name: "codex-mcp-client", version: "1.0" });
  await client.connect(
    new StdioClientTransport({
      command: entry[1],
      args: [entry[2]],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NULARCHE_ORIGIN: origin } as Record<string, string>,
    }),
  );
  await page.getByText("ChatGPT bağlandı").first().waitFor({ timeout: 10_000 });
  await shot("4-baglandi");
  await page.getByRole("button", { name: "İleri" }).click();
  await page.getByRole("button", { name: "Başla" }).click();
  // Sihirbaz bitince AI paneli kendiliğinden açılmaz (karşılama ekranını kapatmaz); sağ alttaki Eidolon ile açılır.
  await page.locator(".nai-eidolon").click();
  await page.locator(".nai-panel").waitFor();
  await shot("5-nularche-ai");
  await client.close();

  // Otomatik mod: Gemini anahtarı → Nularche AI isteği arka planda işlenir, cevap pencerede görünür.
  await page.locator(".nai-panel .icon-btn").last().click(); // küçült
  await page.locator(".sidebar-foot .side-btn").last().click(); // Ayarlar
  // 2.0: ayarlar kategorilere ayrıldı.
  await page.getByRole("tab", { name: "Yapay zekâ" }).click();
  await page.getByPlaceholder(/Anahtarı buraya yapıştırın/).fill("AIza-test-anahtari");
  await page.getByRole("button", { name: "Kaydet", exact: true }).click();
  await page.getByText("Otomatik mod açık", { exact: true }).waitFor({ timeout: 10_000 });
  await shot("6-otomatik-mod");
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /Yeni Arche/ })
    .first()
    .click();
  // Uzun başlık kesilmemeli: alan satır kaydırıp büyümeli.
  const longTitle = "Microsoft Identity & Communication Infrastructure: ADFS, WAP, ADRMS, Skype for Business and Teams";
  await page.locator(".title-input .ProseMirror").fill(longTitle);
  const box = await page.locator(".title-input").evaluate((el: HTMLElement) => ({
    h: el.clientHeight,
    sh: el.scrollHeight,
    w: el.clientWidth,
    sw: el.scrollWidth,
    line: parseFloat(getComputedStyle(el).lineHeight),
  }));
  assert.ok(box.h > box.line * 1.5, `başlık alt satıra geçmedi: ${JSON.stringify(box)}`);
  assert.ok(box.sh <= box.h + 1 && box.sw <= box.w + 1, `başlık kesildi: ${JSON.stringify(box)}`);
  await shot("6b-uzun-baslik");
  await page.locator(".title-input .ProseMirror").fill("Test notu");
  await page.locator(".editor .ProseMirror").click();
  await page.keyboard.type("hatalı içerik");
  await page.waitForTimeout(1200);
  await page.locator(".claude-btn").click();
  await page.getByRole("button", { name: /Düzelt/ }).click();
  await page.getByText("İçeriği düzelttim.").waitFor({ timeout: 15_000 });
  // Düzenleme önce önizleme önerisidir: not değişmez; "Uygula" ile yazılır.
  await page.getByTestId("nai-apply").waitFor({ timeout: 10_000 });
  assert.match((await page.locator(".editor .ProseMirror").innerText()).trim(), /^hatalı içerik$/);
  // Bekleyen önizleme yazı alanının üstünde sabit durur; konuşma geçmişi kaysa da görünür kalır.
  await page.getByTestId("nai-pending").getByTestId("nai-apply").waitFor();
  assert.equal(await page.locator(".nai-body [data-testid=nai-apply]").count(), 0, "bekleyen önizleme geçmişin içinde kalmamalı");
  await page.locator(".nai-body").evaluate((el) => el.scrollTo({ top: 0 }));
  assert.ok(await page.getByTestId("nai-pending").isVisible(), "önizleme geçmiş kayınca da görünür olmalı");
  // Büyüt düğmesi pencereyi genişletir; tercih kalıcıdır, geri küçültülür.
  const small = (await page.getByTestId("nai-panel").boundingBox())!;
  await page.getByTestId("nai-size").click();
  await page.waitForTimeout(150);
  const big = (await page.getByTestId("nai-panel").boundingBox())!;
  assert.ok(big.width > small.width + 100 && big.height >= small.height, `pencere büyümedi: ${small.width}x${small.height} → ${big.width}x${big.height}`);
  await shot("6c-onizleme-buyuk");
  await page.getByTestId("nai-size").click();
  await page.getByTestId("nai-pending").getByTestId("nai-apply").click();
  await page.getByTestId("nai-pending").waitFor({ state: "detached", timeout: 10_000 });
  await page.locator(".editor .ProseMirror", { hasText: "Gemini tarafından düzeltilmiş içerik" }).waitFor({ timeout: 10_000 });
  await page.getByText("Gemini tarafından düzeltilmiş içerik").first().waitFor({ timeout: 10_000 });
  await page.getByText("gemini-3.6-flash", { exact: false }).first().waitFor({ timeout: 5_000 });
  assert.equal(geminiCalls, 2);
  await shot("7-otomatik-cevap");
  await page.locator(".nai-head").screenshot({ path: shots ? path.join(shots, "7b-baslik.png") : path.join(work, "baslik.png") });

  // Sohbet geçmişini temizle: onay penceresi kabul edilir, geçmiş boşalır, not değişmez.
  page.once("dialog", (d) => void d.accept());
  await page.getByTitle("Sohbet geçmişini temizle").click();
  await page.getByText("Merhaba! Bir Node açıp").waitFor({ timeout: 5_000 });
  await page.getByText("Gemini tarafından düzeltilmiş içerik").first().waitFor();
  await shot("8-gecmis-temizlendi");
  assert.match(systems.at(-1)!, /reply to the user in Turkish/);

  // Eidolon sürüklenir (4 px'den kısa hareket tıklamadır); sohbet balonu onu izler, konum kalıcıdır ve görüş
  // alanının dışına taşınamaz.
  const eid = page.locator(".nai-eidolon");
  const eb = (await eid.boundingBox())!;
  const pb = (await page.locator(".nai-panel").boundingBox())!;
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2);
  await page.mouse.down();
  await page.mouse.move(eb.x + eb.width / 2 - 300, eb.y + eb.height / 2 - 120, { steps: 8 });
  await page.mouse.up();
  const ea = (await eid.boundingBox())!;
  assert.ok(Math.abs(ea.x - (eb.x - 300)) < 3 && Math.abs(ea.y - (eb.y - 120)) < 3, `Eidolon sürüklenmedi: ${JSON.stringify({ eb, ea })}`);
  assert.ok(await page.locator(".nai-panel").count(), "sürükleme balonu kapattı (tıklama sayıldı)");
  const pa = (await page.locator(".nai-panel").boundingBox())!;
  assert.ok(pa.x !== pb.x || pa.y !== pb.y, `balon Eidolon'u izlemedi: ${JSON.stringify({ pb, pa })}`);
  assert.ok(await page.evaluate(() => localStorage.getItem("nlc-eidolon-pos")), "konum kaydedilmedi");
  await page.mouse.move(ea.x + ea.width / 2, ea.y + ea.height / 2);
  await page.mouse.down();
  await page.mouse.move(-500, -500, { steps: 4 });
  await page.mouse.up();
  const clamped = (await eid.boundingBox())!;
  assert.ok(clamped.x >= 0 && clamped.y >= 0, `Eidolon dışarı taştı: ${JSON.stringify(clamped)}`);
  const pc = (await page.locator(".nai-panel").boundingBox())!;
  const vp = page.viewportSize() ?? (await page.evaluate(() => ({ width: innerWidth, height: innerHeight })));
  assert.ok(pc.x >= 0 && pc.y >= 0 && pc.x + pc.width <= vp.width + 1 && pc.y + pc.height <= vp.height + 1, `balon dışarı taştı: ${JSON.stringify(pc)}`);
  await shot("9-surukle");
  // Eski yerine taşınır ve balon küçültülür (sonraki adımlar kenar çubuğunu kullanır).
  await page.mouse.move(clamped.x + clamped.width / 2, clamped.y + clamped.height / 2);
  await page.mouse.down();
  await page.mouse.move(eb.x + eb.width / 2, eb.y + eb.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.locator(".nai-panel .icon-btn").last().click();
  await page.locator(".nai-panel").waitFor({ state: "detached" });

  // YouTube: oynatıcı YouTube'un istediği yönlendiren bilgisini (yalnızca köken) alır (yoksa Hata 153); genişlik,
  // yaslama ve Scholion notun Markdown'ına yazılır; yapıştırılan bağlantı için seçim sorulur.
  const backTo = await page.evaluate(() => location.hash);
  const VID = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
  const vidNote = await page.evaluate(async (body) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Video notu", parentNodeId: null, body }) })).json()).id as string, `Giriş\n\n@[youtube](${VID}){width=50 align=left}\n\nYanına not.\n`);
  await page.evaluate((id) => (location.hash = id), vidNote);
  const frame = page.locator(".nl-video-node.w50.left iframe");
  await frame.waitFor({ timeout: 10_000 });
  assert.equal(await frame.getAttribute("referrerpolicy"), "strict-origin-when-cross-origin");
  assert.match((await frame.getAttribute("src")) ?? "", /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?enablejsapi=1&origin=http/);
  const bodyOf = (id: string) => page.evaluate(async (i) => (await (await fetch(`/api/nodes/${i}`)).json()).body as string, id);
  await page.locator(".nl-video").hover();
  await page.locator(".nl-video-tools button", { hasText: "75%" }).click();
  await page.waitForFunction(async (i) => ((await (await fetch(`/api/nodes/${i}`)).json()).body as string).includes("{width=75 align=left}"), vidNote, { timeout: 5000 });
  await page.locator(".nl-video").hover();
  await page.locator(".nl-video-tools button[title^='Scholion']").click();
  await page.locator(".page.has-video-side .nl-video-side iframe").waitFor({ timeout: 5000 });
  await page.waitForFunction(async (i) => ((await (await fetch(`/api/nodes/${i}`)).json()).body as string).includes("mode=note"), vidNote, { timeout: 5000 });
  await shot("16b-scholion");
  // Yapıştırma: tek başına YouTube bağlantısı → seçim penceresi → bağlantı olarak bırak.
  await page.locator(".editor .ProseMirror p", { hasText: "Yanına not." }).click();
  await page.keyboard.press("End");
  await page.evaluate((url) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", url);
    document.querySelector(".editor .ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  }, "https://youtu.be/aqz-KE-bpKQ");
  await page.locator(".choice-dialog").waitFor({ timeout: 5000 });
  await page.locator(".choice-dialog button", { hasText: "Bağlantı olarak bırak" }).click();
  await page.waitForFunction(async (i) => ((await (await fetch(`/api/nodes/${i}`)).json()).body as string).includes("](https://youtu.be/aqz-KE-bpKQ)"), vidNote, { timeout: 5000 });
  assert.equal((await bodyOf(vidNote)).match(/@\[youtube\]/g)?.length, 1, "bağlantı olarak bırakılınca gömülmedi");

  // Mnemon: Takvim'deki panelden hatırlatıcı oluşturulur, takvimde görünür, tamamlanır; zamanı geçmiş hatırlatıcıyı
  // ana süreçteki zamanlayıcı bildirir ve bu cihazda bildirildi olarak işaretler.
  await page.evaluate(() => (location.hash = "calendar"));
  await page.getByTestId("reminders-panel").waitFor({ timeout: 10_000 });
  await page.getByTestId("rem-new").click();
  await page.getByTestId("rem-title").fill("Raporu gönder");
  await page.getByTestId("rem-save").click();
  await page.getByTestId("reminders-panel").getByText("Raporu gönder").waitFor({ timeout: 5000 });
  await page.locator(".cal-chip", { hasText: "Raporu gönder" }).first().waitFor({ timeout: 5000 });
  const remFile = JSON.parse(await readFile(path.join(origin, ".nularche", "reminders.json"), "utf8"));
  assert.equal(remFile.reminders[0].title, "Raporu gönder");
  await shot("16c-mnemon");
  await page.getByTestId("reminders-panel").locator(".rem-row", { hasText: "Raporu gönder" }).locator(".rem-check").click();
  await page.getByTestId("reminders-panel").getByText(/Tamamlananlar \(1\)/).waitFor({ timeout: 5000 });
  const past = await page.evaluate(async () => (await (await fetch("/api/reminders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Geçmiş hatırlatıcı", due: Date.now() - 60_000 }) })).json()).id as string);
  await page.evaluate(() => (window as unknown as { nularche: { remindersChanged(): void } }).nularche.remindersChanged());
  const alertsFile = path.join(origin, ".nularche", "reminder-alerts.json");
  const deadline = Date.now() + 10_000;
  let alerted = false;
  while (!alerted && Date.now() < deadline) {
    alerted = await readFile(alertsFile, "utf8").then((t) => past in JSON.parse(t)).catch(() => false);
    if (!alerted) await page.waitForTimeout(300);
  }
  assert.ok(alerted, "zamanı geçen hatırlatıcı ana süreçte bildirilmedi");

  // Colloquium: Prodromos'tan toplantı notu (katılımcılar → kişi sayfaları), gizlilik bilgilendirmesi, sahte mikrofonla
  // kayıt, kayıt dışı işareti, bitirince son bölümün dökümü ve notun kendiliğinden toparlanması (önizleme → uygula),
  // takip e-postası kartı; Epode "/" menüsü; Grapheus kısayolu ana süreçte kaydedilir.
  const start = Date.now() + 8 * 60_000;
  await page.evaluate((st) => {
    const event = { id: "e2e-ev1", title: "Bütçe toplantısı", when: { allDay: false, start: st, end: st + 3_600_000 }, url: "https://meet.google.com/abc-defg-hij", attendees: [{ name: "Ben", email: "me@x.com", status: "accepted", self: true }, { name: "Ayşe Yılmaz", email: "ayse@x.com", status: "accepted" }] };
    window.dispatchEvent(new CustomEvent("nularche:prodromos", { detail: { event } }));
  }, start);
  await page.getByTestId("pro-dialog").waitFor({ timeout: 5000 });
  await page.getByTestId("pro-dialog").getByText("Ayşe Yılmaz").waitFor();
  await page.getByTestId("pro-open").click();
  await page.getByTestId("col-bar").waitFor({ timeout: 10_000 });
  const meetingId = await page.evaluate(() => location.hash.replace(/^#/, ""));
  const meeting = await page.evaluate(async (i) => (await (await fetch(`/api/nodes/${i}`)).json()) as { body: string; meeting: { transcript: string; attendees: { email: string }[] } }, meetingId);
  assert.ok(meeting.body.includes("[[Ayşe Yılmaz]]"), "katılımcı satırı yazılmadı");
  assert.deepEqual(meeting.meeting.attendees.map((a) => a.email), ["ayse@x.com"]);
  const all = await page.evaluate(async () => ((await (await fetch("/api/nodes")).json()) as { nodes: { title: string; person?: object; meeting?: { folder?: boolean } }[] }).nodes);
  assert.ok(all.some((n) => n.person && n.title === "Ayşe Yılmaz"), "kişi sayfası açılmadı");
  assert.ok(all.some((n) => n.title === "Toplantılar"), "Toplantılar Arche'si yok");
  // Bilgisayar sesi testte kapalı (ekran kaydı izni istenmesin).
  await page.getByTestId("col-bar").locator("input[type=checkbox]").uncheck();
  // Test Electron'unun sistem mikrofon izni yoktur (izin penceresi beklerdi): yapay ses kaynağı verilir.
  await page.evaluate(() => {
    (window as unknown as { nularcheTestMic: () => MediaStream }).nularcheTestMic = () => {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const out = ctx.createMediaStreamDestination();
      osc.connect(out);
      osc.start();
      return out.stream;
    };
  });
  await page.getByTestId("col-start").click();
  await page.getByTestId("col-privacy-ok").click();
  await page.getByTestId("col-pause").waitFor({ timeout: 10_000 }).catch(async (e) => {
    console.error("Colloquium çubuğu:", await page.getByTestId("col-bar").innerText());
    throw e;
  });
  await page.waitForTimeout(2200);
  await page.getByTestId("col-offrecord").click();
  await page.getByTestId("col-resume").click();
  await page.waitForTimeout(800);
  await shot("16d-colloquium");
  await page.getByTestId("col-stop").click();
  await page.getByTestId("col-segments").getByText(/1\/1/).waitFor({ timeout: 20_000 });
  const transcript = await bodyOf(meeting.meeting.transcript);
  assert.ok(transcript.includes("**[0:01] Ayşe:** Bütçeyi onaylıyoruz."), `döküm yazılmadı: ${transcript}`);
  assert.ok(transcript.includes("Kayıt dışı ·") && /@\[audio\]\(\.\.\/\.\.\/Attachments\//.test(transcript), "kayıt dışı işareti ya da ses satırı yok");
  // Kayıt bitince not kendiliğinden toparlanır: Eidolon önizlemesi, hatırlatıcı önerisi ve takip e-postası.
  await page.getByTestId("nai-email").waitFor({ timeout: 20_000 });
  assert.ok(colloquiumCalls.includes("segment") && colloquiumCalls.includes("enhance"), `Colloquium çağrıları: ${colloquiumCalls}`);
  await page.getByTestId("nai-proposal").filter({ hasText: "Bütçe toplantısı" }).getByTestId("nai-apply").click();
  await page.waitForFunction(async (i) => ((await (await fetch(`/api/nodes/${i}`)).json()).body as string).startsWith("> [!eidolon]"), meetingId, { timeout: 5000 });
  await page.locator(".ProseMirror div[data-callout][data-type='eidolon']").waitFor({ timeout: 5000 });
  await shot("16e-toparlanmis");
  // Epode: "/" ile kayıtlı istekler listelenir.
  await page.locator(".nai-input textarea").fill("/Karar");
  await page.getByTestId("nai-slash").getByText("Kararlar ve sorumlular").waitFor({ timeout: 3000 });
  await page.locator(".nai-input textarea").fill("");
  await page.locator(".nai-panel .icon-btn").last().click();
  // Döküm: bölümün ses kaydı dökümün içinde çalınabilir (bağlantı dökümün konumuna göre çözülür).
  await page.getByTestId("col-transcript").click();
  const audio = page.locator(".audio-block audio").first();
  await audio.waitFor({ timeout: 10_000 });
  await page.waitForFunction(() => (document.querySelector(".audio-block audio") as HTMLAudioElement | null)?.readyState! >= 1, null, { timeout: 10_000 }).catch(async (e) => {
    console.error("Döküm ses kaydı yüklenmedi:", await audio.getAttribute("src"));
    throw e;
  });
  await shot("16f-dokum-ses");
  // Grapheus: kısayol ana süreçte kaydedilir ve bırakılır.
  const gra = await page.evaluate(() => (window as unknown as { nularche: { grapheusConfigure(c: object): Promise<{ ok: boolean }> } }).nularche.grapheusConfigure({ enabled: true, shortcut: "Alt+Shift+F9", clean: true, paste: false, keepHistory: false }));
  assert.equal(gra.ok, true);
  // Dikte: ses ana sürece gider, metin panoya yazılır ve sonuç pencerede gösterilmek üzere döner (yapıştırma kapalı).
  await page.evaluate(() => (window as unknown as { nularche: { grapheusConfigure(c: object): Promise<{ ok: boolean }> } }).nularche.grapheusConfigure({ enabled: true, shortcut: "Alt+Shift+F9", clean: true, paste: false, keepHistory: true }));
  const dictated = await page.evaluate(async () => {
    const ac = new AudioContext();
    const dest = ac.createMediaStreamDestination();
    const osc = ac.createOscillator();
    osc.connect(dest);
    osc.start();
    const mr = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus" });
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => chunks.push(e.data);
    mr.start();
    await new Promise((r) => setTimeout(r, 900));
    await new Promise<void>((r) => ((mr.onstop = () => r()), mr.stop()));
    const blob = new Blob(chunks, { type: "audio/webm" });
    const b64 = await new Promise<string>((r) => {
      const fr = new FileReader();
      fr.onload = () => r(String(fr.result).split(",")[1]);
      fr.readAsDataURL(blob);
    });
    const n = (window as unknown as { nularche: { grapheusAudio(d: string, m: string): Promise<{ outcome: string; message?: string }>; grapheusHistory(): Promise<{ text: string }[]> } }).nularche;
    const res = await n.grapheusAudio(b64, "audio/webm");
    return { res, history: (await n.grapheusHistory()).map((h) => h.text) };
  });
  assert.equal(dictated.res.outcome, "copied", JSON.stringify(dictated));
  assert.match(dictated.res.message ?? "", /Panoya kopyalandı/);
  assert.equal(dictated.history[0], "Yarın saat onda arayacağım.");
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "Yarın saat onda arayacağım.");
  // Yapıştırma açık ama macOS Erişilebilirlik izni yoksa: metin panoda kalır, neden ve ayar düğmesi döner.
  if (process.platform === "darwin" && !(await app.evaluate(({ systemPreferences }) => systemPreferences.isTrustedAccessibilityClient(false)))) {
    await page.evaluate(() => (window as unknown as { nularche: { grapheusConfigure(c: object): Promise<{ ok: boolean }> } }).nularche.grapheusConfigure({ enabled: true, shortcut: "Alt+Shift+F9", clean: true, paste: true, keepHistory: false }));
    const noAccess = await page.evaluate(async () => {
      const ac = new AudioContext();
      const dest = ac.createMediaStreamDestination();
      const osc = ac.createOscillator();
      osc.connect(dest);
      osc.start();
      const mr = new MediaRecorder(dest.stream, { mimeType: "audio/webm;codecs=opus" });
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => chunks.push(e.data);
      mr.start();
      await new Promise((r) => setTimeout(r, 700));
      await new Promise<void>((r) => ((mr.onstop = () => r()), mr.stop()));
      const b64 = await new Promise<string>((r) => {
        const fr = new FileReader();
        fr.onload = () => r(String(fr.result).split(",")[1]);
        fr.readAsDataURL(new Blob(chunks, { type: "audio/webm" }));
      });
      return (window as unknown as { nularche: { grapheusAudio(d: string, m: string): Promise<{ outcome: string; message?: string; action?: string }> } }).nularche.grapheusAudio(b64, "audio/webm");
    });
    assert.equal(noAccess.outcome, "copied", JSON.stringify(noAccess));
    assert.equal(noAccess.action, "accessibility");
    assert.match(noAccess.message ?? "", /Erişilebilirlik izni/);
  }
  // Ayarlar: kısayol alanı kayıt sırasında genel kısayolu bırakır, yeni birleşimi kaydeder.
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("tab", { name: "Toplantılar" }).click();
  const registered = (k: string) => app.evaluate(({ globalShortcut }, key) => globalShortcut.isRegistered(key), k);
  const recordShortcut = async (combo: string, shown: string) => {
    await page.getByTestId("gra-shortcut").click();
    await page.getByTestId("gra-shortcut").getByText("Tuşlara basın…").waitFor({ timeout: 3000 });
    await page.keyboard.press(combo);
    await page.getByTestId("gra-shortcut").getByText(shown).waitFor({ timeout: 3000 });
  };
  // Kapalıyken kısayol yalnızca kaydedilir; açınca o kısayol alınır.
  await recordShortcut("Alt+Shift+F9", "F9");
  await page.getByTestId("gra-enabled").check();
  for (let i = 0; i < 30 && !(await registered("Alt+Shift+F9")); i++) await page.waitForTimeout(100);
  assert.equal(await registered("Alt+Shift+F9"), true, "Grapheus açılınca kısayol alınmadı");
  // Yeni kısayol kaydedilirken eski kısayol bırakılır (basılan tuşlar dikteyi başlatmaz), sonra yenisi alınır.
  await page.getByTestId("gra-shortcut").click();
  await page.getByTestId("gra-shortcut").getByText("Tuşlara basın…").waitFor({ timeout: 3000 });
  assert.equal(await registered("Alt+Shift+F9"), false, "kayıt sırasında eski kısayol bırakılmadı");
  await page.keyboard.press("KeyA");
  await page.getByTestId("gra-shortcut").getByText("⌘, ⌃, ⌥ ya da ⇧ ile birlikte bir tuşa basın…").waitFor({ timeout: 3000 });
  await page.keyboard.press("Alt+Shift+F8");
  await page.getByTestId("gra-shortcut").getByText("F8").waitFor({ timeout: 3000 });
  for (let i = 0; i < 30 && !(await registered("Alt+Shift+F8")); i++) await page.waitForTimeout(100);
  assert.equal(await registered("Alt+Shift+F8"), true, "yeni kısayol kaydedilmedi");
  assert.equal(await registered("Alt+Shift+F9"), false, "eski kısayol bırakılmadı");
  await page.getByTestId("gra-enabled").uncheck();
  for (let i = 0; i < 30 && (await registered("Alt+Shift+F8")); i++) await page.waitForTimeout(100);
  assert.equal(await registered("Alt+Shift+F8"), false, "Grapheus kapatılınca kısayol bırakılmadı");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as unknown as { nularche: { grapheusConfigure(c: object): Promise<{ ok: boolean }> } }).nularche.grapheusConfigure({ enabled: false, shortcut: "Alt+Shift+F9" }));
  await page.evaluate((h) => (location.hash = h), backTo);
  await page.locator(".editor .ProseMirror").first().waitFor({ timeout: 10_000 });

  // PDF olarak kaydet: yalnızca not basılır (pencere çubuğu sayfalara basılıp satırları örtmez), sayfa numarası vardır.
  {
    const items = Array.from({ length: 45 }, (_v, i) => `${i + 1}. Madde ${String(i + 1).padStart(2, "0")}: ${"uzun bir açıklama cümlesi ".repeat(4)}\n   - alt madde ${i + 1}`).join("\n");
    const pdfNote = await page.evaluate(async (body) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "PDF denemesi", parentNodeId: null, body }) })).json()).id as string, items);
    await page.evaluate((h) => (location.hash = h), pdfNote);
    await page.locator(".editor .ProseMirror").first().getByText("Madde 45:", { exact: false }).first().waitFor({ timeout: 10_000 });
    const pdfPath = path.join(home, "PDF denemesi.pdf");
    await app.evaluate(({ dialog }, file) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as typeof dialog.showSaveDialog;
    }, pdfPath);
    const saved = await page.evaluate(() => (window as unknown as { nularche: { printPdf(t: string): Promise<string | null> } }).nularche.printPdf("PDF denemesi"));
    assert.equal(saved, pdfPath);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const pdf = await getDocument({ data: new Uint8Array(await readFile(pdfPath)), verbosity: 0 }).promise;
    assert.ok(pdf.numPages >= 2, `PDF tek sayfa: ${pdf.numPages}`);
    const pages: string[][] = [];
    for (let i = 1; i <= pdf.numPages; i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map((it) => ("str" in it ? it.str.trim() : "")).filter(Boolean));
    for (const [i, words] of pages.entries()) {
      assert.ok(!words.includes("Nularche"), `pencere çubuğu ${i + 1}. sayfaya basıldı`);
      assert.ok(words.includes(`${i + 1} / ${pdf.numPages}`) || words.join(" ").includes(`${i + 1} / ${pdf.numPages}`), `${i + 1}. sayfada sayfa numarası yok`);
    }
    const all = pages.flat().join(" ");
    for (let i = 1; i <= 45; i++) assert.ok(all.includes(`Madde ${String(i).padStart(2, "0")}`), `PDF'te Madde ${i} yok`);
  }

  // Dil: Ayarlar → English; arayüz, kayıtlı ayar ve yapay zekâ cevap dili İngilizceye geçer.
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("tab", { name: "Görünüm" }).click();
  await page.getByRole("button", { name: "English", exact: true }).click();
  await page.getByRole("heading", { name: "Settings" }).waitFor({ timeout: 5_000 });
  await page.getByRole("heading", { name: "Appearance" }).waitFor();
  await shot("10-settings-en");
  await page.waitForTimeout(300);
  const saved = JSON.parse(await readFile(path.join(userData, "config", "settings.json"), "utf8"));
  assert.equal(saved.language, "en");
  await page.getByRole("button", { name: "Close" }).first().click();
  await page.locator(".nai-eidolon").click();
  await page.getByPlaceholder("What should Gemini do?").fill("Fix this note");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".nai-reply").length >= 1, undefined, { timeout: 15_000 });
  await page.getByRole("button", { name: /Fix/ }).first().waitFor();
  await page.waitForTimeout(500);
  assert.match(systems.at(-1)!, /reply to the user in English/);
  await shot("11-nai-en");

  // Tema: varsayılan "sistem" ve işletim sisteminin koyu/açık temasını anında izler; seçim ayarlara kaydedilir.
  const themeNow = () => page.evaluate(() => document.documentElement.dataset.theme);
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.locator(".sidebar-foot .side-btn").last().click();
  assert.equal(await page.locator(".segmented button.on").first().textContent(), "System (automatic)");
  await page.getByRole("button", { name: "Light", exact: true }).click();
  assert.equal(await themeNow(), "light");
  await shot("12-light");
  await page.waitForTimeout(300);
  assert.equal(JSON.parse(await readFile(path.join(userData, "config", "settings.json"), "utf8")).theme, "light");
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await themeNow(), "light", "elle seçilen tema sistem değişince bozulmamalı");
  await page.getByRole("button", { name: "System (automatic)", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.getByRole("button", { name: "Close" }).first().click();

  // Şablon galerisi: hazır "Görev panosu" şablonu veritabanı olarak oluşur; pano ve satırlar görünür.
  await page.locator(".side-btn", { hasText: "Templates" }).click();
  await page.locator(".tpl-card", { hasText: "Task board" }).click();
  await page.locator(".db .board-card").first().waitFor({ timeout: 10_000 });
  assert.equal(await page.locator(".title-input").textContent(), "Task board");
  assert.ok((await page.locator(".db .board-card").count()) >= 2);
  // Yeni satır ekle ve tablo görünümünde durumunu seç.
  await page.locator(".db-tab", { hasText: "Table" }).click();
  await page.locator(".db-new-row").first().click();
  await page.locator(".title-cell input").first().fill("E2E satırı");
  await page.keyboard.press("Enter");
  await page.locator(".row-title", { hasText: "E2E satırı" }).waitFor({ timeout: 5_000 });
  await shot("13-veritabani");

  // Çöp: veritabanını sil, Çöp'te gör, geri getir. (Nularche AI penceresi menüyü örtmesin diye küçültülür.)
  if (await page.locator(".nai-panel").count()) await page.locator(".nai-panel .icon-btn").last().click();
  page.once("dialog", (d) => void d.accept());
  await page.locator(".topbar .icon-btn[title=\"More\"], .topbar .icon-btn[title=\"Diğer\"]").click();
  await page.locator(".menu-pop button.danger").click();
  await page.locator(".side-btn", { hasText: "Trash" }).click();
  await page.locator(".trash-row", { hasText: "Task board" }).waitFor({ timeout: 5_000 });
  assert.match((await page.locator(".trash-row", { hasText: "Task board" }).textContent()) ?? "", /subpages/);
  await shot("14-cop");
  await page.locator(".trash-row", { hasText: "Task board" }).getByRole("button", { name: /Restore/ }).click();
  await page.locator(".trash-page .empty-state").waitFor({ timeout: 5_000 });
  const restored = await page.evaluate(async () => (await (await fetch("/api/nodes")).json()).nodes.filter((n: { title: string }) => n.title === "Task board" || n.title === "E2E satırı").map((n: { path: string }) => n.path));
  assert.equal(restored.length, 2, `geri gelenler: ${restored}`);

  // 1.5: uygulama menüsü Biçim ve Görüntü menülerini içerir.
  const menus = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label) ?? []);
  assert.ok(menus.includes("Format") && menus.includes("View"), `menüler: ${menus}`);

  // 1.5: manzara arka planı açıkken satırlar 1.0'daki gibi pencere genişliğine uyar.
  const note = await page.evaluate(async () => {
    const res = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Genişlik", parentNodeId: null, body: "Uzun bir paragraf. ".repeat(60) }) });
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "scene", id: "lavender" }, writingBgEverywhere: true }) });
    return (await res.json()).id as string;
  });
  await page.evaluate((id) => (location.hash = id), note);
  await page.reload();
  await page.locator(".main.has-bg .editor .ProseMirror").waitFor({ timeout: 10_000 });
  // Prooimion: günün ilk açılışında sorulur (önceki oturumda sohbet açılınca ertelenmişti). Kart içeriği kadar yer
  // kaplar ve sorusu okunur; "Bugün değil" denince yeniden yüklemede bir daha sorulmaz.
  const proo = page.getByTestId("prooimion");
  await proo.waitFor({ timeout: 10_000 });
  const pbox = (await proo.boundingBox())!;
  assert.ok(pbox.height < 220, `Prooimion kartı çok uzun: ${pbox.height}`);
  const askColor = await proo.locator(".proo-ask p").evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).opacity]);
  assert.equal(askColor[1], "1", `soru soluk: ${askColor}`);
  // Lavanta arka planda kenar açıktır: kart zemini açık, soru koyu renkte olmalı (koyu temada da).
  assert.equal(askColor[0], "rgb(31, 35, 40)", `soru rengi zeminle uyumsuz: ${askColor}`);
  await shot("14b-prooimion");
  await proo.getByRole("button", { name: "Bugün değil" }).click();
  await proo.waitFor({ state: "detached" });
  await page.reload();
  await page.locator(".main.has-bg .editor .ProseMirror").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  assert.equal(await page.getByTestId("prooimion").count(), 0, "Prooimion aynı gün yeniden soruldu");
  const pageWidth = async (w: number) => {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 860), w);
    await page.waitForTimeout(400);
    return page.evaluate(() => document.querySelector(".page")!.getBoundingClientRect().width);
  };
  const wide = await pageWidth(1500);
  const narrow = await pageWidth(1000);
  assert.ok(wide - narrow > 400, `sayfa pencereyle genişlemedi: ${wide} → ${narrow}`);
  await shot("15-manzara");
  // 2.0: cam efektli sayfada "/" menüsü imlecin yanında açılır (bulanıklık açılır pencereleri kaydırmamalı).
  await page.locator(".editor .ProseMirror").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  const slash = page.locator(".pop.suggest");
  await slash.waitFor({ timeout: 5_000 });
  const caret = await page.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
  const sb0 = (await slash.boundingBox())!;
  // Menü imlecin hemen altında ya da (pencerenin altına yakınsa) hemen üstünde açılır.
  const below = sb0.y >= caret.top - 4 && sb0.y - caret.bottom < 60;
  const above = sb0.y + sb0.height <= caret.bottom + 4 && caret.top - (sb0.y + sb0.height) < 60;
  assert.ok(Math.abs(sb0.x - caret.left) < 80 && (below || above), `/ menüsü yanlış yerde: ${JSON.stringify({ sb0, caret })}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");

  // 1.5: odak modu ⇧⌘F ile açılır, sayfa yine pencereye uyar; Esc ile kapanır.
  await page.locator(".editor .ProseMirror").click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+F" : "Control+Shift+F");
  await page.locator(".app.focus-mode").waitFor({ timeout: 5_000 });
  await page.waitForTimeout(800);
  const focusWidth = await page.evaluate(() => [document.querySelector(".page")!.getBoundingClientRect().width, innerWidth]);
  assert.ok(focusWidth[0] > focusWidth[1] - 120, `odak modunda satır genişliği pencereye uymadı: ${focusWidth}`);
  await shot("16-odak");
  await page.keyboard.press("Escape");
  await page.locator(".app.focus-mode").waitFor({ state: "detached", timeout: 5_000 });

  // Kapak eklenir, sonra tamamen kaldırılır: hem ekrandan hem dosyadan gider.
  await page.locator(".page-meta-actions button", { hasText: /cover|Kapak/i }).click({ force: true });
  await page.locator(".cover").waitFor({ timeout: 5_000 });
  await page.locator(".cover").hover();
  await page.locator(".cover-actions button", { hasText: /^(Remove|Kaldır)$/ }).click();
  await page.locator(".cover").waitFor({ state: "detached", timeout: 5_000 });
  await page.waitForTimeout(500);
  const coverAfter = await page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}`)).json()).cover ?? null, note);
  assert.equal(coverAfter, null, "kapak dosyadan kaldırılmadı");

  // Bağlantılı notlar: wiki bağlantısı, matematik ve kutu çizilir; dosya açılıp kaydedilince bozulmaz.
  await page.evaluate(() => fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBgEverywhere: false }) }));
  const linkedBody = "Bkz. [[Genişlik]] ve [[Yok]]. $e^{i\\pi}+1=0$\n\n> [!info] Başlık\n> içerik\n\nDipnot[^1]\n\n[^1]: açıklama\n";
  const obs = await page.evaluate(async (body) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Bağlantılı not", parentNodeId: null, body }) })).json()).id as string, linkedBody);
  await page.evaluate((id) => (location.hash = id), obs);
  await page.locator(".ProseMirror .wiki-link").first().waitFor({ timeout: 10_000 });
  assert.equal(await page.locator(".ProseMirror .wiki-link.unresolved").count(), 1);
  assert.ok(await page.locator(".ProseMirror .katex").count(), "matematik çizilmedi");
  await page.locator(".editor .ProseMirror").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ek");
  await page.waitForTimeout(1500);
  const obsSaved = await page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}`)).json()).body as string, obs);
  for (const part of ["[[Genişlik]]", "[[Yok]]", "$e^{i\\pi}+1=0$", "> [!info] Başlık", "[^1]: açıklama"]) assert.ok(obsSaved.includes(part), `kaydedilen notta bozuldu: ${part}\n${obsSaved}`);

  // Takvim eşitleme: Ayarlar'dan Apple (iCloud) hesabı bağlanır, veritabanı araç çubuğundan takvime bağlanır,
  // satır etkinlik olur ve takvimdeki etkinlik satır olur.
  const { db: calDb, property: dateProp } = addProperty(defaultDatabase({ tags: "Etiketler", status: "Durum", todo: "Yapılacak", doing: "Sürüyor", done: "Bitti", table: "Tablo", board: "Pano" }), { name: "Tarih", type: "date" });
  const post = (b: unknown) => page.evaluate(async (b) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json()).id as string, b);
  const dbId = await post({ title: "Ajanda", parentNodeId: null, fields: { database: serializeDatabase(calDb) } });
  await post({ title: "Nularche'den etkinlik", parentNodeId: dbId, fields: { props: { [dateProp.id]: "2099-11-03T10:00" } } });
  await page.evaluate((id) => (location.hash = id), dbId);
  await page.getByTitle(/Takvimle eşitle|Sync with calendar/).click();
  await page.getByText(/Önce Ayarlar|First connect an account/).waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("tab", { name: /^(Takvim|Calendar)$/ }).click();
  await page.getByRole("button", { name: /Apple Takvim \(iCloud\) bağla|Connect Apple Calendar \(iCloud\)/ }).click();
  await page.getByPlaceholder(/Apple Kimliği|Apple ID/).fill("me@icloud.com");
  await page.getByPlaceholder(/Uygulamaya özel parola|App-specific password/).fill(" abcd-efgh-ijkl-mnop ");
  await page.locator('[data-testid="cal-apple"] button.primary').click();
  await page.locator('[data-testid="cal-apple"] .pill', { hasText: "me@icloud.com" }).waitFor({ timeout: 10_000 });
  await shot("18-takvim-ayarlar");
  await page.keyboard.press("Escape");
  await page.getByTitle(/Takvimle eşitle|Sync with calendar/).click();
  await page.waitForFunction(() => (document.querySelector(".cal-panel select") as HTMLSelectElement | null)?.value.endsWith("/1/calendars/home/"), null, { timeout: 10_000 });
  await page.locator(".cal-panel button.primary").click();
  await page.locator(".cal-panel .cal-link", { hasText: "Ev" }).waitFor({ timeout: 15_000 });
  await shot("19-takvim-veritabani");
  const pushed = [...calFiles.values()].find((f) => f.ics.includes("SUMMARY:Nularche'den etkinlik"));
  assert.ok(pushed, "satır takvime gönderilmedi");
  assert.match(pushed.ics, /DTSTART:20991103T\d{6}Z/);
  const pulled = await page.evaluate(async (id) => ((await (await fetch("/api/nodes")).json()).nodes as { title: string; parentNodeId: string; props?: Record<string, unknown> }[]).filter((n) => n.parentNodeId === id), dbId);
  assert.deepEqual(pulled.find((n) => n.title === "Takvimden gelen")?.props, { [dateProp.id]: "2099-11-20" }, "etkinlik satır olmadı");
  await page.keyboard.press("Escape");
  await page.locator(".db", { hasText: "Takvimden gelen" }).waitFor({ timeout: 5_000 });
  const calState = JSON.parse(await readFile(path.join(origin, ".nularche", "calendar.json"), "utf8"));
  assert.equal(Object.keys(calState.links[0].items).length, 2);
  assert.equal(await page.evaluate(async () => (await (window as any).nularche.calendarStatus()).syncing), false, "eşitleme bittikten sonra durum temizlenmedi");
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("button", { name: /Şimdi eşitle|Sync now/ }).click();
  await page.getByText(/Takvimler eşitlendi|Calendars synced/).waitFor({ timeout: 10_000 });
  await page.keyboard.press("Escape");

  // Komut paleti açılıp kapanır (yeni Chromium'da scrollIntoView Promise döndürür; arayüz çökmemeli), sonra grafik açılır.
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(`${mod}+Shift+P`);
  await page.locator(".picker input").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".picker").waitFor({ state: "detached" });
  assert.ok(await page.locator(".sidebar").count(), "palet kapanınca arayüz çöktü");
  await page.keyboard.press(`${mod}+Shift+P`);
  const uiLang = await page.evaluate(() => document.documentElement.lang);
  await page.locator(".picker input").fill(uiLang === "tr" ? "grafik görünümü" : "graph view");
  await page.locator(".picker .results button.active", { hasText: uiLang === "tr" ? "Grafik görünümü" : "Graph view" }).first().waitFor();
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.locator(".graph-canvas").waitFor({ timeout: 5_000 });
  await shot("17-grafik");
  // Hızlı geçiş: takma adla bulur.
  await page.keyboard.press(`${mod}+O`);
  await page.locator(".picker input").fill("bağlantılı");
  await page.locator(".picker .results button", { hasText: "Bağlantılı not" }).first().waitFor();
  await page.keyboard.press("Enter");
  await page.locator(".title-input").waitFor();
  assert.equal(await page.locator(".title-input").textContent(), "Bağlantılı not");
  // Sekmeler: yeni sekme açılır, sekme çubuğu görünür, sekme kapanınca çubuk gizlenir ve önceki sayfa kalır.
  await page.keyboard.press(`${mod}+Alt+T`);
  await page.locator(".tab-bar .tab").nth(1).waitFor({ timeout: 5_000 });
  await page.keyboard.press(`${mod}+Alt+W`);
  await page.locator(".tab-bar").waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await page.locator(".title-input").textContent(), "Bağlantılı not");
  // 2.0: gizli kenar çubuğu üzerine gelince açılır; New Writing Project menüsü tam görünür, menüdeyken panel açık
  // kalır ve menüden Tabula oluşturulur. Tabula'da kalemle çizim ve yapışkan not kaydedilir.
  await page.evaluate(async () => {
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "scene", id: "night" }, writingBgEverywhere: true, sidebarMini: true }) });
  });
  await page.reload();
  await page.locator(".sidebar.peek").waitFor({ state: "attached", timeout: 10_000 });
  await page.mouse.move(700, 500);
  await page.locator(".titlebar .sidebar-toggle, .sidebar-toggle.floating").first().hover();
  await page.locator(".sidebar.peek.open").waitFor({ timeout: 5_000 });
  const projectBtn = page.locator(".sidebar.peek .side-btn", { hasText: /New Writing Project|Yeni yazma projesi/ });
  await projectBtn.hover();
  await projectBtn.click();
  const projectMenu = page.locator(".project-menu");
  await projectMenu.waitFor({ timeout: 5_000 });
  const mb = (await projectMenu.boundingBox())!;
  const sideBox = (await page.locator(".sidebar.peek").boundingBox())!;
  assert.ok(mb.x >= sideBox.x + sideBox.width - 2 && mb.width > 150 && mb.height > 150, `menü kırpıldı: ${JSON.stringify({ mb, sideBox })}`);
  assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".project-menu"), [mb.x + mb.width / 2, mb.y + mb.height / 2]), "menü görünmüyor");
  const tabulaItem = projectMenu.locator("button", { hasText: "Tabula" });
  await tabulaItem.hover();
  await page.waitForTimeout(600);
  assert.equal(await page.locator(".sidebar.peek.open").count(), 1, "panel menüdeyken kapandı");
  await shot("20-gizli-kenar-menu");
  await tabulaItem.click();
  const board = page.locator(".wb-svg");
  await board.waitFor({ timeout: 10_000 });
  await page.mouse.move(900, 600);
  await page.waitForTimeout(500);
  assert.equal(await page.locator(".sidebar.peek.open").count(), 0, "panel kapanmadı");
  const bb = (await board.boundingBox())!;
  await page.getByRole("button", { name: /^(Pen|Kalem)$/ }).click();
  await page.mouse.move(bb.x + 200, bb.y + 250);
  await page.mouse.down();
  for (let i = 0; i < 15; i++) await page.mouse.move(bb.x + 200 + i * 10, bb.y + 250 + Math.sin(i / 2) * 25);
  await page.mouse.up();
  await page.getByRole("button", { name: /^(Sticky note|Yapışkan not)$/ }).click();
  await page.mouse.click(bb.x + 600, bb.y + 250);
  await page.locator(".wb-editor").waitFor();
  await page.keyboard.type("Tabula notu");
  await page.mouse.click(bb.x + 450, bb.y + 450);
  await page.waitForTimeout(1500);
  const tabulaBody = await page.evaluate(async () => {
    const id = decodeURIComponent(location.hash.slice(1));
    return ((await (await fetch(`/api/nodes/${id}`)).json()) as { body: string; layoutMode: string });
  });
  assert.equal(tabulaBody.layoutMode, "whiteboard");
  assert.ok(tabulaBody.body.includes('"type":"draw"') && tabulaBody.body.includes("Tabula notu"), "Tabula kaydedilmedi");
  await shot("21-tabula");
  await page.evaluate(async () => {
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "none" }, writingBgEverywhere: false, sidebarMini: false }) });
  });
  console.log(`Tamam. Ekran görüntüleri: ${shots ?? "(yok)"}`);
} catch (err) {
  await shot("hata").catch(() => undefined);
  console.error("Gemini çağrıları:", geminiCalls);
  console.error(
    "Köprü:",
    await page
      .evaluate(async () => {
        const b = (window as any).nularche;
        const keys = Object.keys(b);
        const reqs = await (await fetch("/api/ai")).json();
        let run: unknown = null;
        try {
          run = await b.autoRun(reqs.requests[0]?.id);
        } catch (e) {
          run = String(e);
        }
        return { keys, toast: document.querySelector(".toast")?.textContent ?? null, first: reqs.requests[0]?.status, run };
      })
      .catch((e) => String(e)),
  );
  throw err;
} finally {
  await app.close();
  gemini.close();
  caldav.close();
  await fakeDrive.close();
}
