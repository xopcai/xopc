import { authorizeExternalMcpConnection, resolveXopcCliServeCommand } from '../mcp-bridge.js';
import { setSessionInteractionPolicy } from '../../session/interaction-policy.js';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { CapabilityDispatcher } from '../../../capabilities/runtime/dispatcher.js';
import { ConfigSchema } from '../../../config/schema.js';
import { authenticateMcpConnection } from '../../../mcp/connection-grants.js';
import { listMcpProductTools } from '../../../mcp/product-tools.js';
import { mcpSessionTools, registerSessionTools } from '../../../mcp/session-tools.js';
import { createMcpProjectScopeAuthorizer, filterMcpOutputForProjects } from '../../../mcp/scope-guard.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { createCollaborationRule } from '../../../storage/sqlite/collaboration-rule-repository.js';
import { updateSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { appendTranscriptEntry } from '../../../storage/sqlite/transcript-repository.js';
import { applyUserProfilePatch, createUserGoal } from '../../../user-model/index.js';
import {
  buildExternalWarmContextBrief,
  disposeAllPooledExternalSessions,
  resolveExternalTurnMcpContext,
  revokeAllExternalSessionMcpGrants,
  runExternalProjectTurn,
  setActiveExternalMcpGatewayPort,
} from '../index.js';

const tempDirs: string[] = [];
const originalStateDir = process.env.XOPC_STATE_DIR;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  setActiveExternalMcpGatewayPort(undefined);
  revokeAllExternalSessionMcpGrants();
  await disposeAllPooledExternalSessions(true);
  closeXopcDatabase();
  if (originalStateDir === undefined) delete process.env.XOPC_STATE_DIR;
  else process.env.XOPC_STATE_DIR = originalStateDir;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

it('exposes xopc.sessions.{list,search,read} via MCP with FTS5 search and project-scope isolation', async () => {
  const root = makeTempDir('xopc-mcp-sessions-');
  openXopcDatabase({ path: join(root, 'xopc.db') });

  const projects = new ProjectStore();
  const projA = projects.create({ name: 'Alpha', workspaceRoot: root });
  const projB = projects.create({ name: 'Beta', workspaceRoot: root });

  const convA = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: projA.id, name: 'Migration Plan' }, root);
  const convB = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: projB.id, name: 'Other Project' }, root);
  const hidden = createConversation({
    agentId: 'main',
    projectId: projA.id,
    name: 'Hidden',
    hiddenFromSessionList: true,
    customData: { keepHiddenFromSessionList: true },
  }, root);

  appendTranscriptEntry(convA.key, {
    role: 'user',
    content: 'We decided to use SQLite WAL mode for checkpoint storage.',
    timestamp: Date.now(),
  });
  appendTranscriptEntry(convA.key, {
    role: 'assistant',
    content: [{ type: 'text', text: 'Confirmed: SQLite WAL mode keeps checkpoint writes safe.' }],
    api: 'openai-completions',
    provider: 'openai',
    model: 'gpt-4o-mini',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
    timestamp: Date.now(),
  });
  appendTranscriptEntry(convB.key, {
    role: 'user',
    content: 'SQLite WAL mode mentioned in Beta project.',
    timestamp: Date.now(),
  });
  appendTranscriptEntry(hidden.key, {
    role: 'user',
    content: 'Secret hidden SQLite WAL note.',
    timestamp: Date.now(),
  });

  const temporary = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: projA.id, name: 'Private temporary' }, root);
  updateSessionConfig(temporary.key, { userContextMode: 'temporary' }, root);
  appendTranscriptEntry(temporary.key, { role: 'user', content: 'Private SQLite WAL temporary', timestamp: Date.now() });
  const sessionOnly = createConversation({ agentId: 'main', sourceChannel: 'webchat', projectId: projA.id, name: 'Private session-only' }, root);
  appendTranscriptEntry(sessionOnly.key, { role: 'user', content: 'Use the SQLite WAL decision only in this session.', timestamp: Date.now() });

  const dispatcher = new CapabilityDispatcher();
  registerSessionTools(dispatcher, () => ConfigSchema.parse({}));
  for (const [id, spec] of Object.entries(mcpSessionTools)) {
    dispatcher.exposeToMcp(id, spec);
  }

  const ctx = {
    principalId: 'mcp:test',
    actor: { kind: 'agent' as const, id: 'external' },
    surface: 'mcp' as const,
    scopes: ['workspace.read' as const],
    authorize: () => true,
  };

  // List excludes hidden sessions
  const listed = await dispatcher.call('xopc.sessions.list', { limit: 20 }, ctx) as {
    items: Array<{ conversationId: string; projectId?: string }>;
  };
  expect(listed.items.map((i) => i.conversationId)).toContain(convA.key);
  expect(listed.items.map((i) => i.conversationId)).toContain(convB.key);
  expect(listed.items.map((i) => i.conversationId)).not.toContain(hidden.key);
  expect(listed.items.map((i) => i.conversationId)).not.toContain(temporary.key);
  expect(listed.items.map((i) => i.conversationId)).not.toContain(sessionOnly.key);

  // Search finds via FTS5 and filters cleanly with project scope
  const searched = await dispatcher.call('xopc.sessions.search', { query: 'SQLite WAL' }, ctx) as {
    query: string;
    items: Array<{ conversationId: string; projectId?: string; snippet?: string }>;
  };
  expect(searched.items.map((i) => i.conversationId)).toContain(convA.key);
  expect(searched.items.map((i) => i.conversationId)).not.toContain(hidden.key);
  expect(searched.items.map((i) => i.conversationId)).not.toContain(temporary.key);
  expect(searched.items.map((i) => i.conversationId)).not.toContain(sessionOnly.key);
  await expect(dispatcher.call('xopc.sessions.read', { conversationId: temporary.key }, ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(dispatcher.call('xopc.sessions.read', { conversationId: sessionOnly.key }, ctx)).rejects.toMatchObject({ code: 'NOT_FOUND' });

  const filtered = filterMcpOutputForProjects('xopc.sessions.search', searched, [projA.id]) as typeof searched;
  expect(filtered.items.map((i) => i.conversationId)).toEqual([convA.key]);

  // Project scope authorizer blocks reading sessions from other projects
  const authorize = createMcpProjectScopeAuthorizer(
    ['xopc.sessions.list', 'xopc.sessions.search', 'xopc.sessions.read'],
    [projA.id],
  );
  expect(await authorize('xopc.sessions.read', { conversationId: convA.key })).toBe(true);
  expect(await authorize('xopc.sessions.read', { conversationId: convB.key })).toBe(false);

  // Read returns clean messages
  const read = await dispatcher.call('xopc.sessions.read', { conversationId: convA.key }, ctx) as {
    conversationId: string;
    messages: Array<{ role: string; text: string }>;
  };
  expect(read.messages).toEqual([
    expect.objectContaining({ role: 'user', text: 'We decided to use SQLite WAL mode for checkpoint storage.' }),
    expect.objectContaining({ role: 'assistant', text: 'Confirmed: SQLite WAL mode keeps checkpoint writes safe.' }),
  ]);
}, 15_000);

