import { randomUUID } from 'node:crypto';

import type { ExecApprovalHandler, ExecApprovalRequestPayload } from '@xopcai/xopc/channels/exec-approval-runtime.js';
import type { Config } from '@xopcai/xopc/config/schema.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  resolveSlackAccount,
  resolveSlackWriteToken,
} from '../state/accounts.js';
import { parseSlackTarget } from '../state/targets.js';
import { matchesSlackSenderList } from '../inbound/access-control.js';
import { resolveSlackDmChannelId, slackJsonCall } from '../transport/client.js';
import { setSlackAgentSessionStatus } from '../streaming/session-status.js';
import { escapeSlackMrkdwn, truncateSlackText } from '../outbound/format.js';

const log = createLogger('SlackExecApprovals');

export const SLACK_APPROVAL_ACTION_PREFIX = 'xopc_exec_approval:';

interface PendingSlackApproval {
  id: string;
  accountId: string;
  token: string;
  proxyUrl?: string;
  channelId: string;
  threadTs?: string;
  messageTs?: string;
  toolName: string;
  summary: string;
  approvers: string[];
  teamId?: string;
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

const pendingApprovals = new Map<string, PendingSlackApproval>();

function buildApprovalBlocks(params: {
  id: string;
  toolName: string;
  summary: string;
  statusText?: string;
}): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Approval required* — \`${escapeSlackMrkdwn(params.toolName)}\`\n${escapeSlackMrkdwn(truncateSlackText(params.summary, 2400))}`,
      },
    },
  ];
  if (params.statusText) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: params.statusText }],
    });
  } else {
    blocks.push({
      type: 'actions',
      block_id: `xopc_approval_${params.id}`,
      elements: [
        {
          type: 'button',
          action_id: `${SLACK_APPROVAL_ACTION_PREFIX}approve:${params.id}`,
          style: 'primary',
          text: { type: 'plain_text', text: 'Approve', emoji: true },
          value: `${params.id}:approve`,
        },
        {
          type: 'button',
          action_id: `${SLACK_APPROVAL_ACTION_PREFIX}deny:${params.id}`,
          style: 'danger',
          text: { type: 'plain_text', text: 'Deny', emoji: true },
          value: `${params.id}:deny`,
        },
      ],
    });
  }
  return blocks;
}

export async function handleSlackExecApprovalAction(params: {
  actionId: string;
  actorUserId: string;
  actorTeamId?: string;
}): Promise<{ handled: boolean; ephemeralMessage?: string }> {
  if (!params.actionId.startsWith(SLACK_APPROVAL_ACTION_PREFIX)) {
    return { handled: false };
  }
  const rest = params.actionId.slice(SLACK_APPROVAL_ACTION_PREFIX.length);
  const [decision, id] = rest.split(':');
  if (!id || (decision !== 'approve' && decision !== 'deny')) {
    return { handled: true, ephemeralMessage: 'Invalid approval action.' };
  }

  const pending = pendingApprovals.get(id);
  if (!pending) {
    return { handled: true, ephemeralMessage: 'This approval request has already been resolved or expired.' };
  }

  if (
    pending.approvers.length > 0 &&
    !matchesSlackSenderList({
      entries: pending.approvers,
      senderId: params.actorUserId,
      teamId: params.actorTeamId ?? pending.teamId,
    })
  ) {
    return { handled: true, ephemeralMessage: 'You are not authorized to decide this approval request.' };
  }

  clearTimeout(pending.timer);
  pendingApprovals.delete(id);

  const approved = decision === 'approve';
  const statusText = approved
    ? `✅ Approved by <@${params.actorUserId}>`
    : `❌ Denied by <@${params.actorUserId}>`;

  if (pending.messageTs) {
    await slackJsonCall(
      'chat.update',
      pending.token,
      {
        channel: pending.channelId,
        ts: pending.messageTs,
        text: `${pending.toolName}: ${approved ? 'Approved' : 'Denied'}`,
        blocks: buildApprovalBlocks({
          id: pending.id,
          toolName: pending.toolName,
          summary: pending.summary,
          statusText,
        }),
      },
      { proxyUrl: pending.proxyUrl },
    ).catch((err) => log.debug({ id, err }, 'Failed to update Slack approval card'));
  }

  if (pending.threadTs) {
    void setSlackAgentSessionStatus({
      token: pending.token,
      channelId: pending.channelId,
      threadTs: pending.threadTs,
      status: 'processing',
      proxyUrl: pending.proxyUrl,
    });
  }

  pending.resolve(approved);
  return { handled: true };
}

