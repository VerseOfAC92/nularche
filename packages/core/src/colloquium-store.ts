// Colloquium'un not deposu işlemleri: toplantı notunu (döküm alt notuyla) oluşturma, kişi sayfaları (Prosopon),
// yinelenen toplantının klasörü, dökümün bölümleri ve saklama süresi dolan dökümleri çöpe taşıma. Kurallar
// colloquium.ts'dedir; burada yalnızca NodeStore ile yazılır. Masaüstünde ve web'de aynı sunucu kodu kullanır.

import {
  initialMeetingBody,
  insertSegmentText,
  markerLine,
  meetingPeople,
  personTitle,
  retentionDue,
  segmentBlock,
  transcriptAudio,
  type MeetingFields,
  type MeetingLabelSet,
  type MeetingPerson,
} from "./colloquium.ts";
import { NodeError } from "./errors.ts";
import { relativeLink, resolveLink } from "./links.ts";
import type { NodeDoc, NodeMeta, NodeStore } from "./node-store.ts";

export type MeetingLabels = Pick<MeetingLabelSet, "arche" | "peopleArche" | "transcript" | "people" | "notes" | "email">;

export interface CreateMeetingInput {
  /** Notun başlığı (tarih ekli, arayüz biçimler). */
  title: string;
  /** Yinelenen toplantının klasör adı (etkinliğin kendi başlığı). */
  seriesTitle?: string;
  start: number;
  end?: number;
  event?: string;
  series?: string;
  attendees?: (MeetingPerson & { self?: boolean })[];
  template?: string;
  /** Toplantı notlarının yeri: bir Node id'si; yoksa "Toplantılar" Arche'si (yoksa oluşturulur). */
  parentNodeId?: string | null;
  /** Yinelenen toplantılar ortak klasörde toplansın. */
  seriesFolders?: boolean;
  /** Katılımcılar için kişi sayfası açılsın; yeri bir Node id'si, yoksa "Kişiler" Arche'si. */
  people?: { enabled: boolean; parentNodeId?: string | null };
  /** Kullanıcının kendi e-postaları (kişi sayfası açılmaz). */
  ownEmails?: string[];
  labels: MeetingLabels;
}

export interface CreateMeetingResult {
  note: NodeDoc;
  /** Zaten vardı (aynı etkinlik için açılmış not). */
  existing: boolean;
  /** Oluşturulan ya da kullanılan yerler (arayüz tercihlere kaydeder). */
  parentNodeId: string;
  peopleParentId?: string;
}

const isMeeting = (n: NodeMeta) => !!n.meeting && !n.meeting.folder;

/** Kök düzeyinde verilen adlı Arche'yi bulur ya da oluşturur. */
async function ensureArche(store: NodeStore, all: NodeMeta[], title: string): Promise<string> {
  const found = all.find((n) => n.parentNodeId === null && n.archeId === n.id && n.title === title && !n.sealed && !n.locked);
  if (found) return found.id;
  return (await store.create({ title, parentNodeId: null })).id;
}

/** Yeri doğrular: var olmalı, kilitli ya da Crypta'da olmamalı (sunucu şifreli notlara yazamaz). */
function usableParent(all: NodeMeta[], id: string | null | undefined): string | null {
  if (!id) return null;
  const n = all.find((x) => x.id === id);
  if (!n || n.locked || n.sealed) return null;
  const arche = n.archeId ? all.find((x) => x.id === n.archeId) : undefined;
  if (arche?.archeLock) return null;
  return n.id;
}

