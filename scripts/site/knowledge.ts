// Sitedeki Eidolon'un bildikleri: README'de ve gizlilik politikasında belgelenen gerçeklerden derlenmiş kısa soru-cevaplar
// (İngilizce ve Türkçe). Site sunucusuzdur; yanıtlar yalnızca buradan gelir ve ziyaretçinin yazdığı hiçbir şey sayfadan
// çıkmaz. Yeni bir özellik ya da değişen bir gerçek olduğunda burası da güncellenir (README ile aynı dilde).
//
// `keys`: eşleşme sözcükleri (iki dilde, küçük harf; Türkçe harfler eşleşmede sadeleşir). Tek sözcükler sorudaki bir
// sözcüğün başıyla eşleşir ("şifre" → "şifreleme"), boşluklu olanlar sorunun içinde aranır. Ağırlık varsayılan 1.

const REPO = "https://github.com/VerseOfAC92/nularche";

export interface Answer {
  /** Yanıt metni (düz metin, 1–3 cümle). */
  a: string;
  /** Öneri çipinde ve ilgili sorular listesinde görünen soru. */
  q: string;
}

export interface Entry {
  id: string;
  keys: (string | [string, number])[];
  en: Answer;
  tr: Answer;
  /** Ayrıntı bağlantısı. */
  link?: { href: string; en: string; tr: string };
}

const readme = (anchor: string) => `${REPO}#${anchor}`;
const more = { en: "Read more", tr: "Ayrıntılar" };

