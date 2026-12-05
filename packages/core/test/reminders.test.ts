// Mnemon hatırlatıcıları: ekleme ve doğrulama, tekrar (tamamlanınca sonraki zamana geçer), alan temizleme, silinen
// Apple kayıtlarının izi, bu cihaza özgü bildirim kaydı, Drive eşitlemesinde kayıt kayıt birleştirme; Apple
// Anımsatıcılar eşitleme planı ve sahte bir Anımsatıcılar ile tam tur; Eidolon'un hatırlatıcı önerisi (önizleme →
// uygula); YouTube satırı biçimi.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { mergeReminderFiles, nextOccurrence, REMINDER_ALERTS_FILE, REMINDERS_FILE, ReminderStore, alertTime } from "../src/reminders.ts";
import { planAppleSync, type AppleReminder } from "../src/reminders-apple.ts";
import { syncable } from "../src/drive-sync.ts";
import { AiActivity, NodeStore, runGeminiAgent } from "../src/index.ts";
import { formatTimestamp, formatVideoLine, parseVideoLine, timestampUrl, youtubeId, youtubeStart } from "../src/video-embed.ts";
import { syncApple, type JxaRequest, type JxaResult } from "../../desktop/src/apple-reminders.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-rem-"));
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

test("ekleme, doğrulama ve alan temizleme; tekrar tamamlanınca sonraki zamana geçer", async () => {
  const s = new ReminderStore(dir);
  await assert.rejects(s.add({ title: "  " }), (e: { reason?: string }) => e.reason === "reminder_empty");
  await assert.rejects(s.add({ title: "x", due: "yarın" }), (e: { reason?: string }) => e.reason === "reminder_bad_date");
  const r = await s.add({ title: "  Raporu   gönder ", due: at(2026, 12, 7, 9), notes: "ekleriyle", repeat: "weekly", nodeId: "abc" });
  assert.equal(r.title, "Raporu gönder");
  assert.equal(r.repeat, "weekly");
  // Tekrarlayan: tamamlanınca bir hafta sonrasına geçer ve açık kalır.
  const next = await s.update(r.id, { done: true });
  assert.equal(next.done, false);
  assert.ok(next.due! > Date.now() && new Date(next.due!).getDay() === new Date(at(2026, 12, 7, 9)).getDay());
  // Not, tekrar ve bağlı not boşaltılınca gerçekten düşer.
  const cleared = await s.update(r.id, { notes: null, repeat: null, nodeId: null });
  assert.equal(cleared.notes, undefined);
  assert.equal(cleared.repeat, undefined);
  assert.equal(cleared.nodeId, undefined);
  const plain = await s.add({ title: "Tek sefer", due: at(2026, 12, 8) , allDay: true });
  const done = await s.update(plain.id, { done: true });
  assert.equal(done.done, true);
  assert.ok(done.doneAt);
  assert.equal(syncable(REMINDERS_FILE), true);
  assert.equal(syncable(REMINDER_ALERTS_FILE), false);
});

test("aylık tekrar ay sonunu korur; tüm gün hatırlatıcı 09:00'da bildirilir", () => {
  const jan31 = at(2026, 1, 31, 10);
  const feb = nextOccurrence(jan31, "monthly", jan31);
  assert.equal(new Date(feb).getDate(), 28);
  assert.equal(new Date(nextOccurrence(jan31, "monthly", feb)).getDate(), 31);
  assert.equal(new Date(alertTime({ due: at(2026, 3, 2), allDay: true })!).getHours(), 9);
});

test("bildirim: zamanı gelen bir kez bildirilir, tekrar zamanı değişince yeniden", async () => {
  const s = new ReminderStore(dir);
  const now = Date.now();
  const a = await s.add({ title: "Geçti", due: now - 60_000 });
  await s.add({ title: "Gelecek", due: now + 3_600_000 });
  await s.add({ title: "Tarihsiz" });
  const due = await s.due(now);
  assert.deepEqual(due.map((r) => r.title), ["Geçti"]);
  await s.markAlerted(due);
  assert.deepEqual(await s.due(now), []);
  const wait = await s.nextAlertIn(now);
  assert.ok(wait! > 3_500_000 && wait! <= 3_600_000);
  // Ertelenince yeni zamanında yeniden bildirilir.
  await s.update(a.id, { due: now - 1000 });
  assert.equal((await s.due(now)).length, 1);
  // Apple'ın kendisi hatırlatıyorsa atlanır.
  assert.equal((await s.due(now, () => true)).length, 0);
});

