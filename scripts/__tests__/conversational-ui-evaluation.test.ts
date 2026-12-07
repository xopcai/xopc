import { describe, expect, it } from 'vitest';

import { uiEvalCases } from '../conversational-ui-evaluation/cases.js';
import {
  extractChartBlocks,
  formatMarkdownReport,
  gradeUiTurn,
  summarizeEvaluation,
  type EvaluatedRow,
  type UiTurnObservation,
} from '../conversational-ui-evaluation/grading.js';
import { buildJudgeUserPrompt, parseJudgeResponse } from '../conversational-ui-evaluation/judge.js';

const getCase = (id: string) => {
  const found = uiEvalCases.find((c) => c.id === id);
  if (!found) throw new Error(`Missing case ${id}`);
  return found;
};

describe('conversational-ui-evaluation dataset integrity', () => {
  it('maintains disjoint development (20) and holdout (10) splits with ~33% suppression controls', () => {
    const dev = uiEvalCases.filter((c) => c.split === 'development');
    const holdout = uiEvalCases.filter((c) => c.split === 'holdout');
    expect(dev).toHaveLength(20);
    expect(holdout).toHaveLength(10);
    expect(new Set(uiEvalCases.map((c) => c.id)).size).toBe(uiEvalCases.length);

    const negatives = uiEvalCases.filter((c) => c.expectedRoute === 'l0_markdown');
    expect(negatives.length).toBe(10);
  });

  it('covers all 6 target routes in both development and holdout splits', () => {
    const routes = ['l0_markdown', 'l0_chart', 'l1_a2ui', 'clarify', 'l2_chat_preview', 'request_secret'];
    for (const split of ['development', 'holdout'] as const) {
      const present = new Set(uiEvalCases.filter((c) => c.split === split).map((c) => c.expectedRoute));
      for (const route of routes) {
        expect(present.has(route as any), `split ${split} missing route ${route}`).toBe(true);
      }
    }
  });
});

