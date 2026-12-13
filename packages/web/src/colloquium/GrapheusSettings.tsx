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

/** Kısayolda kullanılabilen tuşlar: KeyboardEvent.code → Electron kısayol adı. */
const CODE_KEYS: Record<string, string> = {
  Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Period: ".", Comma: ",", Slash: "/", Backslash: "\\", Semicolon: ";", Quote: "'", Backquote: "`",
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]",
};

/**
 * Klavyeden basılan tuşları Electron kısayol biçimine çevirir (ör. Alt+Shift+Space). Fiziksel tuş (`code`) kullanılır:
 * macOS'ta ⌥ ile basılan harfin ürettiği özel karakter kısayolu bozmaz. Yalnızca değiştirici tuşa basılıyorsa
 * `null`, değiştiricisiz ya da desteklenmeyen bir tuşsa `"invalid"` döner.
 */
export function comboOf(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): string | "invalid" | null {
  if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"].includes(e.key)) return null;
  const mods = [e.metaKey ? "Command" : "", e.ctrlKey ? "Control" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
  const c = e.code;
  const key = /^Key[A-Z]$/.test(c) ? c.slice(3) : /^Digit\d$/.test(c) ? c.slice(5) : /^F([1-9]|1\d|2[0-4])$/.test(c) ? c : (CODE_KEYS[c] ?? null);
  // F tuşları tek başına da kullanılabilir; diğerleri en az bir değiştirici ister (yoksa yazarken dikte başlardı).
  if (!key || (!mods.length && !/^F\d+$/.test(key))) return "invalid";
  return [...mods, key].join("+");
}

export function GrapheusSettings({ onToast }: { onToast: (m: string) => void }) {
  const [pref, setPref] = usePref<Partial<GrapheusPref>>("grapheus", {});
  const cfg: GrapheusPref = { ...grapheusConfig(), ...pref };
  const [recordKey, setRecordKey] = useState(false);
  const [keyHint, setKeyHint] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ at: number; text: string }[]>([]);
  const [access, setAccess] = useState<boolean | null>(null);

  // Ayarlar kapanırken kısayol kaydı yarım kaldıysa genel kısayol geri alınır.
  useEffect(() => () => void desktop?.grapheusSuspend?.(false), []);
  useEffect(() => {
    void desktop?.grapheusHistory?.().then(setHistory, () => undefined);
    // İzin Sistem Ayarları'nda verilir; pencereye dönülünce yeniden okunur.
    const readAccess = () => void desktop?.grapheusPermission?.().then((p) => setAccess(p.accessibility), () => undefined);
    readAccess();
    window.addEventListener("focus", readAccess);
    return () => window.removeEventListener("focus", readAccess);
  }, []);

  if (!desktop?.grapheusConfigure) return <p className="muted small">{t("gra.desktopOnly")}</p>;

  /** Ayar ana süreçte uygulanabildiyse kaydedilir; kısayol alınamazsa önceki ayar kalır ve neden gösterilir. */
  const save = async (patch: Partial<GrapheusPref>) => {
    const next = { ...cfg, ...patch };
    const res = await desktop!.grapheusConfigure!(next);
    if (!res.ok) {
      setKeyError(res.error ?? t("gra.badShortcut"));
      if (res.error) onToast(res.error);
      return;
    }
    setKeyError(null);
    setPref(next);
  };

  const startRecording = () => {
    setRecordKey(true);
    setKeyHint(false);
    setKeyError(null);
    void desktop?.grapheusSuspend?.(true);
  };
  const stopRecording = () => {
    setRecordKey(false);
    setKeyHint(false);
    void desktop?.grapheusSuspend?.(false);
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
          data-testid="gra-shortcut"
          onClick={(e) => {
            e.currentTarget.focus();
            if (!recordKey) startRecording();
          }}
          onBlur={() => recordKey && stopRecording()}
          onKeyDown={(e) => {
            if (!recordKey) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") return stopRecording();
            const combo = comboOf(e.nativeEvent);
            if (combo === "invalid") return setKeyHint(true);
            if (!combo) return;
            setRecordKey(false);
            setKeyHint(false);
            // Önce önceki kısayol geri alınır; yeni kısayol alınamazsa ana süreç onu korur.
            void desktop?.grapheusSuspend?.(false).then(() => save({ shortcut: combo }));
          }}
        >
          <Icon name="keyboard" size={14} />{" "}
          {recordKey ? (keyHint ? t("gra.needModifier") : t("gra.pressKeys")) : keys(cfg.shortcut.replace("Command", "Mod").replace("Control", "Ctrl"))}
        </button>
        {keyError && <span className="error-text small">{keyError}</span>}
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
