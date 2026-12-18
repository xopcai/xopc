import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor } from '@xopcai/gateway-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildMcpClientSnippet,
  detectInstalledAgentClients,
  installMcpClientConfig,
} from '../client-setup.js';
import { createCapabilityMcpServer } from '../capability-server.js';
import { GatewayHttpError } from '../gateway-http-client.js';
import {
  isConversationScopedCapability,
  MCP_STANDALONE_INSTRUCTIONS,
} from '../tool-contract.js';
import { listMcpResources, readMcpResource } from '../resources-and-prompts.js';
import { registerWorkspaceSearch } from '../workspace-search.js';
import { CapabilityDispatcher, defineReadCapability, type CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import { buildAgentDocsPayload, renderAgentDocsMarkdown } from '../../cli/commands/docs.js';
import { groupLogIncidents, normalizeErrorFingerprint } from '../../cli/commands/doctor/investigate.js';
import { createListDirTool } from '../../agent/tools/list-dir.js';
import { filterMcpOutputForProjects } from '../scope-guard.js';
import { okText } from '../../agent/tools/xopc-use-shared.js';
import { z } from 'zod';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn();
  }
});

describe('Phase 2 & 3 Agent Ergonomics Contracts', () => {
  it('detects installed coding-agent clients and safely merges JSON/TOML configs', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'xopc-client-setup-'));
    cleanups.push(() => rmSync(fakeHome, { recursive: true, force: true }));

    mkdirSync(join(fakeHome, '.cursor'), { recursive: true });
    mkdirSync(join(fakeHome, '.codex'), { recursive: true });
    writeFileSync(
      join(fakeHome, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'other-bin' } } }, null, 2),
      'utf8',
    );
    writeFileSync(join(fakeHome, '.codex', 'config.toml'), 'model = "gpt-5"\n', 'utf8');

    const detected = detectInstalledAgentClients({ homeDir: fakeHome, platform: 'darwin', env: {} });
    expect(detected.find((c) => c.id === 'cursor')?.detected).toBe(true);
    expect(detected.find((c) => c.id === 'codex')?.detected).toBe(true);
    expect(detected.find((c) => c.id === 'claude-code')?.detected).toBe(false);

    // Dry run does not mutate disk
    const dry = installMcpClientConfig({
      client: 'cursor',
      port: 18790,
      token: 'tok-test',
      xopcBin: '/usr/local/bin/xopc',
      homeDir: fakeHome,
      dryRun: true,
    });
    expect(dry.action).toBe('dry-run');
    expect(readFileSync(join(fakeHome, '.cursor', 'mcp.json'), 'utf8')).not.toContain('tok-test');

    // Real install merges while preserving existing servers
    const cursorWritten = installMcpClientConfig({
      client: 'cursor',
      port: 18790,
      token: 'tok-cursor',
      xopcBin: '/usr/local/bin/xopc',
      homeDir: fakeHome,
    });
    expect(cursorWritten.action).toBe('written');
    const cursorJson = JSON.parse(readFileSync(join(fakeHome, '.cursor', 'mcp.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(cursorJson.mcpServers.other).toEqual({ command: 'other-bin' });
    expect(cursorJson.mcpServers.xopc).toMatchObject({
      command: '/usr/local/bin/xopc',
      args: ['mcp', 'serve', '--stdio'],
      env: { XOPC_MCP_TOKEN: 'tok-cursor' },
    });

    // Codex TOML upsert replaces prior [mcp_servers.xopc] AND nested [mcp_servers.xopc.env] subtables cleanly
    const codexPath = join(fakeHome, '.codex', 'config.toml');
    writeFileSync(
      codexPath,
      [
        'model = "gpt-5"',
        '',
        '[mcp_servers.xopc] # legacy',
        'command = "old-xopc"',
        'args = ["mcp", "serve", "--stdio"]',
        '',
        '[mcp_servers.xopc.env]',
        'XOPC_MCP_TOKEN = "tok-codex-legacy"',
        '',
        '[mcp_servers.other]',
        'command = "other"',
        '',
      ].join('\n'),
      'utf8',
    );
    chmodSync(codexPath, 0o644);
    installMcpClientConfig({
      client: 'codex',
      port: 19999,
      token: 'tok-codex-2',
      xopcBin: '/usr/local/bin/xopc',
      homeDir: fakeHome,
    });
    const toml = readFileSync(codexPath, 'utf8');
    expect(toml).toContain('model = "gpt-5"');
    expect(toml).toContain('[mcp_servers.other]');
    expect(toml).toContain('tok-codex-2');
    expect(toml).not.toContain('tok-codex-legacy');
    expect(toml).not.toContain('[mcp_servers.xopc.env]');
    expect(statSync(codexPath).mode & 0o777).toBe(0o600);

    const claudeSnippet = buildMcpClientSnippet({
      client: 'claude-code',
      port: 18790,
      token: 'tok-claude',
      xopcBin: '/usr/local/bin/xopc',
      homeDir: fakeHome,
    });
    expect(claudeSnippet.cliCommand).toContain('claude mcp add xopc');
  });

  it('generates version-matched agent docs payload and markdown', () => {
    const payload = buildAgentDocsPayload();
    expect(payload.version).toBeTruthy();
    expect(payload.exitCodes.NOT_FOUND).toBe(3);
    expect(payload.mcpToolsets.some((t) => t.id === 'core-read')).toBe(true);
    expect(payload.supportedMcpClients).toContain('cursor');

    const md = renderAgentDocsMarkdown(payload);
    expect(md).toContain(`v${payload.version}`);
    expect(md).toContain('xopc mcp setup');
    expect(md).toContain('xopc doctor --investigate --json');
  });

  it('filters conversation-scoped tools and serves standalone instructions, Did-you-mean, and RATE_LIMITED', async () => {
    expect(isConversationScopedCapability('xopc.ui_surface.emit')).toBe(true);
    expect(isConversationScopedCapability('xopc.chat_schedule.create')).toBe(true);
    expect(isConversationScopedCapability('xopc.projects.overview')).toBe(false);

    const descriptor: CapabilityDescriptor = {
      id: 'xopc.projects.list',
      majorVersion: 1,
      descriptorDigest: 'a'.repeat(64),
      description: 'List projects',
      effect: 'read',
      surfaces: ['mcp'],
      inputSchema: { type: 'object', properties: {} },
      outputSchema: { type: 'object', properties: {} },
    };
    const gateway = {
      getJson: vi.fn().mockResolvedValue({ capabilities: [descriptor] }),
      postJson: vi.fn().mockRejectedValueOnce(new GatewayHttpError(429, 'RATE_LIMITED', undefined, 'Rate limit exceeded; retry after 15s.')),
    };
    const server = createCapabilityMcpServer(gateway, { standalone: true });
    const client = new Client({ name: 'ext-agent', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    await client.connect(b);
    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    expect(client.getInstructions()).toBe(MCP_STANDALONE_INSTRUCTIONS);

    // Typo in tool name gets a Did-you-mean hint instead of bare FORBIDDEN
    const typoRes = (await client.callTool({ name: 'xopc_project_lst', arguments: {} })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(typoRes.isError).toBe(true);
    expect(JSON.parse(typoRes.content[0]!.text)).toMatchObject({
      code: 'FORBIDDEN',
      hint: expect.stringContaining('Did you mean: xopc_projects_list'),
    });

    // HTTP 429 maps to RATE_LIMITED with retry hint
    const rateRes = (await client.callTool({ name: 'xopc_projects_list', arguments: {} })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(rateRes.isError).toBe(true);
    expect(JSON.parse(rateRes.content[0]!.text)).toMatchObject({
      code: 'RATE_LIMITED',
      hint: expect.stringContaining('15s'),
    });
  });

  it('exposes xopc://connection/info and compound xopc.projects.overview + expanded workspace.search', async () => {
    const dispatcher = new CapabilityDispatcher();
    const readPolicy = { majorVersion: 1, effect: 'read' as const, surfaces: ['mcp'] as const, scopes: ['workspace.read'] as const };
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.projects.get',
      description: 'Get project',
      input: z.object({ id: z.string() }),
      output: z.record(z.string(), z.unknown()),
      execute: ({ id }) => ({ project: { id, name: 'Demo Project', status: 'active' } }),
    }));
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.projects.list',
      description: 'List projects',
      input: z.object({ search: z.string().optional(), limit: z.number().optional() }),
      output: z.object({ ok: z.literal(true), items: z.array(z.any()), total: z.number(), limit: z.number(), offset: z.number(), hasMore: z.boolean() }),
      execute: () => ({
        ok: true as const,
        items: [{ id: 'p1', name: 'Demo Project', status: 'active', health: 'on_track', description: 'Alpha', version: 1, createdAt: 1, updatedAt: 1 }],
        total: 1,
        limit: 5,
        offset: 0,
        hasMore: false,
      }),
    }));
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.projects.list_milestones',
      description: 'List milestones',
      input: z.object({ id: z.string() }),
      output: z.object({ items: z.array(z.any()) }),
      execute: () => ({ items: [{ id: 'm1', title: 'M1', status: 'active' }] }),
    }));
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.projects.list_updates',
      description: 'List updates',
      input: z.object({ id: z.string(), limit: z.number().optional() }),
      output: z.object({ items: z.array(z.any()) }),
      execute: () => ({ items: [{ id: 'u1', summary: 'Shipped phase 1', health: 'on_track' }] }),
    }));
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.sessions.search',
      description: 'Search sessions',
      input: z.object({ query: z.string(), limit: z.number().optional(), projectId: z.string().optional() }),
      output: z.object({ query: z.string(), items: z.array(z.any()) }),
      execute: ({ query }) => ({
        query,
        items: [{
          conversationId: 's1',
          name: 'Release Chat',
          agentId: 'main',
          channel: 'tui',
          messageCount: 4,
          createdAt: '2026-12-18T00:00:00.000Z',
          updatedAt: '2026-12-18T01:00:00.000Z',
          snippet: 'Demo progress',
        }],
      }),
    }));
    registerWorkspaceSearch(dispatcher);
    for (const id of [
      'xopc.projects.get',
      'xopc.projects.list',
      'xopc.projects.overview',
      'xopc.projects.list_milestones',
      'xopc.projects.list_updates',
      'xopc.sessions.search',
      'xopc.workspace.search',
    ]) {
      dispatcher.exposeToMcp(id, { scope: 'workspace.read', output: z.record(z.string(), z.unknown()) });
    }

    const ctx: CapabilityContext = {
      principalId: 'mcp:conn-1',
      surface: 'mcp',
      actor: { kind: 'integration', id: 'mcp:conn-1' },
      scopes: ['workspace.read'],
      mcpProjectIds: ['p1'],
      authorize: () => true,
    };

    // Connection info resource
    const resources = listMcpResources(dispatcher, ctx);
    expect(resources.some((r) => r.uri === 'xopc://connection/info')).toBe(true);
    const infoRead = await readMcpResource('xopc://connection/info', dispatcher, ctx);
    const info = JSON.parse(infoRead.contents[0]!.text) as Record<string, unknown>;
    expect(info).toMatchObject({
      mode: 'standalone',
      projectScoped: true,
      projectIds: ['p1'],
    });

    // Compound project overview in 1 call
    const overview = (await dispatcher.call('xopc.projects.overview', { projectId: 'p1' }, ctx)) as {
      project: { id: string };
      counts: { milestones: number; updates: number };
      skippedSections?: string[];
    };
    expect(overview.project.id).toBe('p1');
    expect(overview.counts.milestones).toBe(1);
    expect(overview.counts.updates).toBe(1);
    expect(overview.skippedSections).toEqual(['tasks', 'notes']);

    // Expanded workspace search skips calendar_event under project-scoped grants with explicit reason
    const search = (await dispatcher.call(
      'xopc.workspace.search',
      { query: 'Demo', kinds: ['project', 'session', 'calendar_event'] },
      ctx,
    )) as { hits: Array<{ kind: string; id: string }>; skippedKinds?: Array<{ kind: string; reason: string }> };
    expect(search.hits.some((h) => h.kind === 'project' && h.id === 'p1')).toBe(true);
    expect(search.hits.some((h) => h.kind === 'session' && h.id === 's1')).toBe(true);
    expect(search.skippedKinds).toEqual([{ kind: 'calendar_event', reason: 'not_project_scoped' }]);

    // scope-guard fails closed on calendar_event and out-of-scope projects
    const guarded = filterMcpOutputForProjects(
      'xopc.workspace.search',
      {
        query: 'Demo',
        hits: [
          { kind: 'project', id: 'p1', title: 'Allowed' },
          { kind: 'project', id: 'p2', title: 'Forbidden' },
          { kind: 'calendar_event', id: 'cal-1', title: 'Private Dentist' },
        ],
      },
      ['p1'],
    ) as { hits: Array<{ kind: string; id: string }> };
    expect(guarded.hits).toEqual([{ kind: 'project', id: 'p1', title: 'Allowed' }]);

    // Standalone mode hides conversation-scoped tools & xopc://ui/a2ui-guide
    dispatcher.register(defineReadCapability({
      ...readPolicy,
      id: 'xopc.ui_surface.emit',
      description: 'Emit UI surface',
      input: z.object({}),
      output: z.record(z.string(), z.unknown()),
      execute: () => ({ ok: true }),
    }));
    dispatcher.exposeToMcp('xopc.ui_surface.emit', { scope: 'workspace.read', output: z.record(z.string(), z.unknown()) });
    const standaloneResources = listMcpResources(dispatcher, ctx);
    expect(standaloneResources.some((r) => r.uri === 'xopc://ui/a2ui-guide')).toBe(false);
    const standaloneInfo = JSON.parse((await readMcpResource('xopc://connection/info', dispatcher, ctx)).contents[0]!.text) as {
      grantedTools: string[];
    };
    expect(standaloneInfo.grantedTools).not.toContain('xopc_ui_surface_emit');
  });

  it('deduplicates error log incidents and classifies new vs ongoing with follow-up commands', () => {
    const fp1 = normalizeErrorFingerprint('Gateway', 'Request 123e4567-e89b-12d3-a456-426614174000 timed out after 5000ms');
    const fp2 = normalizeErrorFingerprint('Gateway', 'Request 999e4567-e89b-12d3-a456-426614174999 timed out after 8200ms');
    expect(fp1).toBe(fp2);

    const recent = [
      { timestamp: '2026-12-18T10:00:00.000Z', level: 'error' as const, module: 'Gateway', message: 'Request 123e4567-e89b-12d3-a456-426614174000 timed out after 5000ms' },
      { timestamp: '2026-12-18T10:05:00.000Z', level: 'error' as const, module: 'Gateway', message: 'Request 999e4567-e89b-12d3-a456-426614174999 timed out after 8200ms' },
      { timestamp: '2026-12-18T10:02:00.000Z', level: 'error' as const, module: 'Mcp:Bridge', message: 'Upstream 502 error' },
    ];
    const baseline = [
      { timestamp: '2026-12-15T10:00:00.000Z', level: 'error' as const, module: 'Mcp:Bridge', message: 'Upstream 502 error' },
    ];
    const groups = groupLogIncidents(recent, baseline);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ module: 'Gateway', status: 'new', recentCount: 2, baselineCount: 0 });
    expect(groups[0]!.nextCommand).toContain('xopc logs query --module Gateway');
    expect(groups[1]).toMatchObject({ module: 'Mcp:Bridge', status: 'ongoing', recentCount: 1, baselineCount: 1 });
  });

  it('bounds list_dir output with pagination and explicit truncation notice', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-listdir-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    for (let i = 0; i < 12; i++) {
      writeFileSync(join(dir, `file-${String(i).padStart(2, '0')}.txt`), 'x', 'utf8');
    }
    const tool = createListDirTool(dir);
    const res = await tool.execute('call-1', { path: '.', limit: 5, offset: 0 }) as {
      content: Array<{ text: string }>;
      details: { total?: number; truncated?: boolean; nextOffset?: number };
    };
    expect(res.details).toMatchObject({ total: 12, truncated: true, nextOffset: 5 });
    expect(res.content[0]!.text).toContain('Entries 1-5 of 12; continue with offset=5');

    // NaN limit/offset falls back cleanly without infinite pagination loop
    const nanRes = await tool.execute('call-2', { path: '.', limit: Number.NaN, offset: Number.NaN }) as {
      details: { total?: number; truncated?: boolean };
    };
    expect(nanRes.details).toMatchObject({ total: 12, truncated: false });
  });

  it('keeps xopc_use okText valid JSON when truncating oversized payloads', () => {
    const huge = { ok: true, payload: '😀'.repeat(30_000) };
    const result = okText({ mode: 'note', command: 'list', dryRun: false, result: huge });
    const parsed = JSON.parse(result.content[0]!.type === 'text' ? result.content[0]!.text : '{}') as Record<string, unknown>;
    expect(parsed).toMatchObject({ truncated: true });
    expect(typeof parsed.preview).toBe('string');
  });
});
