import type { AnyChunk } from '@slack/types';
import type { WebClient } from '@slack/web-api';
import type { ChatStreamer } from '@slack/web-api/dist/chat-stream.js';

import { createLogger } from '@xopcai/xopc/utils/logger.js';

const log = createLogger('SlackNativeStream');

/** Rotate native streams after 8 minutes because Slack forcibly closes streams around ~10 minutes. */
const STREAM_ROTATION_AGE_MS = 8 * 60_000;
const MAX_TASK_ROWS_PER_MESSAGE = 50;

export interface SlackNativeStreamSession {
  streamer: ChatStreamer;
  channelId: string;
  threadTs: string;
  startedAt: number;
  stopped: boolean;
  stoppedBySlack: boolean;
  delivered: boolean;
  pendingText: string;
  emittedLength: number;
  taskRowCount: number;
}

const activeSessions = new Set<SlackNativeStreamSession>();
const stoppedMessageKeys = new Set<string>();

export function markSlackNativeStreamsStopped(channelId: string, streamingMessageTs: readonly string[]): void {
  for (const ts of streamingMessageTs) {
    stoppedMessageKeys.add(`${channelId}:${ts}`);
  }
  for (const session of activeSessions) {
    if (session.channelId !== channelId) continue;
    const ts = session.streamer.ts;
    if (!ts || streamingMessageTs.length === 0 || streamingMessageTs.includes(ts)) {
      session.stopped = true;
      session.stoppedBySlack = true;
      activeSessions.delete(session);
    }
  }
  if (stoppedMessageKeys.size > 1024) {
    const first = stoppedMessageKeys.values().next().value;
    if (first) stoppedMessageKeys.delete(first);
  }
}

export function stopAllSlackNativeStreamsForThread(channelId: string, threadTs?: string): void {
  for (const session of activeSessions) {
    if (session.channelId === channelId && (!threadTs || session.threadTs === threadTs)) {
      session.stopped = true;
      session.stoppedBySlack = true;
      activeSessions.delete(session);
    }
  }
}

export function createSlackNativeStreamSession(params: {
  client: WebClient;
  channelId: string;
  threadTs: string;
  teamId?: string;
  recipientUserId?: string;
  taskDisplayMode?: 'plan' | 'timeline';
  identity?: { username?: string; iconEmoji?: string; iconUrl?: string };
}): SlackNativeStreamSession {
  const streamer = params.client.chatStream({
    channel: params.channelId,
    thread_ts: params.threadTs,
    ...(params.taskDisplayMode ? { task_display_mode: params.taskDisplayMode } : {}),
    ...(params.teamId ? { recipient_team_id: params.teamId } : {}),
    ...(params.recipientUserId ? { recipient_user_id: params.recipientUserId } : {}),
    ...(params.identity?.username ? { username: params.identity.username } : {}),
    ...(params.identity?.iconEmoji ? { icon_emoji: params.identity.iconEmoji } : {}),
    ...(params.identity?.iconUrl ? { icon_url: params.identity.iconUrl } : {}),
  } as Parameters<WebClient['chatStream']>[0]);

  const session: SlackNativeStreamSession = {
    streamer,
    channelId: params.channelId,
    threadTs: params.threadTs,
    startedAt: Date.now(),
    stopped: false,
    stoppedBySlack: false,
    delivered: false,
    pendingText: '',
    emittedLength: 0,
    taskRowCount: 0,
  };
  activeSessions.add(session);
  return session;
}

export function shouldRotateNativeStream(session: SlackNativeStreamSession, maxLines: number): boolean {
  if (Date.now() - session.startedAt >= STREAM_ROTATION_AGE_MS) return true;
  if (session.taskRowCount >= Math.min(MAX_TASK_ROWS_PER_MESSAGE, maxLines)) return true;
  return false;
}

export async function appendSlackNativeStream(params: {
  session: SlackNativeStreamSession;
  markdownDelta?: string;
  chunks?: AnyChunk[];
}): Promise<boolean> {
  const { session, markdownDelta, chunks } = params;
  if (session.stopped || session.stoppedBySlack) return false;
  if (session.streamer.ts && stoppedMessageKeys.has(`${session.channelId}:${session.streamer.ts}`)) {
    session.stopped = true;
    session.stoppedBySlack = true;
    activeSessions.delete(session);
    return false;
  }
  if (!markdownDelta && (!chunks || chunks.length === 0)) return true;

  if (markdownDelta) session.pendingText += markdownDelta;
  try {
    const res = await session.streamer.append({
      ...(markdownDelta ? { markdown_text: markdownDelta } : {}),
      ...(chunks?.length ? { chunks } : {}),
    });
    if (res) {
      session.delivered = true;
      session.pendingText = '';
    }
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.debug({ channelId: session.channelId, threadTs: session.threadTs, errorMessage: msg }, `Slack native stream append failed: ${msg}`);
    session.stopped = true;
    activeSessions.delete(session);
    throw err;
  }
}

export async function stopSlackNativeStream(params: {
  session: SlackNativeStreamSession;
  chunks?: AnyChunk[];
}): Promise<boolean> {
  const { session, chunks } = params;
  if (session.stopped || session.stoppedBySlack) return session.delivered;
  session.stopped = true;
  activeSessions.delete(session);
  try {
    await session.streamer.stop(chunks?.length ? { chunks } : undefined);
    session.delivered = true;
    session.pendingText = '';
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.debug({ channelId: session.channelId, threadTs: session.threadTs, errorMessage: msg }, `Slack native stream stop failed: ${msg}`);
    return false;
  }
}
