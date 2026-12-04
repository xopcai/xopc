import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskCommandRequestSchema, TaskPatchRequestSchema, TaskRetryRequestSchema } from '../../../packages/gateway-contract/src/tasks';
import { taskDetailItem } from '../entry/src/main/ets/common/workspaceProtocol';
import { taskCommand, taskCompletionBlock, taskCriterionState, taskPhaseAction, taskRetryRunId } from '../entry/src/main/ets/common/taskManagement';
import type { XopcMobileTaskDetailResult } from '../entry/src/main/ets/model/workspace';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return { request: vi.fn(), uuid: vi.fn(() => 'mutation-id') };
});
vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({ gatewaySession: { request: mocks.request, currentProfile: () => ({ gatewayId: 'task-test', deviceId: 'test-device' }), connectionRevision: () => 0, assertConnection: () => undefined } }));
vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({ XopcDeviceCrypto: class { uuid = mocks.uuid; } }));
import { XopcWorkspaceRepository } from '../entry/src/main/ets/repository/workspaceRepository';
import { XopcWorkspaceViewModel } from '../entry/src/main/ets/viewmodel/workspaceViewModel';

function detail(): XopcMobileTaskDetailResult {
  return { task: { id: 'task 1', title: 'Plan', phase: 'ready', version: 3, priority: 'high', dueAt: 1234,
    projectId: 'project', latestContractVersion: 2,
    contract: { objective: 'Ship', expectedOutputs: [], acceptanceCriteria: ['Works'], constraints: [],
      approvalRequired: [], assumptions: [], risks: [], acceptancePolicy: 'manual', outputDestinations: [] } },
    operationalState: 'idle', waits: [], allowedCommands: ['move', 'start', 'close'], attention: [],
    acceptanceChecks: [{ id: 'task 1:2:0', criterion: 'Works' }],
    acceptanceTarget: { id: 'result:2', canSignOff: false },
    criterionReviews: [{ checkId: 'task 1:2:0', contractVersion: 2, criterionIndex: 0, status: 'passed', reviewedAt: 1 }],
    receipts: [], context: [], sessions: [], dependencies: [], dependents: [], runs: [] };
}

beforeEach(() => { mocks.request.mockReset(); mocks.uuid.mockClear(); });

it('opens a configuration conversation with the correct scope instead of creating a schedule', async () => {
  mocks.request.mockResolvedValue(JSON.stringify({ conversationId: 'setup-chat' }));
  const repository = new XopcWorkspaceRepository();
  expect(await repository.openAutomationConfiguration()).toBe('setup-chat');
  expect(await repository.openAutomationConfiguration('project')).toBe('setup-chat');
  expect(await repository.openAutomationConfiguration('', 'zh-CN')).toBe('setup-chat');
  expect(mocks.request.mock.calls).toEqual([{}, { projectId: 'project' }, { assistantLocale: 'zh' }].map(
    body => ['/api/automations/configuration-conversations', 'POST', JSON.stringify(body)]));
});

it('does not create an automation through the native workspace form', async () => {
  await expect(new XopcWorkspaceRepository().save('automations', {
    id: '', title: ' Daily ', body: ' Summarize ', status: '', version: 0, actions: [], editable: true,
    cron: '0 9 * * *', automationTimeZone: 'Asia/Shanghai',
  }, 'key')).rejects.toThrow('AUTOMATION_NOT_MOBILE_EDITABLE');
  expect(mocks.request).not.toHaveBeenCalled();
});

