import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TaskCancelRequestSchema,
  TaskCommandRequestSchema,
  TaskPatchRequestSchema,
  TaskResumeRequestSchema,
  TaskRetryRequestSchema,
  TaskWaitResolveRequestSchema,
} from '../../../packages/gateway-contract/src/tasks';
import { taskDetailItem } from '../entry/src/main/ets/common/workspaceProtocol';
import {
  isTerminalTaskStatus,
  matchesTaskFilterGroup,
  resolveTaskTrayState,
  taskCommand,
  taskFilterGroup,
  taskQuickListAction,
  taskRetryRunId,
} from '../entry/src/main/ets/common/taskManagement';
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
  return {
    task: {
      id: 'task 1',
      title: 'Plan',
      status: 'queued',
      version: 3,
      priority: 'high',
      dueAt: 1234,
      projectId: 'project',
      latestContractVersion: 2,
      contract: { objective: 'Ship', expectedOutputs: [], constraints: [], outputDestinations: [] },
    },
    status: 'queued',
    waits: [],
    allowedCommands: ['start', 'complete', 'cancel', 'add_wait'],
    attention: [],
    receipts: [],
    context: [],
    sessions: [],
    runs: [],
  };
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
  it('preserves 6-state status, due date, waits, and terminal classification', () => {
    const item = taskDetailItem({
      ...detail(),
      task: { ...detail().task, status: 'waiting_user' },
      status: 'waiting_user',
      waits: [{ id: 'wait', status: 'active', kind: 'paused', reason: 'Pause' }],
    });
    expect(item).toMatchObject({
      status: 'waiting_user',
      displayStatus: 'waiting_user',
      needsAttention: true,
      dueAt: 1234,
      taskDetail: { waits: [{ id: 'wait' }] },
    });
    expect(isTerminalTaskStatus('queued')).toBe(false);
    expect(isTerminalTaskStatus('running')).toBe(false);
    expect(isTerminalTaskStatus('waiting_user')).toBe(false);
    expect(isTerminalTaskStatus('completed')).toBe(true);
    expect(isTerminalTaskStatus('failed')).toBe(true);
    expect(isTerminalTaskStatus('cancelled')).toBe(true);
  });

  it('builds valid 6-state lifecycle commands and rejects disallowed actions', () => {
    const item = taskDetailItem(detail());
    expect(taskCommand(item, 'start', 'main')).toEqual({
      type: 'start',
      executor: { kind: 'agent', agentId: 'main' },
    });
    expect(() => taskCommand(item, 'start', '')).toThrow('AGENT_REQUIRED');
    expect(taskCommand(item, 'complete', '')).toEqual({ type: 'complete' });
    expect(taskCommand(item, 'cancel', '')).toEqual({ type: 'cancel' });
    expect(() => taskCommand(item, 'reopen', '')).toThrow('INVALID_ACTION');
    expect(taskCommand({ ...item, status: 'completed', actions: ['reopen'] }, 'reopen', '')).toEqual({ type: 'reopen' });
    expect(taskCommand({ ...item, status: 'cancelled', actions: ['reopen'] }, 'reopen', '')).toEqual({ type: 'reopen' });
    expect(() => taskCommand({ ...item, status: 'running', actions: ['reopen'] }, 'reopen', '')).toThrow('INVALID_ACTION');
  });

  it('sends the failed root run to the shared task retry endpoint', async () => {
    const task = detail();
    task.status = 'failed';
    task.task.status = 'failed';
    task.presentation = { status: 'failed', primaryAction: { type: 'retry_run', runId: 'root' } };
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
    task.presentation = { status: 'failed' };
    expect(() => taskRetryRunId(task)).toThrow('TASK_RETRY_UNAVAILABLE');
  });

  it('uses ergonomic resume and cancel endpoints and versioned canonical commands', async () => {
    const repository = new XopcWorkspaceRepository();
    const item = taskDetailItem(detail());
    await repository.save('tasks', { ...item, title: ' Changed ', projectId: undefined, priority: 'critical', dueAt: undefined }, 'key');
    const [path, method, raw] = mocks.request.mock.calls[0];
    expect([path, method]).toEqual(['/api/tasks/task%201', 'PATCH']);
    expect(TaskPatchRequestSchema.parse(JSON.parse(raw))).toEqual({
      expectedVersion: 3, title: 'Changed', body: '', projectId: null, priority: 'critical', dueAt: null,
    });

    await repository.action('tasks', item, 'complete', '', 'key-complete');
    expect(mocks.request.mock.calls[1][0]).toBe('/api/tasks/task%201/commands');
    expect(TaskCommandRequestSchema.parse(JSON.parse(mocks.request.mock.calls[1][2]))).toEqual({
      expectedVersion: 3, idempotencyKey: 'key-complete', source: 'mobile', command: { type: 'complete' },
    });

    await repository.action('tasks', { ...item, status: 'completed', actions: ['reopen'] }, 'reopen', '', 'key-reopen');
    expect(TaskCommandRequestSchema.parse(JSON.parse(mocks.request.mock.calls[2][2]))).toEqual({
      expectedVersion: 3, idempotencyKey: 'key-reopen', source: 'mobile', command: { type: 'reopen' },
    });

    await repository.action('tasks', item, 'cancel', '', 'key-cancel');
    expect(mocks.request.mock.calls[3][0]).toBe('/api/tasks/task%201/cancel');
    expect(mocks.request.mock.calls[3][1]).toBe('POST');
    expect(TaskCancelRequestSchema.parse(JSON.parse(mocks.request.mock.calls[3][2]))).toEqual({
      idempotencyKey: 'key-cancel',
    });

    await repository.action('tasks', { ...item, status: 'waiting_user', actions: ['resume'] }, 'resume', '', 'key-resume');
    expect(mocks.request.mock.calls[4][0]).toBe('/api/tasks/task%201/resume');
    expect(mocks.request.mock.calls[4][1]).toBe('POST');
    expect(TaskResumeRequestSchema.parse(JSON.parse(mocks.request.mock.calls[4][2]))).toEqual({
      idempotencyKey: 'key-resume',
    });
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
      return JSON.stringify({ ...detail(), status: 'completed', task: { ...detail().task, version: 4, status: 'completed' } });
    });
    await model.action('complete', '');
    expect(model.selected).toMatchObject({ status: 'completed', version: 4 });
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
    response.status = 'waiting_user';
    response.task.status = 'waiting_user';
    response.allowedCommands = ['add_wait', 'resolve_wait', 'cancel'];
    response.presentation = { status: 'waiting_user', reason: 'Approve release' };
    response.runs = [{ id: 'run-active', contractVersion: 2, version: 4, status: 'running' }];
    const item = taskDetailItem(response);
    expect(item.displayStatus).toBe('waiting_user');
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

  it('classifies tasks cleanly into the 4-group mental model and derives inline quick actions', () => {
    const makeTask = (status: string, actions: string[] = []) => ({
      id: 't-' + status,
      title: 'Task ' + status,
      body: '',
      status,
      displayStatus: status,
      version: 1,
      editable: true,
      actions,
    });

    const waiting = makeTask('waiting_user', ['resume', 'cancel']);
    const failed = makeTask('failed', ['resume']);
    const running = makeTask('running', ['cancel']);
    const queued = makeTask('queued', ['start', 'cancel']);
    const completed = makeTask('completed', ['reopen']);
    const cancelled = makeTask('cancelled', ['reopen']);
    const all = [waiting, failed, running, queued, completed, cancelled];

    expect(all.map(taskFilterGroup)).toEqual([
      'attention', 'attention', 'in_progress', 'in_progress', 'completed', 'completed',
    ]);
    expect(all.filter(item => matchesTaskFilterGroup(item, 'attention')).map(i => i.status)).toEqual(['waiting_user', 'failed']);
    expect(all.filter(item => matchesTaskFilterGroup(item, 'in_progress')).map(i => i.status)).toEqual(['running', 'queued']);
    expect(all.filter(item => matchesTaskFilterGroup(item, 'completed')).map(i => i.status)).toEqual(['completed', 'cancelled']);
    expect(all.filter(item => matchesTaskFilterGroup(item, 'all'))).toHaveLength(6);

    expect(taskQuickListAction(failed)).toEqual({ kind: 'resume', tone: 'danger' });
    expect(taskQuickListAction(makeTask('failed', []))).toEqual({ kind: 'open_chat', tone: 'danger' });
    expect(taskQuickListAction(waiting)).toEqual({ kind: 'open_chat', tone: 'attention' });
    expect(taskQuickListAction(running)).toBeUndefined();
    expect(taskQuickListAction(completed)).toBeUndefined();
  });

  it('derives dynamic bottom thumb-zone action tray states across the 6-state lifecycle', () => {
    const base = taskDetailItem(detail());

    const runningTray = resolveTaskTrayState({ ...base, status: 'running', displayStatus: 'running', actions: ['cancel'] }, undefined, true);
    expect(runningTray).toMatchObject({ tone: 'accent', actionKind: 'cancel', actionLabel: '停止' });

    const waitingInputTray = resolveTaskTrayState({
      ...base,
      status: 'waiting_user',
      displayStatus: 'waiting_user',
      actions: ['resolve_wait', 'cancel'],
      taskDetail: { ...base.taskDetail!, waits: [{ id: 'wait-9', kind: 'user_input', status: 'active', reason: '请确认发布环境' }] },
    }, undefined, true);
    expect(waitingInputTray).toMatchObject({ tone: 'attention', title: '请确认发布环境', actionKind: 'detail', actionLabel: '立即处理' });

    const waitingPausedTray = resolveTaskTrayState({
      ...base,
      status: 'waiting_user',
      displayStatus: 'waiting_user',
      actions: ['resolve_wait', 'cancel'],
      taskDetail: { ...base.taskDetail!, waits: [{ id: 'wait-pause', kind: 'paused', status: 'active', reason: '已手动暂停' }] },
    }, undefined, true);
    expect(waitingPausedTray).toMatchObject({ tone: 'attention', title: '已手动暂停', actionKind: 'resolve_wait', actionLabel: '继续执行', waitId: 'wait-pause' });

    const failedTray = resolveTaskTrayState({
      ...base,
      status: 'failed',
      displayStatus: 'failed',
      statusReason: '网络连接超时',
      actions: ['resume'],
    }, undefined, true);
    expect(failedTray).toMatchObject({ tone: 'danger', title: '网络连接超时', actionKind: 'resume', actionLabel: '断点续跑' });

    const completedTray = resolveTaskTrayState({ ...base, status: 'completed', displayStatus: 'completed', actions: ['reopen'] }, undefined, true);
    expect(completedTray).toMatchObject({ tone: 'success', title: '已完成', actionKind: 'detail', actionLabel: '查看详情' });

    const cancelledTray = resolveTaskTrayState({ ...base, status: 'cancelled', displayStatus: 'cancelled', actions: ['reopen'] }, undefined, false);
    expect(cancelledTray).toMatchObject({ tone: 'neutral', title: 'Cancelled', actionKind: 'reopen', actionLabel: 'Reopen' });
  });

  it('resolves waits via POST /api/tasks/:id/waits/:waitId/resolve and supports list-level task resume', async () => {
    const repository = new XopcWorkspaceRepository();
    const item = taskDetailItem({
      ...detail(),
      status: 'waiting_user',
      task: { ...detail().task, status: 'waiting_user' },
      allowedCommands: ['resolve_wait', 'cancel'],
    });
    mocks.request.mockResolvedValueOnce('{}');
    await repository.action('tasks', item, 'resolve_wait:wait-7', '', 'key-wait');
    const [url, method, raw] = mocks.request.mock.calls[0];
    expect([url, method]).toEqual(['/api/tasks/task%201/waits/wait-7/resolve', 'POST']);
    expect(TaskWaitResolveRequestSchema.parse(JSON.parse(raw))).toEqual({ idempotencyKey: 'key-wait' });

    const model = new XopcWorkspaceViewModel();
    const failedItem = taskDetailItem({
      ...detail(),
      status: 'failed',
      task: { ...detail().task, status: 'failed' },
      allowedCommands: ['resume'],
    });
    mocks.request.mockResolvedValueOnce('{}').mockResolvedValueOnce(JSON.stringify({ items: [] }));
    await model.taskListAction(failedItem, 'resume');
    expect(mocks.request.mock.calls[1][0]).toBe('/api/tasks/task%201/resume');
    expect(mocks.request.mock.calls[2][0]).toBe('/api/tasks?search=');
  });
});
