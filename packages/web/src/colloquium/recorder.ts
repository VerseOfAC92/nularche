// Colloquium'un canlı kaydı: mikrofon ve (izin verilirse) bilgisayarın sesi tek kayıtta karıştırılır, kayıt beş
// dakikalık parçalara bölünür. Her parça bittiğinde Attachments'a yüklenir, dökümde bölüm olarak açılır ve sırayla
// yazıya dökülür (Gemini, Otomatik mod). Toplantı sürerken döküm böylece parça parça oluşur. Kayıt notlar arasında
// gezinirken sürer; durum tek yerden (bu modül) okunur. "Kayıt dışı" kaydı durdurur ve dökümde işaret bırakır.

import { useSyncExternalStore } from "react";
import { api, errorMessage } from "../api.ts";
import { autoBridge, desktop } from "../desktop.ts";
import { getLang } from "../i18n/index.ts";

/** Bir parçanın süresi (saniye). Gemini'ye satır içi gönderilebilecek boyutun çok altında kalır (~1,2 MB). */
export const SEGMENT_SEC = 300;
/** Bu kadar kısa son parça yüklenmez (yanlışlıkla bırakılan tuş). */
const MIN_SEGMENT_SEC = 1.5;
/** Bilgisayar sesi bu kadar süre hiç gelmezse kullanıcıya izin rehberi gösterilir. */
const SILENT_HINT_MS = 20_000;

export type Phase = "idle" | "starting" | "recording" | "paused" | "offrecord" | "stopping";
/** "permission": macOS, Nularche'ye ekran ve sistem sesi kaydı izni vermemiş (masaüstü). */
export type SystemAudio = "off" | "on" | "unavailable" | "permission" | "silent";
export type SegmentStatus = "uploading" | "queued" | "transcribing" | "done" | "failed" | "skipped";

export interface Segment {
  index: number;
  path?: string;
  startSec: number;
  endSec: number;
  status: SegmentStatus;
  error?: string;
  quota?: boolean;
}

export interface RecorderState {
  phase: Phase;
  meetingId: string | null;
  title: string;
  /** Kaydedilen süre (duraklatma ve kayıt dışı hariç). */
  elapsedMs: number;
  mic: number;
  sys: number;
  system: SystemAudio;
  segments: Segment[];
  error: string | null;
  /** Kayıt bitti, döküm tamamlandı (toparlama için hazır). */
  finished: boolean;
}

const initial = (): RecorderState => ({ phase: "idle", meetingId: null, title: "", elapsedMs: 0, mic: 0, sys: 0, system: "off", segments: [], error: null, finished: false });

let state: RecorderState = initial();
const listeners = new Set<() => void>();
const emit = (patch: Partial<RecorderState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const recorderState = (): RecorderState => state;
export function useRecorder(): RecorderState {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => state,
  );
}

// --- Kayıt düzeneği --------------------------------------------------------------------------------------------

interface Rig {
  ctx: AudioContext;
  mic: MediaStream;
  sys: MediaStream | null;
  mixed: MediaStream;
  micAn: AnalyserNode;
  sysAn: AnalyserNode | null;
  rec: MediaRecorder | null;
  chunks: Blob[];
  /** Geçerli parçanın başladığı kayıt saniyesi. */
  segStart: number;
  /** Kaydedilen süre: önceki çalışma aralıkları + şu anki aralığın başlangıcı. */
  acc: number;
  runningSince: number | null;
  timer: number;
  raf: number;
  index: number;
  sysHeard: boolean;
  startedAt: number;
  mime: string;
}

let rig: Rig | null = null;

