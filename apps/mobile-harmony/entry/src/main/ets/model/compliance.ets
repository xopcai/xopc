export type XopcAigcCreationKind = 'generate' | 'synthesize';

export interface XopcComplianceIdentityPolicy {
  contentProducer: string;
  contentPropagator: string;
  reservedCode1?: string;
  reservedCode2?: string;
}

export interface XopcComplianceMediaPolicy {
  preferUpstreamWatermark: boolean;
  preserveUpstreamMetadata: boolean;
  embedImplicitMetadata: string;
  explicitPreviewBadge: boolean;
  explicitDownloadWatermark: boolean;
  distinguishSynthesisFromGeneration: boolean;
}

export interface XopcComplianceSharePolicy {
  explicitBanner: boolean;
  propagatorMetadataOnDownload: boolean;
  unmodifiedExportImplicitMetadata: boolean;
}

export interface XopcComplianceChatPolicy {
  persistentNotice: string;
  backgroundNotificationTag: boolean;
  preserveOnCancelled: boolean;
  distinguishVerbatimQuotes: boolean;
  minContrastRatio: number;
}

export interface XopcComplianceOfficePolicy {
  fullGenerationBadge: boolean;
  partialAssistIndicator: boolean;
  exemptMechanicalActions: boolean;
}

export interface XopcComplianceVoicePolicy {
  screenBadge: boolean;
  audioOnlyCue: string;
  audioCueFrequencyHz: number;
  audioCueUnitMs: number;
  audioCueRelativeDb: number;
}

export interface XopcComplianceInboundPolicy {
  inspectAigcMetadata: boolean;
  surfaceProvenanceHint: boolean;
}

export interface XopcCompliancePolicySnapshot {
  configuredProfile: string;
  profile: string;
  source: string;
  locked: boolean;
  identity: XopcComplianceIdentityPolicy;
  media: XopcComplianceMediaPolicy;
  share: XopcComplianceSharePolicy;
  chat: XopcComplianceChatPolicy;
  office: XopcComplianceOfficePolicy;
  voice: XopcComplianceVoicePolicy;
  inbound: XopcComplianceInboundPolicy;
}

export interface XopcComplianceProfileOption {
  id: string;
  label: string;
  description: string;
}

export interface XopcComplianceConfigState {
  profile: string;
  effective: XopcCompliancePolicySnapshot;
  locked: boolean;
  source: string;
  availableProfiles: XopcComplianceProfileOption[];
}

export function defaultComplianceProfiles(): XopcComplianceProfileOption[] {
  return [
    {
      id: 'auto',
      label: 'Auto',
      description: 'Off by default for local installs; xopc Cloud deployments auto-select by region (GB 45438 in China, Minimal elsewhere).',
    },
    {
      id: 'cn-gb45438',
      label: 'China GB 45438',
      description: 'Full explicit labels, implicit GB 45438 metadata, and lockscreen audio cues.',
    },
    {
      id: 'minimal',
      label: 'Minimal',
      description: 'Subtle chat disclosure and preview badges without noisy notifications.',
    },
    {
      id: 'off',
      label: 'Off',
      description: 'Disable compliance disclosures and implicit metadata embedding.',
    },
  ];
}

export function defaultCompliancePolicy(): XopcCompliancePolicySnapshot {
  return {
    configuredProfile: 'auto',
    profile: 'off',
    source: 'default',
    locked: false,
    identity: {
      contentProducer: 'xopc',
      contentPropagator: 'xopc-share',
    },
    media: {
      preferUpstreamWatermark: false,
      preserveUpstreamMetadata: false,
      embedImplicitMetadata: 'off',
      explicitPreviewBadge: false,
      explicitDownloadWatermark: false,
      distinguishSynthesisFromGeneration: false,
    },
    share: {
      explicitBanner: false,
      propagatorMetadataOnDownload: false,
      unmodifiedExportImplicitMetadata: false,
    },
    chat: {
      persistentNotice: 'off',
      backgroundNotificationTag: false,
      preserveOnCancelled: false,
      distinguishVerbatimQuotes: false,
      minContrastRatio: 4.5,
    },
    office: {
      fullGenerationBadge: false,
      partialAssistIndicator: false,
      exemptMechanicalActions: true,
    },
    voice: {
      screenBadge: false,
      audioOnlyCue: 'off',
      audioCueFrequencyHz: 800,
      audioCueUnitMs: 120,
      audioCueRelativeDb: -1.5,
    },
    inbound: {
      inspectAigcMetadata: false,
      surfaceProvenanceHint: false,
    },
  };
}

