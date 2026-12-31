import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  hasMoreSkillStorePages,
  loadSkillStore,
  mergeSkillStorePage,
  setSkillEnabled,
} from '../entry/src/main/ets/repository/skillLibrary.ets';

const gatewaySession = vi.hoisted(() => ({
  request: vi.fn(),
  connectionRevision: () => 17,
  assertConnection: vi.fn(),
}));
vi.mock('../entry/src/main/ets/service/gatewaySession', () => ({ gatewaySession }));
vi.mock('../entry/src/main/ets/service/settings', () => ({ appSettings: { effectiveLanguage: () => 'zh-CN' } }));

describe('mobile skill library', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('sends Store category, query and page and preserves the install target', async () => {
    const payload = {
      categories: [{ id: 'remote', label: 'Store label' }], totalPages: 4, incomplete: false,
      items: [{ id: 'sample', name: 'Sample', targetId: 'marketplace:install:sample', group: 'available' }],
    };
    gatewaySession.request.mockResolvedValueOnce(JSON.stringify({ ok: true, payload }));
    expect(await loadSkillStore('remote', 'doc', 2)).toEqual(payload);
    const [url, method, body] = gatewaySession.request.mock.calls[0];
    expect(url).toContain('marketplace%3Abrowse&locale=zh-CN');
    expect(method).toBe('POST');
    expect(JSON.parse(body)).toEqual({ action: 'browse', values: { category: 'remote', query: 'doc', page: '2' } });
    expect(gatewaySession.assertConnection).toHaveBeenCalledWith(17);
  });

  it('saves and reverses a toggle and surfaces rejected writes', async () => {
    gatewaySession.request.mockResolvedValueOnce('{"ok":true}').mockResolvedValueOnce('{"ok":false}');
    await setSkillEnabled('plan', false);
    await expect(setSkillEnabled('plan', true)).rejects.toThrow('SKILL_COMMAND_FAILED');
    expect(gatewaySession.request.mock.calls.map(call => JSON.parse(call[2]))).toEqual([
      { action: 'save', values: { enabled: 'false' } },
      { action: 'save', values: { enabled: 'true' } },
    ]);
  });

  it('merges subsequent store pages without duplicate ids and stops when pages are exhausted or empty', () => {
    const page1 = {
      items: [
        { id: 'skill-a', name: 'Skill A', group: 'available' },
        { id: 'skill-b', name: 'Skill B', group: 'available' },
      ],
      categories: [{ id: 'ops', label: 'Operations' }],
      totalPages: 3,
      incomplete: false,
    };
    const page2 = {
      items: [
        { id: 'skill-b', name: 'Skill B Duplicate', group: 'available' },
        { id: 'skill-c', name: 'Skill C', group: 'installed' },
      ],
      categories: [],
      totalPages: 3,
      incomplete: true,
    };
    const first = mergeSkillStorePage(undefined, page1, 1);
    expect(first.items.map(item => item.id)).toEqual(['skill-a', 'skill-b']);
    expect(hasMoreSkillStorePages(page1, 1)).toBe(true);

    const second = mergeSkillStorePage(first, page2, 2);
    expect(second.items.map(item => item.id)).toEqual(['skill-a', 'skill-b', 'skill-c']);
    expect(second.categories).toEqual([{ id: 'ops', label: 'Operations' }]);
    expect(second.incomplete).toBe(true);
    expect(hasMoreSkillStorePages(page2, 2)).toBe(true);
    expect(hasMoreSkillStorePages(page2, 3)).toBe(false);
    expect(hasMoreSkillStorePages({ ...page2, items: [] }, 2)).toBe(false);

    const reset = mergeSkillStorePage(second, { ...page1, categories: [], totalPages: 1 }, 1);
    expect(reset.items.map(item => item.id)).toEqual(['skill-a', 'skill-b']);
    expect(reset.categories).toEqual([{ id: 'ops', label: 'Operations' }]);
    expect(reset.incomplete).toBe(false);
  });
});