export const KNOWLEDGE: Entry[] = [
  {
    id: "what",
    keys: [["nularche", 0.75], ["what is", 0.5], ["nedir", 0.5], "ne işe", "ne yapar", "anlat", "tanıt", "explain", "overview"],
    en: { q: "What is Nularche?", a: "Nularche is a free, open-source notes app for macOS, Windows and Linux. Your notes stay as plain Markdown files in a folder you own, with databases, templates, a writing studio, a whiteboard, research tools and an AI companion built on top." },
    tr: { q: "Nularche nedir?", a: "Nularche; macOS, Windows ve Linux için ücretsiz ve açık kaynaklı bir not uygulamasıdır. Notlarınız sizin klasörünüzde düz Markdown dosyaları olarak kalır; üzerine veritabanları, şablonlar, yazma stüdyosu, beyaz tahta, araştırma araçları ve bir yapay zekâ yoldaşı gelir." },
    link: { href: "#idea", ...more },
  },
  {
    id: "price",
    keys: ["free", "price", "cost", "pay", "subscription", "money", "ücret", "ücretsiz", "bedava", "fiyat", "para", "abonelik", "paralı"],
    en: { q: "Is it free?", a: "Yes. Nularche is free, with no account and no subscription. AI works with the Claude, ChatGPT or Gemini account you already have, or with a free Gemini API key, so there are no extra API fees." },
    tr: { q: "Ücretsiz mi?", a: "Evet. Nularche ücretsizdir; hesap ya da abonelik yoktur. Yapay zekâ, zaten kullandığınız Claude, ChatGPT ya da Gemini hesabıyla veya ücretsiz bir Gemini API anahtarıyla çalışır; ek API ücreti ödemezsiniz." },
  },
  {
    id: "license",
    keys: ["open source", "open-source", "license", "licence", "mit", "source code", "github", "açık kaynak", "lisans", "kaynak kod"],
    en: { q: "Is it open source?", a: "Yes. Nularche is open source under the MIT licence. The code, release notes and tested installers are on GitHub." },
    tr: { q: "Açık kaynak mı?", a: "Evet. Nularche MIT lisansıyla açık kaynaklıdır. Kodu, sürüm notları ve test edilmiş kurulum dosyaları GitHub'dadır." },
    link: { href: REPO, en: "Open GitHub", tr: "GitHub'ı aç" },
  },
  {
    id: "download",
    keys: ["download", "install", "installer", "mac", "macos", "windows", "linux", "ubuntu", "debian", "apple silicon", "intel", "indir", "kur", "kurulum", "yükle", "dmg", "exe", "deb"],
    en: { q: "How do I install it?", a: "Download the installer for your system: macOS (Apple Silicon or Intel), Windows (64- or 32-bit) or Linux (Debian/Ubuntu). On a Mac the easiest way is the one-line Terminal installer, which opens Nularche without any security prompt." },
    tr: { q: "Nasıl kurarım?", a: "Sisteminize uygun kurulum dosyasını indirin: macOS (Apple Silicon ya da Intel), Windows (64 ya da 32 bit) veya Linux (Debian/Ubuntu). Mac'te en kolay yol, Nularche'yi güvenlik uyarısı olmadan açan tek satırlık Terminal kurulumudur." },
    link: { href: "#download", en: "Go to downloads", tr: "İndirmelere git" },
  },
  {
    id: "firstlaunch",
    keys: ["not opened", "blocked", "warning", "security prompt", "smartscreen", "unsigned", "open anyway", "gatekeeper", "açılmadı", "engellendi", "uyarı", "güvenlik uyarısı", "imzasız", "yine de aç", "açılmıyor"],
    en: { q: "macOS says it can't open Nularche", a: "The apps aren't signed with paid certificates yet, so the first launch needs one step. On macOS, click Done, then open System Settings → Privacy & Security and click Open Anyway (or use the Terminal installer, which avoids the warning). On Windows, click More info → Run anyway." },
    tr: { q: "macOS Nularche'yi açamıyor diyor", a: "Uygulamalar henüz ücretli sertifikalarla imzalı olmadığı için ilk açılışta bir adım gerekir. macOS'ta Bitti'ye basın, sonra Sistem Ayarları → Gizlilik ve Güvenlik'te Yine de Aç'a tıklayın (ya da uyarı çıkarmayan Terminal kurulumunu kullanın). Windows'ta Daha fazla bilgi → Yine de çalıştır'a basın." },
    link: { href: readme("first-launch"), ...more },
  },
  {
    id: "web",
    keys: ["browser", "web", "online", "any computer", "another computer", "tarayıcı", "web sürümü", "başka bilgisayar", "internetten"],
    en: { q: "Can I use it in a browser?", a: "Yes. Nularche Web opens the same notes from any computer at nularche.verseofac.com/app. Turn on Google Drive sync in the desktop app once, then sign in with Google; your browser talks directly to your own Drive and your notes are decrypted in the tab." },
    tr: { q: "Tarayıcıda kullanabilir miyim?", a: "Evet. Nularche Web aynı notları her bilgisayardan nularche.verseofac.com/app adresinde açar. Masaüstü uygulamasında Google Drive eşitlemesini bir kez açın, sonra Google ile giriş yapın; tarayıcınız doğrudan kendi Drive'ınızla konuşur ve notlarınız sekmede çözülür." },
    link: { href: "/app/", en: "Open in browser", tr: "Tarayıcıda aç" },
  },
  {
    id: "mobile",
    keys: ["phone", "mobile", "iphone", "android", "ipad", "tablet", "ios", "telefon", "mobil"],
    en: { q: "Is there a mobile app?", a: "There is no separate mobile app. Nularche runs on macOS, Windows and Linux, and Nularche Web opens your notes in a browser." },
    tr: { q: "Mobil uygulama var mı?", a: "Ayrı bir mobil uygulama yok. Nularche macOS, Windows ve Linux'ta çalışır; Nularche Web de notlarınızı tarayıcıda açar." },
  },
  {
    id: "storage",
    keys: ["where", "stored", "store", "folder", "origin", "markdown", "files", "plain text", "nerede", "saklan", "klasör", "dosya", "md"],
    en: { q: "Where are my notes stored?", a: "In a folder on your computer called the Origin (Documents/Nularche by default), as plain Markdown files. You can open them in any editor and back them up with Time Machine, iCloud, OneDrive or Git." },
    tr: { q: "Notlarım nerede saklanıyor?", a: "Bilgisayarınızda Origin adlı bir klasörde (varsayılan Belgeler/Nularche), düz Markdown dosyaları olarak. Onları her düzenleyicide açabilir; Time Machine, iCloud, OneDrive ya da Git ile yedekleyebilirsiniz." },
    link: { href: readme("where-things-are-stored"), ...more },
  },
  {
    id: "privacy",
    keys: ["privacy", "private", "data", "server", "account", "tracking", "analytics", "safe", "gizlilik", "veri", "sunucu", "hesap", "güvenli", "izleme", "takip"],
    en: { q: "Does Nularche see my notes?", a: "No. Nularche has no servers, no accounts and no analytics. Your notes stay on your computer or in your own Google Drive, and nothing is sent to an AI service unless you make a request." },
    tr: { q: "Nularche notlarımı görüyor mu?", a: "Hayır. Nularche'nin sunucusu, hesabı ve analitiği yoktur. Notlarınız bilgisayarınızda ya da kendi Google Drive'ınızda kalır; siz istemedikçe hiçbir şey bir yapay zekâ hizmetine gönderilmez." },
    link: { href: "/privacy", en: "Privacy policy", tr: "Gizlilik politikası" },
  },
  {
    id: "sync",
    keys: ["sync", "google drive", "drive", "cloud", "devices", "computers", "end-to-end", "e2e", "eşitle", "senkron", "bulut", "cihaz", "uçtan uca"],
    en: { q: "Can I sync between computers?", a: "Yes, through your own Google Drive with one click. Nularche sees only its own folder there, and you can turn on end-to-end encryption so not even Google can read your notes." },
    tr: { q: "Bilgisayarlar arasında eşitleyebilir miyim?", a: "Evet, tek tıkla kendi Google Drive'ınız üzerinden. Nularche orada yalnızca kendi klasörünü görür; uçtan uca şifrelemeyi açarsanız notlarınızı Google bile okuyamaz." },
    link: { href: "#privacy", ...more },
  },
  {
    id: "encryption",
    keys: ["encrypt", "password", "lock", "locked", "crypta", "custos", "secure", "şifre", "kilit", "parola", "kilitli"],
    en: { q: "Can I encrypt notes?", a: "Yes. Lock single notes with a password, or encrypt a whole Arche with Crypta (AES-256): titles, contents and the tree are encrypted. Custos closes open locked notes when you step away or the computer sleeps." },
    tr: { q: "Notları şifreleyebilir miyim?", a: "Evet. Tek tek notları parolayla kilitleyebilir ya da Crypta ile bütün bir Arche'yi şifreleyebilirsiniz (AES-256): başlıklar, içerik ve ağaç şifrelenir. Custos, uzaklaştığınızda ya da bilgisayar uyuyunca açık kilitli notları kapatır." },
    link: { href: readme("whats-new-in-300"), ...more },
  },
  {
    id: "backup",
    keys: ["backup", "back up", "snapshot", "strata", "ark", "restore", "history", "yedek", "anlık görüntü", "geri yükle", "geçmiş", "sürüm geçmişi"],
    en: { q: "How do backups work?", a: "Strata takes encrypted snapshots of your whole Origin when you press Take now, and you can bring back one note or everything. Ark writes automatic backups to a folder you choose, hourly, daily or weekly. Pages also keep a file history." },
    tr: { q: "Yedekleme nasıl çalışıyor?", a: "Strata, Şimdi al'a bastığınızda bütün Origin'in şifreli anlık görüntüsünü alır; bir notu ya da her şeyi geri getirebilirsiniz. Ark, seçtiğiniz klasöre saatlik, günlük ya da haftalık otomatik yedek yazar. Sayfalar ayrıca dosya geçmişi tutar." },
  },
  {
    id: "ai",
    keys: [["ai", 0.5], ["yapay zeka", 0.5], "model", "claude", "chatgpt", "gemini", "openai", "llm", "assistant", "asistan", "gpt"],
    en: { q: "Which AI does it use?", a: "Your choice. Use your own Claude, ChatGPT or Gemini account through their official apps (subscription mode), or a free Gemini API key for automatic mode, which runs in the background and adds voice and Eidolon's previews." },
    tr: { q: "Hangi yapay zekâyı kullanıyor?", a: "Siz seçersiniz. Kendi Claude, ChatGPT ya da Gemini hesabınızı resmî uygulamaları üzerinden kullanabilir (abonelik modu) ya da arka planda çalışan, ses ve Eidolon önizlemeleri sunan otomatik mod için ücretsiz bir Gemini API anahtarı girebilirsiniz." },
    link: { href: readme("ai-claude-chatgpt-gemini"), ...more },
  },
  {
    id: "geminikey",
    keys: ["api key", "key", "ai studio", "anahtar", "gemini key", "gemini anahtar"],
    en: { q: "How do I get a free Gemini key?", a: "Create one for free in Google AI Studio and paste it into Settings → AI. On the desktop it is stored encrypted on your computer; on the web it stays in the tab's memory only." },
    tr: { q: "Ücretsiz Gemini anahtarını nasıl alırım?", a: "Google AI Studio'da ücretsiz oluşturup Ayarlar → Yapay zekâ'ya yapıştırın. Masaüstünde bilgisayarınızda şifreli saklanır; web'de yalnızca sekmenin belleğinde durur." },
    link: { href: readme("ai-claude-chatgpt-gemini"), ...more },
  },
  {
    id: "eidolon",
    keys: [["eidolon", 2], "hologram", "mask", "who are you", "kimsin", "sen kim", "maske", "yüz"],
    en: { q: "Who is Eidolon?", a: "I'm Eidolon, Nularche AI's hologram face, drawn from the Nularche medallion. In the app you can drag me anywhere and talk to your notes by text or by voice, in English or Turkish. Here on the site I answer questions about Nularche." },
    tr: { q: "Eidolon kim?", a: "Ben Eidolon'um, Nularche madalyonundan çizilmiş, Nularche AI'nın hologram yüzü. Uygulamada beni istediğiniz yere sürükleyip notlarınızla yazarak ya da sesle, Türkçe veya İngilizce konuşabilirsiniz. Burada, sitede ise Nularche hakkındaki soruları yanıtlıyorum." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "voice",
    keys: ["voice", "speak", "talk", "microphone", "mic", "gemini live", "speech", "ses", "sesli", "konuş", "mikrofon"],
    en: { q: "Can I talk to it by voice?", a: "Yes, in English and Turkish. Press the microphone in Eidolon's chat bubble; it uses Gemini Live with your own key and switches to transcription plus your computer's own voice when the Live quota runs out. The microphone opens only while you talk." },
    tr: { q: "Sesle konuşabilir miyim?", a: "Evet, Türkçe ve İngilizce. Eidolon'un sohbet balonundaki mikrofona basın; kendi anahtarınızla Gemini Live kullanılır, Live kotası dolunca yazıya çevirme ve bilgisayarınızın kendi sesine geçilir. Mikrofon yalnızca konuşurken açıktır." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "preview",
    keys: ["edit", "change", "preview", "undo", "apply", "overwrite", "düzenle", "değiştir", "önizleme", "geri al", "uygula"],
    en: { q: "Will the AI change my notes?", a: "Only with your OK. In automatic mode every change Nularche AI suggests is shown as a preview first: Apply, Discard, and one-click Undo after applying." },
    tr: { q: "Yapay zekâ notlarımı değiştirir mi?", a: "Yalnızca sizin onayınızla. Otomatik modda Nularche AI'nın önerdiği her değişiklik önce önizleme olarak gösterilir: Uygula, Vazgeç ve uyguladıktan sonra tek tıkla Geri al." },
  },
  {
    id: "memory",
    keys: ["hypomnema", "memory", "remember", "forget", "hafıza", "hatırla", "unut", "bellek"],
    en: { q: "Does the AI remember things?", a: "Only what you approve. Hypomnema, Nularche AI's memory, asks before saving anything. You can view, edit, delete, turn off or forget everything in Settings → AI." },
    tr: { q: "Yapay zekâ bir şeyleri hatırlıyor mu?", a: "Yalnızca onayladıklarınızı. Nularche AI'nın hafızası Hypomnema, bir şey kaydetmeden önce sorar. Ayarlar → Yapay zekâ'dan görebilir, düzenleyebilir, silebilir, kapatabilir ya da her şeyi unutturabilirsiniz." },
  },
  {
    id: "prooimion",
    keys: ["prooimion", "summary", "briefing", ["today", 0.5], ["daily", 0.5], "özet", "günün", ["bugün", 0.5], "günlük özet"],
    en: { q: "What is Prooimion?", a: "Today's summary. On the first launch of the day Eidolon offers to read or show it: today's events, open to-dos, flashcards due and your writing streak, built only from your own data." },
    tr: { q: "Prooimion nedir?", a: "Günün özeti. Günün ilk açılışında Eidolon okumayı ya da göstermeyi önerir: bugünün etkinlikleri, açık yapılacaklar, tekrar zamanı gelen kartlar ve yazma seriniz; yalnızca kendi verilerinizden kurulur." },
  },
  {
    id: "search",
    keys: ["search", "find", "semantic", "meaning", "ara", "bul", "arama", "anlam"],
    en: { q: "Can I search by meaning?", a: "Yes. Besides fast full-text and #tag search, Nularche AI can search by meaning, so \"what did I write about saving money?\" finds the right note even when the words differ. The index stays on your computer and never includes locked notes." },
    tr: { q: "Anlamına göre arayabilir miyim?", a: "Evet. Hızlı tam metin ve #etiket aramasının yanında Nularche AI anlamına göre de arar; \"para biriktirmeyle ilgili ne yazmıştım?\" sözcükler farklı olsa da doğru notu bulur. Dizin bilgisayarınızda kalır ve kilitli notları hiç içermez." },
  },
  {
    id: "databases",
    keys: ["database", "table", "board", "kanban", "notion", "gallery", "timeline", "property", "veritabanı", "tablo", "pano", "galeri", "özellik"],
    en: { q: "Does it have databases?", a: "Yes: Table, Board, List, Gallery, Calendar and Timeline views with 15 property types, filters, formulas and CSV export. Every row is a full page." },
    tr: { q: "Veritabanı var mı?", a: "Evet: 15 özellik türü, filtreler, formüller ve CSV dışa aktarmayla Tablo, Pano, Liste, Galeri, Takvim ve Zaman çizelgesi görünümleri. Her satır tam bir sayfadır." },
    link: { href: readme("databases"), ...more },
  },
  {
    id: "writing",
    keys: ["writing", "writer", "novel", "book", "manuscript", "codex", "axis", "mosaic", "lore", "chapter", "yazma", "yazar", "roman", "kitap", "bölüm"],
    en: { q: "Is it good for writing?", a: "Yes. Codex orders notes as chapters of a manuscript, Axis is an outline, Mosaic a corkboard of scene cards and Lore a story bible. There are word goals, streaks, focus mode and export to Word, RTF, HTML and PDF." },
    tr: { q: "Yazmak için uygun mu?", a: "Evet. Codex notları bir manuskriptin bölümleri gibi sıralar; Axis taslak, Mosaic sahne kartlarından bir pano, Lore bir hikâye kılavuzudur. Kelime hedefleri, seriler, odak modu ve Word, RTF, HTML, PDF'e aktarma vardır." },
    link: { href: "#features", ...more },
  },
  {
    id: "research",
    keys: ["pdf", "citation", "cite", "bibliography", "zotero", "bibtex", "research", "lectio", "fontes", "atıf", "kaynakça", "araştırma", "akademik"],
    en: { q: "Can I read PDFs and cite sources?", a: "Yes. Lectio is a PDF reader whose highlights become notes linking back to the page. Fontes reads a BibTeX or CSL-JSON library, so you can type [@key] citations and export a bibliography in APA, Chicago, MLA or IEEE." },
    tr: { q: "PDF okuyup kaynak gösterebilir miyim?", a: "Evet. Lectio, vurguları sayfasına bağlanan notlara dönüşen bir PDF okuyucusudur. Fontes bir BibTeX ya da CSL-JSON kütüphanesini okur; [@anahtar] atıfları yazıp APA, Chicago, MLA ya da IEEE kaynakça aktarabilirsiniz." },
  },
  {
    id: "flashcards",
    keys: ["flashcard", "anki", "study", "spaced repetition", "anamnesis", "learn", "kart", "bilgi kartı", "ezber", "tekrar"],
    en: { q: "Does it have flashcards?", a: "Yes. With Anamnesis, every \"Question :: Answer\" line in your notes becomes a flashcard, scheduled with the FSRS spaced-repetition algorithm." },
    tr: { q: "Bilgi kartı var mı?", a: "Evet. Anamnesis ile notlarınızdaki her \"Soru :: Cevap\" satırı, FSRS aralıklı tekrar algoritmasıyla zamanlanan bir bilgi kartı olur." },
  },
  {
    id: "whiteboard",
    keys: ["whiteboard", "tabula", "draw", "drawing", "diagram", "canvas", "sketch", "beyaz tahta", "çiz", "çizim", "şema"],
    en: { q: "Is there a whiteboard?", a: "Yes. Tabula is a whiteboard with pressure-sensitive pens, sticky notes, tables, over 130 diagram shapes, about 4,800 icons and connectors that stay attached." },
    tr: { q: "Beyaz tahta var mı?", a: "Evet. Tabula; basınca duyarlı kalemler, yapışkan notlar, tablolar, 130'dan fazla şema şekli, yaklaşık 4.800 simge ve bağlı kalan bağlayıcılarla bir beyaz tahtadır." },
  },
  {
    id: "calendar",
    keys: ["calendar", "google calendar", "apple calendar", "icloud", "events", "takvim", "etkinlik"],
    en: { q: "Does it sync calendars?", a: "Yes. Connect Google Calendar or Apple Calendar (iCloud) and see them on Nularche's Calendar page. Apple Calendar works in the desktop app only, because iCloud doesn't let browsers connect." },
    tr: { q: "Takvimleri eşitliyor mu?", a: "Evet. Google Takvim'i ya da Apple Takvim'i (iCloud) bağlayıp Nularche'nin Takvim sayfasında görebilirsiniz. Apple Takvim yalnızca masaüstü uygulamasında çalışır, çünkü iCloud tarayıcıların bağlanmasına izin vermez." },
    link: { href: readme("calendar-sync-google-and-apple"), ...more },
  },
  {
    id: "templates",
    keys: ["template", "journal", "daily note", "habit", "şablon", "günlük", "alışkanlık"],
    en: { q: "Are there templates?", a: "Yes: eight ready-made templates (Meeting Notes, Project, Reading List, Task Board, Habit Tracker, Contacts, Daily Journal and Weekly Plan), and any page can become your own template." },
    tr: { q: "Şablon var mı?", a: "Evet: sekiz hazır şablon (Toplantı Notları, Proje, Okuma Listesi, Görev Panosu, Alışkanlık Takibi, Kişiler, Günlük ve Haftalık Plan); her sayfayı kendi şablonunuz da yapabilirsiniz." },
  },
  {
    id: "export",
    keys: ["export", "import", "word", "docx", "publish", "website", "apple notes", "obsidian", "migrate", "dışa aktar", "içe aktar", "yayınla", "site", "taşı"],
    en: { q: "Can I import and export?", a: "Yes. Export pages as Markdown, HTML, PDF, Word, RTF or plain text, publish marked pages as a static website, and import Markdown, text, HTML and RTF files or folders (for example from Apple Notes)." },
    tr: { q: "İçe ve dışa aktarabilir miyim?", a: "Evet. Sayfaları Markdown, HTML, PDF, Word, RTF ya da düz metin olarak aktarabilir, işaretlediğiniz sayfaları statik site olarak yayınlayabilir; Markdown, metin, HTML ve RTF dosyalarını ya da klasörlerini (örneğin Apple Notes'tan) içe aktarabilirsiniz." },
    link: { href: readme("export-and-publishing"), ...more },
  },
  {
    id: "names",
    keys: ["arche", "node", "shadow", "atrium", "glossary", "names", "terms", "vigil", "speculum", "tessera", "claritas", "adlar", "terim", "sözlük", "nularche dili"],
    en: { q: "What do the Nularche names mean?", a: "Every part has its own name: the Origin is your notes folder, an Arche a top-level area, a Node a page and the Shadow your inbox. The cards in \"Every part has its own name\" explain them all." },
    tr: { q: "Nularche adları ne anlama geliyor?", a: "Her parçanın kendi adı var: Origin not klasörünüz, Arche en üst düzey alan, Node bir sayfa, Shadow gelen kutunuz. \"Her parçanın kendi adı var\" bölümündeki kartlar hepsini açıklar." },
    link: { href: "#language", en: "See the names", tr: "Adları gör" },
  },
  {
    id: "language",
    keys: ["turkish", "english", "language", "türkçe", "ingilizce", "dil"],
    en: { q: "Which languages does it support?", a: "English and Turkish. The interface, menus and AI replies switch instantly in Settings → Appearance, and voice conversations work in both." },
    tr: { q: "Hangi dilleri destekliyor?", a: "Türkçe ve İngilizce. Arayüz, menüler ve yapay zekâ cevapları Ayarlar → Görünüm'den anında değişir; sesli konuşma da iki dilde çalışır." },
  },
  {
    id: "updates",
    keys: ["update", "upgrade", "new version", "uninstall", "remove", "güncelle", "yeni sürüm", "kaldır", "sil"],
    en: { q: "How do updates work?", a: "The desktop app checks GitHub for new versions; updating keeps your notes and settings. Uninstalling never deletes your notes either." },
    tr: { q: "Güncellemeler nasıl oluyor?", a: "Masaüstü uygulaması yeni sürümleri GitHub'dan denetler; güncellemek notlarınızı ve ayarlarınızı korur. Kaldırmak da notlarınızı asla silmez." },
  },
  {
    id: "who",
    keys: ["who made", "who built", "author", "developer", "creator", "verseofac", "kim yaptı", "geliştirici", "yapımcı"],
    en: { q: "Who makes Nularche?", a: "Nularche is made by VerseOfAC and built by directing an AI agent. Feedback, issues and pull requests are welcome on GitHub." },
    tr: { q: "Nularche'yi kim yapıyor?", a: "Nularche'yi VerseOfAC yapıyor; bir yapay zekâ ajanını yönlendirerek geliştiriliyor. Geri bildirim, sorun kayıtları ve pull request'ler GitHub'da memnuniyetle karşılanır." },
    link: { href: `${REPO}/issues`, en: "Open an issue", tr: "Sorun bildir" },
  },
  {
    id: "offline",
    keys: ["offline", "internet", "without internet", "çevrimdışı", "internetsiz", "bağlantısız"],
    en: { q: "Does it work offline?", a: "The desktop app works fully offline, since your notes are files on your computer. Only AI, sync and calendar need a connection." },
    tr: { q: "Çevrimdışı çalışıyor mu?", a: "Masaüstü uygulaması tamamen çevrimdışı çalışır, çünkü notlarınız bilgisayarınızdaki dosyalardır. Yalnızca yapay zekâ, eşitleme ve takvim bağlantı ister." },
  },
  {
    id: "video",
    keys: [["youtube", 2], "video", "scholion", "timestamp", "zaman damgası", "izle", "watch", "lecture", "ders"],
    en: { q: "Can I take notes on YouTube videos?", a: "Yes. Paste a YouTube link and choose Embed, Scholion or Link. Embeds can be 25–100% wide and aligned so your text flows beside them. Scholion keeps the video in a side column while you write, and ⌘⇧Y adds a timestamp that jumps the video to that moment. Nularche AI can also draft timestamped notes from the video." },
    tr: { q: "YouTube videolarına not alabilir miyim?", a: "Evet. Bir YouTube bağlantısı yapıştırıp Göm, Scholion ya da Bağlantı'yı seçin. Gömülen video %25–100 genişlikte olabilir ve yaslanınca yazı yanından akar. Scholion videoyu siz yazarken yan sütunda tutar; ⌘⇧Y videoyu o ana saran bir zaman damgası ekler. Nularche AI videodan zaman damgalı notlar da çıkarabilir." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "reminders",
    keys: [["hatırlatıcı", 2], ["reminder", 2], "remind", "hatırlat", "anımsatıcı", "apple reminders", "mnemon", "alarm", "notification", "bildirim"],
    en: { q: "Does it have reminders?", a: "Yes. Mnemon reminders live on the Calendar page, in notes (/remind) and with Eidolon (\"remind me tomorrow at 9\"). Your system shows a notification when one is due, and on a Mac they can sync both ways with Apple Reminders, so they reach your iPhone too." },
    tr: { q: "Hatırlatıcı var mı?", a: "Evet. Mnemon hatırlatıcıları Takvim sayfasında, notlarda (/hatırlat) ve Eidolon'da (\"yarın 9'da hatırlat\") kurulur. Zamanı gelince işletim sisteminin bildirimi çıkar; Mac'te Apple Anımsatıcılar ile iki yönlü eşitlenir ve iPhone'unuza da gider." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "meetings",
    keys: [["meeting", 2], ["toplantı", 2], ["colloquium", 2], "record", "recording", "transcript", "transcribe", "zoom", "teams", "minutes", "kayıt", "kaydet", "döküm", "yazıya dök", "tutanak"],
    en: { q: "Can it take meeting notes?", a: "Yes. Colloquium records your microphone and, on the desktop, the other side of a Zoom, Meet or Teams call. The transcript fills in while you talk, and Nularche AI turns your notes and the transcript into a meeting note with decisions, action items, reminders and a follow-up email, shown as a preview first. Recordings stay in your notes folder; transcription uses your own Gemini key." },
    tr: { q: "Toplantı notu alabilir mi?", a: "Evet. Colloquium mikrofonunuzu ve masaüstünde Zoom, Meet ya da Teams görüşmesindeki karşı tarafın sesini kaydeder. Döküm siz konuşurken dolar; Nularche AI notlarınızı ve dökümü kararlar, yapılacaklar, hatırlatıcılar ve takip e-postasıyla bir toplantı notuna dönüştürür, önce önizleme olarak gösterir. Kayıtlar not klasörünüzde kalır; yazıya dökme sizin Gemini anahtarınızla yapılır." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "meetingprep",
    keys: [["prodromos", 2], ["before a meeting", 2], ["toplantı öncesi", 2], ["toplantıdan önce", 2], "prep", "prepare", "hazırlık", "hazırlan"],
    en: { q: "Can it help me prepare for a meeting?", a: "Yes. Prodromos sends a notification a few minutes before a meeting and opens a prep card: the participants, your previous meetings with them, open reminders and, if you ask, a short prep note from Eidolon." },
    tr: { q: "Toplantıya hazırlanmama yardım eder mi?", a: "Evet. Prodromos toplantıdan birkaç dakika önce bildirim gönderir ve bir hazırlık kartı açar: katılımcılar, onlarla önceki toplantılarınız, açık hatırlatıcılar ve isterseniz Eidolon'un kısa hazırlık notu." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "people",
    keys: [["prosopon", 2], ["people page", 2], ["kişi sayfa", 2], "person", "contact", "contacts", "participant", "kişi", "kişiler", "katılımcı", "müşteri"],
    en: { q: "Does it keep track of the people I meet?", a: "Yes. Prosopon creates a page for each meeting participant (matched by email). A person's page lists every meeting with them, open tasks and the next meeting." },
    tr: { q: "Görüştüğüm kişileri takip ediyor mu?", a: "Evet. Prosopon her toplantı katılımcısı için (e-postasıyla eşleşen) bir sayfa açar. Kişinin sayfasında onunla yaptığınız bütün toplantılar, açık işler ve sıradaki toplantı listelenir." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "dictation",
    keys: [["grapheus", 2], ["dictate", 2], ["dictation", 2], ["voice typing", 2], ["dikte", 2], ["sesle yaz", 2], ["sesli yazma", 2], "any app", "her uygulama", "type with my voice"],
    en: { q: "Can I dictate into other apps?", a: "Yes, in the desktop app. Grapheus: press a shortcut (⌥⇧Space by default), speak, press it again, and the text is pasted where you were typing, in any app. It uses your Gemini key and comes back in a second or two." },
    tr: { q: "Başka uygulamalara sesle yazabilir miyim?", a: "Evet, masaüstü uygulamasında. Grapheus: bir kısayola basın (varsayılan ⌥⇧Boşluk), konuşun, yeniden basın; metin hangi uygulamada yazıyorsanız oraya yapıştırılır. Gemini anahtarınızla çalışır ve bir iki saniyede döner." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
  {
    id: "epode",
    keys: [["epode", 2], ["saved command", 2], ["saved prompt", 2], ["kayıtlı komut", 2], ["kayıtlı istek", 2], "custom command", "prompt", "shortcut command"],
    en: { q: "Can I save AI requests I use often?", a: "Yes. Save a request as an Epode and call it with \"/\" in Eidolon's chat, or with one click on its chip. A few ready ones come built in, such as decisions and owners or a follow-up email." },
    tr: { q: "Sık kullandığım yapay zekâ isteklerini kaydedebilir miyim?", a: "Evet. Bir isteği Epode olarak kaydedip Eidolon'un sohbetinde \"/\" ile ya da çipine tıklayarak çağırın. Kararlar ve sorumlular ya da takip e-postası gibi birkaç hazır Epode da gelir." },
    link: { href: readme("whats-new-in-350"), ...more },
  },
];

/** Balon ilk açılınca önerilen sorular. */
export const SUGGESTED = ["what", "price", "privacy", "eidolon"];

export const UI = {
  en: {
    open: "Ask Eidolon about Nularche",
    title: "Eidolon",
    subtitle: "Ask me about Nularche",
    greeting: "Hello, I'm Eidolon, the face of Nularche AI. Ask me anything about Nularche.",
    placeholder: "Ask a question…",
    send: "Send",
    close: "Close",
    listen: "Listen",
    stop: "Stop",
    related: "You might also ask:",
    unknown: "I don't know that one yet. The README covers everything in detail, and you can ask on GitHub.",
    unknownLink: "Read the README",
    note: "Answers come from Nularche's documentation, inside this page. Nothing you type leaves it.",
  },
  tr: {
    open: "Eidolon'a Nularche'yi sorun",
    title: "Eidolon",
    subtitle: "Bana Nularche'yi sorun",
    greeting: "Merhaba, ben Eidolon, Nularche AI'nın yüzü. Nularche hakkında ne isterseniz sorun.",
    placeholder: "Bir soru yazın…",
    send: "Gönder",
    close: "Kapat",
    listen: "Dinle",
    stop: "Durdur",
    related: "Bunları da sorabilirsiniz:",
    unknown: "Bunu henüz bilmiyorum. README her şeyi ayrıntılı anlatıyor; GitHub'da da sorabilirsiniz.",
    unknownLink: "README'yi oku",
    note: "Yanıtlar bu sayfanın içindeki Nularche belgelerinden gelir. Yazdığınız hiçbir şey sayfadan çıkmaz.",
  },
} as const;

export const README_URL = REPO;
