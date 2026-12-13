// README ekran görüntülerini üretir: uygulama kaynaktan, sahte bir kullanıcı klasörü ve örnek (İngilizce) içerikle açılır.
// Ham görüntüler (2x) bir klasöre yazılır, sonra scripts/frame-screenshots.ts ile çerçevelenir.
// Kullanım: node scripts/screenshots.ts --out <ham-klasör>

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, type Page } from "playwright-core";
import { projectRoot } from "../packages/core/src/config.ts";
import { composeEnhancedBody } from "../packages/core/src/colloquium.ts";
import { addProperty, defaultDatabase, newView, serializeDatabase } from "../packages/core/src/database.ts";
import { startFakeDrive } from "../packages/core/test/fake-drive.ts";

const arg = (n: string) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : undefined);
const root = projectRoot();
const out = path.resolve(arg("--out") ?? path.join(root, "docs", "screenshots"));
const work = await mkdtemp(path.join(tmpdir(), "nularche-shots-"));
const userData = path.join(work, "ud");
const origin = path.join(work, "Nularche");
await mkdir(path.join(userData, "config"), { recursive: true });
await mkdir(origin, { recursive: true });
await mkdir(out, { recursive: true });
await writeFile(path.join(userData, "config", "settings.json"), JSON.stringify({ originDir: origin, onboarded: true, language: "en" }));

// Takvim eşitleme görselleri: Google ve iCloud yerine sahte sunucular; hesaplar kayıtlı başlar (E2E modunda şifresiz).
const calEvents = new Map<string, Record<string, unknown>>();
const calFiles = new Map<string, { ics: string; etag: string }>();
let calN = 0;
const calendarServer = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname.startsWith("/google/")) {
    res.setHeader("content-type", "application/json");
    const p = url.pathname.slice("/google".length);
    if (p === "/token") return res.end(JSON.stringify({ access_token: "at", expires_in: 3600, refresh_token: "rt" }));
    if (p === "/users/me/calendarList/primary") return res.end('{"id":"alex@gmail.com"}');
    if (p === "/users/me/calendarList") {
      return res.end(JSON.stringify({ items: [{ id: "work", summary: "Work" }, { id: "alex@gmail.com", summary: "Alex" }] }));
    }
    const id = /\/events\/([^/]+)$/.exec(p)?.[1];
    if (req.method === "GET" && !id) return res.end(JSON.stringify({ items: [...calEvents.values()] }));
    if (req.method === "POST" || req.method === "PATCH") {
      const ev = { ...(id ? calEvents.get(id) : {}), ...JSON.parse(body), id: id ?? `g${++calN}`, etag: `"${++calN}"`, updated: new Date().toISOString() };
      calEvents.set(ev.id, ev);
      return res.end(JSON.stringify(ev));
    }
    const ev = id && calEvents.get(id);
    return ev ? res.end(JSON.stringify(ev)) : res.writeHead(404).end("{}");
  }
  const ok = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const ms = (inner: string) => res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${inner}</d:multistatus>`);
  const p = url.pathname.slice("/caldav".length) || "/";
  if (req.method === "PROPFIND" && p === "/") return ms(ok("/caldav/", "<d:current-user-principal><d:href>/caldav/1/principal/</d:href></d:current-user-principal>"));
  if (req.method === "PROPFIND" && p === "/1/principal/") return ms(ok(url.pathname, "<c:calendar-home-set><d:href>/caldav/1/calendars/</d:href></c:calendar-home-set>"));
  if (req.method === "PROPFIND") {
    return ms(["Home", "Family"].map((n) => ok(`/caldav/1/calendars/${n.toLowerCase()}/`, `<d:displayname>${n}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>`)).join(""));
  }
  if (req.method === "REPORT") {
    const files = [...calFiles].filter(([h]) => h.startsWith(url.pathname));
    return ms(files.map(([h, f]) => ok(h, `<d:getetag>${f.etag}</d:getetag><c:calendar-data>${f.ics.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</c:calendar-data>`)).join(""));
  }
  if (req.method === "PUT") {
    const etag = `"${++calN}"`;
    calFiles.set(url.pathname, { ics: body, etag });
    return res.writeHead(201, { etag }).end();
  }
  const f = calFiles.get(url.pathname);
  return f ? res.writeHead(200, { etag: f.etag }).end(f.ics) : res.writeHead(404).end();
});
await new Promise<void>((r) => calendarServer.listen(0, "127.0.0.1", () => r()));
const calBase = `http://127.0.0.1:${(calendarServer.address() as { port: number }).port}`;
await writeFile(
  path.join(userData, "config", "calendar-google.bin"),
  JSON.stringify({ account: "alex@gmail.com", google: { clientId: "id", clientSecret: "secret", refreshToken: "rt" } }),
);
await writeFile(path.join(userData, "config", "calendar-apple.bin"), JSON.stringify({ account: "alex@icloud.com", apple: { username: "alex@icloud.com", password: "x" } }));

// 3.5: Eidolon görseli için sahte Gemini. İlk çağrıda açık nota bir yapılacaklar listesi eklemeyi önerir (önizleme),
// araç cevabından sonra kısa bir metinle biter.
const geminiServer = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  res.setHeader("content-type", "application/json");
  if (req.url?.startsWith("/models?") || req.url === "/models")
    return res.end(JSON.stringify({ models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] }));
  const sent = JSON.parse(body || "{}") as { contents?: { parts?: { functionResponse?: unknown; text?: string }[] }[] };
  const last = sent.contents?.at(-1)?.parts ?? [];
  if (last.some((p) => p.functionResponse))
    return res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "I drafted a launch-day checklist at the end of this note. Review the change and press Apply to keep it." }] }, finishReason: "STOP" }] }));
  const node = /id: ([\w-]+)/.exec(JSON.stringify(sent))?.[1] ?? "";
  const text = "## Launch day\n\n- [ ] Final read-through of the release notes\n- [ ] Publish the installers for every OS\n- [ ] Announce on the site and in the newsletter";
  res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "append_to_node", args: { node, text } } }] }, finishReason: "STOP" }] }));
});
await new Promise<void>((r) => geminiServer.listen(0, "127.0.0.1", () => r()));
const geminiBase = `http://127.0.0.1:${(geminiServer.address() as { port: number }).port}`;

// Depolama görseli: Google Drive yerine sahte sunucu (tek tıkla bağlanma ve eşitleme).
const fakeDrive = await startFakeDrive("alex@gmail.com");

