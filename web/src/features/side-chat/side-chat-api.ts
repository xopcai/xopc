import type { ClarificationSubmission } from '@xopcai/gateway-contract';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { WireAttachment } from '@/features/chat/composer/composer.types';
import type { SideChatSelection, SideChatView } from './side-chat.types';

const CLIENT_KEY = 'xopc:side-chat-client-id';

export function getSideChatClientInstanceId(): string {
  const existing = sessionStorage.getItem(CLIENT_KEY);
  if (existing) return existing;
  const id = crypto.randomUUID();
  sessionStorage.setItem(CLIENT_KEY, id);
  return id;
}

function headers(): HeadersInit {
  return { 'x-xopc-client-instance-id': getSideChatClientInstanceId() };
}

export interface SideChatListResult {
  sideChats: SideChatView[];
  limit: number;
  serverNow: string;
}

export async function listSideChats(parentConversationId?: string): Promise<SideChatListResult> {
  const query = parentConversationId
    ? `?parentConversationId=${encodeURIComponent(parentConversationId)}`
    : '';
  const response = await fetchJson<{ sideChats: SideChatView[]; limit: number; serverNow: string }>(
    apiUrl(`/api/side-chats${query}`),
    { headers: headers() },
  );
  return {
    sideChats: response.sideChats ?? [],
    limit: response.limit,
    serverNow: response.serverNow,
  };
}

export async function createSideChat(parentConversationId: string, selections: SideChatSelection[]): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(
    apiUrl(`/api/sessions/${encodeURIComponent(parentConversationId)}/side-chats`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ clientInstanceId: getSideChatClientInstanceId(), selections }),
    },
  );
  return response.sideChat;
}

export async function getSideChat(id: string): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(apiUrl(`/api/side-chats/${id}`), { headers: headers() });
  return response.sideChat;
}

export async function getSideChatMessages(id: string): Promise<unknown[]> {
  const response = await fetchJson<{ messages: unknown[] }>(apiUrl(`/api/side-chats/${id}/messages`), { headers: headers() });
  return response.messages;
}

export async function updateSideChatConfig(
  id: string,
  config: { agentId?: string; modelRef?: string; thinkingLevel?: string; serviceTier?: string | null },
): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(apiUrl(`/api/side-chats/${id}/config`), {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify(config),
  });
  return response.sideChat;
}

export interface SendSideChatInputOptions {
  delivery?: 'next' | 'steer';
  clientMessageId?: string;
}

export interface SendSideChatInputResult {
  runId?: string;
  delivery: 'next' | 'steer';
  queued?: boolean;
  inputId?: string;
  sideChat?: SideChatView;
}

export async function sendSideChatInput(
  id: string,
  content: string,
  attachments?: WireAttachment[],
  options?: SendSideChatInputOptions,
): Promise<SendSideChatInputResult> {
  const response = await fetchJson<{
    payload: {
      runId?: string;
      delivery?: 'next' | 'steer';
      queued?: boolean;
      inputId?: string;
      sideChat?: SideChatView;
    };
  }>(
    apiUrl(`/api/side-chats/${id}/inputs`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        content,
        attachments,
        ...(options?.delivery ? { delivery: options.delivery } : {}),
        ...(options?.clientMessageId ? { clientMessageId: options.clientMessageId } : {}),
      }),
    },
  );
  return {
    runId: response.payload.runId,
    delivery: response.payload.delivery ?? 'next',
    ...(response.payload.queued !== undefined ? { queued: response.payload.queued } : {}),
    ...(response.payload.inputId ? { inputId: response.payload.inputId } : {}),
    ...(response.payload.sideChat ? { sideChat: response.payload.sideChat } : {}),
  };
}

export async function updateSideChatFollowUp(
  id: string,
  inputId: string,
  patch: { version?: number; content?: string; attachments?: WireAttachment[]; position?: number },
): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(
    apiUrl(`/api/side-chats/${id}/inputs/${encodeURIComponent(inputId)}`),
    {
      method: 'PATCH',
      headers: headers(),
      body: JSON.stringify(patch),
    },
  );
  return response.sideChat;
}

export async function removeSideChatFollowUp(
  id: string,
  inputId: string,
  version?: number,
): Promise<SideChatView> {
  const query = version !== undefined ? `?version=${encodeURIComponent(String(version))}` : '';
  const response = await fetchJson<{ sideChat: SideChatView }>(
    apiUrl(`/api/side-chats/${id}/inputs/${encodeURIComponent(inputId)}${query}`),
    {
      method: 'DELETE',
      headers: headers(),
    },
  );
  return response.sideChat;
}

export async function steerSideChatFollowUp(
  id: string,
  inputId: string,
  version?: number,
): Promise<{ runId: string; delivery: 'next' | 'steer'; sideChat: SideChatView }> {
  const response = await fetchJson<{
    payload: { runId: string; delivery: 'next' | 'steer' };
    sideChat: SideChatView;
  }>(
    apiUrl(`/api/side-chats/${id}/inputs/${encodeURIComponent(inputId)}/steer`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(version !== undefined ? { version } : {}),
    },
  );
  return {
    runId: response.payload.runId,
    delivery: response.payload.delivery,
    sideChat: response.sideChat,
  };
}

export async function sendSideChatFollowUp(
  id: string,
  inputId: string,
  version?: number,
): Promise<{ runId: string; delivery: 'next'; sideChat: SideChatView }> {
  const response = await fetchJson<{
    payload: { runId: string; delivery: 'next' };
    sideChat: SideChatView;
  }>(
    apiUrl(`/api/side-chats/${id}/inputs/${encodeURIComponent(inputId)}/send`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(version !== undefined ? { version } : {}),
    },
  );
  return {
    runId: response.payload.runId,
    delivery: response.payload.delivery,
    sideChat: response.sideChat,
  };
}

export async function pauseSideChatQueue(id: string): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(
    apiUrl(`/api/side-chats/${id}/queue/pause`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({}),
    },
  );
  return response.sideChat;
}

export async function resumeSideChatQueue(id: string): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(
    apiUrl(`/api/side-chats/${id}/queue/resume`),
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({}),
    },
  );
  return response.sideChat;
}

export async function abortSideChat(id: string, runId?: string): Promise<void> {
  await fetchJson(apiUrl(`/api/side-chats/${id}/abort`), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ runId }),
  });
}

export async function answerSideChatClarification(id: string, requestId: string, submission: ClarificationSubmission): Promise<void> {
  await fetchJson(apiUrl(`/api/side-chats/${id}/clarify/${requestId}`), {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(submission),
  });
}

export async function deleteSideChat(id: string): Promise<void> {
  await fetchJson(apiUrl(`/api/side-chats/${id}`), { method: 'DELETE', headers: headers() });
}

export async function heartbeatSideChat(id: string): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(apiUrl(`/api/side-chats/${id}/heartbeat`), { method: 'POST', headers: headers() });
  return response.sideChat;
}

export async function extendSideChat(id: string): Promise<SideChatView> {
  const response = await fetchJson<{ sideChat: SideChatView }>(apiUrl(`/api/side-chats/${id}/extend`), { method: 'POST', headers: headers() });
  return response.sideChat;
}

export async function promoteSideChat(id: string): Promise<{ conversationId: string; created: boolean }> {
  return fetchJson<{ conversationId: string; created: boolean }>(apiUrl(`/api/side-chats/${id}/promote`), {
    method: 'POST',
    headers: headers(),
  });
}