function pickMime(): string {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

const recordedMs = (r: Rig) => r.acc + (r.runningSince !== null ? Date.now() - r.runningSince : 0);

/** Bilgisayar sesi: masaüstünde ana süreç ekran yerine yalnızca sistem sesini verir; tarayıcıda kullanıcı paylaşılacak
 *  sekmeyi (ör. toplantı sekmesi) ve "sesi paylaş" seçeneğini seçer. Görüntü hemen kapatılır. */
async function systemStream(): Promise<MediaStream | null> {
  if (!navigator.mediaDevices?.getDisplayMedia) return null;
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, ...({ systemAudio: "include", selfBrowserSurface: "exclude" } as object) } as DisplayMediaStreamOptions);
    s.getVideoTracks().forEach((t) => t.stop());
    if (!s.getAudioTracks().length) return null;
    return new MediaStream(s.getAudioTracks());
  } catch {
    return null;
  }
}

function peak(an: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  an.getFloatTimeDomainData(buf);
  let p = 0;
  for (const v of buf) p = Math.max(p, Math.abs(v));
  return Math.min(1, p);
}

function startRecorder(r: Rig) {
  const rec = new MediaRecorder(r.mixed, { ...(r.mime ? { mimeType: r.mime } : {}), audioBitsPerSecond: 32_000 });
  r.chunks = [];
  rec.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
  rec.start(1000);
  r.rec = rec;
}

/** Geçerli parçayı bitirir; yeni parça hemen başlar (kayıt sürüyorsa). */
async function rotate(r: Rig, keepGoing: boolean): Promise<void> {
  const rec = r.rec;
  if (!rec) return;
  const endSec = recordedMs(r) / 1000;
  const startSec = r.segStart;
  const done = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
  if (rec.state !== "inactive") rec.stop();
  await done;
  const blob = new Blob(r.chunks, { type: rec.mimeType || r.mime || "audio/webm" });
  r.segStart = endSec;
  if (keepGoing && rig === r) startRecorder(r);
  else r.rec = null;
  if (endSec - startSec >= MIN_SEGMENT_SEC && blob.size > 0) void handleSegment(r, blob, startSec, endSec);
}

function scheduleRotation(r: Rig) {
  window.clearTimeout(r.timer);
  if (r.runningSince === null) return;
  const left = Math.max(1, SEGMENT_SEC - (recordedMs(r) / 1000 - r.segStart));
  r.timer = window.setTimeout(() => {
    if (rig !== r || r.runningSince === null) return;
    void rotate(r, true).then(() => scheduleRotation(r));
  }, left * 1000);
}

function tick(r: Rig) {
  const micBuf = new Float32Array(r.micAn.fftSize);
  const sysBuf = r.sysAn ? new Float32Array(r.sysAn.fftSize) : null;
  let last = 0;
  const loop = () => {
    if (rig !== r) return;
    const now = performance.now();
    if (now - last > 100) {
      last = now;
      const mic = peak(r.micAn, micBuf);
      const sys = r.sysAn && sysBuf ? peak(r.sysAn, sysBuf) : 0;
      if (sys > 0.002) r.sysHeard = true;
      const system: SystemAudio = !r.sys ? state.system : !r.sysHeard && Date.now() - r.startedAt > SILENT_HINT_MS ? "silent" : "on";
      emit({ mic, sys, elapsedMs: recordedMs(r), system });
    }
    r.raf = requestAnimationFrame(loop);
  };
  loop();
}

// --- Parçaların işlenmesi --------------------------------------------------------------------------------------

const lang = (): "tr" | "en" => (getLang() === "en" ? "en" : "tr");

function patchSegment(index: number, patch: Partial<Segment>) {
  emit({ segments: state.segments.map((s) => (s.index === index ? { ...s, ...patch } : s)) });
}

/** Yazıya dökme sırası: parçalar birer birer (önceki parçanın sonu bir sonrakinin istemine girer). */
let queue: Promise<void> = Promise.resolve();

async function handleSegment(r: Rig, blob: Blob, startSec: number, endSec: number): Promise<void> {
  const meetingId = state.meetingId;
  if (!meetingId) return;
  const index = ++r.index;
  emit({ segments: [...state.segments, { index, startSec, endSec, status: "uploading" }] });
  const ext = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
  const stamp = new Date(r.startedAt).toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
  const name = `${state.title.replace(/[\\/:*?"<>|#^[\]]+/g, " ").trim().slice(0, 60) || "Colloquium"} ${stamp} – ${String(index).padStart(2, "0")}.${ext}`;
  try {
    const { path } = await api.upload(new File([blob], name, { type: blob.type }));
    await api.colloquiumSegment(meetingId, { audio: path, startSec, endSec, lang: lang() });
    patchSegment(index, { path, status: "queued" });
    enqueue(meetingId, index);
  } catch (e) {
    patchSegment(index, { status: "failed", error: errorMessage(e) });
  }
}