/** Katılımcıların kişi sayfaları: e-postayla, yoksa adla eşleşen sayfa kullanılır; olmayan oluşturulur. */
export async function ensurePeople(
  store: NodeStore,
  people: MeetingPerson[],
  parentNodeId: string | null | undefined,
  labels: Pick<MeetingLabels, "peopleArche" | "email">,
): Promise<{ titles: string[]; parentId: string }> {
  let all = await store.list();
  const parentId = usableParent(all, parentNodeId) ?? (await ensureArche(store, all, labels.peopleArche));
  all = await store.list();
  const pages = all.filter((n) => !!n.person);
  const titles: string[] = [];
  for (const p of people) {
    const title = personTitle(p);
    let page = p.email ? pages.find((n) => n.person?.email === p.email) : undefined;
    page ??= pages.find((n) => n.title.toLocaleLowerCase() === title.toLocaleLowerCase());
    if (!page) {
      const doc = await store.create({ title, parentNodeId: parentId, fields: { person: p.email ? { email: p.email } : {}, icon: "👤" } });
      if (p.email) await store.update(doc.id, { properties: { [labels.email]: p.email } });
      page = doc;
      pages.push(doc);
    } else if (p.email && !page.person?.email) {
      await store.update(page.id, { fields: { person: { email: p.email } } });
    }
    titles.push(page.title);
  }
  return { titles, parentId };
}

/**
 * Toplantı notunu oluşturur (aynı etkinlik için açılmış not varsa onu döndürür): yinelenen toplantıysa dizinin
 * klasörüne, değilse toplantıların yerine; döküm alt notu da oluşturulur.
 */
export async function createMeeting(store: NodeStore, input: CreateMeetingInput): Promise<CreateMeetingResult> {
  const title = input.title.trim().slice(0, 300);
  if (!title) throw new NodeError("invalid", "title_empty");
  if (!Number.isFinite(input.start) || input.start <= 0) throw new NodeError("invalid", "meeting_invalid");
  let all = await store.list();
  if (input.event) {
    const same = all.find((n) => isMeeting(n) && n.meeting!.event === input.event && Math.abs(n.meeting!.start - input.start) < 12 * 3_600_000);
    if (same) return { note: await store.read(same.id), existing: true, parentNodeId: same.parentNodeId ?? same.id };
  }
  const root = usableParent(all, input.parentNodeId) ?? (await ensureArche(store, all, input.labels.arche));
  all = await store.list();
  let parent = root;
  if (input.series && input.seriesFolders) {
    const folder = all.find((n) => n.meeting?.folder && n.meeting.series === input.series && !n.locked && !n.sealed);
    parent = folder
      ? folder.id
      : (await store.create({ title: (input.seriesTitle || title).slice(0, 200), parentNodeId: root, fields: { meeting: { start: input.start, series: input.series, folder: true }, icon: "🔁" } })).id;
  }
  const people = meetingPeople(input.attendees ?? [], input.ownEmails);
  let peopleTitles: string[] = [];
  let peopleParentId: string | undefined;
  if (input.people?.enabled && people.length) {
    const res = await ensurePeople(store, people, input.people.parentNodeId, input.labels);
    peopleTitles = res.titles;
    peopleParentId = res.parentId;
  }
  const meeting: MeetingFields = {
    start: input.start,
    ...(input.end && input.end >= input.start ? { end: input.end } : {}),
    ...(input.event ? { event: input.event.slice(0, 512) } : {}),
    ...(input.series ? { series: input.series.slice(0, 512) } : {}),
    ...(people.length ? { attendees: people } : {}),
    ...(input.template ? { template: input.template.slice(0, 64) } : {}),
  };
  const body = initialMeetingBody({ peopleLabel: input.labels.people, people: peopleTitles, notesHeading: input.labels.notes });
  const note = await store.create({ title, parentNodeId: parent, body, fields: { meeting, icon: "🎙️" } });
  const transcript = await store.create({ title: input.labels.transcript, parentNodeId: note.id, body: "" });
  const updated = await store.update(note.id, { fields: { meeting: { ...meeting, transcript: transcript.id } } });
  return { note: updated, existing: false, parentNodeId: root, ...(peopleParentId ? { peopleParentId } : {}) };
}

/** Toplantı notunun döküm notu (yoksa oluşturulur: eski ya da elle silinmiş döküm). */
export async function transcriptOf(store: NodeStore, meetingId: string, label: string): Promise<NodeDoc> {
  const note = await store.read(meetingId);
  if (!note.meeting || note.meeting.folder) throw new NodeError("invalid", "meeting_invalid");
  if (note.meeting.transcript) {
    try {
      return await store.read(note.meeting.transcript);
    } catch {
      // silinmiş: yenisi açılır
    }
  }
  const transcript = await store.create({ title: label, parentNodeId: note.id, body: "" });
  await store.update(note.id, { fields: { meeting: { ...note.meeting, transcript: transcript.id } } });
  return transcript;
}

