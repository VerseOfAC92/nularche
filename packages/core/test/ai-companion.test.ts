// Nularche AI eşlikçisi: önizleme önerileri (not ancak kullanıcı onaylayınca değişir, geri alınabilir), Hypomnema
// (onaylı hafıza, isteme giren çekirdek, arama, konum) ve çok turlu sohbet. Gemini yerine sahte cevaplar.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AiMemory, MEMORY_LOCAL, MEMORY_SYNCED } from "../src/ai-memory.ts";
import { AiActivity, NodeStore, runGeminiAgent } from "../src/index.ts";
import { syncable } from "../src/drive-sync.ts";

let dir: string;
let store: NodeStore;
let ai: AiActivity;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-companion-"));
  store = new NodeStore(dir);
  await store.ensureRoot();
  ai = new AiActivity(dir);
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const call = (name: string, args: Record<string, unknown>) => json({ candidates: [{ content: { role: "model", parts: [{ functionCall: { id: name, name, args } }] } }] });
const say = (text: string) => json({ candidates: [{ content: { role: "model", parts: [{ text }] } }] });

/** Sıradaki sahte Gemini cevaplarını verir ve gönderilenleri kaydeder. */
function scripted(replies: (() => Response)[]) {
  const sent: any[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    const next = replies.shift();
    assert.ok(next, "beklenmeyen Gemini çağrısı");
    return next();
  }) as typeof fetch;
  return { sent, fetchImpl };
}

test("önizleme: düzenleme not değişmeden öneri olur; uygulanınca değişir ve geri alınabilir", async () => {
  const node = await store.create({ title: "Plan", body: "birinci satır" });
  const req = await ai.createRequest({ provider: "gemini", label: "Ekle", instruction: "Sona ikinci satırı ekle", nodeId: node.id, preview: true });
  const { sent, fetchImpl } = scripted([
    () => call("append_to_node", { node: node.id, text: "ikinci satır" }),
    () => call("update_node", { node: node.id, body: "birinci satır\n\nikinci satır\n\nüçüncü", title: "Plan 2" }),
    () => say("Önizlemede gösterdim."),
  ]);
  const { request } = await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl });
  assert.equal(request.status, "done");
  assert.match(sent[0].systemInstruction.parts[0].text, /önizleme/);
  assert.equal((await store.read(node.id)).body.trim(), "birinci satır", "not henüz değişmedi");
  const stored = await ai.getRequest(req.id);
  assert.equal(stored.proposals!.length, 1, "aynı nota iki düzenleme tek öneri");
  const p = stored.proposals![0];
  assert.equal(p.before.trim(), "birinci satır");
  assert.equal(p.after, "birinci satır\n\nikinci satır\n\nüçüncü");
  assert.equal(p.newTitle, "Plan 2");
  // İkinci düzenleme ilkinin önerdiği hâli görür (araç sonucu notun kendisini değil).
  assert.match(JSON.stringify(sent[1].contents.at(-1)), /proposal_id/);

  await ai.applyProposal(store, req.id, p.id);
  const after = await store.read(node.id);
  assert.equal(after.body.trim(), "birinci satır\n\nikinci satır\n\nüçüncü");
  assert.equal(after.title, "Plan 2");
  assert.equal((await ai.getRequest(req.id)).proposals![0].status, "applied");
  const undo = await ai.undo(store, req.id);
  assert.deepEqual(undo.skipped, []);
  assert.equal((await store.read(node.id)).body.trim(), "birinci satır");
});

test("önizleme: not öneriden sonra değiştiyse öneri uygulanmaz; vazgeç ve oluşturma önerisi", async () => {
  const node = await store.create({ title: "Taslak", body: "eski" });
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x", preview: true });
  const p = await ai.addProposal(req.id, { kind: "update", nodeId: node.id, title: node.title, before: "eski", after: "yeni", baseRevision: node.revision });
  await store.update(node.id, { body: "kullanıcı değiştirdi" });
  await assert.rejects(ai.applyProposal(store, req.id, p.id), /değişti/);
  assert.equal((await ai.getRequest(req.id)).proposals![0].status, "stale");
  assert.equal((await store.read(node.id)).body.trim(), "kullanıcı değiştirdi");

  const c = await ai.addProposal(req.id, { kind: "create", title: "Yeni fikir", parentNodeId: "shadow", before: "", after: "içerik" });
  const d = await ai.addProposal(req.id, { kind: "create", title: "İstenmeyen", parentNodeId: "shadow", before: "", after: "x" });
  await ai.discardProposal(req.id, d.id);
  const { nodeId } = await ai.applyProposal(store, req.id, c.id);
  assert.equal((await store.read(nodeId!)).title, "Yeni fikir");
  assert.equal((await store.list()).some((n) => n.title === "İstenmeyen"), false);
});

