// Prodromos paneli: yaklaşan toplantının hazırlığı. Etkinlik, katılımcılar (kişi sayfalarıyla), son toplantıların
// özeti ve açık yapılacakları, bağlı hatırlatıcılar; "Hazırlık notu" ile Eidolon bu notlardan kısa bir özet yazar.
// "Toplantı notunu aç" Colloquium notunu açar (yoksa oluşturur).

import { useEffect, useState } from "react";
import { errorMessage } from "../api.ts";
import { autoBridge, type CachedEvent } from "../desktop.ts";
import { locale, t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";
import { useEscape } from "../useEscape.ts";
import { safeHtml } from "../editor/linked-nodes.tsx";
import { buildBrief, whenLabel, type Brief } from "./prodromos.ts";
import { meetingForEvent, noteLanguage } from "./meetings.ts";

function ProdromosDialog({ event, onClose, onNavigate, onToast }: { event: CachedEvent; onClose: () => void; onNavigate: (id: string) => void; onToast: (m: string) => void }) {
  useEscape(onClose);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [ai, setAi] = useState<string | null>(null);
  const [busy, setBusy] = useState<"ai" | "open" | null>(null);
  useEffect(() => {
    let live = true;
    buildBrief(event).then((b) => live && setBrief(b), (e) => onToast(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [event, onToast]);

  const open = async () => {
    setBusy("open");
    try {
      const id = await meetingForEvent(event);
      onClose();
      onNavigate(id);
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const prepare = async () => {
    if (!brief || !autoBridge) return onToast(t("col.needsAuto"));
    setBusy("ai");
    const res = await autoBridge
      .meetingBrief({ title: event.title, when: whenLabel(event), people: brief.people.map((p) => p.title), context: brief.context, language: noteLanguage() })
      .catch((e) => ({ ok: false, error: errorMessage(e), needsAuto: false, text: undefined }));
    setBusy(null);
    if (res.ok && res.text) setAi(res.text);
    else onToast(res.needsAuto ? t("col.needsAuto") : (res.error ?? t("col.enhanceFailed")));
  };

  const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog pro-dialog" role="dialog" aria-label={t("pro.title")} onMouseDown={(e) => e.stopPropagation()} data-testid="pro-dialog">
        <header>
          <p className="pro-kicker">
            <Icon name="calendar-event" size={14} /> Prodromos
          </p>
          <h2>{event.title || t("cal.untitledEvent")}</h2>
          <p className="muted">{whenLabel(event)}</p>
        </header>
        <div className="pro-body">
          {!brief ? (
            <p className="muted">{t("pro.loading")}</p>
          ) : (
            <>
              {brief.people.length > 0 && (
                <section>
                  <h4>{t("pro.people")}</h4>
                  <div className="pro-people">
                    {brief.people.map((p) =>
                      p.pageId ? (
                        <button key={p.title} className="nai-chip" onClick={() => (onClose(), onNavigate(p.pageId!))}>
                          <Icon name="user" size={13} /> {p.title}
                        </button>
                      ) : (
                        <span key={p.title} className="nai-chip" title={p.email}>
                          <Icon name="user" size={13} /> {p.title}
                        </span>
                      ),
                    )}
                  </div>
                </section>
              )}
              <section>
                <h4>{t("pro.lastMeetings")}</h4>
                {brief.meetings.length ? (
                  brief.meetings.map((m) => (
                    <div key={m.id} className="pro-meeting">
                      <button className="link-btn" onClick={() => (onClose(), onNavigate(m.id))}>
                        {m.title}
                      </button>
                      <span className="muted small"> · {day(m.start)}</span>
                      {m.summary && <div className="pro-summary" dangerouslySetInnerHTML={{ __html: safeHtml(m.summary) }} />}
                      {m.openTodos.length > 0 && (
                        <ul className="pro-todos">
                          {m.openTodos.map((x, i) => (
                            <li key={i}>☐ {x}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))
                ) : (
                  <p className="muted small">{t("pro.noMeetings")}</p>
                )}
              </section>
              {brief.reminders.length > 0 && (
                <section>
                  <h4>{t("pro.reminders")}</h4>
                  <ul className="pro-todos">
                    {brief.reminders.map((r) => (
                      <li key={r.id}>⏰ {r.title}</li>
                    ))}
                  </ul>
                </section>
              )}
              {ai && (
                <section className="pro-ai">
                  <h4>
                    <Icon name="sparkles" size={14} /> {t("pro.aiTitle")}
                  </h4>
                  <div dangerouslySetInnerHTML={{ __html: safeHtml(ai) }} />
                </section>
              )}
            </>
          )}
        </div>
        <div className="dialog-actions">
          <button className="secondary" onClick={() => void prepare()} disabled={!brief || busy !== null} title={t("pro.aiHint")} data-testid="pro-ai">
            <Icon name="sparkles" size={15} /> {busy === "ai" ? t("col.enhancing") : t("pro.ai")}
          </button>
          <span className="grow" />
          <button className="secondary" onClick={onClose}>
            {t("common.close")}
          </button>
          <button className="primary" onClick={() => void open()} disabled={busy !== null} data-testid="pro-open">
            <Icon name="microphone" size={15} /> {t("pro.openNote")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Uygulama düzeyinde: "nularche:prodromos" olayıyla açılır. */
export function ProdromosHost({ onNavigate, onToast }: { onNavigate: (id: string) => void; onToast: (m: string) => void }) {
  const [event, setEvent] = useState<CachedEvent | null>(null);
  useEffect(() => {
    const show = (e: Event) => setEvent((e as CustomEvent<{ event: CachedEvent }>).detail.event);
    window.addEventListener("nularche:prodromos", show);
    return () => window.removeEventListener("nularche:prodromos", show);
  }, []);
  return event ? <ProdromosDialog event={event} onClose={() => setEvent(null)} onNavigate={onNavigate} onToast={onToast} /> : null;
}