const app = await electron.launch({
  executablePath: path.join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
  args: [root, "--lang=en"],
  env: { ...process.env, HOME: path.join(work, "home"), NULARCHE_USER_DATA: userData, NULARCHE_E2E: "1",
    // 2x: çerçevelenip küçültüldüğünde yüksek yoğunluklu ekranlarda da net kalsın (scripts/frame-screenshots.ts).
    NULARCHE_SCALE: "2",
    NULARCHE_GOOGLE_API: `${calBase}/google`,
    NULARCHE_GOOGLE_TOKEN: `${calBase}/google/token`,
    NULARCHE_CALDAV: `${calBase}/caldav/`,
    NULARCHE_GOOGLE_AUTH: `${fakeDrive.url}/auth`,
    NULARCHE_DRIVE_API: `${fakeDrive.url}/drive/v3`,
    NULARCHE_DRIVE_UPLOAD: `${fakeDrive.url}/upload/drive/v3`,
    NULARCHE_GEMINI_API: geminiBase,
  },
});
const page: Page = await app.firstWindow();
app.process().stderr?.on("data", (d) => process.stderr.write(`[uygulama] ${d}`));
app.process().on("exit", (code, sig) => console.error(`[uygulama çıktı] ${code} ${sig}`));
page.on("pageerror", (e) => console.error("[sayfa hatası]", e.message, e.stack?.split("\n").slice(0, 6).join(" | ")));
// Pencere boyutu Electron'dan: Playwright'ın görüntü alanı öykünmesi piksel yoğunluğunu 1'e düşürür.
const resize = (width: number, height: number) => app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.width, s.height), { width, height });
await resize(1440, 900);
/** Nularche Font tanıtım görüntüsündeki not. */
const VERSE_NOTE = [
  "AC evrenine hoşgeldiniz 🤗",
  "VerseOfAC, analitik bir zihnin, duygusal derinlikle buluştuğu noktadır.",
  "Bir mühendis olarak hayatı sistemler ve mantık üzerinden okurken; müzik ve felsefe ile bu sistemin içindeki 'insan'ı ve 'anlam'ı arıyorum. Burası sadece şarkıların söylendiği değil; sesin, sözün ve düşüncenin bir bütün olarak yankılandığı bir alan.",
  "Amacım, teknik dünyanın griliği ile sanatın renkleri arasında bir denge kurmak ve bu yolculukta zihne, ruha ve kulağa aynı anda hitap eden bir frekans yakalamak.",
  "Film, Dizi, Edebiyat, Müzik, Felsefe ve Psikoloji alanlarında konuları yapıbozuma uğrattığımız, Jung arketipleri, gölge çalışması ve bireyselleşme süreçleri üzerinden anlatının görünmeyen mimarisini deşifre ettiğimiz Video-Essay projemiz “VerseOfAC: Synthesis” kanalımız yayında.",
].join("\n\n&nbsp;\n\n");
const shot = (name: string) => page.screenshot({ path: path.join(out, `${name}.png`) });
// Sayfa görüntüsü yerel trafik ışıklarını içermez; macOS penceresi gibi görünsün diye başlık çubuğuna çizilir.
const lights = `.titlebar::before { content: ""; position: absolute; left: 14px; top: 13px; width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; box-shadow: 20px 0 #febc2e, 40px 0 #28c840; }`;
await page.addInitScript((css) => addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: css }))), lights);
await page.addStyleTag({ content: lights });
const putPrefs = (prefs: Record<string, unknown>) => page.evaluate(async (b) => void (await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })), prefs);
const fromTemplate = async (name: string) => {
  await page.locator(".side-btn", { hasText: "Templates" }).click();
  await page.locator(".segmented button", { hasText: "New Arche" }).click();
  await page.locator(".tpl-card", { hasText: name }).first().click();
  await page.waitForTimeout(1500);
};

