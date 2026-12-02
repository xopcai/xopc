/**
 * Slack target & identifier normalization supporting workspace and Enterprise Grid forms:
 * - `channel:C...` / `group:C...` (legacy xopc compat) / raw `C...` / `G...`
 * - `user:U...` / `user:W...` / `user:D...` (legacy xopc DM channel compat) / `<@U...>`
 * - `team:T...:channel:C...` / `team:T...:user:U...`
 */

export const SLACK_ID_RE = /^[A-Z][A-Z0-9]+$/;
export const SLACK_USER_ID_RE = /^[UW][A-Z0-9]+$/;
export const SLACK_CHANNEL_ID_RE = /^[CGD][A-Z0-9]+$/;
export const SLACK_TEAM_ID_RE = /^[TE][A-Z0-9]+$/;
export const SLACK_TS_RE = /^\d+\.\d+$/;

export type SlackTargetKind = 'channel' | 'user';

export interface ParsedSlackTarget {
  kind: SlackTargetKind;
  id: string;
  teamId?: string;
  /** True when ID is a Slack DM channel (`D...`) rather than a user ID (`U...`/`W...`). */
  isDmChannelId: boolean;
  /** Canonical xopc/OpenClaw-compatible normalized string. */
  normalized: string;
}

export function isValidSlackId(value: string | undefined | null): value is string {
  return typeof value === 'string' && SLACK_ID_RE.test(value.trim());
}

export function isValidSlackTs(value: string | undefined | null): value is string {
  return typeof value === 'string' && SLACK_TS_RE.test(value.trim());
}

export function parseSlackTarget(
  raw: string | undefined | null,
  options?: { defaultKind?: SlackTargetKind },
): ParsedSlackTarget | null {
  const input = typeof raw === 'string' ? raw.trim() : '';
  if (!input) return null;

  // Strip optional leading `slack:` namespace
  const body = input.replace(/^slack:/i, '');

  // Enterprise Grid workspace-qualified form: `team:<T>:channel:<C>` or `team:<T>:user:<U|D>` or `team:<T>:group:<C>`
  const teamMatch = /^team:([TE][A-Z0-9]+):(channel|group|user|direct|dm):([A-Z][A-Z0-9]+)$/i.exec(body);
  if (teamMatch) {
    const teamId = teamMatch[1]!.toUpperCase();
    const rawKind = teamMatch[2]!.toLowerCase();
    const id = teamMatch[3]!.toUpperCase();
    const kind: SlackTargetKind = rawKind === 'channel' || rawKind === 'group' ? 'channel' : 'user';
    const isDmChannelId = id.startsWith('D');
    return {
      kind,
      id,
      teamId,
      isDmChannelId,
      normalized: `team:${teamId}:${kind}:${id}`,
    };
  }

  // Mention syntax `<@U12345>` or `<@U12345|alice>`
  const userMention = /^<@([UW][A-Z0-9]+)(?:\|[^>]+)?>$/i.exec(body);
  if (userMention) {
    const id = userMention[1]!.toUpperCase();
    return { kind: 'user', id, isDmChannelId: false, normalized: `user:${id}` };
  }

  // Channel mention `<#C12345|general>`
  const channelMention = /^<#([CG][A-Z0-9]+)(?:\|[^>]+)?>$/i.exec(body);
  if (channelMention) {
    const id = channelMention[1]!.toUpperCase();
    return { kind: 'channel', id, isDmChannelId: false, normalized: `channel:${id}` };
  }

  // Prefixed form: `channel:C...`, `group:C...`, `user:U...`, `user:D...`, `direct:D...`, `dm:D...`
  const prefixMatch = /^(channel|group|mpim|user|direct|dm):([A-Z][A-Z0-9]+)$/i.exec(body);
  if (prefixMatch) {
    const rawKind = prefixMatch[1]!.toLowerCase();
    const id = prefixMatch[2]!.toUpperCase();
    const isDmChannelId = id.startsWith('D');
    const kind: SlackTargetKind =
      rawKind === 'channel' || rawKind === 'group' || rawKind === 'mpim' ? 'channel' : 'user';
    return {
      kind,
      id,
      isDmChannelId,
      normalized: `${kind}:${id}`,
    };
  }

  // Bare Slack ID
  const upper = body.toUpperCase();
  if (SLACK_USER_ID_RE.test(upper)) {
    return { kind: 'user', id: upper, isDmChannelId: false, normalized: `user:${upper}` };
  }
  if (upper.startsWith('D') && SLACK_ID_RE.test(upper)) {
    return { kind: 'user', id: upper, isDmChannelId: true, normalized: `user:${upper}` };
  }
  if ((upper.startsWith('C') || upper.startsWith('G')) && SLACK_ID_RE.test(upper)) {
    return { kind: 'channel', id: upper, isDmChannelId: false, normalized: `channel:${upper}` };
  }
  if (SLACK_ID_RE.test(upper) && options?.defaultKind) {
    return {
      kind: options.defaultKind,
      id: upper,
      isDmChannelId: upper.startsWith('D'),
      normalized: `${options.defaultKind}:${upper}`,
    };
  }

  return null;
}

