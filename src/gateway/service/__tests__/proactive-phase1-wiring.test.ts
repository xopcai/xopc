import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../config/schema.js';
import { notificationPlanFromGatewayEvent } from '../../../notifications/planner.js';
import * as userProfile from '../../../user-model/profile.js';
import { resolveHomeIntelligenceLocale } from '../proactive-automation-coordinator.js';

describe('Phase 1 proactivity wiring', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves HomeIntelligence locale dynamically from user profile and responseLanguage preference', () => {
    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({ locale: 'zh-CN' });
    expect(resolveHomeIntelligenceLocale(ConfigSchema.parse({}))).toBe('zh');

    vi.spyOn(userProfile, 'getUserProfileSnapshot').mockReturnValue({});
    expect(resolveHomeIntelligenceLocale(ConfigSchema.parse({
      userContext: { preferences: { responseLanguage: 'zh-CN' } },
    }))).toBe('zh');

    expect(resolveHomeIntelligenceLocale(ConfigSchema.parse({
      userContext: { preferences: { responseLanguage: 'en' } },
    }))).toBe('en');
  });

  it('plans a mobile push notification when Ada emits a proactive outreach reply', () => {
    const plan = notificationPlanFromGatewayEvent('assistant.reply.delivered', {
      conversationId: 'conv-ada-1',
      deliveryId: 'reply:proactive:outreach-123',
      text: '15 分钟后的评审会背景已整理好，点击查看要点。',
      displayName: 'Ada',
    });

    expect(plan).toMatchObject({
      dedupeKey: 'assistant.reply:reply:proactive:outreach-123',
      notification: {
        type: 'chat.completed',
        target: { kind: 'chat', conversationId: 'conv-ada-1', assistant: true },
        title: { en: 'Ada', zh: 'Ada' },
      },
    });
  });
});
