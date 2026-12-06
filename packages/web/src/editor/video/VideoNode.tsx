// Notlardaki YouTube videosu: `@[youtube](URL){width=50 align=left mode=note}` (biçim: core/src/video-embed.ts).
// - Oynatıcı, YouTube'un istediği yönlendiren bilgisini (yalnızca site kökeni) alır; yoksa YouTube "Hata 153" verir.
//   Sayfanın geri kalanı hiçbir siteye yönlendiren bilgisi göndermez.
// - Genişlik (%25–100) ve yaslama: sola/sağa yaslanan videonun yanından yazı akar.
// - Scholion (video notu): video sayfanın yan sütununa geçer ve sabit kalır, yazı yanında akar.
// - Video oynarken görünürden çıkarsa köşede küçük oynatıcı olur (aynı oynatıcı; yeniden yüklenmez).
// - Zaman damgası (⌘⇧Y ya da araç çubuğu): imlecin olduğu yere videonun o anki süresiyle bir bağlantı eklenir;
//   bağlantıya tıklayınca video o ana sarılır (Nularche dışında YouTube'da o saniyede açılır).

import { mergeAttributes, Node, type Editor, type MarkdownToken } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatTimestamp, formatVideoLine, parseVideoOptions, timestampUrl, VIDEO_LINE, youtubeId, youtubeStart, type VideoAlign, type VideoWidth } from "../../../../core/src/video-embed.ts";
import { t } from "../../i18n/index.ts";
import { Icon } from "../../ui/Icon.tsx";
import { embedUrl, firstPlayer, pageOf, YtPlayer } from "./yt-player.ts";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    youtube: {
      /** YouTube videosu ekler (`note`: Scholion olarak). Bağlantı YouTube değilse eklemez. */
      setYoutubeVideo: (options: { src: string; note?: boolean }) => ReturnType;
    };
  }
}

const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

/** İmlecin son metin konumu (araç çubuğuna tıklamak seçimi videoya taşır; damga oraya eklenir). */
const lastText = new WeakMap<Editor, number>();

/** Zaman damgasını imlecin olduğu yere ekler. */
export function insertTimestamp(editor: Editor, player: YtPlayer | null): boolean {
  if (!player) return false;
  const sec = Math.floor(player.currentTime);
  const href = timestampUrl(player.videoId, sec);
  const sel = editor.state.selection;
  const pos = sel instanceof TextSelection ? sel.from : (lastText.get(editor) ?? editor.state.doc.content.size - 1);
  editor
    .chain()
    .focus()
    .setTextSelection(Math.min(pos, editor.state.doc.content.size - 1))
    .insertContent([
      { type: "text", text: `⏱ ${formatTimestamp(sec)}`, marks: [{ type: "link", attrs: { href } }] },
      { type: "text", text: " " },
    ])
    .run();
  return true;
}

/** Zaman damgası bağlantısı: aynı sayfadaki videoyu o ana sarar. Bağlantı değilse ya da video yoksa false. */
export function seekFromLink(href: string, within: Element): boolean {
  const id = youtubeId(href);
  if (!id) return false;
  for (const iframe of within.querySelectorAll<HTMLIFrameElement>("iframe[data-video-id]")) {
    if (iframe.dataset.videoId !== id) continue;
    const player = (iframe as HTMLIFrameElement & { __player?: YtPlayer }).__player;
    if (!player) continue;
    player.seek(youtubeStart(href));
    iframe.closest(".nl-video")?.classList.add("flash");
    window.setTimeout(() => iframe.closest(".nl-video")?.classList.remove("flash"), 600);
    return true;
  }
  return false;
}

