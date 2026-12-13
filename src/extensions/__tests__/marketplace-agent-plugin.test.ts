import { afterEach, expect, it, vi } from 'vitest';

import { fetchRegistry } from '../marketplace.js';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('discovers verified Agent Plugin packages alongside native extensions', async () => {
  vi.stubEnv('XOPC_SKILLS_STORE_URL', 'https://store.example.com');
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const items = url.includes('type=plugin') ? [{
      name: 'data-toolkit', description: 'Local data tools', latestVersion: '1.0.0',
      author: { username: 'XOPC Plugins' }, publisher: { verification: 'verified' },
      branding: { iconUrl: 'https://store.example.com/files/data-toolkit.svg', iconSha256: 'abc' },
      localizations: { en: { displayName: 'Data Toolkit' }, 'zh-CN': { displayName: '数据工具箱' } },
    }] : [{
      name: 'native-demo', description: 'Native extension', latestVersion: '2.0.0',
      author: { username: 'community' }, publisher: { verification: 'community' },
    }];
    return new Response(JSON.stringify({ items }), { status: 200 });
  }));

  await expect(fetchRegistry(true)).resolves.toMatchObject({
    extensions: [
      { id: 'data-toolkit', name: 'Data Toolkit', packageType: 'plugin', verified: true, localizations: { 'zh-CN': { displayName: '数据工具箱' } }, branding: { iconUrl: 'https://store.example.com/files/data-toolkit.svg' } },
      { id: 'native-demo', packageType: 'extension', verified: false },
    ],
  });
});

it('includes later pages and keeps the complete plugin catalog when a refresh fails midway', async () => {
  vi.stubEnv('XOPC_SKILLS_STORE_URL', 'https://paginated-store.example.com');
  let refresh = false;
  const fetchCatalog = vi.fn(async (input: URL) => {
    const type = input.searchParams.get('type');
    const page = input.searchParams.get('page');
    expect(input.searchParams.get('pageSize')).toBe('50');
    if (type === 'extension') {
      return Response.json({ items: [{ name: refresh ? 'updated-extension' : 'native-extension' }] });
    }
    if (refresh && page === '2') return new Response(null, { status: 503 });
    return Response.json({
      items: [{ name: `${refresh ? 'partial' : 'plugin'}-${page}` }],
      meta: { totalPages: 2 },
    });
  });
  vi.stubGlobal('fetch', fetchCatalog);

  const entries = async () => (await fetchRegistry(true)).extensions.map((entry) => entry.id);
  await expect(entries()).resolves.toEqual(['plugin-1', 'plugin-2', 'native-extension']);
  refresh = true;
  await expect(entries()).resolves.toEqual(['plugin-1', 'plugin-2', 'updated-extension']);
  expect(fetchCatalog).toHaveBeenCalledTimes(6);
});
