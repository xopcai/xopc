import { createHash } from 'node:crypto';

import type { SessionStore } from '../../session/store.js';
import { VOICE_CHAT_MESSAGE_TYPE } from '../../session/voice-transcript.js';
import { emitSessionTranscriptUpdate } from '../../session/transcript-events.js';

export interface VoiceCallSummaryTask {
  taskId: string;
  title?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'suspended';
  tools?: string[];
}

export interface VoiceCallSummaryApproval {
  requestId: string;
  title: string;
  decision: 'approved' | 'rejected' | 'expired' | 'pending';
  riskLevel?: 'low' | 'medium' | 'high';
}

export interface VoiceCallSummaryArtifact {
  artifactId: string;
  kind: string;
  title: string;
}

export interface VoiceCallSummaryDetails {
  callId: string;
  durationMs: number;
  language?: 'zh' | 'en';
  tasks: VoiceCallSummaryTask[];
  approvals: VoiceCallSummaryApproval[];
  artifacts: VoiceCallSummaryArtifact[];
  attachmentsCount: number;
}

export interface VoiceChatPublication {
  text: string;
  publicationId: string;
  source: 'conversation' | 'agent_result' | 'call_summary';
  callId?: string;
  turnId?: string;
  summary?: VoiceCallSummaryDetails;
}

export const voiceChatPublicationInstructions = 'Everyday speech stays in voice. Use chat_publish sparingly for substantial explanations, settled decisions, useful drafts, or content explicitly requested in Chat. Publish one natural assistant message containing the useful content, preserving constraints and uncertainty. Skip greetings, filler, acknowledgements, speculation, routine progress, call summaries and transcripts. Never invent user statements or unverified success. Delegated task results reach Chat independently: do not republish them. Publications are reference content, not requests to execute. Continue topics naturally after pauses.';

const CJK_RE = /[\u3400-\u9fff]/;

