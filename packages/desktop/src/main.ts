// Nularche masaüstü uygulaması: Electron ana süreci.
// Yerel sunucuyu süreç içinde başlatır, arayüzü bir pencerede açar ve küçük bir köprü (preload)
// üzerinden yalnızca masaüstüne özgü işlemleri sunar. `nularche://` derin bağlantılarını ve
// .nlc/.nla dosyalarını karşılar. Uygulama hiçbir AI kimlik bilgisine dokunmaz; AI işi kullanıcının
// seçtiği resmi araçta (Claude, ChatGPT, Gemini) "nularche" MCP sunucusuyla yapılır.

import { randomBytes } from "node:crypto";
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeTheme, Notification, powerMonitor, safeStorage, session, shell, type BrowserWindowConstructorOptions, type MenuItemConstructorOptions } from "electron";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { exportArchive, importArchive, type ArchiveKind } from "../../core/src/archive.ts";
import { exportMarkdownZip, exportPageHtml, exportSite } from "../../core/src/export.ts";
import { exportPageDocument } from "../../core/src/export-doc.ts";
import { importFiles, IMPORTABLE_EXTS, type ImportFile } from "../../core/src/import.ts";
import type { McpEntry } from "../../core/src/ai-clients.ts";
import { registerAiIpc, type AiSettings } from "./ai.ts";
import { registerCalendarIpc } from "./calendar.ts";
import { registerReminders, type AppleSettings } from "./reminders.ts";
import { registerGrapheus } from "./grapheus.ts";
import { registerDriveIpc } from "./drive.ts";
import { attachContextMenu } from "./context-menu.ts";
import { registerBackupIpc, type OriginBackup } from "./backup.ts";
import { describeError } from "../../core/src/errors.ts";
import { d, desktopLang, isLang, setDesktopLang, systemLang, type Lang } from "./i18n.ts";
import { loadOrigin, type Origin } from "../../core/src/origin.ts";
import { startServer, type RunningServer } from "../../server/src/app.ts";

/** Bu çalıştırmanın yerel API oturum anahtarı (her açılışta yeni; diske yazılmaz). */
const SESSION_TOKEN = randomBytes(32).toString("base64url");

const REPO = "VerseOfAC92/nularche";
const PROTOCOL = "nularche";
const ARCHIVE_EXTS = [".nlc", ".nla"];
const DARK_BG = "#0b0d10";
const LIGHT_BG = "#eef1f4";

type ThemeChoice = "dark" | "light" | "system";
const isTheme = (v: unknown): v is ThemeChoice => v === "dark" || v === "light" || v === "system";

// --- İşletim sistemi dizin standartları (RFC-001 §3.3) ---------------------------------------
//   macOS   config: ~/Library/Preferences/io.nularche.app   data: ~/Library/Application Support/Nularche
//   Windows config: %APPDATA%\Nularche\config               data: %LOCALAPPDATA%\Nularche\data
//   Linux   config: ~/.config/nularche                      data: ~/.local/share/nularche
function platformDirs(): { config: string; data: string } {
  const home = homedir();
  if (process.platform === "darwin") {
    return { config: path.join(home, "Library/Preferences/io.nularche.app"), data: path.join(home, "Library/Application Support/Nularche") };
  }
  if (process.platform === "win32") {
    const roaming = process.env.APPDATA || path.join(home, "AppData/Roaming");
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData/Local");
    return { config: path.join(roaming, "Nularche", "config"), data: path.join(local, "Nularche", "data") };
  }
  return {
    config: path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "nularche"),
    data: path.join(process.env.XDG_DATA_HOME || path.join(home, ".local/share"), "nularche"),
  };
}

// Test ve taşınabilir kullanım için tek bir klasör seçilebilir (ayarlar ve veriler onun altına).
const override = process.env.NULARCHE_USER_DATA ? path.resolve(process.env.NULARCHE_USER_DATA) : null;
const dirs = override ? { config: path.join(override, "config"), data: path.join(override, "data") } : platformDirs();
app.setName("Nularche");
// README görselleri (scripts/screenshots.ts): yalnızca uçtan uca modda, istenen piksel yoğunluğuyla çizilir.
if (process.env.NULARCHE_E2E && process.env.NULARCHE_SCALE) app.commandLine.appendSwitch("force-device-scale-factor", process.env.NULARCHE_SCALE);
app.setPath("userData", dirs.data);
// Colloquium: macOS'ta bilgisayarın sesi (sistem sesi) ekran paylaşımı yoluyla Core Audio dokunuşuyla alınır
// (macOS 14.2+; kullanıcı "Ekran ve Sistem Sesi Kaydı" iznini verir). Windows'ta yerleşiktir; Linux'ta yalnızca mikrofon.
if (process.platform === "darwin") app.commandLine.appendSwitch("enable-features", "MacCatapLoopbackAudioForScreenShare,MacLoopbackAudioForScreenShare");

interface Settings extends AiSettings {
  originDir?: string;
  /** İlk açılış penceresinde depolama (bu bilgisayar ya da Google Drive) seçildi mi. */
  storageChosen?: boolean;
  /** Sihirbazda klasör değiştirildi: pencere yeniden yüklenince sihirbaz depolama adımından sonra sürer (bir kez). */
  onboardingResume?: boolean;
  skipVersion?: string;
  /** Arayüz dili; seçilmemişse sistem dilinden çıkarılır. */
  language?: Lang;
  /** Görünüm; seçilmemişse ("system") işletim sisteminin koyu/açık teması izlenir. */
  theme?: ThemeChoice;
  /** Otomatik yedekleme ayarları, Origin klasörü başına. */
  backups?: Record<string, OriginBackup>;
  /** Mnemon ↔ Apple Anımsatıcılar eşitlemesi (yalnızca macOS). */
  remindersApple?: AppleSettings;
}

const settingsPath = () => path.join(dirs.config, "settings.json");

async function loadSettings(): Promise<Settings> {
  try {
    return JSON.parse(await readFile(settingsPath(), "utf8"));
  } catch {
    return {};
  }
}

async function saveSettings(s: Settings): Promise<void> {
  await mkdir(dirs.config, { recursive: true });
  await writeFile(settingsPath(), JSON.stringify(s, null, 2));
}

