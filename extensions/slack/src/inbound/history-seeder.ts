import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  scopeCacheKey,
  type SlackChannelMeta,
  type SlackRuntimeCaches,
  type SlackThreadStarter,
  type SlackUserProfile,
} from '../state/caches.js';
import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackHistorySeeder');

const USER_MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/g;
const MAX_MENTION_LOOKUPS_PER_MESSAGE = 20;
const MENTION_LOOKUP_CONCURRENCY = 4;
const CACHE_TTL_MS = 15 * 60_000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Extract readable text from a Slack message including pasted `table` blocks rendered as TSV.
 */
export function extractSlackMessageTextWithTables(message: Record<string, unknown>): string {
  const parts: string[] = [];
  const rawText = asString(message.text);
  if (rawText) parts.push(rawText);

  const blocks = Array.isArray(message.blocks) ? message.blocks : [];
  for (const rawBlock of blocks) {
    const block = asRecord(rawBlock);
    if (block.type === 'table' && Array.isArray(block.rows)) {
      const tsv = renderSlackTableBlockAsTsv(block.rows);
      if (tsv) parts.push(tsv);
    }
  }

  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  for (const rawAtt of attachments) {
    const att = asRecord(rawAtt);
    const attBlocks = Array.isArray(att.blocks) ? att.blocks : [];
    for (const rawBlock of attBlocks) {
      const block = asRecord(rawBlock);
      if (block.type === 'table' && Array.isArray(block.rows)) {
        const tsv = renderSlackTableBlockAsTsv(block.rows);
        if (tsv) parts.push(tsv);
      }
    }
  }

  return parts.join('\n').trim();
}

function extractRichTextCell(cell: unknown): string {
  const rec = asRecord(cell);
  if (typeof rec.text === 'string') return rec.text;
  if (Array.isArray(rec.elements)) {
    return rec.elements
      .map((el) => {
        const item = asRecord(el);
        if (item.type === 'date' && typeof item.timestamp === 'number') {
          return asString(item.fallback) ?? new Date(item.timestamp * 1000).toISOString();
        }
        if (item.type === 'user' && typeof item.user_id === 'string') {
          return `<@${item.user_id}>`;
        }
        if (typeof item.text === 'string') return item.text;
        if (Array.isArray(item.elements)) return extractRichTextCell(item);
        return '';
      })
      .join('');
  }
  return '';
}

export function renderSlackTableBlockAsTsv(rows: unknown[]): string {
  const lines: string[] = [];
  for (const rawRow of rows) {
    if (!Array.isArray(rawRow)) continue;
    const cells = rawRow.map((cell) =>
      extractRichTextCell(cell)
        .replace(/\t/g, ' ')
        .replace(/\r?\n/g, ' ')
        .trim(),
    );
    if (cells.some((c) => c.length > 0)) {
      lines.push(cells.join('\t'));
    }
  }
  return lines.join('\n');
}

export async function resolveSlackUserProfile(params: {
  token: string;
  userId: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches: SlackRuntimeCaches;
}): Promise<SlackUserProfile | undefined> {
  const key = scopeCacheKey(params.accountId, params.teamId, params.userId);
  const cached = params.caches.users.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }
  try {
    const res = await slackJsonCall('users.info', params.token, { user: params.userId }, { proxyUrl: params.proxyUrl });
    const u = asRecord(res.user);
    const p = asRecord(u.profile);
    const profile: SlackUserProfile = {
      id: params.userId,
      name: asString(u.name),
      displayName: asString(p.display_name_normalized) ?? asString(p.display_name),
      realName: asString(p.real_name_normalized) ?? asString(p.real_name) ?? asString(u.real_name),
      title: asString(p.title),
      tz: asString(u.tz),
      isBot: u.is_bot === true,
      fetchedAt: Date.now(),
    };
    params.caches.users.set(key, profile);
    return profile;
  } catch (err) {
    log.debug({ userId: params.userId, err }, 'Slack users.info lookup failed (continuing without profile)');
    return undefined;
  }
}

export function formatSlackProfileDisplayName(profile: SlackUserProfile | undefined): string | undefined {
  if (!profile) return undefined;
  return profile.displayName || profile.realName || profile.name;
}

