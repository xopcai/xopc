import { clarificationChoiceReceiptSchema, normalizeAsyncHandleTrigger, ProactiveProvenanceSchema, SignalQuickActionSchema } from '@xopcai/gateway-contract';
import { isUserTurnDocument, parseTaskResultDelivery, parseTurnOutcome, readRichUiDelivery, resolveToolActivity, toDisplayMessageReplyTo } from '@xopcai/gateway-contract';

import type {
  Message,
  MessageContent,
  ReviewContent,
  ThinkingContent,
  ToolUseContent,
} from '@/features/chat/messages/messages.types';
import {
  extractToolBlockId,
  extractToolCallBlockInput,
  isToolCallBlock,
  isWireContentBlock,
  isWireSessionMessage,
  parseOptionalTs,
  parseTs,
  type WireContentBlock,
  type WireMessage,
} from '@/features/chat/messages/wire-format';
import {
  dedupeAttachments,
  normalizeWireMedia,
} from '@/features/chat/messages/wire-attachments';
import type {
  VoiceCallSummaryApprovalItem,
  VoiceCallSummaryArtifactItem,
  VoiceCallSummaryMetadata,
  VoiceCallSummaryTaskItem,
} from '@/features/voice/realtime/voice-call-summary-card';
import { stripUserMessageForDisplay } from '@/features/chat/messages/wire-text-scrub';
import { dedupeTaskTriggerMessages } from '@/features/chat/messages/task-trigger-messages';

/** Plain text for search / previews over wire-format or UI message content. */
export function messageWireSearchText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  const parts: string[] = [];
  for (const item of content) {
    if (!isWireContentBlock(item)) continue;
    const t = item.type;
    if (t === 'text' && typeof item.text === 'string') {
      parts.push(item.text);
    } else if (t === 'thinking') {
      const th =
        typeof (item as WireContentBlock & { thinking?: string }).thinking === 'string'
          ? (item as { thinking: string }).thinking
          : typeof item.text === 'string'
            ? item.text
            : '';
      if (th) parts.push(th);
    } else if (t === 'tool_use' || t === 'toolCall' || t === 'tool_call') {
      parts.push(String(item.name ?? 'tool'));
    }
  }
  return parts.join(' ');
}

/**
 * Maps pi-agent-core (or similar) message payloads into the web UI message model.
 */
export function normalizeAgentMessages(raw: readonly unknown[]): Message[] {
  return sessionWireToUiMessages(raw);
}

function thinkingBlockComparableText(b: MessageContent): string {
  if (b.type !== 'thinking') {
    return '';
  }
  const x = b as ThinkingContent & { thinking?: string };
  return typeof x.text === 'string' ? x.text : typeof x.thinking === 'string' ? x.thinking : '';
}

/**
 * Merge two assistant content arrays when consecutive wire rows represent one turn.
 * - tool_use with the same id: keep the later block (e.g. completed tool after a fragment).
 * - adjacent thinking blocks with identical text: drop duplicate (streaming + persist overlap).
 */
function mergeAssistantContentFragments(left: MessageContent[], right: MessageContent[]): MessageContent[] {
  const out: MessageContent[] = [...left];
  const toolIndexById = new Map<string, number>();
  for (let i = 0; i < out.length; i++) {
    const b = out[i];
    if (b.type === 'tool_use') {
      toolIndexById.set(b.id, i);
    }
  }

  for (const b of right) {
    if (b.type === 'tool_use' && toolIndexById.has(b.id)) {
      const idx = toolIndexById.get(b.id)!;
      out[idx] = b;
      continue;
    }
    if (b.type === 'thinking' && out.length > 0) {
      const last = out[out.length - 1];
      if (last.type === 'thinking' && thinkingBlockComparableText(last) === thinkingBlockComparableText(b)) {
        continue;
      }
    }
    if (b.type === 'tool_use') {
      toolIndexById.set(b.id, out.length);
    }
    out.push(b);
  }
  return out;
}

/**
 * Merge consecutive assistant rows into one visible reply.
 * Persisted sessions often store one wire `assistant` row per thinking/tool fragment; without this,
 * the chat shows repeated "execution" lines after refresh.
 */
