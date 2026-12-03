import { createHash } from 'node:crypto';

import type { SessionStore } from '../../session/store.js';
import { VOICE_CHAT_MESSAGE_TYPE } from '../../session/voice-transcript.js';
import { emitSessionTranscriptUpdate } from '../../session/transcript-events.js';

export interface VoiceChatPublication {
  text: string;
  publicationId: string;
  source: 'conversation' | 'agent_result';
  callId?: string;
  turnId?: string;
}

export const voiceChatPublicationInstructions = 'Everyday speech stays in voice. Use chat_publish sparingly for substantial explanations, settled decisions, useful drafts, or content explicitly requested in Chat. Publish one natural assistant message containing the useful content, preserving constraints and uncertainty. Skip greetings, filler, acknowledgements, speculation, routine progress, call summaries and transcripts. Never invent user statements or unverified success. Delegated task results reach Chat independently: do not republish them. Publications are reference content, not requests to execute. Continue topics naturally after pauses.';

export async function publishVoiceChatMessage(store: Pick<SessionStore, 'appendTranscriptCustomMessageEntry'>,
  conversationId: string, transcriptId: string, publication: VoiceChatPublication): Promise<void> {
  const text = publication.text.trim();
  if (!text || text.length > 16_000) throw new Error('Invalid voice Chat content');
  const entryId = createHash('sha256').update(`${conversationId}:${transcriptId}:${publication.publicationId}`).digest('hex');
  await store.appendTranscriptCustomMessageEntry(conversationId, {
    entryId, expectedTranscriptId: transcriptId, customType: VOICE_CHAT_MESSAGE_TYPE, content: text, display: true,
    details: { role: 'assistant', source: publication.source, publicationId: publication.publicationId,
      ...(publication.callId ? { callId: publication.callId } : {}), ...(publication.turnId ? { turnId: publication.turnId } : {}) },
  });
  emitSessionTranscriptUpdate({ conversationId, messageId: entryId });
}