/** Paketli uygulamada kaynak dosyaları `resources/`, geliştirmede `dist-desktop/` altındadır. */
function resourcePath(name: string): string {
  return app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), "dist-desktop", name);
}

function webDist(): string {
  return app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(app.getAppPath(), "packages/web/dist");
}

/**
 * MCP sunucusu betiği veri klasörüne kopyalanır; böylece Claude Desktop'taki kayıt uygulama
 * güncellense ya da (Linux AppImage gibi) her açılışta farklı yere bağlansa da geçerli kalır.
 */
async function installMcpScript(): Promise<string> {
  const target = path.join(dirs.data, "mcp", "nularche-mcp.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(resourcePath("mcp.mjs"), target);
  return target;
}

/** AI aracının MCP sunucusunu başlatırken kullanacağı komut: uygulamanın kendi ikilisi Node olarak. */
function mcpEntry(mcpScript: string, originDir: string): McpEntry {
  const command = process.env.APPIMAGE || process.execPath;
  return { command, args: [mcpScript], env: { ELECTRON_RUN_AS_NODE: "1", NULARCHE_ORIGIN: originDir } };
}

const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

/** Apple Silicon bir Mac'te Intel (x64) sürümü Rosetta ile çalışıyorsa doğru sürüm önerilir. */
function wrongArchitecture(): boolean {
  return process.platform === "darwin" && app.runningUnderARM64Translation;
}

/** Uygulama geçici bir konumdan (DMG, İndirilenler karantinası) çalışıyorsa MCP kaydı kalıcı olmaz. */
function unstableLocation(): string | null {
  if (wrongArchitecture()) {
    return d("warn.rosetta");
  }
  const exe = process.execPath;
  if (process.platform === "darwin" && (exe.startsWith("/Volumes/") || exe.includes("/AppTranslocation/"))) {
    return d("warn.translocated");
  }
  return null;
}

/**
 * İlk açılışta Origin sessizce "Belgeler/Nularche" olarak hazırlanır (eski sürümlerin klasörü varsa o kullanılır);
 * pencere açılmadan sistem uyarısı gösterilmez. Depolamanın yeri (bu bilgisayar ya da Google Drive) ve klasör
 * uygulamanın ilk açılış penceresinde seçilir ve Ayarlar'dan değiştirilebilir.
 */
function defaultOrigin(): string {
  // Testlerde ve taşınabilir kullanımda (NULARCHE_USER_DATA) varsayılan Origin de o klasörün altındadır; kullanıcının
  // gerçek Belgeler klasörüne dokunulmaz.
  const documents = override ? path.join(override, "Documents") : app.getPath("documents");
  const legacy = [path.join(documents, "nularche", "origin"), path.join(documents, "notlar", "vault")].find((p) => existsSync(p));
  if (legacy) return legacy;
  // "Nularche" adı başka bir şey için kullanılıyorsa (macOS büyük/küçük harf ayırmadığından ör. "nularche" adlı bir
  // proje klasörü) "Nularche Origin" kullanılır.
  const candidates = ["Nularche", "Nularche Origin", ...Array.from({ length: 8 }, (_, i) => `Nularche Origin ${i + 2}`)];
  return path.join(
    documents,
    candidates.find((n) => {
      const p = path.join(documents, n);
      return !existsSync(p) || existsSync(path.join(p, ".nularche", "origin.json"));
    }) ?? "Nularche Origin",
  );
}

const PROJECT_MARKERS = [".git", "package.json", "node_modules", "Cargo.toml", "pyproject.toml", "go.mod"];
const ORIGIN_CONTENT = /\.(md|markdown|png|jpe?g|gif|webp|svg|pdf)$/i;

/**
 * Seçilen klasör boş değil ve bir Origin değilse (ör. bir yazılım projesi) kullanıcıdan onay ister.
 * Nularche bu klasördeki .md dosyalarını Node olarak gösterir ve düzenlenenlere frontmatter ekler.
 */
async function confirmOriginFolder(dir: string): Promise<boolean> {
  if (!existsSync(dir) || existsSync(path.join(dir, ".nularche", "origin.json"))) return true;
  let entries: string[];
  try {
    entries = (await readdir(dir)).filter((e) => e !== ".DS_Store");
  } catch {
    return true;
  }
  const markers = entries.filter((e) => PROJECT_MARKERS.includes(e));
  const foreign = entries.filter((e) => !e.startsWith(".") && path.extname(e) && !ORIGIN_CONTENT.test(e));
  if (markers.length === 0 && foreign.length === 0) return true;
  const { response } = await dialog.showMessageBox({
    type: "warning",
    title: "Nularche",
    message: d("origin.notOrigin"),
    detail: d("origin.notOriginDetail", { dir, files: [...markers, ...foreign].slice(0, 5).join(", ") }),
    buttons: [d("origin.pickOther"), d("origin.useAnyway"), d("common.cancel")],
    defaultId: 0,
    cancelId: 2,
  });
  return response === 1;
}

async function pickFolder(): Promise<string | null> {
  const res = await dialog.showOpenDialog({ title: d("origin.pickTitle"), properties: ["openDirectory", "createDirectory"] });
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
}

let settings: Settings = {};
let server: RunningServer | null = null;
let origin: Origin | null = null;
let win: BrowserWindow | null = null;
let mcpScript = "";
/** Sunucu başlamadan gelen derin bağlantılar ve dosyalar. */
const pendingOpens: string[] = [];
let ready = false;
/**
 * Paketlenmiş uygulama duman testi (scripts/smoke-packaged.ts): NULARCHE_SMOKE=<sonuç dosyası> ile açılan uygulama
 * ilk açılış pencerelerini atlar, geçici bir Origin kullanır, arayüz çizilince doğrulama sonucunu yazar ve kapanır.
 */
const SMOKE = process.env.NULARCHE_SMOKE || null;
/** Duman testinde arayüzün hata ve uyarıları (zaman aşımında sonuç dosyasına yazılır; paket sorunları görünür olsun). */
const smokeLog: string[] = [];

async function finishSmoke(): Promise<void> {
  if (!SMOKE || !win || !server) return;
  const result: Record<string, unknown> = { version: app.getVersion(), platform: process.platform, arch: process.arch };
  try {
    await new Promise((r) => setTimeout(r, 1500));
    result.ui = await win.webContents.executeJavaScript(
      `({ title: document.title, sidebar: !!document.querySelector(".sidebar"), arches: document.body.innerText.includes("Arche") || document.body.innerText.includes("ARCHES"), lang: document.documentElement.lang })`,
    );
    const created = await server.store.create({ title: "Smoke", body: "ok" });
    result.storeRoundtrip = (await server.store.read(created.id)).body.trim() === "ok";
    const res = await fetch(`${server.url}/api/nodes`, { headers: { "x-nularche-token": SESSION_TOKEN } });
    result.api = res.ok && ((await res.json()) as { nodes: unknown[] }).nodes.length >= 1;
    result.pageWidth = await measurePageWidth(created.id);
    result.ok =
      !!(result.ui as { sidebar?: boolean }).sidebar &&
      result.storeRoundtrip === true &&
      result.api === true &&
      (result.pageWidth as { ok: boolean }).ok;
  } catch (err) {
    result.ok = false;
    result.error = String(err);
  }
  await writeFile(SMOKE, JSON.stringify(result, null, 2));
  app.exit(result.ok ? 0 : 1);
}

/**
 * Not sayfasının yazı alanı pencereyle birlikte genişlemeli (sabit bir üst sınır olmadan). CI ekranları küçük olabildiği
 * için %50 yakınlaştırmayla ölçülür: 760→1000 px pencere, 1520→2000 CSS px'lik içerik demektir.
 */
async function measurePageWidth(nodeId: string): Promise<Record<string, unknown>> {
  if (!win) return { ok: false, error: "no window" };
  const w = win;
  const zoom = 0.5;
  w.webContents.send("nularche:navigate", nodeId);
  await w.webContents.executeJavaScript(
    `new Promise((resolve, reject) => { const t0 = Date.now(); (function poll() { if (document.querySelector(".page .ProseMirror")) return resolve(true); if (Date.now() - t0 > 15000) return reject(new Error("note page did not open")); setTimeout(poll, 100); })(); })`,
  );
  w.webContents.setZoomFactor(zoom);
  const measure = async (width: number) => {
    w.setContentSize(width, 700);
    // Gizli pencerede yeniden boyutlanma arayüze gecikmeli ulaşabilir: genişlik yansıyana kadar beklenir.
    return (await w.webContents.executeJavaScript(
      `new Promise((resolve) => { const t0 = Date.now(); (function poll() { if (Math.abs(innerWidth - ${width / zoom}) > 4 && Date.now() - t0 < 5000) return setTimeout(poll, 100); requestAnimationFrame(() => { const p = document.querySelector(".page"); resolve({ viewport: innerWidth, content: Math.round(p.parentElement.getBoundingClientRect().width), text: Math.round(p.querySelector(".ProseMirror").getBoundingClientRect().width) }); }); })(); })`,
    )) as { viewport: number; content: number; text: number };
  };
  const narrow = await measure(760); // minWidth 720'nin üstünde
  const wide = await measure(1000);
  w.webContents.setZoomFactor(1);
  const grew = wide.content - narrow.content;
  // Pencere gerçekten büyümeli ve yazı alanı bu büyümenin çoğunu almalı; eski 780 px sınırı burada takılırdı.
  const ok = grew >= 400 && wide.text - narrow.text >= grew * 0.7 && wide.text >= wide.content * 0.75;
  return { ok, narrow, wide };
}

/** Arayüz yüklenmeden istenen gezinme; arayüz açılışta `renderer-ready` ile alır. */
let pendingNav: string | null = null;
let rendererReady = false;

/**
 * Anlık görüntülerin şifreleme anahtarı: ilk kullanımda rastgele üretilir, işletim sisteminin anahtar zinciriyle
 * (safeStorage) şifreli olarak bu bilgisayarın ayar klasöründe durur; Origin'e ve Drive'a yazılmaz. Anahtar zinciri
 * yoksa anlık görüntüler şifresiz alınır.
 */
async function snapshotKey(): Promise<Buffer | null> {
  const file = path.join(dirs.config, "snapshot-key.bin");
  const e2e = !!process.env.NULARCHE_E2E;
  if (!e2e && !safeStorage.isEncryptionAvailable()) return null;
  const buf = await readFile(file).catch(() => null);
  if (buf) {
    try {
      const hex = e2e ? buf.toString("utf8") : safeStorage.decryptString(buf);
      if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, "hex");
    } catch {
      // okunamadı (ör. anahtar zinciri sıfırlandı)
    }
    // Okunamayan anahtar silinmez: kenara alınır (eski anlık görüntüler onunla açılabilir).
    await rename(file, `${file}.unreadable-${Date.now()}`).catch(() => undefined);
  }
  const key = randomBytes(32);
  await mkdir(dirs.config, { recursive: true });
  await writeFile(file, e2e ? Buffer.from(key.toString("hex")) : safeStorage.encryptString(key.toString("hex")), { mode: 0o600 });
  return key;
}

