import enAgents from './en/agents.json' with { type: 'json' };
import enApps from './en/apps.json' with { type: 'json' };
import enAutomations from './en/automations.json' with { type: 'json' };
import enCapabilities from './en/capabilities.json' with { type: 'json' };
import enChannels from './en/channels.json' with { type: 'json' };
import enChat from './en/chat.json' with { type: 'json' };
import enComputer from './en/computer.json' with { type: 'json' };
import enCron from './en/cron.json' with { type: 'json' };
import enImports from './en/imports.json' with { type: 'json' };
import enLogs from './en/logs.json' with { type: 'json' };
import enNotes from './en/notes.json' with { type: 'json' };
import enOnboarding from './en/onboarding.json' with { type: 'json' };
import enProjects from './en/projects.json' with { type: 'json' };
import enProviders from './en/providers.json' with { type: 'json' };
import enRemoteAccess from './en/remote-access.json' with { type: 'json' };
import enSessions from './en/sessions.json' with { type: 'json' };
import enSettings from './en/settings.json' with { type: 'json' };
import enShares from './en/shares.json' with { type: 'json' };
import enShell from './en/shell.json' with { type: 'json' };
import enSideChat from './en/side-chat.json' with { type: 'json' };
import enSkills from './en/skills.json' with { type: 'json' };
import enTunnel from './en/tunnel.json' with { type: 'json' };
import enUsage from './en/usage.json' with { type: 'json' };
import enWorkspace from './en/workspace.json' with { type: 'json' };

/** Full English message tree; assembled from `locales/en/*.json` fragments. */
export const en = {
  ...enComputer,
  ...enImports,
  ...enAgents,
  ...enAutomations,
  ...enApps,
  ...enCapabilities,
  ...enChannels,
  ...enChat,
  ...enCron,
  ...enLogs,
  ...enNotes,
  ...enOnboarding,
  ...enProviders,
  ...enProjects,
  ...enRemoteAccess,
  ...enSessions,
  ...enUsage,
  ...enSettings,
  ...enSideChat,
  ...enShell,
  ...enShares,
  ...enTunnel,
  ...enSkills,
  ...enWorkspace,
};

export type EnMessageBundle = typeof en;
