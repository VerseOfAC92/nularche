// Masaüstü yapay zekâ entegrasyonu: seçilen AI aracını bulur, Nularche MCP bağlantısını kurar,
// aracın resmi uygulamasını açar ve araç Nularche'ye ilk bağlandığında uygulamayı öne getirir.
// Kullanıcı AI aracına kendi hesabıyla, aracın kendi arayüzünde giriş yapar; Nularche hiçbir
// oturum/kimlik bilgisine dokunmaz.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { app, BrowserWindow, clipboard, ipcMain, safeStorage, shell } from "electron";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAutoService, type AutoSettings } from "../../server/src/auto-service.ts";
import { AiActivity, type AiClientRecord } from "../../core/src/ai-activity.ts";
import {
  applyConnection,
  connectionStatus,
  CONNECTIONS,
  findExecutable,
  isAppRunning,
  LAUNCHERS,
  launcherStatus,
  PROVIDERS,
  type ConnectionId,
  type LauncherId,
  type McpEntry,
  type ProviderId,
} from "../../core/src/ai-clients.ts";
import { describeError } from "../../core/src/errors.ts";
import { openInTerminal } from "./terminal.ts";
import { d, desktopLang } from "./i18n.ts";

const run = promisify(execFile);
/** Uçtan uca testlerde dış uygulama/tarayıcı açılmaz ve hiçbir uygulama kapatılmaz. */
const dryRun = !!process.env.NULARCHE_E2E;
/** Hata metni Ayarlar'da seçilen dilde. */
const describe = (err: unknown): string => describeError(err, desktopLang());

export interface AiSettings extends AutoSettings {
  aiProvider?: ProviderId;
  /** Sağlayıcı başına tercih edilen açma yolu (ör. ChatGPT için masaüstü uygulaması ya da Codex). */
  aiLaunchers?: Partial<Record<ProviderId, LauncherId>>;
  onboarded?: boolean;
}

export interface AiContext {
  entry: () => McpEntry;
  window: () => BrowserWindow | null;
  originRoot: () => string | null;
  settings: () => AiSettings;
  save: (patch: AiSettings) => Promise<void>;
  warning: () => string | null;
  configDir: () => string;
}

const isProvider = (v: unknown): v is ProviderId => PROVIDERS.some((p) => p.id === v);
const isLauncher = (v: unknown): v is LauncherId => typeof v === "string" && v in LAUNCHERS;
const isConnection = (v: unknown): v is ConnectionId => typeof v === "string" && v in CONNECTIONS;
export const GEMINI_KEY_URL = "https://aistudio.google.com/app/apikey";
const ALLOWED_DOWNLOADS = new Set([...Object.values(CONNECTIONS), ...Object.values(LAUNCHERS)].map((s) => s.downloadUrl).concat(GEMINI_KEY_URL));

async function waitUntil(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return check();
}

/** Claude Desktop'ı nazikçe kapatır (yalnızca kullanıcı onay verdiğinde çağrılır). */
async function quitClaudeDesktop(): Promise<boolean> {
  if (dryRun) return true;
  try {
    if (process.platform === "darwin") await run("osascript", ["-e", 'tell application id "com.anthropic.claudefordesktop" to quit']);
    else if (process.platform === "win32") await run("taskkill", ["/IM", "claude.exe"]);
    else await run("pkill", ["-x", "claude"]);
  } catch {
    // Kapatma isteği başarısız olsa da aşağıda durumu denetliyoruz.
  }
  return waitUntil(() => !isAppRunning("Claude"), 15_000);
}

async function openLauncher(id: LauncherId, prompt: string | null): Promise<{ opened: boolean; message?: string }> {
  const spec = LAUNCHERS[id];
  if (prompt) clipboard.writeText(prompt);
  if (dryRun) return { opened: true };
  if (spec.kind === "url") {
    // Claude Desktop: istem yeni sohbette önceden yazılı açılır (destekleniyorsa); panoda da hazırdır.
    const url = prompt && id === "claude-desktop" ? `claude://claude.ai/new?q=${encodeURIComponent(prompt)}` : spec.url!;
    await shell.openExternal(url);
    return { opened: true };
  }
  if (spec.kind === "app") {
    if (process.platform === "darwin" && spec.bundleId) {
      try {
        await run("open", ["-b", spec.bundleId]);
        return { opened: true };
      } catch {
        await shell.openExternal(spec.downloadUrl);
        return { opened: false, message: d("ai.notInstalled", { name: spec.name }) };
      }
    }
    await shell.openExternal(spec.downloadUrl);
    return { opened: false, message: d("ai.cantOpen", { name: spec.name }) };
  }
  const exe = await findExecutable(spec.executable!);
  if (!exe) {
    await shell.openExternal(spec.downloadUrl);
    return { opened: false, message: d("ai.notFound", { name: spec.name }) };
  }
  await openInTerminal(exe, spec.promptArg ? prompt : null);
  return { opened: true };
}

