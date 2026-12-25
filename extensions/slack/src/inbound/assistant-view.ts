import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { SLACK_DEFAULT_SUGGESTED_PROMPTS } from '../manifest.js';
import type { ResolvedSlackAccount } from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackAssistantView');

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export function agentViewMarkerKey(accountId: string, teamId: string | undefined, appId: string | undefined): string {
  return `${accountId}:${teamId ?? '_'}:${appId ?? '_'}`;
}

export function assistantContextKey(accountId: string, channelId: string, threadTs?: string): string {
  return `${accountId}:${channelId}:${threadTs ?? 'root'}`;
}

export async function setSlackSuggestedPrompts(params: {
  token: string;
  channelId: string;
  threadTs?: string;
  title?: string;
  prompts?: ReadonlyArray<{ title: string; message: string }>;
  proxyUrl?: string;
}): Promise<{ ok: boolean; agentViewDetected?: boolean }> {
  const prompts = (params.prompts ?? SLACK_DEFAULT_SUGGESTED_PROMPTS).map((p) => ({
    title: p.title,
    message: p.message,
  }));
  try {
    await slackJsonCall(
      'assistant.threads.setSuggestedPrompts',
      params.token,
      {
        channel_id: params.channelId,
        ...(params.threadTs ? { thread_ts: params.threadTs } : {}),
        ...(params.title ? { title: params.title } : {}),
        prompts,
      },
      { proxyUrl: params.proxyUrl },
    );
    return { ok: true, agentViewDetected: !params.threadTs };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // For Slack Agent View apps, threadless setSuggestedPrompts returns ok or internal_error (whereas Assistant View returns not_agent_app).
    if (!params.threadTs && msg.includes('internal_error')) {
      return { ok: false, agentViewDetected: true };
    }
    log.debug({ channelId: params.channelId, err }, `Slack setSuggestedPrompts skipped: ${msg}`);
    return { ok: false, agentViewDetected: false };
  }
}

export interface SlackAssistantEventCallbacks {
  onStopSession?: (params: {
    accountId: string;
    channelId: string;
    threadTs?: string;
    streamingMessageTs: string[];
  }) => Promise<void> | void;
  onRenameSession?: (params: {
    accountId: string;
    channelId: string;
    threadTs?: string;
    title: string;
  }) => Promise<void> | void;
}

/**
 * Handle Slack Agent View & Assistant View lifecycle events:
 * - `assistant_thread_started` / `assistant_thread_context_changed`
 * - `app_context_changed`
 * - `agent_session_stopped` (native Stop button)
 * - `agent_session_title_changed`
 */
export async function handleSlackAssistantEvent(params: {
  event: Record<string, unknown>;
  account: ResolvedSlackAccount;
  token: string;
  teamId?: string;
  appId?: string;
  caches: SlackRuntimeCaches;
  callbacks?: SlackAssistantEventCallbacks;
}): Promise<boolean> {
  const { event, account, token, teamId, appId, caches, callbacks } = params;
  const type = asString(event.type);

  if (type === 'assistant_thread_started' || type === 'assistant_thread_context_changed') {
    const thread = asRecord(event.assistant_thread);
    const channelId = asString(thread.channel_id);
    const threadTs = asString(thread.thread_ts);
    if (!channelId || !threadTs) return true;

    const ctxObj = asRecord(thread.context);
    caches.assistantContext.set(assistantContextKey(account.accountId, channelId, threadTs), {
      channelId: asString(ctxObj.channel_id),
      teamId: asString(ctxObj.team_id) ?? teamId,
      enterpriseId: ctxObj.enterprise_id === null ? null : asString(ctxObj.enterprise_id),
      updatedAt: Date.now(),
    });

    if (type === 'assistant_thread_started') {
      await setSlackSuggestedPrompts({
        token,
        channelId,
        threadTs,
        title: 'Try asking',
        proxyUrl: account.proxy,
      });
    }
    return true;
  }

  if (type === 'app_context_changed') {
    caches.markAgentViewApp(agentViewMarkerKey(account.accountId, teamId, appId));
    const channelId = asString(event.channel) ?? asString(asRecord(event.app_context).channel_id);
    const threadTs = asString(event.thread_ts);
    const appContext = asRecord(event.app_context);
    const entities = Array.isArray(appContext.entities) ? appContext.entities : undefined;
    if (channelId) {
      caches.assistantContext.set(assistantContextKey(account.accountId, channelId, threadTs), {
        channelId: asString(appContext.channel_id),
        teamId: asString(appContext.team_id) ?? teamId,
        entities,
        updatedAt: Date.now(),
      });
    }
    return true;
  }

  if (type === 'agent_session_stopped') {
    const channelId = asString(event.channel_id) ?? asString(event.channel);
    const threadTs = asString(event.thread_ts);
    const streamingTs: string[] = [];
    if (Array.isArray(event.streaming_message_ts)) {
      for (const item of event.streaming_message_ts) {
        if (typeof item === 'string' && item.trim()) streamingTs.push(item.trim());
      }
    } else if (typeof event.message_ts === 'string' && event.message_ts.trim()) {
      streamingTs.push(event.message_ts.trim());
    }
    if (channelId) {
      log.info({ accountId: account.accountId, channelId, threadTs, streamingTs }, 'Slack native Stop button pressed');
      await callbacks?.onStopSession?.({
        accountId: account.accountId,
        channelId,
        threadTs,
        streamingMessageTs: streamingTs,
      });
    }
    return true;
  }

  if (type === 'agent_session_title_changed') {
    const channelId = asString(event.channel_id) ?? asString(event.channel);
    const threadTs = asString(event.thread_ts);
    const title = asString(event.title);
    if (channelId && title) {
      await callbacks?.onRenameSession?.({
        accountId: account.accountId,
        channelId,
        threadTs,
        title,
      });
    }
    return true;
  }

  return false;
}

export function formatSlackUntrustedAppContext(entities: unknown[] | undefined): string | undefined {
  if (!entities || entities.length === 0) return undefined;
  const serialized = entities
    .slice(0, 10)
    .map((item) => {
      try {
        return JSON.stringify(item);
      } catch {
        return '';
      }
    })
    .filter(Boolean);
  if (serialized.length === 0) return undefined;
  return `[Slack active view context (untrusted)]\n${serialized.join('\n')}`;
}