async function openOrigin(originDir: string): Promise<void> {
  await server?.close();
  server = await startServer({
    originDir,
    webDist: webDist(),
    port: 0,
    token: SESSION_TOKEN,
    // Anahtar açılışta beklenmez: anahtar zinciri izin isterse açılış takılmasın; ilk anlık görüntüde istenir.
    snapshotKey: () => snapshotKey().catch(() => null),
    onAiActivity: () => aiHooks?.onActivity(),
  });
  // Oturum anahtarı bu uygulamanın pencerelerinden yerel sunucuya giden her isteğe başlık olarak eklenir; sayfa
  // betikleri anahtarı göremez. (Çerez kullanılmaz: macOS'ta çerez deposu anahtar zinciri izni ister.)
  const base = server.url;
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${base}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, "x-nularche-token": SESSION_TOKEN } });
  });
  // İzinler: yalnızca uygulamanın kendi sayfası ve yalnızca ses için mikrofon (sesli not, Eidolon ile konuşma) ve
  // panoya yazma; kamera, ekran, konum, bildirim ve diğer izinler reddedilir.
  const own = (url: string | undefined) => !!url && (url === base || url.startsWith(`${base}/`));
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const fromApp = own(details.requestingUrl) || own(wc.getURL());
    if (permission === "media") {
      const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      return callback(fromApp && types.length > 0 && types.every((t) => t === "audio"));
    }
    callback(fromApp && (permission === "clipboard-sanitized-write" || permission === "clipboard-read" || permission === "fullscreen"));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    const fromApp = requestingOrigin === base || requestingOrigin === new URL(base).origin;
    return fromApp && (permission === "media" || permission === "display-capture" || permission === "clipboard-sanitized-write" || permission === "clipboard-read" || permission === "fullscreen");
  });
  // Colloquium: toplantı kaydında bilgisayarın sesi ("loopback"); arayüz görüntü izini hemen kapatır. Yalnızca
  // uygulamanın kendi sayfası isteyebilir. macOS'ta görüntü kaynağı uygulamanın kendi penceresidir: böylece ekran
  // kaydı izni gerekmez, macOS yalnızca "Sistem Sesi Kaydı" iznini (NSAudioCaptureUsageDescription) sorar.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (!own(request.frame?.url) || !request.audioRequested) return callback({});
    if (process.platform === "darwin" && request.frame) return callback({ video: request.frame, audio: "loopback" });
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
      if (!sources[0]) return callback({});
      callback(process.platform === "linux" ? { video: sources[0] } : { video: sources[0], audio: "loopback" });
    } catch {
      callback({});
    }
  });
  origin = await loadOrigin(server.store.root);
  await aiHooks?.resetBaseline();
  calendarHooks?.onOriginChanged();
  driveHooks?.onOriginChanged();
  remindersHooks?.start();
  settings.originDir = originDir;
  await saveSettings(settings);
  if (win) await win.loadURL(server.url);
}

