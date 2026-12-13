// Epode: kullanıcının kayıtlı Nularche AI komutları (sık kullanılan istemler). Sohbet kutusunda "/" ile ya da
// eylem düğmelerinin yanındaki çiplerle çalıştırılır; Ayarlar → Yapay zekâ'da düzenlenir. Origin'deki ui.json'da
// (tercihler) tutulur, cihazlar arasında eşitlenir. Kullanıcı hiç düzenlemediyse dile göre örnekler gösterilir.

import { getLang } from "../i18n/index.ts";
import { getPref, setPref, usePref } from "../prefs.ts";

export interface Epode {
  id: string;
  name: string;
  prompt: string;
}

const EXAMPLES: Record<"tr" | "en", [string, string][]> = {
  tr: [
    ["Kararlar ve sorumlular", "Bu nottaki kararları ve her işin sorumlusunu kısa bir tablo olarak çıkar; tarih geçiyorsa ekle."],
    ["Takip e-postası", "Bu nottan katılımcılara gönderilecek kısa, nazik bir takip e-postası taslağı yaz: teşekkür, kararlar, sonraki adımlar."],
    ["Riskler ve açık sorular", "Bu nottaki riskleri, belirsizlikleri ve cevaplanmamış soruları madde madde listele."],
    ["Yönetici özeti", "Bu notu yöneticiye gidecek 5 maddelik bir özet olarak yaz: durum, kararlar, engeller, ihtiyaçlar, sonraki adım."],
    ["LinkedIn gönderisi", "Bu nottan, gizli bilgi içermeyen, samimi ve kısa bir LinkedIn gönderisi taslağı yaz."],
  ],
  en: [
    ["Decisions and owners", "Pull the decisions and the owner of each task out of this note as a short table; add dates if mentioned."],
    ["Follow-up email", "Draft a short, friendly follow-up email to the participants from this note: thanks, decisions, next steps."],
    ["Risks and open questions", "List the risks, uncertainties and unanswered questions in this note as bullet points."],
    ["Executive summary", "Write this note as a 5-point summary for a manager: status, decisions, blockers, needs, next step."],
    ["LinkedIn post", "Draft a short, warm LinkedIn post from this note without any confidential details."],
  ],
};

const examples = (): Epode[] => EXAMPLES[getLang() === "en" ? "en" : "tr"].map(([name, prompt], i) => ({ id: `ex-${i}`, name, prompt }));

function clean(raw: unknown): Epode[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((e): e is Epode => !!e && typeof e === "object" && typeof (e as Epode).name === "string" && typeof (e as Epode).prompt === "string")
    .map((e) => ({ id: typeof e.id === "string" && e.id ? e.id : Math.random().toString(36).slice(2, 10), name: e.name.trim().slice(0, 60), prompt: e.prompt.trim().slice(0, 4000) }))
    .filter((e) => e.name && e.prompt)
    .slice(0, 100);
}

export function getEpodes(): Epode[] {
  const raw = getPref<unknown>("epodes", null);
  return raw === null ? examples() : clean(raw);
}

export function useEpodes(): [Epode[], (list: Epode[]) => void] {
  const [raw, setRaw] = usePref<unknown>("epodes", null);
  return [raw === null ? examples() : clean(raw), (list) => setRaw(clean(list))];
}

export function saveEpode(name: string, prompt: string): Epode {
  const e = { id: Math.random().toString(36).slice(2, 10), name: name.trim().slice(0, 60), prompt: prompt.trim().slice(0, 4000) };
  setPref("epodes", [...getEpodes(), e]);
  return e;
}

/** "/" ile başlayan yazı için eşleşen Epode'lar (adın başı ya da içinde). */
export function matchEpodes(list: Epode[], text: string): Epode[] {
  if (!text.startsWith("/")) return [];
  const q = text.slice(1).toLocaleLowerCase();
  if (q.includes("\n")) return [];
  return list.filter((e) => e.name.toLocaleLowerCase().includes(q)).slice(0, 8);
}
