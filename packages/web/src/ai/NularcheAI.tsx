// Nularche AI: Eidolon (hologram yüz) pencerede her yere sürüklenir; tıklayınca yanında konuşma baloncuğu açılır.
// Gemini (otomatik mod) ile çok turlu sohbet edilir: notlarda arama, fikir konuşma ve düzenleme. Düzenlemeler her
// zaman önizleme olarak gelir ve kullanıcı onaylayınca uygulanır (geri alınabilir); Nularche AI bir şeyi hatırlamak
// isterse sorar (Hypomnema). Claude/ChatGPT bağlantılarında istek resmi uygulamaya iletilir ve "nularche" MCP
// araçlarıyla yapılır; ilerleme, cevap ve geri alma yine burada görünür.

import { reminderEdited } from "../reminders/reminders-state.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePref } from "../prefs.ts";
import { api, type AiProposal, type AiRequest, errorMessage, SHADOW } from "../api.ts";
import { DiffView } from "../studio/DiffView.tsx";
import { Eidolon } from "./Eidolon.tsx";
import type { EidolonState } from "./eidolon-render.ts";
import { speakWithSystem, VoiceController, type VoiceMode } from "./voice.ts";
import { buildProoimion, markProoimionAsked, prooimionAskedToday, type Prooimion } from "./prooimion.ts";
import { getPref, prefsLoaded } from "../prefs.ts";
import { autoBridge, copyText, desktop, webSession } from "../desktop.ts";
import { AiSetup, isProviderConnected, preferredLauncher, useAiStatus } from "./AiSetup.tsx";
import { useAutoStatus } from "./AutoModeSetup.tsx";
import { aiActions, PROVIDER_LABEL, requestPrompt } from "./prompts.ts";
import { matchEpodes, saveEpode, useEpodes, type Epode } from "./epodes.ts";
import { mailtoUrl } from "../../../core/src/colloquium.ts";
import { getLang, t } from "../i18n/index.ts";
import { useDraggable } from "./useDraggable.ts";
import { keys } from "../shortcuts.tsx";
import { Glyph, Icon } from "../ui/Icon.tsx";

export interface AiContext {
  nodeId?: string;
  nodeTitle?: string;
  selection?: string;
  /** Crypta notu: çözülmüş başlık isteğe (diske ve yapay zekâya) yazılmaz; yalnızca baloncukta görünür. */
  sealed?: boolean;
}

const STATUS_TEXT = (r: AiRequest, ai: string, auto: boolean) =>
  r.status === "pending"
    ? auto
      ? t("nai.sending")
      : t("nai.sendInApp", { ai })
    : r.status === "received"
      ? t("nai.working", { ai })
      : r.cancelled
        ? t("nai.cancelled")
        : r.status === "failed"
        ? t("nai.failed")
        : t("nai.done");

