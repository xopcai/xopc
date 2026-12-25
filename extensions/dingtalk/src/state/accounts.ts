import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { DmPolicy, GroupPolicy } from '@xopcai/xopc/channels/channel-domain.js';
import {
  registerPairingChannelResolver,
  resolveStandardAllowFromPath,
  resolveStandardPairingPath,
} from '@xopcai/xopc/channels/pairing/index.js';

import type { DingTalkAccountConfig, DingTalkConfig, DingTalkGroupRule } from '../schema/config-schema.js';

export const DEFAULT_DINGTALK_ACCOUNT_ID = 'default';

export interface ResolvedDingTalkAccount {
  accountId: string;
  enabled: boolean;
  configured: boolean;
  clientId?: string;
  clientSecret?: string;
  dmPolicy: DmPolicy;
  allowFrom: string[];
  groupPolicy: GroupPolicy;
  groupAllowFrom: string[];
  groups: Record<string, DingTalkGroupRule>;
  requireMention: boolean;
  debounceMs: number;
  mediaMaxMb: number;
  mediaMaxBytes: number;
  textChunkLimit: number;
  streaming: {
    enabled: boolean;
    cardTemplateId?: string;
    contentKey: string;
    throttleMs: number;
  };
  actions: {
    messages: boolean;
    files: boolean;
    recall: boolean;
    contacts: boolean;
  };
  events: {
    systemEvents: boolean;
    ambientGroups: string[];
  };
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function trimOpt(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

export function getDingTalkConfig(cfg: Config | undefined): DingTalkConfig {
  return asRecord(cfg?.channels?.dingtalk) as DingTalkConfig;
}

export function listDingTalkAccountIds(cfg: Config | undefined): string[] {
  const root = getDingTalkConfig(cfg);
  const ids = new Set<string>();
  for (const key of Object.keys(asRecord(root.accounts))) {
    if (key.trim()) ids.add(key.trim());
  }
  const hasRoot = Boolean(
    (trimOpt(root.clientId) && trimOpt(root.clientSecret)) ||
      (cfg?.channels?.dingtalk !== undefined &&
        trimOpt(process.env.DINGTALK_CLIENT_ID) &&
        trimOpt(process.env.DINGTALK_CLIENT_SECRET)),
  );
  if (hasRoot || ids.size === 0) {
    const def = resolveDingTalkAccount(cfg, DEFAULT_DINGTALK_ACCOUNT_ID);
    if (def.configured || ids.has(DEFAULT_DINGTALK_ACCOUNT_ID)) ids.add(DEFAULT_DINGTALK_ACCOUNT_ID);
  }
  return [...ids].sort();
}

export function resolveDingTalkAccount(
  cfg: Config | undefined,
  requestedAccountId?: string | null,
): ResolvedDingTalkAccount {
  const accountId = requestedAccountId?.trim() || DEFAULT_DINGTALK_ACCOUNT_ID;
  const root = getDingTalkConfig(cfg);
  const acct = (asRecord(asRecord(root.accounts)[accountId]) as DingTalkAccountConfig) ?? {};
  const isDefault = accountId === DEFAULT_DINGTALK_ACCOUNT_ID;

  const clientId =
    trimOpt(acct.clientId) ??
    (isDefault ? trimOpt(root.clientId) ?? trimOpt(process.env.DINGTALK_CLIENT_ID) : undefined);
  const clientSecret =
    trimOpt(acct.clientSecret) ??
    (isDefault ? trimOpt(root.clientSecret) ?? trimOpt(process.env.DINGTALK_CLIENT_SECRET) : undefined);

  const rootEnabled = root.enabled;
  const enabled =
    acct.enabled !== undefined ? acct.enabled === true && rootEnabled !== false : rootEnabled === true;

  const mediaMaxMb = acct.mediaMaxMb ?? root.mediaMaxMb ?? 20;
  const streamRoot = root.streaming ?? {};
  const streamAcct = acct.streaming ?? {};

  return {
    accountId,
    enabled,
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    dmPolicy: acct.dmPolicy ?? root.dmPolicy ?? 'pairing',
    allowFrom: acct.allowFrom ?? root.allowFrom ?? [],
    groupPolicy: acct.groupPolicy ?? root.groupPolicy ?? 'allowlist',
    groupAllowFrom: acct.groupAllowFrom ?? root.groupAllowFrom ?? [],
    groups: { ...(root.groups ?? {}), ...(acct.groups ?? {}) },
    requireMention: acct.requireMention ?? root.requireMention ?? true,
    debounceMs: acct.debounceMs ?? root.debounceMs ?? 0,
    mediaMaxMb,
    mediaMaxBytes: Math.round(mediaMaxMb * 1024 * 1024),
    textChunkLimit: acct.textChunkLimit ?? root.textChunkLimit ?? 3800,
    streaming: {
      enabled: streamAcct.enabled ?? streamRoot.enabled ?? Boolean(streamAcct.cardTemplateId ?? streamRoot.cardTemplateId),
      cardTemplateId: trimOpt(streamAcct.cardTemplateId) ?? trimOpt(streamRoot.cardTemplateId),
      contentKey: trimOpt(streamAcct.contentKey) ?? trimOpt(streamRoot.contentKey) ?? 'content',
      throttleMs: streamAcct.throttleMs ?? streamRoot.throttleMs ?? 700,
    },
    actions: {
      messages: acct.actions?.messages ?? root.actions?.messages ?? true,
      files: acct.actions?.files ?? root.actions?.files ?? true,
      recall: acct.actions?.recall ?? root.actions?.recall ?? true,
      contacts: acct.actions?.contacts ?? root.actions?.contacts ?? true,
    },
    events: {
      systemEvents: acct.events?.systemEvents ?? root.events?.systemEvents ?? true,
      ambientGroups: acct.events?.ambientGroups ?? root.events?.ambientGroups ?? [],
    },
  };
}

export function resolveDingTalkPairingKey(account: ResolvedDingTalkAccount): string {
  const seed = account.clientId ?? account.accountId;
  return `${account.accountId}-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function dingtalkTransportChanged(prev: ResolvedDingTalkAccount, next: ResolvedDingTalkAccount): boolean {
  return !isDeepStrictEqual(
    { enabled: prev.enabled, configured: prev.configured, clientId: prev.clientId, clientSecret: prev.clientSecret },
    { enabled: next.enabled, configured: next.configured, clientId: next.clientId, clientSecret: next.clientSecret },
  );
}

let pairingConfigRef: Config | undefined;

export function setDingTalkPairingConfig(cfg: Config | undefined): void {
  pairingConfigRef = cfg;
}

export function resolveDingTalkPairingPaths(cfg: Config | undefined, accountId = DEFAULT_DINGTALK_ACCOUNT_ID) {
  const account = resolveDingTalkAccount(cfg ?? pairingConfigRef, accountId);
  const key = resolveDingTalkPairingKey(account);
  return {
    key,
    pairingPath: resolveStandardPairingPath('dingtalk', key),
    allowPath: resolveStandardAllowFromPath('dingtalk', key),
  };
}

registerPairingChannelResolver('dingtalk', {
  resolvePaths(accountId) {
    const res = resolveDingTalkPairingPaths(pairingConfigRef, accountId || DEFAULT_DINGTALK_ACCOUNT_ID);
    return { pairingPath: res.pairingPath, allowPath: res.allowPath };
  },
  resolveAccountIds(config) {
    return listDingTalkAccountIds(config);
  },
});
