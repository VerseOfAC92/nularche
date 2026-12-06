// Mnemon ↔ Apple Anımsatıcılar eşitleme planı (saf; okuma ve yazma desktop/src/reminders.ts'te). Apple tarafında
// yalnızca "Nularche" listesi eşitlenir. Kurallar:
// - Nularche'de olup Apple karşılığı olmayan açık hatırlatıcı Apple'da oluşturulur.
// - İki tarafta da varsa son eşitlemeden sonra hangisi değiştiyse o kazanır; ikisi de değiştiyse daha yeni olan.
// - Apple'da silinen (bulunamayan) eşitli hatırlatıcı, Nularche'de son eşitlemeden beri değişmediyse silinir;
//   değiştiyse Apple'da yeniden oluşturulur.
// - Apple'da yeni olan hatırlatıcı Nularche'ye eklenir. Nularche'de silinenler (`deletedApple`) Apple'dan da silinir.
// - Tekrar Nularche'de yönetilir: tekrarlayan hatırlatıcı Apple'da tamamlanınca Nularche bir sonraki zamanına geçirir ve
//   Apple'a yeni zamanıyla açık olarak geri yazar.

import type { Reminder } from "./reminder-time.ts";

/** Apple Anımsatıcılar'daki bir kayıt (JXA ile okunur). */
export interface AppleReminder {
  id: string;
  name: string;
  body: string;
  /** Saatli son tarih (ms) ya da tüm gün tarihi (gün başı, ms); yoksa null. */
  due: number | null;
  allDay: boolean;
  completed: boolean;
  /** Son değişiklik (ms). */
  modified: number;
}

/** Apple'a yazılacak alanlar. */
export interface AppleFields {
  name: string;
  body: string;
  due: number | null;
  allDay: boolean;
  completed: boolean;
  /** Apple'ın bildirim zamanı (tüm gün olanda o günün 09:00'u). */
  remindAt: number | null;
}

export interface ApplePlan {
  /** Apple'da oluşturulacaklar: Nularche kimliğiyle. */
  create: { id: string; fields: AppleFields }[];
  update: { apple: string; fields: AppleFields }[];
  remove: string[];
  /** Nularche'de güncellenecekler (Apple'dan gelen değişiklik). */
  pull: { id: string; patch: { title: string; notes: string | null; due: number | null; allDay: boolean; done: boolean } }[];
  /** Apple'da yeni olanlar: Nularche'ye eklenecek. */
  add: AppleReminder[];
  /** Apple'da silindiği için Nularche'den silinecekler. */
  drop: string[];
  /** Apple karşılığı yeniden oluşturulacağı için kimliği düşecekler. */
  unlink: string[];
}

export function appleFields(r: Reminder, alertAt: number | null): AppleFields {
  return { name: r.title, body: r.notes ?? "", due: r.due, allDay: !!r.allDay && r.due !== null, completed: r.done, remindAt: alertAt };
}

/** İki tarafın aynı içerikte olup olmadığı (gereksiz yazmayı önler). */
function sameContent(r: Reminder, a: AppleReminder): boolean {
  const day = (ms: number | null) => (ms === null ? null : new Date(ms).toDateString());
  const due = r.due === null ? a.due === null : a.due !== null && (r.allDay || a.allDay ? day(r.due) === day(a.due) && !!r.allDay === a.allDay : Math.abs(r.due - a.due) < 60_000);
  return r.title === a.name && (r.notes ?? "") === a.body && due && r.done === a.completed;
}

export function planAppleSync(input: {
  local: Reminder[];
  deletedApple: { apple: string }[];
  /** Apple'daki açık kayıtlar ve Nularche'nin izlediği kayıtların güncel hâli (tamamlanmış olabilir). */
  apple: AppleReminder[];
  /** Kimliği sorulduğu hâlde Apple'da bulunamayanlar (silinmiş). */
  missing: Set<string>;
  lastSync: number;
  alertAt: (r: Reminder) => number | null;
}): ApplePlan {
  const plan: ApplePlan = { create: [], update: [], remove: [], pull: [], add: [], drop: [], unlink: [] };
  const byApple = new Map(input.apple.map((a) => [a.id, a]));
  const linked = new Set<string>();
  const deleted = new Set(input.deletedApple.map((d) => d.apple));

  for (const r of input.local) {
    if (!r.apple) {
      if (!r.done) plan.create.push({ id: r.id, fields: appleFields(r, input.alertAt(r)) });
      continue;
    }
    linked.add(r.apple);
    const a = byApple.get(r.apple);
    if (!a) {
      if (!input.missing.has(r.apple)) continue; // okunmadı (izleme dışı): dokunma
      if (r.updated > input.lastSync && !r.done) {
        plan.unlink.push(r.id);
        plan.create.push({ id: r.id, fields: appleFields(r, input.alertAt(r)) });
      } else plan.drop.push(r.id);
      continue;
    }
    if (sameContent(r, a)) continue;
    const appleChanged = a.modified > input.lastSync;
    const localChanged = r.updated > input.lastSync;
    if (appleChanged && (!localChanged || a.modified >= r.updated)) {
      plan.pull.push({ id: r.id, patch: { title: a.name || r.title, notes: a.body || null, due: a.due, allDay: a.allDay, done: a.completed } });
    } else if (localChanged || !appleChanged) {
      plan.update.push({ apple: r.apple, fields: appleFields(r, input.alertAt(r)) });
    }
  }
  for (const a of input.apple) {
    if (linked.has(a.id)) continue;
    if (deleted.has(a.id)) plan.remove.push(a.id);
    else if (!a.completed) plan.add.push(a);
  }
  for (const id of deleted) if (byApple.has(id) && !plan.remove.includes(id)) plan.remove.push(id);
  return plan;
}
