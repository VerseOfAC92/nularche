// Toplantı notunun üstündeki Colloquium çubuğu: kaydı başlatma/duraklatma/kayıt dışı/bitirme, mikrofon ve bilgisayar
// sesi göstergeleri, bölümlerin yazıya dökülme durumu, şablon seçimi, notu toparlama ve döküme gitme. Kayıt notlar
// arasında gezinirken de sürer (bkz. ColloquiumDock).

import { useState } from "react";
import { errorMessage, type MeetingFields, type NodeMeta } from "../api.ts";
import { desktop, webSession } from "../desktop.ts";
import { t } from "../i18n/index.ts";
import { getPref, setPref, usePref } from "../prefs.ts";
import { Icon } from "../ui/Icon.tsx";
import { clock } from "../../../core/src/colloquium.ts";
import { allTemplates, colloquiumPrefs, enhanceMeeting, templateLabel } from "./meetings.ts";
import { offRecord, pauseRecording, resetRecorder, resumeRecording, retryFailed, startRecording, stopRecording, useRecorder, type RecorderState } from "./recorder.ts";
import { askPrivacyAck } from "./PrivacyNotice.tsx";

function Meter({ value, label, off }: { value: number; label: string; off?: boolean }) {
  return (
    <span className={`col-meter ${off ? "off" : ""}`} title={label}>
      <Icon name={label === t("col.mic") ? "microphone" : "device-speaker"} size={13} />
      <span className="col-meter-bar">
        <span style={{ width: `${Math.round(Math.min(1, value * 1.8) * 100)}%` }} />
      </span>
    </span>
  );
}

export function segmentSummary(s: RecorderState): string {
  const total = s.segments.length;
  if (!total) return "";
  const done = s.segments.filter((x) => x.status === "done").length;
  const failed = s.segments.filter((x) => x.status === "failed").length;
  const skipped = s.segments.filter((x) => x.status === "skipped").length;
  const busy = s.segments.some((x) => x.status === "uploading" || x.status === "queued" || x.status === "transcribing");
  const parts = [t("col.segments", { done, total })];
  if (busy) parts.push(t("col.transcribing"));
  if (failed) parts.push(t("col.failedN", { n: failed }));
  if (skipped) parts.push(t("col.skippedN", { n: skipped }));
  return parts.join(" · ");
}

