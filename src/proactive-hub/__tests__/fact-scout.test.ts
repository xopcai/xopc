import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssistantMessage } from '@earendil-works/pi-ai/compat';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { assistantAgentId } from '../../assistant/identity.js';
import { assistantConversationId } from '../../assistant/repository.js';
import { ConfigSchema } from '../../config/schema.js';
import { setSessionConfig } from '../../storage/sqlite/config-repository.js';
import { transcriptRowsToClientHistory } from '../../session/client-history.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/connection.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/index.js';
import { loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { executeFactScoutTool } from '../scout-toolbox.js';
import { runFactScout } from '../fact-scout.js';
import { ProactiveHubService } from '../triage-service.js';
import { getProactivitySettings, patchProactivitySettings } from '../proactivity/settings.js';
import type { CoalescedSignal } from '../types.js';

function makeAssistantMessage(content: AssistantMessage['content']): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'openai',
    model: 'test-model',
    usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: content.some(b => b.type === 'toolCall') ? 'toolUse' : 'stop',
    timestamp: Date.now(),
  };
}

describe('Phase 3: FactScout Read-Only Verifier & QuickAction Closure', () => {
  let tempDir: string;
  let repoDir: string;
  let outsideFile: string;
  const ownerId = 'owner-1';
  const projectId = 'proj-app-core';

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-fact-scout-'));
    repoDir = join(tempDir, 'repo');
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, 'deploy-order.json'), JSON.stringify({
      rolloutStages: ['worker-svc', 'api-svc'],
    }, null, 2));
    writeFileSync(join(repoDir, '.env'), 'SECRET_KEY=super-secret-value\n');
    outsideFile = join(tempDir, 'outside.txt');
    writeFileSync(outsideFile, 'outside secret');
    symlinkSync(outsideFile, join(repoDir, 'escape-link.txt'));

    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(tempDir, 'xopc.db') });
    const now = Date.now();
    getSqliteDatabase().prepare(`
      INSERT OR REPLACE INTO projects(project_id, name, slug, status, workspace_root, created_at, updated_at)
      VALUES (?, 'app-core', 'app-core', 'active', ?, ?, ?)
    `).run(projectId, repoDir, now, now);
  });

  afterEach(() => {
    closeXopcDatabase();
    rmSync(tempDir, { recursive: true, force: true });
  });

  function makeSignal(overrides: Partial<CoalescedSignal> = {}): CoalescedSignal {
    const now = Date.now();
    return {
      ownerId,
      coalesceKey: `project:${projectId}:entity:github:pr:acme/app-core#412`,
      source: 'signal-hook:hk_pr',
      eventType: 'signal.inbound.github.pull_request_review.submitted',
      subjectKind: 'pr',
      subjectId: 'acme/app-core#412',
      trust: 'untrusted_webhook',
      latestEventId: 'evt-2',
      eventIds: ['evt-1', 'evt-2'],
      eventCount: 2,
      payload: {
        providerPreset: 'github',
        repositoryFullName: 'acme/app-core',
        prNumber: 412,
        projectId,
        title: 'app-core #412 review updates',
        summary: 'Alice requested changes and verified reset endpoint.',
        urgent: true,
      },
      contentFingerprint: 'fp-1',
      routeHint: 'force_scout',
      windowStartedAt: now - 10_000,
      flushAfter: now - 1_000,
      status: 'processing',
      leaseUntil: now + 30_000,
      updatedAt: now,
      ...overrides,
    };
  }

  it('enforces hard read-only security boundaries on local project, write tools, and cross-source connector probes', async () => {
    const config = ConfigSchema.parse({});
    const ctx = {
      ownerId,
      agentId: 'main',
      projectId,
      signal: makeSignal(),
      config,
      now: Date.now(),
      executeConnectorRead: vi.fn(async () => ({ comments: ['ok'] })),
    };

    // 1) Traversal outside bound project -> blocked
    const traversal = await executeFactScoutTool('inspect_bound_project', { mode: 'read_file', path: '../outside.txt' }, ctx);
    expect(traversal.ok).toBe(false);
    expect(traversal.error).toBe('read_file_rejected');

    // 2) Symlink escaping project root -> blocked
    const symlinkEscape = await executeFactScoutTool('inspect_bound_project', { mode: 'read_file', path: 'escape-link.txt' }, ctx);
    expect(symlinkEscape.ok).toBe(false);
    expect(symlinkEscape.error).toBe('read_file_rejected');

    // 3) Sensitive .env file -> blocked
    const envRead = await executeFactScoutTool('inspect_bound_project', { mode: 'read_file', path: '.env' }, ctx);
    expect(envRead.ok).toBe(false);
    expect(envRead.error).toBe('read_file_rejected');

    // 4) Non-read write tool -> blocked
    const writeAttempt = await executeFactScoutTool('write_file', { path: 'x.txt', content: 'hacked' }, ctx);
    expect(writeAttempt.ok).toBe(false);
    expect(writeAttempt.error).toBe('write_tool_blocked');

    // 5) Cross-source connector probe (GitHub signal probing Gmail) -> blocked
    const crossSource = await executeFactScoutTool('fetch_source_detail', {
      recipe: 'gmail_thread_detail',
      resourceId: 'msg-1',
    }, ctx);
    expect(crossSource.ok).toBe(false);
    expect(crossSource.error).toBe('cross_source_blocked');
    expect(ctx.executeConnectorRead).not.toHaveBeenCalled();

    // 6) Legitimate bound project read & same-source GitHub detail fetch -> allowed and wrapped
    const validLocal = await executeFactScoutTool('inspect_bound_project', {
      mode: 'read_file',
      path: 'deploy-order.json',
      startLine: 1,
      endLine: 20,
    }, ctx);
    expect(validLocal.ok).toBe(true);
    expect(validLocal.evidenceRef).toBe(`local:${projectId}:deploy-order.json#L1-L6`);
    expect(validLocal.content).toContain('worker-svc');

    // Grep with path='.' searches bound project root cleanly.
    const rootGrep = await executeFactScoutTool('inspect_bound_project', {
      mode: 'grep',
      path: '.',
      query: 'rolloutStages',
    }, ctx);
    expect(rootGrep.ok).toBe(true);
    expect(rootGrep.content).toContain('deploy-order.json');

    // read_file on a directory is rejected cleanly.
    mkdirSync(join(repoDir, 'subdir'), { recursive: true });
    const dirRead = await executeFactScoutTool('inspect_bound_project', {
      mode: 'read_file',
      path: 'subdir',
    }, ctx);
    expect(dirRead.ok).toBe(false);
    expect(dirRead.error).toBe('read_file_rejected');

    const validGithub = await executeFactScoutTool('fetch_source_detail', {
      recipe: 'github_pr_reviews',
      resourceId: '412',
      repo: 'acme/app-core',
    }, ctx);
    expect(validGithub.ok).toBe(true);
    expect(validGithub.evidenceRef).toBe('connector:github:412');
    expect(validGithub.content).toContain('<UNTRUSTED_EVIDENCE');

    // 7) Verify all 4 allowlisted connector recipes pass static read-only checks when matching their own toolkit
    for (const [recipe, toolkit] of [
      ['github_pr_reviews', 'github'],
      ['linear_issue_detail', 'linear'],
      ['gmail_thread_detail', 'gmail'],
      ['calendar_event_detail', 'googlecalendar'],
    ] as const) {
      const res = await executeFactScoutTool('fetch_source_detail', {
        recipe,
        resourceId: 'res-1',
        ...(toolkit === 'github' ? { repo: 'org/repo' } : {}),
      }, {
        ...ctx,
        signal: makeSignal({ source: `composio:${toolkit}`, payload: { toolkit } }),
      });
      expect(res.ok, `recipe ${recipe} should pass read-only guards`).toBe(true);
    }
  });

  it('runs bounded multi-turn FactScout, accumulates dynamic evidenceRefs, and enforces tool call cap', async () => {
    const config = ConfigSchema.parse({});
    const signal = makeSignal();
    let observedTurnTools: boolean[] = [];

    const result = await runFactScout({
      initialPrompt: 'Verify #412 review comments against local deploy-order.json',
      toolContext: {
        ownerId,
        agentId: 'main',
        projectId,
        signal,
        config,
        now: Date.now(),
        executeConnectorRead: vi.fn(async () => ([
          { author: 'alice', body: 'Worker must roll out before API service.' },
        ])),
      },
      initialAllowedEvidenceRefs: ['event:evt-2'],
      maxTurns: 4,
      maxToolCalls: 2,
      runTurn: async ({ toolsEnabled, turnIndex }) => {
        observedTurnTools.push(toolsEnabled);
        if (turnIndex === 0) {
          return makeAssistantMessage([
            {
              type: 'toolCall',
              id: 'tc-1',
              name: 'fetch_source_detail',
              arguments: { recipe: 'github_pr_reviews', resourceId: '412', repo: 'acme/app-core' },
            },
            {
              type: 'toolCall',
              id: 'tc-2',
              name: 'inspect_bound_project',
              arguments: { mode: 'read_file', path: 'deploy-order.json', startLine: 1, endLine: 20 },
            },
            // Third call exceeds maxToolCalls=2 and must be rejected without executing.
            {
              type: 'toolCall',
              id: 'tc-3',
              name: 'inspect_bound_project',
              arguments: { mode: 'grep', query: 'api-svc' },
            },
          ]);
        }
        return makeAssistantMessage([{
          type: 'text',
          text: JSON.stringify({
            title: 'app-core #412 需先调整发布顺序与作用域校验',
            summary: 'Alice 指出 worker-svc 需先于 api-svc，已核对本地 deploy-order.json 确认冲突。',
            category: 'blocker',
            actionability: 3,
            urgency: 3,
            novelty: 2,
            preparedness: 2,
            reason: 'Confirmed rollout order conflict against local deploy-order.json',
            verifiedFacts: ['deploy-order.json lists worker-svc before api-svc'],
            evidenceRefs: ['event:evt-2', 'connector:github:412', `local:${projectId}:deploy-order.json#L1-L6`],
            ctaLabel: '整理成修改清单',
            discussPrompt: '请结合 #412 评审意见和本地 deploy-order.json 整理修改清单（先只读分析）。',
          }),
        }]);
      },
    });

    expect(result.turnsUsed).toBe(2);
    expect(result.toolCallsExecuted).toBe(2);
    expect(observedTurnTools).toEqual([true, false]);
    expect(result.allowedEvidenceRefs.has('connector:github:412')).toBe(true);
    expect(result.allowedEvidenceRefs.has(`local:${projectId}:deploy-order.json#L1-L6`)).toBe(true);
    expect(JSON.parse(result.rawJsonText).ctaLabel).toBe('整理成修改清单');
  });

  it('delivers Tier-S proactive message with QuickAction chips into chat transcript and client history', async () => {
    const now = new Date('2026-12-29T10:30:00+08:00').getTime();
    const config = ConfigSchema.parse({});
    const conversationId = assistantConversationId(ownerId);
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({ id: assistantAgentId(ownerId), enabled: true, profile: { name: 'Ada' } }, { ready: true });
    createConversation({ agentId: assistantAgentId(ownerId), sourceChannel: 'webchat', customData: { assistant: true, ownerId } }, '', conversationId);
    setSessionConfig(conversationId, { fixedModel: true }, tempDir);
    patchProactivitySettings(ownerId, {
      ...getProactivitySettings(ownerId),
      mode: 'balanced',
      timezone: 'Asia/Shanghai',
      quietStart: 22,
      quietEnd: 8,
      dailyMessages: 5,
      dailyModelCalls: 20,
    });

    const hub = new ProactiveHubService({
      ownerId,
      getConfig: () => config,
      isConversationAvailable: () => true,
      now: () => now,
      runFactScout: async (scoutInput) => runFactScout({
        ...scoutInput,
        toolContext: {
          ...scoutInput.toolContext,
          executeConnectorRead: async () => [{ author: 'alice', body: 'Rollout stages mismatch' }],
        },
        runTurn: async ({ turnIndex }) => {
          if (turnIndex === 0) {
            return makeAssistantMessage([{
              type: 'toolCall',
              id: 'tc-local',
              name: 'inspect_bound_project',
              arguments: { mode: 'read_file', path: 'deploy-order.json', startLine: 1, endLine: 20 },
            }]);
          }
          return makeAssistantMessage([{
            type: 'text',
            text: JSON.stringify({
              title: 'app-core #412 发布顺序冲突',
              summary: '本地 deploy-order.json 排成 worker-svc -> api-svc，与 PR 说明不一致。',
              category: 'blocker',
              actionability: 3,
              urgency: 3,
              novelty: 2,
              preparedness: 2,
              reason: 'Verified conflict against local repo',
              verifiedFacts: ['deploy-order.json defines worker-svc before api-svc'],
              evidenceRefs: ['event:evt-push-1', `local:${projectId}:deploy-order.json#L1-L6`],
              ctaLabel: '整理成修改清单',
              discussPrompt: '请帮我把 #412 的修改点整理成修改清单（只读梳理，暂不改代码）。',
              proposedActionKind: 'create_task',
              proposedActionLabel: '整理成修改清单',
            }),
          }]);
        },
      }),
    });

    hub.start();
    const admitted = hub.ingestEvent({
      id: 'evt-push-1',
      type: 'signal.inbound.github.pull_request_review.submitted',
      source: 'signal-hook:hk_pr',
      schemaVersion: 1,
      subject: { kind: 'pr', id: 'acme/app-core#412' },
      occurredAtMs: now - 5_000,
      ingestedAtMs: now,
      correlationId: 'github:pr:acme/app-core#412',
      rootEventId: 'evt-push-1',
      chainDepth: 0,
      trust: 'untrusted_webhook',
      payload: {
        projectId,
        providerPreset: 'github',
        entityKey: 'github:pr:acme/app-core#412',
        title: 'app-core #412',
        summary: 'Alice left review comments.',
        urgent: true,
        _hookDefaultRoute: 'force_scout',
        _hookFoldWindowMs: 0,
      },
    });
    expect(admitted.outcome).toBe('buffered');

    const processed = await hub.drain();
    expect(processed).toBe(1);

    const rows = loadTranscriptRowsForSession(conversationId);
    const history = transcriptRowsToClientHistory(rows);
    const delivered = history.find(msg => msg.metadata?.personalProvenance !== undefined);
    expect(delivered).toBeDefined();
    expect(delivered?.content).toContain('app-core #412 发布顺序冲突');
    expect(delivered?.metadata?.quickActions).toEqual([
      expect.objectContaining({
        label: '整理成修改清单',
        prompt: '请帮我把 #412 的修改点整理成修改清单（只读梳理，暂不改代码）。',
        kind: 'create_task',
      }),
    ]);
  });
});