export function registerAiIpc(ctx: AiContext): {
  dictate: (data: string, mime: string, clean: boolean) => ReturnType<ReturnType<typeof createAutoService>["dictate"]>;
  onActivity: () => void;
  resetBaseline: () => Promise<void>;
} {
  let known: Set<string> | null = null;

  const activity = () => {
    const root = ctx.originRoot();
    return root ? new AiActivity(root) : null;
  };

  /** Yeni bir AI aracı ilk kez bağlandığında Nularche'yi öne getirir ve arayüze bildirir. */
  async function onActivity(): Promise<void> {
    const a = activity();
    if (!a) return;
    const clients = await a.clients();
    if (known === null) known = new Set();
    const fresh = clients.filter((c) => !known!.has(c.name));
    for (const c of fresh) known.add(c.name);
    const win = ctx.window();
    if (fresh.length && win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (process.platform === "darwin") app.focus({ steal: true });
      for (const c of fresh) win.webContents.send("nularche:ai-connected", c satisfies AiClientRecord);
    }
  }

  ipcMain.handle("nularche:ai-status", async () => {
    const entry = ctx.entry();
    const s = ctx.settings();
    return {
      provider: s.aiProvider ?? null,
      launchers: s.aiLaunchers ?? {},
      onboarded: !!s.onboarded,
      providers: PROVIDERS,
      connections: await Promise.all((Object.keys(CONNECTIONS) as ConnectionId[]).map((id) => connectionStatus(id, entry))),
      launcherStatus: await Promise.all((Object.keys(LAUNCHERS) as LauncherId[]).map((id) => launcherStatus(id))),
      clients: (await activity()?.clients()) ?? [],
      warning: ctx.warning(),
    };
  });

  ipcMain.handle("nularche:ai-set", async (_e, patch: unknown) => {
    const p = (patch ?? {}) as Record<string, unknown>;
    const next: AiSettings = {};
    if (p.provider === null || isProvider(p.provider)) next.aiProvider = (p.provider as ProviderId) ?? undefined;
    if (isProvider(p.provider) && isLauncher(p.launcher) && LAUNCHERS[p.launcher].provider === p.provider) {
      next.aiLaunchers = { ...ctx.settings().aiLaunchers, [p.provider]: p.launcher };
    }
    if (typeof p.onboarded === "boolean") next.onboarded = p.onboarded;
    await ctx.save(next);
  });

  ipcMain.handle("nularche:ai-connect", async (_e, id: unknown, options: unknown) => {
    if (!isConnection(id)) return { ok: false, error: d("ai.unknownConnection") };
    const spec = CONNECTIONS[id];
    const restart = !!(options as { restartApp?: boolean } | undefined)?.restartApp;
    try {
      let reopened = false;
      if (spec.mustBeClosed && isAppRunning("Claude")) {
        if (!restart) return { ok: false, needsRestart: true, error: d("ai.isOpen", { name: spec.mustBeClosed ?? "" }) };
        if (!(await quitClaudeDesktop())) return { ok: false, error: d("ai.cantQuit", { name: spec.mustBeClosed ?? "" }) };
        reopened = true;
      }
      const res = await applyConnection(id, ctx.entry(), { claudeExecutable: id === "claude-code" ? await findExecutable("claude") : undefined });
      if (reopened && !dryRun) await shell.openExternal("claude://");
      return { ok: true, backup: res.backup, restarted: reopened };
    } catch (err) {
      return { ok: false, error: describe(err) };
    }
  });

  ipcMain.handle("nularche:ai-open", async (_e, id: unknown, prompt: unknown) => {
    if (!isLauncher(id)) return { opened: false, message: d("ai.unknownTool") };
    try {
      return await openLauncher(id, typeof prompt === "string" ? prompt : null);
    } catch (err) {
      return { opened: false, message: describe(err) };
    }
  });

  ipcMain.handle("nularche:ai-restart", async (_e, id: unknown) => {
    if (!isLauncher(id)) return { ok: false, error: d("ai.unknownTool") };
    try {
      if (id === "claude-desktop" && isAppRunning("Claude")) {
        if (!(await quitClaudeDesktop())) return { ok: false, error: d("ai.cantQuitClaude") };
      }
      const res = await openLauncher(id, null);
      return res.opened ? { ok: true } : { ok: false, error: res.message };
    } catch (err) {
      return { ok: false, error: describe(err) };
    }
  });

  // --- Otomatik mod (Gemini API anahtarı): işlemler web sürümüyle ortak (server/src/auto-service.ts) ---------
  const keyFile = () => path.join(ctx.configDir(), "gemini-key.bin");
  // Uçtan uca testlerde gerçek Anahtar Zinciri kullanılmaz.
  const canEncrypt = () => dryRun || safeStorage.isEncryptionAvailable();
  const auto = createAutoService({
    originRoot: ctx.originRoot,
    settings: ctx.settings,
    save: ctx.save,
    text: (k) => d(k),
    lang: desktopLang,
    api: process.env.NULARCHE_GEMINI_API || undefined,
    liveUrl: process.env.NULARCHE_GEMINI_LIVE || undefined,
    key: {
      available: canEncrypt,
      async read() {
        try {
          const buf = await readFile(keyFile());
          if (dryRun) return buf.toString("utf8");
          return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : null;
        } catch {
          return null;
        }
      },
      async write(key) {
        await mkdir(ctx.configDir(), { recursive: true });
        await writeFile(keyFile(), dryRun ? Buffer.from(key) : safeStorage.encryptString(key), { mode: 0o600 });
      },
      remove: () => rm(keyFile(), { force: true }),
    },
  });

  ipcMain.handle("nularche:auto-status", () => auto.status());
  ipcMain.handle("nularche:auto-set-key", (_e, key: unknown) => auto.setKey(key));
  ipcMain.handle("nularche:auto-clear", () => auto.clear());
  ipcMain.handle("nularche:auto-enable", (_e, enabled: unknown) => auto.enable(enabled));
  ipcMain.handle("nularche:auto-run", (_e, requestId: unknown) => auto.run(requestId));
  ipcMain.handle("nularche:auto-cancel", (_e, requestId: unknown, reply: unknown) => auto.cancel(requestId, reply));
  ipcMain.handle("nularche:auto-retry", (_e, requestId: unknown) => auto.retry(requestId));
  // Sesli konuşma: oturum ana süreçte (anahtar arayüze verilmez); ses ve olaylar pencereyle IPC üzerinden akar.
  ipcMain.handle("nularche:voice-start", (e, input: unknown) => {
    const sender = e.sender;
    return auto.voiceStart((input ?? {}) as Record<string, unknown>, (ev) => {
      if (!sender.isDestroyed()) sender.send("nularche:voice-event", ev);
    });
  });
  ipcMain.on("nularche:voice-audio", (_e, chunk: unknown) => auto.voiceAudio(chunk));
  ipcMain.handle("nularche:voice-end", () => auto.voiceEnd());
  ipcMain.handle("nularche:voice-context", (_e, nodeId: unknown) => auto.voiceContext(nodeId));
  ipcMain.handle("nularche:voice-say", (_e, text: unknown) => auto.voiceSay(text));
  ipcMain.handle("nularche:voice-stop", () => auto.voiceStop());
  ipcMain.handle("nularche:voice-transcribe", (_e, data: unknown, mime: unknown, language: unknown) => auto.transcribeVoice(data, mime, language));
  ipcMain.handle("nularche:transcribe", (_e, rel: unknown, mode: unknown, language: unknown) => auto.transcribe(rel, mode, language));
  // Colloquium (toplantı notları), Prodromos ve Grapheus: anahtar ana süreçte kalır.
  ipcMain.handle("nularche:meeting-segment", (_e, id: unknown, rel: unknown, start: unknown) => auto.meetingSegment(id, rel, start));
  ipcMain.handle("nularche:meeting-enhance", (_e, id: unknown, template: unknown, language: unknown, thread: unknown) => auto.meetingEnhance(id, template, language, thread));
  ipcMain.handle("nularche:meeting-audio-ref", (_e, rel: unknown) => auto.meetingAudioRef(rel));
  ipcMain.handle("nularche:meeting-range", (_e, id: unknown, rel: unknown, ref: unknown, from: unknown, to: unknown) => auto.meetingRange(id, rel, ref, from, to));
  ipcMain.handle("nularche:meeting-release-ref", (_e, name: unknown) => auto.meetingReleaseRef(name));
  ipcMain.handle("nularche:meeting-brief", (_e, input: unknown) => auto.meetingBrief(input));
  ipcMain.handle("nularche:dictate", (_e, data: unknown, mime: unknown, clean: unknown) => auto.dictate(data, mime, clean));

  ipcMain.handle("nularche:ai-download", (_e, url: unknown) => {
    if (typeof url === "string" && ALLOWED_DOWNLOADS.has(url) && !dryRun) return shell.openExternal(url);
  });

  return {
    /** Grapheus: dikte edilen ses → metin (anahtar ana süreçte). */
    dictate: (data: string, mime: string, clean: boolean) => auto.dictate(data, mime, clean),
    onActivity: () => void onActivity(),
    /** Origin açıldığında: o ana kadar bağlanmış araçlar "yeni" sayılmaz. */
    resetBaseline: async () => {
      known = new Set(((await activity()?.clients()) ?? []).map((c) => c.name));
    },
  };
}
