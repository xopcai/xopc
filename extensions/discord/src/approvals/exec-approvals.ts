import { randomUUID } from 'node:crypto';

import type { ExecApprovalHandler, ExecApprovalRequestPayload } from '@xopcai/xopc/channels/exec-approval-runtime.js';
import type { Config } from '@xopcai/xopc/config/schema.js';

import { DEFAULT_DISCORD_ACCOUNT_ID, resolveDiscordAccount } from '../state/accounts.js';
import {
  DISCORD_SNOWFLAKE_RE,
  discordRestCall,
  openDiscordDmChannel,
} from '../transport/rest-client.js';

export const DISCORD_APPROVAL_CUSTOM_ID_PREFIX = 'xopc_discord_approval:';

interface PendingDiscordApproval {
  id: string;
  token: string;
  channelId: string;
  messageId?: string;
  toolName: string;
  summary: string;
  approvers: string[];
  resolve: (approved: boolean) => void;
  timer: NodeJS.Timeout;
}

const pendingApprovals = new Map<string, PendingDiscordApproval>();

export async function handleDiscordExecApprovalInteraction(params: {
  customId: string;
  actorUserId: string;
}): Promise<{ handled: boolean; ephemeralMessage?: string }> {
  if (!params.customId.startsWith(DISCORD_APPROVAL_CUSTOM_ID_PREFIX)) {
    return { handled: false };
  }
  const [decision, id] = params.customId.slice(DISCORD_APPROVAL_CUSTOM_ID_PREFIX.length).split(':');
  if (!id || (decision !== 'approve' && decision !== 'deny')) {
    return { handled: true, ephemeralMessage: 'Invalid approval action.' };
  }
  const pending = pendingApprovals.get(id);
  if (!pending) {
    return { handled: true, ephemeralMessage: 'This approval request has already resolved or expired.' };
  }
  if (
    pending.approvers.length > 0 &&
    !pending.approvers.includes('*') &&
    !pending.approvers.includes(params.actorUserId)
  ) {
    return { handled: true, ephemeralMessage: 'You are not authorized to decide this approval.' };
  }

  clearTimeout(pending.timer);
  pendingApprovals.delete(id);
  const approved = decision === 'approve';

  if (pending.messageId) {
    await discordRestCall({
      token: pending.token,
      method: 'PATCH',
      path: `/channels/${pending.channelId}/messages/${pending.messageId}`,
      body: {
        content: `**Approval ${approved ? 'Approved ✅' : 'Denied ❌'}** — \`${pending.toolName}\` by <@${params.actorUserId}>\n${pending.summary.slice(0, 1500)}`,
        components: [],
      },
    }).catch(() => undefined);
  }

  pending.resolve(approved);
  return { handled: true };
}

export function createDiscordExecApprovalHandler(): ExecApprovalHandler {
  return {
    isEnabled(cfg: Config, params: { channel: string; accountId?: string }): boolean {
      if (params.channel !== 'discord') return false;
      const account = resolveDiscordAccount(cfg, params.accountId ?? DEFAULT_DISCORD_ACCOUNT_ID);
      if (!account.enabled || !account.configured) return false;
      if (account.execApprovals.enabled === false) return false;
      if (account.execApprovals.enabled === true) return true;
      return account.execApprovals.approvers.length > 0 || account.allowFrom.length > 0;
    },

    async requestApproval(cfg: Config, payload: ExecApprovalRequestPayload): Promise<boolean> {
      const account = resolveDiscordAccount(cfg, payload.accountId ?? DEFAULT_DISCORD_ACCOUNT_ID);
      if (!account.botToken) return false;

      const sep = payload.chatId.indexOf(':');
      let targetChannelId = sep >= 0 ? payload.chatId.slice(sep + 1) : payload.chatId;
      const approvers =
        account.execApprovals.approvers.length > 0 ? account.execApprovals.approvers : account.allowFrom;

      if (account.execApprovals.target === 'dm' && approvers[0] && DISCORD_SNOWFLAKE_RE.test(approvers[0])) {
        targetChannelId = await openDiscordDmChannel(account.botToken, approvers[0]);
      }
      if (!DISCORD_SNOWFLAKE_RE.test(targetChannelId)) return false;

      const id = randomUUID().slice(0, 8);
      const posted = await discordRestCall<{ id?: string }>({
        token: account.botToken,
        method: 'POST',
        path: `/channels/${targetChannelId}/messages`,
        body: {
          content: `**Approval Required** — \`${payload.toolName}\`\n${payload.summary.slice(0, 1500)}`,
          components: [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 3,
                  label: 'Approve',
                  custom_id: `${DISCORD_APPROVAL_CUSTOM_ID_PREFIX}approve:${id}`,
                },
                {
                  type: 2,
                  style: 4,
                  label: 'Deny',
                  custom_id: `${DISCORD_APPROVAL_CUSTOM_ID_PREFIX}deny:${id}`,
                },
              ],
            },
          ],
        },
      });

      return await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          const entry = pendingApprovals.get(id);
          if (!entry) return;
          pendingApprovals.delete(id);
          if (entry.messageId) {
            void discordRestCall({
              token: entry.token,
              method: 'PATCH',
              path: `/channels/${entry.channelId}/messages/${entry.messageId}`,
              body: { content: `**Approval Timed Out ⏱️** — \`${entry.toolName}\``, components: [] },
            }).catch(() => undefined);
          }
          resolve(false);
        }, account.execApprovals.timeoutMs);
        timer.unref?.();

        pendingApprovals.set(id, {
          id,
          token: account.botToken!,
          channelId: targetChannelId,
          messageId: posted?.id,
          toolName: payload.toolName,
          summary: payload.summary,
          approvers,
          resolve,
          timer,
        });
      });
    },
  };
}
