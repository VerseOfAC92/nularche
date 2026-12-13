// Arayüze yalnızca dar, tipli bir köprü açılır; Node/Electron API'lerine doğrudan erişim yoktur.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(`nularche:${channel}`, ...args);

const argValue = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const langArg = argValue("nlc-lang");
const themeArg = argValue("nlc-theme");

contextBridge.exposeInMainWorld("nularche", {
  language: langArg === "tr" || langArg === "en" ? langArg : null,
  setLanguage: (lang: string) => invoke("set-language", lang),
  theme: themeArg === "dark" || themeArg === "light" || themeArg === "system" ? themeArg : null,
  setTheme: (theme: string) => invoke("set-theme", theme),
  platform: process.platform,
  setChrome: (mode: string | null) => invoke("set-chrome", mode),
  onFullScreen: (cb: (on: boolean) => void) => {
    const listener = (_e: IpcRendererEvent, on: unknown) => cb(on === true);
    ipcRenderer.on("nularche:full-screen", listener);
    return () => ipcRenderer.removeListener("nularche:full-screen", listener);
  },
  // Sağ tık: uygulamanın öğeleri menü açılmadan önce eşzamanlı gönderilir; seçilen öğenin kimliği geri gelir.
  contextItems: (items: unknown) => ipcRenderer.sendSync("nularche:ctx-items", items),
  onContextRun: (cb: (id: string) => void) => {
    const listener = (_e: IpcRendererEvent, id: unknown) => typeof id === "string" && cb(id);
    ipcRenderer.on("nularche:ctx-run", listener);
    return () => ipcRenderer.removeListener("nularche:ctx-run", listener);
  },
  rendererReady: () => invoke("renderer-ready"),
  info: () => invoke("info"),
  changeOrigin: () => invoke("change-origin"),
  revealOrigin: () => invoke("reveal-origin"),
  copy: (text: string) => invoke("copy", text),
  openExternal: (url: string) => invoke("open-external", url),
  aiStatus: () => invoke("ai-status"),
  aiSet: (patch: unknown) => invoke("ai-set", patch),
  aiConnect: (id: string, options?: { restartApp?: boolean }) => invoke("ai-connect", id, options),
  aiOpen: (launcher: string, prompt: string | null) => invoke("ai-open", launcher, prompt),
  aiRestart: (launcher: string) => invoke("ai-restart", launcher),
  autoStatus: () => invoke("auto-status"),
  autoSetKey: (key: string) => invoke("auto-set-key", key),
  autoClear: () => invoke("auto-clear"),
  autoEnable: (enabled: boolean) => invoke("auto-enable", enabled),
  autoRun: (requestId: string) => invoke("auto-run", requestId),
  autoRetry: (requestId: string) => invoke("auto-retry", requestId),
  autoCancel: (requestId: string, reply: string) => invoke("auto-cancel", requestId, reply),
  voiceStart: (input: { lang?: string; voice?: string; thread?: string; record?: boolean; nodeId?: string }) => invoke("voice-start", input),
  voiceContext: (nodeId: string) => invoke("voice-context", nodeId),
  voiceAudio: (chunk: string) => ipcRenderer.send("nularche:voice-audio", chunk),
  voiceEnd: () => invoke("voice-end"),
  voiceSay: (text: string) => invoke("voice-say", text),
  voiceStop: () => invoke("voice-stop"),
  transcribeVoice: (data: string, mime: string, language: string) => invoke("voice-transcribe", data, mime, language),
  meetingSegment: (id: string, path: string, start: number) => invoke("meeting-segment", id, path, start),
  meetingEnhance: (id: string, template: string | null, language: string, thread?: string) => invoke("meeting-enhance", id, template, language, thread),
  meetingAudioRef: (path: string) => invoke("meeting-audio-ref", path),
  meetingRange: (id: string, path: string, ref: unknown, from: number, to: number) => invoke("meeting-range", id, path, ref, from, to),
  meetingReleaseRef: (name: string) => invoke("meeting-release-ref", name),
  meetingBrief: (input: unknown) => invoke("meeting-brief", input),
  dictate: (data: string, mime: string, clean: boolean) => invoke("dictate", data, mime, clean),
  grapheusConfigure: (cfg: unknown) => invoke("grapheus-configure", cfg),
  grapheusHistory: () => invoke("grapheus-history"),
  grapheusClearHistory: () => invoke("grapheus-clear-history"),
  grapheusPermission: () => invoke("grapheus-permission"),
  openAudioCapturePrivacy: () => invoke("open-audio-capture-privacy"),
  grapheusAudio: (data: string, mime: string) => invoke("grapheus-audio", data, mime),
  grapheusCancel: () => invoke("grapheus-cancel"),
  grapheusSuspend: (on: boolean) => invoke("grapheus-suspend", on),
  openAutomation: () => invoke("open-automation"),
  onGrapheusToggle: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("nularche:grapheus-toggle", listener);
    return () => ipcRenderer.removeListener("nularche:grapheus-toggle", listener);
  },
  openAccessibility: () => invoke("open-accessibility"),
  notify: (tag: string, title: string, body: string) => invoke("notify", tag, title, body),
  onNotifyClick: (cb: (tag: string) => void) => {
    const listener = (_e: IpcRendererEvent, tag: unknown) => typeof tag === "string" && cb(tag);
    ipcRenderer.on("nularche:notify-click", listener);
    return () => ipcRenderer.removeListener("nularche:notify-click", listener);
  },
  onVoiceEvent: (cb: (ev: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, ev: unknown) => cb(ev);
    ipcRenderer.on("nularche:voice-event", listener);
    return () => ipcRenderer.removeListener("nularche:voice-event", listener);
  },
  // Mnemon: bildirime tıklanınca hatırlatıcı açılır; Apple Anımsatıcılar eşitlemesi (yalnızca macOS).
  remindersChanged: () => ipcRenderer.send("nularche:reminders-changed"),
  remindersAppleStatus: () => invoke("reminders-apple-status"),
  remindersAppleSet: (enabled: boolean) => invoke("reminders-apple-set", enabled),
  remindersAppleSync: () => invoke("reminders-apple-sync"),
  onReminderOpen: (cb: (id: string) => void) => {
    const listener = (_e: IpcRendererEvent, id: unknown) => typeof id === "string" && cb(id);
    ipcRenderer.on("nularche:reminder-open", listener);
    return () => ipcRenderer.removeListener("nularche:reminder-open", listener);
  },
  onRemindersSynced: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("nularche:reminders-synced", listener);
    return () => ipcRenderer.removeListener("nularche:reminders-synced", listener);
  },
  aiDownload: (url: string) => invoke("ai-download", url),
  onAiConnected: (cb: (client: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, c: unknown) => cb(c);
    ipcRenderer.on("nularche:ai-connected", listener);
    return () => ipcRenderer.removeListener("nularche:ai-connected", listener);
  },
  calendarStatus: () => invoke("calendar-status"),
  calendarConnectGoogle: (clientId?: string, clientSecret?: string) => invoke("calendar-connect-google", clientId, clientSecret),
  calendarConnectApple: (appleId: string, password: string) => invoke("calendar-connect-apple", appleId, password),
  calendarDisconnect: (provider: string) => invoke("calendar-disconnect", provider),
  calendarCalendars: (provider: string) => invoke("calendar-calendars", provider),
  calendarLink: (input: unknown) => invoke("calendar-link", input),
  calendarUnlink: (linkId: string) => invoke("calendar-unlink", linkId),
  calendarSync: () => invoke("calendar-sync"),
  calendarEvents: () => invoke("calendar-events"),
  calendarEventSave: (linkId: string, eventId: string | null, input: unknown) => invoke("calendar-event-save", linkId, eventId, input),
  calendarEventDelete: (linkId: string, eventId: string) => invoke("calendar-event-delete", linkId, eventId),
  calendarHelp: (which: string) => invoke("calendar-help", which),
  onCalendarSynced: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("nularche:calendar-synced", listener);
    return () => ipcRenderer.removeListener("nularche:calendar-synced", listener);
  },
  storageStatus: () => invoke("storage-status"),
  storageChosen: (resume?: boolean) => invoke("storage-chosen", resume === true),
  driveStatus: () => invoke("drive-status"),
  driveConnect: () => invoke("drive-connect"),
  driveDisconnect: () => invoke("drive-disconnect"),
  driveSync: () => invoke("drive-sync"),
  driveRestore: () => invoke("drive-restore"),
  driveConfirmDeletes: () => invoke("drive-confirm-deletes"),
  driveUnlock: (passphrase: string) => invoke("drive-unlock", passphrase),
  driveEncrypt: (passphrase: string) => invoke("drive-encrypt", passphrase),
  driveDecrypt: () => invoke("drive-decrypt"),
  onDriveSynced: (cb: (info: { syncing?: boolean; downloaded?: boolean }) => void) => {
    const listener = (_e: unknown, info: { syncing?: boolean; downloaded?: boolean }) => cb(info ?? {});
    ipcRenderer.on("nularche:drive-synced", listener);
    return () => ipcRenderer.removeListener("nularche:drive-synced", listener);
  },
  printPdf: (name: string) => invoke("print-pdf", name),
  backupStatus: () => invoke("backup-status"),
  backupChooseDir: () => invoke("backup-choose-dir"),
  backupSet: (patch: unknown) => invoke("backup-set", patch),
  backupNow: () => invoke("backup-now"),
  backupReveal: () => invoke("backup-reveal"),
  exportArchive: (nodeId: string | null, kind: "nlc" | "nla") => invoke("export-archive", nodeId, kind),
  exportAs: (kind: string, nodeId: string | null) => invoke("export", kind, nodeId),
  readClipboard: () => invoke("read-clipboard"),
  print: () => invoke("print"),
  openWindow: (nodeId: string) => invoke("open-window", nodeId),
  revealPath: (rel: string) => invoke("reveal-path", rel),
  originPath: () => invoke("origin-path"),
  setAlwaysOnTop: (on: boolean) => invoke("always-on-top", on),
  setFullScreen: (on: boolean) => invoke("full-screen", on),
  setSpellcheck: (on: boolean) => invoke("spellcheck", on),
  setMenu: (spec: unknown, state: unknown) => invoke("set-menu", spec, state),
  onCommand: (cb: (id: string) => void) => {
    const listener = (_e: IpcRendererEvent, id: unknown) => typeof id === "string" && cb(id);
    ipcRenderer.on("nularche:command", listener);
    return () => ipcRenderer.removeListener("nularche:command", listener);
  },
  importNotes: (kind: "files" | "folder") => invoke("import-notes", kind),
  transcribe: (path: string, mode: string, language: string) => invoke("transcribe", path, mode, language),
  importArchive: () => invoke("import-archive"),
  checkUpdate: () => invoke("check-update"),
  skipUpdate: (version: string) => invoke("skip-update", version),
  onSystemLock: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on("nularche:system-lock", listener);
    return () => ipcRenderer.removeListener("nularche:system-lock", listener);
  },
  onNavigate: (cb: (nodeId: string) => void) => {
    const listener = (_e: IpcRendererEvent, id: unknown) => typeof id === "string" && cb(id);
    ipcRenderer.on("nularche:navigate", listener);
    return () => ipcRenderer.removeListener("nularche:navigate", listener);
  },
});