it('auto-mounts scoped built-in xopc MCP server by contextAccess tier and revokes grants cleanly', () => {
  const root = makeTempDir('xopc-mcp-automount-');
  process.env.XOPC_STATE_DIR = root;
  openXopcDatabase({ path: join(root, 'xopc.db') });

  const cfg = ConfigSchema.parse({});
  const project = new ProjectStore().create({ name: 'Atlas', workspaceRoot: root });
  const conv = createConversation({ agentId: 'codex-1', projectId: project.id, sourceChannel: 'webchat' }, root);

  seedTestAgentCatalog({
    defaults: { models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} }, skills: { mode: 'all-enabled', exclude: [] }, tools: {}, runtime: {} },
    agents: [{ id: 'codex-1', enabled: true, execution: { kind: 'codex', contextAccess: 'read_write' }, profile: { name: 'Codex' } }],
  });

  // Off & brief_only do not mount built-in xopc MCP
  expect(resolveExternalTurnMcpContext({
    workspaceDir: root,
    agentId: 'codex-1',
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'off',
    gatewayPort: 18790,
    cfg,
  }).builtInMounted).toBe(false);

  expect(resolveExternalTurnMcpContext({
    workspaceDir: root,
    agentId: 'codex-1',
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'brief_only',
    gatewayPort: 18790,
    cfg,
  }).builtInMounted).toBe(false);

  // Omitting contextAccess defaults to read_write
  const defaultMounted = resolveExternalTurnMcpContext({
    workspaceDir: root,
    agentId: 'codex-1',
    conversationId: conv.key,
    projectId: project.id,
    gatewayPort: 18790,
    cfg,
  });
  expect(defaultMounted.builtInMounted).toBe(true);
  const defaultSpec = defaultMounted.servers.find((s) => s.name === 'xopc');
  const defaultToken = defaultSpec?.transport === 'stdio' ? defaultSpec.env?.XOPC_MCP_TOKEN : undefined;
  expect(defaultToken).toBeTruthy();
  expect(authenticateMcpConnection(defaultToken!)?.capabilityIds).toContain('xopc.notes.create');

  // read_only mounts built-in xopc stdio MCP with all read-only capabilities and no projectIds restriction
  const readOnly = resolveExternalTurnMcpContext({
    workspaceDir: root,
    agentId: 'codex-1',
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_only',
    gatewayPort: 18790,
    cfg,
  });
  expect(readOnly.builtInMounted).toBe(true);
  const xopcSpec = readOnly.servers.find((s) => s.name === 'xopc');
  expect(xopcSpec?.transport).toBe('stdio');
  const token = xopcSpec?.transport === 'stdio' ? xopcSpec.env?.XOPC_MCP_TOKEN : undefined;
  expect(token).toMatch(/^xopc_mcp_/);

  const auth = authenticateMcpConnection(token!);
  expect(auth?.projectIds).toBeUndefined();
  expect(auth?.capabilityIds).toContain('xopc.user_context.profile');
  expect(auth?.capabilityIds).toContain('xopc.knowledge.search');
  expect(auth?.capabilityIds).toContain('xopc.sessions.search');
  expect(auth?.capabilityIds).toContain('xopc.notes.list');
  expect(auth?.capabilityIds).toContain('xopc.notes.history');
  expect(auth?.capabilityIds).toContain('xopc.agent_runs.agents');
  expect(auth?.capabilityIds).toContain('xopc.automations.list');
  expect(auth?.capabilityIds).toContain('xopc.calendar.agenda');
  expect(auth?.capabilityIds).toContain('xopc.agents.list');
  expect(auth?.capabilityIds).toContain('xopc.local_apps.list');
  expect(auth?.capabilityIds).not.toContain('xopc.notes.create');
  expect(auth?.capabilityIds).not.toContain('xopc.projects.create');
  expect(auth?.capabilityIds).not.toContain('xopc.sessions.create');
  expect(auth?.capabilityIds).not.toContain('xopc.automations.create');
  expect(auth?.capabilityIds).not.toContain('xopc.calendar.create');
  expect(auth?.capabilityIds).not.toContain('xopc.knowledge.write');
  expect(auth?.capabilityIds).not.toContain('xopc.agent_runs.start');
  expect(auth?.capabilityIds).not.toContain('xopc.automations.draft');

  // read_write upgrades the grant to include ALL MCP product capabilities and revokes old token
  const readWrite = resolveExternalTurnMcpContext({
    workspaceDir: root,
    agentId: 'codex-1',
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_write',
    gatewayPort: 18790,
    cfg,
  });
  const writeSpec = readWrite.servers.find((s) => s.name === 'xopc');
  const writeToken = writeSpec?.transport === 'stdio' ? writeSpec.env?.XOPC_MCP_TOKEN : undefined;
  expect(writeToken).toBeTruthy();
  expect(writeToken).not.toBe(token);
  expect(authenticateMcpConnection(token!)).toBeNull();
  const writeAuth = authenticateMcpConnection(writeToken!);
  expect(writeAuth?.projectIds).toBeUndefined();
  expect(new Set(writeAuth?.capabilityIds)).toEqual(new Set(listMcpProductTools(true, { includeAdmin: false })));
  expect(writeAuth?.capabilityIds).toContain('xopc.sessions.create');
  expect(writeAuth?.capabilityIds).toContain('xopc.projects.create');
  expect(writeAuth?.capabilityIds).toContain('xopc.projects.delete');
  expect(writeAuth?.capabilityIds).toContain('xopc.notes.create');
  expect(writeAuth?.capabilityIds).toContain('xopc.tasks.create');
  expect(writeAuth?.capabilityIds).toContain('xopc.tasks.command');
  expect(writeAuth?.capabilityIds).toContain('xopc.automations.create');
  expect(writeAuth?.capabilityIds).toContain('xopc.automations.set_enabled');
  expect(writeAuth?.capabilityIds).toContain('xopc.automations.run');
  expect(writeAuth?.capabilityIds).toContain('xopc.calendar.create');
  // gateway.admin capabilities are excluded by default from hosted external sessions
  expect(writeAuth?.capabilityIds).not.toContain('xopc.agents.create');
  expect(writeAuth?.capabilityIds).not.toContain('xopc.local_apps.record_acceptance');
  expect(writeAuth?.capabilityIds).toContain('xopc.knowledge.write');
  expect(writeAuth?.capabilityIds).toContain('xopc.agent_runs.start');
  expect(writeAuth?.capabilityIds).toContain('xopc.automations.draft');
  expect(authorizeExternalMcpConnection(writeAuth!.connectionId, cfg)).toBe(conv.key);
  updateSessionConfig(conv.key, { userContextMode: 'off' }, root);
  expect(authorizeExternalMcpConnection(writeAuth!.connectionId, cfg)).toBeUndefined();
  expect(authenticateMcpConnection(writeToken!)).toBeNull();
  updateSessionConfig(conv.key, { userContextMode: 'enabled' }, root);

  setSessionInteractionPolicy(conv.key, { mode: 'plan', access: 'configured' });
  expect(authenticateMcpConnection(writeToken!)).toBeNull();
  const scoped = { workspaceDir: root, agentId: 'codex-1', conversationId: conv.key, projectId: project.id, gatewayPort: 18790, cfg };
  const planSpec = resolveExternalTurnMcpContext({ ...scoped, contextAccess: 'read_write' }).servers.find(server => server.name === 'xopc');
  const planToken = planSpec?.transport === 'stdio' ? planSpec.env?.XOPC_MCP_TOKEN : undefined;
  expect(authenticateMcpConnection(planToken!)?.capabilityIds).toContain('xopc.notes.list');
  expect(authenticateMcpConnection(planToken!)?.capabilityIds).toContain('xopc.agent_runs.agents');
  expect(authenticateMcpConnection(planToken!)?.capabilityIds).not.toContain('xopc.notes.create');
  expect(authenticateMcpConnection(planToken!)?.capabilityIds).not.toContain('xopc.agent_runs.start');
  expect(resolveExternalTurnMcpContext({ ...scoped, contextAccess: 'off' }).builtInMounted).toBe(false);
  expect(authenticateMcpConnection(planToken!)).toBeNull();
});

