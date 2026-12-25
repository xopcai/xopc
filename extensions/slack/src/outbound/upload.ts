import type { Config } from '@xopcai/xopc/config/schema.js';
import { loadEnterpriseMedia, type EnterpriseMedia } from '@xopcai/xopc/channels/enterprise/media.js';

import type { SlackRuntimeCaches } from '../state/caches.js';
import { isValidSlackId, isValidSlackTs } from '../state/targets.js';
import {
  resolveSlackDmChannelId,
  slackFormCall,
  slackJsonCall,
} from '../transport/client.js';
import {
  renderSlackMrkdwnChunks,
  SLACK_INITIAL_COMMENT_LIMIT,
} from './format.js';
import { buildSlackSendQueueKey, slackSendQueue } from './send-queue.js';

export interface UploadSlackMediaParams {
  cfg: Config;
  token: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  targetChannelOrUserId: string;
  mediaUrl: string;
  mediaType?: string;
  filenameHint?: string;
  localRoots?: readonly string[];
  maxBytes?: number;
  caption?: string;
  threadTs?: string;
  caches?: SlackRuntimeCaches;
}

export async function uploadSlackMediaBuffer(params: {
  token: string;
  accountId: string;
  teamId?: string;
  proxyUrl?: string;
  targetChannelOrUserId: string;
  media: EnterpriseMedia;
  caption?: string;
  threadTs?: string;
  caches?: SlackRuntimeCaches;
}): Promise<{ fileId: string; channelId: string; followUpTs?: string }> {
  const { token, accountId, teamId, proxyUrl, media, threadTs, caches } = params;
  if (!isValidSlackId(params.targetChannelOrUserId)) {
    throw new Error(`Invalid Slack upload target: ${params.targetChannelOrUserId}`);
  }
  if (threadTs && !isValidSlackTs(threadTs)) {
    throw new Error(`Invalid Slack thread_ts: ${threadTs}`);
  }

  // Slack files.completeUploadExternal requires a channel ID (`C...`/`G...`/`D...`), not a user ID (`U...`/`W...`).
  const channelId =
    params.targetChannelOrUserId.startsWith('U') || params.targetChannelOrUserId.startsWith('W')
      ? await resolveSlackDmChannelId({
          token,
          userId: params.targetChannelOrUserId,
          accountId,
          teamId,
          proxyUrl,
          caches,
        })
      : params.targetChannelOrUserId;

  return slackSendQueue.enqueue(buildSlackSendQueueKey(accountId, teamId, channelId), async () => {
    const upload = await slackFormCall(
      'files.getUploadURLExternal',
      token,
      {
        filename: media.filename,
        length: String(media.buffer.length),
      },
      { proxyUrl },
    );

    const rawUploadUrl = typeof upload.upload_url === 'string' ? upload.upload_url.trim() : '';
    const fileId = typeof upload.file_id === 'string' ? upload.file_id.trim() : '';
    let uploadUrl: URL;
    try {
      uploadUrl = new URL(rawUploadUrl);
    } catch {
      throw new Error('Slack returned an invalid file upload URL');
    }
    if (
      uploadUrl.protocol !== 'https:' ||
      !uploadUrl.hostname.endsWith('.slack.com') ||
      uploadUrl.username ||
      uploadUrl.password ||
      !fileId
    ) {
      throw new Error('Slack returned an invalid file upload URL');
    }

    const uploadResponse = await fetch(uploadUrl.href, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new Uint8Array(media.buffer),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!uploadResponse.ok) {
      await uploadResponse.body?.cancel().catch(() => undefined);
      throw new Error(`Slack file upload failed (${uploadResponse.status})`);
    }
    await uploadResponse.body?.cancel().catch(() => undefined);

    // Split long captions: first safe chunk goes into initial_comment; remaining chunks follow as normal replies.
    const captionChunks = params.caption?.trim()
      ? renderSlackMrkdwnChunks(params.caption, { limit: SLACK_INITIAL_COMMENT_LIMIT, chunkMode: 'newline' })
      : [];
    const initialComment = captionChunks[0];
    const remainingChunks = captionChunks.slice(1);

    await slackJsonCall(
      'files.completeUploadExternal',
      token,
      {
        files: [{ id: fileId, title: media.filename }],
        channel_id: channelId,
        ...(threadTs ? { thread_ts: threadTs } : {}),
        ...(initialComment ? { initial_comment: initialComment } : {}),
      },
      { proxyUrl },
    );

    let followUpTs: string | undefined;
    for (const extra of remainingChunks) {
      const res = await slackJsonCall(
        'chat.postMessage',
        token,
        {
          channel: channelId,
          text: extra,
          mrkdwn: true,
          unfurl_links: false,
          unfurl_media: false,
          ...(threadTs ? { thread_ts: threadTs } : {}),
        },
        { proxyUrl },
      );
      if (typeof res.ts === 'string') followUpTs = res.ts;
    }

    return { fileId, channelId, followUpTs };
  });
}

export async function uploadSlackMediaFromUrl(params: UploadSlackMediaParams): Promise<{
  fileId: string;
  channelId: string;
  followUpTs?: string;
}> {
  const media = await loadEnterpriseMedia(params.cfg, params.mediaUrl, {
    mediaType: params.mediaType,
    filenameHint: params.filenameHint,
    maxBytes: params.maxBytes,
    localRoots: params.localRoots,
  });
  return uploadSlackMediaBuffer({
    token: params.token,
    accountId: params.accountId,
    teamId: params.teamId,
    proxyUrl: params.proxyUrl,
    targetChannelOrUserId: params.targetChannelOrUserId,
    media,
    caption: params.caption,
    threadTs: params.threadTs,
    caches: params.caches,
  });
}
