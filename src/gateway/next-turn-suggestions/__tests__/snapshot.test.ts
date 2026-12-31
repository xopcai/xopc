import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NEXT_TURN_SUGGESTION_SYSTEM_PROMPT } from '../generator.js';
import {
  excerptSuggestionMessage,
  MESSAGE_EXCERPT_BUDGETS,
  readSuggestionSnapshot,
} from '../snapshot.js';
import {
  appendTranscriptEntry,
  claimNextSessionInput,
  closeXopcDatabase,
  ensureSessionRecord,
  finishSessionInputRun,
  getCurrentTranscriptId,
  insertSessionInput,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../../storage/sqlite/index.js';

describe('excerptSuggestionMessage', () => {
  it('aligns head and tail to clean boundaries and includes middle markdown headings', () => {
    const text = [
      '下面聚焦 0→1 种子用户冷启动动作，并把两家核心宣发素材整理给你。',
      '',
      '# 一、Orca：小团队怎么攒出第一批种子用户？',
      '',
      '### 第 1 层（0 → 50 人）：内部自用 + 存量客户 + YC 校友圈',
      '- **真实起点**：创始团队原本做 Stably，在重度使用 Claude Code 时自己写了个内部工具。',
      '- **第一批外部用户**：没有盲目发全网，而是直接塞给 **Stably 原有的 QA 客户** 和 **YC W22 校友群**，收集最真实的 Worktree 与终端报错反馈。'.repeat(4),
      '',
      '### 第 2 层（50 → 1,000 人）：精准蹲守 r/ClaudeCode 痛点帖',
      '在 Reddit 痛点帖子下面用亲身踩坑口吻回复并附 20 秒 GIF，单帖带来数百 Star。'.repeat(18),
      '',
      '```bash',
      '# this shell comment inside a code fence must not appear as a markdown heading',
      'npx orca-cli',
      '```',
      '',
      '### 第 3 层（1,000 → 10,000 人）：借势 Conductor 收购打迁移闪电战',
      '推出 Migrate from Conductor 一键迁移页面，一周内承接大量焦虑用户。'.repeat(18),
      '',
      '# 二、T3 Code 官方阵地与追踪入口',
      '- **GitHub 主仓**：`https://github.com/pingdotgg/t3code`',
      '- **官网**：`https://t3.codes`',
      '这里补充一段较长的 T3 Code 发布渠道与社区复盘细节，确保上面的代码块落在被省略的中段里。'.repeat(16),
      '',
      '# 三、如果你没有顶流大号，0→1 最值得直接照抄的 5 件套',
      '1. README 首屏公式：品类新词 + 痛点 + BYOS + 一行安装命令。'.repeat(6),
      '2. 去现成痛点子板块找前 100 个用户并附 20 秒录屏 GIF。'.repeat(6),
      '',
      '如果你想针对 xopc 直接起草一套 0→1 种子用户冷启动清单 + 官网/README/Reddit/X 首发素材初稿，随时告诉我，我可以直接帮你写出来。',
    ].join('\n');

    const excerpt = excerptSuggestionMessage(text, 'assistant', 0);
    expect(excerpt).toContain('[... system preview omitted ');
    expect(excerpt).toContain('full message was delivered to user. Covered sections:');
    expect(excerpt).toContain('第 2 层（50 → 1,000 人）：精准蹲守 r/ClaudeCode 痛点帖');
    expect(excerpt).toContain('第 3 层（1,000 → 10,000 人）：借势 Conductor 收购打迁移闪电战');
    expect(excerpt).not.toContain('shell comment inside a code fence');
    // Head and tail stay intact without mid-markdown bare ellipsis corruption.
    expect(excerpt).not.toContain('*…');
    expect(excerpt.endsWith('随时告诉我，我可以直接帮你写出来。')).toBe(true);
    // Explicit marker is separated cleanly by blank lines.
    expect(excerpt).toMatch(/\n\n\[\.\.\. system preview omitted \d+ chars from middle;[^\n]+\.\.\.\]\n\n/);
  });

  it('decays excerpt budgets monotonically from latest turn to older turns', () => {
    const longAssistant = Array.from(
      { length: 40 },
      (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1} explains concrete details about step ${i + 1} in the workflow.`,
    ).join('\n\n');
    const longUser = Array.from(
      { length: 30 },
      (_, i) => `Constraint ${i + 1}: keep the design simple and preserve backwards compatibility for callers.`,
    ).join('\n');

    const latestAssistant = excerptSuggestionMessage(longAssistant, 'assistant', 0);
    const previousAssistant = excerptSuggestionMessage(longAssistant, 'assistant', 1);
    const olderAssistant = excerptSuggestionMessage(longAssistant, 'assistant', 2);

    expect(latestAssistant.length).toBeGreaterThan(previousAssistant.length);
    expect(previousAssistant.length).toBeGreaterThan(olderAssistant.length);
    expect(latestAssistant).toContain('Covered sections:');
    expect(previousAssistant).toContain('Covered sections:');
    expect(olderAssistant).not.toContain('Covered sections:');

    const latestUser = excerptSuggestionMessage(longUser, 'user', 0);
    const previousUser = excerptSuggestionMessage(longUser, 'user', 1);
    const olderUser = excerptSuggestionMessage(longUser, 'user', 2);

    expect(latestUser.length).toBeGreaterThan(previousUser.length);
    expect(previousUser.length).toBeGreaterThan(olderUser.length);

    expect(MESSAGE_EXCERPT_BUDGETS[0]!.assistant.tailChars).toBeGreaterThan(
      MESSAGE_EXCERPT_BUDGETS[0]!.assistant.headChars,
    );
  });

  it('returns original text when barely above budget and omission marker would not save space', () => {
    const budget = MESSAGE_EXCERPT_BUDGETS[0]!.assistant;
    const text = `${'a'.repeat(budget.headChars - 2)}\n\nshort\n\n${'b'.repeat(budget.tailChars - 2)}`;
    expect(text.length).toBeGreaterThan(budget.headChars + budget.tailChars);
    expect(excerptSuggestionMessage(text, 'assistant', 0)).toBe(text);
  });

  it('pulls back trailing dangling headings into the omitted section outline and preserves tilde/underscores', () => {
    const intro = '开篇概览：系统梳理 Orca 与 T3 Code 的增长路径与可复用方法论。'.repeat(6);
    const body = [
      intro,
      '',
      '---',
      '',
      '## 一、第 3~4 周 next_turn_suggestion 核心前提',
      '',
      '这一节的正文非常长，详细展开了多条结构性痛点与工程实践案例。'.repeat(28),
      '',
      '## 二、落地收尾与下一步',
      '',
      '如果你准备好推进，我可以直接帮你起草完整方案。'.repeat(16),
    ].join('\n');

    const excerpt = excerptSuggestionMessage(body, 'assistant', 1);
    const [headPart, rest] = excerpt.split('\n\n[... system preview omitted ');
    expect(headPart).not.toMatch(/## 一、|---$/u);
    expect(rest).toContain('一、第 3~4 周 next_turn_suggestion 核心前提');
  });
});

describe('readSuggestionSnapshot recency decay integration', () => {
  let dir: string;
  const origin = { type: 'endpoint' as const, endpointId: 'test-endpoint' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-snapshot-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives the latest turn the largest budget while keeping older turns condensed', () => {
    const conversationId = randomUUID();
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const transcriptId = getCurrentTranscriptId(conversationId)!;

    const makeLongReply = (tag: string) => Array.from(
      { length: 48 },
      (_, i) => `## ${tag} Part ${i + 1}\n\nDetailed findings for ${tag} item ${i + 1} with actionable recommendations.`,
    ).join('\n\n');

    let lastRunId = '';
    for (const [idx, tag] of ['Turn1', 'Turn2', 'Turn3'].entries()) {
      const runId = randomUUID();
      lastRunId = runId;
      insertSessionInput({
        conversationId,
        id: randomUUID(),
        clientMessageId: randomUUID(),
        expectedTranscriptId: transcriptId,
        requestedDelivery: 'next',
        effectiveDelivery: 'next',
        status: 'queued',
        content: `Question ${idx + 1} about ${tag}`,
        origin,
      });
      claimNextSessionInput(conversationId, runId);
      appendTranscriptEntry(conversationId, { role: 'user', content: `Question ${idx + 1} about ${tag}`, timestamp: idx * 2 + 1 });
      appendTranscriptEntry(conversationId, {
        role: 'assistant',
        content: [{ type: 'text', text: makeLongReply(tag) }],
        stopReason: 'stop',
      } as never);
      finishSessionInputRun(conversationId, runId, 'completed');
    }

    const snapshot = readSuggestionSnapshot(conversationId);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.sourceRunId).toBe(lastRunId);
    // All 3 turns fit cleanly inside the 6000-char cap thanks to recency-decayed budgets.
    expect(snapshot!.messages).toHaveLength(6);

    const [a1, a2, a3] = [
      snapshot!.messages[1]!.text,
      snapshot!.messages[3]!.text,
      snapshot!.messages[5]!.text,
    ];
    expect(a3.length).toBeGreaterThan(a2.length);
    expect(a2.length).toBeGreaterThan(a1.length);
    expect(a3).toContain('Covered sections:');
    expect(a1).not.toContain('Covered sections:');
  });

  it('documents the preview omission convention in the system prompt', () => {
    expect(NEXT_TURN_SUGGESTION_SYSTEM_PROMPT).toContain('[... system preview omitted ...]');
    expect(NEXT_TURN_SUGGESTION_SYSTEM_PROMPT).toContain('Never claim a message was cut off or truncated');
  });
});
