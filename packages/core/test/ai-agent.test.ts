import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AgentError, AiActivity, checkGeminiKey, NodeStore, pickGeminiModel, rankGeminiModels, runGeminiAgent } from "../src/index.ts";

let dir: string;
let store: NodeStore;
let ai: AiActivity;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-agent-"));
  store = new NodeStore(dir);
  ai = new AiActivity(dir);
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("en uygun kararlı Flash modeli seçilir", () => {
  const m = (name: string) => ({ name: `models/${name}`, supportedGenerationMethods: ["generateContent"] });
  assert.equal(
    pickGeminiModel([
      m("gemini-3.6-flash"),
      m("gemini-3.8-flash"),
      m("gemini-3.5-flash-lite"),
      m("gemini-3.9-flash-preview"),
      m("gemini-3.8-flash-tts"),
      m("text-embedding-004"),
    ]),
    "gemini-3.8-flash",
  );
  assert.equal(pickGeminiModel([m("gemini-3.5-flash-lite")]), "gemini-3.5-flash-lite");
  assert.deepEqual(
    rankGeminiModels([m("gemini-3.1-flash-lite"), m("gemini-3.6-flash"), m("gemini-3.8-flash"), m("gemini-3.5-flash-lite"), m("gemini-2.5-pro")]),
    ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-pro"],
  );
  assert.equal(pickGeminiModel([{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["embedContent"] }]), null);
});

test("anahtar doğrulama hataları anlaşılır mesaja çevrilir", async () => {
  const bad = async () => json(400, { error: { message: "API key not valid. Please pass a valid API key." } });
  await assert.rejects(checkGeminiKey("x", bad as typeof fetch), /geçersiz/);
  const ok = async () => json(200, { models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }] });
  assert.deepEqual(await checkGeminiKey("x", ok as typeof fetch), { model: "gemini-3.8-flash", models: ["gemini-3.8-flash"] });
});

test("aracı Node'u araçlarla düzenler, cevabı yazar ve değişiklik geri alınabilir", async () => {
  const node = await store.create({ title: "Notlar", body: "dağnık metin" });
  const req = await ai.createRequest({
    provider: "gemini",
    label: "Düzelt",
    instruction: "Yazım hatalarını düzelt",
    nodeId: node.id,
    nodeTitle: node.title,
  });
  const sent: any[] = [];
  let step = 0;
  const fake = async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ url, body, key: (init.headers as Record<string, string>)["x-goog-api-key"] });
    step++;
    if (step === 1) {
      assert.match(body.contents[0].parts[0].text, /dağnık metin/);
      assert.match(body.contents[0].parts[0].text, new RegExp(node.revision));
      return json(200, {
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  functionCall: { id: "c1", name: "update_node", args: { node: node.id, body: "dağınık metin", base_revision: node.revision } },
                  thoughtSignature: "imza",
                },
              ],
            },
          },
        ],
      });
    }
    // Model içeriği (imza dahil) ve araç sonucu geri gönderilmeli.
    assert.equal(body.contents[1].parts[0].thoughtSignature, "imza");
    assert.equal(body.contents[2].parts[0].functionResponse.id, "c1");
    assert.ok(body.contents[2].parts[0].functionResponse.response.result.revision);
    return json(200, {
      candidates: [{ content: { role: "model", parts: [{ text: "“dağnık” → “dağınık” olarak düzeltildi." }] }, finishReason: "STOP" }],
    });
  };
  const { request: done, model } = await runGeminiAgent({
    store,
    activity: ai,
    requestId: req.id,
    apiKey: "anahtar",
    models: ["gemini-3.8-flash"],
    fetchImpl: fake as typeof fetch,
  });
  assert.equal(model, "gemini-3.8-flash");
  assert.equal(done.status, "done");
  assert.match(done.reply!, /dağınık/);
  assert.equal(done.changes.length, 1);
  assert.equal(done.client, "Gemini · gemini-3.8-flash");
  assert.equal(sent[0].key, "anahtar");
  assert.match(sent[0].url, /models\/gemini-3\.8-flash:generateContent$/);
  assert.equal((await store.read(node.id)).body.trim(), "dağınık metin");
  await ai.undo(store, req.id);
  assert.equal((await store.read(node.id)).body.trim(), "dağnık metin");
});

