export const COMPOSIO_RECOMMENDED_TOOLKITS = [
  'gmail',
  'googlecalendar',
  'googledrive',
  'slack',
  'github',
  'linear',
  'outlook',
  'microsoft_teams',
  'jira',
  'dropbox',
] as const;

export const COMPOSIO_AGENT_READY_TOOLKITS = [
  ...COMPOSIO_RECOMMENDED_TOOLKITS,
  'discord',
  'googledocs',
  'googlesheets',
  'trello',
  'asana',
  'clickup',
  'twitter',
  'spotify',
  'telegram',
  'whatsapp',
  'shopify',
  'stripe',
  'hubspot',
  'salesforce',
  'airtable',
  'figma',
  'youtube',
  'one_drive',
  'excel',
] as const;

export type ComposioAgentReadyToolkit = typeof COMPOSIO_AGENT_READY_TOOLKITS[number];
