// Grapheus: her uygulamada sesli yazma (yalnızca masaüstü). Genel kısayola basınca ekranın altında küçük bir kayıt
// penceresi açılır (odağı almaz, yazdığınız uygulama önde kalır); yeniden basınca kayıt Gemini ile metne çevrilir
// (Onomasticon terimleriyle, istenirse hafifçe temizlenerek), panoya yazılır ve o uygulamaya yapıştırılır.
// Yapıştırma için macOS'ta Erişilebilirlik izni gerekir; izin yoksa metin panoda kalır ve kullanıcıya söylenir.
// Ses yalnızca kullanıcının Gemini anahtarıyla Google'a gider; son dikteler isteğe bağlı olarak yalnızca bu
// bilgisayarda (7 gün, en çok 20) saklanır.

import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { BrowserWindow, clipboard, globalShortcut, ipcMain, screen, shell, systemPreferences } from "electron";
import { d } from "./i18n.ts";

const run = promisify(execFile);

export interface GrapheusConfig {
  enabled: boolean;
  shortcut: string;
  clean: boolean;
  paste: boolean;
  keepHistory: boolean;
}

/** Kayıt penceresine dönen sonuç: pencere bunu birkaç saniye gösterir (yapıştırıldıysa hemen kapanır). */
export interface GrapheusResult {
  outcome: "pasted" | "copied" | "empty" | "error";
  message?: string;
  /** Kullanıcının açması gereken ayar (pencerede düğme olarak gösterilir). */
  action?: "accessibility" | "automation";
}

/** Yapıştırmanın sonucu: macOS'ta Erişilebilirlik izni yoksa ya da System Events'i denetleme izni verilmediyse. */
type PasteResult = "ok" | "accessibility" | "automation" | "failed";

interface HistoryItem {
  at: number;
  text: string;
}

const HISTORY_MAX = 20;
const HISTORY_DAYS = 7;

export interface GrapheusContext {
  /** Uygulamanın yerel sunucu adresi (kayıt penceresi buradan yüklenir). */
  url: () => string | null;
  preload: string;
  /** Pencerenin dil ve tema argümanları (ana pencereyle aynı). */
  args: () => string[];
  dataDir: () => string;
  dictate: (data: string, mime: string, clean: boolean) => Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean; quota?: boolean }>;
}

