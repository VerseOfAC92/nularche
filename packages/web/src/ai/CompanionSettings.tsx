// Ayarlar → Nularche AI: Eidolon'un görünümü (ad, hitap, renk, boyut, hareket), sesi ve konuşma dili, Hypomnema
// (hafıza: listele, ekle, düzenle, sil, konum, her şeyi unut) ve Prooimion (günlük özet).

import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, errorMessage, type MemoryEntry } from "../api.ts";
import { autoBridge, webSession } from "../desktop.ts";
import { getLang, t } from "../i18n/index.ts";
import { STRINGS } from "../i18n/strings.ts";
import { usePref } from "../prefs.ts";
import { Icon } from "../ui/Icon.tsx";
import { Eidolon, EIDOLON_DEFAULT_COLOR, EIDOLON_SIZES, type EidolonSize } from "./Eidolon.tsx";
import { useAutoStatus } from "./AutoModeSetup.tsx";
import { VoiceController } from "./voice.ts";

/** Gemini Live'ın hazır sesleri. */
export const EIDOLON_VOICES = ["Puck", "Charon", "Kore", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"] as const;
const SWATCHES = ["#4fd1c5", "#7aa2f7", "#a78bfa", "#f472b6", "#f5a524", "#34d399", "#e2e8f0"];
const CATEGORIES = ["identity", "preferences", "projects", "people", "notes"] as const;

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="settings-card">
      <h4>{title}</h4>
      {hint && <p className="muted small">{hint}</p>}
      {children}
    </section>
  );
}