export function summarizeVoiceTaskTitle(raw: string | undefined, maxChars = 80): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .replace(/^[#>*\-\s]+/, '')
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length <= maxChars ? cleaned : `${cleaned.slice(0, maxChars - 1).trimEnd()}…`;
}

function resolveSummaryLanguage(summary: VoiceCallSummaryDetails): 'zh' | 'en' {
  if (summary.language === 'zh' || summary.language === 'en') return summary.language;
  const samples = [
    ...summary.tasks.map((task) => task.title ?? ''),
    ...summary.approvals.map((approval) => approval.title),
    ...summary.artifacts.map((artifact) => artifact.title),
  ];
  return samples.some((sample) => CJK_RE.test(sample)) ? 'zh' : 'en';
}

function formatCallDuration(durationMs: number, language: 'zh' | 'en'): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (language === 'zh') {
    if (hours > 0) return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
    if (mins > 0) return secs > 0 ? `${mins}分${secs}秒` : `${mins}分钟`;
    return `${secs}秒`;
  }
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

function formatTaskStatus(status: VoiceCallSummaryTask['status'], language: 'zh' | 'en'): string {
  if (language === 'zh') {
    switch (status) {
      case 'running': return '后台处理中';
      case 'completed': return '已完成';
      case 'failed': return '未完成';
      case 'cancelled': return '已取消';
      case 'suspended': return '待确认';
    }
  }
  switch (status) {
    case 'running': return 'Running in background';
    case 'completed': return 'Completed';
    case 'failed': return 'Failed';
    case 'cancelled': return 'Cancelled';
    case 'suspended': return 'Needs attention';
  }
}

function formatApprovalDecision(decision: VoiceCallSummaryApproval['decision'], language: 'zh' | 'en'): string {
  if (language === 'zh') {
    switch (decision) {
      case 'approved': return '已同意';
      case 'rejected': return '已拒绝';
      case 'expired': return '已过期';
      case 'pending': return '待确认';
    }
  }
  switch (decision) {
    case 'approved': return 'Approved';
    case 'rejected': return 'Rejected';
    case 'expired': return 'Expired';
    case 'pending': return 'Pending';
  }
}

function formatArtifactKind(kind: string, language: 'zh' | 'en'): string | undefined {
  const normalized = kind.trim().toLowerCase();
  if (!normalized || normalized === 'summary') return undefined;
  if (language === 'zh') {
    if (normalized === 'code') return '代码';
    if (normalized === 'table') return '表格';
    return kind.trim();
  }
  if (normalized === 'code') return 'Code';
  if (normalized === 'table') return 'Table';
  return kind.trim();
}

export function formatVoiceCallSummary(summary: VoiceCallSummaryDetails): string {
  const language = resolveSummaryLanguage(summary);
  const zh = language === 'zh';
  const duration = formatCallDuration(summary.durationMs, language);
  const header = zh ? `**语音通话** · ${duration}` : `**Voice call** · ${duration}`;
  const sections: string[] = [];
  const sectionCount =
    (summary.tasks.length > 0 ? 1 : 0)
    + (summary.approvals.length > 0 ? 1 : 0)
    + (summary.artifacts.length > 0 ? 1 : 0)
    + (summary.attachmentsCount > 0 ? 1 : 0);

  if (summary.tasks.length > 0) {
    const unnamedCount = summary.tasks.filter((task) => !summarizeVoiceTaskTitle(task.title)).length;
    let unnamedIndex = 0;
    const taskLines = summary.tasks.map((task) => {
      const title = summarizeVoiceTaskTitle(task.title) ?? (() => {
        unnamedIndex += 1;
        const base = zh ? '后台任务' : 'Background task';
        return unnamedCount > 1 ? `${base} ${unnamedIndex}` : base;
      })();
      const status = formatTaskStatus(task.status, language);
      return zh ? `- ${title}（${status}）` : `- ${title} (${status})`;
    });
    sections.push(sectionCount > 1 ? `${zh ? '**任务**' : '**Tasks**'}\n${taskLines.join('\n')}` : taskLines.join('\n'));
  }

  if (summary.approvals.length > 0) {
    const approvalLines = summary.approvals.map((approval) => {
      const title = summarizeVoiceTaskTitle(approval.title) ?? (zh ? '操作确认' : 'Action approval');
      const decision = formatApprovalDecision(approval.decision, language);
      const tag = approval.riskLevel === 'high'
        ? (zh ? `高风险 · ${decision}` : `High risk · ${decision}`)
        : decision;
      return zh ? `- ${title}（${tag}）` : `- ${title} (${tag})`;
    });
    sections.push(sectionCount > 1 ? `${zh ? '**确认记录**' : '**Approvals**'}\n${approvalLines.join('\n')}` : approvalLines.join('\n'));
  }

  if (summary.artifacts.length > 0) {
    const artifactLines = summary.artifacts.map((artifact) => {
      const title = summarizeVoiceTaskTitle(artifact.title) ?? (zh ? '任务结果' : 'Task result');
      const kind = formatArtifactKind(artifact.kind, language);
      return kind
        ? (zh ? `- ${title}（${kind}）` : `- ${title} (${kind})`)
        : `- ${title}`;
    });
    sections.push(sectionCount > 1 ? `${zh ? '**生成内容**' : '**Artifacts**'}\n${artifactLines.join('\n')}` : artifactLines.join('\n'));
  }

  if (summary.attachmentsCount > 0) {
    const text = zh
      ? `通话中共享了 ${summary.attachmentsCount} 张图片`
      : `${summary.attachmentsCount === 1 ? '1 image' : `${summary.attachmentsCount} images`} shared during the call`;
    sections.push(sectionCount > 1 ? `${zh ? '**图片**' : '**Images**'}\n- ${text}` : text);
  }

  return [header, ...sections].join('\n\n');
}

export function buildVoiceCallSummaryPublication(summary: VoiceCallSummaryDetails): VoiceChatPublication | null {
  const hasOutcomes =
    summary.tasks.length > 0 ||
    summary.approvals.length > 0 ||
    summary.artifacts.length > 0 ||
    summary.attachmentsCount > 0;
  if (!hasOutcomes) return null;
  return {
    text: formatVoiceCallSummary(summary),
    publicationId: `call-summary:${summary.callId}`,
    source: 'call_summary',
    callId: summary.callId,
    summary,
  };
}

export async function publishVoiceChatMessage(store: Pick<SessionStore, 'appendTranscriptCustomMessageEntry'>,
  conversationId: string, transcriptId: string, publication: VoiceChatPublication): Promise<void> {
  const text = publication.text.trim();
  if (!text || text.length > 16_000) throw new Error('Invalid voice Chat content');
  const entryId = createHash('sha256').update(`${conversationId}:${transcriptId}:${publication.publicationId}`).digest('hex');
  await store.appendTranscriptCustomMessageEntry(conversationId, {
    entryId, expectedTranscriptId: transcriptId, customType: VOICE_CHAT_MESSAGE_TYPE, content: text, display: true,
    details: { role: 'assistant', source: publication.source, publicationId: publication.publicationId,
      ...(publication.callId ? { callId: publication.callId } : {}),
      ...(publication.turnId ? { turnId: publication.turnId } : {}),
      ...(publication.summary ? { summary: publication.summary } : {}) },
  });
  emitSessionTranscriptUpdate({ conversationId, messageId: entryId });
}

export async function publishVoiceCallSummary(
  store: Pick<SessionStore, 'appendTranscriptCustomMessageEntry'>,
  conversationId: string,
  transcriptId: string,
  summary: VoiceCallSummaryDetails,
): Promise<boolean> {
  const publication = buildVoiceCallSummaryPublication(summary);
  if (!publication) return false;
  await publishVoiceChatMessage(store, conversationId, transcriptId, publication);
  return true;
}