/** Konuşma kimliği: "Yeni konuşma" ile değişir; bu cihazda hatırlanır. */
function newThread(): string {
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function loadThread(): string {
  try {
    const v = localStorage.getItem("nlc-nai-thread");
    if (v && /^[\w-]{1,64}$/.test(v)) return v;
  } catch {
    // yalnızca bu oturum
  }
  return newThread();
}
/** Açık konuşma: toplantı notu toparlama gibi pencere dışından başlayan istekler bu konuşmada görünsün. */
let activeThread: string | null = null;
export const currentThread = (): string | null => activeThread;

function saveThread(id: string): void {
  try {
    localStorage.setItem("nlc-nai-thread", id);
  } catch {
    // yalnızca bu oturum
  }
}

/** Konuşmayı Markdown olarak yazar (not olarak kaydetmek için). */
export function conversationMarkdown(turns: AiRequest[], names: { you: string; ai: string }): string {
  return turns
    .filter((r) => r.reply)
    .map((r) => `**${names.you}:** ${r.instruction}\n\n**${names.ai}:** ${r.reply}`)
    .join("\n\n---\n\n");
}

function ProposalCard({ p, onApply, onDiscard, onOpenNode }: { p: AiProposal; onApply: () => void; onDiscard: () => void; onOpenNode: (id: string) => void }) {
  const [open, setOpen] = useState(p.status === "pending");
  const label = p.kind === "reminder" ? t("rem.proposal") : p.kind === "create" ? t("nai.pCreate", { title: p.title }) : t("nai.pEdit", { title: p.newTitle ? `${p.title} → ${p.newTitle}` : p.title });
  return (
    <div className={`nai-proposal ${p.status}`} data-testid="nai-proposal">
      <button className="nai-proposal-head" onClick={() => setOpen(!open)}>
        <Icon name={p.kind === "reminder" ? "alarm" : p.kind === "create" ? "plus" : "pencil"} size={14} /> <span className="grow">{label}</span>
        <span className="muted small">{t(`nai.pStatus.${p.status}` as "nai.pStatus.pending")}</span>
      </button>
      {open && (p.kind === "reminder" ? <p className="nai-reminder-summary">⏰ {p.after}</p> : <DiffView before={p.before} after={p.after} />)}
      {p.status === "pending" && (
        <div className="row nai-proposal-actions">
          <button className="primary" onClick={onApply} data-testid="nai-apply">
            <Icon name="check" size={14} /> {t("nai.apply")}
          </button>
          <button className="secondary" onClick={onDiscard}>
            {t("nai.discard")}
          </button>
        </div>
      )}
      {p.status === "applied" && p.nodeId && p.kind !== "reminder" && (
        <button className="nai-chip" onClick={() => onOpenNode(p.nodeId!)}>
          <Icon name="file" size={13} /> {p.newTitle ?? p.title}
        </button>
      )}
    </div>
  );
}

/** Colloquium'un takip e-postası taslağı: kopyalanır ya da e-posta uygulamasında açılır (Nularche göndermez). */
function EmailCard({ email, onToast }: { email: NonNullable<AiRequest["email"]>; onToast: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const full = `${email.subject}\n\n${email.body}`;
  return (
    <div className="nai-proposal nai-email" data-testid="nai-email">
      <button className="nai-proposal-head" onClick={() => setOpen(!open)}>
        <Icon name="mail-forward" size={14} /> <span className="grow">{t("col.emailDraft", { subject: email.subject })}</span>
      </button>
      {open && (
        <div className="nai-email-body">
          {email.to.length > 0 && <p className="muted small">{t("col.emailTo", { to: email.to.join(", ") })}</p>}
          <pre>{email.body}</pre>
        </div>
      )}
      <div className="row nai-proposal-actions">
        <button className="secondary" onClick={() => copyText(full).then(() => onToast(t("nai.copied")), () => onToast(t("nai.copyDenied")))}>
          <Icon name="copy" size={14} /> {t("col.emailCopy")}
        </button>
        <a className="button secondary" href={mailtoUrl(email.to, email.subject, email.body)} onClick={(e) => (desktop ? (e.preventDefault(), window.open(mailtoUrl(email.to, email.subject, email.body), "_blank")) : undefined)}>
          <Icon name="mail" size={14} /> {t("col.emailOpen")}
        </a>
      </div>
    </div>
  );
}

export function NularcheAI({
  open,
  onOpenChange,
  context,
  aiTick,
  onToast,
  onOpenNode,
  onOpenSettings,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: AiContext;
  aiTick: number;
  onToast: (msg: string) => void;
  onOpenNode: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const [status, refreshStatus] = useAiStatus(aiTick);
  const [auto, refreshAuto] = useAutoStatus(aiTick);
  const [requests, setRequests] = useState<AiRequest[]>([]);
  const [text, setText] = useState("");
  const [epodes] = useEpodes();
  const [epodeIdx, setEpodeIdx] = useState(0);
  const epodeHits = useMemo(() => matchEpodes(epodes, text), [epodes, text]);
  const [useSelection, setUseSelection] = useState(true);
  const [sending, setSending] = useState(false);
  // Yalnızca cevap: yapay zekâ notları değiştiremez (soru sormak ya da özet istemek için güvenli mod).
  const [replyOnly, setReplyOnly] = usePref<boolean>("naiReplyOnly", false);
  // Büyük pencere: uzun cevaplar ve önizlemeler için; tercih kalıcıdır.
  const [large, setLarge] = usePref<boolean>("naiLarge", false);
  const listRef = useRef<HTMLDivElement>(null);
  const drag = useDraggable("nlc-eidolon-pos");
  const [assistantName] = usePref<string>("eidolonName", "");
  const name = assistantName.trim() || "Nularche AI";
  const [thread, setThread] = useState(loadThread);
  activeThread = thread;
  const panelRef = useRef<HTMLDivElement>(null);
  const [panelStyle, setPanelStyle] = useState<React.CSSProperties>({});
  const [voiceName] = usePref<string>("eidolonVoice", "Puck");
  const [voiceLang] = usePref<"auto" | "tr" | "en">("eidolonLang", "auto");
  const voiceRef = useRef<VoiceController | null>(null);
  const [voiceMode, setVoiceMode] = useState<VoiceMode>("off");
  const [voicePath, setVoicePath] = useState<"live" | "fallback" | null>(null);
  const [live, setLive] = useState<{ user: string; model: string }>({ user: "", model: "" });
  const level = useRef({ current: 0 });
  /** Prooimion: günün ilk açılışında soru kartı; "Yazılı göster" seçilince özet. */
  const [proo, setProo] = useState<{ phase: "ask" } | { phase: "show"; data: Prooimion } | null>(null);

  useEffect(() => {
    api.aiState().then(
      (s) => setRequests(s.requests),
      () => undefined,
    );
    void refreshStatus();
    void refreshAuto();
  }, [aiTick, refreshStatus, refreshAuto]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [requests.length, open]);

  const autoOn = !!(auto?.enabled && auto.hasKey);
  const autoOnRef = useRef(autoOn);
  autoOnRef.current = autoOn;
  const provider = autoOn ? "gemini" : (status?.provider ?? null);
  const ai = autoOn ? "Gemini" : provider ? PROVIDER_LABEL[provider] : "AI";
  const connected = autoOn || !!(status && provider && isProviderConnected(status, provider));
  // Web sürümünde yalnızca Gemini (otomatik mod) çalışır: anahtar girilene kadar kurulum gösterilir.
  const needsSetup = webSession ? !autoOn : !!desktop && !autoOn && (!status || !provider || !connected);
  // Gemini modunda yalnızca bu konuşmanın turları; diğer bağlantılarda bütün istekler.
  const ordered = useMemo(() => [...requests].reverse().filter((r) => !autoOn || r.thread === thread).slice(-30), [requests, autoOn, thread]);
  // Onay bekleyen önizlemeler konuşma geçmişinde kaybolmasın diye yazı alanının üstünde ayrıca toplanır.
  const pending = useMemo(() => ordered.flatMap((r) => (r.proposals ?? []).filter((p) => p.status === "pending").map((p) => ({ r, p }))), [ordered]);
  const busy = requests.some((r) => r.status === "received" || (autoOn && r.status === "pending"));
  const eidolonState: EidolonState = !connected
    ? "offline"
    : voiceMode === "listening" || voiceMode === "speaking" || voiceMode === "thinking"
      ? voiceMode
      : voiceMode === "connecting" || busy
        ? "thinking"
        : "idle";

  // Prooimion: tercihler yüklenince, günün ilk açılışında bir kez sorulur; Ayarlar'daki "Şimdi göster" de açar.
  // Kullanıcı o sırada sohbeti açtıysa (ya da sonradan açarsa) bu oturumda kendiliğinden sorulmaz; kart sohbet
  // kapanınca beklenmedik anda çıkmaz. Soruldu sayılmadığı için sonraki açılışta yine sorulur.
  const openRef = useRef(open);
  openRef.current = open;
  const autoAsk = useRef(true);
  useEffect(() => {
    if (!open) return;
    autoAsk.current = false;
    setProo((p) => (p?.phase === "ask" ? null : p));
  }, [open]);
  useEffect(() => {
    let timer = 0;
    const auto = () => {
      // Sorulacağı an yeniden bakılır: bu arada kapatılmış ya da (başka pencerede) cevaplanmış olabilir.
      if (autoAsk.current && !openRef.current && getPref<boolean>("prooimionOn", true) && !prooimionAskedToday()) setProo({ phase: "ask" });
    };
    const explicit = () => {
      onOpenChange(false);
      setProo({ phase: "ask" });
    };
    const check = () => {
      if (!prefsLoaded()) return void (timer = window.setTimeout(check, 500));
      if (getPref<boolean>("prooimionOn", true) && !prooimionAskedToday()) timer = window.setTimeout(auto, 1500);
    };
    check();
    window.addEventListener("nularche:prooimion", explicit);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("nularche:prooimion", explicit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function prooimionListen() {
    markProoimionAsked();
    const data = await buildProoimion();
    setProo({ phase: "show", data });
    if (autoBridge && autoOn) {
      const v = new VoiceController(autoBridge, {
        lang: voiceLang,
        voice: voiceName,
        thread,
        uiLang: getLang() === "en" ? "en" : "tr",
        onTurn: () => undefined,
        onTranscript: () => undefined,
        onNotice: (key) => key !== "voice.live" && key !== "voice.fallbackOn" && onToast(t(key)),
        ask: async () => null,
      });
      level.current = v.level;
      v.onChange(() => setVoiceMode(v.mode));
      voiceRef.current = v;
      await v.speak(data.speech);
    } else {
      setVoiceMode("speaking");
      const ok = await speakWithSystem(data.speech, getLang() === "en" ? "en" : "tr", level.current);
      setVoiceMode("off");
      if (!ok) onToast(t("voice.noSystemVoice"));
    }
  }

  // Ses kapanınca ya da bileşen kalkınca mikrofon kapanır.
  useEffect(() => () => voiceRef.current?.stop(), []);
  // Sesli konuşma açık notu bilir; konuşma sırasında başka nota geçilirse oturuma bildirilir.
  const contextRef = useRef(context);
  contextRef.current = context;
  useEffect(() => {
    voiceRef.current?.setNote(context.nodeId);
  }, [context.nodeId]);
  // Ses ya da dil değişince açık oturum kapanır: Live oturumunun sesi kurulumda seçilir, sonradan değişmez. Mikrofona
  // yeniden basınca yeni sesle başlar. Ayarlar'daki ses önizlemesi de açık oturumu kapatır (tek Live oturumu olur).
  const voiceKey = `${voiceName}|${voiceLang}`;
  const lastVoiceKey = useRef(voiceKey);
  useEffect(() => {
    if (lastVoiceKey.current === voiceKey) return;
    lastVoiceKey.current = voiceKey;
    if (voiceRef.current && voiceRef.current.mode !== "off") {
      voiceRef.current.stop();
      onToast(t("voice.changed"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceKey]);
  // Videodaki ✨ düğmesi: Nularche AI videoyu izleyip açık nota zaman damgalı notlar önerir (önizleme olarak).
  const sendRef = useRef<typeof send | null>(null);
  useEffect(() => {
    const onVideo = (e: Event) => {
      const url = (e as CustomEvent<{ url?: string }>).detail?.url;
      if (!url) return;
      if (!autoOnRef.current) return onToast(t("vid.aiNeedsAuto"));
      onOpenChange(true);
      void sendRef.current?.("🎬 YouTube", t("vid.aiPrompt"), url);
    };
    window.addEventListener("nularche:video-notes", onVideo);
    // Colloquium: toparlanan toplantı notu bu konuşmada önizleme olarak açılır.
    const onShow = () => {
      onOpenChange(true);
      api.aiState().then((st) => setRequests(st.requests), () => undefined);
    };
    window.addEventListener("nularche:ai-show", onShow);
    return () => {
      window.removeEventListener("nularche:video-notes", onVideo);
      window.removeEventListener("nularche:ai-show", onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const stop = () => voiceRef.current?.stop();
    window.addEventListener("nularche:voice-stop", stop);
    return () => window.removeEventListener("nularche:voice-stop", stop);
  }, []);

  async function toggleVoice() {
    if (voiceRef.current && voiceRef.current.mode !== "off") {
      voiceRef.current.stop();
      return;
    }
    if (!autoBridge || !autoOn) return onToast(t("voice.noKey"));
    const v = new VoiceController(autoBridge, {
      lang: voiceLang,
      voice: voiceName,
      thread,
      uiLang: getLang() === "en" ? "en" : "tr",
      nodeId: contextRef.current.nodeId,
      onTurn: () => {
        setLive({ user: "", model: "" });
        api.aiState().then((st) => setRequests(st.requests), () => undefined);
      },
      onTranscript: (who, text) => setLive((l) => (who === "user" ? { ...l, user: l.user + (v.path === "fallback" ? text : text) } : { ...l, model: l.model + text })),
      onNotice: (key, detail) => {
        if (key === "voice.live") return;
        onToast(detail && key === "voice.failed" ? `${t(key)} (${detail})` : t(key));
      },
      ask: async (text) => {
        setLive({ user: text, model: "" });
        const ctx = contextRef.current;
        const req = await api.aiRequest({ provider: "gemini", label: text.slice(0, 60), instruction: text, nodeId: ctx.nodeId, nodeTitle: ctx.sealed ? undefined : ctx.nodeTitle, language: getLang(), thread, preview: true, voice: true });
        setRequests((r) => [req, ...r]);
        const res = await autoBridge!.autoRun(req.id);
        const st = await api.aiState();
        setRequests(st.requests);
        setLive({ user: "", model: "" });
        if (!res.ok && res.error) onToast(res.error);
        return st.requests.find((r) => r.id === req.id)?.reply ?? null;
      },
    });
    v.level.current = 0;
    level.current = v.level;
    v.onChange(() => {
      setVoiceMode(v.mode);
      setVoicePath(v.path);
    });
    voiceRef.current = v;
    await v.start();
  }

  // Baloncuk Eidolon'un yanında açılır: Eidolon sağdaysa solunda, soldaysa sağında; görünür alana sığdırılır.
  const place = useCallback(() => {
    const e = drag.ref.current?.getBoundingClientRect();
    const panel = panelRef.current;
    if (!e || !panel) return;
    const w = panel.offsetWidth;
    const h = panel.offsetHeight;
    const gap = 12;
    const narrow = window.innerWidth < 820;
    let left = e.left + e.width / 2 > window.innerWidth / 2 ? e.left - w - gap : e.right + gap;
    let top = e.bottom - h;
    if (narrow) {
      left = (window.innerWidth - w) / 2;
      top = e.top - h - gap;
    }
    left = Math.min(Math.max(8, left), window.innerWidth - w - 8);
    top = Math.min(Math.max(8, top), window.innerHeight - h - 8);
    setPanelStyle({ left, top, right: "auto", bottom: "auto" });
  }, [drag.ref]);
  useLayoutEffect(() => {
    if (!open && !proo) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, proo, place, drag.pos, large]);

  function startNewConversation() {
    const id = newThread();
    saveThread(id);
    setThread(id);
  }

  async function saveConversation() {
    const turns = ordered.filter((r) => r.reply);
    if (!turns.length) return;
    try {
      const date = new Date().toLocaleString(getLang() === "en" ? "en-GB" : "tr-TR", { dateStyle: "medium", timeStyle: "short" });
      const note = await api.create(t("nai.convTitle", { name, date }), SHADOW, conversationMarkdown(turns, { you: t("nai.you"), ai: name }));
      onToast(t("nai.convSaved"));
      onOpenNode(note.id);
    } catch (e) {
      onToast(errorMessage(e));
    }
  }

  async function applyProposal(r: AiRequest, p: AiProposal) {
    try {
      const res = await api.aiApply(r.id, p.id);
      setRequests((await api.aiState()).requests);
      if (p.kind === "reminder") {
        reminderEdited();
        return onToast(t("rem.created", { title: p.title }));
      }
      onToast(t("nai.applied", { title: res.proposal.newTitle ?? res.proposal.title }));
    } catch (e) {
      setRequests((await api.aiState()).requests);
      onToast(errorMessage(e));
    }
  }

  async function discardProposal(r: AiRequest, p: AiProposal) {
    await api.aiDiscard(r.id, p.id).catch((e: unknown) => onToast(errorMessage(e)));
    setRequests((await api.aiState()).requests);
  }

  async function answerMemory(r: AiRequest, id: string, action: "save" | "dismiss") {
    try {
      await api.aiMemoryAnswer(r.id, id, action);
      if (action === "save") onToast(t("nai.memorySaved"));
      setRequests((await api.aiState()).requests);
    } catch (e) {
      onToast(errorMessage(e));
    }
  }
  const selection = useSelection && context.selection?.trim() ? context.selection.trim() : undefined;

  sendRef.current = send;
  async function send(label: string, instruction: string, video?: string) {
    if (!instruction.trim() || sending) return;
    setSending(true);
    try {
      // Gemini modunda: bu konuşmanın turu; düzenlemeler önizleme olarak gelir.
      const req = await api.aiRequest({
        provider,
        label,
        instruction,
        nodeId: context.nodeId,
        nodeTitle: context.sealed ? undefined : context.nodeTitle,
        selection,
        language: getLang(),
        readOnly: replyOnly || undefined,
        ...(autoOn ? { thread, preview: !replyOnly || undefined } : {}),
        ...(video ? { video } : {}),
      });
      setRequests((r) => [req, ...r]);
      setText("");
      const prompt = requestPrompt(req);
      // Modu gönderimden hemen önce yeniden denetle (ayar az önce değişmiş olabilir).
      const current = autoBridge ? await autoBridge.autoStatus() : null;
      if (autoBridge && current?.enabled && current.hasKey) {
        // Otomatik mod: istek arka planda işlenir; ilerleme ve cevap canlı olarak bu pencerede görünür.
        const res = await autoBridge.autoRun(req.id);
        if (!res.ok && res.error) onToast(res.error);
      } else if (desktop && status && provider) {
        const res = await desktop.aiOpen(preferredLauncher(status, provider), prompt);
        onToast(
          res.opened
            ? t("nai.readyIn", { ai, paste: keys("Mod+V") })
            : (res.message ?? t("nai.openFailed")),
        );
      } else {
        await copyText(prompt).then(
          () => onToast(t("nai.copiedPaste")),
          () => onToast(t("nai.createdCopy")),
        );
      }
    } catch (e) {
      onToast(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  /** Epode: kayıtlı istem açık nota (seçim varsa yalnızca seçime) uygulanır. */
  function runEpode(e: Epode) {
    setText("");
    void send(e.name, selection ? `${e.prompt} ${t("nai.onlySelection")}` : e.prompt);
  }

  async function cancel(r: AiRequest) {
    try {
      // Masaüstünde süren Gemini çağrısı da kesilir; diğer durumlarda istek iptal olarak işaretlenir.
      const res = autoBridge ? await autoBridge.autoCancel(r.id, t("nai.cancelled")) : (await api.aiCancel(r.id, t("nai.cancelled")), { ok: true });
      if (!res.ok && "error" in res && res.error) onToast(res.error);
      setRequests((await api.aiState()).requests);
    } catch (e) {
      onToast(errorMessage(e));
    }
  }

  async function clearHistory() {
    if (!confirm(t("nai.clearConfirm"))) return;
    try {
      const res = await api.aiClear();
      setRequests((await api.aiState()).requests);
      onToast(res.kept ? t("nai.clearedKept", { count: res.kept }) : t("nai.cleared"));
    } catch (e) {
      onToast(errorMessage(e));
    }
  }

  async function undo(r: AiRequest) {
    const res = await api.aiUndo(r.id);
    onToast(
      res.restored.length
        ? t("nai.undone", { list: res.restored.join(", ") }) + (res.skipped.length ? t("nai.undoSkipped", { list: res.skipped.join(", ") }) : "")
        : t("nai.undoFailed", { list: res.skipped.join(", ") }),
    );
  }

  const eidolon = (
    <Eidolon
      level={level.current}
      innerRef={drag.ref}
      className={`nai-eidolon ${drag.dragging ? "dragging" : ""} ${open ? "open" : ""}`}
      style={drag.style}
      state={eidolonState}
      title={`${name} — ${t("nai.eidolonHint")}`}
      onPointerDown={drag.onPointerDown}
      onActivate={() => {
        if (drag.wasDragged()) return;
        onOpenChange(!open);
      }}
    />
  );

  if (!open && proo) {
    return (
      <>
        {eidolon}
        <div className="nai-panel nai-bubble proo-card" role="dialog" aria-label="Prooimion" ref={panelRef} style={panelStyle} data-testid="prooimion">
          {proo.phase === "ask" ? (
            <div className="proo-ask">
              <p>{t("proo.ask")}</p>
              <div className="row">
                <button className="primary" onClick={() => void prooimionListen()} data-testid="proo-listen">
                  <Icon name="volume" size={14} /> {t("proo.listen")}
                </button>
                <button
                  className="secondary"
                  data-testid="proo-show"
                  onClick={() => {
                    markProoimionAsked();
                    void buildProoimion().then((data) => setProo({ phase: "show", data }));
                  }}
                >
                  {t("proo.show")}
                </button>
                <button
                  className="secondary"
                  onClick={() => {
                    markProoimionAsked();
                    setProo(null);
                  }}
                >
                  {t("proo.notToday")}
                </button>
              </div>
            </div>
          ) : (
            <div className="proo-show">
              <h4>{proo.data.greeting}</h4>
              {proo.data.sections.length === 0 && <p className="muted">{t("proo.quiet")}</p>}
              {proo.data.sections.map((sec) => (
                <section key={sec.key}>
                  <h5>{t(`proo.s.${sec.key}` as "proo.s.calendar")}</h5>
                  <ul>
                    {sec.lines.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                </section>
              ))}
              <div className="row">
                <button
                  className="secondary"
                  onClick={() => {
                    voiceRef.current?.stop();
                    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
                    setVoiceMode("off");
                    setProo(null);
                  }}
                >
                  {t("proo.close")}
                </button>
              </div>
            </div>
          )}
        </div>
      </>
    );
  }

  if (!open) return eidolon;

  return (
    <>
    {eidolon}
    <div className={`nai-panel nai-bubble ${large ? "large" : ""}`} role="dialog" aria-label={name} ref={panelRef} style={panelStyle} data-testid="nai-panel">
      <header className="nai-head">
        <span className="nai-title">{name}</span>
        {provider && (
          <button className={`nai-provider ${connected ? "on" : ""}`} onClick={onOpenSettings} title={t("nai.aiSettings")}>
            <span className={`nai-dot ${connected ? "on" : ""}`} /> {ai}
            {autoOn ? ` · ${t("nai.auto")}` : ""}
          </button>
        )}
        {autoOn && (
          <button className="icon-btn" onClick={startNewConversation} title={t("nai.newConversation")} data-testid="nai-new">
            <Icon name="plus" />
          </button>
        )}
        {autoOn && ordered.some((r) => r.reply) && (
          <button className="icon-btn" onClick={() => void saveConversation()} title={t("nai.saveConversation")} data-testid="nai-save-conv">
            <Icon name="download" />
          </button>
        )}
        {requests.length > 0 && (
          <button className="icon-btn" onClick={clearHistory} title={t("nai.clearHistory")}>
            <Icon name="eraser" />
          </button>
        )}
        <button className={`icon-btn ${large ? "on" : ""}`} onClick={() => setLarge(!large)} title={t(large ? "nai.shrink" : "nai.expand")} data-testid="nai-size">
          <Icon name="maximize" size={15} />
        </button>
        <button className="icon-btn" onClick={() => onOpenChange(false)} title={t("nai.minimize")}>
          —
        </button>
      </header>

      {needsSetup ? (
        <div className="nai-body">
          <AiSetup tick={aiTick} compact onToast={onToast} />
        </div>
      ) : (
        <>
          <div className="nai-body" ref={listRef}>
            {ordered.length === 0 && (
              <div className="nai-empty">
                <p>{t("nai.empty", { ai })}</p>
              </div>
            )}
            {ordered.map((r) => (
              <div key={r.id} className="nai-turn">
                <div className="nai-user">
                  <div className="nai-text">{r.label === r.instruction || r.instruction.startsWith(r.label) ? r.instruction : r.label}</div>
                  {r.nodeTitle && (
                    <button className="nai-chip" onClick={() => r.nodeId && onOpenNode(r.nodeId)}>
                      <Icon name="file" size={13} /> {r.nodeTitle}
                    </button>
                  )}
                  {r.selection && <span className="nai-chip">{t("nai.selection")}</span>}
                  {r.readOnly && <span className="nai-chip"><Icon name="message-circle" size={13} /> {t("nai.replyOnly")}</span>}
                </div>
                <div className={`nai-status ${r.status}`}>
                  {STATUS_TEXT(r, r.provider ? PROVIDER_LABEL[r.provider] : ai, autoOn)}
                  {r.status === "done" && r.client?.startsWith("Gemini ·") && <span className="nai-model"> · {r.client.slice(9)}</span>}
                  {(r.status === "pending" || r.status === "received") && (
                    <button className="nai-copy" onClick={() => void cancel(r)} title={t("nai.cancelHint")}>
                      <Icon name="x" size={14} /> {t("nai.cancel")}
                    </button>
                  )}
                  {autoBridge && autoOn && !r.voice && (r.status === "failed" || (r.status !== "done" && Date.now() - r.createdAt > 60_000)) && (
                    <button
                      className="nai-copy"
                      onClick={async () => {
                        const res = await autoBridge!.autoRetry(r.id);
                        if (!res.ok && res.error) onToast(res.error);
                      }}
                    >
                      <Icon name="refresh" size={14} /> {t("nai.retry")}
                    </button>
                  )}
                  {r.status === "pending" && !autoOn && (
                    <button
                      className="nai-copy"
                      onClick={() =>
                        copyText(requestPrompt(r)).then(
                          () => onToast(t("nai.copied")),
                          () => onToast(t("nai.copyDenied")),
                        )
                      }
                    >
                      {t("nai.copyPrompt")}
                    </button>
                  )}
                </div>
                {r.reply && <div className="nai-reply">{r.reply}</div>}
                {(r.proposals ?? []).filter((p) => p.status !== "pending").map((p) => (
                  <ProposalCard key={p.id} p={p} onApply={() => void applyProposal(r, p)} onDiscard={() => void discardProposal(r, p)} onOpenNode={onOpenNode} />
                ))}
                {r.email && <EmailCard email={r.email} onToast={onToast} />}
                {(r.memoryProposals ?? []).filter((m) => m.status === "pending").map((m) => (
                  <div key={m.id} className="nai-memory" data-testid="nai-memory">
                    <span className="grow">
                      <Icon name="brain" size={14} /> {t("nai.rememberAsk")} <b>{m.text}</b>
                    </span>
                    <button className="primary" onClick={() => void answerMemory(r, m.id, "save")}>
                      {t("nai.remember")}
                    </button>
                    <button className="secondary" onClick={() => void answerMemory(r, m.id, "dismiss")}>
                      {t("nai.dontRemember")}
                    </button>
                  </div>
                ))}
                {r.changes.length > 0 && (
                  <div className="nai-changes">
                    {[...new Map(r.changes.map((c) => [c.nodeId, c])).values()].map((c) => (
                      <button key={c.nodeId} className="nai-chip" onClick={() => onOpenNode(c.nodeId)}>
                        <Icon name="pencil" size={13} /> {c.title}
                      </button>
                    ))}
                    {r.undoneAt ? (
                      <span className="muted small">{t("nai.undoneShort")}</span>
                    ) : (
                      <button className="nai-undo" onClick={() => undo(r)}>
                        <Icon name="arrow-back-up" size={14} /> {t("nai.undo")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {pending.length > 0 && (
            <div className="nai-pending" data-testid="nai-pending">
              <div className="nai-pending-title">
                <Icon name="bell-ringing" size={14} /> {t("nai.pendingTitle", { count: pending.length })}
              </div>
              {pending.map(({ r, p }) => (
                <ProposalCard key={p.id} p={p} onApply={() => void applyProposal(r, p)} onDiscard={() => void discardProposal(r, p)} onOpenNode={onOpenNode} />
              ))}
            </div>
          )}
          {voiceMode !== "off" && (
            <div className="nai-live" data-testid="nai-live">
              <span className={`nai-live-dot ${voiceMode}`} />
              <span className="grow">
                {t(`voice.mode.${voiceMode}` as "voice.mode.listening")}
                {voicePath === "fallback" ? ` · ${t("voice.systemPath")}` : voicePath === "live" ? " · Gemini Live" : ""}
                {live.user && <span className="nai-live-user"> “{live.user.trim()}”</span>}
                {live.model && <span className="nai-live-model"> {live.model.trim()}</span>}
              </span>
            </div>
          )}
          <div className="nai-composer">
            <div className="nai-context">
              {context.nodeTitle ? (
                <span className="nai-chip"><Icon name="file" size={13} /> {context.nodeTitle}</span>
              ) : (
                <span className="muted small">{t("nai.noNode")}</span>
              )}
              {context.selection?.trim() && (
                <label className="nai-chip">
                  <input type="checkbox" checked={useSelection} onChange={(e) => setUseSelection(e.target.checked)} /> {t("nai.selection")} (
                  {context.selection.trim().length})
                </label>
              )}
              <label className={`nai-chip nai-mode ${replyOnly ? "on" : ""}`} title={t("nai.replyOnlyHint")}>
                <input type="checkbox" checked={replyOnly} onChange={(e) => setReplyOnly(e.target.checked)} /> <Icon name="message-circle" size={14} /> {t("nai.replyOnly")}
              </label>
            </div>
            {context.nodeId && (
              <div className="nai-actions">
                {aiActions().map((a) => (
                  <button
                    key={a.label}
                    disabled={sending}
                    onClick={() => send(a.label, selection ? `${a.instruction} ${t("nai.onlySelection")}` : a.instruction)}
                  >
                    <span className="nai-act-icon"><Glyph icon={a.icon} size={14} /></span> {a.label}
                  </button>
                ))}
              </div>
            )}
            {epodes.length > 0 && (
              <div className="nai-actions nai-epodes" data-testid="nai-epodes">
                {epodes.slice(0, 12).map((e) => (
                  <button key={e.id} disabled={sending} title={e.prompt} onClick={() => runEpode(e)}>
                    <span className="nai-act-icon"><Icon name="wand" size={14} /></span> {e.name}
                  </button>
                ))}
              </div>
            )}
            <form
              className="nai-input"
              onSubmit={(e) => {
                e.preventDefault();
                void send(text.trim().slice(0, 60), text);
              }}
            >
              {epodeHits.length > 0 && (
                <div className="nai-slash" role="listbox" data-testid="nai-slash">
                  {epodeHits.map((e, i) => (
                    <button key={e.id} type="button" role="option" aria-selected={i === epodeIdx} className={i === epodeIdx ? "on" : ""} onMouseDown={(ev) => (ev.preventDefault(), runEpode(e))}>
                      <Icon name="wand" size={14} /> <b>{e.name}</b> <span className="muted small">{e.prompt}</span>
                    </button>
                  ))}
                </div>
              )}
              <textarea
                value={text}
                placeholder={t("nai.placeholder", { ai })}
                onChange={(e) => (setText(e.target.value), setEpodeIdx(0))}
                onKeyDown={(e) => {
                  if (epodeHits.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                    e.preventDefault();
                    setEpodeIdx((i) => (i + (e.key === "ArrowDown" ? 1 : epodeHits.length - 1)) % epodeHits.length);
                    return;
                  }
                  if (epodeHits.length && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                    e.preventDefault();
                    runEpode(epodeHits[Math.min(epodeIdx, epodeHits.length - 1)]);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send(text.trim().slice(0, 60), text);
                  }
                }}
              />
              {autoOn && (
                <button
                  type="button"
                  className={`nai-mic ${voiceMode !== "off" ? "on" : ""}`}
                  onClick={() => void toggleVoice()}
                  title={voiceMode !== "off" ? t("voice.stop") : t("voice.start")}
                  aria-pressed={voiceMode !== "off"}
                  data-testid="nai-mic"
                >
                  <Icon name={voiceMode !== "off" ? "player-pause" : "microphone"} size={18} />
                </button>
              )}
              {text.trim().length > 8 && !text.startsWith("/") && (
                <button
                  type="button"
                  className="nai-mic"
                  title={t("epo.saveHint")}
                  data-testid="nai-save-epode"
                  onClick={() => {
                    const name = window.prompt(t("epo.namePrompt"), text.trim().slice(0, 40));
                    if (name?.trim()) {
                      saveEpode(name, text);
                      onToast(t("epo.saved", { name: name.trim() }));
                    }
                  }}
                >
                  <Icon name="wand" size={18} />
                </button>
              )}
              <button className="primary" disabled={!text.trim() || sending}>
                <Icon name="arrow-up" size={18} />
              </button>
            </form>
          </div>
        </>
      )}
    </div>
    </>
  );
}
