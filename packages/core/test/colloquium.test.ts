// Colloquium (toplantı notları): dökümün biçimi (zaman kaydırma, bölüm yerleştirme, kayıt dışı işaretleri),
// toparlanmış notun yerleştirilmesi ve yenilenmesi, modelin JSON cevabı, toplantı notu oluşturma (yer, döküm,
// kişi sayfaları, yinelenen toplantı klasörü, aynı etkinliğin tekrar açılması), saklama süresiyle çöpe taşıma ve geri
// getirme; sahte Gemini ile bölüm dökümü, notu toparlama (önizleme + hatırlatıcı + e-posta) ve uzun dosya yükleme.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  clock,
  composeEnhancedBody,
  insertSegmentText,
  markerLine,
  MEETING_LABELS,
  meetingPeople,
  normalizeSegmentText,
  parseClock,
  parseEnhanceResult,
  parseMeetingFields,
  parseTerms,
  pendingSegments,
  personTitle,
  retentionDue,
  segmentBlock,
  seriesKey,
  stripEnhanced,
  transcriptAudio,
  transcriptText,
  userNotes,
} from "../src/colloquium.ts";
import { addMarker, addSegment, createMeeting, sweepRetention, transcriptAudioPaths } from "../src/colloquium-store.ts";
import { relativeLink, resolveLink } from "../src/links.ts";
import { AiActivity, NodeStore } from "../src/index.ts";
import { uploadGeminiFile } from "../src/ai-agent.ts";
import { createAutoService } from "../../server/src/auto-service.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-col-"));
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const labels = MEETING_LABELS.tr;

test("saat biçimi ve bölüm dökümünün zaman kaydırması", () => {
  assert.equal(clock(65), "1:05");
  assert.equal(clock(3725), "1:02:05");
  assert.equal(parseClock("1:02:05"), 3725);
  assert.equal(parseClock("12:04"), 724);
  assert.equal(parseClock("abc"), null);
  const out = normalizeSegmentText("[0:05] Ayşe: Merhaba\n- [1:10] Speaker 2: Bütçe 40 bin\nzaman damgasız satır\n[2:00] Sadece metin", 300);
  assert.deepEqual(out.split("\n\n"), ["**[5:05] Ayşe:** Merhaba", "**[6:10] Speaker 2:** Bütçe 40 bin", "zaman damgasız satır", "**[7:00]** Sadece metin"]);
});

test("döküm: bölüm yerleştirme, yeniden döküm, kayıt dışı işaretleri ve düz metin", () => {
  let body = `${segmentBlock(0, 300, "Attachments/a%201.webm")}\n${segmentBlock(300, 600, "Attachments/b.webm")}`;
  assert.deepEqual(transcriptAudio(body), ["Attachments/a%201.webm", "Attachments/b.webm"]);
  assert.deepEqual(pendingSegments(body), ["Attachments/a%201.webm", "Attachments/b.webm"]);
  body = insertSegmentText(body, "Attachments/a%201.webm", "**[0:05] Ayşe:** ilk");
  body = `${body}\n${markerLine("Kayıt dışı", 290)}\n`;
  assert.deepEqual(pendingSegments(body), ["Attachments/b.webm"]);
  // Aynı bölüm yeniden dökülünce eski konuşmanın yerini alır; kayıt dışı işareti olmayan bölümde yoktur.
  body = insertSegmentText(body, "Attachments/a%201.webm", "**[0:06] Ayşe:** düzeltilmiş");
  assert.ok(!body.includes("ilk") && body.includes("düzeltilmiş"));
  body = insertSegmentText(body, "Attachments/b.webm", "**[5:01] Mehmet:** ikinci");
  assert.deepEqual(pendingSegments(body), []);
  const text = transcriptText(body);
  assert.ok(text.includes("[0:06] Ayşe: düzeltilmiş"));
  assert.ok(text.includes("[5:01] Mehmet: ikinci"));
  assert.ok(!text.includes("@[audio]") && !text.includes("###"));
});

