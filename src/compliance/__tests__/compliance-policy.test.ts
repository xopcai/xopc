import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import {
  COMPLIANCE_CONTENT_PRODUCER_ENV,
  COMPLIANCE_CONTENT_PROPAGATOR_ENV,
  COMPLIANCE_LOCKED_ENV,
  COMPLIANCE_PROFILE_ENV,
  ComplianceConfigSchema,
  mergeComplianceConfigPatch,
  resolveComplianceConfigForWeb,
  resolveCompliancePolicy,
} from '../index.js';

describe('ComplianceConfigSchema & ConfigSchema integration', () => {
  it('defaults to auto profile when omitted from xopc.json', () => {
    const config = ConfigSchema.parse({});
    expect(config.compliance).toEqual({ profile: 'auto' });
  });

  it('rejects out-of-range TC260 acoustic cue parameters and unknown keys', () => {
    expect(
      ComplianceConfigSchema.safeParse({
        profile: 'cn-gb45438',
        overrides: { voice: { audioCueFrequencyHz: 440 } },
      }).success,
    ).toBe(false);

    expect(
      ComplianceConfigSchema.safeParse({
        profile: 'cn-gb45438',
        overrides: { voice: { audioCueUnitMs: 200 } },
      }).success,
    ).toBe(false);

    expect(
      ComplianceConfigSchema.safeParse({
        profile: 'cn-gb45438',
        overrides: { voice: { audioCueRelativeDb: 1 } },
      }).success,
    ).toBe(false);

    expect(
      ComplianceConfigSchema.safeParse({
        profile: 'minimal',
        unknownField: true,
      }).success,
    ).toBe(false);
  });
});

describe('resolveCompliancePolicy', () => {
  it('falls back to minimal preset when profile is auto on standalone config', () => {
    const config = ConfigSchema.parse({});
    const policy = resolveCompliancePolicy(config, { env: {} });

    expect(policy.configuredProfile).toBe('auto');
    expect(policy.profile).toBe('minimal');
    expect(policy.source).toBe('default');
    expect(policy.locked).toBe(false);
    expect(policy.media.preferUpstreamWatermark).toBe(true);
    expect(policy.media.embedImplicitMetadata).toBe('cloud-only');
    expect(policy.media.explicitDownloadWatermark).toBe(false);
    expect(policy.share.explicitBanner).toBe(true);
    expect(policy.chat.persistentNotice).toBe('subtle');
    expect(policy.voice.audioOnlyCue).toBe('off');
    expect(policy.identity).toEqual({
      contentProducer: 'xopc',
      contentPropagator: 'xopc-share',
    });
  });

  it('auto-resolves to cn-gb45438 when connected platform region is cn*', () => {
    const config = ConfigSchema.parse({
      platform: {
        mode: 'connected',
        url: 'https://platform.example.cn',
        discovery: {
          schemaVersion: '1',
          platformId: 'xopc-cn',
          displayName: 'XOPC CN',
          deploymentMode: 'cloud',
          region: 'cn-hangzhou',
          endpoints: {
            authorizationServer: 'https://auth.example.cn',
            controlApi: 'https://api.example.cn',
          },
          capabilities: {
            models: true,
            connectors: true,
            tunnels: false,
            shares: true,
            managedRuntime: false,
            runtimeFleet: false,
            traceUpload: false,
            a2a: false,
          },
          protocols: { xopc: { min: '1.0.0', max: '1.9.9' }, mcp: [], a2a: [] },
        },
      },
    });

    const policy = resolveCompliancePolicy(config, { env: {} });
    expect(policy.profile).toBe('cn-gb45438');
    expect(policy.source).toBe('platform_region');
    expect(policy.media.embedImplicitMetadata).toBe('all');
    expect(policy.media.explicitDownloadWatermark).toBe(true);
    expect(policy.share.propagatorMetadataOnDownload).toBe(true);
    expect(policy.share.unmodifiedExportImplicitMetadata).toBe(true);
    expect(policy.chat.persistentNotice).toBe('prominent');
    expect(policy.chat.backgroundNotificationTag).toBe(true);
    expect(policy.voice.audioOnlyCue).toBe('morse-ai');
    expect(policy.voice.audioCueFrequencyHz).toBe(800);
    expect(policy.voice.audioCueUnitMs).toBe(120);
    expect(policy.inbound.surfaceProvenanceHint).toBe(true);
  });

  it('applies user overrides on top of configured profile when unlocked', () => {
    const config = ConfigSchema.parse({
      compliance: {
        profile: 'cn-gb45438',
        identity: {
          contentProducer: 'ACME-AI-001',
          contentPropagator: 'ACME-SHARE-001',
        },
        overrides: {
          voice: { audioOnlyCue: 'speech', audioCueFrequencyHz: 900 },
          chat: { backgroundNotificationTag: false },
        },
      },
    });

    const policy = resolveCompliancePolicy(config, { env: {} });
    expect(policy.profile).toBe('cn-gb45438');
    expect(policy.source).toBe('config');
    expect(policy.voice.audioOnlyCue).toBe('speech');
    expect(policy.voice.audioCueFrequencyHz).toBe(900);
    expect(policy.chat.backgroundNotificationTag).toBe(false);
    expect(policy.media.embedImplicitMetadata).toBe('all');
    expect(policy.identity.contentProducer).toBe('ACME-AI-001');
    expect(policy.identity.contentPropagator).toBe('ACME-SHARE-001');
  });

  it('enforces locked env profile and ignores weakening user overrides', () => {
    const config = ConfigSchema.parse({
      compliance: {
        profile: 'off',
        identity: { contentProducer: 'user-override' },
        overrides: {
          media: { embedImplicitMetadata: 'off', explicitDownloadWatermark: false },
          chat: { persistentNotice: 'off' },
        },
      },
    });

    const policy = resolveCompliancePolicy(config, {
      env: {
        [COMPLIANCE_PROFILE_ENV]: 'cn-gb45438',
        [COMPLIANCE_LOCKED_ENV]: '1',
        [COMPLIANCE_CONTENT_PRODUCER_ENV]: 'ENTERPRISE-001',
        [COMPLIANCE_CONTENT_PROPAGATOR_ENV]: 'ENTERPRISE-SHARE',
      },
    });

    expect(policy.profile).toBe('cn-gb45438');
    expect(policy.source).toBe('env_locked');
    expect(policy.locked).toBe(true);
    expect(policy.media.embedImplicitMetadata).toBe('all');
    expect(policy.media.explicitDownloadWatermark).toBe(true);
    expect(policy.chat.persistentNotice).toBe('prominent');
    expect(policy.identity.contentProducer).toBe('ENTERPRISE-001');
    expect(policy.identity.contentPropagator).toBe('ENTERPRISE-SHARE');
  });
});

