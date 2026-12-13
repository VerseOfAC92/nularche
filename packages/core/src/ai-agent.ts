// Nularche AI otomatik modu: Nularche AI isteğini, kullanıcının kendi (ücretsiz) Gemini API anahtarıyla
// arka planda işler. Gemini, notları aşağıdaki araçlarla okur ve düzenler; her düzenlemeden önce geri
// alma kopyası alınır ve sonuç, isteğin cevabı olarak Nularche AI penceresinde görünür.

import { ReminderStore } from "./reminders.ts";
import { AiActivity, REPLY_LANGUAGE_NAME, type AiRequest, type ReplyLanguage } from "./ai-activity.ts";
import { appendedBody, NodeError, NodeStore, SHADOW, type NodeMeta } from "./node-store.ts";
import { AiMemory, MEMORY_CATEGORIES } from "./ai-memory.ts";
import type { SemanticIndex } from "./semantic-index.ts";
import { rearrangeBlocks, splitBlocks, type BlockItem } from "./blocks.ts";

/** Bu uzunluğun üstündeki notlar baştan yazılmaz; numaralı bloklar olarak gösterilir ve rearrange_node ile düzenlenir. */
export const LONG_NOTE_CHARS = 20_000;

const numbered = (body: string) =>
  splitBlocks(body)
    .map((b, i) => `[${i}]\n${b}`)
    .join("\n\n");

/** Gemini API kökü; testlerde sahte bir sunucu verilebilir (`api` seçeneği). */
export const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
export const AUTO_CLIENT = "nularche-auto (Gemini)";

type Fetch = typeof fetch;

/** Hata anlatımları: kullanıcıya isteğin (ya da arayüzün) dilinde gösterilir. */
const AGENT_TEXT = {
  request_timeout: { tr: () => "İstek süre sınırını aştı.", en: () => "The request ran out of time." },
  call_timeout: { tr: (v: V) => `Gemini ${v.min} dakika içinde yanıt vermedi.`, en: (v: V) => `Gemini did not answer within ${v.min} minutes.` },
  network: {
    tr: (v: V) => `Gemini'ye ulaşılamadı (${v.detail}). İnternet bağlantınızı kontrol edin.`,
    en: (v: V) => `Gemini could not be reached (${v.detail}). Check your internet connection.`,
  },
  key_invalid: { tr: () => "Gemini API anahtarı geçersiz. Ayarlar → Yapay zekâ bölümünden yeni bir anahtar girin.", en: () => "The Gemini API key is invalid. Enter a new key under Settings → AI." },
  key_rejected: {
    tr: () => "Gemini API anahtarı reddedildi. Anahtarın doğru olduğunu ve Generative Language API'nin açık olduğunu kontrol edin.",
    en: () => "The Gemini API key was rejected. Check that the key is correct and the Generative Language API is enabled.",
  },
  quota: {
    tr: () => "Gemini ücretsiz kotası şimdilik doldu. Bir süre sonra tekrar deneyin (günlük kota gece Pasifik saatiyle sıfırlanır).",
    en: () => "The free Gemini quota is used up for now. Try again later (the daily quota resets at midnight Pacific time).",
  },
  model_unavailable: { tr: (v: V) => `Model kullanılamıyor: ${v.detail}`, en: (v: V) => `Model unavailable: ${v.detail}` },
  busy: { tr: (v: V) => `Geçici Gemini hatası (${v.status}): ${v.detail}`, en: (v: V) => `Temporary Gemini error (${v.status}): ${v.detail}` },
  error: { tr: (v: V) => `Gemini hatası (${v.status}): ${v.detail}`, en: (v: V) => `Gemini error (${v.status}): ${v.detail}` },
  no_models_for_key: { tr: () => "Bu anahtarla kullanılabilen bir Gemini modeli bulunamadı.", en: () => "No Gemini model is available with this key." },
  no_reply: { tr: (v: V) => `Cevap üretilmedi (${v.detail}).`, en: (v: V) => `No answer was produced (${v.detail}).` },
  empty_reply: { tr: () => "Boş cevap döndü.", en: () => "The answer was empty." },
  too_many_steps: { tr: () => "İstek çok fazla adım gerektirdi; daha küçük parçalara bölmeyi deneyin.", en: () => "The request needed too many steps; try splitting it into smaller parts." },
  no_models: { tr: () => "Kullanılabilir Gemini modeli yok. Ayarlar'da anahtarı yeniden kaydedin.", en: () => "No Gemini model is available. Save the key again in Settings." },
  cancelled: { tr: () => "İptal edildi.", en: () => "Cancelled." },
  deadline: {
    tr: (v: V) => `Gemini ${v.min} dakika içinde isteği bitiremedi${v.tried ? ` (${v.tried})` : ""}. İsteği daha küçük parçalara bölüp tekrar deneyin.`,
    en: (v: V) => `Gemini could not finish the request within ${v.min} minutes${v.tried ? ` (${v.tried})` : ""}. Split it into smaller parts and try again.`,
  },
  offline: { tr: () => "Gemini'ye ulaşılamadı. İnternet bağlantınızı kontrol edip “Tekrar dene”ye basın.", en: () => "Gemini could not be reached. Check your internet connection and press “Retry”." },
  all_quota: {
    tr: (v: V) => `Tüm Gemini modellerinin ücretsiz kotası şimdilik dolu (${v.tried}). Bir süre sonra “Tekrar dene”ye basın; günlük kota gece Pasifik saatiyle sıfırlanır.`,
    en: (v: V) => `The free quota of every Gemini model is used up for now (${v.tried}). Press “Retry” later; the daily quota resets at midnight Pacific time.`,
  },
  all_failed: {
    tr: (v: V) => `Tüm Gemini modelleri denendi ama şu an yanıt alınamadı: ${v.tried}. Birkaç dakika sonra “Tekrar dene”ye basın.`,
    en: (v: V) => `Every Gemini model was tried but none answered right now: ${v.tried}. Press “Retry” in a few minutes.`,
  },
} satisfies Record<string, { tr: (v: V) => string; en: (v: V) => string }>;
type V = Record<string, string | number>;
export type AgentErrorCode = keyof typeof AGENT_TEXT;

