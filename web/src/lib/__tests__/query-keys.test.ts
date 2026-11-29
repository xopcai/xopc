import { describe, expect, it } from 'vitest';

import { isResourceCacheKey } from '@/features/gateway/resource-change';
import { matchesResourceCacheKey, queryKeys } from '@/lib/query-keys';

describe('queryKeys and matchesResourceCacheKey', () => {
  it('builds structured SWR keys across core domains', () => {
    expect(queryKeys.notes.detail('n-1')).toEqual(['note', 'n-1']);
    expect(queryKeys.notes.detail('n-1', 'tok')).toEqual(['note', 'n-1', 'tok']);
    expect(queryKeys.notes.list({ projectId: 'p-1', statusFilter: 'open' })).toEqual([
      'notes-list',
      'p-1',
      'open',
      undefined,
      undefined,
    ]);
    expect(queryKeys.tasks.detail('t-1', undefined)).toEqual(['task-detail', 't-1', '']);
    expect(queryKeys.projects.composerList('http://127.0.0.1:19777', 'tok', 'demo')).toEqual([
      'composer-projects',
      'http://127.0.0.1:19777',
      'tok',
      'demo',
    ]);
    expect(queryKeys.automations.list('p-1')).toEqual(['automations', 'p-1']);
    expect(queryKeys.automations.runEvents('run-1')).toBe('automation-run-events:run-1');
    expect(queryKeys.agents.gatewayChat('tok')).toEqual(['gateway-chat-agents', 'tok']);
    expect(queryKeys.agents.gatewayChat()).toBe('gateway-chat-agents');
    expect(queryKeys.sessions.preparation('gw', 'conv-1')).toEqual([
      'session-preparation',
      'gw',
      'conv-1',
    ]);
    expect(queryKeys.capabilities.serviceRecommendations('en')).toEqual([
      'service-recommendations',
      'en',
    ]);
  });

  it('matches standard resource prefixes without cross-domain false positives', () => {
    expect(matchesResourceCacheKey(queryKeys.notes.detail('n-1'), 'note')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.notes.home('tok', {}), 'note')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.tasks.detail('t-1', 'tok'), 'task')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.all(), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.understanding('gw', 'c-1', 'p-1'), 'project')).toBe(true);

    expect(matchesResourceCacheKey(queryKeys.projects.all(), 'task')).toBe(false);
    expect(matchesResourceCacheKey(queryKeys.tasks.detail('t-1', 'tok'), 'project')).toBe(false);
    expect(matchesResourceCacheKey(queryKeys.automations.list('p-1'), 'project')).toBe(false);
    expect(matchesResourceCacheKey(queryKeys.agents.gatewayChat('tok'), 'note')).toBe(false);
    expect(matchesResourceCacheKey(null, 'note')).toBe(false);
    expect(matchesResourceCacheKey([], 'project')).toBe(false);
  });

  it('matches composite SWR keys that previously missed resource invalidation', () => {
    expect(matchesResourceCacheKey(queryKeys.projects.automationList(), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.composerList('http://localhost', 'tok', ''), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.globalTasksList(), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.notes.homeProjects('tok'), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.actionConvertList('tok'), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.sidebarNames('gw', 'tok'), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.chatScope('http://localhost', 'tok', 'conv-1'), 'project')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.operatingView('p-1', 'tok'), 'project')).toBe(true);

    expect(matchesResourceCacheKey(queryKeys.tasks.automationList(), 'task')).toBe(true);
    expect(matchesResourceCacheKey(queryKeys.projects.globalTasksList(), 'task')).toBe(false);
    expect(matchesResourceCacheKey(queryKeys.agents.globalTasks(), 'task')).toBe(false);
  });

  it('matches direct /api/notes, /api/tasks, and /api/projects SWR keys and extension resource options', () => {
    expect(matchesResourceCacheKey('/api/notes', 'note')).toBe(true);
    expect(matchesResourceCacheKey('/api/notes/n-1?include=content', 'note')).toBe(true);
    expect(matchesResourceCacheKey(['http://127.0.0.1:19777/api/notes?limit=20', 'tok'], 'note')).toBe(true);
    expect(matchesResourceCacheKey('/api/notespace', 'note')).toBe(false);

    expect(matchesResourceCacheKey('/api/tasks', 'task')).toBe(true);
    expect(matchesResourceCacheKey('/api/tasks/t-1', 'task')).toBe(true);
    expect(matchesResourceCacheKey('/api/tasks?status=running', 'task')).toBe(true);
    expect(matchesResourceCacheKey('/api/tasks', 'project')).toBe(false);

    expect(matchesResourceCacheKey('/api/projects', 'project')).toBe(true);
    expect(matchesResourceCacheKey('/api/projects/p-1/environment-options?mode=local_checkout', 'project')).toBe(true);
    expect(matchesResourceCacheKey('http://127.0.0.1:19777/api/projects/p-1', 'project')).toBe(true);

    expect(
      matchesResourceCacheKey('/api/extensions/ext-1/resource-options?kind=notes&search=foo', 'note'),
    ).toBe(true);
    expect(
      matchesResourceCacheKey('/api/extensions/ext-1/resource-options?kind=tasks&search=foo', 'task'),
    ).toBe(true);
    expect(
      matchesResourceCacheKey('/api/extensions/ext-1/resource-options?kind=projects&search=foo', 'project'),
    ).toBe(true);
    expect(
      matchesResourceCacheKey('/api/extensions/ext-1/resource-options?kind=files&search=foo', 'note'),
    ).toBe(false);
  });

  it('wires resource-change isResourceCacheKey to matchesResourceCacheKey', () => {
    expect(isResourceCacheKey('automation-projects', 'project')).toBe(true);
    expect(isResourceCacheKey(['composer-projects', 'http://localhost', 'tok', ''], 'project')).toBe(true);
    expect(isResourceCacheKey('/api/notes/n-1', 'note')).toBe(true);
    expect(isResourceCacheKey('/api/tasks/t-1', 'task')).toBe(true);
  });
});
