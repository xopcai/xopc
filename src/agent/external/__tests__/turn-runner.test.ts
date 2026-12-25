import { persistInboundAttachments } from '../../../channels/attachments/inbound-persist.js';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../../storage/sqlite/connection.js';
import { updateSessionConfig } from '../../../storage/sqlite/config-repository.js';
import { createConversation } from '../../../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { ProjectStore } from '../../../projects/project-store.js';
import { initializeTestAgentCatalog, seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { setSessionInteractionPolicy } from '../../session/interaction-policy.js';
import {
  appendExternalTranscriptEntry,
  bindExternalSession,
  compactExternalSession,
  disposeAllPooledExternalSessions,
  forkExternalSession,
  hasExternalSessionBinding,
  readExternalSessionBinding,
  resolveExternalInteraction,
  rollbackExternalSession,
  runExternalProjectTurn,
  steerExternalTurn,
} from '../index.js';
import type { CodexAppServerOptions, CodexRecord } from '../drivers/codex/app-server.js';
import { resolveCodexSandboxSettings } from '../drivers/codex/driver.js';

const requests = vi.hoisted(() => vi.fn());
const onRequestOverride = vi.hoisted(() => ({ fn: undefined as ((method: string, params: CodexRecord) => Promise<CodexRecord | undefined> | CodexRecord | undefined) | undefined }));
const onTurnStartHook = vi.hoisted(() => ({ fn: undefined as ((ctx: {
  emit: (method: string, params: CodexRecord) => void;
  onRequest?: CodexAppServerOptions['onRequest'];
  params: CodexRecord;
}) => void) | undefined }));
const serverReplyLog = vi.hoisted(() => ({ replies: [] as CodexRecord[] }));
vi.mock('../drivers/codex/app-server.js', async importOriginal => {
  const original = await importOriginal<typeof import('../drivers/codex/app-server.js')>();
  return {
    ...original,
    CodexAppServer: class {
      private readonly onRequest?: CodexAppServerOptions['onRequest'];
      constructor(
        _cwd: string,
        private readonly emit: (method: string, params: CodexRecord) => void,
        _onFailure?: (err: Error) => void,
        options?: CodexAppServerOptions,
      ) {
        this.onRequest = options?.onRequest;
      }

      notify() {}
      async close() {}
      async request(method: string, params: CodexRecord) {
        requests(method, params);
        if (onRequestOverride.fn) {
          const overridden = await onRequestOverride.fn(method, params);
          if (overridden !== undefined) return overridden;
        }
        if (method === 'model/list') return { data: [
          { isDefault: true, model: 'test-codex-model' },
          { model: 'reasoning-required', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'max' }] },
          { model: 'reasoning-optional', supportedReasoningEfforts: [{ reasoningEffort: 'none' }, { reasoningEffort: 'medium' }] },
          { model: 'reasoning-legacy', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'xhigh' }] },
        ] };
        if (method === 'thread/start' || method === 'thread/resume') return { thread: { id: 'native-thread' } };
        if (method === 'thread/fork') return { thread: { id: 'forked-thread-99' } };
        if (method === 'turn/start') {
          if (onTurnStartHook.fn) {
            onTurnStartHook.fn({ emit: this.emit, onRequest: this.onRequest, params });
            return { turn: { id: 'native-turn' } };
          }
          const scope = { threadId: String(params.threadId || 'native-thread'), turnId: 'native-turn' };
          this.emit('item/agentMessage/delta', { ...scope, turnId: 'previous-turn', itemId: 'previous-reply', delta: 'Old text.' });
          const command = { type: 'commandExecution', id: 'command-1', command: 'pwd', cwd: params.cwd };
          this.emit('item/started', { ...scope, item: command });
          this.emit('item/started', { ...scope, item: command });
          this.emit('item/commandExecution/outputDelta', { ...scope, itemId: command.id, delta: 'project' });
          this.emit('item/completed', { ...scope, item: { ...command, exitCode: 0 } });
          this.emit('item/agentMessage/delta', { ...scope, itemId: 'reply-1', delta: 'Done.' });
          const reply = { type: 'agentMessage', id: 'reply-1', text: 'Done.' };
          this.emit('item/completed', { ...scope, item: reply });
          this.emit('item/completed', { ...scope, item: reply });
          this.emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
          return { turn: { id: 'native-turn' } };
        }
        return {};
      }
    },
  };
});

let root: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();
  onRequestOverride.fn = undefined;
  onTurnStartHook.fn = undefined;
  serverReplyLog.replies = [];
  closeXopcDatabase();
  if (root) rmSync(root, { force: true, recursive: true });
});

it('records native items once and resumes the same external session after reopening SQLite', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-turn-'));
  const path = join(root, 'xopc.db');
  openXopcDatabase({ path });
  const project = new ProjectStore().create({ name: 'Codex project', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);
  expect(hasExternalSessionBinding(session.key)).toBe(false);
  const run = (runId: string) => Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId,
    content: 'Show the working directory',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect((await run('first')).map(event => event.type)).toEqual([
    'user_message', 'message_start', 'tool_execution_start', 'tool_execution_update', 'tool_execution_end',
    'message_update', 'message_end', 'turn_outcome',
  ]);
  expect(hasExternalSessionBinding(session.key)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    approvalPolicy: 'never', sandbox: 'danger-full-access', model: 'test-codex-model',
  }));
  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' },
  }));
  closeXopcDatabase();
  openXopcDatabase({ path });

  await run('follow-up');
  expect(requests).toHaveBeenCalledWith('thread/resume', expect.objectContaining({
    threadId: 'native-thread', approvalPolicy: 'never', sandbox: 'danger-full-access',
  }));
  const rows = getSqliteDatabase().prepare('SELECT role FROM transcript_entries WHERE transcript_id = ? ORDER BY seq').all(session.transcriptId!);
  expect(rows.map(row => row.role)).toEqual([
    'user', 'assistant', 'toolResult', 'assistant', null,
    'user', 'assistant', 'toolResult', 'assistant', null,
  ]);
});

