// Hypomnema: Nularche AI'nın hafızası. Kullanıcının onayladığı kısa kayıtlar (kimlik, tercihler, projeler, kişiler,
// notlar); Nularche AI bir şeyi yalnızca kullanıcı "Hatırla" dediğinde kaydeder, kullanıcı da Ayarlar'dan ekler,
// düzenler ve siler. Bu modül kayıtların tek sahibidir: dosya biçimi, sınırlar, arama ve isteme giren çekirdek.
//
// Konum: varsayılan `.nularche/hypomnema.json` (Google Drive ile eşitlenir; Drive şifreliyse şifreli gider, web
// sürümü de görür). "Yalnızca bu bilgisayarda" seçilirse dosya eşitlenmeyen `.nularche/ai/hypomnema.json`'a taşınır.
// Hangi dosyanın var olduğu, seçimin kendisidir (ikinci bir ayar yoktur).

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { NodeError } from "./errors.ts";

export const MEMORY_SYNCED = ".nularche/hypomnema.json";
export const MEMORY_LOCAL = ".nularche/ai/hypomnema.json";

export const MEMORY_CATEGORIES = ["identity", "preferences", "projects", "people", "notes"] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];
export const isMemoryCategory = (v: unknown): v is MemoryCategory => typeof v === "string" && (MEMORY_CATEGORIES as readonly string[]).includes(v);

export interface MemoryEntry {
  id: string;
  text: string;
  category: MemoryCategory;
  /** Kaydı kim ekledi: kullanıcı (Ayarlar) ya da Nularche AI (kullanıcının onayıyla). */
  source: "user" | "ai";
  createdAt: number;
  updatedAt: number;
}

interface MemoryFile {
  v: 1;
  entries: MemoryEntry[];
}

/** Tek kaydın uzunluğu: hafıza kısa gerçekler içindir, not değil. */
export const MEMORY_TEXT_MAX = 500;
/** En fazla kayıt (kaçak döngülere karşı koruma; normal kullanım buna ulaşmaz). */
export const MEMORY_MAX_ENTRIES = 1000;
/** Her konuşmanın sistem istemine giren çekirdeğin üst sınırı (karakter); gerisi recall_memory ile aranır. */
export const MEMORY_CORE_CHARS = 1500;

function clean(text: unknown): string {
  if (typeof text !== "string") throw new NodeError("invalid", "memory_empty");
  const t = text.replace(/\s+/g, " ").trim();
  if (!t) throw new NodeError("invalid", "memory_empty");
  return t.slice(0, MEMORY_TEXT_MAX);
}

export class AiMemory {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private abs(rel: string): string {
    return path.join(this.root, rel);
  }

  /** Hafızanın bulunduğu yer: yerel dosya varsa yerel, yoksa eşitlenen. */
  async location(): Promise<"synced" | "local"> {
    try {
      await readFile(this.abs(MEMORY_LOCAL));
      return "local";
    } catch {
      return "synced";
    }
  }

  private async file(): Promise<string> {
    return this.abs((await this.location()) === "local" ? MEMORY_LOCAL : MEMORY_SYNCED);
  }

  private async load(): Promise<MemoryEntry[]> {
    try {
      const raw = JSON.parse(await readFile(await this.file(), "utf8")) as Partial<MemoryFile>;
      return (Array.isArray(raw.entries) ? raw.entries : []).filter(
        (e): e is MemoryEntry => !!e && typeof e.id === "string" && typeof e.text === "string" && isMemoryCategory(e.category),
      );
    } catch {
      return [];
    }
  }

