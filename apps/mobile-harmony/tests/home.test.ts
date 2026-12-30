import { describe, expect, it } from 'vitest';
import { mobileRoute } from '../entry/src/main/ets/common/mobileRoute.ets';

describe('mobile route parser', () => {
  it('maps only recognized internal destinations', () => {
    expect(mobileRoute('/notes?status=inbox')).toEqual({ page: 'inbox', itemId: '' });
    expect(mobileRoute('/notes?status=inbox&item=decision-1')).toEqual({ page: 'inbox', itemId: 'decision-1' });
    expect(mobileRoute('/automations?run=a')).toEqual({ page: 'automation-run', itemId: 'a' });
    expect(mobileRoute('/automations?automation=a')).toEqual({ page: 'automations', itemId: 'a' });
    expect(mobileRoute('/chat/conversation')).toEqual({ page: 'chat', itemId: 'conversation' });
    expect(mobileRoute('/projects/proj-1')).toEqual({ page: 'projects', itemId: 'proj-1' });
    expect(mobileRoute('/tasks/task%201')).toEqual({ page: 'tasks', itemId: 'task 1' });
    expect(mobileRoute('/tasks?task=task-2')).toEqual({ page: 'tasks', itemId: 'task-2' });
    expect(mobileRoute('/capabilities/connections')).toEqual({ page: 'capabilities', itemId: 'connections' });
    expect(mobileRoute('/capabilities/connectors')).toEqual({ page: 'capabilities', itemId: 'connections' });
    for (const path of ['https://external.example', '//external.example', '/unknown', '/chat/%zz', '/chat/a/b',
      '/tasks/..', '/tasks/.', '/automations?run=../x', '/notes?item=a%2Fb', '/chat', '/capabilities/plugins', '/capabilities/unknown']) {
      expect(mobileRoute(path)).toBeUndefined();
    }
  });
});
