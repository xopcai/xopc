import type {
  ContextBudgetEvaluation,
  DebugBlobRefs,
  DebugInterventions,
  PromptCacheInfo,
  PromptSectionSummary,
  WorkbenchRunPayload,
  WorkbenchSpanRecord,
} from './workbench-api';

export interface AssistantOutputBlock {
  type: 'thinking' | 'text' | 'toolCall' | 'other';
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  raw?: unknown;
}

export interface StepActor {
  kind: 'main' | 'subagent';
  id: string;
  label: string;
  mode?: string;
  goal?: string;
  parentToolSpanId?: string;
  parentToolCallId?: string;
  conversationId?: string;
}

export interface ProjectedSubagentGroup {
  id: string;
  label: string;
  mode: string;
  goal?: string;
  modelRef?: string;
  status: string;
  startedAt: number;
  durationMs: number;
  stepCount: number;
  toolCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  parentToolSpanId?: string;
  parentToolCallId?: string;
  conversationId?: string;
  stepIds: string[];
}

export interface PairedToolCall {
  toolCallId: string;
  toolName: string;
  status: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  arguments: unknown;
  result: unknown;
  inputRawBytes?: number;
  resultRawBytes?: number;
  span?: WorkbenchSpanRecord;
  subagentGroupId?: string;
}

export interface ProjectedModelStep {
  id: string;
  stepIndex: number;
  actorStepIndex: number;
  actor: StepActor;
  span: WorkbenchSpanRecord;
  operation: string;
  modelRef: string;
  reasoning?: string;
  status: string;
  startedAt: number;
  endedAt?: number;
  durationMs: number;
  ttftMs?: number;
  decodingMs?: number;
  tokensPerSec?: number;
  reasoningTokens?: number;
  requestOptions?: Record<string, unknown>;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalInput: number;
    cacheHitRate: number;
  };
  cumulativeTokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalInput: number;
    cacheHitRate: number;
  };
  costUsd?: number;
  hasCacheBoundary: boolean;
  stablePromptChars: number;
  dynamicPromptChars: number;
  toolCount: number;
  toolSchemaChars: number;
  messageCount: number;
  promptSections: PromptSectionSummary[];
  contextBudget?: ContextBudgetEvaluation;
  promptCache?: PromptCacheInfo;
  interventions?: DebugInterventions;
  interventionLabels: string[];
  blobRefs?: DebugBlobRefs;
  outputBlocks: AssistantOutputBlock[];
  thinkingText: string;
  assistantText: string;
  pairedTools: PairedToolCall[];
}

export interface StorylineNode {
  id: string;
  kind: 'prep' | 'model_step' | 'compaction' | 'fallback' | 'tool_orphan';
  title: string;
  subtitle?: string;
  status: string;
  startedAt: number;
  durationMs: number;
  step?: ProjectedModelStep;
  span?: WorkbenchSpanRecord;
  tool?: PairedToolCall;
  badges?: string[];
}

export interface WaterfallRow {
  span: WorkbenchSpanRecord;
  depth: number;
  leftPct: number;
  widthPct: number;
  durationMs: number;
  stepIndex?: number;
}

export interface RunHealthSummary {
  traceId: string;
  runId?: string;
  conversationId?: string;
  agentId?: string;
  status: string;
  modelRef?: string;
  reasoning?: string;
  startedAt: number;
  endedAt?: number;
  totalDurationMs: number;
  prepMs?: number;
  ttftMs?: number;
  stepCount: number;
  toolCount: number;
  toolErrorCount: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalInput: number;
    cacheHitRate: number;
  };
  knownCostUsd: number;
  peakContextBudget?: ContextBudgetEvaluation;
  interventions: Array<{ label: string; stepId?: string; severity: 'warn' | 'error' | 'info' }>;
  userPromptPreview?: string;
  finalOutputPreview?: string;
}

export type LedgerRowKind = 'system' | 'user' | 'context' | 'compacted' | 'message' | 'tool' | 'subtool';

export interface LedgerRequestBoundary {
  requestNumber: number;
  stepId: string;
  status: string;
  modelRef: string;
  isCompaction?: boolean;
  cacheHitRate?: number;
  cacheInvalidated?: boolean;
}

export interface LedgerRow {
  id: string;
  index: number;
  kind: LedgerRowKind;
  title: string;
  summary: string;
  argsPreview?: string;
  resultPreview?: string;
  status: string;
  isError: boolean;
  startedAt: number;
  endedAt?: number;
  durationMs: number;
  stepId?: string;
  step?: ProjectedModelStep;
  previousStep?: ProjectedModelStep;
  tool?: PairedToolCall;
  span?: WorkbenchSpanRecord;
  nodeId: string;
  actorId?: string;
  isSubagent?: boolean;
  isInitialSystem?: boolean;
  systemChangeReasons?: string[];
  requestBoundary?: LedgerRequestBoundary;
}

export interface ProjectedWorkbenchRun {
  health: RunHealthSummary;
  steps: ProjectedModelStep[];
  subagentGroups: ProjectedSubagentGroup[];
  storyline: StorylineNode[];
  ledgerRows: LedgerRow[];
  waterfall: WaterfallRow[];
}

function safeJsonParse<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function extractPreviewText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const parsed = safeJsonParse<{ preview?: unknown }>(raw);
  if (!parsed) return raw.slice(0, 240);
  if (typeof parsed.preview === 'string') return parsed.preview.slice(0, 240);
  return JSON.stringify(parsed.preview).slice(0, 240);
}

