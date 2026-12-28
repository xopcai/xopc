import { publishChannelRealtimeEvent } from '@xopcai/xopc/channels/channel-event-bridge.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import type { ResolvedSlackAccount } from '../state/accounts.js';
import { scopeCacheKey, type SlackRuntimeCaches } from '../state/caches.js';
import { slackJsonCall } from '../transport/client.js';
import { invalidateSlackThreadStarter, resolveSlackChannelMeta } from './history-seeder.js';

const log = createLogger('SlackSystemEvents');

export interface SlackObservedEvent {
  type:
    | 'message_changed'
    | 'message_deleted'
    | 'reaction_added'
    | 'reaction_removed'
    | 'pin_added'
    | 'pin_removed'
    | 'member_joined_channel'
    | 'member_left_channel'
    | 'channel_created'
    | 'channel_rename'
    | 'channel_id_changed'
    | 'ambient_message'
    | 'presence_active';
  accountId: string;
  teamId?: string;
  channelId?: string;
  threadTs?: string;
  userId?: string;
  summary: string;
  timestampMs: number;
  raw?: Record<string, unknown>;
}

export type SlackObservedEventListener = (event: SlackObservedEvent) => void;

const observedListeners = new Set<SlackObservedEventListener>();

/**
 * Subscribe to normalized Slack system & ambient events (e.g. from Gateway Realtime or tests).
 */
export function subscribeSlackObservedEvents(listener: SlackObservedEventListener): () => void {
  observedListeners.add(listener);
  return () => observedListeners.delete(listener);
}

export function emitSlackObservedEvent(event: SlackObservedEvent): void {
  publishChannelRealtimeEvent('slack.event', event as unknown as Record<string, unknown>);
  for (const listener of observedListeners) {
    try {
      listener(event);
    } catch (err) {
      log.warn({ eventType: event.type, err }, 'Slack observed event listener threw');
    }
  }
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * Process non-conversational Slack system events (edits, deletes, reactions, pins, membership,
 * channel renames) and emit structured events to observers + optional bot join intro.
 */
export async function handleSlackSystemEvent(params: {
  event: Record<string, unknown>;
  account: ResolvedSlackAccount;
  token: string;
  botUserId: string;
  teamId?: string;
  caches: SlackRuntimeCaches;
  onJoinIntro?: (channelId: string, introText: string) => Promise<void>;
}): Promise<boolean> {
  const { event, account, token, botUserId, teamId, caches } = params;
  const type = asString(event.type);
  const subtype = asString(event.subtype);

  if (type === 'message' && subtype === 'message_changed') {
    const channelId = asString(event.channel);
    const editedMsg = asRecord(event.message);
    const prevMsg = asRecord(event.previous_message);
    const editedTs = asString(editedMsg.ts) ?? asString(prevMsg.ts);
    if (channelId && editedTs) {
      invalidateSlackThreadStarter({ accountId: account.accountId, teamId, channelId, threadTs: editedTs, caches });
    }
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type: 'message_changed',
        accountId: account.accountId,
        teamId,
        channelId,
        threadTs: asString(editedMsg.thread_ts),
        userId: asString(editedMsg.user),
        summary: `Slack message edited in ${channelId ?? 'unknown'}`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    return true;
  }

  if (type === 'message' && subtype === 'message_deleted') {
    const channelId = asString(event.channel);
    const deletedTs = asString(event.deleted_ts);
    if (channelId && deletedTs) {
      invalidateSlackThreadStarter({ accountId: account.accountId, teamId, channelId, threadTs: deletedTs, caches });
    }
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type: 'message_deleted',
        accountId: account.accountId,
        teamId,
        channelId,
        userId: asString(asRecord(event.previous_message).user),
        summary: `Slack message deleted in ${channelId ?? 'unknown'}`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    return true;
  }

  if (type === 'reaction_added' || type === 'reaction_removed') {
    const item = asRecord(event.item);
    const channelId = asString(item.channel);
    const reaction = asString(event.reaction) ?? '';
    const userId = asString(event.user);
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type,
        accountId: account.accountId,
        teamId,
        channelId,
        userId,
        summary: `Slack ${type === 'reaction_added' ? 'added' : 'removed'} :${reaction}: by ${userId ?? 'unknown'} in ${channelId ?? 'unknown'}`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    return true;
  }

  if (type === 'pin_added' || type === 'pin_removed') {
    const channelId = asString(event.channel_id);
    const userId = asString(event.user);
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type,
        accountId: account.accountId,
        teamId,
        channelId,
        userId,
        summary: `Slack ${type} in ${channelId ?? 'unknown'} by ${userId ?? 'unknown'}`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    return true;
  }

  if (type === 'member_joined_channel' || type === 'member_left_channel') {
    const channelId = asString(event.channel);
    const userId = asString(event.user);
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type,
        accountId: account.accountId,
        teamId,
        channelId,
        userId,
        summary: `Slack user ${userId ?? 'unknown'} ${type === 'member_joined_channel' ? 'joined' : 'left'} ${channelId ?? 'unknown'}`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    // Optional grounded self-introduction when this bot is invited into a channel
    if (type === 'member_joined_channel' && userId === botUserId && channelId && account.events.joinIntro) {
      const meta = await resolveSlackChannelMeta({
        token,
        channelId,
        accountId: account.accountId,
        teamId,
        proxyUrl: account.proxy,
        caches,
      });
      const label = meta?.name ? `#${meta.name}` : 'this channel';
      const contextBit = meta?.topic || meta?.purpose;
      const intro = contextBit
        ? `Hi everyone! I'm connected to ${label} (${contextBit.slice(0, 120)}). Mention me anytime to start a thread.`
        : `Hi everyone! I'm connected to ${label}. Mention me anytime to start a thread.`;
      if (params.onJoinIntro) {
        await params.onJoinIntro(channelId, intro);
      } else {
        await slackJsonCall(
          'chat.postMessage',
          token,
          { channel: channelId, text: intro, unfurl_links: false, unfurl_media: false },
          { proxyUrl: account.proxy },
        ).catch((err) => log.debug({ channelId, err }, 'Slack join intro post failed'));
      }
    }
    return true;
  }

  if (type === 'channel_rename' || type === 'channel_created' || type === 'channel_id_changed') {
    const ch = asRecord(event.channel);
    const channelId = asString(ch.id) ?? asString(event.new_channel_id) ?? asString(event.old_channel_id);
    if (channelId) {
      caches.channels.delete(scopeCacheKey(account.accountId, teamId, channelId));
    }
    if (account.events.systemEvents) {
      emitSlackObservedEvent({
        type,
        accountId: account.accountId,
        teamId,
        channelId,
        summary: `Slack ${type} (${channelId ?? 'unknown'})`,
        timestampMs: Date.now(),
        raw: event,
      });
    }
    return true;
  }

  return false;
}