function enqueue(meetingId: string, index: number) {
  queue = queue.then(() => transcribeSegment(meetingId, index)).catch(() => undefined);
  void queue.then(checkFinished);
}

async function transcribeSegment(meetingId: string, index: number): Promise<void> {
  const seg = state.segments.find((s) => s.index === index);
  if (!seg?.path) return;
  const status = autoBridge ? await autoBridge.autoStatus().catch(() => null) : null;
  if (!autoBridge || !status?.enabled || !status.hasKey) return patchSegment(index, { status: "skipped" });
  patchSegment(index, { status: "transcribing", error: undefined });
  const res = await autoBridge.meetingSegment(meetingId, seg.path, seg.startSec).catch((e) => ({ ok: false, error: errorMessage(e), needsAuto: false, quota: false }));
  if (res.ok) patchSegment(index, { status: "done" });
  else if (res.needsAuto) patchSegment(index, { status: "skipped" });
  else patchSegment(index, { status: "failed", error: res.error, quota: !!res.quota });
}

/** Yazıya dökülemeyen parçaları yeniden dener (ör. kota dolduktan sonra). */
export function retryFailed(): void {
  const id = state.meetingId;
  if (!id) return;
  for (const s of state.segments) if ((s.status === "failed" || s.status === "skipped") && s.path) {
    patchSegment(s.index, { status: "queued", error: undefined });
    enqueue(id, s.index);
  }
}

function checkFinished() {
  if (state.phase !== "idle" || !state.meetingId) return;
  const busy = state.segments.some((s) => s.status === "uploading" || s.status === "queued" || s.status === "transcribing");
  if (!busy && !state.finished) {
    emit({ finished: true });
    window.dispatchEvent(new CustomEvent("nularche:colloquium-finished", { detail: { meetingId: state.meetingId } }));
  }
}

// --- Denetimler ------------------------------------------------------------------------------------------------

export async function startRecording(meetingId: string, title: string, opts: { system: boolean }): Promise<{ ok: boolean; error?: "mic" | "busy" }> {
  if (rig || state.phase === "starting" || state.phase === "stopping") return { ok: false, error: "busy" };
  emit({ ...initial(), phase: "starting", meetingId, title });
  // Bilgisayar sesi mikrofondan önce istenir: tarayıcı, ekran/ses paylaşımını yalnızca tıklamanın hemen ardından
  // verir; mikrofon izni penceresi beklenirse bu süre geçer.
  const sysReq = opts.system ? systemStream() : Promise.resolve(null);
  let mic: MediaStream;
  try {
    // Uçtan uca testler sistem mikrofon iznine takılmasın diye yapay bir ses kaynağı verebilir.
    const testMic = (window as unknown as { nularcheTestMic?: () => MediaStream }).nularcheTestMic;
    mic = testMic ? testMic() : await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    void sysReq.then((s) => s?.getTracks().forEach((t) => t.stop()));
    emit({ ...initial(), error: "mic" });
    return { ok: false, error: "mic" };
  }
  const sys = await sysReq;
  // macOS izni yoksa kullanıcıya doğru ayar gösterilir (izin verildikten sonra uygulama yeniden başlatılmalı).
  const sysDenied = opts.system && !sys && desktop?.platform === "darwin" && (await desktop.screenAccess?.().catch(() => "unknown")) !== "granted";
  const ctx = new AudioContext();
  // Kullanıcı etkileşimi süresi dolmuşsa resume beklemede kalabilir; kayıt yine başlar (bağlam etkileşimle açılır).
  await Promise.race([ctx.resume().catch(() => undefined), new Promise((r) => setTimeout(r, 1500))]);
  const dest = ctx.createMediaStreamDestination();
  const micSrc = ctx.createMediaStreamSource(mic);
  const micAn = ctx.createAnalyser();
  micAn.fftSize = 1024;
  micSrc.connect(micAn);
  micSrc.connect(dest);
  let sysAn: AnalyserNode | null = null;
  if (sys) {
    const sysSrc = ctx.createMediaStreamSource(sys);
    sysAn = ctx.createAnalyser();
    sysAn.fftSize = 1024;
    sysSrc.connect(sysAn);
    sysSrc.connect(dest);
  }
  const r: Rig = {
    ctx,
    mic,
    sys,
    mixed: dest.stream,
    micAn,
    sysAn,
    rec: null,
    chunks: [],
    segStart: 0,
    acc: 0,
    runningSince: Date.now(),
    timer: 0,
    raf: 0,
    index: 0,
    sysHeard: false,
    startedAt: Date.now(),
    mime: pickMime(),
  };
  rig = r;
  startRecorder(r);
  scheduleRotation(r);
  emit({ phase: "recording", system: !opts.system ? "off" : sys ? "on" : sysDenied ? "permission" : "unavailable" });
  tick(r);
  return { ok: true };
}

