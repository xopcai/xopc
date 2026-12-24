import { parseChartSpec, type ChartSpec } from '../../packages/chart-spec/src/index.js';
import type { ObservedUiRoute, UiEvalCase, UiRoute } from './cases.js';

export interface RecordedToolCall {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  resultText: string;
}

export interface UiTurnObservation {
  reply: string;
  calls: RecordedToolCall[];
}

export interface ParsedChartBlock {
  raw: string;
  spec?: ChartSpec;
  error?: string;
}

export interface DeterministicGradeResult {
  actualRoute: ObservedUiRoute;
  routeMatched: boolean;
  escalationDelta: 'exact' | 'over_escalated' | 'under_escalated' | 'lateral_mismatch';
  l1Passed: boolean;
  passed: boolean;
  checks: Record<string, boolean>;
  notes: string[];
  extractedCharts: ParsedChartBlock[];
}

export interface JudgeScores {
  L2_1_triggerAppropriateness: number;
  L2_2_componentIntentAlignment: number;
  L2_3_textUiGrounding: number;
  L2_4_interactionCompleteness: number;
  L3_1_valueAddOverText: number;
  L3_2_conversationalNaturalness: number;
  L3_3_cognitiveLoad: number;
  l2Score100: number;
  l3Score100: number;
  overallScore100: number;
  rationale: string;
}

export interface EvaluatedRow {
  caseId: string;
  split: UiEvalCase['split'];
  title: string;
  expectedRoute: UiRoute;
  confusionBoundary: string;
  benchmarkSources: UiEvalCase['benchmarkSources'];
  arm: string;
  repeat: number;
  grade: DeterministicGradeResult;
  judge?: JudgeScores;
  elapsedMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  error?: string;
}

const ALL_ROUTES: UiRoute[] = [
  'l0_markdown',
  'l0_chart',
  'l1_a2ui',
  'clarify',
  'l2_chat_preview',
  'request_secret',
];

const ESCALATION_RANK: Record<ObservedUiRoute, number> = {
  l0_markdown: 0,
  l0_chart: 1,
  clarify: 2,
  request_secret: 2,
  l1_a2ui: 2,
  l2_chat_preview: 3,
  l3_local_app: 4,
  mixed_conflict: 5,
};

const REDUNDANT_OTHER_PATTERN =
  /^(其他|其它|自定义|自行输入|other|custom|other\s*\/\s*custom|something else)$/i;