it('resolves xopc mcp serve CLI command across packaged Electron, dev Electron, and bundled CLI layouts', () => {
  const packagedRoot = makeTempDir('xopc-electron-packaged-');
  const outServerDir = join(packagedRoot, 'out', 'server');
  mkdirSync(outServerDir, { recursive: true });
  writeFileSync(join(outServerDir, 'index.js'), '// launcher\n', 'utf8');
  writeFileSync(join(outServerDir, 'gateway.js'), '// gateway\n', 'utf8');

  const packagedCmd = resolveXopcCliServeCommand(18790, {
    moduleDir: outServerDir,
    execPath: '/Applications/xopc.app/Contents/MacOS/xopc',
    env: { ELECTRON_RUN_AS_NODE: '1', NODE_PATH: '/Applications/xopc.app/Contents/Resources' },
    isElectronRuntime: true,
  });
  expect(packagedCmd).toEqual({
    command: '/Applications/xopc.app/Contents/MacOS/xopc',
    args: [join(outServerDir, 'index.js'), 'mcp', 'serve', '--stdio', '--port', '18790'],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      NODE_PATH: '/Applications/xopc.app/Contents/Resources',
    },
  });

  const devRoot = makeTempDir('xopc-electron-dev-');
  const devExtDir = join(devRoot, 'dist', 'src', 'agent', 'external');
  const devCliDir = join(devRoot, 'dist', 'src', 'cli');
  mkdirSync(devExtDir, { recursive: true });
  mkdirSync(devCliDir, { recursive: true });
  writeFileSync(join(devCliDir, 'bin.js'), '// cli\n', 'utf8');

  const devElectronCmd = resolveXopcCliServeCommand(18790, {
    moduleDir: devExtDir,
    execPath: '/tmp/Electron.app/Contents/MacOS/Electron',
    env: { ELECTRON_RUN_AS_NODE: '1' },
    isElectronRuntime: true,
  });
  expect(devElectronCmd).toEqual({
    command: '/tmp/Electron.app/Contents/MacOS/Electron',
    args: [join(devCliDir, 'bin.js'), 'mcp', 'serve', '--stdio', '--port', '18790'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  });

  const npmBundleDir = join(devRoot, 'dist', 'gateway', 'server');
  mkdirSync(npmBundleDir, { recursive: true });
  writeFileSync(join(npmBundleDir, 'gateway.js'), '// gateway\n', 'utf8');
  writeFileSync(join(npmBundleDir, 'chunks.json'), '{}', 'utf8');

  const npmBundleCmd = resolveXopcCliServeCommand(18790, {
    moduleDir: npmBundleDir,
    execPath: '/usr/local/bin/node',
    env: {},
    isElectronRuntime: false,
  });
  expect(npmBundleCmd).toEqual({
    command: '/usr/local/bin/node',
    args: [join(devCliDir, 'bin.js'), 'mcp', 'serve', '--stdio', '--port', '18790'],
  });
});

