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

  it('emits zero-typing clarify + inline A2UI delivery card instructions when clarify and emit_a2ui_surface are registered', () => {
    process.env.XOPC_CLOUD_CELL = 'true';

    const rich = buildCloudOnboardingConciergeContext({
      promptMode: 'full',
      toolNames: ['clarify', 'automation', 'emit_a2ui_surface', 'xopc_require_connection'],
    });
    expect(rich).toContain('<cloud_onboarding_concierge>');
    expect(rich).toContain('Turn 1 (Zero-Typing Picker)');
    expect(rich).toContain('`clarify` tool');
    expect(rich).toContain('`emit_a2ui_surface`');
    expect(rich).toContain('run_day1_brief:');
    expect(rich).toContain('capabilities/connectors:composio-gmail');
    expect(rich).toContain('Instant Test-Run Follow-Up');
  });

  it('falls back cleanly to concise text Q&A when clarify and emit_a2ui_surface are unavailable and graduates once an automation exists', () => {
    process.env.XOPC_CLOUD_CELL = 'true';

    const fallback = buildCloudOnboardingConciergeContext({
      promptMode: 'full',
      toolNames: ['automation', 'xopc_require_connection'],
    });
    expect(fallback).toContain('<cloud_onboarding_concierge>');
    expect(fallback).not.toContain('Turn 1 (Zero-Typing Picker)');
    expect(fallback).not.toContain('`emit_a2ui_surface`');
    expect(fallback).toContain('`xopc_require_connection`');

    // Minimal prompt mode skips onboarding concierge
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'minimal' })).toBeUndefined();

    // Built-in system-managed automations (e.g. proactivity.tick) must NOT suppress Day-1 onboarding
    saveAutomation({
      id: 'system-proactivity',
      name: 'Personal AI attention checks',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'interval', everyMs: 60_000, anchorMs: 1_700_000_000_000 } },
      action: { kind: 'system', capability: 'proactivity.tick' },
      conversationMode: 'continuous',
      delivery: { notificationPolicy: 'none', destinations: [] },
      management: { owner: 'proactivity', editable: ['enabled', 'trigger'], runnable: true, deletable: false },
      state: { nextRunAtMs: Date.now() + 60_000 },
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });
    expect(
      buildCloudOnboardingConciergeContext({ promptMode: 'full', toolNames: ['clarify', 'emit_a2ui_surface'] }),
    ).toContain('<cloud_onboarding_concierge>');

    // Graduates once the user creates their first real automation
    saveAutomation({
      id: 'auto-day1-1',
      name: 'Morning AI Brief',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent', instruction: 'Summarize top AI news' },
      conversationMode: 'new_session',
      delivery: { notificationPolicy: 'all', destinations: [] },
      state: {},
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'full', toolNames: ['clarify', 'emit_a2ui_surface'] })).toBeUndefined();
  });

  it('graduates automatically once the user has more than 3 conversations', () => {
    process.env.XOPC_CLOUD_CELL = 'true';
    for (let i = 0; i < 4; i += 1) {
      createConversation({ agentId: 'main', channel: 'webchat', chatId: `day1-chat-${i}` });
    }
    expect(buildCloudOnboardingConciergeContext({ promptMode: 'full', toolNames: ['clarify', 'emit_a2ui_surface'] })).toBeUndefined();
  });
});
