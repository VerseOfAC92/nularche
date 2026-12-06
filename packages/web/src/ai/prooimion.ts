// Prooimion: günün özeti. Yalnızca yerel verilerden kurulur (yapay zekâya hiçbir şey gönderilmez): bugünün takvim
// etkinlikleri, dün değişen notlar, açık yapılacaklar, tekrar zamanı gelen Anamnesis kartları, yazma serisi ve son
// Vigil sonuçları. Kilitli ve Crypta (mühürlü) notlar ve şablonlar dahil edilmez. Seslendirme isteğe bağlıdır
// (Eidolon: önce Gemini Live, olmazsa sistem sesi).

import { api, type NodeMeta } from "../api.ts";
import { calendarBridge } from "../desktop.ts";
import { getLang, t } from "../i18n/index.ts";
import { getPref } from "../prefs.ts";
import { writingStats } from "../studio/goals.ts";

export interface ProoimionSection {
  key: "calendar" | "reminders" | "changed" | "todos" | "cards" | "writing" | "vigil";
  lines: string[];
}

export interface Prooimion {
  greeting: string;
  sections: ProoimionSection[];
  /** Seslendirme için düz metin. */
  speech: string;
}

const DAY = 86_400_000;
const LAST_KEY = "nlc-prooimion-day";

const today = (now = new Date()) => `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

/** Bugün bu cihazda özet soruldu mu. */
export function prooimionAskedToday(): boolean {
  try {
    return localStorage.getItem(LAST_KEY) === today();
  } catch {
    return false;
  }
}

export function markProoimionAsked(): void {
  try {
    localStorage.setItem(LAST_KEY, today());
  } catch {
    // yalnızca bu oturum
  }
}

/** Görünen notlar: kilitli, mühürlü ve şablon olmayanlar. */
const visible = (n: NodeMeta) => !n.locked && !n.sealed && !n.template && !(n as { cryptaLocked?: boolean }).cryptaLocked;

export async function buildProoimion(now = new Date()): Promise<Prooimion> {
  const tr = getLang() !== "en";
  const sections: ProoimionSection[] = [];
  const name = getPref<string>("eidolonAddress", "").trim();
  const hour = now.getHours();
  const part = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  const greeting = t(`proo.greet.${part}` as "proo.greet.morning", { name: name ? (tr ? ` ${name}` : `, ${name}`) : "" });
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();

  // Takvim
  try {
    const cal = calendarBridge ? await calendarBridge.calendarEvents() : null;
    const events = (cal?.calendars ?? []).flatMap((c) => c.events).filter((e) => {
      if (e.when.allDay) return e.when.start <= `${start.toISOString().slice(0, 10)}` && e.when.end > start.toISOString().slice(0, 10);
      return e.when.start < startMs + DAY && e.when.end > startMs;
    });
    const fmt = (ms: number) => new Date(ms).toLocaleTimeString(tr ? "tr-TR" : "en-GB", { hour: "2-digit", minute: "2-digit" });
    const lines = events
      .sort((a, b) => (a.when.allDay ? 0 : a.when.start) - (b.when.allDay ? 0 : b.when.start))
      .slice(0, 6)
      .map((e) => (e.when.allDay ? `${t("proo.allDay")} — ${e.title}` : `${fmt(e.when.start)} — ${e.title}`));
    if (lines.length) sections.push({ key: "calendar", lines });
  } catch {
    // takvim yok
  }

  // Mnemon: bugünün ve gecikmiş hatırlatıcılar
  try {
    const fmt = (ms: number) => new Date(ms).toLocaleTimeString(tr ? "tr-TR" : "en-GB", { hour: "2-digit", minute: "2-digit" });
    const list = (await api.reminders()).filter((r) => !r.done && r.due !== null && r.due < startMs + DAY).sort((a, b) => a.due! - b.due!);
    if (list.length)
      sections.push({ key: "reminders", lines: list.slice(0, 6).map((r) => (r.allDay || r.due! < startMs ? r.title : `${fmt(r.due!)} — ${r.title}`)).concat(list.length > 6 ? [t("proo.more", { n: list.length - 6 })] : []) });
  } catch {
    // hatırlatıcı yok
  }

  // Notlar: dün değişenler ve açık yapılacaklar
  try {
    const nodes = (await api.list()).filter(visible);
    const changed = nodes.filter((n) => n.updatedAt >= startMs - DAY && n.updatedAt < startMs).sort((a, b) => b.updatedAt - a.updatedAt);
    if (changed.length) sections.push({ key: "changed", lines: changed.slice(0, 5).map((n) => n.title).concat(changed.length > 5 ? [t("proo.more", { n: changed.length - 5 })] : []) });
    const open = nodes.filter((n) => n.todos > n.done).sort((a, b) => b.updatedAt - a.updatedAt);
    const count = open.reduce((s, n) => s + (n.todos - n.done), 0);
    if (count) sections.push({ key: "todos", lines: [t("proo.todos", { n: count, notes: open.length }), ...open.slice(0, 3).map((n) => `${n.title} (${n.todos - n.done})`)] });
  } catch {
    // liste alınamadı
  }

  // Anamnesis
  try {
    const res = await fetch("/api/anamnesis", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
    if (res.ok) {
      const q = (await res.json()) as { counts?: { due: number; new: number } };
      const due = (q.counts?.due ?? 0) + (q.counts?.new ?? 0);
      if (due) sections.push({ key: "cards", lines: [t("proo.cards", { n: due })] });
    }
  } catch {
    // kart yok
  }

  // Yazma serisi
  const stats = writingStats(getPref<Record<string, number>>("writingLog", {}), now);
  const goal = getPref<number>("dailyGoal", 0);
  if (stats.streak || goal) sections.push({ key: "writing", lines: [stats.streak ? t("proo.streak", { n: stats.streak }) : "", goal ? t("proo.goal", { n: goal }) : ""].filter(Boolean) });

  // Vigil
  const vigils = getPref<{ name: string; lastResult?: { at: number; ok: boolean; message?: string } }[]>("vigils", []);
  const recent = vigils.filter((v) => v.lastResult && v.lastResult.at >= startMs - DAY);
  if (recent.length) sections.push({ key: "vigil", lines: recent.slice(0, 3).map((v) => `${v.name}: ${v.lastResult!.ok ? t("proo.vigilOk") : t("proo.vigilFail")}`) });

  const speechParts = [greeting];
  for (const s of sections) speechParts.push(`${t(`proo.s.${s.key}` as "proo.s.calendar")}: ${s.lines.join(tr ? "; " : "; ")}.`);
  if (!sections.length) speechParts.push(t("proo.quiet"));
  return { greeting, sections, speech: speechParts.join(" ") };
}
