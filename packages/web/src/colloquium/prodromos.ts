// Prodromos: toplantı öncesi hazırlık. Yaklaşan bir takvim etkinliği için yerel notlardan bir özet kurulur: aynı
// yinelenen toplantının ve aynı katılımcılarla yapılan son toplantıların notları (toparlanmış bölümü ve açık
// yapılacakları), bu notlara bağlı açık hatırlatıcılar ve katılımcıların kişi sayfaları. Yapay zekâya yalnızca
// kullanıcı "Hazırlık notu" derse, bu notlardan derlenen metin gider. Bildirimler (toplantıdan önce ve başlarken)
// sekme/uygulama açıkken bu modülden zamanlanır.

import { api, type NodeMeta, type Reminder } from "../api.ts";
import { calendarBridge, desktop, type CachedEvent } from "../desktop.ts";
import { locale, t } from "../i18n/index.ts";
import { getPref } from "../prefs.ts";
import { seriesKey, stripEnhanced, userNotes } from "../../../core/src/colloquium.ts";
import { isMeetingNote } from "./meetings.ts";

export interface BriefMeeting {
  id: string;
  title: string;
  start: number;
  /** Toparlanmış bölümün (ya da notların) ilk satırları. */
  summary: string;
  openTodos: string[];
}

export interface Brief {
  event: CachedEvent;
  people: { title: string; email?: string; pageId?: string }[];
  meetings: BriefMeeting[];
  reminders: Reminder[];
  /** Yapay zekâya gidecek bağlam (yalnızca istenirse gönderilir). */
  context: string;
}

const visible = (n: NodeMeta) => !n.locked && !n.sealed && !n.template;
const startOf = (e: CachedEvent) => (e.when.allDay ? new Date(`${e.when.start}T00:00`).getTime() : e.when.start);

/** Toparlanmış bölüm (Eidolon kutusu) varsa onun düz metni, yoksa kullanıcının notları. */
function summaryOf(body: string): string {
  const stripped = stripEnhanced(body);
  if (stripped !== body) {
    const box = body.slice(0, body.length - stripped.length);
    return box
      .split("\n")
      .slice(1)
      .map((l) => l.replace(/^> ?/, ""))
      .join("\n")
      .trim();
  }
  return userNotes(body);
}

const todos = (body: string) => [...body.matchAll(/^\s*[-*] \[ \] (.+)$/gm)].map((m) => m[1].trim()).slice(0, 12);

export async function buildBrief(ev: CachedEvent, now = Date.now()): Promise<Brief> {
  const nodes = (await api.list()).filter(visible);
  const series = seriesKey(ev);
  const emails = new Set((ev.attendees ?? []).filter((a) => !a.self && a.email).map((a) => a.email!.toLowerCase()));
  const people = (ev.attendees ?? [])
    .filter((a) => !a.self)
    .map((a) => {
      const email = a.email?.toLowerCase();
      const page = nodes.find((n) => n.person && ((email && n.person.email === email) || (!email && n.title === a.name)));
      return { title: page?.title ?? a.name ?? a.email ?? "?", ...(email ? { email } : {}), ...(page ? { pageId: page.id } : {}) };
    });
  const start = startOf(ev);
  const related = nodes
    .filter(isMeetingNote)
    .filter((n) => n.meeting!.start < start - 60_000 || n.meeting!.event !== ev.id)
    .filter((n) => (series && n.meeting!.series === series) || (n.meeting!.attendees ?? []).some((a) => a.email && emails.has(a.email)))
    .sort((a, b) => b.meeting!.start - a.meeting!.start)
    .slice(0, 5);
  const meetings: BriefMeeting[] = [];
  const context: string[] = [];
  for (const m of related) {
    try {
      const doc = await api.read(m.id);
      const summary = summaryOf(doc.body);
      meetings.push({ id: m.id, title: m.title, start: m.meeting!.start, summary: summary.split("\n").filter(Boolean).slice(0, 6).join("\n"), openTodos: todos(doc.body) });
      context.push(`## ${m.title} (${new Date(m.meeting!.start).toISOString().slice(0, 10)})\n${summary.slice(0, 20_000)}`);
    } catch {
      // okunamadı
    }
  }
  const ids = new Set(related.map((m) => m.id));
  let reminders: Reminder[] = [];
  try {
    reminders = (await api.reminders()).filter((r) => !r.done && r.nodeId && ids.has(r.nodeId)).slice(0, 10);
  } catch {
    // hatırlatıcı yok
  }
  if (reminders.length) context.push(`## Open reminders\n${reminders.map((r) => `- ${r.title}`).join("\n")}`);
  void now;
  return { event: ev, people, meetings, reminders, context: context.join("\n\n") };
}

