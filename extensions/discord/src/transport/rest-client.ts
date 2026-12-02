import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import { ChannelConnectionRejectedError, record, string } from '@xopcai/xopc/channels/enterprise/socket.js';
import type { EnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';
import { formatDiscordOutboundChunks } from '@xopcai/xopc/channels/enterprise/format.js';

export const DISCORD_API_BASE = 'https://discord.com/api/v10';
export const DISCORD_SNOWFLAKE_RE = /^\d{17,20}$/;

const MAX_RATE_LIMIT_RETRIES = 3;

export class DiscordKeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(task);
    const tail = run.finally(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    this.tails.set(key, tail);
    return run;
  }
}

export const discordSendQueue = new DiscordKeyedQueue();

export interface DiscordBotIdentity {
  botId: string;
  applicationId?: string;
  username?: string;
}

export async function discordRestCall<T = unknown>(params: {
  token: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<T> {
  const url = `${DISCORD_API_BASE}${params.path.startsWith('/') ? params.path : `/${params.path}`}`;
  const timeoutMs = params.timeoutMs ?? (params.formData ? 30_000 : 12_000);

  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout;
    const headers: Record<string, string> = {
      authorization: `Bot ${params.token}`,
      ...(!params.formData && params.body !== undefined ? { 'content-type': 'application/json' } : {}),
    };

    const response = await fetch(url, {
      method: params.method,
      headers,
      body: params.formData ?? (params.body !== undefined ? JSON.stringify(params.body) : undefined),
      redirect: 'error',
      signal,
    });

    if (response.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
      const retryHeader =
        response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset-after');
      const retrySec = retryHeader ? Number(retryHeader) : NaN;
      await response.body?.cancel().catch(() => undefined);
      const waitMs =
        Number.isFinite(retrySec) && retrySec > 0 ? Math.min(15_000, Math.ceil(retrySec * 1000)) : 1000;
      await delay(waitMs, undefined, { signal: params.signal });
      continue;
    }

    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      throw new ChannelConnectionRejectedError('credentials_rejected', 'Discord rejected the bot token (401)');
    }
    if (response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      throw new ChannelConnectionRejectedError('connection_rejected', `Discord forbidden (403) on ${params.path}`);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Discord ${params.method} ${params.path} failed (${response.status})`);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  throw new Error(`Discord ${params.method} ${params.path} exhausted rate-limit retries`);
}

export async function verifyDiscordBot(
  token: string,
  expectedIdentity?: string,
  signal?: AbortSignal,
): Promise<DiscordBotIdentity> {
  const user = record(await discordRestCall({ token, method: 'GET', path: '/users/@me', signal }));
  const botId = string(user.id);
  if (
    user.bot !== true ||
    !DISCORD_SNOWFLAKE_RE.test(botId) ||
    (expectedIdentity && expectedIdentity.split(':')[0] !== botId)
  ) {
    throw new ChannelConnectionRejectedError('connection_rejected', 'Discord did not confirm the configured bot identity');
  }
  return { botId, username: string(user.username) || undefined };
}

export async function verifyDiscordSetup(token: string, signal?: AbortSignal): Promise<DiscordBotIdentity> {
  const [bot, application] = await Promise.all([
    verifyDiscordBot(token, undefined, signal),
    discordRestCall<Record<string, unknown>>({ token, method: 'GET', path: '/applications/@me', signal }),
  ]);
  const applicationId = string(record(application).id);
  if (!DISCORD_SNOWFLAKE_RE.test(applicationId)) {
    throw new Error('Discord did not confirm the bot application');
  }
  return { ...bot, applicationId };
}

export async function openDiscordDmChannel(token: string, userId: string): Promise<string> {
  if (!DISCORD_SNOWFLAKE_RE.test(userId)) throw new Error(`Invalid Discord user ID: ${userId}`);
  const res = record(
    await discordRestCall({
      token,
      method: 'POST',
      path: '/users/@me/channels',
      body: { recipient_id: userId },
    }),
  );
  const channelId = string(res.id);
  if (!DISCORD_SNOWFLAKE_RE.test(channelId)) {
    throw new Error('Discord did not return a DM channel ID');
  }
  return channelId;
}

export async function sendDiscordTextMessage(params: {
  token: string;
  channelId: string;
  text: string;
  replyToId?: string;
  textChunkLimit?: number;
  embeds?: Array<Record<string, unknown>>;
  components?: Array<Record<string, unknown>>;
  poll?: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<string> {
  if (!DISCORD_SNOWFLAKE_RE.test(params.channelId)) {
    throw new Error(`Invalid Discord channel target: ${params.channelId}`);
  }
  if (params.replyToId && !DISCORD_SNOWFLAKE_RE.test(params.replyToId)) {
    throw new Error(`Invalid Discord reply message ID: ${params.replyToId}`);
  }

  const chunks = params.text.trim()
    ? formatDiscordOutboundChunks(params.text, params.textChunkLimit ?? 1900)
    : [];
  if (chunks.length === 0 && !params.embeds?.length && !params.components?.length && !params.poll) {
    throw new Error('Discord message is empty');
  }
  const list = chunks.length > 0 ? chunks : [''];

  return discordSendQueue.enqueue(params.channelId, async () => {
    let lastId = '';
    for (const [index, content] of list.entries()) {
      const isFirst = index === 0;
      const isLast = index === list.length - 1;
      const nonce = params.replyToId
        ? createHash('sha256')
            .update(JSON.stringify([params.channelId, params.replyToId, index, content]))
            .digest('hex')
            .slice(0, 24)
        : undefined;

      const body: Record<string, unknown> = {
        ...(content ? { content } : {}),
        allowed_mentions: { parse: [], replied_user: false },
        ...(params.replyToId && isFirst
          ? { message_reference: { message_id: params.replyToId, fail_if_not_exists: false } }
          : {}),
        ...(nonce ? { nonce, enforce_nonce: true } : {}),
        ...(isLast && params.embeds?.length ? { embeds: params.embeds } : {}),
        ...(isLast && params.components?.length ? { components: params.components } : {}),
        ...(isLast && params.poll ? { poll: params.poll } : {}),
      };

      const res = record(
        await discordRestCall({
          token: params.token,
          method: 'POST',
          path: `/channels/${params.channelId}/messages`,
          body,
          signal: params.signal,
        }),
      );
      const id = string(res.id);
      if (!DISCORD_SNOWFLAKE_RE.test(id)) {
        throw new Error('Discord did not confirm message delivery');
      }
      lastId = id;
    }
    return lastId;
  });
}

export async function sendDiscordMediaMessage(params: {
  token: string;
  channelId: string;
  media: EnterpriseMedia;
  caption?: string;
  replyToId?: string;
  textChunkLimit?: number;
  signal?: AbortSignal;
}): Promise<string> {
  if (!DISCORD_SNOWFLAKE_RE.test(params.channelId)) {
    throw new Error(`Invalid Discord channel target: ${params.channelId}`);
  }
  if (params.replyToId && !DISCORD_SNOWFLAKE_RE.test(params.replyToId)) {
    throw new Error(`Invalid Discord reply message ID: ${params.replyToId}`);
  }

  const captionChunks = params.caption?.trim()
    ? formatDiscordOutboundChunks(params.caption, params.textChunkLimit ?? 1900)
    : [];
  const firstCaption = captionChunks[0];
  const restCaptions = captionChunks.slice(1);

  return discordSendQueue.enqueue(params.channelId, async () => {
    const form = new FormData();
    form.append(
      'payload_json',
      JSON.stringify({
        ...(firstCaption ? { content: firstCaption } : {}),
        allowed_mentions: { parse: [], replied_user: false },
        ...(params.replyToId
          ? { message_reference: { message_id: params.replyToId, fail_if_not_exists: false } }
          : {}),
        attachments: [{ id: 0, filename: params.media.filename }],
      }),
    );
    form.append(
      'files[0]',
      new Blob([new Uint8Array(params.media.buffer)], { type: params.media.mimeType }),
      params.media.filename,
    );

    const res = record(
      await discordRestCall({
        token: params.token,
        method: 'POST',
        path: `/channels/${params.channelId}/messages`,
        formData: form,
        signal: params.signal,
        timeoutMs: 30_000,
      }),
    );
    const id = string(res.id);
    if (!DISCORD_SNOWFLAKE_RE.test(id)) {
      throw new Error('Discord did not confirm media delivery');
    }

    for (const extra of restCaptions) {
      await discordRestCall({
        token: params.token,
        method: 'POST',
        path: `/channels/${params.channelId}/messages`,
        body: { content: extra, allowed_mentions: { parse: [], replied_user: false } },
        signal: params.signal,
      });
    }
    return id;
  });
}

export async function addDiscordReaction(token: string, channelId: string, messageId: string, emoji: string): Promise<boolean> {
  try {
    await discordRestCall({
      token,
      method: 'PUT',
      path: `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`,
    });
    return true;
  } catch {
    return false;
  }
}

export async function removeDiscordReaction(token: string, channelId: string, messageId: string, emoji: string): Promise<boolean> {
  try {
    await discordRestCall({
      token,
      method: 'DELETE',
      path: `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`,
    });
    return true;
  } catch {
    return false;
  }
}

export async function sendDiscordTyping(token: string, channelId: string): Promise<void> {
  await discordRestCall({
    token,
    method: 'POST',
    path: `/channels/${channelId}/typing`,
  }).catch(() => undefined);
}
