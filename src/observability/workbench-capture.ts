import type { ContextBudgetEvaluation, ContextProjectionReason } from '../agent/compaction/context-budget.js';
import { estimateTextTokens } from '../agent/compaction/context-budget.js';
import { splitPromptCacheBoundary, stripPromptCacheBoundary } from '../agent/prompt/cache-boundary.js';
import type { PromptCacheChangeReason, PromptCacheSnapshot } from '../providers/prompt-cache-observability.js';
import { isWorkbenchCaptureEnabled, storeDebugBlobs } from './runtime.js';
import type { DebugBlobKind } from './types.js';

export type PromptZone = 'stable' | 'dynamic';

export interface PromptSectionSummary {
  id: string;
  title: string;
  zone: PromptZone;
  startOffset: number;
  endOffset: number;
  chars: number;
  estimatedTokens: number;
}

export interface AnalyzedSystemPrompt {
  hasCacheBoundary: boolean;
  stablePrefix: string;
  dynamicSuffix: string;
  stableChars: number;
  dynamicChars: number;
  sections: PromptSectionSummary[];
}

export interface DebugMessageRef {
  index: number;
  role: string;
  hash: string;
  rawBytes: number;
  estimatedTokens: number;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  blockTypes?: string[];
  preview?: string;
}

export interface DebugInterventions {
  prunedToolResults: number;
  prunedImages: number;
  sharedEvidenceChars?: number;
  sharedReviews?: number;
  sharedReads?: number;
  loopWarningInjected: boolean;
  transcriptRepaired: boolean;
  hasExecutionGuidance?: boolean;
  hasReadAuthorization: boolean;
  contextProjectionReason?: ContextProjectionReason;
}

const HEADING_RE = /^(#{1,2})\s+(.+?)\s*$/;
const XML_OPEN_RE = /^<([a-zA-Z0-9_:-]+)(?:\s[^>]*)?>/;

function parseZoneSections(text: string, zone: PromptZone, zonePrefix: string): PromptSectionSummary[] {
  if (!text.trim()) return [];
  const lines = text.split('\n');
  const sections: Array<{ title: string; startLine: number; startOffset: number; endOffset: number }> = [];
  let offset = 0;
  let insideFence = false;
  let activeXmlTag: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;

    if (trimmed.startsWith('```')) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) continue;

    if (activeXmlTag) {
      if (trimmed.includes(`</${activeXmlTag}>`)) {
        activeXmlTag = null;
      }
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      if (sections.length > 0) {
        sections[sections.length - 1]!.endOffset = Math.max(sections[sections.length - 1]!.startOffset, lineStart - 1);
      }
      sections.push({
        title: headingMatch[2]!.slice(0, 80),
        startLine: i,
        startOffset: lineStart,
        endOffset: text.length,
      });
      continue;
    }

    const xmlMatch = XML_OPEN_RE.exec(trimmed);
    if (xmlMatch && !trimmed.startsWith('<!--')) {
      const tag = xmlMatch[1]!;
      if (sections.length > 0) {
        sections[sections.length - 1]!.endOffset = Math.max(sections[sections.length - 1]!.startOffset, lineStart - 1);
      }
      sections.push({
        title: `<${tag}>`,
        startLine: i,
        startOffset: lineStart,
        endOffset: text.length,
      });
      if (!trimmed.includes(`</${tag}>`) && !trimmed.endsWith('/>')) {
        activeXmlTag = tag;
      }
      continue;
    }

    if (sections.length === 0 && trimmed.length > 0) {
      sections.push({
        title: zone === 'stable' ? 'Base Identity' : 'Dynamic Context',
        startLine: i,
        startOffset: lineStart,
        endOffset: text.length,
      });
    }
  }

  return sections
    .map((sec, index) => {
      const slice = text.slice(sec.startOffset, sec.endOffset).trim();
      const chars = slice.length;
      return {
        id: `${zonePrefix}-${index}`,
        title: sec.title,
        zone,
        startOffset: sec.startOffset,
        endOffset: sec.endOffset,
        chars,
        estimatedTokens: estimateTextTokens(slice),
      };
    })
    .filter((sec) => sec.chars > 0);
}

/**
 * Splits an assembled system prompt at `PROMPT_CACHE_BOUNDARY` and parses
 * top-level Markdown headings and XML blocks into human-readable sections.
 */
export function analyzeSystemPromptSections(systemPrompt: string): AnalyzedSystemPrompt {
  const raw = systemPrompt ?? '';
  const split = splitPromptCacheBoundary(raw);
  const hasCacheBoundary = Boolean(split);
  const stablePrefix = split ? split.stablePrefix : stripPromptCacheBoundary(raw);
  const dynamicSuffix = split ? split.dynamicSuffix : '';

  const sections = [
    ...parseZoneSections(stablePrefix, 'stable', 's'),
    ...parseZoneSections(dynamicSuffix, 'dynamic', 'd'),
  ];

  return {
    hasCacheBoundary,
    stablePrefix,
    dynamicSuffix,
    stableChars: stablePrefix.length,
    dynamicChars: dynamicSuffix.length,
    sections,
  };
}

