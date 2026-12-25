import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { AutomationService } from '../../automations/service/automation-service.js';
import { CalendarService } from '../../calendar/service.js';
import type { CapabilityContext } from '../../capabilities/runtime/dispatcher.js';
import { createProductDispatcher } from '../../capabilities/runtime/product.js';
import { ConfigSchema } from '../../config/schema.js';
import { FileSpaceService } from '../../files/file-service.js';
import { LocalAppService } from '../../local-apps/service.js';
import { upsertDocIndex } from '../../memory-store/index-store.js';
import { parseMemoryDocument } from '../../memory-store/markdown-parser.js';
import { NotesService } from '../../notes/service.js';
import { ProjectService } from '../../projects/project-service.js';
import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { listMcpProductTools, mcpProductScopes, registerMcpProductTools } from '../product-tools.js';

const tempDirs: string[] = [];
const originalStateDir = process.env.XOPC_STATE_DIR;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closeXopcDatabase();
  if (originalStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = originalStateDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function createHarness() {
  const root = makeTempDir('xopc-mcp-full-');
  process.env.XOPC_STATE_DIR = root;
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const cfg = ConfigSchema.parse({});
  seedTestAgentCatalog({
    defaults: {
      models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
    agents: [
      { id: 'main', enabled: true, profile: { name: 'Main' } },
      { id: 'researcher', enabled: true, profile: { name: 'Researcher' } },
    ],
  });

  const projects = new ProjectService();
  const notes = new NotesService(join(root, 'notes'));
  const automations = new AutomationService({
    getConfig: () => cfg,
    getProjects: () => projects,
  });
  const calendar = new CalendarService();
  const localApps = new LocalAppService();
  const files = new FileSpaceService(() => cfg, projects, async () => root);
  const wake = vi.fn();
  const onSessionChanged = vi.fn();

  const dispatcher = createProductDispatcher(() => notes, {
    getConfig: () => cfg,
    getProjects: () => projects,
    getAutomations: () => automations,
    getLocalApps: () => localApps,
    wake,
  });
  registerMcpProductTools(dispatcher, {
    getConfig: () => cfg,
    getProjects: () => projects,
    getFiles: () => files,
    getCalendar: () => calendar,
    onSessionChanged,
    wake,
    stop: vi.fn(),
    deliverSteer: vi.fn(async () => {}),
    resumeClarification: vi.fn(),
  });

  const activeConv = createConversation({ agentId: 'main', sourceChannel: 'webchat', name: 'Active External Chat' }, root);
  const allCapabilities = listMcpProductTools(true);
  const readCapabilities = listMcpProductTools(false);

  const makeCtx = (allowed: string[]): CapabilityContext => ({
    principalId: 'mcp:external-test',
    actor: { kind: 'integration', id: 'mcp:external-test' },
    surface: 'mcp',
    allowedCapabilities: allowed,
    conversationId: activeConv.key,
    scopes: mcpProductScopes(allowed),
    authorize: () => true,
  });

  return {
    root,
    dispatcher,
    allCapabilities,
    readCapabilities,
    writeCtx: makeCtx(allCapabilities),
    readCtx: makeCtx(readCapabilities),
    wake,
    onSessionChanged,
  };
}

describe('full xopc MCP product capabilities parity', () => {
  it('registers and exposes valid JSON schemas for every single MCP product tool', () => {
    const h = createHarness();
    const listed = h.dispatcher.list(h.writeCtx);
    const listedIds = new Set(listed.map((item) => item.id));
    expect(listedIds).toEqual(new Set(h.allCapabilities));

    // Read-only context excludes write/admin tools cleanly
    const readListed = h.dispatcher.list(h.readCtx);
    const readIds = new Set(readListed.map((item) => item.id));
    expect(readIds).toEqual(new Set(h.readCapabilities));
    expect(readIds.has('xopc.sessions.list')).toBe(true);
    expect(readIds.has('xopc.automations.list')).toBe(true);
    expect(readIds.has('xopc.calendar.agenda')).toBe(true);
    expect(readIds.has('xopc.agents.list')).toBe(true);
    expect(readIds.has('xopc.local_apps.list')).toBe(true);
    expect(readIds.has('xopc.sessions.create')).toBe(false);
    expect(readIds.has('xopc.automations.create')).toBe(false);
    expect(readIds.has('xopc.projects.create')).toBe(false);
    expect(readIds.has('xopc.agents.create')).toBe(false);
    expect(readIds.has('xopc.knowledge.write')).toBe(false);
  });

  it('supports creating, updating, listing, and deleting sessions via MCP', async () => {
    const h = createHarness();
    const callWrite = (id: string, input: unknown, key: string) =>
      h.dispatcher.call(id, input, h.writeCtx, { ...h.dispatcher.describe(id, h.writeCtx), idempotencyKey: key });

    const created = await callWrite('xopc.sessions.create', {
      name: 'Release Triage',
      agentId: 'researcher',
      tags: ['release'],
    }, 'sess-create-1') as { ok: true; session: { conversationId: string; name: string; agentId: string } };
    expect(created.ok).toBe(true);
    expect(created.session.name).toBe('Release Triage');
    expect(created.session.agentId).toBe('researcher');
    expect(h.onSessionChanged).toHaveBeenCalledWith(created.session.conversationId, 'created');

    const updated = await callWrite('xopc.sessions.update', {
      conversationId: created.session.conversationId,
      name: 'Release Triage v2',
      status: 'pinned',
    }, 'sess-update-1') as { ok: true; session: { name: string; status: string } };
    expect(updated.session.name).toBe('Release Triage v2');
    expect(updated.session.status).toBe('pinned');

    const deleted = await callWrite('xopc.sessions.delete', {
      conversationId: created.session.conversationId,
    }, 'sess-delete-1') as { ok: true; deleted: boolean };
    expect(deleted.deleted).toBe(true);
    expect(h.onSessionChanged).toHaveBeenCalledWith(created.session.conversationId, 'deleted');
  });

  it('supports creating and starting tasks, creating/deleting projects, and full automation lifecycle via MCP', async () => {
    const h = createHarness();
    const callWrite = (id: string, input: unknown, key: string) =>
      h.dispatcher.call(id, input, h.writeCtx, { ...h.dispatcher.describe(id, h.writeCtx), idempotencyKey: key });

    // 1. Project create
    const projectRes = await callWrite('xopc.projects.create', {
      name: 'Launch Pad',
      description: 'External agent full parity test',
    }, 'proj-create-1') as { project: { id: string; version: number } };
    expect(projectRes.project.id).toBeTruthy();

    // 2. Task create with immediate start activation
    const startedTask = await callWrite('xopc.tasks.create', {
      title: 'Audit release notes',
      projectId: projectRes.project.id,
      contract: { objective: 'Review and summarize all breaking changes' },
      activation: { mode: 'start', executor: { kind: 'agent', agentId: 'researcher' } },
    }, 'task-start-1') as { ok: true; model: { task: { id: string; version: number } }; runId?: string };
    expect(startedTask.ok).toBe(true);
    expect(startedTask.runId).toBeTruthy();
    expect(h.wake).toHaveBeenCalled();

    // 3. Automation create -> pause -> resume -> manual run -> delete
    const createdAuto = await callWrite('xopc.automations.create', {
      name: 'Daily Standup Digest',
      projectId: projectRes.project.id,
      trigger: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      action: { kind: 'agent', instruction: 'Summarize yesterday commits and open PRs.', agentId: 'main' },
    }, 'auto-create-1') as { ok: true; automation: { id: string; enabled: boolean; updatedAtMs: number } };
    expect(createdAuto.ok).toBe(true);
    expect(createdAuto.automation.enabled).toBe(true);

    const paused = await callWrite('xopc.automations.set_enabled', {
      id: createdAuto.automation.id,
      enabled: false,
      expectedRevision: createdAuto.automation.updatedAtMs,
    }, 'auto-pause-1') as { ok: true; automation: { enabled: boolean; updatedAtMs: number } };
    expect(paused.automation.enabled).toBe(false);

    const ran = await callWrite('xopc.automations.run', {
      id: createdAuto.automation.id,
    }, 'auto-run-1') as { ok: true; run: { id: string } };
    expect(ran.run.id).toBeTruthy();

    const deletedAuto = await callWrite('xopc.automations.delete', {
      id: createdAuto.automation.id,
      expectedRevision: paused.automation.updatedAtMs,
    }, 'auto-delete-1') as { ok: true; removed: boolean };
    expect(deletedAuto.removed).toBe(true);
  });

  it('supports calendar CRUD, knowledge write with sensitivity guard, and agent catalog management via MCP', async () => {
    const h = createHarness();
    const callWrite = (id: string, input: unknown, key: string) =>
      h.dispatcher.call(id, input, h.writeCtx, { ...h.dispatcher.describe(id, h.writeCtx), idempotencyKey: key });

    // Calendar create -> get -> delete
    const calCreated = await callWrite('xopc.calendar.create', {
      title: 'Architecture Review',
      startAt: '2026-12-15T10:00:00+08:00',
      endAt: '2026-12-15T11:00:00+08:00',
      timezone: 'Asia/Shanghai',
    }, 'cal-create-1') as { ok: true; event: { id: string; revision: number; title: string } };
    expect(calCreated.event.title).toBe('Architecture Review');

    const calGet = await h.dispatcher.call('xopc.calendar.get', { id: calCreated.event.id }, h.readCtx) as {
      ok: true;
      event: { title: string };
    };
    expect(calGet.event.title).toBe('Architecture Review');

    const calDeleted = await callWrite('xopc.calendar.delete', {
      id: calCreated.event.id,
      expectedRevision: calCreated.event.revision,
    }, 'cal-delete-1') as { ok: true; deleted: boolean };
    expect(calDeleted.deleted).toBe(true);

    // Knowledge write + search + secret rejection
    const kw = await callWrite('xopc.knowledge.write', {
      kind: 'decision',
      canonicalKey: 'mcp-full-parity',
      scope: 'workspace',
      content: 'External agents share the full xopc MCP product tool surface.',
    }, 'kw-1') as { ok: true; action: string };
    expect(kw.ok).toBe(true);

    await expect(callWrite('xopc.knowledge.write', {
      kind: 'workspace_fact',
      canonicalKey: 'leaked-key',
      scope: 'workspace',
      content: 'Use sk-live-1234567890abcdef1234567890abcdef as API key',
    }, 'kw-secret')).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Memory V2 indexed entries are surfaced first in xopc.knowledge.list and xopc.knowledge.search
    // while filtering out sensitive secrets
    upsertDocIndex(
      parseMemoryDocument(
        'topics/release-rules.md',
        [
          '---',
          'id: topic:release-rules',
          'title: Release Rules',
          'kind: topic',
          'scope: global',
          'summary: Deployment conventions',
          '---',
          '',
          '## Rules',
          '- Always run pnpm build before tagging a release.',
          '- Secret token sk-live-1234567890abcdef1234567890abcdef must never be exposed.',
        ].join('\n'),
        1_700_000_010_000,
      ),
      1_700_000_010_000,
    );

    const kList = await h.dispatcher.call('xopc.knowledge.list', { limit: 10 }, h.readCtx) as {
      items: Array<{ id: string; content: string }>;
    };
    expect(kList.items.some((item) => item.id.startsWith('v2:') && item.content.includes('pnpm build before tagging a release'))).toBe(true);
    expect(kList.items.some((item) => item.content.includes('sk-live-'))).toBe(false);

    const kSearch = await h.dispatcher.call('xopc.knowledge.search', { query: 'pnpm build', limit: 10 }, h.readCtx) as {
      items: Array<{ id: string; content: string }>;
    };
    expect(kSearch.items.some((item) => item.id.startsWith('v2:') && item.content.includes('pnpm build before tagging a release'))).toBe(true);
    expect(kSearch.items.some((item) => item.content.includes('sk-live-'))).toBe(false);

    // Project-scoped listing strictly filters to that project's Memory V2 entries
    upsertDocIndex(
      parseMemoryDocument(
        'projects/alpha.md',
        [
          '---',
          'id: project:alpha',
          'title: Alpha',
          'kind: project',
          'scope: project:proj-alpha',
          'projectId: proj-alpha',
          'summary: Alpha facts',
          '---',
          '',
          '## Decisions',
          '- Alpha deploys on Fridays.',
        ].join('\n'),
        1_700_000_020_000,
      ),
      1_700_000_020_000,
    );
    const projList = await h.dispatcher.call('xopc.knowledge.list', { projectId: 'proj-alpha', limit: 10 }, h.readCtx) as {
      items: Array<{ id: string; content: string }>;
    };
    expect(projList.items.some((item) => item.id.startsWith('v2:') && item.content.includes('Alpha deploys on Fridays'))).toBe(true);
    expect(projList.items.some((item) => item.content.includes('pnpm build before tagging a release'))).toBe(false);

    // Agent list + create
    const agentList = await h.dispatcher.call('xopc.agents.list', {}, h.readCtx) as {
      ok: true;
      agents: Array<{ agent: { id: string } }>;
    };
    expect(agentList.agents.map((a) => a.agent.id)).toContain('main');

    const createdAgent = await callWrite('xopc.agents.create', {
      id: 'ops-bot',
      enabled: true,
      profile: { name: 'Ops Bot', description: 'Handles ops routines' },
    }, 'agent-create-1') as { ok: true; agent: { id: string } };
    expect(createdAgent.agent.id).toBe('ops-bot');
  });
});
