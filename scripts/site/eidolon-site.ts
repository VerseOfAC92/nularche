// nularche.verseofac.com'un sağ altındaki Eidolon: uygulamadaki hologram maske (aynı çizim kodu,
// packages/web/src/ai/eidolon-render.ts) ve Nularche hakkındaki soruları sayfanın içindeki bilgi tabanından
// (knowledge.ts) yanıtlayan küçük bir sohbet balonu. Sunucu, anahtar ve dış istek yoktur; yazılanlar sayfadan çıkmaz.
// Yanıtı isteyen tarayıcının kendi sesiyle dinleyebilir (mikrofon kullanılmaz). Dil, sitenin dilini (html lang) izler.
// Derleme: scripts/build-site.ts → site/assets/eidolon.js. Sayfanın içerik güvenliği politikası satır içi stile izin
// vermez; görünüm site.css'teki sınıflarla, konum ve boyut CSSOM ile verilir.

import { drawEidolon, type EidolonState } from "../../packages/web/src/ai/eidolon-render.ts";
import { rank } from "./answer.ts";
import { KNOWLEDGE, README_URL, SUGGESTED, UI, type Entry } from "./knowledge.ts";

type Lang = "en" | "tr";
const COLOR = "#4fd1c5";
const SIZE = 64;

const lang = (): Lang => (document.documentElement.lang === "tr" ? "tr" : "en");
const ui = () => UI[lang()];
const byId = (id: string) => KNOWLEDGE.find((e) => e.id === id);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Bağlantı: sitenin kendi bölümleri aynı sekmede, dış adresler yeni sekmede ve yönlendiren bilgisi olmadan. */
function link(href: string, text: string): HTMLAnchorElement {
  const a = el("a", "eid-link", text);
  a.href = href;
  if (/^https?:/.test(href)) {
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  }
  return a;
}

