import { currentDeviceExecutionActor, recordDeviceExecutionActor } from '../../../endpoint-tools/execution-actor.js';
import { claimNextSessionInput, insertSessionInput } from '../../../storage/sqlite/session-input-repository.js';
import type { GatewayPrincipal } from '../../../gateway/security/gateway-principal.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { initializeTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import type { Config } from '../../../config/schema.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import {
  listSessionApprovalGrants,
  revokeSessionApprovalGrant,
} from '../../authorization/approval-memory.js';
import {
  getPooledExternalSessionCount,
  setExternalSessionPoolMaxIdleForTest,
} from '../session-pool.js';
import {
  approvalSignatureForRequest,
  canAccessExternalInteraction,
  captureTurnCheckpoint,
  checkinPooledExternalSession,
  checkoutPooledExternalSession,
  clearExternalSessionApprovals,
  computeTurnCheckpointDiff,
  disposeAllPooledExternalSessions,
  disposePooledExternalSession,
  disposePooledExternalSessionsByNativeId,
  hasTurnCheckpoint,
  isDangerousExternalCommand,
  projectMcpServersForAcp,
  projectMcpServersForClaude,
  projectMcpServersForCodex,
  resolveExternalContextWindow,
  resolveExternalInteraction,
  resolveExternalMcpServers,
  restoreTurnCheckpoint,
  runExternalDirectTurn,
  waitForExternalInteraction,
} from '../index.js';

let tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await disposeAllPooledExternalSessions(true);
  closeXopcDatabase();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

it('captures non-invasive per-turn Git checkpoints, computes accurate diffs, and restores files without touching HEAD', async () => {
  const repo = makeTempDir('xopc-ckpt-repo-');
  const git = (args: string[]) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    }).trim();

  git(['init']);
  writeFileSync(join(repo, 'app.ts'), 'export const value = 1;\n', 'utf8');
  git(['add', 'app.ts']);
  git(['commit', '-m', 'init']);
  const headBefore = git(['rev-parse', 'HEAD']);

  const before = await captureTurnCheckpoint({
    cwd: repo,
    conversationId: 'conv-ckpt',
    turnId: 'turn-1',
    stage: 'before',
  });
  expect(before?.treeSha).toBeTruthy();

  // Simulate an external runtime modifying a tracked file and creating a brand-new untracked file.
  writeFileSync(join(repo, 'app.ts'), 'export const value = 2;\nexport const extra = true;\n', 'utf8');
  writeFileSync(join(repo, 'notes.md'), '# New file\n', 'utf8');

  const after = await captureTurnCheckpoint({
    cwd: repo,
    conversationId: 'conv-ckpt',
    turnId: 'turn-1',
    stage: 'after',
  });
  expect(after?.treeSha).toBeTruthy();
  expect(git(['rev-parse', 'HEAD'])).toBe(headBefore);
  expect(git(['diff', '--cached', '--name-only'])).toBe('');

  const status = await hasTurnCheckpoint({ cwd: repo, conversationId: 'conv-ckpt', turnId: 'turn-1' });
  expect(status).toEqual({ hasBefore: true, hasAfter: true });

  const diff = await computeTurnCheckpointDiff({ cwd: repo, conversationId: 'conv-ckpt', turnId: 'turn-1' });
  expect(diff?.files).toEqual(expect.arrayContaining([
    { path: 'app.ts', status: 'modified' },
    { path: 'notes.md', status: 'added' },
  ]));
  expect(diff?.added).toBeGreaterThanOrEqual(3);
  expect(diff?.removed).toBe(1);
  expect(diff?.diff).toContain('export const value = 2;');

  writeFileSync(join(repo, 'unrelated.txt'), 'Created after the turn');
  writeFileSync(join(repo, 'app.ts'), 'Post-turn replacement\n');
  await expect(restoreTurnCheckpoint({ cwd: repo, conversationId: 'conv-ckpt', turnId: 'turn-1' }))
    .rejects.toThrow('conflict');
  expect(existsSync(join(repo, 'notes.md'))).toBe(true);
  writeFileSync(join(repo, 'app.ts'), 'export const value = 2;\nexport const extra = true;\n');

  const restored = await restoreTurnCheckpoint({
    cwd: repo,
    conversationId: 'conv-ckpt',
    turnId: 'turn-1',
    stage: 'before',
  });
  expect(restored).toEqual({ restored: true, filesChanged: 2, stage: 'before' });
  expect(readFileSync(join(repo, 'app.ts'), 'utf8')).toBe('export const value = 1;\n');
  expect(existsSync(join(repo, 'notes.md'))).toBe(false);
  expect(readFileSync(join(repo, 'unrelated.txt'), 'utf8')).toBe('Created after the turn');
  expect(git(['rev-parse', 'HEAD'])).toBe(headBefore);
});

