import { describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { notificationPlanFromGatewayEvent } from '../../notifications/planner.js';
import { isExemptFromAigcLabeling, resolveCompliancePolicy } from '../index.js';

describe('P1 background notification AIGC tagging', () => {
  const cnPolicy = resolveCompliancePolicy(
    ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }),
    { env: {} },
  );
  const minimalPolicy = resolveCompliancePolicy(
    ConfigSchema.parse({ compliance: { profile: 'minimal' } }),
    { env: {} },
  );

  it('tags background chat completion excerpts under cn-gb45438 and leaves minimal untagged', () => {
    const event = {
      status: 'success',
      runId: 'run-123',
      conversationId: 'conv-1',
      target: { kind: 'chat', conversationId: 'conv-1' },
      responsePreview: 'Here is the drafted summary for tomorrow.',
    };

    const cnPlan = notificationPlanFromGatewayEvent('agent.run.ended', event, cnPolicy);
    expect(cnPlan?.notification.body?.zh).toBe('[AI生成] Here is the drafted summary for tomorrow.');
    expect(cnPlan?.notification.body?.en).toBe('[AI-generated] Here is the drafted summary for tomorrow.');
    expect(cnPlan?.notification.payload).toMatchObject({ runId: 'run-123', aigc: true });

    const minimalPlan = notificationPlanFromGatewayEvent('agent.run.ended', event, minimalPolicy);
    expect(minimalPlan?.notification.body?.zh).toBe('Here is the drafted summary for tomorrow.');
    expect(minimalPlan?.notification.payload).not.toHaveProperty('aigc');
  });

  it('tags completed automation run summaries under cn-gb45438', () => {
    const plan = notificationPlanFromGatewayEvent(
      'automation.run.completed',
      {
        notificationPolicy: 'all',
        run: {
          id: 'arun-1',
          automationId: 'auto-1',
          automationName: 'Daily Digest',
          status: 'succeeded',
          summary: 'Collected 5 PR updates.',
        },
      },
      cnPolicy,
    );

    expect(plan?.notification.body?.zh).toBe('[AI生成] Collected 5 PR updates.');
    expect(plan?.notification.body?.en).toBe('[AI-generated] Collected 5 PR updates.');
    expect(plan?.notification.payload).toMatchObject({ aigc: true });
  });

  it('does not tag non-excerpt action alerts such as task.needs_input', () => {
    const plan = notificationPlanFromGatewayEvent(
      'task.attention_required.v2',
      {
        sourceEventId: 'evt-1',
        taskId: 'task-1',
        reason: 'user_input',
        task: { id: 'task-1', title: 'Approve deploy' },
      },
      cnPolicy,
    );

    expect(plan?.notification.type).toBe('task.needs_input');
    expect(plan?.notification.body?.zh).toBe('Approve deploy');
    expect(plan?.notification.payload).not.toHaveProperty('aigc');

    const expiredPlan = notificationPlanFromGatewayEvent(
      'session.schedule.updated',
      {
        conversationId: 'conv-1',
        schedule: {
          id: 'sched-1',
          status: 'expired',
          stoppedBy: 'expired',
          updatedAtMs: 1_000,
        },
      },
      cnPolicy,
    );
    expect(expiredPlan?.notification.payload).not.toHaveProperty('aigc');
    expect(expiredPlan?.notification.body?.zh).not.toContain('[AI生成]');
  });
});

describe('P1 mechanical operation exemption boundary (TC260 Terminal Assistant §6)', () => {
  const cnPolicy = resolveCompliancePolicy(
    ConfigSchema.parse({ compliance: { profile: 'cn-gb45438' } }),
    { env: {} },
  );

  it('exempts mechanical helpers and pure ASR dictation', () => {
    expect(isExemptFromAigcLabeling('file_search', cnPolicy)).toBe(true);
    expect(isExemptFromAigcLabeling('crop_rotate', cnPolicy)).toBe(true);
    expect(isExemptFromAigcLabeling('format_conversion', cnPolicy)).toBe(true);
    expect(isExemptFromAigcLabeling('asr_dictation', cnPolicy)).toBe(true);
  });

  it('does not exempt dictation when generative refinement is active or unknown generative ops', () => {
    expect(isExemptFromAigcLabeling('asr_dictation', cnPolicy, { generativeRefinement: true })).toBe(false);
    expect(isExemptFromAigcLabeling('report_generation', cnPolicy)).toBe(false);
  });
});
