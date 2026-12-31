import { createHash } from 'node:crypto';

import AdmZip from 'adm-zip';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Config } from '../../config/schema.js';
import { fixtureAdapter } from '../../connectors/cli/__tests__/fixture-adapter.js';
import { McpServerSchema } from '../../config/schema.js';
import { materializeConnectorMcpServer } from '../../connectors/materialize.js';
import { resolveConnectorSecretReferences } from '../../connectors/secret-store.js';
import {
  getStoreConnectorInstallPlan,
  clearStoreConnectorCatalogCache,
  storeConnectorCategoryLabels,
  storeRecommendedConnectionNames,
  listStoreConnectors,
  parseStoreConnectorCandidateRef,
  searchStoreConnectorInstallCandidates,
} from '../store-connector.js';

const manifest = {
  contractVersion: 1,
  id: 'demo-connector',
  displayName: 'Demo Connector',
  description: 'A verified remote MCP connector.',
  category: 'docs',
  capabilities: ['tools', 'resources', 'runtime.mcp.streamableHttp'],
  auth: { mode: 'none' },
  setup: {},
  permissions: {
    data: ['workspace.read'],
    networkDomains: ['mcp.example.com'],
    localExec: false,
    filesystem: [],
  },
  runtime: {
    type: 'mcp',
    serverId: 'demo_connector',
    serverTemplate: {
      url: 'https://mcp.example.com/mcp',
      transport: 'streamable-http',
    },
  },
};

function archiveForManifest(value = manifest): Buffer {
  const zip = new AdmZip();
  zip.addFile('xopc.connector.json', Buffer.from(JSON.stringify(value)));
  return zip.toBuffer();
}

const localManifest = {
  ...manifest,
  capabilities: ['tools', 'runtime.mcp.stdio'],
  permissions: { localExec: true, filesystem: [], networkDomains: [] },
  runtime: {
    type: 'mcp',
    serverId: 'demo_local_connector',
    localPackage: { registry: 'npm', name: '@acme/mcp-server', version: '1.2.3' },
    serverTemplate: { command: 'npx', args: ['--yes', '@acme/mcp-server@1.2.3'] },
  },
};

function config(): Config {
  return { gateway: { skillsStoreBaseUrl: 'https://store.example.com' } } as Config;
}

