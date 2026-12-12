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
import { BrowserWindow, clipboard, globalShortcut, ipcMain, Notification, screen, shell, systemPreferences } from "electron";
import { d } from "./i18n.ts";

const run = promisify(execFile);

export interface GrapheusConfig {
  enabled: boolean;
  shortcut: string;
  clean: boolean;
  paste: boolean;
  keepHistory: boolean;
}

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
  dataDir: () => string;
  dictate: (data: string, mime: string, clean: boolean) => Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean; quota?: boolean }>;
}

export function registerGrapheus(ctx: GrapheusContext) {
  let config: GrapheusConfig = { enabled: false, shortcut: "", clean: true, paste: true, keepHistory: true };
  let registered: string | null = null;
  let pill: BrowserWindow | null = null;
  let recording = false;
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

  function notify(body: string) {
    if (Notification.isSupported()) new Notification({ title: "Grapheus", body, silent: true }).show();
  }

  function ensurePill(): BrowserWindow | null {
    const base = ctx.url();
    if (!base) return null;
    if (pill && !pill.isDestroyed()) return pill;
    const area = screen.getPrimaryDisplay().workArea;
    const width = 300;
    const height = 64;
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
      webPreferences: { preload: ctx.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false, additionalArguments: ["--nlc-grapheus=1"] },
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

  async function paste(): Promise<boolean> {
    try {
      if (process.platform === "darwin") {
        if (!systemPreferences.isTrustedAccessibilityClient(false)) {
          systemPreferences.isTrustedAccessibilityClient(true);
          return false;
        }
        await run("osascript", ["-e", 'tell application "System Events" to keystroke "v" using command down']);
        return true;
      }
      if (process.platform === "win32") {
        await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$w = New-Object -ComObject wscript.shell; $w.SendKeys('^v')"], { windowsHide: true });
        return true;
      }
      await run("xdotool", ["key", "--clearmodifiers", "ctrl+v"]);
      return true;
    } catch {
      return false;
    }
  }

  function apply(next: GrapheusConfig): { ok: boolean; error?: string } {
    config = next;
    if (registered) {
      globalShortcut.unregister(registered);
      registered = null;
    }
    if (!next.enabled || !next.shortcut) return { ok: true };
    try {
      if (!globalShortcut.register(next.shortcut, toggle)) return { ok: false, error: d("grapheus.taken") };
    } catch {
      return { ok: false, error: d("grapheus.badShortcut") };
    }
    registered = next.shortcut;
    return { ok: true };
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
  ipcMain.handle("nularche:grapheus-history", () => readHistory());
  ipcMain.handle("nularche:grapheus-clear-history", () => rm(historyFile(), { force: true }));
  ipcMain.handle("nularche:grapheus-permission", () => ({ accessibility: process.platform === "darwin" ? systemPreferences.isTrustedAccessibilityClient(false) : null }));

  // Kayıt penceresi: ses → metin → pano → yapıştır.
  ipcMain.handle("nularche:grapheus-audio", async (_e, data: unknown, mime: unknown) => {
    recording = false;
    if (typeof data !== "string" || typeof mime !== "string") return { ok: false };
    const res = await ctx.dictate(data, mime, config.clean);
    if (!res.ok || !res.text) {
      pill?.hide();
      if (!res.ok) notify(res.needsAuto ? d("grapheus.needsAuto") : res.quota ? d("grapheus.quota") : (res.error ?? d("grapheus.failed")));
      return res;
    }
    const previous = await clipboard.readText();
    await clipboard.writeText(res.text);
    await remember(res.text);
    pill?.hide();
    if (config.paste) {
      // Pencere gizlendikten sonra önceki uygulama odakta kalır; kısa bir bekleme yapıştırmayı güvenli kılar.
      await new Promise((r) => setTimeout(r, 120));
      const pasted = await paste();
      if (!pasted) notify(d("grapheus.copied"));
      else if (previous && previous !== res.text) setTimeout(() => void clipboard.readText().then((now) => (now === res.text ? clipboard.writeText(previous) : undefined)), 1500);
    } else notify(d("grapheus.copied"));
    return res;
  });
  ipcMain.handle("nularche:grapheus-cancel", () => {
    recording = false;
    pill?.hide();
  });
  ipcMain.handle("nularche:open-accessibility", () => {
    if (process.platform === "darwin") void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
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
