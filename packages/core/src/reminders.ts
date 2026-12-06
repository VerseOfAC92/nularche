// Mnemon: Nularche'nin hatırlatıcıları. Origin'de `.nularche/reminders.json` dosyasında durur ve Google Drive
// eşitlemesiyle diğer bilgisayarlara ve web sürümüne gider. Hangi hatırlatıcının bu cihazda bildirildiği eşitlenmez
// (`.nularche/reminder-alerts.json`): her cihaz kendi bildirimini bir kez gösterir.
//
// Tekrarlayan bir hatırlatıcı tamamlanınca bir sonraki zamanına geçer ve açık kalır. Apple Anımsatıcılar eşitlemesi
// (yalnızca Mac) her hatırlatıcıya Apple kimliğini (`apple`) yazar; silinen eşitli hatırlatıcılar Apple'dan da silinsin
// diye kimlikleri `deletedApple` listesinde bir süre tutulur.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { NodeError } from "./node-store.ts";
import { alertTime, nextOccurrence, REMINDER_REPEATS, type Reminder, type ReminderRepeat } from "./reminder-time.ts";

export { alertTime, ALL_DAY_HOUR, nextOccurrence, REMINDER_REPEATS, type Reminder, type ReminderRepeat } from "./reminder-time.ts";

export const REMINDERS_FILE = ".nularche/reminders.json";
export const REMINDER_ALERTS_FILE = ".nularche/reminder-alerts.json";
export const REMINDER_TITLE_MAX = 300;
export const REMINDER_NOTES_MAX = 4000;
export const REMINDERS_MAX = 5000;
const DELETED_KEEP_MS = 30 * 86_400_000;

interface RemindersFile {
  v: 1;
  reminders: Reminder[];
  /** Silinmiş ama Apple'da karşılığı olan hatırlatıcılar (Apple'dan da silinmeleri için). */
  deletedApple?: { apple: string; at: number }[];
}

export interface ReminderInput {
  title?: unknown;
  notes?: unknown;
  due?: unknown;
  allDay?: unknown;
  repeat?: unknown;
  nodeId?: unknown;
  done?: unknown;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function clean(input: ReminderInput, base?: Reminder): Omit<Reminder, "id" | "created" | "updated"> {
  const title = (str(input.title) ?? base?.title ?? "").replace(/\s+/g, " ").trim().slice(0, REMINDER_TITLE_MAX);
  if (!title) throw new NodeError("invalid", "reminder_empty");
  const notes = input.notes === undefined ? base?.notes : (str(input.notes) ?? "").trim().slice(0, REMINDER_NOTES_MAX) || undefined;
  let due: number | null = base?.due ?? null;
  if (input.due === null) due = null;
  else if (input.due !== undefined) {
    const n = typeof input.due === "number" ? input.due : typeof input.due === "string" ? Date.parse(input.due) : NaN;
    if (!Number.isFinite(n)) throw new NodeError("invalid", "reminder_bad_date");
    due = n;
  }
  const allDay = due === null ? undefined : input.allDay === undefined ? base?.allDay : input.allDay === true || undefined;
  const repeat = input.repeat === undefined ? base?.repeat : REMINDER_REPEATS.includes(input.repeat as ReminderRepeat) ? (input.repeat as ReminderRepeat) : undefined;
  const nodeId = input.nodeId === undefined ? base?.nodeId : typeof input.nodeId === "string" && /^[\w-]{1,128}$/.test(input.nodeId) ? input.nodeId : undefined;
  const done = input.done === undefined ? (base?.done ?? false) : input.done === true;
  return {
    title,
    ...(notes ? { notes } : {}),
    due,
    ...(allDay ? { allDay } : {}),
    ...(repeat && due !== null ? { repeat } : {}),
    ...(nodeId ? { nodeId } : {}),
    done,
    ...(done ? { doneAt: base?.done ? (base.doneAt ?? Date.now()) : Date.now() } : {}),
    ...(base?.apple ? { apple: base.apple } : {}),
  };
}

export class ReminderStore {
  readonly root: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.root = root;
  }

  private file(rel: string) {
    return path.join(this.root, rel);
  }