export function defaultComplianceConfigState(): XopcComplianceConfigState {
  return {
    profile: 'auto',
    effective: defaultCompliancePolicy(),
    locked: false,
    source: 'default',
    availableProfiles: defaultComplianceProfiles(),
  };
}

export function isComplianceForbiddenError(status: number, message: string): boolean {
  if (status === 403) return true;
  const lower = message.toLowerCase();
  return lower.includes('http_403') || lower.includes('http 403') || lower.includes('gateway.admin') || lower.includes('forbidden');
}

export function formatAigcMediaLabel(
  kind: XopcAigcCreationKind,
  policy: XopcCompliancePolicySnapshot,
  zh: boolean,
): string {
  const isSynthesis = kind === 'synthesize' && policy.media.distinguishSynthesisFromGeneration;
  if (zh) {
    return isSynthesis ? 'AI 合成' : 'AI 生成';
  }
  return isSynthesis ? 'AI-synthesized' : 'AI-generated';
}

function asRec(raw: Object | undefined | null): Record<string, Object | undefined> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  return raw as Record<string, Object | undefined>;
}

function strVal(rec: Record<string, Object | undefined> | undefined, key: string, fallback: string): string {
  const value = rec ? rec[key] : undefined;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function boolVal(rec: Record<string, Object | undefined> | undefined, key: string, fallback: boolean): boolean {
  const value = rec ? rec[key] : undefined;
  return typeof value === 'boolean' ? value : fallback;
}

function numVal(rec: Record<string, Object | undefined> | undefined, key: string, fallback: number): number {
  const value = rec ? rec[key] : undefined;
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseComplianceConfigResponse(rawJson: string): XopcComplianceConfigState | undefined {
  let parsed: Object | undefined = undefined;
  try {
    parsed = JSON.parse(rawJson) as Object;
  } catch (_) {
    return undefined;
  }
  const root = asRec(parsed);
  const payload = asRec(root ? root['payload'] : undefined);
  const config = asRec(payload ? payload['config'] : undefined) ?? root;
  const comp = asRec(config ? config['compliance'] : undefined);
  if (!comp) return undefined;
  const eff = asRec(comp['effective']);
  if (!eff) return undefined;
  const activeProfile = strVal(eff, 'profile', '');
  if (!activeProfile) return undefined;

  const idRec = asRec(eff['identity']);
  const mediaRec = asRec(eff['media']);
  const shareRec = asRec(eff['share']);
  const chatRec = asRec(eff['chat']);
  const officeRec = asRec(eff['office']);
  const voiceRec = asRec(eff['voice']);
  const inboundRec = asRec(eff['inbound']);

  const effective: XopcCompliancePolicySnapshot = {
    configuredProfile: strVal(eff, 'configuredProfile', strVal(comp, 'profile', 'auto')),
    profile: activeProfile,
    source: strVal(eff, 'source', strVal(comp, 'source', 'default')),
    locked: boolVal(eff, 'locked', boolVal(comp, 'locked', false)),
    identity: {
      contentProducer: strVal(idRec, 'contentProducer', 'xopc'),
      contentPropagator: strVal(idRec, 'contentPropagator', 'xopc-share'),
    },
    media: {
      preferUpstreamWatermark: boolVal(mediaRec, 'preferUpstreamWatermark', false),
      preserveUpstreamMetadata: boolVal(mediaRec, 'preserveUpstreamMetadata', false),
      embedImplicitMetadata: strVal(mediaRec, 'embedImplicitMetadata', 'off'),
      explicitPreviewBadge: boolVal(mediaRec, 'explicitPreviewBadge', false),
      explicitDownloadWatermark: boolVal(mediaRec, 'explicitDownloadWatermark', false),
      distinguishSynthesisFromGeneration: boolVal(mediaRec, 'distinguishSynthesisFromGeneration', false),
    },
    share: {
      explicitBanner: boolVal(shareRec, 'explicitBanner', false),
      propagatorMetadataOnDownload: boolVal(shareRec, 'propagatorMetadataOnDownload', false),
      unmodifiedExportImplicitMetadata: boolVal(shareRec, 'unmodifiedExportImplicitMetadata', false),
    },
    chat: {
      persistentNotice: strVal(chatRec, 'persistentNotice', 'off'),
      backgroundNotificationTag: boolVal(chatRec, 'backgroundNotificationTag', false),
      preserveOnCancelled: boolVal(chatRec, 'preserveOnCancelled', false),
      distinguishVerbatimQuotes: boolVal(chatRec, 'distinguishVerbatimQuotes', false),
      minContrastRatio: numVal(chatRec, 'minContrastRatio', 4.5),
    },
    office: {
      fullGenerationBadge: boolVal(officeRec, 'fullGenerationBadge', false),
      partialAssistIndicator: boolVal(officeRec, 'partialAssistIndicator', false),
      exemptMechanicalActions: boolVal(officeRec, 'exemptMechanicalActions', true),
    },
    voice: {
      screenBadge: boolVal(voiceRec, 'screenBadge', false),
      audioOnlyCue: strVal(voiceRec, 'audioOnlyCue', 'off'),
      audioCueFrequencyHz: numVal(voiceRec, 'audioCueFrequencyHz', 800),
      audioCueUnitMs: numVal(voiceRec, 'audioCueUnitMs', 120),
      audioCueRelativeDb: numVal(voiceRec, 'audioCueRelativeDb', -1.5),
    },
    inbound: {
      inspectAigcMetadata: boolVal(inboundRec, 'inspectAigcMetadata', false),
      surfaceProvenanceHint: boolVal(inboundRec, 'surfaceProvenanceHint', false),
    },
  };

  const available: XopcComplianceProfileOption[] = [];
  const rawProfiles = comp['availableProfiles'];
  if (Array.isArray(rawProfiles)) {
    const items = rawProfiles as Array<Object | undefined>;
    for (let i = 0; i < items.length; i++) {
      const entry = asRec(items[i]);
      if (!entry) continue;
      const id = strVal(entry, 'id', '');
      if (!id) continue;
      available.push({
        id,
        label: strVal(entry, 'label', id),
        description: strVal(entry, 'description', ''),
      });
    }
  }

  return {
    profile: strVal(comp, 'profile', 'auto'),
    effective,
    locked: boolVal(comp, 'locked', effective.locked),
    source: strVal(comp, 'source', effective.source),
    availableProfiles: available.length > 0 ? available : defaultComplianceProfiles(),
  };
}

/** Synthesizes TC260 Intelligent Dialogue §8.2b 800Hz "AI" Morse cue (· —  · ·) as a 16-bit mono WAV ArrayBuffer. */
export function buildMorseAiWavBuffer(
  frequencyHz: number = 800,
  unitMs: number = 120,
  relativeDb: number = -1.5,
): ArrayBuffer {
  const sampleRate = 16000;
  const freq = Math.min(1000, Math.max(600, frequencyHz));
  const unitSec = Math.min(150, Math.max(100, unitMs)) / 1000;
  const db = Math.min(0, Math.max(-3, relativeDb));
  const amplitude = 0.28 * Math.pow(10, db / 20);
  const rampSamples = Math.max(1, Math.floor(sampleRate * 0.01));

  const toneFlags: boolean[] = [true, false, true, false, true, false, true, false];
  const unitCounts: number[] = [1, 1, 3, 3, 1, 1, 1, 1];
  let totalSamples = 0;
  for (let i = 0; i < unitCounts.length; i++) {
    totalSamples += Math.max(1, Math.floor(sampleRate * unitSec * unitCounts[i]));
  }

  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let sampleOffset = 44;
  for (let s = 0; s < toneFlags.length; s++) {
    const tone = toneFlags[s];
    const count = Math.max(1, Math.floor(sampleRate * unitSec * unitCounts[s]));
    for (let i = 0; i < count; i++) {
      let val = 0;
      if (tone) {
        const phase = (2 * Math.PI * freq * i) / sampleRate;
        const fadeIn = i < rampSamples ? 0.5 * (1 - Math.cos((Math.PI * i) / rampSamples)) : 1;
        const fromEnd = count - 1 - i;
        const fadeOut = fromEnd < rampSamples ? 0.5 * (1 - Math.cos((Math.PI * fromEnd) / rampSamples)) : 1;
        const raw = Math.sin(phase) * amplitude * Math.min(fadeIn, fadeOut);
        val = Math.max(-32767, Math.min(32767, Math.round(raw * 32767)));
      }
      view.setInt16(sampleOffset, val, true);
      sampleOffset += 2;
    }
  }
  return buffer;
}
