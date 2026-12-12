// Colloquium'un arayüz tarafı: toplantı notunu takvim etkinliğinden ya da elle açma, ses dosyasından toplantı notu,
// notu toparlama (Nularche AI önizlemesi), saklama süresi taraması ve ayarların tek okuma yeri. Not oluşturma ve
// yazma sunucudadır (core/src/colloquium-store.ts); burada yalnızca kullanıcının tercihleri isteğe eklenir.

import { api, errorMessage, type MeetingPerson, type NodeMeta } from "../api.ts";
import { autoBridge, type CachedEvent, type MeetingAudioRef } from "../desktop.ts";
import { getLang, locale, t } from "../i18n/index.ts";
import { getPref, setPref } from "../prefs.ts";
import { MEETING_TEMPLATES, parseTemplates, seriesKey, templateName, type MeetingTemplate, type Term } from "../../../core/src/colloquium.ts";

export const lang = (): "tr" | "en" => (getLang() === "en" ? "en" : "tr");

/** Colloquium ayarları (Origin'deki ui.json; cihazlar arasında eşitlenir). */
export const colloquiumPrefs = () => ({
  parent: getPref<string | null>("colloquiumParent", null),
  people: getPref<boolean>("colloquiumPeople", true),
  peopleParent: getPref<string | null>("colloquiumPeopleParent", null),
  series: getPref<boolean>("colloquiumSeries", true),
  template: getPref<string>("colloquiumTemplate", "general"),
  systemAudio: getPref<boolean>("colloquiumSystemAudio", true),
  autoEnhance: getPref<boolean>("colloquiumAutoEnhance", true),
  retention: getPref<number>("colloquiumRetention", 0),
  noteLanguage: getPref<"ui" | "tr" | "en">("colloquiumLanguage", "ui"),
  ownEmails: getPref<string[]>("colloquiumOwnEmails", []),
});

export const noteLanguage = (): "tr" | "en" => {
  const l = colloquiumPrefs().noteLanguage;
  return l === "ui" ? lang() : l;
};

/** Yerleşik ve kullanıcının şablonları (önce kullanıcınınkiler). */
export function allTemplates(): MeetingTemplate[] {
  return [...parseTemplates(getPref<unknown>("colloquiumTemplates", [])), ...MEETING_TEMPLATES];
}

export const templateLabel = (tpl: MeetingTemplate) => templateName(tpl, lang());

export const terms = (): Term[] => getPref<Term[]>("onomasticon", []);

const dateLabel = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });

/** Takvim etkinliğinin toplantı notu: varsa açılır, yoksa oluşturulur. Oluşturulan yerler tercihlere yazılır. */
export async function meetingForEvent(ev: CachedEvent): Promise<string> {
  const p = colloquiumPrefs();
  const start = ev.when.allDay ? new Date(`${ev.when.start}T09:00`).getTime() : ev.when.start;
  const end = ev.when.allDay ? undefined : ev.when.end;
  const series = seriesKey(ev);
  const res = await api.colloquiumCreate({
    title: `${ev.title || t("cal.untitledEvent")} · ${dateLabel(start)}`,
    seriesTitle: ev.title || t("cal.untitledEvent"),
    start,
    end,
    event: ev.id,
    series,
    attendees: ev.attendees?.map((a) => ({ name: a.name, email: a.email, self: a.self })) ?? (ev.organizer ? [ev.organizer] : []),
    template: p.template,
    parentNodeId: p.parent,
    seriesFolders: p.series,
    peopleEnabled: p.people,
    peopleParentId: p.peopleParent,
    ownEmails: p.ownEmails,
    lang: lang(),
  });
  rememberPlaces(res);
  return res.note.id;
}

/** Takvim dışı (o anki) toplantı. */
export async function newMeeting(title?: string): Promise<string> {
  const p = colloquiumPrefs();
  const start = Date.now();
  const res = await api.colloquiumCreate({
    title: `${title?.trim() || t("col.adhocTitle")} · ${dateLabel(start)}`,
    start,
    template: p.template,
    parentNodeId: p.parent,
    seriesFolders: false,
    peopleEnabled: false,
    lang: lang(),
  });
  rememberPlaces(res);
  return res.note.id;
}

function rememberPlaces(res: { parentNodeId: string; peopleParentId?: string }) {
  if (!getPref<string | null>("colloquiumParent", null)) setPref("colloquiumParent", res.parentNodeId);
  if (res.peopleParentId && !getPref<string | null>("colloquiumPeopleParent", null)) setPref("colloquiumPeopleParent", res.peopleParentId);
}

/** Toplantı notunu toparlar; sonuç Nularche AI penceresinde önizleme olarak açılır. */
export async function enhanceMeeting(meetingId: string, templateId?: string | null): Promise<{ ok: boolean; error?: string }> {
  if (!autoBridge) return { ok: false, error: t("col.needsAuto") };
  let thread: string | undefined;
  try {
    thread = localStorage.getItem("nlc-nai-thread") ?? undefined;
  } catch {
    // konuşma yok: istek yine de listede
  }
  const res = await autoBridge.meetingEnhance(meetingId, templateId ?? null, noteLanguage(), thread).catch((e) => ({ ok: false, error: errorMessage(e), needsAuto: false, requestId: undefined }));
  if (res.requestId) window.dispatchEvent(new CustomEvent("nularche:ai-show", { detail: { requestId: res.requestId } }));
  if (res.ok) return { ok: true };
  return { ok: false, error: res.needsAuto ? t("col.needsAuto") : res.error };
}

