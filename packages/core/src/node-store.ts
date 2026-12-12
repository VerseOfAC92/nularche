// Node deposu: bir Origin klasöründeki Markdown dosyalarının tek sahibi.
// Sunucu ve MCP sunucusu Node'lara yalnızca bu modül üzerinden erişir.
//
// Nularche ortak dili:
//   Origin  – kök veri kasası (bu klasör)
//   Arche   – Origin kökündeki Node'lar (ana sütunlar/projeler)
//   Node    – her sayfa; bir `.md` dosyası. Alt Node'u olan Node klasör notudur: `a/b/b.md`, alt Node'ları `a/b/` içinde (layout.ts)
//   Shadow  – `Shadow/` klasöründeki henüz bir Arche'ye bağlanmamış ham notlar (gelen kutusu)
// Kimlik (id) frontmatter'da saklanır ve yeniden adlandırma/taşımada değişmez.
// Ekler Origin kökündeki `Attachments/` klasörüne yazılır.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { childDirOf, containerDirOf, isFolderNote, notePathFor, ownerPathsOf, unitNameOf } from "./layout.ts";
import { extractLinks, relativeLink, resolveLink, rewriteLinks } from "./links.ts";
import { parseNodeFile, revisionOf, serializeNodeFile, slugify, type Frontmatter } from "./node-file.ts";
import { bodyFacts, fillTemplate, isLockedBody, plainText, renameTagInBody, tagKey } from "./note-text.ts";
import { markForPurge } from "./drive-sync.ts";
import { moveAnnotations } from "./annotations.ts";
import { extractWikiLinks, wikiResolver } from "./wikilinks.ts";
import { canvasFiles, rewriteCanvasFiles } from "./canvas.ts";
import { rewriteWhiteboardFiles, whiteboardFiles } from "./whiteboard.ts";
import { findAllMentions, rewriteWritingFiles, writingFiles, writingKindOf } from "./writing.ts";
export { findAllMentions } from "./writing.ts";

export { parseNodeFile, revisionOf, serializeNodeFile, slugify } from "./node-file.ts";

export { NodeError, type NodeErrorCode } from "./errors.ts";
import { NodeError } from "./errors.ts";
import { parseMeetingFields, parsePersonFields, type MeetingFields, type PersonFields } from "./colloquium.ts";

export type LayoutMode = "stream" | "canvas" | "manuscript" | "outline" | "cards" | "wiki" | "whiteboard";
export const LAYOUT_MODES: readonly LayoutMode[] = ["stream", "canvas", "manuscript", "outline", "cards", "wiki", "whiteboard"];
const isLayout = (v: unknown): v is LayoutMode => typeof v === "string" && (LAYOUT_MODES as readonly string[]).includes(v) && v !== "stream";
/** Gövdesi serbest metin değil, yapılandırılmış veri olan düzenler (anılış ve wiki bağlantısı aranmaz). */
const STRUCTURED = new Set<LayoutMode>(["canvas", "manuscript", "outline", "cards", "whiteboard"]);

/** Frontmatter'da tutulan, uygulamanın anlamlandırdığı isteğe bağlı Node alanları. */
export interface PageFields {
  /**
   * `canvas`: serbest tuval; `whiteboard`: Tabula beyaz tahtası; `manuscript`, `outline`, `cards`: yazma projeleri (bkz. writing.ts); `wiki`: alt sayfaları
   * wiki girdileri olan başvuru kitaplığı. Yoksa dikey akış (stream).
   */
  layout?: LayoutMode;
  /** Emoji ikon. */
  icon?: string;
  /** Kapak: renk/gradyan adı, http(s) URL'si ya da göreli resim yolu. */
  cover?: string;
  /** Kardeşler arasında elle sıralama. */
  order?: number;
  favorite?: boolean;
  template?: boolean;
  publish?: boolean;
  /** Veritabanı satırının özellik değerleri. */
  props?: Record<string, unknown>;
  /** Veritabanı sayfasının şeması ve görünümleri. */
  database?: Record<string, unknown>;
  /** Not listelerinde en üstte gösterilir. */
  pinned?: boolean;
  /** Gövde parola ile şifrelidir (bkz. note-text.ts). */
  locked?: boolean;
  /** Sayfanın yazı tipi: `serif`, `sans`, `mono` ya da bir yazı tipi ailesinin adı. */
  font?: string;
  /** Sayfanın yazı boyutu (px). */
  fontSize?: number;
  /** Koyu temada bu not açık zeminde gösterilir. */
  lightBg?: boolean;
  /** İşaretlenen yapılacaklar listenin sonuna taşınır. */
  sortChecked?: boolean;
  /** Kelime hedefi (sayfa ya da manuskriptin toplamı için). */
  wordGoal?: number;
  /** Wiki kategorisi: bu kategoride oluşturulan girdilere eklenecek özellik alanları ("hızlı bilgiler" şablonu). */
  wikiFields?: string[];
  /** Wiki girdisi: anma tespiti (notlarda adının altının çizilmesi ve "Geçtiği yerler") kapalı. */
  noMentions?: boolean;
  /** Başlığın biçimli hâli (kalın, italik, renk… satır içi HTML). Düz başlık `title`dır; bu yalnızca görünümdür. */
  titleRich?: string;
  /** Şifreli Arche: Arche'nin bütün notları tek parolayla şifrelidir. Yalnızca anahtar türetme parametreleri ve parola
   *  denetim değeri tutulur (parola ya da anahtar asla yazılmaz). */
  archeLock?: ArcheLockFields;
  /**
   * Crypta zarfı: tam şifreli Arche'deki (archeLock.v 2) notun başlığı, sayfa alanları, özellikleri ve ağaçtaki yeri,
   * Arche'nin anahtarıyla şifrelenmiş hâlde. Mühürlü dosyada bunların hiçbiri açık yazılmaz; dosya adı rastgeledir
   * ve not Arche klasöründe düz durur (ağaç yapısı yalnızca zarfta). Zarfı yalnızca arayüz açar (web/src/crypta.ts).
   */
  sealed?: string;
  /** Colloquium: toplantı notu ya da yinelenen toplantının klasörü (bkz. colloquium.ts). */
  meeting?: MeetingFields;
  /** Prosopon: kişi sayfası (toplantı katılımcısı). */
  person?: PersonFields;
}

export interface ArcheLockFields {
  salt: string;
  iter: number;
  check: string;
  hint?: string;
  /** 2: tam şifreleme (başlıklar, özellikler ve ağaç da şifreli). Yoksa yalnızca not gövdeleri şifrelidir. */
  v?: 2;
}

/** Mühürlü notların diskteki başlığı: gerçek başlık Crypta zarfındadır. */
export const SEALED_TITLE = "Crypta";
/** Mühürlü notların dosya/klasör adı: anlamsız, rastgele. */
const SEALED_NAME = /^c[0-9a-z]{12}$/;
/** Mühürlü dosyada açık kalabilen alanlar; diğer bütün alanlar ve kullanıcı özellikleri zarfın içindedir. */
const SEALED_PLAIN_FIELDS = new Set<string>(["locked", "sealed", "archeLock"]);
/** Zarf boyutunun üst sınırı (base64). */
const SEALED_MAX = 4 * 1024 * 1024;

function sealedName(): string {
  const bytes = randomBytes(12);
  let out = "c";
  for (const b of bytes) out += "0123456789abcdefghijklmnopqrstuvwxyz"[b % 36];
  return out;
}

export const PAGE_FIELD_KEYS = [
  "layout",
  "icon",
  "cover",
  "order",
  "favorite",
  "template",
  "publish",
  "props",
  "database",
  "pinned",
  "locked",
  "font",
  "fontSize",
  "lightBg",
  "sortChecked",
  "wordGoal",
  "wikiFields",
  "noMentions",
  "titleRich",
  "archeLock",
  "sealed",
  "meeting",
  "person",
] as const;
export type PageFieldKey = (typeof PAGE_FIELD_KEYS)[number];

/** Kullanıcı özelliği olarak düzenlenemeyen frontmatter anahtarları (kimlik ve uygulama alanları). */
const RESERVED_KEYS = new Set<string>(["id", "title", "created", "updated", ...PAGE_FIELD_KEYS]);

/** Frontmatter'daki kullanıcı özellikleri ("Properties"): uygulamanın kendi alanları dışındaki anahtarlar. */
export function userProperties(fm: Frontmatter): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fm).filter(([k]) => !RESERVED_KEYS.has(k)));
}

/** Tek değer ya da liste olarak yazılmış metin özelliğini listeye çevirir (`aliases: Plan` ya da `aliases: [Plan, P]`). */
function stringList(v: unknown): string[] {
  const items = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return items.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);
}

/** Dosya geçmişi: aynı nottan iki anlık görüntü arasında en az bu kadar süre geçer. */
const HISTORY_INTERVAL_MS = 5 * 60_000;
/** Not başına saklanan en fazla anlık görüntü. */
const HISTORY_LIMIT = 60;
export type PageFieldPatch = { [K in PageFieldKey]?: PageFields[K] | null };

export interface NodeMeta extends PageFields {
  id: string;
  title: string;
  /** Origin'e göre POSIX yolu, ör. `Projeler/Toplanti.md`. */
  path: string;
  /** Üst Node'un id'si; Arche'ler ve Shadow'daki kök notlar için null. */
  parentNodeId: string | null;
  /** Bağlı olduğu Arche (kök ata) id'si; Shadow'daki Node'lar için null. Arche'nin kendisi için kendi id'si. */
  archeId: string | null;
  layoutMode: LayoutMode;
  /** Unix zamanı (ms). */
  createdAt: number;
  updatedAt: number;
  revision: string;
  /** Gövdedeki #etiketler. */
  tags: string[];
  /** Gövdenin düz metin başlangıcı (kilitli notlarda boş). */
  excerpt: string;
  /** Gövdedeki ilk görselin Origin yolu. */
  image: string | null;
  /** Yapılacak sayısı ve işaretli olanlar. */
  todos: number;
  done: number;
  /** Ek (resim, dosya, ses, çizim) sayısı. */
  attachments: number;
  words: number;
  /** Frontmatter'daki `aliases` (takma adlar); wiki bağlantıları ve hızlı geçişte kullanılır. */
  aliases: string[];
}

export interface NodeDoc extends NodeMeta {
  body: string;
  /** Kullanıcının frontmatter özellikleri (uygulamanın kendi alanları hariç). */
  properties: Record<string, unknown>;
}

/** Bağlantı grafiği: Node'lar, aralarındaki bağlantılar ve var olmayan hedeflere giden wiki bağlantıları. */
export interface LinkGraph {
  nodes: { id: string; title: string; path: string; tags: string[]; archeId: string | null }[];
  links: { source: string; target: string }[];
  unresolved: { source: string; name: string }[];
}

/** Bir notun giden bağlantıları: çözülenler ve çözülemeyen wiki hedefleri. */
export interface OutgoingLinks {
  linked: NodeMeta[];
  unresolved: string[];
}

/** Notun başlığını ya da takma adını bağlantısız olarak anan başka bir not. */
export interface MentionHit {
  id: string;
  title: string;
  snippet: string;
}

/** Dosya geçmişindeki bir anlık görüntü. */
export interface HistoryEntry {
  /** Anlık görüntünün zamanı (ms); kimlik olarak da kullanılır. */
  at: number;
  size: number;
  /** Elle oluşturulmuş kontrol noktasının adı; otomatik anlık görüntülerde yok. Kontrol noktaları kendiliğinden silinmez. */
  label?: string;
}

/** Not başına saklanan en fazla kontrol noktası. */
export const CHECKPOINT_LIMIT = 30;

/** Bir wiki sayfasının girdisi (alt sayfası olan girdiler aynı zamanda kategoridir). */
export interface WikiEntry {
  id: string;
  title: string;
  path: string;
  parentNodeId: string | null;
  /** Wiki köküne göre derinlik (doğrudan alt sayfa = 0). */
  depth: number;
  category: boolean;
  aliases: string[];
  icon?: string;
  excerpt: string;
  properties: Record<string, unknown>;
  wikiFields?: string[];
  noMentions?: boolean;
  updatedAt: number;
}