function navigate(nodeId: string): void {
  if (!win || !rendererReady) {
    pendingNav = nodeId;
    if (!win && server) createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  win.webContents.send("nularche:navigate", nodeId);
}

/** `nularche://open?node=…[&origin=…]`, `nularche://capture?text=…` ve .nlc/.nla dosyalarını işler. */
const debug = (...args: unknown[]) => process.env.NULARCHE_DEBUG && console.error("[nularche]", ...args);

async function handleOpen(target: string): Promise<void> {
  debug("open", target, { ready, server: !!server });
  if (!ready || !server) {
    pendingOpens.push(target);
    return;
  }
  try {
    if (target.toLowerCase().startsWith(`${PROTOCOL}://`)) {
      const url = new URL(target);
      const action = url.hostname || url.pathname.replace(/^\/+/, "");
      if (action === "open") {
        const wantOrigin = url.searchParams.get("origin");
        if (wantOrigin && origin && wantOrigin !== origin.id) {
          dialog.showMessageBox({
            type: "info",
            message: d("link.otherOrigin"),
            detail: d("link.otherOriginDetail"),
          });
          return;
        }
        const node = url.searchParams.get("node");
        if (node) navigate(node);
      } else if (action === "capture") {
        const text = (url.searchParams.get("text") ?? "").slice(0, 100_000);
        if (!text.trim()) return;
        const created = await server.store.capture(text, url.searchParams.get("title") ?? undefined);
        navigate(created.id);
      }
      return;
    }
    if (ARCHIVE_EXTS.includes(path.extname(target).toLowerCase())) await importArchiveFile(target);
  } catch (err) {
    dialog.showErrorBox("Nularche", describeError(err, desktopLang()));
  }
}

async function importArchiveFile(file: string): Promise<{ imported: number; rootIds: string[] } | null> {
  if (!server) return null;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: d("archive.importQuestion", { name: path.basename(file) }),
    detail: d("archive.importDetail"),
    buttons: [d("archive.import"), d("common.cancel")],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return null;
  const res = await importArchive(server.store, new Uint8Array(await readFile(file)));
  if (res.rootIds[0]) navigate(res.rootIds[0]);
  return { imported: res.imported, rootIds: res.rootIds };
}

/** Pencere çerçevesi: macOS'ta başlık çubuğunu arayüz çizer (seçilen arka plana uysun diye); trafik ışıkları yerinde kalır.
 * Windows ve Linux'ta yerel çerçeve ve menü çubuğu korunur; renkleri `set-chrome` ile koyu/açık olarak arka plana uyar. */
const frameOptions = (): BrowserWindowConstructorOptions =>
  process.platform === "darwin" ? { titleBarStyle: "hidden", trafficLightPosition: { x: 14, y: 13 } } : {};

/** Arka plan seçiliyken yerel çerçevenin (başlık çubuğu, menüler) koyu/açık görünümü; null ise kullanıcının teması. */
let chromeOverride: "dark" | "light" | null = null;
const applyNativeTheme = () => (nativeTheme.themeSource = chromeOverride ?? settings.theme ?? "system");

/** Tam ekrandayken arayüzün çizdiği başlık çubuğu gizlenir. */
function watchFullScreen(w: BrowserWindow): void {
  const send = (on: boolean) => w.webContents.send("nularche:full-screen", on);
  w.on("enter-full-screen", () => send(true));
  w.on("leave-full-screen", () => send(false));
}

/** Ayrı not pencereleri (Pencere → Notu ayrı pencerede aç). */
const noteWindows = new Set<BrowserWindow>();

function createNoteWindow(nodeId: string): void {
  if (!server) return;
  const w = new BrowserWindow({
    width: 760,
    height: 820,
    minWidth: 420,
    minHeight: 320,
    title: "Nularche",
    backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BG : LIGHT_BG,
    show: false,
    ...frameOptions(),
    webPreferences: {
      preload: resourcePath("preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--nlc-lang=${desktopLang()}`, `--nlc-theme=${settings.theme ?? "system"}`],
    },
  });
  noteWindows.add(w);
  watchFullScreen(w);
  attachContextMenu(w);
  w.once("ready-to-show", () => w.show());
  guardNavigation(w);
  w.on("closed", () => noteWindows.delete(w));
  void w.loadURL(`${server.url}/?window=single#${encodeURIComponent(nodeId)}`);
}

/** Dış bağlantılar varsayılan tarayıcıda açılır; pencere yalnızca yerel sunucuyu gösterir. */
function guardNavigation(w: BrowserWindow): void {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
    else if (server && url.startsWith(`${server.url}/files/`)) {
      // Ekler (PDF, ses, belge) sistemdeki varsayılan uygulamayla açılır.
      try {
        void shell.openPath(server.store.abs(decodeURIComponent(url.slice(server.url.length + 7).split("#")[0])));
      } catch {
        // Origin dışı ya da gizli yol: açma
      }
    }
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (event, url) => {
    if (server && !url.startsWith(server.url)) {
      event.preventDefault();
      if (/^(https?|mailto):/.test(url)) void shell.openExternal(url);
    }
  });
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    title: "Nularche",
    backgroundColor: nativeTheme.shouldUseDarkColors ? DARK_BG : LIGHT_BG,
    show: false,
    ...frameOptions(),
    webPreferences: {
      preload: resourcePath("preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Arayüz dili ilk çizimden önce bilinsin (yerel sunucunun portu her açılışta değiştiği için tarayıcı deposu kalıcı değildir).
      additionalArguments: [`--nlc-lang=${desktopLang()}`, `--nlc-theme=${settings.theme ?? "system"}`],
    },
  });
  watchFullScreen(win);
  attachContextMenu(win);
  win.once("ready-to-show", () => win?.show());
  if (SMOKE) {
    win.webContents.on("console-message", (e) => {
      const ev = e as unknown as { level?: string | number; message?: string };
      if (ev.level === "error" || ev.level === "warning" || ev.level === 2 || ev.level === 3) smokeLog.push(String(ev.message ?? "").slice(0, 500));
    });
    win.webContents.on("render-process-gone", (_e, d) => smokeLog.push(`render-process-gone: ${d.reason}`));
    win.webContents.on("did-fail-load", (_e, code, desc, url) => smokeLog.push(`did-fail-load ${code} ${desc} ${url}`));
    win.webContents.on("preload-error", (_e, p, err) => smokeLog.push(`preload-error ${p}: ${String(err)}`));
    win.webContents.on("did-finish-load", () => smokeLog.push("window: loaded"));
  }
  guardNavigation(win);
  win.on("closed", () => {
    win = null;
    rendererReady = false;
    grapheusHooks?.closePill();
  });
  // Yeniden yüklemede arayüz tekrar `renderer-ready` bildirene kadar gezinmeler kuyruğa alınır.
  win.webContents.on("did-start-navigation", (_e, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) rendererReady = false;
  });
  if (server) void win.loadURL(server.url);
}