describe('mergeComplianceConfigPatch & resolveComplianceConfigForWeb', () => {
  it('merges partial overrides and clears fields with null', () => {
    const config = ConfigSchema.parse({});
    expect(
      mergeComplianceConfigPatch(
        config,
        {
          profile: 'cn-gb45438',
          identity: { contentProducer: 'xopc-cn-01' },
          overrides: {
            voice: { audioOnlyCue: 'off' },
            chat: { persistentNotice: 'subtle' },
          },
        },
        { env: {} },
      ),
    ).toEqual({ ok: true });

    expect(config.compliance).toEqual({
      profile: 'cn-gb45438',
      identity: { contentProducer: 'xopc-cn-01' },
      overrides: {
        voice: { audioOnlyCue: 'off' },
        chat: { persistentNotice: 'subtle' },
      },
    });

    expect(
      mergeComplianceConfigPatch(
        config,
        {
          identity: { contentProducer: null },
          overrides: { voice: { audioOnlyCue: null }, chat: null },
        },
        { env: {} },
      ),
    ).toEqual({ ok: true });

    expect(config.compliance).toEqual({ profile: 'cn-gb45438' });

    const web = resolveComplianceConfigForWeb(config, { env: {} });
    expect(web.profile).toBe('cn-gb45438');
    expect(web.effective.profile).toBe('cn-gb45438');
    expect(web.effective.voice.audioOnlyCue).toBe('morse-ai');
    expect(web.availableProfiles.map((p) => p.id)).toEqual(['auto', 'off', 'minimal', 'cn-gb45438']);
  });

  it('rejects patches with 403 when locked by environment', () => {
    const config = ConfigSchema.parse({});
    const result = mergeComplianceConfigPatch(
      config,
      { profile: 'off' },
      {
        env: {
          [COMPLIANCE_PROFILE_ENV]: 'cn-gb45438',
          [COMPLIANCE_LOCKED_ENV]: 'true',
        },
      },
    );
    expect(result).toMatchObject({ ok: false, status: 403 });
  });
});
