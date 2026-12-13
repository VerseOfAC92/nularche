// Ayarlar → Toplantılar: Colloquium (toplantı notlarının yeri, şablonlar, bilgisayar sesi, notu kendiliğinden
// toparlama, not dili, ses kayıtlarının saklama süresi), Prosopon (kişi sayfaları), yinelenen toplantı klasörleri,
// Prodromos bildirimleri ve Onomasticon (dökümde doğru yazılacak adlar).

import { useEffect, useState } from "react";
import type { NodeMeta } from "../api.ts";
import { desktop } from "../desktop.ts";
import { t } from "../i18n/index.ts";
import { usePref } from "../prefs.ts";
import { Icon } from "../ui/Icon.tsx";
import { MEETING_TEMPLATES, parseTemplates, parseTerms, RETENTION_CHOICES, templateName, type MeetingTemplate, type Term } from "../../../core/src/colloquium.ts";
import { lang } from "./meetings.ts";

type Seg = <T extends string>(value: T, options: [T, string][], onChange: (v: T) => void) => React.ReactNode;

function PlacePicker({ value, onChange, nodes, placeholder }: { value: string | null; onChange: (v: string | null) => void; nodes: NodeMeta[]; placeholder: string }) {
  const options = nodes.filter((n) => !n.template && !n.locked && !n.sealed && !n.database && !n.meeting && !n.person && n.archeId && !nodes.find((a) => a.id === n.archeId)?.archeLock);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{placeholder}</option>
      {options.map((n) => (
        <option key={n.id} value={n.id}>
          {n.path.replace(/\.md$/, "").replace(/(^|\/)([^/]+)\/\2$/, "$1$2")}
        </option>
      ))}
    </select>
  );
}

/** Kullanıcının şablonları: ad, bölümler (virgülle) ve yönerge. */
function TemplateEditor() {
  const [raw, setRaw] = usePref<unknown>("colloquiumTemplates", []);
  const list = parseTemplates(raw);
  const [draft, setDraft] = useState<{ name: string; sections: string; guide: string } | null>(null);
  const save = (next: MeetingTemplate[]) => setRaw(next.map((x) => ({ id: x.id, name: x.name, sections: x.sections, guide: x.guide })));
  return (
    <div className="col-templates">
      {list.map((tpl) => (
        <div key={tpl.id} className="col-template-row">
          <b>{templateName(tpl, lang())}</b>
          <span className="muted small grow">{(tpl.sections as string[]).join(" · ")}</span>
          <button className="icon-btn" title={t("common.delete")} onClick={() => save(list.filter((x) => x.id !== tpl.id))}>
            <Icon name="trash" size={13} />
          </button>
        </div>
      ))}
      {draft ? (
        <div className="col-template-form">
          <input placeholder={t("col.tplName")} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <input placeholder={t("col.tplSections")} value={draft.sections} onChange={(e) => setDraft({ ...draft, sections: e.target.value })} />
          <textarea placeholder={t("col.tplGuide")} value={draft.guide} onChange={(e) => setDraft({ ...draft, guide: e.target.value })} rows={2} />
          <div className="row">
            <button className="secondary small-btn" onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </button>
            <button
              className="primary small-btn"
              disabled={!draft.name.trim() || !draft.sections.trim()}
              onClick={() => {
                const sections = draft.sections.split(",").map((s) => s.trim()).filter(Boolean);
                save([...list, { id: `u-${Date.now().toString(36)}`, name: draft.name.trim(), sections, ...(draft.guide.trim() ? { guide: draft.guide.trim() } : {}) }]);
                setDraft(null);
              }}
            >
              {t("common.save")}
            </button>
          </div>
        </div>
      ) : (
        <button className="secondary small-btn" onClick={() => setDraft({ name: "", sections: "", guide: "" })}>
          <Icon name="plus" size={13} /> {t("col.tplAdd")}
        </button>
      )}
    </div>
  );
}

/** Onomasticon: her satır bir terim; isteğe bağlı açıklama " — " ile. */
function TermsEditor() {
  const [raw, setRaw] = usePref<unknown>("onomasticon", []);
  const terms = parseTerms(raw);
  const [text, setText] = useState(() => terms.map((x) => (x.note ? `${x.term} — ${x.note}` : x.term)).join("\n"));
  const commit = () => {
    const next: Term[] = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [term, ...rest] = l.split(/\s+[—-]\s+/);
        return { term: term.trim(), ...(rest.length ? { note: rest.join(" — ").trim() } : {}) };
      });
    setRaw(parseTerms(next));
  };
  return (
    <>
      <textarea className="ono-terms" rows={6} value={text} placeholder={t("ono.placeholder")} onChange={(e) => setText(e.target.value)} onBlur={commit} data-testid="ono-terms" />
      <p className="muted small">{t("ono.count", { n: terms.length })}</p>
    </>
  );
}