/** Denenen modellerin durumu (ör. "a (kota dolu)"): hata metninde isteğin dilinde gösterilir. */
const TRIED_LABEL: Record<"quota" | "model" | "network" | "timeout" | "busy", { tr: string; en: string }> = {
  quota: { tr: "kota dolu", en: "quota used up" },
  model: { tr: "kullanılamıyor", en: "unavailable" },
  network: { tr: "bağlantı yok", en: "no connection" },
  timeout: { tr: "yanıt vermedi", en: "no answer" },
  busy: { tr: "yoğun", en: "busy" },
};

export class AgentError extends Error {
  /** busy: geçici yoğunluk/sunucu hatası; quota: kota; model: model bulunamadı/desteklenmiyor; timeout: yanıt gelmedi. */
  readonly kind: "auth" | "quota" | "network" | "model" | "busy" | "timeout" | "other";
  readonly code: AgentErrorCode;
  readonly vars: V;
  constructor(kind: AgentError["kind"], code: AgentErrorCode, vars: V = {}) {
    super(AGENT_TEXT[code].tr(vars));
    this.kind = kind;
    this.code = code;
    this.vars = vars;
  }
  /** Kullanıcıya gösterilecek metin, verilen dilde. */
  text(lang: ReplyLanguage): string {
    return AGENT_TEXT[this.code][lang](this.vars);
  }
}

/** Tek bir Gemini çağrısının üst süresi: yanıt vermeyen bağlantı isteği (ve arkasındaki sırayı) sonsuza dek bekletmesin. */
export const CALL_TIMEOUT_MS = 180_000;
/** Bir isteğin tüm model denemeleriyle birlikte üst süresi. */
export const REQUEST_DEADLINE_MS = 8 * 60_000;