// --- Ses dosyasından toplantı notu ---------------------------------------------------------------------------

/** İçe aktarmada her istekte yazıya dökülen aralık (saniye). */
const RANGE_SEC = 20 * 60;

/** Tarayıcının çözdüğü süre (bilinmiyorsa null: aralıklar dosyanın sonuna gelene kadar sürer). */
function audioDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    const done = (v: number | null) => (URL.revokeObjectURL(url), resolve(v));
    a.preload = "metadata";
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null);
    a.onerror = () => done(null);
    window.setTimeout(() => done(null), 8000);
    a.src = url;
  });
}

export interface ImportProgress {
  file: string;
  done: number;
  total: number | null;
}

/**
 * Ses dosyasından toplantı notu: dosya Attachments'a yüklenir, toplantı notu ve dökümü açılır, kayıt 20 dakikalık
 * aralıklarla yazıya dökülür ve (Otomatik moddaysa ve ayar açıksa) not toparlanır. Uzun dosyalar Gemini dosya
 * alanına bir kez yüklenir ve iş bitince oradan silinir.
 */
export async function importAudio(file: File, onProgress: (p: ImportProgress) => void, signal?: AbortSignal): Promise<{ meetingId: string; transcribed: boolean; error?: string }> {
  const p = colloquiumPrefs();
  const start = file.lastModified || Date.now();
  const duration = await audioDuration(file);
  const { path } = await api.upload(file);
  const base = file.name.replace(/\.[^.]+$/, "");
  const res = await api.colloquiumCreate({ title: `${base} · ${dateLabel(start)}`, start, ...(duration ? { end: start + duration * 1000 } : {}), template: p.template, parentNodeId: p.parent, seriesFolders: false, lang: lang() });
  rememberPlaces(res);
  const meetingId = res.note.id;
  await api.colloquiumSegment(meetingId, { audio: path, startSec: 0, endSec: duration ?? 0, lang: lang() });
  const status = autoBridge ? await autoBridge.autoStatus().catch(() => null) : null;
  if (!autoBridge || !status?.enabled || !status.hasKey) return { meetingId, transcribed: false, error: t("col.needsAuto") };
  const refRes = await autoBridge.meetingAudioRef(path);
  if (!refRes.ok) return { meetingId, transcribed: false, error: refRes.needsAuto ? t("col.needsAuto") : refRes.error };
  const ref: MeetingAudioRef | null = refRes.ref ?? null;
  const total = duration ? Math.ceil(duration / RANGE_SEC) : null;
  let error: string | undefined;
  try {
    for (let i = 0; i < 36; i++) {
      if (signal?.aborted) break;
      const from = i * RANGE_SEC;
      if (duration && from >= duration) break;
      onProgress({ file: file.name, done: i, total });
      const r = await autoBridge.meetingRange(meetingId, path, ref, from, duration ? Math.min(duration, from + RANGE_SEC) : from + RANGE_SEC);
      if (!r.ok) {
        error = r.needsAuto ? t("col.needsAuto") : r.error;
        break;
      }
      if (r.end) break;
    }
  } finally {
    if (ref) void autoBridge.meetingReleaseRef(ref.name);
  }
  onProgress({ file: file.name, done: total ?? 1, total });
  if (!error && p.autoEnhance) await enhanceMeeting(meetingId);
  return { meetingId, transcribed: !error, error };
}

// --- Saklama süresi --------------------------------------------------------------------------------------------

const SWEEP_KEY = "nlc-colloquium-sweep";

/** Günde bir kez: saklama süresi dolan dökümleri (ses kayıtlarıyla) çöpe taşır. */
export async function sweepRetentionDaily(onToast: (m: string) => void): Promise<void> {
  const days = colloquiumPrefs().retention;
  if (!days) return;
  const today = new Date().toDateString();
  try {
    if (localStorage.getItem(SWEEP_KEY) === today) return;
    localStorage.setItem(SWEEP_KEY, today);
  } catch {
    // bu oturumda yine de bir kez çalışır
  }
  try {
    const { trashed } = await api.colloquiumRetention(days);
    if (trashed) onToast(t("col.retentionDone", { n: trashed }));
  } catch {
    // bir dahaki açılışta
  }
}

// --- Notlar arasında toplantılar -------------------------------------------------------------------------------

export const isMeetingNote = (n: Pick<NodeMeta, "meeting">) => !!n.meeting && !n.meeting.folder;

/** Bu kişiyle (e-posta ya da sayfa adı) yapılmış toplantılar, yeniden eskiye. */
export function meetingsWith(nodes: NodeMeta[], person: { title: string; email?: string }): NodeMeta[] {
  const email = person.email?.toLowerCase();
  const name = person.title.toLocaleLowerCase();
  return nodes
    .filter(isMeetingNote)
    .filter((n) => (n.meeting!.attendees ?? []).some((a: MeetingPerson) => (email && a.email === email) || (a.name ?? "").toLocaleLowerCase() === name))
    .sort((a, b) => b.meeting!.start - a.meeting!.start);
}
