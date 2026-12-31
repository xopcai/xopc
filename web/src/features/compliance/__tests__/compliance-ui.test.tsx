import { describe, expect, it } from 'vitest';

import {
  DEFAULT_COMPLIANCE_POLICY,
  formatAigcMediaLabel,
  parseWebComplianceConfig,
} from '../compliance-api';

describe('web compliance config & label helpers', () => {
  it('parses compliance snapshot from GET /api/config payload', () => {
    const parsed = parseWebComplianceConfig({
      compliance: {
        profile: 'cn-gb45438',
        identity: { contentProducer: 'xopc-cn' },
        overrides: {},
        locked: true,
        source: 'env_locked',
        availableProfiles: [{ id: 'cn-gb45438', label: 'China GB 45438-2025', description: 'Full' }],
        effective: {
          ...DEFAULT_COMPLIANCE_POLICY,
          profile: 'cn-gb45438',
          locked: true,
          source: 'env_locked',
          chat: {
            ...DEFAULT_COMPLIANCE_POLICY.chat,
            persistentNotice: 'prominent',
            backgroundNotificationTag: true,
          },
        },
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.profile).toBe('cn-gb45438');
    expect(parsed?.locked).toBe(true);
    expect(parsed?.effective.chat.persistentNotice).toBe('prominent');
    expect(parsed?.effective.chat.backgroundNotificationTag).toBe(true);
  });

  it('defaults cold-start fallback policy to off to avoid flashing notices on local installs', () => {
    expect(DEFAULT_COMPLIANCE_POLICY.profile).toBe('off');
    expect(DEFAULT_COMPLIANCE_POLICY.chat.persistentNotice).toBe('off');
    expect(DEFAULT_COMPLIANCE_POLICY.media.explicitPreviewBadge).toBe(false);
    expect(DEFAULT_COMPLIANCE_POLICY.media.embedImplicitMetadata).toBe('off');
  });

  it('formats generation vs synthesis labels cleanly by locale and policy', () => {
    const distinctPolicy = {
      ...DEFAULT_COMPLIANCE_POLICY,
      profile: 'minimal' as const,
      media: {
        ...DEFAULT_COMPLIANCE_POLICY.media,
        explicitPreviewBadge: true,
        distinguishSynthesisFromGeneration: true,
      },
    };
    expect(formatAigcMediaLabel('generate', distinctPolicy, 'zh')).toBe('AI 生成');
    expect(formatAigcMediaLabel('synthesize', distinctPolicy, 'zh')).toBe('AI 合成');
    expect(formatAigcMediaLabel('synthesize', distinctPolicy, 'en')).toBe('AI-synthesized');

    const collapsedPolicy = {
      ...distinctPolicy,
      media: {
        ...distinctPolicy.media,
        distinguishSynthesisFromGeneration: false,
      },
    };
    expect(formatAigcMediaLabel('synthesize', collapsedPolicy, 'zh')).toBe('AI 生成');
  });
});