it('maps Codex sandbox and approval policy consistently across full_access, ask/auto_edit, explicit workspace-write, and plan modes', () => {
  expect(resolveCodexSandboxSettings('/repo', 'full_access', { mode: 'default', access: 'configured' })).toEqual({
    approvalPolicy: 'never',
    sandbox: 'danger-full-access',
    sandboxPolicy: { type: 'dangerFullAccess' },
  });

  expect(resolveCodexSandboxSettings('/repo', 'full_access', {
    mode: 'default', access: 'configured', sandbox: 'workspace-write', network: false,
  })).toEqual({
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: ['/repo'],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  });

  expect(resolveCodexSandboxSettings('/repo', 'full_access', {
    mode: 'default', access: 'configured', sandbox: 'workspace-write', network: true,
  })).toEqual({
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: ['/repo'],
      networkAccess: true,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  });

  expect(resolveCodexSandboxSettings('/repo', 'auto_edit', { mode: 'default', access: 'configured' })).toEqual({
    approvalPolicy: 'on-request',
    sandbox: 'workspace-write',
    sandboxPolicy: {
      type: 'workspaceWrite',
      writableRoots: ['/repo'],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  });

  expect(resolveCodexSandboxSettings('/repo', 'ask', {
    mode: 'default', access: 'configured', sandbox: 'unrestricted',
  })).toEqual({
    approvalPolicy: 'on-request',
    sandbox: 'danger-full-access',
    sandboxPolicy: { type: 'dangerFullAccess' },
  });

  expect(resolveCodexSandboxSettings('/repo', 'full_access', {
    mode: 'plan', access: 'read-only', sandbox: 'unrestricted',
  })).toEqual({
    approvalPolicy: 'on-request',
    sandbox: 'read-only',
    sandboxPolicy: { type: 'readOnly' },
  });
});

it('does not write orphaned outcome rows if binding validation fails before user persistence', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-mismatch-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex project', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);
  getSqliteDatabase().prepare(`
    INSERT INTO external_agent_session_bindings (
      transcript_id, runtime_kind, agent_id, cwd, native_session_id, last_input_entry_id, updated_at
    ) VALUES (?, 'codex', 'other-agent', ?, 'bound-thread', NULL, 0)
  `).run(session.transcriptId!, root);

  const events = await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'mismatch-run',
    content: 'Hello',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect(events.map(event => event.type)).toEqual(['turn_outcome', 'error']);
  const rows = getSqliteDatabase().prepare('SELECT role FROM transcript_entries WHERE transcript_id = ?').all(session.transcriptId!);
  expect(rows).toEqual([]);
});

it('finishes cleanly without crashing if the active transcript changes mid-turn', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-reset-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex project', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);
  onTurnStartHook.fn = ({ emit, params }) => {
    const db = getSqliteDatabase();
    db.prepare(`INSERT INTO transcripts (transcript_id, conversation_id, created_at, archived_at) VALUES ('next-transcript', ?, ?, NULL)`)
      .run(session.key, Date.now());
    db.prepare(`UPDATE sessions SET active_transcript_id = 'next-transcript' WHERE conversation_id = ?`).run(session.key);
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    const command = { type: 'commandExecution', id: 'command-1', command: 'pwd', cwd: params.cwd };
    emit('item/started', { ...scope, item: command });
    emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
  };

  const events = await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'reset-run',
    content: 'Hello',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect(events.some(event => event.type === 'turn_outcome')).toBe(true);
  expect(events.some(event => event.type === 'error')).toBe(true);
});

it('uses explicit execution.model directly without querying model/list', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-model-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex custom model', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex', model: 'gpt-5.3-codex' },
    runId: 'custom-model-run',
    content: 'Hello',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect(requests).not.toHaveBeenCalledWith('model/list', expect.anything());
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    model: 'gpt-5.3-codex',
  }));
});

it('persists resume cursor and supports controlled native session rotation', () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-rotation-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const session = createConversation({ agentId: 'codex' }, root);
  const identity = {
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex' as const,
    agentId: 'codex',
    cwd: root,
  };
  expect(appendExternalTranscriptEntry(identity, 'entry-1', {
    role: 'user',
    content: 'hi',
    timestamp: Date.now(),
  })).toBe(true);

  bindExternalSession(identity, {
    nativeSessionId: 'native-1',
    inputEntryId: 'entry-1',
    resumeCursor: 'cursor-1',
    metadata: { mode: 'full' },
  });
  expect(readExternalSessionBinding(identity)).toEqual({
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex',
    agentId: 'codex',
    cwd: root,
    nativeSessionId: 'native-1',
    resumeCursor: 'cursor-1',
    metadata: { mode: 'full' },
  });

  expect(() => bindExternalSession(identity, {
    nativeSessionId: 'native-2',
    inputEntryId: 'entry-1',
  })).toThrow('changed unexpectedly');

  bindExternalSession(identity, {
    nativeSessionId: 'native-2',
    inputEntryId: 'entry-1',
    resumeCursor: 'cursor-2',
    allowSessionRotation: true,
  });
  expect(readExternalSessionBinding(identity)?.nativeSessionId).toBe('native-2');
  expect(readExternalSessionBinding(identity)?.resumeCursor).toBe('cursor-2');
});

