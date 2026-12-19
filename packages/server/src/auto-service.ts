// Nularche AI otomatik modu (Gemini API anahtarı): masaüstü (Electron IPC) ve web sürümü aynı kodu kullanır.
// Anahtarın nerede saklandığı (masaüstünde işletim sisteminin anahtar zinciri, web'de yalnızca sekmenin belleği) ve
// ayarların (model listesi, açık/kapalı) nerede tutulduğu platforma bırakılır. İstekler sırayla işlenir; her istek
// Origin'deki Nularche AI kaydına (AiActivity) cevabını yazar. Gemini aracı core/ai-agent.ts'tedir.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { AiActivity } from "../../core/src/ai-activity.ts";
import { AgentError, agentTools, checkGeminiKey, deleteGeminiFile, fastGeminiModels, geminiGenerate, liveModels, runAgentTool, runGeminiAgent, systemPrompt, transcribeAudio, uploadGeminiFile, type GeminiPart } from "../../core/src/ai-agent.ts";
import {
  AUDIO_END,
  briefPrompt,
  composeEnhancedBody,
  dictationPrompt,
  ENHANCE_SCHEMA,
  enhancePrompt,
  MEETING_TEMPLATES,
  meetingLabels,
  normalizeSegmentText,
  parseEnhanceResult,
  parseTemplates,
  parseTerms,
  personTitle,
  rangePrompt,
  segmentPrompt,
  SILENCE,
  transcriptText,
  userNotes,
} from "../../core/src/colloquium.ts";
import { editBody, setSegmentText, transcriptOf } from "../../core/src/colloquium-store.ts";
import { LiveSession, type LiveEndReason } from "../../core/src/live-session.ts";
import { GEMINI_API } from "../../core/src/ai-agent.ts";
import { pickEmbeddingModel, SemanticIndex } from "../../core/src/semantic-index.ts";
import { NodeStore } from "../../core/src/node-store.ts";
import { isLockedBody } from "../../core/src/note-text.ts";
import { AiMemory } from "../../core/src/ai-memory.ts";
import { readPrefs } from "../../core/src/prefs.ts";

export interface AutoSettings {
  /** Otomatik mod: istekler kullanıcının Gemini API anahtarıyla arka planda işlenir. */
  autoMode?: boolean;
  /** En son cevap veren (tercih edilen) model. */
  geminiModel?: string;
  /** Anahtarla kullanılabilen modeller, deneme sırasıyla; ne zaman alındığı. */
  geminiModels?: string[];
  geminiModelsAt?: number;
  /** Live (sesli) modeller, deneme sırasıyla; ne zaman alındığı. */
  geminiLiveModels?: string[];
  geminiLiveModelsAt?: number;
  /** Anlam bazlı arama için embedding modeli (boş metin: yok). */
  geminiEmbedModel?: string;
  geminiEmbedModelAt?: number;
}

/** Sesli oturumdan arayüze giden olaylar. */
export type VoiceEvent =
  | { type: "audio"; data: string; mime: string }
  | { type: "transcript"; who: "user" | "model"; text: string }
  | { type: "turn"; requestId: string | null }
  | { type: "thinking" }
  | { type: "interrupted" }
  | { type: "end"; reason: LiveEndReason; detail?: string };

export interface VoiceStartInput {
  /** Konuşma dili: "auto" konuşulan dilde cevap verir. */
  lang?: unknown;
  voice?: unknown;
  thread?: unknown;
  /** false: yalnızca okuma (ör. Prooimion); turlar kaydedilmez, araç verilmez. */
  record?: unknown;
  /** Kullanıcının o an açık tuttuğu not (varsa): sesli konuşma bu notu bilir. */
  nodeId?: unknown;
}

/** Sesli oturuma verilecek en fazla not içeriği; daha uzunsa model read_node ile okur. */
const VOICE_NOTE_CHARS = 6000;
/** Grapheus dikte çağrısında bir modelin en uzun beklenme süresi. */
const DICTATION_TIMEOUT_MS = 15_000;
const NODE_ID = /^[\w-]{1,128}$/;

/**
 * Açık notun sesli oturum için bağlamı. Kilitli ve Crypta (mühürlü) notların başlığı ve içeriği verilmez; okunamayan
 * not yok sayılır.
 */
