// Gömülü YouTube oynatıcısıyla konuşma (YouTube IFrame Player API'nin postMessage protokolü; dış betik yüklenmez):
// anlık süre ve oynatma durumu okunur, istenen saniyeye sarılır. Yalnızca YouTube kökenlerinden gelen mesajlar
// dinlenir. Zaman damgası bağlantıları, açık nottaki aynı videonun oynatıcısını bu kayıttan bulur.

const ORIGINS = new Set(["https://www.youtube-nocookie.com", "https://www.youtube.com"]);

export class YtPlayer {
  readonly videoId: string;
  readonly iframe: HTMLIFrameElement;
  currentTime = 0;
  /** YouTube oynatıcı durumu: -1 başlamadı, 0 bitti, 1 oynuyor, 2 duraklatıldı, 3 arabellekte, 5 hazır. */
  state = -1;
  private listeners = new Set<() => void>();
  private timer = 0;

  constructor(videoId: string, iframe: HTMLIFrameElement) {
    this.videoId = videoId;
    this.iframe = iframe;
    window.addEventListener("message", this.onMessage);
    iframe.addEventListener("load", this.listen);
    // Oynatıcı hazır olana kadar birkaç kez dinleme isteği gönderilir (yükleme olayı kaçabilir).
    let tries = 0;
    this.timer = window.setInterval(() => (++tries > 10 ? window.clearInterval(this.timer) : this.listen()), 700);
    players.add(this);
  }

  get playing(): boolean {
    return this.state === 1 || this.state === 3;
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Komutlar yalnızca oynatıcının YouTube kökenine gider (çerçeve başka bir yere gitmişse ulaşmaz). */
  private post(msg: Record<string, unknown>) {
    let origin: string;
    try {
      origin = new URL(this.iframe.src).origin;
    } catch {
      return;
    }
    if (ORIGINS.has(origin)) this.iframe.contentWindow?.postMessage(JSON.stringify(msg), origin);
  }

  private listen = () => this.post({ event: "listening", id: this.videoId, channel: "widget" });

  private onMessage = (e: MessageEvent) => {
    if (!ORIGINS.has(e.origin) || e.source !== this.iframe.contentWindow) return;
    let data: { event?: string; info?: { currentTime?: number; playerState?: number } };
    try {
      data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
    } catch {
      return;
    }
    if (data?.event === "onReady") window.clearInterval(this.timer);
    const info = data?.info;
    if (!info || typeof info !== "object") return;
    window.clearInterval(this.timer);
    if (typeof info.currentTime === "number") this.currentTime = info.currentTime;
    if (typeof info.playerState === "number" && info.playerState !== this.state) {
      this.state = info.playerState;
      this.listeners.forEach((l) => l());
    }
  };

  seek(seconds: number, play = true) {
    this.post({ event: "command", func: "seekTo", args: [Math.max(0, seconds), true] });
    if (play) this.post({ event: "command", func: "playVideo", args: [] });
    this.currentTime = seconds;
  }

  pause() {
    this.post({ event: "command", func: "pauseVideo", args: [] });
  }

  dispose() {
    window.clearInterval(this.timer);
    window.removeEventListener("message", this.onMessage);
    this.iframe.removeEventListener("load", this.listen);
    players.delete(this);
  }
}

const players = new Set<YtPlayer>();

/** Notun sayfası: video notu modundaki oynatıcı editörün dışında, sayfanın yan sütunundadır. */
export const pageOf = (el: Element): Element => el.closest(".page") ?? el;

/** Kapsayıcıdaki (notun sayfası) verilen videonun oynatıcısı. */
export function playerFor(videoId: string, within: Element): YtPlayer | null {
  for (const p of players) if (p.videoId === videoId && within.contains(p.iframe)) return p;
  return null;
}

/** Kapsayıcıdaki ilk oynatıcı (zaman damgası kısayolu için); video notu modundaki önce. */
export function firstPlayer(within: Element): YtPlayer | null {
  const list = [...players].filter((p) => within.contains(p.iframe));
  return list.find((p) => p.iframe.closest(".nl-video-side")) ?? list[0] ?? null;
}

/** Gömme adresi: oynatıcıyla konuşabilmek için API açık ve kökeni bildirilmiş. */
export function embedUrl(videoId: string, start = 0): string {
  const q = new URLSearchParams({ enablejsapi: "1", origin: location.origin, rel: "0", playsinline: "1" });
  if (start > 0) q.set("start", String(Math.floor(start)));
  return `https://www.youtube-nocookie.com/embed/${videoId}?${q}`;
}