function EidolonCard() {
  const [name, setName] = usePref<string>("eidolonName", "");
  const [address, setAddress] = usePref<string>("eidolonAddress", "");
  const [color, setColor] = usePref<string>("eidolonColor", EIDOLON_DEFAULT_COLOR);
  const [size, setSize] = usePref<EidolonSize>("eidolonSize", "m");
  const [still, setStill] = usePref<boolean>("eidolonStill", false);
  const [hex, setHex] = useState(color);
  useEffect(() => setHex(color), [color]);
  const valid = /^#[0-9a-f]{6}$/i.test(color) ? color : EIDOLON_DEFAULT_COLOR;
  return (
    <Card title={t("eid.title")} hint={t("eid.hint")}>
      <div className="eid-settings">
        <div className="eid-preview">
          <Eidolon state="idle" title={name || "Nularche AI"} preview={{ color: valid, px: EIDOLON_SIZES[size] ?? 72, still }} className="eid-static" />
        </div>
        <div className="eid-fields">
          <label className="field">
            <span>{t("eid.name")}</span>
            <input value={name} maxLength={40} placeholder="Nularche AI" onChange={(e) => setName(e.target.value)} data-testid="eid-name" />
          </label>
          <label className="field">
            <span>{t("eid.address")}</span>
            <input value={address} maxLength={40} placeholder={t("eid.addressPlaceholder")} onChange={(e) => setAddress(e.target.value)} />
          </label>
          <div className="field">
            <span>{t("eid.color")}</span>
            <div className="row eid-colors">
              {SWATCHES.map((c) => (
                <button key={c} type="button" className={`eid-swatch ${valid.toLowerCase() === c ? "on" : ""}`} style={{ background: c }} title={c} aria-label={c} onClick={() => setColor(c)} />
              ))}
              <input type="color" value={valid} onChange={(e) => setColor(e.target.value)} aria-label={t("eid.color")} />
              <input
                className="eid-hex"
                value={hex}
                maxLength={7}
                onChange={(e) => {
                  setHex(e.target.value);
                  if (/^#[0-9a-f]{6}$/i.test(e.target.value)) setColor(e.target.value);
                }}
              />
              <button type="button" className="secondary small" onClick={() => setColor(EIDOLON_DEFAULT_COLOR)}>
                {t("eid.default")}
              </button>
            </div>
          </div>
          <div className="field">
            <span>{t("eid.size")}</span>
            <div className="segmented">
              {(["s", "m", "l"] as const).map((s) => (
                <button key={s} type="button" className={size === s ? "on" : ""} onClick={() => setSize(s)}>
                  {t(`eid.size.${s}` as "eid.size.s")}
                </button>
              ))}
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={still} onChange={(e) => setStill(e.target.checked)} /> {t("eid.still")}
          </label>
        </div>
      </div>
    </Card>
  );
}

function VoiceCard({ onToast }: { onToast?: (msg: string) => void }) {
  const [voice, setVoice] = usePref<string>("eidolonVoice", "Puck");
  const [lang, setLang] = usePref<"auto" | "tr" | "en">("eidolonLang", "auto");
  const [name] = usePref<string>("eidolonName", "");
  const [auto] = useAutoStatus();
  const canPreview = !!(autoBridge && auto?.enabled && auto.hasKey);
  /** Çalan örneğin sesi (yoksa null). */
  const [playing, setPlaying] = useState<string | null>(null);
  const ctl = useRef<VoiceController | null>(null);
  useEffect(() => () => ctl.current?.stop(), []);

  async function preview(v: string) {
    ctl.current?.stop();
    if (!autoBridge || !canPreview) return;
    window.dispatchEvent(new Event("nularche:voice-stop"));
    const ui = getLang() === "en" ? "en" : "tr";
    const sampleLang = lang === "auto" ? ui : lang;
    const c = new VoiceController(autoBridge, {
      lang: sampleLang,
      voice: v,
      thread: "voice-preview",
      uiLang: ui,
      onTurn: () => undefined,
      onTranscript: () => undefined,
      onNotice: () => undefined,
      ask: async () => null,
    });
    ctl.current = c;
    setPlaying(v);
    // Örnek, seçili konuşma dilinde okunur (arayüz dili farklı olabilir).
    const sample = STRINGS["voice.sample"][sampleLang].replace("{name}", name.trim() || "Eidolon");
    const ok = await c.speak(sample, { sample: true });
    if (ctl.current !== c) return;
    ctl.current = null;
    setPlaying(null);
    if (!ok) onToast?.(t("voice.previewFailed"));
  }

  function stopPreview() {
    ctl.current?.stop();
    ctl.current = null;
    setPlaying(null);
  }

  return (
    <Card title={t("voice.title")} hint={t("voice.hint")}>
      <div className="field">
        <span>{t("voice.voice")}</span>
        <div className="voice-row">
          <div className="segmented wrap" data-testid="voice-picker">
            {EIDOLON_VOICES.map((v) => (
              <button
                key={v}
                type="button"
                className={`${voice === v ? "on" : ""} ${playing === v ? "playing" : ""}`}
                onClick={() => {
                  setVoice(v);
                  void preview(v);
                }}
              >
                {playing === v && <Icon name="volume" size={12} />} {v}
              </button>
            ))}
          </div>
          {canPreview && (
            <button type="button" className="ghost" data-testid="voice-listen" onClick={() => (playing ? stopPreview() : void preview(voice))}>
              <Icon name={playing ? "x" : "volume"} size={14} /> {playing ? t("voice.listenStop") : t("voice.listen")}
            </button>
          )}
        </div>
        {canPreview && <p className="muted small">{t("voice.previewHint")}</p>}
      </div>
      <div className="field">
        <span>{t("voice.lang")}</span>
        <div className="segmented">
          {(["auto", "tr", "en"] as const).map((l) => (
            <button key={l} type="button" className={lang === l ? "on" : ""} onClick={() => setLang(l)}>
              {t(`voice.lang.${l}` as "voice.lang.auto")}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">{t("voice.fallback")}</p>
    </Card>
  );
}

function MemoryCard({ onToast }: { onToast: (msg: string) => void }) {
  const [off, setOff] = usePref<boolean>("hypomnemaOff", false);
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [location, setLocation] = useState<"synced" | "local">("synced");
  const [text, setText] = useState("");
  const [category, setCategory] = useState<string>("notes");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [query, setQuery] = useState("");

  async function load() {
    try {
      const r = await api.memory();
      setEntries(r.entries);
      setLocation(r.location);
    } catch (e) {
      onToast(errorMessage(e));
    }
  }
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) onToast(done);
    } catch (e) {
      onToast(errorMessage(e));
    }
    await load();
  };

  const shown = (entries ?? []).filter((e) => !query.trim() || e.text.toLocaleLowerCase("tr").includes(query.toLocaleLowerCase("tr")));
  return (
    <Card title={t("mem.title")} hint={t("mem.hint")}>
      <label className="check">
        <input type="checkbox" checked={!off} onChange={(e) => setOff(!e.target.checked)} /> {t("mem.on")}
      </label>
      <form
        className="row mem-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void run(() => api.memoryAdd(text, category).then(() => setText("")), t("nai.memorySaved"));
        }}
      >
        <input className="grow" value={text} maxLength={500} placeholder={t("mem.addPlaceholder")} onChange={(e) => setText(e.target.value)} data-testid="mem-text" />
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label={t("mem.category")}>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`mem.cat.${c}` as "mem.cat.notes")}
            </option>
          ))}
        </select>
        <button className="primary" disabled={!text.trim()} data-testid="mem-add">
          <Icon name="plus" size={14} /> {t("mem.add")}
        </button>
      </form>
      {(entries?.length ?? 0) > 6 && <input className="mem-search" value={query} placeholder={t("mem.search")} onChange={(e) => setQuery(e.target.value)} />}
      {entries === null ? (
        <p className="muted small">…</p>
      ) : entries.length === 0 ? (
        <p className="muted small">{t("mem.empty")}</p>
      ) : (
        <ul className="mem-list" data-testid="mem-list">
          {shown.map((e) => (
            <li key={e.id}>
              <span className="mem-cat">{t(`mem.cat.${e.category}` as "mem.cat.notes")}</span>
              {editing?.id === e.id ? (
                <form
                  className="row grow"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    void run(() => api.memoryUpdate(e.id, { text: editing.text }).then(() => setEditing(null)));
                  }}
                >
                  <input className="grow" autoFocus value={editing.text} maxLength={500} onChange={(ev) => setEditing({ id: e.id, text: ev.target.value })} />
                  <button className="primary small">{t("mem.save")}</button>
                  <button type="button" className="secondary small" onClick={() => setEditing(null)}>
                    {t("nai.discard")}
                  </button>
                </form>
              ) : (
                <span className="grow">{e.text}</span>
              )}
              <span className="muted small" title={new Date(e.updatedAt).toLocaleString()}>
                {e.source === "ai" ? t("mem.fromAi") : t("mem.fromYou")} · {new Date(e.updatedAt).toLocaleDateString(getLang() === "en" ? "en-GB" : "tr-TR")}
              </span>
              {editing?.id !== e.id && (
                <>
                  <button className="icon-btn" title={t("mem.edit")} onClick={() => setEditing({ id: e.id, text: e.text })}>
                    <Icon name="pencil" size={14} />
                  </button>
                  <button className="icon-btn" title={t("mem.delete")} onClick={() => void run(() => api.memoryRemove(e.id))}>
                    <Icon name="trash" size={14} />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="field">
        <span>{t("mem.where")}</span>
        <div className="segmented">
          <button type="button" className={location === "synced" ? "on" : ""} onClick={() => void run(() => api.memoryLocation("synced"))}>
            {t("mem.synced")}
          </button>
          <button type="button" className={location === "local" ? "on" : ""} disabled={!!webSession} onClick={() => void run(() => api.memoryLocation("local"))}>
            {t("mem.local")}
          </button>
        </div>
        <p className="muted small">{webSession ? t("mem.webNote") : location === "local" ? t("mem.localNote") : t("mem.syncedNote")}</p>
      </div>
      {(entries?.length ?? 0) > 0 && (
        <button
          className="secondary danger"
          onClick={() => {
            if (confirm(t("mem.forgetConfirm"))) void run(() => api.memoryClear(), t("mem.forgotten"));
          }}
        >
          <Icon name="eraser" size={14} /> {t("mem.forget")}
        </button>
      )}
    </Card>
  );
}

function ProoimionCard() {
  const [on, setOn] = usePref<boolean>("prooimionOn", true);
  return (
    <Card title={t("proo.title")} hint={t("proo.hint")}>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> {t("proo.on")}
      </label>
      <button className="secondary" onClick={() => window.dispatchEvent(new CustomEvent("nularche:prooimion"))}>
        <Icon name="sparkles" size={14} /> {t("proo.now")}
      </button>
    </Card>
  );
}

export function CompanionSettings({ onToast }: { onToast: (msg: string) => void }) {
  return (
    <>
      <EidolonCard />
      <VoiceCard onToast={onToast} />
      <MemoryCard onToast={onToast} />
      <ProoimionCard />
    </>
  );
}