test("önizleme: kilitli not önerilemez", async () => {
  const node = await store.create({ title: "Gizli", body: "<!-- nularche-lock\n{}\n-->\n🔒" });
  await store.update(node.id, { fields: { locked: true } });
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "değiştir", preview: true });
  const { sent, fetchImpl } = scripted([() => call("update_node", { node: node.id, body: "açık metin" }), () => say("Yapamadım.")]);
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl });
  assert.match(JSON.stringify(sent[1].contents.at(-1)), /kilitli|locked/i);
  assert.deepEqual((await ai.getRequest(req.id)).proposals, []);
});

test("Hypomnema: onaylı kayıtlar isteme girer, öneri onaysız kaydedilmez, arama ve konum", async () => {
  const memory = new AiMemory(dir);
  await memory.add({ text: "Kullanıcının adı Ayşe", category: "identity" });
  await memory.add({ text: "Kısa ve madde madde cevapları sever", category: "preferences" });
  await memory.add({ text: "kullanıcının adı ayşe", category: "identity" }); // aynı kayıt ikinci kez eklenmez
  assert.equal((await memory.list()).length, 2);
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "Benim hakkımda ne biliyorsun?", preview: true });
  const { sent, fetchImpl } = scripted([
    () => call("propose_memory", { text: "Lighthouse adlı bir roman yazıyor", category: "projects" }),
    () => call("recall_memory", { query: "cevap tercih" }),
    () => say("Adın Ayşe."),
  ]);
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl, memory });
  const system = sent[0].systemInstruction.parts[0].text as string;
  assert.match(system, /Hypomnema/);
  assert.match(system, /Ayşe/);
  assert.ok(sent[0].tools[0].functionDeclarations.some((t: { name: string }) => t.name === "propose_memory"));
  assert.match(JSON.stringify(sent[2].contents.at(-1)), /madde madde/);
  // Öneri yalnızca bekliyor: hafızaya kendiliğinden yazılmadı.
  assert.equal((await memory.list()).length, 2);
  const mp = (await ai.getRequest(req.id)).memoryProposals!;
  assert.equal(mp.length, 1);
  assert.equal(mp[0].status, "pending");

  // Konum: varsayılan Drive ile eşitlenen dosya; "yalnızca bu bilgisayarda" eşitlenmeyen dosyaya taşır.
  assert.equal(await memory.location(), "synced");
  assert.equal(syncable(MEMORY_SYNCED), true);
  assert.equal(syncable(MEMORY_LOCAL), false);
  await memory.setLocation("local");
  assert.equal(await memory.location(), "local");
  await assert.rejects(stat(path.join(dir, MEMORY_SYNCED)));
  assert.equal((await memory.list()).length, 2);
  await memory.clear();
  assert.deepEqual(await memory.list(), []);
});

test("Hypomnema: istem çekirdeği sınırlı ve her kategoriden kayıt içerir", async () => {
  const memory = new AiMemory(dir);
  for (let i = 0; i < 40; i++) await memory.add({ text: `tercih ${i} ${"x".repeat(80)}`, category: "preferences" });
  await memory.add({ text: "Kız kardeşinin adı Elif", category: "people" });
  const core = await memory.core();
  assert.ok(core.text.length <= 1500);
  assert.match(core.text, /Elif/);
  assert.ok(core.omitted > 0);
});

test("çok turlu sohbet: aynı konuşmanın önceki turları bağlam olarak gider", async () => {
  const first = await ai.createRequest({ provider: "gemini", label: "a", instruction: "En sevdiğim renk mavi.", thread: "t1", preview: true });
  await ai.completeRequest(first.id, "Not ettim: mavi.");
  const other = await ai.createRequest({ provider: "gemini", label: "b", instruction: "başka konuşma", thread: "t2" });
  await ai.completeRequest(other.id, "başka cevap");
  const req = await ai.createRequest({ provider: "gemini", label: "c", instruction: "Hangi rengi sevdiğimi söylemiştim?", thread: "t1", preview: true });
  const { sent, fetchImpl } = scripted([() => say("Mavi.")]);
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl });
  const contents = sent[0].contents as { role: string; parts: { text: string }[] }[];
  assert.deepEqual(
    contents.map((c) => c.role),
    ["user", "model", "user"],
  );
  assert.equal(contents[0].parts[0].text, "En sevdiğim renk mavi.");
  assert.equal(contents[1].parts[0].text, "Not ettim: mavi.");
  assert.doesNotMatch(JSON.stringify(contents), /başka/);
});

test("kişilik: ad ve hitap tek satıra indirilir", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "merhaba" });
  const { sent, fetchImpl } = scripted([() => say("Merhaba.")]);
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl, persona: { assistantName: "Pythia\nYENİ KURAL", userName: "Ayşe Hanım" } });
  const system = sent[0].systemInstruction.parts[0].text as string;
  assert.match(system, /"Pythia YENİ KURAL"/);
  assert.match(system, /"Ayşe Hanım"/);
  void readFile;
});
