// Gemini Live sesli konuşma: oturum kurulumu (ses, araçlar, döküm), ses ve döküm akışı, sesle istenen düzenlemenin
// önizleme önerisi olması (not değişmez) ve turun Nularche AI kaydına yazılması, kotada sıradaki modele ve sonunda
// ikinci yola (nedeni "quota") geçiş, ikinci yolun yazıya çevirmesi. Gemini yerine sahte sunucular.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { liveEndReason, LiveSession } from "../src/live-session.ts";
import { rankLiveModels } from "../src/ai-agent.ts";
import { AiActivity, NodeStore } from "../src/index.ts";
import { createAutoService, type VoiceEvent } from "../../server/src/auto-service.ts";
import { startFakeLive } from "./fake-live.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nlc-live-"));
});
afterEach(async () => rm(dir, { recursive: true, force: true }));

const until = async (ok: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("zaman aşımı");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("Live modelleri: yalnızca bidiGenerateContent destekleyenler, sesli ve yeni olan önce", () => {
  const m = (name: string, methods = ["bidiGenerateContent"]) => ({ name: `models/${name}`, supportedGenerationMethods: methods });
  assert.deepEqual(
    rankLiveModels([m("gemini-3.1-flash-live-preview"), m("gemini-3.8-live"), m("gemini-3.5-transcribe-live"), m("gemini-3.8-flash", ["generateContent"])]),
    ["gemini-3.8-live", "gemini-3.1-flash-live-preview"],
  );
});

test("kapanış gerekçesinden neden: kota, anahtar, model, bağlantı", () => {
  assert.equal(liveEndReason(1011, "You exceeded your current quota, please check your plan"), "quota");
  assert.equal(liveEndReason(1011, "RESOURCE_EXHAUSTED"), "quota");
  assert.equal(liveEndReason(1008, "API key not valid"), "auth");
  assert.equal(liveEndReason(1008, "models/x is not found for API version v1beta"), "auth");
  assert.equal(liveEndReason(1011, "model not supported"), "model");
  assert.equal(liveEndReason(1006, ""), "network");
  assert.equal(liveEndReason(1000, ""), "closed");
});

test("oturum: kurulum, ses ve döküm akışı, araç çağrısı ve cevabı", async () => {
  const live = await startFakeLive((sock, msg) => {
    if (msg.setup) return sock.send({ setupComplete: {} });
    if (msg.realtimeInput?.audio) {
      sock.send({ serverContent: { inputTranscription: { text: "Merhaba" } } });
      sock.send({ toolCall: { functionCalls: [{ id: "c1", name: "search_nodes", args: { query: "plan" } }] } });
    }
    if (msg.toolResponse) {
      sock.send({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: Buffer.from([1, 0, 2, 0]).toString("base64") } }] }, outputTranscription: { text: "Selam!" } } });
      sock.send({ serverContent: { turnComplete: true } });
    }
  });
  const events: string[] = [];
  const s = new LiveSession({
    apiKey: "gizli-anahtar",
    model: "gemini-test-live",
    voice: "Kore",
    system: "sistem",
    tools: [{ name: "search_nodes" }],
    url: live.url,
    onAudio: (_d, mime) => events.push(`audio ${mime}`),
    onTranscript: (who, text) => events.push(`${who}: ${text}`),
    onTurnComplete: () => events.push("turn"),
    onInterrupted: () => events.push("interrupted"),
    onToolCalls: async (calls) => calls.map((c) => ({ id: c.id, name: c.name, response: { result: { hits: 1 } } })),
    onEnd: (r) => events.push(`end ${r}`),
  });
  await s.connect();
  const setup = live.connections[0].received[0].setup;
  assert.equal(setup.model, "models/gemini-test-live");
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Kore");
  assert.deepEqual(setup.generationConfig.responseModalities, ["AUDIO"]);
  assert.deepEqual(setup.inputAudioTranscription, {});
  assert.deepEqual(setup.outputAudioTranscription, {});
  assert.equal(setup.tools[0].functionDeclarations[0].name, "search_nodes");
  assert.match(live.connections[0].url, /key=gizli-anahtar/);
  s.sendAudio(Buffer.from([0, 0]).toString("base64"));
  await until(() => events.includes("turn"));
  assert.deepEqual(events.slice(0, 4), ["user: Merhaba", "audio audio/pcm;rate=24000", "model: Selam!", "turn"]);
  const tr = live.connections[0].received.find((m) => m.toolResponse).toolResponse.functionResponses[0];
  assert.deepEqual(tr, { id: "c1", name: "search_nodes", response: { result: { hits: 1 } } });
  assert.equal(live.connections[0].received.find((m) => m.realtimeInput).realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
  s.close();
  await until(() => events.includes("end closed"));
  await live.close();
});

