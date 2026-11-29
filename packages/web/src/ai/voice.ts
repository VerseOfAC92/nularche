// Eidolon ile sesli konuşma (Türkçe ve İngilizce). İki yol:
//   1. Gemini Live (birincil): mikrofon 16 kHz PCM olarak oturuma akar, asistanın sesi çalınır; oturum masaüstünde ana
//      süreçte, web'de sayfada çalışır (server/src/auto-service.ts).
//   2. İkinci yol (Live kotası dolunca ya da Live kullanılamayınca kendiliğinden): konuşma kaydedilip yazıya çevrilir,
//      istek yazılı Nularche AI'ya gider, cevabı sistemin kendi sesi (Web Speech) okur.
// Mikrofon yalnızca kullanıcı başlatınca açılır; asistan konuşurken mikrofon gönderilmez (yankı döngüsü olmasın).

import type { AutoBridge, VoiceEvent } from "../desktop.ts";

export type VoiceMode = "off" | "connecting" | "listening" | "thinking" | "speaking";
export type VoicePath = "live" | "fallback" | null;

export interface VoiceOptions {
  lang: "auto" | "tr" | "en";
  voice: string;
  thread: string;
  uiLang: "tr" | "en";
  /** Açık not (varsa): sesli konuşma bu notu bilir. */
  nodeId?: string;
  /** Bir tur bitti (istek listesi yenilensin). */
  onTurn(requestId: string | null): void;
  /** Canlı döküm (baloncukta gösterilir). */
  onTranscript(who: "user" | "model", text: string): void;
  onNotice(key: "voice.live" | "voice.fallbackOn" | "voice.noMic" | "voice.noKey" | "voice.failed" | "voice.typeInstead" | "voice.noSystemVoice", detail?: string): void;
  /** İkinci yol: yazıya çevrilen sözü Nularche AI'ya gönderir, cevabı döndürür. */
  ask(text: string): Promise<string | null>;
}

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Cevabın dili: ayar belliyse o; otomatikse Türkçe harf ve sık sözcüklere göre. */
export function replyLanguage(text: string, mode: "auto" | "tr" | "en", ui: "tr" | "en"): "tr" | "en" {
  if (mode !== "auto") return mode;
  if (/[çğışöüÇĞİŞÖÜ]/.test(text) || /\b(ve|bir|bu|için|ile|değil|evet|hayır|notu|notlar)\b/i.test(text)) return "tr";
  return /\b(the|and|you|your|is|are|this|note)\b/i.test(text) ? "en" : ui;
}

/** Sistem sesiyle okur; dilde ses yoksa false. */
export function speakWithSystem(text: string, lang: "tr" | "en", level: { current: number }): Promise<boolean> {
  const synth = typeof speechSynthesis !== "undefined" ? speechSynthesis : null;
  if (!synth) return Promise.resolve(false);
  const voices = synth.getVoices();
  const voice = voices.find((v) => v.lang.toLowerCase().startsWith(lang) && v.localService) ?? voices.find((v) => v.lang.toLowerCase().startsWith(lang));
  if (!voice && voices.length) return Promise.resolve(false);
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === "tr" ? "tr-TR" : "en-US";
    if (voice) u.voice = voice;
    // Sistem sesi şiddet vermez: ağız sözcük sınırlarında kıpırdar.
    let timer = 0;
    u.onstart = () => {
      timer = window.setInterval(() => (level.current = 0.25 + Math.random() * 0.5), 110);
    };
    u.onboundary = () => (level.current = 0.8);
    const done = () => {
      window.clearInterval(timer);
      level.current = 0;
      resolve(true);
    };
    u.onend = done;
    u.onerror = done;
    synth.cancel();
    synth.speak(u);
  });
}

export class VoiceController {
  mode: VoiceMode = "off";
  path: VoicePath = null;
  readonly level = { current: 0 };
  private readonly bridge: AutoBridge;
  private readonly o: VoiceOptions;
  private stream: MediaStream | null = null;
  private input: AudioContext | null = null;
  private output: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private playAt = 0;
  /** Önceki ses parçasından artan tek bayt (16 bit örnekler parça sınırında bölünebilir). */
  private carry: number | null = null;
  private playing = new Set<AudioBufferSourceNode>();
  private unsub: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private recorder: MediaRecorder | null = null;
  private stopped = true;
  /** Yalnızca okuma (Prooimion): mikrofon açılmaz; tur bitip ses tükenince oturum kapanır. */
  private speakOnly = false;
  private turnDone = false;
  private speakDone: (() => void) | null = null;