function parseOutputBlocks(span: WorkbenchSpanRecord, blobs: Record<string, string>): AssistantOutputBlock[] {
  const hash = typeof span.attributes['xopc.debug.outputBlobHash'] === 'string'
    ? span.attributes['xopc.debug.outputBlobHash']
    : undefined;
  let parsed: unknown = hash && blobs[hash] ? safeJsonParse(blobs[hash]) : undefined;
  if (parsed === undefined) {
    const fallback = safeJsonParse<{ preview?: unknown }>(span.attributes['langfuse.observation.output']);
    parsed = fallback?.preview;
  }
  if (typeof parsed === 'string') {
    return parsed.trim() ? [{ type: 'text', text: parsed }] : [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map((item): AssistantOutputBlock => {
    if (!item || typeof item !== 'object') return { type: 'other', raw: item };
    const rec = item as Record<string, unknown>;
    if (rec.type === 'thinking') {
      return { type: 'thinking', thinking: String(rec.thinking ?? rec.text ?? '') };
    }
    if (rec.type === 'text') {
      return { type: 'text', text: String(rec.text ?? '') };
    }
    if (rec.type === 'toolCall') {
      return {
        type: 'toolCall',
        id: typeof rec.id === 'string' ? rec.id : undefined,
        name: typeof rec.name === 'string' ? rec.name : 'tool',
        arguments: rec.arguments,
      };
    }
    return { type: 'other', raw: item };
  });
}

function parseToolPayload(span: WorkbenchSpanRecord, hashKey: string, attrKey: string, blobs: Record<string, string>): unknown {
  const hash = typeof span.attributes[hashKey] === 'string' ? span.attributes[hashKey] : undefined;
  if (hash && blobs[hash]) {
    return safeJsonParse(blobs[hash]) ?? blobs[hash];
  }
  const fallback = safeJsonParse<{ preview?: unknown }>(span.attributes[attrKey]);
  return fallback?.preview ?? span.attributes[attrKey];
}

function buildInterventionLabels(interventions?: DebugInterventions, cache?: PromptCacheInfo): string[] {
  const labels: string[] = [];
  if (interventions) {
    if (interventions.prunedToolResults > 0) labels.push(`Pruned ${interventions.prunedToolResults} tool result(s)`);
    if (interventions.prunedImages > 0) labels.push(`Pruned ${interventions.prunedImages} image(s)`);
    if (interventions.sharedReads > 0 || interventions.sharedEvidenceChars > 0) {
      labels.push(`Folded repeated reads (${interventions.sharedReads || 1})`);
    }
    if (interventions.loopWarningInjected) labels.push('Loop Guard injected');
    if (interventions.transcriptRepaired) labels.push('Transcript repaired');
    if (interventions.hasExecutionGuidance) labels.push('Execution guidance injected');
    if (interventions.contextProjectionReason === 'cache_expired') labels.push('Cache TTL expired');
  }
  if (cache?.changes?.length) {
    labels.push(`Cache break: ${cache.changes.join(', ')}`);
  }
  return labels;
}

function orderedSpansWithDepth(spans: WorkbenchSpanRecord[]): Array<{ span: WorkbenchSpanRecord; depth: number }> {
  const byId = new Map(spans.map((s) => [s.spanId, s]));
  const children = new Map<string, WorkbenchSpanRecord[]>();
  const roots: WorkbenchSpanRecord[] = [];
  const sorted = [...spans].sort((a, b) => a.startedAt - b.startedAt || a.spanId.localeCompare(b.spanId));
  for (const span of sorted) {
    if (span.parentSpanId && byId.has(span.parentSpanId) && span.parentSpanId !== span.spanId) {
      const list = children.get(span.parentSpanId) ?? [];
      list.push(span);
      children.set(span.parentSpanId, list);
    } else {
      roots.push(span);
    }
  }
  const result: Array<{ span: WorkbenchSpanRecord; depth: number }> = [];
  const visited = new Set<string>();
  const visit = (span: WorkbenchSpanRecord, depth: number) => {
    if (visited.has(span.spanId)) return;
    visited.add(span.spanId);
    result.push({ span, depth });
    for (const child of children.get(span.spanId) ?? []) {
      visit(child, Math.min(depth + 1, 10));
    }
  };
  for (const root of roots) visit(root, 0);
  for (const span of sorted) visit(span, 0);
  return result;
}

export function projectWorkbenchRun(payload: WorkbenchRunPayload): ProjectedWorkbenchRun {
  const { trace, spans, blobs } = payload;
  const sortedSpans = [...spans].sort((a, b) => a.startedAt - b.startedAt || a.spanId.localeCompare(b.spanId));
  const spanById = new Map(sortedSpans.map((s) => [s.spanId, s]));
  const rootSpanForIdentity = sortedSpans.find((s) => !s.parentSpanId || s.attributes['xopc.localRoot'] === true) ?? trace;
  const rootConversationId = typeof rootSpanForIdentity.attributes['xopc.conversationId'] === 'string'
    ? rootSpanForIdentity.attributes['xopc.conversationId']
    : typeof trace.attributes['xopc.conversationId'] === 'string'
      ? trace.attributes['xopc.conversationId']
      : undefined;
  const rootAgentId = typeof rootSpanForIdentity.attributes['xopc.agentId'] === 'string'
    ? rootSpanForIdentity.attributes['xopc.agentId']
    : typeof trace.attributes['xopc.agentId'] === 'string'
      ? trace.attributes['xopc.agentId']
      : undefined;
  const mainActor: StepActor = {
    kind: 'main',
    id: 'main',
    label: rootAgentId ? `Main (${rootAgentId})` : 'Main Agent',
    conversationId: rootConversationId,
  };

  const resolveActorForSpan = (span: WorkbenchSpanRecord): StepActor => {
    let cursor: WorkbenchSpanRecord | undefined = span;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor.spanId)) {
      seen.add(cursor.spanId);
      if (cursor.name.startsWith('subagent.')) {
        const mode = typeof cursor.attributes['xopc.subagent.mode'] === 'string'
          ? cursor.attributes['xopc.subagent.mode']
          : cursor.name.slice('subagent.'.length) || 'subagent';
        const goal = typeof cursor.attributes['xopc.subagent.goal'] === 'string'
          ? cursor.attributes['xopc.subagent.goal']
          : undefined;
        const childConvId = typeof cursor.attributes['xopc.subagent.childConversationId'] === 'string'
          ? cursor.attributes['xopc.subagent.childConversationId']
          : typeof cursor.attributes['xopc.conversationId'] === 'string'
            ? cursor.attributes['xopc.conversationId']
            : undefined;
        const parentTool = cursor.parentSpanId ? spanById.get(cursor.parentSpanId) : undefined;
        const parentToolCallId = parentTool && typeof parentTool.attributes['xopc.toolCallId'] === 'string'
          ? parentTool.attributes['xopc.toolCallId']
          : undefined;
        return {
          kind: 'subagent',
          id: cursor.spanId,
          label: `Subagent · ${mode}`,
          mode,
          goal,
          parentToolSpanId: parentTool?.spanId ?? cursor.parentSpanId,
          parentToolCallId,
          conversationId: childConvId,
        };
      }
      if (cursor.spanId !== span.spanId && cursor.type === 'tool' && cursor.name === 'tool.delegate_subagent') {
        const args = parseToolPayload(cursor, 'xopc.debug.toolInputBlobHash', 'langfuse.observation.input', blobs);
        const rec = args && typeof args === 'object' ? (args as Record<string, unknown>) : undefined;
        const mode = typeof rec?.mode === 'string' && rec.mode ? rec.mode : 'research';
        const goal = typeof rec?.goal === 'string' ? rec.goal : undefined;
        const parentToolCallId = typeof cursor.attributes['xopc.toolCallId'] === 'string'
          ? cursor.attributes['xopc.toolCallId']
          : undefined;
        const spanConvId = typeof span.attributes['xopc.conversationId'] === 'string'
          ? span.attributes['xopc.conversationId']
          : undefined;
        return {
          kind: 'subagent',
          id: cursor.spanId,
          label: `Subagent · ${mode}`,
          mode,
          goal,
          parentToolSpanId: cursor.spanId,
          parentToolCallId,
          conversationId: spanConvId !== rootConversationId ? spanConvId : undefined,
        };
      }
      cursor = cursor.parentSpanId ? spanById.get(cursor.parentSpanId) : undefined;
    }

    const spanConvId = typeof span.attributes['xopc.conversationId'] === 'string'
      ? span.attributes['xopc.conversationId']
      : undefined;
    if (spanConvId && rootConversationId && spanConvId !== rootConversationId) {
      return {
        kind: 'subagent',
        id: `conv:${spanConvId}`,
        label: `Subagent (${spanConvId.slice(0, 6)})`,
        mode: 'subagent',
        conversationId: spanConvId,
      };
    }
    return mainActor;
  };

  const generationSpans = sortedSpans.filter((s) => s.type === 'generation');
  const toolSpans = sortedSpans.filter((s) => s.type === 'tool');
  const actorBySpanId = new Map<string, StepActor>();
  for (const s of [...generationSpans, ...toolSpans]) {
    actorBySpanId.set(s.spanId, resolveActorForSpan(s));
  }

  const usedToolSpanIds = new Set<string>();
  const actorStepCounters = new Map<string, number>();

  const toolSpanByCallId = new Map<string, WorkbenchSpanRecord>();
  for (const ts of toolSpans) {
    const callId = typeof ts.attributes['xopc.toolCallId'] === 'string' ? ts.attributes['xopc.toolCallId'] : undefined;
    if (callId) toolSpanByCallId.set(callId, ts);
  }

  // Group generation spans by actor so time-window pairing only matches tools of the same actor.
  const nextGenStartBySpanId = new Map<string, number>();
  const lastGenByActor = new Map<string, WorkbenchSpanRecord>();
  for (const gs of generationSpans) {
    const actor = actorBySpanId.get(gs.spanId) ?? mainActor;
    const prev = lastGenByActor.get(actor.id);
    if (prev) nextGenStartBySpanId.set(prev.spanId, gs.startedAt);
    lastGenByActor.set(actor.id, gs);
  }

  const rootTtftMs = typeof rootSpanForIdentity.attributes['xopc.latency.modelFirstTextMs'] === 'number'
    ? Math.round(rootSpanForIdentity.attributes['xopc.latency.modelFirstTextMs'])
    : undefined;

  let cumInput = 0;
  let cumOutput = 0;
  let cumCacheRead = 0;
  let cumCacheWrite = 0;
  let cumTotalInput = 0;

  const steps: ProjectedModelStep[] = generationSpans.map((span, idx) => {
    const actor = actorBySpanId.get(span.spanId) ?? mainActor;
    const actorStepIndex = (actorStepCounters.get(actor.id) ?? 0) + 1;
    actorStepCounters.set(actor.id, actorStepIndex);
    const attrs = span.attributes;
    const usageDetails = safeJsonParse<{ input?: number; output?: number; cache_read?: number; cache_write?: number; reasoning?: number }>(
      attrs['langfuse.observation.usage_details'],
    );
    const costDetails = safeJsonParse<{ total?: number }>(attrs['langfuse.observation.cost_details']);
    const input = Number(attrs['gen_ai.usage.input_tokens'] ?? usageDetails?.input ?? 0);
    const output = Number(attrs['gen_ai.usage.output_tokens'] ?? usageDetails?.output ?? 0);
    const cacheRead = Number(usageDetails?.cache_read ?? 0);
    const cacheWrite = Number(usageDetails?.cache_write ?? 0);
    const rawReasoningTok = attrs['xopc.usage.reasoningTokens'] ?? usageDetails?.reasoning;
    const reasoningTokens = typeof rawReasoningTok === 'number' && Number.isFinite(rawReasoningTok)
      ? Math.round(rawReasoningTok)
      : undefined;
    const requestOptions = safeJsonParse<Record<string, unknown>>(attrs['xopc.debug.requestOptions']);
    const totalInput = Number(attrs['xopc.usage.totalInputTokens'] ?? (input + cacheRead + cacheWrite));
    const cacheHitRate = totalInput > 0 ? Math.round((cacheRead / totalInput) * 100) : 0;

    const modelRef = typeof attrs['xopc.debug.modelRef'] === 'string'
      ? attrs['xopc.debug.modelRef']
      : [attrs['gen_ai.system'], attrs['gen_ai.request.model']].filter(Boolean).join('/') || 'unknown';
    const reasoning = typeof attrs['xopc.debug.reasoning'] === 'string' ? attrs['xopc.debug.reasoning'] : undefined;
    const promptSections = safeJsonParse<PromptSectionSummary[]>(attrs['xopc.debug.promptSections']) ?? [];
    const contextBudget = safeJsonParse<ContextBudgetEvaluation>(attrs['xopc.debug.contextBudget']);
    const promptCache = safeJsonParse<PromptCacheInfo>(attrs['xopc.debug.promptCache']);
    const interventions = safeJsonParse<DebugInterventions>(attrs['xopc.debug.interventions']);
    const blobRefs = safeJsonParse<DebugBlobRefs>(attrs['xopc.debug.blobRefs']);
    const outputBlocks = parseOutputBlocks(span, blobs);

    const thinkingText = outputBlocks
      .filter((b) => b.type === 'thinking' && b.thinking)
      .map((b) => b.thinking!)
      .join('\n\n');
    const assistantText = outputBlocks
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text!)
      .join('');

    const pairedTools: PairedToolCall[] = [];
    const callBlocks = outputBlocks.filter((b) => b.type === 'toolCall');
    for (const block of callBlocks) {
      const callId = block.id ?? `${span.spanId}-call-${pairedTools.length}`;
      const matched = block.id ? toolSpanByCallId.get(block.id) : undefined;
      if (matched) usedToolSpanIds.add(matched.spanId);
      pairedTools.push({
        toolCallId: callId,
        toolName: block.name ?? (matched ? matched.name.replace(/^tool\./, '') : 'tool'),
        status: matched?.status ?? 'pending',
        startedAt: matched?.startedAt,
        endedAt: matched?.endedAt,
        durationMs: matched?.endedAt ? Math.max(0, matched.endedAt - matched.startedAt) : undefined,
        arguments: block.arguments ?? (matched ? parseToolPayload(matched, 'xopc.debug.toolInputBlobHash', 'langfuse.observation.input', blobs) : undefined),
        result: matched ? parseToolPayload(matched, 'xopc.debug.toolResultBlobHash', 'langfuse.observation.output', blobs) : undefined,
        inputRawBytes: matched && typeof matched.attributes['xopc.debug.toolInputRawBytes'] === 'number'
          ? matched.attributes['xopc.debug.toolInputRawBytes']
          : undefined,
        resultRawBytes: matched && typeof matched.attributes['xopc.debug.toolResultRawBytes'] === 'number'
          ? matched.attributes['xopc.debug.toolResultRawBytes']
          : undefined,
        span: matched,
      });
    }

    // Also pair any tool spans of the SAME actor executed within this step's time window.
    const nextGenStart = nextGenStartBySpanId.get(span.spanId) ?? Number.POSITIVE_INFINITY;
    const stepWindowStart = span.startedAt;
    for (const ts of toolSpans) {
      if (usedToolSpanIds.has(ts.spanId)) continue;
      const tsActor = actorBySpanId.get(ts.spanId) ?? mainActor;
      if (tsActor.id !== actor.id) continue;
      if (ts.startedAt >= stepWindowStart && ts.startedAt < nextGenStart) {
        usedToolSpanIds.add(ts.spanId);
        const callId = String(ts.attributes['xopc.toolCallId'] ?? ts.spanId);
        const toolName = ts.name.replace(/^tool\./, '');
        const existingIdx = pairedTools.findIndex((item) => item.toolCallId === callId);
        const parsedArgs = parseToolPayload(ts, 'xopc.debug.toolInputBlobHash', 'langfuse.observation.input', blobs);
        const parsedResult = parseToolPayload(ts, 'xopc.debug.toolResultBlobHash', 'langfuse.observation.output', blobs);
        const inputRawBytes = typeof ts.attributes['xopc.debug.toolInputRawBytes'] === 'number'
          ? ts.attributes['xopc.debug.toolInputRawBytes']
          : undefined;
        const resultRawBytes = typeof ts.attributes['xopc.debug.toolResultRawBytes'] === 'number'
          ? ts.attributes['xopc.debug.toolResultRawBytes']
          : undefined;
        if (existingIdx >= 0) {
          const prev = pairedTools[existingIdx];
          if (!prev.span) {
            pairedTools[existingIdx] = {
              ...prev,
              status: ts.status,
              startedAt: ts.startedAt,
              endedAt: ts.endedAt,
              durationMs: ts.endedAt ? Math.max(0, ts.endedAt - ts.startedAt) : prev.durationMs,
              arguments: prev.arguments ?? parsedArgs,
              result: prev.result ?? parsedResult,
              inputRawBytes: prev.inputRawBytes ?? inputRawBytes,
              resultRawBytes: prev.resultRawBytes ?? resultRawBytes,
              span: ts,
            };
          }
          continue;
        }
        pairedTools.push({
          toolCallId: callId,
          toolName,
          status: ts.status,
          startedAt: ts.startedAt,
          endedAt: ts.endedAt,
          durationMs: ts.endedAt ? Math.max(0, ts.endedAt - ts.startedAt) : undefined,
          arguments: parsedArgs,
          result: parsedResult,
          inputRawBytes,
          resultRawBytes,
          span: ts,
        });
      }
    }

    const durationMs = span.endedAt ? Math.max(0, span.endedAt - span.startedAt) : 0;
    const rawStepTtft = attrs['xopc.latency.ttftMs']
      ?? attrs['xopc.latency.firstTokenMs']
      ?? attrs['gen_ai.server.time_to_first_token'];
    const parsedStepTtft = typeof rawStepTtft === 'number' && Number.isFinite(rawStepTtft) && rawStepTtft >= 0
      ? Math.round(rawStepTtft)
      : (idx === 0 && rootTtftMs !== undefined && durationMs > 0 && rootTtftMs <= durationMs ? rootTtftMs : undefined);
    const decodingMs = parsedStepTtft !== undefined && durationMs >= parsedStepTtft
      ? Math.max(0, durationMs - parsedStepTtft)
      : undefined;
    const effectiveGenMs = decodingMs !== undefined && decodingMs > 0 ? decodingMs : durationMs;
    const tokensPerSec = output > 0 && effectiveGenMs >= 50
      ? Number(((output / effectiveGenMs) * 1000).toFixed(1))
      : undefined;

    cumInput += input;
    cumOutput += output;
    cumCacheRead += cacheRead;
    cumCacheWrite += cacheWrite;
    cumTotalInput += totalInput;
    const cumCacheHitRate = cumTotalInput > 0 ? Math.round((cumCacheRead / cumTotalInput) * 100) : 0;

    return {
      id: span.spanId,
      stepIndex: idx + 1,
      actorStepIndex,
      actor,
      span,
      operation: span.name,
      modelRef,
      reasoning,
      status: span.status,
      startedAt: span.startedAt,
      endedAt: span.endedAt,
      durationMs,
      ttftMs: parsedStepTtft,
      decodingMs,
      tokensPerSec,
      reasoningTokens,
      requestOptions,
      tokens: { input, output, cacheRead, cacheWrite, totalInput, cacheHitRate },
      cumulativeTokens: {
        input: cumInput,
        output: cumOutput,
        cacheRead: cumCacheRead,
        cacheWrite: cumCacheWrite,
        totalInput: cumTotalInput,
        cacheHitRate: cumCacheHitRate,
      },
      costUsd: typeof costDetails?.total === 'number' ? costDetails.total : undefined,
      hasCacheBoundary: attrs['xopc.debug.hasCacheBoundary'] === true,
      stablePromptChars: Number(attrs['xopc.debug.stablePromptChars'] ?? 0),
      dynamicPromptChars: Number(attrs['xopc.debug.dynamicPromptChars'] ?? 0),
      toolCount: Number(attrs['xopc.debug.toolCount'] ?? 0),
      toolSchemaChars: Number(attrs['xopc.debug.toolSchemaChars'] ?? 0),
      messageCount: Number(attrs['xopc.debug.messageCount'] ?? 0),
      promptSections,
      contextBudget,
      promptCache,
      interventions,
      interventionLabels: buildInterventionLabels(interventions, promptCache),
      blobRefs,
      outputBlocks,
      thinkingText,
      assistantText,
      pairedTools,
    };
  });

  // Build ProjectedSubagentGroup list and link delegate_subagent tool calls -> subagentGroupId
  const subagentGroupMap = new Map<string, ProjectedSubagentGroup>();
  for (const step of steps) {
    if (step.actor.kind !== 'subagent') continue;
    const existing = subagentGroupMap.get(step.actor.id);
    if (!existing) {
      const subSpan = spanById.get(step.actor.id);
      const stepEnd = step.endedAt ?? step.startedAt;
      const start = subSpan?.startedAt ?? step.startedAt;
      const end = subSpan?.endedAt ?? stepEnd;
      subagentGroupMap.set(step.actor.id, {
        id: step.actor.id,
        label: step.actor.label,
        mode: step.actor.mode ?? 'subagent',
        goal: step.actor.goal,
        modelRef: step.modelRef,
        status: subSpan?.status ?? step.status,
        startedAt: start,
        durationMs: Math.max(0, end - start),
        stepCount: 1,
        toolCount: step.pairedTools.length,
        totalInputTokens: step.tokens.totalInput,
        totalOutputTokens: step.tokens.output,
        parentToolSpanId: step.actor.parentToolSpanId,
        parentToolCallId: step.actor.parentToolCallId,
        conversationId: step.actor.conversationId,
        stepIds: [step.id],
      });
    } else {
      existing.stepCount += 1;
      existing.toolCount += step.pairedTools.length;
      existing.totalInputTokens += step.tokens.totalInput;
      existing.totalOutputTokens += step.tokens.output;
      const end = step.endedAt ?? step.startedAt;
      if (end > existing.startedAt + existing.durationMs) {
        existing.durationMs = Math.max(0, end - existing.startedAt);
      }
      if (step.status === 'error') existing.status = 'error';
      existing.stepIds.push(step.id);
    }
  }
  const subagentGroups = [...subagentGroupMap.values()].sort((a, b) => a.startedAt - b.startedAt);
  for (const step of steps) {
    for (const tool of step.pairedTools) {
      const matchedGroup = subagentGroups.find(
        (g) => (tool.span && g.parentToolSpanId === tool.span.spanId)
          || (tool.toolCallId && g.parentToolCallId === tool.toolCallId),
      );
      if (matchedGroup) tool.subagentGroupId = matchedGroup.id;
    }
  }

  // Build Storyline nodes in chronological order
  const storyline: StorylineNode[] = [];
  const rootSpan = sortedSpans.find((s) => !s.parentSpanId || s.attributes['xopc.localRoot'] === true) ?? trace;
  const prepMs = typeof rootSpan.attributes['xopc.latency.embeddedPreparationMs'] === 'number'
    ? Math.round(rootSpan.attributes['xopc.latency.embeddedPreparationMs'])
    : undefined;
  const ttftMs = typeof rootSpan.attributes['xopc.latency.modelFirstTextMs'] === 'number'
    ? Math.round(rootSpan.attributes['xopc.latency.modelFirstTextMs'])
    : undefined;

  if (prepMs !== undefined || payload.executionContextAudits.length > 0) {
    const audit = payload.executionContextAudits[0];
    const includedCount = audit ? audit.items.filter((i) => i.included).length : 0;
    const totalCount = audit ? audit.items.length : 0;
    storyline.push({
      id: 'prep',
      kind: 'prep',
      title: 'Preparation & Context Recall',
      subtitle: audit ? `${includedCount}/${totalCount} memory/rule items injected` : 'Prompt & session initialization',
      status: 'success',
      startedAt: trace.startedAt,
      durationMs: prepMs ?? 0,
      badges: audit ? [`${audit.metrics.renderedChars ?? 0} chars`] : undefined,
    });
  }

  for (const step of steps) {
    storyline.push({
      id: step.id,
      kind: 'model_step',
      title: `Step #${step.stepIndex} · ${step.operation === 'agent.continue_after_tool' ? 'Continue after tool' : step.operation}`,
      subtitle: step.pairedTools.length > 0
        ? `Called ${step.pairedTools.map((t) => t.toolName).join(', ')}`
        : step.assistantText
          ? step.assistantText.slice(0, 72)
          : step.modelRef,
      status: step.status,
      startedAt: step.startedAt,
      durationMs: step.durationMs,
      step,
      badges: step.interventionLabels,
    });
  }

  for (const span of sortedSpans) {
    if (span.name === 'context.compaction') {
      storyline.push({
        id: span.spanId,
        kind: 'compaction',
        title: 'Context Compaction',
        subtitle: 'Compressed conversation history to fit context window',
        status: span.status,
        startedAt: span.startedAt,
        durationMs: span.endedAt ? Math.max(0, span.endedAt - span.startedAt) : 0,
        span,
      });
    } else if (span.name === 'model.fallback') {
      storyline.push({
        id: span.spanId,
        kind: 'fallback',
        title: 'Model Fallback',
        subtitle: 'Switched to fallback model after failure',
        status: span.status,
        startedAt: span.startedAt,
        durationMs: span.endedAt ? Math.max(0, span.endedAt - span.startedAt) : 0,
        span,
      });
    } else if (span.type === 'tool' && !usedToolSpanIds.has(span.spanId)) {
      const tool: PairedToolCall = {
        toolCallId: String(span.attributes['xopc.toolCallId'] ?? span.spanId),
        toolName: span.name.replace(/^tool\./, ''),
        status: span.status,
        startedAt: span.startedAt,
        endedAt: span.endedAt,
        durationMs: span.endedAt ? Math.max(0, span.endedAt - span.startedAt) : 0,
        arguments: parseToolPayload(span, 'xopc.debug.toolInputBlobHash', 'langfuse.observation.input', blobs),
        result: parseToolPayload(span, 'xopc.debug.toolResultBlobHash', 'langfuse.observation.output', blobs),
        span,
      };
      storyline.push({
        id: span.spanId,
        kind: 'tool_orphan',
        title: `Tool · ${tool.toolName}`,
        status: span.status,
        startedAt: span.startedAt,
        durationMs: tool.durationMs ?? 0,
        span,
        tool,
      });
    }
  }

  storyline.sort((a, b) => {
    if (a.kind === 'prep' && b.kind !== 'prep') return -1;
    if (b.kind === 'prep' && a.kind !== 'prep') return 1;
    return a.startedAt - b.startedAt;
  });

  // Build Waterfall rows
  const minStart = sortedSpans.reduce((min, s) => Math.min(min, s.startedAt), trace.startedAt);
  const maxEnd = sortedSpans.reduce((max, s) => Math.max(max, s.endedAt ?? s.startedAt), trace.endedAt ?? trace.startedAt);
  const totalSpanWindow = Math.max(1, maxEnd - minStart);
  const stepIndexBySpanId = new Map(steps.map((s) => [s.span.spanId, s.stepIndex]));

  const waterfall: WaterfallRow[] = orderedSpansWithDepth(sortedSpans).map(({ span, depth }) => {
    const durationMs = span.endedAt ? Math.max(0, span.endedAt - span.startedAt) : 0;
    const leftPct = Math.max(0, Math.min(100, ((span.startedAt - minStart) / totalSpanWindow) * 100));
    const widthPct = Math.max(1.2, Math.min(100 - leftPct, (durationMs / totalSpanWindow) * 100));
    return {
      span,
      depth,
      leftPct,
      widthPct,
      durationMs,
      stepIndex: stepIndexBySpanId.get(span.spanId),
    };
  });

  // Aggregate RunHealthSummary
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalRawInput = 0;
  let knownCostUsd = 0;
  let peakContextBudget: ContextBudgetEvaluation | undefined;
  const interventions: RunHealthSummary['interventions'] = [];

  for (const step of steps) {
    totalRawInput += step.tokens.input;
    totalOutput += step.tokens.output;
    totalCacheRead += step.tokens.cacheRead;
    totalCacheWrite += step.tokens.cacheWrite;
    totalInput += step.tokens.totalInput;
    if (typeof step.costUsd === 'number') knownCostUsd += step.costUsd;
    if (step.contextBudget && (!peakContextBudget || step.contextBudget.usagePercent > peakContextBudget.usagePercent)) {
      peakContextBudget = step.contextBudget;
    }
    for (const label of step.interventionLabels) {
      interventions.push({
        label: `Step #${step.stepIndex}: ${label}`,
        stepId: step.id,
        severity: label.startsWith('Loop Guard') || label.startsWith('Cache break') ? 'warn' : 'info',
      });
    }
  }
  for (const node of storyline) {
    if (node.kind === 'compaction') interventions.push({ label: 'Context compaction', severity: 'warn' });
    if (node.kind === 'fallback') interventions.push({ label: 'Model fallback triggered', severity: 'error' });
  }

  const toolErrorCount = toolSpans.filter((s) => s.status === 'error').length;
  if (toolErrorCount > 0) {
    interventions.push({ label: `${toolErrorCount} tool error(s)`, severity: 'error' });
  }

  const health: RunHealthSummary = {
    traceId: trace.traceId,
    runId: typeof trace.attributes['xopc.runId'] === 'string' ? trace.attributes['xopc.runId'] : undefined,
    conversationId: typeof trace.attributes['xopc.conversationId'] === 'string' ? trace.attributes['xopc.conversationId'] : undefined,
    agentId: typeof trace.attributes['xopc.agentId'] === 'string' ? trace.attributes['xopc.agentId'] : undefined,
    status: trace.status,
    modelRef: steps[0]?.modelRef ?? trace.stats?.model,
    reasoning: steps[0]?.reasoning,
    startedAt: trace.startedAt,
    endedAt: trace.endedAt,
    totalDurationMs: trace.endedAt ? Math.max(0, trace.endedAt - trace.startedAt) : Math.max(0, maxEnd - minStart),
    prepMs,
    ttftMs,
    stepCount: steps.length,
    toolCount: toolSpans.length,
    toolErrorCount,
    tokens: {
      input: totalRawInput,
      output: totalOutput,
      cacheRead: totalCacheRead,
      cacheWrite: totalCacheWrite,
      totalInput,
      cacheHitRate: totalInput > 0 ? Math.round((totalCacheRead / totalInput) * 100) : 0,
    },
    knownCostUsd,
    peakContextBudget,
    interventions,
    userPromptPreview: extractPreviewText(rootSpan.attributes['langfuse.observation.input']),
    finalOutputPreview: extractPreviewText(rootSpan.attributes['langfuse.observation.output']),
  };

  const ledgerRows: LedgerRow[] = [];
  let rowIndex = 0;

  // 1. Initial system prompt row (first step carrying prompt or tools)
  const firstStepWithPrompt = steps.find(
    (s) => s.promptSections.length > 0 || s.stablePromptChars > 0 || s.dynamicPromptChars > 0 || s.toolCount > 0,
  );
  if (firstStepWithPrompt) {
    rowIndex += 1;
    const promptSummaryParts: string[] = [];
    if (firstStepWithPrompt.promptSections.length > 0) {
      promptSummaryParts.push(`${firstStepWithPrompt.promptSections.length} sections`);
    }
    if (firstStepWithPrompt.toolCount > 0) {
      promptSummaryParts.push(`${firstStepWithPrompt.toolCount} tools`);
    }
    ledgerRows.push({
      id: `sys-init:${firstStepWithPrompt.id}`,
      index: rowIndex,
      kind: 'system',
      title: 'Initial System Prompt',
      summary: promptSummaryParts.join(' · ') || 'System prompt & tool catalog',
      status: 'success',
      isError: false,
      startedAt: trace.startedAt,
      durationMs: 0,
      stepId: firstStepWithPrompt.id,
      step: firstStepWithPrompt,
      nodeId: firstStepWithPrompt.id,
      actorId: firstStepWithPrompt.actor.id,
      isInitialSystem: true,
    });
  }

  // 2. Triggering user prompt row
  const cleanedUser = extractCleanUserPrompt(health.userPromptPreview);
  if (cleanedUser.cleanText) {
    rowIndex += 1;
    ledgerRows.push({
      id: `user:${trace.traceId}`,
      index: rowIndex,
      kind: 'user',
      title: 'User',
      summary: cleanedUser.cleanText.replace(/\s+/g, ' ').trim(),
      status: 'success',
      isError: false,
      startedAt: trace.startedAt,
      durationMs: 0,
      nodeId: `user:${trace.traceId}`,
    });
  }

  // 3. Interleave storyline events (prep -> context, compaction -> compacted, model_step -> optional system update + message + tool/subtool)
  let prevStep: ProjectedModelStep | undefined;
  let requestCounter = 0;
  for (const node of storyline) {
    if (node.kind === 'prep') {
      rowIndex += 1;
      ledgerRows.push({
        id: 'prep',
        index: rowIndex,
        kind: 'context',
        title: 'Context Recall',
        summary: node.subtitle ?? 'Prompt & session initialization',
        status: node.status,
        isError: node.status === 'error',
        startedAt: node.startedAt,
        durationMs: node.durationMs,
        nodeId: 'prep',
      });
      continue;
    }

    if (node.kind === 'compaction' || node.kind === 'fallback') {
      rowIndex += 1;
      ledgerRows.push({
        id: node.id,
        index: rowIndex,
        kind: 'compacted',
        title: node.title,
        summary: node.subtitle ?? node.title,
        status: node.status,
        isError: node.status === 'error',
        startedAt: node.startedAt,
        endedAt: node.span?.endedAt,
        durationMs: node.durationMs,
        span: node.span,
        nodeId: node.id,
      });
      continue;
    }

    if (node.kind === 'model_step' && node.step) {
      const step = node.step;
      const isSub = step.actor.kind === 'subagent';
      const cacheChanges = step.promptCache?.changes ?? [];
      if (prevStep && cacheChanges.length > 0) {
        rowIndex += 1;
        ledgerRows.push({
          id: `sys-update:${step.id}`,
          index: rowIndex,
          kind: 'system',
          title: 'System / Tools Updated',
          summary: cacheChanges.join(', '),
          status: 'success',
          isError: false,
          startedAt: step.startedAt,
          durationMs: 0,
          stepId: step.id,
          step,
          previousStep: prevStep,
          nodeId: step.id,
          actorId: step.actor.id,
          isSubagent: isSub,
          isInitialSystem: false,
          systemChangeReasons: cacheChanges,
        });
      }

      requestCounter += 1;
      rowIndex += 1;
      const msgSummary = step.assistantText
        ? step.assistantText.replace(/\s+/g, ' ').trim()
        : step.pairedTools.length > 0
          ? `(${step.pairedTools.length} tool call${step.pairedTools.length > 1 ? 's' : ''})`
          : step.modelRef;

      ledgerRows.push({
        id: `msg:${step.id}`,
        index: rowIndex,
        kind: 'message',
        title: isSub ? `${step.actor.label} #${step.actorStepIndex}` : `Assistant #${step.actorStepIndex}`,
        summary: msgSummary,
        status: step.status,
        isError: step.status === 'error',
        startedAt: step.startedAt,
        endedAt: step.endedAt,
        durationMs: step.durationMs,
        stepId: step.id,
        step,
        previousStep: prevStep,
        nodeId: step.id,
        actorId: step.actor.id,
        isSubagent: isSub,
        requestBoundary: {
          requestNumber: requestCounter,
          stepId: step.id,
          status: step.status,
          modelRef: step.modelRef,
          cacheHitRate: step.tokens.cacheRead > 0 ? step.tokens.cacheHitRate : undefined,
          cacheInvalidated: cacheChanges.length > 0,
        },
      });

      for (const tool of step.pairedTools) {
        rowIndex += 1;
        const inline = summarizeToolInline(tool);
        ledgerRows.push({
          id: `tool:${tool.toolCallId}`,
          index: rowIndex,
          kind: isSub ? 'subtool' : 'tool',
          title: tool.toolName,
          summary: inline.argsPreview ?? tool.toolName,
          argsPreview: inline.argsPreview,
          resultPreview: inline.resultPreview,
          status: tool.status,
          isError: tool.status === 'error',
          startedAt: tool.startedAt ?? step.endedAt ?? step.startedAt,
          endedAt: tool.endedAt,
          durationMs: tool.durationMs ?? 0,
          stepId: step.id,
          step,
          tool,
          span: tool.span,
          nodeId: step.id,
          actorId: step.actor.id,
          isSubagent: isSub,
        });
      }

      prevStep = step;
    }
  }

  return { health, steps, subagentGroups, storyline, ledgerRows, waterfall };
}

