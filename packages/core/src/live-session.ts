// Gemini Live sesli oturumu (WebSocket, BidiGenerateContent): mikrofonun 16 kHz PCM sesi gönderilir, asistanın sesi
// (PCM) ve iki tarafın dökümü gelir; asistan notlara Nularche AI araçlarıyla erişir (düzenlemeler önizleme önerisidir).
// Platformdan bağımsızdır: masaüstünde ana süreçte (anahtar arayüze verilmez), web sürümünde sayfada çalışır; ikisi de
// standart WebSocket kullanır. Kota dolduğunda ya da Live kullanılamadığında `onEnd` nedeni bildirir ve arayüz ikinci
// yola (yazıya çevirme + sistem sesi) geçer.

export const LIVE_WS = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Oturumun bitiş nedeni: kota (ikinci yola geçilir), anahtar, model yok, bağlantı ya da kullanıcı kapattı. */
export type LiveEndReason = "quota" | "auth" | "model" | "network" | "closed";

export interface LiveFunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LiveOptions {
  apiKey: string;
  model: string;
  voice: string;
  system: string;
  tools: unknown[];
  /** Asistanın sesi: base64 PCM ve türü (ör. "audio/pcm;rate=24000"). */
  onAudio(data: string, mimeType: string): void;
  /** Döküm parçaları: kullanıcının sözü ya da asistanın söylediği. */
  onTranscript(who: "user" | "model", text: string): void;
  /** Asistan bir turu bitirdi. */
  onTurnComplete(): void;
  /** Kullanıcı araya girdi: çalan ses durdurulmalı. */
  onInterrupted(): void;
  /** Araç çağrıları: sonuçlar döndürülür (hata da sonuç olarak gider). */
  onToolCalls(calls: LiveFunctionCall[]): Promise<{ id: string; name: string; response: unknown }[]>;
  onEnd(reason: LiveEndReason, detail?: string): void;
  /** Testlerde sahte sunucu. */
  url?: string;
  /** Kurulum zaman aşımı (ms). */
  setupTimeoutMs?: number;
  WebSocketImpl?: typeof WebSocket;
}

/** Kapanış kodu ve gerekçesinden bitiş nedeni (Live hataları bağlantıyı gerekçeli olarak kapatır). */
export function liveEndReason(code: number, reason: string): LiveEndReason {
  const r = reason.toLowerCase();
  if (/quota|resource[_ ]?exhausted|rate limit|429|exceeded/.test(r)) return "quota";
  if (/api key|permission|unauthori[sz]ed|403|401|forbidden/.test(r) || code === 1008) return /quota/.test(r) ? "quota" : "auth";
  if (/not found|not supported|model/.test(r)) return "model";
  if (code === 1000 || code === 1005) return "closed";
  return "network";
}

export class LiveSession {
  private ws: WebSocket | null = null;
  private ended = false;
  private ready = false;
  private readonly o: LiveOptions;

  constructor(o: LiveOptions) {
    this.o = o;
  }

  /** Bağlanır ve kurulum mesajını gönderir; kurulum tamamlanınca çözülür, olmazsa nedenle reddedilir. */
  connect(): Promise<void> {
    const WS = this.o.WebSocketImpl ?? WebSocket;
    const url = `${this.o.url ?? LIVE_WS}?key=${encodeURIComponent(this.o.apiKey)}`;
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (reason: LiveEndReason, detail?: string) => {
        if (!settled) {
          settled = true;
          reject(Object.assign(new Error(detail || reason), { liveReason: reason }));
        }
        this.finish(reason, detail);
      };
      let ws: WebSocket;
      try {
        ws = new WS(url);
      } catch (err) {
        fail("network", (err as Error).message);
        return;
      }
      this.ws = ws;
      // Sunucu JSON'u ikili çerçeve olarak da gönderebilir: metne çevrilir.
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => {
        fail("network", "setup timeout");
        try {
          ws.close();
        } catch {
          // zaten kapalı
        }
      }, this.o.setupTimeoutMs ?? 15_000);
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${this.o.model}`,
              generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.o.voice } } } },
              systemInstruction: { parts: [{ text: this.o.system }] },
              tools: this.o.tools.length ? [{ functionDeclarations: this.o.tools }] : [],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              contextWindowCompression: { slidingWindow: {} },
            },
          }),
        );
      };
      ws.onmessage = (ev) => {
        void this.handle(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer), () => {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            this.ready = true;
            resolve();
          }
        });
      };
      ws.onerror = () => {
        // Ayrıntı kapanışta gelir.
      };
      ws.onclose = (ev) => {
        clearTimeout(timer);
        const reason = this.ended ? "closed" : liveEndReason(ev.code, ev.reason ?? "");
        fail(reason, ev.reason || `code ${ev.code}`);
      };
    });
  }

  private async handle(raw: string, onSetup: () => void): Promise<void> {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.setupComplete) return onSetup();
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) this.o.onInterrupted();
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && String(p.inlineData.mimeType ?? "").startsWith("audio/")) this.o.onAudio(p.inlineData.data, p.inlineData.mimeType);
      }
      if (sc.inputTranscription?.text) this.o.onTranscript("user", sc.inputTranscription.text);
      if (sc.outputTranscription?.text) this.o.onTranscript("model", sc.outputTranscription.text);
      if (sc.turnComplete) this.o.onTurnComplete();
    }
    const calls = msg.toolCall?.functionCalls as LiveFunctionCall[] | undefined;
    if (calls?.length) {
      const functionResponses = await this.o.onToolCalls(calls.map((c) => ({ id: String(c.id ?? ""), name: String(c.name ?? ""), args: (c.args as Record<string, unknown>) ?? {} })));
      this.send({ toolResponse: { functionResponses } });
    }
    if (msg.goAway) {
      // Sunucu bağlantıyı yakında kapatacak: kapanış normal bitiş sayılır.
      this.ended = true;
    }
  }

  private send(value: unknown): void {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(value));
  }

  get open(): boolean {
    return this.ready && !!this.ws && this.ws.readyState === 1;
  }

  /** Mikrofon sesi: base64, 16 kHz, 16 bit little-endian PCM. */
  sendAudio(base64: string): void {
    this.send({ realtimeInput: { audio: { data: base64, mimeType: "audio/pcm;rate=16000" } } });
  }

  /** Mikrofon kapandı: sunucu konuşmanın bittiğini bilir. */
  endAudio(): void {
    this.send({ realtimeInput: { audioStreamEnd: true } });
  }

  /** Yazılı bir tur (ör. Prooimion'u seslendirme isteği). */
  sendText(text: string): void {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  }

  /** Bağlam ekler (ör. kullanıcı başka bir nota geçti); model buna cevap vermez. */
  sendContext(text: string): void {
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: false } });
  }

  close(): void {
    this.ended = true;
    try {
      this.ws?.close(1000);
    } catch {
      // zaten kapalı
    }
  }

  private finish(reason: LiveEndReason, detail?: string): void {
    if (this.ws === null) return;
    this.ws = null;
    this.ready = false;
    this.o.onEnd(reason, detail);
  }
}
