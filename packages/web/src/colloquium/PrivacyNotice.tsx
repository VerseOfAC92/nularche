// İlk toplantı kaydından önce bir kez gösterilen bilgilendirme: kayıt nereye gider (yalnızca kullanıcının kendi
// Gemini anahtarıyla Google'a), ücretsiz katmanın şartı, katılımcılara haber verme sorumluluğu ve saklama süresi.

import { useEffect, useState } from "react";
import { t } from "../i18n/index.ts";
import { getPref, setPref } from "../prefs.ts";
import { Icon } from "../ui/Icon.tsx";

let pending: ((ok: boolean) => void) | null = null;
const OPEN = "nularche:colloquium-privacy";

/** Kullanıcı bilgilendirmeyi daha önce onayladıysa hemen true; değilse pencereyi açar ve cevabı bekler. */
export function askPrivacyAck(): Promise<boolean> {
  if (getPref<boolean>("colloquiumPrivacyAck", false)) return Promise.resolve(true);
  return new Promise((resolve) => {
    pending?.(false);
    pending = resolve;
    window.dispatchEvent(new Event(OPEN));
  });
}

export function PrivacyNoticeHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);
  if (!open) return null;
  const close = (ok: boolean) => {
    if (ok) setPref("colloquiumPrivacyAck", true);
    setOpen(false);
    pending?.(ok);
    pending = null;
  };
  return (
    <div className="overlay" onMouseDown={() => close(false)}>
      <div className="dialog small-dialog col-privacy" role="dialog" aria-label={t("col.privacyTitle")} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && close(false)}>
        <header>
          <h2 className="dialog-title">
            <Icon name="shield-lock" size={20} /> {t("col.privacyTitle")}
          </h2>
        </header>
        <ul className="col-privacy-list">
          <li>{t("col.privacy1")}</li>
          <li>{t("col.privacy2")}</li>
          <li>{t("col.privacy3")}</li>
          <li>{t("col.privacy4")}</li>
        </ul>
        <div className="dialog-actions">
          <button className="secondary" onClick={() => close(false)}>
            {t("common.cancel")}
          </button>
          <span className="grow" />
          <button className="primary" autoFocus onClick={() => close(true)} data-testid="col-privacy-ok">
            {t("col.privacyOk")}
          </button>
        </div>
      </div>
    </div>
  );
}