it('builds warm context brief respecting privacy tiers and injects both brief and built-in xopc MCP into external turns', async () => {
  const root = makeTempDir('xopc-warm-brief-');
  process.env.XOPC_STATE_DIR = root;
  openXopcDatabase({ path: join(root, 'xopc.db') });

  const cfg = ConfigSchema.parse({});
  const project = new ProjectStore().create({
    name: 'Apollo Engine',
    description: 'Local-first coding workbench',
    outcome: 'Ship reliable multi-runtime sessions',
    workspaceRoot: root,
  });

  applyUserProfilePatch({ callName: 'Alex', role: 'Staff Engineer', timezone: 'Asia/Shanghai' });
  createCollaborationRule({
    category: 'communication',
    statement: 'Keep summaries concise and always cite file paths.',
    priority: 10,
    scope: { type: 'global' },
    conditions: {},
  });
  createUserGoal({
    title: 'External Runtime Parity',
    desiredOutcome: 'Codex, AGY, and Claude share xopc context cleanly',
    scope: { type: 'project', id: project.id },
  });

  const conv = createConversation({ agentId: 'claude-ctx', projectId: project.id, sourceChannel: 'webchat' }, root);

  // off -> undefined
  expect(buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'off',
    builtInMcpMounted: false,
    cfg,
  })).toBeUndefined();

  // brief_only -> user + project brief, no MCP hint
  const briefOnly = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'brief_only',
    builtInMcpMounted: false,
    cfg,
  });
  expect(briefOnly).toContain('Preferred name: Alex');
  expect(briefOnly).toContain('Keep summaries concise');
  expect(briefOnly).toContain('Apollo Engine');
  expect(briefOnly).not.toContain('xopc Host Workspace');

  // omitted contextAccess + mounted -> defaults to read/write
  const defaultBrief = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    builtInMcpMounted: true,
    cfg,
  });
  expect(defaultBrief).toContain('xopc Host Workspace (read/write)');

  // read_only + mounted -> includes progressive discovery hint & host-first preference
  const fullBrief = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_only',
    builtInMcpMounted: true,
    cfg,
  });
  expect(fullBrief).toContain('xopc Host Workspace (read-only)');
  expect(fullBrief).toContain('sessions');
  expect(fullBrief).toContain('ALWAYS prefer xopc MCP tools');

  // read_write + mounted -> includes compact progressive domain routing & eager outlets
  const rwBrief = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_write',
    builtInMcpMounted: true,
    cfg,
  });
  expect(rwBrief).toContain('xopc Host Workspace (read/write)');
  expect(rwBrief).toContain(`xopc://open?kind=project&id=${project.id}`);
  expect(rwBrief).toContain('xopc://workspace/file?path=<encoded>');
  expect(rwBrief).toContain('xopc_discover');
  expect(rwBrief).toContain('xopc_call');
  expect(rwBrief).toContain('automations');
  expect(rwBrief).toContain('projects');
  expect(rwBrief).toContain('tasks');
  expect(rwBrief).toContain('calendar');
  expect(rwBrief).toContain('knowledge');
  expect(rwBrief).toContain('over runtime-private cron/todo/memory/browser tools');

  // External messaging channels suppress xopc:// link prompts
  const telegramConv = createConversation({ agentId: 'claude-ctx', projectId: project.id, sourceChannel: 'telegram' }, root);
  const telegramBrief = buildExternalWarmContextBrief({
    conversationId: telegramConv.key,
    projectId: project.id,
    contextAccess: 'read_write',
    builtInMcpMounted: true,
    cfg,
  });
  expect(telegramBrief).toContain('External channel (`telegram`)');
  expect(telegramBrief).not.toContain('xopc://workspace/file?path=');
  expect(telegramBrief).not.toContain(`xopc://open?kind=project&id=${project.id}`);

  // Long context sections must NEVER truncate the host-first MCP routing section
  for (let i = 0; i < 6; i += 1) {
    createCollaborationRule({
      category: 'execution',
      statement: `Long collaboration policy rule #${i}: ${'detail '.repeat(30)}`,
      priority: 5,
      scope: { type: 'global' },
      conditions: {},
    });
  }
  const longBrief = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_write',
    builtInMcpMounted: true,
    cfg,
  });
  expect(longBrief).toContain('xopc Host Workspace (read/write)');
  expect(longBrief).toContain('xopc_discover');
  expect(longBrief).toContain('xopc_browser_act');

  // userContextMode = 'off' suppresses user profile while keeping project brief
  updateSessionConfig(conv.key, { userContextMode: 'off' }, root);
  const suppressedBrief = buildExternalWarmContextBrief({
    conversationId: conv.key,
    projectId: project.id,
    contextAccess: 'read_only',
    builtInMcpMounted: false,
    cfg,
  });
  expect(suppressedBrief).not.toContain('Preferred name: Alex');
  expect(suppressedBrief).toContain('Apollo Engine');

  // Re-enable userContextMode and verify end-to-end injection into runExternalProjectTurn (Claude driver)
  updateSessionConfig(conv.key, { userContextMode: 'enabled' }, root);
  setActiveExternalMcpGatewayPort(18790);

  const logPath = join(root, 'claude-ctx.log');
  const fakeClaude = join(root, 'fake-claude');
  writeFileSync(
    fakeClaude,
    `#!${process.execPath}
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const logPath = ${JSON.stringify(logPath)};
appendFileSync(logPath, JSON.stringify({ event: 'spawn', argv: process.argv.slice(2) }) + '\\n');
const send = (f) => process.stdout.write(JSON.stringify(f) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  appendFileSync(logPath, JSON.stringify({ event: 'in', msg }) + '\\n');
  if (msg.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type === 'user') {
    send({ type: 'system', subtype: 'init', session_id: 'ctx-sess-1', model: 'claude-sonnet-4-6' });
    send({ type: 'stream_event', session_id: 'ctx-sess-1', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    send({ type: 'stream_event', session_id: 'ctx-sess-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Got context!' } } });
    send({ type: 'stream_event', session_id: 'ctx-sess-1', event: { type: 'content_block_stop', index: 0 } });
    send({ type: 'result', subtype: 'success', is_error: false, session_id: 'ctx-sess-1', result: 'Got context!' });
  }
});
`,
    'utf8',
  );
  chmodSync(fakeClaude, 0o755);

  seedTestAgentCatalog({
    defaults: {
      models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
    agents: [
      { id: 'main', enabled: true, profile: { name: 'Main' } },
      { id: 'claude-ctx', enabled: true, execution: { kind: 'claude', binaryPath: fakeClaude, contextAccess: 'read_only' }, profile: { name: 'Claude' } },
    ],
  });

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: conv.key,
    transcriptId: conv.transcriptId!,
    agentId: 'claude-ctx',
    execution: { kind: 'claude', binaryPath: fakeClaude, contextAccess: 'read_only' },
    instructions: 'Custom agent rule.',
    runId: 'ctx-run-1',
    content: 'Check context',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  const logs = readFileSync(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const spawn = logs.find((e) => e.event === 'spawn');
  const sysIdx = spawn?.argv?.indexOf('--append-system-prompt') ?? -1;
  expect(sysIdx).toBeGreaterThan(-1);
  const appendedPrompt = spawn.argv[sysIdx + 1] as string;
  expect(appendedPrompt).toContain('Custom agent rule.');
  expect(appendedPrompt).toContain('<xopc_context>');
  expect(appendedPrompt).toContain('Apollo Engine');
  expect(appendedPrompt).toContain('xopc Host Workspace (read-only)');

  const mcpSet = logs.find((e) => e.event === 'in' && e.msg?.request?.subtype === 'mcp_set_servers');
  expect(mcpSet?.msg?.request?.servers?.xopc).toEqual(expect.objectContaining({
    type: 'stdio',
    args: expect.arrayContaining(['mcp', 'serve', '--stdio', '--port', '18790']),
    env: expect.objectContaining({ XOPC_MCP_TOKEN: expect.stringMatching(/^xopc_mcp_/) }),
  }));
});
