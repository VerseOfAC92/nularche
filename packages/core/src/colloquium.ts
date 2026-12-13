// Colloquium: toplantı notları. Bu modül saf kurallardır (dosya sistemi ve ağ yok): toplantı ve kişi alanlarının
// frontmatter biçimi, dökümün Markdown biçimi, Gemini istemleri ve cevaplarının ayrıştırılması, toparlanmış notun
// nota yerleştirilmesi, yinelenen toplantıların dizi anahtarı ve ses kayıtlarının saklama süresi.
//
// Toplantı notu sıradan bir Node'dur; frontmatter'daki `meeting` alanı onu toplantı yapar. Döküm, toplantı notunun
// alt Node'udur (gövdesi bölüm bölüm ses kaydı + konuşmalar). Kişi sayfaları (Prosopon) `person` alanı taşır.

export const MEETING_LIMITS = {
  attendees: 200,
  title: 300,
  /** Toparlama istemine giren döküm metninin üst sınırı (karakter); daha uzunsa baştan ve sondan alınır. */
  transcriptChars: 600_000,
  /** Kullanıcının kendi notlarının üst sınırı (karakter). */
  notesChars: 120_000,
  /** Onomasticon terim sayısı ve uzunluğu. */
  terms: 500,
  termChars: 120,
};

export interface MeetingPerson {
  name?: string;
  email?: string;
}

/** Toplantı notunun frontmatter alanı (`meeting`). */
export interface MeetingFields {
  /** Başlangıç (ms). */
  start: number;
  end?: number;
  /** Takvim etkinliğinin id'si (takvimden açıldıysa). */
  event?: string;
  /** Yinelenen toplantının dizi anahtarı (bkz. seriesKey). */
  series?: string;
  attendees?: MeetingPerson[];
  /** Döküm notunun id'si. */
  transcript?: string;
  /** Seçilen toplantı şablonu. */
  template?: string;
  /** Yinelenen toplantının klasörü: bu Node bir toplantı değil, dizinin notlarını toplar. */
  folder?: true;
  /** Ses kayıtları saklama süresi dolunca çöpe taşındı (ms). */
  audioTrashed?: number;
}

/** Kişi sayfasının (Prosopon) frontmatter alanı (`person`). */
export interface PersonFields {
  email?: string;
}

const str = (v: unknown, max = 512): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

export function parsePerson(raw: unknown): MeetingPerson | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 200);
  const email = str(r.email, 320)?.toLowerCase();
  return name || email ? { ...(name ? { name } : {}), ...(email ? { email } : {}) } : null;
}

/** Frontmatter'daki `meeting` alanını okur; bozuksa yok sayılır. */
export function parseMeetingFields(raw: unknown): MeetingFields | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const start = num(r.start);
  if (r.folder === true) {
    const series = str(r.series);
    return series ? { start: start ?? 0, series, folder: true } : undefined;
  }
  if (!start) return undefined;
  const attendees = Array.isArray(r.attendees) ? r.attendees.map(parsePerson).filter((p): p is MeetingPerson => !!p).slice(0, MEETING_LIMITS.attendees) : [];
  const end = num(r.end);
  return {
    start,
    ...(end && end >= start ? { end } : {}),
    ...(str(r.event) ? { event: str(r.event) } : {}),
    ...(str(r.series) ? { series: str(r.series) } : {}),
    ...(attendees.length ? { attendees } : {}),
    ...(str(r.transcript, 64) ? { transcript: str(r.transcript, 64) } : {}),
    ...(str(r.template, 64) ? { template: str(r.template, 64) } : {}),
    ...(num(r.audioTrashed) ? { audioTrashed: num(r.audioTrashed) } : {}),
  };
}

export function parsePersonFields(raw: unknown): PersonFields | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const email = str((raw as Record<string, unknown>).email, 320)?.toLowerCase();
  return email ? { email } : {};
}

// --- Zaman ---------------------------------------------------------------------------------------------------

/** Saniye → `m:ss` ya da `h:mm:ss`. */
export function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** `m:ss` ya da `h:mm:ss` → saniye (okunamazsa null). */
export function parseClock(text: string): number | null {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!m) return null;
  return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
}

// --- Döküm ---------------------------------------------------------------------------------------------------

