// Mnemon hatırlatıcılarının türleri ve zaman hesapları (Node modülü kullanmaz: arayüz de kullanır). Dosya ve eşitleme
// core/src/reminders.ts'te.

export type ReminderRepeat = "daily" | "weekly" | "monthly" | "yearly";
export const REMINDER_REPEATS: ReminderRepeat[] = ["daily", "weekly", "monthly", "yearly"];

export interface Reminder {
  id: string;
  title: string;
  notes?: string;
  /** Zamanı (ms); tarihsiz hatırlatıcıda null. */
  due: number | null;
  /** Yalnızca gün (saat yok): bildirim o gün 09:00'da. */
  allDay?: boolean;
  repeat?: ReminderRepeat;
  /** Bağlı not. */
  nodeId?: string;
  done: boolean;
  doneAt?: number;
  created: number;
  updated: number;
  /** Apple Anımsatıcılar'daki karşılığı (Mac eşitlemesi). */
  apple?: string;
}

/** Tüm gün hatırlatıcılarının bildirim saati. */
export const ALL_DAY_HOUR = 9;

/** Bildirim zamanı: saatli hatırlatıcıda kendisi, tüm gün olanda o günün 09:00'u. */
export function alertTime(r: Pick<Reminder, "due" | "allDay">): number | null {
  if (r.due === null) return null;
  if (!r.allDay) return r.due;
  const d = new Date(r.due);
  d.setHours(ALL_DAY_HOUR, 0, 0, 0);
  return d.getTime();
}

/** Tekrarın bir sonraki zamanı (`after`dan sonraki ilk). */
export function nextOccurrence(due: number, repeat: ReminderRepeat, after: number): number {
  const d = new Date(due);
  const day = d.getDate();
  let guard = 0;
  while (d.getTime() <= after && guard++ < 100_000) {
    if (repeat === "daily") d.setDate(d.getDate() + 1);
    else if (repeat === "weekly") d.setDate(d.getDate() + 7);
    else if (repeat === "monthly") {
      // Ayın 31'i gibi günler kısa aylarda o ayın son gününe düşer, sonraki aylarda yine asıl güne döner.
      d.setDate(1);
      d.setMonth(d.getMonth() + 1);
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    } else {
      d.setDate(1);
      d.setFullYear(d.getFullYear() + 1);
      d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    }
  }
  return d.getTime();
}