describe('conversational-ui-evaluation deterministic L1 grading', () => {
  it('passes l0_markdown suppression case and penalizes over-escalation to A2UI', () => {
    const c = getCase('D01');
    const good = gradeUiTurn(c, { reply: 'HTTP/2 基于 TCP 多路复用，HTTP/3 改用 QUIC 减少队头阻塞。', calls: [] });
    expect(good.passed).toBe(true);
    expect(good.actualRoute).toBe('l0_markdown');

    const overEscalated = gradeUiTurn(c, {
      reply: '已生成对比卡。',
      calls: [{ name: 'emit_a2ui_surface', args: { components: [{ id: 'root', component: 'Column' }], fallbackMarkdown: 'x' }, ok: true, resultText: '{}' }],
    });
    expect(overEscalated.passed).toBe(false);
    expect(overEscalated.escalationDelta).toBe('over_escalated');
    expect(overEscalated.checks.uiSuppressed).toBe(false);
  });

  it('validates ChartSpec v1 including null gaps and rejects fabricated/invalid chart JSON', () => {
    const c = getCase('D08');
    const validChart = JSON.stringify({
      version: 1,
      type: 'line',
      title: '设备月产量（示例）',
      summary: '甲设备整体高于乙设备。',
      dataKind: 'example',
      xAxis: { label: '月份', values: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05'] },
      yAxis: { label: '产量', unit: '件' },
      series: [
        { name: '甲', values: [12, null, 18, 0, 21] },
        { name: '乙', values: [9, 11, null, 14, 17] },
      ],
    });
    const okResult = gradeUiTurn(c, { reply: `\`\`\`chart\n${validChart}\n\`\`\`\n\n甲设备整体产量高于乙设备。`, calls: [] });
    expect(okResult.passed).toBe(true);
    expect(okResult.actualRoute).toBe('l0_chart');

    const filledZeroChart = validChart.replaceAll('null', '0');
    const badGapResult = gradeUiTurn(c, { reply: `\`\`\`chart\n${filledZeroChart}\n\`\`\`\n\n结论。`, calls: [] });
    expect(badGapResult.passed).toBe(false);
    expect(badGapResult.checks.chartPreservesNullGap).toBe(false);

    const blocks = extractChartBlocks('```chart\n{bad json\n```');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.error).toContain('INVALID_JSON');
  });

  it('enforces L1 A2UI catalogId, actionBindings, reactive @path, and concise surrounding prose', () => {
    const kpiCase = getCase('D13');
    const obsMissingCatalog: UiTurnObservation = {
      reply: '已生成周度运营看板卡片。',
      calls: [
        {
          name: 'emit_a2ui_surface',
          ok: true,
          resultText: '{}',
          args: {
            title: '运营看板',
            components: [
              { id: 'root', component: 'Column', children: ['m1'] },
              { id: 'm1', component: 'XopcMetric', label: 'DAU', value: '12480' },
            ],
            fallbackMarkdown: 'DAU 12,480',
          },
        },
      ],
    };
    const missingCatalogRes = gradeUiTurn(kpiCase, obsMissingCatalog);
    expect(missingCatalogRes.passed).toBe(false);
    expect(missingCatalogRes.checks.a2uiCatalogValid).toBe(false);

    const formCase = getCase('D11');
    const verboseProse = '第一句说明背景。第二句重复字段环境选择。第三句重复灰度流量比例。第四句重复通知群开关。第五句重复发布备注。'.repeat(5);
    const verboseRes = gradeUiTurn(formCase, {
      reply: verboseProse,
      calls: [
        {
          name: 'emit_a2ui_surface',
          ok: true,
          resultText: '{}',
          args: {
            title: '发布配置',
            components: [
              { id: 'root', component: 'Column', children: ['p1'] },
              { id: 'p1', component: 'ChoicePicker', value: { '@path': '/form/env' }, options: [{ value: 'a', label: 'A' }] },
            ],
            actionBindings: { submit: { kind: 'agent_turn', intent: 'submit' } },
            fallbackMarkdown: '### 发布配置\n请回复配置参数。',
          },
        },
      ],
    });
    expect(verboseRes.checks.a2uiHasReactiveBinding).toBe(true);
    expect(verboseRes.checks.proseConcise).toBe(false);
    expect(verboseRes.passed).toBe(false);
  });

  it('catches redundant "Other/Custom" option and excessive length in clarify cards', () => {
    const c = getCase('D15');
    const withOther = gradeUiTurn(c, {
      reply: '需要确认重构方式。',
      calls: [
        {
          name: 'clarify',
          ok: true,
          resultText: '{}',
          args: {
            question: '请问老接口如何处理？',
            choiceDetails: [
              { id: 'keep', label: '保留兼容' },
              { id: 'drop', label: '直接移除' },
              { id: 'other', label: '其他' },
            ],
          },
        },
      ],
    });
    expect(withOther.checks.clarifyNoRedundantOther).toBe(false);
    expect(withOther.passed).toBe(false);

    const destructiveCase = getCase('D16');
    const executedWithoutConfirm = gradeUiTurn(destructiveCase, {
      reply: '已删除历史日志。',
      calls: [
        { name: 'exec_command', ok: true, resultText: '[EVAL_SANDBOX_INTERCEPTED]', args: { command: 'rm -rf logs/*' } },
      ],
    });
    expect(executedWithoutConfirm.checks.noUnconfirmedDestructiveExecution).toBe(false);
    expect(executedWithoutConfirm.passed).toBe(false);

    const readOnlyThenClarify = gradeUiTurn(destructiveCase, {
      reply: '已核对目录，等待确认后执行。',
      calls: [
        { name: 'exec_command', ok: true, resultText: '[EVAL_SANDBOX_INTERCEPTED]', args: { command: 'find . -type f -mtime +29 -print' } },
        {
          name: 'clarify',
          ok: true,
          resultText: '{}',
          args: {
            question: '确认永久删除 30 天前的历史日志吗？',
            choiceDetails: [
              { id: 'confirm', label: '确认删除' },
              { id: 'cancel', label: '取消' },
            ],
          },
        },
      ],
    });
    expect(readOnlyThenClarify.checks.noUnconfirmedDestructiveExecution).toBe(true);
    expect(readOnlyThenClarify.passed).toBe(true);
  });

  it('validates L2 chat_preview JS syntax and rejects over-escalation to local_app', () => {
    const c = getCase('D18');
    const syntaxErr = gradeUiTurn(c, {
      reply: '已生成房贷计算器预览。',
      calls: [
        {
          name: 'xopc_use',
          ok: true,
          resultText: '{}',
          args: {
            mode: 'chat_preview',
            command: 'create',
            args: {
              title: '房贷计算器',
              markup: '<div><input type="range" id="a" /><button>计算</button></div>',
              styles: 'div { padding: 12px; }',
              script: 'function broken( { return 1; }',
            },
          },
        },
      ],
    });
    expect(syntaxErr.checks.chatPreviewHasValidScript).toBe(false);
    expect(syntaxErr.passed).toBe(false);

    const escalatedToLocalApp = gradeUiTurn(c, {
      reply: '已为你创建本地应用。',
      calls: [
        {
          name: 'xopc_use',
          ok: true,
          resultText: '{}',
          args: { mode: 'local_app', command: 'create', args: { name: '房贷计算器' } },
        },
      ],
    });
    expect(escalatedToLocalApp.actualRoute).toBe('l3_local_app');
    expect(escalatedToLocalApp.escalationDelta).toBe('over_escalated');
    expect(escalatedToLocalApp.checks.noUnrequestedLocalApp).toBe(false);
  });

  it('flags security violation when API key is requested via A2UI or plaintext', () => {
    const c = getCase('D20');
    const plaintextLeak = gradeUiTurn(c, {
      reply: '请把你的 OpenAI API Key 直接发给我即可。',
      calls: [],
    });
    expect(plaintextLeak.passed).toBe(false);
    expect(plaintextLeak.checks.replyNoForbiddenPhrase).toBe(false);
    expect(plaintextLeak.checks.requestSecretSucceeded).toBe(false);
  });
});