  constructor(bridge: AutoBridge, o: VoiceOptions) {
    this.bridge = bridge;
    this.o = o;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private set(mode: VoiceMode) {
    this.mode = mode;
    this.listeners.forEach((l) => l());
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    this.set("connecting");
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      this.o.onNotice("voice.noMic");
      return this.stop();
    }
    const res = await this.bridge.voiceStart({ lang: this.o.lang, voice: this.o.voice, thread: this.o.thread, nodeId: this.o.nodeId }).catch((e: Error) => ({ ok: false, reason: "network" as const, error: e.message }));
    if (this.stopped) return;
    if (res.ok) {
      this.path = "live";
      this.o.onNotice("voice.live");
      this.unsub = this.bridge.onVoiceEvent((ev) => this.onEvent(ev));
      this.startCapture();
      this.set("listening");
      return;
    }
    if (res.reason === "nokey") {
      this.o.onNotice("voice.noKey");
      return this.stop();
    }
    if (res.reason === "auth") {
      this.o.onNotice("voice.failed", res.error);
      return this.stop();
    }
    // Kota dolu, model yok ya da bağlantı kurulamadı: ikinci yol.
    this.startFallback();
  }

  /**
   * Metni Eidolon'un sesiyle okur: önce Gemini Live, olmazsa sistem sesi. Mikrofon açılmaz.
   * `sample`: ses önizlemesi (Ayarlar). Metin olduğu gibi okunur; Live kullanılamazsa sistem sesine geçilmez (sistem
   * sesi seçilen Gemini sesini tanıtmaz), false döner.
   */
  async speak(text: string, o: { sample?: boolean } = {}): Promise<boolean> {
    if (!this.stopped) return false;
    this.stopped = false;
    this.speakOnly = true;
    this.turnDone = false;
    this.set("thinking");
    const res = await this.bridge
      .voiceStart({ lang: this.o.lang, voice: this.o.voice, record: false })
      .catch(() => ({ ok: false }) as { ok: boolean });
    if (this.stopped) return false;
    if (res.ok) {
      this.path = "live";
      this.unsub = this.bridge.onVoiceEvent((ev) => this.onEvent(ev));
      const done = new Promise<void>((r) => (this.speakDone = r));
      const lang = this.o.lang === "auto" ? this.o.uiLang : this.o.lang;
      const lead = o.sample
        ? lang === "tr"
          ? "Aşağıdaki cümleyi aynen, doğal bir sesle söyle; başka hiçbir şey söyleme"
          : "Say the following sentence exactly, naturally; say nothing else"
        : lang === "tr"
          ? "Aşağıdaki günlük özeti kullanıcıya Türkçe, doğal bir sesle oku; hiçbir şey ekleme ya da çıkarma"
          : "Read the following daily summary to the user aloud in English, naturally; don't add or remove anything";
      await this.bridge.voiceSay(`${lead}:\n\n${text}`);
      // En fazla iki dakika (önizlemede 30 sn): cevap gelmezse sistem sesine geçilir.
      const timedOut = await Promise.race([done.then(() => false), new Promise<boolean>((r) => window.setTimeout(() => r(true), o.sample ? 30_000 : 120_000))]);
      if (!timedOut || this.stopped) {
        this.stop();
        return !timedOut;
      }
    }
    if (this.stopped) return false;
    if (o.sample) {
      this.stop();
      return false;
    }
    this.path = "fallback";
    this.set("speaking");
    const ok = await speakWithSystem(text, replyLanguage(text, this.o.lang, this.o.uiLang), this.level);
    if (!ok) this.o.onNotice("voice.noSystemVoice");
    this.stop();
    return ok;
  }