  private async readFile(): Promise<RemindersFile> {
    try {
      const raw = JSON.parse(await readFile(this.file(REMINDERS_FILE), "utf8")) as RemindersFile;
      if (raw && Array.isArray(raw.reminders)) return { v: 1, reminders: raw.reminders.filter((r) => r && typeof r.id === "string" && typeof r.title === "string"), deletedApple: Array.isArray(raw.deletedApple) ? raw.deletedApple : [] };
    } catch {
      // yok ya da bozuk: boş başlar (bozuk dosya üzerine yazılmadan önce yedeklenir)
    }
    return { v: 1, reminders: [], deletedApple: [] };
  }

  private async writeJson(rel: string, data: unknown) {
    const f = this.file(rel);
    await mkdir(path.dirname(f), { recursive: true });
    const tmp = `${f}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 1));
    await rename(tmp, f);
  }

  /** Yazmalar sırayla: aynı anda gelen iki değişiklik birbirini ezmez. */
  private mutate<T>(fn: (f: RemindersFile) => T | Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const f = await this.readFile();
      const out = await fn(f);
      const cutoff = Date.now() - DELETED_KEEP_MS;
      f.deletedApple = (f.deletedApple ?? []).filter((d) => d.at > cutoff);
      await this.writeJson(REMINDERS_FILE, f);
      return out;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async list(): Promise<Reminder[]> {
    return (await this.readFile()).reminders;
  }

  async get(id: string): Promise<Reminder> {
    const r = (await this.list()).find((x) => x.id === id);
    if (!r) throw new NodeError("not_found", "reminder_not_found");
    return r;
  }

  async add(input: ReminderInput, extra: { apple?: string } = {}): Promise<Reminder> {
    return this.mutate((f) => {
      if (f.reminders.length >= REMINDERS_MAX) throw new NodeError("invalid", "reminders_full");
      const now = Date.now();
      const r: Reminder = { id: randomUUID().slice(0, 12), ...clean(input), ...(extra.apple ? { apple: extra.apple } : {}), created: now, updated: now };
      f.reminders.push(r);
      return r;
    });
  }

  async update(id: string, input: ReminderInput, opts: { at?: number } = {}): Promise<Reminder> {
    return this.mutate((f) => {
      const i = f.reminders.findIndex((x) => x.id === id);
      if (i < 0) throw new NodeError("not_found", "reminder_not_found");
      const base = f.reminders[i];
      // Alanlar `clean` içinde eskisinden hesaplanır; boşaltılan alan (not, tekrar, bağlı not) gerçekten düşer.
      let next: Reminder = { id, ...clean(input, base), created: base.created, updated: opts.at ?? Date.now() };
      // Tekrarlayan hatırlatıcı tamamlanınca sonraki zamanına geçer, açık kalır.
      if (next.done && !base.done && next.repeat && next.due !== null) {
        // Zamanından önce tamamlansa da bir sonraki tekrara geçer.
        next = { ...next, done: false, due: nextOccurrence(next.due, next.repeat, Math.max(Date.now(), next.due)) };
        delete next.doneAt;
      }
      f.reminders[i] = next;
      return next;
    });
  }

  async remove(id: string): Promise<void> {
    await this.mutate((f) => {
      const r = f.reminders.find((x) => x.id === id);
      if (!r) throw new NodeError("not_found", "reminder_not_found");
      f.reminders = f.reminders.filter((x) => x.id !== id);
      if (r.apple) f.deletedApple = [...(f.deletedApple ?? []), { apple: r.apple, at: Date.now() }];
    });
  }

  /** Eşitleme için: dosyanın tamamını okuyup değiştirir (Apple eşitlemesi). */
  async transact<T>(fn: (f: { reminders: Reminder[]; deletedApple: { apple: string; at: number }[] }) => T | Promise<T>): Promise<T> {
    return this.mutate((f) => fn(f as { reminders: Reminder[]; deletedApple: { apple: string; at: number }[] }));
  }

  // --- Bildirimler (bu cihaza özgü, eşitlenmez)

  private async alerted(): Promise<Record<string, number>> {
    try {
      const raw = JSON.parse(await readFile(this.file(REMINDER_ALERTS_FILE), "utf8")) as Record<string, number>;
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  }

  /**
   * Bu cihazda bildirilmesi gereken hatırlatıcılar: zamanı gelmiş, tamamlanmamış ve bu zamanı için henüz
   * bildirilmemiş olanlar. `skip` (ör. Apple Anımsatıcılar'ın zaten hatırlattıkları) bildirilmiş sayılır.
   */
  async due(now = Date.now(), skip: (r: Reminder) => boolean = () => false): Promise<Reminder[]> {
    const [list, seen] = await Promise.all([this.list(), this.alerted()]);
    return list.filter((r) => {
      const at = alertTime(r);
      return !r.done && at !== null && at <= now && seen[r.id] !== at && !skip(r);
    });
  }

  /** Bildirildi olarak işaretler (her hatırlatıcının son bildirilen zamanı tutulur). */
  async markAlerted(reminders: Reminder[]): Promise<void> {
    if (!reminders.length) return;
    const seen = await this.alerted();
    const live = new Set((await this.list()).map((r) => r.id));
    for (const id of Object.keys(seen)) if (!live.has(id)) delete seen[id];
    for (const r of reminders) {
      const at = alertTime(r);
      if (at !== null) seen[r.id] = at;
    }
    await this.writeJson(REMINDER_ALERTS_FILE, seen);
  }

  /** Bir sonraki bildirim zamanına kalan süre (ms); yoksa null. Zamanlayıcılar bunu kullanır. */
  async nextAlertIn(now = Date.now()): Promise<number | null> {
    const [list, seen] = await Promise.all([this.list(), this.alerted()]);
    let next: number | null = null;
    for (const r of list) {
      const at = alertTime(r);
      if (r.done || at === null || seen[r.id] === at) continue;
      const wait = Math.max(0, at - now);
      if (next === null || wait < next) next = wait;
    }
    return next;
  }
}

/**
 * Drive eşitlemesinde iki bilgisayarda birden değişen hatırlatıcı dosyasının üç yönlü birleştirilmesi: hatırlatıcılar
 * kimlikle eşlenir; iki tarafta da değişende `updated` yeni olan kazanır; bir tarafta silinip diğerinde değişmeyen
 * silinir (diğerinde değiştiyse kalır). Biri okunamazsa null (eşitleme çakışma kopyasına düşer).
 */
export function mergeReminderFiles(base: unknown, local: unknown, remote: unknown): RemindersFile | null {
  const read = (v: unknown): RemindersFile | null =>
    v && typeof v === "object" && Array.isArray((v as RemindersFile).reminders) ? { v: 1, reminders: (v as RemindersFile).reminders, deletedApple: (v as RemindersFile).deletedApple ?? [] } : null;
  const b = read(base) ?? { v: 1, reminders: [], deletedApple: [] };
  const l = read(local);
  const r = read(remote);
  if (!l || !r) return null;
  const map = (f: RemindersFile) => new Map(f.reminders.map((x) => [x.id, x]));
  const [bm, lm, rm] = [map(b), map(l), map(r)];
  const same = (x?: Reminder, y?: Reminder) => JSON.stringify(x) === JSON.stringify(y);
  const out: Reminder[] = [];
  for (const id of new Set([...lm.keys(), ...rm.keys(), ...bm.keys()])) {
    const [bx, lx, rx] = [bm.get(id), lm.get(id), rm.get(id)];
    if (lx && rx) out.push(same(lx, bx) ? rx : same(rx, bx) ? lx : (rx.updated > lx.updated ? rx : lx));
    else if (lx && !rx) {
      if (!bx || !same(lx, bx)) out.push(lx); // yeni ya da uzakta silinmişken yerelde değişmiş
    } else if (rx && !lx) {
      if (!bx || !same(rx, bx)) out.push(rx);
    }
  }
  const deleted = new Map<string, { apple: string; at: number }>();
  for (const d of [...(l.deletedApple ?? []), ...(r.deletedApple ?? [])]) if (d?.apple) deleted.set(d.apple, d);
  return { v: 1, reminders: out.sort((x, y) => x.created - y.created), deletedApple: [...deleted.values()] };
}
