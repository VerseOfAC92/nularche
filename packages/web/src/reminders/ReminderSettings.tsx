// Ayarlar → Takvim → Mnemon: bildirimler ve (Mac'te) Apple Anımsatıcılar eşitlemesi. Web sürümünde tarayıcı bildirim
// izni buradan istenir.

import { useEffect, useState } from "react";
import { desktop, webSession } from "../desktop.ts";
import { locale, t } from "../i18n/index.ts";
import { usePref } from "../prefs.ts";
import { askNotificationPermission } from "./web-alerts.ts";
import { remindersChanged } from "./reminders-state.ts";

type AppleStatus = { available: boolean; enabled?: boolean; lastSync?: number; lastError?: string | null };

export function ReminderSettings({ onToast }: { onToast: (m: string) => void }) {
  const [notify, setNotify] = usePref<boolean>("reminderNotify", true);
  const [apple, setApple] = useState<AppleStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(typeof Notification !== "undefined" && webSession ? Notification.permission === "denied" : false);
  useEffect(() => {
    void desktop?.remindersAppleStatus?.().then(setApple, () => undefined);
  }, []);
  const refresh = async () => setApple((await desktop?.remindersAppleStatus?.()) ?? null);
  const report = (res: { ok: boolean; error?: string; denied?: boolean } | undefined) => {
    if (!res || res.ok) return remindersChanged();
    onToast(res.denied ? t("rem.appleDenied") : t("rem.appleFailed", { error: res.error ?? "" }));
  };
  const setAppleOn = async (on: boolean) => {
    setBusy(true);
    report(await desktop?.remindersAppleSet?.(on));
    await refresh();
    setBusy(false);
  };
  const syncNow = async () => {
    setBusy(true);
    report(await desktop?.remindersAppleSync?.());
    await refresh();
    setBusy(false);
  };
  const toggleNotify = async (on: boolean) => {
    setNotify(on);
    if (on && webSession) setDenied(!(await askNotificationPermission()));
  };

  return (
    <>
      <p className="muted small">{t("rem.settingsHint")}</p>
      <label className="check">
        <input type="checkbox" checked={notify} onChange={(e) => void toggleNotify(e.target.checked)} data-testid="rem-notify" /> {t("rem.notifyOn")}
      </label>
      {webSession && <p className="muted small">{denied ? t("rem.webDenied") : t("rem.webNotify")}</p>}
      {apple?.available ? (
        <div className="rem-apple-settings">
          <label className="check">
            <input type="checkbox" checked={!!apple.enabled} disabled={busy} onChange={(e) => void setAppleOn(e.target.checked)} data-testid="rem-apple" /> {t("rem.appleSync")}
          </label>
          <p className="muted small">{t("rem.appleHint")}</p>
          {apple.enabled && (
            <div className="row">
              <button className="secondary small-btn" disabled={busy} onClick={() => void syncNow()}>
                {t("rem.appleSyncNow")}
              </button>
              {apple.lastError ? (
                <span className="muted small">{apple.lastError === "denied" ? t("rem.appleDenied") : t("rem.appleFailed", { error: apple.lastError })}</span>
              ) : apple.lastSync ? (
                <span className="muted small">{t("rem.appleSynced", { time: new Date(apple.lastSync).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) })}</span>
              ) : null}
            </div>
          )}
        </div>
      ) : (
        <p className="muted small">{t("rem.appleOnlyMac")}</p>
      )}
    </>
  );
}
