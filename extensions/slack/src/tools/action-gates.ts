import type { Config } from '@xopcai/xopc/config/schema.js';

import {
  DEFAULT_SLACK_ACCOUNT_ID,
  resolveSlackAccount,
  resolveSlackReadToken,
  resolveSlackWriteToken,
  type ResolvedSlackAccount,
  type ResolvedSlackActions,
} from '../state/accounts.js';
import { resolveSlackChannelRule } from '../inbound/access-control.js';

export type SlackActionGroup = keyof ResolvedSlackActions;

export interface ResolvedSlackToolContext {
  cfg: Config;
  account: ResolvedSlackAccount;
  token: string;
}

export function assertSlackActionAllowed(params: {
  cfg: Config;
  accountId?: string;
  group: SlackActionGroup;
  mode: 'read' | 'write';
  readAs?: 'bot' | 'user';
}): ResolvedSlackToolContext {
  const account = resolveSlackAccount(params.cfg, params.accountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID);
  if (!account.enabled || !account.configured) {
    throw new Error(`Slack account "${account.accountId}" is not configured or enabled.`);
  }
  if (!account.actions[params.group]) {
    throw new Error(
      `Slack action group "${params.group}" is disabled by channels.slack.actions.${params.group}.`,
    );
  }

  const token =
    params.mode === 'read'
      ? resolveSlackReadToken(account, params.readAs)
      : resolveSlackWriteToken(account);
  if (!token) {
    if (params.readAs === 'user') {
      throw new Error('Slack userToken (xoxp-) is not configured for readAs="user".');
    }
    if (params.readAs === 'bot') {
      throw new Error('Slack botToken (xoxb-) is not configured for readAs="bot".');
    }
    throw new Error(`No usable Slack ${params.mode} token is configured for account "${account.accountId}".`);
  }

  return { cfg: params.cfg, account, token };
}

export function assertSlackChannelReadable(params: {
  account: ResolvedSlackAccount;
  channelId: string;
  teamId?: string;
  isEnterpriseInstall?: boolean;
}): void {
  const policy = resolveSlackChannelRule({
    account: params.account,
    channelId: params.channelId,
    teamId: params.teamId,
    isEnterpriseInstall: params.isEnterpriseInstall,
  });
  if (policy.explicitlyDisabled) {
    throw new Error(`Access to Slack channel ${params.channelId} is explicitly disabled in config.`);
  }
}