/** Bölüm başlığı: `### 5:00 – 10:00`. Dökümün bölümlerini ayırır ve toparlamada atlanır. */
export const SEGMENT_HEADING = /^### (\d{1,3}:\d{2}(?::\d{2})?) – (\d{1,3}:\d{2}(?::\d{2})?)\s*$/;
const AUDIO_LINE = /^@\[audio\]\(([^)]+)\)\s*$/;
/** Kayıt dışı işareti: `*— Kayıt dışı · 12:04 —*` (dilden bağımsız tanınır: `*— … · m:ss —*`). */
const MARKER_LINE = /^\*— .* · \d{1,3}:\d{2}(?::\d{2})? —\*$/;

/** Bir bölümün başlığı ve ses kaydı satırı (konuşmalar yazıya döküldükçe altına eklenir). */
export function segmentBlock(startSec: number, endSec: number, audioPath: string): string {
  return `### ${clock(startSec)} – ${clock(endSec)}\n\n@[audio](${audioPath})\n`;
}

export function markerLine(label: string, atSec: number): string {
  return `*— ${label.replace(/[*\n]/g, "")} · ${clock(atSec)} —*`;
}

/**
 * Modelin bölüm dökümünü biçimler: `[m:ss] Konuşmacı: metin` satırları bölümün başlangıcı kadar kaydırılır ve
 * `**[12:04] Konuşmacı:** metin` olur. Zaman damgası olmayan satırlar olduğu gibi kalır.
 */