describe('Harmony task management', () => {
  it('preserves lifecycle, resolution, due date, waits and execution separately', () => {
    expect(taskDetailItem({ ...detail(), task: { ...detail().task, phase: 'closed', resolution: 'cancelled' },
      operationalState: 'waiting', waits: [{ id: 'wait', status: 'active', kind: 'paused', reason: 'Pause' }] }))
      .toMatchObject({ status: 'closed', resolution: 'cancelled', dueAt: 1234,
        taskDetail: { operationalState: 'waiting', waits: [{ id: 'wait' }] } });
  });

  it('changes phase without launching an Agent and only exposes permitted moves', () => {
    const item = taskDetailItem(detail());
    expect(taskPhaseAction(item, 'active')).toBe('move:active');
    expect(taskCommand(item, 'move:active', '')).toEqual({ type: 'move', phase: 'active' });
    expect(taskPhaseAction(item, 'ready')).toBe('');
    expect(taskPhaseAction({ ...item, actions: ['close'] }, 'active')).toBe('');
    expect(() => taskCommand({ ...item, actions: ['close'] }, 'move:active', '')).toThrow('INVALID_ACTION');
    expect(taskCommand({ ...item, status: 'closed', actions: ['reopen'] }, 'reopen:review', ''))
      .toEqual({ type: 'reopen', phase: 'review' });
    expect(taskCommand(item, 'move:closed', '')).toEqual({ type: 'move', phase: 'closed' });
  });

  it('sends the failed root run to the shared task retry endpoint', async () => {
    const task = detail();
    task.presentation = { primaryAction: { type: 'retry_run', runId: 'root' } };
    task.runs = [
      { id: 'root', contractVersion: 2, queuedAt: 10, status: 'failed',
        executorKind: 'agent', executorRef: { agentId: 'original-agent' } },
      { id: 'child', parentRunId: 'root', contractVersion: 2, queuedAt: 20, status: 'succeeded' },
    ];
    mocks.request.mockResolvedValueOnce(JSON.stringify(task)).mockResolvedValueOnce(JSON.stringify({ status: 'queued' }));
    await new XopcWorkspaceRepository().retryTask(task.task.id);
    const [url, method, body] = mocks.request.mock.calls[1];
    expect(url).toBe('/api/tasks/task%201/retry');
    expect(method).toBe('POST');
    expect(TaskRetryRequestSchema.parse(JSON.parse(body))).toEqual({ idempotencyKey: 'mutation-id', expectedRunId: 'root' });
    task.presentation = {};
    expect(() => taskRetryRunId(task)).toThrow('TASK_RETRY_UNAVAILABLE');
  });

  it('keeps verification separate from manual completion and cancellation', () => {
    const item = taskDetailItem(detail());
    expect(taskCompletionBlock(item)).toBe('');
    expect(taskCommand(item, 'close', '')).toEqual({ type: 'close', resolution: 'done' });
    item.taskDetail!.criterionReviews[0].checkId = 'task 1:1:0';
    expect(taskCompletionBlock(item)).toBe('acceptance');
    expect(taskCommand(item, 'close', '')).toEqual({ type: 'close', resolution: 'done' });
    expect(taskCommand(item, 'cancel_task', '')).toEqual({ type: 'close', resolution: 'cancelled' });
    item.taskDetail!.criterionReviews[0].checkId = 'task 1:2:0';
    item.taskDetail!.runs = [{ id: 'run', contractVersion: 2, status: 'running' }];
    expect(taskCompletionBlock(item)).toBe('execution');
    item.taskDetail!.runs = [];
    item.taskDetail!.waits = [{ id: 'wait', status: 'active', kind: 'paused', reason: 'Pause' }];
    expect(taskCompletionBlock(item)).toBe('execution');
    item.taskDetail!.waits = [];
    item.taskDetail!.contract!.acceptanceCriteria = [];
    expect(taskCompletionBlock(item)).toBe('criteria');
  });

  it('requires current verified evidence for automatic acceptance and honors the latest decisive check', () => {
    const info = taskDetailItem(detail()).taskDetail!;
    info.contract!.acceptancePolicy = 'verified_auto';
    info.criterionReviews = [];
    info.acceptanceTarget!.runId = 'new';
    info.runs = [{ id: 'new', contractVersion: 2 }, { id: 'old', contractVersion: 1 }];
    const receipt = { runId: 'new', summary: '', status: 'succeeded', finalizedAt: 1, remainingWork: [],
      verification: { checks: [{ checkId: 'task 1:2:0', criterion: 'Works', status: 'passed', evidenceTitles: ['Check'] }] },
      evidence: [{ kind: 'test', title: 'Check', strength: 'verified' }] };
    info.receipts = [{ ...receipt, runId: 'old' }];
    expect(taskCriterionState(info, 'Works', 0)).toBe('pending');
    info.receipts = [receipt];
    expect(taskCriterionState(info, 'Works', 0)).toBe('passed');
    info.receipts.unshift({ ...receipt, finalizedAt: 2,
      verification: { checks: [{ checkId: 'task 1:2:0', criterion: 'Works', status: 'failed', evidenceTitles: ['Check'] }] } });
    expect(taskCriterionState(info, 'Works', 0)).toBe('failed');
  });

  it('reviews and signs the exact version selected by the server', async () => {
    const repository = new XopcWorkspaceRepository();
    const response = detail();
    response.acceptanceTarget!.canSignOff = true;
    response.presentation = { primaryAction: { type: 'signoff', resultId: 'result:2' } };
    const item = taskDetailItem(response);
    await repository.action('tasks', item, 'review:result:2|task 1:2:0|passed', '', 'key');
    expect(mocks.request).toHaveBeenCalledWith('/api/tasks/task%201/criteria/task%201%3A2%3A0/review', 'PUT',
      JSON.stringify({ expectedVersion: 3, contractVersion: 2, resultId: 'result:2', status: 'passed' }));
    await repository.action('tasks', item, 'signoff:result:2', '', 'key');
    expect(TaskCommandRequestSchema.parse(JSON.parse(mocks.request.mock.calls[1][2])).command)
      .toEqual({ type: 'signoff', resultId: 'result:2' });
    await expect(repository.action('tasks', item, 'signoff:result:1', '', 'key')).rejects.toThrow('INVALID_ACTION');
  });

  it('uses versioned canonical requests and explicitly clears optional properties', async () => {
    const repository = new XopcWorkspaceRepository();
    const item = taskDetailItem(detail());
    await repository.save('tasks', { ...item, title: ' Changed ', projectId: undefined, priority: 'critical', dueAt: undefined }, 'key');
    const [path, method, raw] = mocks.request.mock.calls[0];
    expect([path, method]).toEqual(['/api/tasks/task%201', 'PATCH']);
    expect(TaskPatchRequestSchema.parse(JSON.parse(raw))).toEqual({ expectedVersion: 3, title: 'Changed',
      body: '', projectId: null, priority: 'critical', dueAt: null });
    await repository.action('tasks', item, 'move:active', '', 'key');
    expect(TaskCommandRequestSchema.parse(JSON.parse(mocks.request.mock.calls[1][2])))
      .toEqual({ expectedVersion: 3, idempotencyKey: 'key', source: 'mobile', command: { type: 'move', phase: 'active' } });
    expect(() => taskCommand(item, 'start', '')).toThrow('AGENT_REQUIRED');
  });

  it('refreshes successful mutations without clearing selected detail and retains failed edits', async () => {
    const model = new XopcWorkspaceViewModel();
    mocks.request.mockResolvedValueOnce(JSON.stringify(detail()));
    await model.open('task 1');
    const selected = model.selected;
    model.editing = true; model.title = 'Changed'; model.priority = 'low'; model.dueAt = undefined; model.projectId = '';
    mocks.request.mockRejectedValueOnce(new Error('HTTP_409'));
    await model.save();
    expect(model.selected).toBe(selected); expect(model.editing).toBe(true);
    expect(model.title).toBe('Changed'); expect(model.error).toBe('HTTP_409');
    model.cancelEdit();
    expect(model.editing).toBe(false); expect(model.priority).toBe('high'); expect(model.dueAt).toBe(1234);
    mocks.request.mockResolvedValueOnce('{}').mockImplementationOnce(async () => {
      expect(model.selected).toBe(selected);
      return JSON.stringify({ ...detail(), task: { ...detail().task, version: 4, phase: 'active' } });
    });
    await model.action('move:active', '');
    expect(model.selected).toMatchObject({ status: 'active', version: 4 });
    expect(model.error).toBe(''); expect(model.busy).toBe(false);
  });
  it('opens the run identity returned by the Gateway, independently of the order of the run history', async () => {
    const automation = { id: 'automation', name: 'Daily', enabled: true,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *' } },
      action: { kind: 'agent', instruction: 'Summarize' } };
    mocks.request.mockResolvedValueOnce(JSON.stringify({ automations: [] }));
    const model = new XopcWorkspaceViewModel();
    model.start('automations');
    await vi.waitFor(() => expect(model.busy).toBe(false));
    mocks.request.mockResolvedValueOnce(JSON.stringify({ automation }))
      .mockResolvedValueOnce(JSON.stringify({ runs: [] }));
    await model.open('automation');
    mocks.request.mockResolvedValueOnce(JSON.stringify({ run: { id: 'new-run', status: 'queued' } }));
    expect(await model.startAutomation()).toBe('new-run');
    expect(mocks.request).toHaveBeenLastCalledWith('/api/automations/automation/run', 'POST', '{}', 'mutation-id');
    expect(model.runs).toEqual([]);
  });

  it('supports pausing, resuming, stopping active runs, and projects presentation status on list items', async () => {
    const repository = new XopcWorkspaceRepository();
    const response = detail();
    response.allowedCommands = ['add_wait', 'resolve_wait', 'move'];
    response.presentation = { status: 'needsUser', reason: 'Approve release' };
    response.runs = [{ id: 'run-active', contractVersion: 2, version: 4, status: 'running' }];
    const item = taskDetailItem(response);
    expect(item.displayStatus).toBe('needsUser');
    expect(item.statusReason).toBe('Approve release');
    expect(item.needsAttention).toBe(true);

    expect(taskCommand(item, 'pause_task', '')).toEqual({
      type: 'add_wait',
      wait: { kind: 'paused', reason: 'Paused from mobile', condition: {} },
    });

    item.taskDetail!.waits = [{ id: 'wait-pause', status: 'active', kind: 'paused', reason: 'Paused from mobile' }];
    expect(taskCommand(item, 'resume_task', '')).toEqual({
      type: 'resolve_wait',
      waitId: 'wait-pause',
    });

    await repository.action('tasks', item, 'stop_run', '', 'key');
    expect(mocks.request).toHaveBeenCalledWith(
      '/api/task-runs/run-active/cancel',
      'POST',
      JSON.stringify({ expectedVersion: 4, reason: 'Cancelled from mobile' }),
    );
  });

});
