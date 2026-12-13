// Grapheus'un kayıt penceresi (yalnızca masaüstü, `#/grapheus`): genel kısayolla açılır ve kayda başlar, yeniden
// basınca kaydı bitirip sesi ana sürece verir (metin panoya yazılıp o an öndeki uygulamaya yapıştırılır). Pencere
// odağı almaz; × kaydı atar. Sonuç (kopyalandı, duyulmadı, hata) pencerede birkaç saniye gösterilir.

import { useEffect, useRef, useState } from "react";
import { desktop } from "../desktop.ts";
import { t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";

type Phase = "idle" | "recording" | "working" | "result";

/** Sonuç iletisinin ekranda kalma süresi (ms): yapıştırıldıysa kısa, kopyalandı/hata ise okunacak kadar uzun. */
const PASTED_MS = 2500;
const RESULT_MS = 9000;

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export function GrapheusPill() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [level, setLevel] = useState(0);
  const [secs, setSecs] = useState(0);
  const [result, setResult] = useState<{ message: string; ok: boolean; action?: "accessibility" | "automation" } | null>(null);
  const hideTimer = useRef(0);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; chunks: Blob[]; ctx: AudioContext; raf: number; start: number } | null>(null);
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;

  useEffect(() => {
    document.documentElement.classList.add("grapheus-window");
    const off = desktop?.onGrapheusToggle?.(() => {
      const p = phaseRef.current;
      if (p === "recording") void finish();
      else if (p === "idle" || p === "result") void begin();
    });
    return () => off?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cleanup = () => {
    const r = rec.current;
    if (!r) return;
    cancelAnimationFrame(r.raf);
    r.stream.getTracks().forEach((tr) => tr.stop());
    void r.ctx.close().catch(() => undefined);
    rec.current = null;
  };

  async function begin() {
    window.clearTimeout(hideTimer.current);
    setResult(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch {
      void desktop?.grapheusCancel?.();
      return;
    }
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.start(500);
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const start = Date.now();
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      let p = 0;
      for (const v of buf) p = Math.max(p, Math.abs(v));
      setLevel(Math.min(1, p * 2));
      setSecs(Math.floor((Date.now() - start) / 1000));
      if (rec.current) rec.current.raf = requestAnimationFrame(loop);
    };
    rec.current = { mr, stream, chunks, ctx, raf: 0, start };
    setPhase("recording");
    loop();
  }

  async function finish() {
    const r = rec.current;
    if (!r) return;
    setPhase("working");
    await new Promise<void>((resolve) => {
      r.mr.onstop = () => resolve();
      r.mr.stop();
    });
    const blob = new Blob(r.chunks, { type: r.mr.mimeType || "audio/webm" });
    cleanup();
    if (Date.now() - r.start < 600 || !blob.size) {
      setPhase("idle");
      void desktop?.grapheusCancel?.();
      return;
    }
    const res = await desktop?.grapheusAudio?.(await toBase64(blob), blob.type).catch(() => ({ outcome: "error" as const, message: t("gra.failed"), action: undefined }));
    if (!res) {
      setPhase("idle");
      return;
    }
    const ok = res.outcome === "pasted" || res.outcome === "copied";
    setResult({ message: res.message ?? t("gra.failed"), ok, action: res.action });
    setPhase("result");
    hideTimer.current = window.setTimeout(dismiss, res.outcome === "pasted" ? PASTED_MS : RESULT_MS);
  }

  function dismiss() {
    window.clearTimeout(hideTimer.current);
    setResult(null);
    setPhase("idle");
    void desktop?.grapheusCancel?.();
  }

  const openSetting = () => {
    void (result?.action === "automation" ? desktop?.openAutomation?.() : desktop?.openAccessibility?.());
    dismiss();
  };

  const cancel = () => {
    rec.current?.mr.state !== "inactive" && rec.current?.mr.stop();
    cleanup();
    setPhase("idle");
    void desktop?.grapheusCancel?.();
  };

  return (
    <div className={`grapheus-pill ${phase}`} data-testid="grapheus-pill">
      <span className="grapheus-orb" style={{ transform: `scale(${phase === "recording" ? 1 + level * 0.8 : 1})` }}>
        <Icon name={phase === "working" ? "sparkles" : phase === "result" ? (result?.ok ? "check" : "alert-circle") : "microphone"} size={16} />
      </span>
      <span className="grapheus-text" data-testid="grapheus-text" title={result?.message}>
        {phase === "result" && result
          ? result.message
          : phase === "working"
            ? t("gra.working")
            : phase === "recording"
              ? `${t("gra.listening")} · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`
              : "Grapheus"}
      </span>
      {phase === "result" && result?.action && (
        <button className="grapheus-action" onClick={openSetting} data-testid="grapheus-open-setting">
          {t("gra.openAccess")}
        </button>
      )}
      {(phase === "recording" || phase === "result") && (
        <button className="icon-btn" onClick={phase === "recording" ? cancel : dismiss} title={phase === "recording" ? t("common.cancel") : t("common.close")}>
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}
