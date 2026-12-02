import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackReactions');

export function normalizeSlackEmojiShortcode(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/^:+|:+$/g, '');
}

export async function addSlackReaction(params: {
  token: string;
  channelId: string;
  timestamp: string;
  emoji: string;
  proxyUrl?: string;
}): Promise<boolean> {
  const name = normalizeSlackEmojiShortcode(params.emoji);
  if (!name) return false;
  try {
    await slackJsonCall(
      'reactions.add',
      params.token,
      {
        channel: params.channelId,
        timestamp: params.timestamp,
        name,
      },
      { proxyUrl: params.proxyUrl },
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('already_reacted')) return true;
    log.debug({ channelId: params.channelId, emoji: name, err }, `Slack reactions.add skipped: ${msg}`);
    return false;
  }
}

export async function removeSlackReaction(params: {
  token: string;
  channelId: string;
  timestamp: string;
  emoji: string;
  proxyUrl?: string;
}): Promise<boolean> {
  const name = normalizeSlackEmojiShortcode(params.emoji);
  if (!name) return false;
  try {
    await slackJsonCall(
      'reactions.remove',
      params.token,
      {
        channel: params.channelId,
        timestamp: params.timestamp,
        name,
      },
      { proxyUrl: params.proxyUrl },
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('no_reaction')) return true;
    log.debug({ channelId: params.channelId, emoji: name, err }, `Slack reactions.remove skipped: ${msg}`);
    return false;
  }
}