test("yoğun model bir kez yeniden denenir, sonra eski modele geçilir ve cevap döner", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "Merhaba de" });
  const calls: string[] = [];
  const fake = async (url: string) => {
    const model = /models\/([^:]+):/.exec(url)![1];
    calls.push(model);
    if (model === "gemini-3.8-flash") return json(503, { error: { message: "This model is currently experiencing high demand." } });
    if (model === "gemini-3.6-flash") return json(429, { error: { message: "Resource exhausted" } });
    return json(200, { candidates: [{ content: { role: "model", parts: [{ text: "Merhaba!" }] } }] });
  };
  const { request, model } = await runGeminiAgent({
    store,
    activity: ai,
    requestId: req.id,
    apiKey: "k",
    models: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
    fetchImpl: fake as typeof fetch,
    retryDelayMs: 1,
  });
  assert.deepEqual(calls, ["gemini-3.8-flash", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"]);
  assert.equal(model, "gemini-3.5-flash-lite");
  assert.equal(request.status, "done");
  assert.equal(request.reply, "Merhaba!");
  assert.equal(request.client, "Gemini · gemini-3.5-flash-lite");
});

test("tüm modeller başarısızsa anlaşılır mesajla başarısız olur; tekrar denenebilir", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x" });
  const quota = async () => json(429, { error: { message: "Resource exhausted" } });
  const { request } = await runGeminiAgent({
    store,
    activity: ai,
    requestId: req.id,
    apiKey: "k",
    models: ["a", "b"],
    fetchImpl: quota as typeof fetch,
    retryDelayMs: 1,
  });
  assert.equal(request.status, "failed");
  assert.match(request.reply!, /kota/);
  assert.match(request.reply!, /a \(kota dolu\), b \(kota dolu\)/);
  const again = await ai.retryRequest(req.id);
  assert.equal(again.status, "pending");
  const ok = async () => json(200, { candidates: [{ content: { parts: [{ text: "tamam" }] } }] });
  assert.equal(
    (await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a"], fetchImpl: ok as typeof fetch })).request.status,
    "done",
  );
});

test("geçersiz anahtarda diğer modeller denenmez", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x" });
  let n = 0;
  const bad = async () => (n++, json(400, { error: { message: "API key not valid." } }));
  const { request } = await runGeminiAgent({
    store,
    activity: ai,
    requestId: req.id,
    apiKey: "k",
    models: ["a", "b", "c"],
    fetchImpl: bad as typeof fetch,
  });
  assert.equal(n, 1);
  assert.match(request.reply!, /anahtar/);
});

test("cevap dili isteğin diline göre modele bildirilir; dil verilmemiş eski isteklerde Türkçe kalır", async () => {
  const systems: string[] = [];
  const fake = async (_url: string, init?: RequestInit) => {
    systems.push(JSON.parse(String(init?.body)).systemInstruction.parts[0].text);
    return json(200, { candidates: [{ content: { role: "model", parts: [{ text: "OK" }] } }] });
  };
  for (const language of ["en", undefined] as const) {
    const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "Say hi", language });
    assert.equal(req.language, language);
    await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["m"], fetchImpl: fake as typeof fetch });
  }
  assert.match(systems[0], /reply to the user in English/);
  assert.match(systems[1], /reply to the user in Turkish/);
});

