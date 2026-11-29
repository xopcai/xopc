import { createHash } from 'node:crypto';
import { voiceSupportsMode, type VoiceSelection, type VoiceSettingsCatalog } from '@xopcai/realtime-protocol/voice';
import { ConfigSchema, VoiceConfigSchema, type Config } from '../config/schema.js';
import { getModelCatalogStore } from '../providers/model-catalog-store.js';
import { requirePlatformVoiceModel } from './platform-catalog.js';

export function voiceSettingsCatalog(config: Config): VoiceSettingsCatalog {
  const source = getModelCatalogStore().getSource('xopc-cloud');
  const selections: VoiceSelection[] = [];
  const add = (mode: VoiceSelection['mode'], slice: { provider?: string; model?: string; voice?: string } | undefined) => {
    if (slice?.provider === 'xopc-cloud' && slice.model) selections.push({ mode, model: slice.model, ...(slice.voice ? { voice: slice.voice } : {}) });
  };
  const audio = config.tools?.media?.audio;
  const tts = config.messages?.tts;
  add('transcription', { ...audio?.providers?.['xopc-cloud'], provider: audio?.provider } as Parameters<typeof add>[1]);
  add('speech', { ...tts?.providers?.['xopc-cloud'], provider: tts?.provider } as Parameters<typeof add>[1]);
  add('transcription.stream', config.voice?.realtime?.stt);
  add('speech.stream', config.voice?.realtime?.tts);
  add('conversation', config.voice?.realtime?.omni);
  const revision = createHash('sha256').update(JSON.stringify([config.voice, audio, tts])).digest('hex');
  return { revision, catalogVersion: source?.etag ?? null, selections,
    models: (source?.models ?? []).flatMap(model => model.availability === 'available' && model.voice ? [{id: model.id, name: model.name, ...(model.displayNames ? { displayNames: model.displayNames } : {}), voice: model.voice}] : []) };
}

export function naturalVoiceModelOptions(config: Config): Array<{ id: string; name: string; tools?: boolean }> {
  const models: Array<{ id: string; name: string; tools?: boolean }> = voiceSettingsCatalog(config).models
    .filter(model => model.voice.modes.includes('conversation'))
    .map(model => ({ id: `xopc-cloud/${model.id}`, name: model.name, tools: model.voice.tools }));
  const current = config.voice?.realtime?.omni;
  if (current && current.provider !== 'xopc-cloud' && !models.some(model => model.id === `${current.provider}/${current.model}`)) {
    models.push({ id: `${current.provider}/${current.model}`, name: current.model });
  }
  return models;
}

export function selectPlatformVoice(config: Config, selection: VoiceSelection): Config {
  const model = requirePlatformVoiceModel(selection.model, selection.mode);
  const output = selection.mode === 'speech' || selection.mode === 'speech.stream' || selection.mode === 'conversation';
  const voices = model.voice.voices.filter(item => voiceSupportsMode(item, selection.mode));
  const voice = selection.voice ?? voices.find(item => item.id === model.voice.defaultVoice)?.id ?? voices[0]?.id;
  if (output && (!voice || !voices.some(item => item.id === voice))) throw new Error('Choose an available model voice');
  const next = structuredClone(config);
  const selected = { provider: 'xopc-cloud' as const, model: selection.model, ...(output ? {voice} : {}) };
  if (selection.mode === 'transcription') {
    next.tools.media ??= {};
    const audio = next.tools.media.audio ?? {enabled: true, provider: 'xopc-cloud', fallback: {enabled: false, order: []}, providers: {}};
    next.tools.media.audio = { ...audio, enabled: true, provider: 'xopc-cloud', providers: { ...audio.providers, 'xopc-cloud': { ...audio.providers?.['xopc-cloud'], model: selection.model } } };
  } else if (selection.mode === 'speech') {
    next.messages ??= {};
    const tts = next.messages.tts ?? {enabled: true, provider: 'xopc-cloud', trigger: 'off' as const, maxTextLength: 4000, timeoutMs: 30000, providers: {}};
    next.messages.tts = { ...tts, enabled: true, provider: 'xopc-cloud', providers: { ...tts.providers, 'xopc-cloud': { ...tts.providers?.['xopc-cloud'], model: selection.model, voice } } };
  } else {
    const voiceCfg = ConfigSchema.parse({ ...next, voice: next.voice ?? {} }).voice ?? VoiceConfigSchema.parse({});
    if (!voiceCfg) throw new Error('Invalid voice configuration');
    next.voice = voiceCfg;
    voiceCfg.realtime.enabled = true;
    if (selection.mode === 'transcription.stream') voiceCfg.realtime.stt = selected;
    if (selection.mode === 'speech.stream') voiceCfg.realtime.tts = selected;
    if (selection.mode === 'conversation') voiceCfg.realtime.omni = { ...selected, voice: voice!, instructions: voiceCfg.realtime.omni?.instructions ?? 'Keep replies conversational and concise.' };
  }
  return ConfigSchema.parse(next);
}
