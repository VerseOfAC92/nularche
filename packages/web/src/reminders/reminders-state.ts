// Mnemon hatırlatıcılarının arayüzdeki durumu: liste API'den okunur; dosya değişince (bu pencere, başka cihazdan Drive
// eşitlemesi, Apple Anımsatıcılar ya da Nularche AI) `/api/events` "reminders" olayıyla yenilenir. Hatırlatıcı
// penceresi her yerden (takvim, not, komut paleti) aynı olayla açılır.

import { useCallback, useEffect, useState } from "react";
import { api, type Reminder } from "../api.ts";
import { desktop } from "../desktop.ts";
import { alertTime } from "../../../core/src/reminder-time.ts";

export const REMINDERS_CHANGED = "nularche:reminders";
export const REMINDER_OPEN = "nularche:reminder-open";

/** Hatırlatıcı penceresini açar: `reminder` düzenleme, yoksa yeni (isteğe bağlı başlangıç değerleriyle). */
export function openReminder(detail: { reminder?: Reminder; nodeId?: string; nodeTitle?: string; due?: number; allDay?: boolean } = {}): void {
  window.dispatchEvent(new CustomEvent(REMINDER_OPEN, { detail }));
}

/** Listeyi yeniler (dosya değişti: bu pencere, eşitleme, Apple ya da Nularche AI). */
export const remindersChanged = () => window.dispatchEvent(new Event(REMINDERS_CHANGED));

/**
 * Kullanıcı bir hatırlatıcıyı değiştirdi: liste yenilenir ve masaüstünde ana süreç (bildirim zamanlayıcısı, Apple
 * eşitlemesi) haberdar edilir. Dosya olayından gelen yenileme ana sürece gönderilmez (eşitleme döngüsü olmasın).
 */
export const reminderEdited = () => {
  remindersChanged();
  desktop?.remindersChanged?.();
};

export function useReminders(): [Reminder[], () => Promise<void>] {
  const [list, setList] = useState<Reminder[]>([]);
  const load = useCallback(async () => {
    try {
      setList(await api.reminders());
    } catch {
      // Origin henüz yok ya da kilitli: boş liste
    }
  }, []);
  useEffect(() => {
    void load();
    window.addEventListener(REMINDERS_CHANGED, load);
    return () => window.removeEventListener(REMINDERS_CHANGED, load);
  }, [load]);
  return [list, load];
}

export interface ReminderGroups {
  overdue: Reminder[];
  today: Reminder[];
  upcoming: Reminder[];
  someday: Reminder[];
  completed: Reminder[];
}

/** Panelde gruplar: gecikmiş, bugün, yaklaşan, tarihsiz, tamamlanan (yeni tamamlanan önce). */
export function groupReminders(list: Reminder[], now = Date.now()): ReminderGroups {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = start.getTime() + 86_400_000;
  const g: ReminderGroups = { overdue: [], today: [], upcoming: [], someday: [], completed: [] };
  for (const r of list) {
    if (r.done) g.completed.push(r);
    else if (r.due === null) g.someday.push(r);
    else if ((alertTime(r) ?? r.due) < now && !(r.allDay && r.due >= start.getTime())) g.overdue.push(r);
    else if (r.due < end) g.today.push(r);
    else g.upcoming.push(r);
  }
  const byDue = (a: Reminder, b: Reminder) => (a.due ?? 0) - (b.due ?? 0);
  g.overdue.sort(byDue);
  g.today.sort(byDue);
  g.upcoming.sort(byDue);
  g.someday.sort((a, b) => a.created - b.created);
  g.completed.sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
  return g;
}
