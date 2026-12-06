// Notlardaki YouTube satırı: `@[youtube](URL)` ve isteğe bağlı görünüm ayarları `{width=50 align=left mode=note}`.
// Bu satırın tek sahibi burasıdır: editör, dışa aktarma (HTML, Word/RTF, site) ve düz metin aynı ayrıştırıcıyı kullanır.
// Ayarsız eski satırlar aynen okunur; bilinmeyen ya da geçersiz ayar yok sayılır (satır bozulmaz).
//
//   width  25 | 50 | 75 | 100   genişlik (sayfa genişliğinin yüzdesi; varsayılan 100)
//   align  left | center | right  daha dar videoda yaslama; sola/sağa yaslanınca yazı yanından akar
//   mode   note                  video notu: video yan sütunda durur, yazı yanında akar

export type VideoWidth = 25 | 50 | 75 | 100;
export type VideoAlign = "left" | "center" | "right";

export interface VideoEmbed {
  url: string;
  width: VideoWidth;
  align: VideoAlign;
  /** Video notu (yan sütun). */
  note: boolean;
}

/** Satırın tamamı (çok satırlı metinde `m` bayrağıyla). */
export const VIDEO_LINE = /^@\[youtube\]\(([^)\s]+)\)(?:\{([^}\n]*)\})?[ \t]*$/;
export const VIDEO_LINE_G = /^@\[youtube\]\(([^)\s]+)\)(?:\{([^}\n]*)\})?[ \t]*$/gm;

const WIDTHS: VideoWidth[] = [25, 50, 75, 100];

/** `{…}` içindeki ayarlar. */
export function parseVideoOptions(url: string, opts: string | undefined): VideoEmbed {
  const out: VideoEmbed = { url, width: 100, align: "center", note: false };
  for (const pair of (opts ?? "").trim().split(/\s+/)) {
    const [k, v] = pair.split("=");
    if (k === "width" && WIDTHS.includes(Number(v) as VideoWidth)) out.width = Number(v) as VideoWidth;
    else if (k === "align" && (v === "left" || v === "center" || v === "right")) out.align = v;
    else if (k === "mode" && v === "note") out.note = true;
  }
  return out;
}

export function parseVideoLine(line: string): VideoEmbed | null {
  const m = VIDEO_LINE.exec(line.trim());
  return m ? parseVideoOptions(m[1], m[2]) : null;
}

/** Ayarlar varsayılansa yalnızca `@[youtube](URL)` yazılır (eski sürümler ve başka araçlarla uyumlu). */
export function formatVideoLine(v: VideoEmbed): string {
  const opts = [v.width !== 100 ? `width=${v.width}` : "", v.width !== 100 && v.align !== "center" ? `align=${v.align}` : "", v.note ? "mode=note" : ""].filter(Boolean);
  return `@[youtube](${v.url})${opts.length ? `{${opts.join(" ")}}` : ""}`;
}

/** YouTube video kimliği (11 karakter); YouTube bağlantısı değilse null. */
export function youtubeId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^www\.|^m\.|^music\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.slice(1).split("/")[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (u.pathname === "/watch") id = u.searchParams.get("v");
    else {
      const m = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(u.pathname);
      id = m ? m[1] : null;
    }
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

/** Bağlantıdaki başlangıç saniyesi (`t=754`, `t=12m34s`, `start=754`); yoksa 0. */
export function youtubeStart(url: string): number {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return 0;
  }
  const raw = u.searchParams.get("t") ?? u.searchParams.get("start") ?? "";
  if (/^\d+s?$/.test(raw)) return parseInt(raw, 10);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(raw);
  return m && raw ? (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) : 0;
}

/** Zaman damgası metni: 75 → "1:15", 3754 → "1:02:34". */
export function formatTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Zaman damgası bağlantısı: YouTube'da o saniyede açılır; Nularche'de aynı notun videosunu oraya sarar. */
export function timestampUrl(id: string, seconds: number): string {
  return `https://www.youtube.com/watch?v=${id}&t=${Math.max(0, Math.floor(seconds))}s`;
}