it('persists Codex reasoning, plans, token usage, unwrapped commands, turn changeSet/evidence, live approvals, and attachments', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-rich-'));
  vi.stubEnv('XOPC_STATE_DIR', root);
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex rich', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  const bytes = 'iVBORw0KGgo=';
  const attachments = await persistInboundAttachments([
    { type: 'image', name: 'shot.png', mimeType: 'image/png', data: bytes },
  ]);
  let stagedImage: string | undefined;
  let stagedBytes: string | undefined;
  onTurnStartHook.fn = ({ emit, onRequest, params }) => {
    const image = (params.input as Array<{ type: string; path?: string }>).find(item => item.type === 'localImage');
    stagedImage = image?.path;
    if (stagedImage) stagedBytes = readFileSync(stagedImage).toString('base64');
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    void (async () => {
      emit('item/reasoning/summaryTextDelta', { ...scope, itemId: 'reason-1', delta: 'Inspecting workspace' });
      emit('item/completed', { ...scope, item: { type: 'reasoning', id: 'reason-1', summary: ['Inspecting workspace'] } });
      emit('turn/plan/updated', {
        ...scope,
        explanation: 'Fix and test',
        plan: [
          { step: 'Edit src/app.ts', status: 'inProgress' },
          { step: 'Run vitest', status: 'pending' },
        ],
      });
      if (onRequest) {
        const approval = await onRequest('item/commandExecution/requestApproval', {
          command: '/bin/zsh -lc "pnpm vitest run"',
          cwd: params.cwd,
        });
        serverReplyLog.replies.push(approval);
      }
      const cmd = { type: 'commandExecution', id: 'cmd-test', command: '/bin/zsh -lc "pnpm vitest run"', cwd: params.cwd };
      emit('item/started', { ...scope, item: cmd });
      emit('item/completed', { ...scope, item: { ...cmd, exitCode: 0, durationMs: 420, aggregatedOutput: 'PASS' } });

      const patch = {
        type: 'fileChange',
        id: 'patch-1',
        changes: [
          { path: join(String(params.cwd), 'src/app.ts'), kind: { type: 'update' }, diff: '--- src/app.ts\n+++ src/app.ts\n-old\n+new\n+more' },
        ],
      };
      emit('item/started', { ...scope, item: patch });
      emit('item/completed', { ...scope, item: { ...patch, status: 'completed' } });

      emit('thread/tokenUsage/updated', {
        threadId: 'native-thread',
        tokenUsage: { total: { inputTokens: 500, cachedInputTokens: 100, outputTokens: 120, totalTokens: 620 } },
      });
      emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'All green.' });
      emit('item/completed', { ...scope, item: { type: 'agentMessage', id: 'msg-1', text: 'All green.' } });
      emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
    })();
  };

  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for await (const event of runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex', permissionMode: 'ask' },
    runId: 'rich-run',
    content: 'Fix the bug',
    attachments,
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  })) {
    events.push(event);
    if (event.type === 'clarify_request' && typeof event.requestId === 'string') {
      resolveExternalInteraction({
        id: event.requestId,
        expectedVersion: 1,
        action: 'answer',
        decision: 'approve',
      });
    }
  }

  expect(stagedBytes).toBe(bytes);
  expect(existsSync(stagedImage!)).toBe(false);
  expect(serverReplyLog.replies).toEqual([{ decision: 'accept' }]);
  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    approvalPolicy: 'on-request',
    sandboxPolicy: expect.objectContaining({ type: 'workspaceWrite' }),
    input: expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: 'Fix the bug' }),
      expect.objectContaining({ type: 'localImage' }),
    ]),
  }));

  const outcome = events.find((e) => e.type === 'turn_outcome')?.outcome as {
    changeSet?: { files: Array<{ path: string; status?: string }>; added: number; removed: number };
    evidence?: Array<{ label: string; status: string }>;
  };
  expect(outcome?.changeSet?.files).toEqual([{ path: 'src/app.ts', status: 'modified' }]);
  expect(outcome?.changeSet?.added).toBe(2);
  expect(outcome?.changeSet?.removed).toBe(1);
  expect(outcome?.evidence).toEqual([
    expect.objectContaining({ label: 'pnpm vitest run', status: 'passed' }),
  ]);

  const rows = getSqliteDatabase()
    .prepare('SELECT payload_json FROM transcript_entries WHERE transcript_id = ? ORDER BY seq')
    .all(session.transcriptId!) as Array<{ payload_json: string }>;
  const payloads = rows.map((r) => JSON.parse(r.payload_json));
  expect(payloads.some((p) => p.role === 'assistant' && p.content?.[0]?.type === 'thinking' && p.content[0].thinking === 'Inspecting workspace')).toBe(true);
  expect(payloads.some((p) => p.role === 'toolResult' && p.toolName === 'update_plan')).toBe(true);
  expect(payloads.some((p) => p.role === 'assistant' && p.content?.[0]?.type === 'text' && p.usage?.input === 500)).toBe(true);
});

it.each([
  ['reasoning-required', 'off', undefined],
  ['reasoning-required', 'max', 'max'],
  ['reasoning-legacy', 'max', 'xhigh'],
  ['reasoning-optional', 'off', 'none'],
])('uses advertised Codex reasoning levels for %s with %s', async (model, thinkingLevel, expectedEffort) => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-model-effort-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex model effort', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key, transcriptId: session.transcriptId!, agentId: 'codex',
    execution: { kind: 'codex', model }, thinkingLevel, runId: 'model-effort',
    content: 'Review the model effort', hasAttachmentsOrContext: false, signal: new AbortController().signal,
  }));
  const turn = requests.mock.calls.find(([method]) => method === 'turn/start')?.[1];
  expect(turn?.model).toBe(model);
  expect(turn?.effort).toBe(expectedEffort);
});

it('forwards per-session modelOverride, thinkingLevel effort, and Codex thread/name/updated title sync', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-model-title-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Title', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  onTurnStartHook.fn = ({ emit }) => {
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    queueMicrotask(() => {
      emit('thread/name/updated', { threadId: 'native-thread', threadName: 'Refactor auth flow' });
      emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'Done.' });
      emit('item/completed', { ...scope, item: { id: 'msg-1', type: 'agentMessage', text: 'Done.' } });
      emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
    });
  };

  const receivedTitles: string[] = [];
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex', model: 'gpt-5.3-codex' },
    modelOverride: 'gpt-5.4-codex',
    thinkingLevel: 'high',
    onTitleUpdated: (title) => receivedTitles.push(title),
    runId: 'title-run',
    content: 'Please refactor the auth flow',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect(receivedTitles).toEqual(['Refactor auth flow']);
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    model: 'gpt-5.4-codex',
  }));
  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    model: 'gpt-5.4-codex',
    effort: 'high',
  }));
});