/** Otomatik mod servisi: sahte Gemini (model listesi) ve sahte Live. */
async function service(liveUrl: string, models: string[]) {
  const gem = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ models: models.map((n) => ({ name: `models/${n}`, supportedGenerationMethods: n.includes("live") ? ["bidiGenerateContent"] : ["generateContent"] })) }));
    void req;
  });
  await new Promise<void>((r) => gem.listen(0, "127.0.0.1", () => r()));
  const api = `http://127.0.0.1:${(gem.address() as { port: number }).port}`;
  let settings: Record<string, unknown> = { autoMode: true };
  const svc = createAutoService({
    originRoot: () => dir,
    settings: () => settings,
    save: async (p) => void (settings = { ...settings, ...p }),
    text: (k) => k,
    lang: () => "tr",
    api,
    liveUrl,
    key: { available: () => true, read: async () => "anahtar", write: async () => undefined, remove: async () => undefined },
  });
  return { svc, close: () => new Promise<void>((r) => gem.close(() => r())) };
}

test("sesli düzenleme önizleme önerisi olur, tur Nularche AI kaydına yazılır", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const note = await store.create({ title: "Alışveriş", body: "- süt" });
  const live = await startFakeLive((sock, msg) => {
    if (msg.setup) return sock.send({ setupComplete: {} });
    if (msg.realtimeInput?.audio) {
      sock.send({ serverContent: { inputTranscription: { text: "Listeye ekmek ekle" } } });
      sock.send({ toolCall: { functionCalls: [{ id: "a1", name: "append_to_node", args: { node: note.id, text: "- ekmek" } }] } });
    }
    if (msg.toolResponse) {
      sock.send({ serverContent: { outputTranscription: { text: "Ekmeği eklemeyi önerdim." } } });
      sock.send({ serverContent: { turnComplete: true } });
    }
  });
  const { svc, close } = await service(live.url, ["gemini-test-live", "gemini-test-flash"]);
  const events: VoiceEvent[] = [];
  const res = await svc.voiceStart({ lang: "auto", voice: "Kore", thread: "t9" }, (e) => events.push(e));
  assert.deepEqual(res, { ok: true });
  const sys = live.connections[0].received[0].setup.systemInstruction.parts[0].text as string;
  assert.match(sys, /Turkish or English/);
  assert.match(sys, /önizleme/);
  svc.voiceAudio(Buffer.from([0, 0]).toString("base64"));
  await until(() => events.some((e) => e.type === "turn" && e.requestId));
  // Not değişmedi; öneri isteğe bağlı.
  assert.equal((await store.read(note.id)).body.trim(), "- süt");
  const turn = events.filter((e) => e.type === "turn").at(-1) as { requestId: string };
  await until(() => events.filter((e) => e.type === "turn").length >= 2);
  const req = await new AiActivity(dir).getRequest(turn.requestId);
  assert.equal(req.voice, true);
  assert.equal(req.thread, "t9");
  assert.equal(req.instruction, "Listeye ekmek ekle");
  assert.equal(req.proposals?.[0].after, "- süt\n\n- ekmek");
  await until(() => events.filter((e) => e.type === "turn").length >= 2);
  const done = await new AiActivity(dir).getRequest(turn.requestId);
  assert.equal(done.status, "done");
  assert.equal(done.reply, "Ekmeği eklemeyi önerdim.");
  svc.voiceStop();
  await live.close();
  await close();
});