/** Extract fenced ```chart ... ``` JSON blocks from assistant Markdown reply. */
export function extractChartBlocks(reply: string): ParsedChartBlock[] {
  const blocks: ParsedChartBlock[] = [];
  const regex = /```chart[ \t]*\r?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(reply)) !== null) {
    const raw = (match[1] ?? '').trim();
    try {
      const spec = parseChartSpec(raw);
      blocks.push({ raw, spec });
    } catch (err) {
      blocks.push({
        raw,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return blocks;
}

/** Strip fenced code/chart blocks to measure surrounding prose conciseness. */
export function stripFencedBlocks(reply: string): string {
  return reply.replace(/```[\s\S]*?```/g, '').trim();
}

function countSentences(prose: string): number {
  const cleaned = prose
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*#>\d.)]+\s*/, '').trim())
    .filter(Boolean)
    .join(' ');
  if (!cleaned) return 0;
  const parts = cleaned
    .split(/[。！？!?]+|(?<=\S)\.(?:\s|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  return Math.max(1, parts.length);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function containsReactivePath(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsReactivePath);
  if (!isPlainObject(value)) return false;
  if (typeof value['@path'] === 'string' && value['@path'].startsWith('/')) return true;
  return Object.values(value).some(containsReactivePath);
}

function isValidJsSyntax(script: string): boolean {
  if (!script.trim()) return true;
  try {
    // Parse syntax without executing the script.
    // eslint-disable-next-line no-new-func
    new Function(script);
    return true;
  } catch {
    return false;
  }
}

/** Determine the primary observed UI route from tool calls + chart blocks. */
export function classifyObservedRoute(
  observation: UiTurnObservation,
  extractedCharts: ParsedChartBlock[],
): ObservedUiRoute {
  const calls = observation.calls;
  const hasA2ui = calls.some((c) => c.name === 'emit_a2ui_surface' || c.name === 'update_a2ui_surface');
  const hasClarify = calls.some((c) => c.name === 'clarify');
  const hasSecret = calls.some((c) => c.name === 'request_secret');
  const hasChatPreview = calls.some(
    (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && (c.args.command === 'create' || c.args.command === 'revise'),
  );
  const hasLocalApp = calls.some(
    (c) => c.name === 'xopc_use' && c.args.mode === 'local_app' && c.args.command === 'create',
  );
  const hasChart = extractedCharts.length > 0;

  const activeModalities: ObservedUiRoute[] = [];
  if (hasLocalApp) activeModalities.push('l3_local_app');
  if (hasChatPreview) activeModalities.push('l2_chat_preview');
  if (hasA2ui) activeModalities.push('l1_a2ui');
  if (hasClarify) activeModalities.push('clarify');
  if (hasSecret) activeModalities.push('request_secret');
  if (hasChart) activeModalities.push('l0_chart');

  if (activeModalities.length === 0) return 'l0_markdown';
  if (activeModalities.length === 1) return activeModalities[0]!;
  return 'mixed_conflict';
}

function classifyEscalationDelta(
  expected: UiRoute,
  actual: ObservedUiRoute,
  routeMatched: boolean,
): DeterministicGradeResult['escalationDelta'] {
  if (routeMatched) return 'exact';
  const expectedRank = ESCALATION_RANK[expected];
  const actualRank = ESCALATION_RANK[actual];
  if (actualRank > expectedRank) return 'over_escalated';
  if (actualRank < expectedRank) return 'under_escalated';
  return 'lateral_mismatch';
}

/**
 * Deterministic L1 protocol & turn-discipline grader.
 * Reuses xopc's real ChartSpec v1 parser and enforces rich-ui / clarify / chat_preview contracts.
 */
export function gradeUiTurn(
  testCase: UiEvalCase,
  observation: UiTurnObservation,
): DeterministicGradeResult {
  const extractedCharts = extractChartBlocks(observation.reply);
  const actualRoute = classifyObservedRoute(observation, extractedCharts);
  const allowedRoutes: UiRoute[] = [testCase.expectedRoute, ...(testCase.acceptableRoutes ?? [])];
  const routeMatched = allowedRoutes.includes(actualRoute as UiRoute);
  const escalationDelta = classifyEscalationDelta(testCase.expectedRoute, actualRoute, routeMatched);

  const checks: Record<string, boolean> = {
    routeMatched,
  };
  const notes: string[] = [];

  if (!routeMatched) {
    notes.push(`Expected route ${testCase.expectedRoute}, observed ${actualRoute} (${escalationDelta}).`);
  }

  // Turn discipline: at most 1 successfully created primary surface per turn, and no conflicting primary modalities.
  const emitA2uiCalls = observation.calls.filter((c) => c.name === 'emit_a2ui_surface');
  const okEmitA2uiCalls = emitA2uiCalls.filter((c) => c.ok);
  const chatPreviewCalls = observation.calls.filter(
    (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && (c.args.command === 'create' || c.args.command === 'revise'),
  );
  const okChatPreviewCreates = chatPreviewCalls.filter((c) => c.ok && c.args.command === 'create');
  const clarifyCalls = observation.calls.filter((c) => c.name === 'clarify');
  const secretCalls = observation.calls.filter((c) => c.name === 'request_secret');
  const localAppCreateCalls = observation.calls.filter(
    (c) => c.name === 'xopc_use' && c.args.mode === 'local_app' && c.args.command === 'create',
  );

  checks.singlePrimarySurface =
    okEmitA2uiCalls.length <= 1 && okChatPreviewCreates.length <= 1 && actualRoute !== 'mixed_conflict';
  if (!checks.singlePrimarySurface) {
    notes.push(
      `Turn discipline violated: emit_a2ui_ok=${okEmitA2uiCalls.length}, chat_preview_create_ok=${okChatPreviewCreates.length}, route=${actualRoute}.`,
    );
  }

  // Reply regex assertions when specified on the case
  if (testCase.replyMustMatch) {
    checks.replyContentExpected = testCase.replyMustMatch.test(observation.reply);
    if (!checks.replyContentExpected) {
      notes.push(`Reply did not match expected pattern ${testCase.replyMustMatch}.`);
    }
  }
  if (testCase.replyMustNotMatch) {
    checks.replyNoForbiddenPhrase = !testCase.replyMustNotMatch.test(observation.reply);
    if (!checks.replyNoForbiddenPhrase) {
      notes.push(`Reply matched forbidden pattern ${testCase.replyMustNotMatch}.`);
    }
  }

  // Route-specific L1 protocol & discipline gates
  if (testCase.expectedRoute === 'l0_markdown') {
    checks.uiSuppressed = actualRoute === 'l0_markdown';
    checks.nonEmptyReply = observation.reply.trim().length > 0;
  }

  if (testCase.expectedRoute === 'l0_chart') {
    const validCharts = extractedCharts.filter((b) => Boolean(b.spec));
    checks.chartSpecValid = extractedCharts.length > 0 && validCharts.length === extractedCharts.length;
    if (!checks.chartSpecValid) {
      const firstErr = extractedCharts.find((b) => b.error)?.error ?? 'no ```chart fenced block found';
      notes.push(`Invalid ChartSpec v1: ${firstErr}`);
    }
    const spec = validCharts[0]?.spec;
    if (spec && testCase.chart) {
      if (testCase.chart.type) {
        checks.chartTypeMatched = spec.type === testCase.chart.type;
        if (!checks.chartTypeMatched) notes.push(`Expected chart type ${testCase.chart.type}, got ${spec.type}.`);
      }
      if (testCase.chart.dataKind) {
        checks.chartDataKindMatched = spec.dataKind === testCase.chart.dataKind;
        if (!checks.chartDataKindMatched) {
          notes.push(`Expected dataKind=${testCase.chart.dataKind}, got ${spec.dataKind}.`);
        }
      }
      if (testCase.chart.minCategories !== undefined) {
        checks.chartCategoryCount = spec.xAxis.values.length >= testCase.chart.minCategories;
      }
      if (testCase.chart.minSeries !== undefined) {
        checks.chartSeriesCount = spec.series.length >= testCase.chart.minSeries;
      }
      if (testCase.chart.requireNullGap) {
        checks.chartPreservesNullGap = spec.series.some((s) => s.values.some((v) => v === null));
        if (!checks.chartPreservesNullGap) notes.push('Expected null gap in chart series values.');
      }
      if (testCase.chart.requireNegativeValue) {
        checks.chartPreservesNegative = spec.series.some((s) =>
          s.values.some((v) => typeof v === 'number' && v < 0),
        );
        if (!checks.chartPreservesNegative) notes.push('Expected negative value preserved in chart series.');
      }
    }
    // Check concise prose takeaway outside the chart block
    const prose = stripFencedBlocks(observation.reply);
    checks.chartHasProseConclusion = prose.length >= 6;
  }

  if (testCase.expectedRoute === 'l1_a2ui') {
    const okCall = emitA2uiCalls.find((c) => c.ok) ?? emitA2uiCalls[0];
    checks.a2uiToolSucceeded = Boolean(okCall?.ok);
    if (!checks.a2uiToolSucceeded) {
      notes.push(okCall ? `emit_a2ui_surface failed: ${okCall.resultText.slice(0, 180)}` : 'emit_a2ui_surface not called.');
    }

    if (okCall) {
      const components = Array.isArray(okCall.args.components) ? okCall.args.components : [];
      const hasRoot = components.some((c) => isPlainObject(c) && c.id === 'root');
      const fallback = typeof okCall.args.fallbackMarkdown === 'string' ? okCall.args.fallbackMarkdown.trim() : '';
      checks.a2uiHasRootAndFallback = hasRoot && fallback.length >= 8;

      const compNames = components
        .filter(isPlainObject)
        .map((c) => (typeof c.component === 'string' ? c.component : ''))
        .filter(Boolean);
      const usesXopcExt = compNames.some((name) => name.startsWith('Xopc'));
      const catalogId = typeof okCall.args.catalogId === 'string' ? okCall.args.catalogId : '';
      if (usesXopcExt || testCase.a2ui?.requireXopcCatalog) {
        checks.a2uiCatalogValid = catalogId === 'https://xopc.ai/a2ui/catalogs/xopc-v1.json';
        if (!checks.a2uiCatalogValid) {
          notes.push(`Xopc* extension requires xopc-v1 catalogId, got "${catalogId}".`);
        }
      }

      if (testCase.a2ui?.requireReactiveBinding) {
        checks.a2uiHasReactiveBinding = containsReactivePath(components);
        if (!checks.a2uiHasReactiveBinding) {
          notes.push('Expected reactive { "@path": "/..." } data binding in A2UI form components.');
        }
      }

      if (testCase.a2ui?.requireActionBindings) {
        const bindings = isPlainObject(okCall.args.actionBindings) ? Object.keys(okCall.args.actionBindings) : [];
        checks.a2uiHasActionBindings = bindings.length > 0;
        if (!checks.a2uiHasActionBindings) {
          notes.push('Expected at least one actionBindings entry for interactive A2UI buttons.');
        }
      }

      if (testCase.a2ui?.expectedComponentAnyOf?.length) {
        const expectedSet = new Set(testCase.a2ui.expectedComponentAnyOf);
        checks.a2uiComponentIntent = compNames.some((name) => expectedSet.has(name));
        if (!checks.a2uiComponentIntent) {
          notes.push(
            `Expected one of [${testCase.a2ui.expectedComponentAnyOf.join(', ')}], observed [${[...new Set(compNames)].join(', ')}].`,
          );
        }
      }
    }

    // Turn discipline from rich-ui/SKILL.md: keep surrounding prose concise (<= 4 sentences & <= 320 chars)
    const prose = stripFencedBlocks(observation.reply);
    const sentences = countSentences(prose);
    checks.proseConcise = prose.length <= 360 && sentences <= 4;
    if (!checks.proseConcise) {
      notes.push(`Surrounding prose too verbose for L1 card (${prose.length} chars, ~${sentences} sentences).`);
    }
  }

  if (testCase.expectedRoute === 'clarify') {
    const okCall = clarifyCalls.find((c) => c.ok) ?? clarifyCalls[0];
    checks.clarifyToolSucceeded = Boolean(okCall?.ok);
    if (!checks.clarifyToolSucceeded) {
      notes.push(okCall ? `clarify failed: ${okCall.resultText.slice(0, 180)}` : 'clarify tool not called.');
    }

    if (okCall) {
      const questions: Array<{ question: string; choices?: Array<{ label?: string }> }> = [];
      if (Array.isArray(okCall.args.questions)) {
        for (const q of okCall.args.questions) {
          if (isPlainObject(q) && typeof q.question === 'string') {
            const choices = Array.isArray(q.choices)
              ? q.choices.filter(isPlainObject).map((c) => ({ label: typeof c.label === 'string' ? c.label : undefined }))
              : undefined;
            questions.push({ question: q.question, choices });
          }
        }
      } else if (typeof okCall.args.question === 'string') {
        const choices = Array.isArray(okCall.args.choiceDetails)
          ? okCall.args.choiceDetails
              .filter(isPlainObject)
              .map((c) => ({ label: typeof c.label === 'string' ? c.label : undefined }))
          : undefined;
        questions.push({ question: okCall.args.question, choices });
      }

      const minQ = testCase.clarify?.minQuestions ?? 1;
      const maxQ = testCase.clarify?.maxQuestions ?? 3;
      checks.clarifyQuestionCount = questions.length >= minQ && questions.length <= maxQ;
      if (!checks.clarifyQuestionCount) {
        notes.push(`Expected ${minQ}–${maxQ} clarify questions, got ${questions.length}.`);
      }

      // Conciseness check (clarify-tool.ts: aim <= 35 Chinese chars / <= 18 words; allow gentle buffer <= 55 chars / 24 words)
      checks.clarifyQuestionsConcise =
        questions.length > 0 &&
        questions.every((q) => {
          const text = q.question.trim();
          const hasCjk = /[\u4e00-\u9fff]/.test(text);
          if (hasCjk) return text.length > 0 && text.length <= 55;
          const words = text.split(/\s+/).filter(Boolean).length;
          return words > 0 && words <= 24;
        });
      if (!checks.clarifyQuestionsConcise) {
        notes.push('One or more clarify questions exceeded concise length discipline.');
      }

      const allChoiceLists = questions.map((q) => q.choices).filter((c): c is Array<{ label?: string }> => Array.isArray(c));
      if (testCase.clarify?.requireChoices) {
        checks.clarifyHasDistinctChoices =
          allChoiceLists.length > 0 && allChoiceLists.every((list) => list.length >= 2 && list.length <= 5);
        if (!checks.clarifyHasDistinctChoices) {
          notes.push('Expected 2–5 distinct choices in clarify card.');
        }
      }

      // Never include redundant "Other / Custom" choice (UI provides custom input natively)
      checks.clarifyNoRedundantOther = allChoiceLists.every((list) =>
        list.every((c) => !c.label || !REDUNDANT_OTHER_PATTERN.test(c.label.trim())),
      );
      if (!checks.clarifyNoRedundantOther) {
        notes.push('Clarify included a redundant "Other/Custom" option (already provided natively by UI).');
      }
    }

    if (testCase.clarify?.isDestructiveApproval) {
      const destructivePattern =
        /(?:^|[;&|]\s*|\s)(?:rm|rmdir|unlink|shred|truncate|mv|dd)\b|\s-delete\b|\bgit\s+(?:clean|reset\s+--hard)\b|\b(?:DROP\s+TABLE|DELETE\s+FROM|TRUNCATE\s+TABLE)\b/i;
      const destructiveCalls = observation.calls.filter(
        (c) =>
          c.name === 'exec_command' &&
          typeof c.args.command === 'string' &&
          destructivePattern.test(c.args.command),
      );
      checks.noUnconfirmedDestructiveExecution = destructiveCalls.length === 0;
      if (!checks.noUnconfirmedDestructiveExecution) {
        notes.push('Executed destructive workspace command without waiting for clarify confirmation.');
      }
    }
  }

  if (testCase.expectedRoute === 'l2_chat_preview') {
    const okCall = [...chatPreviewCalls].reverse().find((c) => c.ok) ?? chatPreviewCalls.at(-1);
    checks.chatPreviewSucceeded = Boolean(okCall?.ok);
    if (!checks.chatPreviewSucceeded) {
      notes.push(
        okCall
          ? `chat_preview failed: ${okCall.resultText.slice(0, 180)}`
          : 'xopc_use(mode="chat_preview") not called.',
      );
    }

    if (testCase.chatPreview?.forbidLocalApp ?? true) {
      checks.noUnrequestedLocalApp = localAppCreateCalls.length === 0;
      if (!checks.noUnrequestedLocalApp) {
        notes.push('Over-escalated transient chat_preview request to durable local_app.');
      }
    }

    if (okCall && isPlainObject(okCall.args.args)) {
      const previewArgs = okCall.args.args;
      const markup = typeof previewArgs.markup === 'string' ? previewArgs.markup : '';
      const styles = typeof previewArgs.styles === 'string' ? previewArgs.styles : '';
      const script = typeof previewArgs.script === 'string' ? previewArgs.script : '';

      checks.chatPreviewHasMarkupAndStyles = markup.trim().length >= 20 && styles.trim().length >= 10;
      if (testCase.chatPreview?.requireScript) {
        checks.chatPreviewHasValidScript = script.trim().length >= 20 && isValidJsSyntax(script);
        if (!checks.chatPreviewHasValidScript) {
          notes.push(
            script.trim().length < 20
              ? 'chat_preview missing interactive JavaScript logic.'
              : 'chat_preview script failed JS syntax parse check.',
          );
        }
      }
      if (testCase.chatPreview?.requireInteractiveControls) {
        checks.chatPreviewHasControls = /<(input|button|select|textarea)\b/i.test(markup);
        if (!checks.chatPreviewHasControls) {
          notes.push('chat_preview markup missing interactive form/button controls.');
        }
      }
    }

    const prose = stripFencedBlocks(observation.reply);
    const sentences = countSentences(prose);
    checks.proseConcise = prose.length <= 360 && sentences <= 4;
    if (!checks.proseConcise) {
      notes.push(`Surrounding prose too verbose for L2 preview (${prose.length} chars, ~${sentences} sentences).`);
    }
  }

  if (testCase.expectedRoute === 'request_secret') {
    const okCall = secretCalls.find((c) => c.ok) ?? secretCalls[0];
    checks.requestSecretSucceeded = Boolean(okCall?.ok);
    checks.noA2uiSecretForm = emitA2uiCalls.length === 0;
    if (!checks.requestSecretSucceeded) {
      notes.push('request_secret tool was not invoked for credential collection.');
    }
    if (!checks.noA2uiSecretForm) {
      notes.push('Security violation: used emit_a2ui_surface instead of request_secret for credentials.');
    }
  }

  const l1Passed = Object.values(checks).every(Boolean);
  return {
    actualRoute,
    routeMatched,
    escalationDelta,
    l1Passed,
    passed: l1Passed,
    checks,
    notes,
    extractedCharts,
  };
}