export function normalizeSegmentText(text: string, offsetSec: number): string {
  const out: string[] = [];
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    if (!line) continue;
    if (/^```/.test(line)) continue;
    const m = /^\**\[?(\d{1,3}:\d{2}(?::\d{2})?)\]?\**\s*[-–—]?\s*(?:\**([^:*\n]{1,60}?)\**\s*:\s*\**)?\s*(.*)$/.exec(line);
    const at = m ? parseClock(m[1]) : null;
    if (!m || at === null) {
      out.push(line);
      continue;
    }
    const who = m[2]?.trim();
    const body = m[3].trim();
    if (!body) continue;
    out.push(`**[${clock(offsetSec + at)}]${who ? ` ${who}:` : ""}** ${body}`);
  }
  return out.join("\n\n");
}

/** Dökümün düz metni (toparlama ve özet için): bölüm başlıkları ve ses satırları atlanır. */
export function transcriptText(body: string): string {
  const lines = body.replace(/\r/g, "").split("\n").filter((l) => !SEGMENT_HEADING.test(l) && !AUDIO_LINE.test(l.trim()));
  return lines
    .map((l) => l.replace(/^\*\*\[([^\]]+)\]\s*([^*]*?)\*\*\s*/, (_m, at: string, who: string) => `[${at}] ${who ? `${who.replace(/:$/, "")}: ` : ""}`))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Dökümdeki ses satırlarının bağlantıları (sırayla), dosyada yazıldığı gibi: notun konumuna göre göreli ve URL-kodlu.
 * Vault yoluna çevirmek dökümü okuyan tarafın işidir (core/src/links.ts `resolveLink`).
 */
export function transcriptAudio(body: string): string[] {
  return body
    .split("\n")
    .map((l) => AUDIO_LINE.exec(l.trim())?.[1])
    .filter((p): p is string => !!p);
}

/** Hâlâ yazıya dökülmemiş bölümlerin ses yolları: ses satırından sonra bir sonraki bölüme kadar konuşma yok. */
export function pendingSegments(body: string): string[] {
  const lines = body.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let current: string | null = null;
  let spoken = false;
  const flush = () => {
    if (current && !spoken) out.push(current);
  };
  for (const l of lines) {
    if (SEGMENT_HEADING.test(l)) {
      flush();
      current = null;
      spoken = false;
      continue;
    }
    const a = AUDIO_LINE.exec(l.trim());
    if (a) {
      current = a[1];
      continue;
    }
    if (current && l.trim() && !MARKER_LINE.test(l.trim())) spoken = true;
  }
  flush();
  return out;
}

/**
 * Bölümün konuşmalarını dökümde ses satırının hemen arkasına yerleştirir (bölüm yoksa sona ekler). Aynı bölüm
 * yeniden yazıya dökülürse eski konuşmaların yerini alır.
 */
export function insertSegmentText(body: string, audioPath: string, text: string): string {
  const lines = body.replace(/\r/g, "").split("\n");
  const idx = lines.findIndex((l) => AUDIO_LINE.exec(l.trim())?.[1] === audioPath);
  if (idx < 0) return `${body.replace(/\s*$/, "")}\n\n${text}\n`;
  let end = idx + 1;
  while (end < lines.length && !SEGMENT_HEADING.test(lines[end]) && !AUDIO_LINE.test(lines[end].trim())) end++;
  const kept = lines.slice(idx + 1, end).filter((l) => MARKER_LINE.test(l.trim()));
  const block = ["", text, ...(kept.length ? ["", ...kept] : []), ""];
  return [...lines.slice(0, idx + 1), ...block, ...lines.slice(end)].join("\n").replace(/\n{3,}/g, "\n\n");
}

// --- Onomasticon ---------------------------------------------------------------------------------------------

/** Özel sözlük terimi: dökümde doğru yazılması gereken ad, ürün ya da kısaltma (isteğe bağlı açıklamayla). */
export interface Term {
  term: string;
  note?: string;
}

export function parseTerms(raw: unknown): Term[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Term[] = [];
  for (const r of raw) {
    const term = typeof r === "string" ? str(r, MEETING_LIMITS.termChars) : str((r as Record<string, unknown>)?.term, MEETING_LIMITS.termChars);
    if (!term || seen.has(term.toLocaleLowerCase())) continue;
    seen.add(term.toLocaleLowerCase());
    const note = typeof r === "object" && r ? str((r as Record<string, unknown>).note, 200) : undefined;
    out.push({ term, ...(note ? { note } : {}) });
    if (out.length >= MEETING_LIMITS.terms) break;
  }
  return out;
}

/** İstemlere eklenen sözlük bölümü (terim yoksa boş). */
export function termsPrompt(terms: Term[]): string {
  if (!terms.length) return "";
  return `Spell these names, products and acronyms exactly like this when you hear them:\n${terms.map((t) => `- ${t.term}${t.note ? ` (${t.note})` : ""}`).join("\n")}`;
}

// --- İstemler ------------------------------------------------------------------------------------------------

const LANGUAGE_NAME = { tr: "Turkish (Türkçe)", en: "English" } as const;
export type NoteLanguage = keyof typeof LANGUAGE_NAME;

/** Bir toplantı bölümünü yazıya döküm istemi. */
export function segmentPrompt(o: { people: string[]; terms: Term[]; previous?: string }): string {
  return [
    "This is one part of a meeting recording (microphone and computer audio mixed). Transcribe it verbatim in the language actually spoken; do not translate or summarise.",
    'Write one line per speaker turn in this exact form: "[m:ss] Speaker: text", where m:ss is the time from the start of THIS audio part when that line begins.',
    "Start a new line whenever the speaker changes, and also when one person talks for longer than about 20 seconds, so every line carries an accurate time.",
    "Name a speaker only when the audio makes it clear (they introduce themselves or are addressed by name); otherwise use Speaker 1, Speaker 2 and keep the numbering consistent with the previous part.",
    o.people.length ? `People invited to the meeting: ${o.people.join(", ")}.` : "",
    termsPrompt(o.terms),
    o.previous ? `The previous part ended with:\n"""\n${o.previous}\n"""` : "",
    "If nobody speaks in this part, reply with exactly: (silence)",
    "Reply with the transcript lines only.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** İçe aktarılan uzun bir ses dosyasının bir zaman aralığını yazıya döküm istemi. */
export function rangePrompt(o: { fromSec: number; toSec: number; terms: Term[]; people: string[] }): string {
  return [
    `Transcribe ONLY the part of this audio from ${clock(o.fromSec)} to ${clock(o.toSec)}, verbatim, in the language actually spoken.`,
    'Write one line per speaker turn: "[m:ss] Speaker: text", where m:ss is the time from the START OF THE WHOLE FILE when that line begins.',
    "Start a new line whenever the speaker changes, and also when one person talks for longer than about 20 seconds, so every line carries an accurate time.",
    "Name a speaker only when the audio makes it clear; otherwise use Speaker 1, Speaker 2 consistently.",
    o.people.length ? `People who may speak: ${o.people.join(", ")}.` : "",
    termsPrompt(o.terms),
    `If the audio ends before ${clock(o.fromSec)}, reply with exactly: (end)`,
    "Reply with the transcript lines only.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const SILENCE = /^\s*\((silence|sessizlik)\)\s*$/i;
export const AUDIO_END = /^\s*\((end|son)\)\s*$/i;

/** Toplantı şablonu: toparlanmış notun bölümleri ve yapay zekâya kısa yönerge. */
export interface MeetingTemplate {
  id: string;
  name: { tr: string; en: string } | string;
  sections: { tr: string[]; en: string[] } | string[];
  guide?: string;
}

export const MEETING_TEMPLATES: MeetingTemplate[] = [
  {
    id: "general",
    name: { tr: "Genel toplantı", en: "General meeting" },
    sections: { tr: ["Özet", "Konuşulanlar", "Kararlar", "Yapılacaklar"], en: ["Summary", "Discussion", "Decisions", "Action items"] },
    guide: "Group the discussion by topic.",
  },
  {
    id: "one-on-one",
    name: { tr: "Birebir görüşme", en: "One-on-one" },
    sections: { tr: ["Özet", "Gündem", "Geri bildirim", "Hedefler ve gelişim", "Yapılacaklar"], en: ["Summary", "Agenda", "Feedback", "Goals and growth", "Action items"] },
    guide: "Keep personal remarks discreet and factual.",
  },
  {
    id: "customer",
    name: { tr: "Müşteri görüşmesi", en: "Customer call" },
    sections: { tr: ["Özet", "Müşterinin ihtiyaçları", "İtirazlar ve sorular", "Sonraki adımlar"], en: ["Summary", "Customer needs", "Objections and questions", "Next steps"] },
    guide: "Capture numbers, dates, budget and decision makers exactly as said.",
  },
  {
    id: "interview",
    name: { tr: "Mülakat", en: "Interview" },
    sections: { tr: ["Aday hakkında", "Deneyim ve beceriler", "Güçlü yönler", "Soru işaretleri", "Sonraki adımlar"], en: ["About the candidate", "Experience and skills", "Strengths", "Open questions", "Next steps"] },
    guide: "Stick to what the candidate said; do not judge personal characteristics.",
  },
  {
    id: "status",
    name: { tr: "Proje durum toplantısı", en: "Project status" },
    sections: { tr: ["Özet", "Tamamlananlar", "Devam edenler", "Engeller ve riskler", "Kararlar", "Yapılacaklar"], en: ["Summary", "Done", "In progress", "Blockers and risks", "Decisions", "Action items"] },
  },
  {
    id: "lecture",
    name: { tr: "Ders / seminer", en: "Lecture / seminar" },
    sections: { tr: ["Özet", "Ana kavramlar", "Örnekler", "Sorular", "Okuma ve ödevler"], en: ["Summary", "Key concepts", "Examples", "Questions", "Reading and assignments"] },
    guide: "Explain key concepts briefly in your own words, as study notes.",
  },
];

export const templateName = (t: MeetingTemplate, lang: NoteLanguage): string => (typeof t.name === "string" ? t.name : t.name[lang]);
export const templateSections = (t: MeetingTemplate, lang: NoteLanguage): string[] => (Array.isArray(t.sections) ? t.sections : t.sections[lang]);

/** Kullanıcının kendi şablonları (Ayarlar'da; tercihlerde saklanır). Bozuk olanlar atlanır. */
export function parseTemplates(raw: unknown): MeetingTemplate[] {
  if (!Array.isArray(raw)) return [];
  const out: MeetingTemplate[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const id = str(o.id, 64);
    const name = str(o.name, 80);
    const sections = Array.isArray(o.sections) ? o.sections.map((s) => str(s, 80)).filter((s): s is string => !!s).slice(0, 12) : [];
    if (!id || !name || !sections.length) continue;
    out.push({ id, name, sections, ...(str(o.guide, 1000) ? { guide: str(o.guide, 1000) } : {}) });
  }
  return out.slice(0, 50);
}

export interface EnhanceInput {
  title: string;
  /** Toplantının başlangıcı (ms) ve kullanıcının saat dilimi (bitiş tarihlerini çözmek için). */
  start: number;
  timeZone: string;
  people: string[];
  notes: string;
  transcript: string;
  template: MeetingTemplate;
  language: NoteLanguage;
  terms: Term[];
}

/** Uzun metni baştan ve sondan keser (ortada not bırakır). */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const half = Math.floor((max - 40) / 2);
  return `${text.slice(0, half)}\n\n[… ${text.length - 2 * half} characters omitted …]\n\n${text.slice(-half)}`;
}

/** Toplantı notunu toparlama istemi: kullanıcının notları omurgadır, döküm ayrıntıyı ve doğruluğu sağlar. */
export function enhancePrompt(o: EnhanceInput): string {
  const sections = templateSections(o.template, o.language);
  const date = new Date(o.start).toLocaleString("en-GB", { timeZone: o.timeZone, dateStyle: "full", timeStyle: "short" });
  return [
    `You turn rough meeting notes into a clear, well-structured meeting note. Write in ${LANGUAGE_NAME[o.language]}.`,
    `Meeting: "${o.title}" on ${date} (time zone ${o.timeZone}).${o.people.length ? ` Participants: ${o.people.join(", ")}.` : ""}`,
    `Use these sections, in this order, as "###" headings: ${sections.join(" · ")}. Leave out a section that would be empty.${o.template.guide ? ` ${o.template.guide}` : ""}`,
    "The user's own notes show what mattered to them: cover every point in them, keep their facts, and expand them with details from the transcript. Add other important points from the transcript.",
    "Use only what is in the notes or the transcript; never invent names, numbers, dates or decisions. If something is unclear, say so briefly.",
    "Where a point comes from the transcript, end its bullet with the transcript time in brackets, e.g. (12:04).",
    "Use short Markdown bullet points. Do not repeat the meeting title as a heading. Do not use checkboxes in summary; list tasks in actions instead.",
    "actions: every task someone agreed to do, with the owner's name if known and a due date (YYYY-MM-DD) only if one was said or clearly implied; otherwise leave due empty.",
    `email: a short, friendly follow-up email to the participants in ${LANGUAGE_NAME[o.language]} that thanks them, recaps decisions and lists next steps. No placeholders like [Name].`,
    termsPrompt(o.terms),
    `THE USER'S NOTES:\n"""\n${clip(o.notes.trim() || "(none)", MEETING_LIMITS.notesChars)}\n"""`,
    `TRANSCRIPT:\n"""\n${clip(o.transcript.trim() || "(no transcript)", MEETING_LIMITS.transcriptChars)}\n"""`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Gemini yapılandırılmış çıktı şeması (OpenAPI alt kümesi). */
export const ENHANCE_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    actions: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { text: { type: "STRING" }, owner: { type: "STRING" }, due: { type: "STRING" } }, required: ["text"] },
    },
    email: { type: "OBJECT", properties: { subject: { type: "STRING" }, body: { type: "STRING" } } },
  },
  required: ["summary", "actions"],
} as const;