it('projects enabled xopc MCP servers cleanly to Codex, ACP, and Claude Code formats', () => {
  const workspaceDir = makeTempDir('xopc-mcp-proj-');
  const fakeCfg = {
    mcp: {
      servers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', workspaceDir],
          env: { LOG_LEVEL: 'info' },
        },
        linear: {
          url: 'https://mcp.linear.app/sse',
          type: 'sse',
          headers: { Authorization: 'Bearer token' },
        },
        disabledOne: {
          command: 'echo',
          args: ['skip'],
          enabled: false,
        },
      },
    },
  } as unknown as Config;

  const specs = resolveExternalMcpServers({ workspaceDir, cfg: fakeCfg });
  expect(specs).toHaveLength(2);

  const codex = projectMcpServersForCodex(specs);
  expect(codex?.filesystem).toEqual({
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', workspaceDir],
    env: { LOG_LEVEL: 'info' },
  });
  expect(codex?.linear).toEqual({
    url: 'https://mcp.linear.app/sse',
    http_headers: { Authorization: 'Bearer token' },
  });

  const acp = projectMcpServersForAcp(specs);
  expect(acp).toEqual([
    {
      name: 'filesystem',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', workspaceDir],
      env: [{ name: 'LOG_LEVEL', value: 'info' }],
    },
    {
      type: 'sse',
      name: 'linear',
      url: 'https://mcp.linear.app/sse',
      headers: [{ name: 'Authorization', value: 'Bearer token' }],
    },
  ]);

  const claude = projectMcpServersForClaude(specs);
  expect(claude?.filesystem).toEqual({
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', workspaceDir],
    env: { LOG_LEVEL: 'info' },
  });
  expect(claude?.linear).toEqual({
    type: 'sse',
    url: 'https://mcp.linear.app/sse',
    headers: { Authorization: 'Bearer token' },
  });
});

it('allows an external approval only for the live principal that submitted the run', async () => {
  const root = makeTempDir('xopc-external-approval-');
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const conversation = createConversation({ agentId: 'main' }, root);
  const owner: GatewayPrincipal = { kind: 'owner', principalId: 'gateway-owner', scopes: ['workspace.write'] };
  insertSessionInput({
    id: 'input', conversationId: conversation.key, clientMessageId: 'message', content: 'Review work',
    requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', origin: { type: 'system', source: 'cli' },
  });
  recordDeviceExecutionActor(conversation.key, 'message', owner);
  expect(claimNextSessionInput(conversation.key, 'approval-run')).toBeTruthy();

  let requestId = '';
  const response = waitForExternalInteraction({
    conversationId: conversation.key, transcriptId: conversation.transcriptId!, runId: 'approval-run',
    actor: currentDeviceExecutionActor(conversation.key, 'approval-run'),
    request: { kind: 'approval', question: 'Run tests?', actionKind: 'command' },
    signal: new AbortController().signal,
    emitClarifyEvent: event => { requestId = String(event.requestId); },
  });
  expect(canAccessExternalInteraction(requestId, { ...owner, principalId: 'another-owner' })).toBe(false);
  expect(canAccessExternalInteraction(requestId, { ...owner, scopes: ['sessions.write'] })).toBe(false);
  expect(canAccessExternalInteraction(requestId, owner)).toBe(true);
  expect(resolveExternalInteraction({ id: requestId, action: 'answer' })).toMatchObject({ ok: false, code: 'INVALID' });
  resolveExternalInteraction({ id: requestId, action: 'answer', decision: 'deny' });
  await expect(response).resolves.toEqual({ kind: 'approval', decision: 'deny' });
});

