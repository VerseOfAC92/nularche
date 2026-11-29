// Anlam bazlı arama: en ilgili not bulunur; kilitli ve mühürlü (Crypta) notlar dizine girmez; dizinde not metni
// değil yalnızca vektör ve konum durur; dizin Drive'a eşitlenmez; notlar değişince yeniden dizinlenir; uzun Origin'de
// tek seferde sınırlı parça işlenir. Gemini yerine sahte embedding sunucusu (konu sözcüklerine göre vektör).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { syncable } from "../src/drive-sync.ts";
import { NodeStore } from "../src/node-store.ts";
import { chunkText, CHUNKS_PER_REFRESH, pickEmbeddingModel, SEMANTIC_FILE, SemanticIndex } from "../src/semantic-index.ts";

let dir: string;
let store: NodeStore;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-sem-"));
  store = new NodeStore(dir);
  await store.ensureRoot();
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const TOPICS = [/bütçe|para|harcama|maaş|budget|money/i, /tatil|deniz|uçak|holiday/i, /roman|bölüm|karakter|novel/i];
let calls = 0;
const fakeFetch = (async (_url: string, init: RequestInit) => {
  calls++;
  const body = JSON.parse(String(init.body)) as { requests: { content: { parts: { text: string }[] } }[] };
  const embeddings = body.requests.map((r) => ({ values: TOPICS.map((re) => (re.test(r.content.parts[0].text) ? 1 : 0.01)) }));
  return new Response(JSON.stringify({ embeddings }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const index = () => new SemanticIndex(dir, { apiKey: "k", model: "gemini-embedding-test", api: "http://x", fetchImpl: fakeFetch });

test("embedding modeli seçimi ve parçalara bölme", () => {
  assert.equal(
    pickEmbeddingModel([
      { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
      { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent", "batchEmbedContents"] },
      { name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] },
    ]),
    "gemini-embedding-001",
  );
  assert.equal(pickEmbeddingModel([]), null);
  const text = Array.from({ length: 30 }, (_, i) => `Paragraf ${i} ${"x".repeat(100)}`).join("\n\n");
  const parts = chunkText(text);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 1200));
  assert.equal(parts.map((p) => text.slice(p.start, p.start + p.length)).join(""), text);
});

test("anlamca en yakın not bulunur; kilitli ve mühürlü notlar dizine girmez; dizinde metin yok", async () => {
  await store.create({ title: "Aylık plan", body: "Bu ay harcamaları azaltmalıyım, maaş gelince birikim." });
  await store.create({ title: "Yaz", body: "Ağustosta deniz kenarında tatil, uçak biletleri." });
  await store.create({ title: "Roman", body: "Üçüncü bölümde karakter limana döner." });
  const locked = await store.create({ title: "Gizli bütçe", body: "<!-- nularche-lock\n{}\n-->\n🔒" });
  await store.update(locked.id, { fields: { locked: true } });
  const { hits } = await index().search(store, "para ve bütçe fikirleri", 3);
  assert.equal(hits[0].title, "Aylık plan");
  assert.ok(!hits.some((h) => h.id === locked.id));
  const raw = await readFile(path.join(dir, SEMANTIC_FILE), "utf8");
  assert.doesNotMatch(raw, /harcama|deniz|karakter/);
  assert.equal(JSON.parse(raw).notes[locked.id], undefined);
  assert.equal(syncable(SEMANTIC_FILE), false);
});

test("değişmeyen not yeniden dizinlenmez; değişen not güncellenir; uzun Origin artımlı", async () => {
  const n = await store.create({ title: "Not", body: "tatil planı" });
  calls = 0;
  await index().refresh(store);
  const first = calls;
  await index().refresh(store);
  assert.equal(calls, first, "değişmeyen not için yeni çağrı yok");
  await store.update(n.id, { body: "bütçe planı" });
  const { hits } = await index().search(store, "bütçe", 1);
  assert.equal(hits[0].id, n.id);
  for (let i = 0; i < CHUNKS_PER_REFRESH + 5; i++) await store.create({ title: `n${i}`, body: "roman bölümü" });
  const r1 = await index().refresh(store);
  assert.ok(r1.pending > 0);
  const r2 = await index().refresh(store);
  assert.equal(r2.pending, 0);
});
