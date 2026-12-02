/**
 * Full-featured Slack App Manifest generator (Socket Mode default & HTTP Request URLs).
 */

export const SLACK_DEFAULT_SUGGESTED_PROMPTS = [
  { title: 'What can you do?', message: 'What can you help me with?' },
  { title: 'Summarize this channel', message: 'Summarize the recent activity in this channel.' },
  { title: 'Draft a reply', message: 'Help me draft a reply.' },
] as const;

export const SLACK_FULL_BOT_SCOPES = [
  'app_mentions:read',
  'assistant:write',
  'channels:history',
  'channels:read',
  'chat:write',
  'chat:write.customize',
  'commands',
  'emoji:read',
  'files:read',
  'files:write',
  'groups:history',
  'groups:read',
  'im:history',
  'im:read',
  'im:write',
  'mpim:history',
  'mpim:read',
  'mpim:write',
  'pins:read',
  'pins:write',
  'reactions:read',
  'reactions:write',
  'usergroups:read',
  'users:read',
] as const;

export const SLACK_FULL_BOT_EVENTS = [
  'app_home_opened',
  'app_mention',
  'app_context_changed',
  'agent_session_stopped',
  'agent_session_title_changed',
  'channel_created',
  'channel_id_changed',
  'channel_rename',
  'member_joined_channel',
  'member_left_channel',
  'message.channels',
  'message.groups',
  'message.im',
  'message.mpim',
  'pin_added',
  'pin_removed',
  'reaction_added',
  'reaction_removed',
] as const;

export const SLACK_NATIVE_SLASH_COMMANDS = [
  { command: '/new', description: 'Start a new session', usage_hint: '[model]' },
  { command: '/reset', description: 'Reset the current session' },
  { command: '/compact', description: 'Compact session context', usage_hint: '[instructions]' },
  { command: '/stop', description: 'Stop the current run' },
  { command: '/think', description: 'Set thinking level', usage_hint: '<level>' },
  { command: '/model', description: 'Show or switch model', usage_hint: '[name|status]' },
  { command: '/models', description: 'List available models', usage_hint: '[provider]' },
  { command: '/help', description: 'Show help summary' },
  { command: '/agentstatus', description: 'Show runtime and channel status' },
  { command: '/whoami', description: 'Show your Slack identity' },
  { command: '/approve', description: 'Approve or deny a pending request', usage_hint: '<id> <approve|deny>' },
] as const;

export interface BuildSlackManifestOptions {
  mode?: 'socket' | 'http';
  requestUrl?: string;
  slashCommandName?: string;
  nativeCommands?: boolean;
  orgDeployEnabled?: boolean;
  appName?: string;
}

export function buildSlackAppManifest(options: BuildSlackManifestOptions = {}) {
  const mode = options.mode ?? 'socket';
  const appName = options.appName?.trim() || 'xopc';
  const requestUrl = options.requestUrl?.trim() || 'https://gateway-host.example.com/slack/events';
  const slashName = (options.slashCommandName?.trim() || 'xopc').replace(/^\/+/, '');

  const slashCommands = options.nativeCommands
    ? SLACK_NATIVE_SLASH_COMMANDS.map((cmd) => ({
        ...cmd,
        ...(mode === 'http' ? { url: requestUrl } : {}),
      }))
    : [
        {
          command: `/${slashName}`,
          description: `Run a command or talk to ${appName}`,
          usage_hint: '[/help | /new | /reset | /model | <message>]',
          should_escape: false,
          ...(mode === 'http' ? { url: requestUrl } : {}),
        },
      ];

  const settings =
    mode === 'http'
      ? {
          event_subscriptions: {
            request_url: requestUrl,
            bot_events: [...SLACK_FULL_BOT_EVENTS],
          },
          interactivity: {
            is_enabled: true,
            request_url: requestUrl,
            message_menu_options_url: requestUrl,
          },
          org_deploy_enabled: options.orgDeployEnabled === true,
          socket_mode_enabled: false,
          token_rotation_enabled: false,
        }
      : {
          event_subscriptions: {
            bot_events: [...SLACK_FULL_BOT_EVENTS],
          },
          interactivity: {
            is_enabled: true,
          },
          org_deploy_enabled: options.orgDeployEnabled === true,
          socket_mode_enabled: true,
          token_rotation_enabled: false,
        };

  return {
    _metadata: { major_version: 1 },
    display_information: {
      name: appName,
      description: `Chat, monitor, search, and collaborate with your ${appName} Agent in Slack`,
    },
    features: {
      bot_user: { display_name: appName, always_online: true },
      app_home: {
        home_tab_enabled: true,
        messages_tab_enabled: true,
        messages_tab_read_only_enabled: false,
      },
      agent_view: {
        agent_description: `${appName} AI assistant connected to your Slack workspace.`,
        suggested_prompts: SLACK_DEFAULT_SUGGESTED_PROMPTS.map((item) => ({ ...item })),
      },
      slash_commands: slashCommands,
    },
    oauth_config: {
      scopes: {
        bot: [...SLACK_FULL_BOT_SCOPES],
      },
    },
    settings,
  };
}

/** Default full-featured Socket Mode Slack App Manifest. */
export const slackAppManifest = buildSlackAppManifest({ mode: 'socket' });
