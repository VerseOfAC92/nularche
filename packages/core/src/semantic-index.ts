// Anlam bazlı arama: notlar parçalara bölünüp Gemini embedding API'siyle vektöre çevrilir; soru da vektöre çevrilip en
// yakın parçalar bulunur ("geçen ay yazdığım bütçe fikirleri" gibi sorular kelime eşleşmesi olmadan da bulunur).
// Dizin yalnızca bu bilgisayarda tutulur (`.nularche/ai/semantic.json`, Drive'a gitmez) ve yalnızca vektörleri ve
// parçanın nottaki yerini içerir, metni içermez. Kilitli ve Crypta (mühürlü) notlar dizine hiç girmez. Dizin aramada
// artımlı tazelenir; kotayı korumak için tek seferde en fazla CHUNKS_PER_REFRESH parça işlenir.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isLockedBody } from "./note-text.ts";
import type { NodeStore } from "./node-store.ts";

export const SEMANTIC_FILE = ".nularche/ai/semantic.json";
const DIMS = 256;
const CHUNK_CHARS = 1200;
export const CHUNKS_PER_REFRESH = 80;
const BATCH = 40;

type Fetch = typeof fetch;

interface Chunk {
  /** Parçanın nottaki başlangıcı ve uzunluğu (metin dizinde tutulmaz). */
  start: number;
  length: number;
  /** Float32 vektör, base64. */
  vec: string;
}

interface IndexFile {
  v: 1;
  model: string;
  notes: Record<string, { revision: string; chunks: Chunk[] }>;
}

export interface SemanticHit {
  id: string;
  title: string;
  snippet: string;
  score: number;
}

/** Notu boş satırlarda, yaklaşık CHUNK_CHARS uzunluğunda parçalara böler. */
export function chunkText(body: string): { start: number; length: number }[] {
  const out: { start: number; length: number }[] = [];
  const re = /\n\s*\n/g;
  let start = 0;
  let cur = 0;
  let m: RegExpExecArray | null;
  const push = (end: number) => {
    if (body.slice(start, end).trim()) out.push({ start, length: end - start });
    start = end;
  };
  while ((m = re.exec(body))) {
    const end = m.index + m[0].length;
    if (end - start > CHUNK_CHARS && cur > start) push(cur);
    cur = end;
  }
  if (body.length - start > CHUNK_CHARS && cur > start) push(cur);
  push(body.length);
  // Çok uzun tek paragraflar sert bölünür.
  return out.flatMap((c) => {
    const parts = [];
    for (let i = 0; i < c.length; i += CHUNK_CHARS) parts.push({ start: c.start + i, length: Math.min(CHUNK_CHARS, c.length - i) });
    return parts;
  });
}

