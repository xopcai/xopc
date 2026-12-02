import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { DmPolicy, GroupPolicy, ReplyToMode } from '@xopcai/xopc/channels/channel-domain.js';
import {
  registerPairingChannelResolver,
  resolveStandardAllowFromPath,
  resolveStandardPairingPath,
} from '@xopcai/xopc/channels/pairing/index.js';

import type {
  DiscordAccountConfig,
  DiscordActionsConfig,
  DiscordChannelRule,
  DiscordConfig,
  DiscordGuildRule,
} from '../schema/config-schema.js';

export const DEFAULT_DISCORD_ACCOUNT_ID = 'default';
export const DISCORD_BASE_INTENTS = 1 | 512 | 4096; // GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES
export const DISCORD_REACTION_INTENTS = 1024 | 8192; // GUILD_MESSAGE_REACTIONS | DIRECT_MESSAGE_REACTIONS
export const DISCORD_MESSAGE_CONTENT_INTENT = 32768; // MESSAGE_CONTENT

export interface ResolvedDiscordAccount {
  accountId: string;
  enabled: boolean;
  configured: boolean;
  botToken?: string;
  tokenSource: 'config' | 'env' | 'none';
  credentialIdentity?: string;
  intents: number;

  dmPolicy: DmPolicy;
  allowFrom: string[];
  dmEnabled: boolean;
  groupPolicy: GroupPolicy;
  groupAllowFrom: string[];
  guilds: Record<string, DiscordGuildRule>;
  channels: Record<string, DiscordChannelRule>;

  requireMention: boolean;
  ignoreOtherMentions: boolean;
  allowBots: boolean | 'mentions';
  mentionPatterns: string[];
  implicitMentions: {
    replyToBot: boolean;
    threadParticipation: boolean;
  };
  botLoopProtection: {
    enabled: boolean;
    maxTurns: number;
    windowMs: number;
  };

  replyToMode: ReplyToMode;
  historyLimit: number;
  debounceMs: number;
  textChunkLimit: number;
  mediaMaxMb: number;
  mediaMaxBytes: number;

  streaming: {
    mode: 'partial' | 'block' | 'off';
    throttleMs: number;
  };
  ackReaction: string;
  typingIndicator: boolean;

