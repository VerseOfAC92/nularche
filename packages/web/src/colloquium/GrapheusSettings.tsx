// Ayarlar → Toplantılar → Grapheus (yalnızca masaüstü): her uygulamada sesli yazma kısayolu, temizleme, kendiliğinden
// yapıştırma ve yalnızca bu bilgisayarda tutulan son dikteler.

import { useEffect, useState } from "react";
import { copyText, desktop } from "../desktop.ts";
import { locale, t } from "../i18n/index.ts";
import { getPref, usePref } from "../prefs.ts";
import { Icon } from "../ui/Icon.tsx";
import { keys } from "../shortcuts.tsx";

export interface GrapheusPref {
  enabled: boolean;
  shortcut: string;
  clean: boolean;
  paste: boolean;
  keepHistory: boolean;
}

const DEFAULT_SHORTCUT = "Alt+Shift+Space";
export const grapheusConfig = (): GrapheusPref => ({ enabled: false, shortcut: DEFAULT_SHORTCUT, clean: true, paste: true, keepHistory: true, ...getPref<Partial<GrapheusPref>>("grapheus", {}) });

/** Klavyeden basılan tuşları Electron kısayol biçimine çevirir (ör. Alt+Shift+Space). */
function comboOf(e: React.KeyboardEvent): string | null {
  const k = e.key;
  if (["Shift", "Control", "Alt", "Meta"].includes(k)) return null;
  const mods = [e.metaKey ? "Command" : "", e.ctrlKey ? "Control" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
  if (!mods.length) return null;
  const code = e.code;
  const key = code === "Space" ? "Space" : /^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F\d{1,2}$/.test(code) ? code : null;
  return key ? [...mods, key].join("+") : null;
}

export function GrapheusSettings({ onToast }: { onToast: (m: string) => void }) {
  const [pref, setPref] = usePref<Partial<GrapheusPref>>("grapheus", {});
  const cfg: GrapheusPref = { ...grapheusConfig(), ...pref };
  const [recordKey, setRecordKey] = useState(false);
  const [history, setHistory] = useState<{ at: number; text: string }[]>([]);
  const [access, setAccess] = useState<boolean | null>(null);

  useEffect(() => {
    void desktop?.grapheusHistory?.().then(setHistory, () => undefined);
    void desktop?.grapheusPermission?.().then((p) => setAccess(p.accessibility), () => undefined);
  }, []);

  if (!desktop?.grapheusConfigure) return <p className="muted small">{t("gra.desktopOnly")}</p>;

  const save = async (patch: Partial<GrapheusPref>) => {
    const next = { ...cfg, ...patch };
    setPref(next);
    const res = await desktop!.grapheusConfigure!(next);
    if (!res.ok && res.error) onToast(res.error);
  };

  return (
    <>
      <p className="muted small">{t("gra.hint")}</p>
      <label className="check">
        <input type="checkbox" checked={cfg.enabled} onChange={(e) => void save({ enabled: e.target.checked })} data-testid="gra-enabled" /> {t("gra.enable")}
      </label>
      <div className="field">
        <span>{t("gra.shortcut")}</span>
        <button
          className={`secondary small-btn ${recordKey ? "on" : ""}`}
          onClick={() => setRecordKey(true)}
          onBlur={() => setRecordKey(false)}
          onKeyDown={(e) => {
            if (!recordKey) return;
            e.preventDefault();
            if (e.key === "Escape") return setRecordKey(false);
            const combo = comboOf(e);
            if (combo) {
              setRecordKey(false);
              void save({ shortcut: combo });
            }
          }}
        >
          <Icon name="keyboard" size={14} /> {recordKey ? t("gra.pressKeys") : keys(cfg.shortcut.replace("Command", "Mod").replace("Control", "Ctrl"))}
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={cfg.clean} onChange={(e) => void save({ clean: e.target.checked })} /> {t("gra.clean")}
      </label>
      <label className="check">
        <input type="checkbox" checked={cfg.paste} onChange={(e) => void save({ paste: e.target.checked })} /> {t("gra.paste")}
      </label>
      {cfg.paste && access === false && (
        <p className="muted small">
          {t("gra.accessHint")}{" "}
          <button className="link-btn" onClick={() => void desktop?.openAccessibility?.()}>
            {t("gra.openAccess")}
          </button>
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={cfg.keepHistory} onChange={(e) => void save({ keepHistory: e.target.checked })} /> {t("gra.keepHistory")}
      </label>
      {history.length > 0 && (
        <div className="gra-history">
          <div className="row">
            <b className="grow">{t("gra.history")}</b>
            <button
              className="ghost small-btn"
              onClick={() => void desktop?.grapheusClearHistory?.().then(() => setHistory([]))}
            >
              <Icon name="trash" size={13} /> {t("gra.clearHistory")}
            </button>
          </div>
          {history.slice(0, 8).map((h) => (
            <div key={h.at} className="gra-item">
              <span className="muted small">{new Date(h.at).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" })}</span>
              <span className="grow ellipsis" title={h.text}>
                {h.text}
              </span>
              <button className="icon-btn" title={t("col.emailCopy")} onClick={() => copyText(h.text).then(() => onToast(t("nai.copied")), () => onToast(t("nai.copyDenied")))}>
                <Icon name="copy" size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