export function registerGrapheus(ctx: GrapheusContext) {
  let config: GrapheusConfig = { enabled: false, shortcut: "", clean: true, paste: true, keepHistory: true };
  let registered: string | null = null;
  let pill: BrowserWindow | null = null;
  let pillArgs = "";
  let recording = false;
  let suspended = false;
  let askedAccess = false;
  const historyFile = () => path.join(ctx.dataDir(), "grapheus-history.json");

  async function readHistory(): Promise<HistoryItem[]> {
    try {
      const list = JSON.parse(await readFile(historyFile(), "utf8")) as HistoryItem[];
      const min = Date.now() - HISTORY_DAYS * 86_400_000;
      return Array.isArray(list) ? list.filter((x) => typeof x?.text === "string" && typeof x.at === "number" && x.at >= min).slice(0, HISTORY_MAX) : [];
    } catch {
      return [];
    }
  }

  async function remember(text: string) {
    if (!config.keepHistory) return;
    const list = [{ at: Date.now(), text }, ...(await readHistory())].slice(0, HISTORY_MAX);
    await mkdir(ctx.dataDir(), { recursive: true });
    await writeFile(historyFile(), JSON.stringify(list), { mode: 0o600 });
  }

  function ensurePill(): BrowserWindow | null {
    const base = ctx.url();
    if (!base) return null;
    const args = ctx.args();
    // Dil ya da tema değiştiyse boştaki pencere yenisiyle değişir.
    if (pill && !pill.isDestroyed() && !recording && pillArgs !== args.join(" ")) pill.destroy();
    if (pill && !pill.isDestroyed()) return pill;
    pillArgs = args.join(" ");
    const area = screen.getPrimaryDisplay().workArea;
    const width = 480;
    const height = 84;
    pill = new BrowserWindow({
      width,
      height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + area.height - height - 24),
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      show: false,
      hasShadow: false,
      ...(process.platform === "darwin" ? { type: "panel" } : {}),
      webPreferences: { preload: ctx.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false, additionalArguments: ["--nlc-grapheus=1", ...args] },
    });
    pill.setAlwaysOnTop(true, "floating");
    pill.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    void pill.loadURL(`${base}/#/grapheus`);
    pill.on("closed", () => {
      pill = null;
      recording = false;
    });
    return pill;
  }

  /** Kısayol: kayıt yoksa başlatır, varsa bitirir (pencere sesi gönderir). */
  function toggle() {
    const w = ensurePill();
    if (!w) return;
    const send = () => {
      if (!recording) w.showInactive();
      w.webContents.send("nularche:grapheus-toggle");
      recording = !recording;
    };
    if (w.webContents.isLoading()) w.webContents.once("did-finish-load", send);
    else send();
  }

  async function paste(): Promise<PasteResult> {
    try {
      if (process.platform === "darwin") {
        // Ayarlarda açık görünen izin uygulamanın önceki bir sürümüne ait olabilir (imza değişince macOS onu bu
        // sürüme uygulamaz ve yeniden sormaz); bu durumda da false döner.
        if (!systemPreferences.isTrustedAccessibilityClient(false)) {
          if (!askedAccess) systemPreferences.isTrustedAccessibilityClient(true);
          askedAccess = true;
          return "accessibility";
        }
        try {
          await run("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down']);
        } catch (err) {
          // -1743: Otomasyon'da Nularche'nin System Events'i denetlemesine izin verilmemiş.
          const detail = `${(err as { stderr?: string }).stderr ?? ""} ${(err as Error).message}`;
          if (process.env.NULARCHE_DEBUG) console.error("[grapheus] paste", detail);
          return /-1743|not allowed|izin/i.test(detail) ? "automation" : "failed";
        }
        return "ok";
      }
      if (process.platform === "win32") {
        await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$w = New-Object -ComObject wscript.shell; $w.SendKeys('^v')"], { windowsHide: true });
        return "ok";
      }
      await run("xdotool", ["key", "--clearmodifiers", "ctrl+v"]);
      return "ok";
    } catch (err) {
      if (process.env.NULARCHE_DEBUG) console.error("[grapheus] paste", (err as Error).message);
      return "failed";
    }
  }

  function register(shortcut: string): { ok: boolean; error?: string } {
    try {
      if (!globalShortcut.register(shortcut, toggle)) return { ok: false, error: d("grapheus.taken") };
    } catch {
      return { ok: false, error: d("grapheus.badShortcut") };
    }
    registered = shortcut;
    return { ok: true };
  }

  /** Yeni ayarı uygular. Yeni kısayol alınamazsa önceki kısayol ve ayar korunur. */
  function apply(next: GrapheusConfig): { ok: boolean; error?: string } {
    const previous = registered;
    if (registered) globalShortcut.unregister(registered);
    registered = null;
    if (!next.enabled || !next.shortcut || suspended) {
      config = next;
      return { ok: true };
    }
    const res = register(next.shortcut);
    if (!res.ok) {
      if (previous && config.enabled) register(previous);
      return res;
    }
    config = next;
    return res;
  }

  ipcMain.handle("nularche:grapheus-configure", (_e, raw: unknown) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    return apply({
      enabled: r.enabled === true,
      shortcut: typeof r.shortcut === "string" ? r.shortcut.slice(0, 60) : "",
      clean: r.clean !== false,
      paste: r.paste !== false,
      keepHistory: r.keepHistory !== false,
    });
  });
  // Ayarlarda yeni kısayol kaydedilirken genel kısayol bırakılır; yoksa basılan tuşlar dikteyi başlatırdı.
  ipcMain.handle("nularche:grapheus-suspend", (_e, on: unknown) => {
    suspended = on === true;
    if (suspended && registered) {
      globalShortcut.unregister(registered);
      registered = null;
    } else if (!suspended && !registered && config.enabled && config.shortcut) register(config.shortcut);
  });
  ipcMain.handle("nularche:grapheus-history", () => readHistory());
  ipcMain.handle("nularche:grapheus-clear-history", () => rm(historyFile(), { force: true }));
  ipcMain.handle("nularche:grapheus-permission", () => ({ accessibility: process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(false) : null }));

  // Kayıt penceresi: ses → metin → pano → yapıştır.
  // Kayıt penceresi: ses → metin → pano → yapıştır. Sonuç pencerede gösterilir (bildirimler kapalı olabilir).
  ipcMain.handle("nularche:grapheus-audio", async (_e, data: unknown, mime: unknown): Promise<GrapheusResult> => {
    recording = false;
    if (typeof data !== "string" || typeof mime !== "string") return { outcome: "error", message: d("grapheus.failed") };
    const res = await ctx.dictate(data, mime, config.clean);
    if (!res.ok) {
      if (process.env.NULARCHE_DEBUG) console.error("[grapheus]", res);
      return { outcome: "error", message: res.needsAuto ? d("grapheus.needsAuto") : res.quota ? d("grapheus.quota") : res.error || d("grapheus.failed") };
    }
    const text = res.text?.trim() ?? "";
    if (!text) return { outcome: "empty", message: d("grapheus.empty") };
    const previous = await clipboard.readText();
    await clipboard.writeText(text);
    await remember(text);
    if (!config.paste) return { outcome: "copied", message: d("grapheus.copiedOnly") };
    // Pencere odağı almadığı için yazdığınız uygulama önde kalır; kısa bir bekleme yapıştırmayı güvenli kılar.
    await new Promise((r) => setTimeout(r, 120));
    const pasted = await paste();
    if (pasted === "accessibility") return { outcome: "copied", message: d("grapheus.copiedAccess"), action: "accessibility" };
    if (pasted === "automation") return { outcome: "copied", message: d("grapheus.copiedAutomation"), action: "automation" };
    if (pasted === "failed") return { outcome: "copied", message: d("grapheus.copiedOnly") };
    if (previous && previous !== text) setTimeout(() => void clipboard.readText().then((now) => (now === text ? clipboard.writeText(previous) : undefined)), 1500);
    return { outcome: "pasted", message: d("grapheus.pasted") };
  });
  ipcMain.handle("nularche:grapheus-cancel", () => {
    recording = false;
    pill?.hide();
  });
  ipcMain.handle("nularche:open-accessibility", () => {
    if (process.platform === "darwin") void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
  });
  ipcMain.handle("nularche:open-automation", () => {
    if (process.platform === "darwin") void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation");
  });

  return {
    /** Ana pencere kapanınca gizli kayıt penceresi de kapanır (Windows/Linux'ta uygulama kapanabilsin). */
    closePill() {
      if (process.platform !== "darwin") pill?.destroy();
    },
    dispose() {
      if (registered) globalShortcut.unregister(registered);
      registered = null;
      pill?.destroy();
    },
  };
}