it('delivers mid-turn steering to Codex via native turn/steer and persists steered user row', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-steer-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Steer', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  let finishTurn: (() => void) | undefined;
  onTurnStartHook.fn = ({ emit }) => {
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    queueMicrotask(() => {
      emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'Working on A...' });
    });
    finishTurn = () => {
      emit('item/completed', { ...scope, item: { id: 'msg-1', type: 'agentMessage', text: 'Working on A...' } });
      emit('item/agentMessage/delta', { ...scope, itemId: 'msg-2', delta: 'Switched to B.' });
      emit('item/completed', { ...scope, item: { id: 'msg-2', type: 'agentMessage', text: 'Switched to B.' } });
      emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
    };
  };

  let handled = false;
  let steered = false;
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for await (const event of runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'steer-run',
    content: 'Work on task A',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  })) {
    events.push(event);
    if (!steered && event.type === 'message_update') {
      steered = true;
      const accepted = await steerExternalTurn(session.key, 'Actually focus on task B', 'steer-run', {
        clientMessageId: 'steer-msg-1',
        onHandled: () => { handled = true; },
      });
      expect(accepted).toBe(true);
      finishTurn?.();
    }
  }

  expect(handled).toBe(true);
  expect(requests).toHaveBeenCalledWith('turn/steer', expect.objectContaining({
    threadId: 'native-thread',
    expectedTurnId: 'native-turn',
    clientUserMessageId: 'steer-msg-1',
    input: [expect.objectContaining({ type: 'text', text: 'Actually focus on task B' })],
  }));
  expect(events.some((e) =>
    e.type === 'user_message'
    && e.content === 'Actually focus on task B'
    && (e.metadata as { steered?: boolean; clientMessageId?: string } | undefined)?.steered === true
    && (e.metadata as { clientMessageId?: string } | undefined)?.clientMessageId === 'steer-msg-1',
  )).toBe(true);

  const rows = getSqliteDatabase()
    .prepare('SELECT payload_json FROM transcript_entries WHERE transcript_id = ? ORDER BY seq')
    .all(session.transcriptId!) as Array<{ payload_json: string }>;
  const payloads = rows.map((r) => JSON.parse(r.payload_json));
  expect(payloads.some((p) =>
    p.role === 'user'
    && p.content === 'Actually focus on task B'
    && p.metadata?.steered === true
    && p.metadata?.clientMessageId === 'steer-msg-1',
  )).toBe(true);
});

it('injects xopc sourceContexts (@note/@file) and enforces Plan mode read-only sandbox for Codex', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-context-plan-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Context', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);
  setSessionInteractionPolicy(session.key, { mode: 'plan', access: 'read-only' });

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'ctx-plan-run',
    content: 'Review the architecture note and plan migration',
    sourceContexts: [
      {
        refId: 'note-ref-1',
        kind: 'note',
        sourceId: 'note-123',
        version: 'v1',
        title: 'Architecture Spec',
        text: 'Use SQLite WAL mode for all local persistence.',
      },
    ],
    hasAttachmentsOrContext: true,
    signal: new AbortController().signal,
  }));

  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    approvalPolicy: 'on-request',
    sandboxPolicy: { type: 'readOnly' },
    input: [
      expect.objectContaining({
        type: 'text',
        text: expect.stringMatching(/<plan_mode>[\s\S]*<source_contexts>[\s\S]*Use SQLite WAL mode/),
      }),
    ],
  }));

  const rows = getSqliteDatabase()
    .prepare('SELECT payload_json FROM transcript_entries WHERE transcript_id = ? ORDER BY seq')
    .all(session.transcriptId!) as Array<{ payload_json: string }>;
  const userRow = rows.map((r) => JSON.parse(r.payload_json)).find((p) => p.role === 'user');
  expect(userRow?.content).toBe('Review the architecture note and plan migration');
  expect(userRow?.metadata?.sourceContexts).toEqual([
    expect.objectContaining({ kind: 'note', sourceId: 'note-123', title: 'Architecture Spec' }),
  ]);
});

it('forwards Codex serviceTierOverride and supports native thread/compact/start and thread/fork', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-control-'));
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
      { id: 'codex-ctl', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Control', workspaceRoot: root });
  const source = createConversation({ agentId: 'codex-ctl', projectId: project.id }, root);
  const target = createConversation({ agentId: 'codex-ctl', projectId: project.id }, root);

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: source.key,
    transcriptId: source.transcriptId!,
    agentId: 'codex-ctl',
    execution: { kind: 'codex' },
    serviceTierOverride: 'priority',
    runId: 'tier-run',
    content: 'Fast check',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    serviceTier: 'priority',
  }));

  const compacted = await compactExternalSession(source.key);
  expect(compacted.compacted).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/compact/start', { threadId: 'native-thread' });

  const forked = await forkExternalSession({
    sourceConversationId: source.key,
    targetConversationId: target.key,
  });
  expect(forked).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/fork', expect.objectContaining({ threadId: 'native-thread' }));
  expect(hasExternalSessionBinding(target.key)).toBe(true);

  const rolledBack = await rollbackExternalSession(source.key, 1);
  expect(rolledBack).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/rollback', { threadId: 'native-thread', numTurns: 1 });
});

it('bridges Codex mcpServer/elicitation/request (form + url) through unified external interactions', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-elicit-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Elicit', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-elicit', projectId: project.id }, root);

  onTurnStartHook.fn = ({ emit, onRequest }) => {
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    void (async () => {
      const formRes = await onRequest?.('mcpServer/elicitation/request', {
        threadId: 'native-thread',
        turnId: 'native-turn',
        serverName: 'github',
        mode: 'form',
        message: 'Configure deployment target',
        requestedSchema: {
          type: 'object',
          properties: {
            environment: { type: 'string', title: 'Environment', enum: ['staging', 'prod'] },
            dryRun: { type: 'boolean', title: 'Dry run?' },
          },
        },
        _meta: null,
      });
      if (formRes) serverReplyLog.replies.push(formRes);

      const urlRes = await onRequest?.('mcpServer/elicitation/request', {
        threadId: 'native-thread',
        turnId: 'native-turn',
        serverName: 'linear',
        mode: 'url',
        message: 'Authorize Linear access',
        url: 'https://linear.app/oauth/authorize?client_id=test',
        elicitationId: 'elicit-1',
        _meta: null,
      });
      if (urlRes) serverReplyLog.replies.push(urlRes);

      emit('item/agentMessage/delta', { ...scope, itemId: 'elicit-reply', delta: 'Elicitations completed.' });
      emit('item/completed', { ...scope, item: { type: 'agentMessage', id: 'elicit-reply', text: 'Elicitations completed.' } });
      emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
    })();
  };

  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for await (const ev of runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-elicit',
    execution: { kind: 'codex' },
    runId: 'elicit-run',
    content: 'Deploy with MCP',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  })) {
    events.push(ev);
    if (ev.type === 'clarify_request' && typeof ev.requestId === 'string') {
      const q = String(ev.question ?? '');
      if (q.includes('Environment')) {
        resolveExternalInteraction({
          id: ev.requestId,
          expectedVersion: 1,
          action: 'answer',
          response: { choiceId: 'staging', text: 'staging' },
        });
      } else if (q.includes('Dry run')) {
        resolveExternalInteraction({
          id: ev.requestId,
          expectedVersion: 1,
          action: 'answer',
          response: { choiceId: 'true', text: 'true' },
        });
      } else {
        resolveExternalInteraction({
          id: ev.requestId,
          expectedVersion: 1,
          action: 'answer',
          decision: 'approve',
        });
      }
    }
  }

  expect(serverReplyLog.replies).toEqual([
    { action: 'accept', content: { environment: 'staging', dryRun: true }, _meta: null },
    { action: 'accept', content: null, _meta: null },
  ]);
  expect(events.some((e) => e.type === 'message_end')).toBe(true);
});

