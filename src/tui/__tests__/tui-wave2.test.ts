import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { captureTurnCheckpoint } from '../../agent/external/checkpoint.js';
import { initializeTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../config/schema.js';
import { SessionIndex } from '../../session/index.js';
import {
  appendTranscriptEntry,
  closeXopcDatabase,
  ensureSessionRecord,
  loadTranscriptRowsForSession,
} from '../../storage/sqlite/index.js';
import { runTuiProjectCommand } from '../commands/project-command.js';
import { runTuiRewindCommand } from '../commands/rewind-command.js';
import {
  listTuiCheckpoints,
  recordTurnCheckpointIndex,
  rewindTuiSession,
} from '../rewind-service.js';
import {
  appendTuiSideChatExchange,
  buildTuiSidePromptWithHistory,
  clearTuiSideChatHistory,
  formatTuiSideHistory,
  getTuiSideChatHistory,
} from '../side-chat-store.js';
import type { TuiBackend, TuiProjectSummary } from '../tui-backend.js';
import { getSlashCommands } from '../tui-commands.js';
import { createTuiSideChat } from '../tui-side-chat.js';
import { attachTuiTerminal } from '../tui-terminal.js';
import { createInitialState } from '../tui-types.js';

describe('TUI Wave 2 deep interactive capabilities', () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    closeXopcDatabase();
    vi.unstubAllEnvs();
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it('exposes /project and /rewind in both local and Gateway slash commands', () => {
    const remoteCommands = getSlashCommands(false).map((cmd) => cmd.name);
    expect(remoteCommands).toContain('project');
    expect(remoteCommands).toContain('rewind');
    expect(remoteCommands).toContain('terminal');
    expect(remoteCommands).toContain('side');
  });

  it('persists and clears /side history in SQLite and wires /side history|clear commands', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xopc-wave2-side-'));
    vi.stubEnv('XOPC_STATE_DIR', tempDir);
    initializeTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace: tempDir }] });
    const convId = '11111111-1111-4111-8111-111111111111';
    ensureSessionRecord(convId, tempDir, { agentId: 'main' });

    expect(getTuiSideChatHistory(convId)).toEqual([]);
    appendTuiSideChatExchange(convId, 'What port is gateway?', 'Default port is 18790.', 1000);
    const saved = getTuiSideChatHistory(convId);
    expect(saved).toHaveLength(2);
    expect(saved[0]?.text).toBe('What port is gateway?');
    expect(saved[1]?.text).toBe('Default port is 18790.');
    expect(buildTuiSidePromptWithHistory(saved, 'And TLS?')).toContain('Default port is 18790.');
    expect(formatTuiSideHistory(saved)).toContain('## You');

    const shown: string[] = [];
    const notices: string[] = [];
    const sideQuery = vi.fn(async (_id: string, q: string, opts?: { persist?: boolean }) => {
      if (opts?.persist) appendTuiSideChatExchange(convId, q, 'TLS is optional.');
      return { text: 'TLS is optional.' };
    });

    const runSide = createTuiSideChat({
      client: {
        sideQuery,
        getSideHistory: async (id) => getTuiSideChatHistory(id),
        clearSideHistory: async (id) => { clearTuiSideChatHistory(id); },
      },
      conversationId: () => convId,
      input: async () => undefined,
      show: (text) => shown.push(text),
      notice: (msg) => notices.push(msg),
    });

    await runSide('history');
    expect(shown[0]).toContain('Default port is 18790.');

    await runSide('And TLS?');
    expect(sideQuery).toHaveBeenCalledWith(convId, 'And TLS?', expect.objectContaining({ persist: true }));
    expect(getTuiSideChatHistory(convId)).toHaveLength(4);

    await runSide('clear');
    expect(getTuiSideChatHistory(convId)).toEqual([]);
    expect(notices.some((msg) => msg.includes('Cleared'))).toBe(true);
  });

  it('runs /project subcommands transparently via a remote Gateway TuiBackend', async () => {
    const projectStore: TuiProjectSummary[] = [
      {
        id: 'proj-1',
        slug: 'alpha',
        name: 'Alpha App',
        status: 'active',
        defaultAgentId: 'coder',
        workspaceRoot: '/srv/alpha',
        sessionCount: 2,
        taskCount: 3,
        activeTaskCount: 1,
      },
    ];
    let attachedProjectId: string | undefined;

    const fakeBackend = {
      getSessionInfo: async () => ({ projectId: attachedProjectId }),
      listProjects: async () => [...projectStore],
      getProject: async (ref: string) => projectStore.find((p) => p.id === ref || p.slug === ref) ?? null,
      createProject: async (input: { name?: string; workspaceRoot?: string; defaultAgentId?: string }) => {
        const created: TuiProjectSummary = {
          id: 'proj-2',
          slug: 'beta',
          name: input.name ?? 'Beta',
          status: 'active',
          defaultAgentId: input.defaultAgentId ?? 'main',
          workspaceRoot: input.workspaceRoot,
        };
        projectStore.push(created);
        return created;
      },
      updateProject: async (id: string, patch: { status?: 'active' | 'paused' | 'archived'; defaultAgentId?: string | null }) => {
        const target = projectStore.find((p) => p.id === id)!;
        if (patch.status) target.status = patch.status;
        if (patch.defaultAgentId !== undefined) target.defaultAgentId = patch.defaultAgentId;
        return target;
      },
      attachSessionProject: async (_cid: string, pid: string) => { attachedProjectId = pid; },
      detachSessionProject: async () => { attachedProjectId = undefined; },
      listProjectSessions: async () => ['sess-1', 'sess-2'],
      listProjectTasks: async () => [{ id: 'task-1', phase: 'in_progress', title: 'Ship Wave 2' }],
    } as unknown as TuiBackend;

    const state = createInitialState('conv-remote-1');
    const listRes = await runTuiProjectCommand(state, 'list', fakeBackend);
    expect(listRes.output).toContain('alpha [active] Alpha App');

    const attachRes = await runTuiProjectCommand(state, 'attach alpha', fakeBackend);
    expect(attachRes.mutated).toBe(true);
    expect(state.sessionInfo.projectId).toBe('proj-1');

    const statusRes = await runTuiProjectCommand(state, 'status', fakeBackend);
    expect(statusRes.output).toContain('Alpha App [active]');
    expect(statusRes.output).toContain('Tasks: 3 (1 active)');

    const tasksRes = await runTuiProjectCommand(state, 'tasks', fakeBackend);
    expect(tasksRes.output).toContain('Ship Wave 2');

    const detachRes = await runTuiProjectCommand(state, 'detach', fakeBackend);
    expect(detachRes.mutated).toBe(true);
    expect(state.sessionInfo.projectId).toBeUndefined();
  });

  it('captures Git turn checkpoints and rewinds both workspace files and conversation transcript', async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xopc-wave2-rewind-'));
    vi.stubEnv('XOPC_STATE_DIR', tempDir);
    const workspace = join(tempDir, 'repo');
    execFileSync('git', ['init', '-q', workspace]);
    await writeFile(join(workspace, 'app.ts'), 'export const v = 1;\n');
    execFileSync('git', ['add', 'app.ts'], { cwd: workspace });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init'], { cwd: workspace });

    initializeTestAgentCatalog({ agents: [{ id: 'main', enabled: true, workspace }] });
    const config = ConfigSchema.parse({});
    const sessionIndex = new SessionIndex({ config });
    await sessionIndex.initialize();
    const convId = '22222222-2222-4222-8222-222222222222';
    ensureSessionRecord(convId, workspace, { agentId: 'main' });

    // Turn 1: no file edits
    appendTranscriptEntry(convId, { role: 'user', content: 'Explain app.ts', timestamp: 100 });
    appendTranscriptEntry(convId, { role: 'assistant', content: [{ type: 'text', text: 'It exports v = 1.' }], timestamp: 101 });

    // Turn 2: edits app.ts with Git checkpoint captured before & after
    await captureTurnCheckpoint({ cwd: workspace, conversationId: convId, turnId: 'run-2', stage: 'before' });
    appendTranscriptEntry(convId, { role: 'user', content: 'Bump v to 2', timestamp: 200 });
    await writeFile(join(workspace, 'app.ts'), 'export const v = 2;\n');
    appendTranscriptEntry(convId, { role: 'assistant', content: [{ type: 'text', text: 'Updated v to 2.' }], timestamp: 201 });
    await captureTurnCheckpoint({ cwd: workspace, conversationId: convId, turnId: 'run-2', stage: 'after' });
    recordTurnCheckpointIndex(convId, {
      turnId: 'run-2',
      userRoundIndex: 1,
      promptPreview: 'Bump v to 2',
      createdAt: 201,
      hasBefore: true,
      hasAfter: true,
    });

    const checkpoints = await listTuiCheckpoints(convId, workspace);
    expect(checkpoints).toHaveLength(2);
    expect(checkpoints[1]).toMatchObject({
      userRoundIndex: 1,
      turnNumber: 2,
      turnId: 'run-2',
      hasWorkspaceCheckpoint: true,
      filesChanged: 1,
    });

    // Rewind both conversation and workspace via interactive command helper
    const state = createInitialState(convId);
    let restoredPrompt = '';
    let reloaded = false;
    const fakeBackend = {
      listCheckpoints: async () => checkpoints,
      rewindSession: async (_id: string, opts: { userRoundIndex: number; turnId?: string; mode: 'both' | 'conversation' | 'workspace' }) =>
        rewindTuiSession({
          conversationId: convId,
          workspace,
          sessionIndex,
          userRoundIndex: opts.userRoundIndex,
          turnId: opts.turnId,
          mode: opts.mode,
        }),
    } as unknown as TuiBackend;

    const summary = await runTuiRewindCommand('last', {
      client: fakeBackend,
      state,
      choose: async () => 'Rewind conversation & workspace',
      showText: () => {},
      reloadHistory: async () => { reloaded = true; },
      restorePrompt: (text) => { restoredPrompt = text; },
    });

    expect(summary).toContain('Rewind complete');
    expect(reloaded).toBe(true);
    expect(restoredPrompt).toBe('Bump v to 2');
    expect(await readFile(join(workspace, 'app.ts'), 'utf8')).toBe('export const v = 1;\n');
    expect(loadTranscriptRowsForSession(convId)).toHaveLength(2);
  });

  it('flushes handshake PTY snapshot AFTER clearing the screen in attachTuiTerminal', async () => {
    const writes: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    try {
      const fakeClient = {
        attachJobStream: async (_cid: string, _id: string, callbacks: {
          onSnapshot?: (s: { data: string; offset: number; cols: number; rows: number; status: string }) => void;
          onOutput: (chunk: string, offset?: number) => void;
        }) => {
          // Simulate synchronous snapshot delivery during handshake (as EmbeddedBackend does)
          callbacks.onSnapshot?.({ data: 'PROMPT$ ', offset: 8, cols: 80, rows: 24, status: 'running' });
          let resolveDone!: () => void;
          const done = new Promise<void>((resolve) => { resolveDone = resolve; });
          queueMicrotask(() => {
            callbacks.onOutput('hello\n', 14);
            resolveDone();
          });
          return {
            write: () => {},
            resize: () => {},
            close: () => resolveDone(),
            done,
          };
        },
      } as unknown as TuiBackend;

      await attachTuiTerminal(fakeClient, 'conv-1', 'job-1');
      const full = writes.join('');
      const clearIdx = full.indexOf('\x1b[2J\x1b[H');
      const snapIdx = full.indexOf('PROMPT$ ');
      const liveIdx = full.indexOf('hello\n');
      expect(clearIdx).toBeGreaterThanOrEqual(0);
      expect(snapIdx).toBeGreaterThan(clearIdx);
      expect(liveIdx).toBeGreaterThan(snapIdx);
    } finally {
      writeSpy.mockRestore();
    }
  });
});