  execApprovals: {
    enabled: boolean | 'auto';
    approvers: string[];
    target: 'dm' | 'channel' | 'both';
    timeoutMs: number;
  };
  actions: {
    messages: boolean;
    reactions: boolean;
    pins: boolean;
    threads: boolean;
    polls: boolean;
    memberInfo: boolean;
    channelInfo: boolean;
    guildInfo: boolean;
    files: boolean;
  };
  events: {
    systemEvents: boolean;
    ambientChannels: string[];
  };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function trimOpt(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export function getDiscordConfig(cfg: Config | undefined): DiscordConfig {
  return asRecord(cfg?.channels?.discord) as DiscordConfig;
}

export function listDiscordAccountIds(cfg: Config | undefined): string[] {
  const root = getDiscordConfig(cfg);
  const ids = new Set<string>();
  const accounts = asRecord(root.accounts);
  for (const key of Object.keys(accounts)) {
    if (key.trim()) ids.add(key.trim());
  }
  const hasRoot = Boolean(
    trimOpt(root.botToken) || (cfg?.channels?.discord !== undefined && trimOpt(process.env.DISCORD_BOT_TOKEN)),
  );
  if (hasRoot || ids.size === 0) {
    const def = resolveDiscordAccount(cfg, DEFAULT_DISCORD_ACCOUNT_ID);
    if (def.configured || ids.has(DEFAULT_DISCORD_ACCOUNT_ID)) {
      ids.add(DEFAULT_DISCORD_ACCOUNT_ID);
    }
  }
  return [...ids].sort();
}

export function resolveDiscordAccount(
  cfg: Config | undefined,
  requestedAccountId?: string | null,
): ResolvedDiscordAccount {
  const accountId = requestedAccountId?.trim() || DEFAULT_DISCORD_ACCOUNT_ID;
  const root = getDiscordConfig(cfg);
  const acct = (asRecord(asRecord(root.accounts)[accountId]) as DiscordAccountConfig) ?? {};
  const isDefault = accountId === DEFAULT_DISCORD_ACCOUNT_ID;

  const configToken = trimOpt(acct.botToken) ?? (isDefault ? trimOpt(root.botToken) : undefined);
  const envToken = isDefault ? trimOpt(process.env.DISCORD_BOT_TOKEN) : undefined;
  const botToken = configToken ?? envToken;

  const rootEnabled = root.enabled;
  const enabled =
    acct.enabled !== undefined ? acct.enabled === true && rootEnabled !== false : rootEnabled === true;

  let intents = acct.intents ?? root.intents ?? DISCORD_BASE_INTENTS;
  if (acct.messageContentIntent ?? root.messageContentIntent) {
    intents |= DISCORD_MESSAGE_CONTENT_INTENT;
  }
  if (acct.reactionsIntent ?? root.reactionsIntent) {
    intents |= DISCORD_REACTION_INTENTS;
  }

  const rawStreaming = acct.streaming !== undefined ? acct.streaming : root.streaming;
  const streamObj =
    typeof rawStreaming === 'boolean'
      ? { mode: rawStreaming ? ('partial' as const) : ('off' as const) }
      : (rawStreaming ?? {});

  const resolveAct = (
    key: 'messages' | 'reactions' | 'pins' | 'threads' | 'polls' | 'memberInfo' | 'channelInfo' | 'guildInfo' | 'files',
    fallback: boolean,
  ): boolean => {
    const aVal = acct.actions?.[key];
    if (typeof aVal === 'boolean') return aVal;
    const rVal = root.actions?.[key];
    if (typeof rVal === 'boolean') return rVal;
    return fallback;
  };

  const mediaMaxMb = acct.mediaMaxMb ?? root.mediaMaxMb ?? 25;

  return {
    accountId,
    enabled,
    configured: Boolean(botToken),
    botToken,
    tokenSource: configToken ? 'config' : envToken ? 'env' : 'none',
    credentialIdentity: trimOpt(acct.credentialIdentity) ?? (isDefault ? trimOpt(root.credentialIdentity) : undefined),
    intents,

    dmPolicy: acct.dmPolicy ?? root.dmPolicy ?? 'pairing',
    allowFrom: acct.allowFrom ?? root.allowFrom ?? [],
    dmEnabled: acct.dm?.enabled ?? root.dm?.enabled ?? true,
    groupPolicy: acct.groupPolicy ?? root.groupPolicy ?? 'allowlist',
    groupAllowFrom: acct.groupAllowFrom ?? root.groupAllowFrom ?? [],
    guilds: { ...(root.guilds ?? {}), ...(acct.guilds ?? {}) },
    channels: { ...(root.channels ?? {}), ...(acct.channels ?? {}) },

    requireMention: acct.requireMention ?? root.requireMention ?? true,
    ignoreOtherMentions: acct.ignoreOtherMentions ?? root.ignoreOtherMentions ?? false,
    allowBots: acct.allowBots !== undefined ? acct.allowBots : (root.allowBots ?? false),
    mentionPatterns: acct.mentionPatterns ?? root.mentionPatterns ?? [],
    implicitMentions: {
      replyToBot: acct.implicitMentions?.replyToBot ?? root.implicitMentions?.replyToBot ?? true,
      threadParticipation:
        acct.implicitMentions?.threadParticipation ?? root.implicitMentions?.threadParticipation ?? true,
    },
    botLoopProtection: {
      enabled: acct.botLoopProtection?.enabled ?? root.botLoopProtection?.enabled ?? true,
      maxTurns: acct.botLoopProtection?.maxTurns ?? root.botLoopProtection?.maxTurns ?? 6,
      windowMs: acct.botLoopProtection?.windowMs ?? root.botLoopProtection?.windowMs ?? 60_000,
    },

    replyToMode: acct.replyToMode ?? root.replyToMode ?? 'first',
    historyLimit: acct.historyLimit ?? root.historyLimit ?? 0,
    debounceMs: acct.debounceMs ?? root.debounceMs ?? 0,
    textChunkLimit: Math.min(2000, Math.max(500, acct.textChunkLimit ?? root.textChunkLimit ?? 1900)),
    mediaMaxMb,
    mediaMaxBytes: Math.round(mediaMaxMb * 1024 * 1024),

    streaming: {
      mode: streamObj.mode ?? 'off',
      throttleMs: streamObj.throttleMs ?? 1000,
    },
    ackReaction: acct.ackReaction !== undefined ? acct.ackReaction : (root.ackReaction ?? ''),
    typingIndicator: acct.typingIndicator ?? root.typingIndicator ?? false,

    execApprovals: {
      enabled: acct.execApprovals?.enabled ?? root.execApprovals?.enabled ?? 'auto',
      approvers: acct.execApprovals?.approvers ?? root.execApprovals?.approvers ?? [],
      target: acct.execApprovals?.target ?? root.execApprovals?.target ?? 'channel',
      timeoutMs: acct.execApprovals?.timeoutMs ?? root.execApprovals?.timeoutMs ?? 120_000,
    },
    actions: {
      messages: resolveAct('messages', true),
      reactions: resolveAct('reactions', true),
      pins: resolveAct('pins', true),
      threads: resolveAct('threads', true),
      polls: resolveAct('polls', true),
      memberInfo: resolveAct('memberInfo', true),
      channelInfo: resolveAct('channelInfo', true),
      guildInfo: resolveAct('guildInfo', true),
      files: resolveAct('files', true),
    },
    events: {
      systemEvents: acct.events?.systemEvents ?? root.events?.systemEvents ?? true,
      ambientChannels: acct.events?.ambientChannels ?? root.events?.ambientChannels ?? [],
    },
  };
}

export function resolveDiscordPairingKey(account: ResolvedDiscordAccount): string {
  const seed = account.credentialIdentity ?? account.botToken ?? account.accountId;
  return `${account.accountId}-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function discordTransportChanged(prev: ResolvedDiscordAccount, next: ResolvedDiscordAccount): boolean {
  return !isDeepStrictEqual(
    {
      enabled: prev.enabled,
      configured: prev.configured,
      botToken: prev.botToken,
      credentialIdentity: prev.credentialIdentity,
      intents: prev.intents,
    },
    {
      enabled: next.enabled,
      configured: next.configured,
      botToken: next.botToken,
      credentialIdentity: next.credentialIdentity,
      intents: next.intents,
    },
  );
}

let pairingConfigRef: Config | undefined;

export function setDiscordPairingConfig(cfg: Config | undefined): void {
  pairingConfigRef = cfg;
}

export function resolveDiscordPairingPaths(cfg: Config | undefined, accountId = DEFAULT_DISCORD_ACCOUNT_ID) {
  const account = resolveDiscordAccount(cfg ?? pairingConfigRef, accountId);
  const key = resolveDiscordPairingKey(account);
  return {
    key,
    pairingPath: resolveStandardPairingPath('discord', key),
    allowPath: resolveStandardAllowFromPath('discord', key),
  };
}

registerPairingChannelResolver('discord', {
  resolvePaths(accountId) {
    const resolved = resolveDiscordPairingPaths(pairingConfigRef, accountId || DEFAULT_DISCORD_ACCOUNT_ID);
    return { pairingPath: resolved.pairingPath, allowPath: resolved.allowPath };
  },
  resolveAccountIds(config) {
    return listDiscordAccountIds(config);
  },
});