/**
 * Resolve `<@U...>` mentions in text into `<@U...> (DisplayName)` with bounded concurrency and caching.
 */
export async function hydrateSlackMentions(params: {
  text: string;
  token: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches: SlackRuntimeCaches;
}): Promise<{ text: string; profiles: Record<string, SlackUserProfile> }> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const match of params.text.matchAll(USER_MENTION_RE)) {
    const id = match[1]?.toUpperCase();
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  const toLookup = uniqueIds.slice(0, MAX_MENTION_LOOKUPS_PER_MESSAGE);
  const profiles: Record<string, SlackUserProfile> = {};

  for (let i = 0; i < toLookup.length; i += MENTION_LOOKUP_CONCURRENCY) {
    const batch = toLookup.slice(i, i + MENTION_LOOKUP_CONCURRENCY);
    const results = await Promise.all(
      batch.map((userId) =>
        resolveSlackUserProfile({
          token: params.token,
          userId,
          accountId: params.accountId,
          teamId: params.teamId,
          proxyUrl: params.proxyUrl,
          caches: params.caches,
        }),
      ),
    );
    results.forEach((profile, idx) => {
      const uid = batch[idx]!;
      if (profile) profiles[uid] = profile;
    });
  }

  const hydrated = params.text.replace(USER_MENTION_RE, (full, rawId: string) => {
    const uid = rawId.toUpperCase();
    const label = formatSlackProfileDisplayName(profiles[uid]);
    return label ? `<@${uid}> (${label})` : full;
  });

  return { text: hydrated, profiles };
}

export async function resolveSlackChannelMeta(params: {
  token: string;
  channelId: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches: SlackRuntimeCaches;
}): Promise<SlackChannelMeta | undefined> {
  const key = scopeCacheKey(params.accountId, params.teamId, params.channelId);
  const cached = params.caches.channels.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }
  try {
    const res = await slackJsonCall(
      'conversations.info',
      params.token,
      { channel: params.channelId },
      { proxyUrl: params.proxyUrl },
    );
    const ch = asRecord(res.channel);
    let channelType: SlackChannelMeta['channelType'];
    if (ch.is_im === true) channelType = 'im';
    else if (ch.is_mpim === true) channelType = 'mpim';
    else if (ch.is_private === true || ch.is_group === true) channelType = 'group';
    else channelType = 'channel';

    const meta: SlackChannelMeta = {
      id: params.channelId,
      name: asString(ch.name),
      channelType,
      topic: asString(asRecord(ch.topic).value),
      purpose: asString(asRecord(ch.purpose).value),
      isPrivate: ch.is_private === true,
      fetchedAt: Date.now(),
    };
    params.caches.channels.set(key, meta);
    return meta;
  } catch (err) {
    log.debug({ channelId: params.channelId, err }, 'Slack conversations.info lookup failed');
    return undefined;
  }
}

export async function resolveSlackThreadStarter(params: {
  token: string;
  channelId: string;
  threadTs: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches: SlackRuntimeCaches;
}): Promise<SlackThreadStarter | null> {
  const key = scopeCacheKey(params.accountId, params.teamId, `${params.channelId}:${params.threadTs}`);
  const cached = params.caches.threadStarters.get(key);
  if (cached) return cached;

  try {
    const res = await slackJsonCall(
      'conversations.replies',
      params.token,
      {
        channel: params.channelId,
        ts: params.threadTs,
        limit: 1,
        inclusive: true,
      },
      { proxyUrl: params.proxyUrl },
    );
    const messages = Array.isArray(res.messages) ? res.messages : [];
    const root = asRecord(messages[0]);
    if (!asString(root.ts)) return null;
    const starter: SlackThreadStarter = {
      ts: asString(root.ts)!,
      user: asString(root.user),
      botId: asString(root.bot_id),
      text: extractSlackMessageTextWithTables(root),
      files: Array.isArray(root.files) ? (root.files as Array<Record<string, unknown>>) : undefined,
      fetchedAt: Date.now(),
    };
    params.caches.threadStarters.set(key, starter);
    return starter;
  } catch (err) {
    log.debug({ channelId: params.channelId, threadTs: params.threadTs, err }, 'Slack thread starter fetch failed');
    return null;
  }
}