async function call(fetchImpl: Fetch, api: string, apiKey: string, path: string, body?: unknown, signal?: AbortSignal, timeoutMs = CALL_TIMEOUT_MS): Promise<any> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  let data: any;
  try {
    res = await fetchImpl(`${api}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-goog-api-key": apiKey, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort,
    });
    data = await res.json().catch((err) => {
      if (abort.aborted) throw err;
      return {};
    });
  } catch (err) {
    if (signal?.aborted) throw new AgentError("timeout", "request_timeout");
    if (timeout.aborted) throw new AgentError("timeout", "call_timeout", { min: Math.max(1, Math.round(timeoutMs / 60_000)) });
    throw new AgentError("network", "network", { detail: (err as Error).message });
  }
  if (res.ok) return data;
  const msg: string = data?.error?.message ?? res.statusText;
  if (res.status === 400 && /api key/i.test(msg)) throw new AgentError("auth", "key_invalid");
  if (res.status === 401 || res.status === 403) throw new AgentError("auth", "key_rejected");
  if (res.status === 429) throw new AgentError("quota", "quota");
  if (res.status === 404 || (res.status === 400 && /model|not supported|not found/i.test(msg))) throw new AgentError("model", "model_unavailable", { detail: msg });
  if (res.status >= 500) throw new AgentError("busy", "busy", { status: res.status, detail: msg });
  throw new AgentError("other", "error", { status: res.status, detail: msg });
}

interface GeminiModel {
  name: string;
  supportedGenerationMethods?: string[];
}

/**
 * Anahtarla kullanılabilen modelleri deneme sırasına dizer: önce kararlı Flash modelleri (yeniden eskiye),
 * sonra Flash-Lite (yeniden eskiye), sonra diğerleri. Bir model yoğun ya da kullanılamaz olduğunda
 * sıradaki denenir.
 */
export function rankGeminiModels(models: GeminiModel[]): string[] {
  const usable = models
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /^gemini-/.test(n) && !/(preview|exp|tts|image|live|embedding|audio|learnlm|thinking|computer)/.test(n));
  const version = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  const tier = (n: string) => (/flash-lite/.test(n) ? 1 : /flash/.test(n) ? 2 : 0);
  const pinned = (n: string) => (/-\d{3}$/.test(n) ? 1 : 0); // sürüm sabitlenmiş adlar (ör. -001) takma adlardan sonra
  return [...new Set(usable)].sort((a, b) => tier(b) - tier(a) || version(b) - version(a) || pinned(a) - pinned(b) || a.localeCompare(b));
}

/**
 * Kısa ve hız isteyen işler (ör. Grapheus diktesi) için deneme sırası: önce en yeni iki "flash-lite" model (düşünme
 * adımı olmadığından birkaç saniyede cevap verirler), sonra kullanıcının sırasındaki diğer modeller; en çok `max` model.
 */
export function fastGeminiModels(order: string[], max = 3): string[] {
  const lite = order.filter((m) => /flash-lite/.test(m)).slice(0, 2);
  return [...lite, ...order.filter((m) => !lite.includes(m))].slice(0, max);
}

export function pickGeminiModel(models: GeminiModel[]): string | null {
  return rankGeminiModels(models)[0] ?? null;
}

/** Anahtarı doğrular ve modelleri deneme sırasıyla döndürür. */
export async function checkGeminiKey(apiKey: string, fetchImpl: Fetch = fetch, api = GEMINI_API): Promise<{ model: string; models: string[] }> {
  const data = await call(fetchImpl, api, apiKey, "models?pageSize=200");
  const models = rankGeminiModels(data.models ?? []);
  if (!models.length) throw new AgentError("model", "no_models_for_key");
  return { model: models[0], models };
}

const TOOLS = [
  {
    name: "list_nodes",
    description:
      "Node'ların (sayfaların) başlık, yol ve id'lerini listeler. parent_node_id='root' Arche'leri, bir id o Node'un alt Node'larını verir.",
    parameters: { type: "object", properties: { parent_node_id: { type: "string" } } },
  },
  {
    name: "read_node",
    description: "Bir Node'un Markdown içeriğini ve düzenleme için gereken revision değerini döndürür.",
    parameters: { type: "object", properties: { node: { type: "string", description: "Node id'si" } }, required: ["node"] },
  },
  {
    name: "search_nodes",
    description: "Başlık ve içerikte tam metin arama yapar; kısa parçacıklar döndürür.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "update_node",
    description: "Node'un içeriğini tamamen değiştirir ve/veya başlığını yeniler. base_revision olarak read_node'dan aldığın revision'ı ver.",
    parameters: {
      type: "object",
      properties: {
        node: { type: "string" },
        body: { type: "string", description: "Yeni tam Markdown içerik" },
        title: { type: "string" },
        base_revision: { type: "string" },
      },
      required: ["node"],
    },
  },
  {
    name: "rearrange_node",
    description:
      "Uzun bir notu baştan yazmadan yeniden düzenler: not boş satırlarla ayrılmış numaralı bloklardan oluşur (read_node ya da istekteki [n] numaraları). items sırasıyla yeni notu kurar: {block: n} mevcut bloğu olduğu gibi yerleştirir, {text: \"...\"} yeni metin (ör. '## Image' başlığı) ekler. Her blok en fazla bir kez kullanılır; yerleştirilmeyen her blok drop içinde açıkça listelenmelidir. Gruplama, sıralama ve başlık ekleme için bunu kullan.",
    parameters: {
      type: "object",
      properties: {
        node: { type: "string" },
        base_revision: { type: "string" },
        items: {
          type: "array",
          items: { type: "object", properties: { block: { type: "integer" }, text: { type: "string" } } },
        },
        drop: { type: "array", items: { type: "integer" }, description: "Kullanıcı silinmesini istediyse kaldırılacak blok numaraları" },
      },
      required: ["node", "items"],
    },
  },
  {
    name: "append_to_node",
    description: "Node'un sonuna Markdown metin ekler.",
    parameters: {
      type: "object",
      properties: { node: { type: "string" }, text: { type: "string" }, base_revision: { type: "string" } },
      required: ["node", "text"],
    },
  },
  {
    name: "create_node",
    description: "Yeni Node oluşturur. parent_node_id: üst Node id'si, kök için 'root', gelen kutusu için 'shadow'.",
    parameters: {
      type: "object",
      properties: { title: { type: "string" }, body: { type: "string" }, parent_node_id: { type: "string" } },
      required: ["title"],
    },
  },
];

/** Hypomnema araçları: hafızada arama ve kullanıcının onayına sunulan yeni kayıt. */
const MEMORY_TOOLS = [
  {
    name: "recall_memory",
    description: "Kullanıcının onayladığı hafızada (Hypomnema) arama yapar: tercihler, projeler, kişiler, kimlik bilgileri.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "propose_memory",
    description:
      "Kullanıcı hakkında ileride işe yarayacak kalıcı bir bilgiyi hafızaya eklemeyi önerir; kullanıcı onaylarsa kaydedilir. Kısa ve tek bir gerçek olsun.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" }, category: { type: "string", enum: [...MEMORY_CATEGORIES] } },
      required: ["text"],
    },
  },
];

/** Mnemon hatırlatıcıları: listeleme ve (önizleme modunda öneri olarak) oluşturma. */
const REMINDER_TOOLS = [
  {
    name: "list_reminders",
    description: "Kullanıcının hatırlatıcılarını (Mnemon) listeler: başlık, zaman (yerel saat), tekrar, bağlı not, tamamlandı mı.",
    parameters: { type: "object", properties: { include_done: { type: "boolean" } } },
  },
  {
    name: "create_reminder",
    description:
      "Kullanıcı için hatırlatıcı oluşturur (ör. 'yarın 9'da raporu hatırlat'). Önizleme modunda öneri olur; kullanıcı onaylarsa eklenir. when: yerel saatle 'YYYY-MM-DDTHH:MM' ya da yalnızca gün için 'YYYY-MM-DD'; tarihsiz hatırlatıcıda boş bırak. Göreli zamanları (yarın, cuma, 2 saat sonra) sistemdeki şu anki tarihe göre hesapla.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        when: { type: "string" },
        repeat: { type: "string", enum: ["daily", "weekly", "monthly", "yearly"] },
        notes: { type: "string" },
        node: { type: "string", description: "Bağlanacak Node id (isteğe bağlı; ör. açık not)." },
      },
      required: ["title"],
    },
  },
];

/** "YYYY-MM-DD" ya da "YYYY-MM-DDTHH:MM" (yerel saat). Geçersizse undefined; boşsa null. */
function parseWhen(v: unknown): { due: number | null; allDay: boolean } | undefined {
  if (v === undefined || v === null || v === "") return { due: null, allDay: false };
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(v).trim());
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0, 0, 0);
  return Number.isFinite(d.getTime()) ? { due: d.getTime(), allDay: !m[4] } : undefined;
}

/** Yerel saat damgası: "2026-12-05 21:30 (cumartesi)". */
function localStamp(ms: number, lang: "tr" | "en" = "tr"): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = d.toLocaleDateString(lang === "en" ? "en-GB" : "tr-TR", { weekday: "long" });
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${day})`;
}

/** Anlam bazlı arama aracı (embedding dizini varsa). */
const SEMANTIC_TOOLS = [
  {
    name: "semantic_search",
    description:
      "Notlarda anlam bazlı arama yapar: sözcükler birebir geçmese de konuyla ilgili parçaları bulur (ör. 'geçen ay yazdığım bütçe fikirleri'). Kesin sözcük için search_nodes, konu/fikir için bunu kullan.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
];

const SYSTEM = [
  "Sen Nularche AI'sın: kullanıcının Nularche not uygulamasındaki notları (Node'lar) üzerinde çalışan bir asistansın.",
  "Kullanıcının isteğini araçları kullanarak yerine getir. Bir Node'u değiştirirken update_node'a güncel revision'ı base_revision olarak ver; çakışma olursa read_node ile yeniden oku.",
  "Önce isteğin niyetini belirle. Kullanıcı açıkça bir değişiklik (düzenle, yeniden yaz, düzelt, ekle, sil, grupla, sırala, çevir ve nota yaz, oluştur…) istemiyorsa — soru, özet, analiz, açıklama, kontrol, fikir ya da öneri istiyorsa — hiçbir notu değiştirme ve yeni not oluşturma; yalnızca cevabı yaz. Emin değilsen değiştirme; cevabında ne yapabileceğini öner.",
  "İçerik uydurma; teknik bilgileri değiştirme, yalnızca isteneni yap. Markdown biçimini koru ve düzgün kullan.",
  "İş bitince araç çağırmadan, kullanıcıya kısa ve net bir cevap yaz: ne yaptığını ya da sorunun cevabını. Bu cevap Nularche AI penceresinde gösterilir.",
].join("\n");

/** Cevap dili: kullanıcının arayüz dili (eski isteklerde Türkçe). Not içeriğinin dili istek gerektirmedikçe değişmez. */
const replyLanguageRule = (req: AiRequest) =>
  `Write your final reply to the user in ${REPLY_LANGUAGE_NAME[req.language ?? "tr"]}. Do not change the language of the notes unless the request asks for it.`;

const WRITE_TOOLS = new Set(["update_node", "rearrange_node", "append_to_node", "create_node", "create_reminder"]);
const PREVIEW_RULE =
  "Not değiştiren araçlar değişikliği hemen uygulamaz: değişiklik kullanıcıya önizleme olarak gösterilir, kullanıcı onaylarsa uygulanır. Cevabında değişikliği önerdiğini ve önizlemeden onaylayabileceğini kısaca söyle; 'yaptım' ya da 'değiştirdim' deme.";
const MEMORY_RULE =
  "Hypomnema, kullanıcının onayladığı hafızadır. Kullanıcı hakkında ileride işe yarayacak kalıcı bir bilgi (tercih, proje, kişi, kimlik) öğrenirsen propose_memory ile öner; kullanıcı onaylarsa kaydedilir. Geçici ayrıntıları, not içeriklerini, parolaları ve gizli bilgileri önerme. Kullanıcının geçmişine ya da tercihlerine dair bir şey gerekirse recall_memory ile ara.";
const VOICE_RULE = "Cevabın sesli okunacak: kısa ve doğal konuşma cümleleri kur, Markdown, liste ve emoji kullanma.";
const READ_ONLY_RULE = "Bu istek yalnızca cevap istiyor: notları değiştirecek araçların yok; yalnızca oku ve cevap yaz.";

const summary = (m: NodeMeta) => ({ id: m.id, title: m.title, path: m.path, parent_node_id: m.parentNodeId });

const PREVIEW_NOTE = "Önizleme olarak kullanıcıya gösterildi; kullanıcı onaylarsa uygulanacak. Henüz uygulanmadı.";

/** Önizleme modunda not değiştiren araçlar: değişiklik hesaplanır ve öneri olarak kaydedilir, not değişmez. */
async function stageTool(store: NodeStore, activity: AiActivity, requestId: string, name: string, args: Record<string, any>): Promise<unknown> {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  if (name === "create_node") {
    const parent = args.parent_node_id === "root" ? null : args.parent_node_id === "shadow" || !args.parent_node_id ? "shadow" : String(args.parent_node_id);
    const p = await activity.addProposal(requestId, { kind: "create", title: String(args.title ?? "").trim() || "Adsız", parentNodeId: parent, before: "", after: str(args.body) ?? "" });
    return { proposed: true, proposal_id: p.id, note: PREVIEW_NOTE };
  }
  const id = String(args.node);
  const current = await store.read(id);
  if (current.locked) throw new NodeError("invalid", "ai_note_locked");
  // Aynı turda daha önce önerilen hâl: ikinci düzenleme onun üzerine yapılır.
  const pending = await activity.pendingProposal(requestId, current.id);
  const base = pending?.after ?? current.body;
  if (pending === null && args.base_revision && args.base_revision !== current.revision) throw new NodeError("conflict", "ai_note_changed");
  let after = base;
  let kind: "update" | "append" | "rearrange" = "update";
  let newTitle: string | undefined;
  if (name === "update_node") {
    after = str(args.body) ?? base;
    const t = str(args.title)?.trim();
    if (t && t !== current.title) newTitle = t;
  } else if (name === "append_to_node") {
    after = appendedBody(base, String(args.text ?? ""));
    kind = "append";
  } else if (name === "rearrange_node") {
    const built = rearrangeBlocks(splitBlocks(base), (Array.isArray(args.items) ? args.items : []) as BlockItem[], (Array.isArray(args.drop) ? args.drop : []).map(Number));
    if ("error" in built) throw new NodeError("invalid", "ai_rearrange", { detail: built.error });
    after = built.body;
    kind = "rearrange";
  } else throw new NodeError("invalid", "unknown_tool", { name });
  if (after === base && !newTitle) return { unchanged: true, note: "Değişiklik yok." };
  const p = await activity.addProposal(requestId, { kind, nodeId: current.id, title: current.title, newTitle, before: current.body, after, baseRevision: current.revision });
  return { proposed: true, proposal_id: p.id, ...summary(current), note: PREVIEW_NOTE };
}

async function runTool(
  store: NodeStore,
  activity: AiActivity,
  requestId: string,
  name: string,
  args: Record<string, any>,
  memory?: AiMemory,
  preview?: boolean,
  semantic?: SemanticIndex,
): Promise<unknown> {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  if (name === "create_reminder") {
    const when = parseWhen(args.when);
    if (!when) return { error: "when 'YYYY-MM-DD' ya da 'YYYY-MM-DDTHH:MM' biçiminde olmalı (yerel saat)." };
    const repeat = ["daily", "weekly", "monthly", "yearly"].includes(args.repeat) ? args.repeat : undefined;
    const node = str(args.node) && /^[\w-]{1,128}$/.test(args.node) ? (args.node as string) : undefined;
    const reminder = { title: String(args.title ?? "").replace(/\s+/g, " ").trim().slice(0, 300), notes: str(args.notes)?.slice(0, 4000) || undefined, due: when.due, ...(when.allDay ? { allDay: true } : {}), ...(repeat && when.due !== null ? { repeat } : {}), ...(node ? { nodeId: node } : {}) };
    if (!reminder.title) return { error: "title boş olamaz." };
    const stamp = when.due === null ? "" : when.allDay ? localStamp(when.due).replace(/ \d{2}:\d{2}/, "") : localStamp(when.due);
    const summary = `${reminder.title}${stamp ? ` — ${stamp}` : ""}${repeat ? ` (${repeat})` : ""}`;
    if (preview) {
      const p = await activity.addReminderProposal(requestId, reminder, summary);
      return { proposed: true, id: p.id, summary, note: "Kullanıcıya önizleme olarak gösterildi; onaylarsa eklenecek." };
    }
    const r = await new ReminderStore(store.root).add(reminder);
    return { created: true, id: r.id, summary };
  }
  if (preview && WRITE_TOOLS.has(name)) return stageTool(store, activity, requestId, name, args);
  switch (name) {
    case "list_reminders": {
      const list = await new ReminderStore(store.root).list();
      return {
        reminders: list
          .filter((r) => args.include_done === true || !r.done)
          .slice(0, 100)
          .map((r) => ({ title: r.title, when: r.due === null ? null : localStamp(r.due), allDay: !!r.allDay, repeat: r.repeat ?? null, node: r.nodeId ?? null, done: r.done })),
      };
    }
    case "semantic_search": {
      if (!semantic) return { results: [], note: "Anlam bazlı arama kullanılamıyor; search_nodes kullan." };
      const { hits, pending } = await semantic.search(store, String(args.query ?? ""), 8);
      return { results: hits, ...(pending ? { note: `Dizin henüz tamamlanmadı (${pending} not sırada); search_nodes ile de ara.` } : {}) };
    }
    case "recall_memory":
      return { entries: memory ? (await memory.search(String(args.query ?? ""), 8)).map((e) => ({ text: e.text, category: e.category })) : [] };
    case "propose_memory": {
      const m = await activity.addMemoryProposal(requestId, String(args.text ?? ""), MEMORY_CATEGORIES.includes(args.category) ? args.category : "notes");
      return { proposed: true, id: m.id, note: "Kullanıcıya soruldu; onaylarsa hafızaya eklenecek." };
    }
    case "list_nodes": {
      let all = await store.list();
      if (args.parent_node_id === "root") all = all.filter((m) => m.archeId === m.id);
      else if (args.parent_node_id) all = all.filter((m) => m.parentNodeId === args.parent_node_id);
      return { nodes: all.slice(0, 200).map(summary), total: all.length };
    }
    case "read_node": {
      const n = await store.read(String(args.node));
      if (n.locked) return { ...summary(n), locked: true, body: "", note: "Bu not kilitli; içeriği okunamaz." };
      const pending = preview ? await activity.pendingProposal(requestId, n.id) : null;
      if (pending) return { ...summary(n), revision: n.revision, tags: n.tags, body: pending.after, note: "Bu turda önerdiğin (henüz uygulanmamış) hâl." };
      if (n.body.length > LONG_NOTE_CHARS)
        return { ...summary(n), revision: n.revision, tags: n.tags, long: true, note: "Uzun not: [n] numaralı bloklar olarak gösterildi; düzenlemek için rearrange_node kullan.", blocks: numbered(n.body) };
      return { ...summary(n), revision: n.revision, tags: n.tags, body: n.body };
    }
    case "rearrange_node": {
      const id = String(args.node);
      const items = (Array.isArray(args.items) ? args.items : []) as BlockItem[];
      const drop = (Array.isArray(args.drop) ? args.drop : []).map(Number);
      const current = await store.read(id);
      if (args.base_revision && args.base_revision !== current.revision)
        throw new NodeError("conflict", "ai_note_changed");
      const built = rearrangeBlocks(splitBlocks(current.body), items, drop);
      if ("error" in built) throw new NodeError("invalid", "ai_rearrange", { detail: built.error });
      const n = await activity.editWithSnapshot(store, id, () => store.update(id, { body: built.body, baseRevision: current.revision }), requestId);
      return { ...summary(n), revision: n.revision, blocks: splitBlocks(n.body).length };
    }
    case "search_nodes":
      return { results: await store.search(String(args.query ?? ""), 10) };
    case "update_node": {
      const n = await activity.editWithSnapshot(
        store,
        String(args.node),
        () => store.update(String(args.node), { body: str(args.body), title: str(args.title), baseRevision: str(args.base_revision) }),
        requestId,
      );
      return { ...summary(n), revision: n.revision };
    }
    case "append_to_node": {
      const n = await activity.editWithSnapshot(
        store,
        String(args.node),
        () => store.append(String(args.node), String(args.text ?? ""), str(args.base_revision)),
        requestId,
      );
      return { ...summary(n), revision: n.revision };
    }
    case "create_node": {
      const parent =
        args.parent_node_id === "root" ? null : args.parent_node_id === "shadow" || !args.parent_node_id ? SHADOW : String(args.parent_node_id);
      const n = await store.create({ title: String(args.title ?? "Adsız"), body: str(args.body), parentNodeId: parent });
      return { ...summary(n), revision: n.revision };
    }
  }
  throw new NodeError("invalid", "unknown_tool", { name });
}

export interface AgentOptions {
  store: NodeStore;
  activity: AiActivity;
  requestId: string;
  apiKey: string;
  /** Deneme sırasına göre modeller; ilki tercih edilen (en son çalışan) modeldir. */
  models: string[];
  fetchImpl?: Fetch;
  /** Gemini API kökü (varsayılan GEMINI_API). */
  api?: string;
  maxSteps?: number;
  /** Yoğunluk hatasında aynı modeli yeniden denemeden önce bekleme (ms). */
  retryDelayMs?: number;
  /** İsteğin toplam üst süresi (ms); varsayılan REQUEST_DEADLINE_MS. */
  deadlineMs?: number;
  /** Kullanıcı isteği iptal ettiğinde tetiklenir. */
  signal?: AbortSignal;
  /** Hypomnema: kullanıcının onayladığı hafıza (yoksa hafıza araçları da yok). */
  memory?: AiMemory;
  /** Asistanın adı ve kullanıcıya nasıl hitap edeceği (Eidolon ayarları). */
  persona?: { assistantName?: string; userName?: string };
  /** Anlam bazlı arama dizini (embedding modeli varsa). */
  semantic?: SemanticIndex;
}

export interface AgentResult {
  request: AiRequest;
  /** Cevabı veren model (başarısızsa null). */
  model: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function buildIntro(o: AgentOptions, req: AiRequest): Promise<string> {
  const intro: string[] = [`İstek: ${req.instruction}`];
  if (req.nodeId) {
    try {
      const n = await o.store.read(req.nodeId);
      if (n.body.length > LONG_NOTE_CHARS)
        intro.push(
          `İlgili Node: “${n.title}” (id: ${n.id}, revision: ${n.revision})`,
          `Bu not uzun (${n.body.length} karakter). Baştan yazma (update_node ile tüm içeriği gönderme); bloklar aşağıda [n] numaralarıyla. Gruplama, sıralama ya da başlık ekleme için rearrange_node, sona ekleme için append_to_node kullan. Blokların metnini değiştirmeden taşı.`,
          "İçerik (numaralı bloklar):",
          numbered(n.body),
        );
      else intro.push(`İlgili Node: “${n.title}” (id: ${n.id}, revision: ${n.revision})`, "İçerik:", n.body);
    } catch {
      intro.push(`İlgili Node id: ${req.nodeId} (okunamadı)`);
    }
  }
  if (req.selection) intro.push("Kullanıcının seçtiği metin (yalnızca bunun üzerinde çalış):", req.selection);
  return intro.join("\n\n");
}

/** Tek bir modelle konuşmayı yürütür; cevap metnini döndürür ya da AgentError fırlatır. */
/** Ayarlardaki ad ve hitap: tek satır, kısa (istem yalnızca kullanıcının kendi ayarından gelir). */
const personaText = (v: string | undefined) => (v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 40);

/** Sistem istemi: temel kurallar, dil, kişilik, hafıza çekirdeği, önizleme ve ses kuralları. */
export async function systemPrompt(
  o: Pick<AgentOptions, "memory" | "persona">,
  req: Pick<AiRequest, "language" | "readOnly" | "preview" | "voice">,
  /** Sesli konuşmada dil: "auto" kullanıcının konuştuğu dilde (Türkçe ya da İngilizce) cevap verir. */
  languageMode?: "auto" | "tr" | "en",
): Promise<string> {
  const parts = [
    SYSTEM,
    languageMode === "auto"
      ? "The user may speak Turkish or English. Always reply in the language the user just spoke (Turkish or English). Do not change the language of the notes unless the request asks for it."
      : replyLanguageRule({ ...(req as AiRequest), language: languageMode ?? req.language }),
  ];
  const name = personaText(o.persona?.assistantName);
  const user = personaText(o.persona?.userName);
  if (name && name !== "Nularche AI") parts.push(`Kullanıcı sana "${name}" adını verdi; kendinden bu adla söz et.`);
  if (user) parts.push(`Kullanıcıya "${user}" diye hitap et.`);
  if (req.readOnly) parts.push(READ_ONLY_RULE);
  else if (req.preview) parts.push(PREVIEW_RULE);
  if (o.memory) {
    parts.push(MEMORY_RULE);
    const core = await o.memory.core();
    if (core.text) parts.push(`Hypomnema (kullanıcının onayladığı hafıza${core.omitted ? `; ${core.omitted} kayıt daha recall_memory ile aranabilir` : ""}):\n${core.text}`);
  }
  if (req.voice) parts.push(VOICE_RULE);
  // Göreli zamanlar (yarın, cuma) için: hatırlatıcılar ve tarih soruları.
  parts.push(`Şu an (kullanıcının yerel saati): ${localStamp(Date.now())}. Saat dilimi: ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`);
  return parts.join("\n");
}

/** İsteğin kullanabileceği araçlar. */
export function agentTools(o: Pick<AgentOptions, "memory" | "semantic">, req: Pick<AiRequest, "readOnly">) {
  const all = [...TOOLS, ...REMINDER_TOOLS];
  return [...(req.readOnly ? all.filter((t) => !WRITE_TOOLS.has(t.name)) : all), ...(o.memory ? MEMORY_TOOLS : []), ...(o.semantic ? SEMANTIC_TOOLS : [])];
}

/** Tek bir ajan aracını çalıştırır (Live sesli oturumu da aynı araçları kullanır; önizleme modunda düzenlemeler öneridir). */
export function runAgentTool(o: Pick<AgentOptions, "store" | "activity" | "memory" | "semantic">, req: Pick<AiRequest, "id" | "readOnly" | "preview">, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (req.readOnly && WRITE_TOOLS.has(name)) throw new NodeError("invalid", "ai_read_only");
  return runTool(o.store, o.activity, req.id, name, args as Record<string, any>, o.memory, req.preview, o.semantic);
}

/** Live (sesli) konuşmayı destekleyen modeller, deneme sırasıyla (yeni sürüm önce; yalnızca yazıya döken modeller hariç). */
export function rankLiveModels(models: { name: string; supportedGenerationMethods?: string[] }[]): string[] {
  const usable = models
    .filter((m) => m.supportedGenerationMethods?.includes("bidiGenerateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => /^gemini-/.test(n) && !/(transcribe|translate|tts|embedding|image)/.test(n));
  const version = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  const native = (n: string) => (/native-audio|live/.test(n) ? 1 : 0);
  return [...new Set(usable)].sort((a, b) => native(b) - native(a) || version(b) - version(a) || a.localeCompare(b));
}

/** Anahtarla kullanılabilen Live modelleri. */
export async function liveModels(apiKey: string, fetchImpl: Fetch = fetch, api = GEMINI_API): Promise<string[]> {
  const data = await call(fetchImpl, api, apiKey, "models?pageSize=200");
  return rankLiveModels(data.models ?? []);
}

async function converse(o: AgentOptions, req: AiRequest, model: string, fetchImpl: Fetch, signal: AbortSignal): Promise<string> {
  // Çok turlu sohbet: aynı konuşmanın önceki turları (kullanıcının sözü ve cevap) bağlam olarak gider.
  const history = req.thread ? await o.activity.threadHistory(req.thread, req.id) : [];
  const contents: any[] = [
    ...history.flatMap((h) => [
      { role: "user", parts: [{ text: h.instruction }] },
      { role: "model", parts: [{ text: h.reply }] },
    ]),
    // Videolu istek: Gemini YouTube videosunu doğrudan izler (yalnızca bu turda).
    { role: "user", parts: [...(req.video ? [{ fileData: { fileUri: req.video } }] : []), { text: await buildIntro(o, req) }] },
  ];
  const system = await systemPrompt(o, req);
  const tools = agentTools(o, req);
  for (let step = 0; step < (o.maxSteps ?? 12); step++) {
    const data = await call(fetchImpl, o.api ?? GEMINI_API, o.apiKey, `models/${encodeURIComponent(model)}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] },
      contents,
      tools: [{ functionDeclarations: tools }],
      generationConfig: { temperature: 0.3 },
    }, signal);
    const parts: any[] = data?.candidates?.[0]?.content?.parts ?? [];
    const calls = parts.filter((p) => p.functionCall);
    if (calls.length === 0) {
      const text = parts
        .filter((p) => typeof p.text === "string" && !p.thought)
        .map((p) => p.text)
        .join("")
        .trim();
      const reason = data?.candidates?.[0]?.finishReason;
      if (!text) throw reason ? new AgentError("busy", "no_reply", { detail: reason }) : new AgentError("busy", "empty_reply");
      return text;
    }
    // Model içeriğini olduğu gibi (thought signature'lar dahil) geçmişe ekle, sonra araç sonuçlarını gönder.
    contents.push({ role: "model", parts });
    const responses = [];
    for (const p of calls) {
      const { name, args, id } = p.functionCall;
      let response: unknown;
      try {
        if (req.readOnly && WRITE_TOOLS.has(name)) throw new NodeError("invalid", "ai_read_only");
        response = { result: await runTool(o.store, o.activity, req.id, name, args ?? {}, o.memory, req.preview, o.semantic) };
      } catch (err) {
        response = { error: err instanceof NodeError ? `${err.code}: ${err.message}` : String((err as Error).message ?? err) };
      }
      responses.push({ functionResponse: { ...(id ? { id } : {}), name, response } });
    }
    contents.push({ role: "user", parts: responses });
  }
  throw new AgentError("other", "too_many_steps");
}

/**
 * İsteği Gemini ile işler. Bir model yoğun (5xx), kotası dolu (429) ya da kullanılamaz (404) ise önce kısa
 * bir bekleyişle bir kez daha dener, sonra sıradaki modele geçer; çalışan ilk modelin cevabını döndürür.
 * İstek her durumda tamamlanmış ya da başarısız olarak işaretlenir.
 */
export async function runGeminiAgent(o: AgentOptions): Promise<AgentResult> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const req = await o.activity.takeRequest(o.requestId, AUTO_CLIENT);
  if (!req) throw new NodeError("not_found", "request_not_found");
  // Sırada beklerken iptal edilen ya da başka yerde tamamlanan istek işlenmez.
  if (req.status !== "received") return { request: req, model: null };
  const lang: ReplyLanguage = req.language ?? "tr";
  const tried: string[] = [];
  let lastKind: AgentError["kind"] | null = null;
  // Bütün denemelerin üst süresi: istekler sırayla işlendiği için takılan bir istek diğerlerini bekletmesin.
  const timeLimit = AbortSignal.timeout(o.deadlineMs ?? REQUEST_DEADLINE_MS);
  const deadline = o.signal ? AbortSignal.any([timeLimit, o.signal]) : timeLimit;
  try {
    if (!o.models.length) throw new AgentError("model", "no_models");
    for (const model of o.models) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const reply = await converse(o, req, model, fetchImpl, deadline);
          return { request: await o.activity.completeRequest(req.id, reply, false, `Gemini · ${model}`), model };
        } catch (err) {
          if (!(err instanceof AgentError)) throw err;
          if (err.kind === "auth" || err.kind === "other") throw err;
          if (o.signal?.aborted) throw new AgentError("other", "cancelled");
          if (deadline.aborted) throw new AgentError("timeout", "deadline", { min: Math.round((o.deadlineMs ?? REQUEST_DEADLINE_MS) / 60_000), tried: tried.join(", ") });
          lastKind = err.kind;
          // Yoğunluk ve bağlantı hatalarında aynı modeli bir kez daha dene; kota/model hatasında hemen sıradakine geç.
          if ((err.kind === "busy" || err.kind === "network") && attempt === 0) {
            await sleep(o.retryDelayMs ?? 2000);
            continue;
          }
          const why = err.kind === "quota" || err.kind === "model" || err.kind === "network" || err.kind === "timeout" ? err.kind : "busy";
          tried.push(`${model} (${TRIED_LABEL[why][lang]})`);
          break;
        }
      }
    }
    if (lastKind === "network") throw new AgentError("network", "offline");
    throw new AgentError(lastKind ?? "busy", lastKind === "quota" ? "all_quota" : "all_failed", { tried: tried.join(", ") });
  } catch (err) {
    // Hata, isteğin dilinde cevap olarak yazılır (dil verilmemiş eski isteklerde Türkçe).
    const message =
      err instanceof AgentError
        ? err.text(lang)
        : err instanceof NodeError
          ? err.message
          : `${lang === "en" ? "Unexpected error" : "Beklenmeyen hata"}: ${(err as Error).message ?? err}`;
    return { request: await o.activity.completeRequest(req.id, message, true), model: null };
  }
}

/**
 * Ses kaydını Gemini ile yazıya döker ya da özetler. Modeller sırayla denenir (yoğun/kota dolu modelden sonrakine geçilir).
 * Ses yalnızca kullanıcının kendi Gemini anahtarıyla Google'a gönderilir; Nularche başka bir yere göndermez.
 */
export async function transcribeAudio(o: {
  apiKey: string;
  models: string[];
  data: Uint8Array;
  mime: string;
  mode: "transcript" | "summary";
  language: "tr" | "en";
  fetchImpl?: Fetch;
  api?: string;
}): Promise<{ text: string; model: string }> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const prompt =
    o.mode === "transcript"
      ? `Transcribe this audio recording verbatim in its original language. Use short paragraphs. If there are several speakers, prefix lines with "Speaker 1:", "Speaker 2:" etc. Reply with the transcript only, as plain Markdown.`
      : `Summarise this audio recording in ${REPLY_LANGUAGE_NAME[o.language]} as 3–7 Markdown bullet points, then list any action items as "- [ ]" checkboxes. Reply with the Markdown only.`;
  let last: AgentError | null = null;
  for (const model of o.models) {
    try {
      const data = await call(fetchImpl, o.api ?? GEMINI_API, o.apiKey, `models/${encodeURIComponent(model)}:generateContent`, {
        contents: [{ role: "user", parts: [{ inline_data: { mime_type: o.mime, data: Buffer.from(o.data).toString("base64") } }, { text: prompt }] }],
        generationConfig: { temperature: 0.2 },
      });
      const text = (data?.candidates?.[0]?.content?.parts ?? [])
        .filter((p: any) => typeof p.text === "string" && !p.thought)
        .map((p: any) => p.text)
        .join("")
        .trim();
      if (text) return { text, model };
      last = new AgentError("busy", "empty_reply");
    } catch (err) {
      if (!(err instanceof AgentError) || err.kind === "auth") throw err;
      last = err;
    }
  }
  throw last ?? new AgentError("model", "no_models");
}

// --- Colloquium: genel üretim ve büyük ses dosyaları -----------------------------------------------------------

export type GeminiPart = { text: string } | { inline_data: { mime_type: string; data: string } } | { file_data: { mime_type: string; file_uri: string } };

/**
 * Tek turluk üretim: verilen parçalar (metin, satır içi ses ya da yüklenmiş dosya) modele gider; `schema` verilirse
 * cevap o şemaya uyan JSON'dur. Modeller sırayla denenir (yoğun/kullanılamaz olan atlanır).
 */
export async function geminiGenerate(o: {
  apiKey: string;
  models: string[];
  parts: GeminiPart[];
  schema?: unknown;
  temperature?: number;
  fetchImpl?: Fetch;
  api?: string;
  signal?: AbortSignal;
  /** Bir modelin cevabı için en uzun bekleme; dolarsa sıradaki model denenir (kısa işler için, ör. dikte). */
  timeoutMs?: number;
}): Promise<{ text: string; model: string }> {
  const fetchImpl = o.fetchImpl ?? fetch;
  let last: AgentError | null = null;
  for (const model of o.models) {
    const started = Date.now();
    try {
      const data = await call(
        fetchImpl,
        o.api ?? GEMINI_API,
        o.apiKey,
        `models/${encodeURIComponent(model)}:generateContent`,
        {
          contents: [{ role: "user", parts: o.parts }],
          generationConfig: { temperature: o.temperature ?? 0.2, ...(o.schema ? { responseMimeType: "application/json", responseSchema: o.schema } : {}) },
        },
        o.signal,
        o.timeoutMs,
      );
      const text = (data?.candidates?.[0]?.content?.parts ?? [])
        .filter((p: any) => typeof p.text === "string" && !p.thought)
        .map((p: any) => p.text)
        .join("")
        .trim();
      traceGemini(model, started, "ok");
      if (text || data?.candidates?.[0]?.finishReason === "STOP") return { text, model };
      last = new AgentError("busy", "empty_reply");
    } catch (err) {
      traceGemini(model, started, err instanceof AgentError ? err.kind : "error");
      if (!(err instanceof AgentError) || err.kind === "auth" || err.kind === "quota") throw err;
      last = err;
    }
  }
  throw last ?? new AgentError("model", "no_models");
}

/** NULARCHE_DEBUG açıkken her model denemesinin süresi ve sonucu (yalnızca Node; anahtar ve içerik yazılmaz). */
function traceGemini(model: string, started: number, outcome: string): void {
  if (typeof process !== "undefined" && process.env?.NULARCHE_DEBUG) console.error(`[gemini] ${model} ${outcome} ${Date.now() - started}ms`);
}

/** Gemini dosya yükleme adresi: API kökünün yolunun başına `/upload` gelir. */
function uploadBase(api: string): string {
  const u = new URL(api);
  return `${u.origin}/upload${u.pathname.replace(/\/$/, "")}`;
}

/**
 * Büyük ses dosyasını Gemini dosya alanına yükler (satır içi sınırı 20 MB'tır; yüklenen dosya 48 saat sonra
 * Google'da kendiliğinden silinir, iş bitince ayrıca silinir). Dosya kullanılabilir olana kadar bekler.
 */
export async function uploadGeminiFile(o: {
  apiKey: string;
  data: Uint8Array;
  mime: string;
  name: string;
  fetchImpl?: Fetch;
  api?: string;
  signal?: AbortSignal;
}): Promise<{ uri: string; name: string; mime: string }> {
  const fetchImpl = o.fetchImpl ?? fetch;
  const api = o.api ?? GEMINI_API;
  let start: Response;
  try {
    start = await fetchImpl(`${uploadBase(api)}/files`, {
      method: "POST",
      headers: {
        "x-goog-api-key": o.apiKey,
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(o.data.byteLength),
        "X-Goog-Upload-Header-Content-Type": o.mime,
        "content-type": "application/json",
      },
      body: JSON.stringify({ file: { display_name: o.name.slice(0, 120) } }),
      signal: o.signal,
    });
  } catch (err) {
    throw new AgentError("network", "network", { detail: (err as Error).message });
  }
  if (start.status === 429) throw new AgentError("quota", "quota");
  if (start.status === 401 || start.status === 403) throw new AgentError("auth", "key_rejected");
  const url = start.headers.get("x-goog-upload-url");
  if (!start.ok || !url) throw new AgentError("other", "error", { status: start.status, detail: start.statusText });
  let done: Response;
  try {
    done = await fetchImpl(url, {
      method: "POST",
      headers: { "X-Goog-Upload-Command": "upload, finalize", "X-Goog-Upload-Offset": "0", "content-type": o.mime },
      body: o.data as unknown as BodyInit,
      signal: o.signal,
    });
  } catch (err) {
    throw new AgentError("network", "network", { detail: (err as Error).message });
  }
  const info: any = await done.json().catch(() => ({}));
  if (!done.ok || !info?.file?.uri) throw new AgentError("other", "error", { status: done.status, detail: info?.error?.message ?? done.statusText });
  let file = info.file;
  for (let i = 0; file.state === "PROCESSING" && i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    file = await call(fetchImpl, api, o.apiKey, file.name, undefined, o.signal);
  }
  if (file.state === "FAILED") throw new AgentError("other", "error", { status: 422, detail: "file processing failed" });
  return { uri: file.uri, name: file.name, mime: file.mimeType || o.mime };
}

/** Yüklenen dosyayı Gemini'den siler (hata yok sayılır: dosya zaten 48 saatte silinir). */
export async function deleteGeminiFile(o: { apiKey: string; name: string; fetchImpl?: Fetch; api?: string }): Promise<void> {
  try {
    await (o.fetchImpl ?? fetch)(`${o.api ?? GEMINI_API}/${o.name}`, { method: "DELETE", headers: { "x-goog-api-key": o.apiKey } });
  } catch {
    // yok sayılır
  }
}