export function mergeConsecutiveAssistantMessages(messages: Message[]): Message[] {
  if (messages.length < 2) return messages;
  const out: Message[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant') {
      out.push(m);
      continue;
    }
    const previous = out[out.length - 1];
    // A visible assistant reply can span multiple backend runs (for example,
    // connection/clarification resumes). The user row, not runId, is the
    // conversation bubble boundary.
    if (previous?.role === 'assistant'
      && !previous.taskResultDelivery && !m.taskResultDelivery
      && !previous.voiceCallSummary && !m.voiceCallSummary
      && !previous.personalProvenance && !m.personalProvenance
      && !(m.startsNewBubble && previous.turnId !== m.turnId)) {
      const prev = { ...previous, content: mergeAssistantContentFragments(previous.content, m.content) };
      if (m.content.length > 0) {
        delete prev.runStatus;
        if (!m.fromHistory || (m.turnId && previous.turnId && m.turnId !== previous.turnId)) {
          delete prev.outcome;
          delete prev.completedAt;
        }
      }
      out[out.length - 1] = prev;
      if (m.timestamp != null) {
        prev.startedAt = Math.min(previous.startedAt ?? previous.timestamp ?? m.timestamp, m.startedAt ?? m.timestamp);
        prev.timestamp = m.timestamp;
      }
      if (m.completedAt != null) prev.completedAt = m.completedAt;
      if (m.renderKey) prev.renderKey = m.renderKey;
      if (m.transcriptEntryId && m.content.some(block => block.type === 'text' && block.presentation !== 'narration' && block.text?.trim())) prev.transcriptEntryId = m.transcriptEntryId;
      if (m.savedSpaceItemId) prev.savedSpaceItemId = m.savedSpaceItemId;
      if (!prev.turnId && m.turnId) prev.turnId = m.turnId;
      if (m.progressiveRender) prev.progressiveRender = true;
      if (m.beforeSteer) prev.beforeSteer = true;
      if (m.usage) prev.usage = m.usage;
      if (m.outcome) prev.outcome = m.outcome;
      if (m.runStatus) prev.runStatus = m.runStatus;
      prev.fromHistory = m.fromHistory;
      if (m.attachments?.length) {
        prev.attachments = dedupeAttachments([...(prev.attachments ?? []), ...m.attachments]);
      }
      if (m.generatedMediaIds?.length) {
        prev.generatedMediaIds = [...new Set([...(prev.generatedMediaIds ?? []), ...m.generatedMediaIds])];
      }
    } else {
      out.push(m);
    }
  }
  return out;
}

function lastAssistantIndex(messages: readonly Message[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'assistant') return i;
  }
  return -1;
}

function assistantTextFingerprint(content: readonly MessageContent[]): string {
  return content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text.trim())
    .filter(Boolean)
    .join('\n');
}