async function openNoteContext(store: NodeStore, nodeId: unknown): Promise<{ id: string; text: string } | null> {
  if (typeof nodeId !== "string" || !NODE_ID.test(nodeId)) return null;
  try {
    const n = await store.read(nodeId);
    if (n.locked || n.sealed || isLockedBody(n.body))
      return { id: n.id, text: `Kullanıcının şu an açık tuttuğu not kilitli ya da şifreli (id: ${n.id}); içeriğini okuyamazsın ve değiştiremezsin.` };
    const body = n.body.length > VOICE_NOTE_CHARS ? `${n.body.slice(0, VOICE_NOTE_CHARS)}\n…(devamı için read_node kullan)` : n.body;
    return {
      id: n.id,
      text: `Kullanıcının şu an açık tuttuğu not: “${n.title}” (id: ${n.id}). "Bu not", "bu sayfa" ya da "üzerinde çalıştığımız not" denince bu nottur; düzenlerken önce read_node ile güncel revision değerini al.\nİçerik:\n${body}`,
    };
  } catch {
    return null;
  }
}

export type AutoText = "ai.emptyKey" | "ai.noEncryption" | "ai.noOrigin" | "ai.keyMissingReply" | "ai.noKey" | "ai.badRequest" | "ai.audioTooLarge";

export interface AutoServiceContext {
  originRoot(): string | null;
  /** Anahtarın saklandığı yer; `available` false ise (ör. anahtar zinciri yok) anahtar kaydedilmez. */
  key: { read(): Promise<string | null>; write(key: string): Promise<void>; remove(): Promise<void>; available(): boolean };
  settings(): AutoSettings;
  save(patch: AutoSettings): Promise<void>;
  text(key: AutoText): string;
  /** Arayüzün dili: hata iletileri bu dilde döner. */
  lang(): "tr" | "en";
  /** Gemini API kökü (testlerde sahte sunucu). */
  api?: string;
  /** Gemini Live WebSocket adresi (testlerde sahte sunucu). */
  liveUrl?: string;
}

/** Ses kaydı uzantıları ve Gemini'ye bildirilen türleri. */
const AUDIO_MIME: Record<string, string> = {
  ".webm": "audio/webm",
  ".m4a": "audio/mp4",
  ".mp4": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
};

export type AutoService = ReturnType<typeof createAutoService>;