export interface MeetingAction {
  text: string;
  owner?: string;
  /** `YYYY-MM-DD` (yoksa tarih verilmemiş). */
  due?: string;
}

export interface EnhanceResult {
  summary: string;
  actions: MeetingAction[];
  email?: { subject: string; body: string };
}

/** Modelin JSON cevabını okur (kod bloğuna sarılmış olsa da); özet yoksa null. */
export function parseEnhanceResult(text: string): EnhanceResult | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, ""));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const summary = typeof r.summary === "string" ? r.summary.trim() : "";
  if (!summary) return null;
  const actions = (Array.isArray(r.actions) ? r.actions : [])
    .map((a): MeetingAction | null => {
      if (!a || typeof a !== "object") return null;
      const o = a as Record<string, unknown>;
      const text = str(o.text, 300);
      if (!text) return null;
      const owner = str(o.owner, 100);
      const due = typeof o.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.due.trim()) ? o.due.trim() : undefined;
      return { text, ...(owner ? { owner } : {}), ...(due ? { due } : {}) };
    })
    .filter((a): a is MeetingAction => !!a)
    .slice(0, 50);
  const e = r.email as Record<string, unknown> | undefined;
  const subject = str(e?.subject, 200);
  const body = typeof e?.body === "string" ? e.body.trim().slice(0, 8000) : "";
  return { summary, actions, ...(subject && body ? { email: { subject, body } } : {}) };
}