try {
  await page.locator(".sidebar").waitFor({ timeout: 20_000 });
  await page.emulateMedia({ colorScheme: "dark" });
  await fromTemplate("Reading list");
  await fromTemplate("Task board");
  await fromTemplate("Project");
  // Proje sayfası: özet + gömülü görev panosu (koyu tema)
  await page.mouse.move(10, 10);
  await shot("project-dark");
  // Tam sayfa görev panosu: takvim ve tablo
  await page.locator(".tree-row", { hasText: "Task board" }).click();
  await page.waitForTimeout(800);
  await page.locator(".db-tab", { hasText: "Board" }).click();
  await page.waitForTimeout(400);
  await shot("board-dark");
  await page.locator(".db-tab", { hasText: "Calendar" }).click();
  await page.waitForTimeout(400);
  await shot("calendar-dark");
  // Okuma listesi galerisi (açık tema)
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".tree-row", { hasText: "Reading list" }).click();
  await page.waitForTimeout(800);
  await shot("gallery-light");
  await page.locator(".db-tab", { hasText: "Table" }).click();
  await page.waitForTimeout(400);
  // Şablon galerisi
  await page.locator(".side-btn", { hasText: "Templates" }).click();
  await page.waitForTimeout(400);
  await shot("templates-light");
  await page.keyboard.press("Escape");
  // Nularche AI penceresi ve kısayollar (koyu)
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".tree-row", { hasText: "Project" }).click();
  await page.waitForTimeout(600);
  await page.locator(".claude-btn").click();
  await page.waitForTimeout(600);
  await shot("ai-dark");
  await page.locator(".nai-panel .icon-btn").last().click();
  await page.keyboard.press("Meta+/");
  await page.waitForTimeout(400);
  await page.keyboard.press("Meta+/");
  // v1.5: etiketler, matematik sonuçları, yapılacaklar, biçimler; not listesi (galeri) ve odak modu
  const noteId = await page.evaluate(async () => {
    const body = [
      "Planning the spring trip with the team. #travel #plans/2026",
      "",
      "## Budget",
      "",
      "flights = 4 * 189",
      "hotel = 3 * 120",
      "flights + hotel =",
      "",
      "## Checklist",
      "",
      "- [ ] Book the flights",
      "- [ ] Reserve the hotel",
      "- [x] Ask everyone for dates",
      "",
      '<div align="center">',
      "",
      "*“Travel far enough, you meet yourself.”*",
      "",
      "</div>",
      "",
      "+ Passports",
      "+ Chargers",
      "",
      "Water is H<sub>2</sub>O and area grows with r<sup>2</sup>.",
    ].join("\n");
    const n = await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Spring trip", parentNodeId: null, body, fields: { icon: "🧳", pinned: true } }) })).json();
    await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Packing ideas", parentNodeId: n.id, body: "Light layers and a rain jacket. #travel" }) });
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "scene", id: "sunset" } }) });
    return n.id as string;
  });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), noteId);
  await page.waitForTimeout(900);
  // İmleç hesap satırının sonunda: sonuç önerisi görünür.
  const box = (await page.locator(".ProseMirror p", { hasText: "flights + hotel =" }).boundingBox())!;
  await page.mouse.click(box.x + 4, box.y + box.height - 6);
  await page.keyboard.press("Meta+ArrowRight");
  await page.waitForTimeout(300);
  await page.mouse.move(10, 10);
  await shot("notes-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => (location.hash = "notes"));
  await page.waitForTimeout(500);
  await page.locator(".note-list-tools .segmented button").nth(1).click();
  await page.waitForTimeout(400);
  await shot("list-light");
  await page.evaluate((id) => (location.hash = id), noteId);
  await page.waitForTimeout(700);
  await page.locator(".editor .ProseMirror").click();
  await page.keyboard.press("Meta+Shift+F");
  await page.waitForTimeout(800);
  await page.mouse.move(400, 300);
  await page.waitForTimeout(200);
  await shot("focus-scene");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

  // Bağlantılı not özellikleri: özellikler, wiki bağlantıları, matematik, kutu, kenar paneli, grafik, tuval.
  const ids = await page.evaluate(async () => {
    const make = async (title: string, body: string, parentNodeId: string | null, fields?: Record<string, unknown>) =>
      (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, parentNodeId, body, fields }) })).json()) as { id: string; path: string };
    const home = await make("Home", "", null, { icon: "🏡" });
    const solar = await make(
      "Solar panels",
      [
        "# Overview",
        "Comparing panels for the roof, see [[Roof measurements]] and the [[Energy log|monthly log]].",
        "Yearly yield $E = A \\cdot r \\cdot H \\cdot PR$ with a performance ratio of $0.75$.",
        "",
        "> [!tip] Rule of thumb",
        "> South-facing roofs at 30–35° get the most sun[^1].",
        "",
        "```mermaid",
        "graph LR; Panels-->Inverter-->Battery; Inverter-->Grid",
        "```",
        "",
        "[^1]: In the northern hemisphere.",
      ].join("\n"),
      home.id,
    );
    await fetch(`/api/nodes/${solar.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ properties: { aliases: ["PV", "Solar"], status: "researching", budget: 4200, tags: ["home"] } }) });
    await make("Roof measurements", "South side: 8.2 m × 4.5 m. Related: [[Solar panels]] and [[Battery options]].", home.id);
    await make("Battery options", "Compare 10 kWh units for [[PV]]. #home", home.id);
    await make("Energy log", "October: 412 kWh. The Solar panels research should cut this in half.", home.id);
    const heat = await make("Heat pump", "Maybe after the [[Solar panels]] are in.", home.id);
    const fresh = async (id: string) => ((await (await fetch(`/api/nodes/${id}`)).json()) as { path: string }).path;
    const canvas = {
      nodes: [
        { id: "a", type: "text", text: "# Home energy\nGoals for next year", x: 0, y: 0, width: 260, height: 120, color: "5" },
        { id: "b", type: "file", file: await fresh(solar.id), x: 360, y: -80, width: 280, height: 150, color: "4" },
        { id: "c", type: "file", file: await fresh(heat.id), x: 360, y: 120, width: 280, height: 120 },
        { id: "d", type: "text", text: "Budget: **€12k**", x: 0, y: 200, width: 220, height: 70, color: "3" },
      ],
      edges: [
        { id: "e1", fromNode: "a", toNode: "b", toEnd: "arrow" },
        { id: "e2", fromNode: "a", toNode: "c", toEnd: "arrow" },
        { id: "e3", fromNode: "a", toNode: "d", toEnd: "arrow", label: "limit" },
      ],
    };
    const board = await make("Home plan", "```json canvas\n" + JSON.stringify(canvas, null, 2) + "\n```\n", home.id, { layout: "canvas", icon: "🧩" });
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "none" }, sidePanel: "links" }) });
    return { solar: solar.id, canvas: board.id };
  });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), ids.solar);
  await page.locator(".mermaid-render svg").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(800);
  await page.mouse.move(10, 10);
  await shot("linked-notes-dark");
  await page.evaluate(() => (location.hash = "graph"));
  await page.waitForTimeout(3500);
  await shot("graph-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.keyboard.press("Meta+Shift+O"); // kenar panelini kapat
  await page.evaluate((id) => (location.hash = id), ids.canvas);
  await page.locator(".canvas-card").first().waitFor();
  await page.waitForTimeout(800);
  await shot("canvas-light");

  // Takvim: bir etkinlik veritabanı Google "Work" ve iCloud "Home" takvimleriyle eşitlenir (koyu), Ayarlar'da iCloud
  // "Family" takvimi görüntülenmek üzere açılır (açık), sonra Takvim ekranı ve bir davetin ayrıntıları (koyu).
  const now = new Date();
  const day = (d: number, time?: string) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}${time ? `T${time}` : ""}`;
  const icsDay = (d: number) => day(d).replace(/-/g, "");
  calEvents.set("standup", { id: "standup", etag: '"s"', summary: "Quarterly planning", start: { dateTime: new Date(day(12, "10:00")).toISOString() }, end: { dateTime: new Date(day(12, "12:00")).toISOString() } });
  calEvents.set("review", { id: "review", etag: '"r"', summary: "Design review", start: { dateTime: new Date(day(18, "14:00")).toISOString() }, end: { dateTime: new Date(day(18, "15:00")).toISOString() } });
  calFiles.set("/caldav/1/calendars/home/dentist.ics", {
    etag: '"d"',
    ics: `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:dentist\r\nSUMMARY:Dentist\r\nDTSTART;VALUE=DATE:${icsDay(24)}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
  });
  const agendaId = await page.evaluate(
    async ({ db, rows }) => {
      const post = async (b: unknown) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json()).id as string;
      const id = await post({ title: "Agenda", parentNodeId: null, fields: { database: db, icon: "🗓" } });
      for (const [title, props] of rows) await post({ title, parentNodeId: id, fields: { props } });
      return id;
    },
    (() => {
      const base = addProperty(defaultDatabase({ tags: "Tags", status: "Status", todo: "To do", doing: "Doing", done: "Done", table: "Table", board: "Board" }), { name: "Date", type: "date" });
      const calView = { ...newView("calendar", "Calendar", base.db.properties), dateProp: base.property.id };
      const db = serializeDatabase({ ...base.db, views: [calView, ...base.db.views] });
      const d = base.property.id;
      const rows: [string, Record<string, unknown>][] = [
        ["Team offsite", { [d]: { start: day(5), end: day(6) }, status: "todo" }],
        ["Launch blog post", { [d]: day(9, "09:30"), status: "doing" }],
        ["Book flights", { [d]: day(10), status: "todo" }],
        ["Mum's birthday", { [d]: day(27) }],
      ];
      return { db, rows };
    })(),
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), agendaId);
  await page.locator(".cal-grid").waitFor();
  for (const calendar of ["Work", "Home"]) {
    await page.locator(".db-tool", { hasText: "Calendar" }).click();
    const panel = page.locator(".cal-panel");
    if (calendar === "Home") await panel.locator(".segmented button", { hasText: "Apple" }).click();
    await panel.locator("select option", { hasText: calendar }).waitFor({ state: "attached", timeout: 10_000 });
    await panel.locator("select").first().selectOption({ label: calendar });
    await panel.locator("button.primary").click();
    await panel.locator(".cal-link", { hasText: calendar }).waitFor({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await page.locator(".toast").waitFor({ state: "detached", timeout: 15_000 });
  }
  await page.locator(".cal-item", { hasText: "Dentist" }).waitFor({ timeout: 5_000 });
  // Ayarlar'dan "Sync now": iki takvim de aynı satırları taşır (açık tema).
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".side-btn", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Calendar" }).click();
  await page.getByRole("heading", { name: "Calendars" }).waitFor();
  // 2.5: iCloud "Family" takvimi notlara bağlanmadan Takvim ekranında görüntülenir (ayrıntılı bir davetle).
  const at = (d: number, h: number, m = 0) => new Date(now.getFullYear(), now.getMonth(), d, h, m).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  calFiles.set("/caldav/1/calendars/family/interview.ics", {
    etag: '"i"',
    ics: [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:interview",
      "SUMMARY:Product interview",
      `DTSTART:${at(19, 10)}`,
      `DTEND:${at(19, 10, 45)}`,
      "LOCATION:Studio B\\, 3rd floor",
      "DESCRIPTION:Agenda\\n- Portfolio walkthrough\\n- Questions\\n\\nJoin online: https://meet.google.com/abc-defg-hij",
      'ORGANIZER;CN="Sam Rivera":mailto:sam@example.com',
      "ATTENDEE;CN=Sam Rivera;PARTSTAT=ACCEPTED:mailto:sam@example.com",
      "ATTENDEE;CN=Alex Kim;PARTSTAT=NEEDS-ACTION:mailto:alex@icloud.com",
      "ATTENDEE;CN=Jordan Lee;PARTSTAT=TENTATIVE:mailto:jordan@example.com",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Reminder",
      "TRIGGER:-PT30M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  });
  calFiles.set("/caldav/1/calendars/family/recital.ics", {
    etag: '"p"',
    ics: `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:recital\r\nSUMMARY:Piano recital\r\nDTSTART:${at(15, 17)}\r\nDTEND:${at(15, 18, 30)}\r\nLOCATION:City Hall\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
  });
  await page.locator("[data-testid=cal-apple] .cal-list-row", { hasText: "Family" }).locator("input").click();
  await page.locator(".toast", { hasText: "Family" }).waitFor({ timeout: 15_000 });
  await page.locator(".toast").waitFor({ state: "detached", timeout: 15_000 });
  await page.getByRole("button", { name: /Sync now/ }).click();
  await page.locator(".toast", { hasText: "Calendars synced" }).waitFor({ timeout: 10_000 });
  await page.locator(".toast").waitFor({ state: "detached", timeout: 15_000 });
  // İki hesap ve açık takvimler (Apple'da "Family") birlikte görünsün.
  await page.locator("[data-testid=cal-apple]").evaluate((el) => {
    el.scrollIntoView({ block: "end" });
    el.closest(".settings-body")?.scrollBy(0, 24);
  });
  await page.waitForTimeout(400);
  await shot("calendar-settings-light");
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".db-tool", { hasText: "Calendar" }).click();
  await page.locator(".cal-panel .cal-link").nth(1).waitFor();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(400);
  await shot("calendar-sync-dark");
  await page.keyboard.press("Escape");
  // Takvim ekranı: tüm takvimler ve tarihli veritabanları bir arada; davet tüm ayrıntılarıyla açılır.
  await page.locator(".side-btn", { hasText: "Calendar" }).click();
  await page.locator(".cal-month").waitFor();
  await page.locator(".cal-chip", { hasText: "Product interview" }).waitFor({ timeout: 10_000 });
  await page.mouse.move(10, 10);
  await page.waitForTimeout(400);
  await shot("calendar-page-dark");
  await page.locator(".cal-chip", { hasText: "Product interview" }).click();
  await page.locator(".cal-detail").waitFor();
  await page.waitForTimeout(300);
  await shot("calendar-event-dark");
  await page.keyboard.press("Escape");
  // 2.0: yazma stüdyosu — Atrium, Codex, Mosaic, Lore, Marginalia, Ayarlar ve Nularche dili.
  const studio = await page.evaluate(async () => {
    const post = async (b: unknown) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) })).json()) as { id: string; path: string };
    const block = (kind: string, data: unknown) => "```json " + kind + "\n" + JSON.stringify(data) + "\n```\n";
    const novel = await post({ title: "The Lighthouse Keeper", parentNodeId: null, fields: { icon: "🌊" } });
    const ch = [
      ["Arrival", "Ada stepped off the ferry into a fog so thick the harbour seemed to end at her boots. Somewhere above her the lighthouse turned, patient as a clock."],
      ["The Storm", "By midnight the wind had found every gap in the old tower. Ada climbed the stairs with a lantern and counted the ships that were not coming home."],
      ["Morning", "The sea was flat and silver. On the rocks below, Captain Bora was waving."],
      ["The Letter", "Inside the keeper's desk Ada found a letter addressed to her, dated forty years before she was born."],
    ];
    const notes = [];
    for (const [title, body] of ch) notes.push(await post({ title, parentNodeId: novel.id, body }));
    const fresh = await Promise.all(notes.map(async (n) => (await (await fetch(`/api/nodes/${n.id}`)).json()) as { path: string }));
    const codex = await post({
      title: "The Lighthouse Keeper — Draft",
      parentNodeId: novel.id,
      body: block("manuscript", { version: 1, sections: [{ id: "a", title: "Part One: The Island", items: fresh.slice(0, 2).map((f, i) => ({ id: `i${i}`, file: f.path })) }, { id: "b", title: "Part Two: The Letter", items: fresh.slice(2).map((f, i) => ({ id: `j${i}`, file: f.path })) }], options: { fileTitles: true, sectionTitles: true, separator: "* * *" } }),
      fields: { layout: "manuscript", icon: "📕", wordGoal: 80000 },
    });
    await post({
      title: "Scenes",
      parentNodeId: novel.id,
      body: block("cards", { version: 1, groups: [
        { id: "g1", title: "Act I", color: "blue", cards: [{ id: "c1", title: "Fog at the harbour", text: "Ada arrives; nobody meets the ferry.", color: "blue" }, { id: "c2", title: "The tower", text: "First night alone with the light.", color: "teal" }, { id: "c3", title: "Bora", text: "The captain who never left.", color: "purple" }] },
        { id: "g2", title: "Act II", color: "orange", cards: [{ id: "c4", title: "Storm", text: "Ships lost; the lamp fails at 3 a.m.", color: "red" }, { id: "c5", title: "The letter", text: "Forty years too early.", color: "yellow" }] },
      ] }),
      fields: { layout: "cards", icon: "🗃" },
    });
    const lore = await post({ title: "Island Lore", parentNodeId: novel.id, fields: { layout: "wiki", icon: "📚" } });
    const people = await post({ title: "People", parentNodeId: lore.id, fields: { icon: "🗂", wikiFields: ["Age", "Role"] } });
    const ada = await post({ title: "Ada", parentNodeId: people.id, body: "A cartographer who inherits the lighthouse." });
    await fetch(`/api/nodes/${ada.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ properties: { Age: "29", Role: "Keeper", aliases: ["the keeper"] } }) });
    const bora = await post({ title: "Bora", parentNodeId: people.id, body: "Retired captain, harbour master in all but name." });
    await fetch(`/api/nodes/${bora.id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ properties: { Age: "71", Role: "Captain" } }) });
    const places = await post({ title: "Places", parentNodeId: lore.id, fields: { icon: "🗂" } });
    await post({ title: "Harbour", parentNodeId: places.id, body: "Stone quay, one ferry a week." });
    await fetch(`/api/nodes/${notes[0].id}/comments`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ anchor: { text: "patient as a clock" }, body: "Lovely image. Echo it again in the last chapter?" }) });
    await fetch("/api/prefs", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ writingBg: { kind: "none" }, dailyGoal: 1000, writingLog: Object.fromEntries([1200, 640, 0, 980, 1500, 720, 860].map((w, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); const p = (x: number) => String(x).padStart(2, "0"); return [`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, w]; })) }) });
    return { codex: codex.id, lore: lore.id, ada: ada.id, arrival: notes[0].id, scenes: novel.id };
  });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (location.hash = ""));
  await page.locator(".dashboard").waitFor();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(800);
  await shot("atrium-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate((id) => (location.hash = id), studio.codex);
  await page.locator(".ms-section").first().waitFor();
  await page.waitForTimeout(600);
  await shot("codex-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator(".tree-row", { hasText: "Scenes" }).first().click();
  await page.locator(".index-card").first().waitFor();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(500);
  await shot("mosaic-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate((id) => (location.hash = id), studio.lore);
  await page.locator(".wiki-entry", { hasText: "Ada" }).click();
  await page.locator(".wiki-card").waitFor();
  await page.waitForTimeout(600);
  await shot("lore-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), studio.arrival);
  await page.locator(".nl-annot").first().waitFor({ timeout: 10_000 });
  await page.locator(".studio-toolbar .icon-btn").first().click();
  await page.locator(".comments-panel .comment").first().waitFor();
  await page.mouse.move(10, 10);
  await page.waitForTimeout(500);
  await shot("marginalia-dark");
  await page.locator(".side-btn", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Writing" }).click();
  await page.waitForTimeout(400);
  await shot("settings-dark");
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".side-btn", { hasText: "Nularche language" }).click();
  await page.locator(".glossary").waitFor();
  await page.waitForTimeout(300);
  await shot("vocabulary-light");
  await page.keyboard.press("Escape");
  // Arka plana uyan kenar çubuğu ve başlık çubuğu, küçültülmüş kenar çubuğu ve Hakkında sayfası.
  const withBg = async (writingBg: unknown, name: string, scheme: "dark" | "light") => {
    await putPrefs({ writingBg, writingBgEverywhere: true });
    await page.evaluate(() => location.reload());
    await page.locator(".sidebar").waitFor();
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate((id) => (location.hash = id), studio.arrival);
    await page.locator(".editor .ProseMirror").first().waitFor();
    await page.mouse.move(700, 10);
    await page.waitForTimeout(900);
    await shot(name);
  };
  await withBg({ kind: "scene", id: "lavender" }, "chrome-lavender", "light");
  await withBg({ kind: "scene", id: "night" }, "chrome-night", "light");
  await withBg({ kind: "palette", id: "sepia" }, "chrome-sepia", "dark");
  // Atrium ve Tabula, seçilen arka planla; gizli kenar çubuğu üzerine gelince açılır.
  const board = await page.evaluate(async (parent) => {
    const items = [
      { id: "s1", type: "shape", shape: "fc-terminator", x: 0, y: 0, w: 150, h: 60, style: { strokeWidth: 2, fontSize: 16, align: "center", valign: "middle" }, text: "Start" },
      { id: "s2", type: "shape", shape: "fc-decision", x: -5, y: 120, w: 160, h: 110, style: { strokeWidth: 2, fill: "#c6e2ff", fontSize: 15, align: "center", valign: "middle" }, text: "Ferry on time?" },
      { id: "s3", type: "shape", shape: "fc-document", x: 280, y: 140, w: 160, h: 90, style: { strokeWidth: 2, fontSize: 15, align: "center", valign: "middle" }, text: "Log entry" },
      { id: "s4", type: "shape", shape: "fc-process", x: -5, y: 320, w: 160, h: 70, style: { strokeWidth: 2, fontSize: 15, align: "center", valign: "middle" }, text: "Light the lamp" },
      { id: "l1", type: "line", x: 0, y: 0, w: 0, h: 0, from: { x: 0, y: 0, id: "s1" }, to: { x: 0, y: 0, id: "s2" }, route: "straight", endHead: "triangle", style: { strokeWidth: 2 } },
      { id: "l2", type: "line", x: 0, y: 0, w: 0, h: 0, from: { x: 0, y: 0, id: "s2", side: "right" }, to: { x: 0, y: 0, id: "s3" }, route: "elbow", endHead: "triangle", style: { strokeWidth: 2 }, text: "Yes" },
      { id: "l3", type: "line", x: 0, y: 0, w: 0, h: 0, from: { x: 0, y: 0, id: "s2", side: "bottom" }, to: { x: 0, y: 0, id: "s4" }, route: "straight", endHead: "triangle", style: { strokeWidth: 2 }, text: "No" },
      { id: "n1", type: "sticky", x: 520, y: -10, w: 200, h: 170, style: { fill: "#fff3a3", fontSize: 21, font: "Nularche Font", shadow: true }, text: "Storm scene goes in Act II!" },
      { id: "n2", type: "sticky", x: 740, y: 20, w: 170, h: 150, style: { fill: "#c6e2ff", fontSize: 20, font: "Nularche Font", shadow: true }, text: "Ask Bora about the letter" },
      { id: "t1", type: "table", x: 520, y: 220, w: 320, h: 110, style: { fontSize: 13 }, cells: [["Scene", "Status"], ["Arrival", "Done"], ["The Storm", "Draft"]] },
      { id: "i1", type: "shape", shape: "icon:building-lighthouse", x: 320, y: 290, w: 90, h: 90, style: { strokeWidth: 2, fill: "transparent", fontSize: 13, align: "center" }, text: "Lighthouse" },
      { id: "d1", type: "draw", tool: "pen", x: 860, y: 230, w: 160, h: 90, points: [[10, 60, 0.5], [40, 12, 0.6], [80, 70, 0.7], [120, 15, 0.5], [150, 50, 0.4]], style: { stroke: "#a371f7", strokeWidth: 3 } },
    ];
    const res = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Island map", parentNodeId: parent, body: "```json whiteboard\n" + JSON.stringify({ version: 1, items }) + "\n```\n", fields: { layout: "whiteboard", icon: "🎨" } }) });
    return ((await res.json()) as { id: string }).id;
  }, studio.scenes);
  // 2.5: akıllı klasörler (Atrium kartı) ve Arche'leri gruplayan Archipelago'lar
  const groups = await page.evaluate(async () => {
    const { nodes } = (await (await fetch("/api/nodes")).json()) as { nodes: { id: string; title: string; parentNodeId: string | null; archeId: string | null; template?: boolean }[] };
    const arches = nodes.filter((n) => n.parentNodeId === null && n.archeId === n.id && !n.template);
    const writing = arches.filter((a) => /Lighthouse|Novel|Thesis|Script/i.test(a.title)).map((a) => a.id);
    const rest = arches.filter((a) => !writing.includes(a.id) && !/Journal|Günlük/i.test(a.title)).map((a) => a.id);
    const { tags } = (await (await fetch("/api/tags")).json()) as { tags: { tag: string; count: number }[] };
    return { writing, plans: rest.slice(0, 4), life: rest.slice(4, 7), tag: tags[0]?.tag };
  });
  await putPrefs({
    archipelagos: [
      { id: "ap_writing", name: "Writing", archeIds: groups.writing },
      { id: "ap_plans", name: "Plans and work", archeIds: groups.plans },
      ...(groups.life.length ? [{ id: "ap_life", name: "Life", archeIds: groups.life }] : []),
    ],
    smartFolders: [
      { id: "sf_open", name: "Open checklists", icon: "☑", match: "all", checklist: "open" },
      { id: "sf_week", name: "Edited this week", icon: "🗓", match: "all", editedDays: 7 },
      ...(groups.tag ? [{ id: "sf_tag", name: `Tagged #${groups.tag}`, icon: "🏷", match: "all", tags: [groups.tag] }] : []),
      { id: "sf_files", name: "With attachments", icon: "📎", match: "all", attachments: true },
    ],
  });
  await putPrefs({ writingBg: { kind: "scene", id: "lavender" }, writingBgEverywhere: true, sidebarMini: false });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.emulateMedia({ colorScheme: "light" });
  await page.evaluate(() => (location.hash = ""));
  await page.locator(".dashboard").waitFor();
  await page.mouse.move(700, 10);
  await page.waitForTimeout(800);
  await shot("atrium-lavender");
  await page.locator(".dash-smart").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(600);
  await shot("atrium-smart-lavender");
  await page.locator(".sidebar").evaluate((el) => {
    const head = [...el.querySelectorAll(".side-section-head")].find((h) => /Arches/i.test(h.textContent ?? ""));
    if (head) el.scrollTop = (head as HTMLElement).offsetTop - 12;
  });
  await page.waitForTimeout(400);
  await shot("archipelago-lavender");
  // Nularche Font: bütün notların yazı tipi olarak bir bölüm
  // Gece arka planı, koyu tema ve büyütme: el yazısı ince kalem izi Retina ekrandaki gibi net görünsün
  await putPrefs({ writingFont: "Nularche Font", writingBg: { kind: "scene", id: "night" } });
  await page.emulateMedia({ colorScheme: "dark" });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.25));
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  const verse = await page.evaluate(async (body) => {
    const res = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "VerseOfAC", parentNodeId: "shadow", body }) });
    return ((await res.json()) as { id: string }).id;
  }, VERSE_NOTE);
  await page.evaluate((id) => (location.hash = id), verse);
  await page.locator(".editor .ProseMirror").first().waitFor();
  await page.mouse.move(700, 10);
  await page.waitForTimeout(1200);
  await shot("nularche-font-lavender");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1));
  await page.emulateMedia({ colorScheme: "light" });
  await putPrefs({ writingFont: "", writingBg: { kind: "scene", id: "lavender" } });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.evaluate((id) => (location.hash = id), board);
  await page.locator(".wb-svg").waitFor();
  await page.waitForTimeout(1500);
  await shot("tabula-lavender");
  await page.locator(".wb-tool[aria-expanded]").click();
  await page.locator(".wb-lib-head .segmented button", { hasText: "Pictures" }).click();
  await page.locator(".wb-cats .wb-chip").nth(1).click();
  await page.waitForTimeout(1500);
  await shot("tabula-library");
  await page.keyboard.press("Escape");
  await putPrefs({ writingBg: { kind: "scene", id: "night" }, sidebarMini: true });
  await page.evaluate(() => location.reload());
  await page.locator(".wb-svg").waitFor();
  await page.mouse.move(700, 500);
  await page.waitForTimeout(800);
  await page.locator(".sidebar-toggle").first().hover();
  await page.waitForTimeout(700);
  await shot("sidebar-peek-night");
  await putPrefs({ writingBg: { kind: "none" }, writingBgEverywhere: false, sidebarMini: false });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar:not(.peek)").waitFor();
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".side-btn", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "About" }).click();
  await page.locator(".settings-body").evaluate((el) => (el.scrollTop = 250));
  await page.waitForTimeout(500);
  await shot("about-light");
  // 2.5: Depolama — Google Drive'a tek tıkla bağlanma ve uçtan uca şifreleme (açık tema).
  await page.getByRole("tab", { name: "Notes and Origin" }).click();
  await page.locator("[data-testid=storage-drive] .google-btn").click();
  await page.locator("[data-testid=storage-drive].on").waitFor({ timeout: 20_000 });
  await page.locator(".storage-crypto button", { hasText: "Turn on encryption" }).click();
  await page.locator(".storage-pass input").nth(0).fill("correct horse battery staple");
  await page.locator(".storage-pass input").nth(1).fill("correct horse battery staple");
  await page.locator(".storage-pass button.primary").click();
  await page.locator(".storage-crypto.on").waitFor({ timeout: 30_000 });
  await page.locator(".toast").waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
  await page.locator(".settings-body").evaluate((el) => (el.scrollTop = 0));
  await page.waitForTimeout(500);
  await shot("storage-light");
  await page.keyboard.press("Escape");
  // 3.0: Güvenlik, Fontes, Lectio, Speculum, Anamnesis ve Vigil.
  const api = (u: string, body: unknown, method = "POST") =>
    page.evaluate(async ([u, body, method]) => (await (await fetch(u as string, { method: method as string, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as { id: string }, [u, body, method] as const);
  await mkdir(path.join(origin, "Attachments"), { recursive: true });
  await writeFile(path.join(origin, "Attachments", "Memory and the Archive.pdf"), samplePdf());
  await writeFile(
    path.join(origin, "Attachments", "library.bib"),
    "@book{assmann2011, author={Jan Assmann}, title={Cultural Memory and Early Civilization}, publisher={Cambridge University Press}, year={2011}}\n" +
      "@article{nora1989, author={Pierre Nora}, title={Between Memory and History}, journal={Representations}, volume={26}, pages={7--24}, year={1989}}\n" +
      "@book{halbwachs1992, author={Maurice Halbwachs}, title={On Collective Memory}, publisher={University of Chicago Press}, year={1992}}\n",
  );
  // Önceki sahnelerden açık kalan yan panel kapatılır (görüntüler tam genişlikte olsun).
  await putPrefs({ citationFiles: ["Attachments/library.bib"], citationStyle: "apa", sidePanel: null });
  const thesis = await api("/api/nodes", { title: "Thesis", parentNodeId: null, fields: { icon: "🎓" } });
  const ch1 = await api("/api/nodes", {
    title: "Chapter 1 — Memory",
    parentNodeId: thesis.id,
    body: [
      "#draft Collective memory is not a store of the past but a practice of the present [@halbwachs1992, p. 38]. Archives decide what can be remembered; places of memory appear when living memory fades [@nora1989]. Cultural memory gives a society its sense of time and identity [-@assmann2011].",
      "",
      "Short sentences help the reader. Long sentences with many clauses make the reader work harder, and the score below falls.",
      "",
      "Collective memory :: Memory shared and shaped by a social group",
      "Lieu de mémoire ::: A place, object or event where memory crystallises",
      "",
      "- [ ] Add the Assmann chapter",
      "- [ ] Check the Nora page numbers",
    ].join("\n"),
  });
  await api("/api/nodes", { title: "Chapter 2 — Archives", parentNodeId: thesis.id, body: "#draft What an archive keeps and what it forgets.\n\n- [ ] Visit the city archive" });
  await api("/api/nodes", { title: "Chapter 3 — Forgetting", parentNodeId: thesis.id, body: "#draft Forgetting as a social act." });
  const queryBoard = await api("/api/nodes", {
    title: "Thesis dashboard",
    parentNodeId: thesis.id,
    body: "Every draft chapter, newest first:\n\n```query\ntag: #draft\nshow: table\nfields: words, todos\nsort: updated desc\n```\n\nOpen tasks:\n\n```query\narche: Thesis\nshow: tasks\n```",
  });
  // Fontes: atıf çipleri ve okunabilirlik
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.evaluate((id) => (location.hash = id), ch1.id);
  await page.locator(".cite-chip").first().waitFor();
  await page.waitForTimeout(1000);
  await shot("fontes-light");
  // Speculum (koyu)
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), queryBoard.id);
  await page.locator(".query-render .query-link").first().waitFor();
  await page.waitForTimeout(1000);
  await shot("speculum-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // Lectio: vurgular ve yorumlar
  const pdfPath = "Attachments/Memory and the Archive.pdf";
  await page.evaluate(async (p) => {
    const rect = (y: number, w: number): [number, number, number, number] => [0.116, y, w, 0.024];
    await fetch(`/api/annotations?path=${encodeURIComponent(p)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        highlights: [
          { id: "hl-a1", page: 1, rects: [rect(0.077, 0.43)], text: "Memory is a reconstructive process.", color: "yellow", comment: "Key claim for chapter 1", created: Date.now() },
          { id: "hl-a2", page: 1, rects: [rect(0.1, 0.44)], text: "The archive shapes what we remember.", color: "green", created: Date.now() },
          { id: "hl-a3", page: 1, rects: [rect(0.145, 0.48)], text: "Forgetting is as social as remembering.", color: "pink", comment: "Contrast with Nora", created: Date.now() },
        ],
      }),
    });
  }, pdfPath);
  await page.evaluate((p) => (location.hash = `lectio:${encodeURIComponent(p)}`), pdfPath);
  await page.locator(".lectio-page[data-page='1'] canvas").waitFor();
  await page.waitForTimeout(2000);
  await shot("lectio-light");
  // Anamnesis
  await page.locator(".side-btn", { hasText: "Anamnesis" }).click();
  await page.locator("[data-testid=mn-show]").click();
  await page.waitForTimeout(600);
  await shot("anamnesis-light");
  // Güvenlik: Crypta, Custos ve Strata
  const journal = await api("/api/nodes", { title: "Private journal", parentNodeId: null, fields: { icon: "📓" } });
  await api("/api/nodes", { title: "Monday", parentNodeId: journal.id, body: "A private entry." });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.locator(".side-btn", { hasText: "Settings" }).click();
  await page.getByRole("tab", { name: "Security" }).click();
  await page.locator("[data-testid=arche-lock-pick]").selectOption({ label: "📓 Private journal" });
  await page.locator(".arche-lock-form input[type=password]").nth(0).fill("correct horse battery staple");
  await page.locator(".arche-lock-form input[type=password]").nth(1).fill("correct horse battery staple");
  await page.locator(".arche-lock-form input").nth(2).fill("the usual one");
  await page.locator(".arche-lock-form button[type=submit]").click();
  await page.locator("[data-testid=arche-lock-row]").waitFor({ timeout: 30_000 });
  await page.locator(".settings-card input[placeholder]").last().fill("Before restructuring the thesis");
  await page.locator("[data-testid=snap-take]").click();
  await page.locator("[data-testid=snap-item]").first().waitFor();
  await page.locator(".toast").waitFor({ state: "detached", timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(500);
  await shot("security-light");
  await page.keyboard.press("Escape");
  // Vigil: Atrium kartı (son özet notuyla)
  const vigil = { id: "v-weekly", name: "Weekly digest", enabled: true, created: Date.now() - 30 * 86_400_000, schedule: { freq: "weekly", weekday: 1, time: "09:00" }, action: { kind: "digest", days: 7 } };
  const digest = await api("/api/vigil/digest", { days: 7, title: "Weekly digest — this week", lang: "en" });
  await putPrefs({
    vigils: [{ ...vigil, lastRun: Date.now(), lastResult: { at: Date.now(), ok: true, nodeId: digest.id, message: "Digest note written." } }],
    writingBg: { kind: "scene", id: "lavender" },
    writingBgEverywhere: true,
  });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.evaluate(() => (location.hash = ""));
  await page.locator("[data-testid=dash-vigil]").waitFor();
  await page.locator("[data-testid=dash-vigil]").evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.mouse.move(700, 10);
  await page.waitForTimeout(1000);
  await shot("vigil-atrium-lavender");
  await putPrefs({ writingBg: { kind: "none" }, writingBgEverywhere: false });

  // 3.5: Eidolon, önizlemeli düzenleme, Hypomnema ve Prooimion.
  await page.evaluate(() => (window as unknown as { nularche: { autoSetKey(k: string): Promise<unknown> } }).nularche.autoSetKey("AIza-readme"));
  await putPrefs({ eidolonName: "Eidolon", eidolonAddress: "Alex", prooimionOn: false });
  await api("/api/ai/memory", { text: "Alex prefers answers as short bullet points.", category: "preferences" });
  await api("/api/ai/memory", { text: "The novel's working title is \"The Lantern Archive\".", category: "projects" });
  await api("/api/ai/memory", { text: "Weekly planning happens on Monday mornings.", category: "notes" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => location.reload());
  await page.locator(".sidebar").waitFor();
  await page.locator(".tree-row", { hasText: "Project" }).first().click();
  await page.waitForTimeout(600);
  await page.locator(".nai-eidolon").click();
  await page.getByPlaceholder(/What should Gemini do\?/).fill("Add a short checklist for launch day to this note");
  await page.keyboard.press("Enter");
  await page.getByTestId("nai-apply").waitFor({ timeout: 20_000 });
  await page.locator(".nai-body").last().evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.mouse.move(700, 10);
  await page.waitForTimeout(1200);
  await shot("eidolon-dark");
  await page.locator(".nai-panel .icon-btn").last().click();
  // Ayarlar → Yapay zekâ: Eidolon, ses ve Hypomnema (açık)
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("tab", { name: "AI" }).click();
  await page.getByText("Eidolon — the face of Nularche AI").waitFor();
  await page.getByText("Eidolon — the face of Nularche AI").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(800);
  await shot("companion-settings-light");
  // Prooimion görsel için kapalıydı (açılışta sorulmasın); ayarda varsayılan hâli (açık) görünsün.
  const prooOn = page.getByRole("checkbox", { name: "Ask on the first launch of the day" });
  if (!(await prooOn.isChecked())) await prooOn.check();
  await page.getByText("Hypomnema — Nularche AI memory").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForTimeout(500);
  await shot("hypomnema-light");
  await page.keyboard.press("Escape");
  // Prooimion: günün özeti (yazılı)
  await page.evaluate(() => window.dispatchEvent(new Event("nularche:prooimion")));
  await page.getByTestId("proo-show").click();
  await page.locator(".proo-show").waitFor();
  await page.mouse.move(700, 10);
  await page.waitForTimeout(800);
  await shot("prooimion-light");
  await page.locator(".proo-show button", { hasText: /Close|Kapat/ }).click().catch(() => undefined);

  // Scholion: YouTube videosu yan sütunda, zaman damgalı notlar yanında.
  const lecture = await api("/api/nodes", {
    title: "Big Buck Bunny — notes",
    parentNodeId: null,
    body: [
      "@[youtube](https://www.youtube.com/watch?v=aqz-KE-bpKQ){mode=note}",
      "",
      "## Opening",
      "",
      "[⏱ 0:24](https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=24s) Sunrise over the meadow; the camera drifts in slowly.",
      "",
      "[⏱ 1:12](https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=72s) Bunny wakes up and steps out of his burrow.",
      "",
      "## The three bullies",
      "",
      "[⏱ 2:40](https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=160s) The squirrel and his friends start their pranks.",
      "",
      "- Timing: every gag lands on the cut",
      "- Colour: warm greens against the grey rocks",
      "",
      "[⏱ 5:58](https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=358s) The plan comes together.",
    ].join("\n"),
  });
  await page.evaluate((id) => (location.hash = id), lecture.id);
  await page.locator(".page.has-video-side .nl-video-side iframe").waitFor({ timeout: 15_000 });
  await page.mouse.move(700, 10);
  await page.waitForTimeout(6000);
  await shot("scholion-light");

  // Mnemon: Takvim'de hatırlatıcılar paneli (bugün, yaklaşan, tarihsiz).
  const remAt = (offset: number, h: number, m = 0) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  };
  for (const r of [
    // Görüntü hangi saatte alınırsa alınsın "Gecikmiş" değil, önümüzdeki saatler.
    { title: "Send the chapter draft to Mia", due: Math.ceil((Date.now() + 3_600_000) / 1_800_000) * 1_800_000, nodeId: lecture.id },
    { title: "Water the plants", due: Math.ceil((Date.now() + 3 * 3_600_000) / 1_800_000) * 1_800_000 },
    { title: "Weekly planning", due: remAt(2, 9), repeat: "weekly" },
    { title: "Renew the library books", due: remAt(4, 0), allDay: true },
    { title: "Book train tickets for the spring trip", due: remAt(9, 10) },
    { title: "Read “The Lantern Archive” notes again", due: null },
  ])
    await api("/api/reminders", r);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => (location.hash = "calendar"));
  await page.getByTestId("reminders-panel").getByText("Water the plants").waitFor({ timeout: 10_000 });
  await page.mouse.move(700, 10);
  await page.waitForTimeout(800);
  await shot("mnemon-dark");

  // Toplantılar: Colloquium toplantı notu (kayıt sürerken; toparlanmış not, katılımcılar) ve Ayarlar → Toplantılar.
  const half = 1_800_000;
  const meetStart = Math.floor(Date.now() / half) * half;
  const created = (await api("/api/colloquium/meetings", {
    title: "Launch review",
    start: meetStart,
    end: meetStart + 2 * half,
    attendees: [
      { name: "Mia Torres", email: "mia@example.com" },
      { name: "Sam Okafor", email: "sam@example.com" },
      { name: "Alex", email: "alex@gmail.com", self: true },
    ],
    peopleEnabled: true,
    ownEmails: ["alex@gmail.com"],
    lang: "en",
  })) as unknown as { note: { id: string; body: string } };
  const meetingBody = composeEnhancedBody(
    created.note.body.replace(/- \n?$/, "- Installer sizes look fine on every OS\n- Ask Mia about the banner for the site\n"),
    {
      summary: [
        "### Summary",
        "",
        "The team agreed to ship 3.5 on Thursday once the installers pass on every OS (12:40). Mia will refresh the site the same day; Sam owns the release notes (18:05).",
        "",
        "### Decisions",
        "",
        "- Ship on Thursday, no version bump (12:40)",
        "- Keep the web release in step with the desktop app (21:15)",
      ].join("\n"),
      actions: [
        { text: "Publish the installers for every OS", owner: "Sam" },
        { text: "Update the site and the download button", owner: "Mia" },
        { text: "Send the release notes to the newsletter", owner: "Alex" },
      ],
    },
    { title: "Meeting note · Eidolon", actions: "Action items" },
  );
  await page.evaluate(
    async ([id, body]) => void (await fetch(`/api/nodes/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ body }) })),
    [created.note.id, meetingBody] as const,
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate((id) => (location.hash = id), created.note.id);
  await page.getByTestId("col-bar").waitFor({ timeout: 10_000 });
  // Kayıt: mikrofon yerine yapay bir ses (sistem izni beklenmesin); bilgisayar sesi kapalı.
  await page.evaluate(() => {
    (window as unknown as { nularcheTestMic: () => MediaStream }).nularcheTestMic = () => {
      const ac = new AudioContext();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      gain.gain.value = 0.45;
      osc.connect(gain);
      const dest = ac.createMediaStreamDestination();
      gain.connect(dest);
      osc.start();
      return dest.stream;
    };
  });
  const sysBox = page.getByTestId("col-bar").locator("input[type=checkbox]");
  if ((await sysBox.count()) && (await sysBox.isChecked())) await sysBox.uncheck();
  await page.getByTestId("col-start").click();
  await page.getByTestId("col-privacy-ok").click().catch(() => undefined);
  await page.getByTestId("col-pause").waitFor({ timeout: 10_000 });
  await page.mouse.move(700, 10);
  await page.waitForTimeout(12_500);
  await shot("colloquium-dark");
  // Ayarlar görüntüsü varsayılanlarla: kayıt arkada sürer (bitince toparlama başlardı), bilgisayar sesi yeniden açılır.
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator(".sidebar-foot .side-btn").last().click();
  await page.getByRole("tab", { name: "Meetings" }).click();
  await page.getByText("Colloquium", { exact: true }).first().waitFor();
  const systemSetting = page.getByRole("checkbox", { name: /Also record the computer's audio/ });
  if (!(await systemSetting.isChecked())) await systemSetting.check();
  await page.waitForTimeout(800);
  await shot("meetings-settings-light");
  await page.keyboard.press("Escape");
  // Kayıt sürerken pencere kapanmaz ("kayıt sürüyor" koruması); görüntüler alındıktan sonra kayıt bitirilir.
  await page.getByTestId("col-stop").click();
  await page.getByTestId("col-start").waitFor({ timeout: 30_000 }).catch(() => undefined);
  console.log(`Ekran görüntüleri: ${out}`);
} catch (err) {
  // Hata anındaki ekran (teşhis için) ham klasöre "hata.png" olarak yazılır; çerçeveleme onu atlar.
  await page.screenshot({ path: path.join(out, "hata.png") }).catch(() => undefined);
  throw err;
} finally {
  await app.close();
  calendarServer.close();
  geminiServer.close();
  await fakeDrive.close();
}

/** Lectio görüntüsü için küçük, metin içeren bir PDF (Helvetica). */
function samplePdf(): string {
  const lines = [
    "Memory is a reconstructive process.",
    "The archive shapes what we remember.",
    "Every act of recall rebuilds the past from the present.",
    "Forgetting is as social as remembering.",
    "What a society keeps says who it wants to be.",
  ];
  const stream = `BT /F1 15 Tf 72 720 Td 18 TL ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return `${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