test("toparlanmış not: başa kutu olarak girer, yenisi eskisinin yerini alır, kullanıcının notları korunur", () => {
  const mine = "**Katılımcılar:** [[Ayşe]], [[Mehmet]]\n\n## Notlarım\n\n- bütçe konuşulacak\n";
  const result = parseEnhanceResult(
    JSON.stringify({ summary: "### Özet\n\n- Bütçe onaylandı (12:04)", actions: [{ text: "Teklifi gönder", owner: "Ayşe", due: "2026-12-20" }, { text: "" }, { text: "Sunumu hazırla", due: "yarın" }], email: { subject: "Teşekkürler", body: "Merhaba…" } }),
  )!;
  assert.deepEqual(result.actions, [{ text: "Teklifi gönder", owner: "Ayşe", due: "2026-12-20" }, { text: "Sunumu hazırla" }]);
  assert.equal(result.email?.subject, "Teşekkürler");
  const once = composeEnhancedBody(mine, result, { title: labels.enhanced, actions: labels.actions });
  assert.ok(once.startsWith("> [!eidolon] Toplantı notu · Eidolon\n> ### Özet"));
  assert.ok(once.includes("> - [ ] Teklifi gönder — Ayşe (2026-12-20)"));
  assert.equal(stripEnhanced(once).trim(), mine.trim());
  assert.equal(userNotes(once), "## Notlarım\n\n- bütçe konuşulacak");
  const twice = composeEnhancedBody(once, { summary: "### Özet\n\n- yeni", actions: [] }, { title: labels.enhanced, actions: labels.actions });
  assert.equal((twice.match(/\[!eidolon\]/g) ?? []).length, 1);
  assert.ok(twice.includes("> - yeni") && !twice.includes("Teklifi gönder"));
  assert.equal(parseEnhanceResult("not json"), null);
  assert.equal(parseEnhanceResult('```json\n{"summary":"","actions":[]}\n```'), null);
  assert.ok(parseEnhanceResult('```json\n{"summary":"x","actions":[]}\n```'));
});

test("alanlar, kişiler, dizi anahtarı, sözlük ve saklama süresi kuralları", () => {
  assert.equal(parseMeetingFields({ end: 5 }), undefined);
  assert.deepEqual(parseMeetingFields({ start: 10, end: 5, attendees: [{ email: "A@B.com" }, {}], series: " s " }), { start: 10, series: "s", attendees: [{ email: "a@b.com" }] });
  assert.deepEqual(parseMeetingFields({ folder: true, series: "k" }), { start: 0, series: "k", folder: true });
  assert.equal(personTitle({ email: "ayse.yilmaz@firma.com" }), "Ayse Yilmaz");
  assert.equal(personTitle({ name: "Mehmet [Satış]" }), "Mehmet Satış");
  assert.deepEqual(
    meetingPeople([{ name: "Ben", email: "me@x.com", self: true }, { email: "a@x.com" }, { email: "A@x.com", name: "Ayşe" }, { name: "Can" }, { email: "own@x.com" }], ["OWN@x.com"]),
    [{ email: "a@x.com" }, { name: "Can" }],
  );
  assert.equal(seriesKey({ title: "Haftalık", recurring: false }), undefined);
  assert.equal(seriesKey({ title: "  Haftalık  Senk ", recurring: true }), "t:haftalık senk");
  assert.equal(seriesKey({ title: "x", series: "abc" }), "s:abc");
  assert.deepEqual(parseTerms(["KPI", { term: "kpi" }, { term: "Nularche", note: "uygulama" }, 5]), [{ term: "KPI" }, { term: "Nularche", note: "uygulama" }]);
  const day = 86_400_000;
  assert.equal(retentionDue({ start: 0, end: 1000 }, 0, 100 * day), false);
  assert.equal(retentionDue({ start: 0, end: 1000 }, 30, 29 * day), false);
  assert.equal(retentionDue({ start: 0, end: 1000 }, 30, 31 * day), true);
  assert.equal(retentionDue({ start: 0, audioTrashed: 5 }, 30, 31 * day), false);
});