/** Look up a single tool's JSON Schema from the step's captured tools catalog blob. */
export function findToolSchemaInBlobs(
  step: ProjectedModelStep | undefined,
  toolName: string,
  blobs: Record<string, string>,
): unknown | undefined {
  const hash = step?.blobRefs?.toolsHash;
  if (!hash || !blobs[hash]) return undefined;
  try {
    const parsed = JSON.parse(blobs[hash]);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.find(
      (item) => item && typeof item === 'object' && (item as { name?: unknown }).name === toolName,
    );
  } catch {
    return undefined;
  }
}

export interface DiffLine {
  kind: 'same' | 'add' | 'remove';
  text: string;
}

/** Lightweight line diff (Myers-free LCS window) safe for prompts up to a few thousand lines. */
export function computeLineDiff(beforeText: string, afterText: string, maxLines = 600): DiffLine[] {
  if (beforeText === afterText) return [];
  const a = beforeText.split('\n').slice(0, maxLines);
  const b = afterText.split('\n').slice(0, maxLines);
  const setA = new Set(a);
  const setB = new Set(b);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (i < a.length && !setB.has(a[i])) {
      out.push({ kind: 'remove', text: a[i] });
      i += 1;
    } else if (j < b.length && !setA.has(b[j])) {
      out.push({ kind: 'add', text: b[j] });
      j += 1;
    } else if (i < a.length && j < b.length) {
      out.push({ kind: 'remove', text: a[i] });
      out.push({ kind: 'add', text: b[j] });
      i += 1;
      j += 1;
    } else if (i < a.length) {
      out.push({ kind: 'remove', text: a[i] });
      i += 1;
    } else if (j < b.length) {
      out.push({ kind: 'add', text: b[j] });
      j += 1;
    }
  }
  return out;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(Math.round(n));
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