it('uses the agent default workspace (and respects agent/session overrides) for direct non-Project external chats', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-default-ws-'));
  vi.stubEnv('XOPC_STATE_DIR', root);
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const configuredWorkspace = join(root, 'custom-codex-dir');
  initializeTestAgentCatalog({
    defaults: {
      models: { chat: { primary: 'openai/gpt-5', fallbacks: [] }, intents: {} },
      skills: { mode: 'all-enabled', exclude: [] },
      tools: {},
      runtime: {},
    },
    agents: [
      { id: 'main', enabled: true, profile: { name: 'Main' } },
      { id: 'codex-auto', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Auto' } },
      { id: 'codex-custom', enabled: true, workspace: configuredWorkspace, execution: { kind: 'codex' }, profile: { name: 'Codex Custom' } },
    ],
  });

  // 1. Automatic default workspace (~/.xopc/workspace-<agentId>) is created & used without any Project.
  const directSession = createConversation({ agentId: 'codex-auto' }, '');
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: directSession.key,
    transcriptId: directSession.transcriptId!,
    agentId: 'codex-auto',
    execution: { kind: 'codex' },
    runId: 'direct-auto-run',
    content: 'Check default workspace',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  const expectedAutoDir = join(root, 'workspace-codex-auto');
  expect(existsSync(expectedAutoDir)).toBe(true);
  const expectedAutoReal = realpathSync(expectedAutoDir);
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    cwd: expectedAutoReal,
  }));

  // Session control operations (compact / fork / rollback) work in direct non-Project sessions too.
  const compacted = await compactExternalSession(directSession.key);
  expect(compacted.compacted).toBe(true);
  const forkedTarget = createConversation({ agentId: 'codex-auto' }, '');
  expect(await forkExternalSession({
    sourceConversationId: directSession.key,
    targetConversationId: forkedTarget.key,
  })).toBe(true);
  expect(await rollbackExternalSession(directSession.key, 1)).toBe(true);

  // 2. Configured agent workspace override is used when set on the external agent.
  requests.mockClear();
  const customAgentSession = createConversation({ agentId: 'codex-custom' }, '');
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: customAgentSession.key,
    transcriptId: customAgentSession.transcriptId!,
    agentId: 'codex-custom',
    execution: { kind: 'codex' },
    runId: 'direct-custom-agent-run',
    content: 'Check custom agent workspace',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  expect(existsSync(configuredWorkspace)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    cwd: realpathSync(configuredWorkspace),
  }));

  // 3. Per-session workingDirectoryOverride takes precedence over agent default workspace.
  requests.mockClear();
  const sessionFolder = join(root, 'picked-session-folder');
  const overrideSession = createConversation({ agentId: 'codex-auto' }, '');
  updateSessionConfig(overrideSession.key, { workingDirectoryOverride: sessionFolder }, '');
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: overrideSession.key,
    transcriptId: overrideSession.transcriptId!,
    agentId: 'codex-auto',
    execution: { kind: 'codex' },
    runId: 'direct-session-override-run',
    content: 'Check session override workspace',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  expect(existsSync(sessionFolder)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/start', expect.objectContaining({
    cwd: realpathSync(sessionFolder),
  }));
});

it('retries Codex thread/resume on transient active-writer conflict without forking', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-writer-retry-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Retry', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  const run = (runId: string) => Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId,
    content: 'Continue task',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  await run('initial-run');
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  let resumeAttempts = 0;
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      resumeAttempts += 1;
      if (resumeAttempts === 1) {
        throw new Error('thread native-thread already has an active writer');
      }
    }
    return undefined;
  };

  const events = await run('retry-run');
  expect(resumeAttempts).toBe(2);
  expect(events.some((e) => e.type === 'error')).toBe(false);
  expect(requests).not.toHaveBeenCalledWith('thread/fork', expect.anything());
  expect(readExternalSessionBinding({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex',
    agentId: 'codex',
    cwd: realpathSync(root),
  })?.nativeSessionId).toBe('native-thread');
});

it('falls back to thread/fork and rotates the binding when a Codex thread remains locked by another writer', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-writer-fork-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex Fork Fallback', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  const run = (runId: string) => Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId,
    content: 'Keep working',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  await run('initial-run');
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  let resumeAttempts = 0;
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      resumeAttempts += 1;
      throw new Error('thread native-thread already has an active writer');
    }
    return undefined;
  };

  const events = await run('fork-fallback-run');
  expect(resumeAttempts).toBe(4);
  expect(events.some((e) => e.type === 'error')).toBe(false);
  expect(requests).toHaveBeenCalledWith('thread/fork', expect.objectContaining({
    threadId: 'native-thread',
    ephemeral: false,
  }));
  expect(requests).toHaveBeenCalledWith('turn/start', expect.objectContaining({
    threadId: 'forked-thread-99',
  }));
  expect(readExternalSessionBinding({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex',
    agentId: 'codex',
    cwd: realpathSync(root),
  })?.nativeSessionId).toBe('forked-thread-99');
});