export function invalidateSlackThreadStarter(params: {
  accountId: string;
  teamId?: string;
  channelId: string;
  threadTs: string;
  caches: SlackRuntimeCaches;
}): void {
  const key = scopeCacheKey(params.accountId, params.teamId, `${params.channelId}:${params.threadTs}`);
  params.caches.threadStarters.delete(key);
}

/**
 * Fetch bounded recent thread or channel messages to seed conversation context on
 * first engagement (or after restart). Never throws — returns undefined on error.
 */
export async function fetchSlackContextHistory(params: {
  token: string;
  channelId: string;
  threadTs?: string;
  currentTs: string;
  excludeTs?: ReadonlySet<string>;
  limit: number;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  caches: SlackRuntimeCaches;
}): Promise<string | undefined> {
  if (params.limit <= 0) return undefined;
  const boundedLimit = Math.min(200, Math.max(1, params.limit));

  try {
    let rawMessages: Array<Record<string, unknown>> = [];
    if (params.threadTs) {
      // Slack returns thread replies oldest-first; cap at 3 pages to avoid runaway reads.
      let cursor: string | undefined;
      for (let page = 0; page < 3; page += 1) {
        const res = await slackJsonCall(
          'conversations.replies',
          params.token,
          {
            channel: params.channelId,
            ts: params.threadTs,
            limit: Math.min(100, boundedLimit + 5),
            ...(cursor ? { cursor } : {}),
          },
          { proxyUrl: params.proxyUrl },
        );
        const batch = Array.isArray(res.messages) ? (res.messages as Array<Record<string, unknown>>) : [];
        rawMessages.push(...batch);
        cursor = asString(asRecord(res.response_metadata).next_cursor);
        if (!cursor) break;
      }
      rawMessages = rawMessages.slice(-(boundedLimit + 5));
    } else {
      const res = await slackJsonCall(
        'conversations.history',
        params.token,
        {
          channel: params.channelId,
          latest: params.currentTs,
          inclusive: false,
          limit: boundedLimit,
        },
        { proxyUrl: params.proxyUrl },
      );
      const batch = Array.isArray(res.messages) ? (res.messages as Array<Record<string, unknown>>) : [];
      rawMessages = batch.reverse(); // chronological order
    }

    const filtered = rawMessages.filter((m) => {
      const ts = asString(m.ts);
      if (!ts || ts === params.currentTs || params.excludeTs?.has(ts)) return false;
      return Boolean(extractSlackMessageTextWithTables(m) || (Array.isArray(m.files) && m.files.length > 0));
    });
    const recent = filtered.slice(-boundedLimit);
    if (recent.length === 0) return undefined;

    // Resolve unique authors with cache
    const authorIds = [...new Set(recent.map((m) => asString(m.user)).filter((id): id is string => Boolean(id)))];
    const authorNames = new Map<string, string>();
    for (let i = 0; i < authorIds.length; i += MENTION_LOOKUP_CONCURRENCY) {
      const batch = authorIds.slice(i, i + MENTION_LOOKUP_CONCURRENCY);
      const profiles = await Promise.all(
        batch.map((userId) =>
          resolveSlackUserProfile({
            token: params.token,
            userId,
            accountId: params.accountId,
            teamId: params.teamId,
            proxyUrl: params.proxyUrl,
            caches: params.caches,
          }),
        ),
      );
      profiles.forEach((p, idx) => {
        const name = formatSlackProfileDisplayName(p);
        if (name) authorNames.set(batch[idx]!, name);
      });
    }

    const lines = recent.map((m) => {
      const userId = asString(m.user);
      const author = userId ? (authorNames.get(userId) ? `${authorNames.get(userId)} (${userId})` : userId) : 'bot';
      const body = extractSlackMessageTextWithTables(m);
      const fileCount = Array.isArray(m.files) ? m.files.length : 0;
      const suffix = fileCount > 0 ? ` [${fileCount} file(s)]` : '';
      return `- ${author}: ${body}${suffix}`;
    });

    const header = params.threadTs ? '[Recent Slack thread context]' : '[Recent Slack channel context]';
    return `${header}\n${lines.join('\n')}`;
  } catch (err) {
    log.debug({ channelId: params.channelId, threadTs: params.threadTs, err }, 'Slack history context fetch skipped');
    return undefined;
  }
}
