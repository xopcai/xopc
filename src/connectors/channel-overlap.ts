import type { Config } from '../config/schema.js';

/**
 * Mapping from Composio toolkit slugs to native xopc channel IDs that provide
 * built-in Agent tools (via `ExtensionToolProvider`) as well as realtime messaging.
 */
export const COMPOSIO_NATIVE_CHANNEL_MAP: Readonly<Record<string, string>> = {
  telegram: 'telegram',
  slack: 'slack',
  discord: 'discord',
};

const SUGGESTED_TOOLS_BY_CHANNEL: Readonly<Record<string, readonly string[]>> = {
  slack: ['slack_list_channels', 'slack_read_messages', 'slack_send_message', 'slack_search_messages'],
  discord: ['discord_list_guilds', 'discord_list_channels', 'discord_read_messages', 'discord_send_message'],
  telegram: ['telegram_send_message', 'telegram_send_poll', 'telegram_manage_message'],
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasAccountCredential(
  channelConfig: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  if (keys.some((key) => hasNonEmptyString(channelConfig[key]))) {
    return true;
  }
  const accounts = asRecord(channelConfig.accounts);
  if (!accounts) return false;
  for (const entry of Object.values(accounts)) {
    const account = asRecord(entry);
    if (!account || account.enabled === false) continue;
    if (keys.some((key) => hasNonEmptyString(account[key]))) {
      return true;
    }
  }
  return false;
}

/** Resolve the native xopc channel ID corresponding to a connector ID (e.g. `slack` -> `slack`). */
export function resolveNativeChannelIdForConnector(connectorId: string): string | undefined {
  const normalized = connectorId.trim().toLowerCase();
  return Object.hasOwn(COMPOSIO_NATIVE_CHANNEL_MAP, normalized) ? COMPOSIO_NATIVE_CHANNEL_MAP[normalized] : undefined;
}

/** Check whether the given native channel is enabled and has credentials configured in `config`. */
export function isNativeChannelConfiguredAndEnabled(
  config: Config | undefined,
  channelId: string,
): boolean {
  const raw = asRecord((config?.channels as Record<string, unknown> | undefined)?.[channelId]);
  if (!raw || raw.enabled !== true) return false;

  switch (channelId) {
    case 'slack':
      return hasAccountCredential(raw, ['botToken', 'userToken']) || hasNonEmptyString(process.env.SLACK_BOT_TOKEN) || hasNonEmptyString(process.env.SLACK_USER_TOKEN);
    case 'discord':
      return hasAccountCredential(raw, ['botToken']) || hasNonEmptyString(process.env.DISCORD_BOT_TOKEN);
    case 'telegram':
      return hasAccountCredential(raw, ['botToken']) || hasNonEmptyString(process.env.TELEGRAM_BOT_TOKEN);
    default:
      return true;
  }
}

export function hasSlackSearchAccess(config: Config): boolean {
  const slack = asRecord((config.channels as Record<string, unknown> | undefined)?.slack);
  return Boolean(slack?.enabled && (hasAccountCredential(slack, ['userToken']) || hasNonEmptyString(process.env.SLACK_USER_TOKEN)));
}

export function availableChannelTool(config: Config | undefined, namespace: string, toolName: string): boolean {
  const channel = resolveNativeChannelIdForConnector(namespace);
  if (!config || !channel) return true;
  if (channel === 'slack' && toolName === 'slack_search_messages') return hasSlackSearchAccess(config);
  return isNativeChannelConfiguredAndEnabled(config, channel);
}

/**
 * Return the set of `composio-<toolkit>` connector IDs that should be suppressed
 * from recommendation/connection-wait prompts because the corresponding native
 * xopc channel is already enabled or serving `extension:<channel>:*` tools.
 *
 * Existing active Composio connections are never suppressed so users who
 * explicitly connected Composio keep full access.
 */
export function suppressedComposioConnectorIdsForChannels(params: {
  config?: Config;
  activeConnectorIds?: ReadonlySet<string>;
  availableExtensionNamespaces?: ReadonlySet<string>;
}): Set<string> {
  const suppressed = new Set<string>();
  for (const [toolkit, channelId] of Object.entries(COMPOSIO_NATIVE_CHANNEL_MAP)) {
    if (params.activeConnectorIds?.has(toolkit)) continue;
    const hasExtensionTools = params.availableExtensionNamespaces?.has(channelId) === true;
    const hasEnabledChannel = isNativeChannelConfiguredAndEnabled(params.config, channelId);
    if (hasExtensionTools || hasEnabledChannel) {
      suppressed.add(toolkit);
    }
  }
  return suppressed;
}

/** Build a non-blocking tool instruction when an agent attempts to open a Composio prompt already covered by a native channel. */
export function buildNativeChannelCoverageResult(channelId: string, connectorId: string, config?: Config): {
  status: 'covered_by_native_channel';
  channelId: string;
  connectorId: string;
  suggestedTools: string[];
  instruction: string;
} {
  const suggestedTools = [...(SUGGESTED_TOOLS_BY_CHANNEL[channelId] ?? [])];
  const toolsList = suggestedTools.length > 0 ? ` (${suggestedTools.join(', ')})` : '';
  const slackConfig = channelId === 'slack'
    ? asRecord((config?.channels as Record<string, unknown> | undefined)?.slack)
    : undefined;
  const slackHasUserToken = slackConfig ? hasAccountCredential(slackConfig, ['userToken']) : false;
  const searchNote = channelId === 'slack' && !slackHasUserToken
    ? ' Note: workspace-wide search (`slack_search_messages`) requires `channels.slack.userToken` (xoxp-); for channel history use `slack_list_channels` + `slack_read_messages`.'
    : '';

  return {
    status: 'covered_by_native_channel',
    channelId,
    connectorId,
    suggestedTools,
    instruction: `The native "${channelId}" channel is already enabled and configured in xopc. Do not request a duplicate Composio "${connectorId}" connection. Call tool_search with sources=["extension"] (or without restrictive sources) to use the built-in extension:${channelId} tools${toolsList} directly.${searchNote}`,
  };
}