function summarizeMessagePreview(message: Record<string, unknown>): { preview?: string; blockTypes?: string[] } {
  const content = message.content;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    return { preview: trimmed ? trimmed.slice(0, 140) : undefined };
  }
  if (!Array.isArray(content)) return {};
  const blockTypes: string[] = [];
  const texts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, unknown>;
    const type = typeof block.type === 'string' ? block.type : 'unknown';
    if (!blockTypes.includes(type)) blockTypes.push(type);
    if (type === 'text' && typeof block.text === 'string' && texts.join('').length < 160) {
      texts.push(block.text.trim());
    } else if (type === 'toolCall' && typeof block.name === 'string') {
      texts.push(`[call ${block.name}]`);
    } else if (type === 'thinking' && typeof block.thinking === 'string' && texts.length === 0) {
      texts.push(`[thinking] ${block.thinking.trim().slice(0, 80)}`);
    }
  }
  const combined = texts.filter(Boolean).join(' ').trim();
  return {
    ...(blockTypes.length ? { blockTypes } : {}),
    ...(combined ? { preview: combined.slice(0, 140) } : {}),
  };
}

export function buildGenerationDebugAttributes(params: {
  stepIndex: number;
  modelRef: string;
  reasoning?: string;
  systemPrompt: string;
  tools: readonly unknown[];
  messages: readonly Record<string, unknown>[];
  contextBudget: ContextBudgetEvaluation;
  promptCacheSnapshot: PromptCacheSnapshot;
  promptCacheChanges: PromptCacheChangeReason[];
  interventions: DebugInterventions;
  requestOptions?: Record<string, unknown>;
}): Record<string, string | number | boolean> {
  if (!isWorkbenchCaptureEnabled()) return {};

  const analyzed = analyzeSystemPromptSections(params.systemPrompt);
  const nonSystemMessages = params.messages.filter((m) => m.role !== 'system');
  const systemInjections = params.messages.filter((m) => m.role === 'system' && m.sections && typeof m.sections === 'object');

  const blobEntries: Array<{ kind: DebugBlobKind; value: unknown }> = [];
  let stableIdx = -1;
  let dynamicIdx = -1;
  let toolsIdx = -1;

  if (analyzed.stablePrefix) {
    stableIdx = blobEntries.length;
    blobEntries.push({ kind: 'system_stable', value: analyzed.stablePrefix });
  }
  if (analyzed.dynamicSuffix) {
    dynamicIdx = blobEntries.length;
    blobEntries.push({ kind: 'system_dynamic', value: analyzed.dynamicSuffix });
  }
  if (params.tools.length > 0) {
    toolsIdx = blobEntries.length;
    blobEntries.push({ kind: 'tools_schema', value: params.tools });
  }

  const allDisplayMessages = [
    ...nonSystemMessages,
    ...systemInjections.map((m) => ({
      role: 'system_injection',
      sections: m.sections,
      content: Object.entries(m.sections as Record<string, unknown>)
        .map(([k, v]) => `[${k}]\n${String(v ?? '')}`)
        .join('\n\n'),
    })),
  ];

  const messageStartIdx = blobEntries.length;
  for (const msg of allDisplayMessages) {
    blobEntries.push({ kind: 'message_item', value: msg });
  }

  const refs = storeDebugBlobs(blobEntries);
  if (!refs.length) return {};

  const messageRefs: DebugMessageRef[] = allDisplayMessages.map((msg, idx) => {
    const ref = refs[messageStartIdx + idx];
    const rec = msg as Record<string, unknown>;
    const { preview, blockTypes } = summarizeMessagePreview(rec);
    return {
      index: idx,
      role: typeof rec.role === 'string' ? rec.role : 'unknown',
      hash: ref?.hash ?? '',
      rawBytes: ref?.rawBytes ?? 0,
      estimatedTokens: Math.ceil((ref?.rawBytes ?? 0) / 4),
      ...(typeof rec.toolName === 'string' ? { toolName: rec.toolName } : {}),
      ...(typeof rec.toolCallId === 'string' ? { toolCallId: rec.toolCallId } : {}),
      ...(rec.isError === true ? { isError: true } : {}),
      ...(blockTypes ? { blockTypes } : {}),
      ...(preview ? { preview } : {}),
    };
  });

  const toolSummaryChars = JSON.stringify(params.tools).length;
  const blobRefsPayload = {
    ...(stableIdx >= 0 && refs[stableIdx] ? { stablePromptHash: refs[stableIdx]!.hash } : {}),
    ...(dynamicIdx >= 0 && refs[dynamicIdx] ? { dynamicPromptHash: refs[dynamicIdx]!.hash } : {}),
    ...(toolsIdx >= 0 && refs[toolsIdx] ? { toolsHash: refs[toolsIdx]!.hash } : {}),
    messages: messageRefs,
  };

  return {
    'xopc.debug.stepIndex': params.stepIndex,
    'xopc.debug.modelRef': params.modelRef,
    ...(params.reasoning ? { 'xopc.debug.reasoning': params.reasoning } : {}),
    'xopc.debug.hasCacheBoundary': analyzed.hasCacheBoundary,
    'xopc.debug.stablePromptChars': analyzed.stableChars,
    'xopc.debug.dynamicPromptChars': analyzed.dynamicChars,
    'xopc.debug.toolCount': params.tools.length,
    'xopc.debug.toolSchemaChars': toolSummaryChars,
    'xopc.debug.messageCount': nonSystemMessages.length,
    'xopc.debug.blobRefs': JSON.stringify(blobRefsPayload),
    'xopc.debug.promptSections': JSON.stringify(analyzed.sections),
    'xopc.debug.contextBudget': JSON.stringify(params.contextBudget),
    'xopc.debug.promptCache': JSON.stringify({
      snapshot: params.promptCacheSnapshot,
      changes: params.promptCacheChanges,
    }),
    'xopc.debug.interventions': JSON.stringify(params.interventions),
    ...(params.requestOptions && Object.keys(params.requestOptions).length > 0
      ? { 'xopc.debug.requestOptions': JSON.stringify(params.requestOptions) }
      : {}),
  };
}