function mockStore(archive: Buffer, sha256 = createHash('sha256').update(archive).digest('hex'), value = manifest): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith('https://store.example.com/api/v1/packages?')) {
      return new Response(JSON.stringify({
        items: [{
          id: 'pkg_1', name: 'demo-connector', type: 'connector', description: value.description,
          downloads: 10, author: { username: 'xopc', avatarUrl: null }, latestVersion: '1.0.0',
          updatedAt: new Date().toISOString(), connectorManifest: value,
        }],
        meta: { page: 1, pageSize: 5, total: 1, totalPages: 1 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://store.example.com/api/v1/packages/demo-connector') {
      return new Response(JSON.stringify({
        id: 'pkg_1',
        name: 'demo-connector',
        type: 'connector',
        description: value.description,
        latestVersion: {
          version: '1.0.0',
          manifest: value,
          downloadUrl: 'https://store.example.com/files/demo-connector.zip',
          sha256,
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === 'https://store.example.com/files/demo-connector.zip') {
      return new Response(archive, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Store connector categories', () => {
  afterEach(clearStoreConnectorCatalogCache);

  it('shares requests per locale, keeps raw category ids, and retries after a failed lookup', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'commerce', label: '电商零售' }] }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ items: [{ id: 'commerce', label: 'Commerce' }] }));
    const zh = await Promise.all([storeConnectorCategoryLabels(config(), 'zh-CN'), storeConnectorCategoryLabels(config(), 'zh-CN')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://store.example.com/api/v1/packages/categories?type=connector&locale=zh-CN');
    expect(zh[0].get('commerce')).toBe('电商零售');
    expect((await storeConnectorCategoryLabels(config(), 'en')).size).toBe(0);
    expect((await storeConnectorCategoryLabels(config(), 'en')).get('commerce')).toBe('Commerce');
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

describe('store connector install plans', () => {
  it('accepts a Store Composio connector with sourceMeta and benefits, and attaches understanding capability', async () => {
    const composioManifest = {
      contractVersion: 1,
      id: 'demo-connector',
      displayName: 'Gmail',
      description: 'Read and send Gmail messages',
      category: 'productivity',
      benefits: ['understand', 'act', 'reach'],
      sourceMeta: { provider: 'composio', label: 'Composio', official: false, upstreamUrl: 'https://composio.dev/toolkits/gmail' },
      capabilities: ['tools', 'auth.oauth', 'events', 'context', 'memory_source'],
      auth: { mode: 'oauth', provider: 'composio' },
      setup: {},
      runtime: { type: 'composio', toolkit: 'gmail', role: 'toolkit' },
      permissions: { data: ['Read Gmail'], networkDomains: ['router.xopc.ai'], localExec: false, filesystem: [] },
    } as unknown as typeof manifest;
    mockStore(archiveForManifest(composioManifest), undefined, composioManifest);

    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');

    expect(plan.definition).toMatchObject({
      id: 'demo-connector',
      kind: 'composio',
      source: 'store',
      benefits: ['understand', 'act', 'reach'],
      sourceMeta: { provider: 'composio', label: 'Composio', official: false },
      runtime: { type: 'composio', toolkit: 'gmail', role: 'toolkit' },
      understanding: { mode: 'activity', readOnly: true },
    });
  });

  it('paginates Store connector listings and forwards benefit filters', async () => {
    const names = [['gmail', 'github', 'supabase-readonly'], ['amap', 'linear', 'context7']];
    const seenUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input));
      seenUrls.push(url.toString());
      const page = Number(url.searchParams.get('page'));
      return new Response(JSON.stringify({
        items: names[page - 1]!.map((name) => ({ name, type: 'connector' })),
        meta: { page, pageSize: 3, total: 6, totalPages: 2 },
      }), { headers: { 'Content-Type': 'application/json' } });
    });
    const first = await listStoreConnectors(config(), { page: 1, pageSize: 2, benefit: 'understand' });
    expect(first.items.map((item) => item.name)).toEqual(['gmail', 'github']);
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 6, totalPages: 3 });
    expect(seenUrls[0]).toContain('benefit=understand');
    const second = await listStoreConnectors(config(), { page: 2, pageSize: 2, benefit: 'understand' });
    expect(second.items.map((item) => item.name)).toEqual(['supabase-readonly', 'amap']);
  });

  it('accepts a pinned registered CLI adapter and rejects command injection', async () => {
    const cli = { ...manifest, capabilities: ['tools'], auth: { mode: 'cli' }, permissions: { ...manifest.permissions, localExec: true }, runtime: { type: 'cli', adapterId: fixtureAdapter.id, adapterVersion: '1', binaryVersion: fixtureAdapter.binaryVersion } } as unknown as typeof manifest;
    mockStore(archiveForManifest(cli), undefined, cli);
    expect(await getStoreConnectorInstallPlan(config(), 'demo-connector')).toMatchObject({ definition: { runtime: { type: 'cli', adapterId: fixtureAdapter.id } } });
    vi.restoreAllMocks();
    const unsafe = { ...cli, runtime: { ...cli.runtime, command: 'sh' } };
    mockStore(archiveForManifest(unsafe), undefined, unsafe);
    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).rejects.toThrow('exact registered adapter');
  });
  it('verifies the artifact checksum and returns only a remote MCP definition', async () => {
    const archive = archiveForManifest();
    mockStore(archive);

    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');

    expect(plan).toMatchObject({
      packageName: 'demo-connector',
      version: '1.0.0',
      requiresRestart: false,
      permissions: { data: ['workspace.read'], localExec: false },
      definition: {
        source: 'store',
        runtime: { type: 'mcp', serverId: 'demo_connector' },
      },
    });
    expect(plan.reviewHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('returns exact install candidates with semantic capabilities', async () => {
    const searchable = { ...manifest, provides: [{ id: 'design.mobile.create' }, 'files.read'] };
    mockStore(archiveForManifest(searchable), undefined, searchable);

    const [candidate] = await searchStoreConnectorInstallCandidates(config(), 'mobile design', 5);

    expect(candidate).toMatchObject({
      source: 'store', packageName: 'demo-connector', version: '1.0.0',
      label: 'Demo Connector', capabilities: ['design.mobile.create', 'files.read'],
    });
    expect(parseStoreConnectorCandidateRef(candidate!.candidateRef)).toEqual({ packageName: 'demo-connector', version: '1.0.0' });
  });

  it('rejects a connector whose downloaded artifact does not match the store checksum', async () => {
    const archive = archiveForManifest();
    mockStore(archive, '0'.repeat(64));

    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).rejects.toThrow(
      'checksum verification failed',
    );
  });

  it('rejects an artifact that does not explicitly deny local execution', async () => {
    const unsafeManifest = {
      ...manifest,
      permissions: {
        data: ['workspace.read'],
        networkDomains: ['mcp.example.com'],
      },
    };
    const archive = archiveForManifest(unsafeManifest);
    mockStore(archive);

    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).rejects.toThrow(
      'explicitly deny local command execution',
    );
  });

  it('materializes local MCP OAuth without requiring a platform broker', async () => {
    const oauthManifest = {
      ...manifest,
      capabilities: [...manifest.capabilities, 'auth.oauth'],
      auth: { mode: 'oauth', clientId: 'public-client-id' },
    };
    const archive = archiveForManifest(oauthManifest);
    mockStore(archive, undefined, oauthManifest);

    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).resolves.toMatchObject({
      definition: {
        auth: { mode: 'oauth', clientId: 'public-client-id' },
        runtime: { serverTemplate: { type: 'http', oauth: { clientId: 'public-client-id' } } },
      },
    });
  });

  it('installs marketplace categories as valid native MCP configuration', async () => {
    const value = { ...manifest, category: 'projects', capabilities: [...manifest.capabilities, 'auth.oauth'], auth: { mode: 'oauth' },
      runtime: { ...manifest.runtime, serverTemplate: { ...manifest.runtime.serverTemplate, connectionTimeoutMs: 15000 } } };
    mockStore(archiveForManifest(value), undefined, value);
    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');
    const { server } = materializeConnectorMcpServer(plan.definition, {});
    expect(plan.definition.category).toBe('automation');
    expect(McpServerSchema.safeParse(server).success).toBe(true);
    expect(server).toMatchObject({ type: 'http', oauth: {}, timeout: 15000, xopcPublicOnly: true });
    expect(server).not.toHaveProperty('transport');
    expect(server).not.toHaveProperty('auth');
  });

  it('rejects OAuth Store connector manifests that also set a static Authorization header', async () => {
    const value = { ...manifest, capabilities: [...manifest.capabilities, 'auth.oauth'], auth: { mode: 'oauth' },
      runtime: { ...manifest.runtime, serverTemplate: { ...manifest.runtime.serverTemplate, headers: { authorization: 'Bearer fixture' } } } };
    mockStore(archiveForManifest(value), undefined, value);
    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).rejects.toThrow('cannot also specify an Authorization header');
  });

  it('retains verified setup links and instructions and drops unusable links', async () => {
    const value = { ...manifest,
      setup: { links: [
        { label: 'Create a token', href: 'https://accounts.example.com/tokens' },
        { label: 'Insecure', href: 'http://accounts.example.com/tokens' },
        { label: 'Embedded credentials', href: 'https://user:secret@accounts.example.com/tokens' },
        { label: 'Private portal', href: 'https://localhost/tokens' },
      ] },
      listing: { instructions: { en: 'Create a read-only token.', 'zh-CN': '创建只读令牌。' } },
    };
    mockStore(archiveForManifest(value), undefined, value);
    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).resolves.toMatchObject({
      definition: { setup: {
        links: [{ label: 'Create a token', href: 'https://accounts.example.com/tokens', external: true }],
        instructions: { en: 'Create a read-only token.', 'zh-CN': '创建只读令牌。' },
      } },
    });
  });

  it('makes a credential portal named in legacy instructions clickable', async () => {
    const value = { ...manifest, listing: { instructions: { en: 'Visit https://accounts.example.com/token. Then copy the key.' } } };
    mockStore(archiveForManifest(value), undefined, value);
    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).resolves.toMatchObject({
      definition: { setup: { links: [{ label: 'accounts.example.com', href: 'https://accounts.example.com/token', external: true }] } },
    });
  });

  it('keeps a user MCP URL in the credential store and constrains the resolved provider URL', async () => {
    const value = { ...manifest, capabilities: [...manifest.capabilities, 'auth.apiKey'], auth: { mode: 'apiKey' },
      setup: { secrets: [{ key: 'endpoint', label: 'Personal MCP URL', required: true }] },
      runtime: { ...manifest.runtime, endpointPolicy: { domains: ['mcp.example.com'], pathPrefixes: ['/mcp'] },
        serverTemplate: { ...manifest.runtime.serverTemplate, url: '{{secrets.endpoint}}' } } } as unknown as typeof manifest;
    mockStore(archiveForManifest(value), undefined, value);
    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');
    const secretUrl = 'https://mcp.example.com/mcp/user-private-token';
    const { server } = materializeConnectorMcpServer(plan.definition, { secrets: { endpoint: secretUrl } });
    expect(McpServerSchema.safeParse(server).success).toBe(true);
    expect(JSON.stringify(server)).not.toContain('user-private-token');
    const resolver = { resolveApiKey: vi.fn().mockResolvedValue(secretUrl) };
    expect(await resolveConnectorSecretReferences(server.url, resolver as never)).toBe(secretUrl);
    resolver.resolveApiKey.mockResolvedValue('https://evil.example/mcp/private');
    await expect(resolveConnectorSecretReferences(server.url, resolver as never)).rejects.toThrow('declared provider domain');
    resolver.resolveApiKey.mockResolvedValue('https://mcp.example.com/admin/private');
    await expect(resolveConnectorSecretReferences(server.url, resolver as never)).rejects.toThrow('declared MCP path');
    expect(() => materializeConnectorMcpServer(plan.definition, { secrets: { endpoint: 'http://127.0.0.1/mcp' } })).toThrow();
  });

  it('preserves and encodes one URL-bound token without writing it into configuration', async () => {
    const value = { ...manifest, capabilities: [...manifest.capabilities, 'auth.apiKey'], auth: { mode: 'apiKey' },
      setup: { secrets: [{ key: 'token', label: 'Token', required: true }] },
      runtime: { ...manifest.runtime, serverTemplate: { ...manifest.runtime.serverTemplate, url: 'https://mcp.example.com/mcp?token={{secrets.token}}' } } } as unknown as typeof manifest;
    mockStore(archiveForManifest(value), undefined, value);
    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');
    const { server } = materializeConnectorMcpServer(plan.definition, { secrets: { token: 'private&other=value' } });
    expect(JSON.stringify(server)).not.toContain('private&other=value');
    expect(await resolveConnectorSecretReferences(server.url, { resolveApiKey: async () => 'private&other=value' } as never)).toBe('https://mcp.example.com/mcp?token=private%26other%3Dvalue');
  });

  it('accepts only the pinned npx form for reviewed local Store connectors', async () => {
    const archive = archiveForManifest(localManifest);
    mockStore(archive, undefined, localManifest);

    const plan = await getStoreConnectorInstallPlan(config(), 'demo-connector');

    expect(plan).toMatchObject({
      permissions: { localExec: true, filesystem: [], networkDomains: [] },
      definition: {
        runtime: {
          localPackage: { registry: 'npm', name: '@acme/mcp-server', version: '1.2.3' },
          serverTemplate: { command: 'npx', args: ['--yes', '@acme/mcp-server@1.2.3'] },
        },
      },
    });
  });

  it('accepts declared secret references in a pinned local environment', async () => {
    const withEnvironment = {
      ...localManifest,
      capabilities: ['tools', 'auth.apiKey', 'runtime.mcp.stdio'],
      auth: { mode: 'apiKey' },
      setup: { secrets: [{ key: 'MAPS_API_KEY', label: 'Maps API key', required: true }] },
      runtime: {
        ...localManifest.runtime,
        serverTemplate: {
          ...localManifest.runtime.serverTemplate,
          env: { MAPS_API_KEY: '{{secrets.MAPS_API_KEY}}' },
        },
      },
    };
    const archive = archiveForManifest(withEnvironment);
    mockStore(archive, undefined, withEnvironment);

    await expect(getStoreConnectorInstallPlan(config(), 'demo-connector')).resolves.toMatchObject({
      definition: { runtime: { serverTemplate: { env: { MAPS_API_KEY: '{{secrets.MAPS_API_KEY}}' } } } },
    });
  });

  it('caches Store recommended connection names and falls back to empty on failure', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        items: [
          { name: 'tencent-docs', type: 'connector', displayName: '腾讯文档', description: 'Docs' },
          { name: 'dida365', type: 'connector', displayName: '滴答清单', description: 'Tasks' },
        ],
      }), { headers: { 'Content-Type': 'application/json' } }),
    );
    expect(await storeRecommendedConnectionNames(config(), 'zh-CN')).toEqual(['tencent-docs', 'dida365']);
    expect(await storeRecommendedConnectionNames(config(), 'zh-CN')).toEqual(['tencent-docs', 'dida365']);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clearStoreConnectorCatalogCache();
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await storeRecommendedConnectionNames(config(), 'zh-CN')).toEqual([]);
  });
});