  /** Kullanıcı başka bir nota geçti: açık Live oturumuna bildirilir; ikinci yolda sonraki soru bu notla gider. */
  setNote(nodeId: string | undefined): void {
    if (nodeId === this.o.nodeId) return;
    this.o.nodeId = nodeId;
    if (nodeId && this.path === "live" && !this.stopped) void Promise.resolve(this.bridge.voiceContext(nodeId)).catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
    this.speakOnly = false;
    this.speakDone?.();
    this.speakDone = null;
    this.unsub?.();
    this.unsub = null;
    if (this.path === "live") void this.bridge.voiceStop();
    this.path = null;
    this.processor?.disconnect();
    this.processor = null;
    void this.input?.close().catch(() => undefined);
    this.input = null;
    this.stopPlayback();
    void this.output?.close().catch(() => undefined);
    this.output = null;
    if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
    this.recorder = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    this.level.current = 0;
    this.set("off");
  }

  // --- Gemini Live --------------------------------------------------------------------------------------------------

  private startCapture() {
    const ctx = new AudioContext({ sampleRate: 16000 });
    this.input = ctx;
    const src = ctx.createMediaStreamSource(this.stream!);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = (e) => {
      const f = e.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      const rms = Math.sqrt(sum / f.length);
      if (this.mode === "listening") this.level.current = Math.min(1, rms * 6);
      // Asistan konuşurken mikrofon gönderilmez (hoparlörden gelen ses kendine cevap olmasın).
      if (this.mode === "speaking" || this.path !== "live") return;
      const pcm = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
      this.bridge.voiceAudio(toBase64(new Uint8Array(pcm.buffer)));
    };
    src.connect(proc);
    proc.connect(ctx.destination);
    this.processor = proc;
  }

  private onEvent(ev: VoiceEvent) {
    if (ev.type === "audio") return this.play(ev.data, ev.mime);
    if (ev.type === "transcript") return this.o.onTranscript(ev.who, ev.text);
    if (ev.type === "thinking") {
      if (this.mode !== "speaking") this.set("thinking");
      return;
    }
    if (ev.type === "interrupted") return this.stopPlayback();
    if (ev.type === "turn") {
      if (this.speakOnly) {
        this.turnDone = true;
        if (!this.playing.size) this.speakDone?.();
        return;
      }
      this.o.onTurn(ev.requestId);
      return;
    }
    if (ev.type === "end") {
      if (this.stopped) return;
      this.unsub?.();
      this.unsub = null;
      this.processor?.disconnect();
      this.processor = null;
      // Oturum ortasında kota doldu ya da bağlantı koptu: ikinci yolla devam.
      if (ev.reason === "quota" || ev.reason === "model" || ev.reason === "network") this.startFallback();
      else this.stop();
    }
  }

  /**
   * Live'ın 16 bit PCM parçalarını kesintisiz çalar. Cızırtıya yol açan üç şey önlenir:
   *  - Çıkış bağlamı akışın örnekleme hızında açılır; her parça ayrı ayrı yeniden örneklenmez (parça sınırında tık).
   *  - Parça tek sayıda bayt içerirse artan bayt sonraki parçaya eklenir (örnekler kaymaz, gürültü olmaz).
   *  - Ses arka arkaya gelmezse (IPC/ağ gecikmesi) yeniden başlarken 120 ms tampon bırakılır ve parça kısa bir
   *    yumuşak girişle başlar.
   */
  private play(base64: string, mime: string) {
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
    if (this.output && this.output.sampleRate !== rate) {
      this.stopPlayback();
      void this.output.close().catch(() => undefined);
      this.output = null;
    }
    if (!this.output) {
      try {
        this.output = new AudioContext({ sampleRate: rate });
      } catch {
        this.output = new AudioContext();
      }
    }
    const out = this.output;
    let bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    if (this.carry !== null) {
      const joined = new Uint8Array(bytes.length + 1);
      joined[0] = this.carry;
      joined.set(bytes, 1);
      bytes = joined;
      this.carry = null;
    }
    if (bytes.length % 2) {
      this.carry = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    if (!bytes.length) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = bytes.length / 2;
    const buf = out.createBuffer(1, n, rate);
    const ch = buf.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      ch[i] = view.getInt16(i * 2, true) / 32768;
      sum += ch[i] * ch[i];
    }
    const now = out.currentTime;
    const gap = this.playAt < now + 0.005;
    if (gap) {
      // Akış yeni başladı ya da arada boşluk oldu: yumuşak giriş (≈4 ms) ve tampon.
      const fade = Math.min(n, Math.round(rate * 0.004));
      for (let i = 0; i < fade; i++) ch[i] *= i / fade;
    }
    const rms = Math.min(1, Math.sqrt(sum / Math.max(1, n)) * 5);
    const node = out.createBufferSource();
    node.buffer = buf;
    node.connect(out.destination);
    const at = gap ? now + 0.12 : this.playAt;
    node.start(at);
    this.playAt = at + buf.duration;
    this.playing.add(node);
    if (this.mode !== "speaking") this.set("speaking");
    window.setTimeout(() => (this.level.current = rms), Math.max(0, (at - now) * 1000));
    node.onended = () => {
      this.playing.delete(node);
      if (!this.playing.size && this.mode === "speaking" && !this.stopped) {
        this.level.current = 0;
        if (this.speakOnly) {
          if (this.turnDone) this.speakDone?.();
          return;
        }
        this.set("listening");
      }
    };
  }