/**
 * Format xopc `chat_id` for inbound messages, preserving backwards compatibility:
 * - Single-workspace DM: `user:<channelId>`
 * - Single-workspace channel/group/mpim: `group:<channelId>`
 * - Enterprise Grid org-wide install: `team:<teamId>:user:<channelId>` / `team:<teamId>:channel:<channelId>`
 */
export function formatSlackInboundChatId(params: {
  channelId: string;
  isDirect: boolean;
  teamId?: string;
  isEnterpriseInstall?: boolean;
}): string {
  if (params.isEnterpriseInstall && params.teamId) {
    return `team:${params.teamId}:${params.isDirect ? 'user' : 'channel'}:${params.channelId}`;
  }
  return `${params.isDirect ? 'user' : 'group'}:${params.channelId}`;
}

export function normalizeSlackAllowEntry(raw: string): {
  raw: string;
  wildcard: boolean;
  teamId?: string;
  id?: string;
  name?: string;
} {
  const trimmed = raw.trim();
  if (trimmed === '*') return { raw: trimmed, wildcard: true };

  const teamUser = /^team:([TE][A-Z0-9]+):user:([UW][A-Z0-9]+)$/i.exec(trimmed);
  if (teamUser) {
    return { raw: trimmed, wildcard: false, teamId: teamUser[1]!.toUpperCase(), id: teamUser[2]!.toUpperCase() };
  }

  const stripped = trimmed
    .replace(/^channel:slack:/i, '')
    .replace(/^slack:/i, '')
    .replace(/^user:/i, '')
    .replace(/^id:/i, '')
    .replace(/^<@([UW][A-Z0-9]+)(?:\|[^>]+)?>$/i, '$1');

  const upper = stripped.toUpperCase();
  if (/^[UWB][A-Z0-9]+$/.test(upper)) {
    return { raw: trimmed, wildcard: false, id: upper };
  }

  return { raw: trimmed, wildcard: false, name: trimmed.replace(/^@/, '').toLowerCase() };
}

export function formatSlackChannelPolicyKey(params: {
  channelId: string;
  teamId?: string;
  isEnterpriseInstall?: boolean;
}): string {
  if (params.isEnterpriseInstall && params.teamId) {
    return `team:${params.teamId}:channel:${params.channelId}`;
  }
  return params.channelId;
}

export function parseSlackTimestampBound(input: string | undefined): string | undefined {
  if (input === undefined) return undefined;
  let value = input.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1).trim();
  }
  if (!value) {
    throw new Error('Slack timestamp bound cannot be empty');
  }
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    return value;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid Slack timestamp or ISO-8601 date: "${input}"`);
  }
  return (ms / 1000).toFixed(6);
}
