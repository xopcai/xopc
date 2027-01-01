import { describe, expect, it } from 'vitest';
import { TaskCreateRequestSchema } from '../../../packages/gateway-contract/src/tasks';
import {
  automationItem,
  automationCronLabel,
  automationFrequencyCategory,
  automationIsRunning,
  automationMatchesSearch,
  automationNeedsAttention,
  buildAutomationTimeline,
  isAutomationConfigForbiddenError,
  isValidAutomationCron,
  newTask,
  projectItem,
  sanitizeAutomationPreview,
  scheduledAutomationPatch,
  taskItem,
} from '../entry/src/main/ets/common/workspaceProtocol';
import { historyRows } from '../entry/src/main/ets/common/chatProtocol';

describe('automation schedule labels', () => {
  it('distinguishes daily, weekly, monthly, interval, and custom schedules', () => {
    expect(automationCronLabel('0 9 * * *')).toEqual({ cadence: 'daily', time: '09:00' });
    expect(automationCronLabel('0 9 * * 1')).toEqual({ cadence: 'weekday', time: '09:00', value: 1 });
    expect(automationCronLabel('0 9 * * 1-5')).toEqual({ cadence: 'workdays', time: '09:00' });
    expect(automationCronLabel('30 18 15 * *')).toEqual({ cadence: 'monthly', time: '18:30', value: 15 });
    expect(automationCronLabel('*/30 * * * *')).toEqual({ cadence: 'minutes', value: 30 });
    expect(automationCronLabel('0 */2 * * *')).toEqual({ cadence: 'hours', value: 2 });
    for (const expression of ['0 9 * * 1,4', '0 24 * * *', '60 9 * * *', '*/7 * * * *', '0 */5 * * *']) {
      expect(automationCronLabel(expression)).toEqual({ cadence: 'custom' });
    }
  });

  it('classifies automation frequency categories for list badges', () => {
    const mk = (trigger: { kind: string; schedule?: { kind: string; expr?: string; at?: string; everyMs?: number } }) => ({
      id: 'a',
      name: 'Task',
      enabled: true,
      trigger,
      action: { kind: 'agent', instruction: 'Run' },
    });
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'cron', expr: '30 8 * * *' } }))).toBe('daily');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * 1-5' } }))).toBe('workdays');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * 1' } }))).toBe('weekly');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 15 * *' } }))).toBe('monthly');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'once', at: '2027-01-02T09:00:00Z' } }))).toBe('once');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'interval', everyMs: 86_400_000 } }))).toBe('daily');
    expect(automationFrequencyCategory(mk({ kind: 'schedule', schedule: { kind: 'interval', everyMs: 3_600_000 } }))).toBe('custom');
    expect(automationFrequencyCategory(mk({ kind: 'manual' }))).toBe('custom');
  });

  it('sanitizes automation preview text cleanly across description, XML context tags, and markdown', () => {
    expect(sanitizeAutomationPreview('  Clean summary  ', 'Raw instruction')).toBe('Clean summary');
    expect(
      sanitizeAutomationPreview(
        undefined,
        '<page_automation_context>\npageId: p1\nsecret: internal\n</page_automation_context>\n## Daily Digest\n```markdown\nCollect AI updates\n```',
      ),
    ).toBe('Daily Digest Collect AI updates');
    expect(
      sanitizeAutomationPreview(
        '<system_context>hidden</system_context>',
        '<page_automation_context>\nSummarize weekly PRs   and   blockers\n',
      ),
    ).toBe('Summarize weekly PRs and blockers');
    expect(sanitizeAutomationPreview('', '   ')).toBe('');
  });

  it('preserves automation metadata and searches both title and sanitized preview', () => {
    const item = automationItem({
      id: 'auto-1',
      name: 'Morning Digest',
      description: 'Collect calendar & overdue tasks',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '30 8 * * *' } },
      action: { kind: 'agent', instruction: '<page_automation_context>meta</page_automation_context> Review PRs', agentId: 'ada-pro' },
      delivery: { notificationPolicy: 'always' },
      state: { runningRunId: 'run-9', lastRunStatus: 'failed', lastError: 'Token expired' },
    });
    expect(item.automation?.description).toBe('Collect calendar & overdue tasks');
    expect(item.automation?.action.agentId).toBe('ada-pro');
    expect(item.automation?.delivery?.notificationPolicy).toBe('always');
    expect(item.automation?.state?.runningRunId).toBe('run-9');
    expect(item.automation?.state?.lastRunStatus).toBe('failed');
    expect(item.automation?.state?.lastError).toBe('Token expired');
    expect(automationNeedsAttention(item.automation)).toBe(true);
    expect(automationIsRunning(item.automation)).toBe(true);
    expect(automationMatchesSearch(item, 'digest')).toBe(true);
    expect(automationMatchesSearch(item, 'overdue tasks')).toBe(true);
    expect(automationMatchesSearch(item, 'nonexistent')).toBe(false);
  });

  it('merges newest-first runs and chat rows into a stable chronological timeline', () => {
    const timeline = buildAutomationTimeline(
      [
        { id: 'run-3', status: 'succeeded', startedAtMs: 3000 },
        { id: 'run-2', status: 'failed', startedAtMs: 1000 },
        { id: 'run-1', status: 'succeeded', startedAtMs: 1000 },
      ],
      [
        { id: 'msg-1', role: 'user', text: 'Why did it fail?', timestampMs: 1500 },
        { id: 'msg-2', role: 'assistant', text: 'Fixing config...' },
        { id: 'msg-live', role: 'assistant', text: 'Checking latest run', live: true, timestampMs: 4000 },
      ],
      5000,
    );
    expect(timeline.map(entry => entry.key)).toEqual([
      'run:run-1',
      'run:run-2',
      'chat:msg-1',
      'chat:msg-2',
      'run:run-3',
      'chat:msg-live',
    ]);
  });

  it('validates 5-field cron expressions and classifies 403 vs network errors accurately', () => {
    expect(isValidAutomationCron('0 9 * * *')).toBe(true);
    expect(isValidAutomationCron('*/15 8-18 * * 1-5')).toBe(true);
    expect(isValidAutomationCron('')).toBe(false);
    expect(isValidAutomationCron('0 9 * *')).toBe(false);
    expect(isValidAutomationCron('0 9 * * * *')).toBe(false);
    expect(isValidAutomationCron('every day')).toBe(false);

    expect(isAutomationConfigForbiddenError(403, 'HTTP_403')).toBe(true);
    expect(isAutomationConfigForbiddenError(0, 'Forbidden')).toBe(true);
    expect(isAutomationConfigForbiddenError(500, 'HTTP_500')).toBe(false);
    expect(isAutomationConfigForbiddenError(0, 'NETWORK_TIMEOUT')).toBe(false);
    expect(isAutomationConfigForbiddenError(0, 'Error id 40321')).toBe(false);
  });
});

