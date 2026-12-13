// Prosopon: kişi sayfasının üstündeki panel. Bu kişiyle yapılan toplantılar (yeniden eskiye), o toplantılardaki
// açık yapılacaklardan bu kişiye ait olanlar ve takvimdeki bir sonraki toplantı (Prodromos ile hazırlık).
// Kişi sayfasının gövdesi kullanıcınındır; panel yalnızca okur.

import { useEffect, useMemo, useState } from "react";
import { api, type NodeMeta } from "../api.ts";
import { calendarBridge, type CachedEvent } from "../desktop.ts";
import { locale, t } from "../i18n/index.ts";
import { Icon } from "../ui/Icon.tsx";
import { meetingsWith } from "./meetings.ts";
import { openProdromos, whenLabel } from "./prodromos.ts";

export function PersonPanel({ node, nodes, onNavigate }: { node: NodeMeta; nodes: NodeMeta[]; onNavigate: (id: string) => void }) {
  const email = node.person?.email;
  const meetings = useMemo(() => meetingsWith(nodes, { title: node.title, email }), [nodes, node.title, email]);
  const [todos, setTodos] = useState<{ id: string; title: string; text: string }[]>([]);
  const [next, setNext] = useState<CachedEvent | null>(null);

  useEffect(() => {
    let live = true;
    const first = node.title.split(" ")[0].toLocaleLowerCase();
    (async () => {
      const out: { id: string; title: string; text: string }[] = [];
      for (const m of meetings.slice(0, 8)) {
        try {
          const body = (await api.read(m.id)).body;
          for (const x of body.matchAll(/^\s*>?\s*[-*] \[ \] (.+)$/gm)) {
            const text = x[1].trim();
            if (text.toLocaleLowerCase().includes(first)) out.push({ id: m.id, title: m.title, text });
          }
        } catch {
          // okunamadı
        }
      }
      if (live) setTodos(out.slice(0, 12));
    })();
    return () => {
      live = false;
    };
  }, [meetings, node.title]);

  useEffect(() => {
    if (!calendarBridge || !email) return;
    let live = true;
    calendarBridge.calendarEvents().then(
      (res) => {
        const now = Date.now();
        const ev = (res?.calendars ?? [])
          .flatMap((c) => c.events)
          .filter((e) => !e.when.allDay && e.when.start > now && (e.attendees ?? []).some((a) => a.email?.toLowerCase() === email))
          .sort((a, b) => (a.when.start as number) - (b.when.start as number))[0];
        if (live) setNext(ev ?? null);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [email]);

  const day = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });

  return (
    <div className="person-panel" data-testid="person-panel">
      <div className="person-head">
        <span className="col-badge">
          <Icon name="user-circle" size={14} /> Prosopon
        </span>
        {email && (
          <a className="muted small" href={`mailto:${email}`}>
            {email}
          </a>
        )}
        <span className="grow" />
        {next && (
          <button className="secondary small-btn" onClick={() => openProdromos(next)} title={t("pro.title")}>
            <Icon name="calendar-event" size={14} /> {t("per.next", { when: whenLabel(next) })}
          </button>
        )}
      </div>
      <div className="person-cols">
        <section>
          <h4>{t("per.meetings", { n: meetings.length })}</h4>
          {meetings.length ? (
            <ul>
              {meetings.slice(0, 10).map((m) => (
                <li key={m.id}>
                  <button className="link-btn" onClick={() => onNavigate(m.id)}>
                    {m.title}
                  </button>{" "}
                  <span className="muted small">{day(m.meeting!.start)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">{t("per.noMeetings")}</p>
          )}
        </section>
        {todos.length > 0 && (
          <section>
            <h4>{t("per.todos")}</h4>
            <ul>
              {todos.map((x, i) => (
                <li key={i}>
                  ☐ {x.text}{" "}
                  <button className="link-btn muted small" onClick={() => onNavigate(x.id)}>
                    ({x.title})
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
