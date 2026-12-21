import type { VoiceCallPreferences } from '@xopcai/realtime-protocol/voice';

import type { AssistantAppearance } from '@/features/assistant/assistant-avatar';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type AssistantRecord = {
  agentId: string;
  conversationId: string;
  transcriptId?: string;
  state: 'provisioning' | 'ready' | 'error';
  displayName: string;
  userCallName?: string | null;
  appearance: AssistantAppearance;
  voiceCallPreferences?: VoiceCallPreferences;
  messageReactionsEnabled?: boolean;
  revision: number;
  errorMessage: string | null;
};

export type AssistantApiResult<T> = { ok: boolean; payload: T };

export function fetchAssistant(): Promise<AssistantApiResult<AssistantRecord | null>> {
  return fetchJson<AssistantApiResult<AssistantRecord | null>>(apiUrl('/api/assistant'));
}

export function createAssistant(input: {
  displayName: string;
  appearance: AssistantAppearance;
}): Promise<AssistantApiResult<AssistantRecord>> {
  return fetchJson<AssistantApiResult<AssistantRecord>>(apiUrl('/api/assistant'), {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function notifyAssistantUpdated(record: AssistantRecord | null | undefined): void {
  window.dispatchEvent(new CustomEvent('assistant-updated', { detail: record }));
}
