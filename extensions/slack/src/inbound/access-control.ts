import { readAllowFromIdsSync } from '@xopcai/xopc/channels/pairing/allow-from-file.js';
import { evaluateAccess } from '@xopcai/xopc/channels/security.js';
import type { Config } from '@xopcai/xopc/config/schema.js';

import type { SlackChannelRule } from '../schema/config-schema.js';
import type { ResolvedSlackAccount } from '../state/accounts.js';
import type { SlackRuntimeCaches } from '../state/caches.js';
import { resolveSlackPairingPaths } from '../state/pairing-config-resolver.js';
import {
  formatSlackChannelPolicyKey,
  normalizeSlackAllowEntry,
} from '../state/targets.js';

export interface SlackChannelPolicyResolution {
  rule?: SlackChannelRule;
  wildcardRule?: SlackChannelRule;
  effectiveRule?: SlackChannelRule;
  explicitlyAllowed: boolean;
  explicitlyDisabled: boolean;
}

export function resolveSlackChannelRule(params: {
  account: ResolvedSlackAccount;
  channelId: string;
  channelName?: string;
  teamId?: string;
  isEnterpriseInstall?: boolean;
}): SlackChannelPolicyResolution {
  const { account, channelId, channelName, teamId, isEnterpriseInstall } = params;
  const map = account.channels ?? {};
  const qualifiedKey = formatSlackChannelPolicyKey({ channelId, teamId, isEnterpriseInstall });

  let rule = map[qualifiedKey];
  if (!rule && !isEnterpriseInstall) {
    rule = map[channelId] ?? map[`channel:${channelId}`];
  }
  if (!rule && !isEnterpriseInstall && account.dangerouslyAllowNameMatching && channelName) {
    const cleanName = channelName.replace(/^#/, '').toLowerCase();
    rule = map[`#${cleanName}`] ?? map[cleanName];
  }

  const wildcardRule = map['*'];
  const effectiveRule: SlackChannelRule | undefined =
    rule || wildcardRule ? { ...(wildcardRule ?? {}), ...(rule ?? {}) } : undefined;

  const explicitlyDisabled = effectiveRule?.enabled === false;
  const explicitlyAllowed = Boolean(rule && rule.enabled !== false) || Boolean(wildcardRule && wildcardRule.enabled !== false);

  return {
    rule,
    wildcardRule,
    effectiveRule,
    explicitlyAllowed,
    explicitlyDisabled,
  };
}

export function matchesSlackSenderList(params: {
  entries: readonly string[];
  senderId: string;
  senderName?: string;
  teamId?: string;
  allowNameMatching?: boolean;
}): boolean {
  const normalizedSender = params.senderId.toUpperCase();
  const normalizedName = params.senderName?.replace(/^@/, '').toLowerCase();
  for (const raw of params.entries) {
    const entry = normalizeSlackAllowEntry(raw);
    if (entry.wildcard) return true;
    if (entry.id) {
      if (entry.teamId && params.teamId && entry.teamId !== params.teamId.toUpperCase()) {
        continue;
      }
      if (entry.id === normalizedSender) return true;
    } else if (params.allowNameMatching && entry.name && normalizedName && entry.name === normalizedName) {
      return true;
    }
  }
  return false;
}

export interface SlackAccessDecision {
  allowed: boolean;
  reason?: string;
  pairingRequired?: boolean;
  channelRule?: SlackChannelRule;
  ambientOnly?: boolean;
}

export function evaluateSlackInboundAccess(params: {
  cfg: Config;
  account: ResolvedSlackAccount;
  channelId: string;
  channelType: 'im' | 'mpim' | 'channel' | 'group';
  channelName?: string;
  senderId: string;
  senderName?: string;
  teamId?: string;
  isEnterpriseInstall?: boolean;
  isBotSender: boolean;
  threadTs?: string;
  caches: SlackRuntimeCaches;
}): SlackAccessDecision {
  const {
    cfg,
    account,
    channelId,
    channelType,
    channelName,
    senderId,
    senderName,
    teamId,
    isEnterpriseInstall,
    isBotSender,
    threadTs,
    caches,
  } = params;

  const isDm = channelType === 'im';
  const isMpim = channelType === 'mpim';

  // 1. Direct Messages (1:1 IM)
  if (isDm) {
    if (!account.dmEnabled) {
      return { allowed: false, reason: 'dm-disabled' };
    }
    if (isBotSender) {
      return { allowed: false, reason: 'bot-dm-blocked' };
    }

    const { allowPath } = resolveSlackPairingPaths(cfg, account.accountId);
    const paired = account.dmPolicy === 'pairing' ? readAllowFromIdsSync(allowPath) : [];
    const combinedAllowFrom = [...account.allowFrom, ...paired];

    // Check workspace-qualified or bare ID entries first
    if (account.dmPolicy === 'disabled') {
      return { allowed: false, reason: 'dm-disabled' };
    }
    if (account.dmPolicy === 'open') {
      return { allowed: true };
    }
    if (
      matchesSlackSenderList({
        entries: combinedAllowFrom,
        senderId,
        senderName,
        teamId,
        allowNameMatching: account.dangerouslyAllowNameMatching && !isEnterpriseInstall,
      })
    ) {
      return { allowed: true };
    }
    // Enterprise Grid pairing entries are stored as `team:<teamId>:user:<senderId>`
    const qualifiedSender = isEnterpriseInstall && teamId ? `team:${teamId}:user:${senderId}` : senderId;
    const baseEval = evaluateAccess({
      context: {
        channel: 'slack',
        accountId: account.accountId,
        chatId: `user:${channelId}`,
        senderId: qualifiedSender,
        senderName,
        isGroup: false,
        isDm: true,
        threadId: threadTs,
      },
      dmPolicy: account.dmPolicy,
      allowFrom: combinedAllowFrom,
    });
    return {
      allowed: baseEval.allowed,
      reason: baseEval.reason,
      pairingRequired: baseEval.reason === 'pairing-required',
    };
  }

  // 2. Group DMs (MPIM)
  if (isMpim) {
    if (!account.dmGroupEnabled) {
      return { allowed: false, reason: 'mpim-disabled' };
    }
    if (account.dmGroupChannels.length > 0) {
      const targetKey = formatSlackChannelPolicyKey({ channelId, teamId, isEnterpriseInstall });
      const matched = account.dmGroupChannels.some((entry) => {
        const clean = entry.trim();
        if (!clean) return false;
        if (isEnterpriseInstall) return clean === targetKey;
        return clean === channelId || clean === `channel:${channelId}` || clean === targetKey;
      });
      if (!matched) {
        return { allowed: false, reason: 'mpim-not-in-allowlist' };
      }
    }
    if (isBotSender && account.allowBots === false) {
      return { allowed: false, reason: 'bot-blocked' };
    }
    return { allowed: true };
  }

  // 3. Public & Private Channels
  const channelPolicy = resolveSlackChannelRule({
    account,
    channelId,
    channelName,
    teamId,
    isEnterpriseInstall,
  });

  if (channelPolicy.explicitlyDisabled) {
    return { allowed: false, reason: 'channel-disabled', channelRule: channelPolicy.effectiveRule };
  }

  const ambientChannelSet = new Set(account.events.ambientChannels.map((c) => c.trim()));
  const qualifiedKey = formatSlackChannelPolicyKey({ channelId, teamId, isEnterpriseInstall });
  const isAmbient =
    channelPolicy.effectiveRule?.ambient === true ||
    ambientChannelSet.has(channelId) ||
    ambientChannelSet.has(qualifiedKey);

  if (account.groupPolicy === 'disabled') {
    return { allowed: false, reason: 'group-disabled', channelRule: channelPolicy.effectiveRule };
  }

  // Channel allowlist check:
  // Support BOTH OpenClaw-style `channels.<id>` allowlist AND legacy xopc `groupAllowFrom` sender allowlist.
  const hasChannelEntries = Object.keys(account.channels ?? {}).length > 0;
  if (account.groupPolicy === 'allowlist') {
    if (hasChannelEntries && !channelPolicy.explicitlyAllowed) {
      return { allowed: false, reason: 'channel-not-in-allowlist', channelRule: channelPolicy.effectiveRule };
    }
    const effectiveSenderAllowlist = channelPolicy.effectiveRule?.users ?? account.groupAllowFrom;
    if (effectiveSenderAllowlist.length > 0) {
      const senderAllowed = matchesSlackSenderList({
        entries: effectiveSenderAllowlist,
        senderId,
        senderName,
        teamId,
        allowNameMatching: account.dangerouslyAllowNameMatching && !isEnterpriseInstall,
      });
      if (!senderAllowed) {
        return { allowed: false, reason: 'sender-not-in-allowlist', channelRule: channelPolicy.effectiveRule };
      }
    } else if (!hasChannelEntries) {
      // Neither channel allowlist nor groupAllowFrom configured under allowlist mode -> deny safely.
      return { allowed: false, reason: 'group-allowlist-empty', channelRule: channelPolicy.effectiveRule };
    }
  } else if (channelPolicy.effectiveRule?.users && channelPolicy.effectiveRule.users.length > 0) {
    const senderAllowed = matchesSlackSenderList({
      entries: channelPolicy.effectiveRule.users,
      senderId,
      senderName,
      teamId,
      allowNameMatching: account.dangerouslyAllowNameMatching && !isEnterpriseInstall,
    });
    if (!senderAllowed) {
      return { allowed: false, reason: 'sender-not-in-channel-users', channelRule: channelPolicy.effectiveRule };
    }
  }

  // Bot-authored sender policy & loop protection
  if (isBotSender) {
    const effectiveAllowBots = channelPolicy.effectiveRule?.allowBots ?? account.allowBots;
    if (effectiveAllowBots === false) {
      return { allowed: false, reason: 'bot-sender-blocked', channelRule: channelPolicy.effectiveRule };
    }
    const loopCfg = channelPolicy.effectiveRule?.botLoopProtection ?? account.botLoopProtection;
    if (loopCfg.enabled !== false) {
      const budgetKey = `${account.accountId}:${teamId ?? '_'}:${channelId}:${threadTs ?? 'root'}`;
      const ok = caches.consumeBotLoopBudget(
        budgetKey,
        loopCfg.maxTurns ?? 6,
        loopCfg.windowMs ?? 60_000,
      );
      if (!ok) {
        return { allowed: false, reason: 'bot-loop-budget-exceeded', channelRule: channelPolicy.effectiveRule };
      }
    }
  }

  return {
    allowed: true,
    channelRule: channelPolicy.effectiveRule,
    ambientOnly: isAmbient,
  };
}
