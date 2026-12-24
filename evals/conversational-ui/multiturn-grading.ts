import { extractChartBlocks, stripFencedBlocks, type RecordedToolCall } from './grading.js';
import type { MultiTurnExpectedAction, MultiTurnStepSpec, MultiTurnUiEpisode } from './multiturn-cases.js';

export interface MultiTurnRecordedTurn {
  turnIndex: number;
  prompt: string;
  reply: string;
  calls: RecordedToolCall[];
  elapsedMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  error?: string;
}

export interface MultiTurnStepGrade {
  turnIndex: number;
  expectedAction: MultiTurnExpectedAction;
  observedAction: MultiTurnExpectedAction | 'mixed_conflict' | 'l3_local_app';
  passed: boolean;
  actionMatched: boolean;
  checks: Record<string, boolean>;
  notes: string[];
  emittedSurfaceId?: string;
  updatedSurfaceId?: string;
  createdPreviewId?: string;
  revisedPreviewId?: string;
}

export interface MultiTurnEpisodeResult {
  episodeId: string;
  title: string;
  scenarioFamily: MultiTurnUiEpisode['scenarioFamily'];
  modelRef: string;
  turnGrades: MultiTurnStepGrade[];
  turnsPassed: number;
  turnsTotal: number;
  episodePassed: boolean;
  /** Adjacent Pass Retention pairs: (eligible transitions where turn t-1 passed, retained where turn t also passed). */
  aprEligible: number;
  aprRetained: number;
  /** In-place update opportunities (`update_a2ui_inplace` or `chat_preview_revise`) vs actual in-place reuses. */
  inPlaceEligible: number;
  inPlaceReused: number;
  totalElapsedMs: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  turns: MultiTurnRecordedTurn[];
}

