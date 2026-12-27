import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { saveAutomation } from '../../../automations/storage/index.js';
import { buildCloudOnboardingConciergeContext } from '../cloud-onboarding-concierge.js';

describe('cloud-onboarding-concierge', () => {
  const prevCloudCell = process.env.XOPC_CLOUD_CELL;

  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (prevCloudCell === undefined) delete process.env.XOPC_CLOUD_CELL;
    else process.env.XOPC_CLOUD_CELL = prevCloudCell;
  });

  it('emits nothing outside Cloud Cell mode', () => {
    delete process.env.XOPC_CLOUD_CELL;
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'full' })).toBeUndefined();
  });

  it('emits Day-1 Concierge instructions for a fresh Cloud Cell user and graduates once an automation is created or sessions exceed 3', () => {
    process.env.XOPC_CLOUD_CELL = 'true';

    const fresh = buildCloudOnboardingConciergeContext({ promptMode: 'full' });
    expect(fresh).toContain('<cloud_onboarding_concierge>');
    expect(fresh).toContain('2-turn Onboarding Concierge');

    // Minimal prompt mode skips onboarding concierge
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'minimal' })).toBeUndefined();

    // Graduates once the user creates their first automation
    saveAutomation({
      id: 'auto-day1-1',
      name: 'Morning AI Brief',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent_turn', message: 'Summarize top AI news' },
      conversationMode: 'new_session',
      delivery: { mode: 'none' },
      state: {},
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    } as never);
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'full' })).toBeUndefined();
  });

  it('graduates automatically once the user has more than 3 conversations', () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    for (let i = 0; i < 4; i += 1) {
      createConversation({ agentId: 'main', channel: 'webchat', chatId: `day1-chat-${i}` });
    }
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'full' })).toBeUndefined();
  });
});
