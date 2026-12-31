import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import {
  COMPLIANCE_CLOUD_REGION_ENV,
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
  it('defaults to off when profile is auto on local / self-hosted installs', () => {
    const config = ConfigSchema.parse({});
    const policy = resolveCompliancePolicy(config, { env: {} });

    expect(policy.configuredProfile).toBe('auto');
    expect(policy.profile).toBe('off');
    expect(policy.source).toBe('default');
    expect(policy.locked).toBe(false);
    expect(policy.media.preferUpstreamWatermark).toBe(false);
    expect(policy.media.embedImplicitMetadata).toBe('off');
    expect(policy.media.explicitPreviewBadge).toBe(false);
    expect(policy.media.explicitDownloadWatermark).toBe(false);
    expect(policy.share.explicitBanner).toBe(false);
    expect(policy.chat.persistentNotice).toBe('off');
    expect(policy.voice.screenBadge).toBe(false);
    expect(policy.voice.audioOnlyCue).toBe('off');
    expect(policy.identity).toEqual({
      contentProducer: 'xopc',
      contentPropagator: 'xopc-share',
    });
  });

  it('stays off for local installs even when platform discovery region is cn*', () => {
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

    const localPolicy = resolveCompliancePolicy(config, { env: {} });
    expect(localPolicy.profile).toBe('off');
    expect(localPolicy.source).toBe('default');
    expect(localPolicy.chat.persistentNotice).toBe('off');
    expect(localPolicy.media.embedImplicitMetadata).toBe('off');

    const cloudCnPolicy = resolveCompliancePolicy(config, { env: { XOPC_CLOUD_CELL: 'true' } });
    expect(cloudCnPolicy.profile).toBe('cn-gb45438');
    expect(cloudCnPolicy.source).toBe('platform_region');
    expect(cloudCnPolicy.media.embedImplicitMetadata).toBe('all');
    expect(cloudCnPolicy.media.explicitDownloadWatermark).toBe(true);
    expect(cloudCnPolicy.share.propagatorMetadataOnDownload).toBe(true);
    expect(cloudCnPolicy.share.unmodifiedExportImplicitMetadata).toBe(true);
    expect(cloudCnPolicy.chat.persistentNotice).toBe('prominent');
    expect(cloudCnPolicy.chat.backgroundNotificationTag).toBe(true);
    expect(cloudCnPolicy.voice.audioOnlyCue).toBe('morse-ai');
    expect(cloudCnPolicy.voice.audioCueFrequencyHz).toBe(800);
    expect(cloudCnPolicy.voice.audioCueUnitMs).toBe(120);
    expect(cloudCnPolicy.inbound.surfaceProvenanceHint).toBe(true);
  });

  it('auto-resolves hosted Cloud Cell by XOPC_CLOUD_REGION (cn* -> cn-gb45438, non-cn / unset -> minimal)', () => {
    const config = ConfigSchema.parse({});

    const cloudCn = resolveCompliancePolicy(config, {
      env: { XOPC_CLOUD_CELL: 'true', [COMPLIANCE_CLOUD_REGION_ENV]: 'cn-shanghai' },
    });
    expect(cloudCn.profile).toBe('cn-gb45438');
    expect(cloudCn.source).toBe('platform_region');

    const cloudUs = resolveCompliancePolicy(config, {
      env: { XOPC_CLOUD_CELL: 'true', [COMPLIANCE_CLOUD_REGION_ENV]: 'us-west-2' },
    });
    expect(cloudUs.profile).toBe('minimal');
    expect(cloudUs.source).toBe('platform_region');
    expect(cloudUs.chat.persistentNotice).toBe('subtle');
    expect(cloudUs.media.embedImplicitMetadata).toBe('cloud-only');

    const cloudDefault = resolveCompliancePolicy(config, {
      env: { XOPC_CLOUD_CELL: 'true' },
    });
    expect(cloudDefault.profile).toBe('minimal');
    expect(cloudDefault.source).toBe('default');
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

  it('locks Cloud Cell region-resolved policy with XOPC_COMPLIANCE_LOCKED alone (without XOPC_COMPLIANCE_PROFILE)', () => {
    const config = ConfigSchema.parse({
      compliance: {
        profile: 'off',
        overrides: { chat: { persistentNotice: 'off' } },
      },
    });
    const env = {
      XOPC_CLOUD_CELL: 'true',
      [COMPLIANCE_CLOUD_REGION_ENV]: 'cn-hangzhou',
      [COMPLIANCE_LOCKED_ENV]: 'true',
    };

    const policy = resolveCompliancePolicy(config, { env });
    expect(policy.profile).toBe('cn-gb45438');
    expect(policy.source).toBe('env_locked');
    expect(policy.locked).toBe(true);
    expect(policy.chat.persistentNotice).toBe('prominent');
    expect(policy.media.embedImplicitMetadata).toBe('all');

    const patchResult = mergeComplianceConfigPatch(config, { profile: 'off' }, { env });
    expect(patchResult).toMatchObject({ ok: false, status: 403 });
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