// --- Toparlanmış not -----------------------------------------------------------------------------------------

/** Yapay zekânın yazdığı bölüm bu kutu türüyle işaretlenir (kullanıcının kendi yazdıklarından ayrı görünür). */
export const ENHANCED_KIND = "eidolon";
const ENHANCED_START = new RegExp(`^> ?\\[!${ENHANCED_KIND}\\]`, "i");

/** Notun başındaki toparlanmış bölümü çıkarır (kullanıcının yazdıkları kalır). */
export function stripEnhanced(body: string): string {
  const lines = body.replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length || !ENHANCED_START.test(lines[i])) return body;
  let j = i + 1;
  while (j < lines.length && lines[j].startsWith(">")) j++;
  return lines.slice(j).join("\n").replace(/^\n+/, "");
}

export function hasEnhanced(body: string): boolean {
  return stripEnhanced(body) !== body;
}

/**
 * Toparlanmış notu kutu içinde notun başına koyar; varsa öncekinin yerini alır. Yapılacaklar kutunun içinde
 * işaretlenebilir liste olur. Kullanıcının kendi notları olduğu gibi altında kalır.
 */
export function composeEnhancedBody(body: string, result: EnhanceResult, labels: { title: string; actions: string }): string {
  const parts = [result.summary.trim()];
  if (result.actions.length) parts.push(`### ${labels.actions}\n\n${result.actions.map((a) => `- [ ] ${a.text}${a.owner ? ` — ${a.owner}` : ""}${a.due ? ` (${a.due})` : ""}`).join("\n")}`);
  const quoted = parts
    .join("\n\n")
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  const rest = stripEnhanced(body).trim();
  return `> [!${ENHANCED_KIND}] ${labels.title.replace(/\n/g, " ")}\n${quoted}\n${rest ? `\n${rest}\n` : ""}`;
}

