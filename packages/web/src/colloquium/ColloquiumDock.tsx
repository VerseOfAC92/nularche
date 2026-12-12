// Kayıt sürerken başka bir sayfadaysanız sağ altta görünen küçük Colloquium göstergesi: süre, duraklat/devam, bitir
// ve toplantı notuna dönüş. Toplantı notunun kendisinde çubuk (ColloquiumBar) aynı işi görür.

import { t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";
import { clock } from "../../../core/src/colloquium.ts";
import { pauseRecording, resumeRecording, stopRecording, useRecorder } from "./recorder.ts";

export function ColloquiumDock({ currentId, onNavigate }: { currentId: string | null; onNavigate: (id: string) => void }) {
  const rec = useRecorder();
  if (rec.phase === "idle" || !rec.meetingId || rec.meetingId === currentId) return null;
  return (
    <div className={`col-dock ${rec.phase}`} role="status" data-testid="col-dock">
      <button className="col-dock-main" onClick={() => onNavigate(rec.meetingId!)} title={t("col.goThere")}>
        <span className={`col-dot ${rec.phase}`} />
        <span className="col-time">{clock(rec.elapsedMs / 1000)}</span>
        <span className="col-dock-title">{rec.title}</span>
      </button>
      {rec.phase === "recording" ? (
        <button className="icon-btn" onClick={pauseRecording} title={t("col.pause")}>
          <Icon name="player-pause" size={15} />
        </button>
      ) : rec.phase === "paused" || rec.phase === "offrecord" ? (
        <button className="icon-btn" onClick={resumeRecording} title={rec.phase === "offrecord" ? t("col.backOnRecord") : t("col.resume")}>
          <Icon name="player-play" size={15} />
        </button>
      ) : null}
      <button className="icon-btn" onClick={() => void stopRecording()} disabled={rec.phase === "stopping"} title={t("col.stop")}>
        <Icon name="player-stop" size={15} />
      </button>
    </div>
  );
}