test("uzun not numaralı bloklarla gösterilir ve rearrange_node içeriği değiştirmeden gruplar", async () => {
  const { splitBlocks, rearrangeBlocks } = await import("../src/blocks.ts");
  const body = "# Prompts\n\nID 1 Image: kedi\n\n```\nkod\n\niç\n```\n\nID 2 Video: deniz\n";
  const blocks = splitBlocks(body);
  assert.deepEqual(blocks, ["# Prompts", "ID 1 Image: kedi", "```\nkod\n\niç\n```", "ID 2 Video: deniz"]);
  const ok = rearrangeBlocks(blocks, [{ block: 0 }, { text: "## Image" }, { block: 1 }, { block: 2 }, { text: "## Video" }, { block: 3 }]);
  assert.ok("body" in ok);
  assert.equal(ok.body, "# Prompts\n\n## Image\n\nID 1 Image: kedi\n\n```\nkod\n\niç\n```\n\n## Video\n\nID 2 Video: deniz\n");
  const missing = rearrangeBlocks(blocks, [{ block: 0 }, { block: 1 }]);
  assert.ok("error" in missing && /2, 3/.test(missing.error));
  assert.ok("error" in rearrangeBlocks(blocks, [{ block: 0 }, { block: 0 }, { block: 1 }, { block: 2 }, { block: 3 }]));
  assert.ok("body" in rearrangeBlocks(blocks, [{ block: 0 }], [1, 2, 3]));
});

test("yanıt vermeyen Gemini isteği süre sınırında başarısız olarak biter", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x" });
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
  const res = await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a", "b"], fetchImpl: hang, deadlineMs: 50 });
  assert.equal(res.request.status, "failed");
  assert.match(res.request.reply ?? "", /dakika/);
});

test("uzun notta Gemini rearrange_node ile gruplar; blok metinleri aynen korunur", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `Prompt ID ${i} ${i % 2 ? "Video" : "Image"}: ${"x".repeat(60)}`);
  const node = await store.create({ title: "Prompts", body: lines.join("\n\n"), parentNodeId: null });
  const req = await ai.createRequest({ provider: "gemini", label: "grupla", instruction: "grupla", nodeId: node.id });
  let intro = "";
  let step = 0;
  const fake = (async (_u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (step++ === 0) {
      intro = body.contents[0].parts[0].text;
      const items = [{ text: "## Image" }, ...lines.map((_, i) => i).filter((i) => i % 2 === 0).map((block) => ({ block })), { text: "## Video" }, ...lines.map((_, i) => i).filter((i) => i % 2).map((block) => ({ block }))];
      return json(200, { candidates: [{ content: { parts: [{ functionCall: { name: "rearrange_node", args: { node: node.id, items } } }] } }] });
    }
    return json(200, { candidates: [{ content: { parts: [{ text: "Gruplandı." }] } }] });
  }) as unknown as typeof fetch;
  const res = await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a"], fetchImpl: fake });
  assert.equal(res.request.status, "done");
  assert.match(intro, /\[399\]\nPrompt ID 399 Video/);
  const after = (await store.read(node.id)).body;
  assert.ok(after.startsWith("## Image\n\nPrompt ID 0 Image"));
  for (const l of lines) assert.ok(after.includes(l), l);
  assert.ok(after.indexOf("## Video") > after.indexOf("Prompt ID 398 Image"));
});

test("iptal edilen istek sonradan gelen cevapla değişmez, sıradaysa hiç işlenmez", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x" });
  await ai.cancelRequest(req.id, "İptal edildi");
  let called = false;
  const fake = (async () => ((called = true), json(200, { candidates: [{ content: { parts: [{ text: "geç cevap" }] } }] }))) as unknown as typeof fetch;
  const res = await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a"], fetchImpl: fake });
  assert.equal(called, false);
  assert.equal(res.request.reply, "İptal edildi");
  assert.equal((await ai.completeRequest(req.id, "geç cevap")).reply, "İptal edildi");
  // Süren istek: iptal Gemini çağrısını keser.
  const r2 = await ai.createRequest({ provider: "gemini", label: "y", instruction: "y" });
  const abort = new AbortController();
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
  const run = runGeminiAgent({ store, activity: ai, requestId: r2.id, apiKey: "k", models: ["a"], fetchImpl: hang, signal: abort.signal });
  await new Promise((r) => setTimeout(r, 20));
  await ai.cancelRequest(r2.id, "İptal edildi");
  abort.abort();
  const done = await run;
  assert.equal(done.request.status, "failed");
  assert.equal((await ai.getRequest(r2.id)).reply, "İptal edildi");
});

