import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { DmPolicy, GroupPolicy, ReplyToMode } from '@xopcai/xopc/channels/channel-domain.js';

import type {
  SlackAccountConfig,
  SlackActionsConfig,
  SlackChannelRule,
  SlackConfig,
  SlackExecApprovalsConfig,
  SlackStreamingConfig,
} from '../schema/config-schema.js';

export const DEFAULT_SLACK_ACCOUNT_ID = 'default';

export type CredentialStatus = 'available' | 'missing';

export interface ResolvedSlackStreaming {
  mode: 'progress' | 'partial' | 'block' | 'off';
  nativeTransport: boolean;
  chunkMode: 'length' | 'newline';
  throttleMs: number;
  progress: {
    nativeTaskCards: boolean;
    style: 'card' | 'compact';
    toolProgress: boolean;
    reasoning: boolean;
    commentary: boolean;
    label: string | false | undefined;
    maxLines: number;
  };
}

export interface ResolvedSlackActions {
  messages: boolean;
  reactions: boolean;
  pins: boolean;
  files: boolean;
  memberInfo: boolean;
  emojiList: boolean;
  channelInfo: boolean;
  search: boolean;
  channels: boolean;
}

export interface ResolvedSlackAccount {
  accountId: string;
  enabled: boolean;
  configured: boolean;
  mode: 'socket' | 'http';
  postAs: 'bot' | 'user';
  botToken?: string;
  appToken?: string;
  signingSecret?: string;
  userToken?: string;
  userTokenReadOnly: boolean;
  webhookPath: string;
  proxy?: string;
  credentialIdentity?: string;
  tokenSources: {
    botToken: 'config' | 'env' | 'none';
    appToken: 'config' | 'env' | 'none';
    signingSecret: 'config' | 'env' | 'none';
    userToken: 'config' | 'env' | 'none';
  };
  tokenStatuses: {
    botToken: CredentialStatus;
    appToken: CredentialStatus;
    signingSecret: CredentialStatus;
    userToken: CredentialStatus;
  };

  dmPolicy: DmPolicy;
  allowFrom: string[];
  dmEnabled: boolean;
  dmGroupEnabled: boolean;
  dmGroupChannels: string[];
  dmHistoryLimit: number;

  groupPolicy: GroupPolicy;
  groupAllowFrom: string[];
  channels: Record<string, SlackChannelRule>;

  requireMention: boolean;
  requireMentionInBotThreads?: boolean;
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
  replyToModeByChatType: Partial<Record<'direct' | 'group' | 'channel', ReplyToMode>>;
  historyLimit: number;
  thread: {
    historyScope: 'thread' | 'channel';
    initialHistoryLimit: number;
    inheritRootAttachments: boolean;
  };

  streaming: ResolvedSlackStreaming;
  ackReaction: string;
  typingReaction: string;
  textChunkLimit: number;
  mediaMaxMb: number;
  mediaMaxBytes: number;
  unfurlLinks: boolean;
  unfurlMedia: boolean;
  debounceMs: number;

  slashCommand: {
    enabled: boolean;
    name: string;
    ephemeral: boolean;
  };
  nativeCommands: boolean;
  execApprovals: {
    enabled: boolean | 'auto';
    approvers: string[];
    target: 'dm' | 'channel' | 'both';
    timeoutMs: number;
  };
  actions: ResolvedSlackActions;
  events: {
    systemEvents: boolean;
    ambientChannels: string[];
    joinIntro: boolean;
  };
  presenceEvents: {
    mode: 'off' | 'auto' | 'on';
    prompt?: string;
  };
  identity?: {
    username?: string;
    iconEmoji?: string;
    iconUrl?: string;
  };
  dangerouslyAllowNameMatching: boolean;
  raw: SlackAccountConfig;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function trimOpt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const t = value.trim();
  return t.length > 0 ? t : undefined;
}

export function getSlackConfig(cfg: Config | undefined): SlackConfig {
  return asRecord(cfg?.channels?.slack) as SlackConfig;
}

