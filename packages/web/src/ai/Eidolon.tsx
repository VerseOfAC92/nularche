// Eidolon: Nularche AI'nın hologram yüzü. Pencerede her yere sürüklenir (yeri hatırlanır); tıklayınca konuşma
// baloncuğu açılır. Görünümü Ayarlar → Nularche AI'dan özelleştirilir (renk, boyut, hareketi azalt). Çizim
// eidolon-render.ts'tedir; burada yalnızca döngü, durum ve etkileşim vardır. Sekme görünmezken çizim durur.

import { type CSSProperties, type PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { usePref } from "../prefs.ts";
import { drawEidolon, type EidolonState } from "./eidolon-render.ts";

export const EIDOLON_DEFAULT_COLOR = "#4fd1c5";
export const EIDOLON_SIZES = { s: 56, m: 72, l: 96 } as const;
export type EidolonSize = keyof typeof EIDOLON_SIZES;

/** Eidolon'un görünüm tercihleri (Origin tercihleri; cihazlar arasında ortak). */
export function useEidolonLook() {
  const [color] = usePref<string>("eidolonColor", EIDOLON_DEFAULT_COLOR);
  const [size] = usePref<EidolonSize>("eidolonSize", "m");
  const [still] = usePref<boolean>("eidolonStill", false);
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  return { color: /^#[0-9a-f]{6}$/i.test(color) ? color : EIDOLON_DEFAULT_COLOR, px: EIDOLON_SIZES[size] ?? EIDOLON_SIZES.m, still: still || reduced };
}

export function Eidolon({
  state,
  level,
  title,
  className,
  style,
  innerRef,
  onPointerDown,
  onActivate,
  preview,
}: {
  state: EidolonState;
  /** Ses şiddeti (0–1); yeniden çizim tetiklemesin diye ref. */
  level?: { current: number };
  title: string;
  className?: string;
  style?: CSSProperties;
  innerRef?: React.Ref<HTMLDivElement>;
  onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onActivate?: () => void;
  /** Ayarlardaki önizleme: verilen görünümle çizilir. */
  preview?: { color: string; px: number; still: boolean };
}) {
  const own = useEidolonLook();
  const look = preview ?? own;
  const canvas = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const cv = canvas.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    cv.width = Math.round(look.px * dpr);
    cv.height = Math.round(look.px * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const started = performance.now();
    const frame = () => drawEidolon(ctx, look.px, (performance.now() - started) / 1000, stateRef.current, level?.current ?? 0, { color: look.color, still: look.still });
    if (look.still) {
      // Hareketi azalt: durum değişince tek kare.
      frame();
      const id = window.setInterval(frame, 400);
      return () => window.clearInterval(id);
    }
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (document.hidden) return;
      // Boşta saniyede ~24 kare yeter; konuşurken ve dinlerken akıcı.
      const busy = stateRef.current === "speaking" || stateRef.current === "listening";
      if (!busy && now - last < 1000 / 24) return;
      last = now;
      frame();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [look.px, look.color, look.still, level]);

  return (
    <div
      ref={innerRef}
      className={`eidolon ${className ?? ""} eidolon-${state}`}
      style={{ ...style, width: look.px, height: look.px }}
      role="button"
      tabIndex={0}
      title={title}
      aria-label={title}
      onPointerDown={onPointerDown}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onActivate?.();
        }
      }}
      data-testid="eidolon"
    >
      <canvas ref={canvas} style={{ width: look.px, height: look.px }} />
    </div>
  );
}