export const whenLabel = (ev: CachedEvent) => {
  const start = startOf(ev);
  const d = new Date(start).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
  return ev.when.allDay ? d : `${d} · ${new Date(start).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}`;
};

/** Prodromos panelini açar. */
export const openProdromos = (event: CachedEvent) => window.dispatchEvent(new CustomEvent("nularche:prodromos", { detail: { event } }));

// --- Bildirimler -----------------------------------------------------------------------------------------------

const SEEN_KEY = "nlc-prodromos-seen";

function seen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function markSeen(s: Set<string>, key: string) {
  s.add(key);
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...s].slice(-300)));
  } catch {
    // yalnızca bu oturum
  }
}

/** Gerçek bir toplantı mı: katılımcısı ya da toplantı bağlantısı var, kullanıcı reddetmemiş, tüm gün değil. */
export function isMeetingEvent(e: CachedEvent): boolean {
  if (e.when.allDay) return false;
  if ((e.attendees ?? []).some((a) => a.self && a.status === "declined")) return false;
  return !!e.url || (e.attendees ?? []).filter((a) => !a.self).length > 0;
}

function notify(title: string, body: string, tag: string, onClick: () => void, onToast: (m: string) => void) {
  if (desktop?.notify) {
    desktop.notify(tag, title, body);
    clickHandlers.set(tag, onClick);
    return;
  }
  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    const n = new Notification(title, { body, tag: `nularche-${tag}` });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  } else onToast(`${title} — ${body}`);
}

const clickHandlers = new Map<string, () => void>();

/**
 * Toplantıdan `lead` dakika önce Prodromos bildirimi, başladığında "toplantı notunu aç" bildirimi. Uygulama/sekme
 * açıkken çalışır; her etkinlik için her bildirim bir kez gösterilir.
 */
export function startProdromosAlerts(opts: { onToast: (m: string) => void; onOpenMeeting: (ev: CachedEvent) => void }): () => void {
  if (!calendarBridge) return () => undefined;
  let stopped = false;
  let timer = 0;
  const offClick = desktop?.onNotifyClick?.((tag) => {
    clickHandlers.get(tag)?.();
    clickHandlers.delete(tag);
  });
  const tick = async () => {
    if (stopped) return;
    const lead = getPref<number>("prodromosLead", 10);
    const atStart = getPref<boolean>("prodromosStart", true);
    if (lead > 0 || atStart) {
      try {
        const res = await calendarBridge!.calendarEvents();
        const now = Date.now();
        const s = seen();
        for (const ev of (res?.calendars ?? []).flatMap((c) => c.events)) {
          if (!isMeetingEvent(ev) || ev.when.allDay) continue;
          const start = ev.when.start;
          const key = `${ev.id}@${start}`;
          if (lead > 0 && start > now && start - now <= lead * 60_000 && !s.has(`b:${key}`)) {
            markSeen(s, `b:${key}`);
            const mins = Math.max(1, Math.round((start - now) / 60_000));
            notify(t("pro.notifyTitle", { title: ev.title || t("cal.untitledEvent"), n: mins }), t("pro.notifyBody"), `b:${key}`, () => openProdromos(ev), opts.onToast);
          }
          if (atStart && start <= now && now - start < 5 * 60_000 && !s.has(`s:${key}`)) {
            markSeen(s, `s:${key}`);
            notify(t("pro.startTitle", { title: ev.title || t("cal.untitledEvent") }), t("pro.startBody"), `s:${key}`, () => opts.onOpenMeeting(ev), opts.onToast);
          }
        }
      } catch {
        // takvim yok
      }
    }
    if (!stopped) timer = window.setTimeout(() => void tick(), 30_000);
  };
  timer = window.setTimeout(() => void tick(), 5000);
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    offClick?.();
  };
}