function resolveEnvFallback(accountId: string, envName: string): string | undefined {
  if (accountId !== DEFAULT_SLACK_ACCOUNT_ID) return undefined;
  return trimOpt(process.env[envName]);
}

function resolveStreaming(
  root: SlackConfig['streaming'],
  acct: SlackAccountConfig['streaming'],
): ResolvedSlackStreaming {
  const toObj = (val: SlackConfig['streaming']): SlackStreamingConfig => {
    if (typeof val === 'boolean') {
      return { mode: val ? 'progress' : 'off', nativeTransport: val };
    }
    return val ?? {};
  };
  const r = toObj(root);
  const a = toObj(acct);
  const rp = r.progress ?? {};
  const ap = a.progress ?? {};

  return {
    mode: a.mode ?? r.mode ?? 'progress',
    nativeTransport: a.nativeTransport ?? r.nativeTransport ?? true,
    chunkMode: a.chunkMode ?? r.chunkMode ?? 'newline',
    throttleMs: a.throttleMs ?? r.throttleMs ?? 900,
    progress: {
      nativeTaskCards: ap.nativeTaskCards ?? rp.nativeTaskCards ?? true,
      style: ap.style ?? rp.style ?? 'card',
      toolProgress: ap.toolProgress ?? rp.toolProgress ?? true,
      reasoning: ap.reasoning ?? rp.reasoning ?? true,
      commentary: ap.commentary ?? rp.commentary ?? true,
      label: ap.label !== undefined ? ap.label : rp.label,
      maxLines: Math.min(50, Math.max(2, ap.maxLines ?? rp.maxLines ?? 30)),
    },
  };
}

function resolveActions(root?: SlackActionsConfig, acct?: SlackActionsConfig): ResolvedSlackActions {
  return {
    messages: acct?.messages ?? root?.messages ?? true,
    reactions: acct?.reactions ?? root?.reactions ?? true,
    pins: acct?.pins ?? root?.pins ?? true,
    files: acct?.files ?? root?.files ?? true,
    memberInfo: acct?.memberInfo ?? root?.memberInfo ?? true,
    emojiList: acct?.emojiList ?? root?.emojiList ?? true,
    channelInfo: acct?.channelInfo ?? root?.channelInfo ?? true,
    search: acct?.search ?? root?.search ?? true,
    channels: acct?.channels ?? root?.channels ?? false,
  };
}

function resolveExecApprovals(
  root?: SlackExecApprovalsConfig,
  acct?: SlackExecApprovalsConfig,
): ResolvedSlackAccount['execApprovals'] {
  return {
    enabled: acct?.enabled ?? root?.enabled ?? 'auto',
    approvers: acct?.approvers ?? root?.approvers ?? [],
    target: acct?.target ?? root?.target ?? 'channel',
    timeoutMs: acct?.timeoutMs ?? root?.timeoutMs ?? 120_000,
  };
}

export function listSlackAccountIds(cfg: Config | undefined): string[] {
  const root = getSlackConfig(cfg);
  const ids = new Set<string>();
  const accounts = asRecord(root.accounts);
  for (const key of Object.keys(accounts)) {
    const k = key.trim();
    if (k) ids.add(k);
  }
  const hasRootCredentials = Boolean(
    trimOpt(root.botToken) ||
      trimOpt(root.appToken) ||
      trimOpt(root.signingSecret) ||
      trimOpt(root.userToken) ||
      (cfg?.channels?.slack !== undefined &&
        (trimOpt(process.env.SLACK_BOT_TOKEN) || trimOpt(process.env.SLACK_USER_TOKEN))),
  );
  if (hasRootCredentials || ids.size === 0) {
    const resolved = resolveSlackAccount(cfg, DEFAULT_SLACK_ACCOUNT_ID);
    if (resolved.configured || ids.has(DEFAULT_SLACK_ACCOUNT_ID)) {
      ids.add(DEFAULT_SLACK_ACCOUNT_ID);
    }
  }
  return [...ids].sort();
}

