import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { slackJsonCall } from '../transport/client.js';
import { truncateSlackText } from '../outbound/format.js';

const log = createLogger('SlackSessionStatus');

export type SlackAgentSessionStatus = 'processing' | 'active' | 'suspended';

export async function setSlackAgentSessionStatus(params: {
  token: string;
  channelId: string;
  threadTs?: string;
  status: SlackAgentSessionStatus;
  title?: string;
  proxyUrl?: string;
}): Promise<boolean> {
  if (!params.threadTs) return false;
  try {
    await slackJsonCall(
      'agents.sessions.setStatus',
      params.token,
      {
        channel_id: params.channelId,
        thread_ts: params.threadTs,
        status: params.status,
        ...(params.title !== undefined ? { title: truncateSlackText(params.title, 200) } : {}),
      },
      { proxyUrl: params.proxyUrl },
    );
    return true;
  } catch (err) {
    log.debug(
      { channelId: params.channelId, threadTs: params.threadTs, status: params.status, err },
      'Slack agents.sessions.setStatus skipped (non-fatal)',
    );
    return false;
  }
}

export async function renameSlackAgentSession(params: {
  token: string;
  channelId: string;
  threadTs: string;
  title: string;
  proxyUrl?: string;
}): Promise<boolean> {
  try {
    await slackJsonCall(
      'agents.sessions.rename',
      params.token,
      {
        channel_id: params.channelId,
        thread_ts: params.threadTs,
        title: truncateSlackText(params.title, 200),
      },
      { proxyUrl: params.proxyUrl },
    );
    return true;
  } catch (err) {
    log.debug({ channelId: params.channelId, threadTs: params.threadTs, err }, 'Slack agents.sessions.rename skipped');
    return false;
  }
}