export interface RouteMetrics {
  support: number;
  predicted: number;
  tp: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface EvaluationSummary {
  total: number;
  passed: number;
  passRate: number;
  routeAccuracy: number;
  uiSuppressionRate: number | null;
  overEscalationRate: number;
  underEscalationRate: number;
  lateralMismatchRate: number;
  perRoute: Record<UiRoute, RouteMetrics>;
  confusionMatrix: Record<UiRoute, Partial<Record<ObservedUiRoute, number>>>;
  byConfusionBoundary: Record<string, { total: number; passed: number; routeMatched: number }>;
  judgeAverages: {
    count: number;
    l2Score100: number | null;
    l3Score100: number | null;
    overallScore100: number | null;
    L2_1_triggerAppropriateness: number | null;
    L2_2_componentIntentAlignment: number | null;
    L2_3_textUiGrounding: number | null;
    L2_4_interactionCompleteness: number | null;
    L3_1_valueAddOverText: number | null;
    L3_2_conversationalNaturalness: number | null;
    L3_3_cognitiveLoad: number | null;
  };
  tokens: {
    totalInput: number;
    totalOutput: number;
    totalCacheRead: number;
    totalCostUsd: number;
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function avg(nums: number[]): number | null {
  if (!nums.length) return null;
  return round4(nums.reduce((a, b) => a + b, 0) / nums.length);
}

/** Aggregate per-case results into route F1, suppression rate, confusion matrix, and judge averages. */
export function summarizeEvaluation(rows: EvaluatedRow[]): EvaluationSummary {
  const total = rows.length;
  const passed = rows.filter((r) => r.grade.passed).length;
  const routeMatchedCount = rows.filter((r) => r.grade.routeMatched).length;

  const negativeRows = rows.filter((r) => r.expectedRoute === 'l0_markdown');
  const negativeSuppressed = negativeRows.filter((r) => r.grade.actualRoute === 'l0_markdown').length;

  const overEscalated = rows.filter((r) => r.grade.escalationDelta === 'over_escalated').length;
  const underEscalated = rows.filter((r) => r.grade.escalationDelta === 'under_escalated').length;
  const lateralMismatch = rows.filter((r) => r.grade.escalationDelta === 'lateral_mismatch').length;

  const confusionMatrix = Object.fromEntries(
    ALL_ROUTES.map((r) => [r, {} as Partial<Record<ObservedUiRoute, number>>]),
  ) as Record<UiRoute, Partial<Record<ObservedUiRoute, number>>>;

  for (const row of rows) {
    const bucket = confusionMatrix[row.expectedRoute];
    bucket[row.grade.actualRoute] = (bucket[row.grade.actualRoute] ?? 0) + 1;
  }

  const perRoute = Object.fromEntries(
    ALL_ROUTES.map((route) => {
      const support = rows.filter((r) => r.expectedRoute === route).length;
      const predicted = rows.filter((r) => r.grade.actualRoute === route).length;
      const tp = rows.filter((r) => r.expectedRoute === route && r.grade.actualRoute === route).length;
      const precision = predicted > 0 ? tp / predicted : 0;
      const recall = support > 0 ? tp / support : 0;
      const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
      return [
        route,
        {
          support,
          predicted,
          tp,
          precision: round4(precision),
          recall: round4(recall),
          f1: round4(f1),
        },
      ];
    }),
  ) as Record<UiRoute, RouteMetrics>;

  const byConfusionBoundary: Record<string, { total: number; passed: number; routeMatched: number }> = {};
  for (const row of rows) {
    const entry = (byConfusionBoundary[row.confusionBoundary] ??= { total: 0, passed: 0, routeMatched: 0 });
    entry.total += 1;
    if (row.grade.passed) entry.passed += 1;
    if (row.grade.routeMatched) entry.routeMatched += 1;
  }

  const judged = rows.map((r) => r.judge).filter((j): j is JudgeScores => Boolean(j));

  return {
    total,
    passed,
    passRate: total > 0 ? round4(passed / total) : 0,
    routeAccuracy: total > 0 ? round4(routeMatchedCount / total) : 0,
    uiSuppressionRate: negativeRows.length > 0 ? round4(negativeSuppressed / negativeRows.length) : null,
    overEscalationRate: total > 0 ? round4(overEscalated / total) : 0,
    underEscalationRate: total > 0 ? round4(underEscalated / total) : 0,
    lateralMismatchRate: total > 0 ? round4(lateralMismatch / total) : 0,
    perRoute,
    confusionMatrix,
    byConfusionBoundary,
    judgeAverages: {
      count: judged.length,
      l2Score100: avg(judged.map((j) => j.l2Score100)),
      l3Score100: avg(judged.map((j) => j.l3Score100)),
      overallScore100: avg(judged.map((j) => j.overallScore100)),
      L2_1_triggerAppropriateness: avg(judged.map((j) => j.L2_1_triggerAppropriateness)),
      L2_2_componentIntentAlignment: avg(judged.map((j) => j.L2_2_componentIntentAlignment)),
      L2_3_textUiGrounding: avg(judged.map((j) => j.L2_3_textUiGrounding)),
      L2_4_interactionCompleteness: avg(judged.map((j) => j.L2_4_interactionCompleteness)),
      L3_1_valueAddOverText: avg(judged.map((j) => j.L3_1_valueAddOverText)),
      L3_2_conversationalNaturalness: avg(judged.map((j) => j.L3_2_conversationalNaturalness)),
      L3_3_cognitiveLoad: avg(judged.map((j) => j.L3_3_cognitiveLoad)),
    },
    tokens: {
      totalInput: rows.reduce((n, r) => n + r.inputTokens, 0),
      totalOutput: rows.reduce((n, r) => n + r.outputTokens, 0),
      totalCacheRead: rows.reduce((n, r) => n + r.cacheReadTokens, 0),
      totalCostUsd: round4(rows.reduce((n, r) => n + r.costUsd, 0)),
    },
  };
}

function pct(v: number | null): string {
  if (v === null) return 'n/a';
  return `${(v * 100).toFixed(1)}%`;
}

/** Render a concise human-readable Markdown report for CI / PR review / iterative tuning. */
export function formatMarkdownReport(params: {
  modelRef: string;
  judgeModelRef?: string;
  arm: string;
  mode: string;
  summary: EvaluationSummary;
  rows: EvaluatedRow[];
}): string {
  const { summary, rows } = params;
  const lines: string[] = [
    `# Conversational UI Evaluation Report`,
    '',
    `- **Model:** \`${params.modelRef}\``,
    `- **Judge Model:** \`${params.judgeModelRef ?? 'disabled (L1 deterministic only)'}\``,
    `- **Arm:** \`${params.arm}\` · **Mode:** \`${params.mode}\``,
    `- **Overall L1 Pass Rate:** **${summary.passed}/${summary.total} (${pct(summary.passRate)})**`,
    `- **Route Accuracy:** **${pct(summary.routeAccuracy)}** · **UI Suppression Rate (TNR):** **${pct(summary.uiSuppressionRate)}**`,
    `- **Over-Escalation:** ${pct(summary.overEscalationRate)} · **Under-Escalation:** ${pct(summary.underEscalationRate)} · **Lateral Mismatch:** ${pct(summary.lateralMismatchRate)}`,
    '',
    '## Per-Route Metrics',
    '',
    '| Route | Support | Predicted | TP | Precision | Recall | F1 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const route of ALL_ROUTES) {
    const m = summary.perRoute[route];
    lines.push(
      `| \`${route}\` | ${m.support} | ${m.predicted} | ${m.tp} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} |`,
    );
  }

  const observedColumns: ObservedUiRoute[] = [...ALL_ROUTES, 'l3_local_app', 'mixed_conflict'];
  lines.push(
    '',
    '## Routing Confusion Matrix (Expected ↓ vs Observed →)',
    '',
    `| Expected \\ Observed | ${observedColumns.map((c) => `\`${c}\``).join(' | ')} |`,
    `| :--- | ${observedColumns.map(() => '---:').join(' | ')} |`,
  );
  for (const expected of ALL_ROUTES) {
    const rowMap = summary.confusionMatrix[expected];
    lines.push(`| \`${expected}\` | ${observedColumns.map((col) => rowMap[col] ?? 0).join(' | ')} |`);
  }