function mount(): void {
  let state: EidolonState = "idle";
  let level = 0;
  let open = false;
  let speaking: SpeechSynthesisUtterance | null = null;

  // --- maske düğmesi
  const fab = el("button", "eid-fab");
  fab.type = "button";
  fab.setAttribute("aria-haspopup", "dialog");
  fab.setAttribute("aria-expanded", "false");
  const canvas = el("canvas", "eid-canvas");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = SIZE * dpr;
  canvas.height = SIZE * dpr;
  canvas.setAttribute("aria-hidden", "true");
  fab.append(canvas);
  const ctx = canvas.getContext("2d");

  // --- balon
  const panel = el("div", "eid-panel");
  panel.setAttribute("role", "dialog");
  panel.hidden = true;
  const head = el("header", "eid-head");
  const titles = el("div", "eid-titles");
  const title = el("b", "eid-title");
  const subtitle = el("span", "eid-subtitle");
  titles.append(title, subtitle);
  const close = el("button", "eid-close", "×");
  close.type = "button";
  head.append(titles, close);
  const log = el("div", "eid-log");
  log.setAttribute("aria-live", "polite");
  const chips = el("div", "eid-chips");
  const form = el("form", "eid-form");
  const input = el("input", "eid-input");
  input.type = "text";
  input.maxLength = 200;
  input.autocomplete = "off";
  const send = el("button", "eid-send", "↑");
  send.type = "submit";
  form.append(input, send);
  const note = el("p", "eid-note");
  panel.append(head, log, chips, form, note);
  document.body.append(panel, fab);

  // Sohbet veri olarak tutulur: Eidolon'un mesajları metin değil, hangi yanıt oldukları (karşılama ya da bilgi
  // tabanı girdisi) olarak saklanır. Site dili değişince bütün sohbet ve öneriler o dilde yeniden çizilir; kullanıcının
  // yazdıkları olduğu gibi kalır.
  type Msg = { who: "user"; text: string } | { who: "eid"; kind: "greeting" } | { who: "eid"; kind: "answer"; entry?: Entry };
  const messages: Msg[] = [];
  /** Öneri çipleri: son yanıtın ilgili soruları ya da (yoksa) başlangıç önerileri, son yanıt dışında. */
  let chipState: { related: Entry[]; exclude?: Entry } = { related: [] };

  function labels() {
    const u = ui();
    fab.setAttribute("aria-label", u.open);
    fab.title = u.open;
    panel.setAttribute("aria-label", u.title);
    title.textContent = u.title;
    subtitle.textContent = u.subtitle;
    close.setAttribute("aria-label", u.close);
    input.placeholder = u.placeholder;
    send.setAttribute("aria-label", u.send);
    note.textContent = u.note;
    // Okunmakta olan yanıt eski dildedir: durdurulur.
    stopSpeaking();
    renderLog();
    renderChips();
  }

  function chip(e: Entry): HTMLButtonElement {
    const b = el("button", "eid-chip", e[lang()].q);
    b.type = "button";
    b.addEventListener("click", () => ask(e[lang()].q, e));
    return b;
  }

  function renderChips() {
    const { related, exclude } = chipState;
    if (related.length) chips.replaceChildren(el("span", "eid-related", ui().related), ...related.map(chip));
    else chips.replaceChildren(...SUGGESTED.map(byId).filter((e): e is Entry => !!e && e !== exclude).map(chip));
  }

  function renderMsg(m: Msg): HTMLDivElement {
    const b = el("div", `eid-msg ${m.who}`);
    if (m.who === "user") {
      b.append(el("p", "", m.text));
      return b;
    }
    const l = lang();
    const text = m.kind === "greeting" ? ui().greeting : m.entry ? m.entry[l].a : ui().unknown;
    b.append(el("p", "", text));
    if (m.kind === "answer") {
      const row = el("div", "eid-actions");
      if (m.entry?.link) row.append(link(m.entry.link.href, m.entry.link[l]));
      else if (!m.entry) row.append(link(README_URL, ui().unknownLink));
      const sp = speakButton(text);
      if (sp) row.append(sp);
      b.append(row);
    }
    return b;
  }

  function renderLog() {
    log.replaceChildren(...messages.map(renderMsg));
    log.scrollTop = log.scrollHeight;
  }

  function push(m: Msg) {
    messages.push(m);
    log.append(renderMsg(m));
    log.scrollTop = log.scrollHeight;
  }

  function stopSpeaking() {
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    speaking = null;
    level = 0;
    if (state === "speaking") state = "idle";
  }

  /** Yanıtı tarayıcının kendi sesiyle okur (mikrofon yok). */
  function speakButton(text: string): HTMLButtonElement | null {
    if (typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return null;
    const b = el("button", "eid-listen", `🔊 ${ui().listen}`);
    b.type = "button";
    b.addEventListener("click", () => {
      if (speaking) {
        stopSpeaking();
        b.textContent = `🔊 ${ui().listen}`;
        return;
      }
      const l = lang();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = l === "tr" ? "tr-TR" : "en-US";
      const voice = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(l));
      if (voice) u.voice = voice;
      let timer = 0;
      u.onstart = () => {
        state = "speaking";
        timer = window.setInterval(() => (level = 0.25 + Math.random() * 0.5), 110);
      };
      const done = () => {
        window.clearInterval(timer);
        speaking = null;
        level = 0;
        state = "idle";
        b.textContent = `🔊 ${ui().listen}`;
      };
      u.onend = done;
      u.onerror = done;
      speechSynthesis.cancel();
      speaking = u;
      b.textContent = `■ ${ui().stop}`;
      speechSynthesis.speak(u);
    });
    return b;
  }

  function ask(question: string, known?: Entry) {
    const q = question.trim().slice(0, 200);
    if (!q) return;
    stopSpeaking();
    push({ who: "user", text: q });
    const matches = rank(q, KNOWLEDGE).map((m) => m.entry);
    const best = known ?? matches[0];
    const related = matches.filter((e) => e !== best).slice(0, 3);
    state = "thinking";
    window.setTimeout(() => {
      state = "idle";
      push({ who: "eid", kind: "answer", entry: best });
      chipState = { related, exclude: best };
      renderChips();
    }, reduced() ? 0 : 450);
  }

  function setOpen(next: boolean) {
    open = next;
    panel.hidden = !open;
    fab.setAttribute("aria-expanded", String(open));
    fab.classList.toggle("open", open);
    if (open) {
      if (!messages.length) push({ who: "eid", kind: "greeting" });
      input.focus();
    } else {
      stopSpeaking();
      fab.focus();
    }
  }

  fab.addEventListener("click", () => setOpen(!open));
  close.addEventListener("click", () => setOpen(false));
  panel.addEventListener("keydown", (e) => e.key === "Escape" && setOpen(false));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    ask(input.value);
    input.value = "";
  });
  // Site dili değişince (EN/TR düğmesi) etiketler ve öneriler o dile geçer.
  new MutationObserver(labels).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  labels();

  // --- çizim: görünürken ~24 kare/sn; hareket azaltılmışsa ve sekme gizliyken durur.
  let last = 0;
  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (!ctx || document.hidden || now - last < 41) return;
    last = now;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    drawEidolon(ctx, SIZE, reduced() ? 0 : now / 1000, state, level, { color: COLOR, still: reduced() });
  };
  requestAnimationFrame(frame);
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
else mount();