test("silinen Apple kaydının izi tutulur; eşitlemede iki taraf kayıt kayıt birleşir", async () => {
  const s = new ReminderStore(dir);
  const r = await s.add({ title: "Apple'lı" }, { apple: "x-apple-1" });
  await s.remove(r.id);
  const file = JSON.parse(await readFile(path.join(dir, REMINDERS_FILE), "utf8"));
  assert.deepEqual(file.deletedApple.map((d: { apple: string }) => d.apple), ["x-apple-1"]);

  const base = { reminders: [
    { id: "a", title: "A", due: null, done: false, created: 1, updated: 1 },
    { id: "b", title: "B", due: null, done: false, created: 2, updated: 2 },
    { id: "c", title: "C", due: null, done: false, created: 3, updated: 3 },
  ] };
  const local = { reminders: [{ ...base.reminders[0], title: "A yerel", updated: 10 }, base.reminders[1], { id: "d", title: "D", due: null, done: false, created: 4, updated: 4 }] };
  const remote = { reminders: [{ ...base.reminders[0], title: "A uzak", updated: 20 }, { ...base.reminders[2], done: true, updated: 15 }], deletedApple: [{ apple: "q", at: 5 }] };
  const merged = mergeReminderFiles(base, local, remote)!;
  const byId = new Map(merged.reminders.map((x) => [x.id, x]));
  assert.equal(byId.get("a")!.title, "A uzak"); // ikisi de değişti: yeni olan
  assert.ok(!byId.has("b")); // uzakta silindi, yerelde değişmedi
  assert.equal(byId.get("c")!.done, true); // yerelde silinmedi, uzakta değişti: kalır (değişen kazanır)
  assert.ok(byId.has("d")); // yerelde yeni
  assert.deepEqual(merged.deletedApple?.map((d) => d.apple), ["q"]);
  assert.equal(mergeReminderFiles(base, "bozuk", remote), null);
});

test("Apple planı: oluştur, çek, gönder, sil, Apple'da silinen", () => {
  const r = (id: string, extra: object = {}) => ({ id, title: id, due: null, done: false, created: 1, updated: 1, ...extra });
  const a = (id: string, extra: Partial<AppleReminder> = {}): AppleReminder => ({ id, name: id, body: "", due: null, allDay: false, completed: false, modified: 1, ...extra });
  const plan = planAppleSync({
    local: [
      r("yeni"),
      r("cekilecek", { apple: "A1" }),
      r("gonderilecek", { apple: "A2", title: "yerel başlık", updated: 50 }),
      r("silinmis-applede", { apple: "A3" }),
      r("degismis-silinmis", { apple: "A4", updated: 50 }),
      r("ayni", { apple: "A5", title: "A5" }),
    ],
    deletedApple: [{ apple: "A9" }],
    apple: [a("A1", { name: "Apple'dan yeni ad", modified: 40 }), a("A2", { name: "eski" }), a("A5"), a("A8", { name: "Apple'da eklenen" }), a("A9")],
    missing: new Set(["A3", "A4"]),
    lastSync: 30,
    alertAt: () => null,
  });
  assert.deepEqual(plan.create.map((c) => c.id).sort(), ["degismis-silinmis", "yeni"]);
  assert.deepEqual(plan.pull.map((p) => [p.id, p.patch.title]), [["cekilecek", "Apple'dan yeni ad"]]);
  assert.deepEqual(plan.update.map((u) => [u.apple, u.fields.name]), [["A2", "yerel başlık"]]);
  assert.deepEqual(plan.drop, ["silinmis-applede"]);
  assert.deepEqual(plan.unlink, ["degismis-silinmis"]);
  assert.deepEqual(plan.add.map((x) => x.name), ["Apple'da eklenen"]);
  assert.deepEqual(plan.remove, ["A9"]);
});

