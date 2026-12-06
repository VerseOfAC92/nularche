// Mnemon hatırlatıcı penceresi: yeni hatırlatıcı ya da düzenleme. App içinde bir kez çizilir (ReminderHost) ve
// `openReminder()` ile her yerden açılır: takvim, not (/hatırlat, sağ tık), komut paleti.

import { useEffect, useState } from "react";
import { api, errorMessage, type NodeMeta, type Reminder, type ReminderRepeat } from "../api.ts";
import { t } from "../i18n/index.ts";
import { useEscape } from "../useEscape.ts";
import { REMINDER_OPEN, reminderEdited } from "./reminders-state.ts";

const REPEATS: (ReminderRepeat | "")[] = ["", "daily", "weekly", "monthly", "yearly"];
const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const hm = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

interface Open {
  reminder?: Reminder;
  nodeId?: string;
  nodeTitle?: string;
  due?: number;
  allDay?: boolean;
}

export function ReminderHost({ nodes, onToast }: { nodes: NodeMeta[]; onToast: (m: string) => void }) {
  const [open, setOpen] = useState<Open | null>(null);
  useEffect(() => {
    const on = (e: Event) => setOpen((e as CustomEvent<Open>).detail ?? {});
    window.addEventListener(REMINDER_OPEN, on);
    return () => window.removeEventListener(REMINDER_OPEN, on);
  }, []);
  if (!open) return null;
  return <ReminderDialog key={open.reminder?.id ?? "new"} open={open} nodes={nodes} onClose={() => setOpen(null)} onToast={onToast} />;
}

function ReminderDialog({ open, nodes, onClose, onToast }: { open: Open; nodes: NodeMeta[]; onClose: () => void; onToast: (m: string) => void }) {
  const r = open.reminder;
  const initialDue = r ? r.due : (open.due ?? null);
  const [title, setTitle] = useState(r?.title ?? "");
  const [notes, setNotes] = useState(r?.notes ?? "");
  const [hasDate, setHasDate] = useState(initialDue !== null || !r);
  const [date, setDate] = useState(isoDay(initialDue ?? Date.now()));
  const [allDay, setAllDay] = useState(r ? !!r.allDay : !!open.allDay);
  const [time, setTime] = useState(initialDue !== null && !(r?.allDay ?? open.allDay) ? hm(initialDue) : nextHour());
  const [repeat, setRepeat] = useState<ReminderRepeat | "">(r?.repeat ?? "");
  const [nodeId, setNodeId] = useState<string | null>(r ? (r.nodeId ?? null) : (open.nodeId ?? null));
  const [busy, setBusy] = useState(false);
  useEscape(onClose);
  const linked = nodeId ? (nodes.find((n) => n.id === nodeId)?.title ?? open.nodeTitle ?? nodeId) : null;

  const save = async () => {
    if (!title.trim() || busy) return;
    let due: number | null = null;
    if (hasDate) {
      const [y, m, d] = date.split("-").map(Number);
      const [hh, mm] = allDay ? [0, 0] : time.split(":").map(Number);
      due = new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
    }
    const draft = { title: title.trim(), notes: notes.trim() || null, due, allDay: hasDate && allDay, repeat: hasDate && repeat ? repeat : null, nodeId };
    setBusy(true);
    try {
      if (r) await api.reminderUpdate(r.id, draft);
      else await api.reminderAdd(draft);
      reminderEdited();
      onToast(r ? t("rem.saved") : t("rem.created", { title: draft.title }));
      onClose();
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!r || !confirm(t("rem.deleteConfirm", { title: r.title }))) return;
    try {
      await api.reminderRemove(r.id);
      reminderEdited();
      onToast(t("rem.deleted"));
      onClose();
    } catch (e) {
      onToast(errorMessage(e));
    }
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <form className="dialog reminder-dialog" role="dialog" aria-label={r ? t("rem.edit") : t("rem.new")} onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => (e.preventDefault(), void save())}>
        <h3>{r ? t("rem.edit") : t("rem.new")}</h3>
        <label className="field">
          <span>{t("rem.what")}</span>
          <input autoFocus value={title} maxLength={300} onChange={(e) => setTitle(e.target.value)} data-testid="rem-title" />
        </label>
        <div className="field">
          <label className="check">
            <input type="checkbox" checked={hasDate} onChange={(e) => setHasDate(e.target.checked)} /> {t("rem.date")}
          </label>
          {hasDate && (
            <div className="row reminder-when">
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="rem-date" />
              {!allDay && <input type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="rem-time" />}
              <label className="check">
                <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> {t("cal.allDay")}
              </label>
            </div>
          )}
        </div>
        {hasDate && (
          <label className="field">
            <span>{t("rem.repeat")}</span>
            <select value={repeat} onChange={(e) => setRepeat(e.target.value as ReminderRepeat | "")}>
              {REPEATS.map((x) => (
                <option key={x} value={x}>
                  {t(`rem.repeat.${x || "none"}` as "rem.repeat.none")}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>{t("rem.notes")}</span>
          <textarea rows={2} value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {linked && (
          <div className="field reminder-linked">
            <span>{t("rem.linked")}</span>
            <div className="row">
              <span className="grow">{linked}</span>
              <button type="button" className="icon-btn" onClick={() => setNodeId(null)} aria-label="×">
                ×
              </button>
            </div>
          </div>
        )}
        <div className="dialog-actions">
          {r && (
            <button type="button" className="secondary danger" onClick={() => void remove()}>
              {t("rem.delete")}
            </button>
          )}
          <span className="grow" />
          <button type="button" className="secondary" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="primary" disabled={!title.trim() || busy} data-testid="rem-save">
            {t("rem.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

function nextHour(): string {
  const d = new Date(Date.now() + 3_600_000);
  return `${pad(d.getHours())}:00`;
}