test("toplantı notu: yer, döküm, kişi sayfaları, yinelenen toplantı klasörü ve aynı etkinlik", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const attendees = [{ name: "Ben", email: "me@x.com", self: true }, { name: "Ayşe Yılmaz", email: "ayse@x.com" }, { email: "mehmet@x.com" }];
  const base = { start: Date.UTC(2026, 11, 14, 9), end: Date.UTC(2026, 11, 14, 10), attendees, series: "s:abc", seriesTitle: "Haftalık senk", seriesFolders: true, people: { enabled: true }, labels };
  const a = await createMeeting(store, { ...base, title: "Haftalık senk · 14 Ara", event: "ev1" });
  assert.equal(a.existing, false);
  const all = await store.list();
  const arche = all.find((n) => n.id === a.parentNodeId)!;
  assert.equal(arche.title, "Toplantılar");
  const folder = all.find((n) => n.meeting?.folder)!;
  assert.equal(folder.title, "Haftalık senk");
  assert.equal(a.note.parentNodeId, folder.id);
  assert.equal(a.note.meeting?.event, "ev1");
  assert.deepEqual(a.note.meeting?.attendees, [{ name: "Ayşe Yılmaz", email: "ayse@x.com" }, { email: "mehmet@x.com" }]);
  assert.ok(a.note.body.includes("[[Ayşe Yılmaz]], [[Mehmet]]"));
  const transcript = await store.read(a.note.meeting!.transcript!);
  assert.equal(transcript.title, "Döküm");
  assert.equal(transcript.parentNodeId, a.note.id);
  const people = all.filter((n) => n.person);
  assert.deepEqual(people.map((p) => p.title).sort(), ["Ayşe Yılmaz", "Mehmet"]);
  assert.equal((await store.read(people.find((p) => p.title === "Mehmet")!.id)).properties["E-posta"], "mehmet@x.com");
  // Aynı etkinlik yeniden açılınca aynı not döner; dizinin sonraki toplantısı aynı klasöre girer, kişi sayfası yinelenmez.
  const again = await createMeeting(store, { ...base, title: "başka başlık", event: "ev1" });
  assert.equal(again.existing, true);
  assert.equal(again.note.id, a.note.id);
  const b = await createMeeting(store, { ...base, title: "Haftalık senk · 21 Ara", event: "ev2", start: base.start + 7 * 86_400_000, end: undefined });
  assert.equal(b.note.parentNodeId, folder.id);
  assert.equal((await store.list()).filter((n) => n.person).length, 2);
  assert.equal((await store.list()).filter((n) => n.meeting?.folder).length, 1);
  // Kilitli bir yer verilirse varsayılana düşülür.
  const locked = await store.create({ title: "Kilitli", parentNodeId: null, fields: { locked: true } });
  const c = await createMeeting(store, { title: "Elle", start: Date.now(), parentNodeId: locked.id, labels });
  assert.equal((await store.read(c.note.id)).archeId, arche.id);
});

test("döküme bölüm ve işaret ekleme; saklama süresi dolunca döküm sesleriyle çöpe gider ve geri gelir", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const { note } = await createMeeting(store, { title: "Eski toplantı", start: Date.now() - 40 * 86_400_000, end: Date.now() - 40 * 86_400_000 + 3_600_000, labels });
  await mkdir(path.join(dir, "Attachments"), { recursive: true });
  await writeFile(path.join(dir, "Attachments", "kayıt 1.webm"), "ses1");
  await writeFile(path.join(dir, "Attachments", "kayıt 2.webm"), "ses2");
  await addSegment(store, note.id, { audio: "Attachments/kayıt 1.webm", startSec: 0, endSec: 300 }, labels.transcript);
  await addSegment(store, note.id, { audio: "Attachments/kayıt 1.webm", startSec: 0, endSec: 300 }, labels.transcript);
  await addMarker(store, note.id, labels.offRecord, 300, labels.transcript);
  await addSegment(store, note.id, { audio: "Attachments/kayıt 2.webm", startSec: 300, endSec: 600 }, labels.transcript);
  const tr = await store.read((await store.read(note.id)).meeting!.transcript!);
  assert.deepEqual(transcriptAudioPaths(tr), ["Attachments/kayıt 1.webm", "Attachments/kayıt 2.webm"]);
  // Ses bağlantısı dökümün kendi konumuna göre göreli yazılır; editör ve dışa aktarma dosyayı böyle bulur.
  const [link] = transcriptAudio(tr.body);
  assert.ok(link.startsWith("../"), link);
  assert.equal(link, relativeLink(tr.path, "Attachments/kayıt 1.webm"));
  assert.equal((await stat(path.join(dir, resolveLink(tr.path, link)!))).isFile(), true);
  assert.ok(tr.body.includes("*— Kayıt dışı · 5:00 —*"));
  assert.deepEqual(await sweepRetention(store, 0), { trashed: 0 });
  assert.deepEqual(await sweepRetention(store, 30), { trashed: 1 });
  const after = await store.read(note.id);
  assert.ok(after.meeting?.audioTrashed && !after.meeting.transcript);
  await assert.rejects(stat(path.join(dir, "Attachments", "kayıt 1.webm")));
  const [entry] = await store.listTrash();
  assert.equal(entry.title, "Döküm");
  assert.deepEqual(entry.attachments, ["Attachments/kayıt 1.webm", "Attachments/kayıt 2.webm"]);
  // İkinci tarama aynı toplantıya dokunmaz.
  assert.deepEqual(await sweepRetention(store, 30), { trashed: 0 });
  await store.restoreTrash(entry.entry);
  assert.equal(await readFile(path.join(dir, "Attachments", "kayıt 2.webm"), "utf8"), "ses2");
});