const VOICES = new Set(["Puck", "Charon", "Kore", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"]);

export function createAutoService(ctx: AutoServiceContext) {
  /** Hata iletisi arayüzün dilinde (Gemini hataları koduyla çevrilir). */
  const describe = (err: unknown) => (err instanceof AgentError ? err.text(ctx.lang()) : err instanceof Error ? err.message : String(err));
  /** Model listesi: önce en son çalışan model, sonra diğerleri; liste eski ya da yoksa yenilenir. */
  async function modelOrder(key: string): Promise<string[]> {
    const st = ctx.settings();
    let models = st.geminiModels ?? [];
    if (!models.length || Date.now() - (st.geminiModelsAt ?? 0) > 24 * 3600_000) {
      try {
        models = (await checkGeminiKey(key, fetch, ctx.api)).models;
        await ctx.save({ geminiModels: models, geminiModelsAt: Date.now() });
      } catch {
        // Liste alınamazsa elimizdekiyle devam edilir.
      }
    }
    const preferred = st.geminiModel;
    return preferred ? [preferred, ...models.filter((m) => m !== preferred)] : models;
  }

  /** Anlam bazlı arama dizini: anahtarla kullanılabilen embedding modeli varsa. */
  async function semanticFor(root: string, key: string): Promise<SemanticIndex | undefined> {
    const st = ctx.settings();
    let model = st.geminiEmbedModel;
    if (model === undefined || Date.now() - (st.geminiEmbedModelAt ?? 0) > 7 * 24 * 3600_000) {
      try {
        const res = await fetch(`${ctx.api ?? GEMINI_API}/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(20_000) });
        const data = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
        model = res.ok ? (pickEmbeddingModel(data.models ?? []) ?? "") : model;
        if (res.ok) await ctx.save({ geminiEmbedModel: model, geminiEmbedModelAt: Date.now() });
      } catch {
        // Liste alınamadı: anlam bazlı arama bu istekte yok.
      }
    }
    return model ? new SemanticIndex(root, { apiKey: key, model, api: ctx.api ?? GEMINI_API }) : undefined;
  }

  // İstekler sırayla işlenir (aynı Node'a eşzamanlı düzenleme olmasın).
  let queue: Promise<unknown> = Promise.resolve();
  /** İşlenmekte olan isteklerin iptal tetikleyicileri. */
  const running = new Map<string, AbortController>();

  async function processRequest(requestId: string): Promise<{ ok: boolean; status?: string; error?: string }> {
    const root = ctx.originRoot();
    if (!root) return { ok: false, error: ctx.text("ai.noOrigin") };
    const activity = new AiActivity(root);
    const key = await ctx.key.read();
    if (!key) {
      // İstek askıda kalmasın: ne yapılması gerektiğini cevap olarak yaz.
      await activity.completeRequest(requestId, ctx.text("ai.keyMissingReply"), true).catch(() => undefined);
      return { ok: false, error: ctx.text("ai.noKey") };
    }
    const abort = new AbortController();
    running.set(requestId, abort);
    try {
      // Eidolon ayarları (ad, hitap) Origin tercihlerindedir; Hypomnema da Origin'dedir.
      const prefs = await readPrefs(root).catch(() => ({}) as Record<string, unknown>);
      const pstr = (k: string) => (typeof prefs[k] === "string" ? (prefs[k] as string) : undefined);
      const { request, model } = await runGeminiAgent({
        store: new NodeStore(root),
        activity,
        requestId,
        apiKey: key,
        models: await modelOrder(key),
        signal: abort.signal,
        api: ctx.api,
        memory: prefs.hypomnemaOff === true ? undefined : new AiMemory(root),
        persona: { assistantName: pstr("eidolonName"), userName: pstr("eidolonAddress") },
        semantic: await semanticFor(root, key),
      });
      if (model && model !== ctx.settings().geminiModel) await ctx.save({ geminiModel: model });
      return { ok: request.status === "done", status: request.status };
    } catch (err) {
      await activity.completeRequest(requestId, `${ctx.lang() === "en" ? "Unexpected error" : "Beklenmeyen hata"}: ${describe(err)}`, true).catch(() => undefined);
      return { ok: false, error: describe(err) };
    } finally {
      running.delete(requestId);
    }
  }

  const enqueue = (requestId: string) => {
    const run = queue.then(() => processRequest(requestId));
    queue = run.catch(() => undefined);
    return run;
  };

  // --- Sesli konuşma (Gemini Live): bir oturum; her tur Nularche AI kaydına sesli istek olarak yazılır ---------------
  let voice: { session: LiveSession; emit: (e: VoiceEvent) => void; setNote(id: unknown): Promise<void> } | null = null;

  async function liveModelOrder(key: string): Promise<string[]> {
    const st = ctx.settings();
    if (st.geminiLiveModels?.length && Date.now() - (st.geminiLiveModelsAt ?? 0) < 24 * 3600_000) return st.geminiLiveModels;
    try {
      const models = await liveModels(key, fetch, ctx.api);
      await ctx.save({ geminiLiveModels: models, geminiLiveModelsAt: Date.now() });
      return models;
    } catch {
      return st.geminiLiveModels ?? [];
    }
  }

  async function voiceStart(input: VoiceStartInput, emit: (e: VoiceEvent) => void): Promise<{ ok: boolean; reason?: LiveEndReason | "nokey"; error?: string }> {
    voice?.session.close();
    voice = null;
    const root = ctx.originRoot();
    if (!root) return { ok: false, reason: "closed", error: ctx.text("ai.noOrigin") };
    const key = await ctx.key.read();
    if (!key || !ctx.settings().autoMode) return { ok: false, reason: "nokey" };
    const store = new NodeStore(root);
    const activity = new AiActivity(root);
    const prefs = await readPrefs(root).catch(() => ({}) as Record<string, unknown>);
    const pstr = (k: string) => (typeof prefs[k] === "string" ? (prefs[k] as string) : undefined);
    const memory = prefs.hypomnemaOff === true ? undefined : new AiMemory(root);
    const langMode = input.lang === "tr" || input.lang === "en" ? input.lang : "auto";
    const uiLang = ctx.lang();
    const thread = typeof input.thread === "string" && /^[\w-]{1,64}$/.test(input.thread) ? input.thread : undefined;
    const voiceName = typeof input.voice === "string" && VOICES.has(input.voice) ? input.voice : "Puck";
    const base = { language: uiLang, preview: true, voice: true } as const;
    const note = await openNoteContext(store, input.nodeId);
    let nodeId = note?.id;
    let system = await systemPrompt({ memory, persona: { assistantName: pstr("eidolonName"), userName: pstr("eidolonAddress") } }, base, langMode);
    // Konuşmanın önceki turları (yazılı ya da sesli) bağlam olarak.
    if (thread) {
      const history = await activity.threadHistory(thread, "", 8).catch(() => []);
      if (history.length)
        system += `\nBu konuşmanın önceki turları:\n${history.map((h) => `Kullanıcı: ${h.instruction}\nSen: ${h.reply}`).join("\n").slice(-4000)}`;
    }
    if (note) system += `\n${note.text}`;
    const semantic = await semanticFor(root, key);
    const record = input.record !== false;
    const tools = record ? agentTools({ memory, semantic }, { readOnly: false }) : [];
    // Tur kaydı: kullanıcının sözü ve cevap birikir; araç çağrısı ya da tur sonunda istek olarak yazılır.
    let userText = "";
    let modelText = "";
    // Turun isteği tek bir söz (promise) olarak tutulur: araç çağrısı isteği oluştururken tur biterse tur sonu aynı
    // isteği bekleyip tamamlar. Eskiden ikinci bir istek açılıyordu; önizleme cevapsız, "düşünüyor" görünen ayrı bir
    // turda kalıp gözden kayboluyordu.
    let turnRequest: Promise<string> | null = null;
    const ensureRequest = () => {
      turnRequest ??= (async () => {
        const req = await activity.createRequest({ provider: "gemini", label: userText.trim().slice(0, 60) || "🎙", instruction: userText.trim() || "🎙", nodeId, language: uiLang, thread, preview: true, voice: true });
        await activity.takeRequest(req.id, "Gemini Live");
        return req.id;
      })();
      return turnRequest;
    };
    const models = await liveModelOrder(key);
    if (!models.length) return { ok: false, reason: "model" };
    let last: { reason: LiveEndReason; detail?: string } = { reason: "model" };
    for (const model of models) {
      const session = new LiveSession({
        apiKey: key,
        model,
        voice: voiceName,
        system,
        tools,
        url: ctx.liveUrl,
        onAudio: (data, mime) => emit({ type: "audio", data, mime }),
        onTranscript: (who, text) => {
          if (who === "user") userText += text;
          else modelText += text;
          emit({ type: "transcript", who, text });
        },
        onInterrupted: () => emit({ type: "interrupted" }),
        onTurnComplete: () => {
          const u = userText.trim();
          const m = modelText.trim();
          const had = turnRequest;
          userText = "";
          modelText = "";
          // Araç çağrısı yapılan turda Live önce kullanıcı turunu kapatır, cevabı önerinin ardından söyler: istek açık
          // kalır, cevap geldiğinde aynı tura yazılır (önizleme ile cevap aynı yerde görünür).
          if (had && !m) return void had.then((id) => emit({ type: "turn", requestId: id }), () => undefined);
          turnRequest = null;
          void (async () => {
            if (!record || (!u && !m && !had)) return emit({ type: "turn", requestId: null });
            const id = had ? await had : (await activity.createRequest({ provider: "gemini", label: u.slice(0, 60) || "🎙", instruction: u || "🎙", nodeId, language: uiLang, thread, preview: true, voice: true })).id;
            await activity.completeRequest(id, m || "—", false, `Gemini Live · ${model}`);
            emit({ type: "turn", requestId: id });
          })().catch(() => emit({ type: "turn", requestId: null }));
        },
        onToolCalls: async (calls) => {
          emit({ type: "thinking" });
          const id = await ensureRequest();
          const out = [];
          for (const c of calls) {
            let response: unknown;
            try {
              response = { result: await runAgentTool({ store, activity, memory, semantic }, { id, readOnly: false, preview: true }, c.name, c.args) };
            } catch (err) {
              response = { error: err instanceof Error ? err.message : String(err) };
            }
            out.push({ id: c.id, name: c.name, response });
          }
          emit({ type: "turn", requestId: id });
          return out;
        },
        onEnd: (reason, detail) => {
          if (voice?.session === session) voice = null;
          // Cevabı gelmeden biten turun isteği tamamlanır; "düşünüyor" olarak asılı kalmaz (önizlemesi korunur).
          const open = turnRequest;
          turnRequest = null;
          if (open) void open.then((id) => activity.completeRequest(id, modelText.trim() || "—", false, `Gemini Live · ${model}`)).catch(() => undefined);
          emit({ type: "end", reason, detail });
        },
      });
      try {
        await session.connect();
        voice = {
          session,
          emit,
          // Kullanıcı başka bir nota geçti: oturuma bildirilir (cevap beklenmez), sonraki turlar o nota bağlanır.
          setNote: async (id: unknown) => {
            const next = await openNoteContext(store, id);
            if (!next || next.id === nodeId) return;
            nodeId = next.id;
            session.sendContext(`[Bağlam güncellemesi — cevap verme] ${next.text}`);
          },
        };
        return { ok: true };
      } catch (err) {
        last = { reason: (err as { liveReason?: LiveEndReason }).liveReason ?? "network", detail: (err as Error).message };
        if (last.reason === "auth" || last.reason === "network") break;
        // Kota dolu ya da model kullanılamıyor: sıradaki Live modeli denenir.
      }
    }
    return { ok: false, reason: last.reason, error: last.detail };
  }

  return {
    voiceStart,
    voiceAudio(chunk: unknown) {
      if (typeof chunk === "string" && chunk.length <= 64_000) voice?.session.sendAudio(chunk);
    },
    /** Sesli konuşma açıkken kullanıcı başka bir nota geçti. */
    async voiceContext(nodeId: unknown) {
      await voice?.setNote(nodeId);
    },
    voiceEnd() {
      voice?.session.endAudio();
    },
    /** Yazılı bir isteği sesli oturuma verir (ör. Prooimion'u seslendirme). */
    voiceSay(text: unknown) {
      if (typeof text === "string" && text.trim()) voice?.session.sendText(text.slice(0, 8000));
    },
    voiceStop() {
      voice?.session.close();
      voice = null;
    },

    /** İkinci yol: mikrofon kaydı (base64) yazıya çevrilir. */
    async transcribeVoice(data: unknown, mime: unknown, language: unknown): Promise<{ ok: boolean; text?: string; error?: string; quota?: boolean }> {
      const key = await ctx.key.read();
      if (!key || typeof data !== "string" || typeof mime !== "string" || !/^audio\/[\w.+-]+(;.*)?$/.test(mime)) return { ok: false, error: ctx.text("ai.badRequest") };
      if (data.length > 8 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
      try {
        const { text } = await transcribeAudio({
          apiKey: key,
          models: await modelOrder(key),
          data: new Uint8Array(Buffer.from(data, "base64")),
          mime: mime.split(";")[0],
          mode: "transcript",
          language: language === "en" ? "en" : "tr",
          api: ctx.api,
        });
        return { ok: true, text };
      } catch (err) {
        return { ok: false, error: describe(err), quota: err instanceof AgentError && err.kind === "quota" };
      }
    },

    async status() {
      return { enabled: !!ctx.settings().autoMode, hasKey: !!(await ctx.key.read()), model: ctx.settings().geminiModel ?? null, encryption: ctx.key.available() };
    },

    /** Anahtarı Gemini'de doğrular, saklar ve otomatik modu açar. */
    async setKey(key: unknown): Promise<{ ok: boolean; model?: string; error?: string }> {
      if (typeof key !== "string" || !key.trim()) return { ok: false, error: ctx.text("ai.emptyKey") };
      if (!ctx.key.available()) return { ok: false, error: ctx.text("ai.noEncryption") };
      try {
        const { model, models } = await checkGeminiKey(key.trim(), fetch, ctx.api);
        await ctx.key.write(key.trim());
        await ctx.save({ geminiModel: model, geminiModels: models, geminiModelsAt: Date.now(), autoMode: true });
        return { ok: true, model };
      } catch (err) {
        return { ok: false, error: describe(err) };
      }
    },

    async clear(): Promise<void> {
      await ctx.key.remove();
      await ctx.save({ autoMode: false, geminiModel: undefined });
    },

    async enable(enabled: unknown): Promise<void> {
      await ctx.save({ autoMode: !!enabled });
    },

    async run(requestId: unknown) {
      if (typeof requestId !== "string") return { ok: false, error: ctx.text("ai.badRequest") };
      return enqueue(requestId);
    },

    /** İptal: önce istek iptal olarak işaretlenir (sonradan gelen cevap yazılmaz), sonra süren Gemini çağrısı kesilir. */
    async cancel(requestId: unknown, reply: unknown): Promise<{ ok: boolean; error?: string }> {
      const root = ctx.originRoot();
      if (typeof requestId !== "string" || !root) return { ok: false, error: ctx.text("ai.badRequest") };
      try {
        await new AiActivity(root).cancelRequest(requestId, typeof reply === "string" && reply ? reply : "—");
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      running.get(requestId)?.abort();
      return { ok: true };
    },

    async retry(requestId: unknown) {
      const root = ctx.originRoot();
      if (typeof requestId !== "string" || !root) return { ok: false, error: ctx.text("ai.badRequest") };
      try {
        await new AiActivity(root).retryRequest(requestId);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      return enqueue(requestId);
    },

    /** Ses kaydını yazıya dökme / özetleme (otomatik mod anahtarıyla, yalnızca kullanıcı isteyince). */
    async transcribe(rel: unknown, mode: unknown, language: unknown): Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean }> {
      const root = ctx.originRoot();
      if (!root || typeof rel !== "string") return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      let file: string;
      try {
        file = new NodeStore(root).abs(rel);
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
      const mime = AUDIO_MIME[path.extname(file).toLowerCase()];
      if (!mime) return { ok: false, error: ctx.text("ai.badRequest") };
      try {
        const data = new Uint8Array(await readFile(file));
        if (data.length > 18 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
        const { text, model } = await transcribeAudio({
          apiKey: key,
          models: await modelOrder(key),
          data,
          mime,
          mode: mode === "summary" ? "summary" : "transcript",
          language: language === "en" ? "en" : "tr",
          api: ctx.api,
        });
        if (model !== ctx.settings().geminiModel) await ctx.save({ geminiModel: model });
        return { ok: true, text };
      } catch (err) {
        return { ok: false, error: describe(err) };
      }
    },

    // --- Colloquium (toplantı notları) --------------------------------------------------------------------------

    /**
     * Toplantının bir bölümünü (ses kaydı Attachments'ta) yazıya döker ve dökümde ses satırının altına yazar.
     * Önceki bölümün son satırları, katılımcılar ve Onomasticon terimleri isteme eklenir.
     */
    async meetingSegment(meetingId: unknown, rel: unknown, startSec: unknown): Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean; quota?: boolean }> {
      const root = ctx.originRoot();
      if (!root || typeof meetingId !== "string" || typeof rel !== "string" || typeof startSec !== "number") return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      const store = new NodeStore(root);
      const labels = meetingLabels(ctx.lang());
      try {
        const mime = AUDIO_MIME[path.extname(rel).toLowerCase()];
        if (!mime) return { ok: false, error: ctx.text("ai.badRequest") };
        const data = new Uint8Array(await readFile(store.abs(rel)));
        if (data.length > 18 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
        const note = await store.read(meetingId);
        const tr = await transcriptOf(store, meetingId, labels.transcript);
        const prefs = await readPrefs(root);
        const previous = transcriptText(tr.body).slice(-600);
        const people = (note.meeting?.attendees ?? []).map(personTitle);
        const { text, model } = await geminiGenerate({
          apiKey: key,
          models: await modelOrder(key),
          parts: [{ inline_data: { mime_type: mime, data: Buffer.from(data).toString("base64") } }, { text: segmentPrompt({ people, terms: parseTerms(prefs.onomasticon), previous }) }],
          api: ctx.api,
        });
        if (model !== ctx.settings().geminiModel) await ctx.save({ geminiModel: model });
        const body = !text.trim() || SILENCE.test(text) ? labels.silence : normalizeSegmentText(text, Math.max(0, startSec)) || labels.silence;
        await setSegmentText(store, tr.id, rel, body);
        return { ok: true, text: body };
      } catch (err) {
        return { ok: false, error: describe(err), quota: err instanceof AgentError && err.kind === "quota" };
      }
    },

    /**
     * Toplantı notunu toparlar: kullanıcının notları + döküm → şablona göre düzenli not, yapılacaklar ve takip
     * e-postası. Sonuç doğrudan yazılmaz; Nularche AI'da önizleme önerisi olarak gelir (Uygula / Vazgeç / Geri al).
     */
    async meetingEnhance(meetingId: unknown, templateId: unknown, language: unknown, thread?: unknown): Promise<{ ok: boolean; requestId?: string; error?: string; needsAuto?: boolean }> {
      const root = ctx.originRoot();
      if (!root || typeof meetingId !== "string") return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      const lang = language === "en" ? "en" : "tr";
      const labels = meetingLabels(lang);
      const store = new NodeStore(root);
      const activity = new AiActivity(root);
      let requestId: string | undefined;
      try {
        const note = await store.read(meetingId);
        if (!note.meeting || note.meeting.folder || note.locked || note.sealed || isLockedBody(note.body)) return { ok: false, error: ctx.text("ai.badRequest") };
        const prefs = await readPrefs(root);
        const templates = [...parseTemplates(prefs.colloquiumTemplates), ...MEETING_TEMPLATES];
        const template = templates.find((t) => t.id === (typeof templateId === "string" && templateId ? templateId : note.meeting!.template)) ?? MEETING_TEMPLATES[0];
        let transcript = "";
        if (note.meeting.transcript) {
          try {
            transcript = transcriptText((await store.read(note.meeting.transcript)).body);
          } catch {
            // döküm yok: yalnızca notlardan toparlanır
          }
        }
        const people = (note.meeting.attendees ?? []).map(personTitle);
        const req = await activity.createRequest({
          provider: "gemini",
          label: `🎙️ ${labels.enhanced}`,
          instruction: `${labels.enhanced}: ${note.title}`,
          nodeId: note.id,
          nodeTitle: note.title,
          language: lang,
          preview: true,
          thread: typeof thread === "string" ? thread : undefined,
        });
        requestId = req.id;
        await activity.takeRequest(req.id, "gemini");
        const { text, model } = await geminiGenerate({
          apiKey: key,
          models: await modelOrder(key),
          parts: [
            {
              text: enhancePrompt({
                title: note.title,
                start: note.meeting.start,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                people,
                notes: userNotes(note.body),
                transcript,
                template,
                language: lang,
                terms: parseTerms(prefs.onomasticon),
              }),
            },
          ],
          schema: ENHANCE_SCHEMA,
          temperature: 0.3,
          api: ctx.api,
        });
        if (model !== ctx.settings().geminiModel) await ctx.save({ geminiModel: model });
        const result = parseEnhanceResult(text);
        if (!result) throw new AgentError("busy", "empty_reply");
        // Not bu arada değiştiyse öneri "eski" sayılır; güncel hâli üzerine kurulur.
        const current = await store.read(note.id);
        await activity.addProposal(req.id, {
          kind: "update",
          nodeId: current.id,
          title: current.title,
          before: current.body,
          after: composeEnhancedBody(current.body, result, { title: labels.enhanced, actions: labels.actions }),
          baseRevision: current.revision,
        });
        for (const a of result.actions.slice(0, 12)) {
          const m = a.due ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(a.due) : null;
          const due = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
          await activity.addReminderProposal(req.id, { title: a.text, notes: a.owner ? `${a.owner} · ${note.title}` : note.title, due, allDay: due !== null || undefined, nodeId: note.id }, a.due ?? "");
        }
        if (result.email) {
          const to = (note.meeting.attendees ?? []).map((p) => p.email).filter((e): e is string => !!e);
          await activity.attachEmail(req.id, { to, subject: result.email.subject, body: result.email.body });
        }
        await activity.completeRequest(req.id, lang === "en" ? "Your meeting note is ready. Check the preview and apply it; action items can become reminders and a follow-up email draft is below." : "Toplantı notun hazır. Önizlemeye bakıp uygula; yapılacaklar hatırlatıcı olabilir, takip e-postası taslağı aşağıda.", false, "gemini");
        return { ok: true, requestId: req.id };
      } catch (err) {
        if (requestId) await activity.completeRequest(requestId, describe(err), true, "gemini").catch(() => undefined);
        return { ok: false, error: describe(err), ...(requestId ? { requestId } : {}) };
      }
    },

    /**
     * İçe aktarılan ses dosyası için Gemini dosya alanına yükleme (satır içi sınırını aşan dosyalar); küçük dosyada
     * `ref` null döner ve her aralıkta dosya satır içi gönderilir.
     */
    async meetingAudioRef(rel: unknown): Promise<{ ok: boolean; ref?: { uri: string; name: string; mime: string } | null; error?: string; needsAuto?: boolean }> {
      const root = ctx.originRoot();
      if (!root || typeof rel !== "string") return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      const mime = AUDIO_MIME[path.extname(rel).toLowerCase()];
      if (!mime) return { ok: false, error: ctx.text("ai.badRequest") };
      try {
        const store = new NodeStore(root);
        const data = new Uint8Array(await readFile(store.abs(rel)));
        if (data.length <= 14 * 1024 * 1024) return { ok: true, ref: null };
        if (data.length > 1900 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
        return { ok: true, ref: await uploadGeminiFile({ apiKey: key, data, mime, name: path.basename(rel), api: ctx.api }) };
      } catch (err) {
        return { ok: false, error: describe(err) };
      }
    },

    /** İçe aktarılan ses dosyasının bir zaman aralığını yazıya döker ve dökümün sonuna ekler. */
    async meetingRange(
      meetingId: unknown,
      rel: unknown,
      ref: unknown,
      fromSec: unknown,
      toSec: unknown,
    ): Promise<{ ok: boolean; end?: boolean; error?: string; needsAuto?: boolean; quota?: boolean }> {
      const root = ctx.originRoot();
      if (!root || typeof meetingId !== "string" || typeof rel !== "string" || typeof fromSec !== "number" || typeof toSec !== "number" || toSec <= fromSec) return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      const store = new NodeStore(root);
      const labels = meetingLabels(ctx.lang());
      try {
        const mime = AUDIO_MIME[path.extname(rel).toLowerCase()];
        if (!mime) return { ok: false, error: ctx.text("ai.badRequest") };
        const r = ref && typeof ref === "object" ? (ref as { uri?: unknown; mime?: unknown }) : null;
        let audio: GeminiPart;
        if (r && typeof r.uri === "string") audio = { file_data: { mime_type: typeof r.mime === "string" ? r.mime : mime, file_uri: r.uri } };
        else {
          const data = new Uint8Array(await readFile(store.abs(rel)));
          if (data.length > 18 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
          audio = { inline_data: { mime_type: mime, data: Buffer.from(data).toString("base64") } };
        }
        const note = await store.read(meetingId);
        const tr = await transcriptOf(store, meetingId, labels.transcript);
        const prefs = await readPrefs(root);
        const { text } = await geminiGenerate({
          apiKey: key,
          models: await modelOrder(key),
          parts: [audio, { text: rangePrompt({ fromSec, toSec, terms: parseTerms(prefs.onomasticon), people: (note.meeting?.attendees ?? []).map(personTitle) }) }],
          api: ctx.api,
        });
        if (!text.trim() || AUDIO_END.test(text)) return { ok: true, end: true };
        if (SILENCE.test(text)) return { ok: true, end: false };
        const body = normalizeSegmentText(text, 0);
        await editBody(store, tr.id, (b) => `${b.replace(/\s*$/, "")}\n\n${body}\n`);
        return { ok: true, end: false };
      } catch (err) {
        return { ok: false, error: describe(err), quota: err instanceof AgentError && err.kind === "quota" };
      }
    },

    async meetingReleaseRef(name: unknown): Promise<void> {
      const key = await ctx.key.read();
      if (key && typeof name === "string" && /^files\/[\w-]+$/.test(name)) await deleteGeminiFile({ apiKey: key, name, api: ctx.api });
    },

    /** Prodromos: yaklaşan toplantı için yerel notlardan kısa hazırlık notu (yalnızca kullanıcı isteyince). */
    async meetingBrief(input: unknown): Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean }> {
      const i = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      if (typeof i.title !== "string" || typeof i.context !== "string") return { ok: false, error: ctx.text("ai.badRequest") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      try {
        const { text } = await geminiGenerate({
          apiKey: key,
          models: await modelOrder(key),
          parts: [
            {
              text: briefPrompt({
                title: i.title.slice(0, 300),
                when: typeof i.when === "string" ? i.when.slice(0, 100) : "",
                people: Array.isArray(i.people) ? i.people.filter((p): p is string => typeof p === "string").slice(0, 50) : [],
                context: i.context.slice(0, 300_000),
                language: i.language === "en" ? "en" : "tr",
              }),
            },
          ],
          temperature: 0.3,
          api: ctx.api,
        });
        return { ok: true, text };
      } catch (err) {
        return { ok: false, error: describe(err) };
      }
    },

    /** Grapheus: dikte edilen sesi yazılacak metne çevirir (Onomasticon terimleriyle; istenirse hafifçe temizler). */
    async dictate(data: unknown, mime: unknown, clean: unknown): Promise<{ ok: boolean; text?: string; error?: string; needsAuto?: boolean; quota?: boolean }> {
      const root = ctx.originRoot();
      if (typeof data !== "string" || typeof mime !== "string" || !/^audio\/[\w.+-]+(;.*)?$/.test(mime)) return { ok: false, error: ctx.text("ai.badRequest") };
      if (data.length > 12 * 1024 * 1024) return { ok: false, error: ctx.text("ai.audioTooLarge") };
      const key = await ctx.key.read();
      if (!key || !ctx.settings().autoMode) return { ok: false, needsAuto: true };
      try {
        const prefs = root ? await readPrefs(root) : {};
        const { text } = await geminiGenerate({
          apiKey: key,
          models: fastGeminiModels(await modelOrder(key)),
          parts: [{ inline_data: { mime_type: mime.split(";")[0], data } }, { text: dictationPrompt({ terms: parseTerms((prefs as Record<string, unknown>).onomasticon), clean: clean !== false }) }],
          temperature: 0.1,
          api: ctx.api,
          // Kısa bir dikte birkaç saniyede çevrilir; takılan model beklenmez, sıradaki denenir.
          timeoutMs: DICTATION_TIMEOUT_MS,
        });
        return { ok: true, text: text.replace(/^"|"$/g, "").trim() };
      } catch (err) {
        return { ok: false, error: describe(err), quota: err instanceof AgentError && err.kind === "quota" };
      }
    },
  };
}