describe('Harmony workspace contracts', () => {
  it('creates captured tasks with the authoritative contract and no implicit execution', () => {
    const body = newTask(' Plan ', 'Confirm scope', 'idempotency', 'project');
    expect(TaskCreateRequestSchema.parse(body)).toMatchObject({ title: 'Plan', activation: { mode: 'capture' } });
    expect(body.contract).toEqual({
      objective: 'Confirm scope',
      expectedOutputs: [],
      constraints: [],
      outputDestinations: [],
    });
  });
  it('keeps task version and allowed commands for optimistic updates', () => {
    expect(taskItem({ task: { id: 'task', title: 'Title', status: 'queued', version: 8, priority: 'high',
      projectId: 'mobile', updatedAt: 1_780_000_000_000 }, status: 'queued', allowedCommands: ['start'] }))
      .toMatchObject({ version: 8, actions: ['start'], status: 'queued', priority: 'high',
        projectId: 'mobile', updatedAt: 1_780_000_000_000 });
    expect(() => taskItem({ task: null! })).toThrow('INVALID_TASK');
  });
  it('keeps project brief and outcome for mobile overview and detail cards', () => {
    expect(projectItem({ id: 'project', name: 'Mobile', status: 'active', description: 'Ship the app',
      brief: 'Harmony client', outcome: 'Stable release' }))
      .toMatchObject({ title: 'Mobile', status: 'active', body: 'Ship the app', brief: 'Harmony client',
        outcome: 'Stable release' });
  });
  it('only offers editing for scheduled agent automations', () => {
    const base = { id: 'automation', name: 'Daily', enabled: true, trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *' } }, action: { kind: 'agent', instruction: 'Summarize' } };
    expect(automationItem(base).editable).toBe(true);
    expect(automationItem({ ...base, action: { kind: 'system' } }).editable).toBe(false);
    expect(automationItem({ ...base, trigger: { kind: 'webhook' } }).editable).toBe(false);
  });
  it('preserves advanced action fields and cron time zone without mutating the loaded record', () => {
    const original = { id: 'a', name: 'Daily', enabled: false, updatedAtMs: 7, projectId: 'project',
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent', instruction: 'old', agentId: 'reviewer', model: 'provider/model', workingDirectory: '/workspace', timeoutSeconds: 120 } };
    const edited = scheduledAutomationPatch(' New ', 'new', '0 10 * * *', original);
    expect(edited).toEqual({ name: 'New', expectedRevision: 7,
      trigger: { ...original.trigger, schedule: { ...original.trigger.schedule, expr: '0 10 * * *' } },
      action: { ...original.action, instruction: 'new' } });
    expect(original.action.instruction).toBe('old'); expect(original.trigger.schedule.expr).toBe('0 9 * * *');
  });
  it('renders message blocks without coercing objects or losing their role', () => {
    expect(historyRows({ session: { key: 'id', messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Hello' }, { type: 'toolCall', name: 'search' }] }] }, pagination: { hasMore: false } }))
      .toMatchObject([{ id: 'latest:0', role: 'assistant', text: 'Hello', thinking: '', tools: 'search', media: [],
        toolCalls: [{ id: 'latest:0:anonymous:0', name: 'search', status: 'pending' }] }]);
    expect(() => historyRows({ session: { key: 'id', messages: null! }, pagination: { hasMore: false } })).toThrow('INVALID_HISTORY');
  });
});