test("takılı kalmış (sahipsiz) istek geçmiş temizlenince arşivlenir", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x" });
  await ai.takeRequest(req.id, "test");
  assert.equal((await ai.clearHistory()).kept, 1);
  const stale = await ai.getRequest(req.id);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path.join(ai.dir, "requests", `${req.id}.json`), JSON.stringify({ ...stale, receivedAt: Date.now() - 11 * 60_000 }));
  assert.deepEqual(await ai.clearHistory(), { archived: 1, kept: 0 });
});

test("yalnızca cevap isteğinde yazma araçları verilmez ve çağrılsa da not değişmez", async () => {
  const node = await store.create({ title: "N", body: "eski", parentNodeId: null });
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "özetle", nodeId: node.id, readOnly: true });
  let tools: string[] = [];
  let step = 0;
  const fake = (async (_u: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body));
    tools = b.tools[0].functionDeclarations.map((t: { name: string }) => t.name);
    if (step++ === 0) return json(200, { candidates: [{ content: { parts: [{ functionCall: { name: "update_node", args: { node: node.id, body: "yeni" } } }] } }] });
    return json(200, { candidates: [{ content: { parts: [{ text: "Özet." }] } }] });
  }) as unknown as typeof fetch;
  await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a"], fetchImpl: fake });
  assert.ok(!tools.includes("update_node") && tools.includes("read_node"));
  assert.equal((await store.read(node.id)).body.trim(), "eski");
});

test("hata cevabı isteğin dilinde yazılır (İngilizce arayüz)", async () => {
  const req = await ai.createRequest({ provider: "gemini", label: "x", instruction: "x", language: "en" });
  const quota = async () => json(429, { error: { message: "Resource exhausted" } });
  const { request } = await runGeminiAgent({ store, activity: ai, requestId: req.id, apiKey: "k", models: ["a", "b"], fetchImpl: quota as typeof fetch, retryDelayMs: 1 });
  assert.equal(request.status, "failed");
  assert.match(request.reply!, /free quota of every Gemini model/);
  assert.match(request.reply!, /a \(quota used up\), b \(quota used up\)/);
  assert.doesNotMatch(request.reply!, /kota/);
  const bad = async () => json(400, { error: { message: "API key not valid" } });
  const err = await checkGeminiKey("k", bad as typeof fetch).catch((e: unknown) => e);
  assert.ok(err instanceof AgentError);
  assert.match(err.text("en"), /Gemini API key is invalid/);
  assert.match(err.text("tr"), /anahtarı geçersiz/);
});

test("geminiGenerate: cevap vermeyen model timeoutMs dolunca atlanır, sıradaki modelin cevabı döner", async () => {
  const { geminiGenerate } = await import("../src/ai-agent.ts");
  const seen: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const model = /models\/([^:]+):/.exec(url)![1];
    seen.push(model);
    if (model === "takilan") {
      // Hiç cevap vermez; yalnızca iptal sinyaliyle biter.
      return new Promise<Response>((_r, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
    }
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Merhaba" }] }, finishReason: "STOP" }] }), { status: 200 });
  }) as typeof fetch;
  const started = Date.now();
  const out = await geminiGenerate({ apiKey: "k", models: ["takilan", "hizli"], parts: [{ text: "x" }], fetchImpl, timeoutMs: 150 });
  assert.deepEqual(out, { text: "Merhaba", model: "hizli" });
  assert.deepEqual(seen, ["takilan", "hizli"]);
  assert.ok(Date.now() - started < 2000);
});

test("fastGeminiModels: dikte için önce en yeni iki flash-lite, sonra kullanıcının sırası; en çok üç model", async () => {
  const { fastGeminiModels } = await import("../src/ai-agent.ts");
  const order = ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"];
  assert.deepEqual(fastGeminiModels(order), ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"]);
  assert.deepEqual(fastGeminiModels(["gemini-3.8-flash", "gemini-3.7-flash"]), ["gemini-3.8-flash", "gemini-3.7-flash"]);
});