export function resolveSlackExecApprovalByCommand(params: {
  id: string;
  approved: boolean;
  actorUserId: string;
  actorTeamId?: string;
}): { ok: boolean; message: string } {
  const pending = pendingApprovals.get(params.id);
  if (!pending) {
    return { ok: false, message: `No pending approval found with id "${params.id}".` };
  }
  if (
    pending.approvers.length > 0 &&
    !matchesSlackSenderList({
      entries: pending.approvers,
      senderId: params.actorUserId,
      teamId: params.actorTeamId ?? pending.teamId,
    })
  ) {
    return { ok: false, message: 'You are not authorized to approve or deny this request.' };
  }
  clearTimeout(pending.timer);
  pendingApprovals.delete(params.id);
  pending.resolve(params.approved);
  return {
    ok: true,
    message: `Approval \`${params.id}\` ${params.approved ? 'approved' : 'denied'}.`,
  };
}

export function createSlackExecApprovalHandler(): ExecApprovalHandler {
  return {
    isEnabled(cfg: Config, params: { channel: string; accountId?: string }): boolean {
      if (params.channel !== 'slack') return false;
      const account = resolveSlackAccount(cfg, params.accountId ?? DEFAULT_SLACK_ACCOUNT_ID);
      if (!account.enabled || !account.configured) return false;
      if (account.execApprovals.enabled === false) return false;
      if (account.execApprovals.enabled === true) return true;
      // 'auto': enabled whenever approvers or allowFrom are configured
      return account.execApprovals.approvers.length > 0 || account.allowFrom.length > 0;
    },

    async requestApproval(cfg: Config, payload: ExecApprovalRequestPayload): Promise<boolean> {
      const account = resolveSlackAccount(cfg, payload.accountId ?? DEFAULT_SLACK_ACCOUNT_ID);
      const token = resolveSlackWriteToken(account);
      if (!token) return false;

      const parsed = parseSlackTarget(payload.chatId, { defaultKind: 'channel' });
      if (!parsed) return false;

      const approvers =
        account.execApprovals.approvers.length > 0 ? account.execApprovals.approvers : account.allowFrom;
      const id = randomUUID().slice(0, 8);
      const threadTs = typeof payload.details?.threadId === 'string' ? payload.details.threadId : undefined;

      // Determine destination channel (origin channel or first approver DM)
      let targetChannelId = parsed.id;
      if (account.execApprovals.target === 'dm' && approvers[0] && /^[UW][A-Z0-9]+$/i.test(approvers[0])) {
        targetChannelId = await resolveSlackDmChannelId({
          token,
          userId: approvers[0].toUpperCase(),
          accountId: account.accountId,
          teamId: parsed.teamId,
          proxyUrl: account.proxy,
        });
      }

      if (threadTs) {
        void setSlackAgentSessionStatus({
          token,
          channelId: parsed.id,
          threadTs,
          status: 'suspended',
          proxyUrl: account.proxy,
        });
      }

      const blocks = buildApprovalBlocks({
        id,
        toolName: payload.toolName,
        summary: payload.summary,
      });

      const posted = await slackJsonCall(
        'chat.postMessage',
        token,
        {
          channel: targetChannelId,
          text: `Approval required for ${payload.toolName}: ${payload.summary}`,
          blocks,
          ...(targetChannelId === parsed.id && threadTs ? { thread_ts: threadTs } : {}),
        },
        { proxyUrl: account.proxy },
      );
      const messageTs = typeof posted.ts === 'string' ? posted.ts : undefined;

      return await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingApprovals.get(id);
          if (!entry) return;
          pendingApprovals.delete(id);
          if (entry.messageTs) {
            void slackJsonCall(
              'chat.update',
              entry.token,
              {
                channel: entry.channelId,
                ts: entry.messageTs,
                text: `${entry.toolName}: Timed out`,
                blocks: buildApprovalBlocks({
                  id: entry.id,
                  toolName: entry.toolName,
                  summary: entry.summary,
                  statusText: '⏱️ Approval timed out (denied)',
                }),
              },
              { proxyUrl: entry.proxyUrl },
            ).catch(() => undefined);
          }
          resolve(false);
        }, account.execApprovals.timeoutMs);
        timer.unref?.();

        pendingApprovals.set(id, {
          id,
          accountId: account.accountId,
          token,
          proxyUrl: account.proxy,
          channelId: targetChannelId,
          threadTs,
          messageTs,
          toolName: payload.toolName,
          summary: payload.summary,
          approvers,
          teamId: parsed.teamId,
          resolve,
          timer,
        });
      });
    },
  };
}
