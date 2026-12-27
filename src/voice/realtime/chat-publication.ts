import { createHash } from 'node:crypto';

import type { SessionStore } from '../../session/store.js';
import { VOICE_CHAT_MESSAGE_TYPE } from '../../session/voice-transcript.js';
import { emitSessionTranscriptUpdate } from '../../session/transcript-events.js';

export interface VoiceCallSummaryTask {
  taskId: string;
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

function formatCallDuration(durationMs: number): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function formatVoiceCallSummary(summary: VoiceCallSummaryDetails): string {
  const lines: string[] = [`**Voice call summary** (${formatCallDuration(summary.durationMs)})`];
  if (summary.tasks.length > 0) {
    lines.push('', '### Tasks');
    for (const task of summary.tasks) {
      const toolNote = task.tools && task.tools.length > 0 ? ` (${task.tools.join(', ')})` : '';
      lines.push(`- \`${task.taskId}\` — ${task.status}${toolNote}`);
    }
  }
  if (summary.approvals.length > 0) {
    lines.push('', '### Approvals');
    for (const approval of summary.approvals) {
      const risk = approval.riskLevel ? ` [${approval.riskLevel}]` : '';
      lines.push(`- ${approval.title}${risk} — ${approval.decision}`);
    }
  }
  if (summary.artifacts.length > 0) {
    lines.push('', '### Artifacts');
    for (const artifact of summary.artifacts) {
      lines.push(`- **${artifact.title}** (${artifact.kind})`);
    }
  }
  if (summary.attachmentsCount > 0) {
    lines.push('', `### Attachments`, `- ${summary.attachmentsCount} multimodal image(s) shared during the call`);
  }
  return lines.join('\n');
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