it('remembers session-scoped approvals while never auto-approving dangerous commands', async () => {
  const convId = 'conv-approve-mem';
  const transcriptId = 'tr-1';
  clearExternalSessionApprovals(convId);

  expect(isDangerousExternalCommand('rm -rf /')).toBe(true);
  expect(isDangerousExternalCommand('git push --force origin main')).toBe(true);
  expect(isDangerousExternalCommand('pnpm test')).toBe(false);
  const workspace = makeTempDir('xopc-permission-scope-');
  const file = join(workspace, 'app.ts');
  writeFileSync(file, '');
  const command = (value: string) => ({
    kind: 'approval' as const, question: value, actionKind: 'command' as const,
    operation: { kind: 'command' as const, workspace, runtime: 'codex', cwd: workspace, command: value },
  });
  expect(approvalSignatureForRequest(command('git status'))).toMatch(/^external:exec:/);
  expect(approvalSignatureForRequest(command('pnpm test'))).not.toBe(approvalSignatureForRequest(command('pnpm test --watch=false')));
  expect(approvalSignatureForRequest(command('pnpm test && pnpm build'))).toBeNull();
  expect(approvalSignatureForRequest({ kind: 'approval', question: 'git push --force', actionKind: 'command' }))
    .toBeNull();

  const emitted: Array<Record<string, unknown>> = [];
  const signal = new AbortController().signal;

  // First prompt: user approves for session.
  const firstPromise = waitForExternalInteraction({
    conversationId: convId,
    transcriptId,
    runId: 'run-1',
    request: command('pnpm test'),
    signal,
    emitClarifyEvent: (ev) => emitted.push(ev),
  });
  expect(emitted).toHaveLength(1);
  resolveExternalInteraction({
    id: String(emitted[0]!.requestId),
    expectedVersion: 1,
    action: 'answer',
    decision: 'approve',
    response: { choiceId: 'approve_session' },
  });
  expect(await firstPromise).toEqual({ kind: 'approval', decision: 'approve' });

  // Second identical command scope auto-approves immediately without emitting a prompt!
  const second = await waitForExternalInteraction({
    conversationId: convId,
    transcriptId,
    runId: 'run-1',
    request: command('pnpm test'),
    signal,
    emitClarifyEvent: (ev) => emitted.push(ev),
  });
  expect(second).toEqual({ kind: 'approval', decision: 'approve' });
  expect(emitted).toHaveLength(1);

  // Dangerous command still emits a prompt with warning target.
  const dangerPromise = waitForExternalInteraction({
    conversationId: convId,
    transcriptId,
    runId: 'run-1',
    request: { ...command('git push --force'), question: 'Update remote' },
    signal,
    emitClarifyEvent: (ev) => emitted.push(ev),
  });
  expect(emitted).toHaveLength(2);
  // Tier 3 dangerous command must not advertise rememberScope and must reject decision: 'approve_session'.
  expect((emitted[1] as { approval?: { riskTier?: string; allowedDecisions?: string[]; rememberScope?: unknown } }).approval).toMatchObject({
    riskTier: 'tier3',
    allowedDecisions: ['approve', 'deny'],
  });
  expect((emitted[1] as { approval?: { rememberScope?: unknown } }).approval?.rememberScope).toBeUndefined();
  expect(
    resolveExternalInteraction({
      id: String(emitted[1]!.requestId),
      expectedVersion: 1,
      action: 'answer',
      decision: 'approve_session',
    }),
  ).toMatchObject({ ok: false, code: 'INVALID' });

  resolveExternalInteraction({
    id: String(emitted[1]!.requestId),
    expectedVersion: 1,
    action: 'answer',
    decision: 'deny',
  });
  expect(await dangerPromise).toEqual({ kind: 'approval', decision: 'deny' });

  // Unified session grants store exposes the remembered external approval and supports single-grant revocation.
  const grants = listSessionApprovalGrants(convId, transcriptId);
  expect(grants).toHaveLength(1);
  expect(grants[0]).toMatchObject({
    signature: approvalSignatureForRequest(command('pnpm test')),
    label: expect.stringContaining('pnpm test'),
  });

  // Approving via ClarifyPrompt's native `{ decision: 'approve_session' }` payload also persists and returns decision: 'approve_session'.
  const fileChangePromise = waitForExternalInteraction({
    conversationId: convId,
    transcriptId,
    runId: 'run-2',
    request: { kind: 'approval', title: 'Approve file changes', question: 'Allow editing app.ts?', actionKind: 'file_change',
      operation: { kind: 'file_change', runtime: 'claude', workspace, file, action: 'Edit' } },
    signal,
    emitClarifyEvent: (ev) => emitted.push(ev),
  });
  expect(emitted).toHaveLength(3);
  expect((emitted[2] as { approval?: { riskTier?: string; allowedDecisions?: string[]; rememberScope?: { signature: string } } }).approval).toMatchObject({
    riskTier: 'tier2',
    allowedDecisions: ['approve', 'approve_session', 'deny'],
    rememberScope: { signature: expect.stringMatching(/^external:file:/) },
  });
  const fileChangeResult = resolveExternalInteraction({
    id: String(emitted[2]!.requestId),
    expectedVersion: 1,
    action: 'answer',
    decision: 'approve_session',
  });
  expect(fileChangeResult).toMatchObject({
    ok: true,
    clarification: { decision: 'approve_session' },
  });
  expect(await fileChangePromise).toEqual({ kind: 'approval', decision: 'approve' });
  expect(listSessionApprovalGrants(convId, transcriptId)).toHaveLength(2);

  // Revoking one grant by id re-enables prompting for that scope while keeping the other grant.
  expect(revokeSessionApprovalGrant(convId, grants[0]!.id)).toBe(true);
  expect(listSessionApprovalGrants(convId, transcriptId)).toHaveLength(1);
  const afterRevokePromise = waitForExternalInteraction({
    conversationId: convId,
    transcriptId,
    runId: 'run-3',
    request: command('pnpm test'),
    signal,
    emitClarifyEvent: (ev) => emitted.push(ev),
  });
  expect(emitted).toHaveLength(4);
  resolveExternalInteraction({
    id: String(emitted[3]!.requestId),
    expectedVersion: 1,
    action: 'answer',
    decision: 'approve',
  });
  expect(await afterRevokePromise).toEqual({ kind: 'approval', decision: 'approve' });

  clearExternalSessionApprovals(convId);
  expect(listSessionApprovalGrants(convId, transcriptId)).toHaveLength(0);
});