/** Arayüzün gönderdiği menü yapısı (komut kimlikleri ve çevrilmiş etiketler). */
interface MenuSpecItem {
  id?: string;
  label?: string;
  accelerator?: string;
  type?: "separator";
  submenu?: MenuSpecItem[];
}
interface MenuSpecGroup {
  id: string;
  label: string;
  items: MenuSpecItem[];
}
let menuSpec: MenuSpecGroup[] = [];
let menuState: Record<string, boolean> = {};

/** Menüden seçilen komutu odaktaki pencerenin arayüzüne iletir. */
function sendCommand(id: string): void {
  const target = BrowserWindow.getFocusedWindow() ?? win;
  target?.webContents.send("nularche:command", id);
}

function specItems(items: MenuSpecItem[]): MenuItemConstructorOptions[] {
  return items.map((i): MenuItemConstructorOptions => {
    if (i.type === "separator") return { type: "separator" };
    if (i.submenu) return { label: i.label, submenu: specItems(i.submenu) };
    const checkable = i.id !== undefined && i.id in menuState;
    return {
      label: i.label,
      // Kısayolu arayüz işler (editör içinde ve dışında aynı davranış); menü yalnızca gösterir.
      accelerator: i.accelerator,
      registerAccelerator: false,
      ...(checkable ? { type: "checkbox" as const, checked: !!menuState[i.id!] } : {}),
      click: () => i.id && sendCommand(i.id),
    };
  });
}