export const VideoNode = Node.create({
  name: "youtube",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: "" },
      width: { default: 100 },
      align: { default: "center" },
      note: { default: false },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-youtube-video]", getAttrs: (el) => ({ src: (el as HTMLElement).getAttribute("data-src") ?? "" }) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-youtube-video": "", "data-src": HTMLAttributes.src })];
  },
  addStorage() {
    return {};
  },
  onSelectionUpdate() {
    const sel = this.editor.state.selection;
    if (sel instanceof TextSelection) lastText.set(this.editor, sel.from);
  },
  addCommands() {
    return {
      setYoutubeVideo:
        (options) =>
        ({ commands }) =>
          youtubeId(options.src) ? commands.insertContent({ type: this.name, attrs: { src: options.src, note: !!options.note } }) : false,
    };
  },
  addKeyboardShortcuts() {
    return {
      "Mod-Shift-y": () => insertTimestamp(this.editor, firstPlayer(pageOf(this.editor.view.dom))),
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(VideoView, { stopEvent: ({ event }) => !(event.type === "dragstart" || event.type === "drop") });
  },

  // Markdown: `@[youtube](URL)` + isteğe bağlı `{…}` (core/src/video-embed.ts).
  markdownTokenizer: {
    name: "youtube",
    level: "block",
    start: (src: string) => src.indexOf("@[youtube]("),
    tokenize(src: string) {
      const line = /^[^\n]*(?:\n|$)/.exec(src)?.[0] ?? "";
      const m = VIDEO_LINE.exec(line.replace(/\n$/, ""));
      return m ? { type: "youtube", raw: line, src: m[1], opts: m[2] } : undefined;
    },
  },
  parseMarkdown: (token: MarkdownToken, h) => {
    const tk = token as MarkdownToken & { src?: string; opts?: string };
    const v = parseVideoOptions(tk.src ?? "", tk.opts);
    return h.createNode("youtube", { src: v.url, width: v.width, align: v.align, note: v.note });
  },
  renderMarkdown: (node: { attrs?: { src?: string; width?: number; align?: string; note?: boolean } }) =>
    formatVideoLine({ url: String(node.attrs?.src ?? ""), width: (node.attrs?.width ?? 100) as VideoWidth, align: (node.attrs?.align ?? "center") as VideoAlign, note: !!node.attrs?.note }),
});

const WIDTHS: VideoWidth[] = [25, 50, 75, 100];

