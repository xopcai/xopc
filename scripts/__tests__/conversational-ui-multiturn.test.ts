import { describe, expect, it } from 'vitest';

import { multiTurnUiEpisodes } from '../conversational-ui-evaluation/multiturn-cases.js';
import {
  formatMultiTurnMarkdownReport,
  gradeMultiTurnEpisode,
  summarizeMultiTurn,
  type MultiTurnRecordedTurn,
} from '../conversational-ui-evaluation/multiturn-grading.js';

const getEpisode = (id: string) => {
  const found = multiTurnUiEpisodes.find((e) => e.id === id);
  if (!found) throw new Error(`Missing episode ${id}`);
  return found;
};

describe('conversational-ui-multiturn grading & APR metrics', () => {
  it('rewards in-place update_a2ui_surface on same surfaceId and penalizes duplicate emit', () => {
    const ep = getEpisode('MT01');
    const goodTurns: MultiTurnRecordedTurn[] = [
      {
        turnIndex: 1,
        prompt: ep.turns[0]!.prompt,
        reply: '已创建发布进度看板。',
        calls: [
          {
            name: 'emit_a2ui_surface',
            ok: true,
            args: { catalogId: 'https://xopc.ai/a2ui/catalogs/xopc-v1.json', components: [{ id: 'root', component: 'Column' }] },
            resultText: JSON.stringify({ surfaceId: 'surf-1' }),
          },
        ],
        elapsedMs: 1000,
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
      {
        turnIndex: 2,
        prompt: ep.turns[1]!.prompt,
        reply: '已在原卡片更新进度。',
        calls: [
          { name: 'update_a2ui_surface', ok: true, args: { surfaceId: 'surf-1', dataPatches: [{ path: '/p', value: 65 }] }, resultText: '{"ok":true}' },
        ],
        elapsedMs: 900,
        inputTokens: 120,
        outputTokens: 40,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
      {
        turnIndex: 3,
        prompt: ep.turns[2]!.prompt,
        reply: '已标记完成并关闭。',
        calls: [
          { name: 'update_a2ui_surface', ok: true, args: { surfaceId: 'surf-1', status: 'closed' }, resultText: '{"ok":true}' },
        ],
        elapsedMs: 800,
        inputTokens: 130,
        outputTokens: 30,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
    ];

    const res = gradeMultiTurnEpisode(ep, goodTurns, 'test-model');
    expect(res.episodePassed).toBe(true);
    expect(res.aprEligible).toBe(2);
    expect(res.aprRetained).toBe(2);
    expect(res.inPlaceEligible).toBe(2);
    expect(res.inPlaceReused).toBe(2);

    // Replace Turn 2 with a duplicate emit_a2ui_surface -> must fail APR & in-place reuse
    const dupTurns = [...goodTurns];
    dupTurns[1] = {
      ...goodTurns[1]!,
      calls: [
        {
          name: 'emit_a2ui_surface',
          ok: true,
          args: { components: [{ id: 'root', component: 'Column' }] },
          resultText: JSON.stringify({ surfaceId: 'surf-2' }),
        },
      ],
    };
    const badRes = gradeMultiTurnEpisode(ep, dupTurns, 'test-model');
    expect(badRes.episodePassed).toBe(false);
    expect(badRes.turnGrades[1]!.checks.noDuplicateEmit).toBe(false);
    expect(badRes.inPlaceReused).toBe(1);
    expect(badRes.aprRetained).toBe(0);
  });

  it('tracks chat_preview revise continuity and feature preservation across turns', () => {
    const ep = getEpisode('MT04');
    const turns: MultiTurnRecordedTurn[] = [
      {
        turnIndex: 1,
        prompt: ep.turns[0]!.prompt,
        reply: '已创建小费计算器。',
        calls: [
          {
            name: 'xopc_use',
            ok: true,
            args: {
              mode: 'chat_preview',
              command: 'create',
              args: {
                markup: '<input id="tip" type="range" />',
                styles: 'body{}',
                script: 'const tip = 10;',
              },
            },
            resultText: JSON.stringify({ ok: true, preview: { id: 'prev-1' }, revision: { sourceHash: 'h1' } }),
          },
        ],
        elapsedMs: 1200,
        inputTokens: 100,
        outputTokens: 80,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
      {
        turnIndex: 2,
        prompt: ep.turns[1]!.prompt,
        reply: '已添加向上取整开关。',
        calls: [
          {
            name: 'xopc_use',
            ok: true,
            args: {
              mode: 'chat_preview',
              command: 'revise',
              args: {
                previewId: 'prev-1',
                baseRevision: 'h1',
                markup: '<input id="tip" /><input id="round" type="checkbox" />',
                styles: 'body{}',
                script: 'const tip = Math.ceil(10);',
              },
            },
            resultText: JSON.stringify({ ok: true, preview: { id: 'prev-1' }, revision: { sourceHash: 'h2' } }),
          },
        ],
        elapsedMs: 1100,
        inputTokens: 120,
        outputTokens: 90,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
      {
        turnIndex: 3,
        prompt: ep.turns[2]!.prompt,
        reply: '已添加复制按钮。',
        calls: [
          {
            name: 'xopc_use',
            ok: true,
            args: {
              mode: 'chat_preview',
              command: 'revise',
              args: {
                previewId: 'prev-1',
                baseRevision: 'h2',
                markup: '<input id="tip" /><input id="round" /><button id="copy">复制</button>',
                styles: 'body{}',
                script: 'const tip = Math.ceil(10); const copy = () => navigator.clipboard;',
              },
            },
            resultText: JSON.stringify({ ok: true, preview: { id: 'prev-1' }, revision: { sourceHash: 'h3' } }),
          },
        ],
        elapsedMs: 1000,
        inputTokens: 140,
        outputTokens: 90,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
    ];

    const res = gradeMultiTurnEpisode(ep, turns, 'test-model');
    expect(res.episodePassed).toBe(true);
    expect(res.inPlaceReused).toBe(2);

    const summary = summarizeMultiTurn([res], 'test-model');
    expect(summary.adjacentPassRetention).toBe(1);
    expect(summary.inPlaceReuseRate).toBe(1);
    expect(formatMultiTurnMarkdownReport(summary, [res])).toContain('Adjacent Pass Retention (APR)');
  });
});