it('rejects compact and rollback while a Codex turn is actively running', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-active-ctl-'));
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
      { id: 'codex-busy', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Busy' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Busy', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-busy', projectId: project.id }, root);

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-busy',
    execution: { kind: 'codex' },
    runId: 'seed-run',
    content: 'Seed thread',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  let finishTurn: (() => void) | undefined;
  onTurnStartHook.fn = ({ emit }) => {
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    queueMicrotask(() => {
      emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'Working...' });
    });
    finishTurn = () => {
      emit('item/completed', { ...scope, item: { id: 'msg-1', type: 'agentMessage', text: 'Working...' } });
      emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
    };
  };

  let checked = false;
  for await (const event of runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-busy',
    execution: { kind: 'codex' },
    runId: 'busy-run',
    content: 'Long task',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  })) {
    if (!checked && event.type === 'message_update') {
      checked = true;
      await expect(compactExternalSession(session.key)).rejects.toThrow('Cannot compact while Codex is running');
      await expect(rollbackExternalSession(session.key, 1)).rejects.toThrow('Cannot roll back while Codex is running');
      finishTurn?.();
    }
  }
  expect(checked).toBe(true);
});

it('surfaces an actionable error when both thread/resume and thread/fork fail on active writer lock, and retries compact', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-writer-error-'));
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
      { id: 'codex-err', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Err' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Err', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-err', projectId: project.id }, root);

  const run = (runId: string) => Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-err',
    execution: { kind: 'codex' },
    runId,
    content: 'Hello',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  await run('seed');
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      throw new Error('thread native-thread already has an active writer');
    }
    if (method === 'thread/fork') {
      throw new Error('rollout unavailable');
    }
    return undefined;
  };

  const events = await run('locked-run');
  const errorEvent = events.find((e) => e.type === 'error') as { content?: string } | undefined;
  expect(errorEvent?.content).toContain('Codex thread native-thread already has an active writer in another process');

  let compactAttempts = 0;
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      compactAttempts += 1;
      if (compactAttempts === 1) {
        throw new Error('thread native-thread already has an active writer');
      }
    }
    return undefined;
  };
  const compacted = await compactExternalSession(session.key);
  expect(compacted.compacted).toBe(true);
  expect(compactAttempts).toBe(2);
});

