// Web sürümünde Nularche AI: masaüstündeki otomatik modla aynı Gemini işlemleri (server/src/auto-service.ts).
// Kullanıcının Gemini API anahtarı yalnızca bu sekmenin belleğinde tutulur; sekme kapanınca, kilitlenince ya da
// çıkış yapılınca silinir ve bir sonraki girişte yeniden girilir. Model tercihleri de bellektedir.

import { createAutoService, type AutoSettings } from "../../../server/src/auto-service.ts";
import type { AutoBridge, VoiceEvent } from "../desktop.ts";
import { getLang, t } from "../i18n/index.ts";

export interface WebAi {
  bridge: AutoBridge;
  close(): void;
}

export function createWebAi(options: { originRoot(): string | null; api?: string }): WebAi {
  let key: string | null = null;
  const voiceListeners = new Set<(ev: VoiceEvent) => void>();
  let settings: AutoSettings = {};
  const service = createAutoService({
    originRoot: options.originRoot,
    settings: () => settings,
    save: async (patch) => void (settings = { ...settings, ...patch }),
    text: (k) => t(k),
    lang: getLang,
    api: options.api,
    key: {
      available: () => true,
      read: async () => key,
      write: async (k) => void (key = k),
      remove: async () => void (key = null),
    },
  });
  return {
    bridge: {
      autoStatus: () => service.status(),
      autoSetKey: (k) => service.setKey(k),
      autoClear: () => service.clear(),
      autoEnable: (on) => service.enable(on),
      autoRun: (id) => service.run(id),
      autoRetry: (id) => service.retry(id),
      autoCancel: (id, reply) => service.cancel(id, reply),
      transcribe: (path, mode, language) => service.transcribe(path, mode, language),
      // Sesli konuşma sayfada çalışır (anahtar zaten bu sekmenin belleğinde).
      voiceStart: (input) => service.voiceStart(input, (ev) => voiceListeners.forEach((l) => l(ev as VoiceEvent))),
      voiceAudio: (chunk) => service.voiceAudio(chunk),
      voiceContext: (nodeId) => service.voiceContext(nodeId),
      voiceEnd: () => service.voiceEnd(),
      voiceSay: (text) => service.voiceSay(text),
      voiceStop: () => service.voiceStop(),
      transcribeVoice: (data, mime, language) => service.transcribeVoice(data, mime, language),
      meetingSegment: (id, path, start) => service.meetingSegment(id, path, start),
      meetingEnhance: (id, template, language, thread) => service.meetingEnhance(id, template, language, thread),
      meetingAudioRef: (path) => service.meetingAudioRef(path),
      meetingRange: (id, path, ref, from, to) => service.meetingRange(id, path, ref, from, to),
      meetingReleaseRef: (name) => service.meetingReleaseRef(name),
      meetingBrief: (input) => service.meetingBrief(input),
      dictate: (data, mime, clean) => service.dictate(data, mime, clean),
      onVoiceEvent: (cb) => {
        voiceListeners.add(cb);
        return () => voiceListeners.delete(cb);
      },
    },
    close() {
      service.voiceStop();
      key = null;
      settings = {};
    },
  };
}
