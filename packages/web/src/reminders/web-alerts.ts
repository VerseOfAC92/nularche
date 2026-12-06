// Web sürümünde Mnemon bildirimleri: sekme açıkken zamanı gelen hatırlatıcılar tarayıcı bildirimiyle (izin verildiyse)
// ya da uygulama içi uyarıyla gösterilir. Masaüstünde bildirimleri ana süreç gösterir (desktop/src/reminders.ts).

import { api, type Reminder } from "../api.ts";
import { t } from "../i18n/index.ts";
import { getPref } from "../prefs.ts";
import { openReminder } from "./reminders-state.ts";

const MAX_WAIT = 60_000;

/** Tarayıcı bildirim izni (bir kez sorulur); verilmezse false. */
export async function askNotificationPermission(): Promise<boolean> {
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "granted") return true;
  if (Notification.permission === "denied") return false;
  return (await Notification.requestPermission().catch(() => "denied")) === "granted";
}

export function startWebReminderAlerts(onToast: (m: string) => void): () => void {
  let timer = 0;
  let stopped = false;
  const show = (r: Reminder) => {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      const n = new Notification(r.title, { body: r.notes?.slice(0, 200) || t("rem.notifyTitle"), tag: `nularche-${r.id}` });
      n.onclick = () => {
        window.focus();
        openReminder({ reminder: r });
        n.close();
      };
    } else onToast(`⏰ ${r.title}`);
  };
  const tick = async () => {
    if (stopped) return;
    let next: number | null = null;
    try {
      const res = await api.reminderCheck();
      next = res.next;
      if (getPref<boolean>("reminderNotify", true)) {
        if (res.due.length > 3) onToast(t("rem.missed", { n: res.due.length }));
        else res.due.forEach(show);
      }
    } catch {
      // oturum kilitli ya da Origin yok
    }
    if (!stopped) timer = window.setTimeout(() => void tick(), Math.max(1000, Math.min(next ?? MAX_WAIT, MAX_WAIT)));
  };
  timer = window.setTimeout(() => void tick(), 2000);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}