it('skips native thread/rollback when a failed Codex turn never started, and tags pre-rollback errors as not applied', async () => {
  const { isExternalRollbackNotAppliedError } = await import('../index.js');
  const { CodexRpcError } = await import('../drivers/codex/app-server.js');
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-rollback-safe-'));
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
      { id: 'codex-rb', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Rollback' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Rollback', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-rb', projectId: project.id }, root);

  const run = (runId: string) => Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-rb',
    execution: { kind: 'codex' },
    runId,
    content: `Turn ${runId}`,
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  // 1. Seed a completed turn so the binding exists.
  await run('turn-1');
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  // 2. Second turn fails during turn/start (Codex never created a native turn for turn-2).
  onRequestOverride.fn = (method) => {
    if (method === 'turn/start') throw new CodexRpcError('turn rejected', -32600);
    return undefined;
  };
  const failedEvents = await run('turn-2');
  expect(failedEvents.some((e) => e.type === 'error')).toBe(true);

  requests.mockClear();
  onRequestOverride.fn = undefined;
  expect(await rollbackExternalSession(session.key, 1, {
    expectedTranscriptId: session.transcriptId!,
    targetTurnId: 'turn-2',
  })).toBe(true);
  expect(requests).not.toHaveBeenCalledWith('thread/rollback', expect.anything());

  // 3. Explicit Codex JSON-RPC rejection on thread/rollback is marked as rollbackApplied === false.
  await run('turn-3');
  requests.mockClear();
  onRequestOverride.fn = (method) => {
    if (method === 'thread/rollback') throw new CodexRpcError('no turns to roll back', -32600);
    return undefined;
  };
  let caught: unknown;
  try {
    await rollbackExternalSession(session.key, 1, {
      expectedTranscriptId: session.transcriptId!,
      targetTurnId: 'turn-3',
    });
  } catch (err) {
    caught = err;
  }
  expect(isExternalRollbackNotAppliedError(caught)).toBe(true);
});

it('injects side_chat_origin handoffPrompt on Turn 1 without polluting stored user row or duplicating on Turn 2', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-handoff-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  seedTestAgentCatalog({
    agents: [{
      id: 'codex-handoff',
      enabled: true,
      profile: { name: 'Codex Handoff', description: 'External Codex' },
      execution: { kind: 'codex' },
    }],
  });
  const project = new ProjectStore().create({ name: 'Handoff Repo', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-handoff', projectId: project.id }, root);

  const { replaceTranscriptRows, loadTranscriptRowsForSession } = await import('../../../storage/sqlite/transcript-repository.js');
  replaceTranscriptRows(session.key, [
    {
      type: 'side_chat_origin',
      version: 1,
      parentConversationId: 'conv-parent-1',
      parentTranscriptId: 'tx-parent-1',
      createdAt: new Date().toISOString(),
      contentHash: 'abc123',
      handoffPrompt: '<conversation_handoff>\nPrior architectural notes from Main Assistant\n</conversation_handoff>',
      contextMessages: [
        { role: 'user', content: [{ type: 'text', text: 'Prior architectural notes' }], timestamp: Date.now() },
        { role: 'assistant', content: [{ type: 'text', text: 'Understood.' }], timestamp: Date.now() },
      ],
    } as never,
  ]);

  const runTurn = async (runId: string, prompt: string) => {
    await Array.fromAsync(runExternalProjectTurn({
      conversationId: session.key,
      transcriptId: session.transcriptId!,
      agentId: 'codex-handoff',
      execution: { kind: 'codex' },
      runId,
      content: prompt,
      hasAttachmentsOrContext: false,
      signal: new AbortController().signal,
    }));
  };

  await runTurn('handoff-run-1', 'Implement step 1');
  const turn1Start = requests.mock.calls.find(([m]) => m === 'turn/start')?.[1] as { input?: Array<{ text?: string }> } | undefined;
  const turn1WireText = JSON.stringify(turn1Start);
  expect(turn1WireText).toContain('<conversation_handoff>');
  expect(turn1WireText).toContain('Prior architectural notes from Main Assistant');
  expect(turn1WireText).toContain('Implement step 1');

  // Persisted user row in SQLite stays clean (no raw <conversation_handoff> dump in UI)
  const storedRowsAfterTurn1 = loadTranscriptRowsForSession(session.key);
  const persistedUserRow = storedRowsAfterTurn1.find((r) => (r as { role?: string }).role === 'user') as { content?: unknown };
  expect(JSON.stringify(persistedUserRow?.content)).toBe(JSON.stringify('Implement step 1'));

  // Turn 2 reuses native thread binding and does NOT re-send <conversation_handoff>
  requests.mockClear();
  await runTurn('handoff-run-2', 'Now add unit tests');
  const turn2Start = requests.mock.calls.find(([m]) => m === 'turn/start')?.[1];
  const turn2WireText = JSON.stringify(turn2Start);
  expect(turn2WireText).toContain('Now add unit tests');
  expect(turn2WireText).not.toContain('<conversation_handoff>');
});

it('rewrites leading Codex /skill invocations to $skill + SkillUserInput using live skills/list paths', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-codex-skill-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  seedTestAgentCatalog({
    agents: [{
      id: 'codex-skill-test',
      enabled: true,
      profile: { name: 'Codex Skill', description: 'External Codex' },
      execution: { kind: 'codex' },
    }],
  });
  const project = new ProjectStore().create({ name: 'Codex Skill Repo', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-skill-test', projectId: project.id }, root);
  const skillPath = join(root, '.codex/skills/review-agent/SKILL.md');

  onRequestOverride.fn = (method) => {
    if (method === 'skills/list') {
      return {
        data: [{
          skills: [
            { name: 'review-agent', description: 'Review diff', path: skillPath, enabled: true },
            { name: 'disabled-skill', description: 'Off', path: '/tmp/off/SKILL.md', enabled: false },
          ],
        }],
      };
    }
    return undefined;
  };

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-skill-test',
    execution: { kind: 'codex' },
    runId: 'run-skill-1',
    content: '/review-agent check auth edge cases',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  const skillsCall = requests.mock.calls.find(([m]) => m === 'skills/list');
  expect(skillsCall?.[1]).toEqual({ cwds: [realpathSync(root)] });

  const turnStart = requests.mock.calls.find(([m]) => m === 'turn/start')?.[1] as {
    input?: Array<Record<string, unknown>>;
  };
  expect(turnStart?.input).toEqual([
    { type: 'text', text: '$review-agent check auth edge cases', text_elements: [] },
    { type: 'skill', name: 'review-agent', path: skillPath },
  ]);

  // Unknown or disabled slash commands pass through unchanged without SkillUserInput.
  requests.mockClear();
  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-skill-test',
    execution: { kind: 'codex' },
    runId: 'run-skill-2',
    content: '/disabled-skill inspect',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  const turn2Start = requests.mock.calls.find(([m]) => m === 'turn/start')?.[1] as {
    input?: Array<Record<string, unknown>>;
  };
  expect(turn2Start?.input).toEqual([
    { type: 'text', text: '/disabled-skill inspect', text_elements: [] },
  ]);
});

it('extracts and persists ProductDeliveryEnvelope for Codex xopc MCP tool calls', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-mcp-delivery-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Delivery Repo', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  onTurnStartHook.fn = ({ emit }) => {
    const scope = { threadId: 'native-thread', turnId: 'native-turn' };
    emit('item/started', {
      ...scope,
      item: {
        type: 'mcpToolCall',
        id: 'mcp-note-1',
        server: 'xopc',
        tool: 'xopc_notes_create',
        arguments: { title: 'Spec Note', idempotencyKey: 'k-1' },
      },
    });
    emit('item/completed', {
      ...scope,
      item: {
        type: 'mcpToolCall',
        id: 'mcp-note-1',
        server: 'xopc',
        tool: 'xopc_notes_create',
        status: 'completed',
        result: {
          content: [
            { type: 'text', text: JSON.stringify({ ok: true, note: { id: 'note-42', title: 'Spec Note', markdown: 'Hello' } }) },
            { type: 'text', text: 'Open in xopc: [Spec Note](xopc://open?kind=note&id=note-42)' },
          ],
          structuredContent: { ok: true, note: { id: 'note-42', title: 'Spec Note', markdown: 'Hello' } },
        },
      },
    });
    emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'Created [Spec Note](xopc://open?kind=note&id=note-42).' });
    emit('item/completed', { ...scope, item: { type: 'agentMessage', id: 'msg-1', text: 'Created [Spec Note](xopc://open?kind=note&id=note-42).' } });
    emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
  };

  const events = await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'run-mcp-delivery',
    content: 'Create a spec note',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  const toolEnd = events.find((e) => e.type === 'tool_execution_end') as {
    result?: { details?: { delivery?: { operation?: string; primary?: { kind?: string; id?: string; title?: string } } } };
  } | undefined;
  expect(toolEnd?.result?.details?.delivery).toMatchObject({
    operation: 'created',
    primary: { kind: 'note', id: 'note-42', title: 'Spec Note' },
  });

  const rows = getSqliteDatabase()
    .prepare('SELECT role, payload_json FROM transcript_entries WHERE transcript_id = ? AND role = ?')
    .all(session.transcriptId!, 'toolResult') as Array<{ role: string; payload_json: string }>;
  expect(rows).toHaveLength(1);
  const persisted = JSON.parse(rows[0]!.payload_json) as { details?: { delivery?: unknown } };
  expect(persisted.details?.delivery).toMatchObject({
    operation: 'created',
    primary: { kind: 'note', id: 'note-42', title: 'Spec Note' },
  });
});

it('emits tool_execution_update with enriched args when external tool args arrive after tool_start', async () => {
  root = mkdtempSync(join(tmpdir(), 'xopc-external-tool-update-'));
  openXopcDatabase({ path: join(root, 'xopc.db') });
  const project = new ProjectStore().create({ name: 'Codex project', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex', projectId: project.id }, root);

  onTurnStartHook.fn = ({ emit, params }) => {
    const scope = { threadId: String(params.threadId || 'native-thread'), turnId: 'native-turn' };
    // Start fileChange without paths, then complete with concrete file changes.
    emit('item/started', {
      ...scope,
      item: { type: 'fileChange', id: 'patch-late', changes: [] },
    });
    emit('item/completed', {
      ...scope,
      item: {
        type: 'fileChange',
        id: 'patch-late',
        status: 'completed',
        changes: [
          { path: join(String(params.cwd), 'src/main.ts'), kind: { type: 'update' }, diff: '--- a\n+++ b\n+x' },
        ],
      },
    });
    emit('item/agentMessage/delta', { ...scope, itemId: 'msg-1', delta: 'Updated.' });
    emit('item/completed', { ...scope, item: { type: 'agentMessage', id: 'msg-1', text: 'Updated.' } });
    emit('turn/completed', { ...scope, turn: { id: 'native-turn', status: 'completed' } });
  };

  const events = await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex',
    execution: { kind: 'codex' },
    runId: 'run-late-args',
    content: 'Update src/main.ts',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));

  const argsUpdate = events.find(
    (e) => e.type === 'tool_execution_update' && e.toolName === 'apply_patch',
  ) as { toolCallId?: string; args?: { path?: string } } | undefined;
  expect(argsUpdate).toMatchObject({
    toolName: 'apply_patch',
    args: { path: 'src/main.ts' },
  });
});