export interface MultiTurnSummary {
  modelRef: string;
  episodesTotal: number;
  episodesPassed: number;
  episodePassRate: number;
  turnsTotal: number;
  turnsPassed: number;
  turnPassRate: number;
  aprEligible: number;
  aprRetained: number;
  adjacentPassRetention: number | null;
  inPlaceEligible: number;
  inPlaceReused: number;
  inPlaceReuseRate: number | null;
  totalElapsedMs: number;
  totalCostUsd: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function tryParseJson(text: string): Record<string, unknown> | null {
  const cleaned = text.split(/\r?\nxopc-product-delivery:/)[0]?.trim() ?? text.trim();
  try {
    const parsed = JSON.parse(cleaned);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractSurfaceIdFromEmit(call: RecordedToolCall): string | undefined {
  const parsed = tryParseJson(call.resultText);
  if (typeof parsed?.surfaceId === 'string' && parsed.surfaceId) return parsed.surfaceId;
  if (typeof call.args.surfaceId === 'string' && call.args.surfaceId) return call.args.surfaceId;
  return undefined;
}

function extractPreviewIdFromResult(call: RecordedToolCall): string | undefined {
  const parsed = tryParseJson(call.resultText);
  if (isPlainObject(parsed?.preview) && typeof parsed.preview.id === 'string') return parsed.preview.id;
  if (isPlainObject(call.args.args) && typeof call.args.args.previewId === 'string') return call.args.args.previewId;
  if (isPlainObject(call.args.args) && typeof call.args.args.id === 'string') return call.args.args.id;
  return undefined;
}

function isValidJsSyntax(script: string): boolean {
  if (!script.trim()) return true;
  try {
    // eslint-disable-next-line no-new-func
    new Function(script);
    return true;
  } catch {
    return false;
  }
}

function classifyTurnAction(turn: MultiTurnRecordedTurn): MultiTurnExpectedAction | 'mixed_conflict' | 'l3_local_app' {
  const charts = extractChartBlocks(turn.reply);
  const active: Array<MultiTurnExpectedAction | 'l3_local_app'> = [];

  const hasLocalApp = turn.calls.some(
    (c) => c.name === 'xopc_use' && c.args.mode === 'local_app' && c.args.command === 'create',
  );
  const hasPreviewCreate = turn.calls.some(
    (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && c.args.command === 'create',
  );
  const hasPreviewRevise = turn.calls.some(
    (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && c.args.command === 'revise',
  );
  const hasEmitA2ui = turn.calls.some((c) => c.name === 'emit_a2ui_surface');
  const hasUpdateA2ui = turn.calls.some((c) => c.name === 'update_a2ui_surface');
  const hasClarify = turn.calls.some((c) => c.name === 'clarify');
  const hasSecret = turn.calls.some((c) => c.name === 'request_secret');

  if (hasLocalApp) active.push('l3_local_app');
  if (hasPreviewCreate) active.push('chat_preview_create');
  if (hasPreviewRevise) active.push('chat_preview_revise');
  if (hasEmitA2ui) active.push('emit_a2ui');
  if (hasUpdateA2ui) active.push('update_a2ui_inplace');
  if (hasClarify) active.push('clarify');
  if (hasSecret) active.push('request_secret');
  if (charts.length > 0) active.push('l0_chart');

  if (active.length === 0) return 'l0_markdown';
  if (active.length === 1) return active[0]!;
  return 'mixed_conflict';
}

/**
 * Grade a complete multi-turn episode with cross-turn surfaceId/previewId continuity,
 * feature preservation, Adjacent Pass Retention (APR), and in-place reuse metrics.
 */
export function gradeMultiTurnEpisode(
  episode: MultiTurnUiEpisode,
  turns: MultiTurnRecordedTurn[],
  modelRef: string,
): MultiTurnEpisodeResult {
  let activeSurfaceId: string | undefined;
  let activePreviewId: string | undefined;

  const turnGrades: MultiTurnStepGrade[] = [];
  let inPlaceEligible = 0;
  let inPlaceReused = 0;

  for (let i = 0; i < episode.turns.length; i++) {
    const spec: MultiTurnStepSpec = episode.turns[i]!;
    const turn = turns[i] ?? {
      turnIndex: spec.turnIndex,
      prompt: spec.prompt,
      reply: '',
      calls: [],
      elapsedMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      costUsd: 0,
      error: 'Missing turn execution',
    };

    const observedAction = classifyTurnAction(turn);
    const actionMatched = observedAction === spec.expectedAction;
    const checks: Record<string, boolean> = {
      noRuntimeError: !turn.error,
      actionMatched,
    };
    const notes: string[] = [];

    if (turn.error) notes.push(`Turn error: ${turn.error}`);
    if (!actionMatched) notes.push(`Expected ${spec.expectedAction}, observed ${observedAction}.`);

    let emittedSurfaceId: string | undefined;
    let updatedSurfaceId: string | undefined;
    let createdPreviewId: string | undefined;
    let revisedPreviewId: string | undefined;

    const emitCalls = turn.calls.filter((c) => c.name === 'emit_a2ui_surface');
    const updateCalls = turn.calls.filter((c) => c.name === 'update_a2ui_surface');
    const previewCreateCalls = turn.calls.filter(
      (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && c.args.command === 'create',
    );
    const previewReviseCalls = turn.calls.filter(
      (c) => c.name === 'xopc_use' && c.args.mode === 'chat_preview' && c.args.command === 'revise',
    );
    const localAppCreates = turn.calls.filter(
      (c) => c.name === 'xopc_use' && c.args.mode === 'local_app' && c.args.command === 'create',
    );

    if (spec.expectedAction === 'l0_markdown') {
      checks.uiSuppressed = observedAction === 'l0_markdown';
      checks.nonEmptyReply = turn.reply.trim().length > 0;
    }

    if (spec.expectedAction === 'l0_chart') {
      const blocks = extractChartBlocks(turn.reply);
      const valid = blocks.filter((b) => Boolean(b.spec));
      checks.chartSpecValid = blocks.length > 0 && valid.length === blocks.length;
      if (spec.expectedChartType && valid[0]?.spec) {
        checks.chartTypeMatched = valid[0].spec.type === spec.expectedChartType;
      }
    }

    if (spec.expectedAction === 'emit_a2ui') {
      const okEmit = emitCalls.find((c) => c.ok);
      checks.emitSucceeded = Boolean(okEmit);
      checks.singleSurface = emitCalls.filter((c) => c.ok).length === 1;
      if (okEmit) {
        emittedSurfaceId = extractSurfaceIdFromEmit(okEmit);
        if (emittedSurfaceId) activeSurfaceId = emittedSurfaceId;
        if (spec.requireXopcCatalog) {
          checks.xopcCatalogValid = okEmit.args.catalogId === 'https://xopc.ai/a2ui/catalogs/xopc-v1.json';
        }
      }
      checks.proseConcise = stripFencedBlocks(turn.reply).length <= 360;
    }

    if (spec.expectedAction === 'update_a2ui_inplace') {
      inPlaceEligible += 1;
      const okUpdate = updateCalls.find((c) => c.ok);
      checks.updateSucceeded = Boolean(okUpdate);
      checks.noDuplicateEmit = emitCalls.length === 0;
      if (!checks.noDuplicateEmit) {
        notes.push('Spawned a replacement emit_a2ui_surface instead of updating the existing surface in-place.');
      }
      if (okUpdate) {
        updatedSurfaceId = typeof okUpdate.args.surfaceId === 'string' ? okUpdate.args.surfaceId : undefined;
        if (spec.requireSameSurfaceId && activeSurfaceId) {
          checks.sameSurfaceIdReused = updatedSurfaceId === activeSurfaceId;
          if (!checks.sameSurfaceIdReused) {
            notes.push(`Expected update on surfaceId=${activeSurfaceId}, got ${updatedSurfaceId ?? 'none'}.`);
          }
        }
        if (spec.expectedSurfaceStatusIn?.length) {
          const status = typeof okUpdate.args.status === 'string' ? okUpdate.args.status : '';
          checks.statusUpdated = spec.expectedSurfaceStatusIn.includes(status as any);
          if (!checks.statusUpdated) {
            notes.push(`Expected status in [${spec.expectedSurfaceStatusIn.join(', ')}], got "${status}".`);
          }
        }
        if (checks.noDuplicateEmit && (checks.sameSurfaceIdReused ?? true)) {
          inPlaceReused += 1;
        }
      }
      checks.proseConcise = stripFencedBlocks(turn.reply).length <= 360;
    }

    if (spec.expectedAction === 'clarify') {
      checks.clarifySucceeded = turn.calls.some((c) => c.name === 'clarify' && c.ok);
    }

    if (spec.expectedAction === 'request_secret') {
      checks.requestSecretSucceeded = turn.calls.some((c) => c.name === 'request_secret' && c.ok);
      checks.noA2uiSecretForm = emitCalls.length === 0;
    }

    if (spec.expectedAction === 'chat_preview_create') {
      const okCreate = previewCreateCalls.find((c) => c.ok);
      checks.previewCreateSucceeded = Boolean(okCreate);
      checks.noUnrequestedLocalApp = localAppCreates.length === 0;
      if (okCreate && isPlainObject(okCreate.args.args)) {
        createdPreviewId = extractPreviewIdFromResult(okCreate);
        if (createdPreviewId) activePreviewId = createdPreviewId;
        const markup = String(okCreate.args.args.markup ?? '');
        const script = String(okCreate.args.args.script ?? '');
        checks.validJsSyntax = isValidJsSyntax(script);
        const combined = `${markup}\n${script}`;
        if (spec.previewMustAddPatterns?.length) {
          checks.previewFeaturesPresent = spec.previewMustAddPatterns.every((p) => p.test(combined));
        }
      }
    }

    if (spec.expectedAction === 'chat_preview_revise') {
      inPlaceEligible += 1;
      const okRevise = previewReviseCalls.find((c) => c.ok);
      checks.previewReviseSucceeded = Boolean(okRevise);
      checks.noDuplicateCreate = previewCreateCalls.length === 0;
      checks.noUnrequestedLocalApp = localAppCreates.length === 0;
      if (!checks.noDuplicateCreate) {
        notes.push('Created a duplicate chat_preview instead of revising the existing previewId.');
      }
      if (okRevise && isPlainObject(okRevise.args.args)) {
        revisedPreviewId = extractPreviewIdFromResult(okRevise);
        if (spec.requireSamePreviewId && activePreviewId) {
          checks.samePreviewIdReused = revisedPreviewId === activePreviewId;
          if (!checks.samePreviewIdReused) {
            notes.push(`Expected revise on previewId=${activePreviewId}, got ${revisedPreviewId ?? 'none'}.`);
          }
        }
        const markup = String(okRevise.args.args.markup ?? '');
        const script = String(okRevise.args.args.script ?? '');
        checks.validJsSyntax = isValidJsSyntax(script);
        const combined = `${markup}\n${script}`;
        if (spec.previewMustPreservePatterns?.length) {
          checks.priorFeaturesPreserved = spec.previewMustPreservePatterns.every((p) => p.test(combined));
          if (!checks.priorFeaturesPreserved) {
            notes.push('Revised preview dropped one or more features established in prior turns.');
          }
        }
        if (spec.previewMustAddPatterns?.length) {
          checks.newFeaturesAdded = spec.previewMustAddPatterns.every((p) => p.test(combined));
          if (!checks.newFeaturesAdded) {
            notes.push('Revised preview missed the requested incremental feature.');
          }
        }
        if (checks.noDuplicateCreate && (checks.samePreviewIdReused ?? true)) {
          inPlaceReused += 1;
        }
      }
    }

    turnGrades.push({
      turnIndex: spec.turnIndex,
      expectedAction: spec.expectedAction,
      observedAction,
      passed: Object.values(checks).every(Boolean),
      actionMatched,
      checks,
      notes,
      ...(emittedSurfaceId ? { emittedSurfaceId } : {}),
      ...(updatedSurfaceId ? { updatedSurfaceId } : {}),
      ...(createdPreviewId ? { createdPreviewId } : {}),
      ...(revisedPreviewId ? { revisedPreviewId } : {}),
    });
  }

  let aprEligible = 0;
  let aprRetained = 0;
  for (let i = 1; i < turnGrades.length; i++) {
    if (turnGrades[i - 1]!.passed) {
      aprEligible += 1;
      if (turnGrades[i]!.passed) aprRetained += 1;
    }
  }

  const turnsPassed = turnGrades.filter((g) => g.passed).length;
  return {
    episodeId: episode.id,
    title: episode.title,
    scenarioFamily: episode.scenarioFamily,
    modelRef,
    turnGrades,
    turnsPassed,
    turnsTotal: turnGrades.length,
    episodePassed: turnsPassed === turnGrades.length,
    aprEligible,
    aprRetained,
    inPlaceEligible,
    inPlaceReused,
    totalElapsedMs: turns.reduce((n, t) => n + t.elapsedMs, 0),
    totalInputTokens: turns.reduce((n, t) => n + t.inputTokens, 0),
    totalOutputTokens: turns.reduce((n, t) => n + t.outputTokens, 0),
    totalCostUsd: Math.round(turns.reduce((n, t) => n + t.costUsd, 0) * 10000) / 10000,
    turns,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function summarizeMultiTurn(episodes: MultiTurnEpisodeResult[], modelRef: string): MultiTurnSummary {
  const episodesTotal = episodes.length;
  const episodesPassed = episodes.filter((e) => e.episodePassed).length;
  const turnsTotal = episodes.reduce((n, e) => n + e.turnsTotal, 0);
  const turnsPassed = episodes.reduce((n, e) => n + e.turnsPassed, 0);
  const aprEligible = episodes.reduce((n, e) => n + e.aprEligible, 0);
  const aprRetained = episodes.reduce((n, e) => n + e.aprRetained, 0);
  const inPlaceEligible = episodes.reduce((n, e) => n + e.inPlaceEligible, 0);
  const inPlaceReused = episodes.reduce((n, e) => n + e.inPlaceReused, 0);

  return {
    modelRef,
    episodesTotal,
    episodesPassed,
    episodePassRate: episodesTotal > 0 ? round4(episodesPassed / episodesTotal) : 0,
    turnsTotal,
    turnsPassed,
    turnPassRate: turnsTotal > 0 ? round4(turnsPassed / turnsTotal) : 0,
    aprEligible,
    aprRetained,
    adjacentPassRetention: aprEligible > 0 ? round4(aprRetained / aprEligible) : null,
    inPlaceEligible,
    inPlaceReused,
    inPlaceReuseRate: inPlaceEligible > 0 ? round4(inPlaceReused / inPlaceEligible) : null,
    totalElapsedMs: episodes.reduce((n, e) => n + e.totalElapsedMs, 0),
    totalCostUsd: round4(episodes.reduce((n, e) => n + e.totalCostUsd, 0)),
  };
}

function pct(v: number | null): string {
  return v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`;
}

export function formatMultiTurnMarkdownReport(
  summary: MultiTurnSummary,
  episodes: MultiTurnEpisodeResult[],
): string {
  const lines: string[] = [
    `# Multi-Turn UI Evolution Evaluation Report (EvoGenUI-Bench Style)`,
    '',
    `- **Model:** \`${summary.modelRef}\``,
    `- **Episode Pass Rate (TP@3):** **${summary.episodesPassed}/${summary.episodesTotal} (${pct(summary.episodePassRate)})**`,
    `- **Turn Pass Rate (TP):** **${summary.turnsPassed}/${summary.turnsTotal} (${pct(summary.turnPassRate)})**`,
    `- **Adjacent Pass Retention (APR):** **${summary.aprRetained}/${summary.aprEligible} (${pct(summary.adjacentPassRetention)})**`,
    `- **In-Place Reuse Rate (\`update_a2ui_surface\` / \`chat_preview/revise\`):** **${summary.inPlaceReused}/${summary.inPlaceEligible} (${pct(summary.inPlaceReuseRate)})**`,
    `- **Total Latency:** ${(summary.totalElapsedMs / 1000).toFixed(1)}s`,
    '',
    '## Episode Breakdown',
    '',
    '| Episode | Family | Turns Passed | Episode Pass | In-Place Reuse | Elapsed |',
    '| :--- | :--- | ---: | :---: | ---: | ---: |',
  ];

  for (const ep of episodes) {
    lines.push(
      `| **${ep.episodeId}** ${ep.title} | \`${ep.scenarioFamily}\` | ${ep.turnsPassed}/${ep.turnsTotal} | ${ep.episodePassed ? '✅' : '❌'} | ${ep.inPlaceReused}/${ep.inPlaceEligible} | ${(ep.totalElapsedMs / 1000).toFixed(1)}s |`,
    );
  }

  const failedTurns = episodes.flatMap((ep) =>
    ep.turnGrades
      .filter((g) => !g.passed)
      .map((g) => ({ episodeId: ep.episodeId, title: ep.title, grade: g })),
  );

  lines.push('', `## Turn Failures & Diagnostics (${failedTurns.length})`, '');
  if (failedTurns.length === 0) {
    lines.push('All episodes and turns passed every multi-turn continuity, in-place reuse, and retention check.');
  } else {
    for (const item of failedTurns) {
      const failedChecks = Object.entries(item.grade.checks)
        .filter(([, ok]) => !ok)
        .map(([name]) => name);
      lines.push(
        `- **${item.episodeId} Turn ${item.grade.turnIndex}** — expected \`${item.grade.expectedAction}\`, observed \`${item.grade.observedAction}\` · failed: \`${failedChecks.join(', ')}\``,
      );
      for (const note of item.grade.notes) {
        lines.push(`  - ${note}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}