function buildMenu(): void {
  const isMac = process.platform === "darwin";
  const group = (id: string) => specItems(menuSpec.find((g) => g.id === id)?.items ?? []);
  const label = (id: string, fallback: string) => menuSpec.find((g) => g.id === id)?.label ?? fallback;
  const sep: MenuItemConstructorOptions = { type: "separator" };
  const file = group("file");
  const edit = group("edit");
  const format = group("format");
  const view = group("view");
  const go = group("go");
  const focused = BrowserWindow.getFocusedWindow() ?? win;
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    {
      label: d("menu.file"),
      submenu: [
        ...file,
        ...(file.length ? [sep] : []),
        { label: d("menu.openOrigin"), click: () => void changeOrigin() },
        { label: d("menu.revealOrigin"), click: () => settings.originDir && void shell.openPath(settings.originDir) },
        { type: "separator" },
        { label: d("menu.importArchive"), click: () => void pickAndImport() },
        { label: d("menu.exportOrigin"), click: () => void saveArchive(null, "nla") },
        { type: "separator" },
        isMac ? { role: "close", label: d("menu.closeWindow") } : { role: "quit", label: d("menu.quit") },
      ],
    },
    {
      label: d("menu.edit"),
      submenu: [
        { role: "undo" },
        { role: "redo" },
        sep,
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "delete" },
        { role: "selectAll" },
        ...(edit.length ? [sep, ...edit] : []),
      ],
    },
    ...(format.length ? [{ label: label("format", d("menu.format")), submenu: format }] : []),
    {
      label: d("menu.view"),
      submenu: [
        ...view,
        ...(view.length ? [sep] : []),
        { role: "reload" },
        { role: "toggleDevTools" },
        sep,
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        sep,
        { role: "togglefullscreen" },
      ],
    },
    ...(go.length ? [{ label: label("go", d("menu.go")), submenu: go }] : []),
    {
      role: "windowMenu",
      label: d("menu.window"),
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        sep,
        {
          label: d("menu.keepOnTop"),
          type: "checkbox",
          checked: !!focused?.isAlwaysOnTop(),
          click: (item) => {
            const w = BrowserWindow.getFocusedWindow() ?? win;
            w?.setAlwaysOnTop(item.checked, "floating");
          },
        },
        ...(isMac ? [sep, { role: "front" as const }] : [{ role: "close" as const }]),
      ],
    },
    {
      role: "help",
      label: d("menu.help"),
      submenu: [
        { label: d("menu.github"), click: () => void shell.openExternal(`https://github.com/${REPO}`) },
        { label: d("menu.issue"), click: () => void shell.openExternal(`https://github.com/${REPO}/issues`) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Klasördeki (alt klasörler dahil) dosyaları içe aktarma için okur. */
async function readFolder(dir: string): Promise<ImportFile[]> {
  const out: ImportFile[] = [];
  let total = 0;
  const walk = async (abs: string, rel: string) => {
    for (const e of await readdir(abs, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const childAbs = path.join(abs, e.name);
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(childAbs, childRel);
      else if (e.isFile()) {
        const data = new Uint8Array(await readFile(childAbs));
        total += data.length;
        out.push({ path: childRel, data });
        if (out.length > 3000 || total > 300 * 1024 * 1024) throw new Error(d("import.tooMany"));
      }
    }
  };
  await walk(dir, path.basename(dir));
  return out;
}

async function importNotesDialog(kind: "files" | "folder") {
  if (!server) return null;
  const res = await dialog.showOpenDialog({
    title: d(kind === "folder" ? "import.folderTitle" : "import.filesTitle"),
    properties: kind === "folder" ? ["openDirectory"] : ["openFile", "multiSelections"],
    filters: kind === "folder" ? undefined : [{ name: d("import.filter"), extensions: IMPORTABLE_EXTS.map((e) => e.slice(1)) }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  let files: ImportFile[];
  if (kind === "folder") files = await readFolder(res.filePaths[0]);
  else {
    files = [];
    for (const f of res.filePaths) {
      files.push({ path: path.basename(f), data: new Uint8Array(await readFile(f)) });
      // Markdown dosyasının yanındaki göreli resimler de seçimin parçası sayılsın.
      if (/\.(md|markdown|html?)$/i.test(f)) {
        const text = await readFile(f, "utf8");
        for (const m of text.matchAll(/(?:\]\(|src=")(?!https?:|data:|mailto:)([^)"\s]+)/g)) {
          const rel = decodeURIComponent(m[1].replace(/^<|>$/g, ""));
          const abs = path.resolve(path.dirname(f), rel);
          if (!abs.startsWith(path.dirname(f))) continue;
          try {
            files.push({ path: path.posix.join(path.posix.dirname(path.basename(f)), rel.split(path.sep).join("/")), data: new Uint8Array(await readFile(abs)) });
          } catch {
            // ek bulunamadı
          }
        }
      }
    }
  }
  return importFiles(server.store, files);
}

async function changeOrigin(): Promise<string | null> {
  const dir = await pickFolder();
  if (!dir) return null;
  if (!(await confirmOriginFolder(dir))) return changeOrigin();
  await openOrigin(dir);
  return dir;
}

async function pickAndImport(): Promise<{ imported: number; rootIds: string[] } | null> {
  const res = await dialog.showOpenDialog({
    title: d("archive.pickTitle"),
    properties: ["openFile"],
    filters: [{ name: d("archive.filter"), extensions: ["nla", "nlc"] }],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return importArchiveFile(res.filePaths[0]);
}

async function saveArchive(nodeId: string | null, kind: ArchiveKind): Promise<string | null> {
  if (!server) return null;
  let name = origin?.name ?? "Origin";
  if (nodeId) name = (await server.store.read(nodeId)).title;
  const res = await dialog.showSaveDialog({
    defaultPath: `${name.replace(/[\\/:*?"<>|]/g, "-")}.${kind}`,
    filters: [{ name: kind === "nla" ? "Nularche Archive" : "Nularche Container", extensions: [kind] }],
  });
  if (res.canceled || !res.filePath) return null;
  const { data } = await exportArchive(server.store, { rootId: nodeId ?? undefined, kind });
  await writeFile(res.filePath, data);
  return res.filePath;
}

/** Sayfayı Markdown (.zip) ya da tek dosya HTML olarak kaydeder; site için klasör seçtirir ve dosyaları yazar. */
async function exportTo(kind: "md" | "html" | "site" | "rtf" | "docx" | "txt", nodeId: string | null): Promise<string | null> {
  if (!server) return null;
  const lang = desktopLang();
  if (kind === "rtf" || kind === "docx" || kind === "txt") {
    if (!nodeId) return null;
    const doc = await exportPageDocument(server.store, nodeId, kind);
    const res = await dialog.showSaveDialog({
      defaultPath: path.join(app.getPath("documents"), doc.name),
      filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, doc.data);
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  }
  if (kind === "site") {
    const res = await dialog.showOpenDialog({ title: d("export.siteFolder"), properties: ["openDirectory", "createDirectory"], buttonLabel: d("export.siteButton") });
    if (res.canceled || !res.filePaths[0]) return null;
    const dir = res.filePaths[0];
    const { files } = await exportSite(server.store, { rootId: nodeId ?? undefined, lang });
    for (const [rel, data] of Object.entries(files)) {
      const abs = path.join(dir, ...rel.split("/"));
      if (!abs.startsWith(dir + path.sep)) continue;
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, data);
    }
    void shell.openPath(path.join(dir, "index.html"));
    return dir;
  }
  if (!nodeId) return null;
  const out = kind === "html" ? await exportPageHtml(server.store, nodeId, lang) : await exportMarkdownZip(server.store, nodeId);
  const res = await dialog.showSaveDialog({
    defaultPath: path.join(app.getPath("documents"), out.name),
    filters: [kind === "html" ? { name: "HTML", extensions: ["html"] } : { name: "ZIP", extensions: ["zip"] }],
  });
  if (res.canceled || !res.filePath) return null;
  await writeFile(res.filePath, "html" in out ? out.html : out.data);
  shell.showItemInFolder(res.filePath);
  return res.filePath;
}

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

let aiHooks: ReturnType<typeof registerAiIpc> | null = null;
let calendarHooks: ReturnType<typeof registerCalendarIpc> | null = null;
let driveHooks: ReturnType<typeof registerDriveIpc> | null = null;
let remindersHooks: ReturnType<typeof registerReminders> | null = null;
let grapheusHooks: ReturnType<typeof registerGrapheus> | null = null;

function registerIpc(): void {
  aiHooks = registerAiIpc({
    entry: () => mcpEntry(mcpScript, settings.originDir!),
    window: () => win,
    originRoot: () => server?.store.root ?? null,
    settings: () => settings,
    save: async (patch) => {
      settings = { ...settings, ...patch };
      await saveSettings(settings);
    },
    warning: unstableLocation,
    configDir: () => dirs.config,
  });
  calendarHooks = registerCalendarIpc({ window: () => win, originRoot: () => server?.store.root ?? null, configDir: () => dirs.config });
  driveHooks = registerDriveIpc({ window: () => win, originRoot: () => server?.store.root ?? null, configDir: () => dirs.config });
  // Colloquium/Prodromos bildirimleri: tıklanınca pencere öne gelir ve arayüz etiketle ne yapılacağını bilir.
  ipcMain.handle("nularche:notify", (_e, tag: unknown, title: unknown, body: unknown) => {
    if (!Notification.isSupported() || typeof tag !== "string" || typeof title !== "string") return;
    const n = new Notification({ title: title.slice(0, 200), body: typeof body === "string" ? body.slice(0, 400) : "" });
    n.on("click", () => {
      if (!win || win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send("nularche:notify-click", tag);
    });
    n.show();
  });
  ipcMain.handle("nularche:open-audio-capture-privacy", () => {
    if (process.platform === "darwin") void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
  });
  grapheusHooks = registerGrapheus({
    url: () => server?.url ?? null,
    preload: resourcePath("preload.cjs"),
    args: () => [`--nlc-lang=${desktopLang()}`, `--nlc-theme=${settings.theme ?? "system"}`],
    dataDir: () => dirs.data,
    dictate: (data, mime, clean) => aiHooks!.dictate(data, mime, clean),
  });
  remindersHooks = registerReminders({
    window: () => win,
    originRoot: () => server?.store.root ?? null,
    apple: () => settings.remindersApple ?? {},
    saveApple: async (remindersApple) => {
      settings = { ...settings, remindersApple };
      await saveSettings(settings);
    },
  });
  // Depolama: ilk açılış penceresi ve Ayarlar.
  ipcMain.handle("nularche:storage-status", async () => {
    const resume = !!settings.onboardingResume;
    if (resume) {
      settings.onboardingResume = false;
      await saveSettings(settings);
    }
    return { originDir: settings.originDir ?? null, chosen: !!settings.storageChosen, resume };
  });
  ipcMain.handle("nularche:storage-chosen", async (_e, resume: unknown) => {
    settings.storageChosen = true;
    settings.onboardingResume = resume === true;
    await saveSettings(settings);
  });
  registerBackupIpc({
    store: () => server?.store ?? null,
    originDir: () => settings.originDir,
    originName: () => origin?.name ?? "Origin",
    load: () => settings.backups ?? {},
    save: async (backups) => {
      settings = { ...settings, backups };
      await saveSettings(settings);
    },
    label: (key) => d(`backup.${key}`),
  });
  ipcMain.handle("nularche:renderer-ready", () => {
    rendererReady = true;
    if (SMOKE) void finishSmoke();
    const nav = pendingNav;
    pendingNav = null;
    return nav;
  });
  ipcMain.handle("nularche:info", () => ({
    version: app.getVersion(),
    platform: process.platform,
    originDir: settings.originDir,
    warning: unstableLocation(),
  }));
  ipcMain.handle("nularche:change-origin", () => changeOrigin());
  ipcMain.handle("nularche:set-theme", async (_e, theme: unknown) => {
    if (!isTheme(theme)) return;
    settings.theme = theme;
    applyNativeTheme();
    await saveSettings(settings);
  });
  ipcMain.handle("nularche:set-chrome", (_e, mode: unknown) => {
    chromeOverride = mode === "dark" || mode === "light" ? mode : null;
    applyNativeTheme();
  });
  ipcMain.handle("nularche:set-language", async (_e, lang: unknown) => {
    if (!isLang(lang)) return;
    settings.language = lang;
    setDesktopLang(lang);
    await saveSettings(settings);
    buildMenu();
  });
  ipcMain.handle("nularche:reveal-origin", () => settings.originDir && shell.openPath(settings.originDir));
  ipcMain.handle("nularche:copy", (_e, text: unknown) => {
    if (typeof text === "string") clipboard.writeText(text);
  });
  ipcMain.handle("nularche:open-external", (_e, url: unknown) => {
    if (typeof url === "string" && /^https:\/\//.test(url)) return shell.openExternal(url);
  });
  ipcMain.handle("nularche:print-pdf", async (e, suggestedName: unknown) => {
    const name = typeof suggestedName === "string" && suggestedName ? suggestedName.replace(/[\\/:*?"<>|]/g, "-") : "Node";
    const res = await dialog.showSaveDialog({ defaultPath: `${name}.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }] });
    if (res.canceled || !res.filePath) return null;
    // A4, okunur kenar boşlukları (inç) ve altta "sayfa / toplam" numarası; notun dışındaki arayüz yazdırma stilinde gizlidir.
    const data = await e.sender.printToPDF({
      printBackground: false,
      pageSize: "A4",
      margins: { top: 0.6, bottom: 0.7, left: 0.7, right: 0.7 },
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: '<div style="width:100%;font-size:8px;color:#888;text-align:center;font-family:-apple-system,sans-serif"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });
    await writeFile(res.filePath, data);
    return res.filePath;
  });
  ipcMain.handle("nularche:export-archive", (_e, nodeId: unknown, kind: unknown) =>
    saveArchive(typeof nodeId === "string" ? nodeId : null, kind === "nlc" ? "nlc" : "nla"),
  );
  ipcMain.handle("nularche:import-archive", () => pickAndImport());
  ipcMain.handle("nularche:export", async (_e, kind: unknown, nodeId: unknown) => {
    if (kind !== "md" && kind !== "html" && kind !== "site" && kind !== "rtf" && kind !== "docx" && kind !== "txt") return { ok: false, error: "invalid" };
    try {
      return { ok: true, path: await exportTo(kind, typeof nodeId === "string" ? nodeId : null) };
    } catch (err) {
      return { ok: false, error: describeError(err, desktopLang()) };
    }
  });
  ipcMain.handle("nularche:read-clipboard", () => clipboard.readText());
  ipcMain.handle("nularche:print", (e) => {
    e.sender.print({ printBackground: false });
  });
  ipcMain.handle("nularche:open-window", (_e, nodeId: unknown) => {
    if (typeof nodeId === "string" && nodeId) createNoteWindow(nodeId);
  });
  ipcMain.handle("nularche:always-on-top", (e, on: unknown) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    w?.setAlwaysOnTop(!!on, "floating");
    buildMenu();
    return !!w?.isAlwaysOnTop();
  });
  ipcMain.handle("nularche:full-screen", (e, on: unknown) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && w.isFullScreen() !== !!on) w.setFullScreen(!!on);
  });
  ipcMain.handle("nularche:spellcheck", (e, on: unknown) => {
    e.sender.session.setSpellCheckerEnabled(!!on);
  });
  ipcMain.handle("nularche:set-menu", (e, spec: unknown, state: unknown) => {
    // Yalnızca ana pencere menüyü kurar (ayrı not pencereleri aynı menüyü paylaşır).
    if (win && e.sender !== win.webContents) return;
    if (Array.isArray(spec)) menuSpec = spec as MenuSpecGroup[];
    if (state && typeof state === "object") menuState = state as Record<string, boolean>;
    buildMenu();
  });
  ipcMain.handle("nularche:import-notes", (_e, kind: unknown) => importNotesDialog(kind === "folder" ? "folder" : "files"));
  // Notu Finder'da/dosya yöneticisinde gösterir; yol Origin içinde olmalı.
  ipcMain.handle("nularche:reveal-path", (_e, rel: unknown) => {
    if (!settings.originDir || typeof rel !== "string" || !rel) return false;
    const abs = path.resolve(settings.originDir, rel);
    if (path.relative(settings.originDir, abs).startsWith("..")) return false;
    shell.showItemInFolder(abs);
    return true;
  });
  ipcMain.handle("nularche:origin-path", () => settings.originDir ?? null);
  ipcMain.handle("nularche:check-update", async () => {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: "application/vnd.github+json" } });
      if (!res.ok) return null;
      const data = (await res.json()) as { tag_name?: string; html_url?: string };
      if (!data.tag_name || compareVersions(data.tag_name, app.getVersion()) <= 0 || data.tag_name === settings.skipVersion) return null;
      return { version: data.tag_name, url: data.html_url };
    } catch {
      return null;
    }
  });
  ipcMain.handle("nularche:skip-update", async (_e, version: unknown) => {
    if (typeof version === "string") {
      settings.skipVersion = version;
      await saveSettings(settings);
    }
  });
}

/** Komut satırı argümanlarından derin bağlantı ve arşiv dosyalarını ayıklar (Windows/Linux). */
function opensFromArgv(argv: string[]): string[] {
  return argv.slice(1).filter((a) => a.toLowerCase().startsWith(`${PROTOCOL}://`) || ARCHIVE_EXTS.includes(path.extname(a).toLowerCase()));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Geliştirmede (electron .) şema kaydı betik yoluyla yapılmalıdır.
  if (process.defaultApp && process.argv[1]) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  else app.setAsDefaultProtocolClient(PROTOCOL);

  app.on("open-url", (event, url) => {
    event.preventDefault();
    void handleOpen(url);
  });
  app.on("open-file", (event, file) => {
    event.preventDefault();
    void handleOpen(file);
  });
  app.on("second-instance", (_e, argv) => {
    debug("second-instance", argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
    for (const target of opensFromArgv(argv)) void handleOpen(target);
  });
  pendingOpens.push(...opensFromArgv(process.argv));

  app.whenReady().then(async () => {
    // Uyku ve ekran kilidi: açık kilitli notlar hemen kapanır (tüm pencerelerde).
    const systemLock = () => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send("nularche:system-lock"));
    powerMonitor.on("suspend", systemLock);
    powerMonitor.on("lock-screen", systemLock);
    settings = await loadSettings();
    setDesktopLang(settings.language ?? systemLang(app.getLocale()));
    // Yerel menüler, iletişim kutuları ve pencere arka planı da seçilen temaya uysun.
    nativeTheme.themeSource = settings.theme ?? "system";
    if (wrongArchitecture() && !SMOKE) {
      const { response } = await dialog.showMessageBox({
        type: "warning",
        title: "Nularche",
        message: d("rosetta.message"),
        detail: d("rosetta.detail"),
        buttons: [d("rosetta.download"), d("rosetta.later")],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(RELEASES_URL);
    }
    mcpScript = await installMcpScript();
    registerIpc();
    buildMenu();
    if (SMOKE) {
      const limit = Number(process.env.NULARCHE_SMOKE_TIMEOUT_MS || 90_000);
      setTimeout(() => (void writeFile(SMOKE, JSON.stringify({ ok: false, error: "timeout", rendererReady, log: smokeLog.slice(-40) })).finally(() => app.exit(2))), limit);
      settings.originDir = path.join(dirs.data, "smoke-origin");
      settings.onboarded = true;
    }
    if (settings.originDir && !settings.storageChosen && existsSync(settings.originDir)) settings.storageChosen = true; // önceki sürümlerden gelenler
    const originDir = SMOKE ? settings.originDir! : settings.originDir && existsSync(settings.originDir) ? settings.originDir : defaultOrigin();
    try {
      if (SMOKE) smokeLog.push("origin: opening");
      await openOrigin(originDir);
      if (SMOKE) smokeLog.push(`origin: open ${server?.url ?? ""}`);
    } catch (err) {
      if (SMOKE) smokeLog.push(`origin: failed ${String(err)}`);
      dialog.showErrorBox(d("start.failed"), String(err));
      return app.quit();
    }
    createWindow();
    ready = true;
    for (const target of pendingOpens.splice(0)) void handleOpen(target);
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  // Çıkarken bekleyen Drive değişiklikleri gönderilir (en fazla birkaç saniye), sonra sunucu kapanır.
  let quitting = false;
  app.on("will-quit", () => {
    grapheusHooks?.dispose();
    globalShortcut.unregisterAll();
  });
  app.on("before-quit", (e) => {
    if (quitting || !driveHooks) return void server?.close();
    quitting = true;
    e.preventDefault();
    void driveHooks.flush().finally(() => {
      void server?.close();
      app.quit();
    });
  });
}