it('isolates grants by runtime, directory, file and edit operation', () => {
  const workspace = makeTempDir('xopc-grant-boundary-');
  const subdir = join(workspace, 'sub');
  mkdirSync(subdir);
  const command = (runtime: string, cwd: string) => approvalSignatureForRequest({
    kind: 'approval', question: 'git status', actionKind: 'command',
    operation: { kind: 'command', command: 'git status', runtime, workspace, cwd },
  });
  const initial = command('codex', workspace);
  expect(initial).toBeTruthy();
  expect(command('codex', subdir)).not.toEqual(initial);
  expect(command('claude', workspace)).not.toEqual(initial);
  expect(command('codex', '..')).toBeNull();
  const edit = (file: string, action = 'Edit') => approvalSignatureForRequest({
    kind: 'approval', question: 'Approve changes?', actionKind: 'file_change',
    operation: { kind: 'file_change', file, action, runtime: 'claude', workspace },
  });
  writeFileSync(join(workspace, 'a.ts'), '');
  writeFileSync(join(workspace, 'b.ts'), '');
  expect(edit('a.ts')).toBeTruthy();
  expect(edit('b.ts')).not.toEqual(edit('a.ts'));
  expect(edit('a.ts', 'Write')).not.toEqual(edit('a.ts'));
  expect(edit('missing.ts')).toBeNull();
  expect(edit(subdir)).toBeNull();
  if (process.platform !== 'win32') {
    symlinkSync('a.ts', join(workspace, 'link.ts'));
    expect(edit('link.ts')).toBeNull();
  }
});

