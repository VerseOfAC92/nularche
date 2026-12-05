// Apple Anımsatıcılar eşitlemesi (yalnızca macOS): "Nularche" listesi osascript (JXA) ile okunur ve yazılır; plan
// çekirdekte (core/src/reminders-apple.ts). Electron'a bağlı değildir (testler sahte bir Anımsatıcılar ile çalıştırır).

import { execFile } from "node:child_process";
import { alertTime, type ReminderStore } from "../../core/src/reminders.ts";
import { planAppleSync, type AppleFields, type AppleReminder } from "../../core/src/reminders-apple.ts";

export const APPLE_LIST = "Nularche";
const OSA_TIMEOUT_MS = 60_000;

/** Anımsatıcılar'ı okuyan ve yazan JXA betiği. Girdi ve çıktı JSON; tarih alanları ms. */
const JXA = String.raw`
function run(argv) {
  var req = JSON.parse(argv[0]);
  var app = Application('Reminders');
  var found = app.lists.whose({ name: req.list });
  var list;
  if (found.length === 0) { app.lists.push(app.List({ name: req.list })); list = app.lists.whose({ name: req.list })[0]; } else list = found[0];
  function find(id) { try { var r = app.reminders.byId(id); r.id(); return r; } catch (e) { return null; } }
  function apply(r, f) {
    r.name = f.name;
    r.body = f.body;
    if (f.due === null) { try { r.dueDate = null; } catch (e) {} try { r.alldayDueDate = null; } catch (e) {} }
    else if (f.allDay) { try { r.dueDate = null; } catch (e) {} r.alldayDueDate = new Date(f.due); }
    else { try { r.alldayDueDate = null; } catch (e) {} r.dueDate = new Date(f.due); }
    try { r.remindMeDate = f.remindAt === null ? null : new Date(f.remindAt); } catch (e) {}
    r.completed = f.completed;
  }
  var out = { created: {}, items: [], missing: [] };
  (req.remove || []).forEach(function (id) { var r = find(id); if (r) app.delete(r); });
  (req.update || []).forEach(function (u) { var r = find(u.apple); if (r) apply(r, u.fields); });
  (req.create || []).forEach(function (c) { var r = app.Reminder({ name: c.fields.name }); list.reminders.push(r); apply(r, c.fields); out.created[c.id] = r.id(); });
  if (req.read) {
    var open = list.reminders.whose({ completed: false });
    var ids = open.id(), names = open.name(), bodies = open.body(), dues = open.dueDate(), alls = open.alldayDueDate(), mods = open.modificationDate();
    var seen = {};
    for (var i = 0; i < ids.length; i++) {
      seen[ids[i]] = 1;
      out.items.push({ id: ids[i], name: names[i] || '', body: bodies[i] || '', due: alls[i] ? alls[i].getTime() : (dues[i] ? dues[i].getTime() : null), allDay: !!alls[i], completed: false, modified: mods[i] ? mods[i].getTime() : 0 });
    }
    (req.track || []).forEach(function (id) {
      if (seen[id]) return;
      var r = find(id);
      if (!r) { out.missing.push(id); return; }
      var a = r.alldayDueDate(), d = r.dueDate(), m = r.modificationDate();
      out.items.push({ id: id, name: r.name() || '', body: r.body() || '', due: a ? a.getTime() : (d ? d.getTime() : null), allDay: !!a, completed: r.completed(), modified: m ? m.getTime() : 0 });
    });
  }
  return JSON.stringify(out);
}`;

export interface JxaRequest {
  list: string;
  read?: boolean;
  track?: string[];
  create?: { id: string; fields: AppleFields }[];
  update?: { apple: string; fields: AppleFields }[];
  remove?: string[];
}
export interface JxaResult {
  created: Record<string, string>;
  items: AppleReminder[];
  missing: string[];
}

export class AppleDenied extends Error {}

/** Betiği osascript ile çalıştırır (yalnızca macOS). */
export function osa(req: JxaRequest): Promise<JxaResult> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", JXA, JSON.stringify(req)], { timeout: OSA_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const text = `${stderr || ""} ${err.message}`;
        // -1743: kullanıcı ya da sistem Apple olaylarına izin vermedi.
        return reject(/-1743|not authori[sz]ed|Not allowed/i.test(text) ? new AppleDenied(text.trim()) : new Error(text.trim().slice(0, 300)));
      }
      try {
        resolve(JSON.parse(stdout.trim()) as JxaResult);
      } catch {
        reject(new Error("invalid_reply"));
      }
    });
  });
}

/** Bir eşitleme turu: Apple'ı okur, planlar, iki tarafa yazar. */
export async function syncApple(store: ReminderStore, lastSync: number, run: (req: JxaRequest) => Promise<JxaResult> = osa): Promise<{ at: number; created: number; pulled: number; added: number; removed: number }> {
  const at = Date.now();
  const local = await store.list();
  const fileState = await store.transact((f) => ({ deletedApple: [...f.deletedApple] }));
  const track = [...new Set([...local.map((r) => r.apple).filter((x): x is string => !!x), ...fileState.deletedApple.map((x) => x.apple)])];
  const read = await run({ list: APPLE_LIST, read: true, track });
  const plan = planAppleSync({ local, deletedApple: fileState.deletedApple, apple: read.items, missing: new Set(read.missing), lastSync, alertAt: alertTime });

  // Önce Nularche tarafı (Apple'dan gelenler).
  for (const p of plan.pull) await store.update(p.id, p.patch).catch(() => undefined);
  for (const a of plan.add) await store.add({ title: a.name || "—", notes: a.body || undefined, due: a.due, allDay: a.allDay }, { apple: a.id }).catch(() => undefined);
  if (plan.drop.length || plan.unlink.length)
    await store.transact((f) => {
      f.reminders = f.reminders.filter((r) => !plan.drop.includes(r.id));
      for (const r of f.reminders) if (plan.unlink.includes(r.id)) delete r.apple;
    });

  // Sonra Apple tarafı; yeni oluşturulanların Apple kimliği Nularche'ye yazılır.
  if (plan.create.length || plan.update.length || plan.remove.length) {
    const res = await run({ list: APPLE_LIST, create: plan.create, update: plan.update, remove: plan.remove });
    await store.transact((f) => {
      for (const r of f.reminders) if (res.created[r.id]) r.apple = res.created[r.id];
      // Silinen ya da zaten bulunmayanlar listeden düşer; eşitleme sırasında yeni silinenler kalır.
      f.deletedApple = f.deletedApple.filter((x) => !plan.remove.includes(x.apple) && !read.missing.includes(x.apple));
    });
  } else if (fileState.deletedApple.length) {
    await store.transact((f) => {
      f.deletedApple = f.deletedApple.filter((x) => !read.missing.includes(x.apple));
    });
  }
  return { at, created: plan.create.length, pulled: plan.pull.length, added: plan.add.length, removed: plan.remove.length + plan.drop.length };
}