/** Wiki girdisinin adının (ya da takma adının) geçtiği not. */
export interface WikiMention {
  id: string;
  title: string;
  count: number;
  snippet: string;
}

/** Notlarda altı çizilecek wiki girdisi adları. */
export interface WikiTerm {
  id: string;
  title: string;
  path: string;
  names: string[];
}

/** `Attachments/` klasöründeki bir dosya ve ona bağlantı veren Node'lar. */
export interface AttachmentInfo {
  path: string;
  name: string;
  size: number;
  modifiedAt: number;
  kind: "image" | "audio" | "video" | "drawing" | "pdf" | "file";
  refs: { id: string; title: string }[];
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface SearchHit {
  id: string;
  title: string;
  path: string;
  score: number;
  snippet: string;
}

export const TRASH_DIR = ".trash";
export const ATTACHMENTS_DIR = "Attachments";
/** Eski sürümlerin ek klasörü; açılışta ATTACHMENTS_DIR'e taşınır ve bağlantılar güncellenir. */
export const LEGACY_ATTACHMENTS_DIR = "ekler";
export const SHADOW_DIR = "Shadow";
/** `move` ve `create` için Shadow hedefi. */
export const SHADOW = "shadow";

/** Çöpteki bir öğe: `.trash/<zaman>/` klasörü (Node dosyası, alt Node klasörü ve konum kaydı). */
export interface TrashEntry {
  /** Çöp klasörünün adı (zaman damgası); geri getirme ve silmede kimlik olarak kullanılır. */
  entry: string;
  nodeId: string | null;
  title: string;
  /** Silinmeden önceki yolu; eski sürümlerin çöpe attıklarında bilinmez (null). */
  originalPath: string | null;
  trashedAt: number;
  /** Birlikte çöpe giden alt Node sayısı. */
  childCount: number;
  /** Notla birlikte çöpe giden ekler (Origin yolları). */
  attachments?: string[];
}

const TRASH_META = ".nularche-trash.json";
/** Çöp öğesinde notla birlikte çöpe giden eklerin klasörü (adı noktayla başlar: not olarak sayılmaz). */
const TRASH_ATTACHMENTS = ".attachments";

export interface ShadowView {
  /** `Shadow/` gelen kutusundaki ham notlar. */
  inbox: NodeMeta[];
  /** Hiçbir Node'a bağlantı vermeyen ve bağlantı almayan, Arche olmayan Node'lar. */
  unlinked: NodeMeta[];
}

function asString(v: unknown): string | undefined {
  if (typeof v === "string") return v;
  if (v instanceof Date) return v.toISOString();
  return undefined;
}

function pageFields(fm: Frontmatter): PageFields {
  const out: PageFields = {};
  if (isLayout(fm.layout)) out.layout = fm.layout;
  if (typeof fm.icon === "string" && fm.icon) out.icon = fm.icon;
  if (typeof fm.cover === "string" && fm.cover) out.cover = fm.cover;
  if (typeof fm.order === "number" && Number.isFinite(fm.order)) out.order = fm.order;
  if (fm.favorite === true) out.favorite = true;
  if (fm.template === true) out.template = true;
  if (fm.publish === true) out.publish = true;
  if (fm.props && typeof fm.props === "object" && !Array.isArray(fm.props)) out.props = fm.props as Record<string, unknown>;
  if (fm.database && typeof fm.database === "object" && !Array.isArray(fm.database)) out.database = fm.database as Record<string, unknown>;
  if (fm.pinned === true) out.pinned = true;
  if (fm.locked === true) out.locked = true;
  if (typeof fm.font === "string" && fm.font) out.font = fm.font;
  if (typeof fm.fontSize === "number" && fm.fontSize >= 8 && fm.fontSize <= 48) out.fontSize = fm.fontSize;
  if (fm.lightBg === true) out.lightBg = true;
  if (fm.sortChecked === true) out.sortChecked = true;
  if (typeof fm.wordGoal === "number" && Number.isFinite(fm.wordGoal) && fm.wordGoal >= 1 && fm.wordGoal <= 10_000_000) out.wordGoal = Math.round(fm.wordGoal);
  if (Array.isArray(fm.wikiFields)) {
    const fields = fm.wikiFields.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().slice(0, 64));
    if (fields.length) out.wikiFields = [...new Set(fields)].slice(0, 40);
  }
  if (fm.noMentions === true) out.noMentions = true;
  const meeting = parseMeetingFields(fm.meeting);
  if (meeting) out.meeting = meeting;
  const person = parsePersonFields(fm.person);
  if (person) out.person = person;
  if (typeof fm.titleRich === "string" && fm.titleRich && fm.titleRich.length <= 8000) out.titleRich = fm.titleRich;
  const al = fm.archeLock as Record<string, unknown> | undefined;
  if (al && typeof al === "object" && typeof al.salt === "string" && typeof al.check === "string" && typeof al.iter === "number" && al.iter >= 100_000) {
    out.archeLock = {
      salt: al.salt,
      iter: al.iter,
      check: al.check,
      ...(typeof al.hint === "string" && al.hint ? { hint: al.hint.slice(0, 200) } : {}),
      ...(al.v === 2 ? { v: 2 as const } : {}),
    };
  }
  if (typeof fm.sealed === "string" && fm.sealed && fm.sealed.length <= SEALED_MAX) out.sealed = fm.sealed;
  return out;
}

/** Gövde etiketleri ve frontmatter `tags` alanı (tekrarsız, ilk yazılış biçimiyle). */
function mergeTags(body: string[], front: string[]): string[] {
  const seen = new Map<string, string>();
  for (const t of [...body, ...front]) if (t && !seen.has(tagKey(t))) seen.set(tagKey(t), t);
  return [...seen.values()];
}

/** Frontmatter'ında id olmayan (dışarıdan eklenmiş) dosyalar için yoldan türetilen kararlı id. */
function derivedId(seed: string): string {
  const h = createHash("sha256").update(`nularche:${seed}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Gövdenin sonuna metin eklenmiş hâli: boş satırla ayrılır (gövde boşsa ayraç yok). */
export function appendedBody(body: string, text: string): string {
  const sep = body.trim() === "" ? "" : body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
  return `${body}${sep}${text}`;
}

/** Mühürlü notun diskteki frontmatter'ı: kimlik, zamanlar ve kilit alanları dışında hiçbir şey açık yazılmaz. */
function sealedFrontmatter(fm: Frontmatter): Frontmatter {
  const out: Frontmatter = { id: fm.id, title: SEALED_TITLE, created: fm.created, updated: fm.updated };
  for (const [k, v] of Object.entries(fm)) if (SEALED_PLAIN_FIELDS.has(k) && v != null) out[k] = v;
  return out;
}

/** Uygulamanın yazacağı frontmatter: diskteki değerler korunur, eksik kimlik alanları bellekteki meta'dan tamamlanır. */
function completeFrontmatter(fm: Frontmatter, meta: Pick<NodeMeta, "id" | "title" | "createdAt" | "updatedAt">): Frontmatter {
  return { id: meta.id, title: meta.title, created: iso(meta.createdAt), updated: iso(meta.updatedAt), ...fm };
}

/** Kapak göreli bir dosya yoluysa (renk ya da URL değilse) not ya da hedef taşınınca yeni göreli yolu verir. */
function rewriteCover(cover: string | undefined, oldPath: string, newPath: string, moved: Map<string, string>): string | undefined {
  if (!cover || /^[a-z]+:|^gradient-/i.test(cover)) return cover;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(oldPath), cover));
  const next = moved.get(target) ?? target;
  if (next === target && newPath === oldPath) return cover;
  return path.posix.relative(path.posix.dirname(newPath), next);
}

/** Taranmayan klasörler (gizli klasörler zaten atlanır). */
const IGNORED_DIRS = new Set(["node_modules"]);

/** Kod ve bağlantı içindeki metni maskeler (anılış ararken bağlantı metni sayılmasın). Uzunluk korunur. */
function maskLinks(body: string): string {
  return body
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (m) => m.replace(/[^\n]/g, " "))
    .replace(/`[^`\n]+`|!?\[[^\]]*\]\([^)]*\)|!?\[\[[^\]]*\]\]|^---\n[\s\S]*?\n---/gm, (m) => m.replace(/[^\n]/g, " "));
}

/** Metinde adlardan birinin kelime sınırlarıyla geçtiği ilk konum (Türkçe büyük/küçük harf duyarsız); yoksa -1. */
function findMention(text: string, names: string[]): number {
  const lower = text.toLocaleLowerCase("tr");
  let best = -1;
  for (const name of names) {
    const n = name.toLocaleLowerCase("tr");
    for (let i = lower.indexOf(n); i >= 0; i = lower.indexOf(n, i + 1)) {
      const before = lower[i - 1];
      const after = lower[i + n.length];
      if ((!before || !/[\p{L}\p{N}_]/u.test(before)) && (!after || !/[\p{L}\p{N}_]/u.test(after))) {
        if (best < 0 || i < best) best = i;
        break;
      }
    }
  }
  return best;
}

