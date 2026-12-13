// Sitedeki Eidolon (scripts/site): soru, bilgi tabanındaki doğru yanıtla eşleşir (Türkçe ve İngilizce, ekli
// sözcükler, büyük/küçük harf); bilinmeyen soruya yanıt uydurulmaz; her girdinin iki dilde metni vardır ve
// bağlantıları README'de ya da sitede gerçekten olan bir bölüme gider.

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { normalize, rank } from "../../../scripts/site/answer.ts";
import { KNOWLEDGE, SUGGESTED } from "../../../scripts/site/knowledge.ts";

const root = path.resolve(import.meta.dirname, "../../..");
// Depodaki README ve site dosyaları her zaman gerçek diskten okunur: web platform testlerinde (`npm run
// test:web-platform`) node:fs/promises bellek içi dosya sistemiyle değiştirilir; yerleşik modül yükleyici kancasını atlar.
const { readFile } = process.getBuiltinModule("node:fs/promises");

test("sadeleştirme: Türkçe harfler ve büyük harf", () => {
  assert.equal(normalize("Şifreleme İÇİN Yapay Zekâ?"), "sifreleme icin yapay zeka");
  assert.equal(normalize("ÇEVRİMDIŞI çalışır mı"), "cevrimdisi calisir mi");
});

test("sorular doğru yanıtla eşleşir; bilinmeyen soru boş kalır", () => {
  const qs: [string, string][] = [
   ["What is Nularche?", "what"], ["Nularche nedir?", "what"], ["Is it free?", "price"], ["Ücretli mi bu uygulama?", "price"],
   ["How do I install it on Windows?", "download"], ["Mac'e nasıl kurarım?", "download"], ["macOS says Nularche.app Not Opened", "firstlaunch"],
   ["Uygulama açılmıyor, güvenlik uyarısı veriyor", "firstlaunch"], ["Can I use it in the browser?", "web"], ["Tarayıcıdan kullanabilir miyim?", "web"],
   ["Is there an iPhone app?", "mobile"], ["Telefonda var mı?", "mobile"], ["Where are my notes saved?", "storage"], ["Notlarım nerede saklanıyor?", "storage"],
   ["Do you see my data?", "privacy"], ["Verilerim güvende mi?", "privacy"], ["Can I sync with Google Drive?", "sync"], ["Bilgisayarlar arasında eşitleme var mı?", "sync"],
   ["Can I encrypt my notes with a password?", "encryption"], ["Notları şifreleyebilir miyim?", "encryption"], ["How do backups work?", "backup"], ["Yedek alıyor mu?", "backup"],
   ["Which AI models can I use?", "ai"], ["ChatGPT ile çalışıyor mu?", "ai"], ["How do I get a Gemini API key?", "geminikey"], ["Gemini anahtarı nereden alırım?", "geminikey"],
   ["Who is Eidolon?", "eidolon"], ["Sen kimsin?", "eidolon"], ["Can I talk to it with my voice?", "voice"], ["Sesli konuşabilir miyim?", "voice"],
   ["Will the AI overwrite my notes?", "preview"], ["Yapay zekâ notlarımı değiştirir mi?", "preview"], ["Does it remember things about me?", "memory"], ["Hafızası var mı?", "memory"],
   ["What is Prooimion?", "prooimion"], ["Günlük özet nedir?", "prooimion"], ["Can I search by meaning?", "search"], ["Is it like Notion with databases?", "databases"],
   ["Kanban pano var mı?", "databases"], ["Can I write a novel in it?", "writing"], ["Roman yazmak için uygun mu?", "writing"], ["Does it support Zotero citations?", "research"],
   ["PDF okuyabilir miyim?", "research"], ["Is there Anki style flashcards?", "flashcards"], ["Bilgi kartları var mı?", "flashcards"], ["Can I draw diagrams?", "whiteboard"],
   ["Google Takvim bağlanıyor mu?", "calendar"], ["Are there templates?", "templates"], ["Can I import from Obsidian?", "export"], ["Word'e aktarabilir miyim?", "export"],
   ["What does Arche mean?", "names"], ["Türkçe destekliyor mu?", "language"], ["How do I update?", "updates"], ["Who made this?", "who"], ["Does it work without internet?", "offline"],
   ["Çevrimdışı çalışır mı?", "offline"], ["Open source mu?", "license"], ["Can I take notes on a YouTube video?", "video"], ["Videoya zaman damgası ekleyebilir miyim?", "video"], ["Does it have reminders?", "reminders"], ["Hatırlatıcı kurabilir miyim?", "reminders"], ["Apple Reminders ile çalışıyor mu?", "reminders"], ["What is the weather today?", "-"],
   ["Can it take meeting notes?", "meetings"], ["Toplantıyı kaydedip yazıya döker mi?", "meetings"], ["Does it record Zoom calls?", "meetings"],
   ["What is Prodromos?", "meetingprep"], ["Toplantıdan önce hazırlık yapıyor mu?", "meetingprep"], ["Does it keep a page for each person?", "people"],
   ["Kişi sayfaları var mı?", "people"], ["Can I dictate into any app?", "dictation"], ["Başka uygulamalara sesle yazabilir miyim?", "dictation"],
   ["What is an Epode?", "epode"], ["Kayıtlı komut oluşturabilir miyim?", "epode"], ["Are there meeting templates?", "meetings"],
  ];
  const wrong = qs.filter(([q, want]) => (rank(q, KNOWLEDGE)[0]?.entry.id ?? "-") !== want);
  assert.deepEqual(wrong, []);
});

test("bilgi tabanı: kimlikler tek, iki dilde metin, öneriler var, bağlantılar gerçek bölümlere gider", async () => {
  const ids = KNOWLEDGE.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of SUGGESTED) assert.ok(ids.includes(id), id);
  for (const e of KNOWLEDGE) for (const l of ["en", "tr"] as const) assert.ok(e[l].q.trim() && e[l].a.trim(), `${e.id} ${l}`);
  const readme = await readFile(path.join(root, "README.md"), "utf8");
  const site = await readFile(path.join(root, "site/index.html"), "utf8");
  // GitHub başlık bağlantısı: küçük harf, harf/rakam/boşluk/tire dışı atılır, boşluk tire olur.
  const slugs = new Set([...readme.matchAll(/^#{1,4} (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").replace(/ /g, "-")));
  for (const e of KNOWLEDGE) {
    const href = e.link?.href;
    if (!href) continue;
    if (href.startsWith("#")) assert.match(site, new RegExp(`id="${href.slice(1)}"`), `${e.id}: ${href}`);
    else if (href.includes("github.com/VerseOfAC92/nularche#")) assert.ok(slugs.has(href.split("#")[1]), `${e.id}: ${href}`);
  }
});
