import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../../../config/schema.js';
import { downloadFromMarketplace } from '../../skills-marketplace.js';
import { searchSkillMarketplaces } from '../search.js';

describe('searchSkillMarketplaces', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('searches XOPC Store as the single skill source and maps provenance and trust metadata', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith('https://store.test/api/v1/packages')) {
        return new Response(JSON.stringify({
          items: [
            {
              id: 'store-react',
              name: 'react-toolkit',
              type: 'skill',
              description: 'Official React workflow toolkit',
              downloads: 500,
              author: { username: 'xopc', avatarUrl: null },
              updatedAt: '1781568445',
              stars: 5,
              origin: 'xopc_official',
              publisher: { verification: 'verified', sourceRepository: 'https://github.com/xopcai/skills' },
            },
            {
              id: 'store-community-react',
              name: 'react-helper',
              type: 'skill',
              description: 'Community React helper',
              downloads: 40,
              author: { username: 'dev', avatarUrl: null },
              updatedAt: '2026-06-15T00:00:00.000Z',
              origin: 'community',
              publisher: { verification: 'community', sourceRepository: null },
            },
          ],
          meta: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    }));

    const config = ConfigSchema.parse(undefined);
    config.gateway.skillsStoreBaseUrl = 'https://store.test';
    const response = await searchSkillMarketplaces({
      config,
      query: 'react',
      limit: 10,
    });

    expect(response.sources).toEqual([{ source: 'store', ok: true, count: 2 }]);
    expect(response.results[0]).toMatchObject({
      id: 'store-react',
      provider: 'store',
      source: 'store',
      name: 'react-toolkit',
      canonicalUrl: 'https://github.com/xopcai/skills',
      updatedAt: '2026-06-16T00:07:25.000Z',
      install: { kind: 'store', reference: 'react-toolkit', sourceUrl: 'https://github.com/xopcai/skills' },
      security: { status: 'pass', scanners: [] },
    });
    expect(response.results[1]).toMatchObject({
      id: 'store-community-react',
      provider: 'store',
      source: 'store',
      security: { status: 'unknown', scanners: [] },
    });
  });

  it('passes Store category IDs and pagination through when browsing without a query', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({
      items: [{
        id: 'id', name: 'sample', category: 'store-defined', latestVersion: '1.2.3', description: 'English', author: { username: 'demo' },
        localizations: { 'zh-CN': { displayName: '示例', description: '说明' } },
      }], meta: { page: 2, pageSize: 20, total: 55, totalPages: 3 },
    }));
    vi.stubGlobal('fetch', fetch);
    const config = ConfigSchema.parse(undefined);
    config.gateway.skillsStoreBaseUrl = 'https://store.test';
    const result = await searchSkillMarketplaces({ config, query: '', category: 'store-defined', page: 2, limit: 20, locale: 'zh-CN' });
    const params = new URL(fetch.mock.calls[0]![0]).searchParams;
    expect(params.get('type')).toBe('skill');
    expect(params.get('category')).toBe('store-defined');
    expect(params.get('page')).toBe('2');
    expect(params.has('q')).toBe(false);
    expect(result.totalPages).toBe(3);
    expect(result.results[0]).toMatchObject({ name: '示例', description: '说明', category: 'store-defined', install: { reference: 'sample', version: '1.2.3' } });
  });

  it('downloads and SHA-256 verifies a skill zip from XOPC Store', async () => {
    const zipBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]);
    const sha256 = createHash('sha256').update(zipBytes).digest('hex');
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === 'https://store.test/api/v1/packages/react-toolkit') {
        return new Response(JSON.stringify({
          id: 'pkg-1',
          name: 'react-toolkit',
          type: 'skill',
          description: 'Store skill',
          downloads: 10,
          author: { username: 'xopc', avatarUrl: null },
          latestVersion: {
            version: '1.2.0',
            changelog: null,
            publishedAt: '2026-06-16T00:00:00.000Z',
            downloadUrl: 'https://store.test/files/react-toolkit-1.2.0.zip',
            sha256,
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url === 'https://store.test/files/react-toolkit-1.2.0.zip') {
        return new Response(zipBytes, { status: 200, headers: { 'content-type': 'application/zip' } });
      }
      return new Response('not found', { status: 404 });
    }));

    const config = ConfigSchema.parse(undefined);
    config.gateway.skillsStoreBaseUrl = 'https://store.test';
    const result = await downloadFromMarketplace(config, 'react-toolkit');

    expect(result.skillId).toBe('react-toolkit');
    expect(result.version).toBe('1.2.0');
    expect(result.buffer.equals(Buffer.from(zipBytes))).toBe(true);
  });
});
