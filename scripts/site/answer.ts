// Sitedeki Eidolon'un soruyu bilgi tabanındaki (knowledge.ts) en uygun yanıtla eşleştirmesi. Tamamen tarayıcıda çalışır.
// Türkçe ve İngilizce için büyük/küçük harf ve Türkçe harfler sadeleştirilir ("Şifreleme" → "sifreleme"). Tek
// sözcüklü anahtarlar sorudaki bir sözcüğün başıyla eşleşir (Türkçe ekler için: "şifre" → "şifrelemek"); dört harften
// kısa anahtarlar yalnızca tam sözcükle eşleşir ("ai" "said"in içinde eşleşmesin). Boşluklu anahtarlar sorunun içinde
// aranır ve daha ağır sayılır.

import type { Entry } from "./knowledge.ts";

const FOLD: Record<string, string> = { ı: "i", İ: "i", ş: "s", ğ: "g", ü: "u", ö: "o", ç: "c", â: "a", î: "i", û: "u" };

/** Küçük harf, Türkçe harfler sadeleşmiş, harf ve rakam dışı boşluk. */
export function normalize(text: string): string {
  return text
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .replace(/[ışğüöçâîû]/g, (c) => FOLD[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface Match {
  entry: Entry;
  score: number;
}

function scoreEntry(entry: Entry, text: string, tokens: string[]): number {
  let score = 0;
  for (const k of entry.keys) {
    const [raw, weight] = typeof k === "string" ? [k, 1] : k;
    const key = normalize(raw);
    if (!key) continue;
    if (key.includes(" ")) {
      if (` ${text} `.includes(` ${key}`)) score += weight * 1.5;
    } else if (key.length < 4 ? tokens.includes(key) : tokens.some((t) => t.startsWith(key))) {
      score += weight;
    }
  }
  return score;
}

/** En iyi eşleşmeler, puana göre (en fazla `limit`); hiçbir anahtar eşleşmezse boş. */
export function rank(question: string, entries: Entry[], limit = 4): Match[] {
  const text = normalize(question);
  const tokens = text.split(" ").filter(Boolean);
  if (!tokens.length) return [];
  return entries
    .map((entry) => ({ entry, score: scoreEntry(entry, text, tokens) }))
    .filter((m) => m.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