export function resolveSlackAccount(
  cfg: Config | undefined,
  requestedAccountId?: string | null,
): ResolvedSlackAccount {
  const accountId = requestedAccountId?.trim() || DEFAULT_SLACK_ACCOUNT_ID;
  const root = getSlackConfig(cfg);
  const accountsMap = asRecord(root.accounts);
  const acct = (asRecord(accountsMap[accountId]) as SlackAccountConfig) ?? {};
  const isDefault = accountId === DEFAULT_SLACK_ACCOUNT_ID;

  const botConfig = trimOpt(acct.botToken) ?? (isDefault ? trimOpt(root.botToken) : undefined);
  const botEnv = resolveEnvFallback(accountId, 'SLACK_BOT_TOKEN');
  const botToken = botConfig ?? botEnv;

  const appConfig = trimOpt(acct.appToken) ?? (isDefault ? trimOpt(root.appToken) : undefined);
  const appEnv = resolveEnvFallback(accountId, 'SLACK_APP_TOKEN');
  const appToken = appConfig ?? appEnv;

  const secretConfig = trimOpt(acct.signingSecret) ?? (isDefault ? trimOpt(root.signingSecret) : undefined);
  const secretEnv = resolveEnvFallback(accountId, 'SLACK_SIGNING_SECRET');
  const signingSecret = secretConfig ?? secretEnv;

  const userConfig = trimOpt(acct.userToken) ?? (isDefault ? trimOpt(root.userToken) : undefined);
  const userEnv = resolveEnvFallback(accountId, 'SLACK_USER_TOKEN');
  const userToken = userConfig ?? userEnv;

  const mode = acct.mode ?? root.mode ?? 'socket';
  const postAs = acct.postAs ?? root.postAs ?? 'bot';
  const authToken = postAs === 'user' ? userToken : botToken;
  const transportCred = mode === 'http' ? signingSecret : appToken;
  const configured = Boolean(authToken && transportCred);

  const rootEnabled = root.enabled;
  const enabled =
    acct.enabled !== undefined
      ? acct.enabled === true && rootEnabled !== false
      : rootEnabled === true;

  const dmRoot = root.dm ?? {};
  const dmAcct = acct.dm ?? {};
  const dmPolicy: DmPolicy = acct.dmPolicy ?? dmAcct.policy ?? root.dmPolicy ?? dmRoot.policy ?? 'pairing';
  const allowFrom = acct.allowFrom ?? dmAcct.allowFrom ?? root.allowFrom ?? dmRoot.allowFrom ?? [];

  const groupPolicy: GroupPolicy = acct.groupPolicy ?? root.groupPolicy ?? 'allowlist';
  const groupAllowFrom = acct.groupAllowFrom ?? root.groupAllowFrom ?? [];
  const channels: Record<string, SlackChannelRule> = {
    ...(root.channels ?? {}),
    ...(acct.channels ?? {}),
  };

  const mediaMaxMb = acct.mediaMaxMb ?? root.mediaMaxMb ?? 20;
  const webhookPathRaw = trimOpt(acct.webhookPath) ?? (isDefault ? trimOpt(root.webhookPath) : undefined) ?? '/slack/events';
  const webhookPath = webhookPathRaw.startsWith('/') ? webhookPathRaw : `/${webhookPathRaw}`;

  const slashRoot = root.slashCommand ?? {};
  const slashAcct = acct.slashCommand ?? {};
  const eventsRoot = root.events ?? {};
  const eventsAcct = acct.events ?? {};
  const presenceRoot = root.presenceEvents ?? {};
  const presenceAcct = acct.presenceEvents ?? {};
  const threadRoot = root.thread ?? {};
  const threadAcct = acct.thread ?? {};
  const implicitRoot = root.implicitMentions ?? {};
  const implicitAcct = acct.implicitMentions ?? {};
  const loopRoot = root.botLoopProtection ?? {};
  const loopAcct = acct.botLoopProtection ?? {};

  return {
    accountId,
    enabled,
    configured,
    mode,
    postAs,
    botToken,
    appToken,
    signingSecret,
    userToken,
    userTokenReadOnly: acct.userTokenReadOnly ?? root.userTokenReadOnly ?? true,
    webhookPath,
    proxy: trimOpt(acct.proxy) ?? trimOpt(root.proxy),
    credentialIdentity: trimOpt(acct.credentialIdentity) ?? (isDefault ? trimOpt(root.credentialIdentity) : undefined),
    tokenSources: {
      botToken: botConfig ? 'config' : botEnv ? 'env' : 'none',
      appToken: appConfig ? 'config' : appEnv ? 'env' : 'none',
      signingSecret: secretConfig ? 'config' : secretEnv ? 'env' : 'none',
      userToken: userConfig ? 'config' : userEnv ? 'env' : 'none',
    },
    tokenStatuses: {
      botToken: botToken ? 'available' : 'missing',
      appToken: appToken ? 'available' : 'missing',
      signingSecret: signingSecret ? 'available' : 'missing',
      userToken: userToken ? 'available' : 'missing',
    },

    dmPolicy,
    allowFrom,
    dmEnabled: dmAcct.enabled ?? dmRoot.enabled ?? true,
    dmGroupEnabled: dmAcct.groupEnabled ?? dmRoot.groupEnabled ?? false,
    dmGroupChannels: dmAcct.groupChannels ?? dmRoot.groupChannels ?? [],
    dmHistoryLimit: dmAcct.historyLimit ?? dmRoot.historyLimit ?? 0,

    groupPolicy,
    groupAllowFrom,
    channels,

    requireMention: acct.requireMention ?? root.requireMention ?? true,
    requireMentionInBotThreads:
      acct.requireMentionInBotThreads !== undefined
        ? acct.requireMentionInBotThreads
        : root.requireMentionInBotThreads,
    ignoreOtherMentions: acct.ignoreOtherMentions ?? root.ignoreOtherMentions ?? false,
    allowBots: acct.allowBots !== undefined ? acct.allowBots : (root.allowBots ?? false),
    mentionPatterns: acct.mentionPatterns ?? root.mentionPatterns ?? [],
    implicitMentions: {
      replyToBot: implicitAcct.replyToBot ?? implicitRoot.replyToBot ?? true,
      threadParticipation: implicitAcct.threadParticipation ?? implicitRoot.threadParticipation ?? true,
    },
    botLoopProtection: {
      enabled: loopAcct.enabled ?? loopRoot.enabled ?? true,
      maxTurns: loopAcct.maxTurns ?? loopRoot.maxTurns ?? 6,
      windowMs: loopAcct.windowMs ?? loopRoot.windowMs ?? 60_000,
    },

    replyToMode: acct.replyToMode ?? root.replyToMode ?? 'first',
    replyToModeByChatType: {
      direct: dmAcct.replyToMode ?? dmRoot.replyToMode ?? 'off',
      ...(root.replyToModeByChatType ?? {}),
      ...(acct.replyToModeByChatType ?? {}),
    },
    historyLimit: acct.historyLimit ?? root.historyLimit ?? 50,
    thread: {
      historyScope: threadAcct.historyScope ?? threadRoot.historyScope ?? 'thread',
      initialHistoryLimit: threadAcct.initialHistoryLimit ?? threadRoot.initialHistoryLimit ?? 20,
      inheritRootAttachments: threadAcct.inheritRootAttachments ?? threadRoot.inheritRootAttachments ?? true,
    },

    streaming: resolveStreaming(root.streaming, acct.streaming),
    ackReaction: acct.ackReaction !== undefined ? acct.ackReaction : (root.ackReaction ?? 'eyes'),
    typingReaction:
      acct.typingReaction !== undefined ? acct.typingReaction : (root.typingReaction ?? 'hourglass_flowing_sand'),
    textChunkLimit: acct.textChunkLimit ?? root.textChunkLimit ?? 4000,
    mediaMaxMb,
    mediaMaxBytes: Math.round(mediaMaxMb * 1024 * 1024),
    unfurlLinks: acct.unfurlLinks ?? root.unfurlLinks ?? false,
    unfurlMedia: acct.unfurlMedia ?? root.unfurlMedia ?? false,
    debounceMs: acct.debounceMs ?? root.debounceMs ?? 0,

    slashCommand: {
      enabled: slashAcct.enabled ?? slashRoot.enabled ?? true,
      name: (slashAcct.name ?? slashRoot.name ?? 'xopc').replace(/^\/+/, ''),
      ephemeral: slashAcct.ephemeral ?? slashRoot.ephemeral ?? true,
    },
    nativeCommands: acct.commands?.native ?? root.commands?.native ?? false,
    execApprovals: resolveExecApprovals(root.execApprovals, acct.execApprovals),
    actions: resolveActions(root.actions, acct.actions),
    events: {
      systemEvents: eventsAcct.systemEvents ?? eventsRoot.systemEvents ?? true,
      ambientChannels: eventsAcct.ambientChannels ?? eventsRoot.ambientChannels ?? [],
      joinIntro: eventsAcct.joinIntro ?? eventsRoot.joinIntro ?? false,
    },
    presenceEvents: {
      mode: presenceAcct.mode ?? presenceRoot.mode ?? 'off',
      prompt: presenceAcct.prompt ?? presenceRoot.prompt,
    },
    identity: acct.identity ?? root.identity,
    dangerouslyAllowNameMatching: acct.dangerouslyAllowNameMatching ?? root.dangerouslyAllowNameMatching ?? false,
    raw: acct,
  };
}