  private async save(entries: MemoryEntry[]): Promise<void> {
    const file = await this.file();
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ v: 1, entries } satisfies MemoryFile, null, 2)}\n`);
    await rename(tmp, file);
  }

  async list(): Promise<MemoryEntry[]> {
    return (await this.load()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async add(input: { text: unknown; category?: unknown; source?: "user" | "ai" }): Promise<MemoryEntry> {
    const entries = await this.load();
    const text = clean(input.text);
    // Aynı kayıt ikinci kez eklenmez (yalnızca tarihi yenilenir).
    const same = entries.find((e) => e.text.toLocaleLowerCase("tr") === text.toLocaleLowerCase("tr"));
    if (same) {
      same.updatedAt = Date.now();
      await this.save(entries);
      return same;
    }
    if (entries.length >= MEMORY_MAX_ENTRIES) throw new NodeError("invalid", "memory_full", { max: MEMORY_MAX_ENTRIES });
    const now = Date.now();
    const entry: MemoryEntry = {
      id: randomUUID(),
      text,
      category: isMemoryCategory(input.category) ? input.category : "notes",
      source: input.source === "ai" ? "ai" : "user",
      createdAt: now,
      updatedAt: now,
    };
    await this.save([...entries, entry]);
    return entry;
  }

  async update(id: string, patch: { text?: unknown; category?: unknown }): Promise<MemoryEntry> {
    const entries = await this.load();
    const e = entries.find((x) => x.id === id);
    if (!e) throw new NodeError("not_found", "memory_not_found");
    if (patch.text !== undefined) e.text = clean(patch.text);
    if (isMemoryCategory(patch.category)) e.category = patch.category;
    e.updatedAt = Date.now();
    await this.save(entries);
    return e;
  }

  async remove(id: string): Promise<void> {
    const entries = await this.load();
    const next = entries.filter((e) => e.id !== id);
    if (next.length === entries.length) throw new NodeError("not_found", "memory_not_found");
    await this.save(next);
  }

  /** Her şeyi unut: dosya silinir (eşitlenen kopya da bir sonraki eşitlemede kalkar). */
  async clear(): Promise<void> {
    await rm(this.abs(MEMORY_SYNCED), { force: true });
    await rm(this.abs(MEMORY_LOCAL), { force: true });
  }

  /** Hafızayı eşitlenen ya da yalnızca bu bilgisayardaki dosyaya taşır. */
  async setLocation(where: "synced" | "local"): Promise<void> {
    const from = await this.location();
    if (from === where) return;
    const entries = await this.load();
    const target = this.abs(where === "local" ? MEMORY_LOCAL : MEMORY_SYNCED);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, `${JSON.stringify({ v: 1, entries } satisfies MemoryFile, null, 2)}\n`);
    await rm(this.abs(from === "local" ? MEMORY_LOCAL : MEMORY_SYNCED), { force: true });
  }

  /** Sözcük eşleşmesine göre en ilgili kayıtlar (Türkçe büyük/küçük harf kurallarıyla). */
  async search(query: string, limit = 8): Promise<MemoryEntry[]> {
    const words = query.toLocaleLowerCase("tr").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
    const entries = await this.load();
    if (!words.length) return entries.slice(0, limit);
    return entries
      .map((e) => {
        const text = `${e.category} ${e.text}`.toLocaleLowerCase("tr");
        return { e, score: words.reduce((s, w) => s + (text.includes(w) ? 1 : 0), 0) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.e.updatedAt - a.e.updatedAt)
      .slice(0, limit)
      .map((x) => x.e);
  }

  /**
   * Sistem istemine giren çekirdek: her kategoriden en yeni kayıtlar, toplam MEMORY_CORE_CHARS'ı aşmadan. Sığmayanlar
   * diskte kalır; asistan recall_memory aracıyla arar. Hafıza boşsa boş metin.
   */
  async core(maxChars = MEMORY_CORE_CHARS): Promise<{ text: string; omitted: number }> {
    const entries = await this.list();
    const byCat = MEMORY_CATEGORIES.map((c) => entries.filter((e) => e.category === c));
    const lines: string[] = [];
    let used = 0;
    let taken = 0;
    // Kategoriler sırayla birer birer: bir kategorideki çok sayıda kayıt diğerlerini istemden itmesin.
    for (let round = 0; round < MEMORY_MAX_ENTRIES; round++) {
      let added = false;
      for (const list of byCat) {
        const e = list[round];
        if (!e) continue;
        const line = `- (${e.category}) ${e.text}`;
        if (used + line.length + 1 > maxChars) continue;
        lines.push(line);
        used += line.length + 1;
        taken++;
        added = true;
      }
      if (!added) break;
    }
    return { text: lines.join("\n"), omitted: entries.length - taken };
  }
}