function assistantThinkingFingerprint(content: readonly MessageContent[]): string {
  return content
    .filter((b): b is ThinkingContent => b.type === 'thinking')
    .map((b) => (b.text ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

function assistantToolsFingerprint(content: readonly MessageContent[]): string {
  return content
    .filter((b): b is ToolUseContent => b.type === 'tool_use')
    .map((b) => {
      const result =
        typeof b.result === 'string' ? b.result.trim() : JSON.stringify(b.result ?? '');
      const richUi = readRichUiDelivery(b.details);
      return JSON.stringify([b.name, b.status, result, richUi]);
    })
    .join('\n');
}

function assistantReviewFingerprint(content: readonly MessageContent[]): string {
  return content
    .filter((b): b is ReviewContent => b.type === 'review')
    .map((b) => JSON.stringify(b))
    .join('\n');
}

/** True when two assistant rows would render the same in the chat column (ignoring timestamp / usage). */
export function assistantTurnVisuallyEquivalent(a: Message, b: Message): boolean {
  if (a.role !== 'assistant' || b.role !== 'assistant') return false;
  return (
    assistantTextFingerprint(a.content) === assistantTextFingerprint(b.content) &&
    assistantThinkingFingerprint(a.content) === assistantThinkingFingerprint(b.content) &&
    assistantToolsFingerprint(a.content) === assistantToolsFingerprint(b.content) &&
    assistantReviewFingerprint(a.content) === assistantReviewFingerprint(b.content)
    && JSON.stringify(a.outcome ?? null) === JSON.stringify(b.outcome ?? null)
  );
}

function attachmentsEquivalent(
  a: Message['attachments'] | undefined,
  b: Message['attachments'] | undefined,
): boolean {
  const al = a?.length ?? 0;
  const bl = b?.length ?? 0;
  if (al !== bl) return false;
  if (al === 0) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

function usageEquivalent(a: Message['usage'], b: Message['usage']): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * After a live realtime turn, gateway reload often returns the same assistant text with a new
 * timestamp. Replacing the whole list remounts virtual rows and makes the last bubble flicker.
 * Keep prior message references when the visible turn is already equivalent.
 */
export function reconcileSessionSnapshot(prev: Message[], loaded: Message[]): Message[] {
  if (prev.some((message, index) => message.role === 'user' && message.agentReaction?.entryId !== loaded[index]?.agentReaction?.entryId)) return loaded;
  if (prev.length === 0 || loaded.length === 0) return loaded;

  const prevLastIdx = lastAssistantIndex(prev);
  const loadedLastIdx = lastAssistantIndex(loaded);
  if (prevLastIdx < 0 || loadedLastIdx < 0) return loaded;

  const prevLast = prev[prevLastIdx];
  const loadedLast = loaded[loadedLastIdx];
  if (!prevLast || !loadedLast) return loaded;
  // An authoritative history result can settle a stream whose terminal was lost.
  if ((loadedLast.runStatus && loadedLast.runStatus !== prevLast.runStatus)
    || (loadedLast.fromHistory && !prevLast.fromHistory && !prevLast.runStatus)) return loaded;

  if (!assistantTurnVisuallyEquivalent(prevLast, loadedLast)) {
    return loaded;
  }

  if (prev.length !== loaded.length) {
    return loaded;
  }

  const usageChanged = !usageEquivalent(prevLast.usage, loadedLast.usage);
  const attachmentsChanged = !attachmentsEquivalent(prevLast.attachments, loadedLast.attachments);
  const outcomeChanged = JSON.stringify(prevLast.outcome ?? null) !== JSON.stringify(loadedLast.outcome ?? null);
  const generatedMediaIdsChanged = JSON.stringify(prevLast.generatedMediaIds ?? []) !== JSON.stringify(loadedLast.generatedMediaIds ?? []);
  if (!usageChanged && !attachmentsChanged && !outcomeChanged && !generatedMediaIdsChanged) {
    return prev;
  }

  const next = [...prev];
  next[prevLastIdx] = {
    ...prevLast,
    ...(usageChanged && loadedLast.usage !== undefined ? { usage: loadedLast.usage } : {}),
    ...(attachmentsChanged && loadedLast.attachments?.length
      ? { attachments: loadedLast.attachments }
      : {}),
    ...(outcomeChanged && loadedLast.outcome ? { outcome: loadedLast.outcome } : {}),
    ...(generatedMediaIdsChanged
      ? { generatedMediaIds: loadedLast.generatedMediaIds?.length ? [...loadedLast.generatedMediaIds] : undefined }
      : {}),
  };
  return next;
}

/**
 * Convert session/API wire format (including toolResult rows) into chat UI messages.
 */
export function sessionWireToUiMessages(raw: readonly unknown[]): Message[] {
  const out: Message[] = [];

  for (const item of raw) {
    if (!isWireSessionMessage(item)) continue;
    const m = item;
    const role = String(m.role ?? '');

    if (role === 'system') {
      continue;
    }

    if (role === 'task') {
      const trigger = normalizeTaskTrigger(m.taskTrigger);
      if (trigger) {
        out.push({ role: 'task', content: [], taskTrigger: trigger,
          ...(m.turnId ? { turnId: m.turnId } : {}),
          timestamp: typeof m.timestamp === 'number' ? m.timestamp : parseTs(m.timestamp) });
        continue;
      }
      const asyncTrigger = normalizeAsyncHandleTrigger(m.asyncHandleTrigger);
      if (asyncTrigger) {
        out.push({ role: 'task', content: [], asyncHandleTrigger: asyncTrigger,
          ...(m.turnId ? { turnId: m.turnId } : {}),
          timestamp: typeof m.timestamp === 'number' ? m.timestamp : parseTs(m.timestamp) });
      }
      continue;
    }

    if (role === 'toolResult' || role === 'tool') {
      applyToolResultToLastAssistant(out, m);
      continue;
    }

    if (role === 'user') {
      out.push(buildUserMessage(m));
      continue;
    }

    if (role === 'assistant') {
      out.push(buildAssistantMessage(m, m.id ?? `history:${out.length}`));
      continue;
    }
  }

  const messages = mergeConsecutiveAssistantMessages(dedupeTaskTriggerMessages(out));
  for (let index = 1; index < messages.length; index++) {
    const steer = messages[index];
    const previous = messages[index - 1];
    if (steer.role === 'user' && steer.clientMessageId && previous.role === 'assistant'
      && previous.turnId === steer.turnId) {
      messages[index - 1] = { ...previous, beforeSteer: true };
    }
  }
  return messages;
}

export function normalizeTaskTrigger(value: unknown): NonNullable<Message['taskTrigger']> | null {
  const row = asRecord(value);
  if (!row || typeof row.entryId !== 'string' || typeof row.taskId !== 'string'
    || typeof row.taskTitle !== 'string' || !row.taskTitle.trim()
    || !['progress', 'question', 'result', 'failure'].includes(String(row.kind))) return null;
  return { entryId: row.entryId, taskId: row.taskId, taskTitle: row.taskTitle,
    kind: row.kind as NonNullable<Message['taskTrigger']>['kind'] };
}

function applyStripToUserContent(blocks: MessageContent[]): MessageContent[] {
  const mapped = blocks
    .filter((b): b is Extract<MessageContent, { type: 'text' }> => b.type === 'text')
    .map((b) => {
      return { ...b, text: stripUserMessageForDisplay(b.text) };
  });
  return mapped.filter((b) => {
    return Boolean(b.text?.trim());
  });
}

function wireAttachmentsFromMessage(m: WireMessage): Message['attachments'] {
  return dedupeAttachments([
    ...(normalizeWireMedia(m.media) ?? []),
    ...(normalizeWireMedia(m.attachments) ?? []),
  ]);
}

function buildUserMessage(m: WireMessage): Message {
  const contentRaw = m.content;
  const metadata = asRecord(m.metadata);
  const clientMessageId = metadata?.steered === true ? metadata.clientMessageId : undefined;
  const reaction = asRecord(m.agentReaction);
  const agentReaction = reaction && typeof reaction.emoji === 'string' && reaction.emoji.length <= 32
    && typeof reaction.actorName === 'string' && typeof reaction.entryId === 'string'
    && typeof reaction.clientMessageId === 'string' && m.transcriptEntryId === reaction.entryId
    ? { emoji: reaction.emoji, actorName: reaction.actorName, entryId: reaction.entryId, clientMessageId: reaction.clientMessageId }
    : undefined;
  const clarificationChoice = clarificationChoiceReceiptSchema.safeParse(metadata?.clarificationChoice);
  const replyTo = toDisplayMessageReplyTo(metadata?.replyTo);
  const blocks =
    typeof contentRaw === 'string'
      ? (() => {
          const stripped = stripUserMessageForDisplay(contentRaw);
          return stripped.trim() ? [{ type: 'text' as const, text: stripped }] : [];
        })()
      : applyStripToUserContent(normalizeContentBlocks(contentRaw));

  return {
    role: 'user',
    transcriptEntryId: m.transcriptEntryId,
    agentReaction,
    ...(clarificationChoice.success ? { clarificationChoice: clarificationChoice.data } : {}),
    ...(m.turnId ? { turnId: m.turnId } : {}),
    ...(typeof clientMessageId === 'string' ? { clientMessageId } : {}),
    content: blocks,
    attachments: wireAttachmentsFromMessage(m),
    contextRefs: normalizeMessageContextRefs(m.metadata),
    sourceDevice: normalizeSourceDevice(m.metadata),
    scheduledFollowUp: normalizeScheduledFollowUp(m.metadata),
    userTurnDocument: normalizeUserTurnDocument(m.metadata),
    ...(replyTo ? { replyTo } : {}),
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : parseTs(m.timestamp),
    usage: m.usage as Message['usage'],
  };
}

function normalizeSourceDevice(metadata: unknown): Message['sourceDevice'] {
  const rows = asRecord(metadata)?.sourceContexts;
  if (!Array.isArray(rows)) return undefined;
  const source = rows.map(asRecord).find(row => row?.kind === 'device_context');
  return source && typeof source.sourceId === 'string' && typeof source.title === 'string'
    ? { endpointId: source.sourceId, name: source.title } : undefined;
}

function normalizeScheduledFollowUp(metadata: unknown): Message['scheduledFollowUp'] {
  const rows = asRecord(metadata)?.sourceContexts;
  if (!Array.isArray(rows)) return undefined;
  const source = rows.map(asRecord).find(row => row?.kind === 'chat_schedule');
  if (!source || typeof source.sourceId !== 'string') return undefined;
  const round = typeof source.version === 'string' ? Number(source.version) : NaN;
  const title = typeof source.title === 'string' ? source.title.trim() : '';
  const mode: 'watch' | 'direct' | undefined = title.startsWith('Watch')
    ? 'watch'
    : title.startsWith('Scheduled')
      ? 'direct'
      : undefined;
  const sepIndex = title.indexOf(' · ');
  const label = sepIndex >= 0 ? title.slice(sepIndex + 3).trim() : '';
  return {
    scheduleId: source.sourceId,
    ...(Number.isFinite(round) && round > 0 ? { roundNumber: Math.trunc(round) } : {}),
    ...(mode ? { mode } : {}),
    ...(label ? { label } : {}),
  };
}

function normalizeMessageContextRefs(metadata: unknown): Message['contextRefs'] {
  const rows = asRecord(metadata)?.sourceContexts;
  if (!Array.isArray(rows)) return undefined;
  const refs = rows.flatMap((value): NonNullable<Message['contextRefs']> => {
    const row = asRecord(value);
    if (
      !row
      || (row.kind !== 'note' && row.kind !== 'task' && row.kind !== 'file' && row.kind !== 'session'
        && row.kind !== 'browser_tab' && row.kind !== 'mcp_resource')
      || typeof row.sourceId !== 'string'
      || typeof row.version !== 'string'
      || typeof row.title !== 'string'
    ) return [];
    return [{
      ...(typeof row.refId === 'string' ? { refId: row.refId } : {}),
      kind: row.kind,
      sourceId: row.sourceId,
      version: row.version,
      title: row.title,
      ...(typeof row.tokenEstimate === 'number' ? { tokenEstimate: row.tokenEstimate } : {}),
      ...(row.truncated === true ? { truncated: true } : {}),
      ...(row.kind === 'file' && (row.fileKind === 'file' || row.fileKind === 'directory')
        ? { fileKind: row.fileKind }
        : {}),
    }];
  });
  return refs.length > 0 ? refs : undefined;
}

function normalizeUserTurnDocument(metadata: unknown): Message['userTurnDocument'] {
  const document = asRecord(metadata)?.userTurnDocument;
  if (!isUserTurnDocument(document)) return undefined;
  let cleanedLeadingText = false;
  return {
    ...document,
    parts: document.parts.map((part) => {
      if (cleanedLeadingText || part.type !== 'text') return { ...part };
      cleanedLeadingText = true;
      return { ...part, text: stripUserMessageForDisplay(part.text) };
    }),
  };
}

function buildAssistantMessage(m: WireMessage, segmentId: string): Message {
  const content = mergeAssistantContent(m);
  const interrupted = m.stopReason === 'aborted' || m.stopReason === 'error';
  for (const block of content) {
    if (block.type === 'text' && !block.segmentId) {
      block.segmentId = segmentId;
      block.hydrated = true;
    }
    if (block.type === 'text' && block.presentation !== 'narration' && interrupted) block.presentation = 'pending';
  }
  appendReviewFromMetadata(content, m.metadata);
  const outcome = parseTurnOutcome(asRecord(m.metadata)?.turnOutcome);
  const personalProvenance = ProactiveProvenanceSchema.safeParse(asRecord(m.metadata)?.personalProvenance);
  const rawQuickActions = asRecord(m.metadata)?.quickActions;
  const quickActions = Array.isArray(rawQuickActions)
    ? rawQuickActions
        .map(item => SignalQuickActionSchema.safeParse(item))
        .filter((res): res is { success: true; data: ReturnType<typeof SignalQuickActionSchema.parse> } => res.success)
        .map(res => res.data)
    : [];
  const taskResultDelivery = parseTaskResultDelivery(asRecord(m.metadata)?.taskResultDelivery);
  const voiceCallSummary = parseVoiceCallSummary(asRecord(m.metadata)?.voiceCallSummary);
  const generatedMediaIds = Array.isArray(m.generatedMediaIds)
    ? m.generatedMediaIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  return {
    role: 'assistant',
    fromHistory: true,
    ...(m.transcriptEntryId ? { transcriptEntryId: m.transcriptEntryId } : {}),
    ...(typeof m.savedSpaceItemId === 'string' && m.savedSpaceItemId ? { savedSpaceItemId: m.savedSpaceItemId } : {}),
    ...(interrupted ? { runStatus: m.stopReason === 'aborted' ? 'cancelled' as const : 'error' as const } : {}),
    ...(m.turnId ? { turnId: m.turnId } : {}),
    ...(m.startsNewBubble ? { startsNewBubble: true } : {}),
    content,
    attachments: wireAttachmentsFromMessage(m),
    ...(generatedMediaIds.length > 0 ? { generatedMediaIds } : {}),
    ...(outcome ? { outcome } : {}),
    ...(taskResultDelivery ? { taskResultDelivery } : {}),
    ...(voiceCallSummary ? { voiceCallSummary } : {}),
    ...(personalProvenance.success ? { personalProvenance: personalProvenance.data, startsNewBubble: true } : {}),
    ...(quickActions.length > 0 ? { quickActions } : {}),
    timestamp: typeof m.timestamp === 'number' ? m.timestamp : parseTs(m.timestamp),
    usage: m.usage as Message['usage'],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

const VALID_VOICE_TASK_STATUS = new Set(['running', 'completed', 'failed', 'cancelled', 'suspended']);
const VALID_VOICE_APPROVAL_DECISION = new Set(['approved', 'rejected', 'expired', 'pending']);

function parseVoiceCallSummary(raw: unknown): VoiceCallSummaryMetadata | undefined {
  const rec = asRecord(raw);
  if (!rec || typeof rec.callId !== 'string' || !rec.callId.trim()
    || typeof rec.durationMs !== 'number' || !Number.isFinite(rec.durationMs) || rec.durationMs < 0) {
    return undefined;
  }
  const tasks: VoiceCallSummaryTaskItem[] = Array.isArray(rec.tasks)
    ? rec.tasks
        .map((item) => {
          const t = asRecord(item);
          if (!t || typeof t.taskId !== 'string' || !t.taskId.trim()
            || typeof t.status !== 'string' || !VALID_VOICE_TASK_STATUS.has(t.status)) {
            return null;
          }
          return {
            taskId: t.taskId.trim(),
            ...(typeof t.title === 'string' && t.title.trim() ? { title: t.title.trim() } : {}),
            status: t.status as VoiceCallSummaryTaskItem['status'],
          };
        })
        .filter((item): item is VoiceCallSummaryTaskItem => item !== null)
    : [];
  const approvals: VoiceCallSummaryApprovalItem[] = Array.isArray(rec.approvals)
    ? rec.approvals
        .map((item) => {
          const a = asRecord(item);
          if (!a || typeof a.requestId !== 'string' || !a.requestId.trim() || typeof a.title !== 'string' || !a.title.trim()
            || typeof a.decision !== 'string' || !VALID_VOICE_APPROVAL_DECISION.has(a.decision)) {
            return null;
          }
          return {
            requestId: a.requestId.trim(),
            title: a.title.trim(),
            decision: a.decision as VoiceCallSummaryApprovalItem['decision'],
            ...(a.riskLevel === 'low' || a.riskLevel === 'medium' || a.riskLevel === 'high' ? { riskLevel: a.riskLevel } : {}),
          };
        })
        .filter((item): item is VoiceCallSummaryApprovalItem => item !== null)
    : [];
  const artifacts: VoiceCallSummaryArtifactItem[] = Array.isArray(rec.artifacts)
    ? rec.artifacts
        .map((item) => {
          const a = asRecord(item);
          if (!a || typeof a.artifactId !== 'string' || !a.artifactId.trim() || typeof a.title !== 'string' || !a.title.trim()) return null;
          return {
            artifactId: a.artifactId.trim(),
            kind: typeof a.kind === 'string' && a.kind.trim() ? a.kind.trim() : 'summary',
            title: a.title.trim(),
          };
        })
        .filter((item): item is VoiceCallSummaryArtifactItem => item !== null)
    : [];
  const attachmentsCount = typeof rec.attachmentsCount === 'number' && Number.isFinite(rec.attachmentsCount) && rec.attachmentsCount > 0
    ? Math.floor(rec.attachmentsCount)
    : 0;
  return {
    callId: rec.callId.trim(),
    durationMs: rec.durationMs,
    ...(rec.language === 'zh' || rec.language === 'en' ? { language: rec.language } : {}),
    tasks,
    approvals,
    artifacts,
    attachmentsCount,
  };
}

function normalizeReviewBlock(raw: unknown): ReviewContent | null {
  const rec = asRecord(raw);
  if (!rec || rec.type !== 'review') return null;
  const findings = Array.isArray(rec.findings) ? rec.findings : [];
  const review: ReviewContent = {
    type: 'review',
    target: typeof rec.target === 'string' ? rec.target : 'working tree changes',
    summary: typeof rec.summary === 'string' ? rec.summary : '',
    findings: findings
      .map((item): ReviewContent['findings'][number] | null => {
        const f = asRecord(item);
        if (!f) return null;
        const priority = f.priority === 0 || f.priority === 1 || f.priority === 2 || f.priority === 3 ? f.priority : 2;
        const title = typeof f.title === 'string' ? f.title : '';
        const body = typeof f.body === 'string' ? f.body : '';
        if (!title && !body) return null;
        const finding: ReviewContent['findings'][number] = {
          title,
          body,
          priority,
        };
        if (typeof f.confidenceScore === 'number') finding.confidenceScore = f.confidenceScore;
        if (typeof f.filePath === 'string') finding.filePath = f.filePath;
        if (typeof f.lineStart === 'number') finding.lineStart = f.lineStart;
        if (typeof f.lineEnd === 'number') finding.lineEnd = f.lineEnd;
        return finding;
      })
      .filter((item): item is ReviewContent['findings'][number] => item != null),
    overallCorrectness:
      rec.overallCorrectness === 'patch is correct' || rec.overallCorrectness === 'patch is incorrect'
        ? rec.overallCorrectness
        : 'unknown',
    overallExplanation: typeof rec.overallExplanation === 'string' ? rec.overallExplanation : '',
  };
  if (typeof rec.overallConfidenceScore === 'number') review.overallConfidenceScore = rec.overallConfidenceScore;
  if (typeof rec.generatedAt === 'number') review.generatedAt = rec.generatedAt;
  if (rec.source === 'model' || rec.source === 'local') review.source = rec.source;
  return review;
}

function appendReviewFromMetadata(content: MessageContent[], metadata: unknown): void {
  const review = normalizeReviewBlock(asRecord(metadata)?.review);
  if (!review) return;
  if (content.some((b) => b.type === 'review' && b.target === review.target)) return;
  content.push(review);
}

function mergeAssistantContent(m: WireMessage): MessageContent[] {
  // Session history carries a flattened `content` string for text-only clients.
  // Prefer the structured copy when present so a reload keeps the original
  // thinking/tool ordering instead of replacing it with plain assistant text.
  const messageStartedAt = parseOptionalTs(m.timestamp);
  const rawBlocks = normalizeContentBlocks(m.rawContent, messageStartedAt);
  const blocks = rawBlocks.length > 0
    ? rawBlocks
    : normalizeContentBlocks(m.content, messageStartedAt);

  const tc = m.tool_calls;
  if (Array.isArray(tc)) {
    for (const call of tc) {
      if (!call?.id || blocks.some((b) => b.type === 'tool_use' && b.id === call.id)) {
        continue;
      }
      let input: unknown = call.function?.arguments;
      if (typeof input === 'string') {
        try {
          input = JSON.parse(input);
        } catch {
          /* keep string */
        }
      }
      blocks.push({
        type: 'tool_use',
        id: call.id,
        name: call.function?.name || 'tool',
        input,
        status: 'running',
        startedAt: messageStartedAt,
      });
    }
  }

  const piTcs = m.toolCalls;
  if (Array.isArray(piTcs)) {
    for (let i = 0; i < piTcs.length; i += 1) {
      const call = piTcs[i];
      const id = typeof call.id === 'string' && call.id
        ? call.id
        : `tool-call-${i}-${call.name || 'tool'}`;
      const hasInlineResult = typeof call.result === 'string';
      const hasResult = hasInlineResult
        || (call as { hasResult?: unknown }).hasResult === true
        || typeof call.isError === 'boolean';
      const existing = blocks.find(
        (block): block is ToolUseContent => block.type === 'tool_use' && block.id === id,
      );
      if (existing) {
        existing.status = hasResult ? (call.isError ? 'error' : 'done') : existing.status;
        existing.result = hasInlineResult ? call.result : existing.result;
        existing.details = call.details ?? existing.details;
        if (hasResult) {
          existing.completedAt = messageStartedAt;
          existing.durationMs = existing.startedAt != null && messageStartedAt != null
            ? Math.max(0, messageStartedAt - existing.startedAt)
            : existing.durationMs;
        }
        continue;
      }
      blocks.push({
        type: 'tool_use',
        id,
        name: call.name || 'tool',
        input: call.args,
        status: hasResult ? (call.isError ? 'error' : 'done') : 'running',
        result: hasInlineResult ? call.result : undefined,
        details: call.details,
        startedAt: messageStartedAt,
        completedAt: hasResult ? messageStartedAt : undefined,
        durationMs: hasResult && messageStartedAt != null ? 0 : undefined,
      });
    }
  }

  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    const result = block.details === undefined
      ? block.result
      : { details: block.details, result: block.result };
    block.activity = resolveToolActivity(
      block.name,
      block.status === 'running' ? 'running' : block.status === 'error' ? 'failed' : 'completed',
      result,
    );
  }
  const presentation = blocks.some((block) => block.type === 'tool_use')
    ? 'narration'
    : 'answer';
  for (const block of blocks) {
    if (block.type === 'text' && !block.presentation) block.presentation = presentation;
  }
  return blocks;
}

function applyToolResultToLastAssistant(out: Message[], m: WireMessage): void {
  const lastAssistant = findLastAssistant(out);
  if (!lastAssistant) return;

  const id = String(m.tool_call_id ?? m.toolCallId ?? '');
  const text = extractToolResultText(m.content);
  const isError = Boolean(m.isError);
  const completedAt = parseOptionalTs(m.timestamp);
  const nested = m.nestedCalls as { calls?: unknown[] } | undefined;
  for (const value of nested?.calls ?? []) {
    if (!value || typeof value !== 'object') continue;
    const call = value as { id?: unknown; name?: unknown; status?: unknown; durationMs?: unknown; arguments?: unknown; error?: unknown };
    if (typeof call.id !== 'string' || typeof call.name !== 'string') continue;
    if (lastAssistant.content.some(item => item.type === 'tool_use' && item.toolCallId === call.id)) continue;
    lastAssistant.content.push({
      type: 'tool_use', id: call.id, toolCallId: call.id, parentToolCallId: id, name: call.name,
      input: call.arguments, status: call.status === 'ok' ? 'done' : 'error',
      ...(typeof call.durationMs === 'number' ? { durationMs: call.durationMs } : {}),
      ...(typeof call.error === 'string' ? { result: call.error } : {}),
      completedAt,
    });
  }

  const block = id
    ? lastAssistant.content.find(
        (b): b is ToolUseContent => b.type === 'tool_use' && b.id === id,
      )
    : undefined;

  if (block) {
    block.status = isError ? 'error' : 'done';
    block.result = text;
    block.details = m.details;
    block.activity = resolveToolActivity(
      block.name,
      isError ? 'failed' : 'completed',
      { details: m.details, result: text },
    );
    block.completedAt = completedAt;
    if (block.startedAt != null && completedAt != null) {
      block.durationMs = Math.max(0, completedAt - block.startedAt);
    }
    if (typeof m.durationMs === 'number') block.durationMs = m.durationMs;
    return;
  }

  const running = lastAssistant.content.filter(
    (b): b is ToolUseContent => b.type === 'tool_use' && b.status === 'running',
  );
  if (running.length === 1) {
    running[0].status = isError ? 'error' : 'done';
    running[0].result = text;
    running[0].details = m.details;
    running[0].activity = resolveToolActivity(
      running[0].name,
      isError ? 'failed' : 'completed',
      { details: m.details, result: text },
    );
    running[0].completedAt = completedAt;
    if (running[0].startedAt != null && completedAt != null) {
      running[0].durationMs = Math.max(0, completedAt - running[0].startedAt);
    }
  }
}

function findLastAssistant(messages: Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') {
      return messages[i];
    }
  }
  return null;
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((c): c is WireContentBlock => isWireContentBlock(c) && c.type === 'text')
      .map((c) => String(c.text ?? ''))
      .join('\n');
  }
  return String(content ?? '');
}

/** Map session/API image blocks to UI `ImageContent` (`source.data` is a usable `img` src). */
function wireImageBlockToContent(item: WireContentBlock): MessageContent | null {
  const fromSource = item.source?.data;
  if (typeof fromSource === 'string' && fromSource.length > 0) {
    return { type: 'image', source: { data: fromSource } };
  }
  const raw = item.data;
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('data:')) {
    return { type: 'image', source: { data: trimmed } };
  }
  const mime =
    typeof item.mimeType === 'string' && item.mimeType.includes('/')
      ? item.mimeType
      : 'image/png';
  const compact = trimmed.replace(/\s/g, '');
  return { type: 'image', source: { data: `data:${mime};base64,${compact}` } };
}

function normalizeContentBlocks(raw: unknown, messageStartedAt?: number): MessageContent[] {
  if (raw == null) return [];
  if (typeof raw === 'string') {
    return raw.trim() ? [{ type: 'text', text: raw }] : [];
  }
  if (!Array.isArray(raw)) {
    return [{ type: 'text', text: String(raw) }];
  }

  const out: MessageContent[] = [];
  for (const item of raw) {
    if (!isWireContentBlock(item)) continue;

    const t = item.type;
    if (t === 'text' && typeof item.text === 'string') {
      const presentation = item.presentation === 'pending'
        || item.presentation === 'narration'
        || item.presentation === 'answer'
        ? item.presentation
        : undefined;
      out.push({
        type: 'text',
        text: item.text,
        ...(item.segmentId ? { segmentId: item.segmentId } : {}),
        ...(presentation ? { presentation } : {}),
      });
    } else if (t === 'thinking') {
      const th =
        typeof (item as WireContentBlock & { thinking?: string }).thinking === 'string'
          ? (item as { thinking: string }).thinking
          : typeof item.text === 'string'
            ? item.text
            : '';
      out.push({ type: 'thinking', text: th, streaming: false });
    } else if (t === 'image') {
      const img = wireImageBlockToContent(item);
      if (img) {
        out.push(img);
      }
    } else if (t === 'review') {
      const review = normalizeReviewBlock(item);
      if (review) out.push(review);
    } else if (t === 'tool_use' || t === 'tool_call') {
      if (!isToolCallBlock(item)) continue;
      const id = extractToolBlockId(item);
      const name = String(item.name ?? item.function?.name ?? 'tool');
      const input = item.input ?? item.function?.arguments;
      out.push({
        type: 'tool_use',
        id,
        toolCallId: id,
        name,
        input,
        status: item.status === 'error' ? 'error' : 'done',
        startedAt: messageStartedAt,
        result: typeof item.result === 'string' ? item.result : undefined,
        details: item.details,
      });
    } else if (t === 'toolCall') {
      if (!isToolCallBlock(item)) continue;
      const id = extractToolBlockId(item);
      const name = String(item.name ?? item.function?.name ?? 'tool');
      out.push({
        type: 'tool_use',
        id,
        toolCallId: id,
        name,
        input: extractToolCallBlockInput(item),
        status: 'done',
        startedAt: messageStartedAt,
        result: typeof item.result === 'string' ? item.result : undefined,
        details: item.details,
      });
    }
  }
  return out;
}