function halt(r: Rig) {
  if (r.runningSince !== null) {
    r.acc += Date.now() - r.runningSince;
    r.runningSince = null;
  }
  window.clearTimeout(r.timer);
  if (r.rec?.state === "recording") r.rec.pause();
}

function resumeRig(r: Rig) {
  r.runningSince = Date.now();
  if (r.rec?.state === "paused") r.rec.resume();
  scheduleRotation(r);
}

export function pauseRecording(): void {
  if (!rig || state.phase !== "recording") return;
  halt(rig);
  emit({ phase: "paused", elapsedMs: recordedMs(rig) });
}

export function resumeRecording(): void {
  if (!rig || (state.phase !== "paused" && state.phase !== "offrecord")) return;
  const wasOff = state.phase === "offrecord";
  resumeRig(rig);
  emit({ phase: "recording" });
  if (wasOff && state.meetingId) void api.colloquiumMarker(state.meetingId, { kind: "end", atSec: recordedMs(rig) / 1000, lang: lang() }).catch(() => undefined);
}

/** Kayıt dışı: kayıt durur ve dökümde bu ana işaret konur; "Kayda devam" ile sürer. Önceki konuşma o ana kadarki
 *  parçada kalır (kayıt dışı bölüm hiç kaydedilmez). */
export async function offRecord(): Promise<void> {
  const r = rig;
  if (!r || state.phase !== "recording" || !state.meetingId) return;
  halt(r);
  emit({ phase: "offrecord", elapsedMs: recordedMs(r) });
  await api.colloquiumMarker(state.meetingId, { kind: "start", atSec: recordedMs(r) / 1000, lang: lang() }).catch(() => undefined);
}

export async function stopRecording(): Promise<void> {
  const r = rig;
  if (!r) return;
  emit({ phase: "stopping" });
  halt(r);
  // Duraklatılmış kaydı bitirmek için önce sürdürülür (MediaRecorder duraklatılmışken de durdurulabilir).
  await rotate(r, false);
  cancelAnimationFrame(r.raf);
  r.mic.getTracks().forEach((t) => t.stop());
  r.sys?.getTracks().forEach((t) => t.stop());
  await r.ctx.close().catch(() => undefined);
  rig = null;
  emit({ phase: "idle", mic: 0, sys: 0, elapsedMs: recordedMs(r) });
  void queue.then(checkFinished);
  // Yüklemesi süren son parça bitince de denetlenir.
  window.setTimeout(checkFinished, 1500);
}

/** Bitmiş kaydın durumunu temizler (yeni toplantı için). */
export function resetRecorder(): void {
  if (rig) return;
  emit(initial());
}

/** Kayıt sürerken pencere kapanırsa kaybolacak parça için uyarı. */
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (rig) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}
