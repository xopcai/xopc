import type { ConnectionNeed } from '@xopcai/gateway-contract';

/** Supported actions for the task capabilities offered by connection candidates. */
const CAPABILITY_ACTIONS: Record<string, Record<string, string[]>> = {
  slack: { 'messages.search': ['SLACK_SEARCH_ALL', 'SLACK_SEARCH_MESSAGES'] },
  gmail: {
    'email.search': ['GMAIL_FETCH_EMAILS'], 'email.read': ['GMAIL_FETCH_EMAILS', 'GMAIL_GET_EMAIL'],
  },
  outlook: {
    'email.search': ['OUTLOOK_LIST_MESSAGES'], 'email.read': ['OUTLOOK_LIST_MESSAGES', 'OUTLOOK_GET_MESSAGE'],
  },
  'google-calendar': { 'calendar.read': ['GOOGLECALENDAR_EVENTS_LIST', 'GOOGLECALENDAR_FIND_EVENT'] },
  googlecalendar: { 'calendar.read': ['GOOGLECALENDAR_EVENTS_LIST', 'GOOGLECALENDAR_FIND_EVENT'] },
  'google-drive': {
    'files.search': ['GOOGLEDRIVE_FIND_FILE', 'GOOGLEDRIVE_LIST_FILES'],
    'files.read': ['GOOGLEDRIVE_DOWNLOAD_FILE', 'GOOGLEDRIVE_GET_FILE', 'GOOGLEDRIVE_GET_FILE_METADATA'],
  },
  googledrive: {
    'files.search': ['GOOGLEDRIVE_FIND_FILE', 'GOOGLEDRIVE_LIST_FILES'],
    'files.read': ['GOOGLEDRIVE_DOWNLOAD_FILE', 'GOOGLEDRIVE_GET_FILE', 'GOOGLEDRIVE_GET_FILE_METADATA'],
  },
};

export function isToolInputSchema(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && (value as Record<string, unknown>).type === 'object');
}

export function capabilityActions(need: ConnectionNeed): string[][] {
  if (need.target.type !== 'connector') return [];
  const connectorId = need.target.connectorId;
  return need.capabilities.map(capability => /^[A-Z]+_/.test(capability)
    ? [capability] : CAPABILITY_ACTIONS[connectorId]?.[capability] ?? []);
}

export function missingConnectionCapabilities(need: ConnectionNeed, actions: Set<string>): string[] {
  return capabilityActions(need).flatMap((alternatives, index) => {
    const capability = need.capabilities[index]!;
    if (capability === 'tools') return actions.size > 0 ? [] : [capability];
    return alternatives.some(action => actions.has(action)) ? [] : [capability];
  });
}