it('keeps separate MCP confirmations one-shot even when both have the same display title', async () => {
  const events: Array<Record<string, unknown>> = [];
  for (const question of ['Open the document viewer?', 'Confirm the new document title?']) {
    const response = waitForExternalInteraction({
      conversationId: 'docs', transcriptId: 't', runId: 'run',
      request: { kind: 'approval', title: 'MCP: docs', actionKind: 'other', question },
      signal: new AbortController().signal, emitClarifyEvent: event => events.push(event),
    });
    const id = String(events.at(-1)?.requestId);
    expect(events.at(-1)?.approval).toMatchObject({ allowedDecisions: ['approve', 'deny'] });
    for (const answer of [{ decision: 'approve_session' as const }, { response: { choiceId: 'approve_session' } }]) {
      expect(resolveExternalInteraction({ id, action: 'answer', ...answer })).toMatchObject({ ok: false, code: 'INVALID' });
    }
    resolveExternalInteraction({ id, action: 'answer', decision: 'approve' });
    await expect(response).resolves.toEqual({ kind: 'approval', decision: 'approve' });
  }
  expect(events).toHaveLength(2);
});

it('evicts pooled external runtime processes when the host CLI binary is upgraded on disk', async () => {
  const dir = makeTempDir('xopc-pool-bin-');
  const binPath = join(dir, 'cli-bin');
  writeFileSync(binPath, '#!/bin/sh\necho v1\n', 'utf8');
  chmodSync(binPath, 0o755);

  const dispose = vi.fn(async () => {});
  checkinPooledExternalSession('conv-bin', {
    fingerprint: 'fp-1',
    executablePath: binPath,
    resource: { tag: 'v1' },
    isAlive: () => true,
    dispose,
  });

  // Unchanged binary returns the warm resource.
  const hit = await checkoutPooledExternalSession<{ tag: string }>('conv-bin', 'fp-1');
  expect(hit?.tag).toBe('v1');

  // Re-checkin, then simulate upgrading the binary on disk (mtime bump).
  checkinPooledExternalSession('conv-bin', {
    fingerprint: 'fp-1',
    executablePath: binPath,
    resource: { tag: 'v1' },
    isAlive: () => true,
    dispose,
  });
  const future = new Date(Date.now() + 10_000);
  utimesSync(binPath, future, future);

  const afterUpgrade = await checkoutPooledExternalSession<{ tag: string }>('conv-bin', 'fp-1');
  expect(afterUpgrade).toBeUndefined();
  expect(dispose).toHaveBeenCalledWith(true);
});