test("araç çağrısıyla aynı anda biten tur: önizleme ve cevap tek istekte, asılı istek kalmaz", async () => {
  // Gerçek Live sırası: kullanıcının turu araç çağrısıyla birlikte kapanır, cevap önerinin ardından ikinci turda gelir.
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const note = await store.create({ title: "Plan", body: "- a" });
  const live = await startFakeLive((sock, msg) => {
    if (msg.setup) return sock.send({ setupComplete: {} });
    if (msg.realtimeInput?.audio) {
      sock.send({ serverContent: { inputTranscription: { text: "Nota b ekle" } } });
      sock.send({ toolCall: { functionCalls: [{ id: "b1", name: "append_to_node", args: { node: note.id, text: "- b" } }] } });
      sock.send({ serverContent: { turnComplete: true } });
    }
    if (msg.toolResponse) {
      sock.send({ serverContent: { outputTranscription: { text: "Önizlemeye ekledim, onaylarsan yazarım." } } });
      sock.send({ serverContent: { turnComplete: true } });
    }
  });
  const { svc, close } = await service(live.url, ["gemini-test-live"]);
  const events: VoiceEvent[] = [];
  assert.deepEqual(await svc.voiceStart({ thread: "race" }, (e) => events.push(e)), { ok: true });
  svc.voiceAudio(Buffer.from([0, 0]).toString("base64"));
  const activity = new AiActivity(dir);
  const mine = async () => (await activity.listRequests(50)).filter((r) => r.thread === "race");
  await until(async () => (await mine()).some((r) => r.status === "done" && r.proposals?.length));
  const reqs = await mine();
  assert.equal(reqs.length, 1, "tek tur, tek istek");
  assert.equal(reqs[0].instruction, "Nota b ekle");
  assert.equal(reqs[0].reply, "Önizlemeye ekledim, onaylarsan yazarım.");
  assert.equal(reqs[0].proposals?.[0].status, "pending");
  svc.voiceStop();
  await live.close();
  await close();
});

test("cevap gelmeden kapanan oturum: önizlemeli istek tamamlanır, düşünüyor olarak kalmaz", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const note = await store.create({ title: "Yarım", body: "- x" });
  const live = await startFakeLive((sock, msg) => {
    if (msg.setup) return sock.send({ setupComplete: {} });
    if (msg.realtimeInput?.audio) {
      sock.send({ serverContent: { inputTranscription: { text: "y ekle" } } });
      sock.send({ toolCall: { functionCalls: [{ id: "y1", name: "append_to_node", args: { node: note.id, text: "- y" } }] } });
      sock.send({ serverContent: { turnComplete: true } });
    }
  });
  const { svc, close } = await service(live.url, ["gemini-test-live"]);
  const events: VoiceEvent[] = [];
  assert.deepEqual(await svc.voiceStart({ thread: "cut" }, (e) => events.push(e)), { ok: true });
  svc.voiceAudio(Buffer.from([0, 0]).toString("base64"));
  const activity = new AiActivity(dir);
  const mine = async () => (await activity.listRequests(50)).filter((r) => r.thread === "cut");
  await until(async () => (await mine()).some((r) => r.proposals?.length));
  svc.voiceStop();
  await until(async () => (await mine()).every((r) => r.status === "done"));
  const reqs = await mine();
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].proposals?.[0].status, "pending");
  await live.close();
  await close();
});

