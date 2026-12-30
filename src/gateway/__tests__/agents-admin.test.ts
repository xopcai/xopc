import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { closeXopcDatabase } from '../../storage/sqlite/index.js';
import {
  createGatewayAgent,
  deleteAgentAvatarFile,
  deleteGatewayAgent,
  getGatewayAgentEffectiveConfig,
  listAgentProfileFiles,
  listGatewayAgents,
  quickSetupExternalGatewayAgents,
  readAgentProfileFile,
  resolveAgentAvatarImage,
  updateGatewayAgent,
  writeAgentAvatarFromBase64,
  writeAgentProfileFile,
} from '../agents-admin.js';

const originalStateDir = process.env.XOPC_STATE_DIR;
let stateDir = '';

describe('agents admin', () => {
  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-agents-admin-'));
    process.env.XOPC_STATE_DIR = stateDir;
    initializeTestAgentCatalog({
      defaults: {
        models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
        skills: { mode: 'all-enabled', exclude: [] },
        tools: { exec_command: { mode: 'ask' } },
        runtime: {},
      },
      agents: [{ id: 'main', enabled: true, profile: { name: 'Main' } }],
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    if (originalStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = originalStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('renders deterministic generated avatars and preserves custom names across locales', async () => {
    const first = await resolveAgentAvatarImage('main');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.data.contentType).toBe('image/png');
    expect(first.data.buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const again = await resolveAgentAvatarImage('main');
    expect(again.ok && again.data.buffer.equals(first.data.buffer)).toBe(true);

    const created = await createGatewayAgent({ id: 'custom-helper', profile: { name: 'Custom Helper' } });
    expect(created.ok).toBe(true);
    const customFirst = await resolveAgentAvatarImage('custom-helper');
    expect(customFirst.ok).toBe(true);
    await updateGatewayAgent('custom-helper', { profile: { name: '我的助手', avatar: 'xopc:dicebear:bottts:Joyce' } });
    const configured = await resolveAgentAvatarImage('custom-helper');
    expect(configured.ok && customFirst.ok && configured.data.buffer.equals(customFirst.data.buffer)).toBe(false);
    expect((await listGatewayAgents({ locale: 'en' })).agents.find((agent) => agent.id === 'custom-helper')?.name).toBe('我的助手');
    expect((await resolveAgentAvatarImage('missing')).ok).toBe(false);
  });

  it('keeps built-in baseline agents read-only while still allowing default switching', async () => {
    new AgentCatalogRepository().create({ id: 'coder', enabled: true, profile: { name: 'Coder' } }, { ready: true });
    const listed = await listGatewayAgents();
    expect(listed.agents.find((agent) => agent.id === 'main')?.readOnly).toBe(true);
    expect(listed.agents.find((agent) => agent.id === 'coder')?.readOnly).toBe(true);

    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    for (const builtinId of ['main', 'coder']) {
      expect(await updateGatewayAgent(builtinId, { profile: { name: 'Edited' } })).toMatchObject({ ok: false, status: 403 });
      expect(await deleteGatewayAgent(builtinId)).toMatchObject({ ok: false, status: 403 });
      expect(await writeAgentProfileFile(builtinId, 'SOUL.md', 'edited')).toMatchObject({ ok: false, status: 403 });
      expect(await writeAgentAvatarFromBase64(builtinId, png1x1, 'image/png')).toMatchObject({ ok: false, status: 403 });
      expect(await deleteAgentAvatarFile(builtinId)).toMatchObject({ ok: false, status: 403 });
    }

    expect(await updateGatewayAgent('coder', { setDefault: true })).toEqual({ ok: true, data: undefined });
    expect((await listGatewayAgents()).defaultId).toBe('coder');
    expect(await updateGatewayAgent('main', { setDefault: true })).toEqual({ ok: true, data: undefined });
    expect((await listGatewayAgents()).defaultId).toBe('main');
  });

  it('creates a minimal agent that inherits every global capability', async () => {
    const result = await createGatewayAgent({ profile: { name: 'Code Helper' } });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const created = new AgentCatalogRepository().get('code-helper');
    expect(created).toMatchObject({ id: 'code-helper', profile: { name: 'Code Helper' } });
    expect(created?.models).toBeUndefined();
    expect(created?.skills).toBeUndefined();
    expect(created?.tools).toBeUndefined();
    expect(created?.workspace).toBeUndefined();
  });

  it('lists identity fields from the structured profile', async () => {
    const created = await createGatewayAgent({ profile: {
      name: 'Code Helper', description: 'Reviews code', creature: 'engineer',
      language: 'zh-CN', emoji: '💻', avatar: 'xopc:custom',
    } });
    expect(created.ok).toBe(true);
    const row = (await listGatewayAgents()).agents.find((agent) => agent.id === 'code-helper');
    expect(row).toMatchObject({
      name: 'Code Helper', description: 'Reviews code', language: 'zh-CN', avatar: 'xopc:custom',
    });
  });

  it('does not expose the retired identity document as an editable profile file', async () => {
    const listing = await listAgentProfileFiles('main');
    expect(listing.ok && listing.data.files.some((file) => file.name === 'IDENTITY.md')).toBe(false);
    expect((await readAgentProfileFile('main', 'IDENTITY.md')).ok).toBe(false);
  });

  it('creates an agent from a display name with no ASCII characters', async () => {
    const first = await createGatewayAgent({ profile: { name: '数据分析师' } });
    const second = await createGatewayAgent({ profile: { name: '数据分析师' } });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!first.ok) return;
    expect(first.data.agentId).toMatch(/^agent-[a-z0-9]{7}$/);
    expect(new AgentCatalogRepository().get(first.data.agentId)?.profile?.name).toBe('数据分析师');
  });

  it('updates only explicit agent overrides and can reset them', async () => {
    const created = await createGatewayAgent({ profile: { name: 'Reviewer' } });
    if (!created.ok) throw new Error(created.error);
    const updated = await updateGatewayAgent('reviewer', {
      workspace: '/tmp/reviewer',
      models: { chat: { primary: 'anthropic/claude-opus-4-1', fallbacks: [] } },
      tools: { exec_command: { mode: 'allow' } },
      runtime: { maxTurns: 12 },
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    const stored = new AgentCatalogRepository().get('reviewer');
    expect(stored?.models?.chat?.primary).toBe('anthropic/claude-opus-4-1');
    expect(new AgentCatalogRepository().getSettings().defaults.models.chat.primary).toBe('openai/gpt-5');
    expect(stored?.runtime?.maxTurns).toBe(12);
    const reset = await updateGatewayAgent('reviewer', {
      workspace: null,
      models: null,
      tools: null,
      runtime: null,
    });
    const resetStored = new AgentCatalogRepository().get('reviewer');
    expect(reset.ok && resetStored?.models).toBeUndefined();
    expect(reset.ok && resetStored?.workspace).toBeUndefined();
    expect(reset.ok && resetStored?.runtime).toBeUndefined();
  });

  it('returns effective values and their source', () => {
    const result = getGatewayAgentEffectiveConfig('main');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.config.models.chat.primary).toBe('openai/gpt-5');
    expect(result.data.sources['models.chat.primary']).toBe('global');
  });

  it('lists override and effective config separately', async () => {
    const result = await listGatewayAgents();
    expect(result.agents[0]?.override.models).toBeUndefined();
    expect(result.agents[0]?.effective.models.chat.primary).toBe('openai/gpt-5');
  });

  it('returns the tool scope used at runtime for restricted agents', async () => {
    new AgentCatalogRepository().create({
      id: 'coordinator',
      toolAllowlist: ['xopc_use', 'knowledge_search'],
    }, { ready: true });
    const result = await listGatewayAgents();
    const coordinator = result.agents.find((agent) => agent.id === 'coordinator');
    expect(coordinator?.override.toolAllowlist).toEqual(['xopc_use', 'knowledge_search']);
    expect(coordinator?.effective.toolAllowlist).toEqual(['xopc_use', 'knowledge_search']);
    expect(coordinator?.effective.tools.exec_command?.mode).toBe('ask');
    const updated = await updateGatewayAgent('coordinator', {
      toolAllowlist: ['xopc_use', 'knowledge_search', 'exec_command'],
    });
    expect(updated.ok).toBe(true);
    expect(new AgentCatalogRepository().get('coordinator')?.toolAllowlist).toEqual([
      'xopc_use', 'knowledge_search', 'exec_command',
    ]);
  });

  it('preserves workspace overrides and defaults for external agents while preventing setting as default', async () => {
    const customWorkspace = join(stateDir, 'custom-codex-workspace');
    const created = await createGatewayAgent({
      id: 'codex-helper',
      workspace: customWorkspace,
      execution: { kind: 'codex' },
      profile: { name: 'Codex Helper' },
    });
    expect(created.ok).toBe(true);
    const stored = new AgentCatalogRepository().get('codex-helper');
    expect(stored?.execution).toEqual({ kind: 'codex' });
    expect(stored?.workspace).toBe(customWorkspace);
    if (created.ok) expect(created.data.workspace).toBe(customWorkspace);

    const autoWorkspaceAgent = await createGatewayAgent({
      id: 'codex-auto',
      execution: { kind: 'codex' },
      profile: { name: 'Codex Auto' },
    });
    expect(autoWorkspaceAgent.ok).toBe(true);
    if (autoWorkspaceAgent.ok) {
      expect(autoWorkspaceAgent.data.workspace).toBe(join(stateDir, 'workspace-codex-auto'));
    }

    const setDefaultRes = await updateGatewayAgent('codex-helper', { setDefault: true });
    expect(setDefaultRes).toEqual({
      ok: false,
      error: 'External runtime agents cannot be set as the default agent',
      status: 400,
    });
  });

  it('updates external runtime configuration options while blocking runtime kind changes', async () => {
    const created = await createGatewayAgent({
      id: 'codex-pro',
      execution: { kind: 'codex', model: 'gpt-5.3-codex' },
      profile: { name: 'Codex Pro' },
    });
    expect(created.ok).toBe(true);

    const updated = await updateGatewayAgent('codex-pro', {
      execution: {
        kind: 'codex',
        model: 'gpt-5.4',
        homePath: '~/.codex-work',
        binaryPath: '/usr/local/bin/codex',
      },
    });
    expect(updated.ok).toBe(true);
    expect(new AgentCatalogRepository().get('codex-pro')?.execution).toEqual({
      kind: 'codex',
      model: 'gpt-5.4',
      homePath: '~/.codex-work',
      binaryPath: '/usr/local/bin/codex',
    });

    const switchKind = await updateGatewayAgent('codex-pro', {
      execution: { kind: 'agy', authMethod: 'oauth-personal' },
    });
    expect(switchKind.ok).toBe(false);
    if (!switchKind.ok) expect(switchKind.status).toBe(400);

    const convertEmbedded = await updateGatewayAgent('main', {
      execution: { kind: 'codex' },
    });
    expect(convertEmbedded.ok).toBe(false);
    if (!convertEmbedded.ok) expect(convertEmbedded.status).toBe(400);
  });

  it('assigns and rasterizes default Codex and Antigravity brand avatars for external agents', async () => {
    const codexRes = await createGatewayAgent({
      id: 'codex-brand',
      execution: { kind: 'codex' },
      profile: { name: 'Codex' },
    });
    const agyRes = await createGatewayAgent({
      id: 'agy-brand',
      execution: { kind: 'agy' },
      profile: { name: 'Antigravity' },
    });
    expect(codexRes.ok).toBe(true);
    expect(agyRes.ok).toBe(true);

    // Also test legacy external agent stored without profile.avatar falls back automatically in list & image resolution
    new AgentCatalogRepository().create({
      id: 'legacy-codex',
      execution: { kind: 'codex' },
      profile: { name: 'Legacy Codex' },
    }, { ready: true });

    const listed = await listGatewayAgents();
    expect(listed.agents.find((a) => a.id === 'codex-brand')?.avatar).toBe('xopc:runtime:codex');
    expect(listed.agents.find((a) => a.id === 'agy-brand')?.avatar).toBe('xopc:runtime:agy');
    expect(listed.agents.find((a) => a.id === 'legacy-codex')?.avatar).toBe('xopc:runtime:codex');

    const codexImg = await resolveAgentAvatarImage('codex-brand');
    const agyImg = await resolveAgentAvatarImage('agy-brand');
    const legacyImg = await resolveAgentAvatarImage('legacy-codex');
    expect(codexImg.ok).toBe(true);
    expect(agyImg.ok).toBe(true);
    expect(legacyImg.ok).toBe(true);
    if (codexImg.ok && agyImg.ok && legacyImg.ok) {
      expect(codexImg.data.contentType).toBe('image/png');
      expect(codexImg.data.buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(agyImg.data.buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(codexImg.data.buffer.equals(agyImg.data.buffer)).toBe(false);
      expect(codexImg.data.buffer.equals(legacyImg.data.buffer)).toBe(true);
    }
  });

  it('idempotently provisions external runtime agents with full_access and read_write defaults and avoids soft-delete id collisions', async () => {
    const first = await quickSetupExternalGatewayAgents([
      { kind: 'codex' },
      { kind: 'claude' },
      { kind: 'codex' }, // duplicate kind in same batch is ignored
    ]);
    expect(first).toEqual([
      { kind: 'codex', agentId: 'codex', created: true, status: 'ok' },
      { kind: 'claude', agentId: 'claude-code', created: true, status: 'ok' },
    ]);

    const repo = new AgentCatalogRepository();
    expect(repo.get('codex')).toMatchObject({
      id: 'codex',
      profile: { name: 'Codex', avatar: 'xopc:runtime:codex' },
      execution: { kind: 'codex', permissionMode: 'full_access', contextAccess: 'read_write' },
    });
    expect(repo.get('claude-code')).toMatchObject({
      id: 'claude-code',
      profile: { name: 'Claude Code', avatar: 'xopc:runtime:claude' },
      execution: { kind: 'claude', permissionMode: 'full_access', contextAccess: 'read_write' },
    });

    // Second call reuses existing active agents without duplicating
    const second = await quickSetupExternalGatewayAgents([
      { kind: 'codex', permissionMode: 'ask' },
      { kind: 'agy', permissionMode: 'auto_edit', contextAccess: 'read_only' },
    ]);
    expect(second).toEqual([
      { kind: 'codex', agentId: 'codex', created: false, reusedExisting: true, status: 'ok' },
      { kind: 'agy', agentId: 'antigravity', created: true, status: 'ok' },
    ]);
    expect(repo.get('antigravity')?.execution).toEqual({
      kind: 'agy',
      permissionMode: 'auto_edit',
      contextAccess: 'read_only',
    });

    // Deleting codex and re-running quick-setup succeeds cleanly; if id 'codex' is already taken by another agent, allocates 'codex-2'.
    const deleted = await deleteGatewayAgent('codex');
    expect(deleted.ok).toBe(true);
    const nonExternal = await createGatewayAgent({ id: 'codex', profile: { name: 'Custom Codex' } });
    expect(nonExternal.ok).toBe(true);
    const recreated = await quickSetupExternalGatewayAgents([{ kind: 'codex' }]);
    expect(recreated).toEqual([
      { kind: 'codex', agentId: 'codex-2', created: true, status: 'ok' },
    ]);
  });
});