function VideoView({ node, updateAttributes, editor, selected }: NodeViewProps) {
  const src = String(node.attrs.src ?? "");
  const width = (node.attrs.width ?? 100) as VideoWidth;
  const align = (node.attrs.align ?? "center") as VideoAlign;
  const note = !!node.attrs.note;
  const id = youtubeId(src);
  const slotRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [player, setPlayer] = useState<YtPlayer | null>(null);
  const [playing, setPlaying] = useState(false);
  const [mini, setMini] = useState(false);
  const [miniClosed, setMiniClosed] = useState(false);
  const [side, setSide] = useState<HTMLElement | null>(null);
  // Başlangıç saniyesi yalnızca ilk yüklemede okunur (ayar değişince oynatıcı yeniden yüklenmez).
  const [frameSrc] = useState(() => (id ? embedUrl(id, youtubeStart(src)) : ""));

  // Scholion: sayfanın yan sütunu (aynı sayfada yalnızca ilk video notu yan sütuna geçer).
  useLayoutEffect(() => {
    if (!note) return setSide(null);
    const page = slotRef.current?.closest<HTMLElement>(".page");
    if (!page || page.querySelector(".nl-video-side")) return setSide(null);
    const col = document.createElement("div");
    col.className = "nl-video-side";
    page.append(col);
    page.classList.add("has-video-side");
    setSide(col);
    return () => {
      col.remove();
      page.classList.remove("has-video-side");
    };
  }, [note]);

  // Oynatıcı denetleyicisi (zaman damgası, sarma, oynatma durumu). Ref işlevi sabit: her çizimde yeni bir işlev
  // React'in ref'i söküp yeniden takmasına ve sonsuz bir yeniden çizime yol açar.
  const attachFrame = useCallback(
    (el: HTMLIFrameElement | null) => {
      if (el === frameRef.current) return;
      frameRef.current = el;
      setPlayer((old) => {
        old?.dispose();
        if (!el || !id) return null;
        const p = new YtPlayer(id, el);
        (el as HTMLIFrameElement & { __player?: YtPlayer }).__player = p;
        return p;
      });
    },
    [id],
  );
  useEffect(() => player?.onChange(() => setPlaying(player.playing)), [player]);
  // Bileşen kalkınca oynatıcı dinleyicisi bırakılır.
  useEffect(
    () => () => {
      (frameRef.current as (HTMLIFrameElement & { __player?: YtPlayer }) | null)?.__player?.dispose();
    },
    [],
  );

  // Küçük oynatıcı: oynarken görünürden çıkınca köşeye geçer (Scholion'da gerek yok).
  useEffect(() => {
    const slot = slotRef.current;
    if (!slot || note) return setMini(false);
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) setMiniClosed(false);
      setMini(!e.isIntersecting);
    });
    io.observe(slot);
    return () => io.disconnect();
  }, [note]);
  const showMini = mini && playing && !miniClosed && !note;

  if (!id) {
    return (
      <NodeViewWrapper className="nl-video-bad" data-drag-handle>
        <a href={src} target="_blank" rel="noreferrer">
          {src}
        </a>
      </NodeViewWrapper>
    );
  }

  const toolbar = (
    <div className="nl-video-tools" contentEditable={false}>
      {!note && (
        <div className="segmented small" title={t("vid.width")}>
          {WIDTHS.map((w) => (
            <button key={w} className={width === w ? "on" : ""} onClick={() => updateAttributes({ width: w })}>
              {w}%
            </button>
          ))}
        </div>
      )}
      {!note && width < 100 && (
        <div className="segmented small">
          {(["left", "center", "right"] as VideoAlign[]).map((a) => (
            <button key={a} className={align === a ? "on" : ""} onClick={() => updateAttributes({ align: a })} title={t(`vid.align${a[0].toUpperCase()}${a.slice(1)}` as "vid.alignLeft")}>
              <Icon name={a === "left" ? "layout-align-left" : a === "right" ? "layout-align-right" : "layout-align-center"} size={14} />
            </button>
          ))}
        </div>
      )}
      <button className={`icon-btn ${note ? "on" : ""}`} onClick={() => updateAttributes({ note: !note })} title={note ? t("vid.scholionOff") : t("vid.scholion")}>
        <Icon name="layout-columns" size={15} />
      </button>
      <button className="icon-btn" onClick={() => insertTimestamp(editor, player)} title={isMac ? t("vid.timestamp") : t("vid.timestampWin")}>
        <Icon name="clock" size={15} />
      </button>
      <button className="icon-btn" onClick={() => window.dispatchEvent(new CustomEvent("nularche:video-notes", { detail: { url: src } }))} title={t("vid.aiNotes")}>
        <Icon name="sparkles" size={15} />
      </button>
      <a className="icon-btn" href={`https://www.youtube.com/watch?v=${id}`} target="_blank" rel="noreferrer" title={t("vid.openYoutube")}>
        <Icon name="external-link" size={15} />
      </a>
    </div>
  );

  const frame = (
    <div className={`nl-video-frame ${showMini ? "mini" : ""}`}>
      <iframe
        ref={attachFrame}
        data-video-id={id}
        src={frameSrc}
        title="YouTube"
        referrerPolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowFullScreen
      />
      {showMini && (
        <div className="nl-video-mini-bar">
          <button className="nl-video-mini-back" onClick={() => slotRef.current?.scrollIntoView({ block: "center", behavior: "smooth" })}>
            {t("vid.mini")}
          </button>
          <button className="icon-btn" onClick={() => setMiniClosed(true)} title={t("vid.closeMini")}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}
    </div>
  );

  const box = (
    <div className={`nl-video ${selected ? "selected" : ""}`}>
      {toolbar}
      {frame}
    </div>
  );

  return (
    <NodeViewWrapper className={`nl-video-node w${note && side ? 100 : width} ${note && side ? "scholion" : width < 100 ? align : "center"}`} data-drag-handle>
      <div ref={slotRef} className="nl-video-slot">
        {note && side ? (
          <div className="nl-video-placeholder" contentEditable={false}>
            <Icon name="brand-youtube" size={16} /> Scholion
          </div>
        ) : (
          box
        )}
      </div>
      {note && side && createPortal(box, side)}
    </NodeViewWrapper>
  );
}
