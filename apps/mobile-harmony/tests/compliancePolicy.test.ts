import { describe, expect, it } from 'vitest';
import {
  buildMorseAiWavBuffer,
  defaultComplianceConfigState,
  formatAigcMediaLabel,
  isComplianceForbiddenError,
  parseComplianceConfigResponse,
} from '../entry/src/main/ets/model/compliance.ets';

describe('HarmonyOS compliance policy model', () => {
  it('parses Gateway /api/config compliance snapshot and formats media labels', () => {
    const raw = JSON.stringify({
      ok: true,
      payload: {
        config: {
          compliance: {
            profile: 'auto',
            locked: false,
            source: 'platform_region',
            availableProfiles: [
              { id: 'auto', label: 'Auto', description: 'Auto mode' },
              { id: 'cn-gb45438', label: 'China GB 45438', description: 'CN mode' },
            ],
            effective: {
              configuredProfile: 'auto',
              profile: 'cn-gb45438',
              source: 'platform_region',
              locked: false,
              identity: { contentProducer: 'xopc', contentPropagator: 'xopc-share' },
              media: {
                preferUpstreamWatermark: true,
                preserveUpstreamMetadata: true,
                embedImplicitMetadata: 'all',
                explicitPreviewBadge: true,
                explicitDownloadWatermark: false,
                distinguishSynthesisFromGeneration: true,
              },
              share: { explicitBanner: true, propagatorMetadataOnDownload: true, unmodifiedExportImplicitMetadata: true },
              chat: { persistentNotice: 'prominent', backgroundNotificationTag: true, preserveOnCancelled: true, distinguishVerbatimQuotes: true, minContrastRatio: 4.5 },
              office: { fullGenerationBadge: true, partialAssistIndicator: true, exemptMechanicalActions: true },
              voice: { screenBadge: true, audioOnlyCue: 'morse-ai', audioCueFrequencyHz: 800, audioCueUnitMs: 120, audioCueRelativeDb: -1.5 },
              inbound: { inspectAigcMetadata: true, surfaceProvenanceHint: true },
            },
          },
        },
      },
    });

    const parsed = parseComplianceConfigResponse(raw);
    expect(parsed).toBeDefined();
    expect(parsed?.effective.profile).toBe('cn-gb45438');
    expect(parsed?.effective.chat.persistentNotice).toBe('prominent');
    expect(parsed?.effective.voice.audioOnlyCue).toBe('morse-ai');
    expect(formatAigcMediaLabel('generate', parsed!.effective, true)).toBe('AI 生成');
    expect(formatAigcMediaLabel('synthesize', parsed!.effective, true)).toBe('AI 合成');
    expect(formatAigcMediaLabel('synthesize', parsed!.effective, false)).toBe('AI-synthesized');
  });

  it('builds valid 800Hz AI Morse WAV buffer', () => {
    const wav = buildMorseAiWavBuffer(800, 120, -1.5);
    expect(wav.byteLength).toBeGreaterThan(44);
    const bytes = new Uint8Array(wav);
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WAVE');
    expect(String.fromCharCode(...bytes.slice(36, 40))).toBe('data');
    expect(defaultComplianceConfigState().effective.profile).toBe('off');
    expect(defaultComplianceConfigState().effective.chat.persistentNotice).toBe('off');
  });

  it('classifies HTTP 403 / missing gateway.admin scope as read-only permission state', () => {
    expect(isComplianceForbiddenError(403, 'HTTP_403')).toBe(true);
    expect(isComplianceForbiddenError(0, 'Gateway HTTP 403:Forbidden: Missing required scope: gateway.admin')).toBe(true);
    expect(isComplianceForbiddenError(500, 'HTTP_500')).toBe(false);
    expect(isComplianceForbiddenError(0, 'Network timeout')).toBe(false);
  });
});