const encode = (v: number[]) => Buffer.from(new Float32Array(v).buffer).toString("base64");
const decode = (s: string) => {
  const b = Buffer.from(s, "base64");
  return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
};

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Anahtarla kullanılabilen embedding modelini seçer (yeni olan önce). */
export function pickEmbeddingModel(models: { name: string; supportedGenerationMethods?: string[] }[]): string | null {
  const usable = models
    .filter((m) => m.supportedGenerationMethods?.includes("embedContent") || m.supportedGenerationMethods?.includes("batchEmbedContents"))
    .map((m) => m.name.replace(/^models\//, ""));
  const score = (n: string) => (/gemini-embedding/.test(n) ? 2 : /text-embedding/.test(n) ? 1 : 0);
  return usable.sort((a, b) => score(b) - score(a) || b.localeCompare(a))[0] ?? null;
}

export class SemanticIndex {
  private readonly root: string;
  private readonly o: { apiKey: string; model: string; api: string; fetchImpl?: Fetch };

  constructor(root: string, o: { apiKey: string; model: string; api: string; fetchImpl?: Fetch }) {
    this.root = root;
    this.o = o;
  }

  private file(): string {
    return path.join(this.root, SEMANTIC_FILE);
  }

  private async load(): Promise<IndexFile> {
    try {
      const raw = JSON.parse(await readFile(this.file(), "utf8")) as IndexFile;
      if (raw.v === 1 && raw.model === this.o.model && raw.notes) return raw;
    } catch {
      // yok ya da bozuk: baştan
    }
    return { v: 1, model: this.o.model, notes: {} };
  }

  private async save(idx: IndexFile): Promise<void> {
    await mkdir(path.dirname(this.file()), { recursive: true });
    const tmp = `${this.file()}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(idx));
    await rename(tmp, this.file());
  }

  private async embed(texts: string[], task: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"): Promise<number[][]> {
    const res = await (this.o.fetchImpl ?? fetch)(`${this.o.api}/models/${encodeURIComponent(this.o.model)}:batchEmbedContents`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.o.apiKey },
      body: JSON.stringify({
        requests: texts.map((text) => ({ model: `models/${this.o.model}`, content: { parts: [{ text }] }, taskType: task, outputDimensionality: DIMS })),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const data = (await res.json().catch(() => ({}))) as { embeddings?: { values?: number[] }[]; error?: { message?: string } };
    if (!res.ok) throw Object.assign(new Error(data.error?.message ?? res.statusText), { status: res.status });
    return (data.embeddings ?? []).map((e) => e.values ?? []);
  }

  /** Değişen notları dizine ekler (en fazla CHUNKS_PER_REFRESH parça); kalan iş sayısını döndürür. */
  async refresh(store: NodeStore): Promise<{ indexed: number; pending: number }> {
    const idx = await this.load();
    const nodes = await store.list();
    const live = new Set(nodes.map((n) => n.id));
    for (const id of Object.keys(idx.notes)) if (!live.has(id)) delete idx.notes[id];
    const todo = nodes.filter((n) => !n.locked && !n.sealed && idx.notes[n.id]?.revision !== n.revision);
    let budget = CHUNKS_PER_REFRESH;
    let indexed = 0;
    let pending = 0;
    for (const meta of todo) {
      const doc = await store.read(meta.id);
      if (doc.locked || doc.sealed || isLockedBody(doc.body)) {
        delete idx.notes[meta.id];
        continue;
      }
      const text = `${doc.title}\n\n${doc.body}`;
      const chunks = chunkText(text);
      if (chunks.length > budget) {
        pending++;
        continue;
      }
      const vecs: number[][] = [];
      for (let i = 0; i < chunks.length; i += BATCH) vecs.push(...(await this.embed(chunks.slice(i, i + BATCH).map((c) => text.slice(c.start, c.start + c.length)), "RETRIEVAL_DOCUMENT")));
      idx.notes[meta.id] = { revision: doc.revision, chunks: chunks.map((c, i) => ({ ...c, vec: encode(vecs[i] ?? []) })) };
      budget -= chunks.length;
      indexed++;
    }
    await this.save(idx);
    return { indexed, pending };
  }

  async search(store: NodeStore, query: string, limit = 8): Promise<{ hits: SemanticHit[]; pending: number }> {
    const { pending } = await this.refresh(store);
    const idx = await this.load();
    const [q] = await this.embed([query], "RETRIEVAL_QUERY");
    const qv = new Float32Array(q ?? []);
    const scored: { id: string; c: Chunk; score: number }[] = [];
    for (const [id, n] of Object.entries(idx.notes)) for (const c of n.chunks) scored.push({ id, c, score: cosine(qv, decode(c.vec)) });
    scored.sort((a, b) => b.score - a.score);
    const hits: SemanticHit[] = [];
    const seen = new Set<string>();
    for (const s of scored) {
      if (hits.length >= limit) break;
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      try {
        const doc = await store.read(s.id);
        if (doc.locked || doc.sealed) continue;
        const text = `${doc.title}\n\n${doc.body}`;
        hits.push({ id: doc.id, title: doc.title, snippet: text.slice(s.c.start, s.c.start + Math.min(s.c.length, 400)).replace(/\s+/g, " ").trim(), score: Math.round(s.score * 1000) / 1000 });
      } catch {
        // not silinmiş
      }
    }
    return { hits, pending };
  }
}
