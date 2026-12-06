// Mnemon masaüstü tarafı: zamanı gelen hatırlatıcılar için işletim sisteminin bildirimi (macOS Bildirim Merkezi,
// Windows Eylem Merkezi, Linux bildirimleri) ve Mac'te Apple Anımsatıcılar ile iki yönlü eşitleme.
// - Zamanlayıcı ana süreçte çalışır: pencere kapalı ya da gizliyken de bildirir. Uygulama kapalıyken geçenler açılışta
//   bir kez (çoksa tek bir özet bildirimle) gösterilir.
// - Apple eşitlemesi Anımsatıcılar'ın "Nularche" listesini osascript (JXA) ile okur ve yazar; ilk kullanımda macOS
//   izin ister. Apple'a eşitlenen hatırlatıcıları Apple kendisi hatırlatır, Nularche ayrıca bildirmez.
// Kurallar ve dosya biçimi çekirdekte (core/src/reminders.ts, core/src/reminders-apple.ts).

import { BrowserWindow, ipcMain, Notification } from "electron";
import { readPrefs } from "../../core/src/prefs.ts";
import { ReminderStore, type Reminder } from "../../core/src/reminders.ts";
import { AppleDenied, syncApple } from "./apple-reminders.ts";
import { d } from "./i18n.ts";

const CHECK_MAX_MS = 60_000;
const APPLE_EVERY_MS = 2 * 60_000;

export interface AppleSettings {
  enabled?: boolean;
  lastSync?: number;
  lastError?: string | null;
}

export interface RemindersContext {
  window: () => BrowserWindow | null;
  originRoot: () => string | null;
  apple: () => AppleSettings;
  saveApple: (s: AppleSettings) => Promise<void>;
}

export function registerReminders(ctx: RemindersContext): { start(): void; stop(): void } {
  let timer: NodeJS.Timeout | null = null;
  let appleTimer: NodeJS.Timeout | null = null;
  let first = true;
  let syncing: Promise<unknown> | null = null;
  const store = () => {
    const root = ctx.originRoot();
    return root ? new ReminderStore(root) : null;
  };
  const appleOn = () => process.platform === "darwin" && !!ctx.apple().enabled;

  const openFromNotification = (id: string) => {
    const w = ctx.window();
    if (!w || w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    w.webContents.send("nularche:reminder-open", id);
  };

  const notify = (title: string, body: string, id?: string) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent: false });
    if (id) n.on("click", () => openFromNotification(id));
    n.show();
  };

  async function check() {
    timer = null;
    const s = store();
    try {
      if (!s) return;
      const prefs = await readPrefs(s.root).catch(() => ({}) as Record<string, unknown>);
      const enabled = (prefs as Record<string, unknown>).reminderNotify !== false;
      const due = await s.due(Date.now(), (r) => appleOn() && !!r.apple);
      if (due.length) {
        if (enabled) {
          if (first && due.length > 3) notify(d("rem.notifyTitle"), d("rem.missed", { n: due.length }), due[0].id);
          else for (const r of due.slice(0, 5)) notify(r.title, r.notes?.slice(0, 200) || d("rem.notifyTitle"), r.id);
        }
        await s.markAlerted(due);
      }
      first = false;
    } catch {
      // Origin yok ya da okunamadı: bir sonraki turda yeniden denenir
    } finally {
      const next = s ? await s.nextAlertIn().catch(() => null) : null;
      timer = setTimeout(() => void check(), Math.max(1000, Math.min(next ?? CHECK_MAX_MS, CHECK_MAX_MS)));
      timer.unref?.();
    }
  }

  async function runApple(): Promise<{ ok: boolean; error?: string; denied?: boolean; at?: number }> {
    if (!appleOn()) return { ok: false, error: "off" };
    const s = store();
    if (!s) return { ok: false, error: "no_origin" };
    if (syncing) await syncing.catch(() => undefined);
    const job = (async () => {
      try {
        const res = await syncApple(s, ctx.apple().lastSync ?? 0);
        await ctx.saveApple({ ...ctx.apple(), lastSync: res.at, lastError: null });
        ctx.window()?.webContents.send("nularche:reminders-synced");
        return { ok: true, at: res.at };
      } catch (e) {
        const denied = e instanceof AppleDenied;
        const error = denied ? "denied" : (e as Error).message;
        await ctx.saveApple({ ...ctx.apple(), lastError: error });
        return { ok: false, error, denied };
      }
    })();
    syncing = job;
    try {
      return await job;
    } finally {
      syncing = null;
    }
  }

  const scheduleApple = () => {
    if (appleTimer) clearInterval(appleTimer);
    appleTimer = null;
    if (!appleOn()) return;
    void runApple();
    appleTimer = setInterval(() => void runApple(), APPLE_EVERY_MS);
    appleTimer.unref?.();
  };

  ipcMain.handle("nularche:reminders-apple-status", () => ({ available: process.platform === "darwin", ...ctx.apple() }));
  ipcMain.handle("nularche:reminders-apple-set", async (_e, enabled: unknown) => {
    if (process.platform !== "darwin") return { ok: false, error: "unavailable" };
    await ctx.saveApple({ ...ctx.apple(), enabled: enabled === true, ...(enabled === true ? {} : { lastError: null }) });
    scheduleApple();
    return enabled === true ? runApple() : { ok: true };
  });
  ipcMain.handle("nularche:reminders-apple-sync", () => runApple());
  // Arayüz hatırlatıcıyı değiştirdi: zamanlayıcı yeniden hesaplanır, Apple'a kısa süre sonra yazılır.
  let changeTimer: NodeJS.Timeout | null = null;
  ipcMain.on("nularche:reminders-changed", () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void check(), 500);
    if (appleOn()) {
      if (changeTimer) clearTimeout(changeTimer);
      changeTimer = setTimeout(() => void runApple(), 3000);
    }
  });

  return {
    start() {
      if (timer) clearTimeout(timer);
      first = true;
      timer = setTimeout(() => void check(), 3000);
      scheduleApple();
    },
    stop() {
      if (timer) clearTimeout(timer);
      if (appleTimer) clearInterval(appleTimer);
      if (changeTimer) clearTimeout(changeTimer);
      timer = appleTimer = changeTimer = null;
    },
  };
}

export type { Reminder };
