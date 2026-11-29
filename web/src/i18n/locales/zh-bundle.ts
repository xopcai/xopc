import type { EnMessageBundle } from './en-bundle';
import zhAgents from './zh/agents.json' with { type: 'json' };
import zhApps from './zh/apps.json' with { type: 'json' };
import zhAutomations from './zh/automations.json' with { type: 'json' };
import zhCapabilities from './zh/capabilities.json' with { type: 'json' };
import zhChannels from './zh/channels.json' with { type: 'json' };
import zhChat from './zh/chat.json' with { type: 'json' };
import zhComputer from './zh/computer.json' with { type: 'json' };
import zhCron from './zh/cron.json' with { type: 'json' };
import zhImports from './zh/imports.json' with { type: 'json' };
import zhLogs from './zh/logs.json' with { type: 'json' };
import zhNotes from './zh/notes.json' with { type: 'json' };
import zhOnboarding from './zh/onboarding.json' with { type: 'json' };
import zhProjects from './zh/projects.json' with { type: 'json' };
import zhProviders from './zh/providers.json' with { type: 'json' };
import zhRemoteAccess from './zh/remote-access.json' with { type: 'json' };
import zhSessions from './zh/sessions.json' with { type: 'json' };
import zhSettings from './zh/settings.json' with { type: 'json' };
import zhShares from './zh/shares.json' with { type: 'json' };
import zhShell from './zh/shell.json' with { type: 'json' };
import zhSideChat from './zh/side-chat.json' with { type: 'json' };
import zhSkills from './zh/skills.json' with { type: 'json' };
import zhTunnel from './zh/tunnel.json' with { type: 'json' };
import zhUsage from './zh/usage.json' with { type: 'json' };
import zhWorkspace from './zh/workspace.json' with { type: 'json' };

/** Full Chinese message tree; assembled from `locales/zh/*.json` fragments. */
export const zh = {
  ...zhComputer,
  ...zhImports,
  ...zhAgents,
  ...zhAutomations,
  ...zhApps,
  ...zhCapabilities,
  ...zhChannels,
  ...zhChat,
  ...zhCron,
  ...zhLogs,
  ...zhNotes,
  ...zhOnboarding,
  ...zhProviders,
  ...zhProjects,
  ...zhRemoteAccess,
  ...zhSessions,
  ...zhUsage,
  ...zhSettings,
  ...zhSideChat,
  ...zhShell,
  ...zhShares,
  ...zhTunnel,
  ...zhSkills,
  ...zhWorkspace,
} satisfies EnMessageBundle;
