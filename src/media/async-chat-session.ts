import type { SessionMetadata } from '../session/types.js';

/**
 * Channels without an always-on Gateway media worker or interactive chat delivery loop.
 * Independent CLI/TUI runs and internal automation/system sessions keep synchronous tools
 * (e.g. `image_generate`) instead of enqueuing async media jobs.
 */
const NON_ASYNC_MEDIA_CHANNELS = new Set([
  'cli',
  'tui',
  'system',
  'automation',
  'cron',
  'heartbeat',
]);

export function isAsyncMediaChatChannel(channel: string | undefined): boolean {
  const normalized = channel?.trim().toLowerCase();
  return Boolean(normalized && !NON_ASYNC_MEDIA_CHANNELS.has(normalized));
}

export function isAsyncMediaChatSession(
  session: Pick<SessionMetadata, 'sourceChannel' | 'sessionType' | 'customData'> | null | undefined,
): boolean {
  if (!session) return false;
  return session.sessionType === 'chat'
    && !session.customData?.automationSetup
    && !session.customData?.systemInternal
    && isAsyncMediaChatChannel(session.sourceChannel);
}