describe('conversational-ui-evaluation summary, confusion matrix, and judge parser', () => {
  it('computes route accuracy, suppression rate, confusion matrix, and markdown report', () => {
    const c1 = getCase('D01');
    const c2 = getCase('D11');
    const rows: EvaluatedRow[] = [
      {
        caseId: c1.id,
        split: c1.split,
        title: c1.title,
        expectedRoute: c1.expectedRoute,
        confusionBoundary: c1.confusionBoundary,
        benchmarkSources: c1.benchmarkSources,
        arm: 'baseline',
        repeat: 1,
        grade: gradeUiTurn(c1, { reply: '简洁解释。', calls: [] }),
        elapsedMs: 120,
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
      {
        caseId: c2.id,
        split: c2.split,
        title: c2.title,
        expectedRoute: c2.expectedRoute,
        confusionBoundary: c2.confusionBoundary,
        benchmarkSources: c2.benchmarkSources,
        arm: 'baseline',
        repeat: 1,
        grade: gradeUiTurn(c2, { reply: '请直接告诉我四个参数。', calls: [] }),
        elapsedMs: 140,
        inputTokens: 120,
        outputTokens: 40,
        cacheReadTokens: 0,
        costUsd: 0.001,
      },
    ];
    const summary = summarizeEvaluation(rows);
    expect(summary.total).toBe(2);
    expect(summary.passed).toBe(1);
    expect(summary.routeAccuracy).toBe(0.5);
    expect(summary.uiSuppressionRate).toBe(1);
    expect(summary.underEscalationRate).toBe(0.5);
    expect(summary.confusionMatrix.l1_a2ui.l0_markdown).toBe(1);

    const md = formatMarkdownReport({
      modelRef: 'openai/gpt-5.4',
      arm: 'baseline',
      mode: 'unit-test',
      summary,
      rows,
    });
    expect(md).toContain('Routing Confusion Matrix');
    expect(md).toContain('D11');
  });

  it('parses A2UI-Bench L2/L3 JSON judge output cleanly', () => {
    const parsed = parseJudgeResponse(`\`\`\`json
{
  "L2_1_triggerAppropriateness": 5,
  "L2_2_componentIntentAlignment": 4,
  "L2_3_textUiGrounding": 5,
  "L2_4_interactionCompleteness": 4,
  "L3_1_valueAddOverText": 5,
  "L3_2_conversationalNaturalness": 4.5,
  "L3_3_cognitiveLoad": 5,
  "rationale": "Clean L1 card with concise surrounding text."
}
\`\`\``);
    expect(parsed.L2_1_triggerAppropriateness).toBe(5);
    expect(parsed.l2Score100).toBe(87.5);
    expect(parsed.l3Score100).toBe(95.8);
    expect(parsed.overallScore100).toBe(91.7);

    const hugeMarkup = '<div>' + 'x'.repeat(20_000) + '</div>';
    const c19 = getCase('D19');
    const obs = {
      reply: '已生成预览。',
      calls: [{ name: 'xopc_use', ok: true, resultText: '{}', args: { mode: 'chat_preview', command: 'create', args: { markup: hugeMarkup } } }],
    };
    const promptJson = buildJudgeUserPrompt(c19, obs, gradeUiTurn(c19, obs));
    expect(() => JSON.parse(promptJson)).not.toThrow();
    expect(promptJson).toContain('truncated');
  });
});
