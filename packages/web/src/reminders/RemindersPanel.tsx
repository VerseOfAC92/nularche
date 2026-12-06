// Takvim ekranının yanındaki Mnemon paneli: gecikmiş, bugün, yaklaşan, tarihsiz ve tamamlanan hatırlatıcılar.
// Tamamlama, erteleme (1 saat / yarın 09:00), düzenleme ve bağlı notu açma buradan yapılır.

import { useState } from "react";
import { api, errorMessage, type NodeMeta, type Reminder } from "../api.ts";
import { locale, t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";
import { groupReminders, openReminder, reminderEdited } from "./reminders-state.ts";

export function reminderWhen(r: Reminder): string {
  if (r.due === null) return "";
  const d = new Date(r.due);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const day = sameDay ? t("rem.today") : d.toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
  return r.allDay ? day : `${day} ${d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}`;
}

export function RemindersPanel({ reminders, nodes, onOpen, onToast }: { reminders: Reminder[]; nodes: NodeMeta[]; onOpen: (id: string) => void; onToast: (m: string) => void }) {
  const [showDone, setShowDone] = useState(false);
  const g = groupReminders(reminders);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      reminderEdited();
    } catch (e) {
      onToast(errorMessage(e));
    }
  };
  const toggle = (r: Reminder) => run(() => api.reminderUpdate(r.id, { done: !r.done }));
  const snooze = (r: Reminder, tomorrow: boolean) => {
    const d = new Date();
    if (tomorrow) {
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
    } else d.setTime(Date.now() + 3_600_000);
    return run(() => api.reminderUpdate(r.id, { due: d.getTime(), allDay: false }));
  };

  const row = (r: Reminder, late = false) => {
    const note = r.nodeId ? nodes.find((n) => n.id === r.nodeId) : undefined;
    return (
      <li key={r.id} className={`rem-row ${r.done ? "done" : ""} ${late ? "late" : ""}`}>
        <button className="rem-check" onClick={() => void toggle(r)} title={r.done ? t("rem.markUndone") : t("rem.markDone")} aria-label={r.done ? t("rem.markUndone") : t("rem.markDone")}>
          {r.done && <Icon name="check" size={12} />}
        </button>
        <button className="rem-main" onClick={() => openReminder({ reminder: r })}>
          <span className="rem-title">{r.title}</span>
          <span className="rem-meta">
            {reminderWhen(r)}
            {r.repeat && (
              <>
                {" "}
                <Icon name="repeat" size={11} />
              </>
            )}
            {r.apple && (
              <span className="rem-apple" title={t("rem.apple")}>
                {" "}
                ·
              </span>
            )}
          </span>
        </button>
        {note && (
          <button className="icon-btn" onClick={() => onOpen(note.id)} title={`${t("rem.openNote")}: ${note.title}`}>
            <Icon name="file-text" size={14} />
          </button>
        )}
        {!r.done && r.due !== null && (
          <details className="rem-snooze">
            <summary className="icon-btn" title={t("rem.snooze")}>
              <Icon name="clock" size={14} />
            </summary>
            <div className="menu-pop">
              <button onClick={() => void snooze(r, false)}>{t("rem.snoozeHour")}</button>
              <button onClick={() => void snooze(r, true)}>{t("rem.snoozeTomorrow")}</button>
            </div>
          </details>
        )}
      </li>
    );
  };

  const section = (title: string, list: Reminder[], late = false) =>
    list.length > 0 && (
      <section className={`rem-section ${late ? "late" : ""}`}>
        <h4>{title}</h4>
        <ul>{list.map((r) => row(r, late))}</ul>
      </section>
    );

  const open = g.overdue.length + g.today.length + g.upcoming.length + g.someday.length;
  return (
    <aside className="rem-panel" aria-label={t("rem.short")} data-testid="reminders-panel">
      <header>
        <h3>
          <Icon name="alarm" size={18} /> {t("rem.short")}
        </h3>
        <button className="primary small-btn" onClick={() => openReminder()} data-testid="rem-new">
          <Icon name="plus" size={14} /> {t("rem.new")}
        </button>
      </header>
      {open === 0 && !g.completed.length && <p className="muted small">{t("rem.empty")}</p>}
      {section(t("rem.overdue"), g.overdue, true)}
      {section(t("rem.today"), g.today)}
      {section(t("rem.upcoming"), g.upcoming)}
      {section(t("rem.someday"), g.someday)}
      {g.completed.length > 0 && (
        <section className="rem-section">
          <button className="rem-done-toggle" onClick={() => setShowDone(!showDone)}>
            <Icon name="chevron-right" size={12} className={showDone ? "rot90" : ""} /> {t("rem.completed", { n: g.completed.length })}
          </button>
          {showDone && <ul>{g.completed.slice(0, 50).map((r) => row(r))}</ul>}
        </section>
      )}
    </aside>
  );
}