/**
 * Strip injected XML context envelopes (e.g. `<source_contexts>...</source_contexts>`)
 * or raw JSON user-message wrappers so the workbench shows clean user intent first.
 */
export function extractCleanUserPrompt(raw?: string): { cleanText: string; hasInjectedContext: boolean } {
  if (!raw) return { cleanText: '', hasInjectedContext: false };
  let text = raw.trim();
  let hasInjectedContext = false;

  if (text.startsWith('{') && text.includes('"role"')) {
    try {
      const parsed = JSON.parse(text) as { content?: unknown };
      if (typeof parsed.content === 'string') {
        text = parsed.content;
        hasInjectedContext = true;
      } else if (Array.isArray(parsed.content)) {
        const parts = parsed.content
          .map((item) => (item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string'
            ? (item as { text: string }).text
            : ''))
          .filter(Boolean);
        if (parts.length > 0) {
          text = parts.join('\n');
          hasInjectedContext = true;
        }
      }
    } catch {
      /* keep original text */
    }
  }

  const stripped = text
    .replace(/<source_contexts>[\s\S]*?<\/source_contexts>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .trim();

  if (stripped !== text) {
    hasInjectedContext = true;
  }

  return {
    cleanText: stripped || text,
    hasInjectedContext,
  };
}

/** Produce compact single-line args and result previews for the execution ledger. */
export function summarizeToolInline(tool: PairedToolCall): { argsPreview?: string; resultPreview?: string } {
  let argsPreview: string | undefined;
  if (typeof tool.arguments === 'string') {
    argsPreview = tool.arguments.replace(/\s+/g, ' ').trim().slice(0, 80);
  } else if (tool.arguments && typeof tool.arguments === 'object') {
    const rec = tool.arguments as Record<string, unknown>;
    const preferredKeys = ['path', 'filePath', 'command', 'cmd', 'query', 'pattern', 'url', 'task', 'goal', 'name'];
    for (const key of preferredKeys) {
      if (typeof rec[key] === 'string' && rec[key]) {
        argsPreview = `${key}=${String(rec[key]).replace(/\s+/g, ' ').trim().slice(0, 72)}`;
        break;
      }
    }
    if (!argsPreview) {
      const entries = Object.entries(rec).slice(0, 3).map(([k, v]) => {
        const val = typeof v === 'string' ? v : JSON.stringify(v);
        return `${k}=${(val ?? '').replace(/\s+/g, ' ').slice(0, 30)}`;
      });
      if (entries.length) argsPreview = entries.join(', ');
    }
  }

  let resultPreview: string | undefined;
  const res = tool.result;
  if (typeof res === 'string') {
    resultPreview = res.replace(/\s+/g, ' ').trim().slice(0, 80);
  } else if (res && typeof res === 'object') {
    const rec = res as Record<string, unknown>;
    if (typeof rec.error === 'string' && rec.error.trim()) {
      resultPreview = rec.error.replace(/\s+/g, ' ').trim().slice(0, 80);
    } else if (Array.isArray(rec.content)) {
      const firstText = rec.content
        .map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
        .find((s) => s.trim().length > 0);
      if (firstText) resultPreview = firstText.replace(/\s+/g, ' ').trim().slice(0, 80);
    } else {
      try {
        const serialized = JSON.stringify(res);
        if (serialized && serialized !== '{}') resultPreview = serialized.slice(0, 80);
      } catch {
        /* ignore */
      }
    }
  }

  return { argsPreview, resultPreview };
}

/** Shorten provider-prefixed model refs (e.g. "xopc-cloud/openai-codex/gpt-6.1-sol" -> "gpt-6.1-sol"). */
export function shortenModelRef(model?: string): string {
  if (!model) return '';
  const parts = model.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? model;
}

/**
 * Derive a human-readable primary title and optional session badge for a run row in the sidebar.
 * Prefers the cleaned user prompt preview, then sessionTitle, then agent/model fallback.
 */
export function extractRunListTitle(row: WorkbenchSpanRecord): {
  title: string;
  sessionBadge?: string;
  modelShort: string;
  modelFull?: string;
} {
  const rawInput = extractPreviewText(row.attributes['langfuse.observation.input']);
  const cleanedPrompt = rawInput ? extractCleanUserPrompt(rawInput).cleanText.replace(/\s+/g, ' ').trim() : '';
  const sessionTitle = row.sessionTitle?.trim() || '';
  const modelFull = row.stats?.model ?? undefined;
  const modelShort = shortenModelRef(modelFull) || row.name;
  const agentId = typeof row.attributes['xopc.agentId'] === 'string' ? row.attributes['xopc.agentId'] : '';

  if (cleanedPrompt) {
    return {
      title: cleanedPrompt.slice(0, 80),
      sessionBadge: sessionTitle && sessionTitle !== cleanedPrompt ? sessionTitle : undefined,
      modelShort,
      modelFull,
    };
  }
  if (sessionTitle) {
    return {
      title: sessionTitle,
      modelShort,
      modelFull,
    };
  }
  return {
    title: agentId ? `${agentId} · ${modelShort}` : modelShort,
    modelShort,
    modelFull,
  };
}
