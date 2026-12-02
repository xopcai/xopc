import {
  answerClarificationChoiceFromChannel,
  answerClarificationDecisionFromChannel,
} from '@xopcai/xopc/gateway/clarify-runtime.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import { slackJsonCall } from '../transport/client.js';

const log = createLogger('SlackClarifyCards');

/**
 * Handle Slack Block Kit button callbacks targeting xopc's clarify-runtime
 * (`clarify:<requestId>:<index|approve|deny>`). Updates the message in place to
 * remove only the answered question's action block while preserving other blocks.
 */
export async function handleSlackClarifyCallback(params: {
  callbackData: string;
  actorUserId: string;
  channelId?: string;
  messageTs?: string;
  originalBlocks?: Array<Record<string, unknown>>;
  actionBlockId?: string;
  token?: string;
  proxyUrl?: string;
  selectedLabel?: string;
}): Promise<boolean> {
  const data = params.callbackData.trim();
  if (!data.startsWith('clarify:')) return false;

  const parts = data.split(':');
  const requestId = parts[1]?.trim();
  const suffix = parts[2]?.trim();
  if (!requestId || !suffix) return false;

  const idempotencyKey = `slack:${params.channelId ?? '_'}:${params.messageTs ?? Date.now()}:${suffix}`;
  const accepted =
    suffix === 'approve' || suffix === 'deny'
      ? answerClarificationDecisionFromChannel(requestId, suffix, idempotencyKey)
      : Number.isFinite(Number(suffix)) &&
        answerClarificationChoiceFromChannel(requestId, Number(suffix), idempotencyKey);

  if (accepted && params.token && params.channelId && params.messageTs) {
    const label = params.selectedLabel || suffix;
    const remainingBlocks = (params.originalBlocks ?? []).filter((b) => {
      if (params.actionBlockId && b.block_id === params.actionBlockId) return false;
      return b.type !== 'actions' || (params.actionBlockId && b.block_id !== params.actionBlockId);
    });
    remainingBlocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Selected *${label}* by <@${params.actorUserId}>`,
        },
      ],
    });
    await slackJsonCall(
      'chat.update',
      params.token,
      {
        channel: params.channelId,
        ts: params.messageTs,
        text: `Selected: ${label}`,
        blocks: remainingBlocks,
      },
      { proxyUrl: params.proxyUrl },
    ).catch((err) => log.debug({ requestId, err }, 'Failed to update Slack clarify card'));
  }

  return accepted;
}
