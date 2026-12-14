import { requireXopcDatabase as openFixtureDatabase } from '../../storage/sqlite/connection.js';
import { ensureSessionRecord as ensureFixtureConversation } from '../../storage/sqlite/session-repository.js';
function seedConversationFixtures(): void {
  openFixtureDatabase();
  ensureFixtureConversation("93f3b84c-0412-4376-8038-5f50e2da49d8", '', {"agentId":"main","sourceChannel":"webchat","sourceChatId":"environment-test","sessionType":"chat","routing":{"agentId":"main","source":"webchat","accountId":"default","peerKind":"direct","peerId":"environment-test"}});
}
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import { ProjectService } from '../../projects/project-service.js';
import { effectiveWorkspacePathForSession } from '../../session/session-workspace.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { LocalWorktreeManager } from '../local-worktree-manager.js';
import {
  ActiveEnvironmentRunsError,
  ManagedWorktreesExistError,
  SessionEnvironmentService,
} from '../session-environment-service.js';
import { ExecutionEnvironmentStore } from '../store.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';

const CONVERSATION_ID = "93f3b84c-0412-4376-8038-5f50e2da49d8";

const config = ConfigSchema.parse({});

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

describe('SessionEnvironmentService', () => {
  let stateDir: string;
  let repositoryRoot: string;
  let service: SessionEnvironmentService;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'xopc-session-environment-'));
    repositoryRoot = join(stateDir, 'repository');
    mkdirSync(repositoryRoot, { recursive: true });
    git(repositoryRoot, ['init', '-b', 'main']);
    git(repositoryRoot, ['config', 'user.email', 'test@xopc.local']);
    git(repositoryRoot, ['config', 'user.name', 'xopc test']);
    writeFileSync(join(repositoryRoot, 'package.json'), '{"name":"environment-test"}');
    git(repositoryRoot, ['add', 'package.json']);
    git(repositoryRoot, ['commit', '-m', 'initial']);

    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(stateDir, 'xopc.db') });
    seedTestAgentCatalog({ agents: [{ id: 'main', workspace: '/tmp/xopc-default-workspace' }] });
    const store = new ExecutionEnvironmentStore();
    service = new SessionEnvironmentService({
      store,
      worktrees: new LocalWorktreeManager({ store, stateDir }),
    });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('binds a session to its isolated worktree and removes it on release', async () => {
    seedConversationFixtures();
    const project = new ProjectService().create({ workspaceRoot: repositoryRoot });

    const environment = await service.attach({ conversationId: CONVERSATION_ID, project, mode: 'managed_worktree' });

    expect(environment).toMatchObject({ kind: 'managed_worktree', status: 'ready' });
    expect(existsSync(environment.rootPath)).toBe(true);
    expect(effectiveWorkspacePathForSession(config, CONVERSATION_ID, null, project)).toBe(environment.rootPath);

    await service.release(CONVERSATION_ID);

    expect(service.get(CONVERSATION_ID)).toBeUndefined();
    expect(existsSync(environment.rootPath)).toBe(false);
  });

  it('requires an explicit release before changing execution mode', async () => {
    seedConversationFixtures();
    const project = new ProjectService().create({ workspaceRoot: repositoryRoot });
    const environment = await service.attach({ conversationId: CONVERSATION_ID, project });
    expect(environment.kind).toBe('local_checkout');

    await expect(service.attach({
      conversationId: CONVERSATION_ID,
      project,
      mode: 'managed_worktree',
    })).rejects.toThrow(/release it before switching/);
  });

  it('keeps worktree changes after releasing the session when cleanup is unsafe', async () => {
    seedConversationFixtures();
    const project = new ProjectService().create({ workspaceRoot: repositoryRoot });
    const environment = await service.attach({ conversationId: CONVERSATION_ID, project, mode: 'managed_worktree' });
    writeFileSync(join(environment.rootPath, 'unfinished.txt'), 'Keep this work');

    await expect(service.release(CONVERSATION_ID)).rejects.toThrow();

    expect(service.get(CONVERSATION_ID)?.id).toBe(environment.id);
    expect((await service.attach({ conversationId: CONVERSATION_ID, project })).status).toBe('ready');
    expect(existsSync(join(environment.rootPath, 'unfinished.txt'))).toBe(true);
  });

  it('can release a session while explicitly retaining its managed worktree', async () => {
    seedConversationFixtures();
    const project = new ProjectService().create({ workspaceRoot: repositoryRoot });
    const environment = await service.attach({ conversationId: CONVERSATION_ID, project, mode: 'managed_worktree' });

    await service.release(CONVERSATION_ID, false);

    expect(service.get(CONVERSATION_ID)).toBeUndefined();
    expect(existsSync(environment.rootPath)).toBe(true);
    expect(environment.kind).toBe('managed_worktree');
  });

  it('relocates a project local_checkout after the original folder disappears and clears stale external bindings', async () => {
    seedConversationFixtures();
    const projects = new ProjectService();
    const project = projects.create({ workspaceRoot: repositoryRoot });
    const originalEnv = await service.attach({ conversationId: CONVERSATION_ID, project });

    // Simulate an external runtime session bound to the old cwd.
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), CONVERSATION_ID)!;
    getSqliteDatabase()
      .prepare(`INSERT INTO external_agent_session_bindings (
        transcript_id, runtime_kind, agent_id, cwd, native_session_id, updated_at
      ) VALUES (?, 'codex', 'codex-1', ?, 'native-1', ?)`)
      .run(transcriptId, originalEnv.rootPath, Date.now());

    // Original directory disappears on disk, new directory exists elsewhere.
    rmSync(repositoryRoot, { recursive: true, force: true });
    const relocatedRoot = join(stateDir, 'relocated-repo');
    mkdirSync(relocatedRoot, { recursive: true });

    const result = await service.relocateProjectLocalCheckout({
      projectId: project.id,
      projects,
      workspaceRoot: relocatedRoot,
    });

    const canonicalRelocated = realpathSync(relocatedRoot);
    expect(result.project.workspaceRoot).toBe(canonicalRelocated);
    expect(result.reboundConversationIds).toEqual([CONVERSATION_ID]);
    expect(result.environment?.rootPath).toBe(canonicalRelocated);
    expect(service.get(CONVERSATION_ID)?.rootPath).toBe(canonicalRelocated);
    expect(new ExecutionEnvironmentStore().get(originalEnv.id)?.status).toBe('deleted');

    // Stale external session binding for the old cwd should have been cleared.
    const remainingExternal = getSqliteDatabase()
      .prepare('SELECT 1 FROM external_agent_session_bindings WHERE transcript_id = ?')
      .get(transcriptId);
    expect(remainingExternal).toBeUndefined();
  });

  it('refuses to relocate a project while managed worktrees or active runs exist', async () => {
    seedConversationFixtures();
    const projects = new ProjectService();
    const project = projects.create({ workspaceRoot: repositoryRoot });
    const nextRoot = join(stateDir, 'next-repo');
    mkdirSync(nextRoot, { recursive: true });

    await service.attach({ conversationId: CONVERSATION_ID, project });
    await expect(service.relocateProjectLocalCheckout({
      projectId: project.id,
      projects,
      workspaceRoot: nextRoot,
      isConversationActive: (id) => id === CONVERSATION_ID,
    })).rejects.toBeInstanceOf(ActiveEnvironmentRunsError);

    await service.release(CONVERSATION_ID);
    await service.attach({ conversationId: CONVERSATION_ID, project, mode: 'managed_worktree' });
    await expect(service.relocateProjectLocalCheckout({
      projectId: project.id,
      projects,
      workspaceRoot: nextRoot,
    })).rejects.toBeInstanceOf(ManagedWorktreesExistError);
  });
});