export function ColloquiumBar({
  meetingId,
  title,
  meeting,
  nodes,
  onNavigate,
  onToast,
  onFlush,
}: {
  meetingId: string;
  title: string;
  meeting: MeetingFields;
  nodes: NodeMeta[];
  onNavigate: (id: string) => void;
  onToast: (m: string) => void;
  onFlush: () => Promise<void> | void;
}) {
  const rec = useRecorder();
  const [system, setSystem] = usePref<boolean>("colloquiumSystemAudio", true);
  const [template, setTemplate] = useState<string>(meeting.template ?? colloquiumPrefs().template);
  const [busy, setBusy] = useState(false);
  const mine = rec.meetingId === meetingId;
  const live = mine && rec.phase !== "idle";
  const other = !mine && rec.phase !== "idle";
  const transcript = meeting.transcript && nodes.some((n) => n.id === meeting.transcript) ? meeting.transcript : null;

  const start = async () => {
    if (!(await askPrivacyAck())) return;
    await onFlush();
    if (rec.phase === "idle" && rec.meetingId !== meetingId) resetRecorder();
    const res = await startRecording(meetingId, title, { system });
    if (!res.ok) onToast(res.error === "mic" ? t("col.micDenied") : t("col.busy"));
  };

  const enhance = async () => {
    setBusy(true);
    await onFlush();
    const res = await enhanceMeeting(meetingId, template);
    setBusy(false);
    onToast(res.ok ? t("col.enhanceReady") : (res.error ?? t("col.enhanceFailed")));
  };

  const pickTemplate = (id: string) => {
    setTemplate(id);
    if (getPref("colloquiumTemplate", "general") !== id && !meeting.template) setPref("colloquiumTemplate", id);
  };

  const failed = mine && rec.segments.some((s) => s.status === "failed" || s.status === "skipped");
  const transcribing = mine && rec.segments.some((s) => s.status === "uploading" || s.status === "queued" || s.status === "transcribing");

  return (
    <div className={`col-bar ${live ? "live" : ""} ${rec.phase}`} data-testid="col-bar">
      <div className="col-row">
        <span className="col-badge">
          <Icon name="microphone" size={14} /> Colloquium
        </span>
        {live ? (
          <>
            <span className={`col-dot ${rec.phase}`} />
            <span className="col-time" data-testid="col-time">
              {clock(rec.elapsedMs / 1000)}
            </span>
            <span className="col-phase muted small">
              {rec.phase === "offrecord" ? t("col.offRecordOn") : rec.phase === "paused" ? t("col.paused") : rec.phase === "stopping" ? t("col.stopping") : rec.phase === "starting" ? t("col.starting") : t("col.recording")}
            </span>
            <Meter value={rec.mic} label={t("col.mic")} />
            {rec.system !== "off" && <Meter value={rec.sys} label={t("col.system")} off={rec.system === "unavailable" || rec.system === "permission"} />}
            <span className="grow" />
            {rec.phase === "recording" && (
              <>
                <button className="secondary small-btn" onClick={pauseRecording} data-testid="col-pause">
                  <Icon name="player-pause" size={14} /> {t("col.pause")}
                </button>
                <button className="secondary small-btn" onClick={() => void offRecord()} title={t("col.offRecordHint")} data-testid="col-offrecord">
                  <Icon name="eye-off" size={14} /> {t("col.offRecord")}
                </button>
              </>
            )}
            {(rec.phase === "paused" || rec.phase === "offrecord") && (
              <button className="secondary small-btn" onClick={resumeRecording} data-testid="col-resume">
                <Icon name="player-play" size={14} /> {rec.phase === "offrecord" ? t("col.backOnRecord") : t("col.resume")}
              </button>
            )}
            <button className="primary small-btn danger-ish" disabled={rec.phase === "stopping" || rec.phase === "starting"} onClick={() => void stopRecording()} data-testid="col-stop">
              <Icon name="player-stop" size={14} /> {t("col.stop")}
            </button>
          </>
        ) : other ? (
          <>
            <span className="muted small grow">{t("col.otherRecording", { title: rec.title })}</span>
            <button className="secondary small-btn" onClick={() => rec.meetingId && onNavigate(rec.meetingId)}>
              {t("col.goThere")}
            </button>
          </>
        ) : (
          <>
            <button className="primary small-btn" onClick={() => void start()} data-testid="col-start">
              <Icon name="player-record" size={14} /> {t("col.start")}
            </button>
            {(desktop || typeof navigator.mediaDevices?.getDisplayMedia === "function") && (
              <label className="check small" title={desktop ? t("col.systemHintDesktop") : t("col.systemHintWeb")}>
                <input type="checkbox" checked={system} onChange={(e) => setSystem(e.target.checked)} /> {t("col.withSystem")}
              </label>
            )}
            <span className="grow" />
            <select className="col-template" value={template} onChange={(e) => pickTemplate(e.target.value)} title={t("col.template")} data-testid="col-template">
              {allTemplates().map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {templateLabel(tpl)}
                </option>
              ))}
            </select>
            <button className="secondary small-btn" disabled={busy || transcribing} onClick={() => void enhance()} title={t("col.enhanceHint")} data-testid="col-enhance">
              <Icon name="sparkles" size={14} /> {busy ? t("col.enhancing") : t("col.enhance")}
            </button>
          </>
        )}
        {transcript && (
          <button className="ghost small-btn" onClick={() => onNavigate(transcript)} title={t("col.openTranscript")} data-testid="col-transcript">
            <Icon name="file-text" size={14} /> {t("col.transcript")}
          </button>
        )}
      </div>
      {mine && (rec.segments.length > 0 || rec.system === "silent" || rec.system === "unavailable" || rec.system === "permission") && (
        <div className="col-row col-sub muted small">
          {rec.segments.length > 0 && <span data-testid="col-segments">{segmentSummary(rec)}</span>}
          {failed && !transcribing && (
            <button className="ghost small-btn" onClick={retryFailed}>
              <Icon name="refresh" size={13} /> {t("col.retry")}
            </button>
          )}
          {live && rec.system === "unavailable" && <span>{desktop ? t("col.systemUnavailableDesktop") : t("col.systemUnavailableWeb")}</span>}
          {live && rec.system === "permission" && (
            <span data-testid="col-system-permission">
              {t("col.systemPermissionMac")}{" "}
              <button className="link-btn" onClick={() => void desktop?.openAudioCapturePrivacy?.()}>
                {t("col.openPrivacy")}
              </button>
            </span>
          )}
          {live && rec.system === "silent" && (
            <span>
              {desktop?.platform === "darwin" ? t("col.systemSilentMac") : webSession ? t("col.systemSilentWeb") : t("col.systemSilent")}{" "}
              {desktop?.openAudioCapturePrivacy && desktop.platform === "darwin" && (
                <button className="link-btn" onClick={() => void desktop?.openAudioCapturePrivacy?.()}>
                  {t("col.openPrivacy")}
                </button>
              )}
            </span>
          )}
          {rec.error && <span className="error-text">{errorMessage(rec.error)}</span>}
        </div>
      )}
    </div>
  );
}
