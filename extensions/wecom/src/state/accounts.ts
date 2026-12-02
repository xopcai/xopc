import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { Config } from '@xopcai/xopc/config/schema.js';
import type { DmPolicy, GroupPolicy } from '@xopcai/xopc/channels/channel-domain.js';
import {
  registerPairingChannelResolver,
  resolveStandardAllowFromPath,
  resolveStandardPairingPath,
} from '@xopcai/xopc/channels/pairing/index.js';

import type { WeComAccountConfig, WeComConfig, WeComGroupRule } from '../schema/config-schema.js';

export const DEFAULT_WECOM_ACCOUNT_ID = 'default';

export interface ResolvedWeComAccount {
  accountId: string;
  enabled: boolean;
  configured: boolean;
  botId?: string;
  secret?: string;
  dmPolicy: DmPolicy;
  allowFrom: string[];
  groupPolicy: GroupPolicy;
  groupAllowFrom: string[];
  groups: Record<string, WeComGroupRule>;
  debounceMs: number;
  mediaMaxMb: number;
  mediaMaxBytes: number;
  textChunkLimit: number;
  streaming: {
    enabled: boolean;
    throttleMs: number;
  };
  actions: {
    messages: boolean;
    files: boolean;
    status: boolean;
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

export function getWeComConfig(cfg: Config | undefined): WeComConfig {
  return asRecord(cfg?.channels?.wecom) as WeComConfig;
}

export function listWeComAccountIds(cfg: Config | undefined): string[] {
  const root = getWeComConfig(cfg);
  const ids = new Set<string>();
  for (const key of Object.keys(asRecord(root.accounts))) {
    if (key.trim()) ids.add(key.trim());
  }
  const hasRoot = Boolean(
    (trimOpt(root.botId) && trimOpt(root.secret)) ||
      (cfg?.channels?.wecom !== undefined &&
        trimOpt(process.env.WECOM_BOT_ID) &&
        trimOpt(process.env.WECOM_SECRET)),
  );
  if (hasRoot || ids.size === 0) {
    const def = resolveWeComAccount(cfg, DEFAULT_WECOM_ACCOUNT_ID);
    if (def.configured || ids.has(DEFAULT_WECOM_ACCOUNT_ID)) ids.add(DEFAULT_WECOM_ACCOUNT_ID);
  }
  return [...ids].sort();
}

export function resolveWeComAccount(
  cfg: Config | undefined,
  requestedAccountId?: string | null,
): ResolvedWeComAccount {
  const accountId = requestedAccountId?.trim() || DEFAULT_WECOM_ACCOUNT_ID;
  const root = getWeComConfig(cfg);
  const acct = (asRecord(asRecord(root.accounts)[accountId]) as WeComAccountConfig) ?? {};
  const isDefault = accountId === DEFAULT_WECOM_ACCOUNT_ID;

  const botId =
    trimOpt(acct.botId) ??
    (isDefault ? trimOpt(root.botId) ?? trimOpt(process.env.WECOM_BOT_ID) : undefined);
  const secret =
    trimOpt(acct.secret) ??
    (isDefault ? trimOpt(root.secret) ?? trimOpt(process.env.WECOM_SECRET) : undefined);

  const rootEnabled = root.enabled;
  const enabled =
    acct.enabled !== undefined ? acct.enabled === true && rootEnabled !== false : rootEnabled === true;

  const mediaMaxMb = acct.mediaMaxMb ?? root.mediaMaxMb ?? 20;
  const streamRoot = root.streaming ?? {};
  const streamAcct = acct.streaming ?? {};

  return {
    accountId,
    enabled,
    configured: Boolean(botId && secret),
    botId,
    secret,
    dmPolicy: acct.dmPolicy ?? root.dmPolicy ?? 'pairing',
    allowFrom: acct.allowFrom ?? root.allowFrom ?? [],
    groupPolicy: acct.groupPolicy ?? root.groupPolicy ?? 'allowlist',
    groupAllowFrom: acct.groupAllowFrom ?? root.groupAllowFrom ?? [],
    groups: { ...(root.groups ?? {}), ...(acct.groups ?? {}) },
    debounceMs: acct.debounceMs ?? root.debounceMs ?? 0,
    mediaMaxMb,
    mediaMaxBytes: Math.round(mediaMaxMb * 1024 * 1024),
    textChunkLimit: acct.textChunkLimit ?? root.textChunkLimit ?? 2000,
    streaming: {
      enabled: streamAcct.enabled ?? streamRoot.enabled ?? true,
      throttleMs: streamAcct.throttleMs ?? streamRoot.throttleMs ?? 500,
    },
    actions: {
      messages: acct.actions?.messages ?? root.actions?.messages ?? true,
      files: acct.actions?.files ?? root.actions?.files ?? true,
      status: acct.actions?.status ?? root.actions?.status ?? true,
    },
    events: {
      systemEvents: acct.events?.systemEvents ?? root.events?.systemEvents ?? true,
      ambientGroups: acct.events?.ambientGroups ?? root.events?.ambientGroups ?? [],
    },
  };
}

export function resolveWeComPairingKey(account: ResolvedWeComAccount): string {
  const seed = account.botId ?? account.accountId;
  return `${account.accountId}-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function wecomTransportChanged(prev: ResolvedWeComAccount, next: ResolvedWeComAccount): boolean {
  return !isDeepStrictEqual(
    { enabled: prev.enabled, configured: prev.configured, botId: prev.botId, secret: prev.secret },
    { enabled: next.enabled, configured: next.configured, botId: next.botId, secret: next.secret },
  );
}

let pairingConfigRef: Config | undefined;

export function setWeComPairingConfig(cfg: Config | undefined): void {
  pairingConfigRef = cfg;
}

export function resolveWeComPairingPaths(cfg: Config | undefined, accountId = DEFAULT_WECOM_ACCOUNT_ID) {
  const account = resolveWeComAccount(cfg ?? pairingConfigRef, accountId);
  const key = resolveWeComPairingKey(account);
  return {
    key,
    pairingPath: resolveStandardPairingPath('wecom', key),
    allowPath: resolveStandardAllowFromPath('wecom', key),
  };
}

registerPairingChannelResolver('wecom', {
  resolvePaths(accountId) {
    const res = resolveWeComPairingPaths(pairingConfigRef, accountId || DEFAULT_WECOM_ACCOUNT_ID);
    return { pairingPath: res.pairingPath, allowPath: res.allowPath };
  },
  resolveAccountIds(config) {
    return listWeComAccountIds(config);
  },
});
