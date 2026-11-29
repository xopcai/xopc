import type { Config } from '@xopcai/xopc/config/schema.js';

import type { FeishuAccountConfig, FeishuConfig } from '../schema/config-schema.js';

export interface ResolvedFeishuAccount {
  accountId: string;
  name?: string;
  enabled: boolean;
  configured: boolean;

  appId?: string;
  appSecret?: string;
  domain: 'feishu' | 'lark' | string;
  connectionMode: 'websocket' | 'webhook';

  webhookHost?: string;
  webhookPort?: number;
  webhookPath?: string;
  verificationToken?: string;
  encryptKey?: string;

  dmPolicy: 'pairing' | 'allowlist' | 'open' | 'disabled';
  groupPolicy: 'open' | 'disabled' | 'allowlist';
  allowFrom?: Array<string | number>;
  groupAllowFrom?: Array<string | number>;
  requireMention?: boolean;

  historyLimit: number;
  textChunkLimit: number;
  renderMode?: 'auto' | 'raw' | 'card';

  reactionNotifications?: 'off' | 'own' | 'all';
  /** Per-chat inbound debounce (ms); undefined = use channel plugin default. */
  inboundDebounceMs?: number;

  /** Opt-in: only `true` enables Feishu streaming (Thinking… + incremental updates). */
  streaming: boolean;
  blockStreamingCoalesce?: { enabled?: boolean; minChars?: number; idleMs?: number };

  tools?: FeishuConfig['tools'];
  actions?: FeishuConfig['actions'];
  dynamicAgentCreation?: FeishuConfig['dynamicAgentCreation'];
}

function asFeishuSection(cfg: Config): FeishuConfig | undefined {
  return cfg.channels?.feishu as FeishuConfig | undefined;
}

export function listFeishuAccountIds(cfg: Config): string[] {
  const section = asFeishuSection(cfg);
  if (!section) return [];
  return Object.keys(section.accounts ?? {});
}

function resolveRootAccount(section: FeishuConfig): FeishuAccountConfig {
  return {
    enabled: section.enabled,
    name: 'Default Account',
    domain: section.domain,
    connectionMode: section.connectionMode,
    webhookHost: section.webhookHost,
    webhookPort: section.webhookPort,
    webhookPath: section.webhookPath,
    verificationToken: section.verificationToken,
    encryptKey: section.encryptKey,
    dmPolicy: section.dmPolicy,
    groupPolicy: section.groupPolicy,
    allowFrom: section.allowFrom,
    groupAllowFrom: section.groupAllowFrom,
    requireMention: section.requireMention,
    historyLimit: section.historyLimit,
    textChunkLimit: section.textChunkLimit,
    renderMode: section.renderMode,
    reactionNotifications: section.reactionNotifications,
    inboundDebounceMs: section.inboundDebounceMs,
    streaming: section.streaming,
    blockStreamingCoalesce: section.blockStreamingCoalesce,
    tools: section.tools,
    actions: section.actions,
    dynamicAgentCreation: section.dynamicAgentCreation,
  };
}

function mergeAccount(section: FeishuConfig, account: FeishuAccountConfig | undefined): FeishuAccountConfig {
  const root = resolveRootAccount(section);
  if (!account) return root;
  return {
    ...root,
    ...account,
    // arrays should replace, not concat
    allowFrom: account.allowFrom ?? root.allowFrom,
    groupAllowFrom: account.groupAllowFrom ?? root.groupAllowFrom,
  };
}

export function resolveFeishuAccount(cfg: Config, accountId?: string | null): ResolvedFeishuAccount {
  const section = asFeishuSection(cfg) ?? ({ enabled: false } as FeishuConfig);
  const requested = (accountId ?? '').trim();

  const accounts = section.accounts ?? {};
  const hasNamedAccounts = Object.keys(accounts).length > 0;
  const effectiveAccountId = requested || section.defaultAccount || (hasNamedAccounts ? Object.keys(accounts)[0]! : 'default');

  const raw = accounts[effectiveAccountId];
  const merged = mergeAccount(section, raw);

  const enabled = merged.enabled !== false && section.enabled !== false;
  const appId = merged.appId?.trim() || undefined;
  const appSecret = merged.appSecret?.trim() || undefined;
  const configured = Boolean(appId && appSecret);

  return {
    accountId: effectiveAccountId,
    name: merged.name,
    enabled,
    configured,
    appId,
    appSecret,
    domain: merged.domain ?? 'feishu',
    connectionMode: merged.connectionMode ?? 'websocket',
    webhookHost: merged.webhookHost,
    webhookPort: merged.webhookPort,
    webhookPath: merged.webhookPath,
    verificationToken: merged.verificationToken,
    encryptKey: merged.encryptKey,
    dmPolicy: merged.dmPolicy ?? 'open',
    groupPolicy: merged.groupPolicy ?? 'allowlist',
    allowFrom: merged.allowFrom,
    groupAllowFrom: merged.groupAllowFrom,
    requireMention: merged.requireMention,
    historyLimit: typeof merged.historyLimit === 'number' ? merged.historyLimit : 50,
    textChunkLimit: typeof merged.textChunkLimit === 'number' ? merged.textChunkLimit : 4000,
    renderMode: merged.renderMode,
    reactionNotifications: merged.reactionNotifications,
    inboundDebounceMs: merged.inboundDebounceMs,
    streaming: merged.streaming === true,
    blockStreamingCoalesce: merged.blockStreamingCoalesce,
    tools: merged.tools,
    actions: merged.actions,
    dynamicAgentCreation: merged.dynamicAgentCreation,
  };
}