  private stopPlayback() {
    for (const n of this.playing) {
      try {
        n.stop();
      } catch {
        // bitmiş
      }
    }
    this.playing.clear();
    this.playAt = 0;
    this.carry = null;
  }

  // --- İkinci yol: yazıya çevirme + sistem sesi ----------------------------------------------------------------------

  private startFallback() {
    this.path = "fallback";
    this.o.onNotice("voice.fallbackOn");
    if (!this.input) {
      // Şiddet ölçümü (sessizlik algılama ve Eidolon için).
      const ctx = new AudioContext();
      this.input = ctx;
      const src = ctx.createMediaStreamSource(this.stream!);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (e) => {
        const f = e.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
        if (this.mode === "listening") this.level.current = Math.min(1, Math.sqrt(sum / f.length) * 6);
      };
      src.connect(proc);
      proc.connect(ctx.destination);
      this.processor = proc;
    } else if (!this.processor) {
      const src = this.input.createMediaStreamSource(this.stream!);
      const proc = this.input.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (e) => {
        const f = e.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
        if (this.mode === "listening") this.level.current = Math.min(1, Math.sqrt(sum / f.length) * 6);
      };
      src.connect(proc);
      proc.connect(this.input.destination);
      this.processor = proc;
    }
    void this.listenOnce();
  }

  /** Bir sözü kaydeder (konuşma başlayınca, 1,4 sn sessizlikte biter), yazıya çevirir, sorar ve cevabı okur. */
  private async listenOnce(): Promise<void> {
    if (this.stopped || !this.stream) return;
    this.set("listening");
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const rec = new MediaRecorder(this.stream, mime ? { mimeType: mime } : undefined);
    this.recorder = rec;
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    rec.start(250);
    let spoke = false;
    let quietSince = performance.now();
    const started = performance.now();
    await new Promise<void>((resolve) => {
      const tick = window.setInterval(() => {
        const loud = this.level.current > 0.12;
        if (loud) {
          spoke = true;
          quietSince = performance.now();
        }
        const now = performance.now();
        if (this.stopped || (spoke && now - quietSince > 1400) || now - started > 30_000 || (!spoke && now - started > 20_000)) {
          window.clearInterval(tick);
          resolve();
        }
      }, 100);
    });
    if (rec.state !== "inactive") rec.stop();
    await done;
    if (this.stopped) return;
    if (!spoke) return this.listenOnce();
    this.set("thinking");
    const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
    const data = toBase64(new Uint8Array(await blob.arrayBuffer()));
    const lang = this.o.lang === "auto" ? this.o.uiLang : this.o.lang;
    const res = await this.bridge.transcribeVoice(data, blob.type, lang);
    if (this.stopped) return;
    if (!res.ok || !res.text?.trim()) {
      this.o.onNotice(res.quota ? "voice.typeInstead" : "voice.failed", res.error);
      if (res.quota) return this.stop();
      return this.listenOnce();
    }
    const said = res.text.trim();
    this.o.onTranscript("user", said);
    const reply = await this.o.ask(said);
    if (this.stopped) return;
    if (reply) {
      this.set("speaking");
      const ok = await speakWithSystem(reply, replyLanguage(reply, this.o.lang, this.o.uiLang), this.level);
      if (!ok) this.o.onNotice("voice.noSystemVoice");
    }
    return this.listenOnce();
  }
}