it('awaits in-flight idle and explicit disposals before returning from checkout or dispose', async () => {
  let releaseDispose!: () => void;
  let disposeFinished = false;
  const dispose = vi.fn(async () => {
    await new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    disposeFinished = true;
  });

  // 1. Idle eviction race: checkout must wait for the in-flight idle dispose to finish.
  checkinPooledExternalSession('conv-idle-race', {
    fingerprint: 'fp-idle',
    nativeSessionId: 'thread-race-1',
    resource: { tag: 'old' },
    isAlive: () => true,
    dispose,
  }, 10);

  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(disposeFinished).toBe(false);

  let checkoutDone = false;
  const checkoutPromise = checkoutPooledExternalSession('conv-idle-race', 'fp-idle', {
    nativeSessionId: 'thread-race-1',
  }).then((res) => {
    checkoutDone = true;
    return res;
  });

  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(checkoutDone).toBe(false);

  releaseDispose();
  expect(await checkoutPromise).toBeUndefined();
  expect(disposeFinished).toBe(true);

  // 2. Cross-conversation nativeSessionId eviction: checking out with same nativeSessionId disposes idle holder.
  const disposeOther = vi.fn(async () => {});
  checkinPooledExternalSession('conv-other', {
    fingerprint: 'fp-other',
    nativeSessionId: 'thread-shared-9',
    resource: { tag: 'other' },
    isAlive: () => true,
    dispose: disposeOther,
  });
  expect(await checkoutPooledExternalSession('conv-new', 'fp-new', {
    nativeSessionId: 'thread-shared-9',
  })).toBeUndefined();
  expect(disposeOther).toHaveBeenCalledTimes(1);

  // 3. Concurrent disposePooledExternalSession awaits the first caller's disposal.
  let releaseSecond!: () => void;
  let secondFinished = false;
  checkinPooledExternalSession('conv-concurrent', {
    fingerprint: 'fp-c',
    nativeSessionId: 'thread-c',
    resource: { tag: 'c' },
    isAlive: () => true,
    dispose: async () => {
      await new Promise<void>((resolve) => {
        releaseSecond = resolve;
      });
      secondFinished = true;
    },
  });
  const firstDispose = disposePooledExternalSession('conv-concurrent', true);
  let secondAwaited = false;
  const secondDispose = disposePooledExternalSessionsByNativeId('thread-c', true).then(() => {
    secondAwaited = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(secondAwaited).toBe(false);
  releaseSecond();
  await Promise.all([firstDispose, secondDispose]);
  expect(secondFinished).toBe(true);
});

it('resolves nominal context windows and runs headless external turns via runExternalDirectTurn', async () => {
  expect(resolveExternalContextWindow({ kind: 'codex' })).toBe(272_000);
  expect(resolveExternalContextWindow({ kind: 'claude' })).toBe(200_000);
  expect(resolveExternalContextWindow({ kind: 'agy' })).toBe(1_000_000);

  const root = makeTempDir('xopc-direct-ext-');
  const fakeClaude = join(root, 'fake-claude');
  writeFileSync(
    fakeClaude,
    `#!${process.execPath}
import { createInterface } from 'node:readline';
const send = (f) => process.stdout.write(JSON.stringify(f) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'control_request') {
    send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
    return;
  }
  if (msg.type === 'user') {
    send({ type: 'system', subtype: 'init', session_id: 'direct-claude-1', model: 'claude-sonnet-4-6' });
    send({ type: 'stream_event', session_id: 'direct-claude-1', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    send({ type: 'stream_event', session_id: 'direct-claude-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello ' } } });
    send({ type: 'stream_event', session_id: 'direct-claude-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'from channel!' } } });
    send({ type: 'stream_event', session_id: 'direct-claude-1', event: { type: 'content_block_stop', index: 0 } });
    const failed = JSON.stringify(msg.message).includes('Fail after partial text');
    send({ type: 'result', subtype: failed ? 'error_during_execution' : 'success', is_error: failed, session_id: 'direct-claude-1', result: failed ? 'Provider failed after partial text' : 'Hello from channel!' });
  }
});
`,
    'utf8',
  );
  chmodSync(fakeClaude, 0o755);

  openXopcDatabase({ path: join(root, 'xopc.db') });
  initializeTestAgentCatalog({
    defaults: {
      models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
    agents: [
      { id: 'main', enabled: true, profile: { name: 'Main' } },
      { id: 'claude-ch', enabled: true, execution: { kind: 'claude', binaryPath: fakeClaude }, profile: { name: 'Claude' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Channel Repo', workspaceRoot: root });
  const conv = createConversation({ agentId: 'claude-ch', projectId: project.id }, root);

  const updates: string[] = [];
  const res = await runExternalDirectTurn({
    conversationId: conv.key,
    content: 'Ping from Telegram',
    onTextUpdate: (full) => updates.push(full),
  });

  expect(res).toEqual({ status: 'succeeded', text: 'Hello from channel!' });
  const failed = await runExternalDirectTurn({ conversationId: conv.key, content: 'Fail after partial text' });
  expect(failed).toMatchObject({ status: 'failed', text: 'Hello from channel!', error: expect.any(Error) });
  expect(updates).toEqual(['Hello ', 'Hello from channel!']);
});

it('evicts least-recently-used idle sessions beyond maxIdle without touching busy sessions and serializes checkout during LRU disposal', async () => {
  setExternalSessionPoolMaxIdleForTest(2);
  let releaseEvictedDispose: (() => void) | undefined;
  try {
    let evictedDisposeDone = false;
    const dispose1 = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        releaseEvictedDispose = resolve;
      });
      evictedDisposeDone = true;
    });
    const dispose2 = vi.fn(async () => {});
    const dispose3 = vi.fn(async () => {});
    const disposeBusy = vi.fn(async () => {});

    // Check in 2 idle sessions + 1 busy session (checked out).
    checkinPooledExternalSession('conv-busy', {
      fingerprint: 'fp-busy',
      nativeSessionId: 'native-busy',
      resource: { tag: 'busy' },
      isAlive: () => true,
      dispose: disposeBusy,
    });
    expect(await checkoutPooledExternalSession<{ tag: string }>('conv-busy', 'fp-busy')).toEqual({ tag: 'busy' });

    checkinPooledExternalSession('conv-lru-1', {
      fingerprint: 'fp-1',
      nativeSessionId: 'native-1',
      resource: { tag: 'r1' },
      isAlive: () => true,
      dispose: dispose1,
    });
    checkinPooledExternalSession('conv-lru-2', {
      fingerprint: 'fp-2',
      nativeSessionId: 'native-2',
      resource: { tag: 'r2' },
      isAlive: () => true,
      dispose: dispose2,
    });
    expect(getPooledExternalSessionCount()).toBe(3); // 1 busy + 2 idle

    // Checking in a 3rd idle session evicts conv-lru-1 (oldest idle) and leaves busy + conv-lru-2 + conv-lru-3.
    checkinPooledExternalSession('conv-lru-3', {
      fingerprint: 'fp-3',
      nativeSessionId: 'native-3',
      resource: { tag: 'r3' },
      isAlive: () => true,
      dispose: dispose3,
    });
    await Promise.resolve();
    expect(dispose1).toHaveBeenCalledWith(false);
    expect(disposeBusy).not.toHaveBeenCalled();
    expect(dispose2).not.toHaveBeenCalled();
    expect(getPooledExternalSessionCount()).toBe(3); // 1 busy + 2 idle

    // Checking out conv-lru-1 (or same nativeSessionId) while its LRU disposal is in flight waits until it exits.
    let checkoutDone = false;
    const checkoutPromise = checkoutPooledExternalSession('conv-lru-1', 'fp-1', {
      nativeSessionId: 'native-1',
    }).then((val) => {
      checkoutDone = true;
      return val;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(checkoutDone).toBe(false);
    releaseEvictedDispose?.();
    expect(await checkoutPromise).toBeUndefined();
    expect(evictedDisposeDone).toBe(true);

    // Dead idle entries are pruned before enforcing the LRU cap.
    let alive2 = true;
    const disposeDead = vi.fn(async () => {});
    const dispose4 = vi.fn(async () => {});
    checkinPooledExternalSession('conv-lru-2', {
      fingerprint: 'fp-2',
      resource: { tag: 'r2-dead' },
      isAlive: () => alive2,
      dispose: disposeDead,
    });
    alive2 = false;
    checkinPooledExternalSession('conv-lru-4', {
      fingerprint: 'fp-4',
      resource: { tag: 'r4' },
      isAlive: () => true,
      dispose: dispose4,
    });
    await Promise.resolve();
    expect(disposeDead).toHaveBeenCalledWith(true);
    expect(dispose3).not.toHaveBeenCalled();

    // maxIdle = 0 disables idle retention and flushes any remaining idle entries without touching busy ones.
    setExternalSessionPoolMaxIdleForTest(0);
    const disposeZero = vi.fn(async () => {});
    checkinPooledExternalSession('conv-zero', {
      fingerprint: 'fp-z',
      resource: { tag: 'z' },
      isAlive: () => true,
      dispose: disposeZero,
    });
    await Promise.resolve();
    expect(disposeZero).toHaveBeenCalledWith(false);
    expect(dispose3).toHaveBeenCalledWith(false);
    expect(dispose4).toHaveBeenCalledWith(false);
    expect(disposeBusy).not.toHaveBeenCalled();
    expect(getPooledExternalSessionCount()).toBe(1); // only conv-busy remains
  } finally {
    releaseEvictedDispose?.();
    setExternalSessionPoolMaxIdleForTest(undefined);
  }
});
