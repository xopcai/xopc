import type { Context } from 'hono';
import { z } from 'zod';

import type { SkillCatalogEntry } from '../../../../agent/agent-manager.js';

export const stableId = z.string().regex(/^[\p{L}\p{M}\p{N}_@./: -]{1,160}$/u)
  .refine(id => !id.split(/[/:.]/).some(part => ['__proto__', 'constructor', 'prototype'].includes(part.toLowerCase())));

export const schema = z.strictObject({
  action: z.string().min(1).max(240),
  values: z.record(z.string().max(160), z.string()).refine(values =>
    Object.entries(values).every(([key, value]) => value.length <= (['target', 'mcp-json', 'requestHeaders', 'mcp-env'].includes(key) ? 32_768 : 8192))).default({}),
  flow: z.string().max(160).optional(),
  revision: z.number().int().optional(),
});

export type Visibility = { field: string; value: string };
export type PanelLink = {
  label: string;
  url: string;
  visibleWhen?: Visibility;
};
export type PanelCopyable = {
  label: string;
  content: string;
  note?: string;
  visibleWhen?: Visibility;
};
export type Field = {
  id: string;
  label: string;
  type: 'text' | 'multiline' | 'secret' | 'toggle' | 'select' | 'list' | 'headers';
  value?: string;
  hint?: string;
  description?: string;
  required?: boolean;
  format?: 'url' | 'json' | 'code';
  addLabel?: string;
  keyLabel?: string;
  valueLabel?: string;
  keyPlaceholder?: string;
  maxItems?: number;
  advanced?: boolean;
  visibleWhen?: Visibility;
  presentation?: 'segmented';
  retain?: boolean;
  pasteable?: boolean;
  options?: { id: string; label: string }[];
};
export type PanelAction = {
  id: string;
  label: string;
  confirmation?: string;
  inlineReview?: boolean;
  advanced?: boolean;
  destructive?: boolean;
  visibleWhen?: Visibility;
  dismiss?: boolean;
};
export type SkillResult = {
  id: string;
  name: string;
  summary?: string;
  source: string;
  iconUrl?: string;
  action?: PanelAction;
};
export type PanelInlineCard = {
  title: string;
  subtitle?: string;
  phase: string;
  actionLabel: string;
  actionId?: string;
  tone?: 'default' | 'success' | 'waiting';
};
export type Panel = {
  available?: boolean;
  fields?: Field[];
  actions?: PanelAction[];
  headline?: string;
  subtitle?: string;
  steps?: string[];
  links?: PanelLink[];
  copyable?: PanelCopyable;
  reviewText?: string;
  tone?: 'success';
  advancedLabel?: string;
  detailsLabel?: string;
  message?: string;
  details?: string;
  flow?: string;
  revision?: number;
  authorizationUrl?: string;
  autoOpen?: boolean;
  deviceVerificationCode?: string;
  qrUrl?: string;
  expiresAt?: number;
  pollAction?: string;
  results?: SkillResult[];
  chatPrompt?: string;
  inlineCard?: PanelInlineCard;
};
export type Translator = (zh: string, en: string) => string;
export type Command = z.output<typeof schema>;
export type SkillMarket = {
  readSelection: (c: Context, selection: string) => { name: string; title: string; description: string; version?: string };
  search: (c: Context, query: string, browse?: { category?: string; page: number; locale: 'zh-CN' | 'en' }) => Promise<{
    totalPages?: number;
    items: { id: string; name: string; provider: string; selection?: string; installedId?: string; description?: string; iconUrl?: string; category?: string; installed: boolean }[];
    incomplete: boolean;
  }>;
  install: (c: Context, selection: string) => Promise<{ name: string }>;
};

export function useCapability(name: string, id: string, t: Translator): string {
  const label = name.replace(/\s+/g, ' ').trim();
  const target = label && label !== id ? `${label} (${id})` : id;
  return t(`请使用「${target}」帮我：`, `Use “${target}” to help me with:`);
}

export function skillChatPrompt(item: SkillCatalogEntry, t: Translator): string | undefined {
  if (!item.enabled) return;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(item.name) ? `/skill:${item.name} `
    : useCapability(item.name, item.directoryId, t);
}

export function safeLink(value?: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? value : undefined;
  } catch {
    return undefined;
  }
}

export function safePanelLinks(entries?: ReadonlyArray<{ label: string; url: string; visibleWhen?: Visibility }>): PanelLink[] | undefined {
  const seen = new Set<string>();
  const valid = (entries ?? []).flatMap((item) => {
    const url = safeLink(item.url);
    const label = item.label.trim();
    if (!url || !label || seen.has(url)) return [];
    seen.add(url);
    return [{ label, url, ...(item.visibleWhen ? { visibleWhen: item.visibleWhen } : {}) }];
  });
  return valid.length ? valid : undefined;
}

export function text(id: string, label: string, value = '', type: Field['type'] = 'text'): Field {
  return { id, label, value, type };
}

export function toggle(id: string, label: string, enabled: boolean): Field {
  return text(id, label, String(enabled), 'toggle');
}

export function channelPairPanel(qr: Panel, t: Translator): Panel {
  return {
    ...qr,
    pollAction: qr.fields?.length ? undefined : 'pair-status',
    actions: [
      ...(qr.fields?.length ? [{ id: 'pair-code', label: t('确认配对', 'Confirm pairing') }] : []),
      { id: 'pair-cancel', label: t('取消配对', 'Cancel pairing') },
    ],
  };
}