test("Apple eşitleme turu (sahte Anımsatıcılar): iki yönlü, tekrar Nularche'de yönetilir", async () => {
  const s = new ReminderStore(dir);
  // Sahte Anımsatıcılar: bellekte bir liste.
  const apple = new Map<string, AppleReminder>();
  let seq = 0;
  const run = async (req: JxaRequest): Promise<JxaResult> => {
    const out: JxaResult = { created: {}, items: [], missing: [] };
    for (const id of req.remove ?? []) apple.delete(id);
    for (const u of req.update ?? []) {
      const x = apple.get(u.apple);
      if (x) apple.set(u.apple, { ...x, name: u.fields.name, body: u.fields.body, due: u.fields.due, allDay: u.fields.allDay, completed: u.fields.completed, modified: Date.now() });
    }
    for (const c of req.create ?? []) {
      const id = `apple-${++seq}`;
      apple.set(id, { id, name: c.fields.name, body: c.fields.body, due: c.fields.due, allDay: c.fields.allDay, completed: c.fields.completed, modified: Date.now() });
      out.created[c.id] = id;
    }
    if (req.read) {
      for (const x of apple.values()) if (!x.completed) out.items.push(x);
      for (const id of req.track ?? []) {
        const x = apple.get(id);
        if (!x) out.missing.push(id);
        else if (x.completed) out.items.push(x);
      }
    }
    return out;
  };
  const weekly = await s.add({ title: "Haftalık plan", due: Date.now() + 86_400_000, repeat: "weekly" });
  const once = await s.add({ title: "Bir kez" });
  let res = await syncApple(s, 0, run);
  assert.equal(res.created, 2);
  const linked = await s.list();
  assert.ok(linked.every((r) => r.apple), "Apple kimlikleri yazıldı");
  // Apple'da: tekrarlayanı tamamla, birini sil, yeni ekle.
  const w = linked.find((r) => r.id === weekly.id)!;
  const before = w.due!;
  apple.set(w.apple!, { ...apple.get(w.apple!)!, completed: true, modified: Date.now() + 5 });
  apple.delete(linked.find((r) => r.id === once.id)!.apple!);
  apple.set("from-iphone", { id: "from-iphone", name: "iPhone'dan", body: "", due: null, allDay: false, completed: false, modified: Date.now() + 5 });
  await new Promise((r) => setTimeout(r, 10));
  res = await syncApple(s, res.at, run);
  const after = await s.list();
  const w2 = after.find((r) => r.id === weekly.id)!;
  assert.equal(w2.done, false, "tekrarlayan açık kaldı");
  assert.ok(w2.due! > before, "sonraki zamanına geçti");
  assert.ok(!after.some((r) => r.id === once.id), "Apple'da silinen Nularche'den de silindi");
  assert.ok(after.some((r) => r.title === "iPhone'dan" && r.apple === "from-iphone"), "Apple'da eklenen geldi");
  // Sonraki tur: tekrarlayanın yeni zamanı Apple'a açık olarak yazılır.
  await new Promise((r) => setTimeout(r, 10));
  await syncApple(s, res.at, run);
  const ax = apple.get(w2.apple!)!;
  assert.equal(ax.completed, false);
  assert.equal(ax.due, w2.due);
  // Nularche'de silinen Apple'dan da silinir.
  await s.remove(w2.id);
  await syncApple(s, Date.now(), run);
  assert.ok(!apple.has(w2.apple!));
  const file = JSON.parse(await readFile(path.join(dir, REMINDERS_FILE), "utf8"));
  assert.deepEqual(file.deletedApple, []);
});

test("Eidolon: hatırlatıcı önizleme önerisi olur; uygulanınca eklenir", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const ai = new AiActivity(dir);
  const req = await ai.createRequest({ provider: "gemini", label: "h", instruction: "Yarın 9'da raporu hatırlat", preview: true });
  const sent: any[] = [];
  const replies = [
    { candidates: [{ content: { role: "model", parts: [{ functionCall: { name: "create_reminder", args: { title: "Raporu gönder", when: "2026-12-06T09:00" } } }] } }] },
    { candidates: [{ content: { role: "model", parts: [{ text: "Yarın 09:00 için bir hatırlatıcı önerdim." }] } }] },
  ];
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(replies.shift()), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl });
  assert.match(sent[0].systemInstruction.parts[0].text, /Şu an \(kullanıcının yerel saati\): \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  assert.equal((await new ReminderStore(dir).list()).length, 0, "onaysız eklenmez");
  const done = await ai.getRequest(req.id);
  const p = done.proposals!.find((x) => x.kind === "reminder")!;
  assert.equal(p.reminder!.due, at(2026, 12, 6, 9));
  await ai.applyProposal(store, req.id, p.id);
  const list = await new ReminderStore(dir).list();
  assert.deepEqual(list.map((r) => [r.title, r.due]), [["Raporu gönder", at(2026, 12, 6, 9)]]);
});

test("YouTube satırı: ayarlar, eski biçim, kimlik ve zaman damgası", () => {
  assert.deepEqual(parseVideoLine("@[youtube](https://youtu.be/dQw4w9WgXcQ)"), { url: "https://youtu.be/dQw4w9WgXcQ", width: 100, align: "center", note: false });
  const v = parseVideoLine("@[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ){width=50 align=left mode=note bogus=1}")!;
  assert.deepEqual([v.width, v.align, v.note], [50, "left", true]);
  assert.equal(formatVideoLine(v), "@[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ){width=50 align=left mode=note}");
  assert.equal(formatVideoLine({ ...v, width: 100, note: false }), "@[youtube](https://www.youtube.com/watch?v=dQw4w9WgXcQ)");
  assert.equal(parseVideoLine("@[youtube](https://youtu.be/x){width=33}")!.width, 100);
  for (const u of ["https://youtu.be/dQw4w9WgXcQ?t=5", "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"]) assert.equal(youtubeId(u), "dQw4w9WgXcQ", u);
  assert.equal(youtubeId("https://evil.example/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(youtubeId("javascript:alert(1)"), null);
  assert.equal(youtubeStart("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s"), 754);
  assert.equal(youtubeStart("https://youtu.be/dQw4w9WgXcQ?t=12m34s"), 754);
  assert.equal(formatTimestamp(754), "12:34");
  assert.equal(formatTimestamp(3754), "1:02:34");
  assert.equal(timestampUrl("dQw4w9WgXcQ", 754.9), "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=754s");
});