function lowerTr(s: string): string {
  return s.toLocaleLowerCase("tr");
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

/** Yapılandırılmış düzenlerin (tuval, manuskript, taslak, kartlar) gövdesinde başvurulan Origin yolları. */
function refFiles(layout: LayoutMode, body: string): string[] {
  if (layout === "canvas") return canvasFiles(body);
  if (layout === "whiteboard") return whiteboardFiles(body);
  const kind = writingKindOf(layout);
  return kind ? writingFiles(kind, body) : [];
}

function rewriteRefFiles(layout: LayoutMode, body: string, moved: Map<string, string>): string {
  if (layout === "canvas") return rewriteCanvasFiles(body, moved);
  if (layout === "whiteboard") return rewriteWhiteboardFiles(body, moved);
  const kind = writingKindOf(layout);
  return kind ? rewriteWritingFiles(kind, body, moved) : body;
}



interface CacheEntry {
  mtimeMs: number;
  size: number;
  meta: Omit<NodeMeta, "parentNodeId" | "archeId">;
  body: string;
  frontmatter: Frontmatter;
}

interface Loaded {
  meta: NodeMeta;
  body: string;
  frontmatter: Frontmatter;
}

export class NodeStore {
  readonly root: string;
  /** Mutlak yol → son okunan içerik; mtime/boyut değişmedikçe dosya yeniden okunmaz. */
  private cache = new Map<string, CacheEntry>();

  /** Önbelleği boşaltır (Origin dışarıdan toplu değiştiğinde, ör. anlık görüntüden geri yüklemede). */
  invalidate(): void {
    this.cache.clear();
  }

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /** Vault'a göre bir yolu mutlak yola çevirir; vault dışına ve gizli klasörlere çıkışı reddeder. */
  abs(relPath: string): string {
    if (typeof relPath !== "string" || relPath === "" || path.isAbsolute(relPath) || relPath.includes("\0")) {
      throw new NodeError("invalid", "invalid_path", { path: relPath });
    }
    const resolved = path.resolve(this.root, relPath);
    const rel = path.relative(this.root, resolved);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new NodeError("invalid", "path_outside_vault", { path: relPath });
    }
    if (rel.split(path.sep).some((seg) => seg.startsWith("."))) {
      throw new NodeError("invalid", "hidden_path", { path: relPath });
    }
    return resolved;
  }

  private async atomicWrite(absPath: string, content: string | Uint8Array): Promise<void> {
    await mkdir(path.dirname(absPath), { recursive: true });
    const tmp = path.join(path.dirname(absPath), `.${path.basename(absPath)}.${randomUUID()}.tmp`);
    await writeFile(tmp, content);
    await rename(tmp, absPath);
  }

  private async collectFiles(dir: string, out: string[]): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir === this.root && entry.name === ATTACHMENTS_DIR) continue;
        if (IGNORED_DIRS.has(entry.name)) continue;
        await this.collectFiles(full, out);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) out.push(full);
    }
  }

  /**
   * Dosyayı okur. Okuma asla dosyayı değiştirmez: frontmatter'ı eksik (dışarıdan eklenmiş) dosyaların
   * id/başlık/tarihleri bellekte türetilir ve ancak Node uygulamada düzenlendiğinde dosyaya yazılır.
   */
  private async loadFile(absPath: string): Promise<CacheEntry> {
    const st = await stat(absPath);
    const cached = this.cache.get(absPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
    const text = await readFile(absPath, "utf8");
    const parsed = parseNodeFile(text);
    const fm = parsed.frontmatter;
    const rel = toPosix(path.relative(this.root, absPath));
    const id = asString(fm.id) || derivedId(rel);
    const title = asString(fm.title) || path.basename(absPath, path.extname(absPath));
    const created = asString(fm.created);
    const updated = asString(fm.updated);
    const facts = bodyFacts(parsed.body);
    const image = facts.image ? resolveLink(rel, facts.image) : null;
    const entry: CacheEntry = {
      mtimeMs: st.mtimeMs,
      size: st.size,
      frontmatter: fm,
      body: parsed.body,
      meta: {
        id,
        title,
        path: rel,
        createdAt: (created && Date.parse(created)) || st.birthtimeMs,
        updatedAt: (updated && Date.parse(updated)) || st.mtimeMs,
        revision: revisionOf(text),
        layoutMode: isLayout(fm.layout) ? fm.layout : "stream",
        tags: mergeTags(facts.tags, stringList(fm.tags).map((t) => t.replace(/^#/, ""))),
        excerpt: facts.excerpt,
        image,
        todos: facts.todos,
        done: facts.done,
        attachments: facts.attachments,
        words: facts.words,
        aliases: stringList(fm.aliases),
        ...pageFields(fm),
        ...(facts.locked ? { locked: true } : {}),
      },
    };
    // Mühürlü not: diskte ne yazarsa yazsın başlık, takma ad ve etiketler açık gösterilmez.
    if (entry.meta.sealed) entry.meta = { ...entry.meta, title: SEALED_TITLE, aliases: [], tags: [], excerpt: "" };
    this.cache.set(absPath, entry);
    return entry;
  }

  private async loadAll(): Promise<Map<string, Loaded>> {
    const files: string[] = [];
    await this.collectFiles(this.root, files);
    const live = new Set(files);
    for (const key of this.cache.keys()) if (!live.has(key)) this.cache.delete(key);
    const byPath = new Map<string, CacheEntry>();
    for (const file of files) {
      try {
        const loaded = await this.loadFile(file);
        byPath.set(loaded.meta.path, loaded);
      } catch (err) {
        // Tarama sırasında silinen/taşınan dosya: atla.
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    const byId = new Map<string, Loaded>();
    for (const entry of byPath.values()) {
      const { body, frontmatter } = entry;
      let { meta } = entry;
      // Kopyalanmış dosyada çakışan id: dosyaya dokunmadan ikinciye yoldan türetilmiş id ver;
      // Node düzenlendiğinde bu id frontmatter'a yazılır.
      if (byId.has(meta.id)) meta = { ...meta, id: derivedId(`dup:${meta.path}`) };
      const dir = containerDirOf(meta.path);
      const owner = (d: string) => ownerPathsOf(d).map((p) => byPath.get(p)).find((e) => e && e.meta.path !== meta.path);
      const parent = dir === "" || dir === SHADOW_DIR ? undefined : owner(dir);
      const top = meta.path.split("/")[0];
      const inShadow = top === SHADOW_DIR && meta.path.includes("/");
      const arche = inShadow
        ? undefined
        : top.endsWith(".md") && !meta.path.includes("/")
          ? entry
          : ownerPathsOf(top).map((p) => byPath.get(p)).find(Boolean);
      byId.set(meta.id, { meta: { ...meta, parentNodeId: parent?.meta.id ?? null, archeId: arche?.meta.id ?? null }, body, frontmatter });
    }
    return byId;
  }

  private sortSiblings(a: NodeMeta, b: NodeMeta): number {
    const oa = a.order ?? Number.POSITIVE_INFINITY;
    const ob = b.order ?? Number.POSITIVE_INFINITY;
    if (oa !== ob) return oa - ob;
    return a.title.localeCompare(b.title, "tr");
  }

  async list(options: { parentNodeId?: string | null } = {}): Promise<NodeMeta[]> {
    const all = [...(await this.loadAll()).values()].map((n) => n.meta);
    const filtered = options.parentNodeId === undefined ? all : all.filter((m) => m.parentNodeId === options.parentNodeId);
    return filtered.sort((a, b) => (a.parentNodeId === b.parentNodeId ? this.sortSiblings(a, b) : a.path.localeCompare(b.path, "tr")));
  }

  /** id veya vault yoluyla (".md" uzantısı isteğe bağlı) notu bulur. */
  private async find(ref: string, all?: Map<string, Loaded>): Promise<Loaded> {
    all ??= await this.loadAll();
    const byId = all.get(ref);
    if (byId) return byId;
    const wanted = toPosix(ref.toLowerCase().endsWith(".md") ? ref : `${ref}.md`);
    // Klasör notları klasör yoluyla da bulunur ("Projeler" → "Projeler/Projeler.md").
    const folderNote = ref.toLowerCase().endsWith(".md") ? null : `${toPosix(ref)}/${path.posix.basename(toPosix(ref))}.md`;
    for (const n of all.values()) if (n.meta.path === wanted || n.meta.path === folderNote) return n;
    throw new NodeError("not_found", "node_not_found", { ref });
  }

  async read(ref: string): Promise<NodeDoc> {
    const { meta, body, frontmatter } = await this.find(ref);
    return { ...meta, body, properties: userProperties(frontmatter) };
  }

  private async exists(rel: string): Promise<boolean> {
    try {
      await stat(this.abs(rel));
      return true;
    } catch {
      return false;
    }
  }

  /** Klasörde boş bir Node adı (hem `ad.md` hem `ad/` boş olmalı). `except`: Node'un şu anki adı (kendisiyle çakışmaz). */
  private async uniqueName(dirRel: string, title: string, except?: string): Promise<string> {
    const slug = slugify(title);
    for (let i = 1; ; i++) {
      const name = i === 1 ? slug : `${slug} ${i}`;
      if (except !== undefined && name.toLowerCase() === except.toLowerCase()) return name;
      if (!dirRel && [ATTACHMENTS_DIR, SHADOW_DIR].some((d) => d.toLowerCase() === name.toLowerCase())) continue;
      const base = dirRel ? `${dirRel}/${name}` : name;
      if (!(await this.exists(`${base}.md`)) && !(await this.exists(base))) return name;
    }
  }

  /** Alt Node eklenecek Node'u klasör notuna çevirir (`a/b.md` → `a/b/b.md`) ve alt klasörünü döndürür. */
  private async ensureChildDir(parent: Loaded): Promise<string> {
    const p = parent.meta.path;
    if (isFolderNote(p) || (await this.exists(p.slice(0, -3)))) {
      if (!isFolderNote(p)) await this.relocate(p, containerDirOf(p), parent.meta.title, unitNameOf(p));
      return childDirOf((await this.find(parent.meta.id)).meta.path);
    }
    const target = notePathFor(containerDirOf(p), unitNameOf(p), true);
    await this.renameAndRewrite([[p, target]], new Map([[p, target]]));
    return childDirOf(target);
  }

  /** `parentNodeId`: üst Node id'si, kök (yeni Arche) için null, gelen kutusu için `SHADOW`. */
  async create(input: { title: string; parentNodeId?: string | null; body?: string; fields?: PageFields }): Promise<NodeDoc> {
    const title = input.title?.trim();
    if (!title) throw new NodeError("invalid", "title_empty");
    let dirRel = "";
    let sealedInto = false;
    if (input.parentNodeId === SHADOW) dirRel = SHADOW_DIR;
    else if (input.parentNodeId) {
      const all = await this.loadAll();
      const parent = await this.find(input.parentNodeId, all);
      // Tam şifreli Arche'ye mühürlü not: ağaçtaki yeri zarfta durur, dosya Arche klasöründe düz ve rastgele adlıdır.
      const crypta = input.fields?.sealed ? this.cryptaRoot(all, parent.meta.archeId) : undefined;
      sealedInto = !!crypta;
      dirRel = await this.ensureChildDir(crypta ?? parent);
    }
    const rel = notePathFor(dirRel, sealedInto ? await this.freeSealedName(dirRel) : await this.uniqueName(dirRel, title), false);
    const now = new Date().toISOString();
    const fields = Object.fromEntries(
      Object.entries(input.fields ?? {}).filter(([k, v]) => (PAGE_FIELD_KEYS as readonly string[]).includes(k) && v != null),
    );
    const fm: Frontmatter = { id: randomUUID(), title, created: now, updated: now, ...fields };
    const text = serializeNodeFile(fields.sealed ? sealedFrontmatter(fm) : fm, input.body ?? "");
    await this.atomicWrite(this.abs(rel), text);
    return this.read(rel);
  }

  /** Tam şifreli (archeLock.v 2) Arche'nin kök Node'u; Arche tam şifreli değilse undefined. */
  private cryptaRoot(all: Map<string, Loaded>, archeId: string | null): Loaded | undefined {
    const root = archeId ? all.get(archeId) : undefined;
    return root && root.meta.archeLock?.v === 2 ? root : undefined;
  }

  /** Klasörde boş, rastgele bir mühürlü not adı. */
  private async freeSealedName(dirRel: string): Promise<string> {
    for (;;) {
      const name = sealedName();
      const base = dirRel ? `${dirRel}/${name}` : name;
      if (!(await this.exists(`${base}.md`)) && !(await this.exists(base))) return name;
    }
  }

  /**
   * Tam şifreli Arche'nin dosya düzenini mühürler: kök `<ad>/<ad>.md`, mühürlü notlar `<ad>/<ad2>.md` olarak düz ve
   * rastgele adlarla durur; klasör ve dosya adlarından başlık ya da ağaç yapısı okunamaz. Diğer notlardaki bağlantılar
   * yeni yollara yeniden yazılır. Zarfı olmayan (henüz mühürlenmemiş) notlara ve onların üstlerine dokunulmaz: ağaçtaki
   * yerleri yalnızca klasör düzeninden bilinir. Tekrar çağrılabilir; taşınan dosya sayısını döndürür.
   */
  async sealLayout(archeId: string): Promise<number> {
    let all = await this.loadAll();
    let root = this.cryptaRoot(all, archeId);
    if (!root || root.meta.archeId !== root.meta.id) throw new NodeError("invalid", "crypta_not_full");
    let moved = 0;
    if (root.meta.sealed) {
      const rp = root.meta.path;
      if (containerDirOf(rp) !== "" || !SEALED_NAME.test(unitNameOf(rp))) {
        await this.relocate(rp, "", SEALED_TITLE, await this.freeSealedName(""));
        moved++;
        all = await this.loadAll();
        root = all.get(archeId)!;
      }
    }
    const members = [...all.values()].filter((n) => n.meta.archeId === archeId && n.meta.id !== archeId);
    const unsealedUnder = (dir: string) => members.some((n) => !n.meta.sealed && n.meta.path.startsWith(`${dir}/`));
    const pending = members.filter((n) => n.meta.sealed && !unsealedUnder(childDirOf(n.meta.path)));
    if (!pending.length) return moved;
    const dir = await this.ensureChildDir(root);
    all = await this.loadAll();
    const flatOk = (p: string) => !isFolderNote(p) && path.posix.dirname(p) === dir && SEALED_NAME.test(unitNameOf(p));
    const todo = pending
      .map((n) => all.get(n.meta.id)!)
      .filter((n) => !flatOk(n.meta.path))
      // En derindekiler önce: üst notun klasörü boşaldıktan sonra üst not taşınır.
      .sort((a, b) => b.meta.path.split("/").length - a.meta.path.split("/").length);
    const renames: [string, string][] = [];
    const map = new Map<string, string>();
    const taken = new Set<string>();
    for (const n of todo) {
      let name: string;
      do name = sealedName();
      while (taken.has(name) || (await this.exists(`${dir}/${name}.md`)) || (await this.exists(`${dir}/${name}`)));
      taken.add(name);
      const to = `${dir}/${name}.md`;
      renames.push([n.meta.path, to]);
      map.set(n.meta.path, to);
    }
    await this.renameAndRewrite(renames, map, all);
    await this.removeEmptyDirs(dir);
    await markForPurge(this.root, { replace: [...map.keys()] });
    return moved + todo.length;
  }

  /** Klasörün altındaki boş klasörleri siler (klasörün kendisi kalır). */
  private async removeEmptyDirs(dirRel: string): Promise<void> {
    const walk = async (abs: string): Promise<boolean> => {
      let names: string[];
      try {
        names = await readdir(abs);
      } catch {
        return false;
      }
      let empty = true;
      for (const name of names) {
        const child = path.join(abs, name);
        if ((await stat(child)).isDirectory() && (await walk(child))) await rm(child, { recursive: true, force: true });
        else empty = false;
      }
      return empty;
    };
    await walk(this.abs(dirRel));
  }

  private checkRevision(current: NodeMeta, baseRevision: string | undefined): void {
    if (baseRevision !== undefined && baseRevision !== current.revision) {
      throw new NodeError("conflict", "stale_revision", {}, {
        currentRevision: current.revision,
        baseRevision,
      });
    }
  }

  /**
   * Node'u (alt Node'larıyla) `dirRel` klasörüne `title`'a uygun adla taşır/yeniden adlandırır; yeni yolu döndürür.
   * Alt Node'u olan Node klasör notu olarak taşınır (eski düzendeki `ad.md` + `ad/` de klasör notuna çevrilir).
   * Taşınan ve onlara bağlantı veren notlardaki göreli bağlantılar yeniden yazılır.
   */
  private async relocate(fromRel: string, dirRel: string, title: string, keepName?: string): Promise<string> {
    const folder = isFolderNote(fromRel);
    const legacyDir = folder ? null : fromRel.slice(0, -3);
    const hasLegacyChildren = legacyDir !== null && (await this.exists(legacyDir));
    const currentName = unitNameOf(fromRel);
    const sameDir = containerDirOf(fromRel) === dirRel;
    const name = keepName ?? (await this.uniqueName(dirRel, title, sameDir ? currentName : undefined));
    const asFolder = folder || hasLegacyChildren;
    const toRel = notePathFor(dirRel, name, asFolder);
    if (toRel === fromRel) return fromRel;
    const toDir = dirRel ? `${dirRel}/${name}` : name;
    const all = await this.loadAll();
    const moved = new Map<string, string>();
    const renames: [string, string][] = [];
    if (folder) {
      const fromDir = path.posix.dirname(fromRel);
      for (const n of all.values()) if (n.meta.path.startsWith(`${fromDir}/`)) moved.set(n.meta.path, `${toDir}/${n.meta.path.slice(fromDir.length + 1)}`);
      moved.set(fromRel, toRel);
      if (fromDir !== toDir) renames.push([fromDir, toDir]);
      if (currentName !== name) renames.push([`${toDir}/${currentName}.md`, toRel]);
    } else if (hasLegacyChildren) {
      for (const n of all.values()) if (n.meta.path.startsWith(`${legacyDir}/`)) moved.set(n.meta.path, `${toDir}/${n.meta.path.slice(legacyDir!.length + 1)}`);
      moved.set(fromRel, toRel);
      if (legacyDir !== toDir) renames.push([legacyDir!, toDir]);
      renames.push([fromRel, toRel]);
    } else {
      moved.set(fromRel, toRel);
      renames.push([fromRel, toRel]);
    }
    await this.renameAndRewrite(renames, moved, all);
    return toRel;
  }

  /** Dosya/klasör yeniden adlandırmalarını uygular, sonra `moved` (eski → yeni Node yolu) ile bağlantıları yeniden yazar. */
  private async renameAndRewrite(renames: [string, string][], moved: Map<string, string>, all?: Map<string, Loaded>): Promise<void> {
    all ??= await this.loadAll();
    for (const [from, to] of renames) {
      if (from.toLowerCase() !== to.toLowerCase() && (await this.exists(to))) throw new NodeError("conflict", "target_exists", { path: to });
      await mkdir(path.dirname(this.abs(to)), { recursive: true });
      await rename(this.abs(from), this.abs(to));
    }
    for (const n of all.values()) {
      const oldPath = n.meta.path;
      const newPath = moved.get(oldPath) ?? oldPath;
      const cover = rewriteCover(n.meta.cover, oldPath, newPath, moved);
      const links = extractLinks(oldPath, n.body);
      const cards = refFiles(n.meta.layoutMode, n.body);
      if (cover === n.meta.cover && newPath === oldPath && !links.some((l) => moved.has(l.target)) && !cards.some((f) => moved.has(f))) continue;
      let body = links.length ? rewriteLinks(n.body, oldPath, newPath, moved) : n.body;
      if (cards.length) body = rewriteRefFiles(n.meta.layoutMode, body, moved);
      if (body === n.body && cover === n.meta.cover) continue;
      const abs = this.abs(newPath);
      const text = await readFile(abs, "utf8");
      const parsed = parseNodeFile(text);
      const hasFrontmatter = /^---\r?\n/.test(text);
      const fm = cover === n.meta.cover ? parsed.frontmatter : { ...parsed.frontmatter, cover };
      await this.atomicWrite(abs, hasFrontmatter ? serializeNodeFile(fm, body) : body);
    }
  }

  async update(
    ref: string,
    input: { body?: string; title?: string; baseRevision?: string; fields?: PageFieldPatch; properties?: Record<string, unknown> },
  ): Promise<NodeDoc> {
    const current = await this.find(ref);
    this.checkRevision(current.meta, input.baseRevision);
    for (const key of Object.keys(input.properties ?? {})) {
      if (RESERVED_KEYS.has(key) || !/^[^\s:#][^:#\n]{0,63}$/u.test(key)) throw new NodeError("invalid", "property_name_invalid", { name: key });
    }
    const title = input.title?.trim() || current.meta.title;
    // Mühürlü (ya da şimdi mühürlenen) notun dosya adı başlıktan türetilmez.
    const sealing = typeof input.fields?.sealed === "string" && !current.meta.sealed;
    const staysSealed = (!!current.meta.sealed && input.fields?.sealed !== null) || sealing;
    let rel = current.meta.path;
    if (title !== current.meta.title && !staysSealed) rel = await this.relocate(rel, containerDirOf(rel), title);
    const abs = this.abs(rel);
    const parsed = parseNodeFile(await readFile(abs, "utf8"));
    const fm: Frontmatter = {
      ...completeFrontmatter(parsed.frontmatter, current.meta),
      id: current.meta.id,
      title,
      updated: new Date().toISOString(),
    };
    for (const [key, value] of Object.entries(input.fields ?? {})) {
      if (!(PAGE_FIELD_KEYS as readonly string[]).includes(key)) throw new NodeError("invalid", "unknown_field", { name: key });
      if (value === null || value === undefined) delete fm[key];
      else fm[key] = value;
    }
    for (const [key, value] of Object.entries(input.properties ?? {})) {
      if (value === null || value === undefined) delete fm[key];
      else fm[key] = value;
    }
    const before = await readFile(abs, "utf8");
    // Not şimdi kilitleniyor ya da mühürleniyorsa: şifresiz eski hâli geçmişe yazılmaz ve var olan şifresiz sürümler
    // (başlıklarıyla birlikte) silinir.
    const locking = input.body !== undefined && isLockedBody(input.body) && !isLockedBody(parsed.body);
    if (locking || sealing) await this.purgePlaintextHistory(current.meta.id);
    else if (input.body !== undefined && input.body !== parsed.body && !fm.sealed) await this.snapshot(current.meta.id, before);
    // Başlık değişince bağlantılar yeniden yazılmış olabilir; gövde verilmediyse diskteki güncel gövdeyi koru.
    await this.atomicWrite(abs, serializeNodeFile(fm.sealed ? sealedFrontmatter(fm) : fm, input.body ?? parsed.body));
    return this.read(current.meta.id);
  }

  async append(ref: string, text: string, baseRevision?: string): Promise<NodeDoc> {
    const current = await this.find(ref);
    this.checkRevision(current.meta, baseRevision);
    return this.update(current.meta.id, { body: appendedBody(current.body, text) });
  }

  /** `newParentNodeId`: üst Node id'si, kök (Arche yapmak) için null, gelen kutusu için `SHADOW`. */
  async move(ref: string, newParentNodeId: string | null): Promise<NodeDoc> {
    const all = await this.loadAll();
    const current = await this.find(ref, all);
    let dirRel = "";
    if (newParentNodeId === SHADOW) {
      dirRel = SHADOW_DIR;
    } else if (newParentNodeId) {
      const parent = await this.find(newParentNodeId, all);
      const ownDir = childDirOf(current.meta.path);
      if (parent.meta.id === current.meta.id || parent.meta.path.startsWith(`${ownDir}/`)) {
        throw new NodeError("invalid", "move_into_self");
      }
      if (current.meta.parentNodeId === parent.meta.id) return this.read(current.meta.id);
      dirRel = await this.ensureChildDir(parent);
    }
    const fresh = await this.find(current.meta.id);
    if (fresh.meta.sealed && newParentNodeId && newParentNodeId !== SHADOW) {
      // Mühürlü not tam şifreli bir Arche'ye gidiyorsa Arche klasöründe düz durur; ağaçtaki yeri zarftadır.
      const latest = await this.loadAll();
      const crypta = this.cryptaRoot(latest, latest.get(newParentNodeId)?.meta.archeId ?? null);
      if (crypta) {
        const dir = await this.ensureChildDir(crypta);
        const again = await this.find(current.meta.id);
        if (containerDirOf(again.meta.path) === dir) return this.read(current.meta.id);
        await this.relocate(again.meta.path, dir, SEALED_TITLE, SEALED_NAME.test(unitNameOf(again.meta.path)) ? unitNameOf(again.meta.path) : await this.freeSealedName(dir));
        return this.read(current.meta.id);
      }
    }
    if (containerDirOf(fresh.meta.path) === dirRel) return this.read(current.meta.id);
    await this.relocate(fresh.meta.path, dirRel, fresh.meta.title, fresh.meta.sealed && SEALED_NAME.test(unitNameOf(fresh.meta.path)) ? unitNameOf(fresh.meta.path) : undefined);
    return this.read(current.meta.id);
  }

  /**
   * Node'u alt Node'larıyla birlikte çoğaltır (şablondan sayfa oluşturma, "Çoğalt"). Kopyalar yeni id alır;
   * kopyalanan Node'lar arasındaki bağlantılar ve ilişki (relation) değerleri kopyalara yönlendirilir.
   * `title` verilirse kök kopyanın başlığı olur; `template` alanı kopyaya taşınmaz.
   */
  async duplicate(ref: string, input: { parentNodeId?: string | null; title?: string; fields?: PageFields } = {}): Promise<NodeDoc> {
    const all = await this.loadAll();
    const root = await this.find(ref, all);
    const nodes = [...all.values()];
    const subtree: Loaded[] = [];
    const walk = (id: string) => {
      for (const n of nodes) if (n.meta.parentNodeId === id) (subtree.push(n), walk(n.meta.id));
    };
    walk(root.meta.id);
    const parent = input.parentNodeId === undefined ? (root.meta.archeId === null && root.meta.parentNodeId === null ? SHADOW : root.meta.parentNodeId) : input.parentNodeId;
    const idMap = new Map<string, string>();
    const pathMap = new Map<string, string>();
    const copyFields = (n: Loaded, extra?: PageFields): PageFields => {
      const { template: _t, ...rest } = pageFields(n.frontmatter);
      return { ...rest, ...extra };
    };
    const created: { src: Loaded; copy: NodeDoc }[] = [];
    const rootCopy = await this.create({
      title: input.title?.trim() || root.meta.title,
      parentNodeId: parent,
      fields: copyFields(root, input.fields),
    });
    idMap.set(root.meta.id, rootCopy.id);
    created.push({ src: root, copy: rootCopy });
    for (const n of subtree) {
      const copy = await this.create({ title: n.meta.title, parentNodeId: idMap.get(n.meta.parentNodeId!)!, fields: copyFields(n) });
      idMap.set(n.meta.id, copy.id);
      created.push({ src: n, copy });
    }
    // Alt Node eklenince üst Node'lar klasör notuna geçmiş olabilir: güncel yolları oku.
    for (const c of created) {
      c.copy = await this.read(c.copy.id);
      pathMap.set(c.src.meta.path, c.copy.path);
    }
    const remap = (v: unknown): unknown =>
      Array.isArray(v) ? v.map((x) => (typeof x === "string" && idMap.has(x) ? idMap.get(x) : x)) : typeof v === "string" && idMap.has(v) ? idMap.get(v) : v;
    // Şablondan oluşturulurken {{title}}, {{date}}, {{time}} değişkenleri doldurulur.
    const now = new Date();
    for (const { src, copy } of created) {
      let body = rewriteLinks(src.body, src.meta.path, copy.path, pathMap);
      if (root.meta.template) body = fillTemplate(body, { title: copy.title, now });
      const fields: PageFieldPatch = {};
      if (src.meta.props) fields.props = Object.fromEntries(Object.entries(src.meta.props).map(([k, v]) => [k, remap(v)]));
      if (src.meta.cover) fields.cover = rewriteCover(src.meta.cover, src.meta.path, copy.path, pathMap) ?? null;
      if (src.meta.database) {
        // İlişki hedefi kopyalanan bir veritabanıysa kopyaya yönlendir.
        const db = JSON.parse(JSON.stringify(src.meta.database)) as { properties?: { target?: string }[] };
        for (const p of db.properties ?? []) if (p.target && idMap.has(p.target)) p.target = idMap.get(p.target);
        fields.database = db;
      }
      // Kullanıcı özellikleri de kopyalanır (şablondaki metin değerlerindeki değişkenler doldurularak).
      const props = userProperties(src.frontmatter);
      const properties = root.meta.template
        ? Object.fromEntries(Object.entries(props).map(([k, v]) => [k, typeof v === "string" ? fillTemplate(v, { title: copy.title, now }) : v]))
        : props;
      if (body || Object.keys(fields).length || Object.keys(properties).length) await this.update(copy.id, { body, fields, properties });
    }
    return this.read(rootCopy.id);
  }

  /** Kardeş sırasını belirler: `ids` sırasıyla `parentNodeId` altına taşır ve `order` alanını yazar. */
  async reorder(parentNodeId: string | null, ids: string[]): Promise<NodeMeta[]> {
    for (const [index, id] of ids.entries()) {
      const note = await this.move(id, parentNodeId);
      if (note.order !== index) await this.update(id, { fields: { order: index } });
    }
    return this.list({ parentNodeId });
  }

  /**
   * Kalıcı silme yok: notu (ve alt sayfalarını) `.trash/` altına taşır. `attachments` verilirse bu ekler de aynı çöp
   * öğesine taşınır ve not geri getirilince yerlerine döner (ör. toplantının ses kayıtları).
   */
  async trash(ref: string, opts: { attachments?: string[] } = {}): Promise<{ id: string; trashedTo: string }> {
    const current = await this.find(ref);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    // Aynı milisaniyede birden çok silme olursa her biri kendi klasörünü alır.
    let destDir = path.join(this.root, TRASH_DIR, stamp);
    for (let i = 2; await stat(destDir).then(() => true, () => false); i++) destDir = path.join(this.root, TRASH_DIR, `${stamp}-${i}`);
    await mkdir(destDir, { recursive: true });
    const name = path.posix.basename(current.meta.path);
    if (isFolderNote(current.meta.path)) {
      // Klasör notu: klasörüyle birlikte (`ad/ad.md` ve alt Node'lar) çöpe gider.
      await rename(this.abs(path.posix.dirname(current.meta.path)), path.join(destDir, unitNameOf(current.meta.path)));
    } else {
      await rename(this.abs(current.meta.path), path.join(destDir, name));
      if (await this.exists(childDirOf(current.meta.path))) {
        await rename(this.abs(childDirOf(current.meta.path)), path.join(destDir, name.slice(0, -3)));
      }
    }
    // Birlikte çöpe giden ekler: yalnızca Attachments/ altındaki var olan dosyalar.
    const moved: string[] = [];
    for (const rel of new Set(opts.attachments ?? [])) {
      const clean = path.posix.normalize(rel.replace(/\\/g, "/"));
      if (!clean.startsWith(`${ATTACHMENTS_DIR}/`) || clean.includes("..")) continue;
      const src = this.abs(clean);
      if (!(await stat(src).then((st) => st.isFile(), () => false))) continue;
      const dest = path.join(destDir, TRASH_ATTACHMENTS, ...clean.split("/"));
      await mkdir(path.dirname(dest), { recursive: true });
      await rename(src, dest);
      moved.push(clean);
    }
    // Geri getirme için eski konum kaydedilir.
    await writeFile(
      path.join(destDir, TRASH_META),
      JSON.stringify({ id: current.meta.id, title: current.meta.title, path: current.meta.path, trashedAt: Date.now(), ...(moved.length ? { attachments: moved } : {}) }, null, 2),
    );
    return { id: current.meta.id, trashedTo: toPosix(path.relative(this.root, destDir)) };
  }

  private trashDir(entry: string): string {
    if (!/^[\w.-]+$/.test(entry) || entry.startsWith(".")) throw new NodeError("invalid", "invalid_trash_entry", { entry });
    return path.join(this.root, TRASH_DIR, entry);
  }

  private async readTrashEntry(entry: string): Promise<(TrashEntry & { file: string }) | null> {
    const dir = this.trashDir(entry);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return null;
    }
    let file = names.find((n) => n.toLowerCase().endsWith(".md") && !n.startsWith("."));
    if (!file) {
      // Klasör notu biçimi: `ad/ad.md`
      for (const n of names) if (!n.startsWith(".") && (await stat(path.join(dir, n, `${n}.md`)).then(() => true, () => false))) file = `${n}/${n}.md`;
    }
    if (!file) return null;
    let meta: Record<string, unknown> = {};
    try {
      meta = JSON.parse(await readFile(path.join(dir, TRASH_META), "utf8"));
    } catch {
      // Eski sürümde çöpe atılmış: konum bilinmiyor.
    }
    const fm = parseNodeFile(await readFile(path.join(dir, file), "utf8")).frontmatter;
    const countMd = async (d: string): Promise<number> => {
      let n = 0;
      try {
        for (const e of await readdir(d, { withFileTypes: true })) {
          if (e.name.startsWith(".")) continue;
          if (e.isDirectory()) n += await countMd(path.join(d, e.name));
          else if (e.name.toLowerCase().endsWith(".md")) n++;
        }
      } catch {
        // alt klasör yok
      }
      return n;
    };
    const stampMs = Date.parse(entry.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(-\d+)?$/, "T$1:$2:$3.$4Z"));
    return {
      entry,
      file,
      nodeId: typeof meta.id === "string" ? meta.id : (asString(fm.id) ?? null),
      title: (typeof meta.title === "string" && meta.title) || asString(fm.title) || path.posix.basename(file, ".md"),
      originalPath: typeof meta.path === "string" ? meta.path : null,
      trashedAt: typeof meta.trashedAt === "number" ? meta.trashedAt : Number.isFinite(stampMs) ? stampMs : 0,
      ...(Array.isArray(meta.attachments) && meta.attachments.length ? { attachments: meta.attachments.filter((a): a is string => typeof a === "string") } : {}),
      childCount: file.includes("/") ? (await countMd(path.join(dir, path.posix.dirname(file)))) - 1 : await countMd(path.join(dir, file.slice(0, -3))),
    };
  }

  /** Çöpteki öğeler, en son silinen önce. */
  async listTrash(): Promise<TrashEntry[]> {
    let entries: string[];
    try {
      entries = (await readdir(path.join(this.root, TRASH_DIR), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    const out: TrashEntry[] = [];
    for (const e of entries) {
      if (e.startsWith(".")) continue;
      const item = await this.readTrashEntry(e);
      if (item) {
        const { file: _file, ...rest } = item;
        out.push(rest);
      }
    }
    return out.sort((a, b) => b.trashedAt - a.trashedAt);
  }

  /**
   * Çöpteki Node'u (alt Node'larıyla) geri getirir: eski yerine (üst Node hâlâ varsa), değilse Shadow'a.
   * Aynı adda bir Node varsa ad sonuna numara eklenir.
   */
  async restoreTrash(entry: string): Promise<NodeDoc> {
    const item = await this.readTrashEntry(entry);
    if (!item) throw new NodeError("not_found", "trash_not_found", { entry });
    const dir = this.trashDir(entry);
    let targetDir = SHADOW_DIR;
    if (item.originalPath) {
      const parentDir = containerDirOf(item.originalPath);
      if (parentDir === "") targetDir = "";
      else {
        // Üst Node hâlâ varsa onun altına; gerekirse üst Node klasör notuna çevrilir.
        const parent = (await this.loadAll().then((all) => [...all.values()])).find((n) => ownerPathsOf(parentDir).includes(n.meta.path));
        if (parent) targetDir = await this.ensureChildDir(parent);
      }
    }
    const folderForm = item.file.includes("/");
    const srcName = path.posix.basename(item.file, ".md");
    const srcChildren = folderForm ? path.join(dir, path.posix.dirname(item.file)) : path.join(dir, srcName);
    const hasChildren = folderForm || (await stat(srcChildren).then(() => true, () => false));
    const free = async (n: string) => !(await this.exists(notePathFor(targetDir, n, false))) && !(await this.exists(targetDir ? `${targetDir}/${n}` : n));
    const name = (await free(srcName)) ? srcName : await this.uniqueName(targetDir, item.title);
    const target = notePathFor(targetDir, name, hasChildren);
    const unitDir = targetDir ? `${targetDir}/${name}` : name;
    await mkdir(path.dirname(this.abs(unitDir)), { recursive: true });
    if (folderForm) {
      await rename(srcChildren, this.abs(unitDir));
      if (srcName !== name) await rename(this.abs(`${unitDir}/${srcName}.md`), this.abs(target));
    } else {
      if (hasChildren) await rename(srcChildren, this.abs(unitDir));
      await rename(path.join(dir, item.file), this.abs(target));
    }
    // Birlikte çöpe giden ekler yerlerine döner (aynı adda yeni bir dosya varsa çöpte kalmaz, yeni adla döner).
    for (const rel of item.attachments ?? []) {
      const src = path.join(dir, TRASH_ATTACHMENTS, ...rel.split("/"));
      if (!(await stat(src).then(() => true, () => false))) continue;
      let dest = rel;
      for (let i = 2; await this.exists(dest); i++) dest = rel.replace(/(\.[^./]+)?$/, (ext) => ` ${i}${ext}`);
      await mkdir(path.dirname(this.abs(dest)), { recursive: true });
      await rename(src, this.abs(dest));
    }
    await rm(dir, { recursive: true, force: true });
    return this.read(target);
  }

  /** Çöpteki öğeyi kalıcı olarak siler (yalnızca kullanıcı arayüzden açıkça isterse). */
  async deleteTrash(entry: string): Promise<void> {
    if (!(await this.readTrashEntry(entry))) throw new NodeError("not_found", "trash_not_found", { entry });
    await rm(this.trashDir(entry), { recursive: true, force: true });
  }

  /** Bu nota bağlantı veren notlar. */
  async backlinks(ref: string): Promise<NodeMeta[]> {
    const all = await this.loadAll();
    const target = (await this.find(ref, all)).meta;
    const out: NodeMeta[] = [];
    const resolve = this.resolver(all);
    for (const n of all.values()) {
      if (n.meta.id === target.id) continue;
      if (this.targetsOf(n, resolve).includes(target.path)) out.push(n.meta);
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, "tr"));
  }

  private resolver(all: Map<string, Loaded>): (name: string) => string | null {
    return wikiResolver([...all.values()].filter((n) => !n.meta.sealed).map((n) => ({ path: n.meta.path, title: n.meta.title, aliases: n.meta.aliases })));
  }

  /** Notun bağlantı verdiği vault yolları: göreli Markdown bağlantıları ve çözülen wiki bağlantıları. */
  private targetsOf(n: Loaded, resolve: (name: string) => string | null): string[] {
    if (n.meta.locked) return [];
    if (n.meta.layoutMode === "canvas") return [...new Set(canvasFiles(n.body))];
    const refs = refFiles(n.meta.layoutMode, n.body);
    const md = extractLinks(n.meta.path, n.body).map((l) => l.target);
    const wiki = extractWikiLinks(n.body)
      .map((l) => (l.target ? resolve(l.target) : n.meta.path))
      .filter((p): p is string => !!p);
    return [...new Set([...refs, ...md, ...wiki])];
  }

  /** Bağlantı grafiği ("Graph view"). Kilitli notların bağlantıları sayılmaz. */
  async graph(): Promise<LinkGraph> {
    const all = await this.loadAll();
    const resolve = this.resolver(all);
    const idByPath = new Map([...all.values()].map((n) => [n.meta.path, n.meta.id]));
    const links: LinkGraph["links"] = [];
    const unresolved: LinkGraph["unresolved"] = [];
    for (const n of all.values()) {
      for (const p of this.targetsOf(n, resolve)) {
        const id = idByPath.get(p);
        if (id && id !== n.meta.id) links.push({ source: n.meta.id, target: id });
      }
      if (n.meta.locked || STRUCTURED.has(n.meta.layoutMode)) continue;
      for (const w of extractWikiLinks(n.body)) if (w.target && !resolve(w.target) && !/\.[a-z0-9]{2,4}$/i.test(w.target)) unresolved.push({ source: n.meta.id, name: w.target });
    }
    const nodes = [...all.values()].map(({ meta }) => ({ id: meta.id, title: meta.title, path: meta.path, tags: meta.tags, archeId: meta.archeId }));
    return { nodes, links, unresolved };
  }

  /** Notun giden bağlantıları ("Outgoing links"). */
  async outgoing(ref: string): Promise<OutgoingLinks> {
    const all = await this.loadAll();
    const n = await this.find(ref, all);
    const resolve = this.resolver(all);
    const byPath = new Map([...all.values()].map((x) => [x.meta.path, x.meta]));
    const linked = this.targetsOf(n, resolve)
      .map((p) => byPath.get(p))
      .filter((m): m is NodeMeta => !!m && m.id !== n.meta.id);
    const unresolved = n.meta.locked ? [] : [...new Set(extractWikiLinks(n.body).filter((w) => w.target && !resolve(w.target)).map((w) => w.target))];
    return { linked, unresolved };
  }

  /** Bu notun başlığını ya da takma adını anan ama bağlantı vermeyen notlar ("Unlinked mentions"). */
  async unlinkedMentions(ref: string): Promise<MentionHit[]> {
    const all = await this.loadAll();
    const target = await this.find(ref, all);
    const resolve = this.resolver(all);
    // Mühürlü notun gerçek başlığı sunucuda bilinmez: yer tutucu başlık başka notlarda aranmaz.
    const names = target.meta.sealed ? [] : [target.meta.title, ...target.meta.aliases].filter((x) => x.trim().length >= 3);
    if (!names.length) return [];
    const out: MentionHit[] = [];
    for (const n of all.values()) {
      if (n.meta.id === target.meta.id || n.meta.locked || STRUCTURED.has(n.meta.layoutMode)) continue;
      if (this.targetsOf(n, resolve).includes(target.meta.path)) continue;
      const text = plainText(n.body);
      const at = findMention(text, names);
      if (at < 0) continue;
      const start = Math.max(0, at - 50);
      out.push({ id: n.meta.id, title: n.meta.title, snippet: (start ? "…" : "") + text.slice(start, at + 110).replace(/\s+/g, " ").trim() });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title, "tr"));
  }

  /** `sourceRef` notunda bu notun ilk bağlantısız anılışını göreli bağlantıya çevirir. */
  async linkMention(sourceRef: string, targetRef: string): Promise<NodeDoc> {
    const all = await this.loadAll();
    const source = await this.find(sourceRef, all);
    const target = await this.find(targetRef, all);
    // Mühürlü notun gerçek başlığı sunucuda bilinmez: yer tutucu başlık başka notlarda aranmaz.
    const names = target.meta.sealed ? [] : [target.meta.title, ...target.meta.aliases].filter((x) => x.trim().length >= 3);
    const masked = maskLinks(source.body);
    const at = findMention(masked, names);
    if (at < 0) throw new NodeError("not_found", "mention_not_found");
    const name = names.find((x) => masked.slice(at, at + x.length).toLocaleLowerCase("tr") === x.toLocaleLowerCase("tr"))!;
    const shown = source.body.slice(at, at + name.length);
    const href = relativeLink(source.meta.path, target.meta.path);
    return this.update(source.meta.id, { body: `${source.body.slice(0, at)}[${shown}](${href})${source.body.slice(at + name.length)}` });
  }

  /**
   * `sourceRef` notunu `targetRef` notunun sonuna ekler, kaynağa giden bağlantıları hedefe yönlendirir ve kaynağı
   * çöpe taşır ("Note composer: merge"). Alt sayfası olan ya da kilitli notlar birleştirilmez.
   */
  async merge(sourceRef: string, targetRef: string): Promise<NodeDoc> {
    const all = await this.loadAll();
    const source = await this.find(sourceRef, all);
    const target = await this.find(targetRef, all);
    if (source.meta.id === target.meta.id) throw new NodeError("invalid", "merge_self");
    if (source.meta.locked || target.meta.locked) throw new NodeError("invalid", "merge_locked");
    if ([...all.values()].some((n) => n.meta.parentNodeId === source.meta.id)) throw new NodeError("invalid", "merge_has_children");
    // Kaynaktaki göreli bağlantılar hedefin konumuna göre yeniden yazılır.
    const moved = rewriteLinks(source.body, source.meta.path, target.meta.path, new Map());
    const sep = target.body.trim() === "" ? "" : target.body.endsWith("\n") ? "\n" : "\n\n";
    await this.update(target.meta.id, { body: `${target.body}${sep}${moved}` });
    const redirect = new Map([[source.meta.path, target.meta.path]]);
    const latest = await this.loadAll();
    const resolve = this.resolver(latest);
    for (const n of latest.values()) {
      if (n.meta.id === source.meta.id || n.meta.locked) continue;
      let body = rewriteLinks(n.body, n.meta.path, n.meta.path, redirect);
      // [[Kaynak#başlık|ad]] → [[Hedef#başlık|ad]] (sondan başa: indeksler kaymasın)
      for (const w of extractWikiLinks(body).reverse()) {
        if (!w.target || resolve(w.target) !== source.meta.path) continue;
        const next = `${w.embed ? "!" : ""}[[${target.meta.title}${w.heading ? `#${w.heading}` : ""}${w.alias ? `|${w.alias}` : ""}]]`;
        body = body.slice(0, w.index) + next + body.slice(w.index + w.raw.length);
      }
      if (body !== n.body) await this.update(n.meta.id, { body });
    }
    await this.trash(source.meta.id);
    return this.read(target.meta.id);
  }

  // ---------------------------------------------------------------- Dosya geçmişi ("File recovery") ve Epoch'lar
  //
  // Otomatik sürümler `.nularche/history/<id>/<zaman>.md` altında, bu bilgisayarın güvenlik ağıdır (Drive ile
  // eşitlenmez). Epoch'lar (adlandırılmış sürümler) `.nularche/epochs/<id>/` altında, adlarıyla birlikte
  // `labels.json` dosyasında durur ve kullanıcının içeriği olarak eşitlenir.

  private historyDir(id: string): string {
    if (!/^[\w-]{1,64}$/.test(id)) throw new NodeError("invalid", "invalid_id", { id });
    return path.join(this.root, ".nularche", "history", id);
  }

  private epochDir(id: string): string {
    if (!/^[\w-]{1,64}$/.test(id)) throw new NodeError("invalid", "invalid_id", { id });
    return path.join(this.root, ".nularche", "epochs", id);
  }

  /** Değişmeden önceki dosyayı saklar; aynı not için en fazla beş dakikada bir. Gizli klasör Node taramasına girmez. */
  private async snapshot(id: string, text: string): Promise<void> {
    const dir = this.historyDir(id);
    const auto = await this.autoHistory(id);
    if (auto[0] && Date.now() - auto[0].at < HISTORY_INTERVAL_MS) return;
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${await this.freeHistoryTime(id)}.md`), text);
    for (const old of auto.slice(HISTORY_LIMIT - 1)) await rm(path.join(dir, `${old.at}.md`), { force: true });
  }

  /**
   * Yeni bir geçmiş kaydı için zaman: otomatik sürümler ve Epoch'lar aynı zaman alanını paylaşır (geçmiş listesi ve
   * `entryFile` kaydı zamanıyla bulur), bu yüzden ikisinde de kullanılmamış ilk milisaniye seçilir.
   */
  private async freeHistoryTime(id: string): Promise<number> {
    const used = new Set((await this.history(id)).map((e) => e.at));
    for (const at of Object.keys(await this.epochLabels(id))) used.add(Number(at));
    let at = Date.now();
    while (used.has(at)) at++;
    return at;
  }

  private async epochLabels(id: string): Promise<Record<string, string>> {
    try {
      const data = JSON.parse(await readFile(path.join(this.epochDir(id), "labels.json"), "utf8"));
      return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /**
   * Önceki sürümlerde Epoch'lar otomatik geçmişle aynı klasörde, `labels.json` ile işaretli tutuluyordu. Adlandırılmış
   * sürümleri `.nularche/epochs/` altına taşır; otomatik sürümler yerinde kalır. Tekrar çalıştırmak zararsızdır.
   */
  async migrateEpochs(): Promise<number> {
    const base = path.join(this.root, ".nularche", "history");
    let ids: string[];
    try {
      ids = await readdir(base);
    } catch {
      return 0;
    }
    let moved = 0;
    for (const id of ids) {
      if (!/^[\w-]{1,64}$/.test(id)) continue;
      const legacy = path.join(base, id, "labels.json");
      let labels: Record<string, string>;
      try {
        labels = JSON.parse(await readFile(legacy, "utf8"));
      } catch {
        continue;
      }
      const target = this.epochDir(id);
      await mkdir(target, { recursive: true });
      const merged = { ...(await this.epochLabels(id)) };
      for (const [at, label] of Object.entries(labels ?? {})) {
        if (!/^\d+$/.test(at) || typeof label !== "string") continue;
        try {
          await rename(path.join(base, id, `${at}.md`), path.join(target, `${at}.md`));
          merged[at] = label;
          moved++;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      }
      await this.atomicWrite(path.join(target, "labels.json"), JSON.stringify(merged, null, 2));
      await rm(legacy, { force: true });
    }
    return moved;
  }

  /** Kilitlenen notun şifresiz bütün eski hâllerini siler: otomatik sürümler, Epoch'lar ve Nularche AI geri alma kopyaları. */
  /**
   * Bir not kilitlenince (ya da açılışta kilitli notların şifresiz geçmişi temizlenince) çağrılır: notun Origin dışındaki
   * kayıtlarını tutan bileşenler (ör. anlık görüntüler) şifresiz sürümleri burada siler.
   */
  readonly lockPurgeHooks = new Set<(ids: string[]) => Promise<unknown>>();

  private async runLockPurgeHooks(ids: string[]): Promise<void> {
    for (const hook of this.lockPurgeHooks) await hook(ids);
  }

  private async purgePlaintextHistory(id: string): Promise<void> {
    await this.runLockPurgeHooks([id]);
    // Drive ile eşitleniyorsa (ya da sonradan eşitlenirse) notun Drive'daki eski dosyası ve Epoch'ları kalıcı silinir.
    const meta = (await this.loadAll()).get(id)?.meta;
    await markForPurge(this.root, { replace: meta ? [meta.path] : [], prefixes: [`.nularche/epochs/${id}/`] });
    await rm(this.historyDir(id), { recursive: true, force: true });
    await rm(this.epochDir(id), { recursive: true, force: true });
    await rm(path.join(this.root, ".nularche", "ai", "history", id.replace(/[^\w-]/g, "_")), { recursive: true, force: true });
  }

  /**
   * Kilitli notların geçmişinde kalmış şifresiz sürümleri siler (kilitlenmeden önce alınmış olanlar). Açılışta bir kez
   * çalışır; şifreli sürümler korunur. Silinen dosya sayısını döndürür.
   */
  async purgeLockedPlaintext(): Promise<number> {
    let removed = 0;
    for (const { meta, body } of (await this.loadAll()).values()) {
      if (!isLockedBody(body)) continue;
      const dirs = [this.historyDir(meta.id), this.epochDir(meta.id), path.join(this.root, ".nularche", "ai", "history", meta.id.replace(/[^\w-]/g, "_"))];
      let found = 0;
      for (const dir of dirs) {
        let files: string[];
        try {
          files = await readdir(dir);
        } catch {
          continue;
        }
        for (const f of files.filter((n) => n.endsWith(".md"))) {
          const text = await readFile(path.join(dir, f), "utf8").catch(() => "");
          if (isLockedBody(parseNodeFile(text).body)) continue;
          await rm(path.join(dir, f), { force: true });
          found++;
        }
      }
      // Şifresiz sürümü olan not bir zamanlar açıktı: Drive'daki dosyası da şifresiz geçmiş taşıyabilir.
      if (found) await markForPurge(this.root, { replace: [meta.path], prefixes: [`.nularche/epochs/${meta.id}/`] });
      removed += found;
    }
    return removed;
  }

  private async autoHistory(id: string): Promise<HistoryEntry[]> {
    let files: string[];
    try {
      files = await readdir(this.historyDir(id));
    } catch {
      return [];
    }
    const out: HistoryEntry[] = [];
    for (const f of files) {
      const at = Number(/^(\d+)\.md$/.exec(f)?.[1]);
      if (at) out.push({ at, size: (await stat(path.join(this.historyDir(id), f))).size });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Sürümün dosyası: Epoch ise epochs klasöründe, değilse otomatik geçmişte. */
  private async entryFile(id: string, at: number): Promise<string> {
    const labels = await this.epochLabels(id);
    return path.join(String(at) in labels ? this.epochDir(id) : this.historyDir(id), `${at}.md`);
  }

  /**
   * Kontrol noktası: notun şimdiki halini adlandırılmış bir anlık görüntü olarak hemen saklar (beş dakika sınırı yok,
   * kendiliğinden silinmez). En fazla CHECKPOINT_LIMIT tane; sınıra ulaşılınca önce biri silinmelidir.
   */
  async checkpoint(ref: string, label: string): Promise<HistoryEntry> {
    const { meta } = await this.find(ref);
    const name = label.replace(/\s+/g, " ").trim().slice(0, 80) || new Date().toISOString().slice(0, 16).replace("T", " ");
    const entries = await this.history(meta.id);
    if (entries.filter((e) => e.label).length >= CHECKPOINT_LIMIT) throw new NodeError("invalid", "checkpoint_limit", { max: CHECKPOINT_LIMIT });
    const dir = this.epochDir(meta.id);
    await mkdir(dir, { recursive: true });
    const at = await this.freeHistoryTime(meta.id);
    const text = await readFile(this.abs(meta.path), "utf8");
    await writeFile(path.join(dir, `${at}.md`), text);
    const labels = await this.epochLabels(meta.id);
    labels[String(at)] = name;
    await this.atomicWrite(path.join(dir, "labels.json"), JSON.stringify(labels, null, 2));
    return { at, size: Buffer.byteLength(text), label: name };
  }

  /** Bir anlık görüntüyü ya da kontrol noktasını siler. */
  async deleteHistory(ref: string, at: number): Promise<void> {
    const { meta } = await this.find(ref);
    if (!Number.isSafeInteger(at)) throw new NodeError("invalid", "invalid_time");
    const labels = await this.epochLabels(meta.id);
    if (String(at) in labels) {
      await rm(path.join(this.epochDir(meta.id), `${at}.md`), { force: true });
      delete labels[String(at)];
      await this.atomicWrite(path.join(this.epochDir(meta.id), "labels.json"), JSON.stringify(labels, null, 2));
    } else await rm(path.join(this.historyDir(meta.id), `${at}.md`), { force: true });
  }

  /** Notun anlık görüntüleri ve Epoch'ları (en yeni önce). */
  async history(ref: string): Promise<HistoryEntry[]> {
    const id = /^[\w-]{1,64}$/.test(ref) ? ref : (await this.find(ref)).meta.id;
    const out = await this.autoHistory(id);
    const labels = await this.epochLabels(id);
    for (const [at, label] of Object.entries(labels)) {
      const st = await stat(path.join(this.epochDir(id), `${at}.md`)).catch(() => null);
      // Başka bir bilgisayardan adı gelmiş ama dosyası henüz eşitlenmemiş Epoch gösterilmez.
      if (st && typeof label === "string" && label) out.push({ at: Number(at), size: st.size, label });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Anlık görüntünün gövdesi. */
  async historyBody(ref: string, at: number): Promise<string> {
    const { meta } = await this.find(ref);
    if (!Number.isSafeInteger(at)) throw new NodeError("invalid", "invalid_time");
    try {
      return parseNodeFile(await readFile(await this.entryFile(meta.id, at), "utf8")).body;
    } catch {
      throw new NodeError("not_found", "snapshot_not_found");
    }
  }

  /** Notun gövdesini anlık görüntüdeki haline döndürür (şimdiki hali de geçmişe eklenir). */
  async restoreHistory(ref: string, at: number, baseRevision?: string): Promise<NodeDoc> {
    const body = await this.historyBody(ref, at);
    const { meta } = await this.find(ref);
    this.checkRevision(meta, baseRevision);
    await this.snapshot(meta.id, await readFile(this.abs(meta.path), "utf8")).catch(() => undefined);
    return this.update(meta.id, { body });
  }

  // ---------------------------------------------------------------- Wiki (hikâye kitaplığı)

  /** Wiki sayfasının (layout: wiki) altındaki tüm girdiler, ağaç sırasıyla. */
  async wikiEntries(ref: string): Promise<WikiEntry[]> {
    const all = await this.loadAll();
    const root = await this.find(ref, all);
    if (root.meta.layoutMode !== "wiki") throw new NodeError("invalid", "not_wiki");
    const nodes = [...all.values()];
    const out: WikiEntry[] = [];
    const walk = (pid: string, depth: number) => {
      const kids = nodes.filter((n) => n.meta.parentNodeId === pid).sort((a, b) => this.sortSiblings(a.meta, b.meta));
      for (const k of kids) {
        const category = nodes.some((n) => n.meta.parentNodeId === k.meta.id);
        out.push({
          id: k.meta.id,
          title: k.meta.title,
          path: k.meta.path,
          parentNodeId: k.meta.parentNodeId,
          depth,
          category,
          aliases: k.meta.aliases,
          ...(k.meta.icon ? { icon: k.meta.icon } : {}),
          excerpt: k.meta.excerpt,
          properties: k.meta.locked ? {} : userProperties(k.frontmatter),
          ...(k.meta.wikiFields ? { wikiFields: k.meta.wikiFields } : {}),
          ...(k.meta.noMentions ? { noMentions: true } : {}),
          updatedAt: k.meta.updatedAt,
        });
        if (category) walk(k.meta.id, depth + 1);
      }
    };
    walk(root.meta.id, 0);
    return out;
  }

  /** Tüm wiki'lerin anma tespiti açık girdileri (kategoriler dahil); notlarda adlarının altı çizilir. */
  async wikiTerms(): Promise<WikiTerm[]> {
    const all = await this.loadAll();
    const byId = new Map([...all.values()].map((n) => [n.meta.id, n.meta]));
    const inWiki = (m: NodeMeta) => {
      for (let p = m.parentNodeId ? byId.get(m.parentNodeId) : undefined; p; p = p.parentNodeId ? byId.get(p.parentNodeId) : undefined) if (p.layoutMode === "wiki") return true;
      return false;
    };
    const out: WikiTerm[] = [];
    for (const { meta } of all.values()) {
      if (meta.noMentions || meta.locked || !inWiki(meta)) continue;
      const names = [meta.title, ...meta.aliases].map((x) => x.trim()).filter((x) => x.length >= 2);
      if (names.length) out.push({ id: meta.id, title: meta.title, path: meta.path, names: [...new Set(names)] });
    }
    return out;
  }

  /** Wiki girdisinin adının ya da takma adının geçtiği notlar (wiki dışındaki ve wiki içindeki diğer girdiler), çoktan aza. */
  async wikiMentions(ref: string): Promise<WikiMention[]> {
    const all = await this.loadAll();
    const target = await this.find(ref, all);
    const names = target.meta.sealed ? [] : [target.meta.title, ...target.meta.aliases].filter((x) => x.trim().length >= 2);
    if (!names.length) return [];
    const out: WikiMention[] = [];
    for (const n of all.values()) {
      if (n.meta.id === target.meta.id || n.meta.locked || STRUCTURED.has(n.meta.layoutMode)) continue;
      const text = plainText(n.body);
      const hits = findAllMentions(text, names);
      if (!hits.length) continue;
      const at = hits[0].index;
      const start = Math.max(0, at - 50);
      out.push({ id: n.meta.id, title: n.meta.title, count: hits.length, snippet: (start ? "…" : "") + text.slice(start, at + 110).replace(/\s+/g, " ").trim() });
    }
    return out.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, "tr"));
  }

  /** Gelen kutusu ve bağlantısız Node'lar. */
  async shadow(): Promise<ShadowView> {
    const all = await this.loadAll();
    const linked = new Set<string>();
    const byPath = new Map([...all.values()].map((n) => [n.meta.path, n.meta.id]));
    for (const n of all.values()) {
      const targets = extractLinks(n.meta.path, n.body)
        .map((l) => byPath.get(l.target))
        .filter((id): id is string => !!id && id !== n.meta.id);
      if (targets.length) linked.add(n.meta.id);
      for (const t of targets) linked.add(t);
    }
    const metas = [...all.values()].map((n) => n.meta);
    const byRecent = (a: NodeMeta, b: NodeMeta) => b.updatedAt - a.updatedAt;
    return {
      inbox: metas.filter((m) => m.archeId === null).sort(byRecent),
      unlinked: metas.filter((m) => m.archeId !== null && m.archeId !== m.id && !linked.has(m.id)).sort(byRecent),
    };
  }

  /** Hızlı yakalama: metni Shadow gelen kutusuna yeni bir Node olarak yazar. */
  async capture(text: string, title?: string): Promise<NodeDoc> {
    const firstLine = text
      .trim()
      .split("\n")[0]
      .replace(/^#+\s*/, "")
      .trim();
    const name = title?.trim() || (firstLine ? firstLine.slice(0, 60) : `Yakalama ${new Date().toLocaleString("tr-TR")}`);
    return this.create({ title: name, parentNodeId: SHADOW, body: text });
  }

  /** Eki `Attachments/` klasörüne benzersiz adla yazar ve vault yolunu döndürür. */
  async saveAttachment(fileName: string, data: Uint8Array): Promise<string> {
    const ext = path
      .extname(fileName)
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, "")
      .slice(0, 10);
    const base = slugify(path.basename(fileName, path.extname(fileName)))
      .replace(/ /g, "-")
      .slice(0, 60);
    for (let i = 1; ; i++) {
      const rel = `${ATTACHMENTS_DIR}/${i === 1 ? base : `${base}-${i}`}${ext}`;
      if (!(await this.exists(rel))) {
        await this.atomicWrite(this.abs(rel), data);
        return rel;
      }
    }
  }

  async search(query: string, limit = 20): Promise<SearchHit[]> {
    const terms = lowerTr(query).split(/\s+/).filter(Boolean);
    if (terms.length === 0) return [];
    const hits: SearchHit[] = [];
    for (const { meta, body } of (await this.loadAll()).values()) {
      const tagHit = terms.every((t) => t.startsWith("#") && meta.tags.some((g) => tagKey(g) === t.slice(1) || tagKey(g).startsWith(`${t.slice(1)}/`)));
      if (meta.sealed || (meta.locked && !terms.every((t) => lowerTr(meta.title).includes(t)))) continue;
      if (tagHit) {
        hits.push({ id: meta.id, title: meta.title, path: meta.path, score: 20, snippet: meta.excerpt.slice(0, 160) });
        continue;
      }
      const title = lowerTr(meta.title);
      const text = meta.locked ? "" : lowerTr(body);
      let score = 0;
      let ok = true;
      for (const term of terms) {
        const inTitle = title.includes(term);
        const count = text.split(term).length - 1;
        if (!inTitle && count === 0) {
          ok = false;
          break;
        }
        score += (inTitle ? 10 : 0) + Math.min(count, 10);
      }
      if (!ok) continue;
      // Özet işlenmiş Markdown yerine okunur düz metinden alınır ([[bağlantı]], # başlık, - [ ] gibi işaretler görünmez).
      const plain = meta.locked ? "" : plainText(body);
      const first = Math.max(0, lowerTr(plain).indexOf(terms[0]));
      const start = Math.max(0, first - 60);
      const snippet = plain
        .slice(start, start + 160)
        .replace(/\s+/g, " ")
        .trim();
      hits.push({ id: meta.id, title: meta.title, path: meta.path, score, snippet: (start > 0 ? "…" : "") + snippet });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Tüm etiketler ve kaç Node'da geçtikleri (alfabetik). */
  async tags(): Promise<TagCount[]> {
    const counts = new Map<string, TagCount>();
    for (const { meta } of (await this.loadAll()).values()) {
      for (const tag of meta.tags) {
        const key = tagKey(tag);
        const entry = counts.get(key) ?? { tag, count: 0 };
        entry.count++;
        counts.set(key, entry);
      }
    }
    return [...counts.values()].sort((a, b) => a.tag.localeCompare(b.tag, "tr"));
  }

  /** `#from` etiketini (ve alt etiketlerini) tüm Node'larda `#to` olarak yeniden adlandırır; değişen Node sayısını döndürür. */
  async renameTag(from: string, to: string): Promise<number> {
    const clean = (s: string) => s.trim().replace(/^#/, "");
    const a = clean(from);
    const b = clean(to);
    if (!a || !b || !/^[\p{L}\p{N}_][\p{L}\p{N}_/-]*$/u.test(b)) throw new NodeError("invalid", "invalid_tag", { tag: to });
    let changed = 0;
    for (const n of (await this.loadAll()).values()) {
      if (!n.meta.tags.some((t) => tagKey(t) === tagKey(a) || tagKey(t).startsWith(`${tagKey(a)}/`))) continue;
      const body = renameTagInBody(n.body, a, b);
      const front = stringList(n.frontmatter.tags);
      const renamed = front.map((t) => {
        const bare = t.replace(/^#/, "");
        return tagKey(bare) === tagKey(a) ? b : tagKey(bare).startsWith(`${tagKey(a)}/`) ? `${b}${bare.slice(a.length)}` : t;
      });
      const frontChanged = renamed.some((t, i) => t !== front[i]);
      if (body === n.body && !frontChanged) continue;
      await this.update(n.meta.id, { body, ...(frontChanged ? { properties: { tags: renamed } } : {}) });
      changed++;
    }
    return changed;
  }

  /** `Attachments/` klasöründeki dosyalar (en yeni önce) ve her birine bağlantı veren Node'lar. */
  async listAttachments(): Promise<AttachmentInfo[]> {
    const files: string[] = [];
    const walk = async (rel: string) => {
      let entries;
      try {
        entries = await readdir(this.abs(rel), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        if (e.isDirectory()) await walk(`${rel}/${e.name}`);
        else if (e.isFile()) files.push(`${rel}/${e.name}`);
      }
    };
    await walk(ATTACHMENTS_DIR);
    const refs = new Map<string, { id: string; title: string }[]>();
    const drawings = new Set<string>();
    for (const n of (await this.loadAll()).values()) {
      if (n.meta.locked) continue;
      for (const l of extractLinks(n.meta.path, n.body)) {
        const list = refs.get(l.target) ?? [];
        if (!list.some((r) => r.id === n.meta.id)) list.push({ id: n.meta.id, title: n.meta.title });
        refs.set(l.target, list);
      }
      for (const m of n.body.matchAll(/^@\[drawing\]\(([^)\s]+)\)/gm)) {
        const target = resolveLink(n.meta.path, m[1]);
        if (target) drawings.add(target);
      }
      if (n.meta.cover) {
        const target = resolveLink(n.meta.path, n.meta.cover);
        if (target) {
          const list = refs.get(target) ?? [];
          if (!list.some((r) => r.id === n.meta.id)) list.push({ id: n.meta.id, title: n.meta.title });
          refs.set(target, list);
        }
      }
    }
    const out: AttachmentInfo[] = [];
    for (const rel of files) {
      const st = await stat(this.abs(rel)).catch(() => null);
      if (!st) continue;
      const ext = path.posix.extname(rel).toLowerCase();
      const kind: AttachmentInfo["kind"] = drawings.has(rel)
        ? "drawing"
        : /^\.(png|jpe?g|gif|webp|avif|svg|heic|bmp)$/.test(ext)
          ? "image"
          : /^\.(webm|m4a|mp3|wav|ogg|oga|aac|flac)$/.test(ext)
            ? "audio"
            : /^\.(mp4|mov|m4v)$/.test(ext)
              ? "video"
              : ext === ".pdf"
                ? "pdf"
                : "file";
      out.push({ path: rel, name: path.posix.basename(rel), size: st.size, modifiedAt: st.mtimeMs, kind, refs: refs.get(rel) ?? [] });
    }
    return out.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  /** Bir eki yeniden adlandırır (uzantı korunur); bağlantı veren Node'lar ve kapaklar güncellenir. Yeni yolu döndürür. */
  async renameAttachment(rel: string, newName: string): Promise<string> {
    if (!rel.startsWith(`${ATTACHMENTS_DIR}/`) || !(await this.exists(rel))) throw new NodeError("not_found", "attachment_not_found", { path: rel });
    const ext = path.posix.extname(rel);
    const base = slugify(newName.replace(new RegExp(`${ext.replace(".", "\\.")}$`, "i"), "")).slice(0, 80);
    if (!base) throw new NodeError("invalid", "name_empty");
    const dir = path.posix.dirname(rel);
    let target = `${dir}/${base}${ext}`;
    if (target === rel) return rel;
    for (let i = 2; await this.exists(target); i++) target = `${dir}/${base} ${i}${ext}`;
    await this.renameAndRewrite([[rel, target]], new Map([[rel, target]]));
    if (/\.pdf$/i.test(rel)) await moveAnnotations(this.root, rel, target);
    return target;
  }

  /** Ham dosya okuma (arşiv dışa aktarımı için). */
  async readRaw(rel: string): Promise<Buffer> {
    return readFile(this.abs(rel));
  }

  /** Ham dosya yazma (arşiv içe aktarımı için); var olan dosyanın üzerine yazmaz. */
  async writeNew(rel: string, data: string | Uint8Array): Promise<void> {
    if (await this.exists(rel)) throw new NodeError("conflict", "file_exists", { path: rel });
    await this.atomicWrite(this.abs(rel), data);
  }

  async pathExists(rel: string): Promise<boolean> {
    return this.exists(rel);
  }

  async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await this.migrateLegacyAttachments();
    await this.normalizeLayout();
  }

  /**
   * Eski düzeni (`ad.md` + yanında `ad/` klasörü) klasör notuna çevirir (`ad/ad.md`); bağlantılar güncellenir.
   * Klasörde zaten `ad/ad.md` varsa o çift olduğu gibi bırakılır (her iki biçim de okunur).
   */
  async normalizeLayout(): Promise<number> {
    const all = await this.loadAll();
    const renames: [string, string][] = [];
    const moved = new Map<string, string>();
    for (const { meta } of all.values()) {
      const p = meta.path;
      if (isFolderNote(p)) continue;
      const dir = p.slice(0, -3);
      const target = `${dir}/${path.posix.basename(dir)}.md`;
      if (!(await stat(this.abs(dir)).then((st) => st.isDirectory(), () => false)) || (await this.exists(target))) continue;
      renames.push([p, target]);
      moved.set(p, target);
    }
    if (renames.length) await this.renameAndRewrite(renames, moved, all);
    return renames.length;
  }

  /**
   * Eski `ekler/` klasörünü `Attachments/` klasörüne taşır ve notlardaki bağlantıları (kapaklar dahil) yeni yola çevirir.
   * `ekler.md` adlı bir Node varsa klasör o Node'un alt klasörüdür; dokunulmaz.
   */
  private async migrateLegacyAttachments(): Promise<void> {
    const legacy = LEGACY_ATTACHMENTS_DIR;
    const isDir = await stat(this.abs(legacy)).then((st) => st.isDirectory(), () => false);
    if (!isDir || (await this.exists(`${legacy}.md`))) return;
    const moved = new Map<string, string>();
    const files: string[] = [];
    const walk = async (rel: string) => {
      for (const e of await readdir(this.abs(rel), { withFileTypes: true })) {
        if (e.isDirectory()) await walk(`${rel}/${e.name}`);
        else if (!e.name.startsWith(".")) files.push(`${rel}/${e.name}`);
      }
    };
    await walk(legacy);
    for (const from of files) {
      let to = `${ATTACHMENTS_DIR}${from.slice(legacy.length)}`;
      const ext = path.posix.extname(to);
      for (let i = 2; await this.exists(to); i++) to = `${ATTACHMENTS_DIR}${from.slice(legacy.length, from.length - ext.length)}-${i}${ext}`;
      await mkdir(path.dirname(this.abs(to)), { recursive: true });
      await rename(this.abs(from), this.abs(to));
      moved.set(from, to);
    }
    await rm(this.abs(legacy), { recursive: true, force: true }).catch(() => undefined);
    if (moved.size === 0) return;
    for (const { meta } of (await this.loadAll()).values()) {
      const abs = this.abs(meta.path);
      const text = await readFile(abs, "utf8");
      const hasFrontmatter = /^---\r?\n/.test(text);
      const parsed = parseNodeFile(text);
      const body = rewriteLinks(parsed.body, meta.path, meta.path, moved);
      const fm = { ...parsed.frontmatter };
      if (typeof fm.cover === "string") fm.cover = rewriteCover(fm.cover, meta.path, meta.path, moved);
      if (body === parsed.body && fm.cover === parsed.frontmatter.cover) continue;
      await this.atomicWrite(abs, hasFrontmatter ? serializeNodeFile(fm, body) : body);
    }
  }
}