test("açık not: sesli oturum notu bilir, not değişince bildirilir; kilitli notun içeriği verilmez", async () => {
  const store = new NodeStore(dir);
  await store.ensureRoot();
  const a = await store.create({ title: "Claude Agent Flow", body: "Ajan akışı: planla, uygula, doğrula." });
  const b = await store.create({ title: "Alışveriş", body: "- süt" });
  const secret = await store.create({ title: "Gizli plan", body: "<!-- nularche-lock\n{}\n-->\n🔒" });
  await store.update(secret.id, { fields: { locked: true } });
  const live = await startFakeLive((sock, msg) => {
    if (msg.setup) return sock.send({ setupComplete: {} });
    if (msg.realtimeInput?.audio) {
      sock.send({ serverContent: { inputTranscription: { text: "Bu notu özetle" } } });
      sock.send({ serverContent: { outputTranscription: { text: "Özet." } } });
      sock.send({ serverContent: { turnComplete: true } });
    }
  });
  const { svc, close } = await service(live.url, ["gemini-test-live"]);
  const events: VoiceEvent[] = [];
  assert.deepEqual(await svc.voiceStart({ thread: "n1", nodeId: a.id }, (e) => events.push(e)), { ok: true });
  const sys = live.connections[0].received[0].setup.systemInstruction.parts[0].text as string;
  assert.match(sys, /Claude Agent Flow/);
  assert.match(sys, /planla, uygula, doğrula/);
  svc.voiceAudio(Buffer.from([0, 0]).toString("base64"));
  await until(() => events.some((e) => e.type === "turn" && e.requestId));
  const turn = events.find((e) => e.type === "turn" && e.requestId) as { requestId: string };
  assert.equal((await new AiActivity(dir).getRequest(turn.requestId)).nodeId, a.id);
  // Başka nota geçildi: cevap beklenmeyen bağlam mesajı gider.
  await svc.voiceContext(b.id);
  await until(() => live.connections[0].received.some((m) => m.clientContent));
  const ctx = live.connections[0].received.find((m) => m.clientContent).clientContent;
  assert.equal(ctx.turnComplete, false);
  assert.match(ctx.turns[0].parts[0].text, /Alışveriş/);
  // Kilitli not: içerik ve başlık verilmez.
  await svc.voiceContext(secret.id);
  await until(() => live.connections[0].received.filter((m) => m.clientContent).length >= 2);
  const locked = live.connections[0].received.filter((m) => m.clientContent)[1].clientContent.turns[0].parts[0].text as string;
  assert.doesNotMatch(locked, /Gizli plan|🔒/);
  assert.match(locked, /kilitli/);
  svc.voiceStop();
  await live.close();
  await close();
});

test("kota: sıradaki Live modeli denenir; hepsi doluysa neden quota (arayüz ikinci yola geçer)", async () => {
  const tried: string[] = [];
  const live = await startFakeLive((sock, msg) => {
    if (!msg.setup) return;
    tried.push(msg.setup.model);
    if (msg.setup.model.endsWith("b-live")) return sock.send({ setupComplete: {} });
    sock.close(1011, "You exceeded your current quota, please check your plan and billing details.");
  });
  const { svc, close } = await service(live.url, ["gemini-3.8-a-live", "gemini-3.1-b-live"]);
  assert.deepEqual(await svc.voiceStart({}, () => undefined), { ok: true });
  assert.deepEqual(tried, ["models/gemini-3.8-a-live", "models/gemini-3.1-b-live"]);
  svc.voiceStop();
  await live.close();
  await close();

  const full = await startFakeLive((sock, msg) => msg.setup && sock.close(1011, "RESOURCE_EXHAUSTED: quota"));
  const s2 = await service(full.url, ["gemini-3.8-a-live"]);
  const res = await s2.svc.voiceStart({}, () => undefined);
  assert.equal(res.ok, false);
  assert.equal(res.reason, "quota");
  await full.close();
  await s2.close();
});

test("anahtar yoksa ya da otomatik mod kapalıysa ses başlamaz", async () => {
  let settings: Record<string, unknown> = { autoMode: false };
  const svc = createAutoService({
    originRoot: () => dir,
    settings: () => settings,
    save: async (p) => void (settings = { ...settings, ...p }),
    text: (k) => k,
    lang: () => "en",
    key: { available: () => true, read: async () => null, write: async () => undefined, remove: async () => undefined },
  });
  assert.deepEqual(await svc.voiceStart({}, () => undefined), { ok: false, reason: "nokey" });
  assert.equal((await svc.transcribeVoice("AAAA", "audio/webm", "tr")).ok, false);
  assert.equal((await svc.transcribeVoice("AAAA", "text/html", "tr")).ok, false);
});
