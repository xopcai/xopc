import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { seedTestAgentCatalog } from '../../agent-catalog/test-support.js';
import {
  collectSessionChangedFiles,
  formatHandoffBackEntryContent,
  handoffConversationBackToAssistant,
  isSessionOriginatedFromAssistant,
} from '../handoff-back-service.js';
import { assistantAgentId } from '../repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { patchSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { appendTranscriptEntry, loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { TaskOriginRepository } from '../../tasks/task-origin-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';

function seedAdaFixture(workspaceDir: string): { agentId: string; conversationId: string } {
  const agentId = assistantAgentId('local-owner');
  const catalog = new AgentCatalogRepository();
  if (!catalog.get(agentId)) {
    catalog.create({
      id: agentId,
      enabled: true,
      workspace: workspaceDir,
      profile: { name: 'Ada' },
    }, { ready: true });
  }
  const created = createConversation({
    agentId,
    sourceChannel: 'webchat',
    name: 'Ada',
  }, workspaceDir);
  patchSessionMetadata(created.key, {
    customData: { assistant: true, ownerId: 'local-owner' },
  });
  return { agentId, conversationId: created.key };
}

describe('Assistant handoff-back service', () => {
  let root: string;
  let workspaceDir: string;
  let prevStateDir: string | undefined;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'xopc-handoff-back-'));
    workspaceDir = join(root, 'workspace');
    prevStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = root;
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase();
    seedTestAgentCatalog({ workspace: workspaceDir });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    if (prevStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = prevStateDir;
    rmSync(root, { recursive: true, force: true });
  });

  it('detects whether a session originated from Ada via metadata or task lineage', () => {
    const ada = seedAdaFixture(workspaceDir);

    const standalone = createConversation({
      agentId: 'codex-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:standalone',
      name: 'Standalone Coding Chat',
    }, workspaceDir);
    expect(isSessionOriginatedFromAssistant(standalone.key, ada.conversationId, standalone)).toBe(false);
    expect(isSessionOriginatedFromAssistant(ada.conversationId, ada.conversationId, undefined)).toBe(false);

    const fromParent = createConversation({
      agentId: 'codex-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:from-parent',
      parentConversationId: ada.conversationId,
    }, workspaceDir);
    expect(isSessionOriginatedFromAssistant(fromParent.key, ada.conversationId, fromParent)).toBe(true);

    const fromHandoff = createConversation({
      agentId: 'claude-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:from-handoff',
      customData: {
        handoffFrom: {
          conversationId: ada.conversationId,
          agentId: ada.agentId,
          createdAt: new Date().toISOString(),
          selectedCount: 4,
          omittedCount: 0,
        },
      },
    }, workspaceDir);
    expect(isSessionOriginatedFromAssistant(fromHandoff.key, ada.conversationId, fromHandoff)).toBe(true);

    const worker = createConversation({
      agentId: 'codex-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:task-worker',
    }, workspaceDir);
    const task = new TaskRepository().create({
      title: 'Refactor auth flow',
      objective: 'Refactor auth flow with tests',
      ownerAgentId: ada.agentId,
      createdAt: Date.now(),
    });
    new TaskOriginRepository().linkOrigin({
      taskId: task.id,
      conversationId: ada.conversationId,
      createdAt: Date.now(),
    });
    new TaskConversationRepository().activateExecutionSession({
      taskId: task.id,
      conversationId: worker.key,
      agentId: 'codex-agent',
    });
    expect(isSessionOriginatedFromAssistant(worker.key, ada.conversationId, worker)).toBe(true);
  });

  it('collects and merges changed files from turn_outcome rows and tool calls', () => {
    const { files, totalCount } = collectSessionChangedFiles([
      {
        type: 'custom',
        customType: 'turn_outcome',
        data: {
          version: 1,
          outcomeId: 'o-1',
          runId: 'turn-1',
          turnId: 'turn-1',
          status: 'succeeded',
          deliverables: [],
          evidence: [],
          changeSet: {
            changeSetId: 'cs-1',
            environment: 'workspace',
            files: [
              { path: './src/auth/login.ts', status: 'added', added: 40, removed: 0 },
              { path: 'src/auth/session.ts', status: 'modified', added: 10, removed: 4 },
            ],
            added: 50,
            removed: 4,
            diff: '',
          },
          createdAt: new Date().toISOString(),
        },
      } as never,
      {
        type: 'custom',
        customType: 'turn_outcome',
        data: {
          version: 1,
          outcomeId: 'o-2',
          runId: 'turn-2',
          turnId: 'turn-2',
          status: 'succeeded',
          deliverables: [],
          evidence: [],
          changeSet: {
            changeSetId: 'cs-2',
            environment: 'workspace',
            files: [
              { path: 'src/auth/login.ts', status: 'modified', added: 5, removed: 2 },
              { path: 'src/legacy.ts', status: 'deleted', added: 0, removed: 20 },
            ],
            added: 5,
            removed: 22,
            diff: '',
          },
          createdAt: new Date().toISOString(),
        },
      } as never,
      {
        role: 'assistant',
        turnId: 'turn-3',
        content: [
          {
            type: 'toolCall',
            id: 'tc-1',
            name: 'edit_file',
            arguments: { path: 'web/src/app.tsx' },
          },
        ],
        timestamp: Date.now(),
      } as never,
    ]);

    expect(totalCount).toBe(4);
    expect(files).toEqual([
      { path: 'src/auth/login.ts', status: 'added', added: 45, removed: 2 },
      { path: 'src/auth/session.ts', status: 'modified', added: 10, removed: 4 },
      { path: 'src/legacy.ts', status: 'deleted', added: 0, removed: 20 },
      { path: 'web/src/app.tsx', status: 'modified' },
    ]);
  });

  it('summarizes the full conversation with LLM and appends changed files list into Ada timeline', async () => {
    const ada = seedAdaFixture(workspaceDir);
    const source = createConversation({
      agentId: 'codex-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:pair-session',
      name: '登录模块重构',
      parentConversationId: ada.conversationId,
    }, workspaceDir);

    appendTranscriptEntry(source.key, {
      role: 'user',
      content: '请帮我排查登录过期后跳转异常的问题，并补上单元测试。',
      timestamp: Date.now(),
    });
    appendTranscriptEntry(source.key, {
      role: 'assistant',
      content: [{ type: 'text', text: '我定位到 token 刷新竞态问题，先修改 auth-client.ts。' }],
      timestamp: Date.now(),
    } as never);
    appendTranscriptEntry(source.key, {
      role: 'user',
      content: '改完后顺便跑一下测试确认。',
      timestamp: Date.now(),
    });
    appendTranscriptEntry(source.key, {
      role: 'assistant',
      content: [{ type: 'text', text: '已修复竞态并补充 3 个单测，全部通过。' }],
      timestamp: Date.now(),
    } as never);
    appendTranscriptEntry(source.key, {
      type: 'custom',
      customType: 'turn_outcome',
      data: {
        version: 1,
        outcomeId: 'o-1',
        runId: 'turn-2',
        turnId: 'turn-2',
        status: 'succeeded',
        deliverables: [],
        evidence: [],
        changeSet: {
          changeSetId: 'cs-1',
          environment: 'workspace',
          files: [
            { path: 'src/auth/client.ts', status: 'modified', added: 18, removed: 6 },
            { path: 'src/auth/__tests__/client.test.ts', status: 'added', added: 64, removed: 0 },
          ],
          added: 82,
          removed: 6,
          diff: '',
        },
        createdAt: new Date().toISOString(),
      },
      timestamp: Date.now(),
    } as never);

    const summarizer = vi.fn(async ({ userPrompt }) => {
      expect(userPrompt).toContain('排查登录过期后跳转异常');
      expect(userPrompt).toContain('已修复竞态并补充 3 个单测');
      expect(userPrompt).toContain('src/auth/client.ts');
      return '已完成登录过期跳转异常修复并补齐单测。\n\n- 修复了 token 刷新并发竞态\n- 新增 3 个回归单元测试并全部通过';
    });

    const result = await handoffConversationBackToAssistant({
      sourceConversationId: source.key,
      summarizer,
    });

    expect(summarizer).toHaveBeenCalledTimes(1);
    expect(result.targetConversationId).toBe(ada.conversationId);
    expect(result.summaryMode).toBe('llm');
    expect(result.changedFiles).toHaveLength(2);

    const adaRows = loadTranscriptRowsForSession(ada.conversationId);
    const handoffRow = adaRows.at(-1) as {
      role?: string;
      customType?: string;
      content?: string;
      details?: { changedFiles?: unknown[]; summaryMode?: string };
    };
    expect(handoffRow.role).toBe('custom');
    expect(handoffRow.customType).toBe('session_handoff_back');
    expect(handoffRow.content).toContain('已从「登录模块重构」带回整段对话摘要');
    expect(handoffRow.content).toContain('已完成登录过期跳转异常修复并补齐单测');
    expect(handoffRow.content).toContain('### 改动文件清单（2 个文件）');
    expect(handoffRow.content).toContain('[src/auth/client.ts](xopc://workspace/file?path=src%2Fauth%2Fclient.ts) (+18 / -6)');
    expect(handoffRow.content).toContain('[src/auth/__tests__/client.test.ts](xopc://workspace/file?path=src%2Fauth%2F__tests__%2Fclient.test.ts) (+64 / -0)');
    expect(handoffRow.details?.summaryMode).toBe('llm');
    expect(handoffRow.details?.changedFiles).toHaveLength(2);
  });

  it('falls back to a whole-conversation deterministic summary when LLM summarization fails', async () => {
    const ada = seedAdaFixture(workspaceDir);
    const source = createConversation({
      agentId: 'codex-agent',
      sourceChannel: 'webchat',
      sourceChatId: 'default:direct:fallback-session',
      name: 'API Timeout Fix',
    }, workspaceDir);

    appendTranscriptEntry(source.key, {
      role: 'user',
      content: 'Investigate why webhook retries hang on 504.',
      timestamp: Date.now(),
    });
    appendTranscriptEntry(source.key, {
      role: 'assistant',
      content: [{ type: 'text', text: 'Added AbortSignal timeout and capped backoff retries to 3 attempts.' }],
      timestamp: Date.now(),
    } as never);

    const result = await handoffConversationBackToAssistant({
      sourceConversationId: source.key,
      summarizer: async () => {
        throw new Error('provider unavailable');
      },
    });

    expect(result.summaryMode).toBe('fallback');
    expect(result.summary).toContain('Investigate why webhook retries hang on 504.');
    expect(result.summary).toContain('Added AbortSignal timeout');

    const formatted = formatHandoffBackEntryContent({
      title: 'API Timeout Fix',
      summary: result.summary,
      changedFiles: [{ path: 'src/webhook.ts', status: 'deleted' }],
      zh: false,
    });
    expect(formatted).toContain('### Changed Files (1)');
    expect(formatted).toContain('- `deleted` `src/webhook.ts`');
    expect(getSqliteDatabase().prepare('SELECT 1').get()).toBeTruthy();
  });
});