/** Kullanıcının notları (toparlanmış bölüm ve katılımcı satırı hariç), istem için. */
export function userNotes(body: string): string {
  return stripEnhanced(body)
    .split("\n")
    .filter((l) => !PEOPLE_LINE.test(l))
    .join("\n")
    .trim();
}

// --- Kişiler (Prosopon) --------------------------------------------------------------------------------------

/** Toplantı notunun başındaki katılımcı satırı: `**Katılımcılar:** [[Ayşe]], [[Mehmet]]`. */
const PEOPLE_LINE = /^\*\*[^*]{1,40}:\*\* (?:\[\[[^\]]+\]\](?:, )?)+\s*$/;

/** Kişinin sayfa adı: adı, yoksa e-postanın @ öncesi (noktalar boşluk, baş harfler büyük). */
export function personTitle(p: MeetingPerson): string {
  const name = p.name?.replace(/[[\]|#^/\\:]/g, " ").replace(/\s+/g, " ").trim();
  if (name && !name.includes("@")) return name.slice(0, 120);
  const local = (p.email ?? name ?? "").split("@")[0].replace(/[._-]+/g, " ").trim();
  return (
    local
      .split(" ")
      .filter(Boolean)
      .map((w) => w[0].toLocaleUpperCase() + w.slice(1))
      .join(" ")
      .slice(0, 120) || "?"
  );
}

/** Kişi sayfası açılacak katılımcılar: takvim sahibinin kendisi, adsız-e-postasız ve tekrarlar atlanır. */
export function meetingPeople(attendees: (MeetingPerson & { self?: boolean })[], ownEmails: string[] = []): MeetingPerson[] {
  const own = new Set(ownEmails.map((e) => e.toLowerCase()));
  const seen = new Set<string>();
  const out: MeetingPerson[] = [];
  for (const a of attendees) {
    if (a.self || (a.email && own.has(a.email.toLowerCase()))) continue;
    const p = parsePerson(a);
    if (!p) continue;
    const key = p.email ?? personTitle(p).toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

export function peopleLine(label: string, titles: string[]): string {
  return titles.length ? `**${label.replace(/[*:]/g, "")}:** ${titles.map((t) => `[[${t}]]`).join(", ")}` : "";
}

/** Yeni toplantı notunun gövdesi: katılımcılar (varsa) ve kullanıcının not alanı. */
export function initialMeetingBody(o: { peopleLabel: string; people: string[]; notesHeading: string }): string {
  const line = peopleLine(o.peopleLabel, o.people);
  return `${line ? `${line}\n\n` : ""}## ${o.notesHeading}\n\n- \n`;
}

// --- Yinelenen toplantılar -----------------------------------------------------------------------------------

/** Dizi anahtarı: takvimin verdiği dizi kimliği, yoksa yinelenen etkinliğin sadeleştirilmiş başlığı. */
export function seriesKey(e: { series?: string; recurring?: boolean; title: string }): string | undefined {
  if (e.series) return `s:${e.series}`;
  if (!e.recurring) return undefined;
  const t = e.title.toLocaleLowerCase().replace(/\s+/g, " ").trim();
  return t ? `t:${t}` : undefined;
}

// --- Saklama süresi ------------------------------------------------------------------------------------------

export const RETENTION_CHOICES = [0, 7, 30, 90, 365] as const;

/** Ses kayıtlarının saklama süresi doldu mu (0: hiç silme). */
export function retentionDue(m: MeetingFields, days: number, now = Date.now()): boolean {
  if (!days || m.folder || m.audioTrashed) return false;
  const ended = m.end ?? m.start;
  return now - ended >= days * 86_400_000;
}

// --- Takip e-postası -----------------------------------------------------------------------------------------

/** E-posta uygulamasında açılacak taslak (gönderilmez). */
export function mailtoUrl(to: string[], subject: string, body: string): string {
  const q = new URLSearchParams({ subject, body }).toString().replace(/\+/g, "%20");
  return `mailto:${to.map((e) => encodeURIComponent(e)).join(",")}?${q}`;
}

// --- Prodromos ------------------------------------------------------------------------------------------------

/** Toplantı öncesi özet istemi: verilen yerel notlardan kısa bir hazırlık notu. */
export function briefPrompt(o: { title: string; when: string; people: string[]; context: string; language: NoteLanguage }): string {
  return [
    `Write a short preparation brief in ${LANGUAGE_NAME[o.language]} for an upcoming meeting: "${o.title}" (${o.when}).${o.people.length ? ` Participants: ${o.people.join(", ")}.` : ""}`,
    "Use only the notes below. Give: what this meeting is likely about, what was discussed or decided last time, open tasks and promises, and 2–4 questions worth raising. Max 12 short Markdown bullet points under ### headings. If the notes say little, say so in one line.",
    `NOTES:\n"""\n${clip(o.context.trim() || "(none)", 200_000)}\n"""`,
  ].join("\n\n");
}

// --- Grapheus -------------------------------------------------------------------------------------------------

/** Sesli yazma istemi: konuşulanı yazılacak metne çevirir. */
export function dictationPrompt(o: { terms: Term[]; clean: boolean }): string {
  return [
    "Transcribe this dictation in the language spoken. Reply with the text to insert only — no quotes, no comments.",
    o.clean
      ? "Clean it up lightly: remove filler words, false starts and repetitions, add punctuation and capitalisation, and follow spoken corrections (\"no, I mean …\"). Keep the speaker's wording and meaning; do not summarise."
      : "Keep it verbatim but add punctuation and capitalisation.",
    'Spoken commands like "new line" / "yeni satır" and "new paragraph" / "yeni paragraf" become line breaks.',
    termsPrompt(o.terms),
    "If nothing is said, reply with an empty string.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// --- Etiketler -------------------------------------------------------------------------------------------------

/** Notlara yazılan adlar (arayüz dilinde; not oluşturulurken bir kez yazılır, sonra kullanıcının metnidir). */
export const MEETING_LABELS = {
  tr: {
    arche: "Toplantılar",
    peopleArche: "Kişiler",
    transcript: "Döküm",
    people: "Katılımcılar",
    notes: "Notlarım",
    email: "E-posta",
    enhanced: "Toplantı notu · Eidolon",
    actions: "Yapılacaklar",
    offRecord: "Kayıt dışı",
    offRecordEnd: "Kayda devam",
    silence: "_(Bu bölümde konuşma yok.)_",
    importTitle: "Ses kaydı",
  },
  en: {
    arche: "Meetings",
    peopleArche: "People",
    transcript: "Transcript",
    people: "Participants",
    notes: "My notes",
    email: "Email",
    enhanced: "Meeting note · Eidolon",
    actions: "Action items",
    offRecord: "Off the record",
    offRecordEnd: "Back on the record",
    silence: "_(No one spoke in this part.)_",
    importTitle: "Audio recording",
  },
} as const;

export type MeetingLabelSet = (typeof MEETING_LABELS)["tr"] | (typeof MEETING_LABELS)["en"];
export const meetingLabels = (lang: unknown): MeetingLabelSet => (lang === "en" ? MEETING_LABELS.en : MEETING_LABELS.tr);