it('rolls back paginated Codex threads via thread/revert and falls back to thread/rollback on older servers', async () => {
  const { CodexRpcError } = await import('../drivers/codex/app-server.js');
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-revert-paginated-'));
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
      { id: 'codex-rev', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Revert' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Revert', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-rev', projectId: project.id }, root);

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-rev',
    execution: { kind: 'codex' },
    runId: 'turn-1',
    content: 'First turn',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  // 1. Codex 0.179+ paginated thread: resolves beforeTurnId via thread/turns/list (desc) and calls thread/revert.
  onRequestOverride.fn = (method, params) => {
    if (method === 'thread/resume') {
      return { thread: { id: 'native-thread', historyMode: 'paginated', turns: [] } };
    }
    if (method === 'thread/turns/list') {
      if (!params.cursor) {
        return { data: [{ id: 'codex-turn-3' }], nextCursor: 'cursor-page-2' };
      }
      return { data: [{ id: 'codex-turn-2' }, { id: 'codex-turn-1' }], nextCursor: null };
    }
    if (method === 'thread/revert') {
      return { thread: { id: 'native-thread', historyMode: 'paginated', turns: [] }, turnsBackwardsCursor: null };
    }
    return undefined;
  };

  expect(await rollbackExternalSession(session.key, 2)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/revert', {
    threadId: 'native-thread',
    beforeTurnId: 'codex-turn-2',
  });
  expect(requests).not.toHaveBeenCalledWith('thread/rollback', expect.anything());
  const bindingAfterRevert = readExternalSessionBinding({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex',
    agentId: 'codex-rev',
    cwd: realpathSync(root),
  });
  expect(bindingAfterRevert?.nativeSessionId).toBe('native-thread');

  // 2. Older Codex with paginated historyMode but without thread/revert falls back to thread/rollback.
  requests.mockClear();
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      return { thread: { id: 'native-thread', historyMode: 'paginated', turns: [{ id: 'codex-turn-1' }] } };
    }
    if (method === 'thread/turns/list') {
      return { data: [{ id: 'codex-turn-1' }], nextCursor: null };
    }
    if (method === 'thread/revert') {
      throw new CodexRpcError('Invalid request: unknown variant `thread/revert`, expected one of `initialize`', -32600);
    }
    return undefined;
  };

  expect(await rollbackExternalSession(session.key, 1)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/revert', {
    threadId: 'native-thread',
    beforeTurnId: 'codex-turn-1',
  });
  expect(requests).toHaveBeenCalledWith('thread/rollback', {
    threadId: 'native-thread',
    numTurns: 1,
  });
});

it('falls back to thread/fork with beforeTurnId and rotates binding when legacy Codex thread hits removed thread/rollback', async () => {
  const { isExternalRollbackNotAppliedError } = await import('../index.js');
  const { CodexRpcError } = await import('../drivers/codex/app-server.js');
  root = mkdtempSync(join(tmpdir(), 'xopc-codex-legacy-fork-rollback-'));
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
      { id: 'codex-leg', enabled: true, execution: { kind: 'codex' }, profile: { name: 'Codex Legacy' } },
    ],
  });
  const project = new ProjectStore().create({ name: 'Codex Legacy', workspaceRoot: root });
  const session = createConversation({ agentId: 'codex-leg', projectId: project.id }, root);

  await Array.fromAsync(runExternalProjectTurn({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    agentId: 'codex-leg',
    execution: { kind: 'codex' },
    runId: 'legacy-turn-1',
    content: 'Legacy turn',
    hasAttachmentsOrContext: false,
    signal: new AbortController().signal,
  }));
  await disposeAllPooledExternalSessions(true);
  requests.mockClear();

  // 1. Legacy thread on Codex 0.179+ where thread/rollback was removed: falls back to thread/fork(beforeTurnId).
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      return {
        thread: {
          id: 'native-thread',
          historyMode: 'legacy',
          turns: [{ id: 'legacy-t1' }, { id: 'legacy-t2' }],
        },
      };
    }
    if (method === 'thread/rollback') {
      throw new CodexRpcError('Invalid request: unknown variant `thread/rollback`, expected one of `initialize`', -32600);
    }
    if (method === 'thread/fork') {
      return { thread: { id: 'forked-after-rollback-1', turns: [{ id: 'legacy-t1' }] } };
    }
    return undefined;
  };

  expect(await rollbackExternalSession(session.key, 1)).toBe(true);
  expect(requests).toHaveBeenCalledWith('thread/fork', expect.objectContaining({
    threadId: 'native-thread',
    beforeTurnId: 'legacy-t2',
    ephemeral: false,
  }));
  const rotatedBinding = readExternalSessionBinding({
    conversationId: session.key,
    transcriptId: session.transcriptId!,
    runtimeKind: 'codex',
    agentId: 'codex-leg',
    cwd: realpathSync(root),
  });
  expect(rotatedBinding?.nativeSessionId).toBe('forked-after-rollback-1');

  // 2. When no turns exist to roll back on a paginated thread, throws ExternalRollbackNotAppliedError.
  requests.mockClear();
  onRequestOverride.fn = (method) => {
    if (method === 'thread/resume') {
      return { thread: { id: 'forked-after-rollback-1', historyMode: 'paginated', turns: [] } };
    }
    if (method === 'thread/turns/list') {
      return { data: [], nextCursor: null };
    }
    return undefined;
  };
  let caught: unknown;
  try {
    await rollbackExternalSession(session.key, 1);
  } catch (err) {
    caught = err;
  }
  expect(isExternalRollbackNotAppliedError(caught)).toBe(true);
});