/** Sahte Gemini: model listesi, generateContent (her çağrının gövdesi kaydedilir) ve dosya yükleme. */
async function fakeGemini(reply: (body: any) => string) {
  const calls: any[] = [];
  const read = (req: IncomingMessage) => new Promise<Buffer>((r) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => r(Buffer.concat(c))); });
  const server = createServer(async (req, res) => {
    const body = await read(req);
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/upload/files")) {
      if (req.headers["x-goog-upload-command"] === "start") {
        calls.push({ upload: "start", length: req.headers["x-goog-upload-header-content-length"], key: req.headers["x-goog-api-key"] });
        res.setHeader("x-goog-upload-url", `http://127.0.0.1:${(server.address() as { port: number }).port}/upload/files/session1`);
        return res.end("{}");
      }
      calls.push({ upload: "finalize", bytes: body.length });
      return res.end(JSON.stringify({ file: { uri: "https://gemini/files/f1", name: "files/f1", state: "ACTIVE", mimeType: "audio/mpeg" } }));
    }
    if (req.url === "/models") return res.end(JSON.stringify({ models: [{ name: "models/gemini-test-flash", supportedGenerationMethods: ["generateContent"] }] }));
    const json = JSON.parse(body.toString() || "{}");
    calls.push(json);
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: reply(json) }] }, finishReason: "STOP" }] }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { api, calls, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function service(api: string) {
  let settings: Record<string, unknown> = { autoMode: true, geminiModels: ["gemini-test-flash"], geminiModelsAt: Date.now() };
  return createAutoService({
    originRoot: () => dir,
    settings: () => settings,
    save: async (p) => void (settings = { ...settings, ...p }),
    text: (k) => k,
    lang: () => "tr",
    api,
    key: { available: () => true, read: async () => "anahtar", write: async () => undefined, remove: async () => undefined },
  });
}

test("sahte Gemini: bölüm dökümü sözlük ve katılımcılarla istenir, notu toparlama önizleme + hatırlatıcı + e-posta olur", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  await mkdir(path.join(dir, ".nularche"), { recursive: true });
  await writeFile(path.join(dir, ".nularche", "ui.json"), JSON.stringify({ onomasticon: [{ term: "Nularche" }] }));
  const { note } = await createMeeting(store, { title: "Satış görüşmesi", start: Date.UTC(2026, 11, 14, 9), attendees: [{ name: "Ayşe", email: "ayse@x.com" }], labels });
  await store.update(note.id, { body: `${(await store.read(note.id)).body}bütçe?\n` });
  await mkdir(path.join(dir, "Attachments"), { recursive: true });
  await writeFile(path.join(dir, "Attachments", "p1.webm"), "ses");
  await writeFile(path.join(dir, "Attachments", "p2.webm"), "ses");
  await addSegment(store, note.id, { audio: "Attachments/p1.webm", startSec: 0, endSec: 300 }, labels.transcript);
  await addSegment(store, note.id, { audio: "Attachments/p2.webm", startSec: 300, endSec: 600 }, labels.transcript);
  const gem = await fakeGemini((json) => {
    const prompt = json.contents[0].parts.at(-1).text as string;
    if (prompt.includes("meeting recording")) return prompt.includes("previous part ended with") ? "(silence)" : "[0:12] Ayşe: Bütçe 40 bin, Nularche ile.";
    return JSON.stringify({ summary: "### Özet\n\n- Bütçe 40 bin (0:12)", actions: [{ text: "Teklifi gönder", owner: "Ayşe", due: "2026-12-20" }], email: { subject: "Görüşme özeti", body: "Merhaba Ayşe…" } });
  });
  try {
    const svc = service(gem.api);
    assert.deepEqual(await svc.meetingSegment(note.id, "Attachments/p1.webm", 0), { ok: true, text: "**[0:12] Ayşe:** Bütçe 40 bin, Nularche ile." });
    const first = gem.calls.at(-1);
    assert.equal(first.contents[0].parts[0].inline_data.mime_type, "audio/webm");
    assert.match(first.contents[0].parts[1].text, /People invited to the meeting: Ayşe\./);
    assert.match(first.contents[0].parts[1].text, /- Nularche/);
    const second = await svc.meetingSegment(note.id, "Attachments/p2.webm", 300);
    assert.equal(second.text, labels.silence);
    assert.match(gem.calls.at(-1).contents[0].parts[1].text, /Bütçe 40 bin/);
    const tr = await store.read((await store.read(note.id)).meeting!.transcript!);
    assert.deepEqual(pendingSegments(tr.body), []);

    const res = await svc.meetingEnhance(note.id, "customer", "tr", "t-1");
    assert.equal(res.ok, true);
    const call = gem.calls.at(-1);
    assert.equal(call.generationConfig.responseMimeType, "application/json");
    assert.match(call.contents[0].parts[0].text, /Müşterinin ihtiyaçları/);
    assert.match(call.contents[0].parts[0].text, /bütçe\?/);
    assert.match(call.contents[0].parts[0].text, /\[0:12\] Ayşe: Bütçe 40 bin/);
    const activity = new AiActivity(dir);
    const req = await activity.getRequest(res.requestId!);
    assert.equal(req.thread, "t-1");
    assert.equal(req.status, "done");
    assert.deepEqual(req.email, { to: ["ayse@x.com"], subject: "Görüşme özeti", body: "Merhaba Ayşe…" });
    const [edit, reminder] = req.proposals!;
    assert.equal(edit.kind, "update");
    assert.ok(edit.after.startsWith("> [!eidolon]") && edit.after.includes("bütçe?"));
    assert.equal(reminder.kind, "reminder");
    assert.equal(reminder.reminder?.due, new Date(2026, 11, 20).getTime());
    // Not önizlemeden önce değiştirilmez; uygulayınca toparlanmış hâli yazılır.
    assert.ok(!(await store.read(note.id)).body.includes("[!eidolon]"));
    await activity.applyProposal(store, req.id, edit.id);
    assert.ok((await store.read(note.id)).body.startsWith("> [!eidolon]"));
  } finally {
    await gem.close();
  }
});

test("Otomatik mod kapalıyken yazıya dökme yapılmaz; büyük dosya Gemini dosya alanına yüklenir", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  let settings: Record<string, unknown> = {};
  const off = createAutoService({ originRoot: () => dir, settings: () => settings, save: async (p) => void (settings = { ...settings, ...p }), text: (k) => k, lang: () => "tr", key: { available: () => true, read: async () => "k", write: async () => undefined, remove: async () => undefined } });
  assert.deepEqual(await off.meetingSegment("x", "Attachments/a.webm", 0), { ok: false, needsAuto: true });
  assert.deepEqual(await off.dictate("AAAA", "audio/webm", true), { ok: false, needsAuto: true });
  const gem = await fakeGemini(() => "");
  try {
    const ref = await uploadGeminiFile({ apiKey: "anahtar", data: new Uint8Array(1000), mime: "audio/mpeg", name: "uzun.mp3", api: gem.api });
    assert.deepEqual(ref, { uri: "https://gemini/files/f1", name: "files/f1", mime: "audio/mpeg" });
    assert.deepEqual(gem.calls.slice(0, 2), [{ upload: "start", length: "1000", key: "anahtar" }, { upload: "finalize", bytes: 1000 }]);
  } finally {
    await gem.close();
  }
});