export function ColloquiumSettings({ nodes, segmented, Card }: { nodes: NodeMeta[]; segmented: Seg; Card: (p: { title: string; hint?: string; children: React.ReactNode }) => React.ReactNode }) {
  const [parent, setParent] = usePref<string | null>("colloquiumParent", null);
  const [people, setPeople] = usePref<boolean>("colloquiumPeople", true);
  const [peopleParent, setPeopleParent] = usePref<string | null>("colloquiumPeopleParent", null);
  const [series, setSeries] = usePref<boolean>("colloquiumSeries", true);
  const [template, setTemplate] = usePref<string>("colloquiumTemplate", "general");
  const [system, setSystem] = usePref<boolean>("colloquiumSystemAudio", true);
  const screenAccess = useScreenAccess();
  const [autoEnhance, setAutoEnhance] = usePref<boolean>("colloquiumAutoEnhance", true);
  const [noteLang, setNoteLang] = usePref<"ui" | "tr" | "en">("colloquiumLanguage", "ui");
  const [retention, setRetention] = usePref<number>("colloquiumRetention", 0);
  const [ownEmails, setOwnEmails] = usePref<string[]>("colloquiumOwnEmails", []);
  const [lead, setLead] = usePref<number>("prodromosLead", 10);
  const [atStart, setAtStart] = usePref<boolean>("prodromosStart", true);
  const [templatesRaw] = usePref<unknown>("colloquiumTemplates", []);
  const templates = [...parseTemplates(templatesRaw), ...MEETING_TEMPLATES];
  return (
    <>
      <Card title="Colloquium" hint={t("col.settingsHint")}>
        <div className="field">
          <span>{t("col.place")}</span>
          <PlacePicker value={parent} onChange={setParent} nodes={nodes} placeholder={t("col.placeDefault")} />
        </div>
        <div className="field">
          <span>{t("col.defaultTemplate")}</span>
          <select value={template} onChange={(e) => setTemplate(e.target.value)}>
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {templateName(tpl, lang())}
              </option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={system} onChange={(e) => setSystem(e.target.checked)} /> {t("col.withSystem")}
        </label>
        <p className="muted small">{desktop ? (desktop.platform === "linux" ? t("col.systemLinux") : t("col.systemHintDesktop")) : t("col.systemHintWeb")}</p>
        {system && screenAccess && screenAccess !== "granted" && (
          <p className="small" data-testid="col-settings-permission">
            {t("col.systemPermissionSettings")}{" "}
            <button className="link-btn" onClick={() => void desktop?.openAudioCapturePrivacy?.()}>
              {t("col.openPrivacy")}
            </button>
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={autoEnhance} onChange={(e) => setAutoEnhance(e.target.checked)} /> {t("col.autoEnhance")}
        </label>
        <div className="field">
          <span>{t("col.noteLanguage")}</span>
          {segmented<"ui" | "tr" | "en">(
            noteLang,
            [
              ["ui", t("col.langUi")],
              ["tr", "Türkçe"],
              ["en", "English"],
            ],
            setNoteLang,
          )}
        </div>
        <label className="check">
          <input type="checkbox" checked={series} onChange={(e) => setSeries(e.target.checked)} /> {t("col.seriesFolders")}
        </label>
        <div className="field">
          <span>{t("col.retention")}</span>
          <select value={retention} onChange={(e) => setRetention(Number(e.target.value))} data-testid="col-retention">
            {RETENTION_CHOICES.map((d) => (
              <option key={d} value={d}>
                {d ? t("col.retentionDays", { n: d }) : t("col.retentionNever")}
              </option>
            ))}
          </select>
        </div>
        <p className="muted small">{t("col.retentionHint")}</p>
      </Card>
      <Card title={t("col.templates")} hint={t("col.templatesHint")}>
        <TemplateEditor />
      </Card>
      <Card title="Prosopon" hint={t("per.settingsHint")}>
        <label className="check">
          <input type="checkbox" checked={people} onChange={(e) => setPeople(e.target.checked)} /> {t("per.enable")}
        </label>
        {people && (
          <>
            <div className="field">
              <span>{t("per.place")}</span>
              <PlacePicker value={peopleParent} onChange={setPeopleParent} nodes={nodes} placeholder={t("per.placeDefault")} />
            </div>
            <div className="field">
              <span>{t("per.ownEmails")}</span>
              <input
                defaultValue={ownEmails.join(", ")}
                placeholder="ad@ornek.com"
                onBlur={(e) => setOwnEmails(e.target.value.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter((x) => /^[^\s@]+@[^\s@]+$/.test(x)).slice(0, 20))}
              />
            </div>
          </>
        )}
      </Card>
      <Card title="Prodromos" hint={t("pro.settingsHint")}>
        <div className="field">
          <span>{t("pro.lead")}</span>
          <select value={lead} onChange={(e) => setLead(Number(e.target.value))}>
            {[0, 5, 10, 15, 30].map((m) => (
              <option key={m} value={m}>
                {m ? t("pro.leadMin", { n: m }) : t("pro.leadOff")}
              </option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={atStart} onChange={(e) => setAtStart(e.target.checked)} /> {t("pro.atStart")}
        </label>
      </Card>
      <Card title="Onomasticon" hint={t("ono.hint")}>
        <TermsEditor />
      </Card>
    </>
  );
}

/** macOS'ta ekran ve sistem sesi kaydı izni; pencereye dönülünce yeniden okunur (izin Sistem Ayarları'nda verilir). */
function useScreenAccess(): string | null {
  const [status, setStatus] = useState<string | null>(null);
  useEffect(() => {
    if (desktop?.platform !== "darwin" || !desktop.screenAccess) return;
    const read = () => void desktop?.screenAccess?.().then(setStatus, () => setStatus(null));
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  return status;
}