/**
 * Deterministic pairing key compatible with legacy single-account Slack installations.
 */
export function resolveSlackPairingKey(account: ResolvedSlackAccount): string {
  const seed = account.credentialIdentity || account.botToken || account.userToken || account.accountId;
  const hash = createHash('sha256').update(seed).digest('hex').slice(0, 24);
  return `${account.accountId}-${hash}`;
}

export function resolveSlackWriteToken(account: ResolvedSlackAccount): string | undefined {
  if (account.postAs === 'user') return account.userToken;
  if (account.botToken) return account.botToken;
  if (!account.userTokenReadOnly && account.userToken) return account.userToken;
  return undefined;
}

export function resolveSlackReadToken(
  account: ResolvedSlackAccount,
  readAs?: 'bot' | 'user',
): string | undefined {
  if (readAs === 'bot') return account.botToken;
  if (readAs === 'user') return account.userToken;
  if (account.postAs === 'user') return account.userToken;
  return account.userToken ?? account.botToken;
}

export function resolveSlackEffectiveReplyToMode(params: {
  account: ResolvedSlackAccount;
  chatType: 'direct' | 'group' | 'channel';
  channelRule?: SlackChannelRule;
}): ReplyToMode {
  if (params.channelRule?.replyToMode) return params.channelRule.replyToMode;
  const byType = params.account.replyToModeByChatType[params.chatType];
  if (byType) return byType;
  if (params.chatType === 'direct') return 'off';
  return params.account.replyToMode;
}

/**
 * Determine whether a config update requires restarting a Slack account's transport
 * (credentials, mode, proxy, webhookPath, enablement) vs live policy hot-reload.
 */
export function slackTransportChanged(prev: ResolvedSlackAccount, next: ResolvedSlackAccount): boolean {
  return !isDeepStrictEqual(
    {
      enabled: prev.enabled,
      configured: prev.configured,
      mode: prev.mode,
      postAs: prev.postAs,
      botToken: prev.botToken,
      appToken: prev.appToken,
      signingSecret: prev.signingSecret,
      userToken: prev.userToken,
      webhookPath: prev.webhookPath,
      proxy: prev.proxy,
      credentialIdentity: prev.credentialIdentity,
      presenceMode: prev.presenceEvents.mode,
    },
    {
      enabled: next.enabled,
      configured: next.configured,
      mode: next.mode,
      postAs: next.postAs,
      botToken: next.botToken,
      appToken: next.appToken,
      signingSecret: next.signingSecret,
      userToken: next.userToken,
      webhookPath: next.webhookPath,
      proxy: next.proxy,
      credentialIdentity: next.credentialIdentity,
      presenceMode: next.presenceEvents.mode,
    },
  );
}