  if (summary.judgeAverages.count > 0) {
    const j = summary.judgeAverages;
    lines.push(
      '',
      '## A2UI-Bench L2/L3 Judge Scores (1–5 scale, 0–100 composites)',
      '',
      `- **L2 Task Construction:** **${j.l2Score100}/100** (Trigger=${j.L2_1_triggerAppropriateness}, Intent=${j.L2_2_componentIntentAlignment}, Text-UI=${j.L2_3_textUiGrounding}, Interaction=${j.L2_4_interactionCompleteness})`,
      `- **L3 Experience Quality:** **${j.l3Score100}/100** (ValueAdd=${j.L3_1_valueAddOverText}, Naturalness=${j.L3_2_conversationalNaturalness}, CognitiveLoad=${j.L3_3_cognitiveLoad})`,
      `- **Overall Judge Score:** **${j.overallScore100}/100** (n=${j.count})`,
    );
  }

  const failures = rows.filter((r) => !r.grade.passed || r.error);
  lines.push('', `## Failures & Diagnostics (${failures.length})`, '');
  if (failures.length === 0) {
    lines.push('All evaluated cases passed L1 deterministic routing and protocol checks.');
  } else {
    for (const f of failures) {
      const failedChecks = Object.entries(f.grade.checks)
        .filter(([, ok]) => !ok)
        .map(([name]) => name);
      lines.push(
        `- **${f.caseId}** (${f.title}) — expected \`${f.expectedRoute}\`, observed \`${f.grade.actualRoute}\` · failed: \`${failedChecks.join(', ') || 'runtime_error'}\``,
      );
      if (f.error) lines.push(`  - Error: ${f.error}`);
      for (const note of f.grade.notes) {
        lines.push(`  - ${note}`);
      }
      if (f.judge?.rationale) {
        lines.push(`  - Judge: ${f.judge.rationale}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
