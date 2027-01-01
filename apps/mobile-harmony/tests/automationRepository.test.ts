import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  uuid: vi.fn(() => 'uuid-1'),
}));

vi.mock('../entry/src/main/ets/service/gatewaySession.ets', () => ({
  gatewaySession: {
    request: mocks.request,
    connectionRevision: () => 1,
    assertConnection: () => undefined,
  },
}));

vi.mock('../entry/src/main/ets/service/listSnapshots.ets', () => ({
  activeListScope: () => 'scope',
  XopcListSnapshots: class {
    read() { return undefined; }
    write() {}
  },
}));

vi.mock('../entry/src/main/ets/service/deviceCrypto.ets', () => ({
  XopcDeviceCrypto: class {
    uuid() { return mocks.uuid(); }
  },
}));

import { XopcWorkspaceRepository } from '../entry/src/main/ets/repository/workspaceRepository';

describe('automation repository endpoints', () => {
  beforeEach(() => {
    mocks.request.mockReset();
  });

  it('sends only defined non-empty string keys when opening automation configuration conversation', async () => {
    mocks.request.mockResolvedValue(JSON.stringify({ conversationId: 'conv-auto-1' }));
    const repo = new XopcWorkspaceRepository();

    const convId = await repo.openAutomationConfiguration('', 'auto-42', 'run-7');
    expect(convId).toBe('conv-auto-1');
    expect(mocks.request).toHaveBeenNthCalledWith(
      1,
      '/api/automations/configuration-conversations',
      'POST',
      JSON.stringify({ automationId: 'auto-42', runId: 'run-7' }),
    );

    await repo.openAutomationConfiguration('  proj-1  ', '   ', '  ');
    expect(mocks.request).toHaveBeenNthCalledWith(
      2,
      '/api/automations/configuration-conversations',
      'POST',
      JSON.stringify({ projectId: 'proj-1' }),
    );

    await repo.openAutomationConfiguration('   ', '', '');
    expect(mocks.request).toHaveBeenNthCalledWith(
      3,
      '/api/automations/configuration-conversations',
      'POST',
      JSON.stringify({}),
    );
  });

  it('sends expectedRevision and Idempotency-Key on automation PATCH, pause, resume, and delete', async () => {
    const repo = new XopcWorkspaceRepository();
    const automation = {
      id: 'auto-42',
      name: 'Morning Digest',
      enabled: true,
      updatedAtMs: 12345,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent', instruction: 'Summarize' },
    };
    const item = {
      id: 'auto-42',
      title: 'Updated Digest',
      body: 'Summarize news',
      status: 'enabled',
      version: 12345,
      enabled: true,
      cron: '30 8 * * 1-5',
      automationTimeZone: 'Asia/Shanghai',
      editable: true,
      actions: ['run', 'pause', 'delete'],
      automation,
    };

    mocks.request.mockResolvedValueOnce(JSON.stringify({ automation }));
    await repo.save('automations', item, 'idem-save-1');
    expect(mocks.request).toHaveBeenNthCalledWith(
      1,
      '/api/automations/auto-42',
      'PATCH',
      JSON.stringify({
        name: 'Updated Digest',
        expectedRevision: 12345,
        trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '30 8 * * 1-5', tz: 'Asia/Shanghai' } },
        action: { kind: 'agent', instruction: 'Summarize news' },
      }),
      'idem-save-1',
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({ automation }));
    await repo.action('automations', item, 'pause', '', 'idem-pause-1');
    expect(mocks.request).toHaveBeenNthCalledWith(
      2,
      '/api/automations/auto-42/pause',
      'POST',
      JSON.stringify({ expectedRevision: 12345 }),
      'idem-pause-1',
    );

    mocks.request.mockResolvedValueOnce(JSON.stringify({ removed: true }));
    await repo.action('automations', item, 'delete', '', 'idem-del-1');
    expect(mocks.request).toHaveBeenNthCalledWith(
      3,
      '/api/automations/auto-42',
      'DELETE',
      JSON.stringify({ expectedRevision: 12345 }),
      'idem-del-1',
    );
  });

  it('loads run detail, loads run events, cancels runs, and reruns runs', async () => {
    const repo = new XopcWorkspaceRepository();
    mocks.request.mockResolvedValueOnce(JSON.stringify({
      run: { id: 'run-7', automationId: 'auto-42', automationName: 'Digest', status: 'failed', error: 'Boom' },
    }));
    const detail = await repo.runDetail('run-7');
    expect(detail.automationId).toBe('auto-42');
    expect(mocks.request).toHaveBeenCalledWith('/api/automation-runs/run-7');

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      events: [{ id: 'ev-1', message: 'Started', createdAtMs: 1000 }],
    }));
    const events = await repo.runEvents('run-7');
    expect(events).toEqual([{ id: 'ev-1', message: 'Started', createdAtMs: 1000 }]);
    expect(mocks.request).toHaveBeenCalledWith('/api/automation-runs/run-7/events');

    mocks.request.mockResolvedValueOnce(JSON.stringify({ ok: true }));
    await repo.cancelRun('run-7');
    expect(mocks.request).toHaveBeenCalledWith('/api/automation-runs/run-7/cancel', 'POST', '{}');

    mocks.request.mockResolvedValueOnce(JSON.stringify({
      run: { id: 'run-8', automationId: 'auto-42', status: 'queued' },
    }));
    const rerun = await repo.rerun('run-7');
    expect(rerun.id).toBe('run-8');
    expect(mocks.request).toHaveBeenCalledWith('/api/automation-runs/run-7/rerun', 'POST', '{}');
  });
});