/** Notu okuyup değiştirir; arada başka biri yazdıysa (revizyon çakışması) birkaç kez yeniden dener. */
export async function editBody(store: NodeStore, id: string, edit: (body: string) => string): Promise<NodeDoc> {
  for (let i = 0; ; i++) {
    const doc = await store.read(id);
    const next = edit(doc.body);
    if (next === doc.body) return doc;
    try {
      return await store.update(id, { body: next, baseRevision: doc.revision });
    } catch (err) {
      if (i >= 4 || !(err instanceof NodeError) || err.code !== "conflict") throw err;
    }
  }
}

/** Dökümdeki ses kayıtlarının vault yolları: bağlantılar dökümün kendi konumuna göre çözülür. */
export function transcriptAudioPaths(transcript: { path: string; body: string }): string[] {
  return transcriptAudio(transcript.body)
    .map((link) => resolveLink(transcript.path, link))
    .filter((p): p is string => !!p);
}

/** Dökümün sonuna yeni bölüm (başlık + ses kaydı) ekler. `seg.audio` vault yoludur; dosyaya göreli bağlantı yazılır. */
export async function addSegment(store: NodeStore, meetingId: string, seg: { audio: string; startSec: number; endSec: number }, label: string): Promise<NodeDoc> {
  const tr = await transcriptOf(store, meetingId, label);
  return editBody(store, tr.id, (body) => {
    if (transcriptAudioPaths({ path: tr.path, body }).includes(seg.audio)) return body;
    const block = segmentBlock(seg.startSec, seg.endSec, relativeLink(tr.path, seg.audio));
    return `${body.replace(/\s*$/, "")}${body.trim() ? "\n\n" : ""}${block}`;
  });
}

/** Bölümün konuşmalarını yazar (yeniden yazıya dökülürse eskisinin yerini alır). `audio` vault yoludur. */
export async function setSegmentText(store: NodeStore, transcriptId: string, audio: string, text: string): Promise<NodeDoc> {
  const tr = await store.read(transcriptId);
  return editBody(store, transcriptId, (body) => {
    const link = transcriptAudio(body).find((l) => resolveLink(tr.path, l) === audio) ?? relativeLink(tr.path, audio);
    return insertSegmentText(body, link, text);
  });
}

/** Kayıt dışı başlangıcı/bitişi gibi bir işareti dökümün sonuna ekler. */
export async function addMarker(store: NodeStore, meetingId: string, text: string, atSec: number, label: string): Promise<NodeDoc> {
  const tr = await transcriptOf(store, meetingId, label);
  return editBody(store, tr.id, (body) => `${body.replace(/\s*$/, "")}\n\n${markerLine(text, atSec)}\n`);
}

/**
 * Saklama süresi dolan toplantıların dökümünü ses kayıtlarıyla birlikte çöpe taşır (Çöp'ten geri getirilebilir).
 * Toplantı notunun kendisi (toparlanmış not ve kullanıcının notları) kalır.
 */
export async function sweepRetention(store: NodeStore, days: number, now = Date.now()): Promise<{ trashed: number }> {
  if (!days) return { trashed: 0 };
  let trashed = 0;
  for (const n of await store.list()) {
    if (!n.meeting || !retentionDue(n.meeting, days, now)) continue;
    if (n.locked || n.sealed) continue;
    const id = n.meeting.transcript;
    if (id) {
      try {
        const tr = await store.read(id);
        await store.trash(tr.id, { attachments: transcriptAudioPaths(tr) });
        trashed++;
      } catch {
        // döküm zaten yok
      }
    }
    const { transcript: _t, ...rest } = n.meeting;
    await store.update(n.id, { fields: { meeting: { ...rest, audioTrashed: now } } });
  }
  return { trashed };
}
